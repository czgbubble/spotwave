import {
  SOURCE_OPTIONS,
  SAMPLE_PLAYLISTS,
  loadSettings,
  saveSettings,
  testWorkerHealth,
  importSpotifyLink,
  fetchTrackLyrics,
} from './spotify-client.js';
import { SpotWaveAudioEngine } from './audio-engine.js';

const PLAYLISTS_STORAGE_KEY = 'spotwave_playlists_v1';
const ACTIVE_PLAYLIST_KEY = 'spotwave_active_playlist_v1';

const audioEl = document.getElementById('audio-engine');
const engine = new SpotWaveAudioEngine(audioEl);

const state = {
  playlists: loadSavedPlaylists(),
  activePlaylistId: localStorage.getItem(ACTIVE_PLAYLIST_KEY) || '',
  filterQuery: '',
  isSeeking: false,
  showingLyrics: false,
  currentLyrics: null, // { trackId, synced, lines }
  activeLyricIdx: -1,
  sourceModalTrack: null,
};

// DOM references
const els = {
  workerPill: document.getElementById('btn-open-settings'),
  workerDot: document.getElementById('worker-status-dot'),
  workerLabel: document.getElementById('worker-status-label'),
  workerHintBtn: document.getElementById('btn-worker-hint'),

  importForm: document.getElementById('import-form'),
  urlInput: document.getElementById('spotify-url-input'),
  pasteBtn: document.getElementById('btn-paste-url'),
  importSubmitBtn: document.getElementById('btn-import-submit'),
  importError: document.getElementById('import-error'),
  sampleChips: document.getElementById('sample-chips'),

  savedSection: document.getElementById('saved-playlists-section'),
  savedCount: document.getElementById('saved-count'),
  savedStrip: document.getElementById('saved-playlists-strip'),

  emptyState: document.getElementById('empty-state'),
  playlistView: document.getElementById('playlist-view'),
  playlistAmbient: document.getElementById('playlist-ambient-bg'),
  playlistCover: document.getElementById('playlist-cover'),
  playlistTypeTag: document.getElementById('playlist-type-tag'),
  playlistTitle: document.getElementById('playlist-title'),
  playlistSubtitle: document.getElementById('playlist-subtitle'),
  playlistTruncatedNote: document.getElementById('playlist-truncated-note'),
  playAllBtn: document.getElementById('btn-play-all'),
  shuffleAllBtn: document.getElementById('btn-shuffle-all'),
  refreshPlaylistBtn: document.getElementById('btn-refresh-playlist'),
  deletePlaylistBtn: document.getElementById('btn-delete-playlist'),
  trackFilterInput: document.getElementById('track-filter-input'),
  tracklistCountLabel: document.getElementById('tracklist-count-label'),
  trackList: document.getElementById('track-list'),

  miniPlayer: document.getElementById('mini-player'),
  miniProgressFill: document.getElementById('mini-progress-fill'),
  expandPlayerBtn: document.getElementById('btn-expand-player'),
  miniCover: document.getElementById('mini-cover'),
  miniTitle: document.getElementById('mini-title'),
  miniSubtitle: document.getElementById('mini-subtitle'),
  miniPlayBtn: document.getElementById('btn-mini-play'),
  miniIconPlay: document.getElementById('mini-icon-play'),
  miniIconPause: document.getElementById('mini-icon-pause'),
  miniSpinner: document.getElementById('mini-spinner'),
  miniNextBtn: document.getElementById('btn-mini-next'),

  playerSheet: document.getElementById('player-sheet'),
  sheetAmbient: document.getElementById('sheet-ambient-bg'),
  closeSheetBtn: document.getElementById('btn-close-sheet'),
  sheetPlaylistName: document.getElementById('sheet-playlist-name'),
  sheetSourceTopBtn: document.getElementById('btn-sheet-source-top'),
  stageArtworkView: document.getElementById('stage-artwork-view'),
  stageLyricsView: document.getElementById('stage-lyrics-view'),
  lyricsContainer: document.getElementById('lyrics-container'),
  sheetCover: document.getElementById('sheet-cover'),
  sheetTitle: document.getElementById('sheet-title'),
  sheetArtist: document.getElementById('sheet-artist'),
  sheetSourceBadgeBtn: document.getElementById('btn-sheet-source-badge'),
  sheetSourceText: document.getElementById('sheet-source-text'),
  seekSlider: document.getElementById('seek-slider'),
  timeCurrent: document.getElementById('time-current'),
  timeDuration: document.getElementById('time-duration'),
  shuffleBtn: document.getElementById('btn-shuffle'),
  prevBtn: document.getElementById('btn-prev'),
  playPauseBtn: document.getElementById('btn-play-pause'),
  sheetIconPlay: document.getElementById('sheet-icon-play'),
  sheetIconPause: document.getElementById('sheet-icon-pause'),
  sheetSpinner: document.getElementById('sheet-spinner'),
  nextBtn: document.getElementById('btn-next'),
  repeatBtn: document.getElementById('btn-repeat'),
  repeatOneBadge: document.getElementById('repeat-one-badge'),
  toggleLyricsBtn: document.getElementById('btn-toggle-lyrics'),
  openSourceModalBtn: document.getElementById('btn-open-source-modal'),
  openSleepModalBtn: document.getElementById('btn-open-sleep-modal'),
  sleepBtnLabel: document.getElementById('sleep-btn-label'),
  openSpotifyExtBtn: document.getElementById('btn-open-spotify-ext'),

  settingsModal: document.getElementById('settings-modal'),
  workerUrlInput: document.getElementById('worker-url-input'),
  testWorkerBtn: document.getElementById('btn-test-worker'),
  workerTestResult: document.getElementById('worker-test-result'),
  preferredSourceSelect: document.getElementById('preferred-source-select'),
  copyWorkerCodeBtn: document.getElementById('btn-copy-worker-code'),

  sourceModal: document.getElementById('source-modal'),
  sourceModalTrack: document.getElementById('source-modal-track'),
  sourceFilterPills: document.getElementById('source-filter-pills'),
  sourceCandidatesList: document.getElementById('source-candidates-list'),

  sleepModal: document.getElementById('sleep-modal'),
  sleepOptions: document.getElementById('sleep-options'),

  toast: document.getElementById('toast'),
};

