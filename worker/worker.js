/**
 * SpotWave Cloudflare Worker (Origin-Whitelisted + HMAC-Signed Audio Proxy)
 *
 * Security:
 *   - Strictly locks `/api/spotify` and `/api/resolve` to `https://czgbubble.github.io`
 *   - Signs `/api/stream` proxy URLs with a 4-hour HMAC-SHA256 token so:
 *       1) Unauthorized third parties cannot abuse `/api/stream` as an open proxy
 *       2) iOS Safari background audio (`mediaserverd` Range requests without Referer) still works 100%
 */

const ALLOWED_ORIGINS = new Set(['https://czgbubble.github.io']);

// Signing secret for temporary `/api/stream` tokens (override via Cloudflare Worker Secret `STREAM_SECRET` if desired)
const FALLBACK_SIGN_SECRET = 'sw_hmac_czgbubble_9f4c2a7e1d8b6035a2e9c41f7b0d6e3a';
const STREAM_TOKEN_TTL_SEC = 4 * 60 * 60; // 4 hours

const BROWSER_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

let invidiousCache = { ts: 0, list: [] };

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
      // Health check (safe metadata only, lets owner verify deployment & whitelist)
      if (path === '/' || path === '/api/health') {
        return jsonResponse(
          {
            ok: true,
            service: 'spotwave-worker',
            version: '1.1.0',
            whitelist: Array.from(ALLOWED_ORIGINS),
            sources: ['gd-netease', 'gd-kuwo', 'gd-joox', 'gd-ytmusic', 'jiosaavn', 'invidious', 'audius'],
            ts: Date.now(),
          },
          200,
          isAllowedOrigin ? buildCorsHeaders(origin) : {}
        );
      }

      // Signed audio stream proxy (no Origin header required for iOS Safari background Range playback)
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

      // Strict Origin Whitelist for API endpoints
      if (!isAllowedOrigin) {
        return jsonResponse(
          { error: 'Forbidden: origin not allowed' },
          403
        );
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
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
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
    rawUrl.includes('googlevideo.com') ||
    rawUrl.includes('bilivideo.') ||
    rawUrl.includes('kuwo.cn') ||
    rawUrl.includes('music.126.net');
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
 * 2. Multi-Source Free Audio Resolver (iOS Safari Friendly)
 * ========================================================================= */

const NOISE_WORDS = [
  'karaoke',
  'instrumental',
  'slowed',
  'reverb',
  'nightcore',
  'sped up',
  '8d audio',
  'reaction',
  '1 hour',
  '10 hours',
  'cover',
  'piano version',
  'guitar cover',
  'tutorial',
  '伴奏',
  '翻唱',
  '教学',
  '钢琴版',
  '吉他版',
  '纯音乐',
];

function normalizeText(str) {
  return String(str || '')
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

function scoreCandidate(cand, targetTitle, targetArtist, targetDurationSec) {
  const tNorm = normalizeText(targetTitle);
  const aNorm = normalizeText(targetArtist.split(',')[0] || targetArtist);
  const cTitleNorm = normalizeText(cand.title);
  const cArtistNorm = normalizeText(cand.artist);
  const combined = `${cTitleNorm} ${cArtistNorm}`;

  let score = 0;

  if (cTitleNorm === tNorm) score += 55;
  else if (tNorm && (cTitleNorm.includes(tNorm) || tNorm.includes(cTitleNorm))) score += 38;
  else score += Math.round(tokenOverlap(targetTitle, cand.title) * 34);

  if (aNorm) {
    if (cArtistNorm.includes(aNorm) || aNorm.includes(cArtistNorm) || combined.includes(aNorm)) {
      score += 30;
    } else {
      score += Math.round(tokenOverlap(targetArtist, combined) * 22);
    }
  }

  if (targetDurationSec > 20 && cand.durationSec > 20) {
    const diff = Math.abs(cand.durationSec - targetDurationSec);
    if (diff <= 5) score += 18;
    else if (diff <= 12) score += 12;
    else if (diff <= 25) score += 5;
    else if (diff > 90) score -= 25;
  }

  const rawCandLower = `${cand.title} ${cand.artist}`.toLowerCase();
  const rawTargetLower = `${targetTitle} ${targetArtist}`.toLowerCase();
  for (const bad of NOISE_WORDS) {
    if (rawCandLower.includes(bad) && !rawTargetLower.includes(bad)) {
      score -= 22;
    }
  }

  if (cand.isPreview) score -= 60;
  return score;
}

/* --- Source A: GD Studio Music API (netease / kuwo / joox / ytmusic) --- */
async function resolveFromGDStudio(gdSource, title, artist, durationSec, workerOrigin, signSecret) {
  const query = `${title} ${artist.split(',')[0] || ''}`.trim();
  const searchUrl =
    `https://music-api.gdstudio.xyz/api.php?types=search&source=${encodeURIComponent(gdSource)}` +
    `&name=${encodeURIComponent(query)}&count=6&pages=1`;

  const resp = await fetch(searchUrl, {
    headers: { 'User-Agent': BROWSER_UA, Referer: 'https://music.gdstudio.xyz/' },
    signal: AbortSignal.timeout(6000),
  });
  if (!resp.ok) return [];
  const items = await resp.json();
  if (!Array.isArray(items) || !items.length) return [];

  const ranked = items
    .map((item) => {
      const itemArtist = Array.isArray(item.artist) ? item.artist.join(', ') : String(item.artist || '');
      const cand = {
        id: String(item.url_id || item.id || ''),
        title: String(item.name || ''),
        artist: itemArtist,
        durationSec: 0,
        source: `gd-${gdSource}`,
        sourceLabel: formatSourceLabel(`gd-${gdSource}`),
      };
      cand.score = scoreCandidate(cand, title, artist, durationSec);
      return cand;
    })
    .filter((c) => c.id && c.score >= 22)
    .sort((a, b) => b.score - a.score)
    .slice(0, 2);

  const results = [];
  for (const cand of ranked) {
    for (const br of [320, 192, 128]) {
      try {
        const uResp = await fetch(
          `https://music-api.gdstudio.xyz/api.php?types=url&source=${encodeURIComponent(gdSource)}&id=${encodeURIComponent(cand.id)}&br=${br}`,
          {
            headers: { 'User-Agent': BROWSER_UA, Referer: 'https://music.gdstudio.xyz/' },
            signal: AbortSignal.timeout(5500),
          }
        );
        if (!uResp.ok) continue;
        const uData = await uResp.json();
        if (uData?.url && /^https?:\/\//i.test(uData.url)) {
          const wrappedUrl = await wrapStreamUrl(workerOrigin, uData.url, signSecret, 'https://music.gdstudio.xyz/');
          results.push({
            url: wrappedUrl,
            directUrl: uData.url,
            title: cand.title,
            artist: cand.artist,
            source: cand.source,
            sourceLabel: cand.sourceLabel,
            quality: `${uData.br || br}k`,
            mime: uData.url.includes('.m4a') || uData.url.includes('.mp4') ? 'audio/mp4' : 'audio/mpeg',
            score: cand.score,
            isPreview: false,
          });
          break;
        }
      } catch {
        // Try lower bitrate or next candidate
      }
    }
  }
  return results;
}

/* --- Source B: JioSaavn (Direct 320k/160k M4A AAC - Excellent for iOS Safari) --- */
async function resolveFromJioSaavn(title, artist, durationSec, workerOrigin, signSecret) {
  const query = `${title} ${artist.split(',')[0] || ''}`.trim();
  const resp = await fetch(
    `https://saavn.sumit.co/api/search/songs?query=${encodeURIComponent(query)}&page=0&limit=6`,
    {
      headers: { 'User-Agent': BROWSER_UA },
      signal: AbortSignal.timeout(6000),
    }
  );
  if (!resp.ok) return [];
  const data = await resp.json();
  const list = data?.data?.results;
  if (!Array.isArray(list) || !list.length) return [];

  const candidates = [];
  for (const item of list) {
    const downloads = Array.isArray(item.downloadUrl) ? item.downloadUrl : [];
    if (!downloads.length) continue;
    const best =
      downloads.find((d) => d.quality === '320kbps') ||
      downloads.find((d) => d.quality === '160kbps') ||
      downloads[downloads.length - 1];
    if (!best?.url) continue;

    const artistNames = Array.isArray(item.artists?.primary)
      ? item.artists.primary.map((a) => a.name).join(', ')
      : item.primaryArtists || '';
    const coverList = Array.isArray(item.image) ? item.image : [];
    const cover = coverList[coverList.length - 1]?.url || '';

    const wrappedUrl = await wrapStreamUrl(workerOrigin, best.url, signSecret);
    const cand = {
      url: wrappedUrl,
      directUrl: best.url,
      title: decodeHtmlEntities(item.name || ''),
      artist: decodeHtmlEntities(artistNames),
      durationSec: Number(item.duration || 0),
      cover,
      source: 'jiosaavn',
      sourceLabel: 'JioSaavn',
      quality: best.quality || '160k',
      mime: 'audio/mp4',
      isPreview: false,
    };
    cand.score = scoreCandidate(cand, title, artist, durationSec);
    if (cand.score >= 25) candidates.push(cand);
  }

  return candidates.sort((a, b) => b.score - a.score).slice(0, 3);
}

/* --- Source C: Invidious Public Instances (YouTube Audio M4A) --- */
async function getHealthyInvidiousInstances() {
  const now = Date.now();
  if (invidiousCache.list.length && now - invidiousCache.ts < 10 * 60 * 1000) {
    return invidiousCache.list;
  }
  const fallback = [
    'https://inv.nadeko.net',
    'https://invidious.nerdvpn.de',
    'https://inv.perditum.com',
    'https://yewtu.be',
  ];
  try {
    const resp = await fetch('https://api.invidious.io/instances.json?sort_by=health', {
      signal: AbortSignal.timeout(4000),
    });
    if (resp.ok) {
      const rows = await resp.json();
      const healthy = rows
        .filter((r) => Array.isArray(r) && r[1]?.type === 'https' && r[1]?.api === true && r[1]?.uri)
        .slice(0, 5)
        .map((r) => r[1].uri.replace(/\/+$/, ''));
      if (healthy.length) {
        invidiousCache = { ts: now, list: healthy };
        return healthy;
      }
    }
  } catch {
    // Use fallback list
  }
  invidiousCache = { ts: now, list: fallback };
  return fallback;
}

async function resolveFromInvidious(title, artist, durationSec, prefer, workerOrigin, signSecret) {
  const instances = await getHealthyInvidiousInstances();
  const query = `${title} ${artist.split(',')[0] || ''} official audio`.trim();

  for (const base of instances.slice(0, 3)) {
    try {
      const sResp = await fetch(
        `${base}/api/v1/search?q=${encodeURIComponent(query)}&type=video`,
        { signal: AbortSignal.timeout(5000) }
      );
      if (!sResp.ok) continue;
      const items = await sResp.json();
      if (!Array.isArray(items) || !items.length) continue;

      const ranked = items
        .filter((it) => it.type === 'video' && it.videoId && it.lengthSeconds > 30 && it.lengthSeconds < 900)
        .map((it) => {
          const cand = {
            videoId: it.videoId,
            title: it.title || '',
            artist: it.author || '',
            durationSec: Number(it.lengthSeconds || 0),
          };
          cand.score = scoreCandidate(cand, title, artist, durationSec);
          return cand;
        })
        .sort((a, b) => b.score - a.score);

      const top = ranked[0];
      if (!top || top.score < 20) continue;

      const vResp = await fetch(`${base}/api/v1/videos/${encodeURIComponent(top.videoId)}`, {
        signal: AbortSignal.timeout(5500),
      });
      if (!vResp.ok) continue;
      const vData = await vResp.json();
      const formats = Array.isArray(vData?.adaptiveFormats) ? vData.adaptiveFormats : [];

      const mp4Audios = formats
        .filter((f) => f.url && String(f.type || '').startsWith('audio/mp4'))
        .sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0));

      const anyAudios = formats
        .filter((f) => f.url && String(f.type || '').startsWith('audio/'))
        .sort((a, b) => Number(b.bitrate || 0) - Number(a.bitrate || 0));

      const picked = prefer === 'mp4' ? mp4Audios[0] : mp4Audios[0] || anyAudios[0];
      if (!picked?.url) continue;

      const rawAudioUrl = picked.url.startsWith('/') ? `${base}${picked.url}` : picked.url;
      const kbps = picked.bitrate ? `${Math.round(Number(picked.bitrate) / 1000)}k` : 'M4A';
      const wrappedUrl = await wrapStreamUrl(workerOrigin, rawAudioUrl, signSecret);

      return [
        {
          url: wrappedUrl,
          directUrl: rawAudioUrl,
          title: top.title,
          artist: top.artist,
          durationSec: top.durationSec,
          source: 'invidious',
          sourceLabel: 'YouTube 音频',
          quality: kbps,
          mime: String(picked.type || 'audio/mp4').split(';')[0],
          score: top.score,
          isPreview: false,
        },
      ];
    } catch {
      // Try next Invidious instance
    }
  }
  return [];
}

