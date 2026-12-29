/**
 * SpotWave Local Audio Store (IndexedDB)
 *
 * Persists user-imported local audio files (MP3 / M4A / FLAC / WAV / OGG / AAC)
 * completely on-device inside IndexedDB so bound tracks survive page reloads
 * and play smoothly on iOS Safari / Android Chrome lock-screen background playback.
 */

const DB_NAME = 'spotwave_local_audio_v1';
const DB_VERSION = 1;
const STORE_NAME = 'tracks';

const objectUrlCache = new Map(); // trackKey -> { url, savedAt }
let dbPromise = null;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('当前浏览器不支持本地音频存储 (IndexedDB)'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME, { keyPath: 'trackKey' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error || new Error('打开本地音频库失败'));
    };
  });
  return dbPromise;
}

export function inferAudioMime(fileName, fallbackType = '') {
  const cleanType = String(fallbackType || '').trim();
  if (cleanType && cleanType.startsWith('audio/')) return cleanType;
  const lower = String(fileName || '').toLowerCase();
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.m4a') || lower.endsWith('.mp4')) return 'audio/mp4';
  if (lower.endsWith('.flac')) return 'audio/flac';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.aac')) return 'audio/aac';
  if (lower.endsWith('.ogg') || lower.endsWith('.opus')) return 'audio/ogg';
  return 'audio/mpeg';
}

export function inferAudioExtLabel(fileName, mime = '') {
  const lower = String(fileName || '').toLowerCase();
  if (lower.endsWith('.flac') || mime.includes('flac')) return '本地 FLAC';
  if (lower.endsWith('.m4a') || lower.endsWith('.mp4') || mime.includes('mp4')) return '本地 M4A';
  if (lower.endsWith('.wav') || mime.includes('wav')) return '本地 WAV';
  if (lower.endsWith('.aac') || mime.includes('aac')) return '本地 AAC';
  if (lower.endsWith('.ogg') || mime.includes('ogg')) return '本地 OGG';
  return '本地 MP3';
}

export function formatBytes(bytes) {
  const n = Number(bytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function revokeCachedUrl(trackKey) {
  const hit = objectUrlCache.get(trackKey);
  if (hit?.url) {
    try {
      URL.revokeObjectURL(hit.url);
    } catch {
      // ignore
    }
  }
  objectUrlCache.delete(trackKey);
}

export function probeAudioDuration(blobUrl) {
  return new Promise((resolve) => {
    const a = document.createElement('audio');
    let settled = false;
    const finish = (sec) => {
      if (settled) return;
      settled = true;
      a.removeAttribute('src');
      a.load();
      resolve(Number.isFinite(sec) && sec > 0 ? Math.round(sec) : 0);
    };
    const timer = setTimeout(() => finish(0), 3500);
    a.preload = 'metadata';
    a.onloadedmetadata = () => {
      clearTimeout(timer);
      finish(a.duration);
    };
    a.onerror = () => {
      clearTimeout(timer);
      finish(0);
    };
    a.src = blobUrl;
  });
}

/**
 * Save a user-selected local audio File into IndexedDB and return metadata + blob URL.
 */
export async function saveLocalAudio(trackKey, file, trackMeta = {}) {
  if (!trackKey || !file) {
    throw new Error('缺少曲目标识或音频文件');
  }
  const buffer = await file.arrayBuffer();
  if (!buffer || !buffer.byteLength) {
    throw new Error('选择的音频文件为空');
  }

  const fileName = file.name || 'local-audio.mp3';
  const mime = inferAudioMime(fileName, file.type);
  const savedAt = Date.now();

  revokeCachedUrl(trackKey);
  const blob = new Blob([buffer], { type: mime });
  const blobUrl = URL.createObjectURL(blob);
  const probedDur = await probeAudioDuration(blobUrl);
  const durationSec = probedDur || Math.round(Number(trackMeta.durationMs || 0) / 1000) || 0;

  const record = {
    trackKey,
    title: trackMeta.title || fileName.replace(/\.[^.]+$/, ''),
    artist: trackMeta.artist || '',
    fileName,
    mime,
    size: buffer.byteLength,
    durationSec,
    savedAt,
    buffer,
  };

  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('写入本地音频库失败，可能存储空间不足'));
    tx.onabort = () => reject(tx.error || new Error('本地音频写入被中断，可能存储空间不足'));
  });

  objectUrlCache.set(trackKey, { url: blobUrl, savedAt });

  return {
    trackKey,
    url: blobUrl,
    title: record.title,
    artist: record.artist,
    fileName: record.fileName,
    mime: record.mime,
    size: record.size,
    durationSec: record.durationSec,
    quality: inferAudioExtLabel(record.fileName, record.mime),
    savedAt,
  };
}