/* =========================================================================
 * Persistence Helpers
 * ========================================================================= */

function loadSavedPlaylists() {
  try {
    const raw = localStorage.getItem(PLAYLISTS_STORAGE_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

function savePlaylists() {
  try {
    localStorage.setItem(PLAYLISTS_STORAGE_KEY, JSON.stringify(state.playlists.slice(0, 20)));
    localStorage.setItem(ACTIVE_PLAYLIST_KEY, state.activePlaylistId || '');
  } catch {
    // Ignore storage quota errors
  }
}

function getActivePlaylist() {
  if (!state.playlists.length) return null;
  return state.playlists.find((p) => p.id === state.activePlaylistId) || state.playlists[0];
}

/* =========================================================================
 * Formatting & UI Helpers
 * ========================================================================= */

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const s = Math.floor(seconds);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}

let toastTimer = null;
function showToast(msg, duration = 2600) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), duration);
}

function setImportLoading(loading) {
  els.importSubmitBtn.disabled = loading;
  els.importSubmitBtn.querySelector('.btn-label').textContent = loading ? '解析中…' : '导入';
  els.importSubmitBtn.querySelector('.spinner').classList.toggle('hidden', !loading);
}

function showImportError(msg) {
  if (!msg) {
    els.importError.classList.add('hidden');
    els.importError.textContent = '';
  } else {
    els.importError.textContent = msg;
    els.importError.classList.remove('hidden');
  }
}

/* =========================================================================
 * Initialization
 * ========================================================================= */

function init() {
  renderSampleChips();
  initSettingsUI();
  bindUIEvents();
  bindEngineEvents();
  registerServiceWorker();

  const active = getActivePlaylist();
  if (active) {
    state.activePlaylistId = active.id;
    engine.loadPlaylist(active, { autoPlay: false });
  }
  renderSavedPlaylists();
  renderActivePlaylist();
  refreshWorkerStatusQuietly();

  // Support deep-linking via ?playlist=<spotify_url>
  const urlParams = new URLSearchParams(window.location.search);
  const sharedUrl = urlParams.get('playlist') || urlParams.get('url');
  if (sharedUrl) {
    els.urlInput.value = sharedUrl;
    handleImport(sharedUrl);
  }
}

