/**
 * SpotWave Client:
 *   - Public Spotify playlist/album/track link parser (Option A only)
 *   - Built-in site-wide Cloudflare Worker backend (origin-whitelisted to https://czgbubble.github.io)
 *   - LRCLIB synced lyrics & iTunes artwork enrichment
 */

const SETTINGS_KEY = 'spotwave_settings_v2';
export const WORKER_BASE_URL = 'https://black-dream-3d8e.lanyan6459.workers.dev';

export const SOURCE_OPTIONS = [
  { id: 'auto', label: '自动优选（推荐）', desc: '6 大直连音源并发匹配原版全曲，自动过滤翻唱' },
  { id: 'netease', label: '网易云原版', desc: '华语 / 日语 / 欧美 320k 原版全曲（优先）' },
  { id: 'kuwo', label: '酷我直连', desc: '华语 / 流行完整 MP3（自动过滤试听）' },
  { id: 'kugou', label: '酷狗直连', desc: '免费完整 MP3 直链（华语 / 现场补位）' },
  { id: 'jiosaavn', label: 'JioSaavn', desc: '320k / 160k M4A 官方直链' },
  { id: 'soundcloud', label: 'SoundCloud', desc: '全球 / 日语 / 华语全曲（HLS / MP3）' },
  { id: 'audius', label: 'Audius', desc: '320k MP3 独立与电音曲库' },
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
 * Fetch a freshly shuffled 30-track trending playlist from live charts.
 * @param {'mix'|'cn'|'global'|'jp'} region
 */
export async function fetchTrendingPlaylist(region = 'mix', count = 30) {
  const params = new URLSearchParams({ region, count: String(count) });
  const resp = await fetch(`${WORKER_BASE_URL}/api/discover?${params.toString()}`, {
    signal: AbortSignal.timeout(16000),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data?.error || `获取流行推荐失败（HTTP ${resp.status}）`);
  }
  return data;
}

/**
 * Search songs across NetEase + iTunes catalogs via the built-in Worker.
 */
export async function searchSongs(query, limit = 20) {
  const cleanQ = String(query || '').trim();
  if (!cleanQ) return { query: '', count: 0, tracks: [] };
  const params = new URLSearchParams({ q: cleanQ, limit: String(limit) });
  const resp = await fetch(`${WORKER_BASE_URL}/api/search?${params.toString()}`, {
    signal: AbortSignal.timeout(12000),
  });
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data?.error || `搜索歌曲失败（HTTP ${resp.status}）`);
  }
  return data;
}

/**
 * Build a personalized random recommendation playlist from the user's saved library.
 */
export async function fetchPersonalRecommendations(savedPlaylists, count = 30) {
  const userPlaylists = (Array.isArray(savedPlaylists) ? savedPlaylists : []).filter(
    (p) => p && !p.isGenerated && p.type !== 'trending' && p.type !== 'personal' && Array.isArray(p.tracks) && p.tracks.length
  );

  const allTracks = [];
  for (const pl of userPlaylists) {
    for (const tr of pl.tracks) {
      if (tr?.title) allTracks.push(tr);
    }
  }

  if (!allTracks.length) {
    throw new Error('请先导入至少一个你的 Spotify 歌单或 CSV 收藏，再生成专属推荐');
  }

  // Shuffle a copy so every tap picks a fresh set of seed tracks & artists
  const pool = allTracks.slice();
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  const seeds = [];
  const seenSeedArtists = new Set();
  for (const tr of pool) {
    const primaryArtist = String(tr.artist || '').split(/[,/&、]+/)[0]?.trim() || '';
    const key = primaryArtist.toLowerCase();
    if (key && seenSeedArtists.has(key) && pool.length > 10) continue;
    if (key) seenSeedArtists.add(key);
    seeds.push({ title: tr.title, artist: tr.artist || '' });
    if (seeds.length >= 6) break;
  }

  // Weight artists by how often they appear in the user's library, with random jitter
  const artistFreq = new Map();
  for (const tr of allTracks) {
    const primaryArtist = String(tr.artist || '').split(/[,/&、]+/)[0]?.trim();
    if (!primaryArtist) continue;
    artistFreq.set(primaryArtist, (artistFreq.get(primaryArtist) || 0) + 1);
  }
  const rankedArtists = Array.from(artistFreq.entries())
    .map(([name, freq]) => ({ name, weight: Math.log2(freq + 1) + Math.random() * 2.2 }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 6)
    .map((x) => x.name);

  // Exclude already-owned tracks (capped at 450 random items to keep request tiny & fast)
  const exclude = pool
    .slice(0, 450)
    .map((t) => `${t.title}|${String(t.artist || '').split(/[,/&、]+/)[0] || ''}`);

  const resp = await fetch(`${WORKER_BASE_URL}/api/recommend`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      seeds,
      artists: rankedArtists,
      exclude,
      count,
    }),
    signal: AbortSignal.timeout(18000),
  });

  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data?.error || `生成专属推荐失败（HTTP ${resp.status}）`);
  }
  return data;
}

