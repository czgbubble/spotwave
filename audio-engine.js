/**
 * SpotWave Mobile Background Audio Engine
 *
 * Key mobile browser background-playback techniques:
 * 1. Single persistent HTMLAudioElement (never destroyed/recreated; unlocked on first tap).
 * 2. Lookahead pre-resolution of upcoming tracks (i+1, i+2) while playing, so when `ended`
 *    fires with screen locked on iOS Safari / Android Chrome, `audio.src = nextUrl; audio.play()`
 *    executes synchronously without waiting on suspended background fetches.
 * 3. Full Media Session API integration (lock-screen artwork, metadata, play/pause/prev/next/seek).
 * 4. Automatic candidate fallback on stream expiration/error + built-in Sleep Timer.
 */

import { resolveTrackAudio, fetchTrackArtwork } from './spotify-client.js';

const CACHE_TTL_MS = 25 * 60 * 1000;

export class SpotWaveAudioEngine extends EventTarget {
  constructor(audioElement) {
    super();
    this.audio = audioElement;
    this.playlist = null;
    this.tracks = [];
    this.order = []; // Indices into `this.tracks`
    this.orderPos = -1;

    this.shuffle = false;
    this.repeatMode = 'all'; // 'all' | 'one' | 'off'

    this.resolvedCache = new Map(); // trackKey -> { ts, best, candidates, activeCandidateIdx }
    this.inFlightResolves = new Map();

    this.isResolving = false;
    this.currentResolution = null;
    this.statusText = '';
    this.errorRetryCount = 0;
    this.playRequestSeq = 0;
    this.hls = null;
    this.activeStreamUrl = '';

    // Sleep timer state
    this.sleepTimerId = null;
    this.sleepEndAt = 0;
    this.sleepAfterTrack = false;

    this._lastPositionSync = 0;
    this._bindAudioEvents();
    this._setupMediaSessionHandlers();
  }

  _trackKey(track) {
    return track?.id || `${track?.title}::${track?.artist}`;
  }

  _emit(name, detail = {}) {
    this.dispatchEvent(new CustomEvent(name, { detail }));
  }

  get currentTrack() {
    if (this.orderPos < 0 || this.orderPos >= this.order.length) return null;
    return this.tracks[this.order[this.orderPos]] || null;
  }

  get currentTrackIndex() {
    if (this.orderPos < 0 || this.orderPos >= this.order.length) return -1;
    return this.order[this.orderPos];
  }

  get isPlaying() {
    return !this.audio.paused && !this.audio.ended;
  }

  loadPlaylist(playlist, { autoPlay = false, startIndex = 0 } = {}) {
    this.playlist = playlist;
    this.tracks = Array.isArray(playlist?.tracks) ? playlist.tracks : [];
    this._rebuildOrder(startIndex);
    this._emit('queuechange', { playlist: this.playlist, tracks: this.tracks });
    if (autoPlay && this.tracks.length) {
      this.playIndex(startIndex);
    }
  }

  _rebuildOrder(keepTrackIndex = 0) {
    const n = this.tracks.length;
    const indices = Array.from({ length: n }, (_, i) => i);
    if (this.shuffle && n > 1) {
      const rest = indices.filter((i) => i !== keepTrackIndex);
      for (let i = rest.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [rest[i], rest[j]] = [rest[j], rest[i]];
      }
      this.order = [keepTrackIndex, ...rest];
      this.orderPos = 0;
    } else {
      this.order = indices;
      this.orderPos = keepTrackIndex >= 0 && keepTrackIndex < n ? keepTrackIndex : 0;
    }
  }

  toggleShuffle() {
    this.shuffle = !this.shuffle;
    const curIdx = this.currentTrackIndex;
    if (this.tracks.length) {
      this._rebuildOrder(curIdx >= 0 ? curIdx : 0);
      this._preResolveLookahead();
    }
    this._emit('modechange', { shuffle: this.shuffle, repeatMode: this.repeatMode });
    return this.shuffle;
  }

  cycleRepeatMode() {
    const seq = ['all', 'one', 'off'];
    this.repeatMode = seq[(seq.indexOf(this.repeatMode) + 1) % seq.length];
    this._emit('modechange', { shuffle: this.shuffle, repeatMode: this.repeatMode });
    return this.repeatMode;
  }

  clearCache() {
    this.resolvedCache.clear();
  }

  getCachedResolution(track) {
    if (!track) return null;
    const entry = this.resolvedCache.get(this._trackKey(track));
    if (!entry) return null;
    if (Date.now() - entry.ts > CACHE_TTL_MS) {
      this.resolvedCache.delete(this._trackKey(track));
      return null;
    }
    return entry;
  }

