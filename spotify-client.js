/**
 * SpotWave Client:
 *   - Public Spotify playlist/album/track link parser (Option A only)
 *   - Built-in site-wide Cloudflare Worker backend (origin-whitelisted to https://czgbubble.github.io)
 *   - LRCLIB synced lyrics & iTunes artwork enrichment
 */

const SETTINGS_KEY = 'spotwave_settings_v2';
export const WORKER_BASE_URL = 'https://black-dream-3d8e.lanyan6459.workers.dev';

export const SOURCE_OPTIONS = [
  { id: 'auto', label: '自动优选（推荐）', desc: '按匹配度在多免费音源中自动切换' },
  { id: 'gd-netease', label: '网易云 · GD', desc: '华语 / 日语 / 欧美综合曲库' },
  { id: 'jiosaavn', label: 'JioSaavn', desc: '320k M4A 直链，欧美流行快且稳' },
  { id: 'gd-joox', label: 'JOOX · GD', desc: '港台 / 日韩 / 欧美曲库' },
  { id: 'gd-kuwo', label: '酷我 · GD', desc: '华语 / 经典流行补充源' },
  { id: 'gd-ytmusic', label: 'YT Music · GD', desc: 'YouTube Music 全球曲库' },
  { id: 'invidious', label: 'YouTube 音频 (Invidious)', desc: '公共实例提取 M4A 音轨' },
  { id: 'audius', label: 'Audius 开放源', desc: '独立音乐 / 电音 / Remix 直链' },
];

export const SAMPLE_PLAYLISTS = [
  {
    label: "Today's Top Hits",
    url: 'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M',
  },
  {
    label: 'Lo-Fi Beats',
    url: 'https://open.spotify.com/playlist/37i9dQZF1DWWQRwui0ExPn',
  },
];

export function loadSettings() {
  try {
    const raw = localStorage.getItem(SETTINGS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return {
      preferredSource: parsed.preferredSource || 'auto',
    };
  } catch {
    return { preferredSource: 'auto' };
  }
}

export function saveSettings(partial) {
  const merged = { ...loadSettings(), ...partial };
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged));
  return merged;
}

export function isAppleMobileOrSafari() {
  const ua = navigator.userAgent || '';
  const isIOS = /iPad|iPhone|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isSafari = /^((?!chrome|android).)*safari/i.test(ua);
  return isIOS || isSafari;
}