function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
}

function renderSampleChips() {
  for (const item of SAMPLE_PLAYLISTS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'sample-chip';
    btn.textContent = item.label;
    btn.addEventListener('click', () => {
      els.urlInput.value = item.url;
      handleImport(item.url);
    });
    els.sampleChips.appendChild(btn);
  }
}

function initSettingsUI() {
  const settings = loadSettings();
  els.workerUrlInput.value = settings.workerUrl;
  els.preferredSourceSelect.innerHTML = '';
  for (const opt of SOURCE_OPTIONS) {
    const el = document.createElement('option');
    el.value = opt.id;
    el.textContent = `${opt.label} — ${opt.desc}`;
    if (opt.id === settings.preferredSource) el.selected = true;
    els.preferredSourceSelect.appendChild(el);
  }
  updateWorkerBadge(Boolean(settings.workerUrl), null);
}

function updateWorkerBadge(configured, latencyMs) {
  if (!configured) {
    els.workerDot.className = 'status-dot dot-warn';
    els.workerLabel.textContent = '配置 Worker';
    els.workerHintBtn.classList.remove('hidden');
    return;
  }
  els.workerHintBtn.classList.add('hidden');
  if (latencyMs === false) {
    els.workerDot.className = 'status-dot dot-warn';
    els.workerLabel.textContent = 'Worker 异常';
  } else if (typeof latencyMs === 'number') {
    els.workerDot.className = 'status-dot dot-ok';
    els.workerLabel.textContent = `Worker · ${latencyMs}ms`;
  } else {
    els.workerDot.className = 'status-dot dot-ok';
    els.workerLabel.textContent = 'Worker 已配置';
  }
}

async function refreshWorkerStatusQuietly() {
  const { workerUrl } = loadSettings();
  if (!workerUrl) return;
  try {
    const res = await testWorkerHealth(workerUrl);
    updateWorkerBadge(true, res.latencyMs);
  } catch {
    updateWorkerBadge(true, false);
  }
}

/* =========================================================================
 * Playlist Import & Rendering
 * ========================================================================= */

async function handleImport(rawUrl) {
  showImportError('');
  const cleaned = String(rawUrl || '').trim();
  if (!cleaned) {
    showImportError('请粘贴 Spotify 公开歌单、专辑或单曲链接。');
    return;
  }

  setImportLoading(true);
  try {
    const playlist = await importSpotifyLink(cleaned);
    playlist.importedAt = Date.now();

    const existingIdx = state.playlists.findIndex((p) => p.id === playlist.id);
    if (existingIdx >= 0) {
      state.playlists[existingIdx] = playlist;
    } else {
      state.playlists.unshift(playlist);
    }

    state.activePlaylistId = playlist.id;
    state.filterQuery = '';
    els.trackFilterInput.value = '';
    savePlaylists();

    engine.loadPlaylist(playlist, { autoPlay: false });
    renderSavedPlaylists();
    renderActivePlaylist();
    showToast(`已导入《${playlist.name}》（共 ${playlist.tracks.length} 首）`);
  } catch (err) {
    showImportError(err?.message || '歌单导入失败，请检查链接是否为公开歌单');
  } finally {
    setImportLoading(false);
  }
}

function renderSavedPlaylists() {
  if (!state.playlists.length) {
    els.savedSection.classList.add('hidden');
    return;
  }
  els.savedSection.classList.remove('hidden');
  els.savedCount.textContent = String(state.playlists.length);
  els.savedStrip.innerHTML = '';

  const active = getActivePlaylist();
  for (const pl of state.playlists) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `saved-pill${active && pl.id === active.id ? ' active' : ''}`;
    btn.setAttribute('role', 'listitem');
    btn.innerHTML = `
      <img class="saved-pill-cover" src="${escapeAttr(pl.cover || './icons/icon-192.png')}" alt="" loading="lazy" />
      <div class="saved-pill-text">
        <div class="saved-pill-name">${escapeHtml(pl.name)}</div>
        <div class="saved-pill-count">${pl.tracks.length} 首曲目</div>
      </div>
    `;
    btn.addEventListener('click', () => {
      state.activePlaylistId = pl.id;
      state.filterQuery = '';
      els.trackFilterInput.value = '';
      savePlaylists();
      if (engine.playlist?.id !== pl.id) {
        engine.loadPlaylist(pl, { autoPlay: false });
      }
      renderSavedPlaylists();
      renderActivePlaylist();
    });
    els.savedStrip.appendChild(btn);
  }
}