  async resolveTrack(track, { force = false, source, allCandidates = false } = {}) {
    if (!track) return null;
    const key = this._trackKey(track);

    if (!force && !allCandidates && (!source || source === 'auto')) {
      const cached = this.getCachedResolution(track);
      if (cached) return cached;
    }

    const flightKey = `${key}:${source || 'auto'}:${allCandidates ? 1 : 0}`;
    if (this.inFlightResolves.has(flightKey)) {
      return this.inFlightResolves.get(flightKey);
    }

    const promise = resolveTrackAudio(track, { source, allCandidates })
      .then((res) => {
        if (res?.found && res?.best?.url) {
          const entry = {
            ts: Date.now(),
            best: res.best,
            candidates: Array.isArray(res.candidates) && res.candidates.length ? res.candidates : [res.best],
            activeCandidateIdx: 0,
          };
          if (res.best.cover && !track.cover) {
            track.cover = res.best.cover;
          }
          this.resolvedCache.set(key, entry);
          this._emit('trackresolved', { track, resolution: entry });
          return entry;
        }
        return null;
      })
      .finally(() => {
        this.inFlightResolves.delete(flightKey);
      });

    this.inFlightResolves.set(flightKey, promise);
    return promise;
  }

  async playIndex(trackIndex, { forcedCandidate = null } = {}) {
    if (trackIndex < 0 || trackIndex >= this.tracks.length) return;
    const pos = this.order.indexOf(trackIndex);
    if (pos >= 0) {
      this.orderPos = pos;
    } else {
      this._rebuildOrder(trackIndex);
    }
    await this._playAtOrderPos(this.orderPos, { forcedCandidate });
  }

  async _playAtOrderPos(pos, { forcedCandidate = null, fromEnded = false } = {}) {
    if (pos < 0 || pos >= this.order.length) return;
    this.orderPos = pos;
    const track = this.currentTrack;
    if (!track) return;

    const reqId = ++this.playRequestSeq;
    this.errorRetryCount = 0;

    // Immediately show track selection & update lock-screen metadata
    this._emit('trackchange', { track, index: this.currentTrackIndex });
    this._updateMediaSessionMetadata(track);

    // 1) SYNCHRONOUS FAST PATH (essential for locked-screen background transitions on iOS Safari!)
    const cached = forcedCandidate ? null : this.getCachedResolution(track);
    const immediateCand = forcedCandidate || (cached ? cached.candidates[cached.activeCandidateIdx] || cached.best : null);

    if (immediateCand?.url) {
      this.isResolving = false;
      this.currentResolution = cached || { best: immediateCand, candidates: [immediateCand], activeCandidateIdx: 0 };
      this.statusText = `${immediateCand.sourceLabel} · ${immediateCand.quality || 'AUDIO'}`;
      this._emit('statechange', this._getStateSnapshot());
      this._startAudioUrl(immediateCand.url, track);
      this._preResolveLookahead();
      this._enrichArtwork(track);
      return;
    }

    // 2) ASYNC RESOLVE PATH (first play or uncached jump)
    this.isResolving = true;
    this.statusText = '正在匹配免费音源…';
    this._emit('statechange', this._getStateSnapshot());

    if (!fromEnded) {
      this.audio.pause();
    }

    const resolved = await this.resolveTrack(track);
    if (reqId !== this.playRequestSeq) return; // Superseded by another user tap

    this.isResolving = false;

    if (!resolved || !resolved.best?.url) {
      this.currentResolution = null;
      this.statusText = '未找到可用音源，尝试下一首…';
      this._emit('error', {
        track,
        message: `《${track.title}》未匹配到免费音源`,
      });
      this._emit('statechange', this._getStateSnapshot());

      // Auto-skip to next track if playlist has more songs
      if (this.order.length > 1) {
        setTimeout(() => {
          if (reqId === this.playRequestSeq) {
            this.next({ fromAutoSkip: true });
          }
        }, 1200);
      }
      return;
    }

    const cand = resolved.candidates[resolved.activeCandidateIdx] || resolved.best;
    this.currentResolution = resolved;
    this.statusText = `${cand.sourceLabel} · ${cand.quality || 'AUDIO'}`;
    this._emit('statechange', this._getStateSnapshot());

    this._startAudioUrl(cand.url, track);
    this._preResolveLookahead();
    this._enrichArtwork(track);
  }

