/**
 * SpotWave Client:
 *   - Public Spotify playlist/album/track link parser (Option A only)
 *   - Cloudflare Worker API client + direct browser fallback (for quick preview before Worker setup)
 *   - LRCLIB synced lyrics fetcher
 */

const SETTINGS_KEY = 'spotwave_settings_v1';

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
      workerUrl: normalizeWorkerUrl(parsed.workerUrl || ''),
      preferredSource: parsed.preferredSource || 'auto',
    };
  } catch {
    return { workerUrl: '', preferredSource: 'auto' };
  }
}

export function saveSettings(partial) {
  const merged = { ...loadSettings(), ...partial };
  merged.workerUrl = normalizeWorkerUrl(merged.workerUrl || '');
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged));
  return merged;
}

export function normalizeWorkerUrl(url) {
  let s = String(url || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  return s.replace(/\/+$/, '');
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

export function parseSpotifyRefLocal(input) {
  const cleaned = extractSpotifyUrlFromText(input);
  const uriMatch = cleaned.match(/spotify:(playlist|album|track|artist):([A-Za-z0-9]{22})/i);
  if (uriMatch) return { type: uriMatch[1].toLowerCase(), id: uriMatch[2] };
  const urlMatch = cleaned.match(
    /open\.spotify\.com\/(?:intl-[a-z0-9-]+\/)?(?:embed\/)?(playlist|album|track|artist)\/([A-Za-z0-9]{22})/i
  );
  if (urlMatch) return { type: urlMatch[1].toLowerCase(), id: urlMatch[2] };
  return null;
}

export async function testWorkerHealth(workerUrl) {
  const base = normalizeWorkerUrl(workerUrl);
  if (!base) throw new Error('请输入 Cloudflare Worker 地址');
  const t0 = performance.now();
  const resp = await fetch(`${base}/api/health`, {
    signal: AbortSignal.timeout(7000),
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const data = await resp.json();
  if (!data?.ok) throw new Error('返回格式异常，请检查是否部署了最新的 worker.js');
  return {
    ok: true,
    latencyMs: Math.round(performance.now() - t0),
    version: data.version || '1.0',
    sources: data.sources || [],
  };
}

/**
 * Import a public Spotify playlist/album/track link.
 * Primary path: User's Cloudflare Worker (`/api/spotify`).
 * Fallback path (when Worker URL is not yet configured): Public CORS relay -> Spotify Embed HTML.
 */
export async function importSpotifyLink(rawInput) {
  const spotifyUrl = extractSpotifyUrlFromText(rawInput);
  if (!spotifyUrl) {
    throw new Error('请先粘贴 Spotify 公开歌单链接');
  }

  const { workerUrl } = loadSettings();

  if (workerUrl) {
    const resp = await fetch(`${workerUrl}/api/spotify?url=${encodeURIComponent(spotifyUrl)}`, {
      signal: AbortSignal.timeout(15000),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      throw new Error(data?.error || `Worker 返回 HTTP ${resp.status}`);
    }
    return data;
  }

  // Fallback when no Worker is configured yet
  const ref = parseSpotifyRefLocal(spotifyUrl);
  if (!ref) {
    throw new Error(
      '短链接（spotify.link）或未识别链接需要先在右上角「配置 Worker」中填入免费的 Cloudflare Worker；或粘贴完整的 open.spotify.com/playlist/... 链接。'
    );
  }

  const embedUrl = `https://open.spotify.com/embed/${ref.type}/${ref.id}`;
  const relays = [
    (u) => `https://api.allorigins.win/raw?url=${encodeURIComponent(u)}`,
    (u) => `https://api.codetabs.com/v1/proxy?quest=${encodeURIComponent(u)}`,
  ];

  let html = '';
  for (const makeRelay of relays) {
    try {
      const r = await fetch(makeRelay(embedUrl), { signal: AbortSignal.timeout(10000) });
      if (r.ok) {
        const text = await r.text();
        if (text.includes('__NEXT_DATA__')) {
          html = text;
          break;
        }
      }
    } catch {
      // Try next public relay
    }
  }

  if (!html) {
    throw new Error(
      '公共跨域通道暂时不可用，请点击右上角「配置 Worker」花 1 分钟免费部署你的 Cloudflare Worker，导入与播放都会稳定得多。'
    );
  }

  return parseSpotifyEmbedHtml(html, ref);
}

function parseSpotifyEmbedHtml(html, ref) {
  const match = html.match(/<script\s+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
  if (!match) {
    throw new Error('未能解析该公开页面，请确认歌单已设为公开');
  }
  const nextData = JSON.parse(match[1]);
  const entity = nextData?.props?.pageProps?.state?.data?.entity;
  if (!entity) {
    throw new Error('歌单可能是私密的或已不存在，请确认已设为公开');
  }

  const coverCandidates = [
    ...(entity?.visualIdentity?.image || []),
    ...(entity?.coverArt?.sources || []),
  ].filter((x) => x?.url);
  coverCandidates.sort((a, b) => (b.maxWidth || b.width || 0) - (a.maxWidth || a.width || 0));
  const cover = coverCandidates[0]?.url || '';

  let tracks = [];
  if (ref.type === 'track') {
    const artistNames = Array.isArray(entity.artists)
      ? entity.artists.map((a) => a.name).join(', ')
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
      .map((t, idx) => {
        const idMatch = typeof t.uri === 'string' ? t.uri.match(/track:([A-Za-z0-9]{22})/) : null;
        return {
          id: idMatch ? idMatch[1] : `sp_${idx}`,
          uri: t.uri || '',
          title: t.title || t.name || '',
          artist: (t.subtitle || '').replace(/\u00a0/g, ' ').trim(),
          durationMs: Number(t.duration || 0),
          explicit: Boolean(t.isExplicit),
          previewUrl: t.audioPreview?.url || null,
        };
      });
  }

  if (!tracks.length) {
    throw new Error('未在歌单中读取到曲目');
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

/**
 * Resolve free full-length audio stream for a Spotify track.
 * Uses Worker `/api/resolve` when configured; falls back to direct CORS-enabled APIs (JioSaavn / Audius / iTunes) otherwise.
 */
export async function resolveTrackAudio(track, options = {}) {
  const { workerUrl, preferredSource } = loadSettings();
  const source = options.source || preferredSource || 'auto';
  const allCandidates = Boolean(options.allCandidates);
  const prefer = isAppleMobileOrSafari() ? 'mp4' : 'any';
  const durationSec = Math.round((track.durationMs || 0) / 1000);

  if (workerUrl) {
    const params = new URLSearchParams({
      title: track.title,
      artist: track.artist || '',
      duration: String(durationSec),
      source,
      prefer,
    });
    if (allCandidates) params.set('all', '1');

    const resp = await fetch(`${workerUrl}/api/resolve?${params.toString()}`, {
      signal: AbortSignal.timeout(16000),
    });
    if (resp.ok) {
      const data = await resp.json();
      if (data?.found && data?.best?.url) {
        return data;
      }
    }
  }

  // Direct browser fallback (CORS-friendly sources) when Worker isn't configured or returned nothing
  return resolveDirectInBrowser(track, durationSec, source);
}

async function resolveDirectInBrowser(track, durationSec, source) {
  const query = `${track.title} ${(track.artist || '').split(',')[0] || ''}`.trim();
  const candidates = [];

  const tasks = [];
  if (source === 'auto' || source === 'jiosaavn') {
    tasks.push(
      fetch(`https://saavn.sumit.co/api/search/songs?query=${encodeURIComponent(query)}&page=0&limit=5`, {
        signal: AbortSignal.timeout(6500),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((json) => {
          const rows = json?.data?.results || [];
          for (const item of rows.slice(0, 3)) {
            const dls = item.downloadUrl || [];
            const best =
              dls.find((d) => d.quality === '320kbps') ||
              dls.find((d) => d.quality === '160kbps') ||
              dls[dls.length - 1];
            if (!best?.url) continue;
            const artistNames = Array.isArray(item.artists?.primary)
              ? item.artists.primary.map((a) => a.name).join(', ')
              : '';
            const imgs = item.image || [];
            candidates.push({
              url: best.url,
              title: decodeHtml(item.name || ''),
              artist: decodeHtml(artistNames),
              durationSec: Number(item.duration || 0),
              cover: imgs[imgs.length - 1]?.url || '',
              source: 'jiosaavn',
              sourceLabel: 'JioSaavn (直连)',
              quality: best.quality || '160k',
              mime: 'audio/mp4',
              isPreview: false,
              score: simpleClientScore(item.name, artistNames, track.title, track.artist, Number(item.duration || 0), durationSec),
            });
          }
        })
        .catch(() => {})
    );
  }

  if (source === 'auto' || source === 'audius') {
    tasks.push(
      fetch(`https://api.audius.co/v1/tracks/search?query=${encodeURIComponent(query)}&app_name=spotwave`, {
        signal: AbortSignal.timeout(6500),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((json) => {
          const rows = json?.data || [];
          for (const item of rows.slice(0, 3)) {
            if (!item?.id || item.is_stream_gated) continue;
            candidates.push({
              url: `https://api.audius.co/v1/tracks/${encodeURIComponent(item.id)}/stream?app_name=spotwave`,
              title: item.title || '',
              artist: item.user?.name || '',
              durationSec: Number(item.duration || 0),
              cover: item.artwork?.['480x480'] || item.artwork?.['150x150'] || '',
              source: 'audius',
              sourceLabel: 'Audius (直连)',
              quality: '320k',
              mime: 'audio/mpeg',
              isPreview: false,
              score: simpleClientScore(item.title, item.user?.name, track.title, track.artist, Number(item.duration || 0), durationSec),
            });
          }
        })
        .catch(() => {})
    );
  }

  await Promise.allSettled(tasks);

  const valid = candidates.filter((c) => c.score >= 22).sort((a, b) => b.score - a.score);
  if (valid.length) {
    return { found: true, best: valid[0], candidates: valid.slice(0, 6) };
  }

  // Fallback to iTunes 30s AAC preview or Spotify embed preview
  try {
    const itResp = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(query)}&media=music&entity=song&limit=3`,
      { signal: AbortSignal.timeout(4500) }
    );
    if (itResp.ok) {
      const itData = await itResp.json();
      const first = (itData?.results || []).find((x) => x.previewUrl);
      if (first) {
        const previewCand = {
          url: first.previewUrl,
          title: first.trackName || track.title,
          artist: first.artistName || track.artist,
          durationSec: 30,
          cover: (first.artworkUrl100 || '').replace('100x100bb', '600x600bb'),
          source: 'itunes-preview',
          sourceLabel: 'iTunes 30s 试听',
          quality: 'AAC 30s',
          mime: 'audio/mp4',
          isPreview: true,
          score: 10,
        };
        return { found: true, best: previewCand, candidates: [previewCand] };
      }
    }
  } catch {
    // ignore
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
    message: '未匹配到免费音源（建议在设置中配置 Cloudflare Worker 解锁更多音源）',
  };
}

function simpleClientScore(cTitle, cArtist, tTitle, tArtist, cDur, tDur) {
  const norm = (s) =>
    String(s || '')
      .toLowerCase()
      .replace(/\(.*?\)|\[.*?\]/g, '')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const ct = norm(cTitle);
  const tt = norm(tTitle);
  const ca = norm(cArtist);
  const ta = norm((tArtist || '').split(',')[0]);
  let s = 0;
  if (ct === tt) s += 55;
  else if (tt && (ct.includes(tt) || tt.includes(ct))) s += 38;
  if (ta && (ca.includes(ta) || ta.includes(ca))) s += 30;
  if (cDur > 20 && tDur > 20 && Math.abs(cDur - tDur) <= 15) s += 15;
  return s;
}

function decodeHtml(str) {
  const el = document.createElement('textarea');
  el.innerHTML = String(str || '');
  return el.value;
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