/**
 * Parse an Exportify (or generic Spotify) CSV file locally in the browser.
 * Supports Liked Songs and unlimited track counts (100s–1000s of tracks).
 */
export function parseExportifyCsv(csvText, fileName = 'Spotify 歌单.csv') {
  const cleaned = String(csvText || '').replace(/^\uFEFF/, '');
  const rows = parseCsvRows(cleaned);
  if (rows.length < 2) {
    throw new Error('CSV 文件内容为空或格式不正确');
  }

  const headers = rows[0].map((h) => h.trim().toLowerCase());
  const findCol = (candidates) => {
    for (const c of candidates) {
      const idx = headers.indexOf(c);
      if (idx >= 0) return idx;
    }
    for (const c of candidates) {
      const idx = headers.findIndex((h) => h.includes(c));
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const titleCol = findCol(['track name', 'song name', 'title', 'name', 'song', 'track']);
  const artistCol = findCol(['artist name(s)', 'artist names', 'artist name', 'artists', 'artist']);
  const uriCol = findCol(['track uri', 'spotify uri', 'uri', 'track id', 'id']);
  const durCol = findCol(['duration (ms)', 'track duration (ms)', 'duration_ms', 'duration']);
  const explicitCol = findCol(['explicit']);
  const imageCol = findCol(['album image url', 'cover url', 'image url', 'artwork']);

  if (titleCol < 0) {
    throw new Error('未能识别 CSV 表头，请确认是从 Exportify 导出的歌单 CSV 文件');
  }

  const tracks = [];
  let firstCover = '';

  for (let i = 1; i < rows.length; i++) {
    const cols = rows[i];
    if (!cols || !cols.length) continue;
    const title = (cols[titleCol] || '').trim();
    if (!title) continue;

    const rawArtist = artistCol >= 0 ? (cols[artistCol] || '').trim() : '';
    const artist = rawArtist
      .split(/\s*;\s*/)
      .filter(Boolean)
      .join(', ');

    const rawUri = uriCol >= 0 ? (cols[uriCol] || '').trim() : '';
    const idMatch = rawUri.match(/track:([A-Za-z0-9]{22})/) || rawUri.match(/^([A-Za-z0-9]{22})$/);
    const id = idMatch ? idMatch[1] : `csv_${i}_${hashSimple(`${title}::${artist}`)}`;
    const uri = idMatch ? `spotify:track:${idMatch[1]}` : rawUri;

    let durationMs = 0;
    if (durCol >= 0 && cols[durCol]) {
      const rawDur = cols[durCol].trim();
      if (/^\d+:\d{2}$/.test(rawDur)) {
        const [m, s] = rawDur.split(':').map(Number);
        durationMs = (m * 60 + s) * 1000;
      } else {
        const num = Number(rawDur);
        if (Number.isFinite(num) && num > 0) {
          durationMs = num < 10000 ? num * 1000 : num;
        }
      }
    }

    const explicit = explicitCol >= 0 && /^true|1|yes$/i.test((cols[explicitCol] || '').trim());
    const cover = imageCol >= 0 ? (cols[imageCol] || '').trim() : '';
    if (cover && !firstCover) firstCover = cover;

    const track = {
      id,
      uri,
      title,
      artist,
      durationMs,
      explicit,
    };
    if (cover) track.cover = cover;
    tracks.push(track);
  }

  if (!tracks.length) {
    throw new Error('CSV 文件中没有找到有效的歌曲记录');
  }

  const baseName = fileName.replace(/\.csv$/i, '').replace(/_/g, ' ').trim() || 'CSV 歌单';
  const friendlyName = /^liked\s*songs?$/i.test(baseName) ? '已点赞的歌曲 (Liked Songs)' : baseName;

  return {
    id: `csv_${hashSimple(`${friendlyName}_${tracks.length}_${tracks[0].id}`)}`,
    type: 'csv',
    name: friendlyName,
    subtitle: 'Exportify CSV 导入',
    cover: firstCover,
    sourceUrl: '',
    trackCount: tracks.length,
    maybeTruncated: false,
    tracks,
  };
}

function parseCsvRows(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

function hashSimple(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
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