/* --- Source D: Audius Open Decentralized Catalog (Direct MP3 Stream) --- */
async function resolveFromAudius(title, artist, durationSec) {
  const query = `${title} ${artist.split(',')[0] || ''}`.trim();
  const resp = await fetch(
    `https://api.audius.co/v1/tracks/search?query=${encodeURIComponent(query)}&app_name=spotwave`,
    { signal: AbortSignal.timeout(5500) }
  );
  if (!resp.ok) return [];
  const json = await resp.json();
  const rows = Array.isArray(json?.data) ? json.data : [];

  const candidates = [];
  for (const item of rows.slice(0, 8)) {
    if (!item?.id || item.is_stream_gated) continue;
    const cand = {
      url: `https://api.audius.co/v1/tracks/${encodeURIComponent(item.id)}/stream?app_name=spotwave`,
      title: item.title || '',
      artist: item.user?.name || '',
      durationSec: Number(item.duration || 0),
      cover: item.artwork?.['480x480'] || item.artwork?.['150x150'] || '',
      source: 'audius',
      sourceLabel: 'Audius',
      quality: '320k',
      mime: 'audio/mpeg',
      isPreview: false,
    };
    cand.score = scoreCandidate(cand, title, artist, durationSec);
    if (cand.score >= 30) candidates.push(cand);
  }
  return candidates.sort((a, b) => b.score - a.score).slice(0, 2);
}

