/**
 * SpotWave Client:
 *   - Public Spotify playlist/album/track link parser (Option A only)
 *   - Built-in site-wide Cloudflare Worker backend (origin-whitelisted to https://czgbubble.github.io)
 *   - LRCLIB synced lyrics & iTunes artwork enrichment
 */

import { foldTraditionalToSimplified } from './zh-fold.js?v=2.12.1';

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

const SEARCH_NO_VOCAL_WORDS = [
  'karaoke', 'instrumental', 'inst', 'off vocal', 'offvocal', 'カラオケ', 'オルゴール', 'ピアノ',
  'inst version', 'piano collection', 'ktv', 'ktv版', '伴奏', '纯音乐', '轻音乐', '消音', '卡拉ok',
  '钢琴版', '吉他版', '钢琴', '吉他', '提琴', '古筝', '笛子', '口琴', '二胡', '八音盒', '演奏',
  'piano version', 'piano cover', 'piano arrangement', 'guitar solo', 'guitar cover', 'violin cover',
  'music box', 'relaxing', 'coffee', 'study music', 'sleep music', 'lullaby', 'bgm', 'pop beat',
  'beat', '片段', '试听', '3d环绕', '环绕版',
];

const SEARCH_COVER_WORDS = [
  'slowed', 'reverb', 'nightcore', 'sped up', 'speed up', '8d audio', '8d', 'reaction',
  '1 hour', '10 hours', 'tutorial', 'mashup', 'techno', 'ambient version', 'cover', 'remix',
  'bootleg', 'tribute', 'made famous by', 'in the style of', 'originally performed by',
  '歌ってみた', '弾いてみた', 'dj版', 'dj', '翻唱', '翻自', '原唱', '教学', '吉他弹唱', '弹唱',
  '男生版', '女生版', '男声版', '女声版', '女版', '男版', '港风', '纯净女声', '治愈版', '温柔版',
  '烟嗓版', '深情版', '沙哑版', '空灵版', '遗憾版', '失恋版', 'emo版', '正式版', '粤语版', '摇滚版',
  'r&b版', '完整版翻唱', '改编版', '改编', '串烧', '0.8x', '0.9x', '1.1x', '1.2x', '倍速',
  '降调', '升调', '咚鼓', '卡点', '合唱版', '蒙面歌王', '好声音', '我是歌手', '声生不息',
  '治愈', '温柔', '烟嗓', 'lofi', 'lo-fi', 'tiktok', '抖音', 'medley', 'rework', 'club', 'extended',
];

const ALLOWED_EDITION_PAREN_RE =
  /album|single|remaster|explicit|clean|deluxe|bonus|edition|movie|film|drama|ost|theme|电影|电视|动画|剧集|主题曲|片尾曲|片头曲|插曲|影视|官方|完整|原声|中文|日文|英文|国语|粤语|日语|英语|featured|feat\.?|ft\.?/i;

function normSearchText(str) {
  return foldTraditionalToSimplified(
    String(str || '')
      .normalize('NFKC')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
  )
    .toLowerCase()
    .replace(/\(feat\.?[^)]*\)/gi, '')
    .replace(/\(ft\.?[^)]*\)/gi, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/-\s*(remaster(ed)?|radio edit|single version|album version|explicit).*$/gi, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanSearchTitleClient(title) {
  const raw = String(title || '').trim();
  return (
    raw
      .replace(/\s*[\(\[（【](?:feat\.?|ft\.?|featuring|with)\s+[^\)\]）】]*[\)\]）】]/gi, '')
      .replace(/\s*[\(\[（【](?:remaster(?:ed)?|radio edit|single version|album version|explicit|clean|deluxe|bonus track|from\s+["“].*?["”])[^\)\]）】]*[\)\]）】]/gi, '')
      .replace(/\s+-\s*(?:remaster(?:ed)?|radio edit|single version|album version|explicit|from\s+.*|20\d{2}\s*remaster.*|19\d{2}\s*remaster.*).*$/gi, '')
      .replace(/\s+/g, ' ')
      .trim() || raw
  );
}

function tokenOverlapClient(a, b) {
  const ta = new Set(normSearchText(a).split(' ').filter(Boolean));
  const tb = new Set(normSearchText(b).split(' ').filter(Boolean));
  if (!ta.size || !tb.size) return 0;
  let hit = 0;
  for (const w of ta) if (tb.has(w)) hit++;
  return hit / Math.max(ta.size, tb.size);
}

function hasWordTokenClient(haystackLower, word) {
  if (/^[a-z0-9-]+$/i.test(word)) {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(haystackLower);
  }
  return haystackLower.includes(word);
}

