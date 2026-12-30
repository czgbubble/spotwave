/**
 * SpotWave Cloudflare Worker v2.1.0
 * (Origin-Whitelisted + HMAC-Signed Audio Proxy + 6 Fast Direct Free Audio Sources)
 *
 * Audio Sources (all parallel <4.5s resolution, prioritized for studio originals):
 *   1. NetEase Original (CloudSearch + Meting 320k MP3 with dual mirror + full-length guard)
 *   2. Kuwo Official Direct API    -> Full-length MP3 (auto-filters 11s VIP stubs via HEAD size check)
 *   3. Kugou Official Direct API   -> Non-VIP full-length HTTPS MP3 (great CN/JP fallback)
 *   4. JioSaavn Official Web API   -> Pure-JS DES-ECB decrypted 320k/160k M4A AAC direct CDN
 *   5. SoundCloud Official Web API -> Full-length Progressive MP3 / Unencrypted AAC HLS (.m3u)
 *   6. Audius Official Open API    -> Full-length 320k MP3 direct stream
 *   Fallback: iTunes 30s AAC preview (only if all 6 full-track sources miss)
 *
 * Security:
 *   - Strictly locks `/api/spotify` and `/api/resolve` to `https://czgbubble.github.io`
 *   - Signs `/api/stream` proxy URLs with a 4-hour HMAC-SHA256 token for iOS Safari background Range playback
 */

import { foldTraditionalToSimplified } from './zh-fold.js';

const ALLOWED_ORIGINS = new Set(['https://czgbubble.github.io']);

const FALLBACK_SIGN_SECRET = 'sw_hmac_czgbubble_9f4c2a7e1d8b6035a2e9c41f7b0d6e3a';
const STREAM_TOKEN_TTL_SEC = 4 * 60 * 60;

const BROWSER_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const DESKTOP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36';

let scClientIdCache = { ts: 0, id: '' };

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') || '';
    const isAllowedOrigin = ALLOWED_ORIGINS.has(origin);

    if (request.method === 'OPTIONS') {
      if (!isAllowedOrigin) {
        return new Response('Forbidden', { status: 403 });
      }
      return new Response(null, { status: 204, headers: buildCorsHeaders(origin) });
    }

    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const signSecret = (env && env.STREAM_SECRET) || FALLBACK_SIGN_SECRET;

    try {
      if (path === '/' || path === '/api/health') {
        return jsonResponse(
          {
            ok: true,
            service: 'spotwave-worker',
            version: '2.6.0',
            whitelist: Array.from(ALLOWED_ORIGINS),
            sources: ['netease', 'kuwo', 'kugou', 'jiosaavn', 'soundcloud', 'audius'],
            features: ['spotify-embed', 'resolve-6-sources', 'discover-trending', 'recommend-personal', 'track-search', 'original-first-search', 'zh-st-folding'],
            ts: Date.now(),
          },
          200,
          isAllowedOrigin ? buildCorsHeaders(origin) : {}
        );
      }

      if (path === '/api/stream') {
        const target = url.searchParams.get('url') || '';
        const ref = url.searchParams.get('ref') || '';
        const exp = Number(url.searchParams.get('exp') || 0);
        const sig = url.searchParams.get('sig') || '';

        const valid = await verifyStreamToken(target, ref, exp, sig, signSecret);
        if (!valid) {
          return jsonResponse({ error: 'Forbidden: invalid or expired stream signature' }, 403);
        }
        return proxyAudioStream(request, target, ref, isAllowedOrigin ? origin : 'https://czgbubble.github.io');
      }

      if (!isAllowedOrigin) {
        return jsonResponse({ error: 'Forbidden: origin not allowed' }, 403);
      }

      const cors = buildCorsHeaders(origin);

      if (path === '/api/spotify') {
        const rawUrl = url.searchParams.get('url') || '';
        if (!rawUrl.trim()) {
          return jsonResponse({ error: '缺少 Spotify 链接参数 (url)' }, 400, cors);
        }
        const data = await fetchSpotifyPublic(rawUrl.trim());
        return jsonResponse(data, 200, { ...cors, 'Cache-Control': 'public, max-age=300' });
      }

      if (path === '/api/search') {
        const q = (url.searchParams.get('q') || '').trim();
        const limit = Math.min(30, Math.max(5, Number(url.searchParams.get('limit') || 20)));
        const includeItunes = url.searchParams.get('itunes') !== '0';
        if (!q) {
          return jsonResponse({ error: '请输入要搜索的歌名或歌手 (q)' }, 400, cors);
        }
        const data = await searchTracksCatalog(q, limit, { includeItunes });
        const cacheHeader = includeItunes && data.appleCount === 0
          ? 'no-store'
          : 'public, max-age=60';
        return jsonResponse(data, 200, { ...cors, 'Cache-Control': cacheHeader });
      }

      if (path === '/api/discover') {
        const region = (url.searchParams.get('region') || 'mix').trim().toLowerCase();
        const count = Math.min(50, Math.max(10, Number(url.searchParams.get('count') || 30)));
        const data = await generateTrendingPlaylist(region, count);
        return jsonResponse(data, 200, { ...cors, 'Cache-Control': 'no-store' });
      }

      if (path === '/api/recommend') {
        if (request.method !== 'POST') {
          return jsonResponse({ error: 'Method Not Allowed' }, 405, cors);
        }
        let body;
        try {
          body = await request.json();
        } catch {
          return jsonResponse({ error: '无效的推荐请求参数' }, 400, cors);
        }
        const data = await generatePersonalRecommendations(body || {});
        return jsonResponse(data, 200, { ...cors, 'Cache-Control': 'no-store' });
      }

      if (path === '/api/resolve') {
        const title = (url.searchParams.get('title') || '').trim();
        const artist = (url.searchParams.get('artist') || '').trim();
        const durationSec = Number(url.searchParams.get('duration') || 0);
        const source = (url.searchParams.get('source') || 'auto').trim().toLowerCase();
        const prefer = (url.searchParams.get('prefer') || 'mp4').trim().toLowerCase();
        const allCandidates = url.searchParams.get('all') === '1';

        if (!title) {
          return jsonResponse({ error: '缺少歌曲名参数 (title)' }, 400, cors);
        }

        const result = await resolveAudioTrack({
          title,
          artist,
          durationSec,
          source,
          prefer,
          allCandidates,
          workerOrigin: url.origin,
          signSecret,
        });

        return jsonResponse(result, 200, { ...cors, 'Cache-Control': 'public, max-age=180' });
      }

      return jsonResponse({ error: 'Not Found' }, 404, cors);
    } catch (err) {
      return jsonResponse(
        { error: err?.message || 'Worker 内部处理失败' },
        err?.status || 500,
        isAllowedOrigin ? buildCorsHeaders(origin) : {}
      );
    }
  },
};

function buildCorsHeaders(origin) {
  return {
    'Access-Control-Allow-Origin': origin,
    Vary: 'Origin',
    'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Range, Content-Type, Accept',
    'Access-Control-Expose-Headers': 'Content-Range, Content-Length, Accept-Ranges, Content-Type',
  };
}

function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...extraHeaders,
    },
  });
}

function createError(message, status = 400) {
  const e = new Error(message);
  e.status = status;
  return e;
}

/* =========================================================================
 * 0. HMAC-SHA256 Stream Token Signing & Verification
 * ========================================================================= */