function renderActivePlaylist() {
  const pl = getActivePlaylist();
  if (!pl) {
    els.playlistView.classList.add('hidden');
    els.emptyState.classList.remove('hidden');
    return;
  }

  els.emptyState.classList.add('hidden');
  els.playlistView.classList.remove('hidden');

  const coverSrc = pl.cover || './icons/icon-512.png';
  els.playlistCover.src = coverSrc;
  els.playlistAmbient.style.backgroundImage = `url("${coverSrc}")`;
  els.playlistTypeTag.textContent = (pl.type || 'playlist').toUpperCase();
  els.playlistTitle.textContent = pl.name;
  els.playlistSubtitle.textContent = [pl.subtitle, `${pl.tracks.length} 首曲目`].filter(Boolean).join(' · ');
  els.playlistTruncatedNote.classList.toggle('hidden', !pl.maybeTruncated);

  renderTrackList(pl);
}

function renderTrackList(pl) {
  const q = state.filterQuery.trim().toLowerCase();
  const tracks = pl.tracks || [];
  const filtered = tracks
    .map((track, origIdx) => ({ track, origIdx }))
    .filter(({ track }) => {
      if (!q) return true;
      return (
        (track.title || '').toLowerCase().includes(q) ||
        (track.artist || '').toLowerCase().includes(q)
      );
    });

  els.tracklistCountLabel.textContent = q ? `匹配 ${filtered.length} / ${tracks.length} 首` : `共 ${tracks.length} 首`;
  els.trackList.innerHTML = '';

  const curPlMatches = engine.playlist?.id === pl.id;
  const activeTrackIdx = curPlMatches ? engine.currentTrackIndex : -1;
  const playing = engine.isPlaying;

  for (const { track, origIdx } of filtered) {
    const isActive = origIdx === activeTrackIdx;
    const cached = engine.getCachedResolution(track);
    const activeCand = cached ? cached.candidates[cached.activeCandidateIdx] || cached.best : null;

    const row = document.createElement('div');
    row.className = `track-row${isActive ? ' active' : ''}`;
    row.setAttribute('role', 'listitem');
    row.dataset.index = String(origIdx);

    const indexHtml = isActive
      ? `<span class="eq-bars${playing ? '' : ' paused'}" aria-hidden="true"><span></span><span></span><span></span></span>`
      : String(origIdx + 1);

    const sourceBadgeHtml = activeCand
      ? `<span class="track-source-chip${activeCand.isPreview ? ' preview' : ''}">${escapeHtml(activeCand.sourceLabel)}</span>`
      : '';

    row.innerHTML = `
      <div class="track-index">${indexHtml}</div>
      <div class="track-main">
        <div class="track-title-line">
          <span class="track-name">${escapeHtml(track.title)}</span>
          ${track.explicit ? '<span class="explicit-tag">E</span>' : ''}
        </div>
        <div class="track-sub-line">
          <span class="track-artist">${escapeHtml(track.artist || '未知歌手')}</span>
          ${sourceBadgeHtml}
        </div>
      </div>
      <div class="track-right">
        <span class="track-duration">${formatTime((track.durationMs || 0) / 1000)}</span>
        <button class="track-switch-btn" type="button" aria-label="切换音源">换源</button>
      </div>
    `;

    row.addEventListener('click', (e) => {
      if (e.target.closest('.track-switch-btn')) return;
      if (engine.playlist?.id !== pl.id) {
        engine.loadPlaylist(pl, { autoPlay: true, startIndex: origIdx });
      } else if (isActive) {
        engine.togglePlayPause();
      } else {
        engine.playIndex(origIdx);
      }
    });

    row.querySelector('.track-switch-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      if (engine.playlist?.id !== pl.id) {
        engine.loadPlaylist(pl, { autoPlay: false, startIndex: origIdx });
      }
      openSourceModalForTrack(track, origIdx);
    });

    els.trackList.appendChild(row);
  }
}

/* =========================================================================
 * Player UI Sync (Mini Player + Full-Screen Sheet + Lyrics)
 * ========================================================================= */

