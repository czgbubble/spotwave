import {
  WORKER_BASE_URL,
  SOURCE_OPTIONS,
  SAMPLE_PLAYLISTS,
  loadSettings,
  saveSettings,
  importSpotifyLink,
  fetchTrendingPlaylist,
  searchSongs,
  fetchPersonalRecommendations,
  parseExportifyCsv,
  fetchTrackLyrics,
  fetchTrackArtwork,
} from './spotify-client.js?v=2.12.0';
import {
  listLocalAudios,
  deleteLocalAudio,
  clearAllLocalAudios,
  exportAllLocalAudiosWithData,
  restoreLocalAudioRecord,
  formatBytes,
} from './local-audio-store.js?v=2.12.0';
import { foldTraditionalToSimplified } from './zh-fold.js?v=2.12.0';
import { SpotWaveAudioEngine } from './audio-engine.js?v=2.12.0';

const APP_VERSION = 'v2.12.0';
const FAVORITES_PLAYLIST_ID = 'local_favorites';
const PLAYLISTS_STORAGE_KEY = 'spotwave_playlists_v1';
const ACTIVE_PLAYLIST_KEY = 'spotwave_active_playlist_v1';
const DOWNLOAD_SITES_KEY = 'spotwave_download_sites_v1';
const DEFAULT_DOWNLOAD_SITES = [
  {
    id: 'site_fangpiw',
    name: '放屁音乐网 (fangpiw.com)',
    url: 'https://www.fangpiw.com/',
  },
];
const RENDER_PAGE_SIZE = 120;

const audioEl = document.getElementById('audio-engine');
const engine = new SpotWaveAudioEngine(audioEl);
let triggerOnlineSearch = null;

const state = {
  playlists: loadSavedPlaylists(),
  activePlaylistId: localStorage.getItem(ACTIVE_PLAYLIST_KEY) || '',
  filterQuery: '',
  renderLimit: RENDER_PAGE_SIZE,
  trendingRegion: 'mix',
  searchResults: [],
  searchOriginalOnly: true,
  isSeeking: false,
  showingLyrics: false,
  currentLyrics: null, // { trackId, synced, lines }
  activeLyricIdx: -1,
  sourceModalTrack: null,
  pickerTrack: null,
  downloadSites: [],
};

// DOM references
const els = {
  openSearchBtn: document.getElementById('btn-open-search'),
  settingsBtn: document.getElementById('btn-open-settings'),
  currentSourceLabel: document.getElementById('current-source-label'),

  importSection: document.querySelector('.import-section'),
  importForm: document.getElementById('import-form'),
  urlInput: document.getElementById('spotify-url-input'),
  pasteBtn: document.getElementById('btn-paste-url'),
  importSubmitBtn: document.getElementById('btn-import-submit'),
  csvFileInput: document.getElementById('csv-file-input'),
  importCsvBtn: document.getElementById('btn-import-csv'),
  importError: document.getElementById('import-error'),
  sampleChips: document.getElementById('sample-chips'),

  trendingRegionChips: document.getElementById('trending-region-chips'),
  discoverTrendingBtn: document.getElementById('btn-discover-trending'),
  discoverPersonalBtn: document.getElementById('btn-discover-personal'),
  trendingDiscoverDesc: document.getElementById('trending-discover-desc'),
  personalDiscoverDesc: document.getElementById('personal-discover-desc'),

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
  rerollPlaylistBtn: document.getElementById('btn-reroll-playlist'),
  addSongToPlaylistBtn: document.getElementById('btn-add-song-to-playlist'),
  exportPlaylistBtn: document.getElementById('btn-export-playlist'),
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
  miniLocateBtn: document.getElementById('btn-mini-locate'),
  miniPlayBtn: document.getElementById('btn-mini-play'),
  miniIconPlay: document.getElementById('mini-icon-play'),
  miniIconPause: document.getElementById('mini-icon-pause'),
  miniSpinner: document.getElementById('mini-spinner'),
  miniNextBtn: document.getElementById('btn-mini-next'),

  playerSheet: document.getElementById('player-sheet'),
  sheetAmbient: document.getElementById('sheet-ambient-bg'),
  closeSheetBtn: document.getElementById('btn-close-sheet'),
  sheetPlaylistJumpBtn: document.getElementById('btn-sheet-playlist-jump'),
  sheetPlaylistName: document.getElementById('sheet-playlist-name'),
  sheetSourceTopBtn: document.getElementById('btn-sheet-source-top'),
  stageArtworkView: document.getElementById('stage-artwork-view'),
  stageLyricsView: document.getElementById('stage-lyrics-view'),
  lyricsContainer: document.getElementById('lyrics-container'),
  sheetCover: document.getElementById('sheet-cover'),
  sheetTitle: document.getElementById('sheet-title'),
  sheetArtist: document.getElementById('sheet-artist'),
  sheetLikeBtn: document.getElementById('btn-sheet-like'),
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
  sheetLocateBtn: document.getElementById('btn-sheet-locate'),
  toggleLyricsBtn: document.getElementById('btn-toggle-lyrics'),
  openSourceModalBtn: document.getElementById('btn-open-source-modal'),
  openSleepModalBtn: document.getElementById('btn-open-sleep-modal'),
  sleepBtnLabel: document.getElementById('sleep-btn-label'),
  openSpotifyExtBtn: document.getElementById('btn-open-spotify-ext'),

  settingsModal: document.getElementById('settings-modal'),
  preferredSourceSelect: document.getElementById('preferred-source-select'),
  downloadSitesList: document.getElementById('download-sites-list'),
  downloadSitesSummary: document.getElementById('download-sites-summary'),
  resetDownloadSitesBtn: document.getElementById('btn-reset-download-sites'),
  downloadSiteForm: document.getElementById('download-site-form'),
  downloadSiteNameInput: document.getElementById('download-site-name-input'),
  downloadSiteUrlInput: document.getElementById('download-site-url-input'),
  localAudioSummary: document.getElementById('local-audio-summary'),
  localAudioList: document.getElementById('local-audio-list'),
  clearLocalAudiosBtn: document.getElementById('btn-clear-local-audios'),
  backupSummary: document.getElementById('backup-summary'),
  chkBackupIncludeLocal: document.getElementById('chk-backup-include-local'),
  backupLocalLabel: document.getElementById('backup-local-label'),
  exportBackupBtn: document.getElementById('btn-export-backup'),
  backupFileInput: document.getElementById('backup-file-input'),
  importBackupBtn: document.getElementById('btn-import-backup'),
  appVersionTag: document.getElementById('app-version-tag'),
  modalAppVersion: document.getElementById('modal-app-version'),
  modalWorkerVersion: document.getElementById('modal-worker-version'),
  forceRefreshBtn: document.getElementById('btn-force-refresh'),

  searchModal: document.getElementById('search-modal'),
  songSearchForm: document.getElementById('song-search-form'),
  songSearchInput: document.getElementById('song-search-input'),
  songSearchSubmitBtn: document.getElementById('btn-song-search-submit'),
  searchTargetPlaylist: document.getElementById('search-target-playlist'),
  toggleNewPlaylistBtn: document.getElementById('btn-toggle-new-playlist'),
  newPlaylistRow: document.getElementById('new-playlist-row'),
  newPlaylistNameInput: document.getElementById('new-playlist-name-input'),
  confirmNewPlaylistBtn: document.getElementById('btn-confirm-new-playlist'),
  searchOriginalOnlyBtn: document.getElementById('btn-search-original-only'),
  searchFilterStats: document.getElementById('search-filter-stats'),
  searchResultsList: document.getElementById('search-results-list'),

  sourceModal: document.getElementById('source-modal'),
  sourceModalTrack: document.getElementById('source-modal-track'),
  localAudioFileInput: document.getElementById('local-audio-file-input'),
  bindLocalFileBtn: document.getElementById('btn-bind-local-file'),
  customAudioUrlInput: document.getElementById('custom-audio-url-input'),
  bindCustomUrlBtn: document.getElementById('btn-bind-custom-url'),
  copyTrackForDownloadBtn: document.getElementById('btn-copy-track-for-download'),
  manageDownloadSitesBtn: document.getElementById('btn-manage-download-sites'),
  sourceDownloadSitesList: document.getElementById('source-download-sites-list'),
  sourceFilterPills: document.getElementById('source-filter-pills'),
  sourceCandidatesList: document.getElementById('source-candidates-list'),

  exportModal: document.getElementById('export-modal'),
  exportModalPlaylistName: document.getElementById('export-modal-playlist-name'),
  exportSpotifyCsvBtn: document.getElementById('btn-export-spotify-csv'),
  copySpotifyTextBtn: document.getElementById('btn-copy-spotify-text'),
  exportBackupQuickBtn: document.getElementById('btn-export-backup-quick'),
  importBackupQuickBtn: document.getElementById('btn-import-backup-quick'),

  sleepModal: document.getElementById('sleep-modal'),
  sleepOptions: document.getElementById('sleep-options'),

  pickerModal: document.getElementById('playlist-picker-modal'),
  pickerModalTrack: document.getElementById('picker-modal-track'),
  pickerNewPlaylistInput: document.getElementById('picker-new-playlist-input'),
  pickerCreateAddBtn: document.getElementById('btn-picker-create-add'),
  pickerPlaylistsList: document.getElementById('picker-playlists-list'),

  confirmModal: document.getElementById('confirm-modal'),
  confirmModalTitle: document.getElementById('confirm-modal-title'),
  confirmModalMessage: document.getElementById('confirm-modal-message'),
  confirmCheckboxRow: document.getElementById('confirm-checkbox-row'),
  confirmCheckbox: document.getElementById('confirm-checkbox'),
  confirmCheckboxLabel: document.getElementById('confirm-checkbox-label'),
  confirmCancelBtn: document.getElementById('btn-confirm-cancel'),
  confirmCloseBtn: document.getElementById('btn-confirm-close'),
  confirmOkBtn: document.getElementById('btn-confirm-ok'),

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

function normalizeDownloadSiteUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withProto);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

function loadDownloadSites() {
  try {
    const raw = localStorage.getItem(DOWNLOAD_SITES_KEY);
    if (raw === null) return DEFAULT_DOWNLOAD_SITES.map((s) => ({ ...s }));
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return DEFAULT_DOWNLOAD_SITES.map((s) => ({ ...s }));
    return parsed
      .map((s) => {
        const url = normalizeDownloadSiteUrl(s?.url);
        if (!url) return null;
        const name = String(s?.name || '').trim() || new URL(url).hostname;
        return { id: String(s?.id || `site_${Date.now().toString(36)}`), name, url };
      })
      .filter(Boolean);
  } catch {
    return DEFAULT_DOWNLOAD_SITES.map((s) => ({ ...s }));
  }
}