async function hmacHex(message, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sigBuf = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return Array.from(new Uint8Array(sigBuf))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

async function signStreamToken(targetUrl, ref, exp, secret) {
  return hmacHex(`${targetUrl}|${ref}|${exp}`, secret);
}

async function verifyStreamToken(targetUrl, ref, exp, sig, secret) {
  if (!targetUrl || !sig || !Number.isFinite(exp)) return false;
  const nowSec = Math.floor(Date.now() / 1000);
  if (exp < nowSec || exp > nowSec + STREAM_TOKEN_TTL_SEC + 300) return false;
  const expected = await signStreamToken(targetUrl, ref, exp, secret);
  if (expected.length !== sig.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ sig.charCodeAt(i);
  }
  return diff === 0;
}

async function wrapStreamUrl(workerOrigin, rawUrl, signSecret, referer = '') {
  if (!rawUrl) return '';
  const needsProxy =
    rawUrl.startsWith('http://') ||
    Boolean(referer) ||
    rawUrl.includes('kuwo.cn');
  if (!needsProxy) return rawUrl;

  const exp = Math.floor(Date.now() / 1000) + STREAM_TOKEN_TTL_SEC;
  const sig = await signStreamToken(rawUrl, referer, exp, signSecret);
  const params = new URLSearchParams({
    url: rawUrl,
    exp: String(exp),
    sig,
  });
  if (referer) params.set('ref', referer);
  return `${workerOrigin}/api/stream?${params.toString()}`;
}

/* =========================================================================
 * 1. Spotify Public Embed Parser (No Login / No API Key)
 * ========================================================================= */

function parseSpotifyReference(input) {
  const uriMatch = input.match(/spotify:(playlist|album|track|artist):([A-Za-z0-9]{22})/i);
  if (uriMatch) {
    return { type: uriMatch[1].toLowerCase(), id: uriMatch[2] };
  }
  const urlMatch = input.match(
    /open\.spotify\.com\/(?:intl-[a-z0-9-]+\/)?(?:embed\/)?(playlist|album|track|artist)\/([A-Za-z0-9]{22})/i
  );
  if (urlMatch) {
    return { type: urlMatch[1].toLowerCase(), id: urlMatch[2] };
  }
  return null;
}

async function resolveShortSpotifyLink(rawUrl) {
  if (/^https?:\/\/(spotify\.link|spoti\.fi|spotify\.app\.link)\//i.test(rawUrl)) {
    const resp = await fetch(rawUrl, {
      redirect: 'follow',
      headers: { 'User-Agent': BROWSER_UA },
      signal: AbortSignal.timeout(8000),
    });
    if (resp.url) return resp.url;
  }
  return rawUrl;
}

function pickBestCover(entity) {
  const candidates = [];
  const visImages = entity?.visualIdentity?.image;
  if (Array.isArray(visImages)) {
    for (const img of visImages) {
      if (img?.url) candidates.push({ url: img.url, w: img.maxWidth || img.width || 0 });
    }
  }
  const coverSources = entity?.coverArt?.sources;
  if (Array.isArray(coverSources)) {
    for (const img of coverSources) {
      if (img?.url) candidates.push({ url: img.url, w: img.width || 0 });
    }
  }
  const trackImages = entity?.albumOfTrack?.coverArt?.sources;
  if (Array.isArray(trackImages)) {
    for (const img of trackImages) {
      if (img?.url) candidates.push({ url: img.url, w: img.width || 0 });
    }
  }
  if (!candidates.length) return '';
  candidates.sort((a, b) => b.w - a.w);
  return candidates[0].url;
}

function extractTrackId(uri, fallbackIndex) {
  if (typeof uri === 'string') {
    const m = uri.match(/track:([A-Za-z0-9]{22})/);
    if (m) return m[1];
  }
  return `sp_${fallbackIndex}`;
}

async function fetchSpotifyPublic(rawUrl) {
  const expandedUrl = await resolveShortSpotifyLink(rawUrl);
  const ref = parseSpotifyReference(expandedUrl);
  if (!ref) {
    throw createError('无法识别的 Spotify 链接，请粘贴公开歌单、专辑或单曲的分享链接', 400);
  }

  const embedUrl = `https://open.spotify.com/embed/${ref.type}/${ref.id}`;
  const resp = await fetch(embedUrl, {
    headers: {
      'User-Agent': BROWSER_UA,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,ja;q=0.8,en;q=0.7',
    },
    signal: AbortSignal.timeout(10000),
  });

  if (!resp.ok) {
    throw createError(`Spotify 页面返回 HTTP ${resp.status}，请确认该歌单已设为公开`, 502);
  }

  const html = await resp.text();
  const nextDataMatch = html.match(/<script\s+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
  if (!nextDataMatch) {
    throw createError('未在 Spotify 公开页中找到歌单数据，请确认链接有效且歌单为公开状态', 502);
  }

  let nextData;
  try {
    nextData = JSON.parse(nextDataMatch[1]);
  } catch {
    throw createError('Spotify 数据解析失败', 502);
  }

  const entity = nextData?.props?.pageProps?.state?.data?.entity;
  if (!entity) {
    throw createError('歌单可能是私密的或已删除，请在 Spotify 中将其设为公开后重试', 404);
  }

  let cover = pickBestCover(entity);
  if (!cover) {
    try {
      const oembedResp = await fetch(
        `https://open.spotify.com/oembed?url=${encodeURIComponent(`https://open.spotify.com/${ref.type}/${ref.id}`)}`,
        { signal: AbortSignal.timeout(4000) }
      );
      if (oembedResp.ok) {
        const oembed = await oembedResp.json();
        if (oembed?.thumbnail_url) cover = oembed.thumbnail_url;
      }
    } catch {
      // Ignore cover fallback errors
    }
  }

  let tracks = [];
  if (ref.type === 'track') {
    const artistNames = Array.isArray(entity.artists)
      ? entity.artists.map((a) => a.name).filter(Boolean).join(', ')
      : entity.subtitle || '';
    tracks = [
      {
        id: entity.id || ref.id,
        uri: entity.uri || `spotify:track:${ref.id}`,
        title: entity.name || entity.title || 'Unknown Track',
        artist: artistNames,
        durationMs: Number(entity.duration || 0),
        explicit: Boolean(entity.isExplicit),
        previewUrl: entity.audioPreview?.url || null,
        cover,
      },
    ];
  } else {
    const rawList = Array.isArray(entity.trackList) ? entity.trackList : [];
    tracks = rawList
      .filter((t) => t && (t.title || t.name))
      .map((t, idx) => ({
        id: extractTrackId(t.uri, idx),
        uri: t.uri || '',
        title: t.title || t.name || '',
        artist: (t.subtitle || '').replace(/\u00a0/g, ' ').trim(),
        durationMs: Number(t.duration || 0),
        explicit: Boolean(t.isExplicit),
        previewUrl: t.audioPreview?.url || null,
      }));
  }

  if (!tracks.length) {
    throw createError('该歌单为空，或暂无法从公开页读取曲目', 404);
  }

  return {
    id: entity.id || ref.id,
    type: ref.type,
    name: entity.name || entity.title || 'Spotify 歌单',
    subtitle: entity.subtitle || '',
    cover,
    sourceUrl: `https://open.spotify.com/${ref.type}/${ref.id}`,
    trackCount: tracks.length,
    maybeTruncated: (ref.type === 'playlist' || ref.type === 'album') && tracks.length >= 100,
    tracks,
  };
}

/* =========================================================================
 * 2. Smart Title/Artist/Duration Scoring (Original-First + Anti-Cover)
 * ========================================================================= */

const NO_VOCAL_WORDS = [
  'karaoke',
  'instrumental',
  'inst',
  'off vocal',
  'offvocal',
  'カラオケ',
  'ktv',
  'ktv版',
  '伴奏',
  '纯音乐',
  '消音',
  '卡拉ok',
  '钢琴版',
  '吉他版',
  '八音盒',
  'piano version',
  'piano cover',
  'piano arrangement',
  'guitar solo',
  'guitar cover',
  'violin cover',
  'music box',
];

const STRONG_VARIANT_WORDS = [
  'slowed',
  'reverb',
  'nightcore',
  'sped up',
  'speed up',
  '8d audio',
  '8d',
  'reaction',
  '1 hour',
  '10 hours',
  'tutorial',
  'mashup',
  'techno',
  'ambient version',
  'cover',
  'remix',
  'bootleg',
  'tribute',
  'made famous by',
  'in the style of',
  '歌ってみた',
  '弾いてみた',
  'dj版',
  '翻唱',
  '翻自',
  '原唱',
  '教学',
  '吉他弹唱',
  '弹唱',
  '男生版',
  '女生版',
  '男声版',
  '女声版',
  '治愈版',
  '温柔版',
  '烟嗓版',
  '完整版翻唱',
  '改编版',
  '改编',
  '串烧',
];

const SECONDARY_VARIANT_WORDS = [
  'live',
  'acoustic',
  'unplugged',
  'lofi',
  'lo-fi',
  'piano',
  'orchestra',
  'symphony',
  '8-bit',
  '8bit',
  'chiptune',
  'tv size',
  'short ver',
  'concert',
  'medley',
  'rework',
  'edit',
  'mix',
  'extended',
  'club',
  '现场',
  '演唱会',
  '抖音',
  'tiktok',
];

const CATALOG_SOURCES = new Set(['netease', 'kuwo', 'kugou', 'jiosaavn']);

function cleanSearchTitle(title) {
  const raw = String(title || '').trim();
  const cleaned = raw
    .replace(/\s*[\(\[（【](?:feat\.?|ft\.?|featuring|with)\s+[^\)\]）】]*[\)\]）】]/gi, '')
    .replace(/\s*[\(\[（【](?:remaster(?:ed)?|radio edit|single version|album version|explicit|clean|deluxe|bonus track|from\s+["“].*?["”])[^\)\]）】]*[\)\]）】]/gi, '')
    .replace(/\s+-\s*(?:remaster(?:ed)?|radio edit|single version|album version|explicit|from\s+.*|20\d{2}\s*remaster.*|19\d{2}\s*remaster.*).*$/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || raw;
}