function classifyVariantClient(item, qFoldedLower) {
  const titleFolded = foldTraditionalToSimplified(item.title || '').toLowerCase();
  const artistFolded = foldTraditionalToSimplified(item.artist || '').toLowerCase();
  const albumFolded = foldTraditionalToSimplified(item.album || '').toLowerCase();
  const fullFolded = `${titleFolded} ${artistFolded} ${albumFolded}`;

  const hitAny = (words) => words.some((w) => hasWordTokenClient(fullFolded, w) && !hasWordTokenClient(qFoldedLower, w));
  if (hitAny(SEARCH_NO_VOCAL_WORDS)) return 'no_vocal';
  if (hitAny(SEARCH_COVER_WORDS)) return 'cover';

  const parenMatches = titleFolded.match(/[\(\[（【]([^)\]）】]+)[\)\]）】]/g) || [];
  for (const seg of parenMatches) {
    const inner = seg.slice(1, -1).trim();
    if (!inner) continue;
    if (/(?:live|现场|演唱会|巡演|unplugged|acoustic)/i.test(inner) && !/(?:live|现场|演唱会)/i.test(qFoldedLower)) {
      return 'live';
    }
    if (/(?:版|ver\.?|cover|remix|dj|翻唱|原唱|钢琴|吉他|伴奏|纯音乐|0\.\dx|1\.\dx)$/i.test(inner)) {
      if (!ALLOWED_EDITION_PAREN_RE.test(inner) && !qFoldedLower.includes(inner)) {
        return 'cover';
      }
    }
  }

  if (
    hitAny(['live', 'concert', 'unplugged', 'acoustic', '现场', '演唱会', '巡回', '巡演']) ||
    (/\(live\b/i.test(titleFolded) && !qFoldedLower.includes('live'))
  ) {
    return 'live';
  }
  return '';
}

function makeSearchTrackId(prefix, title, artist) {
  const raw = `${title}::${artist}`;
  let h = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${prefix}_${(h >>> 0).toString(36)}`;
}

function dedupeKeyClient(title, artist) {
  const t = normSearchText(cleanSearchTitleClient(title));
  const primaryArtist = String(artist || '').split(/[,/&、]+/)[0] || '';
  return `${t}|${normSearchText(primaryArtist)}`;
}

async function fetchItunesDirect(query, country, limit, originTag) {
  try {
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=song&country=${country}&limit=${limit}`;
    const r = await fetch(url, { signal: AbortSignal.timeout(4500) });
    if (!r.ok) return [];
    const data = await r.json();
    const rows = Array.isArray(data?.results) ? data.results : [];
    return rows
      .filter((x) => x?.trackName)
      .map((x, idx) => ({
        id: makeSearchTrackId('sr_it', x.trackName, x.artistName || ''),
        uri: '',
        title: x.trackName,
        artist: x.artistName || '',
        album: x.collectionName || '',
        durationMs: Number(x.trackTimeMillis || 0),
        explicit: x.trackExplicitness === 'explicit',
        previewUrl: x.previewUrl || null,
        cover: String(x.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
        _origin: originTag,
        _catalog: 'apple',
        _rank: idx,
      }));
  } catch {
    return [];
  }
}

/**
 * Search songs across official regional Apple/iTunes catalogs (direct browser CORS,
 * bypassing Cloudflare Worker shared-IP rate limits) + NetEase via Worker.
 */