function syncPlayerUI() {
  const track = engine.currentTrack;
  if (!track) {
    els.miniPlayer.classList.add('hidden');
    return;
  }

  els.miniPlayer.classList.remove('hidden');

  const coverUrl = track.cover || engine.playlist?.cover || './icons/icon-512.png';
  const playing = engine.isPlaying;
  const resolving = engine.isResolving;

  // Mini player
  els.miniCover.src = coverUrl;
  els.miniTitle.textContent = track.title;
  els.miniSubtitle.textContent = resolving
    ? '正在匹配免费音源…'
    : [track.artist, engine.statusText].filter(Boolean).join(' · ');

  els.miniIconPlay.classList.toggle('hidden', playing || resolving);
  els.miniIconPause.classList.toggle('hidden', !playing || resolving);
  els.miniSpinner.classList.toggle('hidden', !resolving);

  // Full-screen sheet
  els.sheetPlaylistName.textContent = engine.playlist?.name || 'SpotWave';
  els.sheetCover.src = coverUrl;
  els.sheetAmbient.style.backgroundImage = `url("${coverUrl}")`;
  els.sheetTitle.textContent = track.title;
  els.sheetArtist.textContent = track.artist || '未知歌手';
  els.sheetSourceText.textContent = engine.statusText || '准备中';

  els.sheetIconPlay.classList.toggle('hidden', playing || resolving);
  els.sheetIconPause.classList.toggle('hidden', !playing || resolving);
  els.sheetSpinner.classList.toggle('hidden', !resolving);

  els.shuffleBtn.classList.toggle('active', engine.shuffle);
  els.repeatBtn.classList.toggle('active', engine.repeatMode !== 'off');
  els.repeatOneBadge.classList.toggle('hidden', engine.repeatMode !== 'one');

  if (track.id && !track.id.startsWith('sp_')) {
    els.openSpotifyExtBtn.href = `https://open.spotify.com/track/${track.id}`;
  } else {
    els.openSpotifyExtBtn.href = engine.playlist?.sourceUrl || 'https://open.spotify.com';
  }

  const activePl = getActivePlaylist();
  if (activePl) renderTrackList(activePl);
}

function updateProgressUI(currentTime, duration) {
  const safeDur = Number.isFinite(duration) && duration > 0 ? duration : 0;
  const pct = safeDur > 0 ? Math.min(100, (currentTime / safeDur) * 100) : 0;

  els.miniProgressFill.style.width = `${pct}%`;

  if (!state.isSeeking) {
    els.seekSlider.max = String(safeDur || 100);
    els.seekSlider.value = String(currentTime || 0);
    els.timeCurrent.textContent = formatTime(currentTime);
    els.timeDuration.textContent = formatTime(safeDur);
  }

  if (state.showingLyrics && state.currentLyrics?.synced) {
    syncActiveLyricLine(currentTime);
  }
}

async function loadLyricsForCurrentTrack() {
  const track = engine.currentTrack;
  if (!track) return;
  if (state.currentLyrics?.trackId === track.id) {
    renderLyricsView();
    return;
  }

  els.lyricsContainer.innerHTML = '<p class="lyrics-placeholder">正在从 LRCLIB 获取歌词…</p>';
  const data = await fetchTrackLyrics(track);
  if (engine.currentTrack?.id !== track.id) return;

  state.currentLyrics = data
    ? { trackId: track.id, synced: data.synced, lines: data.lines }
    : { trackId: track.id, synced: false, lines: [] };
  state.activeLyricIdx = -1;
  renderLyricsView();
}

function renderLyricsView() {
  const lyr = state.currentLyrics;
  if (!lyr || !lyr.lines.length) {
    els.lyricsContainer.innerHTML = '<p class="lyrics-placeholder">暂未找到该曲目的同步歌词</p>';
    return;
  }
  els.lyricsContainer.innerHTML = '';
  lyr.lines.forEach((line, idx) => {
    const p = document.createElement('p');
    p.className = 'lyric-line';
    p.dataset.idx = String(idx);
    p.textContent = line.text;
    if (lyr.synced && line.time >= 0) {
      p.addEventListener('click', () => engine.seekTo(line.time));
    }
    els.lyricsContainer.appendChild(p);
  });
  if (lyr.synced) syncActiveLyricLine(audioEl.currentTime || 0);
}