/**
 * Load a saved local audio file and return an active blob: URL (cached per session).
 */
export async function getLocalAudioPlayback(trackKey) {
  if (!trackKey) return null;
  const db = await openDb();
  const record = await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(trackKey);
    req.onsuccess = () => resolve(req.result || null);
    req.onerror = () => reject(req.error);
  });

  if (!record || !record.buffer) return null;

  const cached = objectUrlCache.get(trackKey);
  if (cached && cached.savedAt === record.savedAt && cached.url) {
    return {
      trackKey,
      url: cached.url,
      title: record.title,
      artist: record.artist,
      fileName: record.fileName,
      mime: record.mime,
      size: record.size,
      durationSec: record.durationSec,
      quality: inferAudioExtLabel(record.fileName, record.mime),
      savedAt: record.savedAt,
    };
  }

  revokeCachedUrl(trackKey);
  const blob = new Blob([record.buffer], { type: record.mime || 'audio/mpeg' });
  const blobUrl = URL.createObjectURL(blob);
  objectUrlCache.set(trackKey, { url: blobUrl, savedAt: record.savedAt });

  return {
    trackKey,
    url: blobUrl,
    title: record.title,
    artist: record.artist,
    fileName: record.fileName,
    mime: record.mime,
    size: record.size,
    durationSec: record.durationSec,
    quality: inferAudioExtLabel(record.fileName, record.mime),
    savedAt: record.savedAt,
  };
}

export async function deleteLocalAudio(trackKey) {
  if (!trackKey) return;
  revokeCachedUrl(trackKey);
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(trackKey);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listLocalAudios() {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const items = [];
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).openCursor();
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) {
          items.sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));
          resolve(items);
          return;
        }
        const v = cursor.value;
        items.push({
          trackKey: v.trackKey,
          title: v.title || v.fileName || '本地音频',
          artist: v.artist || '',
          fileName: v.fileName || '',
          mime: v.mime || 'audio/mpeg',
          size: Number(v.size || 0),
          durationSec: Number(v.durationSec || 0),
          savedAt: Number(v.savedAt || 0),
        });
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function clearAllLocalAudios() {
  for (const key of Array.from(objectUrlCache.keys())) {
    revokeCachedUrl(key);
  }
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000; // 32 KB chunks avoid JS call-stack overflow on mobile
  const parts = [];
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    parts.push(String.fromCharCode.apply(null, slice));
  }
  return btoa(parts.join(''));
}

function base64ToArrayBuffer(b64) {
  const bin = atob(b64);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes.buffer;
}

/**
 * Export all local audio files (including binary data as base64) for full cross-browser backup.
 */
export async function exportAllLocalAudiosWithData() {
  const db = await openDb();
  const records = await new Promise((resolve, reject) => {
    const items = [];
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).openCursor();
    req.onsuccess = () => {
      const cursor = req.result;
      if (!cursor) {
        resolve(items);
        return;
      }
      const v = cursor.value;
      if (v?.trackKey && v?.buffer) {
        items.push({
          trackKey: v.trackKey,
          title: v.title || '',
          artist: v.artist || '',
          fileName: v.fileName || 'local-audio.mp3',
          mime: v.mime || 'audio/mpeg',
          size: Number(v.size || v.buffer.byteLength || 0),
          durationSec: Number(v.durationSec || 0),
          savedAt: Number(v.savedAt || Date.now()),
          base64: arrayBufferToBase64(v.buffer),
        });
      }
      cursor.continue();
    };
    req.onerror = () => reject(req.error);
  });
  return records;
}

/**
 * Restore a single exported local audio record (base64 -> ArrayBuffer) into IndexedDB.
 */
export async function restoreLocalAudioRecord(rec) {
  if (!rec?.trackKey || !rec?.base64) return false;
  const buffer = base64ToArrayBuffer(rec.base64);
  if (!buffer.byteLength) return false;

  revokeCachedUrl(rec.trackKey);
  const record = {
    trackKey: String(rec.trackKey),
    title: String(rec.title || ''),
    artist: String(rec.artist || ''),
    fileName: String(rec.fileName || 'local-audio.mp3'),
    mime: inferAudioMime(rec.fileName, rec.mime),
    size: buffer.byteLength,
    durationSec: Number(rec.durationSec || 0),
    savedAt: Number(rec.savedAt || Date.now()),
    buffer,
  };

  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('写入本地音频失败，可能浏览器空间不足'));
  });
  return true;
}