/* --- Source E: iTunes Fallback (30s AAC Preview + Hi-Res Artwork) --- */
async function resolveFromItunesPreview(title, artist, durationSec) {
  const query = `${title} ${artist.split(',')[0] || ''}`.trim();
  const resp = await fetch(
    `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=song&limit=5`,
    { signal: AbortSignal.timeout(4500) }
  );
  if (!resp.ok) return [];
  const data = await resp.json();
  const rows = Array.isArray(data?.results) ? data.results : [];
  const candidates = [];
  for (const item of rows) {
    if (!item.previewUrl) continue;
    const cand = {
      url: item.previewUrl,
      title: item.trackName || '',
      artist: item.artistName || '',
      durationSec: Math.round(Number(item.trackTimeMillis || 30000) / 1000),
      cover: (item.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
      source: 'itunes-preview',
      sourceLabel: 'iTunes 30s 试听',
      quality: 'AAC 30s',
      mime: 'audio/mp4',
      isPreview: true,
    };
    cand.score = scoreCandidate(cand, title, artist, durationSec);
    candidates.push(cand);
  }
  return candidates.sort((a, b) => b.score - a.score).slice(0, 1);
}

function formatSourceLabel(src) {
  const map = {
    'gd-netease': '网易云 · GD',
    'gd-kuwo': '酷我 · GD',
    'gd-joox': 'JOOX · GD',
    'gd-ytmusic': 'YT Music · GD',
    jiosaavn: 'JioSaavn',
    invidious: 'YouTube 音频',
    audius: 'Audius',
    'itunes-preview': 'iTunes 30s 试听',
  };
  return map[src] || src;
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

async function runSingleSource(src, ctx) {
  const { title, artist, durationSec, prefer, workerOrigin, signSecret } = ctx;
  try {
    switch (src) {
      case 'gd-netease':
        return await resolveFromGDStudio('netease', title, artist, durationSec, workerOrigin, signSecret);
      case 'gd-kuwo':
        return await resolveFromGDStudio('kuwo', title, artist, durationSec, workerOrigin, signSecret);
      case 'gd-joox':
        return await resolveFromGDStudio('joox', title, artist, durationSec, workerOrigin, signSecret);
      case 'gd-ytmusic':
        return await resolveFromGDStudio('ytmusic', title, artist, durationSec, workerOrigin, signSecret);
      case 'jiosaavn':
        return await resolveFromJioSaavn(title, artist, durationSec, workerOrigin, signSecret);
      case 'invidious':
        return await resolveFromInvidious(title, artist, durationSec, prefer, workerOrigin, signSecret);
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
  const { source, allCandidates, title, artist, durationSec } = ctx;
  const allSources = ['gd-netease', 'jiosaavn', 'gd-joox', 'gd-kuwo', 'gd-ytmusic', 'invidious', 'audius'];

  let collected = [];

  if (source && source !== 'auto' && allSources.includes(source)) {
    collected = await runSingleSource(source, ctx);
  } else if (allCandidates) {
    const settled = await Promise.allSettled(
      ['gd-netease', 'jiosaavn', 'gd-joox', 'gd-kuwo', 'invidious', 'audius'].map((s) => runSingleSource(s, ctx))
    );
    for (const r of settled) {
      if (r.status === 'fulfilled' && Array.isArray(r.value)) {
        collected.push(...r.value);
      }
    }
  } else {
    const wave1 = await Promise.allSettled([
      runSingleSource('gd-netease', ctx),
      runSingleSource('jiosaavn', ctx),
      runSingleSource('gd-joox', ctx),
    ]);
    for (const r of wave1) {
      if (r.status === 'fulfilled' && Array.isArray(r.value)) collected.push(...r.value);
    }

    const bestWave1 = collected.sort((a, b) => b.score - a.score)[0];
    if (!bestWave1 || bestWave1.score < 52) {
      const wave2 = await Promise.allSettled([
        runSingleSource('gd-kuwo', ctx),
        runSingleSource('gd-ytmusic', ctx),
        runSingleSource('invidious', ctx),
        runSingleSource('audius', ctx),
      ]);
      for (const r of wave2) {
        if (r.status === 'fulfilled' && Array.isArray(r.value)) collected.push(...r.value);
      }
    }
  }

  const seen = new Set();
  const deduped = [];
  for (const item of collected.sort((a, b) => b.score - a.score)) {
    const key = item.directUrl || item.url;
    if (!key || seen.has(key)) continue;
    seen.add(key);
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
    candidates: deduped.slice(0, 8),
  };
}

/* =========================================================================
 * 3. Range-Aware Audio Stream Proxy (Critical for iOS Safari Background Play)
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
    else if (/\.flac/i.test(parsed.pathname)) contentType = 'audio/flac';
    else if (/\.webm/i.test(parsed.pathname)) contentType = 'audio/webm';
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