export async function searchSongs(query, limit = 30) {
  const cleanQ = String(query || '').trim();
  if (!cleanQ) return { query: '', count: 0, originalCount: 0, variantCount: 0, appleCount: 0, tracks: [] };

  const hasKana = /[\u3040-\u30ff]/.test(cleanQ);
  const hasHan = /[\u3400-\u9fff]/.test(cleanQ);
  const hasCjk = hasKana || hasHan;

  const workerParams = new URLSearchParams({ q: cleanQ, limit: '20', itunes: '0' });
  const workerPromise = fetch(`${WORKER_BASE_URL}/api/search?${workerParams.toString()}`, {
    cache: 'no-store',
    signal: AbortSignal.timeout(9000),
  })
    .then(async (resp) => {
      if (!resp.ok) return { ok: false, tracks: [] };
      const data = await resp.json().catch(() => ({}));
      return { ok: true, tracks: Array.isArray(data?.tracks) ? data.tracks : [] };
    })
    .catch(() => ({ ok: false, tracks: [] }));

  const itunesJobs = [fetchItunesDirect(cleanQ, 'US', hasCjk ? 10 : 14, 'itunes_us')];
  if (hasCjk) itunesJobs.push(fetchItunesDirect(cleanQ, 'TW', 14, 'itunes_tw'));
  if (hasKana) itunesJobs.push(fetchItunesDirect(cleanQ, 'JP', 12, 'itunes_jp'));
  else if (hasHan) itunesJobs.push(fetchItunesDirect(cleanQ, 'JP', 8, 'itunes_jp'));

  const [workerRes, ...itunesBatches] = await Promise.all([workerPromise, ...itunesJobs]);
  const directAppleItems = itunesBatches.flat();
  let workerTracks = workerRes.tracks;

  // Fallback: if browser could not reach iTunes directly, retry Worker WITH iTunes enabled
  if (directAppleItems.length === 0) {
    try {
      const fbParams = new URLSearchParams({ q: cleanQ, limit: String(limit), itunes: '1' });
      const fbResp = await fetch(`${WORKER_BASE_URL}/api/search?${fbParams.toString()}`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(10000),
      });
      if (fbResp.ok) {
        const fbData = await fbResp.json().catch(() => ({}));
        if (Array.isArray(fbData?.tracks) && fbData.tracks.length) {
          return fbData;
        }
      }
    } catch {
      // Keep NetEase tracks from workerRes
    }
    if (!workerRes.ok && !workerTracks.length) {
      throw new Error('搜索歌曲失败，请稍后重试');
    }
  }

  const qNorm = normSearchText(cleanQ);
  const qFoldedLower = foldTraditionalToSimplified(cleanQ).toLowerCase();

  const normalizedWorkerItems = workerTracks.map((t, idx) => ({
    ...t,
    _origin: t.catalog === 'apple' ? 'itunes_worker' : 'netease',
    _catalog: t.catalog || (String(t.id || '').startsWith('sr_it') ? 'apple' : 'netease'),
    _rank: idx,
  }));

  const combined = [...directAppleItems, ...normalizedWorkerItems].map((item) => ({
    ...item,
    _variantType: classifyVariantClient(item, qFoldedLower),
    _titleNorm: normSearchText(item.title),
    _artistNorm: normSearchText(item.artist),
  }));

  // Multi-album / cross-storefront consensus boost for real original artists
  const artistFreq = new Map();
  const artistSeenAlbum = new Set();
  for (const item of combined) {
    if (!item._artistNorm) continue;
    const isTrustworthy = item._catalog === 'apple' || !item._variantType;
    if (!isTrustworthy) continue;
    const dedupeTag = `${item._artistNorm}::${normSearchText(item.album || item.title)}`;
    if (artistSeenAlbum.has(dedupeTag)) continue;
    artistSeenAlbum.add(dedupeTag);
    artistFreq.set(item._artistNorm, Math.min(6, (artistFreq.get(item._artistNorm) || 0) + 1));
  }

  const scored = combined.map((item) => {
    const { _titleNorm: titleNorm, _artistNorm: artistNorm, _variantType: variantType } = item;
    const fullNorm = `${titleNorm} ${artistNorm}`.trim();

    let score = 26 - item._rank * 1.5;
    if (item._origin === 'itunes_tw' && hasHan) score = 40 - item._rank * 2.2 + 16;
    else if (item._origin === 'itunes_jp' && hasKana) score = 40 - item._rank * 2.2 + 16;
    else if (item._origin === 'itunes_jp' && hasHan) score = 34 - item._rank * 2.0 + 8;
    else if (item._origin === 'itunes_us' && !hasCjk) score = 40 - item._rank * 2.2 + 16;
    else if (item._origin === 'itunes_us' && hasCjk) score = 26 - item._rank * 1.6;

    if (titleNorm === qNorm) score += 36;
    else if (titleNorm && (titleNorm.includes(qNorm) || qNorm.includes(titleNorm))) score += 22;
    if (artistNorm && qNorm.includes(artistNorm)) score += 26;
    score += Math.round(tokenOverlapClient(qNorm, fullNorm) * 26);

    const aCount = artistFreq.get(artistNorm) || 0;
    if (!variantType && aCount >= 2) score += Math.min(20, (aCount - 1) * 7);
    if (!variantType && item.durationMs >= 60000 && item.durationMs <= 600000) score += 8;
    if (!variantType && item._catalog === 'apple') score += 6;

    if (variantType === 'no_vocal') score -= 75;
    else if (variantType === 'cover') score -= 60;
    else if (variantType === 'live') score -= 34;

    return { item, score };
  });

  scored.sort((a, b) => b.score - a.score);

  const seenKeys = new Set();
  const keptMirrors = [];
  const tracks = [];
  let originalCount = 0;
  let variantCount = 0;
  let appleCount = 0;

  for (const { item } of scored) {
    const key = dedupeKeyClient(item.title, item.artist);
    if (!key || seenKeys.has(key)) continue;

    if (hasCjk && item._titleNorm && item.durationMs > 0) {
      const itemHasCjkArtist = /[\u3040-\u9fff]/.test(item.artist || '');
      const isMirror = keptMirrors.some(
        (prev) =>
          prev._titleNorm === item._titleNorm &&
          prev._variantType === item._variantType &&
          Math.abs((prev.durationMs || 0) - item.durationMs) <= 2000 &&
          prev.hasCjkArtist &&
          !itemHasCjkArtist
      );
      if (isMirror) continue;
      keptMirrors.push({
        _titleNorm: item._titleNorm,
        _variantType: item._variantType,
        durationMs: item.durationMs,
        hasCjkArtist: itemHasCjkArtist,
      });
    }

    seenKeys.add(key);
    const { _origin, _catalog, _rank, _variantType, _titleNorm, _artistNorm, ...cleanTrack } = item;
    const isOriginal = !_variantType;
    if (isOriginal) originalCount++;
    else variantCount++;
    if (_catalog === 'apple') appleCount++;

    tracks.push({
      ...cleanTrack,
      catalog: _catalog,
      variantType: _variantType,
      isOriginal,
    });
    if (tracks.length >= limit) break;
  }

  return {
    query: cleanQ,
    count: tracks.length,
    originalCount,
    variantCount,
    appleCount,
    tracks,
  };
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