function normalizeText(str) {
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

function tokenOverlap(a, b) {
  const ta = new Set(normalizeText(a).split(' ').filter(Boolean));
  const tb = new Set(normalizeText(b).split(' ').filter(Boolean));
  if (!ta.size || !tb.size) return 0;
  let hit = 0;
  for (const w of ta) {
    if (tb.has(w)) hit++;
  }
  return hit / Math.max(ta.size, tb.size);
}

function computeTitleScore(candTitle, targetTitle) {
  const cNorm = normalizeText(candTitle);
  const tNorm = normalizeText(cleanSearchTitle(targetTitle));
  if (!tNorm || !cNorm) return 0;
  if (cNorm === tNorm) return 60;
  if (cNorm.includes(tNorm) || tNorm.includes(cNorm)) return 46;
  return Math.round(tokenOverlap(tNorm, cNorm) * 40);
}

function hasWordToken(haystackLower, word) {
  if (/^[a-z0-9-]+$/i.test(word)) {
    // Match ASCII keywords on word boundaries so "live" doesn't hit "alive"/"deliver"
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(haystackLower);
  }
  return haystackLower.includes(word);
}

function scoreCandidate(cand, targetTitle, targetArtist, targetDurationSec) {
  const titleScore = computeTitleScore(cand.title, targetTitle);
  if (titleScore < 16) return -60; // Reject unrelated songs even if same artist

  const artistParts = String(targetArtist || '')
    .split(/[,/&、]+/)
    .map((s) => normalizeText(s))
    .filter(Boolean);
  const primaryArtist = artistParts[0] || '';
  const cArtistNorm = normalizeText(cand.artist);
  const cTitleNorm = normalizeText(cand.title);
  const combined = `${cTitleNorm} ${cArtistNorm}`;

  let score = titleScore;
  let directArtistMatch = false;

  if (primaryArtist) {
    const exactOrSub =
      cArtistNorm &&
      (cArtistNorm === primaryArtist ||
        cArtistNorm.includes(primaryArtist) ||
        primaryArtist.includes(cArtistNorm) ||
        artistParts.some((ap) => ap.length >= 2 && cArtistNorm.includes(ap)));

    if (exactOrSub) {
      score += 36;
      directArtistMatch = true;
    } else if (cArtistNorm && tokenOverlap(targetArtist, cArtistNorm) >= 0.5) {
      score += 24;
      directArtistMatch = true;
    } else if (cTitleNorm.includes(primaryArtist)) {
      // Artist only mentioned inside the title (very common for user uploads / covers)
      score += 8;
    } else {
      const ov = tokenOverlap(targetArtist, combined);
      score += ov > 0 ? Math.round(ov * 14) : -14;
    }
  }

  // Reward official studio catalog sources when both title & artist genuinely match
  if (directArtistMatch && CATALOG_SOURCES.has(cand.source)) {
    score += 14;
  }

  if (targetDurationSec > 20 && cand.durationSec > 20) {
    const diff = Math.abs(cand.durationSec - targetDurationSec);
    if (diff <= 4) score += 22;
    else if (diff <= 10) score += 14;
    else if (diff <= 20) score += 6;
    else if (diff > 90) score -= 32;
    else if (diff > 45) score -= 16;
  }

  const rawCandLower = foldTraditionalToSimplified(`${cand.title} ${cand.artist}`).toLowerCase();
  const rawTargetLower = foldTraditionalToSimplified(`${targetTitle} ${targetArtist}`).toLowerCase();

  // Heavy penalty for karaoke/instrumental/KTV tracks unless user explicitly searched for them
  for (const bad of NO_VOCAL_WORDS) {
    if (hasWordToken(rawCandLower, bad) && !hasWordToken(rawTargetLower, bad)) {
      score -= 65;
      break;
    }
  }

  let variantHits = 0;
  for (const bad of STRONG_VARIANT_WORDS) {
    if (hasWordToken(rawCandLower, bad) && !hasWordToken(rawTargetLower, bad)) {
      score -= 36;
      variantHits++;
      if (variantHits >= 2) break;
    }
  }
  for (const bad of SECONDARY_VARIANT_WORDS) {
    if (bad === 'edit' && rawCandLower.includes('radio edit')) continue;
    if (hasWordToken(rawCandLower, bad) && !hasWordToken(rawTargetLower, bad)) {
      score -= 24;
      break;
    }
  }
  // DJ standalone token penalty (e.g. "DJ xxx" or "(DJ)")
  if (hasWordToken(rawCandLower, 'dj') && !hasWordToken(rawTargetLower, 'dj')) {
    score -= 32;
  }

  if (cand.isPreview) score -= 80;
  return score;
}

/* =========================================================================
 * 3. Pure-JS DES-ECB Decryptor for JioSaavn Official Direct Media URLs
 * ========================================================================= */

const DES_IP = [58,50,42,34,26,18,10,2,60,52,44,36,28,20,12,4,62,54,46,38,30,22,14,6,64,56,48,40,32,24,16,8,57,49,41,33,25,17,9,1,59,51,43,35,27,19,11,3,61,53,45,37,29,21,13,5,63,55,47,39,31,23,15,7];
const DES_FP = [40,8,48,16,56,24,64,32,39,7,47,15,55,23,63,31,38,6,46,14,54,22,62,30,37,5,45,13,53,21,61,29,36,4,44,12,52,20,60,28,35,3,43,11,51,19,59,27,34,2,42,10,50,18,58,26,33,1,41,9,49,17,57,25];
const DES_E = [32,1,2,3,4,5,4,5,6,7,8,9,8,9,10,11,12,13,12,13,14,15,16,17,16,17,18,19,20,21,20,21,22,23,24,25,24,25,26,27,28,29,28,29,30,31,32,1];
const DES_P = [16,7,20,21,29,12,28,17,1,15,23,26,5,18,31,10,2,8,24,14,32,27,3,9,19,13,30,6,22,11,4,25];
const DES_PC1 = [57,49,41,33,25,17,9,1,58,50,42,34,26,18,10,2,59,51,43,35,27,19,11,3,60,52,44,36,63,55,47,39,31,23,15,7,62,54,46,38,30,22,14,6,61,53,45,37,29,21,13,5,28,20,12,4];
const DES_PC2 = [14,17,11,24,1,5,3,28,15,6,21,10,23,19,12,4,26,8,16,7,27,20,13,2,41,52,31,37,47,55,30,40,51,45,33,48,44,49,39,56,34,53,46,42,50,36,29,32];
const DES_SHIFTS = [1,1,2,2,2,2,2,2,1,2,2,2,2,2,2,1];
const DES_S = [
  [14,4,13,1,2,15,11,8,3,10,6,12,5,9,0,7,0,15,7,4,14,2,13,1,10,6,12,11,9,5,3,8,4,1,14,8,13,6,2,11,15,12,9,7,3,10,5,0,15,12,8,2,4,9,1,7,5,11,3,14,10,0,6,13],
  [15,1,8,14,6,11,3,4,9,7,2,13,12,0,5,10,3,13,4,7,15,2,8,14,12,0,1,10,6,9,11,5,0,14,7,11,10,4,13,1,5,8,12,6,9,3,2,15,13,8,10,1,3,15,4,2,11,6,7,12,0,5,14,9],
  [10,0,9,14,6,3,15,5,1,13,12,7,11,4,2,8,13,7,0,9,3,4,6,10,2,8,5,14,12,11,15,1,13,6,4,9,8,15,3,0,11,1,2,12,5,10,14,7,1,10,13,0,6,9,8,7,4,15,14,3,11,5,2,12],
  [7,13,14,3,0,6,9,10,1,2,8,5,11,12,4,15,13,8,11,5,6,15,0,3,4,7,2,12,1,10,14,9,10,6,9,0,12,11,7,13,15,1,3,14,5,2,8,4,3,15,0,6,10,1,13,8,9,4,5,11,12,7,2,14],
  [2,12,4,1,7,10,11,6,8,5,3,15,13,0,14,9,14,11,2,12,4,7,13,1,5,0,15,10,3,9,8,6,4,2,1,11,10,13,7,8,15,9,12,5,6,3,0,14,11,8,12,7,1,14,2,13,6,15,0,9,10,4,5,3],
  [12,1,10,15,9,2,6,8,0,13,3,4,14,7,5,11,10,15,4,2,7,12,9,5,6,1,13,14,0,11,3,8,9,14,15,5,2,8,12,3,7,0,4,10,1,13,11,6,4,3,2,12,9,5,15,10,11,14,1,7,6,0,8,13],
  [4,11,2,14,15,0,8,13,3,12,9,7,5,10,6,1,13,0,11,7,4,9,1,10,14,3,5,12,2,15,8,6,1,4,11,13,12,3,7,14,10,15,6,8,0,5,9,2,6,11,13,8,1,4,10,7,9,5,0,15,14,2,3,12],
  [13,2,8,4,6,15,11,1,10,9,3,14,5,0,12,7,1,15,13,8,10,3,7,4,12,5,6,11,0,14,9,2,7,11,4,1,9,12,14,2,0,6,10,13,15,3,5,8,2,1,14,7,4,10,8,13,15,12,9,0,3,5,6,11],
];

let cachedSaavnSubkeys = null;
function getSaavnDecryptSubkeys() {
  if (cachedSaavnSubkeys) return cachedSaavnSubkeys;
  const keyBytes = new TextEncoder().encode('38346591');
  const bits = [];
  for (const b of keyBytes) for (let i = 7; i >= 0; i--) bits.push((b >> i) & 1);
  const k56 = DES_PC1.map((p) => bits[p - 1]);
  let C = k56.slice(0, 28);
  let D = k56.slice(28);
  const keys = [];
  for (let r = 0; r < 16; r++) {
    const sh = DES_SHIFTS[r];
    C = C.slice(sh).concat(C.slice(0, sh));
    D = D.slice(sh).concat(D.slice(0, sh));
    const cd = C.concat(D);
    keys.push(DES_PC2.map((p) => cd[p - 1]));
  }
  cachedSaavnSubkeys = keys.reverse();
  return cachedSaavnSubkeys;
}

function decryptSaavnUrl(b64) {
  try {
    const bin = atob(b64);
    const raw = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) raw[i] = bin.charCodeAt(i);
    const subkeys = getSaavnDecryptSubkeys();
    const out = new Uint8Array(raw.length);
    for (let off = 0; off < raw.length; off += 8) {
      const bits = [];
      for (let k = 0; k < 8; k++) {
        const b = raw[off + k];
        for (let i = 7; i >= 0; i--) bits.push((b >> i) & 1);
      }
      const blk = DES_IP.map((p) => bits[p - 1]);
      let L = blk.slice(0, 32);
      let R = blk.slice(32);
      for (let r = 0; r < 16; r++) {
        const K = subkeys[r];
        const exp = DES_E.map((p) => R[p - 1]);
        const sOut = [];
        for (let i = 0; i < 8; i++) {
          const b0 = exp[i * 6] ^ K[i * 6];
          const b1 = exp[i * 6 + 1] ^ K[i * 6 + 1];
          const b2 = exp[i * 6 + 2] ^ K[i * 6 + 2];
          const b3 = exp[i * 6 + 3] ^ K[i * 6 + 3];
          const b4 = exp[i * 6 + 4] ^ K[i * 6 + 4];
          const b5 = exp[i * 6 + 5] ^ K[i * 6 + 5];
          const val = DES_S[i][((b0 << 1) | b5) * 16 + ((b1 << 3) | (b2 << 2) | (b3 << 1) | b4)];
          for (let j = 3; j >= 0; j--) sOut.push((val >> j) & 1);
        }
        const f = DES_P.map((p) => sOut[p - 1]);
        const nextR = L.map((b, i) => b ^ f[i]);
        L = R;
        R = nextR;
      }
      const rl = R.concat(L);
      const finalBits = DES_FP.map((p) => rl[p - 1]);
      for (let i = 0; i < 8; i++) {
        let v = 0;
        for (let j = 0; j < 8; j++) v = (v << 1) | finalBits[i * 8 + j];
        out[off + i] = v;
      }
    }
    const pad = out[out.length - 1];
    const unpadded = pad >= 1 && pad <= 8 ? out.slice(0, out.length - pad) : out;
    return new TextDecoder().decode(unpadded).replace(/^http:\/\//i, 'https://');
  } catch {
    return '';
  }
}

/* =========================================================================
 * 4. Six Live Direct Free Audio Sources (Original-Track Prioritized)
 * ========================================================================= */

const METING_NETEASE_MIRRORS = [
  'https://api.qijieya.cn/meting/',
  'https://api.injahow.cn/meting/',
];

function minFullTrackBytes(candDurSec, targetDurSec) {
  const refDur = Math.max(candDurSec || 0, targetDurSec || 0);
  if (refDur <= 45) return 500000;
  // 128kbps = ~16 KB/s; requiring ~9.5 KB/s reliably rejects 30s (~480KB) & 11s (~181KB) VIP stubs
  return Math.max(650000, Math.round(refDur * 9500));
}

async function resolveMetingNeteaseUrl(songId, minBytes) {
  const attempts = await Promise.allSettled(
    METING_NETEASE_MIRRORS.map(async (base, idx) => {
      const r302 = await fetch(
        `${base}?server=netease&type=url&id=${encodeURIComponent(songId)}`,
        {
          redirect: 'manual',
          headers: { 'User-Agent': DESKTOP_UA },
          signal: AbortSignal.timeout(5200),
        }
      );
      let loc = r302.headers.get('location') || '';
      if (!loc && r302.ok && String(r302.headers.get('content-type') || '').startsWith('audio/')) {
        loc = r302.url;
      }
      if (!loc || !/^https?:\/\//i.test(loc)) return null;

      const httpsUrl = loc.replace(/^http:\/\//i, 'https://');
      const head = await fetch(httpsUrl, {
        method: 'HEAD',
        headers: { 'User-Agent': BROWSER_UA },
        signal: AbortSignal.timeout(3000),
      });
      const len = Number(head.headers.get('Content-Length') || 0);
      if (!head.ok || (len > 0 && len < minBytes)) return null;

      return { url: httpsUrl, bytes: len, priority: idx };
    })
  );

  const valid = attempts
    .filter((r) => r.status === 'fulfilled' && r.value?.url)
    .map((r) => r.value)
    .sort((a, b) => (b.bytes - a.bytes) || (a.priority - b.priority));

  return valid[0] || null;
}

/* --- Source 1: NetEase Official Catalog (CloudSearch + Meting 320k MP3) --- */
async function resolveFromNetease(title, artist, durationSec) {
  const cleanTitle = cleanSearchTitle(title);
  const primaryArtist = (artist || '').split(/[,/&、]+/)[0]?.trim() || '';
  const query = `${cleanTitle} ${primaryArtist}`.trim();

  let songs = [];
  try {
    const sr = await fetch('https://music.163.com/api/cloudsearch/pc', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': DESKTOP_UA,
        Referer: 'https://music.163.com/',
      },
      body: `s=${encodeURIComponent(query)}&type=1&limit=15`,
      signal: AbortSignal.timeout(4200),
    });
    if (sr.ok) {
      const sj = await sr.json();
      if (Array.isArray(sj?.result?.songs)) {
        songs = sj.result.songs.map((s) => ({
          id: String(s.id || ''),
          title: s.name || '',
          artist: Array.isArray(s.ar) ? s.ar.map((a) => a.name).filter(Boolean).join(', ') : '',
          durationSec: Math.round(Number(s.dt || 0) / 1000),
          cover: (s.al?.picUrl || '').replace(/^http:\/\//i, 'https://'),
        }));
      }
    }
  } catch {
    // Fallback to Meting search below
  }

  if (!songs.length) {
    try {
      const mr = await fetch(
        `https://api.qijieya.cn/meting/?server=netease&type=search&id=${encodeURIComponent(query)}`,
        {
          headers: { 'User-Agent': DESKTOP_UA },
          signal: AbortSignal.timeout(4200),
        }
      );
      if (mr.ok) {
        const list = await mr.json();
        if (Array.isArray(list)) {
          songs = list.slice(0, 8).map((item) => {
            const idMatch = String(item.url || '').match(/[?&]id=(\d+)/);
            return {
              id: idMatch ? idMatch[1] : '',
              title: item.name || '',
              artist: item.artist || '',
              durationSec: 0,
              cover: '',
            };
          });
        }
      }
    } catch {
      return [];
    }
  }

  const ranked = songs
    .filter((s) => s.id && s.title)
    .map((s) => {
      const cand = { ...s, source: 'netease', isPreview: false };
      cand.score = scoreCandidate(cand, title, artist, durationSec);
      return cand;
    })
    .filter((c) => c.score >= 34)
    .sort((a, b) => b.score - a.score)
    .slice(0, 2);

  if (!ranked.length) return [];

  const resolved = [];
  await Promise.allSettled(
    ranked.map(async (cand) => {
      const minBytes = minFullTrackBytes(cand.durationSec, durationSec);
      const hit = await resolveMetingNeteaseUrl(cand.id, minBytes);
      if (!hit?.url) return;

      const durRef = cand.durationSec || durationSec || 200;
      const is320 = hit.bytes >= durRef * 28000;
      resolved.push({
        url: hit.url,
        directUrl: hit.url,
        title: cand.title,
        artist: cand.artist,
        durationSec: cand.durationSec,
        cover: cand.cover,
        source: 'netease',
        sourceLabel: '网易云原版',
        quality: is320 ? '320k MP3' : '128k MP3',
        mime: 'audio/mpeg',
        isHls: false,
        score: cand.score + (is320 ? 4 : 0),
        isPreview: false,
      });
    })
  );

  return resolved.sort((a, b) => b.score - a.score);
}

/* --- Source 2: Kuwo Official Direct API (Full-Length MP3 with VIP Stub Guard) --- */
async function resolveFromKuwoDirect(title, artist, durationSec, workerOrigin, signSecret) {
  const cleanTitle = cleanSearchTitle(title);
  const query = `${cleanTitle} ${artist.split(/[,/&、]+/)[0] || ''}`.trim();
  const resp = await fetch(
    `http://search.kuwo.cn/r.s?all=${encodeURIComponent(query)}&ft=music&rformat=json&encoding=utf8&pn=0&rn=8&vipver=MUSIC_8.0.3.0`,
    {
      headers: { 'User-Agent': DESKTOP_UA },
      signal: AbortSignal.timeout(4000),
    }
  );
  if (!resp.ok) return [];
  const rawText = await resp.text();
  let parsed;
  try {
    // Kuwo returns single-quoted JSON keys/values
    parsed = JSON.parse(rawText.replace(/'/g, '"'));
  } catch {
    return [];
  }

  const list = Array.isArray(parsed?.abslist) ? parsed.abslist : [];
  const ranked = list
    .map((item) => {
      const rid = String(item.DC_TARGETID || item.MUSICRID || '').replace(/^MUSIC_/i, '');
      const cand = {
        rid,
        source: 'kuwo',
        title: decodeHtmlEntities(item.SONGNAME || item.NAME || ''),
        artist: decodeHtmlEntities(item.ARTIST || ''),
        durationSec: Number(item.DURATION || 0),
        isPreview: false,
      };
      cand.score = scoreCandidate(cand, title, artist, durationSec);
      return cand;
    })
    .filter((c) => c.rid && c.score >= 30)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  const results = [];
  await Promise.allSettled(
    ranked.map(async (cand) => {
      try {
        const uResp = await fetch(
          `http://antiserver.kuwo.cn/anti.s?format=mp3&rid=MUSIC_${encodeURIComponent(cand.rid)}&type=convert_url&response=url`,
          {
            headers: { 'User-Agent': DESKTOP_UA },
            signal: AbortSignal.timeout(2800),
          }
        );
        if (!uResp.ok) return;
        const mp3Url = (await uResp.text()).trim();
        if (!/^https?:\/\//i.test(mp3Url)) return;

        // Guard against Kuwo's 11-second VIP stub (~180KB) via fast HEAD size check
        const head = await fetch(mp3Url, {
          method: 'HEAD',
          headers: { 'User-Agent': DESKTOP_UA },
          signal: AbortSignal.timeout(2500),
        });
        const len = Number(head.headers.get('Content-Length') || 0);
        const minBytes = minFullTrackBytes(cand.durationSec, durationSec);
        if (!head.ok || (len > 0 && len < minBytes)) return;

        const wrappedUrl = await wrapStreamUrl(workerOrigin, mp3Url, signSecret);
        results.push({
          url: wrappedUrl,
          directUrl: mp3Url,
          title: cand.title,
          artist: cand.artist,
          durationSec: cand.durationSec,
          source: 'kuwo',
          sourceLabel: '酷我直连',
          quality: 'MP3',
          mime: 'audio/mpeg',
          isHls: false,
          score: cand.score,
          isPreview: false,
        });
      } catch {
        // Skip failed Kuwo candidate
      }
    })
  );
  return results.sort((a, b) => b.score - a.score).slice(0, 2);
}

/* --- Source 3: Kugou Official Direct API (Non-VIP Full HTTPS MP3) --- */
async function resolveFromKugouDirect(title, artist, durationSec) {
  const cleanTitle = cleanSearchTitle(title);
  const query = `${cleanTitle} ${artist.split(/[,/&、]+/)[0] || ''}`.trim();
  const resp = await fetch(
    `http://mobilecdn.kugou.com/api/v3/search/song?format=json&keyword=${encodeURIComponent(query)}&page=1&pagesize=8`,
    {
      headers: { 'User-Agent': DESKTOP_UA },
      signal: AbortSignal.timeout(4000),
    }
  );
  if (!resp.ok) return [];
  const json = await resp.json();
  const items = Array.isArray(json?.data?.info) ? json.data.info : [];

  const ranked = items
    .map((it) => {
      const cand = {
        hash: String(it.hash || ''),
        source: 'kugou',
        title: decodeHtmlEntities(it.songname || ''),
        artist: decodeHtmlEntities(it.singername || ''),
        durationSec: Number(it.duration || 0),
        isPreview: false,
      };
      cand.score = scoreCandidate(cand, title, artist, durationSec);
      return cand;
    })
    .filter((c) => c.hash && c.score >= 28)
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  const results = [];
  await Promise.allSettled(
    ranked.map(async (cand) => {
      try {
        const r2 = await fetch(
          `https://m.kugou.com/app/i/getSongInfo.php?cmd=playInfo&hash=${encodeURIComponent(cand.hash)}`,
          {
            headers: { 'User-Agent': BROWSER_UA },
            signal: AbortSignal.timeout(3000),
          }
        );
        if (!r2.ok) return;
        const j2 = await r2.json();
        const rawUrl = String(j2?.url || (Array.isArray(j2?.backup_url) ? j2.backup_url[0] : '') || '');
        if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return;
        const httpsUrl = rawUrl.replace(/^http:\/\//i, 'https://');
        const cover = String(j2?.imgUrl || '').replace('{size}', '400').replace(/^http:\/\//i, 'https://');

        results.push({
          url: httpsUrl,
          directUrl: httpsUrl,
          title: cand.title,
          artist: cand.artist,
          durationSec: cand.durationSec || Number(j2?.timeLength || 0),
          cover,
          source: 'kugou',
          sourceLabel: '酷狗直连',
          quality: 'MP3',
          mime: 'audio/mpeg',
          isHls: false,
          score: cand.score,
          isPreview: false,
        });
      } catch {
        // Skip failed Kugou item
      }
    })
  );

  return results.sort((a, b) => b.score - a.score).slice(0, 2);
}

/* --- Source 4: JioSaavn Official Direct API (Pure-JS DES-ECB -> 320k/160k M4A) --- */
async function resolveFromJioSaavnOfficial(title, artist, durationSec) {
  const cleanTitle = cleanSearchTitle(title);
  const query = `${cleanTitle} ${artist.split(/[,/&、]+/)[0] || ''}`.trim();
  const resp = await fetch(
    `https://www.jiosaavn.com/api.php?__call=search.getResults&_format=json&_marker=0&api_version=4&ctx=web6dot0&n=8&p=1&q=${encodeURIComponent(query)}`,
    {
      headers: { 'User-Agent': DESKTOP_UA },
      signal: AbortSignal.timeout(4200),
    }
  );
  if (!resp.ok) return [];
  const data = await resp.json();
  const rows = Array.isArray(data?.results) ? data.results : [];

  const candidates = [];
  for (const item of rows) {
    const enc = item?.more_info?.encrypted_media_url;
    if (!enc) continue;
    const baseUrl = decryptSaavnUrl(enc);
    if (!baseUrl || !baseUrl.startsWith('https://')) continue;

    const has320 = String(item?.more_info?.['320kbps']) === 'true';
    const finalUrl = has320
      ? baseUrl.replace(/_96\.mp4$/, '_320.mp4')
      : baseUrl.replace(/_96\.mp4$/, '_160.mp4');

    const primaryArtists = Array.isArray(item?.more_info?.artistMap?.primary_artists)
      ? item.more_info.artistMap.primary_artists.map((a) => a.name).join(', ')
      : item.subtitle || '';

    const cand = {
      url: finalUrl,
      directUrl: finalUrl,
      title: decodeHtmlEntities(item.title || ''),
      artist: decodeHtmlEntities(primaryArtists),
      durationSec: Number(item?.more_info?.duration || 0),
      cover: String(item.image || '').replace('150x150', '500x500'),
      source: 'jiosaavn',
      sourceLabel: 'JioSaavn',
      quality: has320 ? '320k M4A' : '160k M4A',
      mime: 'audio/mp4',
      isHls: false,
      isPreview: false,
    };
    cand.score = scoreCandidate(cand, title, artist, durationSec);
    if (cand.score >= 30) candidates.push(cand);
  }

  return candidates.sort((a, b) => b.score - a.score).slice(0, 2);
}

/* --- Source 5: SoundCloud Official Web API (Progressive MP3 + Unencrypted AAC HLS) --- */
async function getSoundCloudClientId(forceRefresh = false) {
  const now = Date.now();
  if (!forceRefresh && scClientIdCache.id && now - scClientIdCache.ts < 6 * 60 * 60 * 1000) {
    return scClientIdCache.id;
  }
  const htmlResp = await fetch('https://soundcloud.com', {
    headers: { 'User-Agent': DESKTOP_UA },
    signal: AbortSignal.timeout(4200),
  });
  if (!htmlResp.ok) return scClientIdCache.id || '';
  const html = await htmlResp.text();
  const jsMatches = Array.from(html.matchAll(/https:\/\/a-v2\.sndcdn\.com\/assets\/[^"']+\.js/g)).map((m) => m[0]);
  for (const jsUrl of jsMatches.slice(-4).reverse()) {
    try {
      const jr = await fetch(jsUrl, { signal: AbortSignal.timeout(3200) });
      if (!jr.ok) continue;
      const js = await jr.text();
      const cidMatch = js.match(/client_id:"([A-Za-z0-9]{20,40})"/);
      if (cidMatch?.[1]) {
        scClientIdCache = { ts: now, id: cidMatch[1] };
        return cidMatch[1];
      }
    } catch {
      // Try next bundle
    }
  }
  return scClientIdCache.id || '';
}

async function resolveFromSoundCloud(title, artist, durationSec) {
  let cid = await getSoundCloudClientId(false);
  if (!cid) return [];

  const cleanTitle = cleanSearchTitle(title);
  const query = `${cleanTitle} ${artist.split(/[,/&、]+/)[0] || ''}`.trim();
  const searchUrl = (id) =>
    `https://api-v2.soundcloud.com/search/tracks?q=${encodeURIComponent(query)}&client_id=${encodeURIComponent(id)}&limit=10`;

  let resp = await fetch(searchUrl(cid), {
    headers: { 'User-Agent': DESKTOP_UA },
    signal: AbortSignal.timeout(4200),
  });
  if (resp.status === 401 || resp.status === 403) {
    cid = await getSoundCloudClientId(true);
    if (!cid) return [];
    resp = await fetch(searchUrl(cid), {
      headers: { 'User-Agent': DESKTOP_UA },
      signal: AbortSignal.timeout(4200),
    });
  }
  if (!resp.ok) return [];
  const data = await resp.json();
  const list = Array.isArray(data?.collection) ? data.collection : [];

  const scored = [];
  for (const item of list) {
    const durMs = Number(item.duration || 0);
    const fullDurMs = Number(item.full_duration || durMs);
    if (durMs < 45000 || (fullDurMs > 0 && durMs < fullDurMs * 0.85)) continue; // Skip 30s Go+ previews

    const transcodings = Array.isArray(item.media?.transcodings) ? item.media.transcodings : [];
    const prog = transcodings.find((t) => t?.format?.protocol === 'progressive' && t.url);
    const hlsMp4 = transcodings.find(
      (t) => t?.format?.protocol === 'hls' && String(t?.format?.mime_type || '').includes('mp4') && t.url
    );
    const hlsAny = transcodings.find((t) => t?.format?.protocol === 'hls' && t.url);
    const picked = prog || hlsMp4 || hlsAny;
    if (!picked) continue;

    const cand = {
      source: 'soundcloud',
      title: item.title || '',
      artist: item.user?.username || '',
      durationSec: Math.round(durMs / 1000),
      cover: (item.artwork_url || '').replace('-large', '-t500x500'),
      transcodingUrl: picked.url,
      isHls: picked.format.protocol === 'hls',
      mime: picked.format.protocol === 'hls' ? 'application/vnd.apple.mpegurl' : 'audio/mpeg',
      isPreview: false,
    };
    cand.score = scoreCandidate(cand, title, artist, durationSec);
    if (cand.score >= 28) scored.push(cand);
  }

  const top = scored.sort((a, b) => b.score - a.score).slice(0, 2);
  const resolved = [];
  await Promise.allSettled(
    top.map(async (c) => {
      try {
        const sep = c.transcodingUrl.includes('?') ? '&' : '?';
        const r = await fetch(`${c.transcodingUrl}${sep}client_id=${encodeURIComponent(cid)}`, {
          headers: { 'User-Agent': DESKTOP_UA },
          signal: AbortSignal.timeout(3200),
        });
        if (!r.ok) return;
        const j = await r.json();
        if (j?.url) {
          resolved.push({
            url: j.url,
            directUrl: j.url,
            title: c.title,
            artist: c.artist,
            durationSec: c.durationSec,
            cover: c.cover,
            source: 'soundcloud',
            sourceLabel: 'SoundCloud',
            quality: c.isHls ? 'AAC HLS' : 'MP3',
            mime: c.mime,
            isHls: c.isHls,
            score: c.score,
            isPreview: false,
          });
        }
      } catch {
        // Skip failed transcoding
      }
    })
  );

  return resolved.sort((a, b) => b.score - a.score);
}

/* --- Source 6: Audius Official Open API (Direct 320k MP3) --- */
async function resolveFromAudius(title, artist, durationSec) {
  const cleanTitle = cleanSearchTitle(title);
  const query = `${cleanTitle} ${artist.split(/[,/&、]+/)[0] || ''}`.trim();
  const resp = await fetch(
    `https://api.audius.co/v1/tracks/search?query=${encodeURIComponent(query)}&app_name=spotwave`,
    { signal: AbortSignal.timeout(4000) }
  );
  if (!resp.ok) return [];
  const json = await resp.json();
  const rows = Array.isArray(json?.data) ? json.data : [];

  const candidates = [];
  for (const item of rows.slice(0, 8)) {
    if (!item?.id || item.is_stream_gated) continue;
    const cand = {
      url: `https://api.audius.co/v1/tracks/${encodeURIComponent(item.id)}/stream?app_name=spotwave`,
      directUrl: `https://api.audius.co/v1/tracks/${encodeURIComponent(item.id)}/stream?app_name=spotwave`,
      title: item.title || '',
      artist: item.user?.name || '',
      durationSec: Number(item.duration || 0),
      cover: item.artwork?.['480x480'] || item.artwork?.['150x150'] || '',
      source: 'audius',
      sourceLabel: 'Audius',
      quality: '320k MP3',
      mime: 'audio/mpeg',
      isHls: false,
      isPreview: false,
    };
    cand.score = scoreCandidate(cand, title, artist, durationSec);
    if (cand.score >= 34) candidates.push(cand);
  }
  return candidates.sort((a, b) => b.score - a.score).slice(0, 2);
}

/* --- Last-resort Fallback: iTunes 30s AAC Preview --- */
async function resolveFromItunesPreview(title, artist, durationSec) {
  const cleanTitle = cleanSearchTitle(title);
  const query = `${cleanTitle} ${artist.split(/[,/&、]+/)[0] || ''}`.trim();
  const resp = await fetch(
    `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=song&limit=5`,
    { signal: AbortSignal.timeout(3500) }
  );
  if (!resp.ok) return [];
  const data = await resp.json();
  const rows = Array.isArray(data?.results) ? data.results : [];
  const candidates = [];
  for (const item of rows) {
    if (!item.previewUrl) continue;
    const cand = {
      url: item.previewUrl,
      directUrl: item.previewUrl,
      title: item.trackName || '',
      artist: item.artistName || '',
      durationSec: 30,
      cover: (item.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
      source: 'itunes-preview',
      sourceLabel: 'iTunes 30s 试听',
      quality: 'AAC 30s',
      mime: 'audio/mp4',
      isHls: false,
      isPreview: true,
    };
    cand.score = scoreCandidate(cand, title, artist, durationSec);
    if (cand.score > -55) candidates.push(cand);
  }
  return candidates.sort((a, b) => b.score - a.score).slice(0, 1);
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

async function runSingleSource(src, ctx) {
  const { title, artist, durationSec, workerOrigin, signSecret } = ctx;
  try {
    switch (src) {
      case 'netease':
        return await resolveFromNetease(title, artist, durationSec);
      case 'kuwo':
        return await resolveFromKuwoDirect(title, artist, durationSec, workerOrigin, signSecret);
      case 'kugou':
        return await resolveFromKugouDirect(title, artist, durationSec);
      case 'jiosaavn':
        return await resolveFromJioSaavnOfficial(title, artist, durationSec);
      case 'soundcloud':
        return await resolveFromSoundCloud(title, artist, durationSec);
      case 'audius':
        return await resolveFromAudius(title, artist, durationSec);
      default:
        return [];
    }
  } catch {
    return [];
  }
}

async function resolveAudioTrack(ctx) {
  const { source, title, artist, durationSec } = ctx;
  const allSources = ['netease', 'kuwo', 'kugou', 'jiosaavn', 'soundcloud', 'audius'];

  let collected = [];

  if (source && source !== 'auto' && allSources.includes(source)) {
    collected = await runSingleSource(source, ctx);
  } else {
    // Run all 6 live direct sources concurrently (completes in ~1.5-4.5s)
    const settled = await Promise.allSettled(allSources.map((s) => runSingleSource(s, ctx)));
    for (const r of settled) {
      if (r.status === 'fulfilled' && Array.isArray(r.value)) {
        collected.push(...r.value);
      }
    }
  }

  const seen = new Set();
  const seenMeta = new Set();
  const deduped = [];
  for (const item of collected.sort((a, b) => b.score - a.score)) {
    const key = item.directUrl || item.url;
    const metaKey = `${item.source}|${normalizeText(item.title)}|${normalizeText(item.artist)}|${item.durationSec || 0}`;
    if (!key || seen.has(key) || seenMeta.has(metaKey)) continue;
    seen.add(key);
    seenMeta.add(metaKey);
    deduped.push(item);
  }

  if (!deduped.length) {
    const preview = await resolveFromItunesPreview(title, artist, durationSec).catch(() => []);
    if (preview.length) deduped.push(...preview);
  }

  if (!deduped.length) {
    return {
      found: false,
      best: null,
      candidates: [],
      message: '未能在免费音源中匹配到该曲目',
    };
  }

  return {
    found: true,
    best: deduped[0],
    candidates: deduped.slice(0, 10),
  };
}

/* =========================================================================
 * 5. Range-Aware Audio Stream Proxy (Critical for iOS Safari Background Play)
 * ========================================================================= */

function isUnsafeHostname(hostname) {
  const h = hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2\d|3[01])\.)/.test(h)) return true;
  if (h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80:')) return true;
  return false;
}

async function proxyAudioStream(request, targetUrl, referer, allowOrigin) {
  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    throw createError('无效的音频地址', 400);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw createError('仅支持 HTTP/HTTPS 音频流', 400);
  }
  if (isUnsafeHostname(parsed.hostname)) {
    throw createError('禁止访问内网地址', 403);
  }

  const upstreamHeaders = new Headers({
    'User-Agent': BROWSER_UA,
    Accept: '*/*',
  });

  const rangeHeader = request.headers.get('Range');
  if (rangeHeader) {
    upstreamHeaders.set('Range', rangeHeader);
  }
  if (referer && /^https?:\/\//i.test(referer)) {
    upstreamHeaders.set('Referer', referer);
  }

  const upstream = await fetch(parsed.toString(), {
    method: request.method === 'HEAD' ? 'HEAD' : 'GET',
    headers: upstreamHeaders,
    redirect: 'follow',
  });

  const outHeaders = new Headers(buildCorsHeaders(allowOrigin));
  let contentType = upstream.headers.get('Content-Type') || '';
  if (!contentType || contentType.includes('octet-stream')) {
    if (/\.m4a|\.mp4/i.test(parsed.pathname)) contentType = 'audio/mp4';
    else if (/\.m3u8?/i.test(parsed.pathname)) contentType = 'application/vnd.apple.mpegurl';
    else if (/\.flac/i.test(parsed.pathname)) contentType = 'audio/flac';
    else contentType = 'audio/mpeg';
  }
  outHeaders.set('Content-Type', contentType);
  outHeaders.set('Accept-Ranges', upstream.headers.get('Accept-Ranges') || 'bytes');

  for (const h of ['Content-Length', 'Content-Range', 'ETag', 'Last-Modified']) {
    const v = upstream.headers.get(h);
    if (v) outHeaders.set(h, v);
  }
  outHeaders.set('Cache-Control', 'public, max-age=3600');

  return new Response(request.method === 'HEAD' ? null : upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: outHeaders,
  });
}

/* =========================================================================
 * 6. Random Discover Playlists (Real-Time Trending + Personal Taste Mix)
 * ========================================================================= */

function shuffleArray(list) {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function trackDedupeKey(title, artist) {
  const t = normalizeText(cleanSearchTitle(title));
  const primaryArtist = String(artist || '').split(/[,/&、]+/)[0] || '';
  const a = normalizeText(primaryArtist);
  return `${t}|${a}`;
}

function makeTrackId(prefix, title, artist) {
  const raw = `${title}::${artist}`;
  let h = 2166136261;
  for (let i = 0; i < raw.length; i++) {
    h ^= raw.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${prefix}_${(h >>> 0).toString(36)}`;
}

async function fetchNeteaseChartTracks(playlistId, limit = 40) {
  try {
    const r = await fetch(`https://music.163.com/api/v6/playlist/detail?id=${encodeURIComponent(playlistId)}&n=${limit}`, {
      headers: { 'User-Agent': DESKTOP_UA, Referer: 'https://music.163.com/' },
      signal: AbortSignal.timeout(4800),
    });
    if (!r.ok) return [];
    const j = await r.json();
    const list = Array.isArray(j?.playlist?.tracks) ? j.playlist.tracks : [];
    return list
      .filter((t) => t?.name)
      .slice(0, limit)
      .map((t) => {
        const artist = Array.isArray(t.ar) ? t.ar.map((a) => a.name).filter(Boolean).join(', ') : '';
        return {
          id: makeTrackId('ne', t.name, artist),
          uri: '',
          title: t.name,
          artist,
          durationMs: Number(t.dt || 0),
          explicit: false,
          previewUrl: null,
          cover: (t.al?.picUrl || '').replace(/^http:\/\//i, 'https://'),
        };
      });
  } catch {
    return [];
  }
}

async function fetchAppleRssChartTracks(country = 'us', limit = 30) {
  try {
    const r = await fetch(
      `https://rss.applemarketingtools.com/api/v2/${encodeURIComponent(country)}/music/most-played/${limit}/songs.json`,
      {
        headers: { 'User-Agent': DESKTOP_UA },
        signal: AbortSignal.timeout(4500),
      }
    );
    if (!r.ok) return [];
    const j = await r.json();
    const list = Array.isArray(j?.feed?.results) ? j.feed.results : [];
    return list
      .filter((x) => x?.name)
      .map((x) => ({
        id: makeTrackId(`am_${country}`, x.name, x.artistName || ''),
        uri: '',
        title: x.name,
        artist: x.artistName || '',
        durationMs: 0,
        explicit: x.contentAdvisoryRating === 'Explicit',
        previewUrl: null,
        cover: String(x.artworkUrl100 || '').replace(/100x100bb/i, '600x600bb'),
      }));
  } catch {
    return [];
  }
}

async function fetchDeezerChartTracks(limit = 35) {
  try {
    const r = await fetch(`https://api.deezer.com/chart/0/tracks?limit=${limit}`, {
      headers: { 'User-Agent': DESKTOP_UA },
      signal: AbortSignal.timeout(4500),
    });
    if (!r.ok) return [];
    const j = await r.json();
    const list = Array.isArray(j?.data) ? j.data : [];
    return list
      .filter((t) => t?.title)
      .map((t) => ({
        id: makeTrackId('dz', t.title, t.artist?.name || ''),
        uri: '',
        title: t.title,
        artist: t.artist?.name || '',
        durationMs: Number(t.duration || 0) * 1000,
        explicit: Boolean(t.explicit_lyrics),
        previewUrl: t.preview || null,
        cover: t.album?.cover_big || t.album?.cover_medium || '',
      }));
  } catch {
    return [];
  }
}

function dedupeAndPick(buckets, targetCount, excludeKeys = new Set(), maxPerArtist = 3) {
  const seen = new Set(excludeKeys);
  const artistCounts = new Map();
  const result = [];

  for (const bucket of buckets) {
    const shuffled = shuffleArray(bucket.items || []);
    let pickedHere = 0;
    const quota = bucket.quota || targetCount;

    for (const tr of shuffled) {
      if (result.length >= targetCount || pickedHere >= quota) break;
      if (!tr?.title) continue;
      const key = trackDedupeKey(tr.title, tr.artist);
      if (!key || seen.has(key)) continue;

      const primaryArtist = normalizeText(String(tr.artist || '').split(/[,/&、]+/)[0] || '');
      if (primaryArtist) {
        const cnt = artistCounts.get(primaryArtist) || 0;
        if (cnt >= maxPerArtist) continue;
        artistCounts.set(primaryArtist, cnt + 1);
      }

      seen.add(key);
      result.push(tr);
      pickedHere++;
    }
  }

  return shuffleArray(result);
}

async function generateTrendingPlaylist(region = 'mix', count = 30) {
  const validRegion = ['mix', 'cn', 'global', 'jp'].includes(region) ? region : 'mix';

  let buckets = [];
  let subtitle = '综合热榜（华语 · 欧美 · 日语） · 实时随机';

  if (validRegion === 'cn') {
    const [neHot, neSoar, amCn] = await Promise.all([
      fetchNeteaseChartTracks('3778678', 45),
      fetchNeteaseChartTracks('19723756', 35),
      fetchAppleRssChartTracks('cn', 30),
    ]);
    buckets = [
      { items: [...neHot, ...neSoar], quota: Math.ceil(count * 0.7) },
      { items: amCn, quota: count },
    ];
    subtitle = '华语流行热榜 · 网易云 & Apple Music 实时随机';
  } else if (validRegion === 'global') {
    const [dzGlobal, amUs] = await Promise.all([
      fetchDeezerChartTracks(40),
      fetchAppleRssChartTracks('us', 35),
    ]);
    buckets = [
      { items: dzGlobal, quota: Math.ceil(count * 0.55) },
      { items: amUs, quota: count },
    ];
    subtitle = '欧美流行热榜 · 全球实时榜单随机';
  } else if (validRegion === 'jp') {
    const [amJp, neJp] = await Promise.all([
      fetchAppleRssChartTracks('jp', 40),
      fetchNeteaseChartTracks('60131', 35),
    ]);
    buckets = [
      { items: amJp, quota: Math.ceil(count * 0.6) },
      { items: neJp, quota: count },
    ];
    subtitle = '日语热门榜单 · 日本实时流行随机';
  } else {
    const [neHot, amCn, dzGlobal, amUs, amJp] = await Promise.all([
      fetchNeteaseChartTracks('3778678', 40),
      fetchAppleRssChartTracks('cn', 25),
      fetchDeezerChartTracks(35),
      fetchAppleRssChartTracks('us', 25),
      fetchAppleRssChartTracks('jp', 25),
    ]);
    buckets = [
      { items: [...neHot, ...amCn], quota: Math.round(count * 0.44) },
      { items: [...dzGlobal, ...amUs], quota: Math.round(count * 0.34) },
      { items: amJp, quota: Math.round(count * 0.28) },
      { items: [...neHot, ...dzGlobal, ...amUs, ...amCn, ...amJp], quota: count },
    ];
  }

  const tracks = dedupeAndPick(buckets, count, new Set(), 2);
  if (!tracks.length) {
    throw createError('暂未能拉取到流行榜单数据，请稍后重试', 502);
  }

  const cover = tracks.find((t) => t.cover)?.cover || '';
  return {
    id: 'discover_trending',
    type: 'trending',
    region: validRegion,
    isGenerated: true,
    name: '流行热歌随机推荐',
    subtitle,
    cover,
    trackCount: tracks.length,
    tracks,
  };
}

async function fetchNeteaseSimilarTracks(seed) {
  try {
    const q = `${cleanSearchTitle(seed.title)} ${String(seed.artist || '').split(/[,/&、]+/)[0] || ''}`.trim();
    if (!q) return [];
    const sr = await fetch('https://music.163.com/api/cloudsearch/pc', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': DESKTOP_UA,
        Referer: 'https://music.163.com/',
      },
      body: `s=${encodeURIComponent(q)}&type=1&limit=3`,
      signal: AbortSignal.timeout(4000),
    });
    if (!sr.ok) return [];
    const sj = await sr.json();
    const songId = sj?.result?.songs?.[0]?.id;
    if (!songId) return [];

    const simR = await fetch(`https://music.163.com/api/v1/discovery/simiSong?songid=${songId}&limit=10`, {
      headers: { 'User-Agent': DESKTOP_UA, Referer: 'https://music.163.com/' },
      signal: AbortSignal.timeout(4200),
    });
    if (!simR.ok) return [];
    const simJ = await simR.json();
    const rows = Array.isArray(simJ?.songs) ? simJ.songs : [];
    return rows
      .filter((s) => s?.name)
      .map((s) => {
        const artist = Array.isArray(s.artists) ? s.artists.map((a) => a.name).filter(Boolean).join(', ') : '';
        return {
          id: makeTrackId('nesim', s.name, artist),
          uri: '',
          title: s.name,
          artist,
          durationMs: Number(s.duration || 0),
          explicit: false,
          previewUrl: null,
          cover: (s.album?.picUrl || '').replace(/^http:\/\//i, 'https://'),
        };
      });
  } catch {
    return [];
  }
}

async function fetchDeezerArtistRadioTracks(artistName) {
  try {
    if (!artistName) return [];
    const sr = await fetch(`https://api.deezer.com/search/artist?q=${encodeURIComponent(artistName)}&limit=1`, {
      headers: { 'User-Agent': DESKTOP_UA },
      signal: AbortSignal.timeout(4000),
    });
    if (!sr.ok) return [];
    const artist = (await sr.json())?.data?.[0];
    if (!artist?.id) return [];

    const rr = await fetch(`https://api.deezer.com/artist/${artist.id}/radio?limit=14`, {
      headers: { 'User-Agent': DESKTOP_UA },
      signal: AbortSignal.timeout(4200),
    });
    if (!rr.ok) return [];
    const rows = (await rr.json())?.data || [];
    return rows
      .filter((t) => t?.title)
      .map((t) => ({
        id: makeTrackId('dzrad', t.title, t.artist?.name || ''),
        uri: '',
        title: t.title,
        artist: t.artist?.name || '',
        durationMs: Number(t.duration || 0) * 1000,
        explicit: Boolean(t.explicit_lyrics),
        previewUrl: t.preview || null,
        cover: t.album?.cover_big || t.album?.cover_medium || '',
      }));
  } catch {
    return [];
  }
}

async function fetchItunesArtistTracks(artistName) {
  try {
    if (!artistName) return [];
    const r = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(artistName)}&media=music&entity=song&limit=10`,
      { signal: AbortSignal.timeout(3800) }
    );
    if (!r.ok) return [];
    const rows = (await r.json())?.results || [];
    const targetNorm = normalizeText(artistName);
    return rows
      .filter((x) => {
        if (!x?.trackName) return false;
        const aNorm = normalizeText(x.artistName || '');
        return !targetNorm || aNorm.includes(targetNorm) || targetNorm.includes(aNorm);
      })
      .map((x) => ({
        id: makeTrackId('itart', x.trackName, x.artistName || ''),
        uri: '',
        title: x.trackName,
        artist: x.artistName || '',
        durationMs: Number(x.trackTimeMillis || 0),
        explicit: x.trackExplicitness === 'explicit',
        previewUrl: x.previewUrl || null,
        cover: String(x.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
      }));
  } catch {
    return [];
  }
}

async function generatePersonalRecommendations(payload) {
  const rawSeeds = Array.isArray(payload.seeds) ? payload.seeds : [];
  const rawArtists = Array.isArray(payload.artists) ? payload.artists : [];
  const rawExclude = Array.isArray(payload.exclude) ? payload.exclude : [];
  const count = Math.min(50, Math.max(10, Number(payload.count || 30)));

  const seeds = rawSeeds
    .filter((s) => s && typeof s.title === 'string' && s.title.trim())
    .slice(0, 6);

  const artistSet = [];
  const seenArtists = new Set();
  for (const a of [...rawArtists, ...seeds.map((s) => String(s.artist || '').split(/[,/&、]+/)[0] || '')]) {
    const cleanA = String(a || '').trim();
    const normA = normalizeText(cleanA);
    if (!normA || seenArtists.has(normA)) continue;
    seenArtists.add(normA);
    artistSet.push(cleanA);
    if (artistSet.length >= 6) break;
  }

  if (!seeds.length && !artistSet.length) {
    throw createError('请先导入至少一个你的 Spotify 歌单或 CSV 收藏，再生成专属推荐', 400);
  }

  const excludeKeys = new Set();
  for (const ex of rawExclude.slice(0, 600)) {
    if (typeof ex === 'string' && ex.includes('|')) {
      const [t, a] = ex.split('|');
      excludeKeys.add(trackDedupeKey(t, a));
    }
  }
  for (const s of seeds) {
    excludeKeys.add(trackDedupeKey(s.title, s.artist));
  }

  const [simiLists, radioLists, artistDeepLists] = await Promise.all([
    Promise.all(seeds.slice(0, 5).map((s) => fetchNeteaseSimilarTracks(s))),
    Promise.all(artistSet.slice(0, 4).map((a) => fetchDeezerArtistRadioTracks(a))),
    Promise.all(artistSet.slice(0, 3).map((a) => fetchItunesArtistTracks(a))),
  ]);

  const simiPool = simiLists.flat();
  const radioPool = radioLists.flat();
  const deepPool = artistDeepLists.flat();

  // First try strictly excluding tracks already in the user's saved library
  let tracks = dedupeAndPick(
    [
      { items: simiPool, quota: Math.ceil(count * 0.5) },
      { items: radioPool, quota: Math.ceil(count * 0.4) },
      { items: deepPool, quota: Math.ceil(count * 0.35) },
      { items: [...simiPool, ...radioPool, ...deepPool], quota: count },
    ],
    count,
    excludeKeys,
    3
  );

  // If library already owns almost everything returned, allow a relaxed pass so it never returns empty
  if (tracks.length < 10) {
    const existingIds = new Set(tracks.map((t) => trackDedupeKey(t.title, t.artist)));
    const extra = dedupeAndPick(
      [{ items: [...simiPool, ...radioPool, ...deepPool], quota: count - tracks.length }],
      count - tracks.length,
      existingIds,
      4
    );
    tracks = shuffleArray([...tracks, ...extra]);
  }

  if (!tracks.length) {
    throw createError('暂未能根据当前收藏生成相似推荐，可稍后再试或导入更多歌单', 404);
  }

  const seedNames = artistSet.slice(0, 3).join(' · ');
  const cover = tracks.find((t) => t.cover)?.cover || '';
  return {
    id: 'discover_personal',
    type: 'personal',
    isGenerated: true,
    name: '猜你喜欢 · 收藏专属推荐',
    subtitle: seedNames ? `根据「${seedNames}」等收藏口味发掘` : '根据你收藏的歌单智能推荐',
    cover,
    trackCount: tracks.length,
    tracks,
  };
}

/* =========================================================================
 * 7. Interactive Track Catalog Search (Regional Apple/iTunes + NetEase Original-First)
 * ========================================================================= */

const SEARCH_NO_VOCAL_EXTRA = [
  'オルゴール',
  'ピアノ',
  'inst version',
  'piano collection',
  '轻音乐',
  '钢琴',
  '吉他',
  '提琴',
  '古筝',
  '笛子',
  '口琴',
  '二胡',
  '演奏',
  'relaxing',
  'coffee',
  'study music',
  'sleep music',
  'lullaby',
  'bgm',
  'pop beat',
  'beat',
  '片段',
  '试听',
  '3d环绕',
  '环绕版',
];

const SEARCH_COVER_EXTRA = [
  'originally performed by',
  '女版',
  '男版',
  '港风',
  '纯净女声',
  '深情版',
  '沙哑版',
  '空灵版',
  '遗憾版',
  '失恋版',
  'emo版',
  '正式版',
  '粤语版',
  '摇滚版',
  'r&b版',
  'dj',
  '0.8x',
  '0.9x',
  '1.1x',
  '1.2x',
  '倍速',
  '降调',
  '升调',
  '咚鼓',
  '卡点',
  '合唱版',
  '蒙面歌王',
  '好声音',
  '我是歌手',
  '声生不息',
  '治愈',
  '温柔',
  '烟嗓',
];

const ALLOWED_EDITION_PAREN_RE =
  /album|single|remaster|explicit|clean|deluxe|bonus|edition|movie|film|drama|ost|theme|电影|电视|动画|剧集|主题曲|片尾曲|片头曲|插曲|影视|官方|完整|原声|中文|日文|英文|国语|粤语|日语|英语|featured|feat\.?|ft\.?/i;

function classifySearchVariant(item, qFoldedLower) {
  const titleFolded = foldTraditionalToSimplified(item.title || '').toLowerCase();
  const artistFolded = foldTraditionalToSimplified(item.artist || '').toLowerCase();
  const albumFolded = foldTraditionalToSimplified(item.album || '').toLowerCase();
  const fullFolded = `${titleFolded} ${artistFolded} ${albumFolded}`;

  const hitAny = (words) => {
    for (const w of words) {
      if (hasWordToken(fullFolded, w) && !hasWordToken(qFoldedLower, w)) {
        return true;
      }
    }
    return false;
  };

  if (hitAny(NO_VOCAL_WORDS) || hitAny(SEARCH_NO_VOCAL_EXTRA)) {
    return 'no_vocal';
  }
  if (hitAny(STRONG_VARIANT_WORDS) || hitAny(SEARCH_COVER_EXTRA)) {
    return 'cover';
  }

  // Catch sneaky NetEase / iTunes cover tags like "(R&B版)" / "(港风女声版)" / "（治愈版）"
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

  if (hitAny(SECONDARY_VARIANT_WORDS)) {
    return 'cover';
  }

  return '';
}

async function fetchItunesCatalog(query, country, limit, originTag) {
  try {
    const url = `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=song&country=${country}&limit=${limit}`;
    const r = await fetch(url, { signal: AbortSignal.timeout(4200) });
    if (!r.ok) return [];
    const rows = (await r.json())?.results || [];
    return rows
      .filter((x) => x?.trackName)
      .map((x, idx) => ({
        id: makeTrackId('sr_it', x.trackName, x.artistName || ''),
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

async function fetchNeteaseCatalog(query, limit = 16) {
  try {
    const sr = await fetch('https://music.163.com/api/cloudsearch/pc', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': DESKTOP_UA,
        Referer: 'https://music.163.com/',
      },
      body: `s=${encodeURIComponent(query)}&type=1&limit=${limit}`,
      signal: AbortSignal.timeout(4500),
    });
    if (!sr.ok) return [];
    const sj = await sr.json();
    const rows = Array.isArray(sj?.result?.songs) ? sj.result.songs : [];
    return rows
      .filter((s) => s?.name)
      .map((s, idx) => {
        const artist = Array.isArray(s.ar) ? s.ar.map((a) => a.name).filter(Boolean).join(', ') : '';
        return {
          id: makeTrackId('sr_ne', s.name, artist),
          uri: '',
          title: s.name,
          artist,
          album: s.al?.name || '',
          durationMs: Number(s.dt || 0),
          explicit: false,
          previewUrl: null,
          cover: (s.al?.picUrl || '').replace(/^http:\/\//i, 'https://'),
          _origin: 'netease',
          _catalog: 'netease',
          _rank: idx,
        };
      });
  } catch {
    return [];
  }
}

async function searchTracksCatalog(query, limit = 24, { includeItunes = true } = {}) {
  const cleanQ = String(query || '').trim();
  const qNorm = normalizeText(cleanQ);
  const qFoldedLower = foldTraditionalToSimplified(cleanQ).toLowerCase();
  const hasKana = /[\u3040-\u30ff]/.test(cleanQ);
  const hasHan = /[\u3400-\u9fff]/.test(cleanQ);
  const hasCjk = hasKana || hasHan;

  const jobs = [fetchNeteaseCatalog(cleanQ, 16)];
  if (includeItunes) {
    // Only hit the single best regional storefront from Cloudflare's shared IP
    // to minimize Apple iTunes rate limiting (browser client fetches TW/JP/US directly via CORS).
    if (hasKana) {
      jobs.push(fetchItunesCatalog(cleanQ, 'JP', 14, 'itunes_jp'));
    } else if (hasHan) {
      jobs.push(fetchItunesCatalog(cleanQ, 'TW', 16, 'itunes_tw'));
    } else {
      jobs.push(fetchItunesCatalog(cleanQ, 'US', 16, 'itunes_us'));
    }
  }

  const batches = await Promise.all(jobs);
  const combined = batches.flat().map((item) => ({
    ...item,
    _variantType: classifySearchVariant(item, qFoldedLower),
    _titleNorm: normalizeText(item.title),
    _artistNorm: normalizeText(item.artist),
  }));

  // Count how many official / non-variant entries each artist has across storefronts & albums.
  // Original artists usually appear across studio + live albums and multiple storefronts,
  // while random cover uploaders only appear once.
  const artistFreq = new Map();
  const artistSeenAlbum = new Set();
  for (const item of combined) {
    if (!item._artistNorm) continue;
    const isTrustworthy = item._catalog === 'apple' || !item._variantType;
    if (!isTrustworthy) continue;
    const dedupeTag = `${item._artistNorm}::${normalizeText(item.album || item.title)}`;
    if (artistSeenAlbum.has(dedupeTag)) continue;
    artistSeenAlbum.add(dedupeTag);
    artistFreq.set(item._artistNorm, Math.min(6, (artistFreq.get(item._artistNorm) || 0) + 1));
  }

  const scored = combined.map((item) => {
    const { _titleNorm: titleNorm, _artistNorm: artistNorm, _variantType: variantType } = item;
    const fullNorm = `${titleNorm} ${artistNorm}`.trim();

    let score = 26 - item._rank * 1.5;
    if (item._origin === 'itunes_tw' && hasHan) {
      score = 40 - item._rank * 2.2 + 16;
    } else if (item._origin === 'itunes_jp' && hasKana) {
      score = 40 - item._rank * 2.2 + 16;
    } else if (item._origin === 'itunes_jp' && hasHan) {
      score = 34 - item._rank * 2.0 + 8;
    } else if (item._origin === 'itunes_us' && !hasCjk) {
      score = 40 - item._rank * 2.2 + 16;
    } else if (item._origin === 'itunes_us' && hasCjk) {
      score = 26 - item._rank * 1.6;
    }

    if (titleNorm === qNorm) score += 36;
    else if (titleNorm && (titleNorm.includes(qNorm) || qNorm.includes(titleNorm))) score += 22;

    if (artistNorm && qNorm.includes(artistNorm)) score += 26;
    score += Math.round(tokenOverlap(qNorm, fullNorm) * 26);

    // Consensus boost for clean tracks by artists appearing across multiple albums/storefronts
    const aCount = artistFreq.get(artistNorm) || 0;
    if (!variantType && aCount >= 2) {
      score += Math.min(20, (aCount - 1) * 7);
    }

    // Prefer studio-length clean originals from official Apple/iTunes catalog
    if (!variantType && item.durationMs >= 60000 && item.durationMs <= 600000) {
      score += 8;
    }
    if (!variantType && item._catalog === 'apple') {
      score += 6;
    }

    // Strongly demote non-vocal, covers, and live versions unless explicitly requested
    if (variantType === 'no_vocal') score -= 75;
    else if (variantType === 'cover') score -= 60;
    else if (variantType === 'live') score -= 34;

    return { item, score };
  });

  scored.sort((a, b) => b.score - a.score);

  const seenKeys = new Set();
  const keptForMirrorDedupe = [];
  const tracks = [];
  let originalCount = 0;
  let variantCount = 0;
  let appleCount = 0;

  for (const { item } of scored) {
    const key = trackDedupeKey(item.title, item.artist);
    if (!key || seenKeys.has(key)) continue;

    // Dedupe CJK vs Romanized artist mirror from different storefronts (e.g. "富士山下 - 陳奕迅" vs "富士山下 - Eason Chan")
    if (hasCjk && item._titleNorm && item.durationMs > 0) {
      const itemHasCjkArtist = /[\u3040-\u9fff]/.test(item.artist || '');
      const isMirror = keptForMirrorDedupe.some(
        (prev) =>
          prev._titleNorm === item._titleNorm &&
          prev._variantType === item._variantType &&
          Math.abs((prev.durationMs || 0) - item.durationMs) <= 2000 &&
          prev.hasCjkArtist &&
          !itemHasCjkArtist
      );
      if (isMirror) continue;
      keptForMirrorDedupe.push({
        _titleNorm: item._titleNorm,
        _variantType: item._variantType,
        durationMs: item.durationMs,
        hasCjkArtist: itemHasCjkArtist,
      });
    }

    seenKeys.add(key);
    const {
      _origin,
      _catalog,
      _rank,
      _variantType,
      _titleNorm,
      _artistNorm,
      ...cleanTrack
    } = item;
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