  _destroyHls() {
    if (this.hls) {
      try {
        this.hls.destroy();
      } catch {
        // ignore
      }
      this.hls = null;
    }
  }

  _isHlsUrl(url) {
    return /\.m3u8?(\?|$)/i.test(String(url || ''));
  }

  _startAudioUrl(streamUrl, track) {
    this._destroyHls();
    this.activeStreamUrl = streamUrl;
    const isHls = this._isHlsUrl(streamUrl);
    const canNativeHls =
      Boolean(this.audio.canPlayType('application/vnd.apple.mpegurl')) ||
      Boolean(this.audio.canPlayType('application/x-mpegURL'));

    const triggerPlay = () => {
      const playPromise = this.audio.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch((err) => {
          if (err?.name === 'AbortError') return;
          if (err?.name === 'NotAllowedError') {
            this.statusText = '浏览器拦截自动播放，请轻点播放按钮';
            this._emit('statechange', this._getStateSnapshot());
          } else {
            this._handlePlaybackFailure(track);
          }
        });
      }
    };

    try {
      if (isHls && !canNativeHls && typeof window !== 'undefined' && window.Hls && window.Hls.isSupported()) {
        const hls = new window.Hls({ enableWorker: true, lowLatencyMode: false });
        this.hls = hls;
        hls.on(window.Hls.Events.MANIFEST_PARSED, () => {
          if (this.hls === hls && track === this.currentTrack) triggerPlay();
        });
        hls.on(window.Hls.Events.ERROR, (_ev, data) => {
          if (data?.fatal && this.hls === hls && track === this.currentTrack) {
            this._destroyHls();
            this._handlePlaybackFailure(track);
          }
        });
        hls.loadSource(streamUrl);
        hls.attachMedia(this.audio);
        return;
      }

      this.audio.src = streamUrl;
      this.audio.load();
      triggerPlay();
    } catch {
      this._handlePlaybackFailure(track);
    }
  }

  async switchCandidate(candidate) {
    const track = this.currentTrack;
    if (!track || !candidate?.url) return;
    const key = this._trackKey(track);
    const existing = this.getCachedResolution(track);
    if (existing) {
      let idx = existing.candidates.findIndex((c) => c.url === candidate.url);
      if (idx < 0) {
        existing.candidates.unshift(candidate);
        idx = 0;
      }
      existing.activeCandidateIdx = idx;
      existing.best = candidate;
      existing.ts = Date.now();
    } else {
      this.resolvedCache.set(key, {
        ts: Date.now(),
        best: candidate,
        candidates: [candidate],
        activeCandidateIdx: 0,
      });
    }
    await this._playAtOrderPos(this.orderPos, { forcedCandidate: candidate });
  }

  async _handlePlaybackFailure(track) {
    if (!track || track !== this.currentTrack) return;
    const cached = this.getCachedResolution(track);

    // Try next candidate from the same resolution first
    if (cached && cached.activeCandidateIdx + 1 < cached.candidates.length) {
      cached.activeCandidateIdx += 1;
      const fallbackCand = cached.candidates[cached.activeCandidateIdx];
      this.statusText = `切换备用源：${fallbackCand.sourceLabel}`;
      this._emit('statechange', this._getStateSnapshot());
      this._startAudioUrl(fallbackCand.url, track);
      return;
    }

    // Retry a fresh multi-source resolve once (handles expired stream URLs)
    if (this.errorRetryCount < 1) {
      this.errorRetryCount += 1;
      this.statusText = '当前音频流失效，正在重新匹配…';
      this._emit('statechange', this._getStateSnapshot());
      const fresh = await this.resolveTrack(track, { force: true, allCandidates: true });
      if (fresh?.candidates?.length && track === this.currentTrack) {
        const alt = fresh.candidates.find((c) => c.url !== this.audio.src) || fresh.candidates[0];
        this.currentResolution = fresh;
        this.statusText = `${alt.sourceLabel} · ${alt.quality || 'AUDIO'}`;
        this._emit('statechange', this._getStateSnapshot());
        this._startAudioUrl(alt.url, track);
        return;
      }
    }

    this.statusText = '当前歌曲播放失败，自动跳到下一首';
    this._emit('error', { track, message: `《${track.title}》播放失败，已尝试切换下一首` });
    this._emit('statechange', this._getStateSnapshot());

    if (this.order.length > 1) {
      setTimeout(() => {
        if (track === this.currentTrack) this.next({ fromAutoSkip: true });
      }, 900);
    }
  }

  _preResolveLookahead() {
    if (!this.order.length) return;
    const lookaheadPositions = [];
    for (let offset = 1; offset <= 2; offset++) {
      const nextPos = this.orderPos + offset;
      if (nextPos < this.order.length) {
        lookaheadPositions.push(nextPos);
      } else if (this.repeatMode === 'all' && this.order.length > 1) {
        lookaheadPositions.push(nextPos % this.order.length);
      }
    }

    for (const pos of lookaheadPositions) {
      const track = this.tracks[this.order[pos]];
      if (track && !this.getCachedResolution(track)) {
        // Stagger gently so we don't spike Worker rate limits
        setTimeout(() => {
          this.resolveTrack(track).catch(() => {});
        }, 450 * (lookaheadPositions.indexOf(pos) + 1));
      }
    }
  }

  async _enrichArtwork(track) {
    if (!track || track.cover) return;
    const art = await fetchTrackArtwork(track);
    if (art) {
      track.cover = art;
      if (track === this.currentTrack) {
        this._updateMediaSessionMetadata(track);
        this._emit('artworkupdate', { track, cover: art });
      }
    }
  }

  togglePlayPause() {
    if (!this.currentTrack) {
      if (this.tracks.length) this.playIndex(0);
      return;
    }
    if (this.audio.paused) {
      if (!this.audio.src) {
        this._playAtOrderPos(this.orderPos);
      } else {
        this.audio.play().catch(() => {
          this._playAtOrderPos(this.orderPos);
        });
      }
    } else {
      this.audio.pause();
    }
  }

  next({ fromEnded = false, fromAutoSkip = false } = {}) {
    if (!this.order.length) return;

    if (fromEnded && this.sleepAfterTrack) {
      this.cancelSleepTimer();
      this.audio.pause();
      this.statusText = '定时关闭已生效';
      this._emit('statechange', this._getStateSnapshot());
      return;
    }

    if (fromEnded && this.repeatMode === 'one' && !fromAutoSkip) {
      this.audio.currentTime = 0;
      this.audio.play().catch(() => {});
      return;
    }

    let nextPos = this.orderPos + 1;
    if (nextPos >= this.order.length) {
      if (this.repeatMode === 'all' || !fromEnded) {
        nextPos = 0;
      } else {
        this.audio.pause();
        this._emit('statechange', this._getStateSnapshot());
        return;
      }
    }
    this._playAtOrderPos(nextPos, { fromEnded });
  }

  prev() {
    if (!this.order.length) return;
    if (this.audio.currentTime > 4) {
      this.audio.currentTime = 0;
      return;
    }
    const prevPos = this.orderPos - 1 < 0 ? this.order.length - 1 : this.orderPos - 1;
    this._playAtOrderPos(prevPos);
  }

  seekTo(seconds) {
    if (!Number.isFinite(seconds) || !Number.isFinite(this.audio.duration)) return;
    const clamped = Math.max(0, Math.min(seconds, this.audio.duration));
    this.audio.currentTime = clamped;
    this._syncMediaSessionPosition(true);
    this._emit('timeupdate', {
      currentTime: clamped,
      duration: this.audio.duration,
    });
  }

  setSleepTimer(minutes) {
    this.cancelSleepTimer();
    if (minutes === 'track') {
      this.sleepAfterTrack = true;
      this._emit('sleepchange', { mode: 'track', remainingMs: 0 });
      return;
    }
    const mins = Number(minutes);
    if (!mins || mins <= 0) {
      this._emit('sleepchange', { mode: 'off', remainingMs: 0 });
      return;
    }
    this.sleepEndAt = Date.now() + mins * 60 * 1000;
    this.sleepTimerId = setInterval(() => {
      const rem = this.sleepEndAt - Date.now();
      if (rem <= 0) {
        this.cancelSleepTimer();
        this.audio.pause();
        this.statusText = '定时关闭已停止播放';
        this._emit('statechange', this._getStateSnapshot());
      } else {
        this._emit('sleepchange', { mode: 'timer', remainingMs: rem });
      }
    }, 1000);
    this._emit('sleepchange', { mode: 'timer', remainingMs: mins * 60 * 1000 });
  }

  cancelSleepTimer() {
    if (this.sleepTimerId) {
      clearInterval(this.sleepTimerId);
      this.sleepTimerId = null;
    }
    this.sleepEndAt = 0;
    this.sleepAfterTrack = false;
    this._emit('sleepchange', { mode: 'off', remainingMs: 0 });
  }

  _bindAudioEvents() {
    this.audio.addEventListener('play', () => {
      if ('mediaSession' in navigator) {
        navigator.mediaSession.playbackState = 'playing';
      }
      this._syncMediaSessionPosition(true);
      this._emit('statechange', this._getStateSnapshot());
    });

    this.audio.addEventListener('playing', () => {
      this._preResolveLookahead();
      this._emit('statechange', this._getStateSnapshot());
    });

    this.audio.addEventListener('pause', () => {
      if ('mediaSession' in navigator) {
        navigator.mediaSession.playbackState = 'paused';
      }
      this._syncMediaSessionPosition(true);
      this._emit('statechange', this._getStateSnapshot());
    });

    this.audio.addEventListener('waiting', () => {
      this._emit('buffering', { buffering: true });
    });

    this.audio.addEventListener('canplay', () => {
      this._emit('buffering', { buffering: false });
      this._syncMediaSessionPosition(true);
    });

    this.audio.addEventListener('timeupdate', () => {
      this._syncMediaSessionPosition(false);
      this._emit('timeupdate', {
        currentTime: this.audio.currentTime || 0,
        duration: Number.isFinite(this.audio.duration) ? this.audio.duration : (this.currentTrack?.durationMs || 0) / 1000,
      });
    });

    this.audio.addEventListener('loadedmetadata', () => {
      this._syncMediaSessionPosition(true);
      this._emit('timeupdate', {
        currentTime: this.audio.currentTime || 0,
        duration: Number.isFinite(this.audio.duration) ? this.audio.duration : 0,
      });
    });

    // Synchronous background advance on ended!
    this.audio.addEventListener('ended', () => {
      this.next({ fromEnded: true });
    });

    this.audio.addEventListener('error', () => {
      if (this.currentTrack && this.audio.src) {
        this._handlePlaybackFailure(this.currentTrack);
      }
    });
  }

  _setupMediaSessionHandlers() {
    if (!('mediaSession' in navigator)) return;
    const safeHandler = (action, fn) => {
      try {
        navigator.mediaSession.setActionHandler(action, fn);
      } catch {
        // Not all browsers support every action
      }
    };

    safeHandler('play', () => this.togglePlayPause());
    safeHandler('pause', () => this.audio.pause());
    safeHandler('previoustrack', () => this.prev());
    safeHandler('nexttrack', () => this.next());
    safeHandler('stop', () => {
      this.audio.pause();
      this.audio.currentTime = 0;
    });
    safeHandler('seekbackward', (details) => {
      const offset = details?.seekOffset || 10;
      this.seekTo((this.audio.currentTime || 0) - offset);
    });
    safeHandler('seekforward', (details) => {
      const offset = details?.seekOffset || 10;
      this.seekTo((this.audio.currentTime || 0) + offset);
    });
    safeHandler('seekto', (details) => {
      if (typeof details?.seekTime === 'number') {
        this.seekTo(details.seekTime);
      }
    });
  }

  _updateMediaSessionMetadata(track) {
    if (!('mediaSession' in navigator) || !track) return;
    const coverUrl = track.cover || this.playlist?.cover || new URL('./icons/icon-512.png', window.location.href).href;
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title || 'SpotWave',
        artist: track.artist || 'Unknown Artist',
        album: this.playlist?.name || 'SpotWave',
        artwork: [
          { src: coverUrl, sizes: '192x192', type: 'image/png' },
          { src: coverUrl, sizes: '512x512', type: 'image/png' },
        ],
      });
    } catch {
      // Ignore metadata errors on older webviews
    }
  }

  _syncMediaSessionPosition(force = false) {
    if (!('mediaSession' in navigator) || typeof navigator.mediaSession.setPositionState !== 'function') return;
    const now = Date.now();
    if (!force && now - this._lastPositionSync < 3000) return;

    const duration = this.audio.duration;
    const position = this.audio.currentTime;
    if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(position)) return;

    this._lastPositionSync = now;
    try {
      navigator.mediaSession.setPositionState({
        duration,
        playbackRate: this.audio.playbackRate || 1,
        position: Math.max(0, Math.min(position, duration)),
      });
    } catch {
      // Guard against Safari throwing on transient state
    }
  }

  _getStateSnapshot() {
    const activeCand = this.currentResolution
      ? this.currentResolution.candidates[this.currentResolution.activeCandidateIdx] || this.currentResolution.best
      : null;
    return {
      isPlaying: this.isPlaying,
      isResolving: this.isResolving,
      track: this.currentTrack,
      index: this.currentTrackIndex,
      statusText: this.statusText,
      activeSource: activeCand,
      shuffle: this.shuffle,
      repeatMode: this.repeatMode,
    };
  }
}