export function extractSpotifyUrlFromText(input) {
  const text = String(input || '').trim();
  if (!text) return '';
  const urlMatch = text.match(/https?:\/\/(?:open\.spotify\.com|spotify\.link|spoti\.fi|spotify\.app\.link)\/[^\s"'<>]+/i);
  if (urlMatch) return urlMatch[0];
  const uriMatch = text.match(/spotify:(?:playlist|album|track|artist):[A-Za-z0-9]{22}/i);
  if (uriMatch) return uriMatch[0];
  return text;
}

/**
 * Import a public Spotify playlist/album/track link via the site-wide Worker.
 */
export async function importSpotifyLink(rawInput) {
  const spotifyUrl = extractSpotifyUrlFromText(rawInput);
  if (!spotifyUrl) {
    throw new Error('请先粘贴 Spotify 公开歌单链接');
  }

  const resp = await fetch(`${WORKER_BASE_URL}/api/spotify?url=${encodeURIComponent(spotifyUrl)}`, {
    signal: AbortSignal.timeout(15000),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data?.error || `导入失败（HTTP ${resp.status}），请确认歌单已设为公开`);
  }
  return data;
}

/**
 * Resolve free full-length audio stream for a Spotify track.
 */
export async function resolveTrackAudio(track, options = {}) {
  const { preferredSource } = loadSettings();
  const source = options.source || preferredSource || 'auto';
  const allCandidates = Boolean(options.allCandidates);
  const prefer = isAppleMobileOrSafari() ? 'mp4' : 'any';
  const durationSec = Math.round((track.durationMs || 0) / 1000);

  const params = new URLSearchParams({
    title: track.title,
    artist: track.artist || '',
    duration: String(durationSec),
    source,
    prefer,
  });
  if (allCandidates) params.set('all', '1');

  try {
    const resp = await fetch(`${WORKER_BASE_URL}/api/resolve?${params.toString()}`, {
      signal: AbortSignal.timeout(16000),
    });
    if (resp.ok) {
      const data = await resp.json();
      if (data?.found && data?.best?.url) {
        return data;
      }
    }
  } catch {
    // Fall through to lightweight preview fallback
  }

  if (track.previewUrl) {
    const spCand = {
      url: track.previewUrl,
      title: track.title,
      artist: track.artist,
      durationSec: 30,
      source: 'spotify-preview',
      sourceLabel: 'Spotify 30s 试听',
      quality: 'MP3 30s',
      mime: 'audio/mpeg',
      isPreview: true,
      score: 5,
    };
    return { found: true, best: spCand, candidates: [spCand] };
  }

  return {
    found: false,
    best: null,
    candidates: [],
    message: '暂未匹配到可用免费音源，可点击「换源」手动尝试其他源',
  };
}

/**
 * Fetch synced or plain lyrics from keyless CORS-enabled LRCLIB.
 */
export async function fetchTrackLyrics(track) {
  const artist = (track.artist || '').split(',')[0].trim();
  const title = (track.title || '').replace(/\s*\(feat\.[^)]*\)/i, '').trim();
  const duration = Math.round((track.durationMs || 0) / 1000);

  try {
    const params = new URLSearchParams({
      track_name: title,
      artist_name: artist,
    });
    if (duration > 10) params.set('duration', String(duration));

    let resp = await fetch(`https://lrclib.net/api/get?${params.toString()}`, {
      signal: AbortSignal.timeout(5500),
    });

    let data = resp.ok ? await resp.json() : null;
    if (!data || (!data.syncedLyrics && !data.plainLyrics)) {
      const sResp = await fetch(
        `https://lrclib.net/api/search?q=${encodeURIComponent(`${title} ${artist}`.trim())}`,
        { signal: AbortSignal.timeout(5500) }
      );
      if (sResp.ok) {
        const list = await sResp.json();
        if (Array.isArray(list) && list.length) {
          data = list.find((x) => x.syncedLyrics) || list[0];
        }
      }
    }

    if (!data) return null;
    if (data.syncedLyrics) {
      return { synced: true, lines: parseLrc(data.syncedLyrics) };
    }
    if (data.plainLyrics) {
      return {
        synced: false,
        lines: data.plainLyrics
          .split('\n')
          .map((t) => ({ time: -1, text: t.trim() }))
          .filter((l) => l.text),
      };
    }
  } catch {
    // Lyrics are optional
  }
  return null;
}

export function parseLrc(lrcText) {
  const lines = [];
  const regex = /\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\]\s*(.*)/;
  for (const raw of String(lrcText || '').split('\n')) {
    const m = raw.match(regex);
    if (!m) continue;
    const min = Number(m[1]);
    const sec = Number(m[2]);
    const frac = m[3] ? Number(m[3].padEnd(3, '0')) / 1000 : 0;
    const text = m[4].trim();
    if (text) lines.push({ time: min * 60 + sec + frac, text });
  }
  return lines.sort((a, b) => a.time - b.time);
}

/**
 * Fetch hi-res cover art for a single track via iTunes Search API when Spotify embed only supplies playlist art.
 */
const artworkCache = new Map();

export async function fetchTrackArtwork(track) {
  const key = `${track.title}::${track.artist}`;
  if (artworkCache.has(key)) return artworkCache.get(key);
  try {
    const q = `${track.title} ${(track.artist || '').split(',')[0] || ''}`.trim();
    const resp = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(q)}&media=music&entity=song&limit=1`,
      { signal: AbortSignal.timeout(3500) }
    );
    if (resp.ok) {
      const json = await resp.json();
      const art = json?.results?.[0]?.artworkUrl100;
      if (art) {
        const hiRes = art.replace('100x100bb', '600x600bb');
        artworkCache.set(key, hiRes);
        return hiRes;
      }
    }
  } catch {
    // ignore
  }
  return '';
}