function syncActiveLyricLine(currentTime) {
  const lyr = state.currentLyrics;
  if (!lyr || !lyr.synced || !lyr.lines.length) return;
  let idx = -1;
  for (let i = 0; i < lyr.lines.length; i++) {
    if (currentTime >= lyr.lines[i].time - 0.15) idx = i;
    else break;
  }
  if (idx === state.activeLyricIdx) return;
  state.activeLyricIdx = idx;

  const nodes = els.lyricsContainer.querySelectorAll('.lyric-line');
  nodes.forEach((n, i) => n.classList.toggle('active', i === idx));
  if (idx >= 0 && nodes[idx]) {
    nodes[idx].scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
}

/* =========================================================================
 * Switch Source Modal
 * ========================================================================= */

async function openSourceModalForTrack(track, trackIndex) {
  state.sourceModalTrack = { track, trackIndex };
  els.sourceModalTrack.textContent = `${track.title} — ${track.artist || '未知歌手'}`;
  els.sourceModal.classList.remove('hidden');

  renderSourceFilterPills('auto');
  await searchSourcesForModal('auto', true);
}

function renderSourceFilterPills(selectedId) {
  els.sourceFilterPills.innerHTML = '';
  for (const opt of SOURCE_OPTIONS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `source-filter-pill${opt.id === selectedId ? ' active' : ''}`;
    btn.textContent = opt.label.replace('（推荐）', '');
    btn.addEventListener('click', () => {
      renderSourceFilterPills(opt.id);
      searchSourcesForModal(opt.id, opt.id === 'auto');
    });
    els.sourceFilterPills.appendChild(btn);
  }
}

async function searchSourcesForModal(sourceId, allCandidates) {
  const ctx = state.sourceModalTrack;
  if (!ctx) return;

  els.sourceCandidatesList.innerHTML = '<p class="field-hint">正在多音源搜索可播放音频流…</p>';

  const res = await engine.resolveTrack(ctx.track, {
    force: true,
    source: sourceId,
    allCandidates,
  });

  if (state.sourceModalTrack?.track !== ctx.track) return;

  if (!res || !res.candidates?.length) {
    els.sourceCandidatesList.innerHTML =
      '<p class="field-hint err">当前音源未返回匹配结果，请尝试点击上方其他音源标签，或在设置中配置 Cloudflare Worker。</p>';
    return;
  }

  els.sourceCandidatesList.innerHTML = '';
  const activeUrl = audioEl.src;

  for (const cand of res.candidates) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `candidate-item${activeUrl === cand.url ? ' current' : ''}`;
    const durText = cand.durationSec ? ` · ${formatTime(cand.durationSec)}` : '';
    btn.innerHTML = `
      <div class="candidate-main">
        <div class="candidate-title">${escapeHtml(cand.title || ctx.track.title)}</div>
        <div class="candidate-sub">${escapeHtml(cand.artist || ctx.track.artist)}${durText}</div>
      </div>
      <span class="candidate-badge">${escapeHtml(cand.sourceLabel)} · ${escapeHtml(cand.quality || 'AUDIO')}</span>
    `;
    btn.addEventListener('click', async () => {
      els.sourceModal.classList.add('hidden');
      if (engine.currentTrackIndex !== ctx.trackIndex) {
        await engine.playIndex(ctx.trackIndex, { forcedCandidate: cand });
      } else {
        await engine.switchCandidate(cand);
      }
      showToast(`已切换音源：${cand.sourceLabel}`);
    });
    els.sourceCandidatesList.appendChild(btn);
  }
}

/* =========================================================================
 * Event Bindings
 * ========================================================================= */