function saveDownloadSites() {
  try {
    localStorage.setItem(DOWNLOAD_SITES_KEY, JSON.stringify(state.downloadSites));
  } catch {
    // Ignore storage quota errors
  }
}

function renderDownloadSites() {
  const sites = state.downloadSites || [];

  // 1. Settings modal full manager list
  if (els.downloadSitesList) {
    els.downloadSitesList.innerHTML = '';
    if (els.downloadSitesSummary) {
      els.downloadSitesSummary.textContent = `已保存 ${sites.length} 个常用网站 · 点开即可下载 MP3/FLAC`;
    }
    if (els.resetDownloadSitesBtn) {
      const hasDefault = sites.some((s) => s.url === DEFAULT_DOWNLOAD_SITES[0].url);
      els.resetDownloadSitesBtn.classList.toggle('hidden', hasDefault && sites.length > 0);
    }

    if (!sites.length) {
      els.downloadSitesList.innerHTML =
        '<p class="field-hint">暂无下载网站，可在下方添加，或点「恢复默认」重新加入 fangpiw.com。</p>';
    } else {
      sites.forEach((site, idx) => {
        const row = document.createElement('div');
        row.className = 'local-library-item';
        row.innerHTML = `
          <div class="local-library-meta">
            <div class="local-library-name">${escapeHtml(site.name)}</div>
            <div class="local-library-sub">${escapeHtml(site.url)}</div>
          </div>
          <div class="pin-actions">
            <a class="download-site-open-link" href="${escapeAttr(site.url)}" target="_blank" rel="noopener noreferrer">打开 ↗</a>
            <button class="track-switch-btn danger" type="button" aria-label="删除此网站">删除</button>
          </div>
        `;
        row.querySelector('.track-switch-btn.danger').addEventListener('click', async () => {
          const ok = await askConfirm({
            title: '删除下载网站',
            message: `确定要从常用列表移除「${site.name}」吗？`,
            confirmText: '确认删除',
          });
          if (!ok) return;
          state.downloadSites.splice(idx, 1);
          saveDownloadSites();
          renderDownloadSites();
          showToast(`已移除「${site.name}」`);
        });
        els.downloadSitesList.appendChild(row);
      });
    }
  }

  // 2. Source modal quick chip list
  if (els.sourceDownloadSitesList) {
    els.sourceDownloadSitesList.innerHTML = '';
    if (!sites.length) {
      const empty = document.createElement('span');
      empty.className = 'local-library-summary';
      empty.textContent = '暂无常用网站，点右上角「+ 管理网站」添加';
      els.sourceDownloadSitesList.appendChild(empty);
    } else {
      for (const site of sites) {
        const a = document.createElement('a');
        a.className = 'source-download-chip';
        a.href = site.url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        a.textContent = `${site.name} ↗`;
        els.sourceDownloadSitesList.appendChild(a);
      }
    }
  }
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

let activeConfirmResolver = null;
function settleConfirm(confirmed) {
  const checked = Boolean(els.confirmCheckbox?.checked && !els.confirmCheckboxRow?.classList.contains('hidden'));
  els.confirmModal?.classList.add('hidden');
  if (els.confirmCheckboxRow) els.confirmCheckboxRow.classList.add('hidden');
  if (els.confirmCheckbox) els.confirmCheckbox.checked = false;
  const fn = activeConfirmResolver;
  activeConfirmResolver = null;
  if (typeof fn === 'function') {
    fn({ confirmed: Boolean(confirmed), checked });
  }
}

function askConfirmWithOption({
  title = '确认删除',
  message = '确定要执行此操作吗？',
  confirmText = '确认删除',
  cancelText = '取消',
  checkboxLabel = '',
  defaultChecked = false,
} = {}) {
  if (!els.confirmModal) {
    const ok = window.confirm(message);
    return Promise.resolve({ confirmed: ok, checked: ok && Boolean(defaultChecked) });
  }
  if (activeConfirmResolver) {
    settleConfirm(false);
  }
  if (els.confirmModalTitle) els.confirmModalTitle.textContent = title;
  if (els.confirmModalMessage) els.confirmModalMessage.textContent = message;
  if (els.confirmOkBtn) els.confirmOkBtn.textContent = confirmText;
  if (els.confirmCancelBtn) els.confirmCancelBtn.textContent = cancelText;

  if (els.confirmCheckboxRow && els.confirmCheckbox && els.confirmCheckboxLabel) {
    if (checkboxLabel) {
      els.confirmCheckboxLabel.textContent = checkboxLabel;
      els.confirmCheckbox.checked = Boolean(defaultChecked);
      els.confirmCheckboxRow.classList.remove('hidden');
    } else {
      els.confirmCheckbox.checked = false;
      els.confirmCheckboxRow.classList.add('hidden');
    }
  }

  els.confirmModal.classList.remove('hidden');
  return new Promise((resolve) => {
    activeConfirmResolver = resolve;
  });
}

async function askConfirm(options = {}) {
  const { confirmed } = await askConfirmWithOption(options);
  return confirmed;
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
  state.downloadSites = loadDownloadSites();
  renderSampleChips();
  renderDownloadSites();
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
  els.preferredSourceSelect.innerHTML = '';
  let activeLabel = '自动优选';
  for (const opt of SOURCE_OPTIONS) {
    const el = document.createElement('option');
    el.value = opt.id;
    el.textContent = `${opt.label} — ${opt.desc}`;
    if (opt.id === settings.preferredSource) {
      el.selected = true;
      activeLabel = opt.label.replace('（推荐）', '');
    }
    els.preferredSourceSelect.appendChild(el);
  }
  if (els.currentSourceLabel) {
    els.currentSourceLabel.textContent = activeLabel;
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
    state.renderLimit = RENDER_PAGE_SIZE;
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

async function handleImportCsvFiles(fileList) {
  showImportError('');
  const files = Array.from(fileList || []).filter((f) => f && f.size > 0);
  if (!files.length) return;

  let importedCount = 0;
  let lastPlaylist = null;
  let totalTracks = 0;

  for (const file of files) {
    try {
      const text = await file.text();
      const playlist = parseExportifyCsv(text, file.name);
      playlist.importedAt = Date.now();

      const existingIdx = state.playlists.findIndex((p) => p.id === playlist.id);
      if (existingIdx >= 0) {
        state.playlists[existingIdx] = playlist;
      } else {
        state.playlists.unshift(playlist);
      }

      lastPlaylist = playlist;
      importedCount++;
      totalTracks += playlist.tracks.length;

      // Lazily fetch cover art from first track if CSV has no artwork column
      if (!playlist.cover && playlist.tracks[0]) {
        fetchTrackArtwork(playlist.tracks[0])
          .then((art) => {
            if (!art) return;
            playlist.cover = art;
            savePlaylists();
            renderSavedPlaylists();
            if (getActivePlaylist()?.id === playlist.id) {
              renderActivePlaylist();
            }
          })
          .catch(() => {});
      }
    } catch (err) {
      showImportError(`解析 ${file.name} 失败：${err?.message || '格式不支持'}`);
    }
  }

  if (lastPlaylist) {
    state.activePlaylistId = lastPlaylist.id;
    state.filterQuery = '';
    state.renderLimit = RENDER_PAGE_SIZE;
    els.trackFilterInput.value = '';
    savePlaylists();

    engine.loadPlaylist(lastPlaylist, { autoPlay: false });
    renderSavedPlaylists();
    renderActivePlaylist();

    if (importedCount === 1) {
      showToast(`已导入《${lastPlaylist.name}》（共 ${lastPlaylist.tracks.length} 首）`);
    } else {
      showToast(`已导入 ${importedCount} 个 CSV 歌单（共 ${totalTracks} 首）`);
    }
  }
}

function updateDiscoverMeta() {
  const regionLabels = {
    mix: '融合华语 · 欧美 · 日语实时热榜，每次随机 30 首',
    cn: '华语流行热榜（网易云 + Apple Music）实时随机 30 首',
    global: '欧美流行热榜（全球实时榜单）随机 30 首',
    jp: '日语热门榜单（日本实时流行）随机 30 首',
  };
  if (els.trendingDiscoverDesc) {
    els.trendingDiscoverDesc.textContent = regionLabels[state.trendingRegion] || regionLabels.mix;
  }

  const userPlaylists = state.playlists.filter(
    (p) => p && !p.isGenerated && p.type !== 'trending' && p.type !== 'personal' && Array.isArray(p.tracks) && p.tracks.length
  );
  const totalUserTracks = userPlaylists.reduce((sum, p) => sum + p.tracks.length, 0);
  if (els.personalDiscoverDesc) {
    els.personalDiscoverDesc.textContent = totalUserTracks
      ? `基于你已收藏的 ${totalUserTracks} 首歌曲，智能发掘相似新歌`
      : '先导入歌单，即可按你的收藏口味发掘新歌';
  }
}

function setDiscoverCardLoading(cardEl, loading) {
  if (!cardEl) return;
  cardEl.classList.toggle('loading', loading);
  const cta = cardEl.querySelector('.discover-cta-text');
  const sp = cardEl.querySelector('.discover-spinner');
  if (cta) cta.textContent = loading ? '正在随机生成…' : '点击生成 · 换一批';
  if (sp) sp.classList.toggle('hidden', !loading);
}

function activateGeneratedPlaylist(playlist, toastText) {
  playlist.importedAt = Date.now();
  const existingIdx = state.playlists.findIndex((p) => p.id === playlist.id);
  if (existingIdx >= 0) {
    state.playlists[existingIdx] = playlist;
  } else {
    state.playlists.unshift(playlist);
  }
  state.activePlaylistId = playlist.id;
  state.filterQuery = '';
  state.renderLimit = RENDER_PAGE_SIZE;
  els.trackFilterInput.value = '';
  savePlaylists();

  engine.loadPlaylist(playlist, { autoPlay: false });
  renderSavedPlaylists();
  renderActivePlaylist();
  showToast(toastText);
}

async function handleGenerateTrending(region = state.trendingRegion) {
  showImportError('');
  setDiscoverCardLoading(els.discoverTrendingBtn, true);
  if (els.rerollPlaylistBtn) els.rerollPlaylistBtn.disabled = true;
  try {
    const playlist = await fetchTrendingPlaylist(region, 30);
    activateGeneratedPlaylist(playlist, `已随机生成 ${playlist.tracks.length} 首流行热歌`);
  } catch (err) {
    showToast(err?.message || '流行推荐生成失败，请稍后重试', 3200);
  } finally {
    setDiscoverCardLoading(els.discoverTrendingBtn, false);
    if (els.rerollPlaylistBtn) els.rerollPlaylistBtn.disabled = false;
  }
}

async function handleGeneratePersonal() {
  showImportError('');
  setDiscoverCardLoading(els.discoverPersonalBtn, true);
  if (els.rerollPlaylistBtn) els.rerollPlaylistBtn.disabled = true;
  try {
    const playlist = await fetchPersonalRecommendations(state.playlists, 30);
    activateGeneratedPlaylist(playlist, `已根据你的收藏生成 ${playlist.tracks.length} 首专属推荐`);
  } catch (err) {
    showToast(err?.message || '专属推荐生成失败，请先导入歌单', 3400);
  } finally {
    setDiscoverCardLoading(els.discoverPersonalBtn, false);
    if (els.rerollPlaylistBtn) els.rerollPlaylistBtn.disabled = false;
  }
}

function renderSavedPlaylists() {
  updateDiscoverMeta();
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
      state.renderLimit = RENDER_PAGE_SIZE;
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

function getTrackIdentity(track) {
  if (!track) return '';
  if (track.id) return String(track.id);
  return `${String(track.title || '').trim().toLowerCase()}::${String(track.artist || '').trim().toLowerCase()}`;
}

function getTrackTitleArtistKey(track) {
  return `${foldTraditionalToSimplified(String(track?.title || '')).trim().toLowerCase()}::${foldTraditionalToSimplified(String(track?.artist || '')).trim().toLowerCase()}`;
}

function getFavoritesPlaylist() {
  return state.playlists.find((p) => p.id === FAVORITES_PLAYLIST_ID) || null;
}

function isTrackLiked(track) {
  const fav = getFavoritesPlaylist();
  if (!fav || !track) return false;
  const idKey = getTrackIdentity(track);
  const taKey = getTrackTitleArtistKey(track);
  return fav.tracks.some((t) => getTrackIdentity(t) === idKey || getTrackTitleArtistKey(t) === taKey);
}

function normalizeTrackForPlaylist(track) {
  const idKey = getTrackIdentity(track);
  return {
    id: track.id || idKey,
    uri: track.uri || '',
    title: track.title,
    artist: track.artist || '',
    durationMs: Number(track.durationMs || 0),
    explicit: Boolean(track.explicit),
    previewUrl: track.previewUrl || null,
    cover: track.cover || '',
  };
}

function isTrackPresentInPlaylist(pl, track) {
  if (!pl?.tracks?.length || !track) return false;
  const idKey = getTrackIdentity(track);
  const taKey = getTrackTitleArtistKey(track);
  return pl.tracks.some((t) => getTrackIdentity(t) === idKey || getTrackTitleArtistKey(t) === taKey);
}

function ensureFavoritesPlaylist(cover = '') {
  let fav = getFavoritesPlaylist();
  if (!fav) {
    fav = {
      id: FAVORITES_PLAYLIST_ID,
      type: 'local',
      isGenerated: false,
      name: '❤️ 我喜欢的音乐',
      subtitle: '本地收藏 · 自动参与专属推荐',
      cover: cover || './icons/icon-512.png',
      tracks: [],
      importedAt: Date.now(),
    };
    state.playlists.unshift(fav);
  }
  return fav;
}

function toggleTrackInPlaylist(pl, track) {
  if (!pl || !track?.title) return false;
  if (!Array.isArray(pl.tracks)) pl.tracks = [];

  const idKey = getTrackIdentity(track);
  const taKey = getTrackTitleArtistKey(track);
  const idx = pl.tracks.findIndex((t) => getTrackIdentity(t) === idKey || getTrackTitleArtistKey(t) === taKey);

  let addedNow = false;
  if (idx >= 0) {
    pl.tracks.splice(idx, 1);
    addedNow = false;
    showToast(`已从「${pl.name}」移除《${track.title}》`);
  } else {
    pl.tracks.unshift(normalizeTrackForPlaylist(track));
    if ((!pl.cover || pl.cover.endsWith('icon-512.png')) && track.cover) {
      pl.cover = track.cover;
    }
    addedNow = true;
    showToast(`已加入「${pl.name}」`);
  }

  savePlaylists();
  engine.syncActivePlaylistTracks(pl);
  renderSavedPlaylists();
  const activePl = getActivePlaylist();
  if (activePl) renderActivePlaylist();
  syncPlayerUI();
  if (state.pickerTrack) renderPlaylistPicker();
  return addedNow;
}

function renderPlaylistPicker() {
  const track = state.pickerTrack;
  if (!els.pickerPlaylistsList || !track) return;

  if (els.pickerModalTrack) {
    els.pickerModalTrack.textContent = track.artist
      ? `${track.title} — ${track.artist}`
      : track.title;
  }

  els.pickerPlaylistsList.innerHTML = '';

  const fav = getFavoritesPlaylist();
  const otherPlaylists = state.playlists.filter(
    (p) =>
      p.id !== FAVORITES_PLAYLIST_ID &&
      !p.isGenerated &&
      p.type !== 'trending' &&
      p.type !== 'personal'
  );

  const items = [];
  items.push({
    playlist: fav,
    isVirtualFav: !fav,
    name: fav ? fav.name : '❤️ 我喜欢的音乐',
    cover: fav?.cover || track.cover || './icons/icon-512.png',
    countText: fav ? `${fav.tracks.length} 首歌曲` : '0 首 · 点击创建并收藏',
    inPlaylist: fav ? isTrackPresentInPlaylist(fav, track) : false,
  });

  for (const pl of otherPlaylists) {
    items.push({
      playlist: pl,
      isVirtualFav: false,
      name: pl.name,
      cover: pl.cover || './icons/icon-512.png',
      countText: `${pl.tracks.length} 首歌曲`,
      inPlaylist: isTrackPresentInPlaylist(pl, track),
    });
  }

  for (const item of items) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `picker-item${item.inPlaylist ? ' in-playlist' : ''}`;
    btn.setAttribute('aria-pressed', item.inPlaylist ? 'true' : 'false');
    btn.innerHTML = `
      <img class="picker-cover" src="${escapeAttr(item.cover)}" alt="" loading="lazy" />
      <span class="picker-meta">
        <span class="picker-name">${escapeHtml(item.name)}</span>
        <span class="picker-count">${escapeHtml(item.countText)}</span>
      </span>
      <span class="picker-status">${item.inPlaylist ? '已加入 ✓' : '+ 加入'}</span>
    `;
    btn.addEventListener('click', () => {
      const target = item.isVirtualFav ? ensureFavoritesPlaylist(track.cover) : item.playlist;
      toggleTrackInPlaylist(target, track);
    });
    els.pickerPlaylistsList.appendChild(btn);
  }

  if (otherPlaylists.length === 0) {
    const hint = document.createElement('p');
    hint.className = 'picker-empty-hint';
    hint.textContent = '上方输入名称即可新建歌单并直接加入这首歌';
    els.pickerPlaylistsList.appendChild(hint);
  }
}

function openPlaylistPicker(track) {
  if (!track?.title || !els.pickerModal) return;
  state.pickerTrack = normalizeTrackForPlaylist(track);
  if (els.pickerNewPlaylistInput) {
    els.pickerNewPlaylistInput.value = '';
  }
  renderPlaylistPicker();
  els.pickerModal.classList.remove('hidden');
}

function closePlaylistPicker() {
  if (els.pickerModal) els.pickerModal.classList.add('hidden');
  state.pickerTrack = null;
}

function removeTrackFromPlaylist(pl, origIdx) {
  if (!pl || !Array.isArray(pl.tracks) || origIdx < 0 || origIdx >= pl.tracks.length) return;
  const [removed] = pl.tracks.splice(origIdx, 1);
  savePlaylists();
  engine.syncActivePlaylistTracks(pl);
  renderSavedPlaylists();
  renderActivePlaylist();
  syncPlayerUI();
  if (removed?.title) {
    showToast(`已从当前歌单移除《${removed.title}》`);
  }
}

function csvEscape(value) {
  const s = String(value ?? '');
  if (/[",\r\n]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function buildSpotifyCsv(pl) {
  const header = ['Track URI', 'Track Name', 'Artist Name(s)', 'Duration (ms)', 'Explicit', 'Album Image URL'];
  const rows = [header.join(',')];
  for (const tr of pl.tracks || []) {
    rows.push(
      [
        csvEscape(tr.uri || ''),
        csvEscape(tr.title || ''),
        csvEscape(tr.artist || ''),
        csvEscape(Number(tr.durationMs || 0)),
        csvEscape(tr.explicit ? 'true' : 'false'),
        csvEscape(tr.cover || ''),
      ].join(',')
    );
  }
  return `\uFEFF${rows.join('\r\n')}\r\n`;
}

function buildPlainTextTracklist(pl) {
  return (pl.tracks || [])
    .map((tr) => `${tr.title || ''}${tr.artist ? ` - ${tr.artist}` : ''}`.trim())
    .filter(Boolean)
    .join('\n');
}

function sanitizeFileName(name) {
  return String(name || 'spotwave-playlist')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 64) || 'spotwave-playlist';
}

function triggerFileDownload(content, filename, mimeType) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 1500);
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

  const tagMap = {
    csv: 'EXPORTIFY CSV',
    trending: 'TRENDING MIX',
    personal: 'PERSONAL MIX',
    local: 'LOCAL FAVORITES',
  };
  els.playlistTypeTag.textContent = tagMap[pl.type] || (pl.type || 'playlist').toUpperCase();
  els.playlistTitle.textContent = pl.name;
  els.playlistSubtitle.textContent = [pl.subtitle, `${pl.tracks.length} 首曲目`].filter(Boolean).join(' · ');
  els.playlistTruncatedNote.classList.toggle('hidden', !pl.maybeTruncated);

  const isGenerated = Boolean(pl.isGenerated || pl.type === 'trending' || pl.type === 'personal');
  if (els.rerollPlaylistBtn) {
    els.rerollPlaylistBtn.classList.toggle('hidden', !isGenerated);
  }
  els.refreshPlaylistBtn.classList.toggle('hidden', !pl.sourceUrl);

  renderTrackList(pl);
}

function normalizeFilterText(str) {
  return foldTraditionalToSimplified(
    String(str || '')
      .normalize('NFKC')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
  )
    .toLowerCase()
    .replace(/[\u00a0\u3000]+/g, ' ')
    .trim();
}

function compactFilterText(str) {
  return normalizeFilterText(str).replace(/[^\p{L}\p{N}]+/gu, '');
}

function trackMatchesQuery(track, rawQuery, extraText = '') {
  const normQ = normalizeFilterText(rawQuery);
  if (!normQ) return true;
  const tokens = normQ.split(/\s+/).filter(Boolean);
  const haystackRaw = `${track?.title || ''} ${track?.artist || ''} ${track?.album || ''} ${extraText}`;
  const haystackNorm = normalizeFilterText(haystackRaw);
  const haystackCompact = compactFilterText(haystackRaw);
  return tokens.every((tok) => {
    if (haystackNorm.includes(tok)) return true;
    const tokCompact = tok.replace(/[^\p{L}\p{N}]+/gu, '');
    return tokCompact ? haystackCompact.includes(tokCompact) : false;
  });
}

function renderTrackList(pl) {
  const q = state.filterQuery.trim();
  const tracks = pl.tracks || [];
  const filtered = tracks
    .map((track, origIdx) => {
      const pinned = engine.getPinnedCandidate(track);
      const cached = engine.getCachedResolution(track);
      const activeCand = cached ? cached.candidates[cached.activeCandidateIdx] || cached.best : pinned;
      return { track, origIdx, pinned, activeCand };
    })
    .filter(({ track, activeCand }) => {
      if (!q) return true;
      return trackMatchesQuery(track, q, activeCand?.sourceLabel || '');
    });

  els.tracklistCountLabel.textContent = q ? `匹配 ${filtered.length} / ${tracks.length} 首` : `共 ${tracks.length} 首`;
  els.trackList.innerHTML = '';

  if (q && !filtered.length) {
    const emptyBox = document.createElement('div');
    emptyBox.className = 'tracklist-empty-filter';

    const titleP = document.createElement('p');
    titleP.className = 'empty-filter-title';
    titleP.textContent = `当前歌单里没有找到「${q}」`;
    emptyBox.appendChild(titleP);

    // Check if the query exists in any other saved playlist
    const otherHits = [];
    for (const otherPl of state.playlists) {
      if (otherPl.id === pl.id) continue;
      const cnt = (otherPl.tracks || []).filter((t) => trackMatchesQuery(t, q)).length;
      if (cnt > 0) otherHits.push({ pl: otherPl, count: cnt });
    }

    if (otherHits.length) {
      const otherWrap = document.createElement('div');
      otherWrap.className = 'empty-filter-others';
      for (const hit of otherHits.slice(0, 3)) {
        const jumpBtn = document.createElement('button');
        jumpBtn.type = 'button';
        jumpBtn.className = 'btn-secondary btn-xs';
        jumpBtn.textContent = `在「${hit.pl.name}」找到 ${hit.count} 首 · 点此切换`;
        jumpBtn.addEventListener('click', () => {
          state.activePlaylistId = hit.pl.id;
          state.renderLimit = RENDER_PAGE_SIZE;
          savePlaylists();
          if (engine.playlist?.id !== hit.pl.id) {
            engine.loadPlaylist(hit.pl, { autoPlay: false });
          }
          renderSavedPlaylists();
          renderActivePlaylist();
        });
        otherWrap.appendChild(jumpBtn);
      }
      emptyBox.appendChild(otherWrap);
    }

    const hintP = document.createElement('p');
    hintP.className = 'empty-filter-hint';
    hintP.textContent = '提示：这里的输入框只筛选当前歌单内已有的歌曲。想搜新歌加进来，请点下面按钮。';
    emptyBox.appendChild(hintP);

    const actions = document.createElement('div');
    actions.className = 'empty-filter-actions';

    const onlineBtn = document.createElement('button');
    onlineBtn.type = 'button';
    onlineBtn.className = 'btn-primary btn-xs';
    onlineBtn.textContent = `去全曲库搜索「${q}」并加入`;
    onlineBtn.addEventListener('click', () => {
      if (typeof triggerOnlineSearch === 'function') {
        triggerOnlineSearch(q, pl.id);
      }
    });
    actions.appendChild(onlineBtn);

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'btn-secondary btn-xs';
    clearBtn.textContent = '清空筛选';
    clearBtn.addEventListener('click', () => {
      state.filterQuery = '';
      if (els.trackFilterInput) els.trackFilterInput.value = '';
      renderTrackList(pl);
    });
    actions.appendChild(clearBtn);

    emptyBox.appendChild(actions);
    els.trackList.appendChild(emptyBox);
    return;
  }

  const curPlMatches = engine.playlist?.id === pl.id;
  const activeTrackIdx = curPlMatches ? engine.currentTrackIndex : -1;
  const playing = engine.isPlaying;

  const limit = q ? Math.max(state.renderLimit, 200) : state.renderLimit;
  const visibleItems = filtered.slice(0, limit);
  const frag = document.createDocumentFragment();

  for (const { track, origIdx, pinned, activeCand } of visibleItems) {
    const isActive = origIdx === activeTrackIdx;
    const liked = isTrackLiked(track);

    const row = document.createElement('div');
    row.className = `track-row${isActive ? ' active' : ''}`;
    row.setAttribute('role', 'listitem');
    row.dataset.index = String(origIdx);

    const indexHtml = isActive
      ? `<span class="eq-bars${playing ? '' : ' paused'}" aria-hidden="true"><span></span><span></span><span></span></span>`
      : String(origIdx + 1);

    const sourceBadgeHtml = activeCand
      ? `<span class="track-source-chip${activeCand.isPreview ? ' preview' : ''}">${pinned ? '已固定 · ' : ''}${escapeHtml(activeCand.sourceLabel)}</span>`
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
        <button class="track-like-btn${liked ? ' liked' : ''}" type="button" aria-label="${liked ? '已收藏，点此管理歌单' : '喜欢并添加到歌单'}" title="${liked ? '已收藏，管理歌单' : '添加到歌单'}">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z" />
          </svg>
        </button>
        <button class="track-switch-btn" type="button" aria-label="切换音源">换源</button>
        <button class="track-del-btn" type="button" aria-label="从当前歌单移除" title="从歌单移除">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <line x1="18" y1="6" x2="6" y2="18" />
            <line x1="6" y1="6" x2="18" y2="18" />
          </svg>
        </button>
      </div>
    `;

    row.addEventListener('click', (e) => {
      if (e.target.closest('.track-switch-btn, .track-like-btn, .track-del-btn')) return;
      if (engine.playlist?.id !== pl.id) {
        engine.loadPlaylist(pl, { autoPlay: true, startIndex: origIdx });
      } else if (isActive) {
        engine.togglePlayPause();
      } else {
        engine.playIndex(origIdx);
      }
    });

    row.querySelector('.track-like-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      openPlaylistPicker(track);
    });

    row.querySelector('.track-switch-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      if (engine.playlist?.id !== pl.id) {
        engine.loadPlaylist(pl, { autoPlay: false, startIndex: origIdx });
      }
      openSourceModalForTrack(track, origIdx);
    });

    row.querySelector('.track-del-btn').addEventListener('click', async (e) => {
      e.stopPropagation();
      const label = track.artist ? `《${track.title}》（${track.artist}）` : `《${track.title}》`;
      const localPin = engine.getPinnedCandidate(track);
      const isLocalBound = Boolean(localPin?.source === 'local-file');
      const localFileDetail = isLocalBound
        ? [localPin.fileName || '', localPin.size ? formatBytes(localPin.size) : ''].filter(Boolean).join(' · ')
        : '';

      const { confirmed, checked: alsoDeleteLocal } = await askConfirmWithOption({
        title: '从歌单移除歌曲',
        message: `确定要从「${pl.name}」移除 ${label} 吗？仅影响本地列表，不会修改 Spotify 原歌单。`,
        confirmText: '确认移除',
        checkboxLabel: isLocalBound
          ? `同时删除已导入的本地音频文件${localFileDetail ? `（${localFileDetail}）` : ''}释放空间`
          : '',
        defaultChecked: false,
      });
      if (!confirmed) return;

      if (isLocalBound && alsoDeleteLocal) {
        await engine.deleteLocalBindingForTrack(track);
        removeTrackFromPlaylist(pl, origIdx);
        showToast(`已移除《${track.title}》并删除本地音频文件`, 3000);
      } else {
        removeTrackFromPlaylist(pl, origIdx);
      }
    });

    frag.appendChild(row);
  }

  if (filtered.length > visibleItems.length) {
    const remaining = filtered.length - visibleItems.length;
    const moreWrap = document.createElement('div');
    moreWrap.className = 'load-more-wrap';
    const moreBtn = document.createElement('button');
    moreBtn.type = 'button';
    moreBtn.className = 'load-more-btn';
    moreBtn.textContent = `显示更多曲目（还有 ${remaining} 首）`;
    moreBtn.addEventListener('click', () => {
      state.renderLimit += 150;
      renderTrackList(pl);
    });
    moreWrap.appendChild(moreBtn);
    frag.appendChild(moreWrap);
  }

  els.trackList.appendChild(frag);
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
  if (els.sheetLikeBtn) {
    const liked = isTrackLiked(track);
    els.sheetLikeBtn.classList.toggle('liked', liked);
    els.sheetLikeBtn.setAttribute('aria-label', liked ? '已收藏，点此管理歌单' : '喜欢并添加到歌单');
    els.sheetLikeBtn.setAttribute('title', liked ? '已收藏，管理歌单' : '添加到歌单');
  }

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

  const pinned = engine.getPinnedCandidate(track);
  if (els.customAudioUrlInput) {
    els.customAudioUrlInput.value = pinned?.source === 'custom-url' ? pinned.url || '' : '';
  }

  els.sourceModal.classList.remove('hidden');

  renderDownloadSites();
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
    ignorePin: true,
  });

  if (state.sourceModalTrack?.track !== ctx.track) return;

  els.sourceCandidatesList.innerHTML = '';

  const pinned = engine.getPinnedCandidate(ctx.track);
  if (pinned) {
    const pinBar = document.createElement('div');
    pinBar.className = 'candidate-item current';
    const isLocalPin = pinned.source === 'local-file';
    const isCustomUrlPin = pinned.source === 'custom-url';
    const pinSub = isLocalPin
      ? `${pinned.fileName || pinned.title || ctx.track.title}${pinned.size ? ` · ${formatBytes(pinned.size)}` : ''}`
      : isCustomUrlPin
        ? pinned.url || pinned.quality || ''
        : pinned.title || ctx.track.title;

    pinBar.innerHTML = `
      <div class="candidate-main">
        <div class="candidate-title">已固定音源：${escapeHtml(pinned.sourceLabel || pinned.source)}</div>
        <div class="candidate-sub">${escapeHtml(pinSub)}</div>
      </div>
      <div class="pin-actions">
        ${isLocalPin ? '<button class="track-switch-btn danger" data-pin-action="delete-local" type="button">删除本地</button>' : ''}
        <button class="track-switch-btn" data-pin-action="unpin" type="button">恢复自动</button>
      </div>
    `;
    pinBar.querySelector('[data-pin-action="unpin"]')?.addEventListener('click', () => {
      engine.unpinTrack(ctx.track);
      showToast('已恢复该歌曲自动匹配音源');
      searchSourcesForModal(sourceId, allCandidates);
    });
    pinBar.querySelector('[data-pin-action="delete-local"]')?.addEventListener('click', async () => {
      const ok = await askConfirm({
        title: '删除本地音频文件',
        message: `确定要删除《${ctx.track.title}》绑定的本地音频文件吗？删除后将恢复自动在线匹配。`,
        confirmText: '确认删除',
      });
      if (!ok) return;
      await engine.deleteLocalBindingForTrack(ctx.track);
      showToast('已删除该歌曲的本地音频文件');
      searchSourcesForModal(sourceId, allCandidates);
    });
    els.sourceCandidatesList.appendChild(pinBar);
  }

  if (!res || !res.candidates?.length) {
    const errP = document.createElement('p');
    errP.className = 'field-hint err';
    errP.textContent = '当前音源未返回匹配结果，请尝试点击上方其他音源标签。';
    els.sourceCandidatesList.appendChild(errP);
    return;
  }

  const activeUrl = engine.activeStreamUrl || audioEl.src;

  for (const cand of res.candidates) {
    const isPinnedMatch =
      pinned &&
      pinned.source === cand.source &&
      (pinned.title || '').toLowerCase() === (cand.title || '').toLowerCase();
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `candidate-item${activeUrl === cand.url || isPinnedMatch ? ' current' : ''}`;
    const durText = cand.durationSec ? ` · ${formatTime(cand.durationSec)}` : '';
    btn.innerHTML = `
      <div class="candidate-main">
        <div class="candidate-title">${escapeHtml(cand.title || ctx.track.title)}</div>
        <div class="candidate-sub">${escapeHtml(cand.artist || ctx.track.artist)}${durText}</div>
      </div>
      <span class="candidate-badge">${isPinnedMatch ? '已固定 · ' : ''}${escapeHtml(cand.sourceLabel)} · ${escapeHtml(cand.quality || 'AUDIO')}</span>
    `;
    btn.addEventListener('click', async () => {
      els.sourceModal.classList.add('hidden');
      engine.pinCandidate(ctx.track, cand);
      if (engine.currentTrackIndex !== ctx.trackIndex) {
        await engine.playIndex(ctx.trackIndex, { forcedCandidate: cand });
      } else {
        await engine.switchCandidate(cand);
      }
      showToast(`已切换并永久记住：${cand.sourceLabel}`);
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

  // Exportify CSV import (button + drag & drop)
  els.importCsvBtn.addEventListener('click', () => {
    els.csvFileInput.value = '';
    els.csvFileInput.click();
  });

  els.csvFileInput.addEventListener('change', (e) => {
    if (e.target.files?.length) {
      handleImportCsvFiles(e.target.files);
    }
  });

  if (els.importSection) {
    els.importSection.addEventListener('dragover', (e) => {
      e.preventDefault();
      els.importSection.classList.add('drag-over');
    });
    els.importSection.addEventListener('dragleave', () => {
      els.importSection.classList.remove('drag-over');
    });
    els.importSection.addEventListener('drop', (e) => {
      e.preventDefault();
      els.importSection.classList.remove('drag-over');
      const files = Array.from(e.dataTransfer?.files || []).filter((f) => /\.csv$/i.test(f.name) || f.type.includes('csv'));
      if (files.length) {
        handleImportCsvFiles(files);
      }
    });
  }

  // Random recommendation playlist cards & region switcher
  if (els.discoverTrendingBtn) {
    els.discoverTrendingBtn.addEventListener('click', () => {
      handleGenerateTrending(state.trendingRegion);
    });
  }

  if (els.discoverPersonalBtn) {
    els.discoverPersonalBtn.addEventListener('click', () => {
      handleGeneratePersonal();
    });
  }

  if (els.trendingRegionChips) {
    els.trendingRegionChips.addEventListener('click', (e) => {
      const chip = e.target.closest('.region-chip');
      if (!chip) return;
      const region = chip.dataset.region || 'mix';
      state.trendingRegion = region;
      for (const btn of els.trendingRegionChips.querySelectorAll('.region-chip')) {
        const isActive = btn === chip;
        btn.classList.toggle('active', isActive);
        btn.setAttribute('aria-selected', String(isActive));
      }
      updateDiscoverMeta();
      const active = getActivePlaylist();
      if (active?.id === 'discover_trending') {
        handleGenerateTrending(region);
      }
    });
  }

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

  if (els.rerollPlaylistBtn) {
    els.rerollPlaylistBtn.addEventListener('click', () => {
      const pl = getActivePlaylist();
      if (!pl) return;
      if (pl.type === 'trending') {
        handleGenerateTrending(pl.region || state.trendingRegion);
      } else if (pl.type === 'personal') {
        handleGeneratePersonal();
      }
    });
  }

  els.refreshPlaylistBtn.addEventListener('click', () => {
    const pl = getActivePlaylist();
    if (pl?.sourceUrl) handleImport(pl.sourceUrl);
  });

  els.deletePlaylistBtn.addEventListener('click', async () => {
    const pl = getActivePlaylist();
    if (!pl) return;

    // Collect local audio bindings referenced by this playlist
    const localTracks = [];
    let localBytes = 0;
    const seenKeys = new Set();
    for (const tr of pl.tracks || []) {
      const pin = engine.getPinnedCandidate(tr);
      if (pin?.source === 'local-file') {
        const k = tr.id || `${tr.title}::${tr.artist}`;
        if (!seenKeys.has(k)) {
          seenKeys.add(k);
          localTracks.push(tr);
          localBytes += Number(pin.size || 0);
        }
      }
    }

    const checkboxLabel = localTracks.length
      ? `同时删除该歌单关联的 ${localTracks.length} 首本地音频文件${localBytes > 0 ? `（共 ${formatBytes(localBytes)}）` : ''}`
      : '';

    const { confirmed, checked: alsoDeleteLocal } = await askConfirmWithOption({
      title: '删除本地歌单',
      message: `确定要从本地移除歌单「${pl.name}」（共 ${pl.tracks.length} 首）吗？仅影响本浏览器，不会影响 Spotify 原歌单。`,
      confirmText: '确认删除',
      checkboxLabel,
      defaultChecked: false,
    });
    if (!confirmed) return;

    if (alsoDeleteLocal && localTracks.length) {
      for (const tr of localTracks) {
        await engine.deleteLocalBindingForTrack(tr);
      }
    }

    state.playlists = state.playlists.filter((p) => p.id !== pl.id);
    state.activePlaylistId = state.playlists[0]?.id || '';
    savePlaylists();
    renderSavedPlaylists();
    renderActivePlaylist();
    showToast(
      alsoDeleteLocal && localTracks.length
        ? `已移除歌单并删除 ${localTracks.length} 首本地音频`
        : '已从本地移除歌单'
    );
  });

  const handleFilterChange = (e) => {
    state.filterQuery = e.target.value;
    const pl = getActivePlaylist();
    if (pl) renderTrackList(pl);
  };
  els.trackFilterInput.addEventListener('input', handleFilterChange);
  els.trackFilterInput.addEventListener('search', handleFilterChange);

  // Jump / locate currently playing track in its playlist (auto-switches playlist, clears filter & expands chunked list)
  const jumpToCurrentTrackInList = () => {
    const track = engine.currentTrack;
    const playingPl = engine.playlist;
    if (!track || !playingPl) {
      showToast('当前没有正在播放的歌曲');
      return;
    }

    let targetPl = state.playlists.find((p) => p.id === playingPl.id) || null;
    let targetIdx = engine.currentTrackIndex;

    if (!targetPl) {
      // Fallback for search preview tracks: locate in any saved playlist if already added
      const idKey = getTrackIdentity(track);
      const taKey = getTrackTitleArtistKey(track);
      for (const pl of state.playlists) {
        const foundIdx = (pl.tracks || []).findIndex(
          (t) => getTrackIdentity(t) === idKey || getTrackTitleArtistKey(t) === taKey
        );
        if (foundIdx >= 0) {
          targetPl = pl;
          targetIdx = foundIdx;
          break;
        }
      }
    }

    if (!targetPl || targetIdx < 0) {
      showToast('当前曲目来自临时试听，不在本地歌单列表中');
      return;
    }

    // Close full-screen sheet & modals so the playlist row is visible
    els.playerSheet.classList.add('hidden');
    document.body.style.overflow = '';

    // Switch to the track's playlist, clear active filter, and expand renderLimit past targetIdx
    state.activePlaylistId = targetPl.id;
    state.filterQuery = '';
    if (els.trackFilterInput) els.trackFilterInput.value = '';
    if (targetIdx >= state.renderLimit) {
      state.renderLimit = targetIdx + 40;
    }
    savePlaylists();
    renderSavedPlaylists();
    renderActivePlaylist();

    requestAnimationFrame(() => {
      const row = els.trackList?.querySelector(`.track-row[data-index="${targetIdx}"]`);
      if (row) {
        row.scrollIntoView({ behavior: 'smooth', block: 'center' });
        row.classList.remove('locate-flash');
        void row.offsetWidth;
        row.classList.add('locate-flash');
      }
    });
    showToast(`已定位到第 ${targetIdx + 1} 首：${track.title}`);
  };

  // Mini player
  els.expandPlayerBtn.addEventListener('click', () => {
    els.playerSheet.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
  });

  if (els.miniLocateBtn) {
    els.miniLocateBtn.addEventListener('click', jumpToCurrentTrackInList);
  }
  if (els.sheetLocateBtn) {
    els.sheetLocateBtn.addEventListener('click', jumpToCurrentTrackInList);
  }
  if (els.sheetPlaylistJumpBtn) {
    els.sheetPlaylistJumpBtn.addEventListener('click', jumpToCurrentTrackInList);
  }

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

  // Custom local audio file & direct URL binding inside Switch Source modal
  if (els.bindLocalFileBtn && els.localAudioFileInput) {
    els.bindLocalFileBtn.addEventListener('click', () => {
      els.localAudioFileInput.value = '';
      els.localAudioFileInput.click();
    });

    els.localAudioFileInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      const ctx = state.sourceModalTrack;
      if (!file || !ctx) return;

      const labelEl = els.bindLocalFileBtn.querySelector('.btn-local-label');
      els.bindLocalFileBtn.disabled = true;
      if (labelEl) labelEl.textContent = '正在写入本机浏览器存储…';

      try {
        const cand = await engine.pinLocalAudioFile(ctx.track, file);
        els.sourceModal.classList.add('hidden');
        if (engine.currentTrackIndex !== ctx.trackIndex) {
          await engine.playIndex(ctx.trackIndex, { forcedCandidate: cand });
        } else {
          await engine.switchCandidate(cand);
        }
        showToast(`已导入本地音频并永久绑定：${file.name}（${formatBytes(file.size)}）`, 3200);
      } catch (err) {
        showToast(err?.message || '导入本地音频失败，请确认文件格式有效', 3400);
      } finally {
        els.bindLocalFileBtn.disabled = false;
        if (labelEl) labelEl.textContent = '导入本地音频文件（MP3 / M4A / FLAC）';
      }
    });
  }

  const handleBindCustomUrl = async () => {
    const ctx = state.sourceModalTrack;
    if (!ctx || !els.customAudioUrlInput) return;
    const rawUrl = els.customAudioUrlInput.value.trim();
    if (!rawUrl) {
      showToast('请先粘贴音频直链（以 http:// 或 https:// 开头）');
      els.customAudioUrlInput.focus();
      return;
    }
    try {
      const cand = engine.pinCustomAudioUrl(ctx.track, rawUrl);
      els.sourceModal.classList.add('hidden');
      if (engine.currentTrackIndex !== ctx.trackIndex) {
        await engine.playIndex(ctx.trackIndex, { forcedCandidate: cand });
      } else {
        await engine.switchCandidate(cand);
      }
      showToast('已绑定自定义直链并永久记住');
    } catch (err) {
      showToast(err?.message || '直链格式无效', 3200);
    }
  };

  if (els.bindCustomUrlBtn) {
    els.bindCustomUrlBtn.addEventListener('click', handleBindCustomUrl);
  }
  if (els.customAudioUrlInput) {
    els.customAudioUrlInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleBindCustomUrl();
      }
    });
  }

  // Settings modal: Local Audio Library Manager + Full Backup/Restore
  const renderLocalAudioLibrary = async () => {
    if (!els.localAudioList || !els.localAudioSummary) return;
    const items = await listLocalAudios();
    const totalBytes = items.reduce((sum, it) => sum + (it.size || 0), 0);
    els.localAudioSummary.textContent = `${items.length} 首 · ${formatBytes(totalBytes)}`;
    if (els.clearLocalAudiosBtn) {
      els.clearLocalAudiosBtn.classList.toggle('hidden', items.length === 0);
    }

    const pinnedCount = Object.keys(engine.exportPinnedSources()).length;
    if (els.backupSummary) {
      els.backupSummary.textContent = `${state.playlists.length} 个歌单 · ${pinnedCount} 首固定音源 · ${items.length} 首本地音频`;
    }
    if (els.backupLocalLabel) {
      els.backupLocalLabel.textContent = items.length
        ? `打包本地音频文件本体（共 ${items.length} 首 · ${formatBytes(totalBytes)}）`
        : '打包本地音频文件本体（当前暂无本地音频）';
    }

    els.localAudioList.innerHTML = '';

    if (!items.length) {
      els.localAudioList.innerHTML =
        '<p class="field-hint">暂未导入本地音频。单曲点「换源」即可把下载好的 MP3 / M4A / FLAC 存到本机浏览器。</p>';
      return;
    }

    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'local-library-item';
      row.innerHTML = `
        <div class="local-library-meta">
          <div class="local-library-name">${escapeHtml(item.title)}${item.artist ? ` — ${escapeHtml(item.artist)}` : ''}</div>
          <div class="local-library-sub">${escapeHtml(item.fileName)} · ${formatBytes(item.size)}</div>
        </div>
        <button class="track-switch-btn danger" type="button">删除</button>
      `;
      row.querySelector('button').addEventListener('click', async () => {
        const ok = await askConfirm({
          title: '删除本地音频',
          message: `确定要删除《${item.title}》（${item.fileName} · ${formatBytes(item.size)}）吗？删除后该歌曲会恢复自动在线匹配。`,
          confirmText: '确认删除',
        });
        if (!ok) return;
        await deleteLocalAudio(item.trackKey);
        engine.unpinTrackKey(item.trackKey);
        await renderLocalAudioLibrary();
        showToast(`已删除本地音频：${item.title}`);
      });
      els.localAudioList.appendChild(row);
    }
  };

  if (els.clearLocalAudiosBtn) {
    els.clearLocalAudiosBtn.addEventListener('click', async () => {
      const items = await listLocalAudios();
      if (!items.length) return;
      const totalBytes = items.reduce((sum, it) => sum + (it.size || 0), 0);
      const ok = await askConfirm({
        title: '清空所有本地音频',
        message: `确定要删除全部 ${items.length} 首本地音频（共 ${formatBytes(totalBytes)}）吗？此操作无法撤销，但不会删除你的歌单列表。`,
        confirmText: '确认清空',
      });
      if (!ok) return;
      await clearAllLocalAudios();
      for (const it of items) {
        engine.unpinTrackKey(it.trackKey);
      }
      await renderLocalAudioLibrary();
      showToast('已清空所有本地音频文件');
    });
  }

  const handleExportFullBackup = async (includeLocal = true) => {
    const btn = els.exportBackupBtn;
    const prevText = btn?.textContent || '导出完整备份 (.json)';
    if (btn) {
      btn.disabled = true;
      btn.textContent = '正在打包备份…';
    }
    showToast(includeLocal ? '正在打包歌单、固定音源与本地音频…' : '正在打包歌单与固定音源…');

    try {
      const pinnedSources = engine.exportPinnedSources();
      let localAudios = [];
      if (includeLocal) {
        localAudios = await exportAllLocalAudiosWithData();
      }
      const payload = {
        format: 'spotwave-backup',
        schemaVersion: 1,
        appVersion: APP_VERSION,
        exportedAt: new Date().toISOString(),
        settings: loadSettings(),
        activePlaylistId: state.activePlaylistId,
        playlists: state.playlists,
        downloadSites: state.downloadSites,
        pinnedSources,
        localAudios,
      };
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '');
      const filename = `spotwave-backup-${stamp}.json`;
      triggerFileDownload(JSON.stringify(payload), filename, 'application/json;charset=utf-8');

      const pinCount = Object.keys(pinnedSources).length;
      showToast(
        `已导出备份：${state.playlists.length} 个歌单、${pinCount} 首固定音源、${localAudios.length} 首本地音频`,
        3800
      );
    } catch (err) {
      showToast(`导出备份失败：${err?.message || '请重试'}`, 3500);
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = prevText;
      }
    }
  };

  const handleImportFullBackup = async (file) => {
    if (!file) return;
    showToast('正在解析并恢复备份，请稍候…', 3500);
    try {
      const rawText = await file.text();
      const data = JSON.parse(rawText);
      if (!data || typeof data !== 'object') {
        throw new Error('备份文件格式不正确');
      }
      if (data.format !== 'spotwave-backup' && !Array.isArray(data.playlists) && !data.pinnedSources) {
        throw new Error('这不是 SpotWave 备份文件（.json）');
      }

      if (data.settings && typeof data.settings === 'object') {
        saveSettings(data.settings);
      }

      // Restore playlists (merge by id; merge tracks for Favorites so nothing is lost)
      let restoredPlaylists = 0;
      if (Array.isArray(data.playlists)) {
        for (const incomingPl of data.playlists) {
          if (!incomingPl?.id || !Array.isArray(incomingPl.tracks)) continue;
          const existingIdx = state.playlists.findIndex((p) => p.id === incomingPl.id);
          if (incomingPl.id === FAVORITES_PLAYLIST_ID && existingIdx >= 0) {
            const curFav = state.playlists[existingIdx];
            const seenKeys = new Set(curFav.tracks.map((t) => getTrackTitleArtistKey(t)));
            for (const tr of incomingPl.tracks) {
              const k = getTrackTitleArtistKey(tr);
              if (!seenKeys.has(k)) {
                curFav.tracks.push(tr);
                seenKeys.add(k);
              }
            }
          } else if (existingIdx >= 0) {
            state.playlists[existingIdx] = incomingPl;
          } else {
            state.playlists.push(incomingPl);
          }
          restoredPlaylists++;
        }
        if (data.activePlaylistId && state.playlists.some((p) => p.id === data.activePlaylistId)) {
          state.activePlaylistId = data.activePlaylistId;
        } else if (!state.activePlaylistId && state.playlists[0]) {
          state.activePlaylistId = state.playlists[0].id;
        }
        savePlaylists();
      }

      // Restore local audio files into IndexedDB first, then pin metadata
      let restoredLocalCount = 0;
      if (Array.isArray(data.localAudios)) {
        for (const rec of data.localAudios) {
          try {
            const ok = await restoreLocalAudioRecord(rec);
            if (ok) restoredLocalCount++;
          } catch {
            // Continue restoring remaining files
          }
        }
      }

      if (Array.isArray(data.downloadSites)) {
        const seenUrls = new Set(state.downloadSites.map((s) => s.url));
        for (const rawSite of data.downloadSites) {
          const url = normalizeDownloadSiteUrl(rawSite?.url);
          if (!url || seenUrls.has(url)) continue;
          const name = String(rawSite?.name || '').trim() || new URL(url).hostname;
          state.downloadSites.push({
            id: String(rawSite?.id || `site_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`),
            name,
            url,
          });
          seenUrls.add(url);
        }
        saveDownloadSites();
      }

      const restoredPins = engine.importPinnedSources(data.pinnedSources || {});

      initSettingsUI();
      renderDownloadSites();
      const active = getActivePlaylist();
      if (active) {
        engine.loadPlaylist(active, { autoPlay: false });
      }
      renderSavedPlaylists();
      renderActivePlaylist();
      syncPlayerUI();
      await renderLocalAudioLibrary();
      els.exportModal?.classList.add('hidden');
      showToast(
        `恢复完成：${restoredPlaylists} 个歌单、${restoredPins} 首固定音源、${restoredLocalCount} 首本地音频`,
        4200
      );
    } catch (err) {
      showToast(`恢复备份失败：${err?.message || '文件损坏或格式无效'}`, 3800);
    }
  };

  if (els.sheetLikeBtn) {
    els.sheetLikeBtn.addEventListener('click', () => {
      if (engine.currentTrack) openPlaylistPicker(engine.currentTrack);
    });
  }

  if (els.exportPlaylistBtn && els.exportModal) {
    els.exportPlaylistBtn.addEventListener('click', () => {
      const pl = getActivePlaylist();
      if (!pl) return;
      if (els.exportModalPlaylistName) {
        els.exportModalPlaylistName.textContent = `当前歌单：${pl.name}（共 ${pl.tracks.length} 首）`;
      }
      els.exportModal.classList.remove('hidden');
    });
  }

  if (els.exportSpotifyCsvBtn) {
    els.exportSpotifyCsvBtn.addEventListener('click', () => {
      const pl = getActivePlaylist();
      if (!pl?.tracks?.length) {
        showToast('当前歌单为空，无法导出');
        return;
      }
      const csv = buildSpotifyCsv(pl);
      triggerFileDownload(csv, `${sanitizeFileName(pl.name)}-spotify.csv`, 'text/csv;charset=utf-8');
      els.exportModal?.classList.add('hidden');
      showToast(`已导出 Spotify CSV（共 ${pl.tracks.length} 首）`);
    });
  }

  if (els.copySpotifyTextBtn) {
    els.copySpotifyTextBtn.addEventListener('click', async () => {
      const pl = getActivePlaylist();
      if (!pl?.tracks?.length) {
        showToast('当前歌单为空，无法复制');
        return;
      }
      const text = buildPlainTextTracklist(pl);
      try {
        await navigator.clipboard.writeText(text);
        els.exportModal?.classList.add('hidden');
        showToast(`已复制 ${pl.tracks.length} 首曲目，可直接粘贴到 TuneMyMusic / Soundiiz`);
      } catch {
        triggerFileDownload(text, `${sanitizeFileName(pl.name)}.txt`, 'text/plain;charset=utf-8');
        els.exportModal?.classList.add('hidden');
        showToast('剪贴板受限，已改为下载纯文本 .txt 歌单');
      }
    });
  }

  if (els.exportBackupBtn) {
    els.exportBackupBtn.addEventListener('click', () => {
      const includeLocal = els.chkBackupIncludeLocal ? els.chkBackupIncludeLocal.checked : true;
      handleExportFullBackup(includeLocal);
    });
  }

  if (els.exportBackupQuickBtn) {
    els.exportBackupQuickBtn.addEventListener('click', () => {
      els.exportModal?.classList.add('hidden');
      handleExportFullBackup(true);
    });
  }

  const triggerBackupImportPicker = () => {
    if (!els.backupFileInput) return;
    els.backupFileInput.value = '';
    els.backupFileInput.click();
  };

  if (els.importBackupBtn) {
    els.importBackupBtn.addEventListener('click', triggerBackupImportPicker);
  }
  if (els.importBackupQuickBtn) {
    els.importBackupQuickBtn.addEventListener('click', triggerBackupImportPicker);
  }
  if (els.backupFileInput) {
    els.backupFileInput.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (file) handleImportFullBackup(file);
    });
  }

  // Search Songs & Add to Playlist Modal
  const ensureFavoritesForAdd = (cover = '') => {
    let fav = getFavoritesPlaylist();
    if (!fav) {
      fav = {
        id: FAVORITES_PLAYLIST_ID,
        type: 'local',
        isGenerated: false,
        name: '❤️ 我喜欢的音乐',
        subtitle: '本地收藏 · 自动参与专属推荐',
        cover: cover || './icons/icon-512.png',
        tracks: [],
        importedAt: Date.now(),
      };
      state.playlists.unshift(fav);
    }
    return fav;
  };

  const isTrackInPlaylist = (pl, track) => {
    if (!pl?.tracks?.length || !track) return false;
    const idKey = getTrackIdentity(track);
    const taKey = getTrackTitleArtistKey(track);
    return pl.tracks.some((t) => getTrackIdentity(t) === idKey || getTrackTitleArtistKey(t) === taKey);
  };

  const populateSearchTargetOptions = (preferredId = '') => {
    if (!els.searchTargetPlaylist) return;
    const prevSelected = preferredId || els.searchTargetPlaylist.value || '';
    els.searchTargetPlaylist.innerHTML = '';

    const hasFav = Boolean(getFavoritesPlaylist());
    const options = [];
    if (!hasFav) {
      options.push({ id: FAVORITES_PLAYLIST_ID, label: '❤️ 我喜欢的音乐（自动创建）' });
    }
    for (const pl of state.playlists) {
      options.push({ id: pl.id, label: `${pl.name}（${pl.tracks.length} 首）` });
    }

    let pickedId = '';
    if (prevSelected && options.some((o) => o.id === prevSelected)) {
      pickedId = prevSelected;
    } else {
      const active = getActivePlaylist();
      if (active && !active.isGenerated && options.some((o) => o.id === active.id)) {
        pickedId = active.id;
      } else {
        pickedId = options[0]?.id || FAVORITES_PLAYLIST_ID;
      }
    }

    for (const opt of options) {
      const el = document.createElement('option');
      el.value = opt.id;
      el.textContent = opt.label;
      if (opt.id === pickedId) el.selected = true;
      els.searchTargetPlaylist.appendChild(el);
    }
  };

  const addTrackToTargetPlaylist = (track) => {
    const targetId = els.searchTargetPlaylist?.value || FAVORITES_PLAYLIST_ID;
    let targetPl =
      targetId === FAVORITES_PLAYLIST_ID
        ? ensureFavoritesForAdd(track.cover)
        : state.playlists.find((p) => p.id === targetId);

    if (!targetPl) {
      targetPl = ensureFavoritesForAdd(track.cover);
    }

    if (isTrackInPlaylist(targetPl, track)) {
      showToast(`《${track.title}》已在「${targetPl.name}」中`);
      return false;
    }

    targetPl.tracks.unshift({
      id: track.id || getTrackIdentity(track),
      uri: track.uri || '',
      title: track.title,
      artist: track.artist || '',
      durationMs: Number(track.durationMs || 0),
      explicit: Boolean(track.explicit),
      previewUrl: track.previewUrl || null,
      cover: track.cover || '',
    });
    if ((!targetPl.cover || targetPl.cover.endsWith('icon-512.png')) && track.cover) {
      targetPl.cover = track.cover;
    }

    if (!state.activePlaylistId) {
      state.activePlaylistId = targetPl.id;
    }
    savePlaylists();
    engine.syncActivePlaylistTracks(targetPl);
    renderSavedPlaylists();
    renderActivePlaylist();
    populateSearchTargetOptions(targetPl.id);
    syncPlayerUI();
    showToast(`已将《${track.title}》加入「${targetPl.name}」`);
    return true;
  };

  const renderSearchResults = () => {
    if (!els.searchResultsList) return;
    const allTracks = state.searchResults || [];
    els.searchResultsList.innerHTML = '';

    if (els.searchOriginalOnlyBtn) {
      els.searchOriginalOnlyBtn.classList.toggle('active', state.searchOriginalOnly);
      els.searchOriginalOnlyBtn.setAttribute('aria-pressed', state.searchOriginalOnly ? 'true' : 'false');
    }

    if (!allTracks.length) {
      if (els.searchFilterStats) els.searchFilterStats.textContent = '';
      els.searchResultsList.innerHTML = '<p class="field-hint">未找到相关歌曲，请换个关键词（如“歌名 歌手”）试试。</p>';
      return;
    }

    const originalOnlyTracks = allTracks.filter((tr) => !tr.variantType);
    const hiddenCount = allTracks.length - originalOnlyTracks.length;
    let displayTracks = allTracks;
    let autoRelaxed = false;

    if (state.searchOriginalOnly) {
      if (originalOnlyTracks.length > 0) {
        displayTracks = originalOnlyTracks;
      } else {
        autoRelaxed = true;
      }
    }

    if (els.searchFilterStats) {
      const appleHits = allTracks.filter((tr) => tr.catalog === 'apple').length;
      const srcNote = appleHits > 0 ? 'Apple 原曲目录' : '仅网易云';
      if (autoRelaxed) {
        els.searchFilterStats.textContent = `未找到明确原曲，已显示全部 ${allTracks.length} 首 · ${srcNote}`;
      } else if (state.searchOriginalOnly && hiddenCount > 0) {
        els.searchFilterStats.textContent = `已隐藏 ${hiddenCount} 首翻唱/Live · ${srcNote}`;
      } else if (!state.searchOriginalOnly && hiddenCount > 0) {
        els.searchFilterStats.textContent = `共 ${allTracks.length} 首（含 ${hiddenCount} 首翻唱/Live）· ${srcNote}`;
      } else {
        els.searchFilterStats.textContent = `共 ${displayTracks.length} 首 · ${srcNote}`;
      }
    }

    const targetId = els.searchTargetPlaylist?.value || FAVORITES_PLAYLIST_ID;
    const targetPl = state.playlists.find((p) => p.id === targetId) || null;

    displayTracks.forEach((tr, idx) => {
      const alreadyAdded = targetPl ? isTrackInPlaylist(targetPl, tr) : false;
      const row = document.createElement('div');
      row.className = 'search-result-row';
      const durText = tr.durationMs > 0 ? ` · ${formatTime(tr.durationMs / 1000)}` : '';
      const subParts = [tr.artist || '未知歌手', tr.album].filter(Boolean).join(' · ');

      let tagHtml = '';
      if (tr.variantType === 'no_vocal') {
        tagHtml = '<span class="search-tag search-tag-inst">纯音乐/伴奏</span>';
      } else if (tr.variantType === 'cover') {
        tagHtml = '<span class="search-tag search-tag-cover">翻唱/改编</span>';
      } else if (tr.variantType === 'live') {
        tagHtml = '<span class="search-tag search-tag-live">Live</span>';
      } else if (tr.catalog === 'apple') {
        tagHtml = '<span class="search-tag search-tag-orig">原曲目录</span>';
      }

      row.innerHTML = `
        <img class="search-result-cover" src="${escapeAttr(tr.cover || './icons/icon-192.png')}" alt="" loading="lazy" />
        <div class="search-result-main">
          <div class="search-title-row">
            <div class="search-result-title">${escapeHtml(tr.title)}</div>
            ${tagHtml}
          </div>
          <div class="search-result-sub">${escapeHtml(subParts)}${durText}</div>
        </div>
        <div class="search-result-actions">
          <button class="search-play-btn" type="button" aria-label="试听" title="立即试听">
            <svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.14v14l11-7-11-7z" /></svg>
          </button>
          <button class="search-add-btn${alreadyAdded ? ' added' : ''}" type="button">
            ${alreadyAdded ? '已加入 ✓' : '+ 加入'}
          </button>
        </div>
      `;

      row.querySelector('.search-play-btn').addEventListener('click', () => {
        const previewPl = {
          id: 'search_preview',
          type: 'local',
          isGenerated: true,
          name: '搜索试听',
          cover: tr.cover || './icons/icon-512.png',
          tracks: displayTracks.slice(),
        };
        engine.loadPlaylist(previewPl, { autoPlay: true, startIndex: idx });
        showToast(`正在匹配《${tr.title}》（无免费音源可加入后导入本地音频）`);
      });

      row.querySelector('.search-add-btn').addEventListener('click', () => {
        const added = addTrackToTargetPlaylist(tr);
        if (added) renderSearchResults();
      });

      els.searchResultsList.appendChild(row);
    });
  };

  const openSearchModal = (preferredPlaylistId = '') => {
    if (!els.searchModal) return;
    populateSearchTargetOptions(preferredPlaylistId);
    if (els.newPlaylistRow) els.newPlaylistRow.classList.add('hidden');
    els.searchModal.classList.remove('hidden');
    if (state.searchResults.length) renderSearchResults();
    setTimeout(() => els.songSearchInput?.focus(), 60);
  };

  if (els.openSearchBtn) {
    els.openSearchBtn.addEventListener('click', () => openSearchModal(''));
  }

  if (els.addSongToPlaylistBtn) {
    els.addSongToPlaylistBtn.addEventListener('click', () => {
      const active = getActivePlaylist();
      openSearchModal(active?.id || '');
    });
  }

  if (els.searchTargetPlaylist) {
    els.searchTargetPlaylist.addEventListener('change', () => {
      if (state.searchResults.length) renderSearchResults();
    });
  }

  if (els.toggleNewPlaylistBtn && els.newPlaylistRow) {
    els.toggleNewPlaylistBtn.addEventListener('click', () => {
      const hidden = els.newPlaylistRow.classList.toggle('hidden');
      if (!hidden) {
        els.newPlaylistNameInput.value = '';
        els.newPlaylistNameInput.focus();
      }
    });
  }

  const handleCreateCustomPlaylist = () => {
    const name = String(els.newPlaylistNameInput?.value || '').trim();
    if (!name) {
      showToast('请输入新歌单名称');
      els.newPlaylistNameInput?.focus();
      return;
    }
    const newPl = {
      id: `local_${Date.now().toString(36)}`,
      type: 'local',
      isGenerated: false,
      name,
      subtitle: '本地自建歌单',
      cover: './icons/icon-512.png',
      tracks: [],
      importedAt: Date.now(),
    };
    state.playlists.unshift(newPl);
    state.activePlaylistId = newPl.id;
    savePlaylists();
    renderSavedPlaylists();
    renderActivePlaylist();
    populateSearchTargetOptions(newPl.id);
    if (els.newPlaylistRow) els.newPlaylistRow.classList.add('hidden');
    if (state.searchResults.length) renderSearchResults();
    showToast(`已创建歌单「${name}」`);
  };

  if (els.confirmNewPlaylistBtn) {
    els.confirmNewPlaylistBtn.addEventListener('click', handleCreateCustomPlaylist);
  }
  if (els.newPlaylistNameInput) {
    els.newPlaylistNameInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleCreateCustomPlaylist();
      }
    });
  }

  if (els.searchOriginalOnlyBtn) {
    els.searchOriginalOnlyBtn.addEventListener('click', () => {
      state.searchOriginalOnly = !state.searchOriginalOnly;
      renderSearchResults();
    });
  }

  const runOnlineSearch = async (rawQuery) => {
    const q = String(rawQuery || '').trim();
    if (!q) {
      showToast('请输入歌名或歌手');
      els.songSearchInput?.focus();
      return;
    }

    const btn = els.songSearchSubmitBtn;
    if (btn) {
      btn.disabled = true;
      btn.querySelector('.btn-label').textContent = '搜索中';
      btn.querySelector('.spinner').classList.remove('hidden');
    }
    if (els.searchFilterStats) {
      els.searchFilterStats.textContent = '';
    }
    if (els.searchResultsList) {
      els.searchResultsList.innerHTML = '<p class="field-hint">正在搜索官方原曲目录…</p>';
    }

    try {
      const res = await searchSongs(q, 30);
      state.searchResults = Array.isArray(res?.tracks) ? res.tracks : [];
      renderSearchResults();
    } catch (err) {
      if (els.searchResultsList) {
        els.searchResultsList.innerHTML = `<p class="field-hint err">${escapeHtml(err?.message || '搜索失败，请稍后重试')}</p>`;
      }
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.querySelector('.btn-label').textContent = '搜索';
        btn.querySelector('.spinner').classList.add('hidden');
      }
    }
  };

  triggerOnlineSearch = (query, preferredPlaylistId = '') => {
    openSearchModal(preferredPlaylistId);
    if (els.songSearchInput) els.songSearchInput.value = query || '';
    if (query) runOnlineSearch(query);
  };

  if (els.songSearchForm) {
    els.songSearchForm.addEventListener('submit', (e) => {
      e.preventDefault();
      runOnlineSearch(els.songSearchInput?.value || '');
    });
  }

  // Preferences modal
  const checkWorkerVersion = async () => {
    if (!els.modalWorkerVersion) return;
    els.modalWorkerVersion.textContent = '检测中…';
    const t0 = performance.now();
    try {
      const resp = await fetch(`${WORKER_BASE_URL}/api/health`, {
        cache: 'no-store',
        signal: AbortSignal.timeout(6000),
      });
      const data = await resp.json();
      const ms = Math.round(performance.now() - t0);
      els.modalWorkerVersion.textContent = data?.version ? `v${data.version} · ${ms}ms` : `在线 · ${ms}ms`;
    } catch {
      els.modalWorkerVersion.textContent = '连接异常';
    }
  };

  if (els.appVersionTag) els.appVersionTag.textContent = APP_VERSION;
  if (els.modalAppVersion) els.modalAppVersion.textContent = APP_VERSION;

  const openSettings = () => {
    initSettingsUI();
    renderDownloadSites();
    els.settingsModal.classList.remove('hidden');
    checkWorkerVersion();
    renderLocalAudioLibrary();
  };
  els.settingsBtn.addEventListener('click', openSettings);

  if (els.downloadSiteForm) {
    els.downloadSiteForm.addEventListener('submit', (e) => {
      e.preventDefault();
      const rawUrl = els.downloadSiteUrlInput?.value || '';
      const url = normalizeDownloadSiteUrl(rawUrl);
      if (!url) {
        showToast('请输入有效的网站地址（例如 https://www.fangpiw.com/）');
        els.downloadSiteUrlInput?.focus();
        return;
      }
      if (state.downloadSites.some((s) => s.url === url)) {
        showToast('这个网站已经在列表里了');
        return;
      }
      const rawName = String(els.downloadSiteNameInput?.value || '').trim();
      const name = rawName || new URL(url).hostname;
      state.downloadSites.push({
        id: `site_${Date.now().toString(36)}`,
        name,
        url,
      });
      saveDownloadSites();
      renderDownloadSites();
      if (els.downloadSiteNameInput) els.downloadSiteNameInput.value = '';
      if (els.downloadSiteUrlInput) els.downloadSiteUrlInput.value = '';
      showToast(`已添加下载网站「${name}」`);
    });
  }

  if (els.resetDownloadSitesBtn) {
    els.resetDownloadSitesBtn.addEventListener('click', () => {
      const seenUrls = new Set(state.downloadSites.map((s) => s.url));
      for (const def of DEFAULT_DOWNLOAD_SITES) {
        if (!seenUrls.has(def.url)) {
          state.downloadSites.unshift({ ...def });
        }
      }
      saveDownloadSites();
      renderDownloadSites();
      showToast('已恢复默认下载网站');
    });
  }

  if (els.copyTrackForDownloadBtn) {
    els.copyTrackForDownloadBtn.addEventListener('click', async () => {
      const track = state.sourceModalTrack?.track;
      if (!track?.title) return;
      const text = [track.title, track.artist].filter(Boolean).join(' ');
      try {
        await navigator.clipboard.writeText(text);
        showToast(`已复制「${text}」，去网站粘贴搜索即可`);
      } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try {
          document.execCommand('copy');
          showToast(`已复制「${text}」，去网站粘贴搜索即可`);
        } catch {
          showToast(`歌名：${text}`);
        }
        ta.remove();
      }
    });
  }

  if (els.manageDownloadSitesBtn) {
    els.manageDownloadSitesBtn.addEventListener('click', () => {
      els.sourceModal?.classList.add('hidden');
      openSettings();
      setTimeout(() => {
        els.downloadSiteForm?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        els.downloadSiteUrlInput?.focus();
      }, 120);
    });
  }

  els.preferredSourceSelect.addEventListener('change', (e) => {
    saveSettings({ preferredSource: e.target.value });
    initSettingsUI();
    engine.clearCache();
    showToast('已更新默认优先音源');
  });

  if (els.forceRefreshBtn) {
    els.forceRefreshBtn.addEventListener('click', async () => {
      showToast('正在清理缓存并刷新…');
      try {
        if ('caches' in window) {
          const keys = await caches.keys();
          await Promise.all(keys.map((k) => caches.delete(k)));
        }
        if ('serviceWorker' in navigator) {
          const regs = await navigator.serviceWorker.getRegistrations();
          await Promise.all(regs.map((r) => r.unregister()));
        }
      } catch {
        // Ignore cleanup errors
      }
      const nextUrl = new URL(window.location.href);
      nextUrl.searchParams.set('_v', String(Date.now()));
      window.location.replace(nextUrl.toString());
    });
  }

  // Playlist picker modal handlers (Like -> choose playlist(s))
  const handlePickerCreateAndAdd = () => {
    const track = state.pickerTrack;
    if (!track) return;
    const name = String(els.pickerNewPlaylistInput?.value || '').trim();
    if (!name) {
      showToast('请输入新歌单名称');
      els.pickerNewPlaylistInput?.focus();
      return;
    }
    const newPl = {
      id: `local_${Date.now().toString(36)}`,
      type: 'local',
      isGenerated: false,
      name,
      subtitle: '本地自建歌单',
      cover: track.cover || './icons/icon-512.png',
      tracks: [normalizeTrackForPlaylist(track)],
      importedAt: Date.now(),
    };
    state.playlists.unshift(newPl);
    savePlaylists();
    renderSavedPlaylists();
    const activePl = getActivePlaylist();
    if (activePl) renderActivePlaylist();
    syncPlayerUI();
    if (els.pickerNewPlaylistInput) els.pickerNewPlaylistInput.value = '';
    renderPlaylistPicker();
    showToast(`已新建「${name}」并加入《${track.title}》`);
  };

  if (els.pickerCreateAddBtn) {
    els.pickerCreateAddBtn.addEventListener('click', handlePickerCreateAndAdd);
  }
  if (els.pickerNewPlaylistInput) {
    els.pickerNewPlaylistInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handlePickerCreateAndAdd();
      }
    });
  }

  // Confirmation modal handlers
  if (els.confirmOkBtn) {
    els.confirmOkBtn.addEventListener('click', () => settleConfirm(true));
  }
  if (els.confirmCancelBtn) {
    els.confirmCancelBtn.addEventListener('click', () => settleConfirm(false));
  }
  if (els.confirmCloseBtn) {
    els.confirmCloseBtn.addEventListener('click', () => settleConfirm(false));
  }
  if (els.confirmModal) {
    els.confirmModal.addEventListener('click', (e) => {
      if (e.target === els.confirmModal) settleConfirm(false);
    });
  }

  // Generic modal close handlers
  document.querySelectorAll('[data-close-modal]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (btn.dataset.closeModal === 'playlist-picker-modal') {
        closePlaylistPicker();
      } else {
        document.getElementById(btn.dataset.closeModal)?.classList.add('hidden');
      }
    });
  });

  document.querySelectorAll('.modal-backdrop').forEach((backdrop) => {
    if (backdrop.id === 'confirm-modal') return;
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        if (backdrop.id === 'playlist-picker-modal') {
          closePlaylistPicker();
        } else {
          backdrop.classList.add('hidden');
        }
      }
    });
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if (els.confirmModal && !els.confirmModal.classList.contains('hidden')) {
        settleConfirm(false);
        return;
      }
      if (els.pickerModal && !els.pickerModal.classList.contains('hidden')) {
        closePlaylistPicker();
        return;
      }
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