function bindEngineEvents() {
  engine.addEventListener('trackchange', () => {
    state.currentLyrics = null;
    syncPlayerUI();
    if (state.showingLyrics) loadLyricsForCurrentTrack();
  });

  engine.addEventListener('statechange', () => syncPlayerUI());
  engine.addEventListener('modechange', () => syncPlayerUI());
  engine.addEventListener('artworkupdate', () => syncPlayerUI());

  engine.addEventListener('trackresolved', () => {
    const pl = getActivePlaylist();
    if (pl) renderTrackList(pl);
  });

  engine.addEventListener('timeupdate', (e) => {
    updateProgressUI(e.detail.currentTime, e.detail.duration);
  });

  engine.addEventListener('error', (e) => {
    if (e.detail?.message) showToast(e.detail.message, 3200);
  });

  engine.addEventListener('sleepchange', (e) => {
    const { mode, remainingMs } = e.detail;
    if (mode === 'off') {
      els.sleepBtnLabel.textContent = '定时';
      els.openSleepModalBtn.classList.remove('active');
    } else if (mode === 'track') {
      els.sleepBtnLabel.textContent = '播完本首';
      els.openSleepModalBtn.classList.add('active');
    } else {
      const mins = Math.ceil(remainingMs / 60000);
      els.sleepBtnLabel.textContent = `${mins}分`;
      els.openSleepModalBtn.classList.add('active');
    }
  });
}

function bindUIEvents() {
  // Import form
  els.importForm.addEventListener('submit', (e) => {
    e.preventDefault();
    handleImport(els.urlInput.value);
  });

  els.pasteBtn.addEventListener('click', async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        els.urlInput.value = text.trim();
        els.urlInput.focus();
      } else {
        showToast('剪贴板为空');
      }
    } catch {
      els.urlInput.focus();
      showToast('请在输入框长按粘贴链接');
    }
  });

  // Playlist actions
  els.playAllBtn.addEventListener('click', () => {
    const pl = getActivePlaylist();
    if (!pl) return;
    if (engine.shuffle) engine.toggleShuffle();
    engine.loadPlaylist(pl, { autoPlay: true, startIndex: 0 });
  });

  els.shuffleAllBtn.addEventListener('click', () => {
    const pl = getActivePlaylist();
    if (!pl) return;
    if (!engine.shuffle) engine.toggleShuffle();
    const randStart = Math.floor(Math.random() * pl.tracks.length);
    engine.loadPlaylist(pl, { autoPlay: true, startIndex: randStart });
  });

  els.refreshPlaylistBtn.addEventListener('click', () => {
    const pl = getActivePlaylist();
    if (pl?.sourceUrl) handleImport(pl.sourceUrl);
  });

  els.deletePlaylistBtn.addEventListener('click', () => {
    const pl = getActivePlaylist();
    if (!pl) return;
    state.playlists = state.playlists.filter((p) => p.id !== pl.id);
    state.activePlaylistId = state.playlists[0]?.id || '';
    savePlaylists();
    renderSavedPlaylists();
    renderActivePlaylist();
    showToast('已从本地移除歌单');
  });

  els.trackFilterInput.addEventListener('input', (e) => {
    state.filterQuery = e.target.value;
    const pl = getActivePlaylist();
    if (pl) renderTrackList(pl);
  });

  // Mini player
  els.expandPlayerBtn.addEventListener('click', () => {
    els.playerSheet.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
  });

  els.miniPlayBtn.addEventListener('click', () => engine.togglePlayPause());
  els.miniNextBtn.addEventListener('click', () => engine.next());

  // Full-screen player sheet
  els.closeSheetBtn.addEventListener('click', () => {
    els.playerSheet.classList.add('hidden');
    document.body.style.overflow = '';
  });

  els.playPauseBtn.addEventListener('click', () => engine.togglePlayPause());
  els.prevBtn.addEventListener('click', () => engine.prev());
  els.nextBtn.addEventListener('click', () => engine.next());
  els.shuffleBtn.addEventListener('click', () => {
    const on = engine.toggleShuffle();
    showToast(on ? '已开启随机播放' : '已关闭随机播放');
  });
  els.repeatBtn.addEventListener('click', () => {
    const mode = engine.cycleRepeatMode();
    const map = { all: '列表循环', one: '单曲循环', off: '顺序播放' };
    showToast(map[mode]);
  });

  // Seek slider
  els.seekSlider.addEventListener('input', (e) => {
    state.isSeeking = true;
    els.timeCurrent.textContent = formatTime(Number(e.target.value));
  });
  els.seekSlider.addEventListener('change', (e) => {
    state.isSeeking = false;
    engine.seekTo(Number(e.target.value));
  });

  // Toggle artwork / lyrics
  const toggleLyrics = () => {
    state.showingLyrics = !state.showingLyrics;
    els.stageArtworkView.classList.toggle('hidden', state.showingLyrics);
    els.stageLyricsView.classList.toggle('hidden', !state.showingLyrics);
    els.toggleLyricsBtn.classList.toggle('active', state.showingLyrics);
    if (state.showingLyrics) loadLyricsForCurrentTrack();
  };
  els.toggleLyricsBtn.addEventListener('click', toggleLyrics);
  els.stageArtworkView.addEventListener('click', toggleLyrics);

  // Switch source buttons
  const openCurrentSourceModal = () => {
    if (!engine.currentTrack) return;
    openSourceModalForTrack(engine.currentTrack, engine.currentTrackIndex);
  };
  els.sheetSourceTopBtn.addEventListener('click', openCurrentSourceModal);
  els.sheetSourceBadgeBtn.addEventListener('click', openCurrentSourceModal);
  els.openSourceModalBtn.addEventListener('click', openCurrentSourceModal);

  // Sleep timer modal
  els.openSleepModalBtn.addEventListener('click', () => {
    els.sleepModal.classList.remove('hidden');
  });
  els.sleepOptions.querySelectorAll('.sleep-opt-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const val = btn.dataset.sleep;
      engine.setSleepTimer(val === 'track' ? 'track' : Number(val));
      els.sleepModal.classList.add('hidden');
      showToast(val === '0' ? '已关闭定时' : `已设置：${btn.textContent}`);
    });
  });

  // Settings modal
  const openSettings = () => {
    initSettingsUI();
    els.settingsModal.classList.remove('hidden');
  };
  els.workerPill.addEventListener('click', openSettings);
  els.workerHintBtn.addEventListener('click', openSettings);

  els.preferredSourceSelect.addEventListener('change', (e) => {
    saveSettings({ preferredSource: e.target.value });
    engine.clearCache();
    showToast('已更新默认优先音源');
  });

  els.testWorkerBtn.addEventListener('click', async () => {
    const raw = els.workerUrlInput.value.trim();
    if (!raw) {
      saveSettings({ workerUrl: '' });
      engine.clearCache();
      updateWorkerBadge(false, null);
      els.workerTestResult.className = 'field-hint';
      els.workerTestResult.textContent = '已清除 Worker 地址，将回退到浏览器直连模式。';
      return;
    }

    els.testWorkerBtn.disabled = true;
    els.workerTestResult.className = 'field-hint';
    els.workerTestResult.textContent = '正在连接 Worker 测速…';
    try {
      const res = await testWorkerHealth(raw);
      const saved = saveSettings({ workerUrl: raw });
      els.workerUrlInput.value = saved.workerUrl;
      engine.clearCache();
      updateWorkerBadge(true, res.latencyMs);
      els.workerTestResult.className = 'field-hint ok';
      els.workerTestResult.textContent = `连接成功（延迟 ${res.latencyMs}ms），已解锁全部免费音源与 iOS 音频流代理。`;
      showToast('Cloudflare Worker 配置成功');
    } catch (err) {
      updateWorkerBadge(true, false);
      els.workerTestResult.className = 'field-hint err';
      els.workerTestResult.textContent = `连接失败：${err?.message || '请确认地址正确且已部署 worker.js'}`;
    } finally {
      els.testWorkerBtn.disabled = false;
    }
  });

  els.copyWorkerCodeBtn.addEventListener('click', async () => {
    try {
      const resp = await fetch('./worker/worker.js');
      if (!resp.ok) throw new Error('无法读取 worker.js');
      const code = await resp.text();
      await navigator.clipboard.writeText(code);
      showToast('已复制 worker.js 完整代码，直接粘贴到 Cloudflare 即可部署');
    } catch {
      window.open('./worker/worker.js', '_blank', 'noopener');
      showToast('已在新标签打开 worker.js，请全选复制');
    }
  });

  // Generic modal close handlers
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById(btn.dataset.closeModal)?.classList.add('hidden');
    });
  });

  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) backdrop.classList.add('hidden');
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      document.querySelectorAll('.modal-backdrop').forEach((m) => m.classList.add('hidden'));
      els.playerSheet.classList.add('hidden');
      document.body.style.overflow = '';
    }
  });
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/'/g, '&#39;');
}

init();
