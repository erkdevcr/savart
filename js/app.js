window.SAVART_JS_VERSION = '3.5.749'; // debe coincidir con window.SAVART_VERSION de index.html (autocorrección de caché, ver index.html)
/* ============================================================
   Savart — App entry point
   Wires Auth, Drive, DB, Player, and UI together.
   ============================================================
   Boot sequence:
   1. DB.open()
   2. Auth.init()
   3. If user was previously authenticated → show renew banner
      else → show login screen
   4. On token ready → show Home, load home data

   All user-triggered events from the UI route through App.*
   so that the UI module stays free of business logic.
   ============================================================ */

const App = (() => {

  /* ── Browse state ────────────────────────────────────────── */
  let _breadcrumb      = [];    // [{ id, name }] from root to current
  let _radioStations   = [];    // in-memory catalog for the Radio screen — ALL stations (hidden
                                 // included), each stamped isPinned/isScreenFavorite/isHidden;
                                 // _radioTab picks which subset is actually shown
  let _radioTab        = 'all'; // 'all' (Emisoras) | 'favorites' (Favoritas) | 'recordings' (Grabaciones) | 'deleted' (Borradas)
  let _radioRecs       = [];    // v3.5.671: grabaciones de radio (Drive › Grabaciones de radio), más nuevas primero
  let _radioRecsHydrated = false;     // ya se leyó la caché local (DB state 'radioRecordings')
  let _radioRecsSyncedAt = 0;         // última lectura de la carpeta de Drive en esta sesión
  let _radioRecStationFilter = null;  // id de emisora que filtra la pestaña Grabaciones (o null = todas)
  let _rootFolderId    = 'root';
  let _rootFolderName  = CONFIG.ROOT_FOLDER_NAME; // overridden by localStorage if user changed it
  let _browseFolderId  = null;  // current open folder id (for rescan)
  let _browseFolder    = null;  // current open folder object { id, name, folderType } — for browse title 3-dot menu
  let _browseFiles     = [];    // current open folder audio files (for rescan)
  let _openFolderSeq   = 0;     // navigation token: invalidates stale _openFolder responses
  const _browseScrollMap = new Map(); // folderId → scrollTop, restored on Back
  let _soundropCleanPending = false; // guard: prevents the Soundrop cleanup from looping
  let _browseSoundropCtx   = false;  // true when browse is showing content inside the Soundrop tree
  const _sdSavedVideoIds   = new Set(); // videoIds of SD tracks already saved to Drive (kept fresh)

  /* ── Offline mode ────────────────────────────────────────── */
  let _isOffline       = false;  // true = app is in offline mode (auto or manual)
  let _offlineManual   = false;  // true = user explicitly toggled offline on

  /* ── Folder cover art cache ──────────────────────────────── */
  // folderId → object URL string | null (null = no image found)
  // CappedMap (fix M1): sin cota crecía indefinido en sesiones largas
  const _folderCoverCache = new CappedMap(200);


  /* ── Blob size cache ─────────────────────────────────────── */
  // fileId → blob.size (bytes). Populated in _onBlobReady.
  // Needed because queue items loaded from recents lack a size field,
  // and _onPlayPause calls _enrichTrack which would otherwise show "—".
  const _blobSizeCache = new Map();

  /* ── Loading-spinner & gain-deferral ────────────────────── */
  // Shows on every track change; hidden the moment audio actually starts.
  // _trackLoading: true between _startLoadingSpinner() and _onPlayPause(true).
  // _pendingNormGain: normalizer gain to apply when the new track starts playing
  //   (deferred so the previous song keeps its correct gain while loading).
  let _loadingTimer    = null;
  let _trackLoading    = false;
  let _pendingNormGain = null;

  /* ── Custom speed per track ──────────────────────────────── */
  // true = the currently playing track has a DB-saved customSpeed applied.
  let _speedPinnedToTrack = false;
  // The global (settings) speed that was active BEFORE a pinned track
  // overrode it. Restored when the pinned track ends. null = no override.
  let _globalSpeedBeforePin = null;

  /* ── Home-data debounce ──────────────────────────────────── */
  // _loadHomeData is called from many places (sync events, track start, boot).
  // Debouncing prevents rapid successive calls from causing multiple full re-renders
  // of the home screen (which resets scroll position and causes visible flicker).
  let _loadHomeDebounceTimer = null;
  let _homeRenderGen = 0; // fix H1: generación de render — un render viejo no pisa a uno más nuevo
  let _loadHomePendingResolvers = []; // resolvers de llamadas colapsadas por el debounce
  const _LOAD_HOME_DEBOUNCE_MS = 350;

  /* ── Soft-scan session guard ─────────────────────────────── */
  // IDs already soft-scanned in THIS session (cleared on page reload / new session).
  // Prevents scanning the same item repeatedly when _loadHomeData is called multiple
  // times per session (sync updates, tab focus, etc.) while still ensuring a fresh
  // scan on every new app launch — satisfying the "siempre deben hacer soft scan
  // al iniciar" requirement without unbounded network usage.
  const _sessionScannedIds = new Set();

  /* ── Normalizer state ───────────────────────────────────── */
  // Tracks which songs are currently being analyzed (prevents duplicate work)
  const _normalizingSet = new Set();
  // Last known linear gain — used to re-render the norm badge on language change
  let _lastNormLinearGain = null;

  /* ── Radio mode ──────────────────────────────────────────── */
  // Activated when the user plays a single song from Home, Search, or Library.
  // Automatically finds more songs by the same artist in Drive and appends
  // them to the queue after all recognition passes complete (ID3→Last.fm→AudD).
  let _radioModeActive = false;  // true = radio is running
  let _radioArtist     = null;   // primary artist name (single-artist radio / refills)
  let _radioArtists    = [];     // all unique artists (multi-artist / collection radio)
  let _radioInFlight   = false;  // prevents concurrent Drive searches
  let _radioQueuedIds  = new Set(); // IDs ever added via radio (cross-refill dedup)
  let _radioTriggered  = false;  // true after the initial Drive search fires once

  /**
   * Best-effort artist extraction for radio mode when ID3 tags are absent.
   * Priority:
   *  1. item.artist (already set from DB / previous ID3 parse)
   *  2. Filename pattern "Artist - Title.mp3" (split on first " - ")
   *  3. Parent folder hierarchy (up to 4 levels) — handles:
   *       song.mp3 → Album → Artist        (returns Artist)
   *       song.mp3 → Artist → ...          (returns Artist)
   *       song.mp3 → Artist – Discography  (strips suffix, returns Artist)
   *     Skips folders that look like albums (start with year "2019 - ...")
   *     and skips known root/drive folders.
   * Returns null if nothing useful is found.
   * @param {DriveItem} item
   * @returns {string|null}
   */
  function _guessArtistFromItem(item) {
    if (item.artist) return item.artist;

    // Try filename: "Christian Nodal - Botella.mp3" → "Christian Nodal"
    const base = (item.name || '').replace(/\.[^.]+$/, '').trim();
    const dashIdx = base.indexOf(' - ');
    if (dashIdx > 0) {
      const candidate = base.slice(0, dashIdx)
        .replace(/^\d+\.?\s*/, '')        // strip leading track number "01. "
        .replace(/^track\s+\d+\s*/i, '')  // strip "Track 01 "
        .trim();
      if (candidate.length >= 2) return candidate;
    }

    // Walk up the cached folder hierarchy (up to 4 levels)
    const _cleanFolderName = name => name
      .replace(/[-–]\s*(discography|discografia|music|musica|collection|compilacion|complete|obras).*$/i, '')
      .replace(/\s*\(\d{4}\)\s*$/, '')   // trailing year "(2020)"
      .replace(/\s*\[\d{4}\]\s*$/, '')   // trailing year "[2020]"
      .trim();

    const _looksLikeAlbum = name =>
      /^\d{4}\s*[-–]/.test(name) ||          // starts with year "1998 - Americana"
      /^(vol|volume|disc|cd)\s*\d/i.test(name); // "Vol 2", "Disc 1"

    let currentId = item.parents?.[0];
    for (let depth = 0; depth < 4; depth++) {
      if (!currentId || currentId === CONFIG.ROOT_FOLDER_ID) break;
      const folder = _itemCache.get(currentId);
      if (!folder) break;

      const cleaned = _cleanFolderName(folder.name || '');
      if (cleaned.length >= 2 && !_looksLikeAlbum(folder.name)) {
        return cleaned;
      }

      currentId = folder.parents?.[0];
    }

    return null;
  }

  /** Reset all radio state. Call whenever the user starts a new multi-song queue. */
  function _resetRadio() {
    _radioModeActive = false;
    _radioArtist     = null;
    _radioArtists    = [];
    _radioInFlight   = false;
    _radioQueuedIds  = new Set();
    _radioTriggered  = false;
  }

  function _startLoadingSpinner() {
    if (_loadingTimer !== null) { clearTimeout(_loadingTimer); _loadingTimer = null; }
    _trackLoading    = true;
    _pendingNormGain = null; // discard any stale gain from a previous track change
    UI.setPlayerLoading(true);
  }

  function _cancelLoadingSpinner() {
    if (_loadingTimer !== null) { clearTimeout(_loadingTimer); _loadingTimer = null; }
    UI.setPlayerLoading(false);
  }

  /* ── Boot ───────────────────────────────────────────────── */

  async function boot() {
    console.log('[App] Booting Savart', CONFIG.VERSION);

    // Show the active SW version in Settings (automatic, no manual sync needed)
    const verLabel = document.getElementById('app-version-label');
    if (verLabel && 'serviceWorker' in navigator) {
      navigator.serviceWorker.ready.then(reg => {
        const sw = reg.active;
        if (sw) {
          const mc = new MessageChannel();
          mc.port1.onmessage = (e) => {
            if (e.data?.version) {
              verLabel.textContent = `Savart SW v${e.data.version}`;
            }
          };
          sw.postMessage({ type: 'GET_VERSION' }, [mc.port2]);
        }
      }).catch(() => {});
    }

    // 1. Open IndexedDB
    try {
      await DB.open();
    } catch (err) {
      console.error('[App] DB init failed:', err);
      // App can still work without cache — continue
    }

    // 2. Restore user preferences
    const savedLang = localStorage.getItem('savart_lang') || 'es';
    onLanguageChange(savedLang); // sets language AND syncs lang-btn active state

    // Restore UI zoom (text size)
    const savedZoom = localStorage.getItem('savart_uizoom') || 'm';
    _applyUiZoom(savedZoom);

    // Theme picker (v3.5.552) — el tema ya fue aplicado por el inline script
    // de index.html antes del primer paint; aquí solo se inicializa el picker.
    _initThemePicker();
    _initSkinPicker();   // v3.5.744: Classic / Aura + fondo

    // AI Search floating button (v3.5.619)
    _initAiSearch();
    _applyBotPrefs();
    _initBotSettings();

    // 3. Root folder — resolve from DB (synced) first, fall back to localStorage,
    // then default to Drive root so the app works for ANY Google account.
    // DB.getState('settings').rootFolderId is written by sync after pulling from Drive.
    // localStorage is written immediately on user change (faster on the originating device).
    {
      const _sharedSettings  = (await DB.getState('settings').catch(() => null)) || {};
      const _lsId   = localStorage.getItem('savart_root_folder_id');
      const _lsName = localStorage.getItem('savart_root_folder_name');
      // Use whichever has the most-recently-saved value (savedAt is the LWW guard).
      // If only one source has a value, use it.
      const _dbId   = _sharedSettings.rootFolderId;
      const _dbName = _sharedSettings.rootFolderName;
      if (_dbId && _lsId && _dbId !== _lsId) {
        // Both exist but differ — use DB (synced from newest device)
        _rootFolderId   = _dbId;
        _rootFolderName = _dbName || 'Drive';
        // Keep localStorage in sync
        try { localStorage.setItem('savart_root_folder_id',   _rootFolderId);   } catch (_) {}
        try { localStorage.setItem('savart_root_folder_name', _rootFolderName); } catch (_) {}
      } else {
        _rootFolderId   = _dbId || _lsId   || 'root';
        _rootFolderName = (_dbId ? _dbName : _lsName) || 'Drive';
      }
    }
    const _rootLabelEl = document.getElementById('root-folder-name');
    if (_rootLabelEl) _rootLabelEl.textContent = _rootFolderName;

    // 4. Init player
    Player.init({
      onTrackChange:   _onTrackChange,
      onPlayPause:     _onPlayPause,
      onProgress:      _onProgress,
      onQueueChange:   _onQueueChange,
      onError:         _onPlayerError,
      onBlobReady:     _onBlobReady,
      onFullBlobReady:    _onFullBlobReady,    // fires when full file finishes downloading (fast-start)
      onPreloadComplete:  _onPreloadComplete,  // fires when next-track preload is cached → pre-analyze loudness
      onBeforePlay:    _preScanBeforePlay,  // blocks audio until soft scan completes
      onDurationReady: _onDurationReady,    // fires on loadedmetadata with accurate duration
      onSdBlocked:     _showSdBlockedModal, // YT bloqueó el embedding y no hay MP3 en cache → popup
      onSdAborted:     _onSdAborted,        // SD load cancelled/failed → restore previous Drive track
      onRadioMetadata: _onRadioMetadata,    // best-effort live song title from the stream (see icy-metadata.js)
    });

    // 5. Init auth
    Auth.init({
      onReady:    _onTokenReady,
      onExpiring: _onTokenExpiring,
      onLogout:   _onLogout,
      onRenewed:  _onTokenRenewed,
    });

    // 5b. Init YouTube auth (independent of Drive; reads refresh token from localStorage)
    if (typeof YTAuth !== 'undefined') {
      YTAuth.init({
        onLogin:  () => { if (typeof YTPlaylists !== 'undefined') YTPlaylists.start(); },
        onLogout: () => { if (typeof YTPlaylists !== 'undefined') YTPlaylists.stop(); },
      });
    }

    // 6. Bind static UI events
    _bindEvents();

    // 6b. Pre-build EQ sliders — EQ is now a floating overlay, always available.
    // Do NOT call _applyEQPreset here: it would invoke _saveSettings() before
    // _restoreSettings() has run, overwriting eqEnabled:false into DB and disabling
    // the toggle for the session. _restoreSettings() handles all EQ state restoration.
    _buildEQSliders();
    _loadCustomPresets();

    // 7. Back gesture prevention
    _initBackGuard();

    // 8. Decide initial screen
    if (Auth.isAuthenticated()) {
      _onTokenReady();
    } else if (Auth.wasAuthenticated() && !navigator.onLine) {
      // v3.5.641 (audit A3): sin red, un intento de re-auth silenciosa (GIS o el
      // Worker de refresh) nunca puede resolver — antes esto dejaba al usuario
      // varado en la pantalla de login 5 s y luego mostraba el botón, aunque
      // tuviera canciones cacheadas y una sesión previa válida. Si ya hubo login
      // antes y no hay red, se entra directo a la app sin token (modo offline):
      // _onTokenReady() ya tolera la ausencia de token en todos sus pasos de Drive
      // (todos con .catch(() => {})). Al volver la conexión, se reintenta el login
      // silencioso real — si funciona, _onTokenReady() ve la vista ya en 'home'
      // (no null/'login') y solo oculta el banner + reanuda el polling, sin
      // reinicializar nada.
      // _bindEvents() (paso 6, ya corrió) registró el listener genérico de
      // 'online' que — cuando _offlineManual es false, como acá — ya hace
      // _setOfflineMode(false) + intenta renovar el token al volver la red.
      // No hace falta un segundo listener: basta con arrancar en modo offline.
      console.log('[App] Offline + sesión previa — boot directo sin token.');
      _setOfflineMode(true, false);
      _onTokenReady();
    } else if (Auth.wasAuthenticated()) {
      // Was logged in before — attempt silent re-auth transparently.
      // Show the login screen but hide the login button while we try.
      // Only reveal the button if silent auth fails (or after a safety timeout).
      UI.showView('login');
      _startSilentReconnect();
    } else {
      UI.showView('login');
    }
  }

  /**
   * Attempt silent re-auth while showing a "Reconectando…" spinner
   * instead of the login button. Reveals the button on failure.
   */
  function _startSilentReconnect() {
    const btnLogin      = document.getElementById('btn-login');
    const reconnecting  = document.getElementById('login-reconnecting');
    const disclaimer    = document.querySelector('.login-disclaimer');

    // Enter reconnecting state: hide button & disclaimer, show spinner
    if (btnLogin)     btnLogin.style.display     = 'none';
    if (disclaimer)   disclaimer.style.display   = 'none';
    if (reconnecting) reconnecting.style.display = 'flex';

    // Safety timeout — if GIS doesn't respond in 5s, give up silently
    const safetyTimer = setTimeout(() => _exitSilentReconnect(), 5000);

    function _exitSilentReconnect() {
      clearTimeout(safetyTimer);
      if (btnLogin)     btnLogin.style.display     = '';
      if (disclaimer)   disclaimer.style.display   = '';
      if (reconnecting) reconnecting.style.display = 'none';
      _maybeOfferOfflineEntry();
    }

    Auth.tryAutoLogin(_exitSilentReconnect);
  }

  /**
   * v3.5.678: ¿hay internet DE VERDAD?
   * navigator.onLine solo dice si existe una interfaz de red: un WiFi sin salida,
   * datos sin señal o un portal cautivo también devuelven true. Se confirma con una
   * petición cruzada al Worker — sw.js NO intercepta cross-origin, así que no puede
   * contestarla desde caché: si resuelve (aunque sea 404), la red existe.
   * @returns {Promise<boolean>}
   */
  async function _hasRealInternet(timeoutMs = 3500) {
    if (!navigator.onLine) return false;          // el navegador ya lo descarta
    const ctrl  = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      await fetch(`${CONFIG.AUTH_WORKER_URL}/health?_=${Date.now()}`, {
        method: 'GET', mode: 'no-cors', cache: 'no-store', signal: ctrl.signal
      });
      return true;
    } catch (_) {
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * v3.5.678: salida de emergencia del login.
   * Si ya hubo sesión antes y no hay internet real, el botón de Google no puede
   * funcionar y el usuario quedaba varado aunque tuviera música cacheada. El botón
   * entra en modo offline (igual que el arranque sin red de init()) y SOLO aparece
   * sin conexión: con red, el fallo es de autenticación y lo correcto es reentrar.
   */
  async function _maybeOfferOfflineEntry() {
    const btn = document.getElementById('btn-login-offline');
    if (!btn || !Auth.wasAuthenticated()) return;
    if (await _hasRealInternet()) { btn.style.display = 'none'; return; }
    if (btn.dataset.bound !== '1') {
      btn.dataset.bound = '1';
      btn.addEventListener('click', () => {
        console.log('[App] Entrada offline manual desde el login.');
        _setOfflineMode(true, false);   // manual=false → al volver la red se reintenta el login
        _onTokenReady();
      });
    }
    btn.style.display = '';
    // Si vuelve la conexión mientras sigue en el login, el botón ya no hace falta.
    window.addEventListener('online', () => { btn.style.display = 'none'; }, { once: true });
  }

  /**
   * Intercept the Android/browser back button to navigate within the app
   * instead of exiting. Works in both browser tab and standalone PWA mode.
   *
   * Strategy: keep a "floor" entry + one "current" entry in the history stack.
   * Every popstate = user pressed back → _handleBack() decides what to dismiss/go back to,
   * then re-pushes a new entry so the stack never empties below the floor.
   */
  function _initBackGuard() {
    // Seed the stack with a floor entry plus TWO buffer entries.
    // Two buffers means a single back-press can never reach the floor, even
    // with the slight timing gap between the popstate event and our re-push.
    history.replaceState({ savart: 'base' }, '');
    history.pushState({ savart: 'step' }, '');
    history.pushState({ savart: 'step' }, '');   // extra buffer

    window.addEventListener('popstate', () => {
      _handleBack();
      // Replenish two buffer entries after every pop so the stack never drains,
      // even when the user taps back rapidly multiple times in a row.
      history.pushState({ savart: 'step' }, '');
      history.pushState({ savart: 'step' }, '');
    });
  }

  /**
   * Handle a back-button press. Dismisses overlays and navigates up the
   * stack in order of visual "depth" (most-modal first).
   */
  function _handleBack() {
    // 0a. SD save modal open? (has its own X button and backdrop)
    const _sdModalEl = document.getElementById('sd-save-modal');
    if (_sdModalEl && _sdModalEl.style.display !== 'none') {
      _sdModalEl.style.display = 'none';
      _sdModalEl.style.top    = '';
      _sdModalEl.style.height = '';
      return;
    }

    // 0b. Any DS modal open? (folder picker, artist URL, rescan, send-scan dialogs)
    for (const _mid of ['ds-folder-modal', 'ds-artist-url-modal', 'ds-rescan-dialog', 'ds-send-scan-dialog']) {
      const _m = document.getElementById(_mid);
      if (_m && _m.style.display !== 'none') {
        _dsCloseModal(_mid);
        return;
      }
    }

    // 0c. Playlist picker open?
    const _plPicker = document.getElementById('playlist-picker');
    if (_plPicker?.classList.contains('visible')) {
      if (typeof UI !== 'undefined') UI.hidePlaylistPicker?.();
      return;
    }

    // 1. Context menu open?
    const ctxMenu = document.getElementById('context-menu');
    if (ctxMenu?.classList.contains('visible')) {
      if (typeof UI !== 'undefined') UI.hideContextMenu?.();
      return;
    }

    // 2. Expanded player visible on mobile?
    if (typeof UI !== 'undefined' && UI.isExpandedPlayerVisible?.() &&
        !window.matchMedia('(min-width: 768px)').matches) {
      // 2a. Queue open → close queue first, stay in expanded player (now-playing)
      if (UI.isQueuePanelVisible?.()) {
        UI.showQueuePanel(false);
        return;
      }
      // 2b. Otherwise collapse the expanded player entirely
      UI.setExpandedPlayerVisible(false);
      return;
    }

    // 3. Library drill-down (artist or album detail)?
    if (typeof UI !== 'undefined' && UI.getCurrentView() === 'library' && _libInDetail) {
      // Go back to whichever parent triggered the detail (v3.5.738: álbum abierto desde un artista → ese artista)
      if (_libBackArtist) { const ar = _libBackArtist; _libBackArtist = null; onArtistClick(ar); return; }
      _libGoBack(_currentLibTab === 'artists' ? 'artists' : 'albums');
      return;
    }

    // 4. Browse search active?
    const searchInp = document.getElementById('search-input');
    if (searchInp?.value) {
      searchInp.value = '';
      document.getElementById('btn-search-clear')?.click();
      return;
    }

    // 5. Inside a subfolder in Browse?
    if (typeof UI !== 'undefined' && UI.getCurrentView() === 'browse' && _breadcrumb.length > 0) {
      if (_breadcrumb.length === 1) {
        // At top-level folder → go to root
        _breadcrumb = [];
        UI.renderBreadcrumb([]);
        _openFolder({ id: _rootFolderId, name: 'Drive' }, false).catch(() => {});
      } else {
        const parent = _breadcrumb[_breadcrumb.length - 2];
        onBreadcrumbClick(parent, _breadcrumb.length - 2);
      }
      return;
    }

    // 6. On any view other than Home → go Home
    if (typeof UI !== 'undefined' && UI.getCurrentView() !== 'home') {
      onNavClick('home');
      return;
    }

    // 7. Already on Home — nothing to do (prevents exit, stack refill handles it)
  }

  /* ── Auth events ─────────────────────────────────────────── */

  function _onTokenReady() {
    // Token renewal guard — if the user is already on a content view (not at boot,
    // not on the login screen), this is a background token renewal (e.g. the user
    // clicked "Renovar" on the expiry banner). In that case we must NOT re-initialise
    // the whole app: doing so would navigate away from the current view, reset the
    // volume/EQ, replay the boot toast, and kick off a full Sync.init() unnecessarily.
    // null  → app just booted, hasn't shown any view yet → full init needed
    // 'login' → user is on login screen → full init needed after sign-in
    // anything else → user is mid-session → just hide the banner and resume
    const _currentViewAtRenewal = UI.getCurrentView();
    if (_currentViewAtRenewal !== null && _currentViewAtRenewal !== 'login') {
      UI.hideTokenBanner();
      // Resume live polling in case it was stopped while the token was expired
      Sync.startLiveSync(_onSyncDataChanged);
      console.log('[App] Token renovado — sesión continuada sin reiniciar.');
      return;
    }

    // v3.5.641 (audit R2): la caché de audio en IndexedDB puede llegar a 20 GB —
    // sin almacenamiento persistente, el navegador puede borrarla bajo presión
    // de espacio. Una sola llamada tras el login alcanza; no bloquea el boot.
    if (navigator.storage?.persist) {
      navigator.storage.persist().catch(() => {});
    }

    // One-time migration: reset all durationSec values that may have been saved
    // with a wrong value (v < 3.2.0 bug: stale audio.duration from previous track).
    // Setting to 0 is equivalent to "not set" since all checks use durationSec > 0.
    const _durMigKey = 'savart_dur_migration_v320';
    if (!localStorage.getItem(_durMigKey)) {
      localStorage.setItem(_durMigKey, '1');
      DB.getAllMetaLight().then(all => {
        const withDur = all.filter(m => m.durationSec > 0);
        console.log(`[Migration] Resetting durationSec for ${withDur.length} records (v3.2.0 fix)`);
        Promise.all(withDur.map(m =>
          DB.setMeta(m.id, { durationSec: 0 }).catch(() => {})
        )).catch(() => {});
      }).catch(() => {});
    }

    // If silent re-auth completed, clean up reconnecting UI before transition
    const reconnecting = document.getElementById('login-reconnecting');
    if (reconnecting) reconnecting.style.display = 'none';

    // Reset desktop volume slider to 100% on every login
    const _volSlider = document.getElementById('pexp-volume-slider');
    if (_volSlider) {
      _volSlider.value = 100;
      _volSlider.style.setProperty('--vol-pct', '100%');
      const _volLabel = document.getElementById('pexp-vol-label');
      if (_volLabel) _volLabel.textContent = '100%';
    }
    Player.setVolume?.(1.0);

    // Reset pre-amp and balance on every login
    _resetPreAmpBalance();

    // Show the "loading from cloud" toast while Drive data syncs.
    // Start hidden in HTML so it never flashes during login; show it here
    // explicitly with a fade-in and enforce a minimum display of 1.2 s so
    // it's always visible on mobile (where Sync.init may resolve very fast).
    const bootToast = document.getElementById('boot-toast');
    const _bootShowTime = Date.now();
    if (bootToast) {
      bootToast.style.display = 'flex';
      document.body.classList.add('boot-on');   // v3.5.741: la franja empuja la app hacia abajo
      requestAnimationFrame(() => { bootToast.style.opacity = '1'; });
    }
    // Show Drive DB size in the boot toast — same method as Settings "Estado de la DB"
    (async () => {
      try {
        const stats = await Sync.getDbStats();
        const mb = (stats.totalBytes / 1024 / 1024).toFixed(1);
        const sizeEl = document.getElementById('boot-db-size');
        if (sizeEl) sizeEl.textContent = '(' + mb + ' MB)';
      } catch (_) {}
    })();

    const _hideBootToast = () => {
      if (!bootToast) return;
      const elapsed = Date.now() - _bootShowTime;
      const delay   = Math.max(0, 1200 - elapsed);
      setTimeout(() => {
        bootToast.classList.add('hidden');
        document.body.classList.remove('boot-on'); // la app sube junto con la franja
        setTimeout(() => { if (bootToast.parentNode) bootToast.remove(); }, 400);
      }, delay);
    };

    UI.hideTokenBanner();
    UI.showView('home');
    _restoreHomeCacheSync(); // Paint localStorage snapshot instantly (zero DB round-trips)
    _loadHomeData();         // Then overwrite with fresh DB data (stale-while-revalidate)

    // Start YT playlist auto-sync if the user already connected their YT account
    if (typeof YTAuth !== 'undefined' && YTAuth.isAuthenticated() && typeof YTPlaylists !== 'undefined') {
      YTPlaylists.start();
    }

    // Fetch real user info and update Settings panel.
    // Also detects account switches: if a different user logs in, wipe all
    // user-specific local state so the previous user's data doesn't bleed through.
    // Fix I6b: los clears de cambio de cuenta deben terminar ANTES de que
    // readHome()/init() empiecen a leer/mergear — antes corrían en paralelo y un
    // clear a mitad del merge podía dejar estados inconsistentes o pushear vacío.
    const _accountCheckDone = Auth.fetchUserInfo().then(info => {
      if (!info) return;

      const prevEmail = (localStorage.getItem('savart_user_email') || '').toLowerCase();
      const newEmail  = (info.email || '').toLowerCase();
      const isDifferentUser = prevEmail && newEmail && prevEmail !== newEmail;

      const emailEl = document.getElementById('account-email');
      if (emailEl) emailEl.textContent = info.email || info.name || '—';
      try { localStorage.setItem('savart_user_email', info.email || '');
            localStorage.setItem('savart_user_name',  info.name  || ''); } catch (_) {}

      if (isDifferentUser) {
        // ── Account switch detected — clear all user-specific state ──────────
        try {
          localStorage.removeItem('savart_home_v1');          // home snapshot
          localStorage.removeItem('savart_root_folder_id');   // root folder override
          localStorage.removeItem('savart_root_folder_name');
        } catch (_) {}
        // Reset root folder to Drive root for the new user (no folder assumed)
        _rootFolderId   = 'root';
        _rootFolderName = 'Drive';
        const rootLbl = document.getElementById('root-folder-name');
        if (rootLbl) rootLbl.textContent = _rootFolderName;
        // Clear user-specific DB sections, then re-render home with fresh (empty)
        // state. RETORNAR la promesa: el boot de sync espera este clear.
        return Promise.all([
          DB.clearRecents(), DB.clearHistory(), DB.clearPinned(),
          DB.clearPlaylists(), DB.clearPlaycounts(),
        ]).catch(() => {}).then(() => { _loadHomeData(); });
      }
    }).catch(() => {});
    // Restore cached user info immediately (avoids flicker on re-load)
    _restoreUserInfo();
    // Restore EQ + tempo from DB before first render
    _restoreSettings();
    // Restore last queue so the user can resume where they left off (no auto-play)
    const _bootRestore = _restorePlayerState();

    // Populate collection cache early so context menus on home/player/browse
    // correctly show "Ir a la colección" without requiring a library visit first.
    _refreshCollectionCache().catch(() => {});

    // Fast path: read home snapshot from Drive (~1 API call, ~300 ms).
    // Fast path: read home snapshot first (serialized — init() only starts AFTER
    // readHome() finishes so clearRecents/clearHistory inside _applyRemote('home')
    // never races with init()'s push phase, which would push empty IDB state to Drive
    // and wipe other devices via the LWW propagation logic.
    const _bootBarFill = document.querySelector('.boot-toast-bar-fill');
    const _onBootProgress = (pct) => {
      if (_bootBarFill) _bootBarFill.style.width = pct + '%';
    };
    // Queue compartido: leer la cola del último dispositivo (solo al abrir)
    _accountCheckDone.then(() => _bootRestore).then(() => _bootSharedQueue());
    _accountCheckDone.then(() => Sync.readHome())
      // debounce (fix M10): colapsa con el render del boot si llegan casi juntos
      .then(data => { if (data) _loadHomeData({ debounce: true }); })
      .catch(() => {})
      .finally(() => {
        // Full sync in background — merges all types, pushes merged state back.
        // Runs only after readHome() completes (success or fail) to prevent the
        // race where readHome()'s clearRecents() fires during init()'s push phase.
        Sync.init({ onProgress: _onBootProgress }).then(() => {
          _restoreSettings();
          // debounce (fix M10): el boot podía encadenar 3-4 renders completos del
          // Home (cache → DB fresca → readHome → init). Los debounced colapsan.
          _loadHomeData({ debounce: true });
          const view = UI.getCurrentView();
          if (view === 'library') { _setLibTab(_currentLibTab || 'albums'); _libStale = false; } // [STALE-FIX]
          else { _libStale = true; } // [STALE-FIX] user not on Library — refresh on next visit
          // Start live 3-second polling (Last-Write-Wins)
          Sync.startLiveSync(_onSyncDataChanged);
        }).catch(() => {}).finally(() => {
          _hideBootToast();
          // Boot ID3 refresh — 5 s after sync completes (or fails).
          setTimeout(() => _bootId3Refresh().catch(() => {}), 5000);
        });
      });

    // Auto-open Deep Scan if launched from "Abrir en pestaña"
    if (location.hash === '#deep-scan' || location.hash === '#deep-scan-artists') {
      _openDeepScan();
    }
  }

  /**
   * Called by Sync whenever live polling detects remote changes.
   * Refreshes whichever parts of the UI are affected.
   * @param {string[]} types — e.g. ['recents', 'pinned', 'settings']
   */
  function _onSyncDataChanged(types) {
    console.log('[App] Live sync applied:', types);
    const view = UI.getCurrentView();

    const needsHome = types.some(t => ['recents', 'history', 'pinned', 'playcounts', 'favorites', 'playlists', 'home'].includes(t));
    // Debounce: live sync fires every 3 s — collapse rapid refreshes into one render.
    // Solo si el Home está visible (fix I2): onNavClick('home') ya refresca al
    // volver — re-renderizar una vista oculta era trabajo (y flicker) gratis.
    if (needsHome && view === 'home') _loadHomeData({ debounce: true });

    // When recents or a home snapshot arrive from another device, scan any items
    // that came without a cover (embedded ID3 art can't be synced — only the blob
    // URL or 'id3' sentinel, both session-only). 1 s delay lets _applyRemote DB
    // writes and _loadHomeData() finish before we check what needs scanning.
    if (types.some(t => t === 'recents' || t === 'home')) {
      setTimeout(() => _scanIncomingRecents().catch(() => {}), 1000);
    }

    // 'home' incluido (fix M3): el snapshot también trae playlists
    if (view === 'library' && types.some(t => ['playlists', 'favorites', 'home'].includes(t))) {
      _setLibTab(_currentLibTab || 'albums');
    }

    // Metadata sync (full or hot delta): re-render the active library tab so covers/names appear immediately
    if (types.includes('metadata') || types.includes('hot')) {
      if (view === 'library' && !_libInDetail) {
        if (_currentLibTab === 'albums')  _loadAlbums();
        if (_currentLibTab === 'artists') _loadArtists();
        _libStale = false; // [STALE-FIX]
      } else {
        _libStale = true; // [STALE-FIX] user not on Library — refresh on next visit
      }
      // Also refresh home cards (top-played, recents may show stale covers) —
      // solo si el Home está visible (fix I2); al volver se refresca igual.
      if (view === 'home') _loadHomeData({ debounce: true });
    }

    // 'home' incluido (fix M3): el snapshot home también trae history — sin esto
    // la vista Historial quedaba stale hasta navegar cuando el cambio llegaba solo
    // vía snapshot.
    if (view === 'history' && (types.includes('history') || types.includes('home'))) _loadHistory();

    // When history arrives from another device, scan items that came without a cover.
    // Runs regardless of which screen is active — same pattern as _scanIncomingRecents.
    if (types.includes('history')) {
      setTimeout(() => _scanIncomingHistory().catch(() => {}), 1000);
    }

    if (types.includes('settings')) _restoreSettings();

    // When favorites sync in, refresh the heart button for the currently playing track
    if (types.includes('favorites')) {
      const track = Player.getCurrentTrack();
      if (track?.id) {
        DB.getMeta(track.id).then(m => {
          if (Player.getCurrentTrack()?.id === track.id) {
            UI.setHeartActive(!!m?.starred);
          }
        }).catch(() => {});
      }
    }
  }

  function _restoreUserInfo() {
    try {
      const email  = localStorage.getItem('savart_user_email');
      if (!email) return;
      const emailEl = document.getElementById('account-email');
      if (emailEl) emailEl.textContent = email;
    } catch (_) {}
  }

  /**
   * Restore EQ and tempo from DB.
   *
   * EQ state (gains, enabled, preset, tempo) comes from 'settings_local' —
   * it is device-specific and never overwritten by sync.
   * Custom presets come from 'settings' — shared and synced across devices.
   * On first run after migration the old 'settings' object may still contain
   * EQ state fields; those are read as a one-time fallback and then ignored.
   *
   * Called on boot and again after Sync.init() in case remote had newer presets.
   */
  async function _restoreSettings() {
    try {
      // Device-local EQ state
      const loc = (await DB.getState('settings_local')) || {};
      // Shared synced settings (custom presets only going forward)
      const shared = (await DB.getState('settings')) || {};

      // Migration: if settings_local is empty, fall back to old 'settings' fields
      const eqGains          = loc.eqGains   ?? shared.eqGains;
      const eqEnabled        = loc.eqEnabled ?? shared.eqEnabled;
      const eqPreset         = loc.eqPreset  ?? shared.eqPreset;
      const tempo            = loc.tempo     ?? shared.tempo;
      const normalizerEnabled = loc.normalizerEnabled ?? false;
      const liveGainEnabled   = loc.liveGainEnabled   ?? false;

      // ── Restore tempo ──────────────────────────────────────
      if (typeof tempo === 'number') {
        Player.setTempo(tempo);
        const sliderVal = Math.round(tempo * 100);
        const display   = tempo.toFixed(2) + '×';
        const oSlider   = document.getElementById('overlay-tempo-slider');
        const oVal      = document.getElementById('overlay-tempo-val');
        if (oSlider) oSlider.value        = sliderVal;
        if (oVal)    oVal.textContent     = display;
        _updateSpeedBadge(tempo);
      }

      // ── Restore EQ enabled state ───────────────────────────
      const eqToggle = document.getElementById('eq-toggle');
      if (eqToggle) {
        const isOn = eqEnabled !== false; // default on
        eqToggle.classList.toggle('on', isOn);
        document.getElementById('eq-sliders')?.classList.toggle('eq-off', !isOn);
        document.getElementById('screen-eq')?.classList.toggle('eq-controls-off', !isOn);
      }

      // ── Restore normalizer state ───────────────────────────
      {
        const normToggle = document.getElementById('eq-norm-toggle');
        if (normToggle) normToggle.classList.toggle('on', !!normalizerEnabled);
        Player.setNormalizerEnabled?.(!!normalizerEnabled);
      }

      // ── Restore live gain state ────────────────────────────
      {
        const lgToggle = document.getElementById('eq-live-gain-toggle');
        if (lgToggle) lgToggle.classList.toggle('on', !!liveGainEnabled);
        Player.setLiveGainEnabled?.(!!liveGainEnabled);
      }

      // ── Restore EQ gains ───────────────────────────────────
      if (Array.isArray(eqGains) && eqGains.length === CONFIG.EQ_BANDS.length) {
        _currentPreset = eqPreset || null;

        // Always update slider DOM with the real (saved) gain values
        eqGains.forEach((g, i) => {
          const slider = document.getElementById(`eq-slider-${i}`);
          const valEl  = document.getElementById(`eq-val-${i}`);
          if (slider) slider.value      = g;
          if (valEl)  valEl.textContent = g > 0 ? `+${g}` : `${g}`;
        });
        document.querySelectorAll('.eq-preset-chip').forEach(c => {
          c.classList.toggle('active', c.dataset.preset === _currentPreset);
        });
        _updateEQPresetLabel();

        if (eqEnabled !== false) {
          // EQ is on — apply gains to audio nodes immediately
          Player.setEQGains(eqGains);
        } else {
          // EQ is off — store real gains so toggle-on works correctly,
          // apply zeros to audio nodes (bypass)
          _eqBypassedGains = eqGains;
          Player.setEQGains(new Array(CONFIG.EQ_BANDS.length).fill(0));
        }

      }

      // ── Restore custom presets (shared / synced) ───────────
      const presets = shared.eqCustomPresets ?? loc.eqCustomPresets; // migration fallback
      if (Array.isArray(shared.eqPresetTombstones)) _presetTombs = shared.eqPresetTombstones;
      // v3.5.686: una lista vacía también es válida cuando hay borrados registrados (si no,
      // borrar el último preset en otro dispositivo nunca llegaba y este lo resucitaba).
      if (Array.isArray(presets) && (presets.length > 0 || _presetTombs.length > 0)) {
        _customPresets = presets;
        try { localStorage.setItem('savart_eq_presets', JSON.stringify(_customPresets)); } catch (_) {}
        _renderCustomPresets();
      }

      _updateSpeedBadge(Player.getTempo()); // init badge even if tempo wasn't saved

      // ── Restore root folder (synced setting) ──────────────
      // Apply only if the shared DB has a value AND it differs from what's active.
      // On boot this is already handled above; this branch runs on live sync updates.
      if (shared.rootFolderId && shared.rootFolderId !== _rootFolderId) {
        const newId   = shared.rootFolderId;
        const newName = shared.rootFolderName || 'Drive';
        _rootFolderId   = newId;
        _rootFolderName = newName;
        try { localStorage.setItem('savart_root_folder_id',   newId);   } catch (_) {}
        try { localStorage.setItem('savart_root_folder_name', newName); } catch (_) {}
        const lbl = document.getElementById('root-folder-name');
        if (lbl) lbl.textContent = newName;
        console.log('[App] Root folder updated via sync:', newName, newId);
      }

      console.log('[App] Settings restored from DB');
    } catch (err) {
      console.warn('[App] Could not restore settings:', err);
    }
  }

  /**
   * Persist current EQ + tempo to DB and schedule a sync push.
   *
   * EQ state (gains, enabled, active preset, tempo) is device-local:
   *   → saved to 'settings_local' in IndexedDB, never pushed to Drive.
   * Custom presets are shared across devices:
   *   → saved to 'settings' in IndexedDB and pushed to Drive via Sync.
   */
  function _saveSettings() {
    const eqOn     = document.getElementById('eq-toggle')?.classList.contains('on') ?? true;
    const tempoRaw = parseFloat(document.getElementById('overlay-tempo-slider')?.value ?? 100);
    const tempo    = tempoRaw / 100;

    // When EQ is OFF, Player.getEQGains() returns zeros (bypass state).
    // Read the real gains directly from slider DOM so they survive a reload.
    // When EQ is ON, Player.getEQGains() is authoritative (reflects live audio nodes).
    let gains;
    if (eqOn) {
      gains = Player.getEQGains();
    } else {
      // Slider DOM always holds the real (non-bypassed) values
      gains = CONFIG.EQ_BANDS.map((_, i) => {
        const s = document.getElementById(`eq-slider-${i}`);
        return s ? parseFloat(s.value) : 0;
      });
    }

    // Device-local EQ state — never synced
    DB.setState('settings_local', {
      eqGains:          gains,
      eqEnabled:        eqOn,
      eqPreset:         _currentPreset || null,
      tempo,
      normalizerEnabled: Player.getNormalizerEnabled?.() ?? false,
      liveGainEnabled:   Player.getLiveGainEnabled?.()   ?? false,
    }).catch(() => {});

    // Shared custom presets — synced across devices.
    // v3.5.686: se parte del estado compartido existente (antes se reemplazaba entero y se
    // perdían rootFolderId/rootFolderName) y NO se toca savedAt (es el reloj de la carpeta
    // raíz). Solo se escribe/sube si los presets o los borrados cambiaron de verdad.
    DB.getState('settings').then(prev => {
      const cur = prev || {};
      // Se mezcla con lo que ya hay en el estado (p. ej. presets que la sync acaba de traer y
      // que esta pantalla todavía no restauró) en vez de pisarlo con la lista en memoria.
      const m = Sync.mergeEqPresets(_customPresets, _presetTombs, cur.eqCustomPresets, cur.eqPresetTombstones);
      const memChanged = JSON.stringify([m.presets, m.tombs]) !== JSON.stringify([_customPresets, _presetTombs]);
      if (memChanged) {
        _customPresets = m.presets;
        _presetTombs   = m.tombs;
        try { localStorage.setItem('savart_eq_presets', JSON.stringify(_customPresets)); } catch (_) {}
        _renderCustomPresets();
      }
      const same = JSON.stringify([cur.eqCustomPresets || [], cur.eqPresetTombstones || []]) ===
                   JSON.stringify([m.presets, m.tombs]);
      if (same) return;
      return DB.setState('settings', {
        ...cur,
        eqCustomPresets:    m.presets,
        eqPresetTombstones: m.tombs,
        savedAt:            cur.savedAt || Date.now(),
      }).then(() => Sync.push('settings'));
    }).catch(() => {});
  }

  /* ── Player state persistence ───────────────────────────── */

  /**
   * Save the current queue + position to IndexedDB (device-local).
   * Called on every track change and queue structural change so the
   * user can resume from the same spot after closing and re-opening.
   */
  // v3.5.714 — Queue compartido entre dispositivos. savedAt solo avanza con
  // actividad real (después del chequeo de arranque): restaurar la cola al abrir
  // NO cuenta como "más nuevo", si no el dispositivo que abre pisaría al otro.
  let _playerStateSavedAt = 0;
  let _queueSyncArmed     = false;
  function _queueDeviceId() {
    try {
      let id = localStorage.getItem('savart_device_id');
      if (!id) { id = Math.random().toString(36).slice(2) + Date.now().toString(36); localStorage.setItem('savart_device_id', id); }
      return id;
    } catch (_) { return 'unknown'; }
  }
  function _savePlayerState() {
    const { queue, index } = Player.getQueue();
    if (!queue.length) return;
    // No persistir object URLs (fix A3): mueren al recargar y el mini/expanded
    // player mostraba placeholder en la cola restaurada (onerror ocultaba el img).
    const cleanQueue = queue.map(q =>
      q?.thumbnailUrl?.startsWith('blob:') ? { ...q, thumbnailUrl: null } : q);
    if (_queueSyncArmed) _playerStateSavedAt = Date.now();
    DB.setState('player_state', { queue: cleanQueue, queueIndex: index, savedAt: _playerStateSavedAt }).catch(() => {});
    if (_queueSyncArmed && typeof Sync !== 'undefined' && Sync.pushQueue) {
      // v3.5.735: ventana de 300 canciones (30 antes + la actual y las siguientes) y cada
      // canción aligerada (_queueItemForSync) — antes podía subir ~0.5 MB en cada cambio.
      const from = Math.max(0, index - 30), to = Math.min(cleanQueue.length, from + 300);
      Sync.pushQueue({ queue: cleanQueue.slice(from, to).map(_queueItemForSync), queueIndex: index - from,
                       savedAt: _playerStateSavedAt, deviceId: _queueDeviceId() });
    }
  }
  // Copia liviana de una canción para la cola compartida: solo valores simples; fuera los
  // campos pesados de Drive (thumbnailLink caduca igual, metadatos de video, appProperties),
  // blobs, data: URLs largas y objetos anidados. Lo que falte se completa desde la DB local.
  const _QSYNC_DROP = new Set(['thumbnailLink', 'videoMediaMetadata', 'appProperties', 'coverBlob', 'lyrics', 'lyricsLrc']);
  function _queueItemForSync(q) {
    const o = {};
    for (const [k, v] of Object.entries(q || {})) {
      if (_QSYNC_DROP.has(k) || v == null) continue;
      if (typeof v === 'string') {
        if (v.startsWith('blob:') || (v.startsWith('data:') && v.length > 200) || v.length > 1500) continue;
        o[k] = v;
      } else if (typeof v === 'number' || typeof v === 'boolean') {
        o[k] = v;
      } else if (Array.isArray(v) && v.length <= 20 && v.every(x => typeof x === 'string' && x.length < 400)) {
        o[k] = v; // parents, urls de emisoras…
      }
    }
    return o;
  }

  /**
   * Al abrir la app: si otro dispositivo dejó una cola más reciente que la local
   * y aquí no está sonando nada, se carga esa cola en la misma posición (pausada,
   * desde el inicio de la canción). Después de esto ya no se aplica más en vivo.
   */
  async function _bootSharedQueue() {
    try {
      const remote = await Sync.readQueue();
      if (!remote?.queue?.length) return;
      if (remote.deviceId === _queueDeviceId()) return;
      const local = await DB.getState('player_state').catch(() => null);
      if ((Number(remote.savedAt) || 0) <= (Number(local?.savedAt) || 0)) return;
      if (Player.isPlaying()) return;                           // ya está sonando algo aquí
      const cur = Player.getCurrentTrack();
      const localCur = local?.queue?.[local.queueIndex || 0];
      if (cur && localCur && cur.id !== localCur.id) return;   // el usuario ya cambió de canción
      if (cur && !localCur) return;
      const idx = Math.max(0, Math.min(Number(remote.queueIndex) || 0, remote.queue.length - 1));
      _playerStateSavedAt = Number(remote.savedAt) || 0;
      await DB.setState('player_state', { queue: remote.queue, queueIndex: idx, savedAt: _playerStateSavedAt });
      await _restorePlayerState();
      UI.showToast(UI.t('toast_queue_synced'));
    } catch (err) {
      console.warn('[Queue] sync al abrir falló:', err?.message || err);
    } finally {
      _queueSyncArmed = true;
    }
  }

  /**
   * Restore the last saved queue on boot without auto-playing.
   * Shows the track in the mini-player so the user can tap play to resume.
   */
  async function _restorePlayerState() {
    try {
      const state = await DB.getState('player_state');
      if (!state?.queue?.length) {
        // No saved queue — on mobile, fall back to last history item so the
        // mini-player shows the last played track (paused) on login.
        const isMobile = !window.matchMedia('(min-width: 768px)').matches;
        if (isMobile) {
          const history = await DB.getHistory(1).catch(() => []);
          if (history.length) {
            const track = history[0];
            Player.loadState([track], 0);
            const enriched = _enrichTrack(track);
            UI.updateMiniPlayer(enriched, false);
            UI.updateExpandedPlayer(enriched, false);
            // Patch with DB meta for correct artwork / display name
            DB.getMeta(track.id).catch(() => null).then(dbMeta => {
              if (!dbMeta) return;
              if (Player.getCurrentTrack()?.id !== track.id) return;
              if (dbMeta.displayName) track.displayName = dbMeta.displayName;
              if (dbMeta.artist)      track.artist      = dbMeta.artist;
              let coverUrl = null;
              const _storedUrl = dbMeta.thumbnailUrl || dbMeta.coverUrl || null;
              if (_storedUrl && _storedUrl !== 'id3' && !_storedUrl.startsWith('blob:')) {
                coverUrl = _storedUrl;
                if (typeof Meta !== 'undefined') Meta.patchCached(track.id, { coverUrl });
              }
              if (!coverUrl && dbMeta.coverBlob && typeof Meta !== 'undefined') {
                coverUrl = Meta.injectCover(track.id, dbMeta.coverBlob);
              }
              UI.updateMiniPlayer(_enrichTrack(track), false);
            });
          }
        }
        return;
      }

      const { queue, queueIndex = 0 } = state;
      _playerStateSavedAt = Number(state.savedAt) || _playerStateSavedAt;
      Player.loadState(queue, queueIndex);

      // Show the track in the mini-player (no auto-play)
      const track = queue[queueIndex];
      if (track) {
        const enriched = _enrichTrack(track);
        UI.updateMiniPlayer(enriched, false);
        UI.updateExpandedPlayer(enriched, false);
        UI.setActiveSongRow(track.id);
        document.title = `${enriched.displayName} — Savart`;

        // Patch with DB meta for correct display name / artist / cover art.
        // Cover resolution mirrors _onTrackChange: inject coverBlob from DB so
        // the mini-player and expanded player show the correct artwork immediately
        // on login, without waiting for the track to start playing.
        DB.getMeta(track.id).catch(() => null).then(dbMeta => {
          if (!dbMeta) return;
          const stillSame = Player.getCurrentTrack()?.id === track.id;
          if (!stillSame) return; // user already started playing something else

          // Text fields
          if (dbMeta.displayName) track.displayName = dbMeta.displayName;
          if (dbMeta.artist)      track.artist      = dbMeta.artist;
          if (dbMeta.album)       track.albumName   = dbMeta.album;
          if (dbMeta.year)        track.year        = dbMeta.year;

          // Cover art — canon (fix M5): manual > coverBlob > URL estable.
          // Antes la externa ganaba al ID3 y encima se metía a la caché de
          // sesión (patchCached) — envenenaba injectCover desde el boot y el
          // player mostraba una portada distinta a la del Home.
          const coverUrl = _resolveCoverPriority(track.id, dbMeta)?.url || null;

          const reEnriched = _enrichTrack(track);
          UI.updateMiniPlayer(reEnriched, false);
          UI.updateExpandedPlayer(reEnriched, false);
        });
      }

      console.log('[App] Player state restored:', queue.length, 'tracks, index', queueIndex);
    } catch (err) {
      console.warn('[App] Could not restore player state:', err);
    }
  }

  /* ── UI zoom (text size) ────────────────────────────────── */
  const _UI_ZOOMS = { s: 0.88, m: 1.0, l: 1.1, xl: 1.2 };

  function _applyUiZoom(size) {
    const zoom = _UI_ZOOMS[size] || 1.0;
    document.documentElement.style.zoom = zoom;
    document.querySelectorAll('.text-size-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.size === size);
    });
    localStorage.setItem('savart_uizoom', size);
  }

  /* ── Themes (v3.5.552) ──────────────────────────────────────
     6 paletas definidas en styles.css (html[data-theme=…]). 'blue' = default
     (:root, sin atributo). El inline script de index.html aplica el tema
     guardado ANTES del primer paint; aquí vive el picker de Settings.
     'savart:theme-changed' avisa a bg.js para re-leer --dot-color. */
  const _THEMES = [
    { id: 'blue',    nameKey: 'theme_blue',    accent: '#4A88F5' },
    { id: 'purple',  nameKey: 'theme_purple',  accent: '#9B6DF6' },
    { id: 'green',   nameKey: 'theme_green',   accent: '#34D399' },
    { id: 'amber',   nameKey: 'theme_amber',   accent: '#F5A623' },
    { id: 'crimson', nameKey: 'theme_crimson', accent: '#F25C6E' },
    { id: 'cyan',    nameKey: 'theme_cyan',    accent: '#38C4E0' },
  ];

  function _getTheme() {
    try { return localStorage.getItem('savart_theme') || 'blue'; } catch (_) { return 'blue'; }
  }

  function _applyTheme(id) {
    if (!id || id === 'blue') delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = id;
    try { localStorage.setItem('savart_theme', id); } catch (_) {}
    document.dispatchEvent(new CustomEvent('savart:theme-changed'));
    _updateThemePickerUI(id);
  }

  function _updateThemePickerUI(id) {
    const t  = _THEMES.find(x => x.id === id) || _THEMES[0];
    const sw = document.getElementById('theme-picker-swatch');
    const nm = document.getElementById('theme-picker-name');
    if (sw) sw.style.background = t.accent;
    if (nm) nm.textContent = UI.t(t.nameKey) || t.id;
  }

  /* ── Tema Aura (v3.5.744) ──────────────────────────────────
     Dos temas: Classic (el de siempre, con color de acento) y Aura (vidrio sobre
     una foto de fondo de la carpeta backgrounds/; el acento sale de la foto).
     data-skin="aura" en <html>; las variables --au-* van inline en <html> y se
     guardan en localStorage (savart_aura_vars) para que el script de index.html
     las aplique antes del primer paint. Paleta precalculada por fondo. */
  const _AURA_BGS = [
    { id: 'duna', es: 'Duna dorada', en: 'Golden dune', pos: 'center 30%', acc: '225,159,112', tint: '70,48,32', deep: '37,27,19', ov: 0.12 },
    { id: 'sahara', es: 'Sahara', en: 'Sahara', pos: 'center 70%', acc: '245,155,91', tint: '45,44,58', deep: '25,25,31', ov: 0.12 },
    { id: 'ocre', es: 'Dunas ocre', en: 'Ochre dunes', pos: 'center 55%', acc: '224,178,112', tint: '65,51,37', deep: '35,28,21', ov: 0.19 },
    { id: 'crepusculo', es: 'Crepúsculo', en: 'Twilight', pos: 'center 60%', acc: '95,156,241', tint: '43,47,59', deep: '24,26,32', ov: 0.12 },
    { id: 'helechos', es: 'Helechos', en: 'Ferns', pos: 'center', acc: '115,222,159', tint: '47,57,45', deep: '26,31,25', ov: 0.12 },
    { id: 'follaje', es: 'Follaje', en: 'Foliage', pos: 'center', acc: '90,246,207', tint: '25,77,58', deep: '15,41,31', ov: 0.12 },
    { id: 'hojas', es: 'Hojas', en: 'Leaves', pos: 'center', acc: '177,222,115', tint: '51,55,47', deep: '28,30,26', ov: 0.12 },
    { id: 'planta', es: 'Planta', en: 'Plant', pos: 'center', acc: '177,222,115', tint: '54,55,47', deep: '29,30,26', ov: 0.12 },
    { id: 'musgo', es: 'Musgo', en: 'Moss', pos: 'center', acc: '159,222,115', tint: '46,56,47', deep: '26,30,26', ov: 0.12 },
    { id: 'arena', es: 'Arena', en: 'Sand', pos: 'center', acc: '205,210,222', tint: '43,46,59', deep: '24,26,32', ov: 0.12 },
    { id: 'agua', es: 'Agua oscura', en: 'Dark water', pos: 'center', acc: '205,210,220', tint: '54,51,48', deep: '30,28,26', ov: 0.12 },
    { id: 'remolinos', es: 'Remolinos', en: 'Ripples', pos: 'center', acc: '210,215,225', tint: '51,51,51', deep: '28,28,28', ov: 0.12 },
    { id: 'humo-azul', es: 'Humo azul', en: 'Blue smoke', pos: 'center', acc: '101,180,236', tint: '32,53,70', deep: '19,29,37', ov: 0.12 },
    { id: 'humo', es: 'Humo blanco', en: 'White smoke', pos: 'center', acc: '220,220,228', tint: '53,50,49', deep: '29,28,27', ov: 0.12 },
    { id: 'via-lactea', es: 'Vía láctea', en: 'Milky Way', pos: 'center 40%', acc: '91,181,246', tint: '25,55,77', deep: '15,30,41', ov: 0.12 },
    { id: 'luna', es: 'Luna', en: 'Moon', pos: 'center 40%', acc: '236,200,120', tint: '47,54,55', deep: '26,29,30', ov: 0.12 },
    { id: 'estrellas', es: 'Estrellas', en: 'Stars', pos: 'center', acc: '107,158,230', tint: '30,48,72', deep: '18,27,38', ov: 0.12 },
    { id: 'lago', es: 'Lago', en: 'Lake', pos: 'center 55%', acc: '115,159,222', tint: '41,49,61', deep: '23,27,33', ov: 0.12 },
    { id: 'seaclouds', es: 'Mar de nubes', en: 'Sea of clouds', pos: 'center 62%', acc: '91,181,246', tint: '35,55,67', deep: '20,30,36', ov: 0.36 },
    { id: 'dawn', es: 'Amanecer', en: 'Dawn', pos: 'center 65%', acc: '230,117,106', tint: '55,47,49', deep: '30,26,27', ov: 0.3 },
    { id: 'peaks', es: 'Cumbres', en: 'Peaks', pos: 'center 70%', acc: '115,141,222', tint: '50,50,52', deep: '28,28,28', ov: 0.15 },
    { id: 'atardecer', es: 'Atardecer', en: 'Sunset', pos: 'center 70%', acc: '246,155,90', tint: '61,41,47', deep: '33,23,26', ov: 0.23 },
    { id: 'aurora', es: 'Aurora', en: 'Aurora', pos: 'center 40%', acc: '90,181,246', tint: '25,55,77', deep: '15,30,41', ov: 0.12 },
  ];
  function _getSkin() {
    try { return localStorage.getItem('savart_skin') === 'aura' ? 'aura' : 'classic'; } catch (_) { return 'classic'; }
  }
  function _getAuraBg() {
    let id = _AURA_BGS[0].id;
    try { id = localStorage.getItem('savart_aura_bg') || id; } catch (_) {}
    return _AURA_BGS.find(b => b.id === id) || _AURA_BGS[0];
  }
  const _AURA_PROPS = ['--au-img', '--au-pos', '--au-acc', '--au-tint', '--au-deep', '--au-ov', '--au-on', '--au-ga', '--au-gb', '--au-ga2', '--au-gb2', '--accent', '--accent-soft'];
  // Texto sobre el acento: oscuro si el acento es claro (lima, arena…), blanco si es oscuro
  function _auraOn(acc) {
    const [r, g, b] = acc.split(',').map(Number);
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255 > 0.5 ? '#10140c' : '#ffffff';
  }
  // Intensidad del vidrio (v3.5.747) — a: opacidad, b: desenfoque (px). El nivel "arriba"
  // (menú, encabezados, reproductor) usa el siguiente de la lista.
  const _AURA_GLASS = [
    { id: 'clear',  es: 'Claro',  en: 'Clear',  a: 0.03, b: 8  },
    { id: 'light',  es: 'Ligero', en: 'Light',  a: 0.09, b: 16 },
    { id: 'medium', es: 'Medio',  en: 'Medium', a: 0.16, b: 26 },
    { id: 'thick',  es: 'Espeso', en: 'Thick',  a: 0.25, b: 36 },
    { id: 'dense',  es: 'Denso',  en: 'Dense',  a: 0.34, b: 46 },
  ];
  function _getAuraGlass() {
    let id = 'medium';
    try { id = localStorage.getItem('savart_aura_glass') || 'medium'; } catch (_) {}
    const i = _AURA_GLASS.findIndex(g => g.id === id);
    return i < 0 ? 2 : i;
  }
  function _auraVars(b) {
    const gi = _getAuraGlass(), g = _AURA_GLASS[gi];
    const up = _AURA_GLASS[gi + 1] || { a: g.a + 0.08, b: g.b + 10 };
    return {
      '--au-ga': String(g.a), '--au-gb': g.b + 'px', '--au-ga2': String(up.a), '--au-gb2': up.b + 'px',
      '--au-img': `url("backgrounds/${b.id}.webp")`, '--au-pos': b.pos,
      '--au-acc': b.acc, '--au-tint': b.tint, '--au-deep': b.deep, '--au-ov': String(b.ov),
      '--accent': `rgb(${b.acc})`, '--accent-soft': `rgba(${b.acc},0.22)`,
      '--au-on': _auraOn(b.acc),
    };
  }
  function _applySkin(skin, bgId) {
    const r = document.documentElement;
    const aura = skin === 'aura';
    if (aura) {
      if (bgId) { try { localStorage.setItem('savart_aura_bg', bgId); } catch (_) {} }
      const vars = _auraVars(_getAuraBg());
      Object.entries(vars).forEach(([k, v]) => r.style.setProperty(k, v));
      r.dataset.skin = 'aura';
      try { localStorage.setItem('savart_aura_vars', JSON.stringify(vars)); } catch (_) {}
    } else {
      delete r.dataset.skin;
      _AURA_PROPS.forEach(p => r.style.removeProperty(p));
    }
    try { localStorage.setItem('savart_skin', aura ? 'aura' : 'classic'); } catch (_) {}
    _updateSkinUI();
    document.dispatchEvent(new CustomEvent('savart:theme-changed'));
  }
  function _updateSkinUI() {
    const aura = _getSkin() === 'aura';
    document.querySelectorAll('.skin-btn').forEach(b => b.classList.toggle('active', b.dataset.skin === (aura ? 'aura' : 'classic')));
    const rowAcc = document.getElementById('row-accent');
    const rowBg  = document.getElementById('row-aura-bg');
    if (rowAcc) rowAcc.style.display = aura ? 'none' : '';
    if (rowBg)  rowBg.style.display  = aura ? '' : 'none';
    const rowGl  = document.getElementById('row-aura-glass');
    if (rowGl)  rowGl.style.display  = aura ? '' : 'none';
    const gi = _getAuraGlass(), en = UI.getLanguage?.() === 'en';
    document.querySelectorAll('.glass-btn').forEach(btn => {
      const g = _AURA_GLASS.find(x => x.id === btn.dataset.glass);
      if (g) btn.textContent = en ? g.en : g.es;
      btn.classList.toggle('active', btn.dataset.glass === _AURA_GLASS[gi].id);
    });
    const b  = _getAuraBg();
    const th = document.getElementById('aura-bg-thumb');
    const nm = document.getElementById('aura-bg-name');
    if (th) { th.style.backgroundImage = `url("backgrounds/${b.id}-thumb.webp")`; th.style.backgroundPosition = b.pos; }
    if (nm) nm.textContent = UI.getLanguage?.() === 'en' ? b.en : b.es;
  }
  function _initSkinPicker() {
    document.querySelectorAll('.skin-btn').forEach(btn =>
      btn.addEventListener('click', (e) => { e.stopPropagation(); _applySkin(btn.dataset.skin); }));
    document.querySelectorAll('.glass-btn').forEach(btn =>
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        try { localStorage.setItem('savart_aura_glass', btn.dataset.glass); } catch (_) {}
        _applySkin('aura');
      }));
    const btn  = document.getElementById('aura-bg-btn');
    const list = document.getElementById('aura-bg-list');
    if (btn && list) {
      const rebuild = () => {
        const cur = _getAuraBg().id;
        const en  = UI.getLanguage?.() === 'en';
        list.innerHTML = '';
        _AURA_BGS.forEach(b => {
          const it = document.createElement('button');
          it.type = 'button';
          it.className = 'aura-bg-item' + (b.id === cur ? ' active' : '');
          it.innerHTML = `<span class="aura-bg-img" style="background-image:url('backgrounds/${b.id}-thumb.webp');background-position:${b.pos}"></span><span class="aura-bg-lbl"></span>`;
          it.querySelector('.aura-bg-lbl').textContent = en ? b.en : b.es;
          it.addEventListener('click', (ev) => { ev.stopPropagation(); _applySkin('aura', b.id); list.style.display = 'none'; });
          list.appendChild(it);
        });
      };
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if (list.style.display !== 'none') { list.style.display = 'none'; return; }
        rebuild();
        list.style.visibility = 'hidden';
        list.style.display = '';
        const r  = btn.getBoundingClientRect();
        const lw = list.offsetWidth  || 300;
        const lh = list.offsetHeight || 300;
        let x = Math.min(r.right - lw, window.innerWidth - lw - 8);
        x = Math.max(8, x);
        let y = r.bottom + 4;
        if (y + lh > window.innerHeight - 8) y = Math.max(8, r.top - lh - 4);
        list.style.left = `${x}px`;
        list.style.top  = `${y}px`;
        list.style.visibility = '';
      });
      list.addEventListener('click', (e) => e.stopPropagation());
      document.addEventListener('click', () => { list.style.display = 'none'; });
      list.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
      list.addEventListener('touchmove', (e) => e.stopPropagation(), { passive: true });
      document.addEventListener('wheel',     () => { list.style.display = 'none'; }, { passive: true });
      document.addEventListener('touchmove', () => { list.style.display = 'none'; }, { passive: true });
    }
    document.querySelectorAll('.lang-btn').forEach(b =>
      b.addEventListener('click', () => setTimeout(_updateSkinUI, 60)));
    // Re-aplicar (por si la paleta de un fondo cambió entre versiones)
    if (_getSkin() === 'aura') _applySkin('aura'); else _updateSkinUI();
  }

  /* ── AI Search ─────────────────────────────────────────── */

  /* ── Bot IA: personaje "bolita" (v3.5.707) ────────────────────────────────
     Reemplaza la carita anterior. SVG: cuerpo (elipse, color de acento) + ojos como un solo path
     dibujado con puntos (morphing continuo entre gestos), recortados al cuerpo. Gestos medidos del
     video de referencia (parpadear, mirar, encoger, feliz, girar, mirar abajo/arriba, sorpresa, enojo,
     tristeza). Reposo con micro-movimientos y gestos AL AZAR cada pocos segundos.
     API: _aiBotForce(mood, ms) (lo usa la lógica de búsqueda), y para escribir: gaze('down'|'up'). */
  function _createAiBotChar(svg, opts = {}) {
    // opts.always: anima aunque el bot esté oculto/desactivado (vista previa de Ajustes) · opts.fast: gestos más seguidos
    const elBody = svg.querySelector('[data-bot="body"]');
    const elClip = svg.querySelector('[data-bot="clip"]');
    const elEyes = svg.querySelector('[data-bot="eyes"]');
    if (!elBody || !elClip || !elEyes) return null;
    const VB = 1528.33, CX = VB / 2, CY = VB / 2, R0 = 540;
    const N = 22;
    let shape = _botShapeById(opts.shape || _botShapePref()), lastShape = null;
    const PILL = (x, y, r = 0, w = 0.24, h = 0.55) => [x, y, w, h, r, 0, 0, 0];
    const EYE = (x, y, w, h, r, ell, cut) => [x, y, w, h, r, 0, ell, cut];
    const DOT = (x, y, w, h, r = 0) => [x, y, w, h, r, 0, 1, 0];
    const ARCH = (x, y, r = 0, w = 0.37, h = 0.29) => {
      const kx = w / 0.37, ky = h / 0.29;
      return [x, y, 0.484 * kx, 0.17 * ky, r, 10 / kx, 0, 0];
    };
    const BODY = (o = {}) => [o.bx || 0, o.by || 0, o.s ?? 1, o.sx ?? 1, o.sy ?? 1];

    const GESTURES = {
      glance: [
        [0.14, { L: DOT(-0.24, -0.05, 0.27, 0.27), R: DOT(0.30, -0.05, 0.27, 0.30) }],
        [0.85, { L: DOT(-0.22, -0.05, 0.27, 0.27), R: DOT(0.32, -0.05, 0.27, 0.30) }],
        [1.05, { L: PILL(-0.18, 0), R: PILL(0.40, 0) }],
      ],
      lookShrink: [
        [0.12,  { L: PILL(-0.16, -0.02, -8, 0.24, 0.50), R: PILL(0.44, -0.02, -8, 0.24, 0.50) }],
        [0.25,  { L: PILL(-0.18, -0.08, 0, 0.28, 0.36), R: PILL(0.46, -0.08, 0, 0.34, 0.44) }],
        [0.40,  { L: DOT(-0.20, -0.11, 0.30, 0.30), R: DOT(0.48, -0.11, 0.38, 0.46) }],
        [1.10,  { L: DOT(-0.23, -0.12, 0.30, 0.30), R: DOT(0.45, -0.12, 0.38, 0.46) }],
        [1.27,  { body: BODY({ s: 0.86 }), L: DOT(-0.26, -0.24, 0.34, 0.30, -30), R: DOT(0.30, 0.02, 0.30, 0.30) }],
        [1.50,  { body: BODY({ s: 0.73 }), L: DOT(-0.30, -0.31, 0.37, 0.30, -30), R: DOT(0.26, 0.06, 0.30, 0.30) }],
        [2.25,  { body: BODY({ s: 0.74 }), L: DOT(-0.30, -0.30, 0.37, 0.30, -30), R: DOT(0.27, 0.07, 0.30, 0.30) }],
        [2.40,  { body: BODY({ s: 0.84 }), L: DOT(-0.18, -0.09, 0.29, 0.31, -12), R: DOT(0.33, -0.02, 0.30, 0.36) }],
        [2.55,  { body: BODY({ s: 0.90 }), L: DOT(-0.02, -0.13, 0.24, 0.24), R: DOT(0.46, -0.22, 0.33, 0.45, -26) }],
        [2.80,  { body: BODY({ s: 0.93 }), L: DOT(0.00, -0.17, 0.24, 0.24), R: DOT(0.53, -0.36, 0.32, 0.52, -35) }],
        [3.25,  { body: BODY({ s: 0.98 }), L: DOT(0.02, -0.20, 0.24, 0.24), R: DOT(0.58, -0.42, 0.33, 0.55, -38) }],
        [3.50,  { body: BODY({ s: 1.02 }), L: DOT(0.04, -0.21, 0.24, 0.24), R: DOT(0.62, -0.44, 0.33, 0.55, -38) }],
        [3.72,  { body: BODY({ s: 1.02 }), L: DOT(0.12, -0.20, 0.22, 0.26), R: DOT(0.68, -0.38, 0.26, 0.52, -32) }],
        [3.90,  { body: BODY({ s: 1.00 }), L: PILL(-0.08, 0.00, -14), R: PILL(0.45, 0.02, -14) }],
        [4.45,  { L: PILL(-0.15, 0, -6), R: PILL(0.42, 0, -4) }],
      ],
      surprised: [
        [0.08,  { body: BODY({ sx: 1.03, sy: 0.97, by: 0.02 }), L: PILL(-0.17, 0.02, 0, 0.24, 0.44), R: PILL(0.41, 0.02, 0, 0.24, 0.44) }],
        [0.18,  { body: BODY({ sx: 0.93, sy: 1.09, by: -0.08 }), L: DOT(-0.22, -0.12, 0.40, 0.44), R: DOT(0.42, -0.12, 0.40, 0.44) }],
        [0.32,  { body: BODY({ sx: 1.03, sy: 0.98, by: 0.01 }), L: DOT(-0.23, -0.13, 0.45, 0.47), R: DOT(0.43, -0.13, 0.45, 0.47) }],
        [0.46,  { body: BODY(), L: DOT(-0.23, -0.12, 0.42, 0.45), R: DOT(0.43, -0.12, 0.42, 0.45) }],
        [0.95,  { L: DOT(-0.21, -0.12, 0.42, 0.45), R: DOT(0.45, -0.12, 0.42, 0.45) }],
        [1.30,  { L: DOT(-0.23, -0.11, 0.41, 0.44), R: DOT(0.43, -0.11, 0.41, 0.44) }],
        [1.50,  { L: DOT(-0.20, -0.07, 0.33, 0.36), R: DOT(0.42, -0.07, 0.33, 0.36) }],
        [1.68,  { L: PILL(-0.16, -0.02), R: PILL(0.42, -0.02) }],
        [1.95,  { L: PILL(-0.15, 0), R: PILL(0.42, 0) }],
      ],
      lookUp: [
        [0.16,  { body: BODY({ by: -0.015 }), L: PILL(-0.17, -0.14, 0, 0.24, 0.50), R: PILL(0.39, -0.14, 0, 0.24, 0.50) }],
        [0.34,  { body: BODY({ sx: 0.98, sy: 1.03, by: -0.035 }), L: PILL(-0.18, -0.40, 0, 0.25, 0.37), R: PILL(0.36, -0.42, 0, 0.25, 0.37) }],
        [0.52,  { body: BODY({ sx: 0.99, sy: 1.015, by: -0.025 }), L: PILL(-0.19, -0.47, 0, 0.25, 0.31), R: PILL(0.35, -0.49, 0, 0.25, 0.31) }],
        [1.05,  { L: PILL(-0.27, -0.46, 5, 0.25, 0.30), R: PILL(0.27, -0.50, 5, 0.24, 0.30) }],
        [1.55,  { L: PILL(-0.11, -0.50, -4, 0.24, 0.30), R: PILL(0.43, -0.47, -4, 0.25, 0.30) }],
        [1.95,  { L: PILL(-0.13, -0.49, -2, 0.24, 0.31), R: PILL(0.41, -0.48, -2, 0.25, 0.31) }],
        [2.15,  { body: BODY({ by: 0.015 }), L: PILL(-0.16, -0.13, 0, 0.24, 0.50), R: PILL(0.40, -0.13, 0, 0.24, 0.50) }],
        [2.45,  { body: BODY(), L: PILL(-0.15, 0, 0), R: PILL(0.42, 0, 0) }],
      ],
      angry: [
        [0.10,  { body: BODY({ sx: 1.02, sy: 0.98, by: 0.015 }), L: PILL(-0.17, 0.02, 0, 0.25, 0.40), R: PILL(0.39, 0.02, 0, 0.25, 0.40) }],
        [0.24,  { body: BODY({ sx: 1.07, sy: 0.93, by: 0.05 }), L: EYE(-0.20, 0.03, 0.31, 0.36, -4, 1, 0.75), R: EYE(0.28, 0.03, 0.31, 0.36, 4, 1, -0.75) }],
        [0.38,  { body: BODY({ sx: 0.98, sy: 1.02, by: -0.01 }) }],
        [0.50,  { body: BODY(), L: EYE(-0.21, 0.02, 0.30, 0.36, -4, 1, 0.8), R: EYE(0.27, 0.02, 0.30, 0.36, 4, 1, -0.8) }],
        [0.80,  { body: BODY({ sx: 1.045, sy: 0.955, by: 0.03 }), L: EYE(-0.20, 0.04, 0.31, 0.34, -6, 1, 0.9), R: EYE(0.28, 0.04, 0.31, 0.34, 6, 1, -0.9) }],
        [0.95,  { body: BODY() }],
        [1.30,  { body: BODY({ sx: 1.045, sy: 0.955, by: 0.03 }), L: EYE(-0.21, 0.04, 0.31, 0.34, -6, 1, 0.9), R: EYE(0.27, 0.04, 0.31, 0.34, 6, 1, -0.9) }],
        [1.45,  { body: BODY() }],
        [1.95,  { L: EYE(-0.20, 0.02, 0.30, 0.36, -4, 1, 0.8), R: EYE(0.28, 0.02, 0.30, 0.36, 4, 1, -0.8) }],
        [2.20,  { L: PILL(-0.16, 0, 0), R: PILL(0.41, 0, 0) }],
      ],
      sad: [
        [0.30,  { body: BODY({ sx: 1.02, sy: 0.98, by: 0.02 }), L: EYE(-0.18, 0.08, 0.26, 0.44, 0, 0.5, -0.4), R: EYE(0.38, 0.08, 0.26, 0.44, 0, 0.5, 0.4) }],
        [0.75,  { body: BODY({ sx: 1.05, sy: 0.94, by: 0.055 }), L: EYE(-0.18, 0.18, 0.26, 0.38, 6, 0.8, -0.75), R: EYE(0.36, 0.20, 0.26, 0.38, -6, 0.8, 0.75) }],
        [1.40,  { L: EYE(-0.20, 0.22, 0.25, 0.36, 6, 0.8, -0.8), R: EYE(0.34, 0.24, 0.25, 0.36, -6, 0.8, 0.8) }],
        [1.80,  { body: BODY({ sx: 1.03, sy: 0.965, by: 0.035 }) }],
        [2.20,  { body: BODY({ sx: 1.06, sy: 0.93, by: 0.065 }), L: EYE(-0.19, 0.23, 0.25, 0.35, 6, 0.8, -0.8), R: EYE(0.35, 0.25, 0.25, 0.35, -6, 0.8, 0.8) }],
        [2.70,  { L: EYE(-0.19, 0.22, 0.25, 0.36, 5, 0.8, -0.8), R: EYE(0.35, 0.24, 0.25, 0.36, -5, 0.8, 0.8) }],
        [3.10,  { body: BODY(), L: PILL(-0.16, 0.04, 0), R: PILL(0.41, 0.04, 0) }],
        [3.50,  { L: PILL(-0.15, 0, 0), R: PILL(0.42, 0, 0) }],
      ],
      lookDown: [
        [0.16,  { body: BODY({ by: 0.015 }), L: PILL(-0.17, 0.12, 0, 0.24, 0.50), R: PILL(0.39, 0.12, 0, 0.24, 0.50) }],
        [0.34,  { body: BODY({ sx: 1.02, sy: 0.97, by: 0.03 }), L: PILL(-0.18, 0.36, 0, 0.25, 0.36), R: PILL(0.36, 0.38, 0, 0.25, 0.36) }],
        [0.52,  { body: BODY({ sx: 1.01, sy: 0.985, by: 0.02 }), L: PILL(-0.19, 0.42, 0, 0.25, 0.30), R: PILL(0.35, 0.44, 0, 0.25, 0.30) }],
        [1.05,  { L: PILL(-0.27, 0.43, -5, 0.25, 0.29), R: PILL(0.27, 0.46, -5, 0.24, 0.29) }],
        [1.55,  { L: PILL(-0.11, 0.45, 4, 0.24, 0.29), R: PILL(0.43, 0.43, 4, 0.25, 0.29) }],
        [1.95,  { L: PILL(-0.13, 0.44, 2, 0.24, 0.30), R: PILL(0.41, 0.43, 2, 0.25, 0.30) }],
        [2.15,  { body: BODY({ by: -0.015 }), L: PILL(-0.16, 0.12, 0, 0.24, 0.50), R: PILL(0.40, 0.12, 0, 0.24, 0.50) }],
        [2.45,  { body: BODY(), L: PILL(-0.15, 0, 0), R: PILL(0.42, 0, 0) }],
      ],
      happy: [
        [0.09,  { L: ARCH(-0.20, -0.12, -18), R: ARCH(0.42, -0.12, -10) }],
        [0.18,  { L: ARCH(-0.18, -0.18, 0), R: ARCH(0.50, -0.18, 0) }],
        [0.417, { body: BODY({ sx: 1.04, sy: 0.96, by: 0.04 }) }],
        [0.50,  { body: BODY({ sx: 1.12, sy: 0.88, by: 0.10 }) }],
        [0.583, { body: BODY({ sx: 0.92, sy: 1.10, by: -0.14 }), L: ARCH(-0.15, -0.28, -5), R: ARCH(0.42, -0.32, -5) }],
        [0.667, { body: BODY({ sx: 0.96, sy: 1.06, by: -0.14 }), L: ARCH(-0.26, -0.33, -10), R: ARCH(0.30, -0.42, -12) }],
        [0.75,  { body: BODY({ sx: 1.00, sy: 1.02, by: -0.10 }), L: ARCH(-0.32, -0.40, -15), R: ARCH(0.25, -0.52, -15) }],
        [0.917, { body: BODY({ by: -0.04 }), L: ARCH(-0.38, -0.44, -20), R: ARCH(0.24, -0.64, -20) }],
        [1.00,  { body: BODY(), L: ARCH(-0.40, -0.42, -22), R: ARCH(0.25, -0.66, -18) }],
        [1.083, { body: BODY({ sx: 1.08, sy: 0.90, by: 0.08 }), L: ARCH(-0.42, -0.34, -28), R: ARCH(0.18, -0.60, -15) }],
        [1.167, { body: BODY({ sx: 1.05, sy: 0.96, by: 0.04 }), L: ARCH(-0.25, -0.50, -8), R: ARCH(0.35, -0.60, 5) }],
        [1.25,  { body: BODY(), L: ARCH(-0.10, -0.55, 0), R: ARCH(0.47, -0.52, 22) }],
        [1.333, { L: ARCH(-0.20, -0.50, 8), R: ARCH(0.62, -0.33, 60, 0.30) }],
        [1.417, { L: ARCH(-0.10, -0.48, 10), R: ARCH(0.66, -0.18, 70, 0.28) }],
        [1.50,  { L: ARCH(0.03, -0.40, 15), R: ARCH(0.65, -0.05, 78, 0.25) }],
        [1.60,  { body: BODY({ sx: 1.06, sy: 0.92, by: 0.06 }), L: PILL(0.07, -0.12, 28, 0.18, 0.30), R: PILL(0.60, 0.08, 12, 0.16, 0.36) }],
        [1.70,  { body: BODY(), L: PILL(0.00, -0.30, 14, 0.22, 0.48), R: PILL(0.45, -0.22, 14, 0.20, 0.48) }],
        [1.95,  { L: PILL(-0.04, -0.14, 8, 0.24, 0.52), R: PILL(0.43, -0.08, 8, 0.24, 0.52) }],
        [2.30,  { L: PILL(-0.12, -0.02, 2), R: PILL(0.42, 0, 2) }],
      ],
    };

    const smooth = t => t * t * (3 - 2 * t);
    const easeIO = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    const PROCS = {
      spin: { dur: 1.6, fn(t, start, out) {
        const T0 = 0.24, T1 = 1.14, D = 1.6, TAU = Math.PI * 2;
        let phi, bx = 0, by = 0, sx = 1, sy = 1;
        if (t < T0) {
          const a = smooth(t / T0);
          phi = -0.28 * a; sx = 1 + 0.06 * a; sy = 1 - 0.06 * a; by = 0.05 * a;
        } else if (t < T1) {
          const u = (t - T0) / (T1 - T0), arc = Math.sin(Math.PI * u), a = 1 - smooth(Math.min(1, u * 4));
          phi = -0.28 + (TAU + 0.28) * easeIO(u);
          sx = 1 + 0.06 * a - 0.04 * arc; sy = 1 - 0.06 * a + 0.05 * arc; by = 0.05 * a - 0.09 * arc;
        } else {
          const v = Math.min(1, (t - T1) / (D - T1)), k = Math.sin(Math.PI * Math.min(1, v * 1.6)) * (1 - v);
          phi = TAU + 0.1 * Math.sin(v * Math.PI * 2) * (1 - v);
          sx = 1 + 0.08 * k; sy = 1 - 0.08 * k; by = 0.06 * k;
        }
        const p = [bx, by, 1, sx, sy];
        for (const side of [-1, 1]) {
          const lon = phi + side * 0.31, c = Math.cos(lon), sn = Math.sin(lon);
          let x = sn * 0.97 + 0.06, w = 0.24 * Math.max(c, 0), h = 0.55 * (0.88 + 0.12 * Math.max(c, 0));
          if (c < 0.04) { x = Math.sign(sn) * 1.5; w = 0.02; }
          p.push(x, -0.01, Math.max(w, 0.02), h, -sn * 6 * Math.max(c, 0), 0, 0, 0);
        }
        p.push(phi > 0 ? 1 - Math.abs(Math.cos(phi)) : 0); // de canto: aplana las formas no redondas al girar
        const b = smooth(Math.min(1, t / 0.16));
        for (let c = 0; c < N; c++) out[c] = start[c] + (p[c] - start[c]) * b;
        return out;
      } },
    };

    function buildTrack(name, start, startVel) {
      if (PROCS[name]) return { proc: PROCS[name].fn, start: start.slice(), t: 0, dur: PROCS[name].dur };
      const times = [0], vals = [start.slice()];
      let prev = start.slice();
      for (const [t, part] of GESTURES[name]) {
        const p = prev.slice();
        if (part.body) p.splice(0, 5, ...part.body);
        if (part.L) p.splice(5, 8, ...part.L);
        if (part.R) p.splice(13, 8, ...part.R);
        times.push(t); vals.push(p); prev = p;
      }
      const n = times.length;
      const tang = [];
      for (let c = 0; c < N; c++) {
        const d = [], m = new Array(n).fill(0);
        for (let i = 0; i < n - 1; i++) d.push((vals[i + 1][c] - vals[i][c]) / (times[i + 1] - times[i]));
        for (let i = 1; i < n - 1; i++) m[i] = (d[i - 1] * d[i] <= 0) ? 0 : (d[i - 1] + d[i]) / 2;
        for (let i = 0; i < n - 1; i++) {
          if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
          const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
          if (s > 9) { const k = 3 / Math.sqrt(s); m[i] = k * a * d[i]; m[i + 1] = k * b * d[i]; }
        }
        const v0 = startVel[c], lim = Math.abs(d[0]) * 3;
        m[0] = Math.max(-lim, Math.min(lim, v0));
        m[n - 1] = 0;
        tang.push(m);
      }
      return { times, vals, tang, t: 0, dur: times[n - 1] };
    }
    function sampleTrack(tr, out) {
      if (tr.proc) return tr.proc(Math.min(tr.t, tr.dur), tr.start, out);
      const { times, vals, tang } = tr;
      const t = Math.min(tr.t, tr.dur);
      let i = 0;
      while (i < times.length - 2 && times[i + 1] < t) i++;
      const h = times[i + 1] - times[i], u = (t - times[i]) / h;
      const u2 = u * u, u3 = u2 * u;
      const h00 = 2 * u3 - 3 * u2 + 1, h10 = u3 - 2 * u2 + u, h01 = -2 * u3 + 3 * u2, h11 = u3 - u2;
      for (let c = 0; c < N; c++)
        out[c] = h00 * vals[i][c] + h10 * h * tang[c][i] + h01 * vals[i + 1][c] + h11 * h * tang[c][i + 1];
      return out;
    }

    // ── reposo: sacadas con resorte, inclinación; "gaze" = mirar hacia abajo/arriba mientras se escribe ──
    const idle = { cx: 0.1, cy: 0, tilt: 0, next: 0.8 };
    let gaze = null, gazeUntil = 0;   // 'down' | 'up'
    function idleTarget(out) {
      if (gaze) {
        const dn = gaze === 'down', wob = (idle.cx - 0.04) * 0.6;   // pequeño vaivén lateral mientras "lee"
        out.splice(0, N,
          ...(dn ? BODY({ by: 0.02, sx: 1.01, sy: 0.985 }) : BODY({ by: -0.025, sx: 0.99, sy: 1.015 })),
          ...PILL(-0.19 + wob, dn ? 0.42 : -0.47, 0, 0.25, 0.30),
          ...PILL(0.35 + wob, dn ? 0.44 : -0.49, 0, 0.25, 0.30), 0);
        return out;
      }
      const half = 0.30, a = idle.tilt * Math.PI / 180 * 0.35;
      const ox = Math.cos(a) * half, oy = Math.sin(a) * half;
      out.splice(0, N,
        0, 0, 1, 1, 1,
        ...PILL(idle.cx - ox, idle.cy - oy, idle.tilt, 0.24, 0.55),
        ...PILL(idle.cx + ox, idle.cy + oy, idle.tilt + 2, 0.23, 0.55), 0);
      return out;
    }
    function updateIdle(dt) {
      idle.next -= dt;
      if (idle.next <= 0) {
        idle.cx = -0.06 + Math.random() * 0.2;
        idle.cy = -0.04 + Math.random() * 0.08;
        idle.tilt = -12 + Math.random() * 18;
        idle.next = 0.7 + Math.random() * 1.6;
      }
    }

    let blinkT = -1;
    const BLINK_IN = 0.09, BLINK_HOLD = 0.05, BLINK_OUT = 0.13;
    function blinkAmount() {
      if (blinkT < 0) return 0;
      if (blinkT < BLINK_IN) return smooth(blinkT / BLINK_IN);
      if (blinkT < BLINK_IN + BLINK_HOLD) return 1;
      const u = (blinkT - BLINK_IN - BLINK_HOLD) / BLINK_OUT;
      return u >= 1 ? 0 : 1 - smooth(u);
    }

    // ── geometría: cada ojo es un contorno de puntos ──
    const SAMPLES = 104;
    function stadiumPoints(w, h) {
      const r = Math.min(w, h) / 2, sx = w / 2 - r, sy = h / 2 - r;
      const segs = [
        ['l', -0, -h / 2, 1, 0, sx], ['a', sx, -sy, -Math.PI / 2, r], ['l', w / 2, -sy, 0, 1, 2 * sy],
        ['a', sx, sy, 0, r], ['l', sx, h / 2, -1, 0, 2 * sx], ['a', -sx, sy, Math.PI / 2, r],
        ['l', -w / 2, sy, 0, -1, 2 * sy], ['a', -sx, -sy, Math.PI, r], ['l', -sx, -h / 2, 1, 0, sx],
      ];
      const lens = segs.map(s => s[0] === 'l' ? s[5] : s[4] * Math.PI / 2);
      const total = lens.reduce((a, b) => a + b, 0);
      const pts = [];
      for (let k = 0; k < SAMPLES; k++) {
        let d = k / SAMPLES * total, j = 0;
        while (j < segs.length - 1 && d > lens[j]) { d -= lens[j]; j++; }
        const s = segs[j];
        if (s[0] === 'l') pts.push([s[1] + s[3] * d, s[2] + s[4] * d]);
        else { const a = s[3] + d / s[4]; pts.push([s[1] + Math.cos(a) * s[4], s[2] + Math.sin(a) * s[4]]); }
      }
      return pts;
    }
    const bodyNow = { x: 0, y: 0 };
    let lastBodyKey = '';
    // Ojos un poco más juntos: se acerca cada ojo al punto medio entre ambos (0.135) en todas las poses
    const EYE_MID = 0.135, EYE_SQZ = 0.85;
    function eyePath(e, R, sxB, syB) {
      let [x, y, w, h, rot, bend, ell, cut] = e;
      x = EYE_MID + (x - EYE_MID) * EYE_SQZ;
      const cutK = Math.min(1, Math.abs(cut) * 4);
      ell = Math.max(0, Math.min(1, ell));
      w = Math.max(w, 0.01); h = Math.max(h, 0.01);
      const pts = stadiumPoints(w, h);
      const hl = Math.max(0, (w - h) / 2);
      const k = Math.abs(bend) < 1e-4 ? 0 : bend;
      const oy = k ? -0.65 * (1 - Math.cos(hl * k)) / k : 0;
      const cr = Math.cos(rot * Math.PI / 180), sr = Math.sin(rot * Math.PI / 180);
      let d = '';
      for (let i = 0; i < pts.length; i++) {
        let [px, py] = pts[i];
        if (ell > 0) {
          const th = Math.atan2(py / (h / 2), px / (w / 2));
          px += (Math.cos(th) * w / 2 - px) * ell;
          py += (Math.sin(th) * h / 2 - py) * ell;
        }
        if (k) {
          const xc = Math.max(-hl, Math.min(hl, px)), ext = px - xc;
          const a = xc * k, dist = 1 / k - py;
          const ca = Math.cos(a), sa = Math.sin(a);
          px = dist * sa + ext * ca;
          py = 1 / k - dist * ca + ext * sa;
        }
        if (cutK > 0) {
          const yl = -h / 2 + cutK * (0.14 * h + cut * px);
          if (py < yl) py = yl;
        }
        py += oy;
        const rx = px * cr - py * sr, ry = px * sr + py * cr;
        const X = CX + bodyNow.x + (x + rx) * R * sxB;
        const Y = CY + bodyNow.y + (y + ry) * R * syB;
        d += (i ? 'L' : 'M') + X.toFixed(1) + ' ' + Y.toFixed(1);
      }
      return d + 'Z';
    }
    function render(p, blink) {
      const [bx, by, s, sx, sy] = p;
      const R = R0 * s;
      bodyNow.x = bx * R0; bodyNow.y = by * R0;
      const L = p.slice(5, 13), Rt = p.slice(13, 21);
      // Formas no redondas: el cuerpo gira un poco con la mirada y se aplana al dar la vuelta
      let rot = 0, thin = 1;
      if (!shape.round) {
        const tilt = Math.max(-35, Math.min(35, (L[4] + Rt[4]) / 2));
        const ecx = Math.max(-0.3, Math.min(0.5, (L[0] + Rt[0]) / 2));
        const spinning = track && track.proc;
        rot = Math.max(-24, Math.min(24, tilt * 0.9 + (spinning ? 0 : (ecx - 0.13) * 30)));
        thin = 1 - 0.55 * Math.max(0, Math.min(1, p[21] || 0));
      }
      if (shape !== lastShape) { lastShape = shape; elBody.setAttribute('d', shape.d); elClip.setAttribute('d', shape.d); lastBodyKey = ''; }
      const key = `translate(${(CX + bodyNow.x).toFixed(1)} ${(CY + bodyNow.y).toFixed(1)}) rotate(${rot.toFixed(2)}) scale(${(R * sx * thin).toFixed(1)} ${(R * sy).toFixed(1)})`;
      if (key !== lastBodyKey) {
        lastBodyKey = key;
        elBody.setAttribute('transform', key);
        elClip.setAttribute('transform', key);
      }
      for (const e of [L, Rt]) {
        e[0] *= shape.eyeS; e[1] = e[1] * shape.eyeS + shape.eyeY; e[2] *= shape.eyeS; e[3] *= shape.eyeS;
      }
      for (const e of [L, Rt]) {
        if (blink > 0 && e[5] < 0.5 && e[3] > e[2]) {
          e[2] += (0.21 - e[2]) * blink;
          e[3] += (0.085 - e[3]) * blink;
          e[4] *= 1 - 0.6 * blink;
        }
      }
      elEyes.setAttribute('d', eyePath(L, R, sx, sy) + eyePath(Rt, R, sx, sy));
    }

    // ── director: gestos al azar ──
    const pose = idleTarget(new Array(N).fill(0));
    const vel = new Array(N).fill(0);
    const target = new Array(N).fill(0);
    const tmp = new Array(N).fill(0);
    let track = null, randNext = opts.fast ? 0.6 : 2 + Math.random() * 2, randBlink = 1.5, dead = false;
    let forcedUntil = 0, thinkingUntil = 0, thinkGap = 0;

    function play(name) {
      if (name === 'blink') { if (!track) blinkT = 0; return; }
      blinkT = -1;
      track = buildTrack(name, pose, vel);
    }
    function stepDirector(dt) {
      const now = performance.now();
      if (gaze && now > gazeUntil) gaze = null;
      if (thinkingUntil > now) {
        // pensando: mira de lado a lado una y otra vez
        if (track) return;
        thinkGap -= dt;
        if (thinkGap <= 0) { play('glance'); thinkGap = 0.2 + Math.random() * 0.5; }
        return;
      }
      randBlink -= dt;
      if (!track && randBlink <= 0) { play('blink'); randBlink = 1.8 + Math.random() * 2.8; }
      if (gaze || now < forcedUntil || track) return;
      randNext -= dt;
      if (randNext <= 0) {
        const r = Math.random();
        // glance 18 · lookShrink 16 · happy 16 · spin 13 · lookDown 11 · lookUp 10 · surprised 8 · angry 4 · sad 4 (%)
        play(r < 0.18 ? 'glance' : r < 0.34 ? 'lookShrink' : r < 0.50 ? 'happy' : r < 0.63 ? 'spin' : r < 0.74 ? 'lookDown' : r < 0.84 ? 'lookUp' : r < 0.92 ? 'surprised' : r < 0.96 ? 'angry' : 'sad');
        randNext = opts.fast ? 1.6 + Math.random() * 1.6 : 3 + Math.random() * 4;
      }
    }

    let last = performance.now(), time = 0;
    const hiddenNow = () => document.hidden || (!opts.always && (document.body.classList.contains('bot-disabled') || document.body.classList.contains('on-login')));
    function frame(now) {
      if (dead) return;
      requestAnimationFrame(frame);
      if (hiddenNow()) { last = now; return; }
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now; time += dt;
      updateIdle(dt);
      stepDirector(dt);
      if (track) {
        track.t += dt;
        sampleTrack(track, tmp);
        for (let c = 0; c < N; c++) { vel[c] = (tmp[c] - pose[c]) / Math.max(dt, 1e-3); pose[c] = tmp[c]; }
        if (track.t >= track.dur) {
          track = null;
          for (let c = 0; c < 5; c++) vel[c] = 0;
          idle.cx = (pose[5] + pose[13]) / 2; idle.cy = (pose[6] + pose[14]) / 2;
          idle.tilt = pose[9]; idle.next = 0.6;
        }
      } else {
        idleTarget(target);
        const w = 15;
        const steps = Math.ceil(dt / (1 / 240));
        const h = dt / steps;
        for (let k = 0; k < steps; k++)
          for (let c = 0; c < N; c++) {
            const a = w * w * (target[c] - pose[c]) - 2 * w * vel[c];
            vel[c] += a * h; pose[c] += vel[c] * h;
          }
        for (let c = 0; c < 5; c++)
          if (Math.abs(target[c] - pose[c]) < 2e-4 && Math.abs(vel[c]) < 2e-3) { pose[c] = target[c]; vel[c] = 0; }
        if (blinkT >= 0) { blinkT += dt; if (blinkT > BLINK_IN + BLINK_HOLD + BLINK_OUT) blinkT = -1; }
      }
      render(pose, track ? 0 : blinkAmount());
    }
    requestAnimationFrame(frame);

    const MOOD_TO_GESTURE = { happy: 'happy', wink: 'happy', sad: 'sad', angry: 'angry', surprised: 'surprised' };
    return {
      // mood: 'happy'|'sad'|'angry'|'surprised'|'wink' (gesto ya) · 'thinking' (mira de lado a lado hasta ms) · 'idle' (suelta)
      force(mood, ms) {
        const now = performance.now();
        gaze = null;
        if (mood === 'thinking') { thinkingUntil = now + (ms || 15000); thinkGap = 0; return; }
        thinkingUntil = 0;
        if (mood === 'idle') { forcedUntil = 0; return; }
        const g = MOOD_TO_GESTURE[mood];
        if (!g) return;
        forcedUntil = now + (ms || 2000);
        track = null; blinkT = -1;
        play(g);
      },
      // mirar hacia la ventana mientras se escribe; se suelta solo 2.5 s después de la última tecla
      gaze(dir) {
        if (thinkingUntil > performance.now()) return;
        if (!gaze) track = null;
        gaze = dir === 'up' ? 'up' : 'down';
        gazeUntil = performance.now() + 2500;
      },
      gazeOff() { gaze = null; },
      setShape(id) { shape = _botShapeById(id); },
      destroy() { dead = true; },
    };
  }

  /* ── Color del bot (v3.5.708): por dispositivo (localStorage 'savart_bot_color'); '' = color de acento ── */
  /* ── Formas del bot (v3.5.715) ───────────────────────────────────────────
     Cada forma es un contorno cerrado en unidades del radio (área ≈ círculo,
     así todas se ven del mismo "peso"). es/ey: tamaño y altura de los ojos en
     esa forma; round = el giro no se nota (bolita). Preferencia por dispositivo
     en localStorage 'savart_bot_shape'. */
  let _BOT_SHAPES_CACHE = null;
  function _botShapes() {
    if (_BOT_SHAPES_CACHE) return _BOT_SHAPES_CACHE;
    const polar = (f, n = 360) => Array.from({ length: n }, (_, i) => { const t = i / n * Math.PI * 2; const r = f(t); return [r * Math.cos(t), r * Math.sin(t)]; });
    const param = (f, n = 360) => Array.from({ length: n }, (_, i) => f(i / n * Math.PI * 2));
    const nrm = v => { const l = Math.hypot(v[0], v[1]) || 1; return [v[0] / l, v[1] / l]; };
    const unionCircles = (cs, n = 420) => polar(t => {
      const dx = Math.cos(t), dy = Math.sin(t); let best = 0;
      for (const [cx, cy, r] of cs) {
        const b = dx * cx + dy * cy, disc = b * b - (cx * cx + cy * cy) + r * r;
        if (disc >= 0) best = Math.max(best, b + Math.sqrt(disc));
      }
      return best;
    }, n);
    const roundedPoly = (vs, rc, seg = 28) => {
      const pts = [], n = vs.length;
      for (let i = 0; i < n; i++) {
        const V = vs[i], P = vs[(i + n - 1) % n], Nx = vs[(i + 1) % n];
        const r = Array.isArray(rc) ? rc[i] : rc;
        const a = nrm([P[0] - V[0], P[1] - V[1]]), b = nrm([Nx[0] - V[0], Nx[1] - V[1]]);
        const th = Math.acos(Math.max(-1, Math.min(1, a[0] * b[0] + a[1] * b[1])));
        const t = r / Math.tan(th / 2);
        const T1 = [V[0] + a[0] * t, V[1] + a[1] * t], T2 = [V[0] + b[0] * t, V[1] + b[1] * t];
        const bis = nrm([a[0] + b[0], a[1] + b[1]]), dc = r / Math.sin(th / 2);
        const C = [V[0] + bis[0] * dc, V[1] + bis[1] * dc];
        const a1 = Math.atan2(T1[1] - C[1], T1[0] - C[0]), a2 = Math.atan2(T2[1] - C[1], T2[0] - C[0]);
        let da = a2 - a1; while (da > Math.PI) da -= 2 * Math.PI; while (da < -Math.PI) da += 2 * Math.PI;
        for (let k = 0; k <= seg; k++) { const aa = a1 + da * k / seg; pts.push([C[0] + Math.cos(aa) * r, C[1] + Math.sin(aa) * r]); }
      }
      return pts;
    };
    const soften = (pts, k) => pts.map((_, i) => {
      let x = 0, y = 0;
      for (let j = -k; j <= k; j++) { const q = pts[(i + j + pts.length) % pts.length]; x += q[0]; y += q[1]; }
      return [x / (2 * k + 1), y / (2 * k + 1)];
    });
    const normalize = (pts, area) => {
      let A = 0, cx = 0, cy = 0;
      for (let i = 0; i < pts.length; i++) {
        const [x0, y0] = pts[i], [x1, y1] = pts[(i + 1) % pts.length], c = x0 * y1 - x1 * y0;
        A += c; cx += (x0 + x1) * c; cy += (y0 + y1) * c;
      }
      A /= 2; cx /= 6 * A; cy /= 6 * A;
      const k = Math.sqrt(area / Math.abs(A));
      return pts.map(([x, y]) => [(x - cx) * k, (y - cy) * k]);
    };
    const toD = pts => pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(4) + ' ' + p[1].toFixed(4)).join('') + 'Z';
    const hexV = Array.from({ length: 6 }, (_, i) => [Math.cos(i * Math.PI / 3), Math.sin(i * Math.PI / 3)]);
    const list = [
      { id: 'bolita', es: 'Bolita', en: 'Ball', round: true, pts: polar(() => 1), area: Math.PI },
      { id: 'nube', es: 'Nube', en: 'Cloud', pts: unionCircles([[-0.46, 0.14, 0.5], [0.44, 0.12, 0.52], [-0.06, -0.3, 0.56], [0.02, 0.34, 0.5], [0.4, -0.3, 0.34]]) },
      { id: 'cuadrado', es: 'Cuadrado', en: 'Square', pts: roundedPoly([[-1, -1], [1, -1], [1, 1], [-1, 1]], 0.42) },
      { id: 'estrella', es: 'Estrella', en: 'Star', s: 0.85, pts: polar(t => 0.62 + 0.5 * Math.pow(0.5 + 0.5 * Math.cos(4 * t), 2.0)).map(([x, y]) => [x * 1.12, y]) },
      { id: 'trebol', es: 'Trébol', en: 'Clover', pts: unionCircles([[0.4, 0.4, 0.5], [-0.4, 0.4, 0.5], [0.4, -0.4, 0.5], [-0.4, -0.4, 0.5], [0, 0, 0.55]]) },
      { id: 'corazon', es: 'Corazón', en: 'Heart', y: -0.06, s: 0.92, pts: soften(param(t => [16 * Math.pow(Math.sin(t), 3), -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t))]), 9) },
      { id: 'flor', es: 'Flor', en: 'Flower', pts: unionCircles([[0, 0, 0.7], ...Array.from({ length: 8 }, (_, i) => [Math.cos(i * Math.PI / 4) * 0.62, Math.sin(i * Math.PI / 4) * 0.62, 0.38])]) },
      { id: 'capsula', es: 'Cápsula', en: 'Capsule', s: 0.88, pts: roundedPoly([[-1.25, -0.74], [1.25, -0.74], [1.25, 0.74], [-1.25, 0.74]], 0.735) },
      { id: 'triangulo', es: 'Triángulo', en: 'Triangle', y: 0.18, s: 0.8, pts: roundedPoly([[0, -1.05], [1.05, 0.7], [-1.05, 0.7]], 0.36) },
      { id: 'casita', es: 'Casita', en: 'House', y: 0.12, pts: roundedPoly([[-0.9, 0.95], [0.9, 0.95], [0.9, -0.12], [0, -0.98], [-0.9, -0.12]], [0.3, 0.3, 0.16, 0.3, 0.16]) },
      { id: 'chispa', es: 'Chispa', en: 'Spark', s: 0.85, pts: polar(t => 0.66 + 0.36 * Math.pow(0.5 + 0.5 * Math.cos(7 * t + Math.PI / 2), 1.6)) },
      { id: 'hexagono', es: 'Hexágono', en: 'Hexagon', pts: roundedPoly(hexV, 0.3) },
    ];
    _BOT_SHAPES_CACHE = list.map(sh => ({
      id: sh.id, es: sh.es, en: sh.en, round: !!sh.round,
      d: toD(normalize(sh.pts, sh.area || Math.PI * 0.82)),
      eyeS: sh.s || 1, eyeY: sh.y || 0,
    }));
    return _BOT_SHAPES_CACHE;
  }
  const _botShapePref = () => { try { return localStorage.getItem('savart_bot_shape') || 'bolita'; } catch (_) { return 'bolita'; } };
  const _botShapeById = id => _botShapes().find(s => s.id === id) || _botShapes()[0];
  // Ícono del botón de Ajustes: silueta de la forma elegida, en el color del bot
  function _applyBotShapeBtn() {
    const btn = document.getElementById('bot-color-btn');
    if (!btn) return;
    const sh = _botShapeById(_botShapePref());
    btn.innerHTML = `<svg viewBox="-1.25 -1.25 2.5 2.5" aria-hidden="true"><path d="${sh.d}" fill="var(--ai-bot-color, var(--accent))"></path></svg>`;
  }
  // Miniatura de la galería: el bot mirando de lado (forma girada un poco)
  function _botShapeThumb(sh) {
    const tilt = sh.round ? 0 : 16;
    const ex = 0.13 * sh.eyeS, ey = -0.1 * sh.eyeS + sh.eyeY, w = 0.17 * sh.eyeS, h = 0.36 * sh.eyeS, gap = 0.19 * sh.eyeS;
    return `<svg viewBox="-1.55 -1.55 3.1 3.1" aria-hidden="true">
      <path class="bot-shape-ring" d="${sh.d}" transform="rotate(${tilt}) scale(1.3)" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke"></path>
      <g transform="rotate(${tilt})">
        <path d="${sh.d}" fill="var(--ai-bot-color, var(--accent))"></path>
        <g transform="rotate(${sh.round ? 16 : 0} ${ex} ${ey})" fill="var(--ai-bot-eye, #0a0a0a)">
          <rect x="${(ex - gap - w / 2).toFixed(3)}" y="${(ey - h / 2).toFixed(3)}" width="${w.toFixed(3)}" height="${h.toFixed(3)}" rx="${(w / 2).toFixed(3)}"></rect>
          <rect x="${(ex + gap - w / 2).toFixed(3)}" y="${(ey - h / 2).toFixed(3)}" width="${w.toFixed(3)}" height="${h.toFixed(3)}" rx="${(w / 2).toFixed(3)}"></rect>
        </g>
      </g></svg>`;
  }

  const _BOT_COLORS = [
    ['#fcfcfc', 'Blanco', 'White'], ['#ef4444', 'Rojo', 'Red'], ['#f97316', 'Naranja', 'Orange'],
    ['#facc15', 'Amarillo', 'Yellow'], ['#22c55e', 'Verde', 'Green'], ['#14b8a6', 'Turquesa', 'Teal'], ['#06b6d4', 'Cian', 'Cyan'],
    ['#3b82f6', 'Azul', 'Blue'], ['#8b5cf6', 'Violeta', 'Violet'], ['#ec4899', 'Rosa', 'Pink'],
  ];
  // Solo colores de la paleta (v3.5.718: sin color personalizado — uno guardado antes vuelve a Predeterminado)
  const _botColorPref = () => { try { const v = (localStorage.getItem('savart_bot_color') || '').toLowerCase(); return _BOT_COLORS.some(c => c[0].toLowerCase() === v) ? v : ''; } catch (_) { return ''; } };
  // Ojos siempre negros; solo claros si el cuerpo es negro (o casi negro), si no no se verían
  function _botEyeFor(hex) {
    const n = parseInt(hex.slice(1), 16), r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.15 ? '#fcfcfc' : '#0a0a0a';
  }
  // preview=true (modal): "Predeterminado" se fija explícito al acento — si solo se quitaran
  // las variables, la vista previa heredaría el color ya guardado en <html>.
  function _botColorVars(el, hex, preview = false) {
    if (hex) { el.style.setProperty('--ai-bot-color', hex); el.style.setProperty('--ai-bot-eye', _botEyeFor(hex)); }
    else if (preview) { el.style.setProperty('--ai-bot-color', 'var(--accent)'); el.style.setProperty('--ai-bot-eye', '#0a0a0a'); }
    else { el.style.removeProperty('--ai-bot-color'); el.style.removeProperty('--ai-bot-eye'); }
  }
  const _applyBotColor = () => _botColorVars(document.documentElement, _botColorPref());

  let _botColorPv = null;   // personaje de la vista previa (modal)
  function _openBotColorModal() {
    const modal  = document.getElementById('bot-color-modal');
    const stage  = document.getElementById('bot-color-stage');
    const grid   = document.getElementById('bot-color-grid');
    const sgrid  = document.getElementById('bot-shape-grid');
    const cap    = document.getElementById('bot-color-caption');
    if (!modal || !stage || !grid || !sgrid) return;
    let sel = _botColorPref();
    let selShape = _botShapeById(_botShapePref()).id;
    stage.innerHTML = '<svg class="ai-bot-svg" viewBox="114 114 1300 1300" aria-hidden="true" focusable="false">' +
      '<defs><clipPath id="ai-bot-clip-pv"><path data-bot="clip" d=""></path></clipPath></defs>' +
      '<path data-bot="body" d=""></path>' +
      '<path data-bot="eyes" d="" clip-path="url(#ai-bot-clip-pv)"></path></svg>';
    try { _botColorPv?.destroy(); } catch (_) {}
    _botColorPv = _createAiBotChar(stage.querySelector('svg'), { always: true, fast: true, shape: selShape });

    // ── Formas ──
    sgrid.innerHTML = '';
    for (const sh of _botShapes()) {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'bot-shape-sw'; b.dataset.id = sh.id;
      const nm = _aiL(sh.es, sh.en); b.title = nm; b.setAttribute('aria-label', nm);
      b.innerHTML = _botShapeThumb(sh);
      sgrid.appendChild(b);
    }
    sgrid.onclick = e => {
      const b = e.target.closest('button.bot-shape-sw'); if (!b) return;
      selShape = b.dataset.id;
      try { _botColorPv?.setShape(selShape); _botColorPv?.force('happy', 1800); } catch (_) {}
      refresh();
    };

    // ── Colores ──
    const mk = (hex, label) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'bot-color-sw'; b.dataset.hex = hex; b.title = label; b.setAttribute('aria-label', label);
      if (hex) b.style.background = hex; else b.classList.add('is-default');
      return b;
    };
    const refresh = () => {
      _botColorVars(stage, sel, true);
      _botColorVars(sgrid, sel, true);
      sgrid.querySelectorAll('.bot-shape-sw').forEach(el => el.classList.toggle('selected', el.dataset.id === selShape));
      grid.querySelectorAll('.bot-color-sw').forEach(el => {
        const h = el.dataset?.hex;
        const isOn = (h || '').toLowerCase() === (sel || '').toLowerCase();
        el.classList.toggle('selected', isOn);
      });
      if (cap) {
        const named = _BOT_COLORS.find(c => sel && c[0].toLowerCase() === sel.toLowerCase());
        const colorTxt = !sel || !named ? _aiL('Predeterminado (color de acento)', 'Default (accent color)') : _aiL(named[1], named[2]);
        const sh = _botShapeById(selShape);
        cap.textContent = _aiL(sh.es, sh.en) + ' · ' + colorTxt;
      }
    };
    grid.innerHTML = '';
    grid.appendChild(mk('', _aiL('Predeterminado', 'Default')));
    _BOT_COLORS.forEach(c => grid.appendChild(mk(c[0], _aiL(c[1], c[2]))));
    grid.onclick = e => {
      const b = e.target.closest('button.bot-color-sw'); if (!b) return;
      sel = b.dataset.hex || ''; refresh();
    };
    refresh();
    modal.style.display = 'flex';

    const close = () => {
      modal.style.display = 'none';
      try { _botColorPv?.destroy(); } catch (_) {} _botColorPv = null;
      stage.innerHTML = '';
    };
    document.getElementById('bot-color-cancel').onclick = close;
    document.getElementById('bot-color-backdrop').onclick = close;
    document.getElementById('bot-color-accept').onclick = () => {
      try {
        if (sel) localStorage.setItem('savart_bot_color', sel); else localStorage.removeItem('savart_bot_color');
        localStorage.setItem('savart_bot_shape', selShape);
      } catch (_) {}
      _applyBotColor();
      _applyBotShapeBtn();
      try { _aiBotChar?.setShape(selShape); } catch (_) {}
      close();
    };
  }

  let _aiBotChar = null;
  // mood = 'thinking'|'happy'|'sad'|'angry'|...; ms = cuánto bloquea los gestos al azar
  function _aiBotForce(mood, holdMs) { try { _aiBotChar?.force(mood, holdMs); } catch (_) {} }
  function _initAiBot(stage) {
    const svg = stage.querySelector('#ai-bot-svg');
    if (!svg) return;
    _aiBotChar = _createAiBotChar(svg);
  }

  /* ── Video de YouTube en el reproductor (v3.5.720 → v3.5.727) ──────────────
     Las pistas Soundrop suenan por el iframe de YouTube (1×1 px, fuera de vista).
     Moverlo en el DOM lo recargaría (corta la canción), así que en modo video se
     deja donde está y se POSICIONA con position:fixed + transform:scale(). Su
     tamaño de layout pasa a 16×9 px (video completo, sin recortes) — sigue siendo
     diminuto para YouTube, así que no sube la calidad (sin gasto extra de datos).
     Siempre ocupa el mayor tamaño posible: de borde a borde del reproductor y, en
     alto, el panel de la portada, sin tapar título ni controles.
     El botón imagen/video y, a su derecha, el chip SD van juntos en la esquina
     inferior derecha del video (siguen al video según lo estirado que esté). Como el
     iframe está por encima del reproductor, su recorte deja "huecos" donde están
     el botón y el chip para que se vean encima.
     Se esconde si algo grande tapa la portada (letra, cola…) o al cerrar el
     reproductor; se apaga al pasar a una pista que no es de YouTube. */
  const _ytVideo = (() => {
    const LW = 16, LH = 9, M = 12;   // layout del iframe (16:9) · margen de botón/chip al borde del video
    let on = false, raf = 0, slowT = 0, origStyle = null, shown = false;
    // v3.5.735: caché de lo último escrito — solo se toca el DOM cuando algo cambia
    let lastCss = '', lastCL = '', lastCT = '', zTop = 0, vidRect = null;
    const iframe = () => { try { return Soundrop.yt.iframe(); } catch (_) { return null; } };
    const art = () => document.getElementById('pexp-art');
    const ctrls = () => art()?.querySelector('.pexp-video-ctrls');
    const chip = () => art()?.querySelector('.sd-thumb-chip--exp');
    const isYtTrack = () => {
      const t = Player.getCurrentTrack();
      return !!(t?.isSoundrop && String(t.id || '').startsWith('sd_'));
    };
    function syncBtn() {
      const b = document.getElementById('btn-pexp-video');
      if (!b) return;
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
      const lbl = UI.t(on ? 'player_video_hide' : 'player_video_show');
      b.setAttribute('aria-label', lbl); b.title = lbl;
    }
    // Rectángulo redondeado como subpath SVG (coordenadas locales del iframe)
    function rr(x, y, w, h, rad) {
      const q = Math.max(0, Math.min(rad, w / 2, h / 2));
      const f = n => n.toFixed(4);
      return `M${f(x + q)} ${f(y)}H${f(x + w - q)}A${f(q)} ${f(q)} 0 0 1 ${f(x + w)} ${f(y + q)}V${f(y + h - q)}` +
             `A${f(q)} ${f(q)} 0 0 1 ${f(x + w - q)} ${f(y + h)}H${f(x + q)}A${f(q)} ${f(q)} 0 0 1 ${f(x)} ${f(y + h - q)}` +
             `V${f(y + q)}A${f(q)} ${f(q)} 0 0 1 ${f(x + q)} ${f(y)}Z`;
    }
    function clearPos() {
      for (const el of [ctrls(), chip()]) {
        if (!el) continue;
        el.style.left = el.style.top = el.style.right = el.style.bottom = '';
      }
      lastCL = lastCT = '';
    }
    function park() {
      if (!shown) return; // ya estaba guardado — nada que tocar
      const f = iframe();
      if (f) {
        if (origStyle === null || origStyle === '') f.removeAttribute('style'); else f.setAttribute('style', origStyle);
      }
      shown = false; lastCss = ''; vidRect = null;
      art()?.classList.remove('yt-video-on');
      clearPos();
    }
    // Siguiente vuelta: cada cuadro mientras el video se ve; si no se ve (reproductor
    // cerrado, portada tapada…) basta revisar ~3 veces por segundo.
    function next(fast) {
      if (!on) return;
      if (fast) raf = requestAnimationFrame(place);
      else slowT = setTimeout(() => { slowT = 0; raf = requestAnimationFrame(place); }, 350);
    }
    function zAbove(el) {
      let z = 0;
      for (let n = el; n && n !== document.body; n = n.parentElement) {
        const v = parseInt(getComputedStyle(n).zIndex, 10);
        if (!isNaN(v)) z = Math.max(z, v);
      }
      return z + 1;
    }
    const opq = el => parseFloat(getComputedStyle(el).opacity) > 0.02;
    function place() {
      raf = 0;
      if (!on) return;
      if (!isYtTrack()) { off(); return; }
      const f = iframe(), a = art();
      let visible = false, r = null;
      if (f && a && Player.isSdActive?.()) {
        r = a.getBoundingClientRect();
        if (r.width > 20 && r.height > 20 && r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth) {
          // 5 puntos (centro + 4 interiores). En cada uno se mira la pila completa: solo cuenta
          // como "tapada" si lo que está encima de la portada es parte del propio reproductor
          // (vista de letra, etc.), porque eso quedaría DEBAJO del video. Lo que está fuera del
          // reproductor (hojas de velocidad/temporizador, menús, el bot IA…) ya se dibuja por
          // encima del video, así que no lo apaga (v3.5.730).
          const pe = document.getElementById('player-expanded');
          let hits = 0;
          for (const [fx, fy] of [[0.5, 0.5], [0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]]) {
            for (const el of document.elementsFromPoint(r.left + r.width * fx, r.top + r.height * fy)) {
              if (a.contains(el)) { hits++; break; }
              if (pe && pe.contains(el)) break;
            }
          }
          visible = hits >= 3;
        }
      }
      if (visible) {
        if (!shown) { origStyle = f.getAttribute('style'); shown = true; zTop = zAbove(a); lastCss = ''; }
        if (!a.classList.contains('yt-video-on')) a.classList.add('yt-video-on');
        // El mayor 16:9 posible: ancho del reproductor; alto, todo el panel de la portada
        const pr = (document.getElementById('player-expanded') || a).getBoundingClientRect();
        const ap = (a.closest('.pexp-art-panel') || a).getBoundingClientRect();
        const vTop = Math.min(ap.top, r.top), vBot = Math.max(ap.bottom, r.bottom);
        const vw = Math.max(r.width, Math.min(pr.width, (vBot - vTop) * LW / LH));
        const s = vw / LW, vh = LH * s;
        const left = Math.max(pr.left, Math.min(r.left + r.width / 2 - vw / 2, pr.right - vw));
        const top = Math.max(vTop, Math.min(r.top + r.height / 2 - vh / 2, vBot - vh));
        // Grupo [botón imagen/video][chip SD]: esquina inferior derecha del video
        // (coordenadas relativas a la portada, que en modo video deja ver lo que sale de ella)
        vidRect = { left, top, right: left + vw, bottom: top + vh };
        const c = ctrls();
        if (c) {
          const cl = `${Math.round(left + vw - M - c.offsetWidth - r.left)}px`;
          const ct = `${Math.round(top + vh - M - c.offsetHeight - r.top)}px`;
          if (cl !== lastCL || ct !== lastCT) {
            c.style.right = c.style.bottom = 'auto';
            c.style.left = cl; c.style.top = ct; lastCL = cl; lastCT = ct;
          }
        }
        // Recorte: el video entero + "huecos" donde están el botón y el chip (si se ven)
        let clip = rr(0, 0, LW, LH, 0);
        for (const el of a.querySelectorAll('.pexp-video-btn, .sd-thumb-chip--exp')) {
          if (el.style.display === 'none' || !el.offsetWidth || !opq(el)) continue;
          const pc = el.closest('.pexp-video-ctrls');
          if (pc && !opq(pc)) continue;
          const b = el.getBoundingClientRect();
          clip += rr((b.left - left) / s, (b.top - top) / s, b.width / s, b.height / s, 8 / s);
        }
        const css = `position:fixed;left:${left.toFixed(1)}px;top:${top.toFixed(1)}px;width:${LW}px;height:${LH}px;` +
          `margin:0;border:0;pointer-events:none;background:#000;transform-origin:0 0;` +
          `transform:scale(${s.toFixed(4)});z-index:${zTop};clip-path:path(evenodd,'${clip}');`;
        if (css !== lastCss) { f.style.cssText = css; lastCss = css; }
      } else {
        park();
      }
      next(visible);
    }
    function onMode() { on = true; syncBtn(); if (!raf) raf = requestAnimationFrame(place); }
    function off() {
      if (!on && !shown) return;
      on = false; syncBtn();
      if (raf) { cancelAnimationFrame(raf); raf = 0; }
      if (slowT) { clearTimeout(slowT); slowT = 0; }
      park();
    }
    function toggle() { if (on) off(); else if (isYtTrack()) onMode(); }
    // Tocar el área de la portada muestra botón + chip unos segundos (solo cuenta con el video a la vista)
    let ctrlsTimer = 0;
    function showCtrls() {
      const a = art(); if (!a) return;
      a.classList.add('ctrls-show');
      clearTimeout(ctrlsTimer);
      ctrlsTimer = setTimeout(() => a.classList.remove('ctrls-show'), 3000);
    }
    const panel = art()?.closest('.pexp-art-panel') || art();
    panel?.addEventListener('pointerdown', showCtrls);
    // Escritorio: pasar el mouse por encima del VIDEO (no de todo el panel) muestra los controles
    panel?.addEventListener('pointermove', e => {
      if (e.pointerType !== 'mouse' || !shown || !vidRect) return;
      if (e.clientX >= vidRect.left && e.clientX <= vidRect.right && e.clientY >= vidRect.top && e.clientY <= vidRect.bottom) showCtrls();
    });
    return { toggle, off, syncBtn };
  })();

  /* ── Chip de calidad de video de YouTube (v3.5.732) ───────────────────────
     Junto a los chips de tipo/kbps del reproductor: muestra la calidad que YouTube
     reporta en vivo para la canción de Soundrop que suena (144p, 240p…). */
  const _YT_Q = { tiny: '144p', small: '240p', medium: '360p', large: '480p', hd720: '720p', hd1080: '1080p', hd1440: '1440p', hd2160: '2160p', highres: '4K+' };
  function _ytQualityTick() {
    const el = document.getElementById('pexp-badge-ytq');
    if (!el || document.hidden) return;
    const t = Player.getCurrentTrack();
    const isSd = !!(t?.isSoundrop && String(t.id || '').startsWith('sd_'));
    const q = isSd && Player.isSdActive?.() ? (Soundrop.yt.quality?.() || '') : '';
    const label = q && q !== 'unknown' ? (_YT_Q[q] || q) : '';
    if (label) { const txt = label; if (el.textContent !== txt) el.textContent = txt; el.style.display = ''; }
    else el.style.display = 'none';
    // v3.5.735: si la canción de Soundrop cayó al respaldo MP3 (YouTube falló), ya no suena por el
    // iframe: el EQ vuelve a funcionar y el botón de video se oculta (no hay video).
    const ytOn = isSd && !!Player.isSdActive?.();
    document.body.classList.toggle('sd-track-active', ytOn);
    if (isSd) {
      const vb = document.getElementById('btn-pexp-video');
      if (vb) vb.style.display = ytOn ? '' : 'none';
      if (!ytOn) _ytVideo.off();
    }
  }
  setInterval(_ytQualityTick, 1500);

  /* ── Modal propio para pedir un texto (v3.5.742) ───────────────────────────
     Reemplaza window.prompt() del navegador: mismo look de los modales de Savart.
     Devuelve Promise<string|null> (null = cancelado). Enter acepta, Esc cancela. */
  function _askText({ title, value = '', placeholder = '', okLabel } = {}) {
    return new Promise(resolve => {
      const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
      const modal = document.createElement('div');
      modal.className = 'ds-modal ask-text-modal'; modal.style.display = 'flex';
      modal.innerHTML =
        '<div class="ds-modal-backdrop"></div>' +
        '<div class="ds-modal-card ds-modal-card--sm">' +
          `<div class="ds-modal-header"><span class="ds-modal-title">${esc(title)}</span></div>` +
          '<div class="ds-modal-body ask-text-body">' +
            `<input type="text" class="ds-artist-url-modal-input ask-text-input" maxlength="60" autocomplete="off" value="${esc(value)}" placeholder="${esc(placeholder)}">` +
          '</div>' +
          '<div class="ds-modal-footer">' +
            `<button type="button" class="btn-sort-toggle" data-act="no">${esc(UI.t('cancel_btn'))}</button>` +
            `<button type="button" class="btn-primary" data-act="yes">${esc(okLabel || UI.t('save_btn'))}</button>` +
          '</div>' +
        '</div>';
      const input = modal.querySelector('input');
      const done = v => { document.removeEventListener('keydown', onKey, true); modal.remove(); resolve(v); };
      const ok = () => done(input.value);
      const onKey = e => {
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(null); }
        else if (e.key === 'Enter' && document.activeElement === input) { e.preventDefault(); ok(); }
      };
      document.addEventListener('keydown', onKey, true);
      modal.addEventListener('click', e => {
        if (e.target.classList.contains('ds-modal-backdrop')) return done(null);
        const act = e.target.closest('button')?.dataset.act;
        if (act === 'no') done(null); else if (act === 'yes') ok();
      });
      document.body.appendChild(modal);
      setTimeout(() => { input.focus(); input.select(); }, 30);
    });
  }

  /* ── Descargar copia al dispositivo (canciones de Drive, no Soundrop) ─────
     Reusa el blob ya cacheado en IDB (mismo cache que usa el player para
     reproducir sin re-bajar el archivo) y, si no esta, lo descarga de Drive.
     Dispara la descarga nativa del navegador con un <a download> efimero —
     el nombre del archivo es item.name tal cual viene de Drive (ya incluye
     extension). No aplica a Soundrop: esas usan onSdDownload (guardar EN
     Drive), un flujo distinto. ──────────────────────────────────────────── */
  async function _downloadSongToDevice(item) {
    if (!item || !item.id) return;
    const filename = (item.name || item.displayName || 'cancion').toString();
    UI.showToast(`⬇ ${UI.t('toast_download_start')}`);
    try {
      let blob = await DB.getCachedBlob(item.id).catch(() => null);
      if (!blob) blob = await Drive.downloadFile(item.id);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      // Revoke con un pequeño margen — algunos navegadores/WebViews necesitan
      // que el blob: URL siga vivo un instante tras el click para completar
      // la descarga antes de liberarlo.
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      UI.showToast(`✓ ${UI.t('toast_download_done')}`);
    } catch (err) {
      console.error('[Download]', err);
      UI.showToast(UI.t('toast_download_error'), 'error');
    }
  }

  /* ── Descargar carpeta como ZIP (v3.5.713) ───────────────────────────────
     Baja las canciones que están directamente en la carpeta (las mismas que usa
     "Reproducir"; sin subcarpetas) y arma un .zip SIN compresión (el mp3/m4a ya
     viene comprimido: comprimir de nuevo solo gasta batería). Reusa el blob
     cacheado en IDB si existe. El ZIP se arma como Blob de partes, así el
     navegador no tiene que copiar todo a un solo buffer. Límite ~1.8 GB (ZIP
     clásico, sin ZIP64, y memoria del móvil). Se puede cancelar. ─────────── */
  let _zipJob = null;
  const _CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
    return t;
  })();
  function _crc32(u8) {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < u8.length; i++) c = _CRC_TABLE[(c ^ u8[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  }
  function _zipSafeName(s, fallback) {
    const n = String(s || '').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').replace(/^\.+/, '').trim();
    return n || fallback;
  }
  function _buildZipBlob(entries) {
    // entries: [{ name, blob, crc, size }] — método 0 (store), nombres UTF-8 (flag 0x0800)
    const enc = new TextEncoder();
    const d = new Date();
    const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const parts = [], central = [];
    let offset = 0;
    for (const e of entries) {
      const nm = enc.encode(e.name);
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true);
      lh.setUint16(8, 0, true); lh.setUint16(10, dosTime, true); lh.setUint16(12, dosDate, true);
      lh.setUint32(14, e.crc, true); lh.setUint32(18, e.size, true); lh.setUint32(22, e.size, true);
      lh.setUint16(26, nm.length, true); lh.setUint16(28, 0, true);
      parts.push(lh.buffer, nm, e.blob);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true);
      ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true); ch.setUint16(12, dosTime, true);
      ch.setUint16(14, dosDate, true); ch.setUint32(16, e.crc, true); ch.setUint32(20, e.size, true);
      ch.setUint32(24, e.size, true); ch.setUint16(28, nm.length, true); ch.setUint16(30, 0, true);
      ch.setUint16(32, 0, true); ch.setUint16(34, 0, true); ch.setUint16(36, 0, true);
      ch.setUint32(38, 0, true); ch.setUint32(42, offset, true);
      central.push(ch.buffer, nm);
      offset += 30 + nm.length + e.size;
    }
    const cdSize = central.reduce((s, p) => s + p.byteLength, 0);
    const eo = new DataView(new ArrayBuffer(22));
    eo.setUint32(0, 0x06054b50, true); eo.setUint16(4, 0, true); eo.setUint16(6, 0, true);
    eo.setUint16(8, entries.length, true); eo.setUint16(10, entries.length, true);
    eo.setUint32(12, cdSize, true); eo.setUint32(16, offset, true); eo.setUint16(20, 0, true);
    return new Blob([...parts, ...central, eo.buffer], { type: 'application/zip' });
  }
  function _zipProgressToast() {
    const container = document.getElementById('toast-container');
    const el = document.createElement('div');
    el.className = 'toast toast-persist zip-toast';
    const txt = document.createElement('span');
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'zip-toast-cancel'; btn.textContent = UI.t('zip_cancel');
    el.append(txt, btn);
    container?.appendChild(el);
    return { el, set: (s) => { txt.textContent = s; }, onCancel: (fn) => btn.addEventListener('click', fn), remove: () => el.remove() };
  }
  // v3.5.735: límite de 200 MB por ZIP (todo se arma en memoria: en el móvil más que esto
  // puede cerrar el navegador). Si la carpeta pasa del límite, se explica cuántas canciones
  // tiene, cuánto pesa y cuáles son las más pesadas, y se ofrece bajar las que quepan.
  const _ZIP_MAX = 200 * 1024 * 1024;
  function _zipLimitDialog(songs, total) {
    return new Promise(resolve => {
      const sz = f => Number(f.size) || 0;
      // las primeras (en orden de la carpeta) que quepan en el límite
      const pick = []; let acc = 0;
      for (const f of songs) { const s = sz(f); if (s > 0 && acc + s <= _ZIP_MAX) { pick.push(f); acc += s; } }
      const heavy = [...songs].sort((x, y) => sz(y) - sz(x)).slice(0, 3);
      const modal = document.createElement('div');
      modal.className = 'ds-modal zip-limit-modal'; modal.style.display = 'flex';
      const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
      const nm = f => esc((f.displayName || f.name || '').replace(/\.[a-z0-9]{2,4}$/i, ''));
      modal.innerHTML =
        '<div class="ds-modal-backdrop"></div>' +
        '<div class="ds-modal-card ds-modal-card--sm">' +
          `<div class="ds-modal-header"><span class="ds-modal-title">${esc(UI.t('zip_limit_title'))}</span></div>` +
          '<div class="ds-modal-body zip-limit-body">' +
            `<p>${esc(UI.t('zip_limit_body').replace('{n}', songs.length).replace('{size}', formatBytes(total)).replace('{max}', '200 MB'))}</p>` +
            `<div class="zip-limit-sub">${esc(UI.t('zip_limit_heaviest'))}</div>` +
            '<ul class="zip-limit-list">' + heavy.map(f => `<li><span>${nm(f)}</span><b>${esc(formatBytes(sz(f)))}</b></li>`).join('') + '</ul>' +
            `<p>${esc(pick.length
              ? UI.t('zip_limit_partial').replace('{k}', pick.length).replace('{n}', songs.length).replace('{size}', formatBytes(acc))
              : UI.t('zip_limit_none'))}</p>` +
          '</div>' +
          '<div class="ds-modal-footer">' +
            `<button type="button" class="btn-sort-toggle" data-act="no">${esc(UI.t('cancel_btn'))}</button>` +
            (pick.length ? `<button type="button" class="btn-primary" data-act="yes">${esc(UI.t('zip_limit_accept').replace('{k}', pick.length))}</button>` : '') +
          '</div>' +
        '</div>';
      const done = v => { modal.remove(); resolve(v); };
      modal.addEventListener('click', e => {
        if (e.target.classList.contains('ds-modal-backdrop')) return done(null);
        const act = e.target.closest('button')?.dataset.act;
        if (act === 'no') done(null); else if (act === 'yes') done(pick);
      });
      document.body.appendChild(modal);
    });
  }
  async function _downloadFolderZip(folder) {
    if (!folder || !folder.id) return;
    if (_zipJob) { UI.showToast(UI.t('zip_busy')); return; }
    const job = _zipJob = { cancelled: false };
    let prog = _zipProgressToast();
    prog.onCancel(() => { job.cancelled = true; prog.set(UI.t('zip_cancelling')); });
    prog.set(UI.t('zip_preparing'));
    try {
      const { files } = await Drive.listFolderAll(folder.id);
      let songs = files.filter(f => f.isPlayable && !String(f.id || '').startsWith('sd_'));
      if (!songs.length) { prog.remove(); UI.showToast(UI.t('toast_folder_no_songs'), 'error'); return; }
      let total = songs.reduce((s, f) => s + (Number(f.size) || 0), 0);
      if (total > _ZIP_MAX) {
        prog.remove();
        const pick = await _zipLimitDialog(songs, total);
        if (!pick) return;
        songs = pick;
        total = songs.reduce((s, f) => s + (Number(f.size) || 0), 0);
        prog = _zipProgressToast();
        prog.onCancel(() => { job.cancelled = true; prog.set(UI.t('zip_cancelling')); });
      }
      const mb = total ? ` · ${Math.round(total / 1048576)} MB` : '';
      const results = new Array(songs.length);
      let next = 0, done = 0, failed = 0;
      const upd = () => prog.set(UI.t('zip_progress').replace('{n}', done).replace('{total}', songs.length) + mb);
      upd();
      async function worker() {
        while (!job.cancelled && next < songs.length) {
          const i = next++, f = songs[i];
          try {
            let blob = await DB.getCachedBlob(f.id).catch(() => null);
            if (!blob) blob = await Drive.downloadFile(f.id);
            if (job.cancelled) return;
            const crc = _crc32(new Uint8Array(await blob.arrayBuffer()));
            results[i] = { f, blob, crc, size: blob.size };
          } catch (err) { failed++; console.warn('[ZIP] falló', f.name, err); }
          done++; if (!job.cancelled) upd();
        }
      }
      await Promise.all([worker(), worker(), worker()]);
      if (job.cancelled) { prog.remove(); UI.showToast(UI.t('zip_cancelled')); return; }
      const used = new Set(), entries = [];
      for (const r of results) {
        if (!r) continue;
        let nm = _zipSafeName(r.f.name || r.f.displayName, 'cancion'), k = 2;
        const dot = nm.lastIndexOf('.');
        const base = dot > 0 ? nm.slice(0, dot) : nm, ext = dot > 0 ? nm.slice(dot) : '';
        while (used.has(nm.toLowerCase())) nm = `${base} (${k++})${ext}`;
        used.add(nm.toLowerCase());
        entries.push({ name: nm, blob: r.blob, crc: r.crc, size: r.size });
      }
      if (!entries.length) { prog.remove(); UI.showToast(UI.t('zip_error'), 'error'); return; }
      prog.set(UI.t('zip_building'));
      const zip = _buildZipBlob(entries);
      const url = URL.createObjectURL(zip);
      const a = document.createElement('a');
      a.href = url; a.download = _zipSafeName(folder.name, 'Savart') + '.zip'; a.style.display = 'none';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 120000);
      prog.remove();
      UI.showToast(failed
        ? UI.t('zip_done_partial').replace('{n}', entries.length).replace('{f}', failed)
        : UI.t('zip_done').replace('{n}', entries.length), failed ? 'default' : 'success');
    } catch (err) {
      console.error('[ZIP]', err);
      prog.remove();
      UI.showToast(UI.t('zip_error'), 'error');
    } finally {
      _zipJob = null;
    }
  }

  /* ── Bot IA: preferencias, voz y ducking (v3.5.695) ──────────────────────
     Preferencias POR DISPOSITIVO (localStorage): activar el bot, respuestas habladas,
     comandos de voz. El bot habla (speechSynthesis del sistema: sin cuota) solo cuando
     el usuario le habló por voz, y baja la música mientras escucha/habla. */
  // v3.5.702: idioma del bot = idioma de la app (UI.getLanguage); _aiL(es, en) elige el texto
  // v3.5.703: idioma del bot = ajuste propio ('auto' sigue a la app, 'es', 'en'); afecta mensajes, voz y reconocimiento
  function _botLangPref() { try { const v = localStorage.getItem('savart_bot_lang'); return v === 'es' || v === 'en' ? v : 'auto'; } catch (_) { return 'auto'; } }
  const _aiEn = () => {
    const p = _botLangPref();
    if (p !== 'auto') return p === 'en';
    try { return UI.getLanguage() === 'en'; } catch (_) { return false; }
  };
  const _AI_MSG = {
    ai_preparing:         ['Preparando micrófono', 'Getting the microphone ready'],
    ai_listening:         ['Habla ahora', 'Speak now'],
    ai_hearing:           ['Te escucho', 'I’m listening'],
    ai_mic_waiting:       ['Esperando permiso del micrófono', 'Waiting for microphone permission'],
    ai_mic_denied:        ['No pude usar el micrófono — escribe tu consulta', 'Couldn’t use the microphone — type your request'],
    ai_no_speech:         ['No te escuché — habla de nuevo o escribe', 'Didn’t catch that — speak again or type'],
    ai_mic_none:          ['No encontré un micrófono — escribe tu consulta', 'I couldn’t find a microphone — type your request'],
    ai_voice_unsupported: ['Este navegador no ofrece reconocimiento de voz (Brave lo desactiva) — escribe tu consulta', 'This browser doesn’t offer speech recognition (Brave disables it) — type your request'],
  };
  const _aiL  = (es, en) => (_aiEn() ? en : es);
  function _botPref(k) {
    try { const v = localStorage.getItem('savart_bot_' + k); return v === null ? true : v !== '0'; }
    catch (_) { return true; }
  }
  function _botPrefSet(k, on) {
    try { localStorage.setItem('savart_bot_' + k, on ? '1' : '0'); } catch (_) {}
    _applyBotPrefs();
  }
  let _aiVoiceStop = () => {};   // lo reemplaza _initAiSearch (detiene el reconocimiento en curso)
  function _applyBotPrefs() {
    const enabled = _botPref('enabled');
    document.body.classList.toggle('bot-disabled', !enabled);
    document.body.classList.toggle('bot-novoice', !_botPref('voice'));
    if (!enabled) {
      document.getElementById('ai-search-panel')?.classList.remove('open');
      try { _aiVoiceStop(); } catch (_) {}
      _aiStopSpeaking();
    }
    ['speak', 'voice', 'lang', 'color'].forEach(k => document.getElementById('bot-row-' + k)?.classList.toggle('bot-dim', !enabled));
    // v3.5.700: 'micrófono al tocar' solo tiene sentido con el bot y los comandos de voz activos
    document.getElementById('bot-row-automic')?.classList.toggle('bot-dim', !enabled || !_botPref('voice'));
  }
  function _initBotSettings() {
    document.getElementById('bot-color-btn')?.addEventListener('click', () => _openBotColorModal());
    _applyBotColor();
    _applyBotShapeBtn();
    const langSel = document.getElementById('bot-select-lang');
    if (langSel) {
      langSel.value = _botLangPref();
      langSel.addEventListener('change', () => {
        try { localStorage.setItem('savart_bot_lang', langSel.value); } catch (_) {}
        try { _aiVoiceStop(); } catch (_) {}   // el próximo reconocimiento usa el idioma nuevo
        _aiStopSpeaking();
        try { _aiApplyLang(); } catch (_) {}
      });
    }
    [['enabled', 'bot-toggle-enabled'], ['speak', 'bot-toggle-speak'], ['voice', 'bot-toggle-voice'], ['automic', 'bot-toggle-automic']].forEach(([k, id]) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.classList.toggle('on', _botPref(k));
      el.addEventListener('click', () => {
        const on = !el.classList.contains('on');
        el.classList.toggle('on', on);
        _botPrefSet(k, on);
        if (k === 'speak' && !on) _aiStopSpeaking();
        if (k === 'voice' && !on) { try { _aiVoiceStop(); } catch (_) {} }
        if (k === 'voice') _applyBotPrefs();
      });
    });
  }

  // Ducking: baja el volumen del player mientras el bot escucha/habla (con contador para anidar).
  let _aiDuckOrig = null, _aiDuckN = 0, _aiDuckTimer = null;
  function _aiDuck() {
    if (_aiDuckN++ === 0) {
      try { _aiDuckOrig = Player.getVolume(); Player.setVolume(Math.min(_aiDuckOrig, 0.12)); }
      catch (_) { _aiDuckOrig = null; }
    }
    clearTimeout(_aiDuckTimer);
    _aiDuckTimer = setTimeout(() => { _aiDuckN = 1; _aiUnduck(); }, 30000); // seguro: nunca dejar la música baja
  }
  function _aiUnduck() {
    if (_aiDuckN > 0 && --_aiDuckN === 0) {
      clearTimeout(_aiDuckTimer);
      if (_aiDuckOrig != null) { try { Player.setVolume(_aiDuckOrig); } catch (_) {} }
      _aiDuckOrig = null;
    }
  }

  function _aiStopSpeaking() {
    try { if ('speechSynthesis' in window) window.speechSynthesis.cancel(); } catch (_) {}
  }
  function _aiSpeak(text) {
    if (!_botPref('speak') || !('speechSynthesis' in window)) return;
    const clean = String(text || '').replace(/[✦•]/g, '').replace(/\s·\s/g, ', ').replace(/\s+/g, ' ').trim().slice(0, 220);
    if (!clean) return;
    try {
      const synth = window.speechSynthesis;
      synth.cancel();
      const u = new SpeechSynthesisUtterance(clean);
      const en = _aiEn();
      u.lang = en ? 'en-US' : 'es-ES';
      const voices = synth.getVoices() || [];
      const pre = en ? 'en' : 'es';
      const v = voices.find(x => (x.lang || '').toLowerCase() === u.lang.toLowerCase())
             || voices.find(x => (x.lang || '').toLowerCase().startsWith(pre));
      if (v) u.voice = v;
      u.rate = 1.02;
      let ducked = true;
      _aiDuck();
      const done = () => { if (ducked) { ducked = false; _aiUnduck(); } };
      u.onend = done; u.onerror = done;
      setTimeout(done, 20000);
      synth.speak(u);
    } catch (_) {}
  }

  function _aiApplyLang() {
    const set = (id, es, en) => { const el = document.getElementById(id); if (el) { el.setAttribute('aria-label', _aiL(es, en)); if (el.hasAttribute('title')) el.title = _aiL(es, en); } };
    set('ai-search-trigger', 'Búsqueda con IA', 'AI search');
    set('ai-search-mic', 'Micrófono', 'Microphone');
    set('ai-search-send', 'Buscar', 'Search');
    const inp = document.getElementById('ai-search-input');
    if (inp) inp.placeholder = _aiL('¿Qué quieres escuchar?', 'What do you want to hear?');
  }

  function _initAiSearch() {
    const floatEl  = document.getElementById('ai-search-float');
    const trigger  = document.getElementById('ai-search-trigger');
    const panel    = document.getElementById('ai-search-panel');
    const inputEl  = document.getElementById('ai-search-input');
    const sendBtn  = document.getElementById('ai-search-send');
    const micBtn   = document.getElementById('ai-search-mic');
    if (!floatEl || !trigger) return;

    _initAiBot(trigger);

    // Restore saved position
    try {
      const pos = JSON.parse(localStorage.getItem('savart_ai_pos') || 'null');
      if (pos && pos.x != null && pos.y != null) {
        floatEl.style.right  = 'auto';
        floatEl.style.bottom = 'auto';
        floatEl.style.left   = Math.min(pos.x, window.innerWidth  - 80) + 'px';
        floatEl.style.top    = Math.min(pos.y, window.innerHeight - 60) + 'px';
      }
    } catch (_) {}

    // ── Drag logic ──────────────────────────────────────────
    let _dragStart = null, _didDrag = false;

    trigger.addEventListener('pointerdown', e => {
      e.preventDefault();
      trigger.setPointerCapture(e.pointerId);
      _didDrag = false;
      const rect = floatEl.getBoundingClientRect();
      _dragStart = { px: e.clientX, py: e.clientY, ex: rect.left, ey: rect.top };
      trigger.addEventListener('pointermove', _onDragMove);
      trigger.addEventListener('pointerup',   _onDragEnd, { once: true });
    });

    function _onDragMove(e) {
      const dx = e.clientX - _dragStart.px;
      const dy = e.clientY - _dragStart.py;
      if (!_didDrag && Math.hypot(dx, dy) < 5) return;
      _didDrag = true;
      const W = window.innerWidth, H = window.innerHeight;
      const bw = floatEl.offsetWidth, bh = floatEl.offsetHeight;
      const nx = Math.max(8, Math.min(W - bw - 8, _dragStart.ex + dx));
      const ny = Math.max(8, Math.min(H - bh - 8, _dragStart.ey + dy));
      floatEl.style.right  = 'auto';
      floatEl.style.bottom = 'auto';
      floatEl.style.left   = nx + 'px';
      floatEl.style.top    = ny + 'px';
      // Si el panel está abierto mientras se arrastra, que lo siga en vivo.
      if (panel.classList.contains('open')) _positionAiPanel();
    }

    function _onDragEnd() {
      trigger.removeEventListener('pointermove', _onDragMove);
      if (_didDrag) {
        const r = floatEl.getBoundingClientRect();
        try { localStorage.setItem('savart_ai_pos', JSON.stringify({ x: r.left, y: r.top })); } catch (_) {}
      } else {
        // Click: toggle panel
        const isOpen = panel.classList.toggle('open');
        if (isOpen) {
          _aiBotForce('happy', 1800);   // v3.5.707: al tocarlo se pone feliz y muestra la ventana
          _positionAiPanel();
          // v3.5.695: tocar el bot activa el micrófono de una vez (el toque es el gesto que
          // el navegador exige). Si no hay voz disponible → teclado como antes.
          // v3.5.700: solo si el ajuste 'Micrófono al tocar el bot' está activo; si no, se usa el botón 🎤 del panel
          if (_voiceOn() && _botPref('automic') && _startListening()) { /* escuchando: sin abrir el teclado */ }
          else setTimeout(() => inputEl?.focus(), 50);
        } else {
          _stopListening();
        }
      }
    }

    // Posiciona el panel (position:fixed) SIEMPRE arriba o abajo del botón
    // (nunca a los lados) — así el botón queda siempre visible, sin importar
    // qué tan ancho sea el panel vs. la pantalla. Se llama al abrir, al
    // arrastrar (en vivo) y en resize, así el panel siempre sigue al botón
    // donde sea que lo muevas.
    // (Antes probaba izquierda/derecha primero y cuando ninguno cabía —panel
    // de 300px casi tan ancho como la pantalla— el clamp horizontal podía
    // terminar tapando el botón. Ahora es siempre vertical: se elige arriba
    // o abajo según cuál tenga más espacio, y el clamp solo actúa en horizontal,
    // que nunca se superpone con el botón.)
    function _positionAiPanel() {
      const margin = 8, gap = 10;
      const tr = trigger.getBoundingClientRect();
      const pw = panel.offsetWidth  || 300;
      const ph = panel.offsetHeight || 160;
      const W = window.innerWidth, H = window.innerHeight;

      const spaceAbove = tr.top - margin;
      const spaceBelow = H - tr.bottom - margin;
      const top = (spaceAbove >= ph + gap || spaceAbove >= spaceBelow)
        ? tr.top - gap - ph
        : tr.bottom + gap;

      let left = tr.left + tr.width / 2 - pw / 2; // centrado horizontal con el botón
      left = Math.max(margin, Math.min(W - pw - margin, left));

      panel.style.left = left + 'px';
      panel.style.top  = Math.max(margin, top) + 'px';
    }
    window.addEventListener('resize', () => { if (panel.classList.contains('open')) _positionAiPanel(); });

    // Close on click outside
    document.addEventListener('click', e => {
      if (!floatEl.contains(e.target)) { panel.classList.remove('open'); _stopListening(); }
    });

    // Send
    sendBtn?.addEventListener('click', () => {
      if (panel.classList.contains('is-thinking')) return;
      const q = inputEl?.value?.trim();
      if (q) _handleAiQuery(q);
    });
    // v3.5.707: mientras se escribe, el personaje mira hacia la ventana (abajo si está debajo, arriba si está encima)
    inputEl?.addEventListener('input', () => {
      if (!_aiBotChar) return;
      const below = panel.getBoundingClientRect().top > trigger.getBoundingClientRect().top;
      _aiBotChar.gaze(below ? 'down' : 'up');
    });
    inputEl?.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        if (panel.classList.contains('is-thinking')) return;
        const q = inputEl.value.trim(); if (q) _handleAiQuery(q);
      }
    });

    // v3.5.702: mientras el bot piensa, el cuadro de texto se ve deshabilitado (texto gris, solo lectura).
    // Se deriva de la clase del estado ('thinking' y no 'listening'); se suelta sola a los 25 s por seguridad.
    const _stEl = document.getElementById('ai-search-status');
    if (_stEl && window.MutationObserver) {
      let _lockTimer = null;
      const _syncLock = () => {
        const busy = _stEl.classList.contains('thinking') && !_stEl.classList.contains('listening');
        panel.classList.toggle('is-thinking', busy);
        if (inputEl) inputEl.readOnly = busy;
        clearTimeout(_lockTimer);
        if (busy) _lockTimer = setTimeout(() => { panel.classList.remove('is-thinking'); if (inputEl) inputEl.readOnly = false; }, 25000);
      };
      new MutationObserver(_syncLock).observe(_stEl, { attributes: true, attributeFilter: ['class'] });
    }

    // Textos del panel según el idioma de la app (placeholder por data-i18n-placeholder)
    _aiApplyLang();

    // ── Voz (Web Speech API) ────────────────────────────────
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    let _rec = null;           // reconocimiento en curso
    let _srBroken = false;     // el motor falló (permiso/red, p. ej. Brave) → no auto-iniciar más esta sesión
    const _voiceOn = () => !!SR && _botPref('voice') && !_srBroken;
    const _setStatusMsg = (key, fallback, cls = 'empty') => {
      const st = document.getElementById('ai-search-status');
      if (!st) return;
      st.className = 'ai-search-status ' + cls + (key === 'ai_listening' || key === 'ai_mic_waiting' || key === 'ai_preparing' || key === 'ai_hearing' ? ' listening' : '');
      const _m = _AI_MSG[key];
      st.textContent = '✦ ' + (_m ? _aiL(_m[0], _m[1]) : (UI.t(key) || fallback));
    };
    let _micOk = false;        // permiso de micrófono ya confirmado en esta sesión
    let _startToken = 0;       // invalida un arranque pendiente (esperando el permiso) si se cierra/cancela
    function _stopListening() {
      _startToken++;
      const r = _rec; _rec = null;
      micBtn?.classList.remove('listening');
      if (r) { try { r.abort(); } catch (_) {} _aiUnduck(); }
    }
    _aiVoiceStop = _stopListening;

    // v3.5.698: el permiso del micrófono se pide ANTES y se espera a que el usuario decida.
    // Antes se arrancaba el reconocimiento con el aviso de permiso abierto y el bot mostraba
    // el error sin esperar. Además se distingue "sin permiso" de "este navegador no tiene
    // motor de voz" (Brave lo desactiva → error 'network').
    function _startListening() {
      if (!SR || _rec) return false;
      const token = ++_startToken;
      micBtn?.classList.add('listening');
      _aiStopSpeaking(); // que el micrófono no oiga al bot
      _setStatusMsg('ai_preparing', 'Preparando micrófono', 'thinking'); // feedback inmediato (antes había un hueco sin nada)
      (async () => {
        // v3.5.706: si el permiso ya está concedido no se pide otra vez (getUserMedia tardaba cientos de ms en cada toque)
        if (!_micOk) {
          try { const pm = await navigator.permissions?.query({ name: 'microphone' }); if (pm?.state === 'granted') _micOk = true; } catch (_) {}
        }
        if (token !== _startToken) return;
        if (!_micOk && navigator.mediaDevices?.getUserMedia) {
          _setStatusMsg('ai_mic_waiting', 'Esperando permiso del micrófono…', 'thinking');
          try {
            const s = await navigator.mediaDevices.getUserMedia({ audio: true });
            s.getTracks().forEach(t => t.stop());
            _micOk = true;
          } catch (e) {
            if (token !== _startToken) return;
            micBtn?.classList.remove('listening');
            if (e?.name === 'NotFoundError' || e?.name === 'DevicesNotFoundError') _setStatusMsg('ai_mic_none', 'No encontré un micrófono — escribe tu consulta', 'error');
            else _setStatusMsg('ai_mic_denied', 'No pude usar el micrófono — escribe tu consulta', 'error');
            setTimeout(() => inputEl?.focus(), 50);
            return;
          }
          if (token !== _startToken) return; // el usuario cerró el bot mientras decidía
        }
        _beginRecognition(token);
      })();
      return true;
    }
    function _beginRecognition(token) {
      let rec;
      try { rec = new SR(); } catch (_) { micBtn?.classList.remove('listening'); setTimeout(() => inputEl?.focus(), 50); return; }
      rec.lang = _aiEn() ? 'en-US' : 'es-ES';
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      let gotResult = false, failed = false;
      const _stEl2 = () => document.getElementById('ai-search-status');
      rec.onaudiostart = () => {   // el micrófono ya está capturando → ahora sí "Habla ahora" + barritas quietas
        if (_rec !== rec) return;
        _setStatusMsg('ai_listening', 'Habla ahora', 'thinking');
        _stEl2()?.classList.add('ready');
      };
      rec.onspeechstart = () => {  // detectó voz → barritas en movimiento
        if (_rec !== rec) return;
        _setStatusMsg('ai_hearing', 'Te escucho', 'thinking');
        const s = _stEl2(); s?.classList.add('ready'); s?.classList.add('hearing');
      };
      rec.onspeechend = () => { _stEl2()?.classList.remove('hearing'); };
      rec.onresult = ev => {
        gotResult = true;
        const q = ev.results[0][0].transcript;
        if (inputEl) inputEl.value = q;
        _handleAiQuery(q, { viaVoice: true });
      };
      rec.onerror = ev => {
        failed = true;
        const err = ev?.error;
        if (err === 'aborted') return;
        if (err === 'no-speech') _setStatusMsg('ai_no_speech', 'No te escuché — habla de nuevo o escribe');
        else if (err === 'network' || err === 'service-not-allowed') {
          _srBroken = true; // el navegador no tiene motor de voz (Brave) → texto directo la próxima vez
          _setStatusMsg('ai_voice_unsupported', 'Este navegador no ofrece reconocimiento de voz — escribe tu consulta', 'error');
        } else if (err === 'audio-capture') _setStatusMsg('ai_mic_none', 'No encontré un micrófono — escribe tu consulta', 'error');
        else _setStatusMsg('ai_mic_denied', 'No pude usar el micrófono — escribe tu consulta', 'error');
        setTimeout(() => inputEl?.focus(), 50);
      };
      rec.onend = () => {
        if (_rec === rec) { _rec = null; _aiUnduck(); }
        micBtn?.classList.remove('listening');
        if (!gotResult && !failed) setTimeout(() => inputEl?.focus(), 50); // se cerró sin oír nada → teclado
      };
      _rec = rec;
      _aiDuck(); // bajar la música para poder oírte
      try { rec.start(); }
      catch (_) { _rec = null; micBtn?.classList.remove('listening'); _aiUnduck(); setTimeout(() => inputEl?.focus(), 50); return; }
    }
    if (!SR) {
      if (micBtn) micBtn.style.display = 'none';
    } else {
      micBtn?.addEventListener('click', () => {
        if (_rec) { _stopListening(); return; }
        _srBroken = false; // intento manual: reintenta aunque antes haya fallado
        _startListening();
      });
    }
  }

  // Memoria corta de sesión del bot IA (v3.5.673): últimos turnos { q, r, t } para que
  // "pon más de eso" / "sin baladas" funcionen. Solo en memoria; caduca tras 15 min sin uso.
  let _aiHistory = [];
  const _AI_HISTORY_MAX = 3;
  const _AI_HISTORY_TTL_MS = 15 * 60 * 1000;

  // ── Bot IA · "éxitos" (v3.5.691) ──────────────────────────────────────────
  // El Worker (Gemini + búsqueda web) devuelve [{artist,title}] de lo que es popular
  // AHORA; acá cada uno se busca en YouTube (Soundrop) y se agrega al queue SIN repetir:
  //   · no repite entre sí (mismo video o misma canción dos veces en la lista),
  //   · no repite lo que YA está en el queue (por videoId o por título+artista).
  // Interruptor: poner AI_HITS_ENABLED=false vuelve al comportamiento anterior (búsqueda
  // por términos en Soundrop). Para revertir del todo: ver _backups/pre-3.5.691-hits.
  const AI_HITS_ENABLED = true;
  // Pedido EXPLÍCITO de buscar en YouTube/Internet (v3.5.694) — red de seguridad por si Gemini no marca useSoundrop.
  const _AI_YT_RE = /\b(yt|ye\s*te|you\s*tube|youtube|internet|la\s+web|sound\s*drop|soundrop)\b/i;
  const _HITS_CACHE_KEY = 'savart_hits_cache';
  const _HITS_CACHE_TTL = 7 * 24 * 3600 * 1000;
  const _HITS_CACHE_MAX = 300;
  let _aiHitsRun = 0; // token: una consulta nueva cancela la carga en curso

  function _hitsCacheLoad() {
    try { return JSON.parse(localStorage.getItem(_HITS_CACHE_KEY) || '{}') || {}; } catch (_) { return {}; }
  }
  function _hitsCacheSave(map) {
    try {
      const keys = Object.keys(map);
      if (keys.length > _HITS_CACHE_MAX) {
        keys.sort((x, y) => (map[x].t || 0) - (map[y].t || 0))
            .slice(0, keys.length - _HITS_CACHE_MAX).forEach(k => delete map[k]);
      }
      localStorage.setItem(_HITS_CACHE_KEY, JSON.stringify(map));
    } catch (_) {}
  }

  /** Primer artista de "Bad Bunny, Feid" / "A & B" / "A feat. B" / "A x B". */
  function _hitFirstArtist(artist) {
    return String(artist || '').split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bx\b|\by\b|\bcon\b)\s*/i)[0].trim() || String(artist || '');
  }

  /** Elige el mejor video de los resultados de YouTube para { artist, title } (o null). */
  function _pickHitResult(results, hit) {
    const a1 = _hitFirstArtist(hit.artist);
    const BAD = /karaoke|\bcover\b|instrumental|reaction|reacci[oó]n|tutorial|nightcore|sped ?up|slowed|8d audio|tribute|tributo|\bmix\b|en vivo|\blive\b|letra|lyrics?\b/i;
    const wantsBad = BAD.test(hit.title);
    let best = null, bestScore = 0;
    for (const r of results || []) {
      const name = r.name || r.displayName || '';
      const tScore = _fuzzyScore(hit.title, name, false);
      if (tScore < 0.6) continue;
      const aScore = _fuzzyScore(a1, `${name} ${r.channelTitle || ''}`, false);
      if (aScore < 0.3) continue;
      let sc = tScore * 2 + aScore;
      if (/official|oficial|audio/i.test(name)) sc += 0.2;
      if (!wantsBad && BAD.test(name)) sc -= 1;
      const d = r.durationSec || 0;
      if (d && (d < 60 || d > 600)) sc -= 1.2; // clips cortos o mixes largos
      if (sc > bestScore) { bestScore = sc; best = r; }
    }
    return bestScore >= 1.5 ? best : null;
  }

  /** ¿Esta canción pedida ya está en la lista de items (queue)? */
  function _hitInItems(hit, items) {
    const a1 = _hitFirstArtist(hit.artist);
    return items.some(it => {
      const name = `${it.name || ''} ${it.displayName || ''}`;
      return _fuzzyScore(hit.title, name, false) >= 0.99 &&
             _fuzzyScore(a1, `${name} ${it.artist || ''} ${it.channelTitle || ''}`, false) >= 0.3;
    });
  }

  /**
   * Resuelve los éxitos en YouTube y los agrega al queue (o los reproduce si no suena nada).
   * @param {{songs:{artist:string,title:string}[], explanation?:string}} data  respuesta del worker
   * @param {(msg:string, cls?:string)=>void} setStatus
   * @param {HTMLInputElement|null} inputEl
   */
  async function _aiLoadHits(data, setStatus, inputEl) {
    const run = ++_aiHitsRun;
    // Cada búsqueda en YouTube cuesta 100 de cuota: tope de 20 (30 si el usuario pidió una cantidad concreta)
    const hits = data.songs.slice(0, data.limit ? 30 : 20);
    const expl = data.explanation || _aiL('Éxitos', 'Hits');
    const cache = _hitsCacheLoad();
    const now = Date.now();

    const playing = _aiKeepCurrent();
    // Si ya suena algo → se AGREGA al final sin interrumpir. Si no suena nada → la primera
    // que se resuelva arranca la reproducción y el resto se agrega detrás.
    let started = playing;
    const have = new Set();   // videoIds ya puestos (queue previa + esta tanda)
    const seenHit = new Set();
    let existing = [];
    if (playing) {
      existing = Player.getQueue().queue || [];
      existing.forEach(it => { if (it.videoId) have.add(it.videoId); if (it.id) have.add(it.id); });
    }
    let added = 0, dups = 0, missing = 0, quotaOut = false;
    const addedItems = [];

    const resolveOne = async (hit) => {
      const ck = norm(hit.title) + '|' + norm(_hitFirstArtist(hit.artist));
      const c = cache[ck];
      if (c && (now - (c.t || 0)) < _HITS_CACHE_TTL && c.s) return c.s;
      const res = await Soundrop.search(`${hit.artist} ${hit.title}`, 8);
      const pick = _pickHitResult(res, hit);
      if (pick) { cache[ck] = { t: now, s: pick }; }
      return pick;
    };

    let idx = 0;
    const worker = async () => {
      while (idx < hits.length && run === _aiHitsRun && !quotaOut) {
        const i = idx++;
        const hit = hits[i];
        const hk = norm(hit.title) + '|' + norm(_hitFirstArtist(hit.artist));
        if (seenHit.has(hk)) { dups++; continue; }
        seenHit.add(hk);
        if (existing.length && _hitInItems(hit, existing)) { dups++; continue; }
        let song = null;
        try { song = await resolveOne(hit); }
        catch (e) {
          if (/\b(403|429)\b/.test(String(e?.message))) { quotaOut = true; break; }
        }
        if (run !== _aiHitsRun) return;
        if (!song) { missing++; continue; }
        if (have.has(song.videoId) || have.has(song.id) || _hitInItems(hit, addedItems)) { dups++; continue; }
        have.add(song.videoId); have.add(song.id);
        addedItems.push(song);
        if (!started) {
          started = true;
          _radioModeActive = false;
          Player.setQueue([song], 0);
        } else {
          Player.appendToQueue([song]);
        }
        added++;
        setStatus(`✦ ${expl} · ${added} ${_aiL('agregadas', 'added')} (${Math.min(idx, hits.length)}/${hits.length})`, 'thinking');
      }
    };
    setStatus(`✦ ${expl} · ${_aiL(`buscando ${hits.length} canciones en YouTube`, `searching ${hits.length} songs on YouTube`)}`, 'thinking');
    await Promise.all([worker(), worker(), worker()]);
    if (run !== _aiHitsRun) return; // llegó otra consulta: ella maneja el estado
    _hitsCacheSave(cache);

    if (!added) {
      _aiBotForce('sad', 2600);
      setStatus(quotaOut
        ? _aiL('✦ Se agotó la cuota diaria de YouTube. Prueba mañana.', '✦ YouTube’s daily quota is used up. Try again tomorrow.')
        : _aiL('✦ No logré encontrar esas canciones en YouTube', '✦ I couldn’t find those songs on YouTube'), quotaOut ? 'error' : 'empty');
      return;
    }
    if (inputEl) inputEl.value = '';
    const extra = [];
    if (dups)    extra.push(_aiL(`${dups} ya estaban`, `${dups} already in queue`));
    if (missing) extra.push(_aiL(`${missing} sin resultado`, `${missing} not found`));
    if (quotaOut) extra.push(_aiL('cuota de YouTube agotada', 'YouTube quota used up'));
    setStatus(`✦ ${expl} · ${added} ${playing ? _aiL('agregadas al queue', 'added to the queue') : _aiL('en cola', 'queued')}${extra.length ? ' (' + extra.join(', ') + ')' : ''}`, 'found');
    _aiBotForce('happy', 2600);
    const _chips1 = _aiShowChips('save', '', expl);
    setTimeout(() => document.getElementById('ai-search-panel')?.classList.remove('open'), _chips1 ? 12000 : 2600);
  }

  /**
   * "Éxitos de <artista>" (v3.5.693): el Worker trajo de la web los títulos más conocidos del
   * artista; acá se buscan en la BIBLIOTECA (metadatos locales primero, luego Drive) y se
   * cargan al queue en orden de popularidad, sin repetir. Lo que no está en Drive se ofrece
   * buscarlo en YouTube. Sin cuota de YouTube.
   */
  async function _aiLoadArtistHits(data, statusEl, setStatus, inputEl) {
    const run = ++_aiHitsRun;
    const hits = data.songs.slice(0, 100);
    const expl = data.explanation || _aiL('Éxitos', 'Hits');
    setStatus(`✦ ${expl} · ${_aiL('buscándolas en tu biblioteca', 'looking them up in your library')}`, 'thinking');

    const ctx = await _buildSearchCtx();
    const AUDIO_RE = /\.(mp3|m4a|flac|wav|ogg|opus|aac|wma)$/i;
    const _hn = s => _searchNorm(s).replace(/[^a-z0-9ñ ]+/g, ' ').replace(/\s+/g, ' ').trim();
    const BAD = /karaoke|\bcover\b|instrumental|tribute|tributo|\bmix\b|en vivo|\blive\b|remix|nightcore|sped ?up|slowed/i;
    const lib = [];
    for (const m of ctx.byId.values()) {
      const nm = m?.name || m?.displayName || '';
      if (!nm || !(AUDIO_RE.test(nm) || /^audio\//.test(m.mimeType || ''))) continue;
      lib.push({ m, baseN: _hn(nm.replace(/\.[^.]+$/, '')), dispN: _hn(m.displayName || '') });
    }
    const mkItem = m => ({
      id: m.id, name: m.name || m.displayName, displayName: m.displayName || m.name,
      mimeType: m.mimeType || 'audio/mpeg', parents: m.folderId ? [m.folderId] : [],
      thumbnailUrl: m.thumbnailUrl || null, isFolder: false, isAudio: true, isPlayable: true,
      size: m.size || 0, durationMs: (m.durationSec || 0) * 1000, appProperties: null,
    });
    // Título "núcleo": sin paréntesis/corchetes ni sufijos " - Remastered" (el archivo rara vez los trae)
    const coreOf = t => (String(t).replace(/[\(\[][^\)\]]*[\)\]]/g, ' ').replace(/\s+-\s+.*$/, '').replace(/\s+/g, ' ').trim()) || String(t);

    const scoreCand = (item, hit, core) => {
      const base = (item.name || item.displayName || '').replace(/\.[^.]+$/, '');
      const tScore = Math.max(_fuzzyScore(core, base, false), _fuzzyScore(core, item.displayName || '', false));
      if (tScore < 0.85) return 0;
      const a1 = _hitFirstArtist(hit.artist);
      const aScore = _fuzzyScore(a1, `${base} ${_searchExtras(item, ctx)}`, false);
      if (aScore < 0.5) return 0;
      let sc = tScore * 2 + aScore;
      if (BAD.test(base) && !BAD.test(hit.title)) sc -= 1;
      return sc;
    };

    const matchOne = async (hit) => {
      const core = coreOf(hit.title), coreN = _hn(core);
      if (!coreN) return null;
      let best = null, bestSc = 0;
      // 1) Biblioteca local (metadatos ya escaneados): título como palabras completas
      const needle = ` ${coreN} `;
      for (const e of lib) {
        if (!(` ${e.baseN} `.includes(needle) || (e.dispN && ` ${e.dispN} `.includes(needle)))) continue;
        const item = mkItem(e.m);
        const sc = scoreCand(item, hit, core);
        if (sc > bestSc) { bestSc = sc; best = item; }
      }
      if (best) return best;
      // 2) Drive (tolera acentos/typos con el mismo ranking del buscador)
      try {
        const r = await Drive.searchFiles(core).then(_filterSearchToRoot).then(res => _fuzzyRank(core, res, ctx));
        for (const f of (r.files || [])) {
          if (f.isFolder || !(AUDIO_RE.test(f.name || '') || /^audio\//.test(f.mimeType || ''))) continue;
          const sc = scoreCand(f, hit, core);
          if (sc > bestSc) { bestSc = sc; best = f; }
        }
      } catch (_) {}
      return best;
    };

    const results = new Array(hits.length).fill(null);
    let next = 0, done = 0;
    const worker = async () => {
      while (next < hits.length && run === _aiHitsRun) {
        const i = next++;
        try { results[i] = await matchOne(hits[i]); } catch (_) {}
        done++;
        setStatus(`✦ ${expl} · ${_aiL('buscándolas en tu biblioteca', 'looking them up in your library')} ${done}/${hits.length}`, 'thinking');
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    if (run !== _aiHitsRun) return;

    // Ordenadas por popularidad (orden de la lista), sin repetir archivo
    const seenIds = new Set();
    const found = [], missing = [];
    hits.forEach((h, i) => {
      const it = results[i];
      if (it && !seenIds.has(it.id)) { seenIds.add(it.id); found.push(it); }
      else if (!it) missing.push(h);
    });

    // v3.5.705 — 2ª pasada (solo éxitos de género/época): además de los títulos exactos, se suman canciones
    // de tu biblioteca de los MISMOS ARTISTAS de la lista (máx. 5 por artista, 60 en total), después de los
    // éxitos exactos y sin repetir. Así "éxitos salsa 90s" rinde aunque no tengas los títulos puntuales.
    const extras = [];
    if (data.intent === 'hits') {
      const want = new Set();
      for (const h of hits) {
        String(h.artist || '').split(/\s*(?:,|&|\bfeat\.?|\bft\.?|\bx\b|\by\b|\bcon\b)\s*/i)
          .map(_hn).filter(x => x.length >= 4).forEach(x => want.add(x));
      }
      const titleKey = it => _hn(cleanTitle(it.name || it.displayName || ''));
      const taken = new Set(found.map(it => it.id));
      const seenT = new Set(found.map(titleKey).filter(Boolean));
      const byArtist = new Map();
      for (const e of lib) {
        const m = e.m;
        if (taken.has(m.id)) continue;
        const an = _hn([m.artist, m.albumArtist].filter(Boolean).join(' '));
        if (!an) continue;
        let hitA = null;
        for (const w of want) { if ((' ' + an + ' ').includes(' ' + w + ' ')) { hitA = w; break; } }
        if (!hitA) continue;
        if (BAD.test(m.name || m.displayName || '')) continue;
        if (!byArtist.has(hitA)) byArtist.set(hitA, []);
        byArtist.get(hitA).push(m);
      }
      const groups = [...byArtist.values()].map(g => {
        const out = [], used = new Set();
        for (const m of g.sort(() => Math.random() - 0.5)) {
          const it = mkItem(m), k = titleKey(it);
          if (k && (seenT.has(k) || used.has(k))) continue;
          if (k) used.add(k);
          out.push(it);
          if (out.length >= 5) break;
        }
        return out;
      }).filter(g => g.length).sort(() => Math.random() - 0.5);
      // Intercalado (1 de cada artista por ronda) para que no suenen 5 seguidas del mismo
      for (let r = 0; r < 5 && extras.length < 60; r++) {
        for (const g of groups) {
          if (g[r] && extras.length < 60) {
            const k = titleKey(g[r]);
            if (k && seenT.has(k)) continue;
            if (k) seenT.add(k);
            extras.push(g[r]);
          }
        }
      }
    }
    const queueList = found.concat(extras);

    const offerYt = () => {
      if (!missing.length || typeof Soundrop === 'undefined' || !statusEl) return false;
      statusEl.className = 'ai-search-status found';
      statusEl.textContent = '';
      const msg = document.createElement('span');
      msg.textContent = _aiL(`✦ ${found.length} de ${hits.length} en tu biblioteca. ¿Busco las ${missing.length} que faltan en YouTube? `, `✦ ${found.length} of ${hits.length} in your library. Search the ${missing.length} missing ones on YouTube? `);
      const mkBtn = (label, onClick) => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'ai-status-btn'; b.textContent = label;
        b.addEventListener('click', onClick);
        return b;
      };
      statusEl.append(
        msg,
        mkBtn(_aiL('Sí', 'Yes'), () => _aiLoadHits({ songs: missing, explanation: expl }, setStatus, inputEl)),
        mkBtn('No', () => setStatus(`✦ ${expl} · ${_aiL(`${found.length} de ${hits.length} en tu biblioteca`, `${found.length} of ${hits.length} in your library`)}`, 'found')),
      );
      return true;
    };

    if (!queueList.length) {
      _aiBotForce('sad', 2600);
      if (!offerYt()) setStatus(_aiL('✦ No encontré esas canciones en tu biblioteca', '✦ I couldn’t find those songs in your library'), 'empty');
      return;
    }

    const playing = _aiKeepCurrent();
    let toAdd = queueList;
    if (playing) {
      // Suena algo → se agregan al final sin interrumpir y sin repetir lo que ya está en el queue
      const inQueue = new Set((Player.getQueue().queue || []).map(it => it.id));
      toAdd = queueList.filter(it => !inQueue.has(it.id));
      if (toAdd.length) Player.appendToQueue(toAdd);
    } else {
      _radioModeActive = false;
      Player.setQueue(queueList, 0);
    }
    if (inputEl) inputEl.value = '';
    _aiBotForce('happy', 2600);
    const dupN = queueList.length - toAdd.length;
    const exTail = extras.length ? _aiL(` · ${found.length} éxitos + ${extras.length} más de los mismos artistas`, ` · ${found.length} hits + ${extras.length} more by the same artists`) : '';
    const tail = exTail + (dupN ? _aiL(` (${dupN} ya estaban)`, ` (${dupN} already in queue)`) : '');
    if (!offerYt()) {
      setStatus(`✦ ${expl} · ${toAdd.length} ${playing ? _aiL('agregadas al queue', 'added to the queue') : _aiL('en cola', 'queued')}${tail}`, 'found');
      const _chips2 = _aiShowChips('save', '', expl);
      setTimeout(() => document.getElementById('ai-search-panel')?.classList.remove('open'), _chips2 ? 12000 : 2600);
    }
  }

  /**
   * Emisoras de radio por voz/texto (v3.5.696). Catálogo = RadioStations.STATIONS (local, sin cuota).
   * Coincidencia tolerante (acentos, typos), números exactos ("103", "88.2"), favoritas primero.
   */
  // v3.5.743 — "agrega / llena la cola / sin detener lo que suena": el pedido se SUMA al final
  // del queue y la canción actual sigue (antes, "canciones de X" reemplazaba el queue y saltaba).
  const _AI_APPEND_RE = /\b(?:agreg\w*|a[nñ]ad\w*|sum[aá](?:r|le|las|los)?|llen[aeá]\w*|encol\w*|met[eé](?:le|las|los)?|add|append)\b|\bqueue\s+up\b|a\s+la\s+cola|al\s+(?:queue|final)|en\s+(?:la\s+cola|el\s+queue)|sin\s+(?:detener|parar|interrumpir|cortar|quitar)|no\s+(?:detengas|pares|interrumpas|cortes|quites)|without\s+(?:stopping|interrupting)|don'?t\s+stop/i;
  let _aiWantAppend = false;
  /** ¿Hay que respetar lo que suena (agregar al final) en vez de reemplazar el queue? */
  function _aiKeepCurrent() {
    if ((typeof Player.isPlaying === 'function') && Player.isPlaying()) return true;
    return _aiWantAppend && !!Player.getCurrentTrack?.();
  }

  const _AI_RADIO_RE = /\b(sintoniz\w*|emisoras?|estaci[oó]n(?:es)? de radio|dial|tune\s+(?:in|to)|radio\s+stations?)\b/i;
  const _STATION_FILL = /\b(pon|pone|ponme|poner|ponla|ponlo|sintoniza|sintonizar|sintonizame|sintonízame|quiero|quisiera|escuchar|escucha|oir|oír|la|el|las|los|una|un|emisora|emisoras|estacion|estación|estaciones|de|del|radio|fm|am|en|por|favor|dial|frecuencia|me|que|suene|al|a|mi|tune|play|put|listen|to|the|station|stations|please|can|you|i|want|on|in)\b/gi;
  function _stationCore(str) {
    return _searchNorm(str).replace(/[.\-_\/,:;]+/g, ' ').replace(_STATION_FILL, ' ').replace(/\s+/g, ' ').trim();
  }

  async function _aiTryStation(text, statusEl, setStatus, inputEl) {
    const catalog = (typeof RadioStations !== 'undefined') ? RadioStations.STATIONS : [];
    if (!catalog.length) return false;
    const qCore = _stationCore(text);
    if (!qCore) return false;
    const qTokens = qCore.split(' ');
    const qNums = qTokens.filter(t => /^\d+$/.test(t));
    let favs = new Set();
    try { favs = new Set(Object.keys((await DB.getState('radioFavoritesMeta')) || {})); } catch (_) {}

    const scored = [];
    for (const st of catalog) {
      let sCore = _stationCore(st.name);
      if (!sCore) sCore = _searchNorm(st.name).replace(/[.\-_\/]+/g, ' ').trim();
      const sTokens = sCore.split(' ');
      if (qNums.length && !qNums.every(n => sTokens.includes(n))) continue; // "103" ≠ "1030"
      const sc = _fuzzyScore(qCore, sCore, false);
      if (sc >= 0.8) scored.push({ st, sc: sc + (sCore === qCore ? 0.2 : 0) + (favs.has(st.id) ? 0.03 : 0), len: sCore.length });
    }
    if (!scored.length) return false;
    scored.sort((x, y) => (y.sc - x.sc) || (x.len - y.len));
    // Género ("una emisora de jazz": 4+ empatadas) → una al azar; pocas empatadas → la de nombre más corto
    const top = scored[0].sc;
    const tied = scored.filter(x => x.sc >= top - 0.001);
    const pick = tied.length >= 4 && !qNums.length ? tied[Math.floor(Math.random() * tied.length)] : scored[0];
    const alts = scored.filter(x => x.st.id !== pick.st.id && x.sc >= top - 0.12).slice(0, 2);

    onRadioStationClick(pick.st);
    if (inputEl) inputEl.value = '';
    _aiBotForce('happy', 2600);
    const label = pick.st.name + (pick.st.city ? ` (${pick.st.city})` : '');
    setStatus(`✦ ${_aiL('Sintonizando', 'Tuning in to')} ${label}`, 'found');
    if (alts.length && statusEl) {
      const sp = document.createElement('span');
      sp.textContent = _aiL(' · ¿Otra? ', ' · Another one? ');
      statusEl.appendChild(sp);
      alts.forEach(x => {
        const b = document.createElement('button');
        b.type = 'button'; b.className = 'ai-status-btn'; b.textContent = x.st.name;
        b.addEventListener('click', () => {
          onRadioStationClick(x.st);
          setStatus(`✦ ${_aiL('Sintonizando', 'Tuning in to')} ${x.st.name}`, 'found');
        });
        statusEl.appendChild(b);
      });
    } else {
      setTimeout(() => document.getElementById('ai-search-panel')?.classList.remove('open'), 2600);
    }
    return true;
  }

  /* ── Bot IA: comandos locales + sugerencias rápidas (v3.5.697) ───────────────────────
     Los comandos simples se resuelven SIN llamar a Gemini (instantáneo, sin cuota, offline):
     control del player, "lo que suena ahora", agregar a playlist/favoritos, temporizador, EQ.
     Solo se activan si TODA la frase es el comando (no confunde "pon la siguiente de Shakira"). */
  const _cmdNorm = q => _searchNorm(q).replace(/[¿?¡!.,;:]+/g, ' ')
    .replace(/\b(por favor|porfa|ahora|ya|bot|oye|hey|asistente|gracias|puedes|podrias|me puedes|quiero que|please|now|thanks|thank you|can you|could you|would you|assistant)\b/g, ' ')
    .replace(/\s+/g, ' ').trim();

  function _aiSetVolumePct(pct) {
    pct = Math.max(0, Math.min(100, Math.round(pct)));
    try { Player.setVolume(pct / 100); } catch (_) {}
    ['mini-volume-slider', 'pexp-volume-slider'].forEach(id => { const el = document.getElementById(id); if (el) el.value = pct; });
    const lab = document.getElementById('pexp-vol-label'); if (lab) lab.textContent = pct + '%';
    document.getElementById('pexp-volume-slider')?.style.setProperty('--vol-pct', pct + '%');
    return pct;
  }

  async function _aiSaveQueueAsPlaylist(nameHint) {
    const items = (Player.getQueue().queue || []).filter(it => !it.isRadio);
    if (!items.length) { UI.showToast(_aiL('No hay canciones en el queue', 'There are no songs in the queue'), 'error'); return; }
    let name = String(nameHint || '').replace(/^✦\s*/, '').replace(/\s*·.*$/, '').trim().slice(0, 40) || 'Bot IA';
    name = name.charAt(0).toUpperCase() + name.slice(1);
    const have = new Set((await DB.getPlaylists().catch(() => [])).map(p => p.name));
    let n = name, i = 2;
    while (have.has(n)) n = `${name} (${i++})`;
    const pl = await DB.createPlaylist(n);
    await _bulkAddSongsToPlaylist(pl.id, items);
    _loadPlaylists();
    Sync.push('playlists');
    UI.showToast(`"${n}" — ${UI.t('toast_pl_created')} (${items.length})`);
  }

  /** Chips de seguimiento bajo la respuesta del bot. kind: 'music' (todas) | 'save' (solo guardar). */
  const AI_CHIPS_ENABLED = false; // v3.5.699: el usuario no quiere botones de sugerencias (los comandos escritos/por voz siguen funcionando)
  function _aiShowChips(kind, query, expl) {
    if (!AI_CHIPS_ENABLED) return false;
    const st = document.getElementById('ai-search-status');
    if (!st) return false;
    const en = _aiEn();
    const defs = [];
    if (kind === 'music') {
      defs.push([en ? 'More upbeat' : 'Más movidas', () => _handleAiQuery(en ? 'something more upbeat' : 'algo más movido')]);
      defs.push([en ? 'No ballads' : 'Sin baladas', () => _handleAiQuery(en ? 'no ballads' : 'sin baladas')]);
      defs.push([en ? 'Another batch' : 'Otra tanda', () => _handleAiQuery(query)]);
    }
    defs.push([en ? 'Save as playlist' : 'Guardar como playlist', async function () {
      this.disabled = true;
      try { await _aiSaveQueueAsPlaylist(expl || query); this.textContent = '✓'; } catch (_) { this.disabled = false; }
    }]);
    const row = document.createElement('div');
    row.className = 'ai-chip-row';
    defs.forEach(([label, fn]) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'ai-status-btn'; b.textContent = label;
      b.addEventListener('click', function () { fn.call(this); });
      row.appendChild(b);
    });
    st.appendChild(row);
    return true;
  }

  // v3.5.702: comandos en inglés → forma canónica en español (así un solo juego de reglas atiende ambos idiomas)
  function _cmdEn(q) {
    const R = [
      [/^(next|next song|next track|skip|skip this|skip song|skip this song)$/, 'siguiente'],
      [/^(previous|previous song|previous track|prev|go back|back|last song)$/, 'anterior'],
      [/^(pause|pause music|pause the music|stop|stop music|stop the music|hold on)$/, 'pausa'],
      [/^(play|resume|resume music|continue|keep playing|unpause)$/, 'play'],
      [/^(?:set |put )?(?:the )?volume (?:to |at )?(\d{1,3}) ?(?:%|percent)?$/, 'volumen $1'],
      [/^(max volume|maximum volume|full volume|volume max|volume to max)$/, 'volumen maximo'],
      [/^(mute|silence|volume zero|no sound)$/, 'silencio'],
      [/^(volume up|turn it up|turn up the volume|louder|raise the volume|increase the volume)$/, 'sube volumen'],
      [/^(volume down|turn it down|turn down the volume|quieter|lower|lower the volume|decrease the volume|softer)$/, 'baja volumen'],
      [/^(shuffle|shuffle on|turn on shuffle|shuffle the queue|shuffle songs)$/, 'aleatorio'],
      [/^(shuffle off|turn off shuffle|no shuffle|stop shuffle|normal order)$/, 'sin aleatorio'],
      [/^(clear the queue|empty the queue|clear queue|empty queue|clear the playlist|remove what is next|clear what is next)$/, 'borra la cola'],
      [/^(?:cancel|remove|turn off|stop) (?:the )?(?:sleep )?timer$|^no timer$/, 'cancela el temporizador'],
      [/^(?:sleep timer|timer|sleep|turn off|stop|stop the music|stop music) (?:in |for )?(\d+) ?(?:m|min|mins|minutes?)$/, 'temporizador $1 min'],
      [/^(?:sleep timer|timer|sleep|turn off|stop|stop the music|stop music) (?:in |for )?(\d+) ?(?:h|hr|hrs|hours?)$/, 'temporizador $1 h'],
      [/^(?:sleep timer|timer|sleep|turn off|stop|stop the music) (?:in |for )?(?:an|1|one) hour$/, 'temporizador una hora'],
      [/^(?:sleep timer|timer|sleep|turn off|stop|stop the music) (?:in |for )?half an hour$/, 'temporizador media hora'],
      [/^(?:set |use |put )?(?:the )?(?:equalizer|eq) (?:to |at |on )?(rock|pop|jazz|classical|bass|vocal|flat)s?$/, 'ecualizador $1'],
      [/^(bass boost|more bass|boost the bass|boost bass)$/, 'mas bajos'],
      [/^(?:turn off|reset|remove) (?:the )?(?:equalizer|eq)$/, 'quita el ecualizador'],
      [/^(who sings this|who sings this song|who is this|who is singing|whats playing|what is playing|what song is this|what is this song|what is this|whats this song|tell me what is playing|song name)$/, 'quien canta'],
      [/^(more like this|more like this one|something similar|similar songs|songs like this|similar|play similar songs)$/, 'algo parecido'],
      [/^(more from this artist|more by this artist|more from them|more by them|more from him|more from her)$/, 'mas de este artista'],
      [/^(same album|more from this album|more from the same album|play this album|play the album|the whole album|play the whole album)$/, 'del mismo album'],
      [/^(?:add|save|put) (?:this|this song|it) to (?:my )?(?:favorites|favourites|liked songs|likes)$|^(?:like this song|like this|i like this|i like this song|heart this song)$/, 'agrega a favoritas'],
      [/^(?:add|save|put) (?:this|this song|it) to (?:my |the )?(?:playlist )?(.+)$/, 'agrega a la playlist $1'],
    ];
    for (const [re, to] of R) if (re.test(q)) return q.replace(re, to);
    return q;
  }

  async function _aiTryCommand(query, h) {
    const q = _cmdEn(_cmdNorm(query).replace(/['’]/g, ''));
    if (!q) return false;
    const { statusEl, setStatus, inputEl } = h;
    const track = Player.getCurrentTrack();
    const done = (msg, speak = false) => {
      if (inputEl) inputEl.value = '';
      _aiBotForce('happy', 1800);
      if (speak) setStatus(`✦ ${msg}`, 'found');
      else if (statusEl) { statusEl.className = 'ai-search-status found'; statusEl.textContent = `✦ ${msg}`; }
      setTimeout(() => document.getElementById('ai-search-panel')?.classList.remove('open'), 1800);
      return true;
    };
    const noTrack = () => { _aiBotForce('sad', 2000); setStatus(_aiL('✦ No hay nada sonando', '✦ Nothing is playing'), 'empty'); return true; };
    let m;

    // ── Control del player ──
    if (/^(siguiente|sig|next|pasa|pasa a la siguiente|pasa a la siguiente cancion|salta|salta esta|salta esta cancion|siguiente cancion|cambia de cancion|adelante)$/.test(q)) {
      if (!track) return noTrack(); Player.next(); return done(_aiL('Siguiente', 'Next'));
    }
    if (/^(anterior|previa|atras|cancion anterior|vuelve|vuelve a la anterior|regresa|la anterior)$/.test(q)) {
      if (!track) return noTrack(); Player.prev(); return done(_aiL('Anterior', 'Previous'));
    }
    if (/^(pausa|pausar|pausa la musica|pon pausa|para|para la musica|detente|detener|deten|stop|callate)$/.test(q)) {
      if (!track) return noTrack(); Player.pause(); return done(_aiL('En pausa', 'Paused'));
    }
    if (/^(play|continua|continuar|reanuda|reanudar|sigue|sigue la musica|dale play|reproduce|reproducir|pon play)$/.test(q)) {
      if (!track) return noTrack(); if (!Player.isPlaying()) Player.togglePlayPause(); return done(_aiL('Reproduciendo', 'Playing'));
    }

    // ── Volumen ──
    if ((m = q.match(/^(?:pon el |ajusta el |sube el |baja el |el )?volumen (?:al |a |en )?(\d{1,3}) ?(?:%|por ciento)?$/))) {
      return done(`${_aiL('Volumen al', 'Volume at')} ${_aiSetVolumePct(parseInt(m[1], 10))}%`);
    }
    if (/^(volumen maximo|volumen al maximo|maximo volumen|todo el volumen)$/.test(q)) return done(`${_aiL('Volumen al', 'Volume at')} ${_aiSetVolumePct(100)}%`);
    if (/^(silencio|mute|silencia|silencia la musica|sin sonido|volumen a cero)$/.test(q)) return done(`${_aiL('Volumen al', 'Volume at')} ${_aiSetVolumePct(0)}%`);
    if (/^(sube|subir|aumenta|aumentar|mas) (?:el )?volumen(?: un poco| mas)?$|^(?:mas fuerte|mas alto|mas volumen)$/.test(q)) {
      return done(`${_aiL('Volumen al', 'Volume at')} ${_aiSetVolumePct(Player.getVolume() * 100 + 15)}%`);
    }
    if (/^(baja|bajar|disminuye|disminuir|menos) (?:el )?volumen(?: un poco| mas)?$|^(?:mas bajo|mas suave|menos volumen)$/.test(q)) {
      return done(`${_aiL('Volumen al', 'Volume at')} ${_aiSetVolumePct(Player.getVolume() * 100 - 15)}%`);
    }

    // ── Temporizador de apagado ──
    if (/\b(cancela|quita|desactiva|elimina|apaga) (?:el )?(?:temporizador|timer)\b|\bsin temporizador\b/.test(q)) {
      _setSleepTimer('off'); return done(_aiL('Temporizador desactivado', 'Sleep timer off'));
    }
    if (/\b(apagalo|apaga|apagar|duermete|temporizador|timer|sleep)\b/.test(q)) {
      let mins = 0;
      if (/\bmedia hora\b/.test(q)) mins = 30;
      else if (/\buna hora\b/.test(q)) mins = 60;
      else if ((m = q.match(/(\d+)\s*(?:h|hr|hrs|hora|horas)\b/))) mins = parseInt(m[1], 10) * 60;
      else if ((m = q.match(/(\d+)\s*(?:m|min|mins|minuto|minutos)\b/))) mins = parseInt(m[1], 10);
      else if ((m = q.match(/\ben (\d+)$/))) mins = parseInt(m[1], 10);
      if (mins > 0 && mins <= 600) { _setSleepTimer(mins); return done(`${_aiL('La música se apagará en', 'Music will stop in')} ${mins >= 60 && mins % 60 === 0 ? (mins / 60) + ' h' : mins + ' min'}`); }
    }

    // ── Aleatorio / cola ──
    if (/^(mezcla|mezclar|mezcla la cola|mezcla las canciones|aleatorio|activa aleatorio|activa el aleatorio|shuffle|pon aleatorio|modo aleatorio)$/.test(q)) {
      if (!Player.isShuffled()) Player.toggleShuffle(); return done(_aiL('Aleatorio activado', 'Shuffle on'));
    }
    if (/^(desactiva aleatorio|desactiva el aleatorio|sin aleatorio|orden normal|quita aleatorio|quita el aleatorio)$/.test(q)) {
      if (Player.isShuffled()) Player.toggleShuffle(); return done(_aiL('Aleatorio desactivado', 'Shuffle off'));
    }
    if (/^(borra|vacia|limpia|quita|elimina)( la| el)? (cola|queue|lista de reproduccion)$|^quita lo que sigue$|^borra lo que sigue$/.test(q)) {
      const { queue, index } = Player.getQueue();
      const n = Math.max(0, queue.length - index - 1);
      for (let i = queue.length - 1; i > index; i--) Player.removeFromQueue(i);
      return done(n ? _aiL(`Quité ${n} canciones de la cola`, `Removed ${n} songs from the queue`) : _aiL('La cola ya estaba vacía', 'The queue was already empty'));
    }

    // ── Ecualizador ──
    const EQ_MAP = { rock: 'rock', pop: 'pop', jazz: 'jazz', clasica: 'classical', clasico: 'classical', classical: 'classical', bajo: 'bass', bajos: 'bass', bass: 'bass', vocal: 'vocal', vocales: 'vocal', plano: 'flat', flat: 'flat' };
    let eqKey = null;
    if ((m = q.match(/^(?:pon|ponle|activa|usa|cambia|cambia el|pon el|pon un)?\s*(?:el |la |un )?(?:ecualizador|eq|preset)\s*(?:en |a |de |tipo )?(rock|pop|jazz|clasic[ao]|classical|bajos?|bass|vocal(?:es)?|plano|flat)$/))) eqKey = EQ_MAP[m[1].replace(/^clasic[ao]$/, 'clasica')];
    else if (/^(?:mas|refuerza(?: los)?|sube(?: los)?|ponle(?: mas)?|dame mas) (?:los )?bajos$|^bass boost$/.test(q)) eqKey = 'bass';
    else if (/^(?:quita|desactiva|resetea|reinicia) (?:el )?(?:ecualizador|eq)$/.test(q)) eqKey = 'flat';
    if (eqKey) {
      if (track?.isRadio) { setStatus(_aiL('✦ El ecualizador no se puede usar mientras suena una emisora', '✦ The equalizer can’t be used while a radio station is playing'), 'empty'); return true; }
      if (track?.isSoundrop && String(track.id || '').startsWith('sd_') && Player.isSdActive?.()) { setStatus(_aiL('✦ El ecualizador no tiene efecto en canciones de Soundrop', '✦ The equalizer has no effect on Soundrop songs'), 'empty'); return true; }
      _applyEQPreset(eqKey);
      return done(`${_aiL('Ecualizador', 'Equalizer')}: ${_aiEn() ? (eqKey === 'bass' ? 'bass' : eqKey === 'classical' ? 'classical' : eqKey) : (eqKey === 'flat' ? 'plano' : eqKey === 'bass' ? 'bajos' : eqKey === 'classical' ? 'clásica' : eqKey)}`);
    }

    // ── Lo que suena ahora ──
    if (/^(quien canta|quien canta esto|quien canta esta|quien canta esta cancion|que suena|que es esto|que cancion es|que cancion es esta|como se llama|como se llama esta cancion|dime que suena|dime la cancion|dime quien canta|nombre de la cancion)$/.test(q)) {
      if (!track) return noTrack();
      const meta = track.isRadio ? null : await DB.getMeta(track.id).catch(() => null);
      const title  = track.isRadio ? (track.displayName || track.name) : (meta?.displayName || track.displayName || track.name || '');
      const artist = track.artist || meta?.artist || '';
      const album  = meta?.album || track.albumName || '';
      const msg = track.isRadio
        ? `${_aiL('Suena', 'Now playing')} ${track.stationName || track.name}${track.displayName && track.displayName !== track.stationName ? ': ' + track.displayName + (artist ? _aiL(' de ', ' by ') + artist : '') : ''}`
        : `${_aiL('Suena', 'Now playing')} "${String(title).replace(/\.[^.]+$/, '')}"${artist ? _aiL(' de ', ' by ') + artist : ''}${album ? _aiL(', del álbum ', ', from the album ') + album : ''}`;
      return done(msg, true);
    }
    if ((m = q.match(/^(mas como (?:esta|esto|esta cancion)|algo parecido|algo similar|parecidas?|similares?|canciones parecidas|canciones similares|mas de (?:este artista|este grupo|el|ella|ellos))$/))) {
      if (!track || track.isRadio) return noTrack();
      const meta = await DB.getMeta(track.id).catch(() => null);
      const artist = track.artist || meta?.artist || '';
      if (!artist) { setStatus(_aiL('✦ No sé quién canta esta canción, no puedo buscar parecidas', '✦ I don’t know who sings this song, so I can’t look for similar ones'), 'empty'); return true; }
      const similar = /como|parecid|similar/.test(m[1]);
      _handleAiQuery(query, { reuse: {
        intent: similar ? 'radio' : 'artist_only', terms: [artist], exclude: [], track: '', folderName: '',
        useSoundrop: !!track.isSoundrop, limit: null,
        explanation: similar ? _aiL(`Más como ${artist}`, `More like ${artist}`) : _aiL(`Más de ${artist}`, `More from ${artist}`),
      } });
      return true;
    }
    if (/^((?:otra|otras|mas|algo)(?: cancion| canciones)? del mismo (?:album|disco)|pon (?:el|este) (?:album|disco)(?: completo)?|(?:el|este) (?:album|disco)(?: completo)?|(?:mas )?del mismo (?:album|disco))$/.test(q)) {
      if (!track || track.isRadio) return noTrack();
      const ctx = await _buildSearchCtx();
      const cur = ctx.byId.get(track.id) || {};
      const albumN = _searchNorm(cur.album || '').trim();
      const artistN = _searchNorm(cur.albumArtist || cur.artist || '').trim();
      const AUDIO_RE = /\.(mp3|m4a|flac|wav|ogg|opus|aac|wma)$/i;
      const inQ = new Set((Player.getQueue().queue || []).map(it => it.id));
      const same = [];
      for (const mm of ctx.byId.values()) {
        if (!mm?.id || mm.id === track.id || inQ.has(mm.id)) continue;
        const nm = mm.name || mm.displayName || '';
        if (!(AUDIO_RE.test(nm) || /^audio\//.test(mm.mimeType || ''))) continue;
        const okAlbum = albumN
          ? (_searchNorm(mm.album || '').trim() === albumN && (!artistN || _searchNorm(mm.albumArtist || mm.artist || '').trim() === artistN || !mm.artist))
          : (!!cur.folderId && mm.folderId === cur.folderId);
        if (okAlbum) same.push(mm);
      }
      if (!same.length) { _aiBotForce('sad', 2000); setStatus(_aiL('✦ No encontré más canciones de ese álbum en tu biblioteca', '✦ I couldn’t find more songs from that album in your library'), 'empty'); return true; }
      same.sort((x, y) => (x.name || '').localeCompare(y.name || '', 'es', { numeric: true }));
      Player.insertNext(same.map(mm => ({
        id: mm.id, name: mm.name || mm.displayName, displayName: mm.displayName || mm.name,
        mimeType: mm.mimeType || 'audio/mpeg', parents: mm.folderId ? [mm.folderId] : [],
        thumbnailUrl: mm.thumbnailUrl || null, isFolder: false, isAudio: true, isPlayable: true,
        size: mm.size || 0, durationMs: (mm.durationSec || 0) * 1000, appProperties: null,
      })));
      return done(_aiL(`${same.length} canciones del mismo álbum a continuación`, `${same.length} songs from the same album up next`), true);
    }

    // ── Favoritos / playlist con la canción actual ──
    if (/^((?:agrega|guarda|anade|marca)(?: esta| esto| esta cancion)? (?:a|en|como) (?:mis )?(?:favoritas?|favoritos|me gusta)|me gusta(?: esta)?(?: cancion)?|dale (?:like|corazon))$/.test(q)) {
      if (!track || track.isRadio) return noTrack();
      const starred = (await DB.getStarred().catch(() => [])).some(s => s.id === track.id);
      if (!starred) await onToggleStar(track);
      return done(starred ? _aiL('Ya estaba en tus favoritas', 'Already in your favorites') : _aiL('Agregada a tus favoritas', 'Added to your favorites'), true);
    }
    if ((m = q.match(/^(?:(?:agrega|agregar|anade|anadir|guarda|guardar|mete|meter)(?: esta| esto| esta cancion| la cancion)?|pon (?:esta|esto|esta cancion|la cancion)) (?:a|en|al) (?:mi |la |el )?(?:playlist |lista )?(.+)$/))) {
      if (!track || track.isRadio) return noTrack();
      const want = m[1].trim().replace(/^de /, '');
      const pls = await DB.getPlaylists().catch(() => []);
      let best = null, bestSc = 0;
      for (const p of pls) {
        const sc = _fuzzyScore(want, p.name || '', false);
        if (sc > bestSc) { bestSc = sc; best = p; }
      }
      if (best && bestSc >= 0.8) {
        await DB.addToPlaylist(best.id, track.id);
        await _saveItemMeta(track);
        Sync.push('playlists');
        return done(_aiL(`"${(track.displayName || track.name || '').replace(/\.[^.]+$/, '')}" agregada a "${best.name}"`, `"${(track.displayName || track.name || '').replace(/\.[^.]+$/, '')}" added to "${best.name}"`), true);
      }
      // No existe → ofrecer crearla
      const nm = want.charAt(0).toUpperCase() + want.slice(1);
      if (statusEl) {
        statusEl.className = 'ai-search-status found';
        statusEl.textContent = '';
        const msg = document.createElement('span');
        msg.textContent = _aiL(`✦ No tienes una playlist "${nm}". ¿La creo y agrego esta canción? `, `✦ You don’t have a playlist "${nm}". Create it and add this song? `);
        const mk = (label, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'ai-status-btn'; b.textContent = label; b.addEventListener('click', fn); return b; };
        statusEl.append(msg,
          mk(_aiL('Sí', 'Yes'), async () => {
            try {
              const pl = await DB.createPlaylist(nm);
              await DB.addToPlaylist(pl.id, track.id);
              await _saveItemMeta(track);
              _loadPlaylists(); Sync.push('playlists');
              setStatus(_aiL(`✦ Playlist "${nm}" creada con la canción`, `✦ Playlist "${nm}" created with the song`), 'found');
            } catch (_) { setStatus(_aiL('✦ No pude crear la playlist', '✦ I couldn’t create the playlist'), 'error'); }
          }),
          mk('No', () => setStatus(_aiL('✦ Listo, no la creo', '✦ OK, I won’t create it'), 'empty')));
      }
      return true;
    }
    return false;
  }

  /**
   * @param {string} query
   * @param {{reuse?:Object, forceSoundrop?:boolean}} [opts] — reuse: respuesta del worker ya
   *   obtenida (al contestar "Sí" a "¿La busco en Soundrop?" no se vuelve a llamar a Gemini);
   *   forceSoundrop: buscar en YouTube/Soundrop aunque el usuario no lo haya pedido.
   */

  /* ── Segunda revisión de artista (v3.5.701) ──────────────────────────────
     Después de armar la cola con "artist_only" (p. ej. "Ana Gabriel"), se verifica canción por
     canción que de verdad sea del artista pedido: la búsqueda de Drive/YouTube expande el término
     en palabras sueltas y puede traer "Peter Gabriel" o "Gabriel Rios". Evidencia usada (todo
     local, sin cuota): nombre del archivo, etiqueta de artista/álbum (metadatos y appProperties),
     carpetas padre y, en YouTube, artista/canal. Coincidencia por FRASE completa de palabras.
     Regla: coincide → se queda; hay etiqueta de artista y no coincide → se descarta; sin ninguna
     información → se queda solo si venía de la búsqueda por título (canción puntual). */
  const _vaNorm = s => (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9ñ]+/g, ' ').trim();
  function _aiArtistTerms(terms) {
    const list = [...new Set((terms || []).map(t => _vaNorm(t)).filter(Boolean))];
    // Quita términos redundantes: "gabriel" cuando ya viene "ana gabriel" (sería un falso positivo).
    return list.filter(t => {
      const w = new Set(t.split(' '));
      return !list.some(o => o !== t && o.split(' ').length > w.size && [...w].every(x => o.split(' ').includes(x)));
    });
  }
  function _aiVerifyArtist(songs, artistTerms, ctx, fromTrackIds, isYt) {
    const artists = _aiArtistTerms(artistTerms);
    if (!artists.length || !songs.length) return { kept: songs, dropped: 0 };
    const hasPhrase = (hay, a) => (' ' + hay + ' ').includes(' ' + a + ' ');
    const judge = (s, fuzzy) => {
      const nm  = String(s.name || s.displayName || '').replace(/\.[^.]+$/, '');
      const ap  = s.appProperties || {};
      const m   = ctx?.byId?.get(s.id) || null;
      const tag = [ap.s_artist, m?.artist, s.artist].filter(Boolean).join(' ');
      const extra = isYt ? [s.artist, s.channelTitle].filter(Boolean).join(' ') : _searchExtras(s, ctx);
      const hay = _vaNorm(nm + ' ' + tag + ' ' + extra);
      const ok = artists.some(a => hasPhrase(hay, a) || (fuzzy && _fuzzyScore(a, hay, false) >= 0.85));
      if (ok) return true;
      if (isYt) return false;
      if (tag.trim()) return false;                 // la etiqueta dice otro artista
      return !!(fromTrackIds && fromTrackIds.has(s.id)); // sin información: solo si vino por título
    };
    let kept = songs.filter(s => judge(s, false));
    if (!kept.length) kept = songs.filter(s => judge(s, true)); // tolera typos del artista
    return { kept, dropped: songs.length - kept.length };
  }

  async function _handleAiQuery(query, opts = {}) {
    if (!query?.trim()) return;
    _aiWantAppend = _AI_APPEND_RE.test(query);
    const statusEl = document.getElementById('ai-search-status');
    const inputEl  = document.getElementById('ai-search-input');
    const workerUrl = CONFIG.API_PROXY_URL || CONFIG.AUTH_WORKER_URL;

    const setStatus = (msg, cls = '') => {
      // v3.5.695: si el usuario habló por voz, el bot responde en voz alta (si está activado en Ajustes)
      if (opts.viaVoice && (cls === 'found' || cls === 'empty' || cls === 'error')) {
        _aiSpeak(cls === 'error' ? _aiL('Tuve un problema con eso.', 'I had a problem with that.') : msg);
      }
      if (!statusEl) return;
      statusEl.textContent = msg;
      statusEl.className   = 'ai-search-status' + (cls ? ' ' + cls : '');
    };

    // v3.5.697: comandos simples (control, "lo que suena", playlist/favoritos, temporizador, EQ) — sin Gemini
    if (!opts.reuse) {
      try { if (await _aiTryCommand(query, { statusEl, setStatus, inputEl })) return; } catch (e) { console.warn('[AI cmd]', e); }
    }

    // v3.5.696: pedido claro de emisora ("sintoniza…", "pon la emisora…") → catálogo local, sin llamar a Gemini
    if (!opts.reuse && _AI_RADIO_RE.test(query)) {
      try { if (await _aiTryStation(query, statusEl, setStatus, inputEl)) return; } catch (_) {}
    }

    setStatus(_aiL('Trabajando', 'Working'), 'thinking');
    _aiBotForce('thinking', 15000);

    try {
      let data;
      if (opts.reuse) {
        data = opts.reuse; // "Sí, búscala en Soundrop": se reutiliza la interpretación, sin otra llamada a Gemini
      } else {
        if (!workerUrl) throw new Error('no_worker');

        const res = await fetch(`${workerUrl}/ai`, {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({
            query:   query.trim(),
            history: _aiHistory
              .filter(h => Date.now() - h.t < _AI_HISTORY_TTL_MS)
              .slice(-_AI_HISTORY_MAX)
              .map(({ q, r }) => ({ q, r })),
          }),
        });
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          throw new Error(errBody.detail || errBody.error || `worker_${res.status}`);
        }

        data = await res.json();
        if (data.error) throw new Error(data.detail || data.error);
      }
      const { intent, terms = [], exclude = [], track = '', folderName = '', useSoundrop: _aiUseSd = false, explanation = '', limit = null } = data;
      const useSoundrop = !!opts.forceSoundrop || !!_aiUseSd;

      setStatus(`✦ ${explanation || _aiL('Buscando', 'Searching')}`, 'thinking');

      // Recordar este turno (lo interpretado, no el resultado) para la siguiente consulta
      if (!opts.reuse) _aiHistory = [
        ..._aiHistory.filter(h => Date.now() - h.t < _AI_HISTORY_TTL_MS),
        { q: query.trim().slice(0, 200), t: Date.now(), r: { intent, terms: terms.slice(0, 6), exclude: exclude.slice(0, 4), track, folderName } },
      ].slice(-_AI_HISTORY_MAX);

      // Intent "station" (v3.5.696): emisora de radio por nombre/frecuencia/género
      if (intent === 'station') {
        const ok = await _aiTryStation((terms || []).join(' ') || query, statusEl, setStatus, inputEl);
        if (!ok) { _aiBotForce('sad', 2600); setStatus(_aiL('✦ No encontré esa emisora', '✦ I couldn’t find that station'), 'empty'); }
        return;
      }

      // "Éxitos" (hits / artist_hits): el worker trajo de la web la lista [{artist,title}].
      // v3.5.694: por defecto se buscan en la BIBLIOTECA (metadatos locales + Drive) y lo que falta
      // se ofrece buscar en YouTube con Sí/No. YouTube directo SOLO si el usuario lo pidió de forma
      // explícita ("yt", "ye te", "youtube", "internet", "la web", "soundrop") — sin cuota si no.
      if (AI_HITS_ENABLED && (intent === 'hits' || intent === 'artist_hits')
          && Array.isArray(data.songs) && data.songs.length) {
        const ytAsked = useSoundrop || _AI_YT_RE.test(query);
        if (ytAsked && typeof Soundrop !== 'undefined') await _aiLoadHits(data, setStatus, inputEl);
        else await _aiLoadArtistHits(data, statusEl, setStatus, inputEl);
        return;
      }

      let songs = [];

      // Búsqueda normal por términos sueltos (Drive) — factorizada para
      // reusarla también como respaldo del intent "folder" cuando no se
      // encuentra la carpeta pedida (ver más abajo).
      // Drive.searchFiles resuelve { folders, files, nextPageToken } — NO un
      // array plano. Además ignora el 2º arg (rootId): el filtro al root
      // elegido en Settings se hace aparte con _filterSearchToRoot (igual que
      // el buscador normal del browse, ver onSearch).
      // Drive.searchFiles expande el término en palabras sueltas (≥3 letras) para
      // tolerar acentos/typos — "Dread Mar I" también dispara una query solo por
      // "mar", que en Drive (contains = substring) matchea cualquier archivo con
      // "mar" en el nombre. _fuzzyRank puntúa cada resultado contra el término
      // COMPLETO y descarta los que no se parecen — mismo filtro que usa el
      // buscador normal del browse (ver onSearch) para este mismo problema.
      async function _aiSearchDriveTerms(termsArr) {
        const batches = await Promise.all(
          termsArr.map(t => Drive.searchFiles(t).then(_filterSearchToRoot).then(r => _fuzzyRank(t, r)).catch(() => ({ files: [] })))
        );
        const seen = new Set();
        const out  = [];
        for (const batch of batches) {
          for (const f of (batch?.files || [])) {
            if (!seen.has(f.id)) { seen.add(f.id); out.push(f); }
          }
        }
        return out;
      }

      if (useSoundrop && typeof Soundrop !== 'undefined') {
        // ── YouTube / Soundrop ───────────────────────────────
        // Con canción puntual ("Vuelve de Shakira") la 1ª búsqueda es "artista + título";
        // buscar solo el artista traía 10 videos cualquiera y el título no aparecía.
        const _sdTerms = (track && String(track).trim())
          ? [`${terms[0] || ''} ${String(track).trim()}`.trim(), ...terms.slice(0, 2)]
          : terms.slice(0, 3);
        for (const term of _sdTerms) {
          try {
            const r = await Soundrop.search(term);
            if (Array.isArray(r)) songs.push(...r.slice(0, 10));
          } catch (_) {}
        }
        // Deduplicate by videoId
        const seen = new Set();
        songs = songs.filter(s => { if (seen.has(s.videoId)) return false; seen.add(s.videoId); return true; });
      } else if (intent === 'folder' && folderName && folderName.trim()) {
        // ── Carpeta/colección específica ("pon la carpeta Fiesta Tropical") ──
        // Busca la carpeta por nombre (fuzzy, igual que canciones) y trae TODO
        // su contenido con Drive.listFolderAll — misma función que usa la app
        // para cargar una playlist/colección completa a la cola.
        let resolvedFolder = null;
        try {
          const r = await Drive.searchFiles(folderName.trim())
            .then(_filterSearchToRoot)
            .then(res => _fuzzyRank(folderName.trim(), res));
          resolvedFolder = (r.folders || [])[0] || null; // ya viene ordenado por score desc
        } catch (_) {}

        if (resolvedFolder) {
          try {
            const contents = await Drive.listFolderAll(resolvedFolder.id);
            songs = (contents.files || []).filter(f => !isFolder(f.mimeType));
          } catch (_) {}
        }

        // No se encontró la carpeta (o estaba vacía) → respaldo: buscador
        // normal por términos sueltos, para no dejar al usuario sin nada.
        if (!songs.length) songs = await _aiSearchDriveTerms(terms);
      } else {
        // ── Google Drive (búsqueda normal por términos) ──────
        songs = await _aiSearchDriveTerms(terms);
      }

      // Excluir artistas que el usuario pidió evitar explícitamente ("menos X",
      // "sin X", "que no sea X"). Coincidencia por substring sobre el nombre del
      // archivo/video — mismo criterio que usa el buscador para encontrarlos, no
      // hay un campo de "artista" separado en los resultados de Drive/Soundrop.
      if (Array.isArray(exclude) && exclude.length) {
        const excludeNorm = exclude.map(e => norm(e || '')).filter(Boolean);
        if (excludeNorm.length) {
          songs = songs.filter(s => {
            const nameNorm = norm(s.name || s.displayName || '');
            return !excludeNorm.some(ex => nameNorm.includes(ex));
          });
        }
      }

      // Dedupe por nombre normalizado — el dedupe por id/videoId de arriba no
      // detecta la MISMA canción repetida (ej. el mismo archivo en dos carpetas,
      // o dos videos distintos de la misma canción en Soundrop). Se compara el
      // título limpio y sin acentos; se conserva la primera aparición.
      {
        const seenNames = new Set();
        songs = songs.filter(s => {
          const key = norm(cleanTitle(s.name || s.displayName || ''));
          if (!key) return true; // sin nombre — no se puede comparar, se deja
          if (seenNames.has(key)) return false;
          seenNames.add(key);
          return true;
        });
      }

      // Canción puntual ("Vuelve de Shakira") — BÚSQUEDA DEDICADA por el título.
      // Antes solo se buscaba por los terms (el artista) y el pin se elegía
      // entre esos resultados: si el archivo se llama "Vuelve.mp3" dentro de la
      // carpeta de Shakira, la búsqueda por "Shakira" NO lo encuentra (Drive
      // matchea por nombre de ARCHIVO, no por carpeta) → el pin fallaba y sonaba
      // "cualquier cosa". Ahora el título se busca aparte y se mergea.
      let pinnedSong = null;
      const _fromTrackIds = new Set();
      if (track && typeof track === 'string' && track.trim() && !useSoundrop) {
        try {
          const trackHits = await _aiSearchDriveTerms([track.trim()]);
          const have = new Set(songs.map(s => s.id));
          for (const t of trackHits) if (!have.has(t.id)) { songs.push(t); _fromTrackIds.add(t.id); }
        } catch (_) {}
      }

      // v3.5.701 — segunda revisión: que las canciones sean del artista pedido (no de otro con
      // nombre parecido). Solo para "artist_only" con artista claro.
      let _verifyDropped = 0, _verifyArtist = '';
      if (intent === 'artist_only' && Array.isArray(terms) && terms.length && songs.length) {
        try {
          const ctxV = useSoundrop ? null : await _buildSearchCtx();
          const v = _aiVerifyArtist(songs, terms, ctxV, _fromTrackIds, !!useSoundrop);
          // En YouTube los títulos son muy variables: si el filtro vaciara todo, se deja lo original.
          if (v.kept.length || !useSoundrop) { _verifyDropped = v.dropped; songs = v.kept; }
          _verifyArtist = String(terms[0] || '').trim();
        } catch (e) { console.warn('[AI] verify artist', e); }
      }

      if (!songs.length) {
        _aiBotForce('sad', 2600);
        // Drive no tiene nada → preguntar (no buscar solo) si se prueba en Soundrop.
        // No aplica a "carpeta" (una carpeta propia que no existe no se busca en YouTube).
        if (!useSoundrop && intent !== 'folder' && typeof Soundrop !== 'undefined' && statusEl) {
          statusEl.className = 'ai-search-status empty';
          statusEl.textContent = '';
          const msg = document.createElement('span');
          msg.textContent = _aiL('✦ No lo encontré en tu Drive. ¿La busco en Soundrop? ', '✦ I couldn’t find it in your Drive. Search Soundrop? ');
          const mkBtn = (label, onClick) => {
            const b = document.createElement('button');
            b.type = 'button'; b.className = 'ai-status-btn'; b.textContent = label;
            b.addEventListener('click', onClick);
            return b;
          };
          statusEl.append(
            msg,
            mkBtn(_aiL('Sí', 'Yes'), () => _handleAiQuery(query, { reuse: data, forceSoundrop: true })),
            mkBtn('No', () => setStatus(_aiL('✦ Listo, no la busco en Soundrop', '✦ OK, I won’t search Soundrop'), 'empty')),
          );
          return;
        }
        setStatus(_aiL('✦ No encontré canciones para eso', '✦ I couldn’t find songs for that'), 'empty');
        return;
      }

      // Elegir el mejor match por título ANTES del shuffle general y apartarlo,
      // para fijarlo de primero en la cola. Sin esto el shuffle de abajo lo
      // mezclaba con el resto y podía arrancar en cualquier canción.
      if (track && typeof track === 'string' && track.trim()) {
        let bestScore = 0;
        for (const s of songs) {
          const sc = _fuzzyScore(track, s.name || s.displayName || '');
          if (sc > bestScore) { bestScore = sc; pinnedSong = s; }
        }
        if (bestScore < 0.45) pinnedSong = null; // ningún match suficientemente bueno
      }
      const restSongs = pinnedSong ? songs.filter(s => s !== pinnedSong) : songs;

      // Shuffle (del resto, si hay una fijada)
      let shuffled = restSongs.slice().sort(() => Math.random() - 0.5);
      songs = pinnedSong ? [pinnedSong, ...shuffled] : shuffled;

      // Si el usuario pidió una cantidad exacta ("pon 5 canciones de X"), recortar
      // DESPUÉS del shuffle — así toma 5 al azar entre todas las coincidencias, no
      // siempre las primeras 5 en el orden que las devolvió Drive/Soundrop. La
      // canción fijada (si hay) siempre queda dentro del recorte, va primera.
      const n = Number(limit);
      if (Number.isInteger(n) && n > 0 && n < songs.length) songs = songs.slice(0, n);

      // v3.5.743 — "agrégalas / llena la cola / sin detener": se suman al final y lo que suena sigue
      if (_aiWantAppend && _aiKeepCurrent()) {
        const inQueue = new Set((Player.getQueue().queue || []).flatMap(it => [it.id, it.videoId]).filter(Boolean));
        const toAdd = songs.filter(it => !inQueue.has(it.id) && !(it.videoId && inQueue.has(it.videoId)));
        const dupN = songs.length - toAdd.length;
        if (toAdd.length) Player.appendToQueue(toAdd);
        if (inputEl) inputEl.value = '';
        setStatus(`✦ ${explanation} · ${toAdd.length} ${_aiL('agregadas al queue', 'added to the queue')}${dupN ? _aiL(` (${dupN} ya estaban)`, ` (${dupN} already in queue)`) : ''}${_verifyDropped ? _aiL(` (descarté ${_verifyDropped} de otros artistas)`, ` (skipped ${_verifyDropped} by other artists)`) : ''}`, toAdd.length ? 'found' : 'empty');
        _aiBotForce(toAdd.length ? 'happy' : 'sad', 2600);
        setTimeout(() => document.getElementById('ai-search-panel')?.classList.remove('open'), 2600);
        return;
      }

      // Play
      Player.setQueue(songs, 0);
      if (intent === 'radio' || intent === 'mood') {
        _activateRadioForSongs(songs).catch(() => {});
      } else {
        // "artist_only" / "folder": el usuario pidió ESTO puntual, sin
        // expansión de radio. _radioModeActive es un flag GLOBAL que no se
        // resetea solo al cambiar de cola — si venía de una sesión anterior
        // con radio activa (ej. escuchando Metallica) y ahora la cola nueva
        // queda corta (2 canciones de Santana), el refill de "cola por
        // agotarse" seguía usando el _radioArtist/_radioArtists VIEJOS
        // (Metallica) y la rellenaba con eso. Se apaga explícitamente acá.
        _radioModeActive = false;
      }

      if (inputEl) inputEl.value = '';
      setStatus(`✦ ${explanation} · ${songs.length} ${_aiL('canciones', 'songs')}${_verifyDropped ? _aiL(` (descarté ${_verifyDropped} de otros artistas)`, ` (skipped ${_verifyDropped} by other artists)`) : ''}`, 'found');
      _aiBotForce('happy', 2600);
      const _chips3 = _aiShowChips('music', query.trim(), explanation);
      setTimeout(() => document.getElementById('ai-search-panel')?.classList.remove('open'), _chips3 ? 12000 : 2000);

    } catch (err) {
      console.error('[AI]', err);
      const msg = err.message === 'no_worker'
        ? _aiL('✦ Worker no configurado', '✦ Worker not configured')
        : `✦ ${err.message || _aiL('Error al procesar la consulta', 'Error processing the request')}`;
      setStatus(msg, 'error');
      _aiBotForce('angry', 2600);
    }
  }

  function _initThemePicker() {
    const btn  = document.getElementById('theme-picker-btn');
    const list = document.getElementById('theme-picker-list');
    if (!btn || !list) return;
    const rebuild = () => {
      const cur = _getTheme();
      list.innerHTML = '';
      _THEMES.forEach(t => {
        const row = document.createElement('button');
        row.className = 'theme-picker-item' + (t.id === cur ? ' active' : '');
        row.innerHTML = `<span class="theme-swatch" style="background:${t.accent}"></span><span>${UI.t(t.nameKey) || t.id}</span>`;
        row.addEventListener('click', (e) => {
          e.stopPropagation();
          _applyTheme(t.id);
          list.style.display = 'none';
        });
        list.appendChild(row);
      });
    };
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const opening = list.style.display === 'none';
      if (!opening) { list.style.display = 'none'; return; }
      rebuild(); // se reconstruye al abrir → respeta el idioma actual
      // v3.5.554: la lista es position:fixed (el scroller de Settings la
      // recortaba) — colocarla desde el rect del botón, con flip si no cabe.
      list.style.visibility = 'hidden';
      list.style.display = '';
      const r  = btn.getBoundingClientRect();
      const lw = list.offsetWidth  || 175;
      const lh = list.offsetHeight || 200;
      let x = Math.min(r.right - lw, window.innerWidth - lw - 8);
      x = Math.max(8, x);
      let y = r.bottom + 4;
      if (y + lh > window.innerHeight - 8) y = Math.max(8, r.top - lh - 4);
      list.style.left = `${x}px`;
      list.style.top  = `${y}px`;
      list.style.visibility = '';
    });
    document.addEventListener('click', () => { list.style.display = 'none'; });
    // fixed no sigue el scroll — cerrar al scrollear/gesticular
    document.addEventListener('wheel',     () => { list.style.display = 'none'; }, { passive: true });
    document.addEventListener('touchmove', () => { list.style.display = 'none'; }, { passive: true });
    // Nombre del tema en el botón: refrescar también al cambiar de idioma
    document.querySelectorAll('.lang-btn').forEach(b =>
      b.addEventListener('click', () => setTimeout(() => _updateThemePickerUI(_getTheme()), 60)));
    _updateThemePickerUI(_getTheme());
  }

  /* ── Soundrop: modal de canción bloqueada ─────────────────
     YouTube deshabilitó el embedding del video y no hay MP3 en cache.
     El usuario decide si convertir (gasta cuota RapidAPI) — al confirmar se
     convierte, se guarda en Drive y se reproduce de una vez. */
  function _showSdBlockedModal(item) {
    const modal = document.getElementById('sd-blocked-modal');
    if (!modal || !item) return;
    modal._sdItem = item;
    const nameEl   = document.getElementById('sd-blocked-track-name');
    const btn      = document.getElementById('btn-sd-blocked-convert');
    const label    = document.getElementById('sd-blocked-convert-label');
    const statusEl = document.getElementById('sd-blocked-status');
    if (nameEl)   nameEl.textContent = item.displayName || item.name || '';
    if (btn)      btn.disabled = false;
    if (label)    label.textContent = UI.t('sd_blocked_convert');
    if (statusEl) { statusEl.textContent = ''; statusEl.style.display = 'none'; }
    modal.style.display = '';
    _startSdBlockedTimer();
  }

  function _closeSdBlockedModal() {
    const modal = document.getElementById('sd-blocked-modal');
    if (modal) {
      modal.style.display = 'none';
      modal._sdItem = null;
      if (modal._timerInterval) { clearInterval(modal._timerInterval); modal._timerInterval = null; }
    }
  }

  function _startSdBlockedTimer() {
    const modal      = document.getElementById('sd-blocked-modal');
    const ring       = document.getElementById('sd-blocked-timer-ring');
    const countEl    = document.getElementById('sd-blocked-timer-count');
    if (!modal || !ring || !countEl) return;
    // Clear any existing timer
    if (modal._timerInterval) { clearInterval(modal._timerInterval); modal._timerInterval = null; }
    const DURATION   = 5;          // seconds
    const r          = 11;         // must match r attr in HTML
    const circ       = 2 * Math.PI * r;
    ring.style.strokeDasharray  = circ;
    ring.style.strokeDashoffset = 0;
    ring.style.transition       = 'none';
    countEl.textContent = DURATION;
    let remaining = DURATION;
    modal._timerInterval = setInterval(() => {
      remaining -= 1;
      countEl.textContent = Math.max(0, remaining);
      ring.style.transition = 'stroke-dashoffset 1s linear';
      ring.style.strokeDashoffset = circ * (1 - remaining / DURATION);
      if (remaining <= 0) {
        _closeSdBlockedModal();
        Player.next?.();
      }
    }, 1000);
  }

  function _onTokenExpiring() {
    // When offline, suppress the token banner — nothing requires a live token.
    // When connectivity returns the 'online' event will attempt silent renewal.
    if (_isOffline) return;
    // Re-arm gesture renewal: the next user click anywhere on the page will silently
    // renew the token — the user doesn't need to click "Renovar" specifically.
    Auth.rearmGestureRenewal();
    UI.showTokenBanner();
    // Auto-attempt renewal after a short delay — works silently when the Google
    // session is still active (common case after 1 h). Falls back to the gesture
    // listener above if GIS requires a popup.
    setTimeout(() => {
      if (!Auth.isAuthenticated()) Auth.autoAttemptRenewal();
    }, 1500);
  }

  /**
   * Called by Auth when a mid-session silent renewal succeeds (gesture or silent path).
   * Hides the token banner and resumes live polling without any app reinitialisation.
   */
  function _onTokenRenewed() {
    UI.hideTokenBanner();
    Sync.startLiveSync(_onSyncDataChanged); // idempotent — safe to call even if already running
    console.log('[App] Token renovado silenciosamente — sesión continuada.');
  }

  function _onLogout() {
    Sync.stopLiveSync();
    UI.showView('login');
    UI.hideTokenBanner();
    // Clear cached user info so it doesn't bleed into the next account
    try {
      localStorage.removeItem('savart_user_email');
      localStorage.removeItem('savart_user_name');
    } catch (_) {}
    const emailEl = document.getElementById('account-email');
    if (emailEl) emailEl.textContent = '—';
  }

  /* ── Offline mode ────────────────────────────────────────── */

  /**
   * Activate or deactivate offline mode.
   * @param {boolean} val      — true = go offline, false = go online
   * @param {boolean} manual   — true = user toggled manually (persisted to localStorage)
   */
  function _setOfflineMode(val, manual = false) {
    _isOffline = val;
    if (manual) {
      _offlineManual = val;
      try { localStorage.setItem('savart_offline_manual', val ? '1' : '0'); } catch (_) {}
    }
    // UI: toggle button amber when offline
    const btn = document.getElementById('btn-offline-toggle');
    if (btn) btn.classList.toggle('offline-active', val);
    // UI: body class for ambient CSS
    document.body.classList.toggle('offline-mode', val);
    if (val) {
      UI.hideTokenBanner();
    }
  }

  /* ── Queue helpers ───────────────────────────────────────── */

  /* Cache de duraciones para el queue panel — evita N lecturas de IndexedDB en
     CADA cambio de pista (el panel se re-renderiza en cada avance natural). */
  const _queueDurCache = new Map(); // id → durationSec (0 = consultado, sin dato)

  async function _enrichQueueDurations(queue) {
    return Promise.all(queue.map(async item => {
      if (item.durationSec > 0) return item;
      if (_queueDurCache.has(item.id)) {
        const d = _queueDurCache.get(item.id);
        return d > 0 ? { ...item, durationSec: d } : item;
      }
      const m = await DB.getMeta(item.id).catch(() => null);
      const d = (m?.durationSec > 0) ? m.durationSec : 0;
      _queueDurCache.set(item.id, d);
      if (_queueDurCache.size > 2000) { // cota: FIFO simple
        _queueDurCache.delete(_queueDurCache.keys().next().value);
      }
      return d > 0 ? { ...item, durationSec: d } : item;
    }));
  }

  /* ── Player events ───────────────────────────────────────── */

  function _onTrackChange(track, index, total) {
    // Show loading spinner immediately (min 250ms visible so it's always noticed)
    _startLoadingSpinner();
    // Initial sync display — uses in-memory Meta cache (may still show filename
    // if this track has never been parsed in this session). The DB read below
    // will immediately correct it with the enriched/manual values.
    const enriched = _enrichTrack(track);
    UI.updateMiniPlayer(enriched, true);
    UI.updateExpandedPlayer(enriched, true);
    _updateSpeedBadge(Player.getTempo()); // always show current speed immediately
    document.body.classList.add('audio-playing'); // track change = playback starting
    // Radio Emisoras: swap prev/next for the 15s/30s rewind/forward buttons
    // (see .radio-seek-btn in styles.css) whenever a live station is playing.
    // Reset to "no buffer yet" immediately — the real state arrives via
    // _onProgress once RadioDvr has a buffered range to report (or never, for
    // a station that fell back to plain playback — see radio-dvr.js).
    document.body.classList.toggle('radio-track-active', !!track?.isRadio);
    // v3.5.731: Soundrop (iframe de YouTube) no pasa por el grafo WebAudio → el EQ no tiene efecto
    document.body.classList.toggle('sd-track-active', !!(track?.isSoundrop && String(track.id || '').startsWith('sd_')));
    if (track?.isRadio) UI.updateRadioSeekButtons(Player.getRadioDvrState());
    UI.setActiveSongRow(track?.id);
    document.title = track ? `${enriched.displayName} — Savart` : 'Savart';

    // Radio refill — FIX: disparar también en el AVANCE NATURAL de pista.
    // El chequeo vivía solo en _onQueueChange, que se emite únicamente en
    // cambios estructurales de la cola (add/remove/reorder) — al reproducirse
    // la penúltima canción nunca se evaluaba y la radio moría al acabarse la
    // cola. Ahora se evalúa en cada cambio de pista (natural o manual).
    if (_radioModeActive && !_radioInFlight && total > 0) {
      const remaining = total - index - 1;
      if (remaining <= 2) {
        // v3.5.540: diferido — la pista que está arrancando (fast-start /
        // preload) tiene prioridad de red sobre las búsquedas de radio.
        _deferRadioUntilPlaying(() => {
          if (_radioArtists.length > 1) {
            _triggerRadioForArtists(_radioArtists, null).catch(() => {});
          } else if (_radioArtist) {
            _triggerRadio(_radioArtist, null).catch(() => {});
          }
        });
      }
    }

    // Keep the queue panel in sync: re-render + scroll to the now-playing item.
    // _onQueueChange only fires on structural queue edits (add/remove/reorder),
    // not on natural track advancement — so we refresh it here instead.
    if (UI.isQueuePanelVisible?.()) {
      const { queue } = Player.getQueue();
      _enrichQueueDurations(queue).then(enrichedQ => {
        UI.renderQueuePanel(enrichedQ, index);
      }).catch(() => { UI.renderQueuePanel(queue, index); });
      // NO _prefetchQueueCovers aquí: ya corrió al abrir el panel y en cambios
      // estructurales de la cola — repetirlo en cada avance natural era trabajo
      // redundante (loop completo + lecturas de DB por item).
    }

    // Persist current position (track index) so it can be restored after reload
    _savePlayerState();

    UI.setHeartActive(false); // reset while loading

    if (!track?.id) return;

    const safeThumb = (() => {
      const u = track.thumbnailUrl || track.thumbnailLink || null;
      // Filter out both stale blob: URLs (session-only) and the 'id3' sentinel
      // (not a real URL — just a marker meaning "use coverBlob from DB").
      if (!u || u === 'id3' || u.startsWith('blob:')) return track.thumbnailLink || null;
      return u;
    })();

    // Single DB read — DB is the authoritative source for display names, artist, etc.
    // Enriched values (MusicBrainz rescan, manual edits) live only in the DB;
    // the in-memory Meta cache only stores raw ID3 tags parsed during this session.
    // This read patches the Meta cache and immediately re-renders the player UI
    // so the correct names appear without waiting for the blob to be parsed.
    DB.getMeta(track.id).catch(() => null).then(dbMeta => {
      const stillCurrent = Player.getCurrentTrack()?.id === track.id;

      // Heart button
      if (stillCurrent) UI.setHeartActive(!!dbMeta?.starred);

      // Normalizer — queue the gain for the new track but do NOT apply it yet.
      // It will be applied in _onPlayPause(true) so the previous song keeps its
      // correct gain all the way until the new song's first sample is heard.
      if (stillCurrent) {
        const normEnabled = Player.getNormalizerEnabled?.();
        if (normEnabled && typeof dbMeta?.normalGain === 'number') {
          _pendingNormGain = dbMeta.normalGain;
          _updateNormValueDisplay(dbMeta.normalGain);
        } else {
          // No cached gain yet (or normalizer off) — neutral when track starts.
          _pendingNormGain = 1.0;
          _updateNormValueDisplay(normEnabled ? null : null);
        }
      }

      // Custom speed per track
      if (stillCurrent) {
        const savedSpeed  = (typeof dbMeta?.customSpeed === 'number') ? dbMeta.customSpeed : null;
        const pinToggle   = document.getElementById('speed-pin-toggle');
        const wasPinned   = _speedPinnedToTrack;
        if (savedSpeed) {
          // Track has a pinned speed — save global speed (once) then apply
          if (_globalSpeedBeforePin === null) {
            _globalSpeedBeforePin = Player.getTempo() ?? 1.0;
          }
          _applyTempoUI(savedSpeed, false); // don't overwrite global settings
          _speedPinnedToTrack = true;
          if (pinToggle) pinToggle.classList.add('on');
        } else {
          // No pinned speed — if previous track was pinned, restore global speed
          if (wasPinned && _globalSpeedBeforePin !== null) {
            _applyTempoUI(_globalSpeedBeforePin, true);
            _globalSpeedBeforePin = null;
          }
          _speedPinnedToTrack = false;
          if (pinToggle) pinToggle.classList.remove('on');
        }
      }

      // Speed badge — always reflects current tempo (already set above)
      _updateSpeedBadge(Player.getTempo());

      const bestName   = dbMeta?.displayName || track.displayName || track.name || '';
      const bestArtist = dbMeta?.artist      || track.artist      || '';
      const bestAlbum  = dbMeta?.album       || track.albumName   || '';
      const bestYear   = dbMeta?.year        || track.year        || '';
      // Fix I8: resolutor canónico compartido (manual > coverBlob > URL estable) —
      // antes el player priorizaba la URL externa sobre el arte embebido y podía
      // mostrar una portada distinta a la del Home para la misma canción.
      const _resolved = _resolveCoverPriority(track.id, dbMeta);
      let bestThumb = _resolved?.url || safeThumb;

      // Patch the Meta cache with DB values so subsequent _enrichTrack() calls
      // (e.g. _onPlayPause, queue navigation) return the correct enriched names.
      // Guard coverUrl — never write the 'id3' sentinel into the cache as a real URL.
      if (typeof Meta !== 'undefined') {
        Meta.forcePatch(track.id, {
          title:    bestName   || undefined,
          artist:   bestArtist || undefined,
          album:    bestAlbum  || undefined,
          year:     bestYear   || undefined,
          coverUrl: (bestThumb && bestThumb !== 'id3') ? bestThumb : undefined,
        });
      }

      // Re-render player with DB-correct names
      if (stillCurrent) {
        const dbEnriched = {
          ...enriched,
          displayName:  bestName,
          artist:       bestArtist,
          albumName:    bestAlbum,
          year:         bestYear,
          thumbnailUrl: bestThumb || enriched.thumbnailUrl,
        };
        UI.updateMiniPlayer(dbEnriched, Player.isPlaying());
        UI.updateExpandedPlayer(dbEnriched, Player.isPlaying());
        if (bestName) document.title = `${bestName} — Savart`;
      }

      // Save to recents so Home shows it in "Canciones recientes"
      // Use null for thumbnailUrl when the cover is an ephemeral Object URL (blob:)
      // or the 'id3' sentinel — both are invalid across sessions.
      const _recentThumb = (bestThumb && !bestThumb.startsWith('blob:') && bestThumb !== 'id3')
        ? bestThumb : null;
      const recentData = {
        id:           track.id,
        name:         track.name,
        displayName:  bestName,
        type:         'song',
        artist:       bestArtist,
        thumbnailUrl: _recentThumb,
        thumbnailLink: track.thumbnailLink || null,
        folderId:     track.parents?.[0]  || track.folderId || null,
        // Preserve SD fields so the recents store never loses them on re-write
        ...(track.isSoundrop ? { isSoundrop: true, videoId: track.videoId } : {}),
        ...(track.embedBlocked ? { embedBlocked: true } : {}), // candado chip SD
        ...(track.durationSec > 0 ? { durationSec: track.durationSec } : {}),
      };
      // Radio Emisoras: nunca debe aparecer en "Canciones recientes" / Historial
      // ni en topPlayed del Home — son streams en vivo, no pistas de la librería.
      if (!track.isRadio) {
        DB.addRecent(recentData).then(() => {
          Sync.push('recents');
          // Debounce: track-start fires very close to sync events — collapse into one render
          if (UI.getCurrentView() === 'home') _loadHomeData({ debounce: true });
        }).catch(() => {});

        // Add to playback history
        DB.addToHistory({
          id:           track.id,
          name:         track.name,
          displayName:  bestName,
          artist:       bestArtist,
          thumbnailUrl: bestThumb,           // may be blob:/id3 — db.js filters those out
          thumbnailLink: track.thumbnailLink || null, // stable Drive CDN URL as fallback
          folderId:     track.parents?.[0] || track.folderId || null,
        }).then(() => {
          Sync.push('history');
          // Refresco tras COMMIT del historial (es lo que alimenta "Canciones
          // recientes" del Home) — colapsa con el debounce del addRecent en un
          // solo render y garantiza que la canción recién tocada ya esté escrita.
          if (UI.getCurrentView() === 'home') _loadHomeData({ debounce: true });
        }).catch(() => {});

        // Persist display fields to metadata store so topPlayed can show them.
        // Only write non-empty values to avoid overwriting enriched fields with blanks.
        const _metaUpdate = { name: track.name, folderId: recentData.folderId };
        if (bestName)         _metaUpdate.displayName  = bestName;
        // Fix C6: NUNCA persistir blob: (muere al recargar y pisaba el centinela
        // 'id3') ni URLs volátiles de Drive — solo URLs estables.
        if (_isStableCoverUrl(bestThumb)) _metaUpdate.thumbnailUrl = bestThumb;
        if (bestArtist)       _metaUpdate.artist       = bestArtist;
        if (track.isSoundrop) { _metaUpdate.isSoundrop = true; _metaUpdate.videoId = track.videoId; }
        if (track.durationSec > 0) _metaUpdate.durationSec = track.durationSec;
        DB.setMeta(track.id, _metaUpdate).catch(() => {});
      }

      // ── Proactive early cover fetch ────────────────────────────────────────────
      // If there's no cover yet but we have artist metadata, query Last.fm in the
      // background WITHOUT waiting for the blob to download.  This makes covers
      // appear faster on slow connections and for songs with no local blob cache.
      // _onBlobReady may later find a better (ID3-embedded) cover — that is fine,
      // it will overwrite this one via the protected isId3 path.
      const _hasManual = (dbMeta?.manualAt || 0) > 0;
      // skipAutoEnrich (reset a virgen): el enriquecimiento automático queda vetado
      if (!bestThumb && !_hasManual && !dbMeta?.skipAutoEnrich && bestArtist && (bestAlbum || bestName)) {
        (async () => {
          try {
            const stillCurrent = () => Player.getCurrentTrack()?.id === track.id;
            let earlyUrl = null;

            if (typeof Lastfm !== 'undefined') {
              if (bestAlbum) {
                earlyUrl = await Lastfm.fetchCover(bestArtist, bestAlbum).catch(() => null);
              }
              if (!earlyUrl) {
                earlyUrl = await Lastfm.fetchCoverByTrack(bestArtist, bestName || track.name).catch(() => null);
              }
            }

            if (earlyUrl) {
              // Persist so _loadHomeData and future sessions pick it up
              DB.setMeta(track.id, { thumbnailUrl: earlyUrl }).catch(() => {});
              Meta.forcePatch(track.id, { coverUrl: earlyUrl });

              // Patch all visible surfaces (home cards, rows, queue) immediately
              _updateHomeCardThumbnail(track.id, earlyUrl);
              _updateRowThumbnail(track.id, earlyUrl, false);
              _updateQueueItemCover(track.id, earlyUrl);

              // Update player if track is still current
              if (stillCurrent()) {
                const cur = Player.getCurrentTrack();
                const e2  = _enrichTrack(cur);
                UI.updateMiniPlayer(e2, Player.isPlaying());
                if (UI.isExpandedPlayerVisible()) UI.updateExpandedPlayer(e2, Player.isPlaying());
              }

              // If home is visible, refresh it so recents card shows the cover
              if (UI.getCurrentView() === 'home') _loadHomeData().catch(() => {});
            }
          } catch (_) { /* non-fatal — _onBlobReady will try again */ }
        })();
      }
    });

    // Schedule sync for play counts (incremented by player.js after audio starts)
    setTimeout(() => Sync.push('playcounts'), 3000);
  }

  function _onPlayPause(isPlaying) {
    // Cancel loading spinner the moment audio actually starts playing
    if (isPlaying) {
      _cancelLoadingSpinner();
      // Apply the normalizer gain that was queued during loading.
      // Done here (not in _onTrackChange) so the previous song keeps its
      // correct gain right up until the new song's first sample is heard.
      _trackLoading = false;
      if (_pendingNormGain !== null) {
        Player.setNormalizerGain(_pendingNormGain);
        _pendingNormGain = null;
      }
    }
    // Body class drives EQ bar visibility across all views — setActiveSongRow reads it
    document.body.classList.toggle('audio-playing', !!isPlaying);
    const track = Player.getCurrentTrack();
    const enriched = _enrichTrack(track);
    UI.updateMiniPlayer(enriched, isPlaying);
    UI.updateExpandedPlayer(enriched, isPlaying);
    // Re-mark active row — renderHome (and other renders) create fresh DOM nodes
    // that lose the .active class; re-applying here keeps EQ bars in sync.
    UI.setActiveSongRow(track?.id ?? null);
  }

  // Track which song ID has already had its duration persisted this session
  // so we don't write to DB on every timeupdate tick.
  // _onDurationReady: fires once per track via the player's loadedmetadata event.
  // audio.duration is accurate here. DB save happens in _playCurrentTrack (player.js)
  // as part of the same setMeta write — no separate DB call needed here.
  // v3.5.739: si el archivo no declara bitrate (m4a, MP3 raros…), se calcula con el peso real
  // y la duración real — nunca con la cabeza de 3 MB del arranque rápido (duración falsa).
  function _fillMissingKbps(track) {
    const cur = Player.getCurrentTrack();
    if (!cur || !track || cur.id !== track.id || cur.isSoundrop || cur.isRadio) return;
    if (Player.isFastStart?.()) return;
    const dur = Player.getDuration();
    const size = Number(cur.size) || 0;
    if (!(dur > 0 && size > 0)) return;
    if (Meta.getCached(cur.id)?.bitrate || cur.bitrate) return;
    const kbps = Math.round((size * 8) / (dur * 1000));
    if (!(kbps > 0 && kbps < 10000)) return;
    Meta.patchCached(cur.id, { bitrate: kbps });
    const el = document.getElementById('pexp-badge-kbps');
    if (el && /—/.test(el.textContent)) el.textContent = `${kbps} kbps`;
  }

  function _onDurationReady(track, durationSec) {
    if (!(durationSec > 0)) return;
    setTimeout(() => _fillMissingKbps(track), 300);
    UI.updateBrowseSongDuration(track.id, durationSec);
    UI.updateLibrarySongDuration(track.id, durationSec);
    // Sync durationSec to other devices. Debounce is 2000ms — the DB write in
    // player.js _playCurrentTrack (which happens after play() resolves, ~100ms after
    // loadedmetadata) will have committed well before the sync push reads from DB.
    if (typeof Sync !== 'undefined') Sync.push('metadata');
  }

  function _onProgress(currentTime, duration) {
    UI.updateProgress(currentTime, duration);
    if (UI.isExpandedPlayerVisible()) {
      UI.updateExpandedPlayerProgress(currentTime, duration);
    }
    // Radio Emisoras: re-evaluate the 15s/30s rewind/forward buttons on every
    // tick, since the buffered range they depend on keeps moving.
    const _curTrack = Player.getCurrentTrack();
    if (_curTrack?.isRadio) {
      UI.updateRadioSeekButtons(Player.getRadioDvrState());
    }
  }

  function _onQueueChange(queue, index) {
    // Re-render queue panel if it's currently open, preserving scroll position
    // so that removing/adding items doesn't jump the list back to the top.
    if (UI.isQueuePanelVisible()) {
      _enrichQueueDurations(queue).then(enrichedQ => {
        UI.renderQueuePanel(enrichedQ, index, { preserveScroll: true });
      }).catch(() => { UI.renderQueuePanel(queue, index, { preserveScroll: true }); });
      _prefetchQueueCovers(queue).catch(() => {});
    }

    // Radio refill: if the queue is running low, fetch another batch
    if (_radioModeActive && !_radioInFlight) {
      const remaining = queue.length - index - 1;
      if (remaining <= 2) {
        // v3.5.540: diferido — la pista que está arrancando (fast-start /
        // preload) tiene prioridad de red sobre las búsquedas de radio.
        _deferRadioUntilPlaying(() => {
          if (_radioArtists.length > 1) {
            _triggerRadioForArtists(_radioArtists, null).catch(() => {});
          } else if (_radioArtist) {
            _triggerRadio(_radioArtist, null).catch(() => {});
          }
        });
      }
    }

    // Persist queue so it can be restored after closing and re-opening the app
    _savePlayerState();
  }

  function _onPlayerError({ type, message, item }) {
    // message may be a bare i18n key — translate it if so
    const text = (typeof UI !== 'undefined' && UI.t) ? (UI.t(message) || message) : message;
    UI.showToast(text, 'error');
    if (type === 'auth') {
      UI.showTokenBanner();
    }
  }

  /**
   * Called by Player when an SD track load is abandoned and the previous Drive
   * track is restored. Updates the UI back to the restored track.
   * @param {Object|null} prevItem — the Drive item that is now playing again
   */
  function _onSdAborted(prevItem) {
    _cancelLoadingSpinner();
    if (!prevItem) return;
    const enriched = _enrichTrack(prevItem);
    const isPlaying = Player.isPlaying();
    UI.updateMiniPlayer(enriched, isPlaying);
    UI.updateExpandedPlayer(enriched, isPlaying);
    UI.setActiveSongRow(prevItem.id);
    document.title = `${enriched.displayName} — Savart`;
  }

  /* ── Metadata / cover art ────────────────────────────────── */

  /**
   * Enrich a DriveItem with cached ID3 metadata (cover art, artist, album, year).
   * Returns the original item if no metadata is cached yet.
   * @param {DriveItem|null} track
   * @returns {DriveItem|null}
   */
  function _enrichTrack(track) {
    if (!track || typeof Meta === 'undefined') return track;
    const meta = Meta.getCached(track.id);
    // Meta cache is patched with DB values by _onTrackChange (via Meta.forcePatch),
    // so meta.title / meta.artist reflect the enriched/manual DB names, not just
    // raw ID3 tags. Prefer cache over track.* (which may be the original filename).
    return {
      ...track,
      displayName:   (meta?.title)    || track.displayName  || track.name,
      artist:        (meta?.artist)   || track.artist        || '',
      albumName:     (meta?.album)    || track.albumName    || '',
      year:          (meta?.year)     || track.year          || '',
      // blob: del track filtrado (fix A3): la cola restaurada de IDB traía
      // object URLs de la sesión anterior — muertos → onerror → placeholder.
      thumbnailUrl:  (meta?.coverUrl)
        || ((track.thumbnailUrl === 'id3' || track.thumbnailUrl?.startsWith('blob:')) ? null : track.thumbnailUrl)
        || null,
      bitrate:       meta?.bitrate      ?? track.bitrate      ?? null,
      sampleRate:    meta?.sampleRate   ?? track.sampleRate   ?? null,
      bitsPerSample: meta?.bitsPerSample ?? track.bitsPerSample ?? null,
      // Prefer Drive API size (always accurate); blob cache is fallback only.
      // _blobSizeCache stores the fast-start partial blob (3 MB) initially —
      // using it first would show 3.0 MB for large files until full download.
      size:          track.size || _blobSizeCache.get(track.id) || 0,
    };
  }

  /**
   * Propagate a manual DB write to every in-memory layer so the miniplayer
   * and expanded player reflect the change immediately — no track reload needed.
   *
   * This is the single chokepoint that keeps Drive DB (IndexedDB) as the
   * source of truth: any time we write metadata to DB, we call this so
   * live UI state stays consistent.
   *
   * Field name mapping:
   *   DB/patch field  →  Meta cache field  →  Player queue field
   *   artist          →  artist            →  artist
   *   album           →  album             →  albumName
   *   year            →  year              →  year
   *   thumbnailUrl    →  coverUrl          →  thumbnailUrl
   *
   * @param {string[]} editedIds  — file IDs whose DB records were updated
   * @param {Object}   dbPatch    — same patch object used in DB.setMeta calls
   */
  function _liveMetaUpdate(editedIds, dbPatch) {
    if (!editedIds?.length || !dbPatch) return;

    // Build Meta-cache-compatible patch (ID3 field names)
    const metaPatch = {};
    if (dbPatch.artist)       metaPatch.artist   = dbPatch.artist;
    if (dbPatch.album)        metaPatch.album    = dbPatch.album;
    if (dbPatch.year)         metaPatch.year     = dbPatch.year;
    if (dbPatch.thumbnailUrl) metaPatch.coverUrl = dbPatch.thumbnailUrl;
    if (dbPatch.displayName)  metaPatch.title    = dbPatch.displayName; // Meta cache uses 'title'

    // Build Player-queue-compatible patch (DriveItem field names)
    const queuePatch = {};
    if (dbPatch.artist)       queuePatch.artist       = dbPatch.artist;
    if (dbPatch.album)        queuePatch.albumName    = dbPatch.album;
    if (dbPatch.year)         queuePatch.year         = dbPatch.year;
    if (dbPatch.thumbnailUrl) queuePatch.thumbnailUrl = dbPatch.thumbnailUrl;
    if (dbPatch.displayName)  queuePatch.displayName  = dbPatch.displayName;

    const hasMeta  = Object.keys(metaPatch).length  > 0;
    const hasQueue = Object.keys(queuePatch).length > 0;
    if (!hasMeta && !hasQueue) return;

    let currentAffected = false;
    for (const id of editedIds) {
      if (hasMeta)  Meta.forcePatch(id, metaPatch);
      if (hasQueue && Player.patchQueueItem(id, queuePatch)) {
        currentAffected = true;
      }
      // Also patch _itemCache so future queue builds (from album/search clicks) use
      // the updated metadata instead of stale Drive API fields (e.g. thumbnailLink).
      if (hasQueue) {
        const cached = _itemCache.get(id);
        if (cached) _itemCache.set(id, { ...cached, ...queuePatch });
      }
    }

    // Patch all visible surfaces (home cards, queue rows, library rows) for every
    // edited ID — these are keyed by song ID so they update regardless of playback state.
    const coverUrl = dbPatch.thumbnailUrl && !dbPatch.thumbnailUrl.startsWith('blob:') && dbPatch.thumbnailUrl !== 'id3'
      ? dbPatch.thumbnailUrl : null;
    for (const id of editedIds) {
      // force=true (fix A4): edición manual = autoritativa — debe pisar el
      // cover ID3 pintado; antes la protección 'id3' la bloqueaba en Home/
      // TopList/Pinned mientras el player sí la mostraba (portadas distintas).
      if (coverUrl)           _updateHomeCardThumbnail(id, coverUrl, false, true);
      if (coverUrl)           _updateRowThumbnail(id, coverUrl, false, true);
      if (coverUrl)           _updateTopListThumb(id, coverUrl, false, true);
      if (coverUrl)           _updatePinnedItemCover(id, coverUrl, false, true);
      if (coverUrl)           _updateQueueItemCover(id, coverUrl);
      if (dbPatch.displayName || dbPatch.artist || dbPatch.album || dbPatch.year) {
        _patchMetaText(id, {
          title:  dbPatch.displayName || null,
          artist: dbPatch.artist      || null,
          album:  dbPatch.album       || null,
          year:   dbPatch.year        || null,
        });
      }
    }

    // If the currently-playing track was edited, refresh the player UI
    // directly (no blob reload, no side-effect callbacks).
    if (currentAffected) {
      const current = Player.getCurrentTrack();
      if (current) {
        const enriched = _enrichTrack(current);
        UI.updateMiniPlayer(enriched, Player.isPlaying());
        if (UI.isExpandedPlayerVisible()) {
          UI.updateExpandedPlayer(enriched, Player.isPlaying());
        }
      }
    }
  }

  /**
   * Called by Player once the blob is ready (cache hit or fresh download).
   * Parses ID3/FLAC tags and applies cover art + text metadata to UI.
   * @param {DriveItem} item
   * @param {Blob}      blob
   */
  /**
   * Radio mode: search Drive for more songs by the given artist and
   * append them to the queue in shuffle order.
   *
   * Search strategy (2-level expansion):
   *   searchFiles(artist) → artist-named folders → album subfolders → songs
   *   Also takes any audio files whose filenames contain the artist name.
   *
   * @param {string}      artist        - artist name from AudD / ID3 / Last.fm
   * @param {string|null} triggerItemId - if non-null, abort if no longer current track
   */
  async function _triggerRadio(artist, triggerItemId) {
    if (!_radioModeActive || !artist || _radioInFlight) return;

    // For the initial trigger (from _onBlobReady): verify we're still on that track.
    // For refill triggers (from _onQueueChange): triggerItemId is null → skip check.
    if (triggerItemId !== null) {
      const current = Player.getCurrentTrack();
      if (!current || current.id !== triggerItemId) return;
    }

    _radioInFlight = true;
    try {
      console.log(`[Radio] Searching for artist: "${artist}"`);

      // ── Step 0: Local DB lookup ────────────────────────────────
      // Query IndexedDB for all songs scanned with this artist tag.
      // This is fast, works offline, and covers the vast majority of
      // the user's library (every Deep-Scanned song is here).
      // Drive search (Step 1) supplements with any not-yet-scanned files.
      const _normArtistEarly = (artist || '').normalize('NFC').toLowerCase()
        .replace(/['''""".,/#!$%^&*;:{}=`~()[\]]/g, ' ').replace(/\s+/g, ' ').trim();
      const dbAllMeta  = await DB.getAllMetaLight().catch(() => []);
      const dbMatches  = dbAllMeta
        .filter(m => {
          const a = ((m.artist || '').split(';')[0].trim())
            .normalize('NFC').toLowerCase()
            .replace(/['''""".,/#!$%^&*;:{}=`~()[\]]/g, ' ').replace(/\s+/g, ' ').trim();
          return a && a === _normArtistEarly && m.folderId;
        })
        .map(m => ({
          id:          m.id,
          name:        m.name         || m.id,
          displayName: m.displayName  || m.name  || m.id,
          artist:      m.artist       || '',
          album:       m.album        || '',
          thumbnailUrl:m.thumbnailUrl || null,
          folderId:    m.folderId     || null,
          mimeType:    m.mimeType     || 'audio/mpeg',
        }));

      // ── Step 1: Drive full-text search by artist name ─────────
      // v3.5.550: candidatos de radio restringidos al root elegido en Settings
      const results = await _filterSearchToRoot(await Drive.searchFiles(artist));

      // Build the blocked set.
      // Initial trigger (triggerItemId != null): block current queue + prior radio adds
      //   → prevents immediate re-queuing of songs added this session.
      // Refill trigger (triggerItemId === null): block ONLY the current queue
      //   → songs that have already played (left the queue) are recyclable,
      //     so radio keeps working even when the artist has ≤ 25 songs in Drive.
      const { queue } = Player.getQueue();
      const blocked   = triggerItemId !== null
        ? new Set([...queue.map(q => q.id), ..._radioQueuedIds])
        : new Set(queue.map(q => q.id));

      // ── Artist name matcher ────────────────────────────────────
      // Normalizes to NFC (stable unicode composition) + lowercase + strip
      // punctuation, but intentionally PRESERVES accents so that "Maná" and
      // "Mana" remain distinct strings and don't cross-contaminate each other.
      //
      // Song files: matched by cached artist tag only (never by filename).
      //   "Oye Mi Amor.mp3" does NOT match artist "Maná" by name — only
      //   its ID3 artist field does. This prevents false positives like a
      //   song titled "Homenaje a Maná" appearing in a Maná radio.
      //
      // Folders: matched when the artist name appears as a full token inside
      //   the folder name (e.g. "Maná - Discography" ✓, "Ramana" ✗).
      const _normStr = s => (s || '')
        .normalize('NFC')                         // stable composition (é = é)
        .toLowerCase()
        .replace(/['''""".,/#!$%^&*;:{}=`~()[\]]/g, ' ')
        .replace(/\s+/g, ' ').trim();

      const _normArtist = _normStr(artist);

      // Folder name contains the artist as a whole token (word-boundary check).
      // "Maná"            → "Maná - Greatest Hits" ✓  "Ramana" ✗
      // "Christian Nodal" → "Christian Nodal Disco" ✓  "Christian Castro" ✗
      const _folderMatchesArtist = folderName => {
        const n = _normStr(folderName);
        if (n === _normArtist) return true;
        // Split on typical separators and check if any segment is the artist
        const tokens = n.split(/[\s\-–—|,]+/).filter(Boolean);
        // Also allow "ArtistName " at start or " ArtistName" anywhere
        return n.startsWith(_normArtist + ' ') ||
               n.startsWith(_normArtist + '-') ||
               n.includes(' ' + _normArtist + ' ') ||
               n.includes(' ' + _normArtist) ||
               tokens.join(' ').startsWith(_normArtist) ||
               tokens.join(' ') === _normArtist;
      };

      // Returns the known artist for a file (Meta in-memory cache → item cache).
      // Returns null if we have no artist info for this file yet.
      const _cachedArtistFor = f => {
        const meta = (typeof Meta !== 'undefined') ? Meta.getCached(f.id) : null;
        if (meta?.artist) return meta.artist;
        const cached = _itemCache.get(f.id);
        return cached?.artist || f.artist || null;
      };

      // Exact artist match (accent-sensitive, case-insensitive).
      const _artistMatches = a => _normStr(a) === _normArtist;

      // ── Fuzzy title dedup ──────────────────────────────────────
      // Normalizes a song title for near-duplicate detection:
      //   - strips file extension
      //   - strips leading track numbers ("01 - ", "1. ")
      //   - strips common variant tags: (Live), [Remaster], (Acoustic), (feat. X), etc.
      //   - strips accents, punctuation, and collapses whitespace
      // Two songs whose normalized titles match are considered the same song,
      // even when they live in different folders or have different file IDs.
      const _normTitle = name => (name || '')
        .replace(/\.[^.]+$/, '')                     // strip extension
        .normalize('NFD').replace(/[̀-ͯ]/g, '')  // strip accents
        .toLowerCase()
        .replace(/^\d+[\s.\-_]+/, '')                // strip leading track# "01 - "
        .replace(/\s*[\(\[]\s*(?:live|en vivo|acoustic|acustico|remaster(?:ed)?|version|versión|edition|edición|demo|instrumental|radio\s*edit|feat\.?|ft\.?|con\s+|with\s+)[^\)\]]*[\)\]]\s*/gi, '')
        .replace(/['''""".,/#!$%^&*;:{}=`~()[\]]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();

      // Pre-seed seen titles from already-blocked items (current queue + past radio adds)
      // so we don't add a title that's essentially the same as what's already playing.
      const _seenTitles = new Set();
      for (const id of blocked) {
        const qi = queue.find(q => q.id === id) || _itemCache.get(id);
        if (qi) {
          const t = _normTitle(qi.displayName || qi.name);
          if (t) _seenTitles.add(t);
        }
      }

      const candidates = [];
      const seen       = new Set();

      const _collect = (f) => {
        if (seen.has(f.id) || blocked.has(f.id) || !isPlayable(f.mimeType)) return;
        // Fuzzy title check — skip near-duplicate titles (same song, different version)
        const normT = _normTitle(f.displayName || f.name);
        if (normT && _seenTitles.has(normT)) return;
        seen.add(f.id);
        if (normT) _seenTitles.add(normT);
        candidates.push(f);
      };

      // ── Collect Step 0 DB matches first (verified artist tag) ──
      dbMatches.forEach(f => _collect(f));

      // ── Collect Step 1 Drive search results ───────────────────
      // Direct audio files: accept ONLY if the cached artist tag matches.
      // Never match by filename — a song title may mention another artist's name.
      results.files.forEach(f => {
        if (!isPlayable(f.mimeType)) return;
        const a = _cachedArtistFor(f);
        if (a && _artistMatches(a)) _collect(f);
        // If no artist in cache we cannot verify → skip (strict mode).
      });

      // ── Step 2: expand artist-named folders (max 3) ───────────
      // Only expand folders whose name genuinely matches the artist.
      // Accent-sensitive: "Mana" folder won't open for "Maná" radio.
      const artistFolders = results.folders.filter(f => _folderMatchesArtist(f.name)).slice(0, 3);
      const level1 = await Promise.allSettled(
        artistFolders.map(f => Drive.listFolderAll(f.id))
      );

      const albumFolders = [];
      for (const r of level1) {
        if (r.status !== 'fulfilled') continue;
        r.value.files.forEach(_collect);           // loose songs in artist folder
        albumFolders.push(...r.value.folders);     // album subfolders
      }

      // ── Step 3: expand album subfolders (max 8) ───────────────
      const level2 = await Promise.allSettled(
        albumFolders.slice(0, 8).map(f => Drive.listFolderAll(f.id))
      );
      for (const r of level2) {
        if (r.status !== 'fulfilled') continue;
        r.value.files.forEach(_collect);
      }

      if (candidates.length === 0) {
        console.log(`[Radio] No new songs found for: "${artist}"`);
        return;
      }

      // ── Step 4: shuffle and append (max 25 per batch) ─────────
      for (let i = candidates.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
      }
      const toAdd = candidates.slice(0, 25);
      toAdd.forEach(f => { _cacheItem(f); _radioQueuedIds.add(f.id); });

      Player.appendToQueue(toAdd);
      _radioArtist = artist; // confirm for future refill cycles

      UI.showToast(`Radio · ${artist} · +${toAdd.length}`, 'default');
      console.log(`[Radio] ✓ ${toAdd.length} songs queued for: "${artist}"`);

    } catch (err) {
      console.warn('[Radio] Search error:', err);
    } finally {
      _radioInFlight = false;
    }
  }

  /**
   * Enable radio for a batch of songs and immediately trigger queue fills.
   *
   * - Single-artist (album, folder): calls _triggerRadio → +25 from that artist.
   * - Multi-artist  (collection):    calls _triggerRadioForArtists → +25 TOTAL
   *                                  mixed across all unique artists.
   *
   * Call AFTER _resetRadio() and AFTER Player.setQueue() so queue IDs are ready.
   * Always called fire-and-forget.
   *
   * @param {Object[]} songs  — the songs that were just queued
   */
  async function _activateRadioForSongs(songs) {
    if (!songs?.length) return;

    _radioModeActive = true;
    _radioQueuedIds  = new Set(songs.map(s => s.id));

    // Collect unique artists (case-insensitive dedup, preserve order)
    const seen    = new Set();
    const artists = [];
    for (const s of songs) {
      const a   = (_guessArtistFromItem(s) || '').trim();
      const key = a.toLowerCase();
      if (a && !seen.has(key)) { seen.add(key); artists.push(a); }
    }

    if (!artists.length) {
      // No artist info yet — _onBlobReady triggers when first track metadata loads
      return;
    }

    _radioArtist    = artists[0];
    _radioArtists   = artists;
    _radioTriggered = true; // prevent _onBlobReady double-trigger

    // v3.5.540: fast-start SIEMPRE antes que radio — diferir la búsqueda de
    // candidatos hasta que la reproducción ya arrancó (o 4 s máx).
    _deferRadioUntilPlaying(() => {
      if (artists.length > 1) {
        _triggerRadioForArtists(artists, null).catch(() => {});
      } else {
        _triggerRadio(artists[0], null).catch(() => {});
      }
    });
  }

  /* v3.5.540: fast-start antes que radio — las búsquedas de candidatos
     (Drive.searchFiles por artista, lecturas masivas de DB) competían por red
     y CPU con la descarga fast-start de la canción actual y retrasaban el
     arranque. Este helper difiere el trigger de radio hasta que el player ya
     está reproduciendo (>0.3 s de audio) o hasta 4 s como red de seguridad. */
  let _radioDeferPending = false;
  let _radioDeferFn      = null;
  function _deferRadioUntilPlaying(fn, maxWaitMs = 4000) {
    // v3.5.641 (audit M6): si ya hay un trigger en espera, el pedido nuevo
    // NO se descarta — se guarda y reemplaza al anterior. Antes, cambiar de
    // álbum dentro de la ventana de espera descartaba el pedido del álbum
    // nuevo y ejecutaba el closure viejo (artistas del álbum anterior) sin
    // ninguna validación de contexto → la radio mezclaba artistas del álbum
    // equivocado y además dejaba de dispararse para el álbum nuevo.
    _radioDeferFn = fn;
    if (_radioDeferPending) return;
    _radioDeferPending = true;
    const t0 = Date.now();
    const iv = setInterval(() => {
      const started = Player.isPlaying?.() && (Player.getCurrentTime?.() || 0) > 0.3;
      if (started || (Date.now() - t0) >= maxWaitMs) {
        clearInterval(iv);
        _radioDeferPending = false;
        const runFn = _radioDeferFn;
        _radioDeferFn = null;
        setTimeout(() => runFn?.(), 250); // respiro corto tras el arranque
      }
    }, 200);
  }

  /**
   * Multi-artist radio: collect candidates from ALL artists combined, shuffle,
   * append +25 total. Used for collections with various artists, and for refills.
   *
   * @param {string[]}    artists       — list of artist names
   * @param {string|null} triggerItemId — if non-null, aborts if no longer current track
   */
  async function _triggerRadioForArtists(artists, triggerItemId) {
    if (!_radioModeActive || !artists?.length || _radioInFlight) return;
    if (triggerItemId !== null) {
      const current = Player.getCurrentTrack();
      if (!current || current.id !== triggerItemId) return;
    }

    _radioInFlight = true;
    const label = artists.length <= 2
      ? artists.join(', ')
      : `${artists[0]} +${artists.length - 1}`;
    console.log(`[Radio] Multi-artist search: ${artists.join(', ')}`);

    try {
      const _normStr = s => (s || '')
        .normalize('NFC').toLowerCase()
        .replace(/['''""".,/#!$%^&*;:{}=`~()[\]]/g, ' ')
        .replace(/\s+/g, ' ').trim();

      const normArtists    = new Set(artists.map(a => _normStr(a)));
      const _matchesAny    = a => normArtists.has(_normStr((a || '').split(';')[0].trim()));

      const { queue } = Player.getQueue();
      const blocked = triggerItemId !== null
        ? new Set([...queue.map(q => q.id), ..._radioQueuedIds])
        : new Set(queue.map(q => q.id));

      const _normTitle = name => (name || '')
        .replace(/\.[^.]+$/, '')
        .normalize('NFD').replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/^\d+[\s.\-_]+/, '')
        .replace(/\s*[\(\[]\s*(?:live|en vivo|acoustic|acustico|remaster(?:ed)?|version|versión|edition|edición|demo|instrumental|radio\s*edit|feat\.?|ft\.?|con\s+|with\s+)[^\)\]]*[\)\]]\s*/gi, '')
        .replace(/['''""".,/#!$%^&*;:{}=`~()[\]]/g, ' ')
        .replace(/\s+/g, ' ').trim();

      const _seenTitles = new Set();
      for (const id of blocked) {
        const qi = queue.find(q => q.id === id) || _itemCache.get(id);
        if (qi) { const t = _normTitle(qi.displayName || qi.name); if (t) _seenTitles.add(t); }
      }

      const candidates = [];
      const seenIds    = new Set();
      const _collect   = f => {
        if (seenIds.has(f.id) || blocked.has(f.id) || !isPlayable(f.mimeType)) return;
        const normT = _normTitle(f.displayName || f.name);
        if (normT && _seenTitles.has(normT)) return;
        seenIds.add(f.id);
        if (normT) _seenTitles.add(normT);
        candidates.push(f);
      };

      // ── Step 0: DB lookup — all scanned songs for any of the artists ──────
      const dbAll = await DB.getAllMetaLight().catch(() => []);
      dbAll
        .filter(m => _matchesAny(m.artist) && m.folderId)
        .forEach(m => _collect({
          id: m.id, name: m.name || m.id, displayName: m.displayName || m.name || m.id,
          artist: m.artist || '', album: m.album || '', thumbnailUrl: m.thumbnailUrl || null,
          folderId: m.folderId || null, mimeType: m.mimeType || 'audio/mpeg',
        }));

      // ── Step 1: Drive search per artist (finds unscanned songs) ──────────
      for (const artist of artists) {
        try {
          const _normA   = _normStr(artist);
          // v3.5.550: candidatos de radio restringidos al root elegido en Settings
          const results  = await _filterSearchToRoot(await Drive.searchFiles(artist));
          const _isCachedFor = f => {
            const meta = (typeof Meta !== 'undefined') ? Meta.getCached(f.id) : null;
            const a    = meta?.artist || _itemCache.get(f.id)?.artist || f.artist || null;
            return a ? _normStr(a.split(';')[0].trim()) === _normA : false;
          };
          results.files.forEach(f => { if (isPlayable(f.mimeType) && _isCachedFor(f)) _collect(f); });

          const artistFolders = results.folders
            .filter(f => { const n = _normStr(f.name); return n === _normA || n.startsWith(_normA + ' ') || n.startsWith(_normA + '-') || n.includes(' ' + _normA); })
            .slice(0, 2);
          const level1 = await Promise.allSettled(artistFolders.map(f => Drive.listFolderAll(f.id)));
          const albumFolders = [];
          for (const r of level1) {
            if (r.status !== 'fulfilled') continue;
            r.value.files.forEach(_collect);
            albumFolders.push(...r.value.folders);
          }
          const level2 = await Promise.allSettled(albumFolders.slice(0, 4).map(f => Drive.listFolderAll(f.id)));
          for (const r of level2) { if (r.status === 'fulfilled') r.value.files.forEach(_collect); }
        } catch (_) {}
      }

      if (!candidates.length) {
        console.log(`[Radio] No new songs found for: ${artists.join(', ')}`);
        return;
      }

      // Shuffle + take 25 total (mixed across all artists)
      for (let i = candidates.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [candidates[i], candidates[j]] = [candidates[j], candidates[i]];
      }
      const toAdd = candidates.slice(0, 25);
      toAdd.forEach(f => { _cacheItem(f); _radioQueuedIds.add(f.id); });
      Player.appendToQueue(toAdd);
      UI.showToast(`Radio · ${label} · +${toAdd.length}`, 'default');
      console.log(`[Radio] ✓ ${toAdd.length} songs queued for: ${artists.join(', ')}`);

    } catch (err) {
      console.warn('[Radio] Multi-artist error:', err);
    } finally {
      _radioInFlight = false;
    }
  }

  /* ── Volume Normalizer ───────────────────────────────────── */

  /**
   * Analyze the loudness of a blob and store the normalization gain in DB.
   * Uses RMS (Root Mean Square) over the full decoded audio. Target: -16 dBFS.
   * Analysis runs in the background — never blocks playback.
   * @param {string} fileId
   * @param {Blob}   blob
   */
  /**
   * @param {string}  fileId
   * @param {Blob}    blob     – must be the full file (not a fast-start partial)
   * @param {boolean} [force]  – if true, re-analyze even if normalGain already exists in DB
   */
  // background=true: skip the "is this still the current track?" guard — used
  // when pre-analyzing the *next* track during preload (it is never the current track).
  async function _analyzeTrackLoudness(fileId, blob, force = false, background = false) {
    // Skip if already in progress
    if (_normalizingSet.has(fileId)) return;
    const existing = await DB.getMeta(fileId).catch(() => null);
    if (!force && typeof existing?.normalGain === 'number') {
      // Already have a cached gain — just apply it if this is the current track
      if (!background) _applyNormalizerForTrack(fileId, existing.normalGain);
      return;
    }

    _normalizingSet.add(fileId);
    try {
      // Tiny yield — lets the audio graph finish its first buffer fill before we
      // hit the CPU with decoding.  50 ms is enough; the old 400 ms was overly
      // conservative.  The gain won't be heard until _onPlayPause(true) anyway.
      await new Promise(r => setTimeout(r, 50));
      // For foreground analysis: bail if the user has already changed to a different track.
      // For background (preload) analysis: skip this guard — the next track is never current.
      if (!background && Player.getCurrentTrack()?.id !== fileId) return;

      // 1 MB ≈ 62 s at 128 kbps — plenty for accurate gated RMS.
      // Keeping this small is critical on Android where decodeAudioData is slow.
      //
      // For large files we skip the first ~15 % (max 1.5 MB) to avoid quiet
      // intros/fade-ins that would skew the loudness estimate low.
      const ANALYSIS_BYTES = 1 * 1024 * 1024;
      let analysisBlob;
      if (blob.size <= ANALYSIS_BYTES) {
        analysisBlob = blob; // small file — analyse everything
      } else if (blob.size <= ANALYSIS_BYTES * 2) {
        analysisBlob = blob.slice(0, ANALYSIS_BYTES); // medium — first 1 MB
      } else {
        // Large file: skip the quiet intro portion
        const skip = Math.min(Math.floor(blob.size * 0.15), 1.5 * 1024 * 1024);
        analysisBlob = blob.slice(skip, skip + ANALYSIS_BYTES);
      }

      // Decode into Float32 PCM via a temporary (silent) AudioContext
      const arrayBuf = await analysisBlob.arrayBuffer();
      const tmpCtx   = new (window.AudioContext || window.webkitAudioContext)();
      let decoded;
      try {
        decoded = await tmpCtx.decodeAudioData(arrayBuf);
      } finally {
        tmpCtx.close().catch(() => {});
      }

      // ── Gated RMS (simplified EBU R128) ───────────────────────
      // 400ms blocks, two-pass gate:
      //   Pass 1 — absolute: skip blocks below −70 dBFS (silence/noise floor)
      //   Pass 2 — relative: skip blocks > 20 dB below pass-1 average
      //            (excludes quiet outros, ambient sounds, fade-outs)
      //
      // Performance: sample every 4th value — 4× faster with negligible error
      // for RMS/peak measurement on typical music signals.
      const STEP        = 4;
      const numChannels  = decoded.numberOfChannels;
      const blockSamples = Math.round(decoded.sampleRate * 0.4);
      const numBlocks    = Math.ceil(decoded.length / blockSamples);
      const ABS_GATE     = Math.pow(10, -70 / 20);

      // Single pass: compute per-block RMS and global peak simultaneously.
      const blockRms = new Float32Array(numBlocks);
      let truePeak   = 0;
      for (let b = 0; b < numBlocks; b++) {
        const s0 = b * blockSamples, s1 = Math.min(s0 + blockSamples, decoded.length);
        let sq = 0, count = 0;
        for (let ch = 0; ch < numChannels; ch++) {
          const d = decoded.getChannelData(ch);
          for (let i = s0; i < s1; i += STEP) {
            const v = d[i]; sq += v * v; count++;
            const a = v < 0 ? -v : v; if (a > truePeak) truePeak = a;
          }
        }
        blockRms[b] = count > 0 ? Math.sqrt(sq / count) : 0;
      }

      let p1Sq = 0, p1N = 0;
      for (let b = 0; b < numBlocks; b++)
        if (blockRms[b] >= ABS_GATE) { p1Sq += blockRms[b] * blockRms[b]; p1N++; }

      let gSq = 0, gN = 0;
      if (p1N > 0) {
        const rel = Math.sqrt(p1Sq / p1N) * Math.pow(10, -10 / 20);
        for (let b = 0; b < numBlocks; b++)
          if (blockRms[b] >= ABS_GATE && blockRms[b] >= rel) { gSq += blockRms[b] * blockRms[b]; gN++; }
      }
      if (gN === 0) { for (let b = 0; b < numBlocks; b++) gSq += blockRms[b] * blockRms[b]; gN = numBlocks; }
      if (gN === 0) return;

      const rms = Math.sqrt(gSq / gN);
      if (rms === 0) return;

      const TARGET_DB = -14; // -14 dBFS ≈ Spotify / AES recommended level
      const dbRMS     = 20 * Math.log10(rms);
      const gainDb    = TARGET_DB - dbRMS;

      // Clamp: reduce up to −12 dB (loud tracks), boost up to +6 dB (quiet tracks).
      // +6 dB cap prevents the normalizer from over-boosting dynamic recordings
      // where the measured RMS is lower than the perceived loudness.
      const MAX_BOOST_DB = 6;
      let gainDbClamped = Math.max(-12, Math.min(MAX_BOOST_DB, gainDb));
      let linearGain    = Math.pow(10, gainDbClamped / 20);

      // ── True-peak limiter ────────────────────────────────────
      // truePeak was collected inline above — no second pass needed.
      if (truePeak > 0) {
        const maxSafeGain = Math.pow(10, -1 / 20) / truePeak;
        if (linearGain > maxSafeGain) {
          linearGain    = maxSafeGain;
          gainDbClamped = 20 * Math.log10(linearGain);
          console.log(`[Normalizer] True-peak limiter: capped at ${gainDbClamped.toFixed(1)} dB (peak=${(20 * Math.log10(truePeak)).toFixed(1)} dBFS)`);
        }
      }

      console.log(`[Normalizer] ${fileId}: rms=${dbRMS.toFixed(1)} dBFS → gain=${gainDbClamped > 0 ? '+' : ''}${gainDbClamped.toFixed(1)} dB (${gN}/${numBlocks} blocks, ${(analysisBlob.size / 1024 / 1024).toFixed(1)} MB)`);

      // Persist
      await DB.setMeta(fileId, { normalGain: linearGain, normalGainDb: gainDbClamped }).catch(() => {});
      if (typeof Sync !== 'undefined') Sync.push('metadata');

      // Apply if this is still the current track and normalizer is enabled
      _applyNormalizerForTrack(fileId, linearGain);

    } catch (err) {
      console.warn('[Normalizer] Analysis failed for', fileId, err?.message);
    } finally {
      _normalizingSet.delete(fileId);
    }
  }

  /**
   * Apply a cached normalization gain for the given track if it is still playing.
   * @param {string} fileId
   * @param {number} linearGain
   */
  // Maximum boost the normalizer will ever apply, in linear gain.
  // Matches MAX_BOOST_DB in _analyzeTrackLoudness. Applying the cap here too
  // ensures tracks whose normalGain was stored under the old +12 dB limit are
  // silently capped without requiring re-analysis.
  const _NORM_MAX_LINEAR = Math.pow(10, 6 / 20); // +6 dB

  function _applyNormalizerForTrack(fileId, linearGain) {
    const current = Player.getCurrentTrack();
    if (!current || current.id !== fileId) return;
    const capped = Math.min(linearGain, _NORM_MAX_LINEAR);
    if (_trackLoading) {
      // Audio hasn't started yet — defer so the old song keeps its gain while loading.
      // _onPlayPause(true) will pick this up and apply it at the right moment.
      _pendingNormGain = capped;
      _updateNormValueDisplay(capped);
    } else {
      Player.setNormalizerGain(capped);
      _updateNormValueDisplay(capped);
    }
  }

  /**
   * Update the normalizer dB label in the EQ screen and the player badge.
   * @param {number|null} linearGain  – null = no data (shows "—")
   */
  function _updateNormValueDisplay(linearGain) {
    _lastNormLinearGain = linearGain; // kept for language-change re-render
    const el          = document.getElementById('eq-norm-value');
    const badge       = document.getElementById('pexp-badge-norm');
    const normEnabled = Player.getNormalizerEnabled?.();

    if (linearGain == null) {
      if (el) el.textContent = '—';
      if (badge) badge.style.display = 'none';
      return;
    }
    const db    = 20 * Math.log10(linearGain);
    const dbStr = (db >= 0 ? '+' : '') + db.toFixed(1) + ' dB';
    if (el) el.textContent = dbStr;

    // Show badge only when normalizer is active and we have a real value
    if (badge) {
      if (normEnabled) {
        badge.textContent   = dbStr;
        badge.style.display = '';
      } else {
        badge.style.display = 'none';
      }
    }
  }

  /**
   * Update the speed badge in the expanded player with the current tempo.
   * @param {number} rate  – playback rate (e.g. 1.0, 1.25)
   */
  function _updateSpeedBadge(rate) {
    const badge = document.getElementById('pexp-badge-speed');
    if (badge) badge.textContent = rate.toFixed(2) + ' X';
  }

  /**
   * Apply a playback rate to the player + all slider/display elements.
   * @param {number} rate        – e.g. 1.05
   * @param {boolean} [save=true] – whether to persist via _saveSettings()
   */
  function _applyTempoUI(rate, save = true) {
    Player.setTempo(rate);
    const sliderVal = Math.round(rate * 100);
    const oSlider = document.getElementById('overlay-tempo-slider');
    const oVal    = document.getElementById('overlay-tempo-val');
    const s       = document.getElementById('tempo-slider');
    const sv      = document.getElementById('tempo-val');
    const display = rate.toFixed(2) + '×';
    if (oSlider) oSlider.value = sliderVal;
    if (oVal)    oVal.textContent = display;
    if (s)       s.value = sliderVal;
    if (sv)      sv.textContent = display;
    _updateSpeedBadge(rate);
    if (save) _saveSettings();
  }

  async function _onBlobReady(item, blob) {
    if (typeof Meta === 'undefined') return;
    try {
      // Pass 1: parse a 1MB head slice — avoids loading a 50MB+ ArrayBuffer into memory
      // just to read a tag that is almost always in the first few hundred KB.
      // This is the single biggest RAM savings for large audio files (FLAC, high-bitrate MP3).
      const _headBlob = blob.size > 1024 * 1024 ? blob.slice(0, 1024 * 1024) : blob;
      let meta = await Meta.parse(item.id, _headBlob);

      // Pass 2: if no cover was found and the full file is larger, retry with the full blob.
      // Covers embedded beyond the 1MB boundary (rare, usually hi-res art) are found here.
      if (!meta.coverUrl && !meta.coverBlob && blob.size > 1024 * 1024) {
        const fullMeta = await Meta.parse(item.id, blob, true).catch(() => null);
        if (fullMeta?.coverUrl) meta = fullMeta;
      }

      // Fallback: try DB coverBlob (e.g. stored by a previous session's _onBlobReady).
      if (!meta.coverUrl) {
        const dbCover = await DB.getMeta(item.id).catch(() => null);
        if (dbCover?.coverBlob) {
          const injected = Meta.injectCover(item.id, dbCover.coverBlob);
          if (injected) meta = { ...meta, coverUrl: injected };
        }
      }

      // Cache blob.size so _enrichTrack can always provide it — v3.5.739: SOLO si es el archivo
      // completo. Con arranque rápido el blob es la cabeza de 3 MB: usarlo dejaba el chip y la
      // línea del archivo en "3.0 MB" aunque Drive ya diera el peso real.
      const _realSize = Number(item.size) || 0;
      if (blob.size > 0 && !(_realSize > 0 && blob.size < _realSize * 0.95)) {
        _blobSizeCache.set(item.id, blob.size);
        item = { ...item, size: blob.size };
      }
      // v3.5.739: bitrate de MP3 cuando la etiqueta ID3 es más grande que la porción leída
      if (!meta.bitrate && (/\.mp3$/i.test(item.name || '') || /mpeg/i.test(item.mimeType || ''))) {
        const br = await Meta.mp3BitrateFromBlob(blob);
        if (br) { meta = { ...meta, bitrate: br }; Meta.patchCached(item.id, { bitrate: br }); }
      }

      // Read DB meta first — needed to guard against overwriting manual edits
      const dbMeta = await DB.getMeta(item.id).catch(() => null);
      const playManual = (dbMeta?.manualAt || 0) > 0;

      // Manual cover always wins — restore the DB URL immediately so every check
      // below (AudD, Last.fm, folder, Meta.patchCached, _applyMeta) uses it and
      // never replaces it with the ID3 blob that Meta.parse just extracted.
      if (playManual && dbMeta?.thumbnailUrl && dbMeta.thumbnailUrl !== 'id3' && !dbMeta.thumbnailUrl.startsWith('blob:')) {
        meta.coverUrl = dbMeta.thumbnailUrl;
      }

      // Persist embedded cover blob immediately — playlists/favorites can use it
      // across sessions without re-parsing the file.
      // Skip if the user has manually set a custom cover (manualAt > 0).
      // Also stamp thumbnailUrl:'id3' so the list row uses the fresh blob
      // instead of a stale Google Drive CDN thumbnail.
      if (meta?.coverBlob && !playManual) {
        DB.setMeta(item.id, { coverBlob: meta.coverBlob, thumbnailUrl: 'id3' }).catch(() => {});
        if (meta.coverUrl) UI.updateBrowseSongThumb?.(item.id, meta.coverUrl);
      }

      // Priority soft scan: stamp softScannedAt immediately so the sequential
      // _softScanFolder skips this file (it was already fully parsed while playing).
      // Also write whatever ID3 text we have now, and update the browse row cover+text.
      if (!dbMeta?.softScannedAt && !playManual) {
        const _spPatch = { softScannedAt: Date.now() };
        if (meta.title)  _spPatch.displayName    = meta.title;
        if (meta.artist) { _spPatch.artist = meta.artist; _spPatch.artistInferred = false; }
        if (meta.album)  _spPatch.album           = meta.album;
        if (meta.year)   _spPatch.year            = meta.year;
        DB.setMeta(item.id, _spPatch).catch(() => {});
        // If this song's folder is currently open in Browse, refresh the row right now
        const _spParent = item.parents?.[0];
        if (_spParent && _browseFolderId === _spParent) {
          const _spArtist  = meta.artist || dbMeta?.artist       || null;
          const _spAlbum   = meta.album  || dbMeta?.album        || null;
          const _spDisplay = meta.title  || dbMeta?.displayName  || null;
          UI.updateBrowseSongMeta(item.id, _spArtist, _spAlbum, _spDisplay);
          if (meta.coverUrl) _updateRowThumbnail(item.id, meta.coverUrl, !!meta.coverBlob);
        }
      }

      /* ── PASS 1 — IDENTIFICATION ──────────────────────────────
         Goal: assemble the best possible artist / title / album
         from every local source. AudD runs here if anything is
         still missing — its output feeds Pass 2 (Last.fm / Lyrics).
         Cover is NOT the goal here; only identity metadata.
      ─────────────────────────────────────────────────────────── */

      // 1a. DB — data persisted from a previous session
      // (AudD artist/title/album stored earlier, or cached thumbnailUrl)
      if (dbMeta) {
        // title/displayName: safe to restore unconditionally — was never propagated.
        if (!meta.title && dbMeta.displayName) meta.title = dbMeta.displayName;

        // artist/album: only restore from DB when there is evidence these values came
        // from this song specifically (ID3 parse stored coverBlob, AudD identified it,
        // or the user set them manually).  Without such evidence the DB value may be
        // a contaminated entry written by the old _propagateAlbumMeta behaviour —
        // treating it as correct would cause Last.fm to return another song's cover.
        const _dbMetaTrusted = !!(dbMeta.coverBlob || dbMeta.auddTried || (dbMeta.manualAt || 0) > 0);
        if (!meta.artist && dbMeta.artist && _dbMetaTrusted) meta.artist = dbMeta.artist;
        if (!meta.album  && dbMeta.album  && _dbMetaTrusted) meta.album  = dbMeta.album;

        // Restore a previously-found external cover URL (not a Drive thumbnail)
        if (!meta.coverUrl) {
          const stored = dbMeta.coverUrl || dbMeta.thumbnailUrl;
          const isExternal = stored
            && !stored.startsWith('blob:')
            && !stored.includes('googleusercontent.com')
            && !stored.includes('googleapis.com');
          if (isExternal) meta.coverUrl = stored;
        }
      }

      // 1b. Drive appProperties — synced from another device
      if (item.appProperties) {
        if (!meta.coverUrl && item.appProperties.s_cover)  meta.coverUrl = item.appProperties.s_cover;
        if (!meta.artist   && item.appProperties.s_artist) meta.artist   = item.appProperties.s_artist;
        if (!meta.title    && item.appProperties.s_title)  meta.title    = item.appProperties.s_title;
        if (!meta.album    && item.appProperties.s_album)  meta.album    = item.appProperties.s_album;
      }

      // 1c. AudD fingerprinting — runs when any key identity field is missing
      //     (artist, title, or cover). Being here means its results are available
      //     to Last.fm and Lyrics in Pass 2 below.
      const _needsAudd = (!meta.coverUrl || !meta.artist || !meta.title) && !dbMeta?.skipAutoEnrich;
      if (_needsAudd && typeof Audd !== 'undefined') {
        try {
          const sample = blob.slice(0, 1024 * 1024); // first 1MB is enough for fingerprinting
          const result = await Audd.identify(sample);
          if (result) {
            if (!meta.coverUrl && result.coverUrl) meta.coverUrl = result.coverUrl;
            if (!meta.title    && result.title)    meta.title    = result.title;
            if (!meta.artist   && result.artist)   meta.artist   = result.artist;
            if (!meta.album    && result.album)    meta.album    = result.album;
            // Persist everything AudD found.
            // thumbnailUrl: only write when the user has NOT manually set a cover
            // (playManual = manualAt > 0).  AudD is auto-enrichment — it must never
            // overwrite a deliberate manual choice, even when the user edited only
            // artist/title and left the cover intact.
            const update = { auddTried: true };
            if (result.title)                   update.displayName  = result.title;
            if (result.artist)                  update.artist       = result.artist;
            if (result.album)                   update.album        = result.album;
            if (result.coverUrl && !playManual) update.thumbnailUrl = result.coverUrl;
            DB.setMeta(item.id, update).catch(() => {});
          }
        } catch (_) { /* network / API error — non-fatal */ }
      }

      // 1d. Filename / folder-hierarchy fallback — runs when artist is still unknown
      //     after ID3, DB, appProperties, and AudD.  _guessArtistFromItem walks:
      //       1. filename pattern "Artist - Title.mp3"
      //       2. parent folder chain (up to 4 levels, skips album-like names)
      //     This gives Last.fm a real artist to query in Pass 2, and the result is
      //     persisted to DB so the name shows everywhere (queue, home, top-played…).
      if (!meta.artist) {
        const guessed = _guessArtistFromItem(item);
        if (guessed) meta.artist = guessed;
      }

      /* ── PASS 2 — ENRICHMENT ──────────────────────────────────
         Goal: find cover art using the best metadata now available
         (which may include artist/album/title found by AudD above).
         Last.fm runs with artist+album or artist+title.
         Folder image is the last resort.
      ─────────────────────────────────────────────────────────── */

      // 2a. Last.fm by album (album.getInfo — most reliable when album is known)
      if (!meta.coverUrl && !playManual && !dbMeta?.skipAutoEnrich && typeof Lastfm !== 'undefined' && meta.artist && meta.album) {
        const lfmUrl = await Lastfm.fetchCover(meta.artist, meta.album);
        if (lfmUrl) {
          meta.coverUrl = lfmUrl;
          DB.setMeta(item.id, { thumbnailUrl: lfmUrl }).catch(() => {});
        }
      }

      // 2b. Last.fm by track (track.getInfo — works with artist+title alone)
      if (!meta.coverUrl && !playManual && !dbMeta?.skipAutoEnrich && typeof Lastfm !== 'undefined' && meta.artist && (meta.title || item.displayName)) {
        const trackTitle = meta.title || item.displayName;
        const lfmUrl = await Lastfm.fetchCoverByTrack(meta.artist, trackTitle);
        if (lfmUrl) {
          meta.coverUrl = lfmUrl;
          DB.setMeta(item.id, { thumbnailUrl: lfmUrl }).catch(() => {});
        }
      }

      // 2c. Folder cover — generic fallback shared by all songs in the folder.
      // Track this separately so _propagateAlbumMeta only shares the folder-level
      // art (not the track-specific ID3/Last.fm cover) with sibling songs.
      let _folderCoverForSiblings = null;
      if (!meta.coverUrl) {
        const folderId = item.parents?.[0];
        if (folderId) {
          meta.coverUrl = await _getFolderCover(folderId);
          _folderCoverForSiblings = meta.coverUrl; // safe to propagate — shared by whole folder
        }
      }

      /* ── FINALIZE ─────────────────────────────────────────────
         Write enriched metadata to the in-memory Meta cache,
         apply to UI, prefetch lyrics, and trigger radio if needed.
      ─────────────────────────────────────────────────────────── */

      Meta.patchCached(item.id, {
        coverUrl: meta.coverUrl || undefined,
        artist:   meta.artist   || undefined,
        title:    meta.title    || undefined,
        album:    meta.album    || undefined,
      });

      // Persist the final enriched identity back to DB so home / top-played
      // can show it in future sessions without replaying the song.
      // (ID3 artist / Last.fm artist are NOT otherwise saved to DB.)
      {
        const _persist = {};
        if (meta.artist) _persist.artist      = meta.artist;
        if (meta.title)  _persist.displayName = meta.title;
        if (meta.album)  _persist.album       = meta.album;
        if (meta.year)   _persist.year        = meta.year;
        if (meta.track)  _persist.track       = meta.track;
        if (Object.keys(_persist).length > 0) DB.setMeta(item.id, _persist).catch(() => {});
      }

      // Propagate album text + folder-level cover to sibling songs in the same folder.
      // Track-specific covers (ID3, Last.fm, AudD) are intentionally NOT propagated —
      // each song discovers its own cover through the prefetch pipelines.
      _propagateAlbumMeta(item, meta, _folderCoverForSiblings).catch(() => {});

      _applyMeta(item, meta);

      // If home is currently visible and any enrichment happened (cover OR text),
      // reload home data so recents cards always reflect the latest values.
      // _applyMeta already patched the DOM in-place; _loadHomeData keeps the
      // data model consistent so subsequent re-renders (live sync) are correct too.
      if ((meta.artist || meta.title || meta.coverUrl) && UI.getCurrentView() === 'home') {
        _loadHomeData().catch(() => {});
      }

      // Prefetch lyrics now that artist + title are fully resolved
      if (typeof Lyrics !== 'undefined' && meta.artist && (meta.title || item.displayName)) {
        const lyricsTitle = meta.title || item.displayName;
        Lyrics.fetch(meta.artist, lyricsTitle).catch(() => {});
        const expanded = document.getElementById('player-expanded');
        if ((expanded?.classList.contains('showing-lyrics') || _isLyricsOverlayOpen()) &&
            Player.getCurrentTrack()?.id === item.id) {
          _loadLyricsForCurrentTrack();
        }
      }

      // Radio mode: trigger initial Drive search once, after full identification.
      // Priority: meta.artist (ID3/AudD — most accurate, from the actual file)
      //         → _radioArtist (pre-seeded at click time from item.artist or folder guess)
      //         → filename/folder extraction as last resort.
      // meta.artist must come FIRST so a pre-seeded folder-name guess (_radioArtist)
      // never overrides the real artist found by AudD during this playback session.
      if (_radioModeActive && !_radioTriggered) {
        const radioArtist = meta.artist || _radioArtist || _guessArtistFromItem(item);
        if (radioArtist) {
          _radioTriggered = true;
          _radioArtist    = radioArtist;
          _triggerRadio(radioArtist, item.id).catch(() => {});
        }
      }

      // Loudness normalization — skip if this is a fast-start partial blob.
      // A partial blob (exactly 3 MB) only covers the file's beginning — the
      // RMS from it would be inaccurate for the full track. _onFullBlobReady
      // fires with the complete file once the background download finishes,
      // and will trigger analysis then. For non-fast-start plays (cached or
      // small files), blob is the full file so we analyze immediately.
      const _itemSize = parseInt(item.size, 10) || 0;
      const _isPartialBlob = _itemSize > 0 && blob.size < _itemSize * 0.95;
      if (!_isPartialBlob) {
        _analyzeTrackLoudness(item.id, blob).catch(() => {});
      }

    } catch (err) {
      console.warn('[App] Meta parse error:', err);
    }
  }

  /**
   * Called by Player once the full file finishes background download (fast-start).
   * Triggers accurate loudness analysis now that the complete audio data is available.
   * Forces re-analysis even if a previous (partial-blob) gain is already saved.
   */
  function _onFullBlobReady(item, blob) {
    _analyzeTrackLoudness(item.id, blob, /* force= */ true).catch(() => {});
    // v3.5.739: terminado el arranque rápido ya hay duración real → completar kbps si faltaba
    setTimeout(() => _fillMissingKbps(item), 4000);
  }

  /**
   * Called by Player after the next track's full blob is pre-downloaded and cached.
   * Pre-analyzes loudness so normalGain is already in DB when the track starts —
   * no reset-to-1.0 flash on track change.
   */
  function _onPreloadComplete(item, blob) {
    _analyzeTrackLoudness(item.id, blob, /* force= */ false, /* background= */ true).catch(() => {});
  }

  /**
   * Find (and cache) a cover image from a Drive folder.
   * First call: hits Drive API, downloads the image blob, creates object URL.
   * Subsequent calls for same folder: returns cached URL instantly.
   * @param {string} folderId
   * @returns {Promise<string|null>}
   */
  async function _getFolderCover(folderId) {
    if (_folderCoverCache.has(folderId)) return _folderCoverCache.get(folderId);

    // Check for a persisted cover blob from a previous session
    try {
      const stored = await DB.getState('folderCover:' + folderId);
      if (stored?.blob) {
        const url = URL.createObjectURL(stored.blob);
        _folderCoverCache.set(folderId, url);
        return url;
      }
    } catch (_) {}

    try {
      const imgFile = await Drive.findCoverImage(folderId);
      if (!imgFile) {
        _folderCoverCache.set(folderId, null);
        return null;
      }

      // Use thumbnailLink if available (saves a full download)
      if (imgFile.thumbnailLink) {
        // thumbnailLink is a Google-signed URL — works as <img src>
        _folderCoverCache.set(folderId, imgFile.thumbnailLink);
        return imgFile.thumbnailLink;
      }

      // Otherwise download the full image blob, make an object URL, and persist it
      const blob = await Drive.downloadFile(imgFile.id);
      const url  = URL.createObjectURL(blob);
      _folderCoverCache.set(folderId, url);
      DB.setState('folderCover:' + folderId, { blob }).catch(() => {});
      return url;
    } catch (err) {
      console.warn('[App] Folder cover fetch failed:', err.message);
      _folderCoverCache.set(folderId, null);
      return null;
    }
  }

  /**
   * Background metadata + cover enrichment for a folder / album view.
   *
   * Pass 0  — DB cache                  (instant, no network; skipped when force=true)
   * Pass 1  — In-memory Meta cache      (instant, session)
   * Pre-2   — ID3 blob parse [force only] (overwrites artist/album/year from file tags first)
   * Pass 2  — MusicBrainz              (text: artist, album, year, track — no file download)
   *             normal: fills empty fields | force: has clean ID3 context → better accuracy
   * Pass 3  — Discogs                  (cover art + album/year via release database)
   *             sequential 1 req/s; respects manual edits (manualAt guard)
   * Pass 4  — ID3 blob parse [normal / cover-only force]
   *             normal: fills what MB missed + embedded cover
   *             force:  only songs without a cover (pre-2 covered the rest)
   * Pass 5  — Cover Art Archive (CAA)  (MusicBrainz cover for songs without embedded art)
   * Pass 6  — Last.fm                  (external cover by artist+album)
   * Pass 7  — AudD.io fingerprinting   (last resort: identifies song from audio)
   *
   * @param {string}      folderId
   * @param {DriveItem[]} files
   */
  /**
   * @param {boolean} [force=false] — when true, performs a full re-enrichment:
   *   • Skips Pass 0 (appProperties/DB restore) so stale data doesn't block MB.
   *   • Forces MB to run on every file regardless of existing text metadata.
   *   • Forces ID3 parse on every file regardless of DOM cover state.
   *   MB is always the primary source; ID3 and AudD fill only what MB missed.
   */
  async function _prefetchAndApplyFolderCovers(folderId, files, force = false) {
    if (!files || files.length === 0) return;

    // ── Pass -1: Ensure every file has folderId + basic info in DB ───────────
    // _inferAlbumMeta (background scan) sets this, but files opened directly
    // via Browse may have never passed through it. Without folderId, _loadAlbums
    // skips the song entirely and the album never appears in the Library.
    if (folderId) {
      await Promise.allSettled(files.map(async file => {
        try {
          const existing = await DB.getMeta(file.id).catch(() => null);
          const patch = {};
          if (!existing?.folderId)    patch.folderId    = folderId;
          if (!existing?.name)        patch.name        = file.name;
          if (!existing?.displayName) patch.displayName = file.displayName || cleanTitle(file.name);
          if (Object.keys(patch).length > 0) DB.setMeta(file.id, { id: file.id, ...patch }).catch(() => {});
        } catch (_) {}
      }));
    }

    // ── Pass 0b: ID3 blob priority — force mode only ──────────────────────────
    // Before any network pass runs in force mode, inject persisted coverBlobs into
    // the Meta in-memory cache and stamp thumbnailUrl:'id3' in DB. This ensures:
    //   (a) DOM rows immediately show the correct embedded cover (not stale external URL)
    //   (b) Meta.getCached is populated → _enrichTrack uses blob URL for the player
    //   (c) thumbnailUrl:'id3' is written to DB → correct behaviour in future sessions
    // This pass must run before the force pre-pass so Meta.getCached already has
    // coverUrl when Meta.parse() is called (which would otherwise hit the cache and
    // skip a fresh parse, losing the chance to stamp 'id3').
    if (force && typeof Meta !== 'undefined') {
      await Promise.allSettled(files.map(async file => {
        try {
          const m = await DB.getMeta(file.id).catch(() => null);
          if (!m?.coverBlob) return;
          if ((m.manualAt || 0) > 0) return; // respect manual cover
          const url = Meta.injectCover(file.id, m.coverBlob);
          if (url) {
            _updateRowThumbnail(file.id, url, true);
            if (m.thumbnailUrl !== 'id3') {
              DB.setMeta(file.id, { thumbnailUrl: 'id3' }).catch(() => {});
            }
          }
        } catch (_) {}
      }));
    }

    // ── Pass 1: in-memory Meta cache (synchronous — zero latency) ───────────────
    // Runs BEFORE the async DB pass so covers already in the session cache appear
    // in the same tick as the row render — no visible flash of missing covers.
    // Only fills rows that have no cover yet.
    if (typeof Meta !== 'undefined') {
      files.forEach(file => {
        if (_rowHasCover(file.id)) return;
        const meta = Meta.getCached(file.id);
        if (meta?.coverUrl) _updateRowThumbnail(file.id, meta.coverUrl, !!meta.coverBlob);
      });
    }

    // ── Pass 0: Drive appProperties + IndexedDB (instant, no network) ─────────
    // 0a. appProperties.s_cover — synced cover from another device via Drive API
    // 0b. external URL (Last.fm / AudD / rescanned) — wins over ID3 blob
    // 0c. coverBlob — ID3 embedded art; used when no external URL exists
    // Skipped on force-rescan so stale synced values don't prevent MB from re-running.
    if (!force) {
      await Promise.allSettled(files.map(async file => {
        try {
          const ap = file.appProperties;
          if (ap?.s_cover) {
            const apDbMeta   = await DB.getMeta(file.id).catch(() => null);
            const apManual   = (apDbMeta?.manualAt || 0) > 0;
            const hasEmbedded = apDbMeta?.coverBlob || apDbMeta?.thumbnailUrl === 'id3';
            if (!apManual && !hasEmbedded) {
              _updateRowThumbnail(file.id, ap.s_cover);
              const save = { thumbnailUrl: ap.s_cover };
              if (ap.s_title)  save.displayName = ap.s_title;
              if (ap.s_artist) save.artist       = ap.s_artist;
              if (ap.s_album)  save.album        = ap.s_album;
              if (ap.s_year)   save.year         = ap.s_year;
              DB.setMeta(file.id, save).catch(() => {});
              return;
            }
          }
          const dbMeta = await DB.getMeta(file.id);
          if (!dbMeta) return;

          // Priority order (mirrors _ensureCoverVisible):
          //  1. Manual URL  — user explicitly chose this
          //  2. External URL (Last.fm / AudD / rescanned) — wins over ID3 blob
          //  3. ID3 blob    — fallback when no external URL exists
          const isExternal = (url) => url && url !== 'id3' && !url.startsWith('blob:');
          const manualUrl   = (dbMeta.manualAt || 0) > 0 && isExternal(dbMeta.thumbnailUrl)
            ? dbMeta.thumbnailUrl : null;
          const externalUrl = !manualUrl && isExternal(dbMeta.thumbnailUrl)
            ? dbMeta.thumbnailUrl : (isExternal(dbMeta.coverUrl) ? dbMeta.coverUrl : null);

          if (manualUrl || externalUrl) {
            _updateRowThumbnail(file.id, manualUrl || externalUrl);
            return;
          }
          if (dbMeta.coverBlob && typeof Meta !== 'undefined') {
            const url = Meta.injectCover(file.id, dbMeta.coverBlob);
            if (url) { _updateRowThumbnail(file.id, url, true); return; }
          }
        } catch (_) {}
      }));
    }

    // ── Force pre-pass: ID3 first (when force=true) ──────────────────────────
    // In force mode, ID3 runs BEFORE MusicBrainz so MB gets clean artist/album context
    // directly from the actual audio file tags. MB then overwrites with its canonical data
    // if it finds a match. In normal mode this block is skipped — MB runs first (Pass 2).
    if (force && typeof Meta !== 'undefined') {
      const forceId3Queue = [...files];
      const CONCURRENCY_PRE = 3;
      async function forceId3Worker() {
        while (forceId3Queue.length > 0) {
          const file = forceId3Queue.shift();
          try {
            let blob = await DB.getCachedBlob(file.id);
            if (!blob) blob = await Drive.downloadFileHead(file.id);
            if (!blob) continue;
            const meta = await Meta.parse(file.id, blob);
            if (!meta) continue;
            const textPatch = {};
            // Respect manual edits: if the user has manually set these fields
            // (manualAt > 0), ID3 tags from the audio file must NOT overwrite them.
            // The user explicitly chose different values — trust that decision.
            const existingForForce = await DB.getMeta(file.id).catch(() => null);
            const isManuallyEdited = (existingForForce?.manualAt || 0) > 0;
            if (meta.title  && !isManuallyEdited) textPatch.displayName = meta.title;
            if (meta.artist && !isManuallyEdited) textPatch.artist = meta.artist;
            if (meta.album  && !isManuallyEdited) textPatch.album  = meta.album;
            if (meta.year   && !isManuallyEdited) textPatch.year   = meta.year;
            if (meta.track)  textPatch.track = meta.track; // track# is safe to always update
            if (Object.keys(textPatch).length > 0) {
              await DB.setMeta(file.id, textPatch).catch(() => {});
              _patchMetaText(file.id, {
                title:  meta.title  || null,
                artist: meta.artist || null,
                album:  meta.album  || null,
                year:   meta.year   || null,
              });
            }
            if (meta.coverUrl && !isManuallyEdited) {
              _updateRowThumbnail(file.id, meta.coverUrl, true);
              if (meta.coverBlob) {
                // Stamp thumbnailUrl:'id3' alongside coverBlob so future sessions
                // and _enrichTrack know to prefer the embedded art over any external URL.
                DB.setMeta(file.id, { coverBlob: meta.coverBlob, thumbnailUrl: 'id3' }).catch(() => {});
              }
            }
            if (Player.getCurrentTrack()?.id === file.id) _applyMeta(file, meta);
          } catch (_) {}
        }
      }
      await Promise.allSettled(Array.from({ length: CONCURRENCY_PRE }, () => forceId3Worker()));
    }

    // ── Pass 2: MusicBrainz — text metadata ───────────────────────────────────
    // MB is the authoritative source: artist, album, year always come from MB when found.
    // In force mode, ID3 pre-pass has already set correct context so MB gets accurate input.
    // ID3 (Pass 4) only fills fields MB left empty. AudD (Pass 7) fills what ID3 also missed.
    // Sequential: 1 req/sec rate limit.
    // v3.5.540: SOLO en force (rescan explícito) — en el soft-scan/apertura normal
    // del browse MusicBrainz NO debe actuar (decisión de Erick: el flujo normal es
    // ID3-only; MB queda para el rescan manual, que es fuente de verdad).
    if (force && typeof MusicBrainz !== 'undefined') {
      const mbQueue = [];
      for (const file of files) {
        try {
          const m = await DB.getMeta(file.id);
          if (m?.mbTried) continue;
          // Skip external enrichment for songs explicitly reset to virgin (no auto-enrich on folder open)
          if (!force && m?.skipAutoEnrich) continue;
          const title = m?.displayName || m?.name || file.name || '';
          if (!title) continue;
          // On force-rescan always query MB. On normal load, skip if all text fields are filled.
          const needsText = force || !m?.artist || !m?.album || !m?.year || !m?.track;
          if (!needsText) { DB.setMeta(file.id, { mbTried: true }).catch(() => {}); continue; }
          mbQueue.push({ file, title, artist: m?.artist || '', album: m?.album || '', m: m || {} });
        } catch (_) {}
      }

      let anyTrackFoundMB = false;
      for (const { file, title, artist, album, m } of mbQueue) {
        if (_browseRescanAbort || _albumRescanAbort || _libRescanAbort) break; // abort check
        try {
          const result = await MusicBrainz.lookup(file.id, title, artist, album);
          DB.setMeta(file.id, { mbTried: true }).catch(() => {});
          if (!result) continue;

          const patch = {};
          // MB is the canonical metadata source and normally wins for artist/album/year.
          // Exception: if the user manually edited these fields (manualAt > 0), their
          // choice takes priority over what MB found — the file tags may be wrong/missing.
          const mbManualGuard = (m.manualAt || 0) > 0;
          if (result.track   && !m.track)               patch.track         = result.track;
          if (result.artist  && !mbManualGuard)          patch.artist        = result.artist;
          if (result.album   && !mbManualGuard)          patch.album         = result.album;
          if (result.year    && !mbManualGuard)          patch.year          = result.year;
          if (result.releaseMbid)                        patch.mbReleaseMbid = result.releaseMbid;

          if (Object.keys(patch).filter(k => k !== 'mbReleaseMbid').length > 0 || patch.mbReleaseMbid) {
            // Derive a stable CAA cover URL from the MBID and store locally.
            // Never overwrite a manually set cover (manualAt > 0 = user took ownership).
            if (patch.mbReleaseMbid && !m.thumbnailUrl && !mbManualGuard) {
              patch.thumbnailUrl = `https://coverartarchive.org/release/${patch.mbReleaseMbid}/front-250`;
              _updateRowThumbnail(file.id, patch.thumbnailUrl);
            }
            await DB.setMeta(file.id, patch);
            if (patch.artist || patch.album || patch.year) {
              _patchMetaText(file.id, {
                title:  null,
                artist: patch.artist || m.artist || null,
                album:  patch.album  || m.album  || null,
                year:   patch.year   || m.year   || null,
              });
            }
            if (patch.track) anyTrackFoundMB = true;
            const logParts = Object.entries(patch).filter(([k]) => k !== 'mbReleaseMbid').map(([k,v]) => `${k}:${v}`);
            if (logParts.length) console.log(`[MusicBrainz] ✓ ${result.artist || artist} — ${title}`, logParts.join(' '));
          }
        } catch (_) { /* non-fatal */ }
      }
      if (anyTrackFoundMB && _libInDetail) _resortAlbumDetail(files).catch(() => {});
    }

    // ── Pass 3: Discogs — cover art + metadata enrichment ─────────────────────
    // Runs after MusicBrainz so MB text context (artist, album) is available to
    // build a precise Discogs query. Fills covers for files MB/CAA didn't match,
    // and backfills album/year gaps.
    // Sequential at 1 req/s (Discogs unauthenticated rate limit is 25/min).
    if (typeof Discogs !== 'undefined') {
      for (const file of files) {
        if (_browseRescanAbort || _albumRescanAbort || _libRescanAbort) break; // abort check
        try {
          const m = await DB.getMeta(file.id).catch(() => null);
          // Never overwrite a manually set cover
          if ((m?.manualAt || 0) > 0) continue;
          // Skip external enrichment for songs explicitly reset to virgin (no auto-enrich on folder open)
          if (!force && m?.skipAutoEnrich) continue;
          // In normal mode only process files that still lack a cover
          const needsCover = !_rowHasCover(file.id);
          if (!force && !needsCover) continue;
          // Never call Discogs for songs that already have an embedded ID3 cover in DB —
          // even if the DOM row hasn't painted it yet (not in session cache).
          // Without this guard, Discogs writes a thumbnailUrl to DB that persists and
          // overrides the ID3 cover in future sessions.
          if (!force && (m?.coverBlob || m?.thumbnailUrl === 'id3')) continue;

          const artist = m?.artist || '';
          const title  = m?.displayName || m?.name || file.name || '';
          const album  = m?.album  || '';
          if (!artist && !title) continue;

          const result = await Discogs.lookup(file.id, artist, title, album);
          if (!result) continue;

          const patch = {};
          if (result.year   && !m?.year)  patch.year  = result.year;
          if (result.album  && !m?.album) patch.album = result.album;
          // Apply cover: in force mode also update songs that lack a persisted URL
          const wantsCover = needsCover || (force && !m?.thumbnailUrl);
          if (result.coverUrl && wantsCover) {
            patch.thumbnailUrl = result.coverUrl;
            _updateRowThumbnail(file.id, result.coverUrl);
          }
          if (Object.keys(patch).length > 0) {
            await DB.setMeta(file.id, patch).catch(() => {});
            if (patch.album || patch.year) {
              _patchMetaText(file.id, {
                title:  null,
                artist: m?.artist  || null,
                album:  patch.album || m?.album || null,
                year:   patch.year  || m?.year  || null,
              });
            }
          }
        } catch (_) { /* non-fatal */ }
      }
    }

    // ── Pass 4: ID3 blob parse — text + embedded cover ────────────────────────
    // In force mode: ID3 pre-pass already ran before MB with full overwrite rights.
    //   Pass 4 here only handles songs that failed the pre-pass (no cached blob, no cover yet).
    //   Text is fill-only — MB already had its turn and is authoritative.
    // In normal mode: MB ran first; ID3 fills remaining gaps + embedded cover.
    // displayName always comes from ID3 — it's the cleanest display title source.
    // Embedded cover = highest priority (isId3=true, protected from external overwrite).
    const needEnrichment = force
      ? files.filter(file => !_rowHasCover(file.id))   // pre-pass covered the rest
      : files.filter(file => {
          const eid = CSS.escape(file.id);
          const img = document.querySelector(`.top-list-item[data-id="${eid}"] .top-list-thumb img`)
                   || document.querySelector(`.song-row[data-id="${eid}"] .song-thumb img`);
          if (!img || img.dataset.coverSrc !== 'id3') return true;
          const artistEl = document.querySelector(`.top-list-item[data-id="${eid}"] .top-list-artist`);
          return !!(artistEl && !artistEl.textContent.trim());
        });
    if (needEnrichment.length > 0 && typeof Meta !== 'undefined') {
      const CONCURRENCY = 3;
      const queue = [...needEnrichment];
      async function id3Worker() {
        while (queue.length > 0) {
          const file = queue.shift();
          try {
            let blob = await DB.getCachedBlob(file.id);
            if (!blob) blob = await Drive.downloadFileHead(file.id);
            if (!blob) continue;
            const meta = await Meta.parse(file.id, blob);
            if (!meta) continue;

            // Fill-only: MB is authoritative (it already ran in Pass 2).
            // Respect manual edits (manualAt > 0): never overwrite user-renamed fields with ID3.
            const existingMeta = await DB.getMeta(file.id).catch(() => null);
            const isManual = (existingMeta?.manualAt || 0) > 0;
            const textPatch = {};
            if (meta.title  && !isManual)              textPatch.displayName = meta.title;
            if (meta.artist && !existingMeta?.artist)  textPatch.artist      = meta.artist;
            if (meta.album  && !existingMeta?.album)   textPatch.album       = meta.album;
            if (meta.year   && !existingMeta?.year)    textPatch.year        = meta.year;
            if (meta.track  && !existingMeta?.track)   textPatch.track       = meta.track;
            if (Object.keys(textPatch).length > 0) {
              DB.setMeta(file.id, textPatch).catch(() => {});
              _patchMetaText(file.id, {
                title:  meta.title          || null,
                artist: textPatch.artist    || null,
                album:  textPatch.album     || null,
                year:   textPatch.year      || null,
              });
            }

            // Embedded cover — top priority (isId3=true)
            // But respect manual edits: if user set a custom cover (manualAt > 0), never overwrite.
            if (meta.coverUrl && !isManual) {
              _updateRowThumbnail(file.id, meta.coverUrl, true);
              // Also stamp thumbnailUrl:'id3' so stale external URLs (Discogs/Last.fm) written
              // in a previous session are cleared and won't reappear next time.
              if (meta.coverBlob) DB.setMeta(file.id, { coverBlob: meta.coverBlob, thumbnailUrl: 'id3' }).catch(() => {});
            }

            if (Player.getCurrentTrack()?.id === file.id) _applyMeta(file, meta);
          } catch (_) { /* non-fatal */ }
        }
      }
      await Promise.allSettled(Array.from({ length: CONCURRENCY }, () => id3Worker()));
    }

    // ── Pass 5: Cover Art Archive (MusicBrainz) ───────────────────────────────
    // For songs still without an embedded ID3 cover but with a MB release ID.
    // CAA URL: https://coverartarchive.org/release/{mbid}/front-250
    if (_browseRescanAbort || _albumRescanAbort || _libRescanAbort) return; // abort check
    if (typeof MusicBrainz !== 'undefined') {
      const caaFiles = files.filter(file => {
        const eid = CSS.escape(file.id);
        const img = document.querySelector(`.top-list-item[data-id="${eid}"] .top-list-thumb img`)
                 || document.querySelector(`.song-row[data-id="${eid}"] .song-thumb img`);
        return !img || img.dataset.coverSrc !== 'id3'; // no embedded cover yet
      });
      if (caaFiles.length > 0) {
        await Promise.allSettled(caaFiles.map(async file => {
          try {
            const m = await DB.getMeta(file.id);
            if (!m?.mbReleaseMbid) return;
            // Never overwrite a manually set cover
            if ((m.manualAt || 0) > 0) return;
            // Fix M2: arte embebido en DB (aunque no esté pintado en el DOM en
            // este momento) — no desplazarlo con la URL de CAA.
            if (m.coverBlob || m.thumbnailUrl === 'id3') return;
            if (m.skipAutoEnrich) return; // item reseteado — sin auto-enrichment
            if (_rowHasCover(file.id)) {
              // Only upgrade if not already an ID3 cover
              const eid = CSS.escape(file.id);
              const img = document.querySelector(`.top-list-item[data-id="${eid}"] .top-list-thumb img`)
                       || document.querySelector(`.song-row[data-id="${eid}"] .song-thumb img`);
              if (img?.dataset.coverSrc === 'id3') return;
            }
            const url = await MusicBrainz.fetchCoverUrl(m.mbReleaseMbid);
            if (!url) return;
            _updateRowThumbnail(file.id, url);
            DB.setMeta(file.id, { thumbnailUrl: url }).catch(() => {});
          } catch (_) {}
        }));
      }
    }

    // ── Pass 6: Last.fm cover lookup ──────────────────────────────────────────
    // Deduped by artist+album inside Lastfm module, so one request per album.
    //
    // Runs in two modes:
    //   • Normal: only for songs without a cover in DOM (primary goal = display cover).
    //   • Force:  also for songs WITH a DOM cover (coverBlob / folder cover.jpg) that
    //             have NO thumbnailUrl in DB. Goal = persist an external URL so other
    //             devices (which don't have the local blob) can show the album thumbnail.
    if (typeof Lastfm === 'undefined') return;
    if (_browseRescanAbort || _albumRescanAbort || _libRescanAbort) return; // abort check
    let lfmEntries; // [{ file, updateDom }]
    if (force) {
      const checks = await Promise.all(files.map(async file => {
        if (!_rowHasCover(file.id)) return { file, updateDom: true };
        const m = await DB.getMeta(file.id).catch(() => null);
        if (!m?.thumbnailUrl) return { file, updateDom: false }; // needs sync backup URL
        return null;
      }));
      lfmEntries = checks.filter(Boolean);
    } else {
      lfmEntries = files
        .filter(file => !_rowHasCover(file.id))
        .map(file => ({ file, updateDom: true }));
    }
    if (lfmEntries.length === 0) return;
    await Promise.allSettled(lfmEntries.map(async ({ file, updateDom }) => {
      try {
        const inMem  = (typeof Meta !== 'undefined') ? Meta.getCached(file.id) : null;
        const dbM    = await DB.getMeta(file.id);
        // Never overwrite a manually set cover
        if ((dbM?.manualAt || 0) > 0) return;
        // Never call Last.fm for songs with an embedded ID3 cover in DB — even when the
        // DOM hasn't painted it yet. Calling Last.fm here would flash the wrong cover.
        if (!force && dbM?.coverBlob) return;

        // Determine artist/album from trusted sources only.
        // Prefer in-memory parse (reliable — from this session's ID3 extraction).
        // DB values are only trusted when there's evidence the song was individually
        // identified: own ID3 blob stored (coverBlob), AudD ran on it, or manual edit.
        // DB artist/album from old _propagateAlbumMeta runs (now fixed) is untrusted
        // and would cause cover bleeding — skip those songs rather than store wrong art.
        const inMemArtist = inMem?.artist || '';
        const inMemAlbum  = inMem?.album  || '';
        if (dbM?.skipAutoEnrich) return; // item reseteado — sin auto-enrichment
        const dbTrusted   = !!(dbM?.coverBlob || dbM?.auddTried || (dbM?.manualAt || 0) > 0);
        const artist      = inMemArtist || (dbTrusted ? (dbM?.artist || '') : '');
        const album       = inMemAlbum  || (dbTrusted ? (dbM?.album  || '') : '');
        if (!artist || !album) return;

        const url = await Lastfm.fetchCover(artist, album);
        if (!url) return;
        if (updateDom) _updateRowThumbnail(file.id, url);
        // Don't overwrite DB with Last.fm URL if the song already has ID3 embedded art —
        // coverBlob is the authoritative local source; thumbnailUrl:'id3' is stamped in Pass 7.5.
        const lfmDbCheck = await DB.getMeta(file.id).catch(() => null);
        if (!lfmDbCheck?.coverBlob) DB.setMeta(file.id, { thumbnailUrl: url }).catch(() => {});
      } catch (_) { /* non-fatal */ }
    }));

    // ── Pass 7: AudD.io audio fingerprinting ──────────────────────────────────
    // Last resort: identifies songs with no metadata at all from their audio content.
    // Limited per folder open to conserve daily quota (CONFIG.AUDD_MAX_PER_FOLDER).
    // v3.5.540: SOLO en force (rescan explícito) — el soft-scan/apertura normal del
    // browse no debe gastar cuota de AudD ni descargar 1MB por canción sin cover.
    if (!force) return;
    if (typeof Audd === 'undefined') return;
    if (_browseRescanAbort || _albumRescanAbort || _libRescanAbort) return; // abort check
    const auddCandidates = files.filter(file => !_rowHasCover(file.id));
    if (auddCandidates.length === 0) return;
    const auddLimit = Math.min(auddCandidates.length, CONFIG.AUDD_MAX_PER_FOLDER || 5);
    for (let i = 0; i < auddLimit; i++) {
      if (_browseRescanAbort || _albumRescanAbort || _libRescanAbort) break; // abort check
      const file = auddCandidates[i];
      try {
        const dbMeta = await DB.getMeta(file.id);
        if (dbMeta?.auddTried) continue;
        const auddManual = (dbMeta?.manualAt || 0) > 0;
        const blob = await Drive.downloadFileHead(file.id, 1024 * 1024);
        if (!blob) continue;
        let result = null;
        try { result = await Audd.identify(blob); }
        catch (_) { continue; } // network error — allow retry next session
        await DB.setMeta(file.id, { auddTried: true });
        if (!result) continue;
        if (result.coverUrl && !auddManual) _updateRowThumbnail(file.id, result.coverUrl);
        const update = { auddTried: true };
        if (result.title    && !auddManual) update.displayName  = result.title;
        if (result.artist   && !auddManual) update.artist       = result.artist;
        if (result.album    && !auddManual) update.album        = result.album;
        if (result.coverUrl && !auddManual) update.thumbnailUrl = result.coverUrl;
        DB.setMeta(file.id, update).catch(() => {});
        console.log(`[Audd] ✓ ${result.artist} — ${result.title}`);
      } catch (_) { /* non-fatal */ }
    }

    // ── Pass 7.5: Final ID3 guarantee ─────────────────────────────────────────
    // All external services have been tried. For any song still showing no cover:
    // (a) coverBlob already in DB but DOM was never updated → show it + stamp.
    // (b) No coverBlob anywhere → download file head, extract embedded art, save both
    //     coverBlob and thumbnailUrl:'id3' so it survives future sessions and syncs.
    // This is the authoritative last resort — runs regardless of which passes failed.
    if (typeof Meta !== 'undefined') {
      const uncoveredNow = files.filter(f => !_rowHasCover(f.id));
      if (uncoveredNow.length > 0) {
        const CONCURRENCY_ID3FB = 3;
        const id3FbQueue = [...uncoveredNow];
        async function id3FallbackWorker() {
          while (id3FbQueue.length > 0) {
            const file = id3FbQueue.shift();
            if (_browseRescanAbort || _albumRescanAbort || _libRescanAbort) return;
            try {
              const m = await DB.getMeta(file.id).catch(() => null);
              if ((m?.manualAt || 0) > 0) continue;
              if (m?.coverBlob) {
                // Case (a): blob already saved — just show it and stamp
                const url = Meta.injectCover(file.id, m.coverBlob);
                if (url) {
                  _updateRowThumbnail(file.id, url, true);
                  if (!_isStableCoverUrl(m?.thumbnailUrl) && m?.thumbnailUrl !== 'id3')
                    DB.setMeta(file.id, { thumbnailUrl: 'id3' }).catch(() => {});
                }
                continue;
              }
              // Case (b): no blob — try extracting from audio file
              let blob = await DB.getCachedBlob(file.id);
              if (!blob) blob = await Drive.downloadFileHead(file.id);
              if (!blob) continue;
              const meta = await Meta.parse(file.id, blob);
              if (!meta?.coverBlob) continue; // genuinely no embedded art
              await DB.setMeta(file.id, { coverBlob: meta.coverBlob, thumbnailUrl: 'id3' }).catch(() => {});
              if (meta.coverUrl) _updateRowThumbnail(file.id, meta.coverUrl, true);
            } catch (_) {}
          }
        }
        await Promise.allSettled(Array.from({ length: CONCURRENCY_ID3FB }, () => id3FallbackWorker()));
      }
    }

    // ── Pass 8: Stamp ID3-cover sentinel ──────────────────────────────────────
    // For songs that ended up with a coverBlob (ID3 embedded art) but NO external
    // thumbnailUrl, write thumbnailUrl:'id3' as a cross-device signal.
    // Other devices receiving this sentinel will extract the cover from the audio
    // file's embedded tags rather than showing no cover at all.
    await Promise.allSettled(files.map(async file => {
      try {
        const m = await DB.getMeta(file.id);
        if (!m?.coverBlob)             return; // no local blob — nothing to signal
        if ((m.manualAt || 0) > 0)     return; // user-edited, leave alone
        if (m.thumbnailUrl === 'id3')  return; // already stamped
        if (_isStableCoverUrl(m.thumbnailUrl)) return; // has real external URL
        await DB.setMeta(file.id, { thumbnailUrl: 'id3' });
      } catch (_) {}
    }));

    // Persist any newly enriched metadata to Drive for cross-device sync
    if (typeof Sync !== 'undefined') Sync.push('metadata');
  }

  /**
   * After a rescan, update the album detail header: title, subtitle, and cover art.
   * Reads fresh meta from DB, finds majority year + album name, picks best cover.
   */
  async function _patchAlbumDetailHeader(songs) {
    const container = document.getElementById('lib-detail-content');
    if (!container) return;
    const nameEl = container.querySelector('.lib-detail-entity-name');
    const subEl  = container.querySelector('.lib-detail-entity-sub');
    const artEl  = container.querySelector('.lib-detail-entity-art');
    if (!nameEl) return;

    // Re-read meta for all songs and tally year + album
    const metas = await Promise.all(songs.map(s => DB.getMeta(s.id).catch(() => null)));
    const yearCounts  = new Map();
    const albumCounts = new Map();
    let artist   = null;
    let coverUrl = null;  // best cover found: ID3 blob > thumbnailUrl

    for (const m of metas) {
      if (!m) continue;
      if (m.year)  yearCounts.set(m.year,  (yearCounts.get(m.year)  || 0) + 1);
      if (m.album) albumCounts.set(m.album, (albumCounts.get(m.album) || 0) + 1);
      if (!artist && m.artist) artist = m.artist;

      // Prefer ID3-embedded blob cover (already resolved to an object URL by Meta)
      if (!coverUrl && typeof Meta !== 'undefined') {
        const cached = Meta.getCached(m.id);
        if (cached?.coverUrl) { coverUrl = cached.coverUrl; continue; }
        if (m.coverBlob) {
          const url = Meta.injectCover(m.id, m.coverBlob);
          if (url) { coverUrl = url; continue; }
        }
      }
      // Fall back to external thumbnail
      if (!coverUrl && m.thumbnailUrl) coverUrl = m.thumbnailUrl;
    }

    const topYear  = [...yearCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;
    const topAlbum = [...albumCounts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null;

    if (!topAlbum) return; // nothing to patch

    // Update or create the entity-year row.
    // After a rescan, always show the green dot; never show the manual dot
    // (resetToVirgin already wiped manualAt for all songs).
    // Build the inner HTML so dots + year coexist without clobbering each other.
    {
      const yearParts = [
        '<span class="album-rescan-dot"></span>',
        topYear ? `(${topYear})` : '',
      ].filter(Boolean).join(' ');

      let yearEl = container.querySelector('.lib-detail-entity-year');
      if (!yearEl) {
        yearEl = document.createElement('div');
        yearEl.className = 'lib-detail-entity-year';
        nameEl.parentNode.insertBefore(yearEl, nameEl);
      }
      yearEl.innerHTML = yearParts;
    }

    // Album name — clean, no year prefix
    nameEl.textContent = topAlbum;

    // Subtitle: artist · N canciones
    if (subEl) {
      subEl.textContent = [artist, songs.length + ' canciones'].filter(Boolean).join(' · ');
    }

    // Update cover art in the entity header
    if (artEl && coverUrl) {
      // Only replace if there's no img yet, or the existing one is from a different source
      const existing = artEl.querySelector('img');
      if (!existing || existing.src !== coverUrl) {
        // Insert surgically to preserve any .rescan-wave-overlay child
        const newImg = document.createElement('img');
        newImg.src = coverUrl;
        newImg.alt = '';
        newImg.style.cssText = 'width:100%;height:100%;object-fit:cover;border-radius:var(--radius-sm)';
        if (existing) {
          existing.replaceWith(newImg);
        } else {
          artEl.querySelector('svg')?.remove();
          const overlay = artEl.querySelector('.rescan-wave-overlay');
          overlay ? artEl.insertBefore(newImg, overlay) : artEl.appendChild(newImg);
        }
      }
    }

    // Show the green dot in the back-row legend (album or collection detail).
    // Hide the manual dot — rescan cleared manualAt for all songs.
    const legendRescan = container.querySelector('.album-detail-legend-rescan, .col-detail-legend-rescan');
    const legendManual = container.querySelector('.album-detail-legend-manual, .col-detail-legend-manual');
    if (legendRescan) legendRescan.style.display = '';
    if (legendManual) legendManual.style.display = 'none';
  }

  /**
   * Force a full re-enrichment of an album's songs, ignoring the mbTried flag.
   * Called from the Rescan button in the album detail view.
   *
   * If any songs have manual edits (manualAt > 0), shows a warning dialog before
   * proceeding. On confirm, manual overrides are cleared so the enrichment pipeline
   * can fully overwrite them. This is the "album-level" rescan — it warns first.
   *
   * @param {Object[]} songs   — song objects currently rendered
   * @param {string}   folderId
   */
  async function onAlbumRescan(songs, folderId) {
    if (_albumRescanRunning) return; // second call while running — ignored (UI handles abort via stopAlbumRescan)
    if (!songs || songs.length === 0) return;

    // ── Check for manual edits and warn before proceeding ──────────────────
    const manualFiles = await _getManualFiles(songs);
    if (manualFiles.length > 0) {
      const n    = manualFiles.length;
      const noun = n === 1 ? UI.t('lbl_song') : UI.t('lbl_songs');
      const warn = n === 1 ? UI.t('rescan_manual_warn_single') : UI.t('rescan_manual_warn');
      const confirmed = await _showRescanDialog(`${n} ${noun} ${warn}`);
      if (!confirmed) return;
      // Note: resetToVirgin below already clears manualAt — no separate clear needed
    }

    _albumRescanRunning = true;
    _albumRescanAbort   = false;
    if (folderId) _setRescanOverlay(folderId, true);

    try {
      UI.showToast(UI.t('toast_rescan_start'));

      // ── Purge orphans: remove DB records for files no longer in Drive ──
      if (folderId) {
        const liveIds = songs.map(s => s.id);
        const pruned  = await DB.purgeOrphans(folderId, liveIds).catch(() => 0);
        if (pruned > 0) console.log(`[App] Purged ${pruned} orphan(s) from folder ${folderId}`);
      }

      if (_albumRescanAbort) { UI.showToast(UI.t('toast_rescan_stopped')); return; }

      // Virgin reset: wipe all enrichment AND manual data — only stars/playCount survive.
      await Promise.all(songs.map(async s => {
        await DB.resetToVirgin(s.id).catch(() => {});
        if (typeof Meta !== 'undefined') Meta.revoke(s.id);
      }));
      if (folderId) _folderCoverCache.delete(folderId);

      await _prefetchAndApplyFolderCovers(folderId, songs, true); // force=true — honours _albumRescanAbort internally

      if (_albumRescanAbort) { UI.showToast(UI.t('toast_rescan_stopped')); return; }

      await _patchAlbumDetailHeader(songs);
      // Mark folder as rescanned BEFORE pushHot so the dot syncs in the hot delta
      if (folderId) {
        await DB.setMeta(folderId, { rescannedAt: Date.now() }).catch(() => {});
        _stampRescanDot(folderId); // show green dot on library card immediately
      }
      if (typeof Sync !== 'undefined') {
        const hotItems = folderId ? [...songs, { id: folderId }] : songs;
        Sync.pushHot(hotItems).catch(() => {});
        Sync.push('metadata');
      }
      _lfmThumbLibrary().catch(() => {});
      UI.showToast(UI.t('toast_rescan_done'));
    } finally {
      _albumRescanRunning = false;
      _albumRescanAbort   = false;
      if (folderId) _setRescanOverlay(folderId, false);
    }
  }

  /** Abort a running album/collection detail rescan. Called from the UI stop button. */
  function stopAlbumRescan() {
    if (_albumRescanRunning) _albumRescanAbort = true;
  }

  /* ── Manual-data helpers for rescan flows ───────────────────
     Before any forced rescan, check if any songs have manual
     edits; if so, warn and clear them so the guard passes.
     ────────────────────────────────────────────────────────── */

  /**
   * Returns the subset of files that have manualAt > 0 in IndexedDB.
   * @param {Object[]} files
   * @returns {Promise<Object[]>}
   */
  async function _getManualFiles(files) {
    const results = await Promise.all(files.map(async f => {
      const m = await DB.getMeta(f.id).catch(() => null);
      return (m?.manualAt || 0) > 0 ? f : null;
    }));
    return results.filter(Boolean);
  }

  /**
   * Clear manual-ownership data (manualAt, coverBlob, displayName) for files
   * that have manualAt > 0. Called after the user confirms they want a full reset.
   * @param {Object[]} files
   */
  async function _clearManualForFiles(files) {
    await Promise.all(files.map(f => DB.clearManualOverrides(f.id).catch(() => {})));
  }

  /**
   * After rendering folder rows, async-patch each row with the green rescan dot
   * and/or blue manual-edits dot based on DB state.
   * Uses a single getAllMeta() call to avoid N round-trips for large folder lists.
   * @param {Object[]} folders  — array of folder objects with .id
   */
  /**
   * After the album/collection grid is painted, fetch ID3 cover blobs one by one
   * and inject them into cards that have no URL-based cover.
   * This keeps the initial render fast — blobs are loaded on demand rather than
   * being pulled into memory with getAllMeta().
   *
   * @param {Object[]} items  — album or collection objects with { folderId, blobId?, coverUrl?, mosaicUrls? }
   */
  async function _patchGridBlobCovers(items) {
    const grid = document.querySelector('#lib-detail-content .lib-album-grid');
    if (!grid || typeof Meta === 'undefined') return;
    for (const item of items) {
      const blobId = item.blobId;
      if (!blobId) continue;
      try {
        const meta = await DB.getMeta(blobId);
        if (!meta?.coverBlob) continue;
        const url = Meta.injectCover(blobId, meta.coverBlob);
        if (!url) continue;
        // Find the card by folderId data attribute
        const card  = Array.from(grid.querySelectorAll('.home-card'))
          .find(c => c.dataset.folderId === item.folderId);
        const artEl = card?.querySelector('.home-card-art');
        if (!artEl) continue;

        if (artEl.classList.contains('home-card-art--mosaic')) {
          // Mosaic card (collections): inject blob into first cell that has no image yet.
          // The cell already has position:relative from CSS so the absolute img works.
          const firstCell = artEl.querySelector('.mosaic-cell');
          if (firstCell && !firstCell.querySelector('img')) {
            const newImg = document.createElement('img');
            newImg.src = url;
            newImg.alt = '';
            newImg.addEventListener('error', () => { newImg.style.display = 'none'; });
            firstCell.appendChild(newImg);
          }
        } else if (!artEl.querySelector('img')) {
          // Non-mosaic card (albums): replace SVG placeholder with single image
          const newImg = document.createElement('img');
          newImg.src = url;
          newImg.alt = '';
          newImg.style.cssText = 'width:100%;height:100%;object-fit:cover;border-radius:var(--radius-md)';
          // Remove SVG placeholder if present; leave overlay untouched
          artEl.querySelector('svg')?.remove();
          const overlay = artEl.querySelector('.rescan-wave-overlay');
          overlay ? artEl.insertBefore(newImg, overlay) : artEl.appendChild(newImg);
        }
      } catch (_) { /* non-fatal */ }
    }
  }

  async function _patchFolderDots(folders) {
    if (!folders.length) return;
    try {
      const [all, savedCols] = await Promise.all([
        DB.getAllMetaLight(),
        DB.getAllCollections().catch(() => []),
      ]);
      // Rescan: folder meta records carry rescannedAt (record id === folderId)
      const rescannedIds = new Set(all.filter(m => m.rescannedAt).map(m => m.id));
      // Manual: any song with manualAt > 0, OR the collection record has manualAt > 0
      const manualFolderIds = new Set();
      for (const m of all) {
        if (m.folderId && (m.manualAt || 0) > 0) manualFolderIds.add(m.folderId);
      }
      for (const col of (savedCols || [])) {
        if ((col.manualAt || 0) > 0) manualFolderIds.add(col.id);
      }
      for (const folder of folders) {
        const row = document.querySelector(`.folder-row[data-id="${CSS.escape(folder.id)}"]`);
        if (!row) continue;
        if (rescannedIds.has(folder.id)) {
          const d = row.querySelector('.folder-rescan-dot');
          if (d) d.style.display = '';
        }
        if (manualFolderIds.has(folder.id)) {
          const d = row.querySelector('.folder-manual-dot');
          if (d) d.style.display = '';
        }
        _syncFolderDots(row);
      }
    } catch (_) { /* non-fatal */ }
  }

  /**
   * Lightweight movement reconciliation for a Browse folder.
   * Compares Drive's live file list against DB's stored folderId values and patches
   * any mismatches — no metadata rescan, only folderId corrections.
   * If any records changed, rebuilds the chip cache and patches visible folder chips.
   *
   * @param {string}   folderId   Drive folder ID just opened.
   * @param {Object[]} liveFiles  Files currently in this folder from Drive.listFolderAll.
   */
  async function _reconcileBrowseFolder(folderId, liveFiles) {
    const liveFileIds = liveFiles.map(f => f.id);
    const changed = await DB.reconcileFolderContents(folderId, liveFileIds);
    if (changed === 0) return; // nothing moved — skip expensive cache rebuild

    // Some folderIds changed — rebuild caches so chips reflect the new DB state.
    await _refreshCollectionCache().catch(() => {});

    // Patch chips for any subfolder rows currently visible in Browse.
    // (The current folder's own chip is rendered by its parent, not here.)
    const screen = document.getElementById('screen-browse');
    if (!screen) return;
    const colCache     = _collectionFolderIdsCache || new Set();
    const knownFolders = _allKnownFolderIdsCache;
    if (!knownFolders) return;

    screen.querySelectorAll('.folder-row[data-id]').forEach(row => {
      const id = row.dataset.id;
      const newType = knownFolders.has(id)
        ? (colCache.has(id) ? 'collection' : 'album')
        : undefined;
      UI.updateBrowseFolderChip?.(id, newType);
    });
  }

  /**
   * Show/hide the rescan dot + dot-legend items based on the current folder's state.
   * - rescan dot on rescan button: shown if folder has rescannedAt
   * - #browse-legend-rescan item: shown if folder has rescannedAt
   * - #browse-legend-manual item: shown if any song in folder has manualAt > 0
   * @param {string} folderId
   */
  async function _updateBrowseLegend(folderId) {
    const legendRescan = document.getElementById('browse-legend-rescan');
    const legendManual = document.getElementById('browse-legend-manual');
    const hide = () => {
      if (legendRescan) legendRescan.style.display = 'none';
      if (legendManual) legendManual.style.display = 'none';
    };
    if (!folderId) { hide(); return; }
    try {
      const [folderMeta, all, colRec] = await Promise.all([
        DB.getMeta(folderId),
        DB.getAllMetaLight(),
        DB.getCollection(folderId).catch(() => null),
      ]);
      const hasRescan = !!(folderMeta?.rescannedAt);
      // Manual: any song in this folder has manualAt, OR the collection record has manualAt
      const hasManual = all.some(m => m.folderId === folderId && (m.manualAt || 0) > 0)
                     || (colRec?.manualAt || 0) > 0;
      if (legendRescan) legendRescan.style.display = hasRescan ? '' : 'none';
      if (legendManual) legendManual.style.display = hasManual ? '' : 'none';
    } catch (_) { hide(); }
  }

  /**
   * Render (or clear) the album/collection identity header in Browse view.
   * Fires after _openFolder sets _browseFolder — resolves DB songs + enriches covers,
   * then calls the appropriate UI render function targeting #browse-entity-header.
   * Clears the container when curType is null (regular folder or root).
   *
   * @param {string}      folderId — Drive ID of the opened folder
   * @param {string|null} curType  — 'album' | 'collection' | null
   */
  async function _renderBrowseEntityHeader(folderId, curType, earlyData = {}) {
    const hdr = document.getElementById('browse-entity-header');
    if (!hdr) return;
    hdr.innerHTML = '';
    if (!curType || !folderId) return;
    // Root folder never shows a header — belt-and-suspenders guard in case the
    // _isRootFolder check in _openFolder missed (e.g. ID format mismatch).
    if (folderId === _rootFolderId) return;

    /* ── Phase 1: render immediately with Drive-API data ─────────────────
       folder.name and the Drive thumbnailLinks are available right away —
       no DB read needed. This makes the header appear in the same frame as
       the song list, matching the library behaviour.                        */
    const earlyFiles  = earlyData.files || [];
    const earlyName   = earlyData.folderName || '';
    // Best available cover from Drive CDN thumbnails (stable https URLs)
    const earlyThumb  = earlyFiles.find(f => _isStableCoverUrl(f.thumbnailUrl))?.thumbnailUrl
                     || earlyFiles.find(f => _isStableCoverUrl(f.thumbnailLink))?.thumbnailLink
                     || null;
    // Minimal song objects for the phase-1 render (song count + play callbacks)
    const earlySongs  = earlyFiles.map(f => ({
      id:          f.id,
      name:        f.name,
      displayName: f.displayName || f.name,
      artist:      f.artist      || '',
      album:       f.albumName   || f.album || '',
      year:        f.year        || '',
      track:       '',
      thumbnailUrl: f.thumbnailUrl || f.thumbnailLink || null,
      folderId,
      durationSec: f.durationMs > 0 ? f.durationMs / 1000 : 0,
    }));

    if (curType === 'album') {
      UI.renderBrowseAlbumHeader({
        folderId,
        name:     earlyName,
        artist:   '',
        year:     null,
        format:   null,
        coverUrl: earlyThumb,
      }, earlySongs);
    } else if (curType === 'collection') {
      const earlyMosaic = earlyFiles
        .filter(f => _isStableCoverUrl(f.thumbnailUrl))
        .slice(0, 4)
        .map(f => f.thumbnailUrl);
      UI.renderBrowseCollectionHeader({
        folderId,
        name:           earlyName,
        // v3.5.523: fase 1 sin cover — el manual real llega en fase 2 (DB);
        // antes se pasaba un thumbnail de una canción al azar como "manual".
        manualCoverUrl: null,
        mosaicUrls:     earlyMosaic,
        artistCount:    0,
        format:         null,
        year:           null,
      }, earlySongs);
    }

    /* ── Phase 2: enrich with DB data and re-render ───────────────────────
       Run the full async pipeline and call renderBrowse*Header again with
       accurate metadata. The header is already visible — this just refines
       it with artist / year / format / better cover.                        */
    try {
      const all   = await DB.getAllMeta();
      if (_browseFolderId !== folderId) return; // user navigated away

      const songs = all.filter(m => m.folderId === folderId);

      // Helper: map a meta record to an enrichable song object
      const _toSong = m => {
        const cached = _itemCache.get(m.id);
        return {
          id:          m.id,
          name:        m.name        || m.id,
          displayName: m.displayName || m.name || m.id,
          artist:      m.artist      || '',
          album:       m.album       || '',
          year:        m.year        || '',
          track:       m.track       || '',
          thumbnailUrl: m.thumbnailUrl || m.coverUrl || null,
          folderId:    m.folderId    || null,
          durationSec: m.durationSec || (cached?.durationMs > 0 ? cached.durationMs / 1000 : 0),
        };
      };

      if (curType === 'album') {
        const _topEntry = map => map.size > 0
          ? [...map.entries()].sort((a, b) => b[1] - a[1])[0][0]
          : null;
        const freshYearCounts   = new Map();
        const freshAlbumCounts  = new Map();
        const freshArtistCounts = new Map();
        let freshCoverUrl = null;
        for (const m of songs) {
          if (m.year)   freshYearCounts.set(m.year,   (freshYearCounts.get(m.year)   || 0) + 1);
          if (m.album)  freshAlbumCounts.set(m.album,  (freshAlbumCounts.get(m.album)  || 0) + 1);
          if (m.artist) freshArtistCounts.set(m.artist, (freshArtistCounts.get(m.artist) || 0) + 1);
          if (!freshCoverUrl && _isStableCoverUrl(m.thumbnailUrl)) freshCoverUrl = m.thumbnailUrl;
          if (!freshCoverUrl && m.coverBlob && typeof Meta !== 'undefined') {
            freshCoverUrl = Meta.injectCover(m.id, m.coverBlob) || null;
          }
        }

        const sorted = songs.map(_toSong).sort((a, b) => {
          const ta = parseInt(a.track, 10), tb = parseInt(b.track, 10);
          if (!isNaN(ta) && !isNaN(tb)) return ta - tb;
          if (!isNaN(ta)) return -1; if (!isNaN(tb)) return 1;
          return (a.displayName || a.name).localeCompare(b.displayName || b.name);
        });
        const enriched = await Promise.all(sorted.map(async s => {
          const url = await _resolveCoverUrl(s.id, s.thumbnailUrl);
          return url ? { ...s, thumbnailUrl: url } : s;
        }));

        const folderRec = all.find(m => m.id === folderId);
        if (!freshCoverUrl) {
          for (const s of enriched) { if (s.thumbnailUrl) { freshCoverUrl = s.thumbnailUrl; break; } }
        }
        if (!freshCoverUrl && _isStableCoverUrl(folderRec?.coverUrl)) {
          freshCoverUrl = folderRec.coverUrl;
        }

        const fmtCounts = new Map();
        songs.forEach(m => {
          const fmt = _formatLabel(m.mimeType, m.name);
          if (fmt) fmtCounts.set(fmt, (fmtCounts.get(fmt) || 0) + 1);
        });
        const computedFormat = fmtCounts.size > 0
          ? [...fmtCounts.entries()].sort((a, b) => b[1] - a[1])[0][0]
          : null;

        const freshAlbum = {
          folderId,
          name:        _topEntry(freshAlbumCounts)  || folderRec?.name || earlyName,
          artist:      _topEntry(freshArtistCounts) || '',
          year:        _topEntry(freshYearCounts)   || null,
          format:      computedFormat,
          coverUrl:    freshCoverUrl                || earlyThumb || null,
          rescannedAt: folderRec?.rescannedAt       || null,
          hasManual:   songs.some(s => (s.manualAt || 0) > 0),
        };

        if (_browseFolderId !== folderId) return;
        UI.renderBrowseAlbumHeader(freshAlbum, enriched);

      } else if (curType === 'collection') {
        const folderRec = all.find(m => m.id === folderId);
        const savedCol  = await DB.getCollection(folderId).catch(() => null) || {};

        if (_browseFolderId !== folderId) return;

        const seenUrls = new Set();
        const mosaicUrls = [];
        for (const m of songs) {
          if (mosaicUrls.length >= 4) break;
          if (_isStableCoverUrl(m.thumbnailUrl) && !seenUrls.has(m.thumbnailUrl)) {
            seenUrls.add(m.thumbnailUrl); mosaicUrls.push(m.thumbnailUrl);
          }
        }
        let blobUrl = null;
        if (mosaicUrls.length === 0 && !savedCol.coverUrl && typeof Meta !== 'undefined') {
          const withBlob = songs.find(m => m.coverBlob);
          if (withBlob) blobUrl = Meta.injectCover(withBlob.id, withBlob.coverBlob) || null;
        }
        const artistSet = new Set(songs.map(m => m.artist).filter(Boolean));
        const fmtCounts = new Map();
        songs.forEach(m => {
          const fmt = _formatLabel(m.mimeType, m.name);
          if (fmt) fmtCounts.set(fmt, (fmtCounts.get(fmt) || 0) + 1);
        });
        const computedFormat = fmtCounts.size > 0
          ? [...fmtCounts.entries()].sort((a, b) => b[1] - a[1])[0][0]
          : null;

        const collection = {
          folderId,
          name:           savedCol.name     || folderRec?.name || earlyName,
          // v3.5.523: SOLO el cover manual guardado — sin fallback a blob/thumb
          // de una canción al azar; sin manual, el header pinta icono de carpeta.
          manualCoverUrl: savedCol.coverUrl || null,
          mosaicUrls,
          artistCount:    artistSet.size,
          format:         computedFormat,
          year:           savedCol.year     || null,
          rescannedAt:    folderRec?.rescannedAt || null,
          hasManual:      !!(savedCol.manualAt) || songs.some(m => (m.manualAt || 0) > 0),
        };

        const sorted = songs.map(_toSong).sort((a, b) =>
          (a.displayName || a.name).localeCompare(b.displayName || b.name)
        );
        const enriched = await Promise.all(sorted.map(async s => {
          const url = await _resolveCoverUrl(s.id, s.thumbnailUrl);
          return url ? { ...s, thumbnailUrl: url } : s;
        }));

        if (_browseFolderId !== folderId) return;
        UI.renderBrowseCollectionHeader(collection, enriched);
      }
    } catch (err) {
      console.warn('[App] _renderBrowseEntityHeader error:', err);
    }
  }

  /**
   * Show the lib-rescan-dialog with a custom message.
   * Resolves true if confirmed, false if cancelled.
   * @param {string} message  — text to show in the description paragraph
   * @returns {Promise<boolean>}
   */
  function _showRescanDialog(message) {
    return new Promise(resolve => {
      const modal      = document.getElementById('lib-rescan-dialog');
      const desc       = document.getElementById('lib-rescan-desc');
      const confirmBtn = document.getElementById('btn-lib-rescan-confirm');
      const cancelBtn  = document.getElementById('btn-lib-rescan-cancel');
      const backdrop   = document.getElementById('lib-rescan-backdrop');
      if (!modal) { resolve(true); return; }

      if (desc) desc.textContent = message;
      modal.style.display = 'flex';

      const finish = (result) => {
        modal.style.display = 'none';
        confirmBtn?.removeEventListener('click', onConfirm);
        cancelBtn?.removeEventListener('click',  onCancel);
        backdrop?.removeEventListener('click',   onCancel);
        resolve(result);
      };
      const onConfirm = () => finish(true);
      const onCancel  = () => finish(false);

      confirmBtn?.addEventListener('click', onConfirm, { once: true });
      cancelBtn?.addEventListener('click',  onCancel,  { once: true });
      backdrop?.addEventListener('click',   onCancel,  { once: true });
    });
  }

  /* ── Library search-results batch rescan ─────────────────────
     Called when the user clicks the rescan button next to the
     library search bar while albums tab is active.
     ────────────────────────────────────────────────────────── */

  let _libRescanRunning        = false;
  let _libRescanAbort          = false;
  let _libRescanActiveFolderId = null;  // folderId currently being processed in _doLibRescan
  let _browseRescanRunning = false;
  let _browseRescanAbort   = false;
  let _albumRescanRunning  = false;
  let _albumRescanAbort    = false;

  /**
   * Sync the lib-rescan button state to reality:
   * - Scanning → always visible, label "Detener", amber scanning class
   * - Idle     → visible only on albums tab with a search term; plain label
   * Call this whenever tab, search text, or scan state changes.
   */
  function _syncLibRescanBtn() {
    const btn  = document.getElementById('btn-lib-rescan');
    const span = btn?.querySelector('span');
    if (!btn) return;
    if (_libRescanRunning) {
      btn.style.display = '';
      btn.classList.add('scanning');
      btn.disabled = false;
      if (span) span.textContent = UI.t('rescan_stop_btn');
    } else {
      btn.disabled = false; // always re-enable when idle (stop may have disabled it)
      btn.classList.remove('scanning');
      if (span) span.textContent = UI.t('rescan_btn');
      const q = (document.getElementById('lib-search-input')?.value || '').trim();
      btn.style.display = (_currentLibTab === 'albums' && q) ? '' : 'none';
    }
  }

  /* ── Album sort helpers ──────────────────────────────────── */

  /** Returns the comparator for _libAlbumSortMode, ignoring accents/punctuation. */
  function _albumCmp() {
    const opts = { sensitivity: 'base', ignorePunctuation: true };
    if (_libAlbumSortMode === 'artist') {
      return (a, b) => {
        const ac = (a.artist || '').localeCompare(b.artist || '', undefined, opts);
        return ac !== 0 ? ac : (a.name || '').localeCompare(b.name || '', undefined, opts);
      };
    }
    return (a, b) => (a.name || '').localeCompare(b.name || '', undefined, opts);
  }

  function _updateLibAlbumSortUI() {
    const label = document.getElementById('lib-album-sort-label');
    if (label) label.textContent = UI.t(_libAlbumSortMode === 'artist' ? 'sort_artist' : 'sort_album');
    document.querySelectorAll('.lib-album-sort-option').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mode === _libAlbumSortMode);
    });
  }

  function _toggleLibAlbumSortDropdown(e) {
    e.stopPropagation();
    const dd      = document.getElementById('lib-album-sort-dropdown');
    const chevron = document.getElementById('lib-album-sort-chevron');
    if (!dd) return;
    _libAlbumSortOpen = !_libAlbumSortOpen;
    dd.style.display = _libAlbumSortOpen ? 'block' : 'none';
    if (chevron) chevron.style.transform = _libAlbumSortOpen ? 'rotate(180deg)' : '';
    _updateLibAlbumSortUI();
  }

  function _closeLibAlbumSortDropdown() {
    const dd      = document.getElementById('lib-album-sort-dropdown');
    const chevron = document.getElementById('lib-album-sort-chevron');
    if (dd) dd.style.display = 'none';
    if (chevron) chevron.style.transform = '';
    _libAlbumSortOpen = false;
  }

  /**
   * Collect visible album folder IDs from the current search results,
   * warn if any songs have manual edits, confirm, then run the rescan.
   */
  async function onLibRescan() {
    // Second tap while running → abort
    if (_libRescanRunning) {
      _libRescanAbort = true;
      const btn  = document.getElementById('btn-lib-rescan');
      const span = btn?.querySelector('span');
      if (span) span.textContent = UI.t('rescan_stopping_btn');
      if (btn)  btn.disabled = true; // prevent rapid re-taps while draining
      return;
    }

    // If a browse rescan is running, stop that too
    if (_browseRescanRunning) {
      _browseRescanAbort = true;
      return;
    }

    // Collect folder IDs of album cards currently visible
    const cards = document.querySelectorAll(
      '#lib-detail-content .home-card[data-folder-id]'
    );
    const folderIds = [];
    for (const card of cards) {
      if (card.style.display !== 'none' && card.dataset.folderId) {
        folderIds.push(card.dataset.folderId);
      }
    }
    if (folderIds.length === 0) {
      UI.showToast(UI.t('toast_rescan_none'), 'warn');
      return;
    }

    // Build a dialog message that mentions both album count AND any manual edits
    const baseMsg   = `${folderIds.length} ${UI.t('rescan_confirm_msg')}`;
    const confirmed = await _showRescanDialog(baseMsg);
    if (!confirmed) return;

    // Set state synchronously NOW — before the fire-and-forget _doLibRescan runs.
    // This prevents any async callback (live-sync poll, _loadAlbums, etc.) that
    // might sneak in between here and _doLibRescan's own _syncLibRescanBtn() call
    // from seeing _libRescanRunning=false and resetting the button back to "Rescanear".
    _libRescanRunning = true;
    _libRescanAbort   = false;
    _syncLibRescanBtn(); // show "Detener" immediately

    _doLibRescan(folderIds);
  }

  /**
   * Show or hide the rescan-wave overlay on all three DOM surfaces for a folder:
   *  1. Album card art (.home-card-art) in the library grid
   *  2. Browse folder icon (.folder-icon) in the browse list
   *  3. Album detail header art (.lib-detail-entity-art) — only when in detail view
   *
   * @param {string}  folderId
   * @param {boolean} active   true = show overlay, false = remove it
   */
  function _setRescanOverlay(folderId, active) {
    const OVERLAY_CLASS = 'rescan-wave-overlay';
    const label = UI.t('scan_status_scanning');

    function waveHTML(showLabel) {
      return `
        <div class="rescan-wave-wrap">
          <svg class="savart-wave-svg" viewBox="0 0 120 32" fill="none" xmlns="http://www.w3.org/2000/svg">
            <path d="M0 16 C5 8,15 8,20 16 C25 24,35 24,40 16 M40 16 C45 8,55 8,60 16 C65 24,75 24,80 16 M80 16 C85 8,95 8,100 16 C105 24,115 24,120 16" stroke="#4A88F5" stroke-width="2.5" stroke-linecap="round"/>
          </svg>
        </div>
        ${showLabel ? `<span class="rescan-wave-label">${label}</span>` : ''}`;
    }

    function applyOverlay(el, showLabel = false) {
      if (!el) return;
      el.querySelector('.' + OVERLAY_CLASS)?.remove();
      if (active) {
        const div = document.createElement('div');
        div.className = OVERLAY_CLASS;
        div.innerHTML = waveHTML(showLabel);
        el.appendChild(div);
      }
    }

    // 1. Album card art in library grid — show label
    applyOverlay(document.querySelector(
      `#lib-detail-content .home-card[data-folder-id="${CSS.escape(folderId)}"] .home-card-art`
    ), true);

    // 2. Browse folder icon — too small for label
    applyOverlay(document.querySelector(
      `.folder-row[data-id="${CSS.escape(folderId)}"] .folder-icon`
    ), false);

    // 3. Album detail header art (only if the detail pane is currently open) — no label
    if (_libInDetail) {
      applyOverlay(document.querySelector('.lib-detail-entity-art'), false);
    }
  }

  /**
   * Immediately stamp the green rescan dot on the album card in the library grid
   * for a given folderId, without waiting for a full _loadAlbums() re-render.
   * Called right after DB.setMeta(folderId, { rescannedAt }) is written.
   */
  function _stampRescanDot(folderId) {
    const card = document.querySelector(
      `#lib-detail-content .home-card[data-folder-id="${CSS.escape(folderId)}"]`
    );
    if (!card) return;
    let yearEl = card.querySelector('.home-card-year');
    if (!yearEl) {
      yearEl = document.createElement('div');
      yearEl.className = 'home-card-year';
      const art = card.querySelector('.home-card-art');
      if (art) art.after(yearEl);
      else card.insertBefore(yearEl, card.querySelector('.home-card-name') || null);
    }
    if (!yearEl.querySelector('.album-rescan-dot')) {
      const dot = document.createElement('span');
      dot.className = 'album-rescan-dot';
      yearEl.insertBefore(dot, yearEl.firstChild);
    }
  }

  /**
   * Immediately erase all visible rescan/manual legend markers for a reset folder.
   * Inverse of _stampRescanDot — called right after DB is cleared so the UI reflects
   * the virgin state without waiting for the user to navigate away and back.
   * @param {string} folderId
   */
  /** Adjust purple dot position depending on whether green is visible alongside it. */
  function _syncFolderDots(row) {
    const rDot = row.querySelector('.folder-rescan-dot');
    const mDot = row.querySelector('.folder-manual-dot');
    if (!rDot || !mDot) return;
    const greenVisible = rDot.style.display !== 'none';
    mDot.style.right = greenVisible ? '13px' : '3px';
  }

  function _eraseRescanLegend(folderId) {
    if (!folderId) return;

    // 1. Browse header legend — only update if this folder is currently open in Browse
    if (folderId === _browseFolderId) _updateBrowseLegend(folderId);

    // 2. Browse subfolder row dots (parent folder is currently showing this folder as a row)
    const folderRow = document.querySelector(`.folder-row[data-id="${CSS.escape(folderId)}"]`);
    if (folderRow) {
      const rDot = folderRow.querySelector('.folder-rescan-dot');
      const mDot = folderRow.querySelector('.folder-manual-dot');
      if (rDot) rDot.style.display = 'none';
      if (mDot) mDot.style.display = 'none';
      _syncFolderDots(folderRow);
    }

    // 3. Library detail legend (album or collection detail view, if currently open)
    const libContent = document.getElementById('lib-detail-content');
    if (libContent) {
      const rLegend = libContent.querySelector('.album-detail-legend-rescan, .col-detail-legend-rescan');
      const mLegend = libContent.querySelector('.album-detail-legend-manual, .col-detail-legend-manual');
      if (rLegend) rLegend.style.display = 'none';
      if (mLegend) mLegend.style.display = 'none';

      // 4. Library card rescan dot (green dot in album / collection grid)
      const dot = libContent.querySelector(`.home-card[data-folder-id="${CSS.escape(folderId)}"] .album-rescan-dot`);
      if (dot) dot.remove();
    }
  }

  /**
   * Run the full rescan pipeline sequentially for a list of folder IDs.
   * Clears manual overrides before enriching so the guard doesn't block.
   */
  async function _doLibRescan(folderIds) {
    // onLibRescan always sets _libRescanRunning=true and calls _syncLibRescanBtn() BEFORE
    // invoking us. We still set state here as a safety net if ever called directly.
    if (!_libRescanRunning) {
      _libRescanRunning = true;
      _libRescanAbort   = false;
      _syncLibRescanBtn(); // show "Detener" immediately, stay visible across tab switches
    }

    UI.showToast(`${UI.t('toast_rescan_start').replace('…', '')} (${folderIds.length})…`);

    let done    = 0;
    let aborted = false;
    for (const folderId of folderIds) {
      if (_libRescanAbort) { aborted = true; break; }
      _libRescanActiveFolderId = folderId;
      _setRescanOverlay(folderId, true);
      try {
        const page = await Drive.listFolderScan(folderId);
        const songs = page.audioFiles || [];
        if (songs.length === 0) { done++; continue; }

        const liveIds = songs.map(s => s.id);
        await DB.purgeOrphans(folderId, liveIds).catch(() => {});

        // Virgin reset: wipe all enrichment AND manual data — only stars/playCount survive.
        await Promise.all(songs.map(async s => {
          await DB.resetToVirgin(s.id).catch(() => {});
          if (typeof Meta !== 'undefined') Meta.revoke(s.id);
        }));
        _folderCoverCache.delete(folderId);

        await _prefetchAndApplyFolderCovers(folderId, songs, true);
        await DB.setMeta(folderId, { rescannedAt: Date.now() }).catch(() => {});
        _stampRescanDot(folderId); // show green dot immediately on the card
        if (typeof Sync !== 'undefined') {
          Sync.pushHot([...songs, { id: folderId }]).catch(() => {});
        }
        done++;
      } catch (err) {
        console.warn('[LibRescan] Error on folder', folderId, err);
        done++;
      } finally {
        _libRescanActiveFolderId = null;
        _setRescanOverlay(folderId, false);
      }
    }

    _libRescanRunning = false;
    _libRescanAbort   = false;
    _syncLibRescanBtn(); // restore button label/visibility based on current tab+search

    if (aborted) {
      UI.showToast(UI.t('toast_rescan_stopped'));
    } else {
      if (typeof Sync !== 'undefined') Sync.push('metadata');
      _lfmThumbLibrary().catch(() => {});
      UI.showToast(`${UI.t('toast_rescan_done')} (${done})`);
      // Refresh albums grid so new data / covers appear immediately
      _loadAlbums();
    }
  }

  /**
   * Force a full re-enrichment of the currently open browse folder.
   * Called from the Rescan button in the browse action bar.
   *
   * If any songs have manual edits (manualAt > 0), shows a warning dialog
   * before proceeding. On confirm, manual overrides are cleared so the
   * enrichment pipeline can fully overwrite them.
   */
  async function onBrowseRescan() {
    if (!_browseFiles.length) return;

    // Second tap while running → abort
    if (_browseRescanRunning) {
      _browseRescanAbort = true;
      const btn  = document.getElementById('btn-browse-rescan');
      const span = btn?.querySelector('span');
      if (span) span.textContent = UI.t('rescan_stopping_btn');
      if (btn)  btn.disabled = true; // prevent further taps while stopping
      return;
    }

    // ── Check for manual edits and warn before proceeding ──────────────────
    const manualFiles = await _getManualFiles(_browseFiles);
    if (manualFiles.length > 0) {
      const n    = manualFiles.length;
      const noun = n === 1 ? UI.t('lbl_song') : UI.t('lbl_songs');
      const warn = n === 1 ? UI.t('rescan_manual_warn_single') : UI.t('rescan_manual_warn');
      const confirmed = await _showRescanDialog(`${n} ${noun} ${warn}`);
      if (!confirmed) return;
      // Note: resetToVirgin below already clears manualAt — no separate clear needed
    }

    _browseRescanRunning = true;
    _browseRescanAbort   = false;
    const btn  = document.getElementById('btn-browse-rescan');
    const span = btn?.querySelector('span');
    const icon = document.getElementById('browse-rescan-icon');
    // Keep button enabled so a second tap can abort; swap label to "Detener"
    if (btn)  { btn.disabled = false; btn.classList.add('scanning'); }
    if (span) span.textContent = UI.t('rescan_stop_btn');
    if (icon) icon.style.animation = 'spin 1s linear infinite';
    if (_browseFolderId) _setRescanOverlay(_browseFolderId, true);
    try {
      UI.showToast(UI.t('toast_rescan_folder'));

      // ── Purge orphans: remove DB records for files no longer in Drive ──
      // _browseFiles is always refreshed from Drive before this point,
      // so it represents the current live listing of the folder.
      if (_browseFolderId) {
        const liveIds = _browseFiles.map(f => f.id);
        const pruned  = await DB.purgeOrphans(_browseFolderId, liveIds).catch(() => 0);
        if (pruned > 0) {
          console.log(`[App] Purged ${pruned} orphan(s) from folder ${_browseFolderId}`);
          // Immediately refresh Albums/Artists so removed songs vanish from the grid
          if (!_libInDetail) {
            if (_currentLibTab === 'albums')  _loadAlbums();
            if (_currentLibTab === 'artists') _loadArtists();
          }
        }
      }

      // Virgin reset: wipe all enrichment AND manual data — only stars/playCount survive.
      await Promise.all(_browseFiles.map(async f => {
        await DB.resetToVirgin(f.id).catch(() => {});
        if (typeof Meta !== 'undefined') Meta.revoke(f.id);
      }));
      if (_browseFolderId) _folderCoverCache.delete(_browseFolderId);
      await _prefetchAndApplyFolderCovers(_browseFolderId, _browseFiles, true); // force=true

      if (_browseRescanAbort) {
        UI.showToast(UI.t('toast_rescan_stopped'));
        return;
      }

      // Mark folder as rescanned BEFORE pushHot so rescannedAt syncs in the hot delta
      if (_browseFolderId) {
        await DB.setMeta(_browseFolderId, { rescannedAt: Date.now() }).catch(() => {});
        _stampRescanDot(_browseFolderId); // show green dot on library card immediately
        _updateBrowseLegend(_browseFolderId);
      }
      if (typeof Sync !== 'undefined') {
        // Hot push: immediate small delta so Device B sees changes within 3 s
        // Include the folder record so rescannedAt dot syncs in ~3 s on other devices
        const hotItems = _browseFolderId ? [..._browseFiles, { id: _browseFolderId }] : _browseFiles;
        Sync.pushHot(hotItems).catch(() => {});
        // Full metadata push: background, for initial-setup on new devices (debounced 2 s)
        Sync.push('metadata');
      }
      _lfmThumbLibrary().catch(() => {});
      UI.showToast(UI.t('toast_rescan_done'));
      // Refresh Albums/Artists grid so the newly enriched folder appears there
      if (!_libInDetail) {
        if (_currentLibTab === 'albums')  _loadAlbums();
        if (_currentLibTab === 'artists') _loadArtists();
      }
    } finally {
      _browseRescanRunning = false;
      _browseRescanAbort   = false;
      if (_browseFolderId) _setRescanOverlay(_browseFolderId, false);
      if (btn)  { btn.disabled = false; btn.classList.remove('scanning'); }
      if (span) span.textContent = UI.t('rescan_btn');
      if (icon) icon.style.animation = '';
    }
  }

  /**
   * After MusicBrainz fills in track numbers, re-sort the currently rendered
   * album detail list without wiping covers or text already in the DOM.
   * Simply rebuilds the <ul> order in place.
   */
  async function _resortAlbumDetail(files) {
    const container = document.querySelector('#lib-detail-content .top-list');
    if (!container) return;

    // Re-fetch track numbers for all files
    const items = await Promise.all(files.map(async f => {
      const m = await DB.getMeta(f.id).catch(() => null);
      return { id: f.id, track: m?.track || '', el: container.querySelector(`.top-list-item[data-id="${CSS.escape(f.id)}"]`) };
    }));

    // Sort by track number, items without a track go to the end (by current DOM order)
    items.sort((a, b) => {
      const ta = parseInt(a.track, 10);
      const tb = parseInt(b.track, 10);
      if (!isNaN(ta) && !isNaN(tb)) return ta - tb;
      if (!isNaN(ta)) return -1;
      if (!isNaN(tb)) return  1;
      return 0;  // preserve relative order for untracked items
    });

    // Re-append in new order (moves existing DOM nodes, no flicker)
    items.forEach(({ el }) => { if (el) container.appendChild(el); });
  }

  /**
   * Returns true if the song row already has a cover image set.
   * Checks both browse rows (.song-row) and library detail rows (.top-list-item).
   * @param {string} fileId
   */
  function _rowHasCover(fileId) {
    const eid = CSS.escape(fileId);
    const _validImg = img => img && img.src
      && !img.src.endsWith(window.location.href)
      && img.style.display !== 'none'; // onerror hides broken imgs
    // Browse view
    const browseRow = document.querySelector(`.song-row[data-id="${eid}"]`);
    if (_validImg(browseRow?.querySelector('.song-thumb img'))) return true;
    // Library detail (top-list)
    const listRow = document.querySelector(`.top-list-item[data-id="${eid}"]`);
    if (_validImg(listRow?.querySelector('.top-list-thumb img'))) return true;
    return false;
  }

  /**
   * Apply parsed metadata to all relevant UI surfaces.
   * @param {DriveItem} item
   * @param {Object}    meta  — { title, artist, album, year, track, coverUrl }
   */
  function _applyMeta(item, meta) {
    if (!meta) return;

    // Build enriched display name from ID3 tags if available
    const title  = meta.title  || item.displayName;
    const artist = meta.artist || '';

    // ── Always patch all visible surfaces keyed by song ID ─────────────────────────
    // These updates target specific song cards/rows by data-id regardless of what is
    // currently playing, so they must run even if the user skipped to another track
    // while _onBlobReady was enriching this one. Skipping these was the root cause of
    // home-card covers and recents text never updating for previously-played tracks.

    if (meta.coverUrl) {
      // isId3 real (fix A6): meta.coverUrl puede venir de Last.fm/AudD/folder —
      // etiquetarlo 'id3' congelaba la superficie contra updates legítimos.
      const _isId3 = !!meta.coverBlob || meta.coverUrl.startsWith('blob:');
      _updateRowThumbnail(item.id, meta.coverUrl, _isId3);
      _updateHomeCardThumbnail(item.id, meta.coverUrl, _isId3);
      _updateTopListThumb(item.id, meta.coverUrl, _isId3);
      // Queue panel rows are also song-id keyed — update them too
      _updateQueueItemCover(item.id, meta.coverUrl);
    }

    // Patch title/artist text in all visible surfaces (queue, home, top-played, browse).
    _patchMetaText(item.id, {
      title:  meta.title  || null,
      artist: meta.artist || null,
      album:  meta.album  || null,
      year:   meta.year   || null,
    });

    // ── Player UI — only if this is still the current track ────────────────────────
    const currentTrack = Player.getCurrentTrack();
    if (currentTrack?.id !== item.id) return;

    // Update mini-player and expanded player with cover art + richer names.
    // NOTE: _applyMeta runs from _onBlobReady which fires BEFORE _audio.src changes,
    // so Player.getDuration() still returns the previous track's duration here.
    // Duration is handled exclusively by _onDurationReady (loadedmetadata) and
    // player.js DB.setMeta (after play() resolves) — not here.
    const enriched = {
      ...item,
      displayName:   title,
      artist:        artist,
      albumName:     meta.album        || item.albumName    || '',
      year:          meta.year         || item.year         || '',
      thumbnailUrl:  meta.coverUrl     || item.thumbnailUrl,
      bitrate:       meta.bitrate      ?? item.bitrate      ?? null,
      sampleRate:    meta.sampleRate   ?? item.sampleRate   ?? null,
      bitsPerSample: meta.bitsPerSample ?? item.bitsPerSample ?? null,
      durationMs:    item.durationMs || 0,
    };
    UI.updateMiniPlayer(enriched, Player.isPlaying());
    UI.updateExpandedPlayer(enriched, Player.isPlaying());
    // Refresh lock-screen / notification metadata with resolved ID3 info
    Player.updateMediaSessionArtwork(enriched);
  }

  /**
   * Swap the thumbnail in a visible song row with the cover art URL.
   * Handles both browse rows (.song-row / .song-thumb) and library
   * detail rows (.top-list-item / .top-list-thumb).
   *
   * @param {string}  fileId
   * @param {string}  coverUrl — URL (blob: from ID3, or https: from Drive/Last.fm)
   * @param {boolean} [isId3=false] — true when the cover is embedded in the audio file.
   *   ID3 covers always replace whatever is currently shown (they are the highest-quality
   *   source).  External covers (thumbnailLink, Last.fm, folder.jpg) only fill empty
   *   slots and never overwrite a previously set ID3 cover.
   */
  function _updateRowThumbnail(fileId, coverUrl, isId3 = false, force = false) {
    const eid = CSS.escape(fileId);

    function _applyToThumb(thumb) {
      if (!thumb) return;
      const img = thumb.querySelector('img');
      if (!isId3 && img) {
        // force (fix M8): una portada MANUAL (ej. "aplicar a las canciones" en
        // Deep Scan) sí debe pisar el cover ID3 pintado — el usuario la eligió.
        if (img.dataset.coverSrc === 'id3' && !force) return; // ID3 is protected
        if (img.dataset.coverSrc === 'id3' && force) delete img.dataset.coverSrc;
        img.src = coverUrl;
        return;
      }
      if (isId3 && img?.dataset.coverSrc === 'id3') { img.src = coverUrl; return; } // refresh session URL

      // Build img element without innerHTML — avoids wiping out the .eq-bars child
      const newImg = document.createElement('img');
      newImg.src = coverUrl;
      newImg.alt = '';
      newImg.loading = 'lazy';
      newImg.style.cssText = 'width:100%;height:100%;object-fit:cover;border-radius:inherit';
      if (isId3) newImg.dataset.coverSrc = 'id3';
      newImg.onerror = () => {
        // Swap broken img back to placeholder — keep .eq-bars intact
        const ph = document.createElement('div');
        ph.className = 'thumb-placeholder';
        newImg.replaceWith(ph);
      };

      // Replace placeholder or broken img; never touch .eq-bars
      const ph = thumb.querySelector('.thumb-placeholder');
      if (ph) {
        ph.replaceWith(newImg);
      } else if (img) {
        img.replaceWith(newImg);
      } else {
        // Nothing to replace — insert before eq-bars so it stays last
        const eqBars = thumb.querySelector('.eq-bars');
        eqBars ? thumb.insertBefore(newImg, eqBars) : thumb.appendChild(newImg);
      }
    }

    // Browse view (.song-row → .song-thumb)
    const browseRow = document.querySelector(`.song-row[data-id="${eid}"]`);
    if (browseRow) _applyToThumb(browseRow.querySelector('.song-thumb'));

    // Library detail view (.top-list-item → .top-list-thumb)
    const listRow = document.querySelector(`.top-list-item[data-id="${eid}"]`);
    if (listRow) _applyToThumb(listRow.querySelector('.top-list-thumb'));

    // Live-update the album card in the library grid (non-blocking DB lookup)
    DB.getMeta(fileId).then(m => {
      if (m?.folderId) _updateAlbumCardCover(m.folderId, coverUrl);
    }).catch(() => {});
  }

  /**
   * Update the album card art in the library grid immediately, without a full re-render.
   * Called from _updateRowThumbnail whenever a cover is found for any song.
   * Only replaces the art if the card is currently showing a placeholder (no image),
   * so the displayed cover is the first confirmed one — a full _loadAlbums() re-render
   * will later apply the majority-vote cover.
   */
  function _updateAlbumCardCover(folderId, coverUrl) {
    if (!folderId || !coverUrl) return;
    const card = document.querySelector(
      `#lib-detail-content .home-card[data-folder-id="${CSS.escape(folderId)}"]`
    );
    if (!card) return;
    const art = card.querySelector('.home-card-art');
    if (!art) return;
    // If this card was rendered with a manual cover (user explicitly set it via
    // "Apply to all" or the edit modal), never let enrichment callbacks overwrite it.
    // The card is re-rendered from fresh DB data on next library reload, which will
    // pick up any legitimate manual change correctly.
    if (art.dataset.manualCover) return;
    const img = art.querySelector('img');
    if (img) {
      img.src = coverUrl;
    } else {
      // No cover yet — inject surgically to preserve any .rescan-wave-overlay child
      const newImg = document.createElement('img');
      newImg.src = coverUrl;
      newImg.alt = '';
      newImg.loading = 'lazy';
      newImg.style.cssText = 'width:100%;height:100%;object-fit:cover;border-radius:var(--radius-md)';
      newImg.onerror = () => newImg.remove();
      art.querySelector('svg')?.remove(); // remove SVG placeholder
      const overlay = art.querySelector('.rescan-wave-overlay');
      overlay ? art.insertBefore(newImg, overlay) : art.appendChild(newImg);
    }
  }

  /**
   * Update a home card's thumbnail image (song cover art).
   * @param {string} fileId
   * @param {string} coverUrl
   */
  function _updateHomeCardThumbnail(fileId, coverUrl, isId3 = false, force = false) {
    const card = document.querySelector(`#screen-home .home-card[data-id="${CSS.escape(fileId)}"]`);
    if (!card) return;
    const art = card.querySelector('.home-card-art');
    if (!art) return;
    const img = art.querySelector('img');
    if (!isId3 && img) {
      // force (fix A4): un cover MANUAL debe poder pisar el ID3 pintado
      if (img.dataset.coverSrc === 'id3' && !force) return; // ID3 protected
      if (img.dataset.coverSrc === 'id3' && force) delete img.dataset.coverSrc;
      img.src = coverUrl;
      return;
    }
    if (isId3 && img?.dataset.coverSrc === 'id3') { img.src = coverUrl; return; } // refresh session URL
    const newImg = document.createElement('img');
    newImg.src = coverUrl;
    newImg.alt = '';
    newImg.loading = 'lazy';
    newImg.style.cssText = 'width:100%;height:100%;object-fit:cover';
    if (isId3) newImg.dataset.coverSrc = 'id3';
    newImg.onerror = () => { const ph = document.createElement('div'); ph.className = 'thumb-placeholder'; newImg.replaceWith(ph); };
    const overlay = art.querySelector('.rescan-wave-overlay');
    if (img) { img.replaceWith(newImg); }
    else if (overlay) { art.insertBefore(newImg, overlay); }
    else { art.appendChild(newImg); }
  }

  /**
   * Soft-scan home/top-played/pinned items on every session start and every sync drop.
   *
   * RULES (per spec):
   *   • ALL items MUST be processed — no exceptions based on softScannedAt.
   *   • Items with manualAt OR rescannedAt → SKIP scan, but MUST read DB and
   *     apply data to DOM (mandatory "consult DB for changes").
   *   • All other items → MUST do a fresh ID3 scan every session:
   *       - Download 1 MB head (or use local cached blob)
   *       - Parse ID3 tags
   *       - REPLACE fields in DB from ID3 (not fill-only — "borrar los datos y
   *         consultar la ID3")
   *       - If ID3 has no cover, keep existing external URL (Last.fm/AudD)
   *       - Paint result on every visible surface
   *
   * Session guard (_sessionScannedIds): prevents scanning the same item twice
   * within a single app session (avoids redundant downloads when _loadHomeData
   * is called multiple times per session from sync events). Cleared on page reload.
   *
   * @param {Object[]} items — array of items with .id
   */
  /* ── Solo portada (v3.5.740) ───────────────────────────────────────────────
     Para canciones con datos "autoritativos" (re-escaneadas) que no tienen portada en este
     dispositivo: baja la cabecera del archivo, saca la portada incrustada y guarda SOLO
     coverBlob (+ 'id3' si no hay otra portada). No toca título/artista/álbum. De a una. */
  async function _fetchCoversOnly(items) {
    if (typeof Meta === 'undefined' || typeof Drive === 'undefined' || !Auth.isAuthenticated()) return;
    for (const item of items) {
      try {
        const fresh = await DB.getMeta(item.id).catch(() => null);
        if (fresh?.manualAt || fresh?.coverBlob || _isStableCoverUrl(fresh?.thumbnailUrl)) { _ensureCoverVisible(item.id, fresh); continue; }
        let blob = await DB.getCachedBlob(item.id).catch(() => null);
        const full = !!blob;
        if (!blob) blob = await Drive.downloadFileHead(item.id, 300 * 1024).catch(() => null);
        if (!blob) continue;
        if (!full && blob.size >= 10) {
          const hdr = new Uint8Array(await blob.slice(0, 10).arrayBuffer());
          if (hdr[0] === 0x49 && hdr[1] === 0x44 && hdr[2] === 0x33) {
            const needed = 10 + (((hdr[6] & 0x7f) << 21) | ((hdr[7] & 0x7f) << 14) | ((hdr[8] & 0x7f) << 7) | (hdr[9] & 0x7f));
            if (needed > blob.size && needed < 12 * 1024 * 1024) {
              const bigger = await Drive.downloadFileHead(item.id, needed + 1024).catch(() => null);
              if (bigger) blob = bigger;
            }
          }
        }
        const parsed = await Meta.parse(item.id, blob, true).catch(() => null);
        if (!parsed?.coverBlob) continue;
        const patch = { coverBlob: parsed.coverBlob };
        if (!fresh?.thumbnailUrl || fresh.thumbnailUrl === 'id3' || String(fresh.thumbnailUrl).startsWith('blob:')) patch.thumbnailUrl = 'id3';
        await DB.setMeta(item.id, patch).catch(() => {});
        _ensureCoverVisible(item.id, { ...(fresh || {}), ...patch });
        const _qUrl = Meta.getCached(item.id)?.coverUrl;
        if (_qUrl) { Player.patchQueueItem?.(item.id, { thumbnailUrl: _qUrl }); _updateQueueItemCover?.(item.id, _qUrl); }
      } catch (_) { /* siguiente */ }
    }
  }

  async function _softScanItems(items, sharedMeta = null) {
    if (!items.length || typeof Meta === 'undefined') return;

    // Pre-fetch DB meta for all items in one batch.
    // fix I3: si el caller ya leyó estos registros (metaMap de _loadHomeData),
    // reutilizarlos — solo se consulta IDB para los ids que falten.
    const metaMap = new Map();
    const _toFetch = [];
    for (const item of items) {
      if (sharedMeta && sharedMeta.has(item.id)) metaMap.set(item.id, sharedMeta.get(item.id));
      else _toFetch.push(item);
    }
    if (_toFetch.length) {
      const metaEntries = await Promise.allSettled(
        _toFetch.map(item => DB.getMeta(item.id).catch(() => null))
      );
      _toFetch.forEach((item, i) => {
        const m = metaEntries[i].status === 'fulfilled' ? metaEntries[i].value : null;
        metaMap.set(item.id, m);
      });
    }

    const toScan   = [];  // needs fresh ID3 scan this session
    const toApply  = [];  // has rescannedAt/manualAt — skip scan, just apply DB to DOM
    const toPaint  = [];  // already scanned this session — just ensure cover is visible in DOM

    for (const item of items) {
      const m = metaMap.get(item.id);
      if (m?.manualAt || m?.rescannedAt) {
        toApply.push(item);                     // authoritative DB — mandatory DB read
      } else if (m?.softScannedAt && (m?.coverBlob || _isStableCoverUrl(m?.thumbnailUrl))) {
        // Fix I4: escaneada en una sesión ANTERIOR y con cover ya resuelto
        // (blob local o URL estable) — pintar desde DB sin re-descargar 300KB+
        // por item. Antes, cada arranque re-descargaba TODOS los items del Home.
        toPaint.push(item);
      } else if (!_sessionScannedIds.has(item.id)) {
        _sessionScannedIds.add(item.id);        // reserve slot before async work
        toScan.push(item);
      } else {
        // Already scanned this session (e.g. home scan ran before history opened).
        // Don't re-download, but DO paint covers from DB/Meta cache into the new DOM
        // (e.g. history screen renders after home scan wrote coverBlob to DB).
        toPaint.push(item);
      }
    }

    // ── Mandatory DB-read path (rescannedAt / manualAt) ─────────────────────
    // These items have authoritative data — paint whatever's in DB to DOM now.
    const _coverOnly = [];
    toApply.forEach(item => {
      const m = metaMap.get(item.id);
      _ensureCoverVisible(item.id, m);
      if (m && (m.displayName || m.artist)) {
        _patchMetaText(item.id, { title: m.displayName || null, artist: m.artist || null,
                                  album: m.album || null, year: m.year || null });
      }
      // v3.5.740: rescannedAt viaja por sync, la portada incrustada (coverBlob) NO. Una canción
      // re-escaneada en otro dispositivo llegaba aquí sin portada local y nunca se buscaba
      // (Home → Recientes quedaba en blanco aunque el reproductor sí la mostrara).
      // Se baja SOLO la portada, sin tocar los textos re-escaneados.
      if (!m?.manualAt && !m?.coverBlob && !_isStableCoverUrl(m?.thumbnailUrl)
          && !String(item.id).startsWith('sd_') && !_sessionScannedIds.has('cov:' + item.id)) {
        _sessionScannedIds.add('cov:' + item.id);
        _coverOnly.push(item);
      }
    });
    if (_coverOnly.length) _fetchCoversOnly(_coverOnly).catch(() => {});

    // ── Already-scanned path — paint cover + text from DB meta or in-memory cache ──
    // Priority: Meta session cache (fresh Object URL) → DB coverBlob → external URL.
    // If the metaMap snapshot shows no coverBlob/softScannedAt, the scan is still
    // in-progress (the worker set the session guard before downloading but hasn't
    // written to DB yet).  Do NOT re-queue: the running worker will call
    // _updateHomeCardThumbnail when it finishes.  Interrupted scans always delete
    // their own session guard in the catch handler, so such items never reach
    // toPaint — they land in toScan directly on the next _softScanItems call.
    toPaint.forEach(item => {
      // Always attempt to paint from whatever DB/cache data is available right now.
      // _ensureCoverVisible is a no-op when neither coverBlob nor a valid URL is set,
      // so calling it unconditionally is safe.
      const m = metaMap.get(item.id);
      _ensureCoverVisible(item.id, m);
      // Also repaint text — critical when the DOM is rebuilt (e.g. returning to search
      // results) and the previously-painted displayName/artist would otherwise be lost.
      if (m && (m.displayName || m.artist)) {
        _patchMetaText(item.id, { title: m.displayName || null, artist: m.artist || null,
                                  album: m.album || null, year: m.year || null });
      }
    });

    // ── ID3 scan path ────────────────────────────────────────────────────────
    if (!toScan.length || typeof Drive === 'undefined' || !Auth.isAuthenticated()) {
      if (typeof Sync !== 'undefined' && toApply.length) Sync.push('recents');
      return;
    }

    const queue = [...toScan];
    async function worker() {
      while (queue.length > 0) {
        const item = queue.shift();
        try {
          // Fresh DB read — manualAt / rescannedAt may have been written AFTER
          // metaMap was built (race condition: user edited while _softScanItems was
          // already running, or "Apply to All" fired during a concurrent scan).
          // Using a stale metaMap snapshot for bulkWriteMeta would silently clear
          // manualAt AND thumbnailUrl from the record (existing has neither, patch
          // writes thumbnailUrl:null → the manual URL is permanently lost).
          const freshMeta = await DB.getMeta(item.id).catch(() => null);

          // Secondary guard: item became protected since we built metaMap.
          // Skip the scan entirely — just paint whatever is already in DB.
          if ((freshMeta?.manualAt || 0) > 0 || (freshMeta?.rescannedAt || 0) > 0) {
            _ensureCoverVisible(item.id, freshMeta);
            continue;
          }

          // Use fresh DB data as existing baseline (beats stale metaMap snapshot)
          const existing = freshMeta || metaMap.get(item.id) || null;
          // v3.5.740: si ya hay portada incrustada guardada en este dispositivo, pintarla YA
          // (antes solo se pintaban URLs y la tarjeta esperaba a que terminara la descarga).
          if (existing?.coverBlob) _ensureCoverVisible(item.id, existing);

          // ── Instant URL paint ────────────────────────────────────────────────────
          // If the item already has an external URL in DB, paint it immediately
          // before the download starts — one scanned, one shown, no waiting for others.
          // Solo URLs ESTABLES (fix A2): una googleusercontent caducada pintaba,
          // fallaba el onerror y dejaba placeholder.
          const _existingUrl = _isStableCoverUrl(existing?.thumbnailUrl) && existing.thumbnailUrl !== 'id3'
            ? existing.thumbnailUrl : null;
          if (_existingUrl) {
            _updateHomeCardThumbnail(item.id, _existingUrl, false);
            _updateTopListThumb(item.id, _existingUrl, false);
            _updatePinnedItemCover(item.id, _existingUrl, false);
            _updateRowThumbnail(item.id, _existingUrl, false);
            Player.patchQueueItem?.(item.id, { thumbnailUrl: _existingUrl });
          }

          // Prefer local cached blob (free, full file — best quality).
          // Fall back to a 300 KB head download (covers most embedded art; the ID3
          // tag-size check below does a targeted second fetch if the tag is larger).
          let blob = await DB.getCachedBlob(item.id).catch(() => null);
          const blobIsFullFile = !!blob;  // cached = full audio file, not a head slice
          if (!blob) blob = await Drive.downloadFileHead(item.id, 300 * 1024).catch(() => null);

          if (!blob) {
            // Network failure — release session slot so next sync/load can retry
            _sessionScannedIds.delete(item.id);
            continue;
          }

          // ── ID3 tag-size check ─────────────────────────────────────────────────
          // If the full ID3 tag extends beyond the 300 KB we downloaded, the APIC
          // (cover art) frame may be truncated — the parser will hit the frame
          // boundary guard and skip it, so no cover is found even though the file
          // has embedded art.  Read the 10-byte ID3 header, decode the synchsafe
          // tag-size field, and fetch exactly that many bytes if necessary.
          // Only runs when we don't already have the full file in cache.
          if (!blobIsFullFile && blob.size >= 10) {
            try {
              const hdr = new Uint8Array(await blob.slice(0, 10).arrayBuffer());
              if (hdr[0] === 0x49 && hdr[1] === 0x44 && hdr[2] === 0x33) { // 'ID3'
                const tagSize = ((hdr[6] & 0x7f) << 21) | ((hdr[7] & 0x7f) << 14)
                              | ((hdr[8] & 0x7f) << 7)  |  (hdr[9] & 0x7f);
                const needed  = 10 + tagSize;
                if (needed > blob.size) {
                  console.log(`[SoftScan] ID3 tag is ${needed} bytes, fetching full tag for ${item.id}`);
                  const bigger = await Drive.downloadFileHead(item.id, needed + 1024).catch(() => null);
                  if (bigger) blob = bigger;
                }
              }
            } catch (_) { /* non-fatal — continue with whatever blob we have */ }
          }

          // Always force=true so we get a real parse with all fields including
          // coverBlob — never rely on a stale cache hit.
          // NOTE: do NOT call Meta.revoke() before the download.  Revoking before
          // the fetch starts tears down the blob: URL that the home card <img> is
          // currently showing, causing a visible blank period for the entire download
          // duration (100 ms – 2 s).  Meta.parse(force=true) already revokes the
          // old cache entry internally — right before storing the new result — so
          // the blank window shrinks to just the parse time (~5–30 ms, imperceptible).
          const meta = await Meta.parse(item.id, blob, true).catch(() => null);

          // REPLACE patch — ID3 is the source of truth for these fields.
          // FULL REPLACE from ID3 — clear existing data, apply only what the file says.
          // Soft scan is strictly ID3-only: no Last.fm, no AudD, no Drive thumbnail.
          // If the file has no title → displayName = null.
          // If the file has a cover → coverBlob set, thumbnailUrl = 'id3'.
          // If the file has no cover → coverBlob = null; thumbnailUrl/coverUrl are
          //   intentionally OMITTED from the patch so any external URL already in DB
          //   (Last.fm / AudD / manual) is preserved — not wiped by the soft scan.
          // Guard: if meta === null the parse itself failed (corrupted header, network
          // glitch after download, etc.) — in that case we do NOT wipe existing data,
          // only stamp softScannedAt so we don't retry endlessly.
          const patch = { softScannedAt: Date.now() };
          if (meta !== null) {
            patch.displayName    = meta.title  || null;
            patch.artist         = meta.artist || null;
            patch.artistInferred = !meta.artist;
            patch.album          = meta.album  || null;
            patch.year           = meta.year   || null;
            patch.coverBlob      = meta.coverBlob || null;
            if (meta.coverBlob) {
              if (_existingUrl) {
                // External URL already in DB (Last.fm / AudD / etc.) — it wins over ID3.
                // Store the blob for offline use but don't touch thumbnailUrl/coverUrl
                // so the display continues to show the external URL.
              } else {
                // No external URL — mark as ID3 source.
                patch.thumbnailUrl = 'id3';
                patch.coverUrl     = null;
              }
            }
            // No embedded cover: thumbnailUrl/coverUrl deliberately omitted so
            // existing Last.fm / AudD / manual URL in DB is not overwritten with null.
            // Duration: only from TLEN ID3 frame or FLAC STREAMINFO (reliable).
            if (meta.durationSec > 0) patch.durationSec = meta.durationSec;
          }

          // Use bulkWriteMeta (direct put, no null-stripping) so null fields
          // actually clear stale external URLs — same strategy as _softScanFolder.
          // Spread existing first so we keep playCount/starred/etc., then patch
          // overwrites with fresh ID3 data (including explicit nulls).
          await DB.bulkWriteMeta([{ ...existing, id: item.id, ...patch }]);

          // Canon (fix A2): el ID3 recién parseado GANA a la URL externa — antes
          // estaba invertido y encima se etiquetaba la externa como 'id3',
          // congelando cada superficie con la portada que le tocara primero.
          const _id3Url  = meta?.coverUrl
            || (meta?.coverBlob ? Meta.injectCover(item.id, meta.coverBlob) : null);
          const coverUrl = _id3Url || _existingUrl || null;
          const _isId3   = !!_id3Url;

          // Paint cover + text on every visible surface
          if (coverUrl) {
            _updateHomeCardThumbnail(item.id, coverUrl, _isId3);
            _updateTopListThumb(item.id, coverUrl, _isId3);
            _updatePinnedItemCover(item.id, coverUrl, _isId3);
            _updateRowThumbnail(item.id, coverUrl, _isId3);
            Player.patchQueueItem?.(item.id, { thumbnailUrl: coverUrl });
          }
          if (meta?.title) {
            _updateHomeCardName(item.id, meta.title);
            _updateTopListName(item.id, meta.title);
          }

          // Live-update text in any open detail panel (library / browse)
          if (meta !== null) {
            const livePatch = {};
            if (patch.displayName) livePatch.displayName = patch.displayName;
            if (patch.artist)      livePatch.artist      = patch.artist;
            if (patch.album)       livePatch.album       = patch.album;
            if (patch.year)        livePatch.year        = patch.year;
            if (Object.keys(livePatch).length) _liveMetaUpdate([item.id], livePatch);
          }

          // Paint duration in the browse row (if it's currently visible)
          if (patch.durationSec && typeof UI !== 'undefined') {
            UI.updateBrowseSongDuration(item.id, patch.durationSec);
          }

          console.log(`[SoftScan] ${item.id}: done — artist=${patch.artist ?? '—'}, cover=${!!patch.coverBlob}`);
        } catch (err) {
          _sessionScannedIds.delete(item.id); // allow retry on next sync/load
          console.warn('[SoftScan] error:', item.id, err?.message);
        }
      }
    }
    // 2 parallel workers — head downloads are ~1 MB each
    await Promise.allSettled([worker(), worker()]);

    // Push both stores so other devices get the enriched data immediately:
    //   recents  — thumbnailUrl field updated with 'id3' sentinel or preserved URL
    //   metadata — artist, album, displayName, softScannedAt, thumbnailUrl written
    //              by bulkWriteMeta above (coverBlob is binary and NOT synced —
    //              each device extracts the embedded art from the audio file itself)
    if (typeof Sync !== 'undefined') {
      Sync.push('recents');
      Sync.push('metadata');
    }
  }

  /**
   * Scan recently-synced items that arrived from another device without a cover.
   * Called 1 s after a live-sync 'recents' or 'home' event so the DB writes
   * have settled and _loadHomeData() has already re-rendered the list.
   *
   * Two paths per item:
   *  • coverBlob already in DB  → instant: revoke + injectCover + paint (no network)
   *  • no cover at all          → soft-scan via _softScanItems (1 MB head download)
   *
   * Items already handled this session (_sessionScannedIds) are skipped to avoid
   * redundant downloads.
   */
  async function _scanIncomingRecents() {
    if (typeof Meta === 'undefined' || !Auth.isAuthenticated()) return;

    const recents = await DB.getRecents(20).catch(() => []);
    const songs   = recents.filter(r => r.type === 'song');
    if (!songs.length) return;

    const metaResults = await Promise.allSettled(
      songs.map(s => DB.getMeta(s.id).catch(() => null))
    );

    const toScan = [];

    songs.forEach((s, i) => {
      const m       = metaResults[i].status === 'fulfilled' ? metaResults[i].value : null;
      const hasBlob = !!m?.coverBlob;
      const hasUrl  = !!(m?.thumbnailUrl && m.thumbnailUrl !== 'id3'
                          && !m.thumbnailUrl.startsWith('blob:'));

      if (hasBlob) {
        // Blob in DB — just refresh the session URL (free, no network)
        Meta.revoke(s.id);
        const url = Meta.injectCover(s.id, m.coverBlob);
        if (url) {
          _updateHomeCardThumbnail(s.id, url, true);
          _updateTopListThumb(s.id, url, true);
          _updateRowThumbnail(s.id, url, true);
        }
      } else if (!hasUrl && !_sessionScannedIds.has(s.id)) {
        // No cover anywhere and not yet scanned → queue for ID3 download
        toScan.push(s);
      }
    });

    if (toScan.length && typeof Drive !== 'undefined') {
      console.log(`[SyncScan] ${toScan.length} incoming recent(s) need cover scan`);
      toScan.forEach(s => _sessionScannedIds.delete(s.id)); // ensure _softScanItems processes them
      await _softScanItems(toScan);
    }
  }

  /**
   * Scan history items that arrived from another device without a cover.
   * Called 1 s after a live-sync 'history' event so DB writes have settled.
   *
   * Two paths per item:
   *  • coverBlob already in DB  → instant: revoke + injectCover + paint (no network)
   *  • no cover at all          → soft-scan via _softScanItems (1 MB head download)
   *
   * Items already handled this session (_sessionScannedIds) are skipped.
   */
  async function _scanIncomingHistory() {
    if (typeof Meta === 'undefined' || !Auth.isAuthenticated()) return;

    const raw    = await DB.getHistory(50).catch(() => []);
    const songs  = raw.filter(r => r.type === 'song' || !r.type); // history entries are always songs
    if (!songs.length) return;

    const metaResults = await Promise.allSettled(
      songs.map(s => DB.getMeta(s.id).catch(() => null))
    );

    const toScan = [];

    songs.forEach((s, i) => {
      const m       = metaResults[i].status === 'fulfilled' ? metaResults[i].value : null;
      const hasBlob = !!m?.coverBlob;
      const hasUrl  = !!(m?.thumbnailUrl && m.thumbnailUrl !== 'id3'
                          && !m.thumbnailUrl.startsWith('blob:'));

      if (hasBlob) {
        // Blob in DB — refresh session URL for free (no network)
        Meta.revoke(s.id);
        const url = Meta.injectCover(s.id, m.coverBlob);
        if (url) {
          _updateTopListThumb(s.id, url, true);   // history + top-played share this class
          _updateHomeCardThumbnail(s.id, url, true);
          _updateRowThumbnail(s.id, url, true);
        }
      } else if (!hasUrl && !_sessionScannedIds.has(s.id)) {
        // No cover anywhere and not yet scanned this session → queue for ID3 download
        toScan.push(s);
      }
    });

    if (toScan.length && typeof Drive !== 'undefined') {
      console.log(`[HistScan] ${toScan.length} history item(s) need cover scan`);
      toScan.forEach(s => _sessionScannedIds.delete(s.id)); // ensure _softScanItems processes them
      await _softScanItems(toScan);
    }
  }

  /**
   * Boot-time ID3 refresh for all home items that carry embedded covers.
   * Runs once per session, ~5 s after auth, so the DB/sync cycle has settled
   * and every surface (pinned, recents, topPlayed, history, queue) receives a
   * fresh blob: URL for embedded art.
   *
   * Two paths:
   *  • coverBlob already in DB   → instant (no network): revoke stale session URL,
   *    call Meta.injectCover, paint every visible surface.
   *  • thumbnailUrl === 'id3' but no blob in DB → re-scan (downloads 1 MB head,
   *    parses ID3, writes coverBlob, paints DOM).
   */
  async function _bootId3Refresh() {
    if (typeof Meta === 'undefined') return;

    // ── Collect all home items ──────────────────────────────────────────
    const [pinnedItems, recents, topPlayedRaw, historyItems] = await Promise.all([
      DB.getPinnedFolders().catch(() => []),
      DB.getRecents(50).catch(() => []),
      DB.getTopPlayed(50).catch(() => []),
      DB.getHistory(CONFIG.HISTORY_MAX).catch(() => []),
    ]);
    const queueItems = (typeof Player !== 'undefined')
      ? (Player.getQueue?.()?.queue || []) : [];

    const all = [
      ...pinnedItems.filter(p => !p.isFolder && p.type !== 'folder'),
      ...recents.filter(r => r.type === 'song'),
      ...topPlayedRaw,
      ...historyItems,
      ...queueItems,
    ];

    // ── Deduplicate ─────────────────────────────────────────────────────
    const seen   = new Set();
    const unique = all.filter(item => {
      if (!item?.id || seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
    if (!unique.length) return;

    // ── Bulk-fetch DB meta ──────────────────────────────────────────────
    const metaResults = await Promise.allSettled(
      unique.map(item => DB.getMeta(item.id).catch(() => null))
    );

    const withBlob  = []; // coverBlob in DB  → instant refresh, no network
    const needsScan = []; // thumbnailUrl='id3' but no blob, OR previously scanned with no
                          // cover found (softScannedAt set, coverBlob null) — may have been
                          // missed due to large APIC frame exceeding the old 1MB head limit.

    unique.forEach((item, i) => {
      const m = metaResults[i].status === 'fulfilled' ? metaResults[i].value : null;
      if (m?.coverBlob) {
        withBlob.push({ item, dbMeta: m });
      } else if (m?.thumbnailUrl === 'id3') {
        // Sentinel set but blob missing (e.g. different device synced the flag without the blob)
        needsScan.push(item);
      } else if (m?.softScannedAt && !m?.thumbnailUrl && !m?.coverUrl) {
        // Was scanned before but no cover was stored. The APIC frame may have extended
        // beyond the 1MB head that was downloaded at scan time. Re-scan with the new
        // tag-size-aware logic (which extends the download if needed).
        needsScan.push(item);
      }
    });

    if (!withBlob.length && !needsScan.length) return;
    console.log(`[BootId3] ${withBlob.length} instant blob refresh + ${needsScan.length} to re-scan`);

    // ── Fast path: blob in DB → revoke stale URL + fresh inject + paint ─
    // Batches of 8 (CPU-only: URL.createObjectURL — no I/O)
    const FAST_BATCH = 8;
    for (let i = 0; i < withBlob.length; i += FAST_BATCH) {
      await Promise.all(withBlob.slice(i, i + FAST_BATCH).map(async ({ item, dbMeta }) => {
        try {
          Meta.revoke(item.id);                                    // clear stale blob: URL
          // v3.5.511: respetar el orden canónico (manual > coverBlob > URL estable).
          // Antes este fast path inyectaba el blob directo y pintaba ID3 aunque el
          // item tuviera cover manual (URL) — cada superficie mostraba algo distinto.
          const r = _resolveCoverPriority(item.id, dbMeta);
          if (!r?.url) return;
          // force solo cuando el canon dicta URL (pisa un ID3 pintado previamente)
          _updateHomeCardThumbnail(item.id, r.url, r.isId3, !r.isId3);
          _updateTopListThumb(item.id, r.url, r.isId3, !r.isId3);
          _updatePinnedItemCover(item.id, r.url, r.isId3, !r.isId3);
          _updateRowThumbnail(item.id, r.url, r.isId3, !r.isId3);
          Player.patchQueueItem?.(item.id, { thumbnailUrl: r.url });
        } catch (_) {}
      }));
      await new Promise(r => setTimeout(r, 0)); // yield to keep UI responsive
    }

    // ── Slow path: id3 sentinel but no blob → soft-scan (head download) ─
    if (needsScan.length && typeof Drive !== 'undefined' && Auth.isAuthenticated()) {
      // Clear session guard so _softScanItems re-downloads and re-parses these
      needsScan.forEach(item => _sessionScannedIds.delete(item.id));
      await _softScanItems(needsScan);
    }
  }

  /**
   * Background cover prefetch for Home song cards.
   * Pass 0: DB persisted covers (instant).
   * Pass 1: Meta in-memory cache (instant).
   * Pass 2: Soft scan via _softScanItems (all unscanned items, with Drive fallback).
   * Pass 3: Drive thumbnail API for songs still without cover.
   * @param {Object[]} items — recents array from DB
   */
  async function _prefetchHomeCovers(items, sharedMeta = null) {
    // fix I3: lee del metaMap compartido cuando existe (0 lecturas IDB extra)
    const _getM = async (id) => (sharedMeta && sharedMeta.has(id)) ? sharedMeta.get(id) : DB.getMeta(id);
    const songs = items.filter(r => r.type === 'song');
    if (!songs.length || typeof Meta === 'undefined') return;

    // Pass 0: persisted covers from IndexedDB — manual cover always wins, then blob, then external URL
    await Promise.allSettled(songs.map(async song => {
      try {
        // fix H3: el metaMap compartido se leyó al inicio del render; si la card no
        // tiene cover todavía, relee de la DB (el cover pudo persistirse después).
        const dbMeta = _homeCardHasCover(song.id)
          ? await _getM(song.id)
          : await DB.getMeta(song.id).catch(() => null);
        if (!dbMeta) return;
        // Manual cover wins over embedded ID3 art — user explicitly chose this URL.
        const hasManualUrl = (dbMeta.manualAt || 0) > 0
          && dbMeta.thumbnailUrl && dbMeta.thumbnailUrl !== 'id3'
          && !dbMeta.thumbnailUrl.startsWith('blob:');
        if (hasManualUrl) {
          _updateHomeCardThumbnail(song.id, dbMeta.thumbnailUrl, false);
          return;
        }
        if (dbMeta.coverBlob) {
          const url = Meta.injectCover(song.id, dbMeta.coverBlob);
          if (url) { _updateHomeCardThumbnail(song.id, url, true); return; }
        }
        // External URL persisted from Last.fm / AudD.io in a previous session.
        // Filter out blob: (session-only) and 'id3' sentinel (no real URL).
        const persistedUrl = dbMeta.coverUrl || dbMeta.thumbnailUrl;
        if (persistedUrl && !persistedUrl.startsWith('blob:') && persistedUrl !== 'id3') {
          _updateHomeCardThumbnail(song.id, persistedUrl);
        }
      } catch (_) {}
    }));

    // Pass 1: in-memory Meta cache (current session — instant, no DB call).
    // Fix M2: SOLO blobs de sesión (ID3 real) — antes cualquier URL cacheada
    // (Last.fm/volátil) pisaba el resultado canónico de Pass 0 y quedaba
    // etiquetada 'id3', congelando la card con la portada equivocada.
    await Promise.allSettled(songs.map(async song => {
      const meta = Meta.getCached(song.id);
      // fix H3: URL externa en la caché de sesión (la que ve el player) — solo
      // rellena una card VACÍA; nunca pisa ni congela una portada ya pintada.
      if (meta?.coverUrl && !meta.coverUrl.startsWith('blob:')) {
        if (meta.coverUrl !== 'id3' && !_homeCardHasCover(song.id)) _updateHomeCardThumbnail(song.id, meta.coverUrl, false);
        return;
      }
      if (!meta?.coverUrl?.startsWith('blob:')) return;
      try {
        const dbMeta = await _getM(song.id).catch(() => null);
        const hasManualUrl = (dbMeta?.manualAt || 0) > 0 && _isStableCoverUrl(dbMeta?.thumbnailUrl);
        if (!hasManualUrl) _updateHomeCardThumbnail(song.id, meta.coverUrl, true);
      } catch (_) {}
    }));

    // Pass 2: soft scan — download ID3 header for every song not yet scanned on this
    // device (regardless of whether it already has a cover from Pass 0/1 — we want
    // softScannedAt stamped and all metadata fields populated).
    await _softScanItems(songs, sharedMeta);

    // Pass 3: Last.fm cover lookup for songs still without cover after ID3 scan.
    // Uses artist + album/title from DB (populated by soft scan above).
    // Also re-applies any persisted URL that wasn't visible in the DOM yet.
    await _lastfmCoverFallback(songs, _homeCardHasCover, _updateHomeCardThumbnail);

    // Pass 4: Drive API thumbnail fallback for songs still without cover after Last.fm
    await _driveThumbFallback(songs, _homeCardHasCover, _updateHomeCardThumbnail);
  }

  /**
   * Background cover prefetch for Top Played list items.
   * Pass 0: DB persisted covers. Pass 1: in-memory cache.
   * Pass 2: soft scan via _softScanItems (all unscanned items).
   * Pass 3: Drive thumbnail API fallback.
   * @param {Object[]} items — topPlayed array
   */
  async function _prefetchTopPlayedCovers(items, sharedMeta = null) {
    // fix I3: lee del metaMap compartido cuando existe (0 lecturas IDB extra)
    const _getM = async (id) => (sharedMeta && sharedMeta.has(id)) ? sharedMeta.get(id) : DB.getMeta(id);
    if (!items || !items.length || typeof Meta === 'undefined') return;

    // Pass 0: persisted covers from IndexedDB — manual cover always wins, then blob, then external URL
    await Promise.allSettled(items.map(async item => {
      try {
        const dbMeta = await _getM(item.id);
        if (!dbMeta) return;
        // Manual cover wins over embedded ID3 art — user explicitly chose this URL.
        const hasManualUrl = (dbMeta.manualAt || 0) > 0
          && dbMeta.thumbnailUrl && dbMeta.thumbnailUrl !== 'id3'
          && !dbMeta.thumbnailUrl.startsWith('blob:');
        if (hasManualUrl) {
          _updateTopListThumb(item.id, dbMeta.thumbnailUrl, false);
          return;
        }
        if (dbMeta.coverBlob) {
          const url = Meta.injectCover(item.id, dbMeta.coverBlob);
          if (url) { _updateTopListThumb(item.id, url, true); return; }
        }
        // External URL persisted from Last.fm / AudD.io in a previous session
        const persistedUrl = dbMeta.coverUrl || dbMeta.thumbnailUrl;
        if (persistedUrl && !persistedUrl.startsWith('blob:') && persistedUrl !== 'id3') {
          _updateTopListThumb(item.id, persistedUrl);
        }
      } catch (_) {}
    }));

    // Pass 1: in-memory Meta cache — SOLO blobs de sesión (fix M2, ver Home).
    await Promise.allSettled(items.map(async item => {
      const meta = Meta.getCached(item.id);
      if (!meta?.coverUrl?.startsWith('blob:')) return;
      try {
        const dbMeta = await _getM(item.id).catch(() => null);
        const hasManualUrl = (dbMeta?.manualAt || 0) > 0 && _isStableCoverUrl(dbMeta?.thumbnailUrl);
        if (!hasManualUrl) _updateTopListThumb(item.id, meta.coverUrl, true);
      } catch (_) {}
    }));

    // Pass 2: soft scan — same logic as home: scan all items not yet scanned on this device
    await _softScanItems(items, sharedMeta);

    // Pass 3: Last.fm cover lookup for items still without cover after ID3 scan
    await _lastfmCoverFallback(items, _topListHasCover, _updateTopListThumb);

    // Pass 4: Drive API fallback — items still without cover after Last.fm
    await _driveThumbFallback(items, _topListHasCover, _updateTopListThumb);
  }

  function _topListHasCover(fileId) {
    const el = document.querySelector(`.top-list-item[data-id="${CSS.escape(fileId)}"]`);
    if (!el) return false;
    const img = el.querySelector('.top-list-thumb img');
    if (!img) return false;
    if (img.style.display === 'none') return false;  // onerror hid the img → broken URL
    const rawSrc = img.getAttribute('src');
    if (!rawSrc || rawSrc === 'id3') return false;
    return true;
  }

  function _updateTopListThumb(fileId, coverUrl, isId3 = false, force = false) {
    const el = document.querySelector(`.top-list-item[data-id="${CSS.escape(fileId)}"]`);
    if (!el) return;
    const thumb = el.querySelector('.top-list-thumb');
    if (!thumb) return;
    const img = thumb.querySelector('img');
    if (!isId3 && img) {
      if (img.dataset.coverSrc === 'id3' && !force) return;  // ID3 cover protected
      if (img.dataset.coverSrc === 'id3' && force) delete img.dataset.coverSrc; // manual pisa (fix A4)
      img.src = coverUrl; // external replaces external
      return;
    }
    if (isId3 && img?.dataset.coverSrc === 'id3') { img.src = coverUrl; return; } // refresh session URL

    // Build img element without innerHTML — avoids wiping out the .eq-bars child
    const newImg = document.createElement('img');
    newImg.src = coverUrl;
    newImg.alt = '';
    newImg.loading = 'lazy';
    newImg.style.cssText = 'width:100%;height:100%;object-fit:cover';
    if (isId3) newImg.dataset.coverSrc = 'id3';
    newImg.onerror = () => {
      const ph = document.createElement('div');
      ph.className = 'thumb-placeholder';
      newImg.replaceWith(ph);
    };

    const ph = thumb.querySelector('.thumb-placeholder');
    if (ph) {
      ph.replaceWith(newImg);
    } else if (img) {
      img.replaceWith(newImg);
    } else {
      // Insert before .eq-bars so the overlay stays on top
      const eqBars = thumb.querySelector('.eq-bars');
      eqBars ? thumb.insertBefore(newImg, eqBars) : thumb.appendChild(newImg);
    }
  }

  /* ── DOM helpers for song rows (Favorites / Playlist detail) ── */

  /** Returns true if the .song-row for this id already shows a VALID cover <img>. */
  function _songRowHasCover(fileId) {
    const row = document.querySelector(`.song-row[data-id="${CSS.escape(fileId)}"]`);
    if (!row) return false;
    const img = row.querySelector('.song-thumb img');
    if (!img) return false;
    if (img.style.display === 'none') return false;  // onerror hid the img → broken URL
    const rawSrc = img.getAttribute('src');
    if (!rawSrc || rawSrc === 'id3') return false;
    return true;
  }

  /** Inject (or replace) a cover image inside the .song-thumb of a .song-row. */
  function _updateSongRowThumb(fileId, url, isId3 = false) {
    const row = document.querySelector(`.song-row[data-id="${CSS.escape(fileId)}"]`);
    if (!row) return;
    const thumb = row.querySelector('.song-thumb');
    if (!thumb) return;
    const img = thumb.querySelector('img');
    if (!isId3 && img) {
      if (img.dataset.coverSrc === 'id3') return;  // ID3 cover protected
      img.src = url;
    } else if (isId3 && img?.dataset.coverSrc === 'id3') {
      img.src = url; // refresh session URL — same embedded cover, new blob: URL
    } else {
      // Remove placeholder icon if present
      const ph = thumb.querySelector('.thumb-placeholder');
      if (ph) ph.remove();
      const newImg = document.createElement('img');
      newImg.src = url;
      newImg.alt = '';
      newImg.setAttribute('loading', 'lazy');
      if (isId3) newImg.dataset.coverSrc = 'id3';
      thumb.insertBefore(newImg, thumb.firstChild);
    }
  }

  /** Returns true if the home-card for this id already shows a VALID cover <img>.
   *  Returns false for broken placeholders (src='id3' sentinel or failed loads). */
  function _homeCardHasCover(fileId) {
    const card = document.querySelector(`#screen-home .home-card[data-id="${CSS.escape(fileId)}"]`);
    if (!card) return false;
    const img = card.querySelector('.home-card-art img');
    if (!img) return false;
    if (img.style.display === 'none') return false;  // onerror hid the img → broken URL
    // getAttribute('src') is the raw value — 'id3' sentinel set during enrichment
    // means the card has a broken placeholder, not a real cover.
    const rawSrc = img.getAttribute('src');
    if (!rawSrc || rawSrc === 'id3') return false;
    return true;
  }

  /**
   * Pass 3 — Drive API thumbnail fallback.
   * For every item still without a rendered cover, calls Drive.getFileInfo to get
   * the thumbnailLink that Google extracts from the file (e.g. embedded ID3 art).
   * Runs at most 3 concurrent Drive calls. Persists found URLs to DB so future
   * sessions skip the API call entirely.
   *
   * @param {Object[]} items      — items to check (must have .id)
   * @param {function} hasCoverFn — (id) → bool: true if cover already rendered
   * @param {function} updateFn   — (id, url) → void: injects cover into DOM
   */
  /**
   * Drive cover fallback — for items without a locally-resolved cover art.
   * Used by recents, top-played, pinned, favorites and playlist detail.
   *
   * Pipeline per item (same as what Browse / playlist sidebar do):
   *   1. Download first 1 MB of the audio file (Drive.downloadFileHead) →
   *      parse ID3 tags (Meta.parse) → extract embedded album art.
   *      Result is persisted as coverBlob so future sessions are instant.
   *   2. If the ID3 parse yields nothing, fall back to Drive file metadata
   *      thumbnailLink (rarely set for audio, but free to check).
   *
   * Runs 2 workers in parallel (partial downloads are heavier than API calls).
   *
   * @param {Object[]} items      — items to check (must have .id)
   * @param {function} hasCoverFn — (id) → bool: true if cover already rendered
   * @param {function} updateFn   — (id, url) → void: injects cover into DOM
   */
  async function _driveThumbFallback(items, hasCoverFn, updateFn) {
    if (!Auth.isAuthenticated() || !items.length) return;
    if (typeof Drive === 'undefined') return;

    const need = items.filter(item => !hasCoverFn(item.id));
    if (!need.length) return;

    const queue = [...need];
    async function worker() {
      while (queue.length > 0) {
        const item = queue.shift();
        try {
          const dtMeta   = await DB.getMeta(item.id).catch(() => null);
          const dtManual = (dtMeta?.manualAt || 0) > 0;

          // ── Pass A: download ID3 header → parse embedded cover art ──────
          // Skip if already soft-scanned (we know there's no embedded art → avoid
          // redundant 1 MB download; song without cover falls through to Pass B).
          if (!dtManual && !dtMeta?.softScannedAt && typeof Meta !== 'undefined') {
            const headBlob = await Drive.downloadFileHead(item.id, 1024 * 1024).catch(() => null);
            if (headBlob) {
              const meta = await Meta.parse(item.id, headBlob).catch(() => null);

              // Build enrichment patch — only fill fields not already in DB so we
              // never overwrite data that a more authoritative pass already set.
              const patch = { softScannedAt: Date.now() };
              if (meta) {
                if (meta.title  && !dtMeta?.displayName) patch.displayName = meta.title;
                if (meta.artist && !dtMeta?.artist)      { patch.artist = meta.artist; patch.artistInferred = false; }
                if (meta.album  && !dtMeta?.album)       patch.album  = meta.album;
                if (meta.year   && !dtMeta?.year)        patch.year   = meta.year;
                if (meta.coverBlob && !dtMeta?.coverBlob) {
                  patch.coverBlob    = meta.coverBlob;
                  patch.thumbnailUrl = 'id3';
                }
              }
              DB.setMeta(item.id, { id: item.id, ...patch }).catch(() => {});

              if (meta?.coverUrl) {
                updateFn(item.id, meta.coverUrl, true);
                // Update name labels in every visible home surface
                if (meta.title) {
                  _updateHomeCardName(item.id, meta.title);
                  _updateTopListName(item.id, meta.title);
                }
                continue; // got cover — skip Pass B
              }
            } else {
              // Download failed — still mark as attempted so we don't retry every load
              DB.setMeta(item.id, { id: item.id, softScannedAt: Date.now() }).catch(() => {});
            }
          }

          // ── Pass B: Drive file metadata thumbnailLink (rarely set for audio) ──
          if (!dtManual && !dtMeta?.skipAutoEnrich) {
            const info = await Drive.getFileInfo(item.id).catch(() => null);
            const url  = info?.thumbnailUrl || null;
            if (url) {
              updateFn(item.id, url); // mostrar en esta sesión está bien
              // Fix C5: NO persistir — los thumbnailLink de Drive caducan en horas
              // y quedaban sincronizados como covers "válidos" que luego rompían.
              if (_isStableCoverUrl(url)) {
                DB.setMeta(item.id, { thumbnailUrl: url }).catch(() => {});
              }
            }
          }
        } catch (_) { /* non-fatal */ }
      }
    }
    // 2 parallel workers — partial downloads are heavier than metadata calls
    await Promise.allSettled([worker(), worker()]);
  }

  /**
   * Last.fm cover fallback for home / top-played items that still have no cover
   * after the ID3 soft scan.  Fetches a cover from Last.fm using the artist +
   * album or track title available in the DB (or derived from filename).
   * Persists the URL to DB so future sessions pick it up in Pass 0.
   * Runs 3 workers in parallel — Last.fm API calls are lightweight.
   *
   * @param {Object[]} items      — items to check (must have .id)
   * @param {function} hasCoverFn — (id) → bool: true if cover already visible in DOM
   * @param {function} updateFn   — (id, url, isId3) → void: injects cover into DOM
   */
  async function _lastfmCoverFallback(items, hasCoverFn, updateFn) {
    if (!items.length || typeof Lastfm === 'undefined') return;

    const queue = items.filter(item => !hasCoverFn(item.id));
    if (!queue.length) return;

    const jobs = [...queue];
    let anyNewUrl = false; // track whether we wrote any new URL to DB

    async function worker() {
      while (jobs.length > 0) {
        const item = jobs.shift();
        try {
          const m = await DB.getMeta(item.id).catch(() => null);

          // Manual cover — never overwrite
          if ((m?.manualAt || 0) > 0) continue;

          // Fix M2: arte embebido presente (coverBlob / centinela 'id3') — no
          // desplazarlo con una URL externa de Last.fm. El arte del archivo es
          // mejor fuente que la búsqueda por nombre.
          if (m?.coverBlob || m?.thumbnailUrl === 'id3') continue;
          if (m?.skipAutoEnrich) continue; // item reseteado — sin auto-enrichment

          // A valid URL already in DB but just not rendered yet — apply it directly
          const persisted = m?.thumbnailUrl || m?.coverUrl || null;
          if (persisted && persisted !== 'id3' && !persisted.startsWith('blob:')) {
            updateFn(item.id, persisted);
            continue;
          }

          // Resolve artist — DB field first, then filename heuristic
          let artist = m?.artist || null;
          if (!artist) {
            const base = (item.name || m?.name || '').replace(/\.[^.]+$/, '').trim();
            const dash  = base.indexOf(' - ');
            if (dash > 0) {
              artist = base.slice(0, dash)
                .replace(/^\d+\.?\s*/, '')        // strip leading track number "01. "
                .replace(/^track\s+\d+\s*/i, '')  // strip "Track 01 "
                .trim();
            }
          }
          if (!artist) continue;

          const album = m?.album || null;
          const title = m?.displayName || item.displayName || item.name || m?.name || null;

          let coverUrl = null;
          if (album) {
            coverUrl = await Lastfm.fetchCover(artist, album).catch(() => null);
          }
          if (!coverUrl && title) {
            coverUrl = await Lastfm.fetchCoverByTrack(artist, title).catch(() => null);
          }
          if (!coverUrl) continue;

          // Persist so Pass 0 picks it up on future sessions without a network call,
          // and so other devices receive the URL via metadata sync (no re-fetch needed).
          DB.setMeta(item.id, { thumbnailUrl: coverUrl }).catch(() => {});
          if (typeof Meta !== 'undefined') Meta.forcePatch(item.id, { coverUrl });
          updateFn(item.id, coverUrl);
          anyNewUrl = true;
        } catch (_) { /* non-fatal */ }
      }
    }

    // 3 workers — enough concurrency without hammering Last.fm
    await Promise.allSettled([worker(), worker(), worker()]);

    // Push metadata so other devices get the discovered URLs without re-fetching Last.fm
    if (anyNewUrl && typeof Sync !== 'undefined') Sync.push('metadata');
  }

  /**
   * Update the name label on a Home song card (recents row).
   * @param {string} fileId
   * @param {string} displayName
   */
  function _updateHomeCardName(fileId, displayName) {
    const card = document.querySelector(`#screen-home .home-card[data-id="${CSS.escape(fileId)}"]`);
    if (!card) return;
    const nameEl = card.querySelector('.home-card-name');
    if (nameEl && displayName) nameEl.textContent = displayName;
  }

  /**
   * Update the title label on a Top-Played list item.
   * @param {string} fileId
   * @param {string} displayName
   */
  function _updateTopListName(fileId, displayName) {
    const el = document.querySelector(`.top-list-item[data-id="${CSS.escape(fileId)}"]`);
    if (!el) return;
    const titleEl = el.querySelector('.top-list-title');
    if (titleEl && displayName) titleEl.textContent = displayName;
  }

  /**
   * For any items in enrichedRecents / topPlayed that still have no displayName,
   * fetch the filename from Drive API and backfill the DB + DOM.
   * Non-fatal — silently ignored if offline or auth-expired.
   * @param {Object[]} enrichedRecents
   * @param {Object[]} topPlayed
   */
  async function _fixMissingNames(enrichedRecents, topPlayed) {
    if (!Auth.isAuthenticated()) return;

    // Collect all song items across both lists, de-duplicate by id
    const allItems = [
      ...enrichedRecents.filter(r => r.type === 'song'),
      ...topPlayed,
    ];
    const noName = [];
    const seen   = new Set();
    for (const item of allItems) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      if (!item.displayName || !item.displayName.trim()) {
        noName.push(item);
      }
    }

    if (!noName.length) return;

    for (const item of noName) {
      try {
        const info = await Drive.getFileInfo(item.id);
        if (!info?.name) continue;

        // Build clean display name (strip extension + separators)
        const dispName = info.name.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim()
                      || info.name;

        // Persist to DB so future renders have the name
        DB.setMeta(item.id, {
          name:        info.name,
          displayName: dispName,
        }).catch(() => {});

        DB.addRecent({
          ...item,
          name:        info.name,
          displayName: dispName,
        }).catch(() => {});

        // Update visible DOM cards immediately (no full re-render needed)
        _updateHomeCardName(item.id, dispName);
        _updateTopListName(item.id, dispName);
      } catch (_) {
        // Non-fatal: Drive API unavailable, auth expired, etc.
      }
    }
  }

  /* ── Home cache (localStorage) ──────────────────────────────
     Stale-while-revalidate: paint the last known home data
     instantly on startup, then overwrite with fresh DB data.
  ─────────────────────────────────────────────────────────── */

  const _HOME_CACHE_KEY = 'savart_home_v1';
  const _HOME_CACHE_TTL = 30 * 24 * 3600 * 1000; // 30 days

  function _saveHomeCache({ pinned, recents, topPlayed, playlists }) {
    try {
      // Strip blob:// URLs — they are session-only object URLs that become
      // invalid after the page reloads and cannot be persisted.
      const stripBlob = url => (url && !url.startsWith('blob:')) ? url : undefined;
      const cleanItem = item => {
        const c = { ...item };
        if (c.thumbnailUrl) c.thumbnailUrl = stripBlob(c.thumbnailUrl);
        if (c.coverUrl)     c.coverUrl     = stripBlob(c.coverUrl);
        return c;
      };
      const payload = {
        pinned:    (pinned    || []).slice(0, 12).map(cleanItem),
        recents:   (recents   || []).slice(0, 24).map(cleanItem),
        topPlayed: (topPlayed || []).slice(0, 12).map(cleanItem),
        playlists: (playlists || []).slice(0, 12).map(pl => ({
          ...pl,
          resolvedCovers: (pl.resolvedCovers || []).filter(u => !u.startsWith('blob:')),
        })),
        savedAt: Date.now(),
      };
      localStorage.setItem(_HOME_CACHE_KEY, JSON.stringify(payload));
    } catch (_) { /* ignore quota errors */ }
  }

  function _restoreHomeCacheSync() {
    try {
      const raw = localStorage.getItem(_HOME_CACHE_KEY);
      if (!raw) return;
      const data = JSON.parse(raw);
      if (!data || (Date.now() - (data.savedAt || 0)) > _HOME_CACHE_TTL) return;
      UI.renderHome({
        pinned:    data.pinned    || [],
        recents:   data.recents   || [],
        topPlayed: data.topPlayed || [],
        playlists: data.playlists || [],
      });
      // CRÍTICO: el snapshot no lleva URLs blob (covers embebidos = placeholder).
      // Invalidar las firmas para que el render fresco de _loadHomeData haga
      // rebuild completo e inyecte los coverBlobs — sin esto, el render
      // diferencial se saltaba el rebuild y los covers de Drive no se pintaban.
      UI.invalidateHomeRender?.();
      // Re-mark active row after fresh DOM nodes are created
      UI.setActiveSongRow(Player.getCurrentTrack()?.id ?? null);
    } catch (_) { /* ignore parse/missing errors */ }
  }

  /* ── Home ────────────────────────────────────────────────── */

  async function _loadHomeData({ debounce = false } = {}) {
    // Debounce: when called rapidly (sync events, track-start, etc.) collapse into
    // a single render to avoid flicker and scroll-position resets on the home screen.
    // Bypass debounce for the very first render (home is still empty — instant paint).
    const homeHasContent = !!document.querySelector('#screen-home .home-section');
    if (debounce && homeHasContent) {
      clearTimeout(_loadHomeDebounceTimer);
      // Todas las llamadas colapsadas comparten el resultado de la ejecución final.
      // Antes, cada clearTimeout dejaba colgada para siempre la promesa de la
      // llamada anterior (awaits aguas arriba que nunca continuaban).
      return new Promise(resolve => {
        _loadHomePendingResolvers.push(resolve);
        _loadHomeDebounceTimer = setTimeout(() => {
          const resolvers = _loadHomePendingResolvers;
          _loadHomePendingResolvers = [];
          _loadHomeData().then(
            v => resolvers.forEach(r => r(v)),
            e => resolvers.forEach(r => r(e))  // resolver (no rechazar) — mismo contrato que antes
          );
        }, _LOAD_HOME_DEBOUNCE_MS);
      });
    }
    const _renderGen = ++_homeRenderGen;
    try {
      const [pinned, recents, topPlayedRaw, rawPlaylists, stationsRaw] = await Promise.all([
        DB.getPinnedFolders(),
        DB.getHistory(24),   // home "recents" = playback history — only played songs, sorted by playedAt
        DB.getTopPlayed(12),
        DB.getPlaylists(),
        DB.getRadioFavoriteStations(),
      ]);

      // Favorited stations only keep { id, name, city, favoritedAt } (see
      // DB.toggleRadioFavorite) — resolve the logo against the static catalog,
      // the single source of truth, same pattern as onRadioStationClick.
      const _radioCatalog = (typeof RadioStations !== 'undefined') ? RadioStations.STATIONS : [];
      const stations = stationsRaw.map(st => {
        const catalogEntry = _radioCatalog.find(s => s.id === st.id);
        return catalogEntry?.logo ? { ...st, logo: catalogEntry.logo } : st;
      });

      // Load metadata store records for all history (recents) AND topPlayed items.
      // Using a unified map keyed by file ID so both sections get fresh DB values.
      // History items are always songs — no type filter needed.
      const songIdsSet = new Set([
        ...recents.map(r => r.id),
        ...topPlayedRaw.map(t => t.id),
      ]);
      const songIdsList   = [...songIdsSet];
      const metaRecords   = await Promise.all(songIdsList.map(id => DB.getMeta(id).catch(() => null)));
      const metaMap       = new Map();
      songIdsList.forEach((id, i) => { if (metaRecords[i]) metaMap.set(id, metaRecords[i]); });

      // Enrich pinned songs with artist, displayName, thumbnailUrl from metadata store
      // (togglePin only saves id/name/displayName/type/thumbnailUrl — no artist)
      const pinnedSongs = pinned.filter(p => p.type !== 'folder' && !p.isFolder);
      const pinnedMetaRecords = await Promise.all(
        pinnedSongs.map(p => DB.getMeta(p.id).catch(() => null))
      );
      const pinnedMetaMap = new Map();
      pinnedSongs.forEach((p, i) => { if (pinnedMetaRecords[i]) pinnedMetaMap.set(p.id, pinnedMetaRecords[i]); });

      const _pick = (...vals) => vals.find(v => v && String(v).trim() !== '') || '';
      // Only use persisted URLs that are NOT stale blob: URLs from a previous session,
      // and NOT the 'id3' sentinel (used to mark songs with embedded ID3 art — the actual
      // blob URL is recreated at session start via Meta.injectCover).
      // blob: URLs are session-scoped object URLs — they become invalid after page reload.
      // In-memory coverUrls (inMem.coverUrl) are always fresh within the current session.
      const _safeUrl = u => (u && !u.startsWith('blob:') && u !== 'id3') ? u : null;

      // Helper: stamp folderType on an item using the collection cache.
      // Called at enrichment time so context menus always have the correct label
      // regardless of when _collectionFolderIdsCache was populated.
      const _stampFolderType = (item, dbMeta) => {
        if (item.folderType) return item.folderType; // already set (e.g. folder rows)
        const fid = dbMeta?.folderId || item.folderId || item.parents?.[0] || null;
        if (!fid) return undefined;
        return isFolderCollection(fid) ? 'collection' : 'album';
      };

      // Helper: resolve a cover URL for enrichment — injects blob into Meta cache
      // synchronously (URL.createObjectURL is sync) so the FIRST render already
      // has the cover, without waiting for _prefetchHomeCovers Pass 0.
      //
      // Priority:
      //   • Manual cover (manualAt > 0 + real URL) → always wins, even over coverBlob.
      //     Mirrors the same guard in _onTrackChange so home and player are consistent.
      //   • coverBlob (embedded ID3 art) → wins over external URLs (Last.fm / AudD).
      //   • fallbacks → external URLs, Drive thumbnail, etc.
      const _resolveCoverUrl = (id, dbMeta, inMem, ...fallbacks) => {
        // Canon (fix A5): manual > coverBlob > URL externa ESTABLE — la misma
        // regla que usa el player (_resolveCoverPriority). Antes el Home prefería
        // la caché de sesión (posiblemente una URL Last.fm/volátil) sobre el blob
        // de DB → player y Home mostraban portadas distintas de la misma canción.
        const r = _resolveCoverPriority(id, dbMeta);
        if (r) return r.url;
        // Blob de sesión (ID3 parseado en esta sesión, aún sin persistir a DB)
        if (inMem?.coverUrl?.startsWith('blob:')) return inMem.coverUrl;
        // Fallbacks del item — solo URLs estables (googleusercontent caduca)
        return fallbacks.find(u => _isStableCoverUrl(u)) || null;
      };

      const enrichedPinned = pinned.map(p => {
        if (p.type === 'folder' || p.isFolder) {
          // Folders: stamp correct folderType and preserve stored artist (set at pin time for albums)
          return {
            ...p,
            folderType: p.folderType || (isFolderCollection(p.id) ? 'collection' : null),
          };
        }
        const dbMeta = pinnedMetaMap.get(p.id);
        const inMem  = (typeof Meta !== 'undefined') ? Meta.getCached(p.id) : null;
        // Reconstruct Soundrop identity from ID prefix — covers items pinned before
        // v3.5.295 when togglePin didn't persist isSoundrop/videoId.
        const _isSd  = p.isSoundrop || dbMeta?.isSoundrop || (p.id || '').startsWith('sd_');
        const _vidId = p.videoId    || dbMeta?.videoId    || (_isSd ? (p.id || '').slice(3) : null);
        return {
          ...p,
          displayName:  _pick(dbMeta?.displayName, dbMeta?.name, inMem?.title,   p.displayName,  p.name),
          artist:       _pick(dbMeta?.artist,       inMem?.artist,  p.artist),
          thumbnailUrl: _resolveCoverUrl(p.id, dbMeta, inMem, _safeUrl(dbMeta?.thumbnailUrl), _safeUrl(dbMeta?.coverUrl), inMem?.coverUrl, _safeUrl(p.thumbnailUrl), _safeUrl(p.thumbnailLink)),
          folderId:     dbMeta?.folderId || p.folderId || null,
          folderType:   _stampFolderType(p, dbMeta),
          isSoundrop:   _isSd  || false,
          videoId:      _vidId || null,
          embedBlocked: !!(dbMeta?.embedBlocked || p.embedBlocked), // candado en el chip SD
        };
      });

      // Enrich history items (shown as "recents" on home) with metadata store data.
      // History items are always songs — no type filter. They have playedAt (not accessedAt).
      const enrichedRecents = recents.map(r => {
        const dbMeta = metaMap.get(r.id);
        const inMem  = (typeof Meta !== 'undefined') ? Meta.getCached(r.id) : null;
        // Soundrop items always have IDs of the form "sd_<videoId>".
        // Reconstruct isSoundrop/videoId from the ID so that items played
        // before v3.5.288 (which didn't persist these fields) still show
        // the SD chip and can be replayed correctly.
        const _isSd  = r.isSoundrop || (r.id || '').startsWith('sd_');
        const _vidId = r.videoId   || (_isSd ? (r.id || '').slice(3) : null);
        return {
          ...r,
          type:         'song',  // history is always songs
          displayName:  _pick(dbMeta?.displayName, dbMeta?.name, inMem?.title,   r.displayName,  r.name),
          name:         _pick(dbMeta?.name,          r.name),
          thumbnailUrl: _resolveCoverUrl(r.id, dbMeta, inMem, _safeUrl(dbMeta?.thumbnailUrl), _safeUrl(dbMeta?.coverUrl), inMem?.coverUrl, _safeUrl(r.thumbnailUrl), _safeUrl(r.thumbnailLink)),
          artist:       _pick(dbMeta?.artist,        inMem?.artist,   r.artist),
          folderId:     dbMeta?.folderId || r.folderId || null,
          folderType:   _stampFolderType(r, dbMeta),
          accessedAt:   r.playedAt || r.accessedAt,  // renderHome/recentMap may use accessedAt
          isSoundrop:   _isSd  || false,
          videoId:      _vidId || null,
          embedBlocked: !!(dbMeta?.embedBlocked || r.embedBlocked), // candado en el chip SD
        };
      });

      // Enrich topPlayed with recents + metadata store + in-memory Meta cache
      const recentMap = new Map(enrichedRecents.map(r => [r.id, r]));
      const topPlayed = topPlayedRaw.map(item => {
        const r      = recentMap.get(item.id);
        const dbMeta = metaMap.get(item.id);
        const inMem  = (typeof Meta !== 'undefined') ? Meta.getCached(item.id) : null;
        // Reconstruct Soundrop identity the same way as recents + history:
        // fall back to id prefix so items not in recentMap (played often but
        // outside the recents window) still get isSoundrop=true and show the chip.
        const _isSd  = item.isSoundrop || r?.isSoundrop || (item.id || '').startsWith('sd_');
        const _vidId = item.videoId    || r?.videoId    || (_isSd ? (item.id || '').slice(3) : null);
        return {
          ...item,
          isSoundrop:   _isSd  || false,
          videoId:      _vidId || null,
          displayName:  _pick(dbMeta?.displayName,  dbMeta?.name,     inMem?.title,    item.displayName,  r?.displayName, r?.name, item.name),
          name:         _pick(dbMeta?.name,          item.name,        r?.name),
          thumbnailUrl: _resolveCoverUrl(item.id, dbMeta, inMem, _safeUrl(dbMeta?.thumbnailUrl), _safeUrl(dbMeta?.coverUrl), inMem?.coverUrl, _safeUrl(item.thumbnailUrl), _safeUrl(item.coverUrl), _safeUrl(r?.thumbnailUrl), _safeUrl(r?.thumbnailLink)),
          artist:       _pick(dbMeta?.artist,        inMem?.artist,    item.artist,     r?.artist),
          albumName:    _pick(dbMeta?.album,         inMem?.album,     item.albumName,  item.album,         r?.albumName),
          year:         _pick(dbMeta?.year,          inMem?.year,      item.year,       r?.year),
          folderId:     dbMeta?.folderId || item.folderId || r?.folderId || null,
          folderType:   _stampFolderType(item, dbMeta),
          embedBlocked: !!(dbMeta?.embedBlocked || item.embedBlocked || r?.embedBlocked), // candado chip SD
        };
      });

      // Resolve covers for recent playlists (first 4 unique usable URLs per playlist).
      // Priority per song: in-memory blob (session) → DB coverBlob inject → DB external URL.
      // Fix M6: solo URLs ESTABLES (las googleusercontent caducan en horas y
      // dejaban mosaicos rotos al día siguiente)
      const _isUsableExt = u => _isStableCoverUrl(u);
      // Solo mostrar playlists que hayan sido reproducidas (lastPlayedAt > 0).
      // updatedAt se estampa al crear/editar — sin este filtro aparecen playlists
      // nunca reproducidas y el home muestra recents incorrectos.
      const enrichedPlaylists = await Promise.all(
        rawPlaylists.filter(pl => (pl.lastPlayedAt || 0) > 0).slice(0, 12).map(async pl => {
          const covers = [];
          const seen   = new Set();
          for (const sid of (pl.songIds || []).slice(0, 24)) {
            if (covers.length >= 4) break;
            // 1. In-memory Meta cache — blob: from this session is valid
            const inMem = (typeof Meta !== 'undefined') ? Meta.getCached(sid) : null;
            let url = inMem?.coverUrl || null;
            // 2. DB coverBlob → inject object URL (valid for this session)
            if (!url) {
              try {
                const dbM = await DB.getMeta(sid);
                if (dbM?.coverBlob && typeof Meta !== 'undefined') {
                  url = Meta.injectCover(sid, dbM.coverBlob) || null;
                }
                // 3. DB external URL
                if (!url) {
                  const ext = dbM?.thumbnailUrl || dbM?.coverUrl || null;
                  url = _isUsableExt(ext) ? ext : null;
                }
              } catch (_) {}
            }
            if (!url || seen.has(url)) continue;
            seen.add(url);
            covers.push(url);
          }
          return { ...pl, resolvedCovers: covers };
        })
      );

      // Cap each home section to 12 items before rendering
      const displayPinned  = enrichedPinned.slice(0, 12);
      const displayRecents = enrichedRecents.slice(0, 24); // song-only filtering to 12 happens inside renderHome

      // fix H1: si arrancó un render más nuevo mientras éste esperaba la DB, sus datos
      // (leídos ANTES de que se persistiera el cover) quedarían pintados encima de
      // los del render nuevo → card sin cover aunque el player ya lo muestre.
      if (_renderGen !== _homeRenderGen) return;

      UI.renderHome({ pinned: displayPinned, recents: displayRecents, topPlayed, playlists: enrichedPlaylists, stations });
      // Re-mark the active row after renderHome creates fresh DOM nodes
      UI.setActiveSongRow(Player.getCurrentTrack()?.id ?? null);

      // fix H2: lo que el player muestra, el Home también. La canción en reproducción
      // ya tiene su portada resuelta en el player (Meta cache / track); si la card
      // recién creada no la tiene, píntala ya — sin esperar a los passes del prefetch.
      try {
        const _curT = Player.getCurrentTrack();
        if (_curT && !_curT.isRadio && !_homeCardHasCover(_curT.id)) {
          const _curU = _enrichTrack(_curT)?.thumbnailUrl;
          if (_curU && _curU !== 'id3') _updateHomeCardThumbnail(_curT.id, _curU, _curU.startsWith('blob:'));
        }
      } catch (_) { /* non-fatal */ }

      // Persist home data to localStorage so the next startup can paint instantly
      // before the DB is ready (stale-while-revalidate).
      _saveHomeCache({ pinned: displayPinned, recents: displayRecents, topPlayed, playlists: enrichedPlaylists });

      // Async: load cover art for song cards and top-played in the background.
      // fix I3: comparten el metaMap ya leído — antes cada prefetcher releía de
      // IndexedDB los MISMOS registros (4-6 lecturas por canción por render).
      const _sharedMeta = new Map([...metaMap, ...pinnedMetaMap]);
      _prefetchHomeCovers(displayRecents, _sharedMeta).catch(() => {});
      _prefetchTopPlayedCovers(topPlayed, _sharedMeta).catch(() => {});
      _prefetchPinnedCovers(displayPinned, _sharedMeta).catch(() => {});
      _prefetchHomePlaylists(enrichedPlaylists).catch(() => {});

      // Async: fix any items still with no name by fetching from Drive API
      _fixMissingNames(enrichedRecents, topPlayed).catch(() => {});
    } catch (err) {
      console.error('[App] Home data error:', err);
    }
  }

  function onHomeCardClick(item) {
    if (item.isFolder || item.type === 'folder') {
      _breadcrumb = []; // fresh context — don't inherit stale browse history
      _resetRadio();
      _openFolder({ id: item.id, name: item.name });
    } else {
      // Single song from Home → enable radio mode (skip for Soundrop tracks)
      _resetRadio();
      if (!item.isSoundrop) {
        _radioModeActive = true;
        _radioQueuedIds  = new Set([item.id]);
        _radioArtist = _guessArtistFromItem(item) || null;
      }
      Player.setQueue([item], 0);
    }
  }

  /**
   * Play a song from the History view, loading the full history list as the queue.
   * @param {DriveItem} item      — the tapped song
   * @param {DriveItem[]} allItems — the full history list (already sorted newest-first)
   */
  function onHistorySongClick(item, allItems) {
    _resetRadio();
    // Only queue songs (skip folder entries that may appear in history)
    const songs = allItems.filter(it => !it.isFolder && it.type !== 'folder');
    const idx   = songs.findIndex(it => it.id === item.id);
    Player.setQueue(songs, idx >= 0 ? idx : 0);
  }

  /** Play all songs in a playlist immediately (called from playlist detail header button). */
  function onPlaylistDetailPlay(songs) {
    if (!songs || songs.length === 0) return;
    // Stamp lastPlayedAt only on actual playback
    const plId = songs[0]?._playlistId;
    if (plId) DB.updatePlaylist(plId, { lastPlayedAt: Date.now() }).catch(() => {});
    _resetRadio();
    songs.forEach(s => _cacheItem(s));
    Player.setQueue(songs, 0);
    // v3.5.512: una playlist se comporta como una colección — al agotarse,
    // radio agrega +25 por artista (artistas variados de la playlist).
    _activateRadioForSongs(songs).catch(() => {});
  }

  /** Open Library view and navigate directly to the tapped playlist. */
  function onPlaylistHomeCardClick(pl) {
    UI.showView('library');
    _setLibTab('playlists');
    // Mark detail as open immediately so _loadPlaylists (async) won't
    // overwrite the detail pane once it finishes its DB queries.
    _libInDetail        = true;
    _libDetailRestoreFn = () => onPlaylistClick(pl);
    // Small delay so Library renders before we open the detail
    setTimeout(() => onPlaylistClick(pl), 80);
  }

  /* ── Browse ──────────────────────────────────────────────── */

  /**
   * Builds the full breadcrumb trail from root down to the given folder.
   * Walks up Drive hierarchy via getFileInfo(parents[0]) until hitting root.
   * Returns [{id, name}, ...] from root to folder (inclusive).
   */
  async function _buildBreadcrumbForFolder(folderId) {
    const chain = [];
    let currentId = folderId;
    const visited = new Set();

    while (currentId && currentId !== 'root' && currentId !== _rootFolderId && !visited.has(currentId)) {
      visited.add(currentId);
      try {
        const info = await Drive.getFileInfo(currentId);
        if (!info) break;
        chain.unshift({ id: info.id, name: info.name });
        const parentId = info.parents?.[0];
        if (!parentId || parentId === 'root' || parentId === _rootFolderId) break;
        currentId = parentId;
      } catch (err) {
        console.warn('[App] breadcrumb walk error at', currentId, err);
        break;
      }
    }

    // Always prepend root (MSK) so breadcrumb starts from the top
    if (chain.length > 0) {
      chain.unshift({ id: _rootFolderId, name: _rootFolderName });
    }

    return chain;
  }

  async function _openFolder(folder, appendToBreadcrumb = true, scrollToId = null) {
    // Token de navegación: si el usuario abre otra carpeta mientras esta carga,
    // la respuesta tardía NO debe renderizar encima ni pisar _browseFolderId/_browseFiles.
    const mySeq = ++_openFolderSeq;
    const _stale = () => mySeq !== _openFolderSeq;
    UI.showView('browse');

    // Save current scroll position before leaving this folder (forward navigation).
    // On back navigation (appendToBreadcrumb = false) we restore it after render.
    if (appendToBreadcrumb && _browseFolderId) {
      const browseScreen = document.getElementById('screen-browse');
      if (browseScreen) _browseScrollMap.set(_browseFolderId, browseScreen.scrollTop);
    }

    // If the browse search is active (user navigated from search results),
    // clear it so the folder contents are not hidden behind #search-results.
    const searchInp = document.getElementById('search-input');
    if (searchInp?.value) {
      searchInp.value = '';
      const browseScreen  = document.getElementById('screen-browse');
      const searchResults = document.getElementById('search-results');
      const browseList    = document.querySelector('#screen-browse .item-list:not(#search-results)');
      const filters       = document.querySelector('.browse-search-filters');
      const clearBtn      = document.getElementById('btn-search-clear');
      if (browseScreen)  browseScreen.classList.remove('search-active');
      if (searchResults) { searchResults.style.display = 'none'; searchResults.innerHTML = ''; }
      if (browseList)    browseList.style.display    = '';
      if (filters)       filters.style.display       = 'none';
      if (clearBtn)      clearBtn.style.display      = 'none';
      UI.updateSearchChipCounts?.(null);
    }

    // Detect "fresh navigation" — breadcrumb was reset before this call
    const freshNavigation = _breadcrumb.length === 0 && appendToBreadcrumb;

    if (appendToBreadcrumb) {
      // Check if folder is already in breadcrumb (going back via breadcrumb chips)
      const existingIdx = _breadcrumb.findIndex(b => b.id === folder.id);
      if (existingIdx >= 0) {
        _breadcrumb = _breadcrumb.slice(0, existingIdx + 1);
      } else {
        _breadcrumb.push({ id: folder.id, name: folder.name });
      }
    }

    UI.renderBreadcrumb(_breadcrumb);
    // Clear entity header immediately so the old folder's header doesn't linger
    // while the new folder's content loads from Drive.
    const _entityHeaderEl = document.getElementById('browse-entity-header');
    if (_entityHeaderEl) _entityHeaderEl.innerHTML = '';
    UI.showLoading('screen-browse');

    // If fresh navigation (from Recents/Home), resolve full path in parallel
    if (freshNavigation) {
      _buildBreadcrumbForFolder(folder.id).then(fullPath => {
        if (fullPath.length > 0) {
          // Only update if breadcrumb still points to the same folder
          const last = _breadcrumb[_breadcrumb.length - 1];
          if (last?.id === folder.id) {
            _breadcrumb = fullPath;
            UI.renderBreadcrumb(_breadcrumb);
          }
        }
      }).catch(() => {});
    }

    // When offline, skip Drive API and go straight to the cache
    if (_isOffline) {
      const cached = await DB.getFolderCache(folder.id).catch(() => null);
      if (_stale()) return; // user navigated elsewhere while reading cache
      if (cached) {
        _serveCachedFolder(folder, cached);
      } else {
        UI.hideLoading('screen-browse');
        UI.showToast(UI.t('toast_folder_offline'), 'warning');
      }
      return;
    }

    try {
      const result = await Drive.listFolderAll(folder.id);
      if (_stale()) return; // respuesta tardía — otra carpeta ya está abierta
      // Persist folder contents for offline use (fire-and-forget)
      DB.saveFolderCache(folder.id, result.folders, result.files).catch(() => {});
      _sortItems(result.folders, result.files);

      // Detect Soundrop context: current folder IS Soundrop root, OR breadcrumb
      // already contains a "Soundrop" entry (we're inside one of its subfolders).
      const _isSoundropCtx =
        (folder.name || '').trim().toLowerCase() === 'soundrop' ||
        _breadcrumb.some(b => (b.name || '').trim().toLowerCase() === 'soundrop');
      _browseSoundropCtx = _isSoundropCtx;
      if (_isSoundropCtx) {
        result.folders.forEach(f => { f._soundropCtx = true; });
        result.files.forEach(f => { f._soundropCtx = true; });
      }

      // Tag each sub-folder as 'album' or 'collection' for the browse chip.
      // Always refresh from DB so chips reflect the current state (e.g. after
      // the user moves files in Drive and rescans — or between sessions).
      await _refreshCollectionCache().catch(() => {});
      const colCache      = _collectionFolderIdsCache || new Set();
      const knownFolders  = _allKnownFolderIdsCache;   // null only if refresh threw
      result.folders.forEach(f => {
        // Only show a chip when this folder actually has songs in the DB.
        // Folders that only contain other folders get no chip.
        if (knownFolders && knownFolders.has(f.id)) {
          f.folderType = colCache.has(f.id) ? 'collection' : 'album';
          f.songCount  = _folderSongCountCache?.get(f.id) || 0;
        }
        // else: leave f.folderType undefined → no chip rendered
      });

      // Enrich files with DB metadata (artist, album, displayName) so Browse rows
      // show artist · album from the first render, not just filename + size.
      // Runs in parallel for speed; silently skips files not yet in DB.
      if (result.files.length > 0) {
        const dbMetas = await Promise.allSettled(result.files.map(f => DB.getMeta(f.id)));
        dbMetas.forEach((res, i) => {
          const m = (res.status === 'fulfilled') ? res.value : null;
          const f = result.files[i];
          if (m) {
            if (m.artist)      f.artist      = m.artist;
            if (m.album)       f.album       = m.album;
            if (m.displayName) f.displayName = m.displayName;
            // Also pick up persisted thumbnailUrl/coverBlob so _buildSongRow shows cover
            if (!f.thumbnailUrl && m.thumbnailUrl && m.thumbnailUrl !== 'id3') {
              f.thumbnailUrl = m.thumbnailUrl;
            }
            // Fix: item reseteado a virgen — la URL de Drive que viene en
            // f.thumbnailUrl (de _normalizeItem: raw.thumbnailLink) no debe
            // pintarse en el render inicial. Sin esto la re-entrada a la carpeta
            // restauraba el cover con la thumbnailLink volátil de Drive aunque
            // el DB estuviese limpio (skipAutoEnrich:true + thumbnailUrl:null).
            if (m.skipAutoEnrich) f.thumbnailUrl = null;
            // Prefer exact DB value
            if (m.durationSec > 0) f.durationSec = m.durationSec;
          }
          // durationMs from Drive API is unreliable for audio — do not persist it as durationSec.
          // Real duration is captured from the audio element when the song plays (_onProgress).
        });
      }

      if (_stale()) return; // último check antes de tocar el DOM y el estado global
      const activeSong = Player.getCurrentTrack();
      UI.renderFolderContents(result.folders, result.files, activeSong?.id);
      UI.setActiveSongRow(activeSong?.id ?? null);

      // Scroll to and highlight a specific song (e.g. from "Go to Drive Folder")
      if (scrollToId) {
        requestAnimationFrame(() => {
          const screen = document.getElementById('screen-browse');
          const row = screen?.querySelector(`.song-row[data-id="${CSS.escape(scrollToId)}"]`);
          if (row) {
            row.scrollIntoView({ block: 'center', behavior: 'smooth' });
            row.classList.add('goto-highlight');
            setTimeout(() => row.classList.remove('goto-highlight'), 2000);
          }
        });
      }

      // Restore scroll position when navigating back (appendToBreadcrumb = false)
      if (!appendToBreadcrumb) {
        const savedScroll = _browseScrollMap.get(folder.id);
        if (savedScroll != null) {
          const browseScreen = document.getElementById('screen-browse');
          if (browseScreen) {
            requestAnimationFrame(() => { browseScreen.scrollTop = savedScroll; });
          }
        }
      }

      if (result.folders.length > 0) _patchFolderDots(result.folders).catch(() => {});

      // Re-stamp rescan wave overlay on any visible folder icon if a rescan is running
      if (_browseRescanRunning && _browseFolderId) _setRescanOverlay(_browseFolderId, true);
      if (_libRescanActiveFolderId) _setRescanOverlay(_libRescanActiveFolderId, true);

      // Lightweight movement reconciliation (fire-and-forget):
      // Detects files moved in Drive (folderId mismatch) without a full rescan.
      // If any records changed, rebuild the chip cache and patch visible folder rows.
      _reconcileBrowseFolder(folder.id, result.files).catch(() => {});

      // Update item count badge — include album/collection chip for current folder.
      // Priority: (1) folder.folderType from parent view, (2) files present = leaf folder.
      const total = result.folders.length + result.files.length;
      // Declared outside the countEl block so _browseFolder (3-dot menu) can use it too.
      const curType = folder.folderType
        || (result.files.length > 0 || knownFolders?.has(folder.id)
            ? (colCache.has(folder.id) ? 'collection' : 'album')
            : null);
      const countEl = document.getElementById('browse-item-count');
      if (countEl) {
        countEl.textContent = '';
        if (curType) {
          const chip = document.createElement('span');
          chip.className = curType === 'collection'
            ? 'folder-type-chip folder-type-chip--collection'
            : 'folder-type-chip folder-type-chip--album';
          chip.textContent = curType === 'collection' ? UI.t('lbl_collection') : UI.t('lbl_album_chip');
          countEl.appendChild(chip);
        }
        if (total > 0) {
          countEl.appendChild(document.createTextNode(
            `${total} ${total === 1 ? UI.t('lbl_item') : UI.t('lbl_items')}`
          ));
        }
      }

      // Track current browse folder for rescan and for the title-row 3-dot menu
      _browseFolderId = folder.id;
      _browseFiles    = result.files;
      _updateSearchHereBtn();
      // Keep a full folder object so the browse title 3-dot menu can pass the right
      // folderType (album / collection / null) to showContextMenu — same data as a subfolder row.
      // isFolder (v3.5.515): sin este flag, onShowPlaylistPicker no tagueaba el item
      // como carpeta y "Agregar a playlist" metía el ID del FOLDER como canción fantasma.
      _browseFolder   = { id: folder.id, name: folder.name, isFolder: true, type: 'folder', folderType: curType || null };
      // Hide back button when at root; show it when inside a subfolder
      { const _bb = document.getElementById('btn-browse-back'); if (_bb) _bb.style.display = folder.id === _rootFolderId ? 'none' : ''; }
      // Update the rescan dot: show green if this folder was previously scanned
      _updateBrowseLegend(folder.id);
      // Render (or clear) the album/collection identity header below the search bar.
      // Pass earlyData so the header can render immediately with Drive-API data
      // while the full DB enrichment runs in the background.
      // Root folder and Soundrop root folder never get a header.
      const _isSoundropRoot = (folder.name || '').trim().toLowerCase() === 'soundrop';
      const _isRootFolder   = folder.id === _rootFolderId;
      _renderBrowseEntityHeader(folder.id, (_isRootFolder || _isSoundropRoot) ? null : curType, {
        folderName: folder.name,
        files:      result.files,
      }).catch(() => {});

      // Persist folder name in meta so _loadCollections can use the Drive name
      // without an extra API call.  We never overwrite a name the user typed.
      DB.getMeta(folder.id).then(existing => {
        if (!existing?.name) {
          DB.setMeta(folder.id, { id: folder.id, name: folder.name }).catch(() => {});
        }
      }).catch(() => {});

      // Cache all items for queue resolution
      result.files.forEach(f => _cacheItem(f));

      // Prefetch folder cover art and apply to all song rows (fire-and-forget)
      _prefetchAndApplyFolderCovers(folder.id, result.files);

      // Soft scan: lightweight ID3-only enrichment for folders not yet rescanned.
      // Runs in background — no UI blocking, no MusicBrainz/Last.fm/AudD calls.
      _softScanFolder(folder.id, result.files).catch(() => {});

      // v3.5.521: se eliminó el deep-clean automático de subcarpetas vacías al
      // abrir el root Soundrop — las carpetas ya NO se borran automáticamente,
      // solo de forma manual (menú contextual → Eliminar).

      // Add to recents
      DB.addRecent({
        id:   folder.id,
        name: folder.name,
        displayName: folder.name,
        type: 'folder',
      }).then(() => Sync.push('recents')).catch(() => {});

    } catch (err) {
      if (err.name === 'AuthError') {
        UI.showToast(UI.t('toast_session_expired'), 'error');
        UI.showTokenBanner();
      } else {
        // Network failure — try to serve from IDB folder cache
        const cached = await DB.getFolderCache(folder.id).catch(() => null);
        if (cached) {
          console.warn('[App] Folder load failed — serving stale cache for', folder.id);
          _serveCachedFolder(folder, cached, /* stale= */ true);
        } else {
          UI.showToast(UI.t('toast_folder_error'), 'error');
          console.error('[App] Folder load error:', err);
        }
      }
    }
  }

  /**
   * Render folder contents from the IDB cache (offline / network-error fallback).
   * @param {{ id: string, name: string }} folder
   * @param {{ folders: Object[], files: Object[], cachedAt: number }} cached
   * @param {boolean} [stale=false]  — true = show stale-cache banner
   */
  function _serveCachedFolder(folder, cached, stale = false) {
    const { folders = [], files = [] } = cached;
    _sortItems(folders, files);

    // Tag items with Soundrop context (same logic as _openFolder) so the
    // delete option shows correctly even when loading from stale cache.
    const _cachedSoundropCtx =
      (folder.name || '').trim().toLowerCase() === 'soundrop' ||
      _breadcrumb.some(b => (b.name || '').trim().toLowerCase() === 'soundrop');
    _browseSoundropCtx = _cachedSoundropCtx;
    if (_cachedSoundropCtx) {
      folders.forEach(f => { f._soundropCtx = true; });
      files.forEach(f => { f._soundropCtx = true; });
    }

    const activeSong = Player.getCurrentTrack();
    UI.renderFolderContents(folders, files, activeSong?.id);
    UI.setActiveSongRow(activeSong?.id ?? null);

    _browseFolderId = folder.id;
    _browseFiles    = files;
    _browseFolder   = { id: folder.id, name: folder.name, isFolder: true, type: 'folder', folderType: null };
    _updateSearchHereBtn();
    // Hide back button when at root; show it when inside a subfolder
    { const _bb = document.getElementById('btn-browse-back'); if (_bb) _bb.style.display = folder.id === _rootFolderId ? 'none' : ''; }
    _updateBrowseLegend(folder.id);

    // Cache items for queue resolution
    files.forEach(f => _cacheItem(f));

    // Restore scroll on back-navigation
    const savedScroll = _browseScrollMap.get(folder.id);
    if (savedScroll != null) {
      const browseScreen = document.getElementById('screen-browse');
      if (browseScreen) requestAnimationFrame(() => { browseScreen.scrollTop = savedScroll; });
    }

    // Show stale-cache banner if needed
    const browseScreen = document.getElementById('screen-browse');
    if (stale && browseScreen) {
      // Remove any existing banner first
      browseScreen.querySelector('.offline-banner')?.remove();
      const banner = document.createElement('div');
      banner.className = 'offline-banner';
      banner.innerHTML =
        `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="1" y1="1" x2="23" y2="23"/><path d="M16.72 11.06A10.94 10.94 0 0 1 19 12.55"/><path d="M5 12.55a10.94 10.94 0 0 1 5.17-2.39"/><path d="M10.71 5.05A16 16 0 0 1 22.56 9"/><path d="M1.42 9a15.91 15.91 0 0 1 4.7-2.88"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/></svg>
        <span>${UI.t('offline_stale_cache')}</span>`;
      const itemList = browseScreen.querySelector('.item-list');
      if (itemList) browseScreen.insertBefore(banner, itemList);
      else browseScreen.prepend(banner);
    }
  }

  function onFolderClick(folder) {
    // Reset breadcrumb when navigating from outside Browse, OR from an active
    // search within Browse (search is a UI state on top of Browse, not a
    // separate view, so getCurrentView() still returns 'browse' during search).
    const fromSearch = !!(document.getElementById('search-input')?.value?.trim());
    if (UI.getCurrentView() !== 'browse' || fromSearch) _breadcrumb = [];
    // Exit search mode when entering a folder from search results: removes
    // the search-active class (which hides .item-list and #browse-entity-header
    // via CSS) and resets inline display styles set by _toggleBrowseSearch.
    if (fromSearch) window._exitBrowseSearch?.();
    _openFolder(folder);
  }

  /**
   * "Ir al álbum" — navigate Browse to the folder that contains a song,
   * or to the folder itself if the item IS a folder.
   * @param {DriveItem} item
   */
  async function onGoToFolder(item) {
    // On mobile, collapse the expanded player so Browse is visible
    if (!window.matchMedia('(min-width: 768px)').matches) {
      UI.setExpandedPlayerVisible(false);
    }
    if (item.isFolder || item.type === 'folder') {
      // The item is already a folder — open it directly
      _breadcrumb = [];
      _openFolder({ id: item.id, name: item.name || item.displayName });
    } else {
      // Song — navigate to its containing folder.
      // 1. Try fields already on the item
      let folderId = item.parents?.[0] || item.folderId;

      // 2. Fall back to DB meta (folderId is stored there on first play)
      if (!folderId) {
        const dbMeta = await DB.getMeta(item.id).catch(() => null);
        folderId = dbMeta?.folderId;
      }

      // 3. Last resort: ask Drive for the file's parents
      if (!folderId) {
        try {
          const fileInfo = await Drive.getFileInfo(item.id);
          folderId = fileInfo.parents?.[0];
        } catch (_) {}
      }

      if (!folderId) { UI.showToast(UI.t('toast_folder_unavailable'), 'error'); return; }

      try {
        const folder = await Drive.getFileInfo(folderId);
        _breadcrumb = [];
        _openFolder({ id: folder.id, name: folder.name }, true, item.id);
      } catch (err) {
        UI.showToast(UI.t('toast_folder_open_error'), 'error');
      }
    }
  }

  function onBreadcrumbClick(crumb, index) {
    _breadcrumb = _breadcrumb.slice(0, index + 1);
    _openFolder(crumb, false);
  }

  /* ── Song click ──────────────────────────────────────────── */

  /**
   * User tapped a song row.
   *
   * @param {DriveItem}   clickedSong   — the song that was tapped
   * @param {DriveItem[]|null} contextSongs — when provided (e.g. album detail view),
   *   the full ordered list of songs that should become the queue. The clicked song
   *   becomes the starting position and radio refill activates when ≤ 2 remain.
   */
  function onSongClick(clickedSong, contextSongs = null) {
    if (UI.getCurrentView() === 'browse') {
      const searchTerm = document.getElementById('search-input')?.value.trim();

      if (searchTerm) {
        // Search is active: play the clicked song and let radio fill the queue
        // with songs from the same artist. Do NOT use the search results list as
        // the queue — those are mixed-artist results from different folders.
        _resetRadio();
        _radioModeActive = true;
        _radioQueuedIds  = new Set([clickedSong.id]);
        _radioArtist     = _guessArtistFromItem(clickedSong) || null;
        Player.setQueue([clickedSong], 0);

      } else {
        // No search active: build queue from the full folder list so Prev/Next follows
        // the complete folder order (same behaviour as before).
        const sourceEl = document.querySelector('#screen-browse .item-list');
        const rows     = Array.from(sourceEl?.querySelectorAll('.song-row:not(.wma)') || []);
        const ids      = rows.map(r => r.dataset.id);
        const allSongs = ids.map(id => _resolveItemById(id)).filter(Boolean);

        _resetRadio();
        if (allSongs.length > 0) {
          const startIdx = allSongs.findIndex(s => s.id === clickedSong.id);
          allSongs.forEach(s => _cacheItem(s));
          Player.setQueue(allSongs, startIdx >= 0 ? startIdx : 0);
          _activateRadioForSongs(allSongs).catch(() => {}); // +25 artist songs after folder
        } else {
          _radioModeActive = true;
          _radioQueuedIds  = new Set([clickedSong.id]);
          Player.setQueue([clickedSong], 0);
        }
      }

    } else if (contextSongs?.length > 0) {
      // Album / collection detail: queue = whole content in order,
      // then radio appends +25 per unique artist.
      _resetRadio();
      // v3.5.606: reproducir un ITEM dentro de una playlist también la marca
      // como reproducida (tercer disparador de Recent playlists, junto al botón
      // Reproducir del detalle y al play del menú contextual). Los songs de
      // playlist llevan _playlistId; los de álbum/colección no → no-op.
      const _plId = clickedSong?._playlistId || contextSongs[0]?._playlistId || null;
      if (_plId) DB.updatePlaylist(_plId, { lastPlayedAt: Date.now() }).catch(() => {});
      const startIdx = contextSongs.findIndex(s => s.id === clickedSong.id);
      contextSongs.forEach(s => _cacheItem(s));
      Player.setQueue(contextSongs, startIdx >= 0 ? startIdx : 0);
      _activateRadioForSongs(contextSongs).catch(() => {});

    } else {
      // Search, History, Home, single-song Library clicks: one song → radio fills the rest
      _resetRadio();
      _radioModeActive = true;
      _radioQueuedIds  = new Set([clickedSong.id]);
      _radioArtist     = _guessArtistFromItem(clickedSong) || null;
      Player.setQueue([clickedSong], 0);
    }
  }

  /**
   * Resolve a DriveItem from the DOM by fileId.
   * Since we render rows from Drive results, we keep a local cache.
   */
  const _itemCache = new Map();

  function _resolveItemById(id) {
    return _itemCache.get(id) || null;
  }

  /**
   * Register a DriveItem so it can be resolved by ID later.
   * Called when rendering song rows.
   * @param {DriveItem} item
   */
  function _cacheItem(item, skipDbPersist = false) {
    _itemCache.set(item.id, item);
    // Persist Drive thumbnailLink to DB so playlists/favorites can show covers across sessions.
    // Skip if the user has manually set a custom cover (manualAt > 0) — we must not overwrite it.
    // skipDbPersist = true when the caller (e.g. _softScanFolder) just wrote a definitive DB
    // record via bulkWriteMeta and must not have it overwritten by this async DB.setMeta.
    if (skipDbPersist) return;
    const thumb = item.thumbnailLink || item.thumbnailUrl;
    // Fix C5: solo persistir URLs ESTABLES. Los thumbnailLink de Drive
    // (googleusercontent) son URLs firmadas que caducan en horas — persistirlas
    // dejaba covers rotas en la próxima sesión y encima le ganaban la prioridad
    // al coverBlob válido en IDB. Tampoco pisar el centinela 'id3'.
    if (thumb && _isStableCoverUrl(thumb)) {
      DB.getMeta(item.id).then(m => {
        if (!((m?.manualAt || 0) > 0) && m?.thumbnailUrl !== 'id3') {
          DB.setMeta(item.id, { thumbnailUrl: thumb }).catch(() => {});
        }
      }).catch(() => {});
    }
    // Persist durationSec from Soundrop search results (YouTube contentDetails)
    // so playlist rows show the duration even if the track was never played.
    if (item.durationSec > 0) {
      DB.getMeta(item.id).then(m => {
        if (!(m?.durationSec > 0)) {
          DB.setMeta(item.id, { durationSec: item.durationSec }).catch(() => {});
        }
      }).catch(() => {});
    }
  }

  /* ── Context menu actions ────────────────────────────────── */

  async function onToggleStar(item) {
    // Save display fields before toggling so getStarred() can show them later
    if (item.id) await _saveItemMeta(item);
    const isNowStarred = await DB.toggleStar(item.id);
    UI.showToast(isNowStarred ? UI.t('toast_added_fav') : UI.t('toast_removed_fav'), 'default');
    // Sync heart if this is the currently playing track
    if (Player.getCurrentTrack()?.id === item.id) {
      UI.setHeartActive(isNowStarred);
    }
    // Refresh Favoritos pane if it's selected
    const favItem = document.getElementById('lib-fav-item');
    if (favItem?.classList.contains('active')) _loadStarred();
    Sync.push('favorites');
  }

  async function onTogglePin(item) {
    const isNowPinned = await DB.togglePin(item);
    const label = item.type === 'folder' || item.isFolder ? UI.t('item_type_folder') : UI.t('item_type_song');
    UI.showToast(`${label} ${isNowPinned ? UI.t('toast_pinned') : UI.t('toast_unpinned')}`, 'default');
    _loadHomeData();
    // pushNow (v3.5.692): el unpin no puede perderse si se recarga antes del debounce.
    Sync.pushNow('pinned');
  }

  async function onRemoveFromTopPlayed(item) {
    // Set hiddenFromTopPlayed so sync can't restore it via Math.max on playCount.
    // playCount is zeroed so legacy getTopPlayed callers also exclude it.
    // hiddenChangedAt (fix I7): LWW del flag entre devices — reproducir la canción
    // la des-oculta con timestamp más nuevo y eso gana al hide viejo (antes el
    // hide era un OR permanente y re-ocultaba/zereaba en cada merge).
    await DB.setMeta(item.id, { playCount: 0, hiddenFromTopPlayed: true, hiddenChangedAt: Date.now() }).catch(() => {});
    UI.showToast(UI.t('toast_removed_top_played'));
    _loadHomeData();
    if (typeof Sync !== 'undefined') Sync.push('playcounts'); // propagate hide to other devices
  }

  async function onRemoveFromHistory(item) {
    await DB.removeFromHistory(item.id).catch(() => {});
    UI.showToast(UI.t('toast_removed_history'));
    _loadHomeData();
    _loadHistory();
    Sync.push('history');
  }

  async function onRemoveFromHistoryItem(item) {
    await DB.removeFromHistory(item.id).catch(() => {});
    UI.showToast(UI.t('toast_removed_history'));
    _loadHistory();
    Sync.push('history');
  }

  /* ── History screen ──────────────────────────────────────── */

  async function _loadHistory() {
    const screen = document.getElementById('screen-history');
    if (!screen) return;
    try {
      const raw = await DB.getHistory(CONFIG.HISTORY_MAX);

      // Load persisted metadata from DB for all items (artist, album, title
      // saved by _onBlobReady — not available in the history store itself).
      const metaRecords = await Promise.all(
        raw.map(r => DB.getMeta(r.id).catch(() => null))
      );

      const _pick = (...vals) => vals.find(v => v && String(v).trim() !== '') || '';

      const _safeUrl = u => (u && !u.startsWith('blob:') && u !== 'id3') ? u : null;

      const items = raw.map((item, i) => {
        const dbMeta  = metaRecords[i];
        const inMem   = (typeof Meta !== 'undefined') ? Meta.getCached(item.id) : null;
        // Canon (fix M3): manual > coverBlob > URL estable — misma regla que
        // player y Home. Antes History ponía la caché de sesión primero e
        // ignoraba manualAt → título/portada distintos entre superficies.
        let coverUrl = _resolveCoverPriority(item.id, dbMeta)?.url || null;
        if (!coverUrl && inMem?.coverUrl?.startsWith('blob:')) coverUrl = inMem.coverUrl;
        if (!coverUrl) {
          coverUrl = [item.thumbnailUrl].find(u => _isStableCoverUrl(u)) || null;
        }
        // Reconstruct isSoundrop/videoId from the ID prefix so items played
        // before v3.5.288 still show the SD chip and replay correctly.
        const _isSd  = item.isSoundrop || (item.id || '').startsWith('sd_');
        const _vidId = item.videoId   || (_isSd ? (item.id || '').slice(3) : null);
        return {
          ...item,
          // dbMeta (metadata store) reflects the latest rescan result — always
          // prefer it over item.displayName which was snapshot-saved at play time
          // and may be a stale filename from before the rescan ran.
          displayName:  _pick(dbMeta?.displayName, inMem?.title,    item.displayName,  item.name, dbMeta?.name),
          artist:       _pick(dbMeta?.artist,       inMem?.artist,   item.artist),
          albumName:    _pick(dbMeta?.album,        inMem?.album,    item.albumName),
          thumbnailUrl: coverUrl,
          isSoundrop:   _isSd  || false,
          videoId:      _vidId || null,
          durationSec:  dbMeta?.durationSec > 0 ? dbMeta.durationSec : (item.durationSec || 0),
          embedBlocked: !!(dbMeta?.embedBlocked || item.embedBlocked), // candado en el chip SD
        };
      });

      UI.renderHistory(items);
      UI.setActiveSongRow(Player.getCurrentTrack()?.id ?? null);
      // Async: soft scan + Drive fallback for items without cover yet
      _prefetchTopPlayedCovers(items).catch(() => {});
    } catch (err) {
      console.error('[App] Load history error:', err);
    }
  }

  async function onFolderQueue(folder, mode) {
    try {
      const { files } = await Drive.listFolderAll(folder.id);
      const playable  = files.filter(f => f.isPlayable);
      if (playable.length === 0) { UI.showToast(UI.t('toast_no_playable'), 'error'); return; }
      if (mode === 'next') Player.insertNext(playable);
      else                 Player.appendToQueue(playable);
      UI.showToast(mode === 'next'
        ? `${playable.length} ${UI.t('songs').toLowerCase()} ${UI.t('play_next').toLowerCase()}`
        : `${playable.length} ${UI.t('songs').toLowerCase()} ${UI.t('play_after').toLowerCase()}`,
        'default');
    } catch (err) {
      UI.showToast(UI.t('toast_queue_error'), 'error');
    }
  }

  /**
   * Show the playlist picker panel for choosing where to add item.
   * Called from context menu "Agregar a playlist" — loads playlists async then delegates to UI.
   * @param {MouseEvent} e
   * @param {DriveItem}  item
   */
  async function onShowPlaylistPicker(e, item) {
    try {
      const playlists = await DB.getPlaylists();
      // Tag folder items so onAddToPlaylist can bulk-add their songs
      const isFolder  = item.isFolder || item.type === 'folder';
      const taggedItem = isFolder
        ? { ...item, _isFolder: true, _folderId: item.id }
        : item;
      UI.showPlaylistPicker(e, taggedItem, playlists);
    } catch (err) {
      UI.showToast(UI.t('toast_pl_load_error'), 'error');
    }
  }

  /**
   * Add item to an existing playlist (called from playlist picker row click).
   * @param {DriveItem} item
   * @param {string}    playlistId
   */
  async function onAddToPlaylist(item, playlistId) {
    try {
      if (!playlistId) return;
      const playlists = await DB.getPlaylists();
      const pl = playlists.find(p => p.id === playlistId);
      if (item._ytSongIds) {
        // YT playlist copy: bulk-insert by ID (no Drive metadata needed)
        const target = await DB.getPlaylist(playlistId);
        const existingSet = new Set(target?.songIds || []);
        const newIds = item._ytSongIds.filter(id => !existingSet.has(id));
        if (newIds.length > 0) {
          await DB.updatePlaylist(playlistId, { songIds: [...(target?.songIds || []), ...newIds] });
        }
        UI.showToast(`${item._ytSongIds.length} ${UI.t('songs').toLowerCase()} → "${pl?.name || 'playlist'}"`);
        Sync.push('playlists');
      } else if (item._isAlbum && item._album) {
        const songs = await _resolveAlbumSongs(item._album);
        await _bulkAddSongsToPlaylist(playlistId, songs);
        UI.showToast(`${songs.length} ${UI.t('songs').toLowerCase()} → "${pl?.name || 'playlist'}"`);
        Sync.push('playlists');
      } else if (item._isFolder && item._folderId) {
        const { files } = await Drive.listFolderAll(item._folderId);
        const playable = files.filter(f => f.isPlayable);
        if (playable.length === 0) { UI.showToast(UI.t('toast_no_playable'), 'error'); return; }
        await _bulkAddSongsToPlaylist(playlistId, playable);
        UI.showToast(`${playable.length} ${UI.t('songs').toLowerCase()} → "${pl?.name || 'playlist'}"`);
        Sync.push('playlists');
      } else {
        await DB.addToPlaylist(playlistId, item.id);
        await _saveItemMeta(item);
        UI.showToast(`${UI.t('toast_added_to_pl')} "${pl?.name || 'playlist'}"`);
        Sync.push('playlists');
      }
    } catch (err) {
      UI.showToast(UI.t('toast_pl_add_error'), 'error');
    }
  }

  /**
   * Create a new playlist, add item, show toast.
   * Called from playlist picker "Nueva playlist" confirm.
   * @param {DriveItem} item
   * @param {string}    name — playlist name from input
   */
  async function onCreateAndAddPlaylist(item, name) {
    try {
      const pl = await DB.createPlaylist(name);
      if (item._ytSongIds) {
        await DB.updatePlaylist(pl.id, { songIds: [...item._ytSongIds] });
        UI.showToast(`"${name}" — ${UI.t('toast_pl_created')} (${item._ytSongIds.length} ${UI.t('songs').toLowerCase()})`);
      } else if (item._isAlbum && item._album) {
        const songs = await _resolveAlbumSongs(item._album);
        await _bulkAddSongsToPlaylist(pl.id, songs);
        UI.showToast(`"${name}" — ${UI.t('toast_pl_created')} (${songs.length} ${UI.t('songs').toLowerCase()})`);
      } else if (item._isFolder && item._folderId) {
        const { files } = await Drive.listFolderAll(item._folderId);
        const playable = files.filter(f => f.isPlayable);
        if (playable.length === 0) { UI.showToast(UI.t('toast_no_playable'), 'error'); return; }
        await _bulkAddSongsToPlaylist(pl.id, playable);
        UI.showToast(`"${name}" — ${UI.t('toast_pl_created')} (${playable.length} ${UI.t('songs').toLowerCase()})`);
      } else {
        await DB.addToPlaylist(pl.id, item.id);
        await _saveItemMeta(item);
        UI.showToast(`"${name}" — ${UI.t('toast_pl_created')}`);
      }
      _loadPlaylists();
      Sync.push('playlists');
    } catch (err) {
      UI.showToast(UI.t('toast_pl_create_error'), 'error');
    }
  }

  /**
   * Bulk-add an array of song items to a playlist in a single read-modify-write.
   * Avoids race conditions from parallel DB.addToPlaylist calls.
   * Also saves item metadata in parallel (each key is independent — no race).
   */
  async function _bulkAddSongsToPlaylist(playlistId, songs) {
    const pl = await DB.getPlaylist(playlistId);
    if (!pl) return;
    const existing = new Set(pl.songIds);
    const newIds   = songs.filter(s => !existing.has(s.id)).map(s => s.id);
    if (newIds.length > 0) {
      await DB.updatePlaylist(playlistId, { songIds: [...pl.songIds, ...newIds] });
    }
    // Save metadata in parallel — each song key is independent, no race
    await Promise.all(songs.map(s => _saveItemMeta(s)));
  }

  /** Save all displayable metadata for an item to DB (never saves blob: URLs). */
  async function _saveItemMeta(item) {
    const thumb = item.thumbnailLink || item.thumbnailUrl || null;
    const safeThumb = (thumb && !thumb.startsWith('blob:')) ? thumb : null;
    await DB.setMeta(item.id, {
      name:         item.name        || undefined,
      displayName:  item.displayName || item.name || undefined,
      thumbnailUrl: safeThumb        || undefined,
      artist:       item.artist      || undefined,
      albumName:    item.albumName   || undefined,
      size:         item.size        || undefined,
      folderId:     item.parents?.[0] || item.folderId || undefined,
    }).catch(() => {});
  }

  /* ── Search ──────────────────────────────────────────────── */

  /* ── Fuzzy search helpers ──────────────────────────────────
   * Used to rank Drive results by relevance after multi-query expansion.
   * Handles: accents, case, typos, dyslexia, missing vowels, char transpositions.
   */

  /** Strip diacritics + lowercase. "Música" → "musica", "niño" → "nino" */
  function _searchNorm(str) {
    return (str || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  }

  /** Levenshtein distance between two strings (2-row DP). */
  function _levenshtein(a, b) {
    if (a === b) return 0;
    if (a.length === 0) return b.length;
    if (b.length === 0) return a.length;
    let row = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i++) {
      let prev = i;
      for (let j = 1; j <= b.length; j++) {
        const val = Math.min(row[j] + 1, prev + 1, row[j - 1] + (a[i-1] !== b[j-1] ? 1 : 0));
        row[j - 1] = prev;
        prev = val;
      }
      row[b.length] = prev;
    }
    return row[b.length];
  }

  /**
   * Similarity score [0..1] between two single (normalized) words.
   * 1.0 = exact, 0.9 = prefix/substring, else Levenshtein-based.
   *
   * La bonificación de prefijo/substring (0.9/0.8) solo aplica si la palabra
   * más corta tiene 4+ letras — fix v3.5.636. Con palabras cortas (2-3 letras)
   * esa bonificación daba falsos positivos fuertes por pura coincidencia de
   * letras: el término de género "son" (salsa/son cubano) es PREFIJO literal
   * de "Sonne" (canción de Rammstein) → 0.9 de "similitud" sin relación real.
   * Mismo problema ya visto con "mar" (Dread Mar I) matcheando "amarillo".
   * Con el piso de 4 letras, palabras cortas caen al cálculo por Levenshtein
   * (que las penaliza fuerte si de verdad no se parecen) y se sigue tolerando
   * el truncado/typos en palabras de 4+ letras ("amig" → "amigo", etc.).
   */
  function _wordSim(a, b) {
    if (a === b) return 1;
    const shortLen = Math.min(a.length, b.length);
    if (shortLen >= 4) {
      if (b.startsWith(a) || a.startsWith(b)) return 0.9;
      if (b.includes(a) || a.includes(b)) return 0.8;
    }
    const dist    = _levenshtein(a, b);
    const maxLen  = Math.max(a.length, b.length);
    // Tighten penalty: 1 edit in a 5-char word = 0.7, 2 edits = 0.4
    return Math.max(0, 1 - (dist * 1.5) / maxLen);
  }

  /**
   * Overall fuzzy score [0..1] of a search query against a filename.
   * Splits both into words and scores best-matching pair per query word.
   * "mi mrjor amigo" vs "Mi Mejor Amigo.mp3" → ~0.9
   */
  function _fuzzyScore(query, filename, stripExt = true) {
    const qNorm = _searchNorm(query);
    const fNorm = _searchNorm(stripExt ? filename.replace(/\.[^.]+$/, '') : filename); // strip extension

    // Fast path: exact substring
    if (fNorm.includes(qNorm)) return 1;

    const qWords = qNorm.split(/\s+/).filter(Boolean);
    const fWords = fNorm.split(/[\s\-_\.]+/).filter(Boolean);
    if (!qWords.length || !fWords.length) return 0;

    let total = 0;
    for (const qw of qWords) {
      let best = 0;
      for (const fw of fWords) {
        const s = _wordSim(qw, fw);
        if (s > best) best = s;
      }
      // AND semantics: every query word must fuzzy-match at least one filename word.
      // Without this gate, "los bukis" would accept "De Los Angeles" because
      // "los"→1.0 and "bukis"→0 average to 0.5 ≥ MIN_SCORE.
      if (best < 0.3) return 0;
      total += best;
    }
    return total / qWords.length;
  }

  /**
   * Fuzzy-rank a Drive results object.
   * Items below MIN_SCORE are dropped; survivors sorted by score desc.
   */
  /**
   * v3.5.688: contexto de búsqueda — el nombre del archivo casi nunca trae al artista
   * ("Se Fue.mp3" dentro de "Ricardo Arjona/…"), así que "arjona se fue" daba 0 resultados.
   * Se construye un índice del metadata local (artista/álbum/título y nombres de carpeta).
   */
  async function _buildSearchCtx() {
    const list = await DB.getAllMetaLight().catch(() => []);
    const byId = new Map();
    for (const m of list) if (m?.id) byId.set(m.id, m);
    return { byId };
  }

  /** Texto de contexto de un item: artista, álbum, título limpio y carpetas padre/abuela. */
  function _searchExtras(item, ctx) {
    if (!ctx) return '';
    const m  = ctx.byId.get(item.id) || null;
    const ap = item.appProperties || {};
    const parts = [ap.s_artist, ap.s_album, ap.s_title, m?.artist, m?.album, m?.displayName];
    const p1 = item.parents?.[0] || m?.folderId || null;
    const f1 = p1 ? ctx.byId.get(p1) : null;
    if (f1) {
      parts.push(f1.name || f1.displayName);
      const f2 = f1.folderId ? ctx.byId.get(f1.folderId) : null;
      if (f2) parts.push(f2.name || f2.displayName);
    }
    return parts.filter(Boolean).join(' ');
  }

  function _fuzzyRank(term, result, ctx = null) {
    const MIN_SCORE = 0.45; // allow ~1 edit in 5-char word
    const score = item => {
      const nm   = item.name || item.displayName || '';
      const base = _fuzzyScore(term, nm);
      if (!ctx || base >= 1 || item.isFolder) return base;
      const extra = _searchExtras(item, ctx);
      if (!extra) return base;
      // Nombre + contexto, sin quitar "extensión" (el contexto puede traer puntos: "Vol. 2").
      // -2 % para que, a igual coincidencia, los que ya traen el término en su nombre salgan primero.
      const withCtx = _fuzzyScore(term, nm.replace(/\.[^.]+$/, '') + ' ' + extra, false) * 0.98;
      return Math.max(base, withCtx);
    };

    const rankList = arr => arr
      .map(item => ({ item, score: score(item) }))
      .filter(x => x.score >= MIN_SCORE)
      .sort((a, b) => b.score - a.score)
      .map(x => x.item);

    return {
      folders: rankList(result.folders || []),
      files:   rankList(result.files   || []),
    };
  }

  /**
   * v3.5.688: canciones de la biblioteca local (metadata ya escaneado) cuyo nombre+contexto
   * coincide con la consulta pero que Drive no devolvió — p. ej. "Se Fue" de Arjona cuando hay
   * más de 100 "Se Fue" y la página de Drive no llega hasta esa. Devuelve items tipo Drive.
   */
  function _localLibraryMatches(term, ctx, excludeIds) {
    if (!ctx) return [];
    const AUDIO_RE = /\.(mp3|m4a|flac|wav|ogg|opus|aac|wma)$/i;
    const out = [];
    for (const m of ctx.byId.values()) {
      if (excludeIds.has(m.id)) continue;
      const nm = m.name || m.displayName || '';
      if (!nm || !(AUDIO_RE.test(nm) || /^audio\//.test(m.mimeType || ''))) continue;
      const item = {
        id: m.id, name: nm, displayName: m.displayName || nm,
        mimeType: m.mimeType || 'audio/mpeg', parents: m.folderId ? [m.folderId] : [],
        thumbnailUrl: m.thumbnailUrl || null, isFolder: false, isAudio: true, isPlayable: true,
        size: m.size || 0, durationMs: (m.durationSec || 0) * 1000, appProperties: null,
      };
      const extra = _searchExtras(item, ctx);
      if (!extra) continue;
      const sc = _fuzzyScore(term, nm.replace(/\.[^.]+$/, '') + ' ' + extra, false);
      if (sc >= 0.9) out.push(item);     // solo coincidencias claras: aquí no hay página de Drive que las respalde
      if (out.length >= 60) break;
    }
    return out;
  }

  // Last song results from a search — used by the "Play results" button
  let _lastSearchFiles = [];

  // Cached raw results from the last Drive search.
  // Re-used when the user switches between Drive filter chips (all/songs/folders).
  let _cachedSearchResults = null;
  let _cachedSearchTerm    = '';

  // Separate cache for Soundrop (YouTube) results.
  // Kept independently so switching to a Drive filter never wipes SD results —
  // switching back to the Soundrop chip re-renders instantly without re-fetching.
  let _cachedSdResults = null;
  let _cachedSdTerm    = '';

  /**
   * Re-render cached search results with a new filter.
   * Returns true if cache was available, false if a fresh fetch is needed.
   */
  function _renderCachedSearch(filter) {
    const term = document.getElementById('search-input')?.value.trim() || '';
    if (filter === 'soundrop') {
      // Use the dedicated SD cache; term must match to avoid stale results.
      if (_cachedSdResults && _cachedSdTerm === term) {
        UI.renderSearchResults(_cachedSdResults, 'soundrop');
        UI.setActiveSongRow(Player.getCurrentTrack()?.id ?? null);
        return true;
      }
      return false;
    }
    // Drive filters — use the Drive cache.
    if (!_cachedSearchResults || _cachedSearchTerm !== term) return false;
    UI.renderSearchResults(_cachedSearchResults, filter);
    UI.setActiveSongRow(Player.getCurrentTrack()?.id ?? null);
    // Re-apply covers to the freshly re-rendered DOM nodes.
    // Items already in _sessionScannedIds go through the toPaint path —
    // no re-downloads needed; covers are painted directly from DB/Meta cache.
    const files = _cachedSearchResults.files || [];
    if (files.length) _softScanItems(files).catch(() => {});
    return true;
  }

  async function _doSearch(term) {
    const container = document.getElementById('search-results');
    if (!container) return;

    const activeChip = document.querySelector('[data-filter].active');
    const filter = activeChip?.dataset.filter || 'all';

    // "Aquí" toggle: buscar solo dentro de la carpeta abierta
    const searchHereActive = !!(
      document.getElementById('btn-search-here')?.classList.contains('active') &&
      _browseFolderId && _browseFolderId !== _rootFolderId
    );

    container.innerHTML = `<div class="empty-state"><p>${UI.t('searching')}</p></div>`;
    UI.updateSearchChipCounts(null); // clear counts while loading
    // Hide play-results button while searching
    const playBtn = document.getElementById('btn-play-search-results');
    if (playBtn) playBtn.style.display = 'none';
    if (!Auth.isAuthenticated()) { UI.showTokenBanner(); return; }

    // ── Soundrop (YouTube) search branch ─────────────────────
    if (filter === 'soundrop') {
      // v3.5.641 (audit B2): mismo guard _searchSeq que la rama de Drive —
      // sin esto, una respuesta lenta de una búsqueda anterior podía
      // reemplazar los resultados de la búsqueda actual.
      const _seq = ++_searchSeq;
      try {
        const sdTracks = await Soundrop.search(term);
        if (_seq !== _searchSeq) return; // llegó tarde — otra búsqueda ya pintó
        // Merge del aprendizaje local: videos que ya fallaron con 101/150 en este
        // device (la API los reporta embeddable pero bloquean por licencia).
        await Promise.all(sdTracks.map(async t => {
          if (t.embedBlocked) return;
          const m = await DB.getMeta(t.id).catch(() => null);
          if (m?.embedBlocked) t.embedBlocked = true;
        }));
        if (_seq !== _searchSeq) return;
        // Marcar pistas ya descargadas: (1) guardadas en Drive (soundropSaved + videoId)
        // o (2) cacheadas localmente vía fallback de reproducción (blob bajo sd_<videoId>).
        const _sdAllMeta = await DB.getAllMetaLight().catch(() => []);
        const _sdSavedVids = new Set(_sdAllMeta.filter(m => m.soundropSaved && m.videoId).map(m => m.videoId));
        // Keep module-level set fresh for re-download check
        _sdSavedVids.forEach(id => _sdSavedVideoIds.add(id));
        await Promise.all(sdTracks.map(async t => {
          if (_sdSavedVids.has(t.videoId)) { t.sdCached = true; return; }
          if (await DB.isCached(t.id).catch(() => false)) t.sdCached = true;
        }));
        if (_seq !== _searchSeq) return;
        sdTracks.forEach(t => _cacheItem(t));
        _lastSearchFiles = sdTracks;
        _cachedSdResults = { soundrop: sdTracks };
        _cachedSdTerm    = term;
        UI.renderSearchResults(_cachedSdResults, 'soundrop');
        UI.setActiveSongRow(Player.getCurrentTrack()?.id ?? null);
      } catch (err) {
        if (_seq !== _searchSeq) return;
        console.error('[App] Soundrop search error:', err);
        container.innerHTML = `<div class="empty-state"><p>${UI.t('search_error')}</p></div>`;
      }
      return;
    }

    // ── Offline search branch (IDB metadata) ─────────────────
    if (_isOffline) {
      try {
        const normTerm = norm(term);
        const all      = await DB.getAllMetaLight().catch(() => []);
        // v3.5.688: cada palabra de la consulta debe aparecer en nombre/artista/álbum/carpeta
        // (antes se exigía la frase completa contigua: "arjona se fue" nunca coincidía).
        const _tokens  = normTerm.split(/\s+/).filter(Boolean);
        const _byId    = new Map(all.map(x => [x.id, x]));
        const matched  = all.filter(m => {
          const f1 = m.folderId ? _byId.get(m.folderId) : null;
          const f2 = f1?.folderId ? _byId.get(f1.folderId) : null;
          const haystack = [m.name, m.displayName, m.artist, m.album, f1?.name, f2?.name].filter(Boolean).map(norm).join(' ');
          if (!_tokens.every(t => haystack.includes(t))) return false;
          // "Aquí": filtrar por carpeta abierta (offline usa folderId en DB)
          if (searchHereActive && m.folderId !== _browseFolderId) return false;
          return true;
        });
        const files = matched.map(m => ({
          id:          m.id,
          name:        m.name        || m.displayName || '',
          displayName: m.displayName || m.name        || '',
          artist:      m.artist      || '',
          album:       m.album       || '',
          mimeType:    m.mimeType    || 'audio/mpeg',
          durationSec: m.durationSec || 0,
          thumbnailUrl: m.thumbnailUrl || null,
        }));
        const result = { folders: [], files };
        files.forEach(f => _cacheItem(f));
        _lastSearchFiles     = files;
        _cachedSearchResults = result;
        _cachedSearchTerm    = term;
        UI.renderSearchResults(result, filter);
        UI.setActiveSongRow(Player.getCurrentTrack()?.id ?? null);
        // Show stale-data note at top of search results
        const container = document.getElementById('search-results');
        if (container) {
          const banner = document.createElement('div');
          banner.className = 'offline-banner';
          banner.innerHTML =
            `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><line x1="1" y1="1" x2="23" y2="23"/><path d="M16.72 11.06A10.94 10.94 0 0 1 19 12.55"/><path d="M5 12.55a10.94 10.94 0 0 1 5.17-2.39"/><path d="M10.71 5.05A16 16 0 0 1 22.56 9"/><path d="M1.42 9a15.91 15.91 0 0 1 4.7-2.88"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><line x1="12" y1="20" x2="12.01" y2="20"/></svg>
            <span>${UI.t('offline_stale_cache')}</span>`;
          container.prepend(banner);
        }
      } catch (err) {
        console.error('[App] Offline search error:', err);
        const container = document.getElementById('search-results');
        if (container) container.innerHTML = `<div class="empty-state"><p>${UI.t('search_error')}</p></div>`;
      }
      return;
    }

    // ── Drive search branch ───────────────────────────────────
    try {
      // v3.5.550: la búsqueda queda RESTRINGIDA al root elegido en Settings.
      // Drive API busca en todo el Drive (no soporta subárbol recursivo) —
      // _filterSearchToRoot descarta todo lo que no cuelgue del root.
      // v3.5.553: PRIMER PINTADO PROGRESIVO — la query principal (término
      // exacto) se pinta apenas responde, sin esperar a las ~8-20 queries de
      // expansión (variantes de acento / palabras sueltas / folders-only).
      const _seq = ++_searchSeq;
      const _ctxP = _buildSearchCtx();   // v3.5.688: índice local para buscar también por artista/álbum/carpeta
      const rawAll = await Drive.searchFiles(term, _rootFolderId, async (partial) => {
        try {
          if (_seq !== _searchSeq) return;          // búsqueda más nueva en curso
          let p = await _filterSearchToRoot(partial);
          if (_seq !== _searchSeq) return;
          if (searchHereActive) p = await _filterSearchToFolder(p, _browseFolderId);
          if (_seq !== _searchSeq) return;
          const quick = _fuzzyRank(term, p, await _ctxP);
          if (!quick.files?.length && !quick.folders?.length) return; // nada útil aún
          [...(quick.folders || []), ...(quick.files || [])].forEach(item => _cacheItem(item));
          _lastSearchFiles = quick.files || [];
          UI.renderSearchResults(quick, filter);
          UI.setActiveSongRow(Player.getCurrentTrack()?.id ?? null);
        } catch (_) {}
      });
      if (_seq !== _searchSeq) return; // llegó tarde — otra búsqueda ya pintó
      let raw = await _filterSearchToRoot(rawAll);
      if (_seq !== _searchSeq) return;
      if (searchHereActive) raw = await _filterSearchToFolder(raw, _browseFolderId);
      if (_seq !== _searchSeq) return;
      // v3.5.688: suma canciones de la biblioteca local que coinciden por contexto
      // (artista/álbum/carpeta) y que Drive no devolvió; se filtran igual que lo de Drive.
      const _ctx = await _ctxP;
      if (_seq !== _searchSeq) return;
      {
        const have  = new Set((raw.files || []).map(f => f.id));
        let extra   = { folders: [], files: _localLibraryMatches(term, _ctx, have) };
        if (extra.files.length) {
          extra = await _filterSearchToRoot(extra);
          if (searchHereActive) extra = await _filterSearchToFolder(extra, _browseFolderId);
          if (extra.files.length) raw = { ...raw, files: [...(raw.files || []), ...extra.files] };
        }
      }
      // Fuzzy-score + sort — drops unrelated results from word-expansion queries
      const result = _fuzzyRank(term, raw, _ctx);
      // Cache all items for queue resolution
      [...(result.folders || []), ...(result.files || [])].forEach(item => _cacheItem(item));
      // Store song results for the "Play results" button + search cache
      _lastSearchFiles     = result.files || [];
      _cachedSearchResults = result;
      _cachedSearchTerm    = term;
      // Render sorted results
      UI.renderSearchResults(result, filter);
      UI.setActiveSongRow(Player.getCurrentTrack()?.id ?? null);
      // Prefetch covers (same pipeline as Browse)
      if (result.files?.length) {
        _prefetchAndApplyFolderCovers(null, result.files).catch(() => {});
        _softScanItems(result.files).catch(() => {});
      }
    } catch (err) {
      console.error('[App] Search error:', err);
      if (err.name === 'AuthError') { UI.showTokenBanner(); return; }
      container.innerHTML = `<div class="empty-state"><p>${UI.t('search_error')}</p></div>`;
    }
  }

  /* ── Búsqueda restringida al root elegido (v3.5.550) ─────────
     Drive API no permite búsqueda recursiva por subárbol ('in parents' solo
     cubre hijos directos), así que searchFiles busca en TODO Drive y aquí se
     filtra: un item pertenece si su cadena de padres alcanza _rootFolderId.
     Padres vía DB local (rápido) con fallback a Drive.getFileInfo (se persiste
     en DB para la próxima). Caché de veredictos keyed por root+folder — las
     canciones comparten carpetas, así que tras el primer item de cada carpeta
     el resto es O(1). Con root = 'root' (todo Drive) no se filtra nada. */
  const _rootSubtreeCache = new Map(); // `${rootId}:${folderId}` → boolean

  async function _isInRootSubtree(startId, maxDepth = 15) {
    if (!_rootFolderId || _rootFolderId === 'root') return true;
    if (!startId) return false;
    const key = (id) => `${_rootFolderId}:${id}`;
    const walked = [];
    let cur = startId;
    for (let d = 0; d < maxDepth && cur; d++) {
      if (cur === _rootFolderId) break; // alcanzado el root elegido
      const cached = _rootSubtreeCache.get(key(cur));
      if (cached !== undefined) {
        walked.forEach(id => _rootSubtreeCache.set(key(id), cached));
        return cached;
      }
      walked.push(cur);
      const m = await DB.getMeta(cur).catch(() => null);
      let parent = m?.folderId || null;
      if (!parent && typeof Drive !== 'undefined') {
        const info = await Drive.getFileInfo(cur).catch(() => null);
        parent = info?.parents?.[0] || null;
        if (parent) DB.setMeta(cur, { id: cur, ...(info?.name && !m?.name ? { name: info.name } : {}), folderId: parent }).catch(() => {});
      }
      cur = parent;
    }
    const found = cur === _rootFolderId;
    walked.forEach(id => _rootSubtreeCache.set(key(id), found));
    return found;
  }

  // v3.5.553: contador de secuencia — descarta renders de búsquedas obsoletas
  let _searchSeq = 0;

  /* v3.5.553: memo de verificaciones EN VUELO — dos items de la misma carpeta
     comparten la misma promesa en vez de caminar la cadena dos veces. */
  const _subtreePending = new Map(); // `${rootId}:${folderId}` → Promise<boolean>
  function _isInRootSubtreeMemo(startId) {
    if (!_rootFolderId || _rootFolderId === 'root') return Promise.resolve(true);
    if (!startId) return Promise.resolve(false);
    const key = `${_rootFolderId}:${startId}`;
    const cached = _rootSubtreeCache.get(key);
    if (cached !== undefined) return Promise.resolve(cached);
    let p = _subtreePending.get(key);
    if (!p) {
      p = _isInRootSubtree(startId).finally(() => _subtreePending.delete(key));
      _subtreePending.set(key, p);
    }
    return p;
  }

  /** Filtra un resultado de Drive.searchFiles al subárbol del root elegido.
   *  v3.5.553: checks EN PARALELO (antes secuencial — en frío tardaba segundos). */
  async function _filterSearchToRoot(result) {
    if (!_rootFolderId || _rootFolderId === 'root') return result;
    const [folderKeep, fileKeep] = await Promise.all([
      Promise.all((result?.folders || []).map(async f =>
        (f.id === _rootFolderId || await _isInRootSubtreeMemo(f.parents?.[0] || null)) ? f : null)),
      Promise.all((result?.files || []).map(async f =>
        (await _isInRootSubtreeMemo(f.parents?.[0] || null)) ? f : null)),
    ]);
    return { ...result, folders: folderKeep.filter(Boolean), files: fileKeep.filter(Boolean) };
  }

  /** Filtra un resultado de Drive.searchFiles al subárbol de una carpeta específica.
   *  Usado por el modo "Aquí" — restringe resultados a la carpeta abierta y sus hijos.
   *  Walk de padres vía DB (fast) sin Drive API calls — depth máx 12. */
  async function _filterSearchToFolder(result, folderId) {
    if (!folderId) return result;
    // Cache de veredictos por folderId para esta llamada
    const _cache = new Map();
    async function _inSubtree(startId) {
      if (!startId) return false;
      if (startId === folderId) return true;
      if (_cache.has(startId)) return _cache.get(startId);
      const walked = [];
      let cur = startId;
      for (let d = 0; d < 12 && cur; d++) {
        if (cur === folderId) break;
        if (cur === _rootFolderId || cur === 'root') { cur = null; break; }
        const hit = _cache.get(cur);
        if (hit !== undefined) { walked.forEach(id => _cache.set(id, hit)); return hit; }
        walked.push(cur);
        const m = await DB.getMeta(cur).catch(() => null);
        cur = m?.folderId || null;
      }
      const found = cur === folderId;
      walked.forEach(id => _cache.set(id, found));
      return found;
    }
    const [folderKeep, fileKeep] = await Promise.all([
      Promise.all((result?.folders || []).map(async f => {
        const p = f.parents?.[0] || null;
        return (f.id === folderId || p === folderId || await _inSubtree(p)) ? f : null;
      })),
      Promise.all((result?.files || []).map(async f => {
        const p = f.parents?.[0] || null;
        return (p === folderId || await _inSubtree(p)) ? f : null;
      })),
    ]);
    return { ...result, folders: folderKeep.filter(Boolean), files: fileKeep.filter(Boolean) };
  }

  /** Actualiza el estado del botón "Aquí" según si hay una carpeta abierta. */
  function _updateSearchHereBtn() {
    const btn = document.getElementById('btn-search-here');
    if (!btn) return;
    const hasFolder = !!_browseFolderId && _browseFolderId !== _rootFolderId;
    btn.disabled = !hasFolder;
    if (!hasFolder && btn.classList.contains('active')) {
      btn.classList.remove('active');
      btn.setAttribute('aria-pressed', 'false');
    }
  }

  /* ── Library ─────────────────────────────────────────────── */

  // ── Meta suggestions cache (artist/album autocomplete) ───────────────────────
  let _metaSuggestionsCache   = null;
  let _metaSuggestionsCacheTs = 0;

  /**
   * Return deduplicated, sorted lists of artist and album names from the
   * metadata store.  Results are cached for 30 s to avoid repeated DB scans.
   * @returns {Promise<{artists: string[], albums: string[]}>}
   */
  async function getMetaSuggestions() {
    const now = Date.now();
    if (_metaSuggestionsCache && now - _metaSuggestionsCacheTs < 30_000) {
      return _metaSuggestionsCache;
    }
    const all     = await DB.getAllMetaLight().catch(() => []);
    const artists = [...new Set(all.map(m => m.artist).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    const albums  = [...new Set(all.map(m => m.album).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    _metaSuggestionsCache   = { artists, albums };
    _metaSuggestionsCacheTs = now;
    return _metaSuggestionsCache;
  }

  /** Invalidate suggestions cache (call after bulk metadata writes). */
  function _invalidateSuggestionsCache() { _metaSuggestionsCache = null; }

  let _currentLibTab      = 'albums'; // persists tab across sync refreshes
  let _libAlbumSortMode   = 'name';   // 'name' | 'artist' — sort mode for albums tab
  let _libAlbumSortOpen   = false;
  let _libInDetail    = false;       // true while showing an artist/album drill-down
  let _libDetailRestoreFn = null;    // restores detail view when user nav Home → Library
  let _libScrollBeforeDetail = 0;    // .lib-detail scrollTop saved before drill-down
  let _libPlListScroll = 0;          // #lib-pl-list-pane scrollTop — persists across tab switches
  let _libPlLastDetailPl = null;     // last playlist detail opened; restored on tab-switch return
  // [STALE-FIX] true = library render is behind IDB (sync completed while user wasn't on Library).
  // Set true on boot and whenever metadata sync finishes off-tab. Cleared on next Library visit.
  // To revert: remove this line + the 3 _libStale references below.
  let _libStale = true;
  const _libDetailPane = () => document.querySelector('#screen-library .lib-detail');

  /**
   * Restore .lib-detail scrollTop after re-rendering a paginated list.
   * Synchronously pre-renders extra pages (artists / albums) until the
   * content is tall enough to reach savedScroll, then sets scrollTop.
   */
  function _restoreLibScroll(savedScroll) {
    if (savedScroll <= 0) return;
    const libPane = _libDetailPane();
    if (!libPane) return;

    requestAnimationFrame(() => requestAnimationFrame(() => {
      // Pre-render pages until the pane is scrollable to savedScroll
      let safety = 0;
      while (
        libPane.scrollHeight - libPane.clientHeight < savedScroll - 4 &&
        safety++ < 60
      ) {
        const sentinel = libPane.querySelector('.lib-scroll-sentinel');
        if (!sentinel) break;
        sentinel.remove();
        if (_currentLibTab === 'artists') _renderArtistPage(false);
        else if (_currentLibTab === 'albums') _renderAlbumPage(false);
        else break;
      }
      libPane.scrollTop = savedScroll;
    }));
  }

  /** Reset .lib-detail to top when entering any drill-down view. */
  function _scrollDetailToTop() {
    const libPane = _libDetailPane();
    if (libPane) requestAnimationFrame(() => { libPane.scrollTop = 0; });
  }

  // ── Library pagination ────────────────────────────────────
  const LIB_PAGE_SIZE     = 40;
  let _libAllArtists      = [];   // full sorted list (source of truth)
  let _libAllAlbums       = [];
  let _libArtistOffset    = 0;    // how many cards already rendered
  let _libAlbumOffset     = 0;
  let _libArtistObserver  = null; // IntersectionObserver for sentinel
  let _libAlbumObserver   = null;
  let _libSearchDebounce  = null; // timer for search input debounce

  const LIB_TAB_PLACEHOLDERS = {
    favorites:   'Buscar en Favoritos…',
    artists:     'Buscar artista…',
    albums:      'Buscar álbum…',
    collections: 'Buscar colección…',
    playlists:   'Buscar playlist…',
  };

  /**
   * Switch the active library tab: update DOM active state,
   * update search placeholder and load the tab's data.
   */
  function _setLibSearchBarVisible(visible) {
    const wrap = document.querySelector('.lib-search-wrap');
    if (wrap) wrap.style.display = visible ? '' : 'none';
    // Album sort button: visible only when search bar is shown AND we're on albums tab
    const asw = document.getElementById('lib-album-sort-wrap');
    if (asw) asw.style.display = (visible && _currentLibTab === 'albums') ? '' : 'none';
    if (!visible) _closeLibAlbumSortDropdown();
  }

  function _setLibTab(tab, skipLoad = false) {
    // Save playlist left-pane scroll before leaving the tab
    if (_currentLibTab === 'playlists' && tab !== 'playlists') {
      const lp = document.getElementById('lib-pl-list-pane');
      if (lp) _libPlListScroll = lp.scrollTop;
    }
    _currentLibTab = tab;
    _libInDetail        = false; // leaving any drill-down view
    _libDetailRestoreFn = null;  // explicit tab switch — no restore needed

    // Disconnect any active pagination observers when switching tabs
    _libArtistObserver?.disconnect(); _libArtistObserver = null;
    _libAlbumObserver?.disconnect();  _libAlbumObserver  = null;
    clearTimeout(_libSearchDebounce);

    // Show search bar (hidden while inside a drill-down)
    _setLibSearchBarVisible(true);

    // Active state on tab items
    document.querySelectorAll('#lib-sidebar .lib-tab').forEach(el => {
      el.classList.toggle('active', el.dataset.tab === tab);
    });

    // Persist search text across tab switches — loaders re-apply it automatically.
    // Sync rescan button state — keeps it visible if a scan is currently running.
    _syncLibRescanBtn();

    // Show album sort button only on albums tab
    const _albumSortWrap = document.getElementById('lib-album-sort-wrap');
    if (_albumSortWrap) _albumSortWrap.style.display = tab === 'albums' ? '' : 'none';
    _closeLibAlbumSortDropdown();

    // Pre-fetch counts for all other tabs so chips show immediately
    _prefetchLibCounts(tab).catch(() => {});

    // Update placeholder
    UI.setLibSearchPlaceholder(LIB_TAB_PLACEHOLDERS[tab] || 'Buscar…');

    // Load data (skipLoad = true when the caller will immediately drill into a detail
    // view, e.g. onGoToAlbum — skipping the list render avoids a visible flash)
    if (!skipLoad) {
      if (tab === 'favorites')   _loadStarred();
      if (tab === 'artists')     _loadArtists();
      if (tab === 'albums')      _loadAlbums();
      if (tab === 'collections') _loadCollections();
      if (tab === 'playlists')   _loadPlaylists();
    }
  }

  /**
   * Navigate back to a parent list tab WITHOUT clearing the search input.
   * Used by all back-buttons inside drill-down views (album detail, artist detail).
   * After re-rendering the list, re-applies whatever is currently in the search bar.
   */
  let _libBackArtist = null; // artista desde el que se abrió el álbum actual (v3.5.738)
  function _libGoBack(tab) {
    _libBackArtist      = null;
    _currentLibTab      = tab;
    _libInDetail        = false;
    _libDetailRestoreFn = null;  // user pressed Back — no restore needed

    // Restore search bar
    _setLibSearchBarVisible(true);

    document.querySelectorAll('#lib-sidebar .lib-tab').forEach(el => {
      el.classList.toggle('active', el.dataset.tab === tab);
    });

    // Update placeholder but leave the search input text intact
    UI.setLibSearchPlaceholder(LIB_TAB_PLACEHOLDERS[tab] || 'Buscar…');

    // Reload data — each loader re-applies the current search filter after render
    if (tab === 'artists') {
      const savedScroll = _libScrollBeforeDetail;
      _loadArtists().then(() => _restoreLibScroll(savedScroll)).catch(() => {});
    }
    if (tab === 'albums') {
      const savedScroll = _libScrollBeforeDetail;
      _loadAlbums().then(() => _restoreLibScroll(savedScroll)).catch(() => {});
    }
    if (tab === 'collections') {
      const savedScroll = _libScrollBeforeDetail;
      _loadCollections().then(() => _restoreLibScroll(savedScroll)).catch(() => {});
    }
    if (tab === 'playlists') {
      _libPlLastDetailPl = null; // user explicitly pressed Back — don't restore on return
      _loadPlaylists();
    }
  }

  /** Filter visible items in #lib-detail-content by search text. */
  function _onLibSearch(query) {
    if (_libInDetail) return;
    // Re-render the active tab from offset 0 with the new query applied
    if (_currentLibTab === 'artists')  _renderArtistPage(true);
    if (_currentLibTab === 'albums')   _renderAlbumPage(true);
    // DOM-based filter for tabs that render all items at once
    if (_currentLibTab === 'favorites' || _currentLibTab === 'playlists' || _currentLibTab === 'collections') _domFilterLibItems();
  }

  /**
   * Show/hide rendered items in the active library pane based on the current
   * search input. Reads dataset.searchKey (pre-normalized with norm()) on each item.
   * Used for Favorites and Playlists tabs where all items are rendered upfront.
   */
  function _domFilterLibItems() {
    const q = norm((document.getElementById('lib-search-input')?.value || '').trim());
    // Playlists use #lib-pl-list-pane; Favorites use #lib-detail-content
    const pane = document.getElementById('lib-pl-list-pane')
              || document.getElementById('lib-detail-content');
    if (!pane) return;
    pane.querySelectorAll('[data-search-key]').forEach(el => {
      el.style.display = (!q || el.dataset.searchKey.includes(q)) ? '' : 'none';
    });
  }

  /**
   * Hasta 4 portadas DISTINTAS para el mosaico 2×2 de una playlist.
   * - Mismo criterio que el resto de la app (_resolveCoverUrl).
   * - Nunca repite una URL, y prefiere canciones de álbumes distintos: si las
   *   canciones 1 y 2 son del mismo disco (misma portada, aunque cada archivo
   *   tenga su propio blob), el mosaico mostraba el mismo arte en dos celdas.
   *   Las portadas "sobrantes" (mismo álbum) solo rellenan si no hay más variedad.
   * Cota (fix M9): solo las primeras 24 canciones.
   * @param {string[]} songIds
   * @returns {Promise<string[]>}
   */
  async function _playlistMosaicCovers(songIds) {
    const picked = [], spare = [];
    const seenUrl = new Set(), seenAlbum = new Set();
    const _n = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
    for (const sid of (songIds || []).slice(0, 24)) {
      if (picked.length >= 4) break;
      const m = await DB.getMeta(sid).catch(() => null);
      const url = await _resolveCoverUrl(sid, m?.thumbnailUrl);
      if (!url || seenUrl.has(url)) continue;
      seenUrl.add(url);
      const albumKey = m?.album ? _n(m.album) + '|' + _n(m.albumArtist || m.artist) : '';
      if (albumKey && seenAlbum.has(albumKey)) { spare.push(url); continue; }
      if (albumKey) seenAlbum.add(albumKey);
      picked.push(url);
    }
    for (const url of spare) { if (picked.length >= 4) break; picked.push(url); }
    return picked;
  }

  async function _loadPlaylists() {
    try {
      const playlists = await DB.getPlaylists();
      // v3.5.513: orden alfabético SIEMPRE (insensible a mayúsculas y tildes)
      playlists.sort((a, b) =>
        (a.name || '').localeCompare(b.name || '', 'es', { sensitivity: 'base', numeric: true }));

      // If a playlist detail is already open, avoid overwriting the detail pane.
      if (_libInDetail && _currentLibTab === 'playlists') {
        // Keep existing coverUrls from DB (don't force [] — YT playlists have their
        // thumbnail stored, and _prefetchPlaylistCovers will fill user playlists up to 4).
        const minimal = playlists.map(pl => ({ ...pl, songCount: (pl.songIds || []).length, coverUrls: [...new Set(pl.coverUrls || [])] }));
        _setLibTabCount('playlists', minimal.length);
        // If the two-col structure doesn't exist yet (e.g. arriving from a home card click),
        // render it NOW with minimal data so onPlaylistClick finds #lib-pl-detail-pane and
        // opens in desktop two-column mode instead of falling back to single-column.
        if (!document.getElementById('lib-pl-two-col')) {
          UI.renderPlaylists(minimal);
        }
        _prefetchPlaylistCovers(minimal).catch(() => {});
        return;
      }

      const enriched = await Promise.all(playlists.map(async pl => {
        const songIds = pl.songIds || [];
        const coverUrls = await _playlistMosaicCovers(songIds);
        return { ...pl, songCount: songIds.length, coverUrls };
      }));
      UI.renderPlaylists(enriched);
      _setLibTabCount('playlists', enriched.length);
      _domFilterLibItems();
      // Restore left-pane scroll (persisted across tab switches)
      if (_libPlListScroll) {
        requestAnimationFrame(() => {
          const lp = document.getElementById('lib-pl-list-pane');
          if (lp) lp.scrollTop = _libPlListScroll;
        });
      }
      // Background: resolve covers for playlists that still have none
      // (happens when songs were never played — no coverBlob in DB yet)
      _prefetchPlaylistCovers(enriched).catch(() => {});
      // Restore last playlist detail if the user returned from another tab
      // (not set on first visit, cleared when user explicitly presses Back)
      if (_libPlLastDetailPl) {
        onPlaylistClick(_libPlLastDetailPl).catch(() => {});
      }
    } catch (err) {
      console.error('[App] Load playlists error:', err);
    }
  }

  /**
   * Background cover fetch for the playlist sidebar.
   * For each playlist without a cover:
   *   Pass 1 — check DB for a persisted coverBlob (instant, no network)
   *   Pass 2 — download the first 1MB of a song (range request) and parse ID3
   * Updates the sidebar thumbnail in-place when a cover is found.
   * @param {Object[]} playlists — enriched playlists from _loadPlaylists
   */
  async function _prefetchPlaylistCovers(playlists) {
    if (typeof Meta === 'undefined') return;

    // ── Phase 1: parallel quick resolution — no network ──────────────────────
    // All playlists are resolved simultaneously (Promise.all) so covers for every
    // playlist appear in ~30 ms instead of sequentially (~300 ms for 10 playlists).
    // Only sources available instantly in DB: coverBlob and stable external URLs.
    // Stable URLs found here are also persisted to DB so the guard-path `minimal`
    // on the NEXT cold start already has them and renders covers without any scan.
    await Promise.all(playlists.map(async pl => {
      const shown = [...new Set(pl.coverUrls || [])];
      if (shown.length >= 4) return;
      // Misma resolución que el render inicial (sin red) → no puede devolver
      // otra URL para la misma canción ni repetir portadas ya mostradas.
      const urls = await _playlistMosaicCovers(pl.songIds || []).catch(() => []);
      if (urls.length <= shown.length) return;
      UI.setPlaylistSidebarCovers(pl.id, urls);
      // Persist stable URLs → guard-path minimal renders them on next cold start
      const stableUrls = urls.filter(u => _isStableCoverUrl(u));
      if (stableUrls.length > 0) {
        DB.updatePlaylist(pl.id, { coverUrls: stableUrls.slice(0, 4) }).catch(() => {});
      }
    }));

    // ── Phase 2: sequential soft-scan for playlists still missing covers ──────
    // Network I/O — sequential to avoid competing with audio playback bandwidth.
    for (const pl of playlists) {
      const item = document.querySelector(`.lib-pl-item[data-pl-id="${CSS.escape(pl.id)}"]`);
      let currentCovers = [];
      try { currentCovers = JSON.parse(item?.dataset.coverUrls || '[]'); } catch (_) {}
      if (currentCovers.length >= 4) continue;

      const songIds = (pl.songIds || []).slice(0, 12);

      for (const sid of songIds) {
        if (!item) break; // playlist removed from DOM — user navigated away
        try { currentCovers = JSON.parse(item.dataset.coverUrls || '[]'); } catch (_) {}
        if (currentCovers.length >= 4) break;

        try {
          const dbMeta = await DB.getMeta(sid).catch(() => null);
          // Skip songs already handled by Phase 1 or soft-scanned before (no cover found)
          if (dbMeta?.coverBlob || _isStableCoverUrl(dbMeta?.thumbnailUrl)) continue;
          if (dbMeta?.softScannedAt) continue;

          // Pass 2: try cached audio blob first, then Drive range request
          let blob = await DB.getCachedBlob(sid).catch(() => null);
          if (!blob && Auth.isAuthenticated()) {
            blob = await Drive.downloadFileHead(sid, 1024 * 1024).catch(() => null);
          }
          if (!blob) continue;

          const meta = await Meta.parse(sid, blob);
          if (!meta) continue;
          // Write full enrichment — benefits all home surfaces
          const sm = await DB.getMeta(sid).catch(() => null);
          if (!((sm?.manualAt || 0) > 0)) {
            const patch = { softScannedAt: Date.now() };
            if (meta.title  && !sm?.displayName) patch.displayName = meta.title;
            if (meta.artist && !sm?.artist)      { patch.artist = meta.artist; patch.artistInferred = false; }
            if (meta.album  && !sm?.album)       patch.album  = meta.album;
            if (meta.year   && !sm?.year)        patch.year   = meta.year;
            if (meta.coverBlob && !sm?.coverBlob) {
              patch.coverBlob    = meta.coverBlob;
              patch.thumbnailUrl = 'id3';
            }
            DB.setMeta(sid, { id: sid, ...patch }).catch(() => {});
          }
          if (meta.coverUrl) {
            UI.updatePlaylistSidebarCover(pl.id, meta.coverUrl);
          }
        } catch (_) { /* non-fatal */ }
      }
    }
  }

  /**
   * Background cover resolver for the queue panel.
   * Pass 1 (fast, no network): Meta cache → DB coverBlob → external URL → Drive thumb.
   * Pass 2 (network, limited): ID3 head-download via _driveThumbFallback for songs
   *   still without art after Pass 1 (e.g. new radio-added songs never played before).
   *   Limited to 10 items so we don't hammer Drive on long queues.
   * @param {DriveItem[]} queue
   */
  async function _prefetchQueueCovers(queue) {
    if (typeof Meta === 'undefined') return;

    const needsNetwork = [];

    for (const item of queue) {
      try {
        // 1. In-memory Meta cache — songs played this session (instant)
        const inMem = Meta.getCached(item.id);
        if (inMem?.coverUrl) { _updateQueueItemCover(item.id, inMem.coverUrl); continue; }

        // 2. DB: embedded art saved as binary blob (highest fidelity)
        const dbMeta = await DB.getMeta(item.id).catch(() => null);
        if (dbMeta?.coverBlob) {
          const url = Meta.injectCover(item.id, dbMeta.coverBlob);
          if (url) { _updateQueueItemCover(item.id, url); continue; }
        }

        // 3. DB: external cover URL persisted from AudD / Last.fm
        if (dbMeta) {
          const extUrl = dbMeta.coverUrl || dbMeta.thumbnailUrl;
          const isExternal = extUrl
            && !extUrl.startsWith('blob:')
            && !extUrl.includes('googleusercontent.com')
            && !extUrl.includes('googleapis.com');
          if (isExternal) { _updateQueueItemCover(item.id, extUrl); continue; }
        }

        // 4. Drive thumbnailLink on the item itself (rare for audio, common for video)
        const driveThumb = item.thumbnailUrl || item.thumbnailLink;
        if (driveThumb && !driveThumb.startsWith('blob:')) {
          _updateQueueItemCover(item.id, driveThumb);
          continue;
        }

        // 5. Folder cover — already cached in memory if the user browsed this folder.
        //    Free lookup: _folderCoverCache is a Map; _getFolderCover returns instantly
        //    for folders already visited this session.
        const folderId = item.parents?.[0];
        if (folderId) {
          const folderCover = await _getFolderCover(folderId);
          if (folderCover) { _updateQueueItemCover(item.id, folderCover); continue; }
        }

        // Still no cover — mark for network resolution
        needsNetwork.push(item);
      } catch (_) { /* non-fatal */ }
    }

    // Pass 2: ID3 head-download for songs still without cover (new radio songs, etc.)
    if (needsNetwork.length > 0) {
      await _driveThumbFallback(
        needsNetwork.slice(0, 10),
        id => {
          const el = document.querySelector(`.queue-item[data-id="${CSS.escape(id)}"] .queue-item-thumb`);
          return !!(el && el.querySelector('img'));
        },
        _updateQueueItemCover
      ).catch(() => {});
    }
  }

  /** Patch the cover thumbnail of all visible queue rows for a given song id. */
  function _updateQueueItemCover(id, url) {
    document.querySelectorAll(`.queue-item[data-id="${CSS.escape(id)}"]`).forEach(el => {
      const thumb = el.querySelector('.queue-item-thumb');
      if (!thumb) return;
      const img = thumb.querySelector('img');
      if (img) { img.src = url; }
      else { thumb.innerHTML = `<img src="${url}" alt="">`; }
    });
  }

  /**
   * Patch title / artist text in all currently visible elements that reference
   * this song — queue panel, home recents cards, top-played list, history list,
   * and browse rows.  Called from _applyMeta after _onBlobReady enriches metadata.
   *
   * Elements are created on the fly when they were omitted because the value was
   * empty at render time (e.g. artist row in queue, .home-card-sub).
   *
   * @param {string} id — Drive file id
   * @param {{title:string|null, artist:string|null, album:string|null, year:string|null}} fields
   */
  function _patchMetaText(id, { title, artist, album, year }) {
    const eid = CSS.escape(id);

    if (title) {
      // Browse / search rows — song title
      document.querySelectorAll(`.song-row[data-id="${eid}"] .song-row-title`).forEach(el => {
        el.textContent = title;
      });
      // Queue items
      document.querySelectorAll(`.queue-item[data-id="${eid}"] .queue-item-title`).forEach(el => {
        el.textContent = title;
      });
      // Home recents cards
      document.querySelectorAll(`#screen-home .home-card[data-id="${eid}"] .home-card-name`).forEach(el => {
        el.textContent = title;
      });
      // Top-played & history list
      document.querySelectorAll(`.top-list-item[data-id="${eid}"] .top-list-title`).forEach(el => {
        el.textContent = title;
      });
    }

    // ── Browse / search row meta line (artist · album) ───────────
    // .song-row-meta-left is the second line in every song row showing
    // "artist · album". This covers both folder browse and search results.
    if (artist || album) {
      const metaText = [
        (artist || '').split(';')[0].trim(),
        (album  || '').trim(),
      ].filter(Boolean).join(' · ');
      document.querySelectorAll(`.song-row[data-id="${eid}"] .song-row-meta`).forEach(metaEl => {
        let leftEl = metaEl.querySelector('.song-row-meta-left');
        if (leftEl) {
          leftEl.textContent = metaText;
        } else if (metaText) {
          // Row had no child spans (built with empty meta) — inject proper structure,
          // preserving any existing .song-row-meta-dur (duration) span.
          const existingDur = metaEl.querySelector('.song-row-meta-dur');
          metaEl.textContent = '';
          const newLeft = document.createElement('span');
          newLeft.className = 'song-row-meta-left';
          newLeft.textContent = metaText;
          metaEl.appendChild(newLeft);
          if (existingDur) metaEl.appendChild(existingDur);
        }
      });
    }

    if (artist) {
      // ── Queue item artist ──────────────────────────────────────
      document.querySelectorAll(`.queue-item[data-id="${eid}"]`).forEach(el => {
        let artistEl = el.querySelector('.queue-item-artist');
        if (artistEl) {
          artistEl.textContent = artist;
        } else {
          // Row was built without an artist line — inject it now
          const info = el.querySelector('.queue-item-info');
          if (info) {
            artistEl = document.createElement('div');
            artistEl.className = 'queue-item-artist';
            artistEl.textContent = artist;
            info.appendChild(artistEl);
          }
        }
      });

      // ── Home recents card artist ───────────────────────────────
      document.querySelectorAll(`#screen-home .home-card[data-id="${eid}"]`).forEach(el => {
        let subEl = el.querySelector('.home-card-sub');
        if (subEl) {
          subEl.textContent = artist;
        } else {
          subEl = document.createElement('div');
          subEl.className = 'home-card-sub';
          subEl.textContent = artist;
          el.appendChild(subEl);
        }
      });

      // ── Top-played / library-detail artist line ─────────────────
      // Library album-detail rows use .top-list-artist; home/top-played use .top-list-meta.
      const metaLine = [artist, [album, year].filter(Boolean).join(' · ')].filter(Boolean).join(' — ');
      document.querySelectorAll(`.top-list-item[data-id="${eid}"]`).forEach(el => {
        // Library detail layout: update or inject .top-list-artist
        const artistEl = el.querySelector('.top-list-artist');
        if (artistEl) {
          // Collection detail rows render "Artist - Album" in this element.
          // When only the artist is in the patch (album param is null), preserve
          // whatever album text already follows the " - " separator so a partial
          // update from _onBlobReady / background scans doesn't strip the album.
          const existingText  = artistEl.textContent;
          const sepIdx        = existingText.indexOf(' - ');
          const existingAlbum = sepIdx !== -1 ? existingText.slice(sepIdx + 3) : '';
          const effectiveAlbum = album || existingAlbum;
          artistEl.textContent = [artist, effectiveAlbum].filter(Boolean).join(' - ');
          return;
        }
        // Home / top-played layout: update or inject .top-list-meta
        let metaEl = el.querySelector('.top-list-meta');
        if (metaEl) {
          metaEl.textContent = metaLine;
        } else {
          const info = el.querySelector('.top-list-info');
          if (info) {
            metaEl = document.createElement('div');
            metaEl.className = 'top-list-meta';
            metaEl.textContent = metaLine;
            info.appendChild(metaEl);
          }
        }
      });
    }
  }

  /**
   * Background cover loader for pinned song cards.
   * Folders are skipped (they show a static folder icon).
   * @param {Object[]} pinned — items from DB.getPinnedFolders()
   */
  async function _prefetchPinnedCovers(pinned, sharedMeta = null) {
    // fix I3: lee del metaMap compartido cuando existe (0 lecturas IDB extra)
    const _getM = async (id) => (sharedMeta && sharedMeta.has(id)) ? sharedMeta.get(id) : DB.getMeta(id);
    if (typeof Meta === 'undefined') return;
    const songs = pinned.filter(item => item.type !== 'folder' && !item.isFolder);
    if (!songs.length) return;

    const _pinnedHasCover = id => {
      const art = document.querySelector(`.pinned-card-art[data-id="${CSS.escape(id)}"]`);
      return !!(art && art.querySelector('.pinned-art-img'));
    };

    // Pass 0: DB persisted covers — manual cover always wins, then blob, then external URL
    await Promise.allSettled(songs.map(async item => {
      try {
        const dbMeta = await _getM(item.id);
        if (!dbMeta) return;
        // Manual cover wins over embedded ID3 art — user explicitly chose this URL.
        const hasManualUrl = (dbMeta.manualAt || 0) > 0
          && dbMeta.thumbnailUrl && dbMeta.thumbnailUrl !== 'id3'
          && !dbMeta.thumbnailUrl.startsWith('blob:');
        if (hasManualUrl) {
          _updatePinnedItemCover(item.id, dbMeta.thumbnailUrl, false);
          return;
        }
        if (dbMeta.coverBlob) {
          const url = Meta.injectCover(item.id, dbMeta.coverBlob);
          if (url) { _updatePinnedItemCover(item.id, url, true); return; }
        }
        // External URL (Last.fm / MusicBrainz / AudD) — valid across sessions
        const extUrl = dbMeta.coverUrl || dbMeta.thumbnailUrl;
        if (extUrl && !extUrl.startsWith('blob:') && extUrl !== 'id3') {
          _updatePinnedItemCover(item.id, extUrl);
        }
      } catch (_) { /* non-fatal */ }
    }));

    // Pass 1: in-memory Meta cache — SOLO blobs de sesión (fix M2, ver Home).
    await Promise.allSettled(songs.map(async item => {
      const inMem = Meta.getCached(item.id);
      if (!inMem?.coverUrl?.startsWith('blob:')) return;
      try {
        const dbMeta = await _getM(item.id).catch(() => null);
        const hasManualUrl = (dbMeta?.manualAt || 0) > 0 && _isStableCoverUrl(dbMeta?.thumbnailUrl);
        if (!hasManualUrl) _updatePinnedItemCover(item.id, inMem.coverUrl, true);
      } catch (_) {}
    }));

    // Pass 2: soft scan — all pinned songs not yet scanned on this device
    await _softScanItems(songs, sharedMeta);

    // Pass 3: Drive API fallback — songs still without cover after scan
    await _driveThumbFallback(songs, _pinnedHasCover, _updatePinnedItemCover);
  }

  /**
   * Background cover prefetch for Home playlist cards (the 2×2 mosaic grid).
   *
   * For each playlist on the home screen:
   *   Pass 0 — read covers already in DB / in-memory cache (free, no network)
   *   Pass 1 — for songs still without a cover and not yet scanned locally,
   *             delegate to _softScanItems (download 1 MB head → parse ID3)
   *   After each playlist: rebuild the mosaic in-place via UI.updatePlaylistHomeCardCovers
   *
   * Only 4 songs per playlist are examined (we need at most 4 tiles for the mosaic).
   * Playlists that already have 4 resolved covers from _loadHomeData are skipped.
   *
   * @param {Object[]} playlists — enrichedPlaylists array from _loadHomeData
   */
  async function _prefetchHomePlaylists(playlists) {
    if (!playlists.length || typeof Meta === 'undefined') return;

    // Fix M6: solo URLs ESTABLES (googleusercontent caduca → mosaico roto)
    const _isUsableExt = url => _isStableCoverUrl(url);

    // Resolve one cover for a single song id. Priority:
    //   1. In-memory Meta cache (blob: from current session — always valid)
    //   2. DB coverBlob → inject into Meta → blob: URL (valid this session)
    //   3. DB external URL (googleusercontent.com, Last.fm, etc.)
    // Returns null if nothing found.
    const _resolveOne = async (sid) => {
      // Canon (fix M6): manual > coverBlob > blob de sesión > ext estable
      const dbM = await DB.getMeta(sid).catch(() => null);
      const r = _resolveCoverPriority(sid, dbM);
      if (r) return r.url;
      const inMem = Meta.getCached(sid);
      if (inMem?.coverUrl?.startsWith('blob:')) return inMem.coverUrl;
      return null;
    };

    for (const pl of playlists) {
      try {
        const songIds = (pl.songIds || []).slice(0, 24);
        if (!songIds.length) continue;

        const covers = [];
        const seen   = new Set();
        const toScan = []; // songs with no cover at all — may need soft scan

        for (const sid of songIds) {
          if (covers.length >= 4 && toScan.length === 0) break;

          const url = await _resolveOne(sid);
          if (url && !seen.has(url)) {
            seen.add(url);
            if (covers.length < 4) covers.push(url);
            continue;
          }

          // No cover found — queue for soft scan if never scanned on this device
          if (covers.length < 4) {
            const dbM = await DB.getMeta(sid).catch(() => null);
            if (dbM && !dbM.softScannedAt && !dbM.rescannedAt && !dbM.manualAt) {
              toScan.push({ id: sid });
            }
          }
        }

        // Pass 1: soft-scan songs with no cover, then re-resolve
        if (toScan.length > 0) {
          await _softScanItems(toScan);
          for (const item of toScan) {
            if (covers.length >= 4) break;
            const url = await _resolveOne(item.id);
            if (url && !seen.has(url)) { seen.add(url); covers.push(url); }
          }
        }

        // Update mosaic only if we found something new
        const existing = pl.resolvedCovers || [];
        const changed  = covers.length > existing.length ||
                         covers.some((u, i) => u !== existing[i]);
        if (covers.length > 0 && changed && typeof UI !== 'undefined') {
          UI.updatePlaylistHomeCardCovers(pl.id, covers);
        }
      } catch (_) { /* non-fatal — next playlist */ }
    }
  }

  /** Patch the cover art of a pinned card for a given song id. */
  function _updatePinnedItemCover(id, url, isId3 = false, force = false) {
    const art = document.querySelector(`.pinned-card-art[data-id="${CSS.escape(id)}"]`);
    if (!art) return;
    const img = art.querySelector('.pinned-art-img');
    if (!isId3 && img) {
      if (img.dataset.coverSrc === 'id3' && !force) return; // ID3 protected
      if (img.dataset.coverSrc === 'id3' && force) delete img.dataset.coverSrc; // manual pisa (fix A4)
      img.src = url;
    } else if (isId3 && img?.dataset.coverSrc === 'id3') {
      img.src = url; // refresh session URL — same embedded cover, new blob: URL
    } else {
      const newImg = document.createElement('img');
      newImg.className = 'pinned-art-img';
      newImg.alt = '';
      newImg.src = url;
      if (isId3) newImg.dataset.coverSrc = 'id3';
      newImg.onerror = () => newImg.remove();
      if (img) { img.replaceWith(newImg); }
      else { art.insertBefore(newImg, art.firstChild); }
    }
    const icon = art.querySelector('.pinned-art-icon');
    if (icon) icon.style.display = 'none';
  }

  /** Swap the thumbnail of a playlist sidebar item to a resolved cover URL. */
  /**
   * Resolve a valid cover URL for a song id.
   * Skips stale blob: URLs, tries coverBlob, then itemCache thumbnailLink.
   * @param {string} id
   * @param {string|null} storedUrl - value from DB (may be stale blob:)
   * @returns {Promise<string|null>}
   */
  /**
   * Downloads an external cover URL and persists it as coverBlob in IndexedDB.
   * Called fire-and-forget so it never blocks the UI.
   * Skips if: already has a blob, URL is a blob/data URI, or no network.
   * @param {string} id   — track/file ID
   * @param {string} url  — external image URL (Last.fm, MusicBrainz, manual, etc.)
   * @param {boolean} [force=false] — overwrite existing coverBlob (use on manual edits)
   */
  async function _cacheExternalCover(id, url, force = false) {
    if (!url || url.startsWith('blob:') || url.startsWith('data:')) return;
    // 'id3' sentinel — extract the cover from the audio file's embedded ID3 tags.
    // Used when a rescan found an ID3 cover but no external URL; the sentinel is synced
    // so other devices know to extract from the embedded art rather than fetching nothing.
    if (url === 'id3') {
      if (typeof Meta === 'undefined') return;
      const m = await DB.getMeta(id).catch(() => null);
      if (!force && m?.coverBlob) return; // already cached locally
      try {
        let blob = await DB.getCachedBlob(id);
        if (!blob) blob = await Drive.downloadFileHead(id, 256 * 1024);
        if (!blob) return;
        const meta = await Meta.parse(id, blob);
        if (meta?.coverBlob) await DB.setMeta(id, { coverBlob: meta.coverBlob });
      } catch (_) {}
      return;
    }
    // Most external image CDNs do not send Access-Control-Allow-Origin headers,
    // so fetch() is CORS-blocked even though <img src> loads them fine.
    // Only attempt blob-caching for same-origin URLs or explicitly CORS-safe APIs.
    // Known CORS-blocked: lh3.googleusercontent.com (Drive), i.discogs.com,
    //   lastfm.freetls.fastly.net, staticflickr.com, and most image CDNs.
    try {
      const _u = new URL(url);
      if (_u.origin !== window.location.origin) return; // cross-origin → use as <img src>, don't fetch
    } catch (_) { return; } // malformed URL — skip
    try {
      if (!force) {
        const m = await DB.getMeta(id).catch(() => null);
        if (m?.coverBlob) return; // already cached locally
      }
      const res = await fetch(url, { signal: AbortSignal.timeout(15_000) });
      if (!res.ok) return;
      const blob = await res.blob();
      if (!blob || !blob.type.startsWith('image/') || blob.size < 500) return;
      await DB.setMeta(id, { coverBlob: blob });
    } catch (_) { /* network error / timeout — silent */ }
  }

  async function _resolveCoverUrl(id, storedUrl) {
    // Read DB meta once — reused for manualAt check, blob, and URL fallback.
    const dbMeta = await DB.getMeta(id).catch(() => null);

    // ── Manual cover lock ─────────────────────────────────────────────────────
    // If the user explicitly set a cover (manualAt > 0), that URL wins over
    // everything — including ID3 in-memory cache and persisted coverBlob.
    // This is what makes "Apply to all" actually stick.
    if ((dbMeta?.manualAt || 0) > 0) {
      const manualUrl = dbMeta?.thumbnailUrl;
      if (_isStableCoverUrl(manualUrl)) { // estable (fix M4)
        _cacheExternalCover(id, manualUrl).catch(() => {});
        return manualUrl;
      }
    }

    // Canon (fix M4): coverBlob (ID3) > caché de sesión SOLO si es blob vivo >
    // URL externa ESTABLE. Antes la caché de sesión iba primero (podía tener
    // una URL Last.fm/volátil) y el paso externo aceptaba googleusercontent
    // caducadas → placeholders al volver al día siguiente.
    // 1. Persisted coverBlob in DB (ID3 embedded — wins over external URLs)
    if (dbMeta?.coverBlob && typeof Meta !== 'undefined') {
      const url = Meta.injectCover(id, dbMeta.coverBlob);
      if (url) return url;
    }
    // 2. In-memory session blob (ID3 parseado en esta sesión, sin persistir aún)
    const inMem = (typeof Meta !== 'undefined') ? Meta.getCached(id) : null;
    if (inMem?.coverUrl?.startsWith('blob:')) return inMem.coverUrl;
    // 3. Stored web URL — solo estables
    const ext = [dbMeta?.thumbnailUrl, dbMeta?.coverUrl, storedUrl].find(u => _isStableCoverUrl(u)) || null;
    if (ext) {
      // Cache the image locally so it loads offline next time (fire-and-forget)
      _cacheExternalCover(id, ext).catch(() => {});
      return ext;
    }
    // 4. Drive thumbnail from item cache (rarely set for audio)
    const cached = _itemCache.get(id);
    const driveUrl = cached?.thumbnailLink || cached?.thumbnailUrl || null;
    if (driveUrl) _cacheExternalCover(id, driveUrl).catch(() => {});
    return driveUrl;
  }

  async function _loadStarred() {
    try {
      const starred = await DB.getStarred();
      const enriched = await Promise.all(starred.map(async song => {
        const url = await _resolveCoverUrl(song.id, song.thumbnailUrl);
        return url ? { ...song, thumbnailUrl: url } : song;
      }));
      UI.renderStarredSongs(enriched);
      UI.setActiveSongRow(Player.getCurrentTrack()?.id ?? null);
      _setLibTabCount('fav', enriched.length);
      _domFilterLibItems();
      _driveThumbFallback(
        enriched.filter(s => !s.thumbnailUrl),
        _songRowHasCover,
        _updateSongRowThumb
      ).catch(() => {});
    } catch (err) {
      console.error('[App] Load starred error:', err);
    }
  }

  /**
   * Full library refresh: BFS scan of all Drive from ROOT_FOLDER_ID, then
   * purges DB records for files that no longer exist in Drive.
   *
   * Differences from the old background scanner:
   *  - Always runs (no session guard)
   *  - Collects every live file ID across all folders
   *  - After BFS, deletes DB records not found in Drive (global orphan cleanup)
   *  - Shows live progress to the user via toasts
   *  - Triggered explicitly by the user from Settings
   */
  async function _fullLibraryRefresh() {
    const btn  = document.getElementById('btn-library-refresh');
    const icon = document.getElementById('library-refresh-icon');
    if (btn)  btn.disabled = true;
    if (icon) icon.style.animation = 'spin 1s linear infinite';

    try {
      UI.showToast('Escaneando Drive…');

      const liveIds     = new Set();
      const queue       = [{ id: _rootFolderId, name: _rootFolderName, parentName: '' }];
      const visited     = new Set();
      let   foldersScanned = 0;

      while (queue.length > 0) {
        const { id, name: folderName, parentName } = queue.shift();
        if (visited.has(id)) continue;
        visited.add(id);
        foldersScanned++;

        let page;
        try {
          page = await Drive.listFolderScan(id);
        } catch (err) {
          if (err instanceof Drive.AuthError || err?.name === 'AuthError') break;
          console.warn('[LibRefresh] Error scanning folder:', folderName, err);
          continue;
        }

        // Enqueue subfolders
        for (const f of page.folders) {
          queue.push({ id: f.id, name: f.name, parentName: folderName });
        }

        // Track all live audio file IDs
        for (const f of page.audioFiles) liveIds.add(f.id);

        // Patch missing metadata (same logic as background scan)
        if (page.audioFiles.length >= 2) {
          await _inferAlbumMeta(folderName, parentName, page.audioFiles, page.imageFiles);
        }

        // Progress feedback every 10 folders
        if (foldersScanned % 10 === 0) {
          UI.showToast(`Escaneando… ${foldersScanned} carpetas, ${liveIds.size} archivos`);
        }

        // Yield to avoid blocking playback / UI
        await new Promise(r => setTimeout(r, 60));
      }

      // ── Purge global orphans ─────────────────────────────────
      const pruned = await DB.purgeAllOrphans([...liveIds]).catch(() => 0);
      if (pruned > 0) console.log(`[LibRefresh] Purged ${pruned} orphan record(s) from DB`);

      // Push updated metadata to sync channel
      if (typeof Sync !== 'undefined') Sync.push('metadata');

      // Refresh current library view
      if (!_libInDetail) {
        if (_currentLibTab === 'albums')  _loadAlbums();
        if (_currentLibTab === 'artists') _loadArtists();
      }

      const msg = pruned > 0
        ? `Biblioteca actualizada — ${liveIds.size} archivos, ${pruned} eliminados`
        : `Biblioteca actualizada — ${liveIds.size} archivos`;
      UI.showToast(msg);

    } catch (err) {
      console.error('[LibRefresh] Error:', err);
      UI.showToast(UI.t('toast_lib_error'), 'error');
    } finally {
      if (btn)  btn.disabled = false;
      if (icon) icon.style.animation = '';
    }
  }

  /**
   * Scan a specific folder subtree (BFS from the given root).
   * Like _fullLibraryRefresh but scoped — no global orphan purge.
   * Triggered from Settings via the folder picker.
   */
  async function _scanSpecificFolder(folderId, folderLabel) {
    const btn  = document.getElementById('btn-settings-folder-scan');
    const icon = btn?.querySelector('svg');
    if (btn)  btn.disabled = true;
    if (icon) icon.style.animation = 'spin 1s linear infinite';

    try {
      UI.showToast(`Escaneando ${folderLabel}…`);

      const queue   = [{ id: folderId, name: folderLabel, parentName: '' }];
      const visited = new Set();
      let   foldersScanned = 0;

      while (queue.length > 0) {
        const { id, name: folderName, parentName } = queue.shift();
        if (visited.has(id)) continue;
        visited.add(id);
        foldersScanned++;

        let page;
        try {
          page = await Drive.listFolderScan(id);
        } catch (err) {
          if (err instanceof Drive.AuthError || err?.name === 'AuthError') break;
          console.warn('[FolderScan] Error:', folderName, err);
          continue;
        }

        for (const f of page.folders) {
          queue.push({ id: f.id, name: f.name, parentName: folderName });
        }

        if (page.audioFiles.length >= 2) {
          await _inferAlbumMeta(folderName, parentName, page.audioFiles, page.imageFiles);
        }

        if (foldersScanned % 10 === 0) {
          UI.showToast(`Escaneando ${folderLabel}… ${foldersScanned} carpetas`);
        }

        await new Promise(r => setTimeout(r, 60));
      }

      if (typeof Sync !== 'undefined') Sync.push('metadata');

      if (!_libInDetail) {
        if (_currentLibTab === 'albums')  _loadAlbums();
        if (_currentLibTab === 'artists') _loadArtists();
      }

      UI.showToast(`✓ ${folderLabel} — ${foldersScanned} carpetas escaneadas`);
    } catch (err) {
      console.error('[FolderScan] Error:', err);
      UI.showToast(UI.t('ds_err_scan_folder'), 'error');
    } finally {
      if (btn)  btn.disabled = false;
      if (icon) icon.style.animation = '';
    }
  }

  /* ── Deep Scan tool  (v1.6.24) ─────────────────────────────
     BFS scan with:
       • Selectable root folder
       • Drive appDataFolder scan-history (which folders were scanned)
       • Rescan confirmation if previously-scanned folders found
       • LED activity indicator + discrete counters row
       • Log strip (3 visible lines, rotating)
       • Sin datos / Completas list toggle + Mostrar for completed
       • Artistas tab: 3-col grid, per-artist photo URL editor
  ─────────────────────────────────────────────────────────── */

  let _dsRunning          = false;
  let _dsPaused           = false;
  let _dsPausedForToken   = false;  // true when auto-paused due to expired token
  let _dsStopFlag         = false;
  let _dsStopping         = false;  // true between "Stop clicked" and scan actually ending
  let _dsSession       = null;
  let _dsListMode      = 'attn';     // 'attn' | 'done' | 'skipped' | 'all'
  let _dsArtistsLoaded = false;
  let _dsOnlyNoPhoto   = false;

  // ── Scan history stored in Drive appDataFolder ─────────────
  // Shape: { folders: { folderId: { name, scannedAt } } }
  const DS_HISTORY_FILE = 'savart-scan-history.json';
  let _dsScanHistory   = null;   // cached in memory once loaded
  let _dsHistoryFileId = null;   // Drive file ID once created/found

  /* ── Drive appDataFolder helpers ──────────────────────────── */

  async function _dsApiFetch(url, opts = {}) {
    const token = Auth.getValidToken();
    if (!token) throw new Error('No auth token');
    const res = await fetch(url, {
      ...opts,
      headers: { 'Authorization': `Bearer ${token}`, ...(opts.headers || {}) },
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Drive ${res.status}: ${body.slice(0, 120)}`);
    }
    return res;
  }

  async function _dsLoadHistory() {
    if (_dsScanHistory !== null) return _dsScanHistory;
    try {
      // Search for existing file
      const q = encodeURIComponent(`name='${DS_HISTORY_FILE}' and trashed=false`);
      const res = await _dsApiFetch(
        `${CONFIG.API_BASE}/files?spaces=appDataFolder&q=${q}&fields=files(id,name)&pageSize=1`
      );
      const data = await res.json();
      if (data.files && data.files.length > 0) {
        _dsHistoryFileId = data.files[0].id;
        const mediaRes = await _dsApiFetch(
          `${CONFIG.API_BASE}/files/${_dsHistoryFileId}?alt=media`
        );
        _dsScanHistory = await mediaRes.json();
      } else {
        _dsScanHistory = { folders: {} };
      }
    } catch (err) {
      console.warn('[DS] Could not load scan history:', err);
      _dsScanHistory = { folders: {} };
    }
    return _dsScanHistory;
  }

  async function _dsSaveHistory() {
    if (!_dsScanHistory) return;
    try {
      const body = JSON.stringify(_dsScanHistory);
      if (_dsHistoryFileId) {
        // PATCH existing file
        await _dsApiFetch(
          `https://www.googleapis.com/upload/drive/v3/files/${_dsHistoryFileId}?uploadType=media`,
          { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body }
        );
      } else {
        // POST new file in appDataFolder
        const meta  = JSON.stringify({ name: DS_HISTORY_FILE, parents: ['appDataFolder'] });
        const blob  = new Blob([
          '--boundary\r\nContent-Type: application/json\r\n\r\n', meta,
          '\r\n--boundary\r\nContent-Type: application/json\r\n\r\n', body,
          '\r\n--boundary--',
        ]);
        const res = await _dsApiFetch(
          `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart`,
          { method: 'POST', headers: { 'Content-Type': 'multipart/related; boundary=boundary' }, body: blob }
        );
        const created = await res.json();
        _dsHistoryFileId = created.id;
      }
    } catch (err) {
      console.warn('[DS] Could not save scan history:', err);
    }
  }

  /* Mark a set of folder IDs as scanned in history. */
  async function _dsRecordScanned(folderIdSet, nameMap) {
    const hist = await _dsLoadHistory();
    const now  = new Date().toISOString();
    const ts   = Date.now();
    for (const id of folderIdSet) {
      hist.folders[id] = { name: nameMap[id] || '', scannedAt: now };
      // Also persist in IDB metadata so the rescan dot lights up in browse/library views
      DB.setMeta(id, { rescannedAt: ts }).catch(() => {});
    }
    await _dsSaveHistory();
  }

  /* Return Set of previously-scanned folder IDs. */
  async function _dsGetScannedIds() {
    const hist = await _dsLoadHistory();
    return new Set(Object.keys(hist.folders || {}));
  }

  /* ── Session management ─────────────────────────────────── */

  async function _openDeepScan() {
    UI.showView('deep-scan');
    await _dsLoadSession();
    _dsRenderAll();
    // Auto-open artists tab if hash says so
    if (location.hash === '#deep-scan-artists') {
      _dsSwitchTab('artists');
      location.hash = '';
    }
  }

  async function _dsLoadSession() {
    const saved = await DB.getState('deepScanSession').catch(() => null);
    if (saved && typeof saved === 'object') {
      _dsSession = saved;
      // Back-compat: ensure new fields exist
      if (!_dsSession.selectedFolderId)   _dsSession.selectedFolderId   = CONFIG.ROOT_FOLDER_ID;
      if (!_dsSession.selectedFolderName) _dsSession.selectedFolderName = CONFIG.ROOT_FOLDER_NAME;
      if (!_dsSession.completedList)      _dsSession.completedList      = {};
      if (!_dsSession.skippedList)        _dsSession.skippedList        = {};
      if (!_dsSession.rescanMode)         _dsSession.rescanMode         = 'skip';
      if (!_dsSession.pendingQueue)       _dsSession.pendingQueue       = [];
    } else {
      _dsSession = {
        status:             'idle',
        startedAt:          null,
        selectedFolderId:   CONFIG.ROOT_FOLDER_ID,
        selectedFolderName: CONFIG.ROOT_FOLDER_NAME,
        rescanMode:         'skip',
        scannedFolders:     0,
        totalFolders:       0,
        visited:            [],
        pendingQueue:       [],   // saved BFS queue — restored on resume
        folders:            {},   // needs-attention entries
        completedList:      {},   // folderId → {id,name,path,count}
        skippedList:        {},   // folderId → {id,name,path,count} — skipped (>40 files)
        log:                [],
      };
    }
  }

  async function _dsSaveSession() {
    await DB.setState('deepScanSession', _dsSession).catch(() => {});
    const el = document.getElementById('ds-autosave');
    if (el) {
      const t = new Date();
      el.textContent = `${String(t.getHours()).padStart(2,'0')}:${String(t.getMinutes()).padStart(2,'0')}`;
    }
  }

  /** Splits a full path string into { basename, pathPrefix } */
  function _dsSplitFolderPath(fullPath) {
    const parts = (fullPath || '').split(' › ');
    return {
      basename:   parts[parts.length - 1] || '',
      pathPrefix: parts.slice(0, -1).join(' › ')
    };
  }

  /** Updates the folder-bar name, path, and button label from session state. */
  function _dsUpdateFolderBar() {
    const full    = _dsSession.selectedFolderName || CONFIG.ROOT_FOLDER_NAME;
    const { basename, pathPrefix } = _dsSplitFolderPath(full);
    const nameEl  = document.getElementById('ds-folder-name');
    const pathEl  = document.getElementById('ds-folder-path');
    const btnLbl  = document.getElementById('ds-folder-btn-label');
    if (nameEl) nameEl.textContent = basename;
    if (pathEl) pathEl.textContent = pathPrefix;
    if (btnLbl) {
      const hasCustomFolder = _dsSession.selectedFolderId &&
                              _dsSession.selectedFolderId !== CONFIG.ROOT_FOLDER_ID;
      btnLbl.setAttribute('data-i18n', hasCustomFolder ? 'ds_change_folder_btn' : 'ds_open_folder_btn');
      btnLbl.textContent = hasCustomFolder ? UI.t('ds_change_folder_btn') : UI.t('ds_open_folder_btn');
    }
  }

  /** @deprecated kept for compat — use _dsUpdateFolderBar */
  function _dsFitFolderName() {}

  /* Full render from session state. */
  function _dsRenderAll() {
    _dsUpdateFolderBar();

    _dsUpdateControls();
    _dsUpdateProgress();
    _dsUpdateCounters();
    _dsRestoreLog();

    // Re-render list for current mode
    if (_dsListMode === 'attn') {
      _dsRenderAttentionList();
    } else {
      _dsRenderCompletedList();
    }
  }

  /* ── Log strip ──────────────────────────────────────────── */

  /* Line 1: pinned folder indicator — always visible, updated per folder.
     Lines 2-3: scrolling activity log (newest at bottom, max 2 entries). */

  /**
   * Updates the pinned (top) log line.
   * Format: "12/47  ·  Folder Name"
   * @param {string} folderName
   */
  function _dsSetPinnedFolder(folderName) {
    const strip = document.getElementById('ds-log');
    if (!strip) return;
    const ph = strip.querySelector('.ds-log-placeholder');
    if (ph) ph.remove();
    let pinned = strip.querySelector('.ds-log-pinned');
    if (!pinned) {
      pinned = document.createElement('div');
      pinned.className = 'ds-log-entry ds-log-pinned';
      strip.insertBefore(pinned, strip.firstChild);
    }
    const done  = _dsSession.scannedFolders || 0;
    const total = _dsSession.totalFolders   || 0;
    const ratio = total > 0 ? `${done + 1}/${total}` : `${done + 1}`;
    pinned.textContent = `${ratio}  ·  ${folderName}`;
  }

  /**
   * Updates (in-place) the second log line — the per-file progress line.
   * Format: "  1/12  ·  Track Name"
   * @param {string} msg
   */
  function _dsUpdateFileLine(msg) {
    const strip = document.getElementById('ds-log');
    if (!strip) return;
    let line = strip.querySelector('.ds-log-entry:not(.ds-log-pinned)');
    if (!line) {
      line = document.createElement('div');
      line.className = 'ds-log-entry';
      strip.appendChild(line);
    }
    line.textContent = msg;
  }

  /* Keep at most 1 scrolling line below the pinned folder line. */
  function _dsLogLine(msg, cls = '') {
    const strip = document.getElementById('ds-log');
    if (strip) {
      const ph = strip.querySelector('.ds-log-placeholder');
      if (ph) ph.remove();

      const div = document.createElement('div');
      div.className = 'ds-log-entry' + (cls ? ' ' + cls : '');
      div.textContent = msg;
      strip.appendChild(div);

      // Keep pinned line + at most 1 scrolling line
      const entries = [...strip.querySelectorAll('.ds-log-entry:not(.ds-log-pinned)')];
      while (entries.length > 1) {
        entries.shift().remove();
      }
    }
    if (!_dsSession.log) _dsSession.log = [];
    _dsSession.log.push(msg);
    if (_dsSession.log.length > 300) _dsSession.log = _dsSession.log.slice(-300);
  }

  function _dsRestoreLog() {
    const strip = document.getElementById('ds-log');
    if (!strip) return;
    strip.innerHTML = '';
    const allLines = _dsSession.log || [];
    if (allLines.length === 0) {
      strip.innerHTML = `<div class="ds-log-entry ds-log-placeholder">${UI.t('scan_log_empty')}</div>`;
      return;
    }
    // Restore pinned folder: find last 📁 line
    const lastFolder = [...allLines].reverse().find(l => l.startsWith('📁'));
    if (lastFolder) {
      const pinned = document.createElement('div');
      pinned.className = 'ds-log-entry ds-log-pinned';
      pinned.textContent = lastFolder;
      strip.appendChild(pinned);
    }
    // Restore last 2 non-folder scrolling lines
    const scrollLines = allLines.filter(l => !l.startsWith('📁')).slice(-2);
    for (const line of scrollLines) {
      const div = document.createElement('div');
      div.className = 'ds-log-entry';
      div.textContent = line;
      strip.appendChild(div);
    }
  }

  /* ── Controls + LED ─────────────────────────────────────── */

  function _dsUpdateLED() {
    const led = document.getElementById('ds-led');
    if (!led) return;
    led.classList.remove('ds-led--active', 'ds-led--paused');
    if (_dsRunning && !_dsPaused) led.classList.add('ds-led--active');
    else if (_dsPaused)           led.classList.add('ds-led--paused');
    // else: no class = red solid (idle/stopped)
  }

  function _dsUpdateControls() {
    const startBtn   = document.getElementById('btn-ds-start');
    const restartBtn = document.getElementById('btn-ds-restart');
    const pauseBtn   = document.getElementById('btn-ds-pause');
    const stopBtn    = document.getElementById('btn-ds-stop');
    const resetBtn   = document.getElementById('btn-ds-reset');
    const statusEl   = document.getElementById('ds-status-text');
    if (!startBtn || !_dsSession) return;

    const running  = _dsRunning && !_dsPaused;
    const paused   = _dsRunning &&  _dsPaused;
    const done     = !_dsRunning && _dsSession.status === 'done';
    const stopped  = !_dsRunning && _dsSession.status === 'stopped';
    const crashed  = !_dsRunning && _dsSession.status === 'running';
    // scan is "alive" in memory — controls show Pausar/Detener
    const scanning = running || paused;

    const iconPlay  = `<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>`;
    const iconPause = `<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>`;

    // ── Start button: visible only when NOT scanning ──────────
    startBtn.style.display = scanning ? 'none' : '';
    startBtn.disabled = false;
    // Label reflects what pressing it will do
    if (done)                    startBtn.innerHTML = iconPlay + ' ' + UI.t('scan_btn_start');
    else if (stopped || crashed) startBtn.innerHTML = iconPlay + ' ' + UI.t('scan_btn_start');
    else                         startBtn.innerHTML = iconPlay + ' ' + UI.t('scan_btn_start');

    // ── Pause button: visible only while scanning ─────────────
    // When paused it becomes "Continuar"; click handler toggles via _dsPaused state
    pauseBtn.style.display = scanning ? '' : 'none';
    pauseBtn.disabled = false;
    if (paused) { pauseBtn.innerHTML = iconPlay  + ' ' + UI.t('scan_btn_resume'); }
    else        { pauseBtn.innerHTML = iconPause + ' ' + UI.t('scan_btn_pause');  }

    // ── Stop button: visible only while scanning ──────────────
    const iconStop = `<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h12v12H6z"/></svg>`;
    stopBtn.style.display = scanning ? '' : 'none';
    if (_dsStopping) {
      stopBtn.innerHTML = iconStop + ' ' + UI.t('scan_btn_stopping');
      stopBtn.classList.add('ds-stopping');
      stopBtn.disabled = true;
    } else {
      stopBtn.innerHTML = iconStop + ' ' + UI.t('scan_btn_stop');
      stopBtn.classList.remove('ds-stopping');
      stopBtn.disabled = false;
    }

    // ── Restart button: always hidden (simplified flow) ───────
    if (restartBtn) restartBtn.style.display = 'none';

    // ── Reset button: visible only when not scanning ──────────
    if (resetBtn) {
      const iconReset = `<svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z"/></svg>`;
      resetBtn.style.display = scanning ? 'none' : '';
      if (!resetBtn.disabled) resetBtn.innerHTML = iconReset + ' ' + UI.t('ds_reset_btn');
    }

    if (statusEl) {
      const n   = _dsSession.scannedFolders;
      const lbl = n === 1 ? UI.t('lbl_folder_s') : UI.t('lbl_folders_s');
      if (done)        statusEl.textContent = `${UI.t('scan_status_done')} · ${n} ${lbl}`;
      else if (paused) statusEl.textContent = UI.t('scan_status_paused');
      else if (running)statusEl.textContent = `${UI.t('scan_status_scanning')} (${n})`;
      else if (stopped)statusEl.textContent = `${UI.t('scan_status_stopped')} · ${n} ${lbl}`;
      else if (crashed)statusEl.textContent = `${UI.t('scan_status_crashed')} · ${n} ${lbl}`;
      else if (n > 0)  statusEl.textContent = `${n} ${lbl}`;
      else             statusEl.textContent = UI.t('scan_status_ready');
    }

    _dsUpdateLED();
  }

  /* ── Counters ───────────────────────────────────────────── */

  function _dsUpdateCounters(queueLen = null, startMs = null) {
    if (!_dsSession) return;

    const attnCount    = Object.values(_dsSession.folders || {})
      .filter(f => f.status !== 'ignored' && !f.attended).length;
    const doneCount    = Object.keys(_dsSession.completedList || {}).length;
    const skippedCount = Object.keys(_dsSession.skippedList   || {}).length;
    const remaining  = queueLen !== null ? queueLen : (
      _dsSession.totalFolders > _dsSession.scannedFolders
        ? _dsSession.totalFolders - _dsSession.scannedFolders
        : null
    );

    _dsSetCounter('ds-cnt-scanned',   _dsSession.scannedFolders || 0);
    _dsSetCounter('ds-cnt-complete',  doneCount);
    _dsSetCounter('ds-cnt-attention', attnCount);
    _dsSetCounter('ds-cnt-remaining', remaining !== null ? remaining : '—');

    // ETA
    let eta = '—';
    if (startMs && _dsRunning && remaining > 0 && _dsSession.scannedFolders > 0) {
      const elapsed = Date.now() - startMs;
      const perFolder = elapsed / _dsSession.scannedFolders;
      const secsLeft  = Math.round((perFolder * remaining) / 1000);
      if (secsLeft < 60)       eta = `${secsLeft}s`;
      else if (secsLeft < 3600) eta = `${Math.ceil(secsLeft/60)}m`;
      else                     eta = `${Math.floor(secsLeft/3600)}h${Math.ceil((secsLeft%3600)/60)}m`;
    }
    _dsSetCounter('ds-cnt-eta', eta);

    // Badges in toggle bar
    const attnBadge    = document.getElementById('ds-attn-badge');
    const doneBadge    = document.getElementById('ds-done-badge');
    const skippedBadge = document.getElementById('ds-skipped-badge');
    if (attnBadge)    attnBadge.textContent    = attnCount;
    if (doneBadge)    doneBadge.textContent    = doneCount;
    if (skippedBadge) skippedBadge.textContent = skippedCount;
  }

  function _dsSetCounter(id, val) {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  }

  /* ── Progress bar ───────────────────────────────────────── */

  function _dsUpdateProgress() {
    const fill = document.getElementById('ds-prog-fill');
    if (!fill || !_dsSession) return;
    const total = _dsSession.totalFolders || 0;
    const done  = _dsSession.scannedFolders || 0;
    fill.style.width = total > 0 ? Math.min(100, (done / total) * 100) + '%' : '0%';
  }

  /* ── Folder picker ──────────────────────────────────────── */

  // State for the folder browser modal
  let _dsModalPath      = [];   // [{id, name}] breadcrumb
  let _dsModalSel       = null; // currently highlighted {id, name}
  let _dsFolderCallback = null; // optional override: called instead of _dsConfirmFolderSelect

  /**
   * Open the folder browser modal.
   * @param {function({id, name, fullPath}): void} [callback]
   *   If provided, called on confirm instead of the default EP handler.
   * @param {{ id: string, name: string }} [startFolder]
   *   Starting folder for the picker. Defaults to the current root folder.
   *   Pass { id: 'root', name: 'Drive' } to start at the Drive top level.
   */
  async function _dsOpenFolderBrowser(callback, startFolder) {
    const modal = document.getElementById('ds-folder-modal');
    if (!modal) return;
    _dsFolderCallback = (typeof callback === 'function') ? callback : null;
    modal.style.display = 'flex';
    const sf = startFolder || { id: _rootFolderId, name: _rootFolderName };
    _dsModalPath = [{ id: sf.id, name: sf.name }];
    _dsModalSel  = null;
    _dsUpdateModalSelectBtn();
    await _dsLoadModalFolder(sf.id);
  }

  function _dsCloseModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) modal.style.display = 'none';
  }

  function _dsUpdateModalSelectBtn() {
    // Always enabled — confirm falls back to deepest breadcrumb folder if nothing is highlighted
    const btn = document.getElementById('btn-ds-modal-select');
    if (btn) btn.disabled = false;
  }

  function _dsRenderModalBreadcrumb() {
    const bc = document.getElementById('ds-modal-breadcrumb');
    if (!bc) return;
    bc.innerHTML = _dsModalPath.map((crumb, i) => {
      if (i === _dsModalPath.length - 1) {
        return `<span style="color:var(--text-primary);font-weight:500">${_escHtml(crumb.name)}</span>`;
      }
      return `<span class="ds-modal-crumb" data-idx="${i}">${_escHtml(crumb.name)}</span><span class="ds-modal-crumb-sep"> › </span>`;
    }).join('');

    bc.querySelectorAll('.ds-modal-crumb').forEach(el => {
      el.addEventListener('click', async () => {
        const idx = parseInt(el.dataset.idx, 10);
        _dsModalPath = _dsModalPath.slice(0, idx + 1);
        _dsModalSel  = null;
        _dsUpdateModalSelectBtn();
        await _dsLoadModalFolder(_dsModalPath[_dsModalPath.length - 1].id);
      });
    });
  }

  async function _dsLoadModalFolder(folderId) {
    const listEl = document.getElementById('ds-modal-list');
    if (!listEl) return;
    listEl.innerHTML = `<div class="ds-attention-empty">${UI.t('loading')}</div>`;
    _dsRenderModalBreadcrumb();

    try {
      const page = await Drive.listFolderScan(folderId);
      listEl.innerHTML = '';

      if (page.folders.length === 0) {
        listEl.innerHTML = `<div class="ds-attention-empty">${UI.t('scan_no_subfolders')}</div>`;
        return;
      }

      for (const folder of page.folders) {
        const item = document.createElement('div');
        item.className = 'ds-modal-folder-item';
        if (_dsModalSel?.id === folder.id) item.classList.add('ds-modal-folder-selected');
        item.dataset.folderId   = folder.id;
        item.dataset.folderName = folder.name;
        item.innerHTML = `
          <svg class="ds-modal-folder-icon" width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>
          <span class="ds-modal-folder-name">${_escHtml(folder.name)}</span>
          <span class="ds-modal-item-count">…</span>
          <svg class="ds-modal-folder-arrow" width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M8.59 16.59L13.17 12 8.59 7.41 10 6l6 6-6 6z"/></svg>`;

        // Single click = select this folder
        item.addEventListener('click', () => {
          listEl.querySelectorAll('.ds-modal-folder-selected').forEach(el => el.classList.remove('ds-modal-folder-selected'));
          item.classList.add('ds-modal-folder-selected');
          _dsModalSel = { id: folder.id, name: folder.name };
          _dsUpdateModalSelectBtn();
        });

        // Double-click = navigate into
        item.addEventListener('dblclick', async () => {
          _dsModalPath.push({ id: folder.id, name: folder.name });
          _dsModalSel = null;
          _dsUpdateModalSelectBtn();
          await _dsLoadModalFolder(folder.id);
        });

        // Arrow button = navigate into
        item.querySelector('.ds-modal-folder-arrow').addEventListener('click', async (e) => {
          e.stopPropagation();
          _dsModalPath.push({ id: folder.id, name: folder.name });
          _dsModalSel = { id: folder.id, name: folder.name };
          _dsUpdateModalSelectBtn();
          await _dsLoadModalFolder(folder.id);
        });

        listEl.appendChild(item);
      }

      // Async: fetch item counts for each subfolder in batches of 4
      const _currentFolderId = folderId; // capture to bail out if user navigates away
      const folderItems = [...listEl.querySelectorAll('.ds-modal-folder-item')];
      const BATCH = 4;
      for (let i = 0; i < folderItems.length; i += BATCH) {
        if (_dsModalPath[_dsModalPath.length - 1]?.id !== _currentFolderId) break; // navigated away
        const batch = folderItems.slice(i, i + BATCH);
        await Promise.allSettled(batch.map(async (item) => {
          const id = item.dataset.folderId;
          const countEl = item.querySelector('.ds-modal-item-count');
          try {
            const sub = await Drive.listFolderScan(id);
            const nAudio   = sub.audioFiles.length;
            const nFolders = sub.folders.length;
            if (!countEl) return;
            if (nAudio > 0 && nFolders > 0) {
              countEl.textContent = `${nAudio} ${UI.t('lbl_songs')} · ${nFolders} sub`;
            } else if (nAudio > 0) {
              countEl.textContent = `${nAudio} ${UI.t('lbl_songs')}`;
            } else if (nFolders > 0) {
              countEl.textContent = `${nFolders} sub`;
            } else {
              countEl.textContent = '—';
            }
          } catch (_) {
            if (countEl) countEl.textContent = '';
          }
        }));
      }
    } catch (err) {
      listEl.innerHTML = `<div class="ds-attention-empty">Error: ${_escHtml(err?.message || err)}</div>`;
    }
  }

  /* Called when user clicks "Seleccionar esta carpeta" */
  async function _dsConfirmFolderSelect() {
    // Use explicitly highlighted folder; fall back to deepest folder in the breadcrumb
    const sel = _dsModalSel || _dsModalPath[_dsModalPath.length - 1];
    if (!sel) return;
    const { id, name } = sel;

    // Build full path — avoid duplicating the name when it's already the last breadcrumb entry
    const pathNames = _dsModalPath.map(c => c.name);
    const alreadyInPath = _dsModalPath[_dsModalPath.length - 1]?.id === id;
    if (!alreadyInPath) pathNames.push(name);
    const fullPath = pathNames.join(' › ');

    _dsCloseModal('ds-folder-modal');

    // If a custom callback was set (e.g. from Settings folder scan), use it and return
    if (_dsFolderCallback) {
      const cb = _dsFolderCallback;
      _dsFolderCallback = null;
      cb({ id, name, fullPath });
      return;
    }

    // Update session
    _dsSession.selectedFolderId   = id;
    _dsSession.selectedFolderName = fullPath;
    _dsUpdateFolderBar();

    // Folder changed — reset progress so "Iniciar" always starts fresh from new folder
    _dsSession.pendingQueue   = [];
    _dsSession.visited        = [];
    _dsSession.status         = 'idle';
    _dsSession.scannedFolders = 0;
    _dsSession.totalFolders   = 0;
    _dsSession.folders        = {};
    _dsSession.completedList  = {};
    _dsSession.skippedList    = {};
    _dsSession.log            = [];
    _dsUpdateControls();
    _dsUpdateProgress();
    _dsUpdateCounters(0);
    await _dsSaveSession();

    // Check if this folder (or its ancestors) was previously scanned
    await _dsCheckRescan(id, fullPath);
  }

  /* Check scan history and possibly show the rescan dialog. */
  async function _dsCheckRescan(folderId, folderLabel) {
    try {
      const scannedIds = await _dsGetScannedIds();
      // Count how many already-scanned IDs are in or equal to the selected folder
      // We check the selected folder itself and rely on session.visited for children
      const isScanned = scannedIds.has(folderId);
      // Count previously-scanned folders that are descendants (approximate)
      const prevCount = [...scannedIds].filter(id => id === folderId).length +
                        (isScanned ? 1 : 0);

      if (isScanned) {
        // Show rescan dialog
        const descEl = document.getElementById('ds-rescan-desc');
        if (descEl) {
          descEl.textContent = (UI.t('ds_rescan_folder_prompt') || '"{name}" was previously scanned. What do you want to do?')
            .replace('{name}', folderLabel);
        }
        // Reset radio to skip
        const radio = document.querySelector('input[name="ds-rescan-mode"][value="skip"]');
        if (radio) radio.checked = true;

        const dialog = document.getElementById('ds-rescan-dialog');
        if (dialog) dialog.style.display = 'flex';
      }
      // If not scanned: just ready to scan normally, no dialog needed
    } catch (err) {
      console.warn('[DS] rescan check failed:', err);
    }
  }

  /* ── Pre-scan folder count ─────────────────────────────── */

  /**
   * BFS through Drive from startFolderId, counting only folders that
   * contain audio files (1–40 files). Skips empty and >40 file folders.
   * Updates _dsSession.totalFolders and the status text while running.
   */
  async function _dsPrecountFolders(startFolderId) {
    const visited = new Set();
    const queue   = [startFolderId];
    let   count   = 0;
    const statusEl = document.getElementById('ds-status-text');

    while (queue.length > 0) {
      if (_dsStopFlag) break;
      const id = queue.shift();
      if (visited.has(id)) continue;
      visited.add(id);
      try {
        const page = await Drive.listFolderScan(id);
        for (const f of page.folders) {
          if (!visited.has(f.id)) queue.push(f.id);
        }
        // Only count leaf folders (have audio files but no subfolders)
        if (page.audioFiles.length > 0 && page.folders.length === 0) {
          count++;
          _dsSession.totalFolders = count;
          if (statusEl) statusEl.textContent = `Contando… (${count})`;
        }
      } catch (_) { /* skip errors during pre-count */ }
    }
    _dsSession.totalFolders = count;
    return count;
  }

  /* ── Start / Pause / Stop ──────────────────────────────── */

  async function _startDeepScan() {
    if (!_dsSession) await _dsLoadSession();

    // Resume from pause
    if (_dsRunning && _dsPaused) {
      _dsPaused = false;
      _dsUpdateControls();
      _dsLogLine('▶ Reanudando…', 'info');
      return;
    }
    if (_dsRunning && !_dsPaused) return;

    // Always start fresh from the configured folder — the only resume path is Pausar/Continuar
    _dsSession.startedAt      = new Date().toISOString();
    _dsSession.status         = 'running';
    _dsSession.scannedFolders = 0;
    _dsSession.totalFolders   = 0;
    _dsSession.visited        = [];
    _dsSession.pendingQueue   = [];
    _dsSession.folders        = {};
    _dsSession.completedList  = {};
    _dsSession.skippedList    = {};
    _dsSession.log            = [];
    _dsRestoreLog();
    _dsRenderAttentionList();
    _dsLogLine(`Iniciando escaneo en "${_dsSession.selectedFolderName || _dsSession.selectedFolderLabel || 'carpeta raíz'}"…`, 'info');

    _dsRunning  = true;
    _dsPaused   = false;
    _dsStopFlag = false;
    _dsUpdateControls();
    await _dsSaveSession();

    // Pre-count folders with audio before starting the pipeline
    const startId = _dsSession.selectedFolderId || CONFIG.ROOT_FOLDER_ID;
    _dsPrecountFolders(startId).then(() => {
      if (_dsRunning) _dsUpdateControls();
    });

    _runDeepScan().catch(err => {
      console.error('[DeepScan] Error:', err);
      _dsLogLine('⚠ Error: ' + (err?.message || err), 'warn');
      _dsRunning  = false;
      _dsStopping = false;
      _dsUpdateControls();
    });
  }

  function _pauseDeepScan() {
    if (!_dsRunning || _dsPaused) return;
    _dsPaused = true;
    _dsUpdateControls();
    _dsLogLine('⏸ Pausado.', 'info');
    _dsSaveSession().catch(() => {});
  }

  function _stopDeepScan() {
    if (!_dsRunning) return;
    _dsStopFlag = true;
    _dsPaused   = false;
    _dsStopping = true;
    _dsLogLine('⏹ Deteniendo…', 'info');
    _dsUpdateControls();
  }

  /* Full reset: clears all progress and starts from scratch. */
  async function _restartDeepScan() {
    if (_dsRunning) return;
    _dsSession.startedAt      = new Date().toISOString();
    _dsSession.status         = 'running';
    _dsSession.scannedFolders = 0;
    _dsSession.totalFolders   = 0;
    _dsSession.visited        = [];
    _dsSession.pendingQueue   = [];
    _dsSession.folders        = {};
    _dsSession.completedList  = {};
    _dsSession.skippedList    = {};
    _dsSession.log            = [];
    _dsRestoreLog();
    _dsRenderAttentionList();
    _dsUpdateControls();
    _dsUpdateProgress();
    _dsUpdateCounters(0);
    _dsLogLine('Iniciando nuevo escaneo desde cero…', 'info');
    await _dsSaveSession();
    _dsRunning = true;
    _runDeepScan().catch(err => {
      console.error('[DeepScan] Error:', err);
      _dsLogLine('⚠ Error: ' + (err?.message || err), 'warn');
      _dsRunning  = false;
      _dsStopping = false;
      _dsUpdateControls();
    });
  }

  /* ── BFS scan loop ─────────────────────────────────────── */

  async function _runDeepScan() {
    const visitedSet   = new Set(_dsSession.visited || []);
    const nameMap      = {};   // folderId → name (for history recording)
    const newlyScanned = new Set();

    // Determine which folder IDs to skip (history-based)
    let skipIds = new Set();
    if (_dsSession.rescanMode === 'skip') {
      skipIds = await _dsGetScannedIds().catch(() => new Set());
    }

    const startFolderId   = _dsSession.selectedFolderId   || CONFIG.ROOT_FOLDER_ID;
    const startFolderName = _dsSession.selectedFolderName || CONFIG.ROOT_FOLDER_NAME;

    // Restore pending queue from a previous stop, or start fresh from root
    const hasPending = Array.isArray(_dsSession.pendingQueue) && _dsSession.pendingQueue.length > 0;
    const queue = hasPending
      ? [..._dsSession.pendingQueue]
      : [{ id: startFolderId, name: startFolderName.split(' › ').pop(), path: startFolderName }];
    _dsSession.pendingQueue = [];  // consumed — clear so a fresh start doesn't re-use it

    let discovered = hasPending ? ((_dsSession.totalFolders || 0) + queue.length) : 1;
    const startMs  = Date.now();

    while (queue.length > 0) {
      // Pause spin — if paused due to token expiry, auto-resume when token is valid again
      while (_dsPaused && !_dsStopFlag) {
        await new Promise(r => setTimeout(r, 500));
        if (_dsPausedForToken && Auth.isAuthenticated()) {
          _dsPausedForToken = false;
          _dsPaused         = false;
          _dsLogLine('▶ Token renovado — continuando scan…', 'info');
          _dsUpdateControls();
        }
      }
      if (_dsStopFlag) break;

      // Proactive token check before Drive API call — pause if expired
      if (!Auth.isAuthenticated()) {
        if (!_dsPaused) {
          _dsPaused         = true;
          _dsPausedForToken = true;
          _dsLogLine('⚠ Sesión expirada — scan pausado. Renueva el token para continuar.', 'warn');
          _dsUpdateControls();
          UI.showToast('Sesión expirada — renueva para continuar el scan', 'warn');
        }
        continue; // loop back into the pause spin
      }

      const { id, name, path } = queue.shift();
      if (visitedSet.has(id)) continue;
      visitedSet.add(id);
      nameMap[id] = name;

      // Skip if already in history and mode is 'skip'
      if (skipIds.has(id)) {
        _dsSession.scannedFolders++;
        _dsLogLine(`↷ Omitida (ya escaneada): ${path}`);
        _dsSession.visited = [...visitedSet];
        _dsUpdateProgress();
        _dsUpdateCounters(queue.length, startMs);
        await new Promise(r => setTimeout(r, 10));
        continue;
      }

      // List contents
      let page;
      try {
        page = await Drive.listFolderScan(id);
      } catch (err) {
        if (err instanceof Drive.AuthError || err?.name === 'AuthError' || err?.status === 401) {
          // Token expired mid-call — put the folder back and pause until renewed
          queue.unshift({ id, name, path });
          visitedSet.delete(id);
          _dsPaused         = true;
          _dsPausedForToken = true;
          _dsLogLine('⚠ Sesión expirada — scan pausado. Renueva el token para continuar.', 'warn');
          _dsUpdateControls();
          UI.showToast('Sesión expirada — renueva para continuar el scan', 'warn');
          continue; // loop back into the pause spin
        }
        _dsLogLine(`⚠ Error en "${name}": ${err?.message || err}`, 'warn');
        continue;
      }

      // Enqueue subfolders
      for (const f of page.folders) {
        if (!visitedSet.has(f.id)) {
          const childPath = path + ' › ' + f.name;
          queue.push({ id: f.id, name: f.name, path: childPath });
          discovered++;
        }
      }

      _dsSession.totalFolders = Math.max(_dsSession.totalFolders || 0, discovered + queue.length);
      _dsUpdateProgress();
      _dsUpdateCounters(queue.length, startMs);

      // Folders with no audio: count & persist immediately (no pipeline to run)
      if (page.audioFiles.length === 0) {
        _dsSession.scannedFolders++;
        _dsSession.visited = [...visitedSet];
        newlyScanned.add(id);
        await new Promise(r => setTimeout(r, 20));
        continue;
      }

      // No file-count limit — all folders are processed regardless of size

      // ── Run full recognition pipeline — identical to manual Album Rescan ──
      // NOTE: scannedFolders / visited are only persisted AFTER the pipeline
      // completes so that stopping mid-folder doesn't count it as done.

      // 1. Purge orphans
      const liveIds = page.audioFiles.map(f => f.id);
      await DB.purgeOrphans(id, liveIds).catch(() => {});

      // 2. Virgin reset: wipe ALL metadata (enrichment + manual) — only stars/playCount survive.
      // Deep Scan is the comprehensive power tool — runs unconditionally, no warning needed.
      await Promise.all(page.audioFiles.map(async f => {
        await DB.resetToVirgin(f.id).catch(() => {});
        if (typeof Meta !== 'undefined') Meta.revoke(f.id);
      }));
      // Also clear folder-level rescannedAt / manualAt markers (stored on the folder's own
      // DB record, not on songs — so resetToVirgin above doesn't touch them).
      {
        const folderRec = await DB.getMeta(id).catch(() => null);
        if (folderRec && (folderRec.rescannedAt || folderRec.manualAt)) {
          delete folderRec.rescannedAt;
          delete folderRec.manualAt;
          await DB.bulkWriteMeta([folderRec]).catch(() => {});
        }
      }
      _folderCoverCache.delete(id);

      // 3. Pin folder progress line and run recognition pass per-file (sequential)
      //    so line 2 updates as each track is processed.
      _dsSetPinnedFolder(name);
      const totalFiles = page.audioFiles.length;
      for (let fi = 0; fi < totalFiles; fi++) {
        if (_dsStopFlag) break;
        while (_dsPaused && !_dsStopFlag) await new Promise(r => setTimeout(r, 200));
        if (_dsStopFlag) break;
        const file = page.audioFiles[fi];
        _dsUpdateFileLine(`  ${fi + 1}/${totalFiles}  ·  ${cleanTitle(file.name)}`);
        try {
          await _prefetchAndApplyFolderCovers(id, [file], true);
        } catch (err) {
          _dsLogLine(`⚠ Pipeline error en "${cleanTitle(file.name)}": ${err?.message || err}`, 'warn');
        }
      }

      // Stop check immediately after pipeline — if set, this folder doesn't count
      if (_dsStopFlag) break;

      // Pause spin (folder already ran — just wait before moving on)
      while (_dsPaused && !_dsStopFlag) await new Promise(r => setTimeout(r, 200));
      if (_dsStopFlag) break;

      // 5. Collect fresh metadata for all files
      const songMetas = await Promise.all(
        page.audioFiles.map(async f => ({ f, meta: await DB.getMeta(f.id).catch(() => null) }))
      );

      // 6. Auto-detect collection + consensus auto-save
      let isAutoCollection = false;
      {
        const _top = map => map.size > 0
          ? [...map.entries()].sort((a, b) => b[1] - a[1])[0][0]
          : null;

        const artistMap = new Map();
        const albumMap  = new Map();
        const yearMap   = new Map();
        let   consensusCoverUrl = null;

        for (const { meta } of songMetas) {
          if (!meta) continue;
          if (meta.artist) artistMap.set(meta.artist, (artistMap.get(meta.artist) || 0) + 1);
          if (meta.album)  albumMap.set(meta.album,   (albumMap.get(meta.album)   || 0) + 1);
          if (meta.year)   yearMap.set(meta.year,     (yearMap.get(meta.year)     || 0) + 1);
          if (!consensusCoverUrl && (meta.coverUrl || meta.thumbnailUrl)) {
            consensusCoverUrl = meta.coverUrl || meta.thumbnailUrl || null;
          }
        }

        // Auto-identify as collection if 3+ distinct artists found
        isAutoCollection = artistMap.size > 3;
        if (isAutoCollection && !_collectionFolderIdsCache?.has(id)) {
          // Respect a manually-pinned forceType — never let auto-detection overwrite it
          const existingCol = await DB.getCollection(id).catch(() => null);
          if (existingCol?.forceType === 'album') {
            // User explicitly pinned as album — override auto-detection
            isAutoCollection = false;
          } else if (!existingCol?.forceType) {
            // No manual override — auto-classify as collection
            await DB.saveCollection(id, { forceType: 'collection', name, path }).catch(() => {});
            _collectionFolderIdsCache?.add(id);
            if (typeof Sync !== 'undefined') Sync.push('collections');
            _dsLogLine(`  ↳ Colección detectada (${artistMap.size} artistas): ${name}`, 'info');
          }
          // forceType:'collection' already set by user — cache was already populated by _refreshCollectionCache
        }

        const cArtist = isAutoCollection ? null : _top(artistMap);
        const cAlbum  = isAutoCollection ? null : _top(albumMap);
        const cYear   = _top(yearMap);
        // Collections: each song keeps its own cover — don't propagate a single cover URL
        const cCover  = isAutoCollection ? null : consensusCoverUrl;

        if (cArtist || cAlbum || cYear || cCover) {
          await Promise.all(songMetas.map(async ({ f, meta }) => {
            if (!meta) return;
            const patch = {};
            if (cArtist && !meta.artist) patch.artist = cArtist;
            if (cAlbum  && !meta.album)  patch.album  = cAlbum;
            if (cYear   && !meta.year)   patch.year   = cYear;
            if (cCover  && !(meta.coverBlob || meta.coverUrl || meta.thumbnailUrl))
              patch.coverUrl = cCover;
            if (Object.keys(patch).length > 0) {
              patch.manualAt = Date.now();
              await DB.setMeta(f.id, patch).catch(() => {});
              Object.assign(meta, patch);
            }
          }));
        }
      }

      // 7. Determine cover threshold: flag folder only if ≥20% of files lack cover
      const missingCoverCount = songMetas.filter(({ meta }) =>
        !(meta?.coverBlob || meta?.coverUrl || meta?.thumbnailUrl || meta?.thumbnailLink)
      ).length;
      const folderMissingCover = missingCoverCount >= Math.ceil(page.audioFiles.length * 0.20);

      // 8. Build attention list
      const attnSongs = [];
      for (const { f, meta } of songMetas) {
        const missingArtist = !meta?.artist;
        const missingAlbum  = !meta?.album;
        const missingYear   = !meta?.year;
        const missingCover  = folderMissingCover && !(meta?.coverBlob || meta?.coverUrl || meta?.thumbnailLink);
        const displayTitle  = meta?.displayName || cleanTitle(f.name);
        if (missingArtist || missingAlbum || missingCover) {
          const missing = [
            missingArtist ? 'artista' : '',
            missingAlbum  ? 'álbum'   : '',
            missingCover  ? 'cover'   : '',
            missingYear   ? 'año'     : '',
          ].filter(Boolean).join(', ');
          _dsLogLine(`  ⚠ ${displayTitle}  (sin: ${missing})`);
          attnSongs.push({
            id: f.id, name: f.name, displayName: displayTitle,
            artist: meta?.artist || '', album: meta?.album || '',
            year: meta?.year || '', track: meta?.track || '',
            mimeType: f.mimeType || '',
            missingArtist, missingAlbum, missingYear, missingCover,
          });
        } else {
          _dsLogLine(`  ✓ ${displayTitle}`);
        }
      }

      const needsAttn = attnSongs.length > 0;
      const autoSaved = isAutoCollection && needsAttn;
      _dsLogLine(`${autoSaved ? '📁' : needsAttn ? '⚠' : '✓'} ${path}  (${page.audioFiles.length} arch.${autoSaved ? ' · colección guardada' : needsAttn ? ', ' + attnSongs.length + ' sin meta' : ''})`);

      // Collections auto-save: skip the attention list entirely.
      // Name is already in DB (saved above); user adjusts cover/name from the done list.
      if (isAutoCollection && needsAttn) {
        // Mark each song as manually resolved so pipeline/soft-scan won't reprocess them
        const now = Date.now();
        await Promise.all(songMetas.map(({ f, meta }) => {
          if (!meta) return;
          return DB.setMeta(f.id, { folderId: id, manualAt: now }).catch(() => {});
        }));
        // Remove from attention list in case a previous iteration added it
        delete _dsSession.folders[id];
      }

      if (isAutoCollection || !needsAttn) {
        _dsSession.completedList[id] = { id, name, path, count: page.audioFiles.length, mime: page.audioFiles[0]?.mimeType || '' };
        if (_dsListMode === 'done' || _dsListMode === 'all') {
          _dsAddOrUpdateFolderRow(id);
          _dsInjectCoverIntoRow(id, page.audioFiles).catch(() => {});
        }
      } else {
        const existing = _dsSession.folders[id];
        _dsSession.folders[id] = {
          id, name, path, songs: attnSongs,
          status:   existing?.status   || 'needs_attention',
          attended: existing?.attended || false,
        };
        if (_dsListMode === 'attn' || _dsListMode === 'all') {
          _dsAddOrUpdateFolderRow(id);
          _dsInjectCoverIntoRow(id, page.audioFiles).catch(() => {});
        }
      }

      // Folder fully processed — persist progress after every folder so that
      // an external interruption (app kill, phone sleep, browser close) can resume
      // from at most 1 folder back instead of up to 5.
      // We also save pendingQueue here (not only on explicit stop) so the BFS
      // position survives crashes — without it the BFS would restart from root
      // and have to re-traverse the entire tree just to skip visited folders.
      _dsSession.scannedFolders++;
      _dsSession.visited      = [...visitedSet];
      _dsSession.pendingQueue = [...queue];   // checkpoint: survive external interruption
      newlyScanned.add(id);
      _dsUpdateCounters(queue.length, startMs);

      await _dsSaveSession();
      await new Promise(r => setTimeout(r, 20));
    }

    // Finished
    _dsRunning        = false;
    _dsPaused         = false;
    _dsPausedForToken = false;

    if (_dsStopFlag) {
      _dsStopFlag = false;
      // Full reset — no queue saved. Next "Iniciar" starts fresh from the configured folder.
      _dsSession.status         = 'idle';
      _dsSession.pendingQueue   = [];
      _dsSession.visited        = [];
      _dsSession.scannedFolders = 0;
      _dsSession.totalFolders   = 0;
      _dsSession.folders        = {};
      _dsSession.completedList  = {};
      _dsSession.skippedList    = {};
      _dsLogLine('⏹ Detenido.', 'info');
    } else {
      _dsSession.pendingQueue = [];  // clean slate on normal finish
      _dsSession.status = 'done';
      const attnCount = Object.values(_dsSession.folders)
        .filter(f => !f.attended && f.status !== 'ignored').length;
      _dsLogLine(attnCount > 0
        ? `✅ Listo · ${_dsSession.scannedFolders} carpetas, ${attnCount} sin metadatos`
        : `✅ Listo · ${_dsSession.scannedFolders} carpetas — todo completo`, 'ok');

      // Record newly-scanned folders in Drive history
      _dsRecordScanned(newlyScanned, nameMap).catch(() => {});
      // Sync enriched metadata across devices (background, debounced)
      if (typeof Sync !== 'undefined') Sync.push('metadata');
      // Run Last.fm thumb pass so library covers are fresh
      _lfmThumbLibrary().catch(() => {});
    }

    // Align totalFolders so remaining counter shows 0 when done
    if (_dsSession.status === 'done') {
      _dsSession.totalFolders = _dsSession.scannedFolders;
    }

    _dsRunning  = false;
    _dsStopping = false;
    await _dsSaveSession();
    _dsUpdateControls();
    _dsUpdateProgress();
    _dsUpdateCounters(0);
  }

  /* ── List rendering ─────────────────────────────────────── */

  function _dsRenderAttentionList() {
    const list = document.getElementById('ds-attention-list');
    if (!list) return;
    // Only show unresolved folders: not yet attended and not ignored
    const folders = Object.values(_dsSession?.folders || {})
      .filter(f => !f.attended && f.status !== 'ignored');
    list.innerHTML = '';
    if (folders.length === 0) {
      list.innerHTML = `<div class="ds-attention-empty">${UI.t('scan_no_folders')}</div>`;
      return;
    }
    for (const folder of folders) list.appendChild(_dsBuildFolderRow(folder));
    _dsRefreshRowCovers().catch(() => {});
  }

  function _dsRenderCompletedList() {
    const list = document.getElementById('ds-attention-list');
    if (!list) return;
    // Scanner-completed (no issues found) + user-attended (fixed by hand)
    const scanDone    = Object.values(_dsSession?.completedList || {});
    const userFixed   = Object.values(_dsSession?.folders      || {}).filter(f => f.attended);
    const folders     = [...scanDone, ...userFixed];
    list.innerHTML = '';
    if (folders.length === 0) {
      list.innerHTML = `<div class="ds-attention-empty">${UI.t('scan_none_complete')}</div>`;
      return;
    }
    for (const f of scanDone)  list.appendChild(_dsBuildSimpleRow(f, 'green'));
    for (const f of userFixed) list.appendChild(_dsBuildFolderRow(f));
    _dsRefreshRowCovers().catch(() => {});
  }

  /** Build a simple (non-expandable) folder row for completed/skipped entries. */
  /** Build a simple row (completed / skipped) as a lib-detail-entity with inline edit panel. */
  function _dsBuildSimpleRow(folder, dotClass) {
    const isCollection = isFolderCollection(folder.id);
    const songCount    = folder.count || 0;
    const pathParts    = folder.path.split(' › ');
    const leaf         = pathParts[pathParts.length - 1];

    const ftKey   = isCollection ? 'collection' : 'album';
    const ftLabel = ftKey === 'collection'
      ? (UI.t('lbl_collection') || 'Colección')
      : (UI.t('lbl_album_chip') || 'Álbum');
    const ftChipCls = ftKey === 'collection' ? 'folder-type-chip--collection' : 'folder-type-chip--album';

    const mime   = folder.mime || '';
    const format = mime.includes('flac') ? 'FLAC' : mime.includes('ogg')  ? 'OGG'
                 : mime.includes('aac')  ? 'AAC'  : mime.includes('wav')  ? 'WAV'
                 : (mime.includes('mpeg') || mime.includes('mp3')) ? 'MP3' : '';
    const yearLine = [
      `<span class="folder-type-chip ${ftChipCls}">${_escHtml(ftLabel)}</span>`,
      format ? `<span class="album-format-badge">${format}</span>` : '',
    ].filter(Boolean).join(' ');

    const musicSvg = `<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg>`;
    const hue   = [...(folder.id || '')].reduce((h, c) => h + c.charCodeAt(0), 0) % 360;
    const albBg = `hsl(${hue},30%,28%)`;

    // Use session-stored cover (set by _dsSaveFromPanel for both albums and collections)
    const sessionCover = (folder.coverUrl && !folder.coverUrl.startsWith('blob:')) ? folder.coverUrl : '';
    const artHtml = sessionCover
      ? `<img src="${_escHtml(sessionCover)}" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:inherit" onerror="this.style.display='none'">${musicSvg}`
      : musicSvg;

    const row = document.createElement('div');
    row.className = 'ds-folder-row';
    row.dataset.folderId = folder.id;

    row.innerHTML = `
      <div class="ds-folder-entity lib-detail-entity">
        <div class="lib-detail-entity-art" style="background:${albBg};color:var(--text-secondary)">
          ${artHtml}
        </div>
        <div class="lib-detail-entity-info">
          <div class="lib-detail-entity-year">${yearLine}</div>
          <div class="lib-detail-entity-name">${_escHtml(folder.name)}</div>
          <div class="lib-detail-entity-sub">${songCount} ${UI.t('lbl_songs')}</div>
          ${pathParts.length > 1 ? `<div class="lib-detail-entity-path">${_escHtml(pathParts.slice(0, -1).join(' › '))}</div>` : ''}
        </div>
        <button class="lib-detail-entity-more" title="Opciones">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>
        </button>
      </div>
      <div class="album-edit-panel ds-album-edit-panel${isCollection ? ' ds-mode-collection' : ''}">
        <div class="album-edit-actions">
          <button class="ds-convert-btn ${isCollection ? 'ds-convert-btn--to-album' : 'ds-convert-btn--to-col'}" data-type="${isCollection ? 'album' : 'collection'}">${isCollection ? UI.t('ds_convert_to_album') : UI.t('ds_convert_to_col')}</button>
          <button class="ds-panel-save-btn album-edit-save-btn">${UI.t('save_btn')}</button>
        </div>
        <div class="album-edit-row ds-field-col-only">
          <label class="album-edit-label">${UI.t('lbl_col_name')}</label>
          <input class="album-edit-input" data-field="name" value="${_escHtml(folder.name)}" placeholder="${UI.t('lbl_col_name')}">
        </div>
        <div class="album-edit-row ds-field-album-only">
          <label class="album-edit-label">${UI.t('lbl_artist')}</label>
          <input class="album-edit-input" data-field="artist" value="" placeholder="${UI.t('lbl_artist')}">
        </div>
        <div class="album-edit-row ds-field-album-only">
          <label class="album-edit-label">${UI.t('lbl_album')}</label>
          <input class="album-edit-input" data-field="album" value="${_escHtml(folder.name)}" placeholder="${UI.t('lbl_album')}">
        </div>
        <div class="album-edit-row">
          <label class="album-edit-label">${UI.t('lbl_year')}</label>
          <input class="album-edit-input" data-field="year" value="" placeholder="${UI.t('lbl_year_ph')}">
        </div>
        <div class="album-edit-row">
          <label class="album-edit-label">${UI.t('lbl_cover_url')}</label>
          <div class="ds-cover-input-wrap">
            <input class="album-edit-input" data-field="coverUrl" value="" placeholder="https://…" style="flex:1;min-width:0">
            <button class="ds-apply-cover-btn ds-field-col-only" title="${UI.t('ds_apply_cover_btn')}">${UI.t('ds_apply_cover_btn')}</button>
          </div>
        </div>
        <div class="album-edit-row album-edit-row--track-btn">
          <button class="album-edit-track-btn ds-track-edit-btn">${UI.t('edit_tracks_btn')}</button>
        </div>
        <div class="ds-songs-edit-list" style="display:none"></div>
      </div>`;

    // Clicking the entity (not the ⋮) toggles the edit panel; loads meta from DB on first open
    let _panelLoaded = false;
    const entity = row.querySelector('.ds-folder-entity');
    entity.addEventListener('click', async (e) => {
      if (e.target.closest('.lib-detail-entity-more')) return;
      const panel  = row.querySelector('.album-edit-panel');
      const isOpen = panel.classList.toggle('open');
      entity.classList.toggle('album-editing', isOpen);
      if (isOpen && !_panelLoaded) {
        _panelLoaded = true;
        const isCol = isFolderCollection(folder.id);
        // Load metadata from DB (songs for this folder)
        try {
          const all   = await DB.getAllMetaLight();
          const songs = all.filter(m => m.folderId === folder.id);
          if (songs.length) {
            const year     = songs.find(s => s.year)?.year || '';
            const yearIn   = panel.querySelector('[data-field="year"]');
            if (yearIn && !yearIn.value) yearIn.value = year;

            if (!isCol) {
              // Albums: populate artist, album name and update the row header
              const artist   = songs.find(s => s.artist)?.artist || '';
              const album    = songs.find(s => s.album)?.album   || '';
              const coverSrc = (songs.find(s => s.thumbnailUrl || s.coverUrl)?.thumbnailUrl
                             || songs.find(s => s.thumbnailUrl || s.coverUrl)?.coverUrl || '')
                             .replace(/^blob:.*|(?:googleusercontent|lh\d+\.).*/, '');
              const artistIn = panel.querySelector('[data-field="artist"]');
              const albumIn  = panel.querySelector('[data-field="album"]');
              const coverIn  = panel.querySelector('[data-field="coverUrl"]');
              if (artistIn) artistIn.value = artist;
              if (albumIn)  albumIn.value  = album || folder.name;
              if (coverIn && !coverIn.value && coverSrc) coverIn.value = coverSrc;
              // Sync row header name + artist with DB values
              const nameEl = row.querySelector('.lib-detail-entity-name');
              if (nameEl && (album || folder.name)) nameEl.textContent = album || folder.name;
              const subEl = row.querySelector('.lib-detail-entity-sub');
              if (subEl && artist) subEl.textContent = `${artist} · ${songCount} ${UI.t('lbl_songs')}`;
              // Inject cover into art cell if found
              if (coverSrc) {
                const artEl = row.querySelector('.lib-detail-entity-art');
                if (artEl && !artEl.querySelector('img')) {
                  artEl.innerHTML = `<img src="${_escHtml(coverSrc)}" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:inherit" onerror="this.style.display='none'">${musicSvg}`;
                }
              }
            } else {
              // Collections: load name + cover from collection DB record — never from songs
              const colRec   = await DB.getCollection(folder.id).catch(() => null);
              const colName  = colRec?.name  || folder.name;
              const colCover = (colRec?.coverUrl || '').replace(/^blob:.*|(?:googleusercontent|lh\d+\.).*/, '');
              const nameIn   = panel.querySelector('[data-field="name"]');
              const coverIn  = panel.querySelector('[data-field="coverUrl"]');
              if (nameIn  && !nameIn.value)  nameIn.value  = colName;
              if (coverIn && !coverIn.value && colCover) coverIn.value = colCover;
              // Inject collection cover into art cell if available
              if (colCover) {
                const artEl = row.querySelector('.lib-detail-entity-art');
                if (artEl && !artEl.querySelector('img')) {
                  artEl.innerHTML = `<img src="${_escHtml(colCover)}" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:inherit" onerror="this.style.display='none'">${musicSvg}`;
                }
              }
            }
          }
        } catch (_) {}
      }
    });

    // ⋮ context menu
    entity.querySelector('.lib-detail-entity-more').addEventListener('click', (e) => {
      e.stopPropagation();
      UI.showContextMenu(e, 'ds_folder', { id: folder.id, folderId: folder.id, name: leaf, isFolder: true });
    });

    // Convert button (single toggle — shows the other type)
    row.querySelector('.ds-convert-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      _dsToggleFolderType(folder.id, row, e.currentTarget.dataset.type);
    });

    // Save button
    row.querySelector('.ds-panel-save-btn').addEventListener('click', () => _dsSaveFromPanel(row, folder.id));

    // "Apply to songs" — inject collection cover into individual song records
    row.querySelector('.ds-apply-cover-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const url = row.querySelector('[data-field="coverUrl"]')?.value?.trim() || '';
      _dsApplyCoverToSongs(folder.id, url, e.currentTarget);
    });

    // "Edit songs" — loads from DB since simple rows have no in-memory songs array
    row.querySelector('.ds-track-edit-btn').addEventListener('click', () =>
      _dsToggleSongsList(row, null, folder.id));

    return row;
  }

  function _dsRenderSkippedList() {
    const list = document.getElementById('ds-attention-list');
    if (!list) return;
    const folders = Object.values(_dsSession?.skippedList || {});
    list.innerHTML = '';
    if (folders.length === 0) {
      list.innerHTML = `<div class="ds-attention-empty">${UI.t('scan_none_skipped')}</div>`;
      return;
    }
    for (const folder of folders) list.appendChild(_dsBuildSimpleRow(folder, 'yellow'));
    _dsRefreshRowCovers().catch(() => {});
  }

  /** Render all scanned folders: attention, completed, skipped. */
  function _dsRenderAllList() {
    const list = document.getElementById('ds-attention-list');
    if (!list) return;
    list.innerHTML = '';
    const pendingFolders = Object.values(_dsSession?.folders       || {}).filter(f => !f.attended && f.status !== 'ignored');
    const fixedFolders   = Object.values(_dsSession?.folders       || {}).filter(f =>  f.attended);
    const doneFolders    = Object.values(_dsSession?.completedList || {});
    const skippedFolders = Object.values(_dsSession?.skippedList   || {});
    if (pendingFolders.length === 0 && fixedFolders.length === 0 && doneFolders.length === 0 && skippedFolders.length === 0) {
      list.innerHTML = `<div class="ds-attention-empty">${UI.t('scan_no_folders')}</div>`;
      return;
    }
    for (const f of pendingFolders) list.appendChild(_dsBuildFolderRow(f));
    for (const f of doneFolders)    list.appendChild(_dsBuildSimpleRow(f, 'green'));
    for (const f of fixedFolders)   list.appendChild(_dsBuildFolderRow(f));
    for (const f of skippedFolders) list.appendChild(_dsBuildSimpleRow(f, 'yellow'));
    _dsRefreshRowCovers().catch(() => {});
  }

  function _dsAddOrUpdateFolderRow(folderId) {
    const list = document.getElementById('ds-attention-list');
    if (!list) return;
    const empty = list.querySelector('.ds-attention-empty');
    if (empty) empty.remove();

    if (_dsListMode === 'attn' || _dsListMode === 'all') {
      const folder = _dsSession.folders[folderId];
      if (folder) {
        const existing = list.querySelector(`[data-folder-id="${CSS.escape(folderId)}"]`);
        if (existing) {
          const dot = existing.querySelector('.ds-status-dot');
          if (dot) dot.className = 'ds-status-dot ' + _dsDotClass(folder);
        } else {
          list.appendChild(_dsBuildFolderRow(folder));
        }
        return; // handled
      }
    }
    if (_dsListMode === 'done' || _dsListMode === 'all') {
      const folder = _dsSession.completedList?.[folderId];
      if (folder) {
        const existing = list.querySelector(`[data-folder-id="${CSS.escape(folderId)}"]`);
        if (!existing) list.appendChild(_dsBuildSimpleRow(folder, 'green'));
      }
    }
    if (_dsListMode === 'skipped') {
      const folder = _dsSession.skippedList?.[folderId];
      if (folder) {
        const existing = list.querySelector(`[data-folder-id="${CSS.escape(folderId)}"]`);
        if (!existing) list.appendChild(_dsBuildSimpleRow(folder, 'yellow'));
      }
    }
  }

  function _dsDotClass(folder) {
    if (folder.status === 'ignored') return 'red';
    if (folder.attended)             return 'green';
    return 'gray';
  }

  /**
   * After a folder row is added to the list, automatically inject its cover art
   * from DB without requiring the user to open the row.
   * Tries each file in order until a stable cover URL or blob is found.
   */
  async function _dsInjectCoverIntoRow(folderId, audioFiles) {
    if (!audioFiles || audioFiles.length === 0) return;
    const list = document.getElementById('ds-attention-list');
    if (!list) return;
    const row = list.querySelector(`[data-folder-id="${CSS.escape(folderId)}"]`);
    if (!row) return;
    const artEl = row.querySelector('.lib-detail-entity-art');
    if (!artEl || artEl.querySelector('img')) return; // already has a cover

    const musicSvg = `<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg>`;

    for (const file of audioFiles) {
      try {
        const meta = await DB.getMeta(file.id).catch(() => null);
        if (!meta) continue;
        let url = '';
        if (meta.coverBlob) {
          // Meta.injectCover gestiona LRU + revocación (fix M1) — un
          // createObjectURL crudo por re-render fugaba blobs de imagen
          // pinneados en memoria hasta recargar la app.
          url = (typeof Meta !== 'undefined' && Meta.injectCover(file.id, meta.coverBlob))
             || URL.createObjectURL(meta.coverBlob);
        } else {
          url = (meta.coverUrl || meta.thumbnailUrl || meta.thumbnailLink || '')
            .replace(/^blob:.*|(?:googleusercontent|lh\d+\.).*/, '');
        }
        if (url) {
          artEl.innerHTML = `<img src="${_escHtml(url)}" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:inherit" onerror="this.style.display='none'">${musicSvg}`;
          return;
        }
      } catch (_) {}
    }
  }

  /**
   * After any full list re-render (tab switch), inject covers into all visible rows.
   * Pass 1: one getAllMetaLight() call → stable URLs injected immediately.
   * Pass 2: rows still without a cover → getMeta() for blob fallback.
   */
  async function _dsRefreshRowCovers() {
    const list = document.getElementById('ds-attention-list');
    if (!list) return;
    const rows = [...list.querySelectorAll('[data-folder-id]')];
    if (!rows.length) return;

    const musicSvg = `<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg>`;
    const setImg = (artEl, url) => {
      artEl.innerHTML = `<img src="${_escHtml(url)}" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:inherit" onerror="this.style.display='none'">${musicSvg}`;
    };

    // Pass 1 — one light DB read; build folderId → { url, ids[], albumMap, artistMap, mime }
    const allLight = await DB.getAllMetaLight().catch(() => []);
    const folderData = new Map();
    for (const m of allLight) {
      if (!m.folderId) continue;
      if (!folderData.has(m.folderId)) folderData.set(m.folderId, { url: '', ids: [], albumMap: new Map(), artistMap: new Map(), mime: '' });
      const fd = folderData.get(m.folderId);
      fd.ids.push(m.id);
      if (!fd.url) {
        const candidate = (m.thumbnailUrl !== 'id3' ? (m.thumbnailUrl || '') : '') || m.coverUrl || '';
        const stable = candidate.replace(/^blob:.*|(?:googleusercontent|lh\d+\.).*/, '');
        if (stable) fd.url = stable;
      }
      if (m.album)  fd.albumMap.set(m.album,   (fd.albumMap.get(m.album)   || 0) + 1);
      if (m.artist) fd.artistMap.set(m.artist,  (fd.artistMap.get(m.artist) || 0) + 1);
      if (!fd.mime && m.mimeType) fd.mime = m.mimeType;
    }

    // Pass 1b — overlay collection-level coverUrls (saved via DB.saveCollection).
    // Individual songs in a collection don't carry the cover, so we must read it
    // from the collections store directly and give it priority over song-level data.
    try {
      const allCols = await DB.getAllCollections();
      for (const col of allCols) {
        if (!col?.coverUrl || col.coverUrl.startsWith('blob:')) continue;
        const stable = col.coverUrl.replace(/^blob:.*|(?:googleusercontent|lh\d+\.).*/, '');
        if (!stable) continue;
        if (!folderData.has(col.id)) folderData.set(col.id, { url: '', ids: [], albumMap: new Map(), artistMap: new Map(), mime: '' });
        folderData.get(col.id).url = stable; // collection cover takes priority
      }
    } catch (_) {}

    const _topMap = map => map.size > 0 ? [...map.entries()].sort((a, b) => b[1] - a[1])[0][0] : '';
    const _mimeToFmt = mime =>
      mime.includes('flac') ? 'FLAC' : mime.includes('ogg')  ? 'OGG'
    : mime.includes('aac')  ? 'AAC'  : mime.includes('wav')  ? 'WAV'
    : (mime.includes('mpeg') || mime.includes('mp3')) ? 'MP3' : '';

    const needsBlob = [];
    for (const row of rows) {
      const folderId = row.dataset.folderId;
      const fd = folderData.get(folderId);

      // ── Cover ──────────────────────────────────────────────
      const artEl = row.querySelector('.lib-detail-entity-art');
      if (artEl && !artEl.querySelector('img')) {
        if (fd?.url) {
          setImg(artEl, fd.url);
        } else if (fd?.ids.length) {
          needsBlob.push({ artEl, ids: fd.ids });
        }
      }

      if (!fd) continue;

      // ── Name & sub-line — albums only ─────────────────────
      // Collections keep their own name (folder name / DB name); never overwrite
      // with a song's album tag or a single-artist name.
      if (!isFolderCollection(folderId)) {
        const album  = _topMap(fd.albumMap);
        const artist = _topMap(fd.artistMap);
        const nameEl = row.querySelector('.lib-detail-entity-name');
        if (nameEl && album && nameEl.textContent !== album) nameEl.textContent = album;
        const subEl = row.querySelector('.lib-detail-entity-sub');
        if (subEl && artist) {
          // Only patch if the artist part is missing (don't erase song count)
          if (!subEl.textContent.includes(artist)) {
            const count = fd.ids.length;
            subEl.textContent = `${artist} · ${count} ${UI.t('lbl_songs')}`;
          }
        }
      }

      // ── Format badge ───────────────────────────────────────
      const fmt = _mimeToFmt(fd.mime);
      if (fmt) {
        const yearEl = row.querySelector('.lib-detail-entity-year');
        if (yearEl && !yearEl.querySelector('.album-format-badge')) {
          const badge = document.createElement('span');
          badge.className = 'album-format-badge';
          badge.textContent = fmt;
          yearEl.appendChild(badge);
        }
      }
    }

    // Pass 2 — blob fallback for rows still without a cover
    for (const { artEl, ids } of needsBlob) {
      if (artEl.querySelector('img')) continue;
      for (const id of ids) {
        try {
          const meta = await DB.getMeta(id).catch(() => null);
          if (!meta?.coverBlob) continue;
          // Vía Meta.injectCover (fix M1): LRU + revocación gestionadas
          const _u = (typeof Meta !== 'undefined' && Meta.injectCover(id, meta.coverBlob))
                  || URL.createObjectURL(meta.coverBlob);
          setImg(artEl, _u);
          break;
        } catch (_) {}
      }
    }
  }

  /* ── Missing-data chips for folder header ───────────────── */

  function _dsMissingChips(folder) {
    const songs = folder.songs || [];
    const hasAR = songs.some(s => s.missingArtist);
    const hasAL = songs.some(s => s.missingAlbum);
    const hasCV = songs.some(s => s.missingCover);
    return [
      hasAR ? '<span class="ds-chip ds-chip--ar">AR</span>' : '',
      hasAL ? '<span class="ds-chip ds-chip--al">AL</span>' : '',
      hasCV ? '<span class="ds-chip ds-chip--cv">CV</span>' : '',
    ].join('');
  }

  /* ── Build folder row — styled as lib-detail-entity ─────── */

  function _dsBuildFolderRow(folder) {
    const ignored   = folder.status === 'ignored';
    const songs     = folder.songs || [];
    const songCount = songs.length;
    const pathParts = folder.path.split(' › ');
    const leaf      = pathParts[pathParts.length - 1];

    // Derive album-level values from song metadata in the session.
    // Use majority-vote (most frequent non-empty value) so one outlier ID3 tag
    // doesn't pollute the display — same logic as the consensus auto-save step.
    const _topVal = (key) => {
      const map = new Map();
      for (const s of songs) {
        const v = s[key];
        if (v) map.set(v, (map.get(v) || 0) + 1);
      }
      return map.size > 0 ? [...map.entries()].sort((a, b) => b[1] - a[1])[0][0] : '';
    };
    const albumName  = _topVal('album')  || folder.name;
    const artistName = _topVal('artist') || '';
    const yearVal    = _topVal('year')   || '';

    // Format badge from first song's MIME type
    const mime   = songs[0]?.mimeType || '';
    const format = mime.includes('flac')                         ? 'FLAC'
                 : mime.includes('ogg')                          ? 'OGG'
                 : mime.includes('aac')                          ? 'AAC'
                 : mime.includes('wav')                          ? 'WAV'
                 : (mime.includes('mpeg') || mime.includes('mp3')) ? 'MP3'
                 : '';

    // Folder-type chip — same two types as in Browse
    const ftKey   = isFolderCollection(folder.id) ? 'collection' : 'album';
    const ftLabel = ftKey === 'collection'
      ? (UI.t('lbl_collection') || 'Colección')
      : (UI.t('lbl_album_chip') || 'Álbum');

    // Cover from session data (stable URL only; _dsLoadCoverForRow fills it async from DB)
    const coverSrc = (songs.find(s => s.thumbnailLink || s.coverUrl)?.thumbnailLink
                   || songs.find(s => s.thumbnailLink || s.coverUrl)?.coverUrl
                   || '').replace(/^blob:.*/, '');

    const musicSvg = `<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg>`;
    const artHtml  = coverSrc
      ? `<img src="${_escHtml(coverSrc)}" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:inherit" onerror="this.style.display='none'">${musicSvg}`
      : musicSvg;

    const ftChipCls = ftKey === 'collection' ? 'folder-type-chip--collection' : 'folder-type-chip--album';
    const yearLine = [
      `<span class="folder-type-chip ${ftChipCls}">${_escHtml(ftLabel)}</span>`,
      yearVal ? `(${_escHtml(yearVal)})`                                       : '',
      format  ? `<span class="album-format-badge">${_escHtml(format)}</span>` : '',
    ].filter(Boolean).join(' ');

    const subLine = [
      artistName ? _escHtml(artistName) : '',
      `${songCount} ${UI.t('lbl_songs')}`,
    ].filter(Boolean).join(' · ');

    const missingChips = _dsMissingChips(folder);

    // Background colour derived from folder id (matches album card hue)
    const hue   = [...(folder.id || '')].reduce((h, c) => h + c.charCodeAt(0), 0) % 360;
    const albBg = `hsl(${hue},30%,28%)`;

    const row = document.createElement('div');
    row.className = 'ds-folder-row' + (ignored ? ' ds-ignored' : '') + (folder.attended ? ' ds-attended' : '');
    row.dataset.folderId = folder.id;

    row.innerHTML = `
      <div class="ds-folder-entity lib-detail-entity">
        <div class="lib-detail-entity-art" style="background:${albBg};color:var(--text-secondary)">
          ${artHtml}
        </div>
        <div class="lib-detail-entity-info">
          ${yearLine ? `<div class="lib-detail-entity-year">${yearLine}</div>` : ''}
          <div class="lib-detail-entity-name">${_escHtml(albumName)}</div>
          <div class="lib-detail-entity-sub">${subLine}</div>
          ${pathParts.length > 1 ? `<div class="lib-detail-entity-path">${_escHtml(pathParts.slice(0, -1).join(' › '))}</div>` : ''}
        </div>
        ${missingChips ? `<div class="ds-row-chips">${missingChips}</div>` : ''}
        <button class="lib-detail-entity-more" title="Opciones">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><circle cx="12" cy="5" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="12" cy="19" r="2"/></svg>
        </button>
      </div>
      <div class="album-edit-panel ds-album-edit-panel${ftKey === 'collection' ? ' ds-mode-collection' : ''}">
        <div class="album-edit-actions">
          <button class="ds-ignore-btn album-edit-reset-id3-btn">${ignored ? '↩ Designorar' : '✕ Ignorar'}</button>
          <button class="ds-panel-save-btn album-edit-save-btn">${UI.t('save_btn')}</button>
        </div>
        <div class="album-edit-row">
          <button class="ds-convert-btn ${ftKey === 'collection' ? 'ds-convert-btn--to-album' : 'ds-convert-btn--to-col'}" data-type="${ftKey === 'collection' ? 'album' : 'collection'}">${ftKey === 'collection' ? UI.t('ds_convert_to_album') : UI.t('ds_convert_to_col')}</button>
        </div>
        <div class="album-edit-row ds-field-col-only">
          <label class="album-edit-label">${UI.t('lbl_col_name')}</label>
          <input class="album-edit-input" data-field="name" value="${_escHtml(albumName)}" placeholder="${UI.t('lbl_col_name')}">
        </div>
        <div class="album-edit-row ds-field-album-only">
          <label class="album-edit-label">${UI.t('lbl_artist')}</label>
          <input class="album-edit-input" data-field="artist" value="${_escHtml(artistName)}" placeholder="${UI.t('lbl_artist')}">
        </div>
        <div class="album-edit-row ds-field-album-only">
          <label class="album-edit-label">${UI.t('lbl_album')}</label>
          <input class="album-edit-input" data-field="album" value="${_escHtml(albumName)}" placeholder="${UI.t('lbl_album')}">
        </div>
        <div class="album-edit-row">
          <label class="album-edit-label">${UI.t('lbl_year')}</label>
          <input class="album-edit-input" data-field="year" value="${_escHtml(yearVal)}" placeholder="${UI.t('lbl_year_ph')}">
        </div>
        <div class="album-edit-row">
          <label class="album-edit-label">${UI.t('lbl_cover_url')}</label>
          <div class="ds-cover-input-wrap">
            <input class="album-edit-input" data-field="coverUrl" value="${_escHtml(coverSrc)}" placeholder="https://…" style="flex:1;min-width:0">
            <button class="ds-apply-cover-btn ds-field-col-only" title="${UI.t('ds_apply_cover_btn')}">${UI.t('ds_apply_cover_btn')}</button>
          </div>
        </div>
        <div class="album-edit-row album-edit-row--track-btn">
          <button class="album-edit-track-btn ds-track-edit-btn">${UI.t('edit_tracks_btn')}</button>
        </div>
        <div class="ds-songs-edit-list" style="display:none"></div>
      </div>`;

    // Clicking the entity row (but not the ⋮ button) toggles the edit panel
    const entity = row.querySelector('.ds-folder-entity');
    entity.addEventListener('click', (e) => {
      if (e.target.closest('.lib-detail-entity-more')) return;
      const panel  = row.querySelector('.album-edit-panel');
      const isOpen = panel.classList.toggle('open');
      entity.classList.toggle('album-editing', isOpen);
      if (isOpen) _dsSyncPanelFromFolder(panel, folder);
    });

    // ⋮ opens context menu
    entity.querySelector('.lib-detail-entity-more').addEventListener('click', (e) => {
      e.stopPropagation();
      UI.showContextMenu(e, 'ds_folder', { id: folder.id, folderId: folder.id, name: leaf, isFolder: true });
    });

    // Ignore button
    row.querySelector('.ds-ignore-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      _dsToggleIgnore(folder.id, row);
    });

    // Convert button (single — shows the other type)
    row.querySelector('.ds-convert-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      _dsToggleFolderType(folder.id, row, e.currentTarget.dataset.type);
    });

    // Save button
    row.querySelector('.ds-panel-save-btn').addEventListener('click', () => _dsSaveFromPanel(row, folder.id));

    // "Apply to songs" — inject collection cover into individual song records
    row.querySelector('.ds-apply-cover-btn')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const url = row.querySelector('[data-field="coverUrl"]')?.value?.trim() || '';
      _dsApplyCoverToSongs(folder.id, url, e.currentTarget);
    });

    // "Edit songs" button — always query DB so ALL folder songs appear, not just attn ones
    row.querySelector('.ds-track-edit-btn').addEventListener('click', () =>
      _dsToggleSongsList(row, null, folder.id));

    // Async: fill cover art from DB if not already in session data
    _dsLoadCoverForRow(row, folder).catch(() => {});

    return row;
  }

  /* ── Deep scan panel helpers ─────────────────────────────── */

  /** Sync panel inputs from the current in-memory folder data */
  function _dsSyncPanelFromFolder(panel, folder) {
    const songs    = folder.songs || [];
    const artist   = songs.find(s => s.artist)?.artist || '';
    const album    = songs.find(s => s.album)?.album   || folder.name;
    const year     = songs.find(s => s.year)?.year     || '';
    const coverSrc = (songs.find(s => s.thumbnailLink || s.coverUrl)?.thumbnailLink
                   || songs.find(s => s.thumbnailLink || s.coverUrl)?.coverUrl
                   || '').replace(/^blob:.*/, '');
    const nameIn   = panel.querySelector('[data-field="name"]');
    const artistIn = panel.querySelector('[data-field="artist"]');
    const albumIn  = panel.querySelector('[data-field="album"]');
    const yearIn   = panel.querySelector('[data-field="year"]');
    const coverIn  = panel.querySelector('[data-field="coverUrl"]');
    if (nameIn   && !nameIn.value)   nameIn.value   = album; // collection name = album name
    if (artistIn) artistIn.value = artist;
    if (albumIn)  albumIn.value  = album;
    if (yearIn)   yearIn.value   = year;
    if (coverIn && !coverIn.value) coverIn.value = coverSrc;
  }

  /** Save album-edit-panel inputs to every song in the folder.
   *  Works for attention rows (songs in session) AND completed/skipped rows (DB lookup). */
  async function _dsSaveFromPanel(rowEl, folderId) {
    const sessionFolder = _dsSession.folders?.[folderId]; // may be undefined for completed/skipped
    const saveBtn = rowEl.querySelector('.ds-panel-save-btn');
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = UI.t('saving') || 'Guardando…'; }
    const panel      = rowEl.querySelector('.album-edit-panel');
    const isColMode  = panel?.classList.contains('ds-mode-collection');
    const colName    = panel?.querySelector('[data-field="name"]')?.value?.trim()     || '';
    const artist     = panel?.querySelector('[data-field="artist"]')?.value?.trim()   || '';
    const album      = panel?.querySelector('[data-field="album"]')?.value?.trim()    || '';
    const year       = panel?.querySelector('[data-field="year"]')?.value?.trim()     || '';
    const coverUrl   = panel?.querySelector('[data-field="coverUrl"]')?.value?.trim() || '';
    try {
      // Get song list: from session (attention rows) or from DB (completed / skipped rows)
      let songs;
      if (sessionFolder?.songs?.length) {
        songs = sessionFolder.songs;
      } else {
        const all = await DB.getAllMetaLight().catch(() => []);
        songs = all.filter(m => m.folderId === folderId);
      }
      if (!songs.length) {
        UI.showToast(UI.t('ds_no_songs'), 'error');
        if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = UI.t('save_btn') || 'Guardar'; }
        return;
      }
      // For collection mode: save collection name + cover to the collections store
      if (isColMode) {
        const colPatch = {};
        if (colName)                                    colPatch.name     = colName;
        if (coverUrl && !coverUrl.startsWith('blob:')) colPatch.coverUrl = coverUrl;
        // Persist the Drive path breadcrumb so Library collection cards can show it
        const folderPath = sessionFolder?.path
          || _dsSession.completedList?.[folderId]?.path
          || _dsSession.skippedList?.[folderId]?.path
          || null;
        if (folderPath) colPatch.path = folderPath;
        if (Object.keys(colPatch).length) {
          await DB.saveCollection(folderId, colPatch).catch(() => {});
          if (typeof Sync !== 'undefined') Sync.push('collections');
        }
      }
      let saved = 0;
      for (const song of songs) {
        const patch = { folderId, manualAt: Date.now() };
        if (!isColMode && artist)                                       patch.artist       = artist;
        if (!isColMode && album)                                        patch.album        = album;
        if (year)                                                       patch.year         = year;
        // Collections: cover is stored on the collection record, not on individual songs
        if (!isColMode && coverUrl && !coverUrl.startsWith('blob:'))    patch.thumbnailUrl = coverUrl;
        await DB.setMeta(song.id, patch);
        saved++;
        // Update in-memory session song (attention rows only)
        if (sessionFolder?.songs) {
          if (!isColMode && artist) { song.artist = artist; song.missingArtist = false; }
          if (!isColMode && album)  { song.album  = album;  song.missingAlbum  = false; }
          if (year)     { song.year    = year;     song.missingYear   = false; }
          // Collections: cover lives on the collection record only — never on individual songs
          if (!isColMode && coverUrl && !coverUrl.startsWith('blob:')) { song.thumbnailLink = coverUrl; song.missingCover = false; }
        }
        if (!isColMode && coverUrl && !coverUrl.startsWith('blob:')) _cacheExternalCover(song.id, coverUrl, true).catch(() => {});
        const livePatch = {};
        if (!isColMode && artist)                                        livePatch.artist       = artist;
        if (!isColMode && album)                                         livePatch.album        = album;
        if (year)                                                        livePatch.year         = year;
        if (!isColMode && coverUrl && !coverUrl.startsWith('blob:'))     livePatch.thumbnailUrl = coverUrl;
        if (Object.keys(livePatch).length) _liveMetaUpdate([song.id], livePatch);
      }
      // Header refresh — use colName as album display in collection mode
      const displayAlbum = isColMode ? colName : album;
      const folderRef = sessionFolder || { id: folderId, name: displayAlbum || folderId, songs, count: songs.length };
      _dsRefreshRowHeader(rowEl, folderRef, { artist: isColMode ? '' : artist, album: displayAlbum, year, coverUrl });
      // Persist cover URL in the session entry so list re-renders show it immediately
      // (both for attention folders and completed/skipped ones stored in completedList)
      if (coverUrl && !coverUrl.startsWith('blob:')) {
        if (sessionFolder) sessionFolder.coverUrl = coverUrl;
        const completedEntry = _dsSession?.completedList?.[folderId];
        if (completedEntry) completedEntry.coverUrl = coverUrl;
        const skippedEntry = _dsSession?.skippedList?.[folderId];
        if (skippedEntry) skippedEntry.coverUrl = coverUrl;
      }
      // Persist the display name so list re-renders (toggle / nav back) show the new name.
      // In collection mode the user edits colName; in album mode they edit album.
      const _newDisplayName = isColMode ? colName : album;
      if (_newDisplayName) {
        if (sessionFolder) sessionFolder.name = _newDisplayName;
        const _completedEntry = _dsSession?.completedList?.[folderId];
        if (_completedEntry) _completedEntry.name = _newDisplayName;
        const _skippedEntry = _dsSession?.skippedList?.[folderId];
        if (_skippedEntry) _skippedEntry.name = _newDisplayName;
      }

      if (sessionFolder) {
        sessionFolder.attended = true;
        sessionFolder.status   = 'needs_attention';
        rowEl.classList.remove('ds-ignored');
        rowEl.classList.add('ds-attended');
        _dsUpdateCounters();
        await _dsSaveSession();
        // In attn-only mode, fade the row out and remove it — it now belongs in the done list
        if (_dsListMode === 'attn') {
          rowEl.style.transition = 'opacity 0.35s, transform 0.35s';
          rowEl.style.opacity    = '0';
          rowEl.style.transform  = 'translateX(24px)';
          setTimeout(() => {
            rowEl.remove();
            const list = document.getElementById('ds-attention-list');
            if (list && !list.querySelector('.ds-folder-row')) {
              list.innerHTML = `<div class="ds-attention-empty">${UI.t('scan_no_folders')}</div>`;
            }
          }, 380);
        }
      }
      // Persist session so cover URL survives page reload / tab switch for completed rows
      if (!sessionFolder) await _dsSaveSession().catch(() => {});
      if (typeof Sync !== 'undefined') Sync.push('metadata');
      if (_browseFolderId) _updateBrowseLegend(_browseFolderId);
      if (saveBtn) {
        saveBtn.textContent = UI.t('saved_ok') || '✓ Guardado';
        setTimeout(() => { if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = UI.t('save_btn') || 'Guardar'; } }, 1800);
      }
      UI.showToast(`${saved} ${UI.t('lbl_songs_updated') || 'canciones actualizadas'}`);
    } catch (err) {
      console.error('[DeepScan] Save error:', err);
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = UI.t('save_btn') || 'Guardar'; }
      UI.showToast(UI.t('toast_save_error') || 'Error guardando', 'error');
    }
  }

  /**
   * Inject a cover URL into every individual song of a collection.
   * Called from the "Apply to songs" button in the Deep Scan collection editor.
   * Mirrors the Library's "btn-collection-apply-all" logic.
   */
  async function _dsApplyCoverToSongs(folderId, coverUrl, btn) {
    if (!folderId || !coverUrl || coverUrl.startsWith('blob:')) return;
    const origText = btn?.textContent;
    if (btn) { btn.disabled = true; btn.textContent = UI.t('ds_applying_cover') || 'Aplicando…'; }
    try {
      const all   = await DB.getAllMetaLight();
      const songs = all.filter(m => m.folderId === folderId);
      if (!songs.length) {
        UI.showToast(UI.t('ds_no_songs') || 'No hay canciones', 'warn');
        return;
      }
      const now = Date.now();
      for (const m of songs) {
        await DB.setMeta(m.id, { thumbnailUrl: coverUrl, manualAt: now });
        if (typeof Meta !== 'undefined') Meta.revoke?.(m.id);
        _updateRowThumbnail(m.id, coverUrl, false, true); // force (fix M8): cover manual pisa ID3 pintado
      }
      if (typeof Sync !== 'undefined') Sync.push('metadata');
      UI.showToast(`${songs.length} ${UI.t('lbl_songs_updated') || 'canciones actualizadas'}`);
      if (btn) {
        btn.textContent = UI.t('ds_applied_cover') || '✓ Aplicado';
        setTimeout(() => {
          if (btn) { btn.disabled = false; btn.textContent = origText; }
        }, 2000);
      }
    } catch (err) {
      console.error('[DeepScan] Apply cover error:', err);
      UI.showToast(UI.t('toast_save_error') || 'Error', 'error');
      if (btn) { btn.disabled = false; btn.textContent = origText; }
    }
  }


  /** Toggle a folder between album and collection types.
   *  Updates DB, patches the in-memory cache, refreshes the chip and toggle buttons immediately. */
  async function _dsToggleFolderType(folderId, rowEl, newType) {
    try {
      if (newType === 'collection') {
        await onMoveToCollections({ folderId });
      } else {
        await onMoveToAlbums({ folderId });
      }
      const isCol = newType === 'collection';
      // Toggle button active states
      // Update the single convert button to offer the reverse conversion
      const convertBtn = rowEl.querySelector('.ds-convert-btn');
      if (convertBtn) {
        const nextType = isCol ? 'album' : 'collection';
        convertBtn.dataset.type = nextType;
        convertBtn.className    = `ds-convert-btn ${isCol ? 'ds-convert-btn--to-album' : 'ds-convert-btn--to-col'}`;
        convertBtn.textContent  = isCol ? UI.t('ds_convert_to_album') : UI.t('ds_convert_to_col');
      }
      // Switch panel field visibility
      const panel = rowEl.querySelector('.album-edit-panel');
      if (panel) panel.classList.toggle('ds-mode-collection', isCol);
      // If switching to collection, populate name field from album input (if empty)
      if (isCol && panel) {
        const nameIn  = panel.querySelector('[data-field="name"]');
        const albumIn = panel.querySelector('[data-field="album"]');
        if (nameIn && albumIn && !nameIn.value) nameIn.value = albumIn.value;
      }
      // Update the folder-type chip in the header immediately
      const yearEl = rowEl.querySelector('.lib-detail-entity-year');
      if (yearEl) {
        let chip = yearEl.querySelector('.folder-type-chip');
        if (!chip) {
          chip = document.createElement('span');
          yearEl.insertBefore(chip, yearEl.firstChild);
        }
        chip.className   = 'folder-type-chip ' + (isCol ? 'folder-type-chip--collection' : 'folder-type-chip--album');
        chip.textContent = isCol ? UI.t('lbl_collection') : UI.t('lbl_album_chip');
      }
    } catch (err) {
      console.error('[DeepScan] Type toggle error:', err);
      UI.showToast(UI.t('toast_type_error'), 'error');
    }
  }

  /** Update the lib-detail-entity header cells after a save */
  function _dsRefreshRowHeader(rowEl, folder, { artist, album, year, coverUrl }) {
    const songs     = folder.songs || [];
    const songCount = songs.length || folder.count || 0;
    const mime      = songs[0]?.mimeType || '';
    const format    = mime.includes('flac') ? 'FLAC' : mime.includes('ogg') ? 'OGG'
                    : mime.includes('aac')  ? 'AAC'  : mime.includes('wav') ? 'WAV'
                    : (mime.includes('mpeg') || mime.includes('mp3')) ? 'MP3' : '';
    const isCol   = isFolderCollection(folder.id);
    const ftLabel = isCol ? (UI.t('lbl_collection') || 'Colección') : (UI.t('lbl_album_chip') || 'Álbum');
    const ftCls   = isCol ? 'folder-type-chip--collection' : 'folder-type-chip--album';

    const nameEl = rowEl.querySelector('.lib-detail-entity-name');
    if (nameEl && album) nameEl.textContent = album;

    const subEl = rowEl.querySelector('.lib-detail-entity-sub');
    if (subEl) {
      const chips = folder.songs?.length ? _dsMissingChips(folder) : '';
      subEl.innerHTML = [artist ? _escHtml(artist) : '', `${songCount} ${UI.t('lbl_songs')}`].filter(Boolean).join(' · ')
                      + (chips ? `&ensp;${chips}` : '');
    }

    const chipHtml = `<span class="folder-type-chip ${ftCls}">${_escHtml(ftLabel)}</span>`;
    const yearEl = rowEl.querySelector('.lib-detail-entity-year');
    if (yearEl) {
      yearEl.innerHTML = [
        chipHtml,
        year   ? `(${_escHtml(year)})`                                           : '',
        format ? `<span class="album-format-badge">${_escHtml(format)}</span>`   : '',
      ].filter(Boolean).join(' ');
    } else {
      const infoEl = rowEl.querySelector('.lib-detail-entity-info');
      if (infoEl) {
        const newYearEl = document.createElement('div');
        newYearEl.className = 'lib-detail-entity-year';
        newYearEl.innerHTML = [
          chipHtml,
          year   ? `(${_escHtml(year)})`                                         : '',
          format ? `<span class="album-format-badge">${_escHtml(format)}</span>` : '',
        ].filter(Boolean).join(' ');
        infoEl.insertBefore(newYearEl, infoEl.firstChild);
      }
    }

    const artEl = rowEl.querySelector('.lib-detail-entity-art');
    if (artEl && coverUrl && !coverUrl.startsWith('blob:')) {
      const musicSvg = `<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg>`;
      artEl.innerHTML = `<img src="${_escHtml(coverUrl)}" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:inherit" onerror="this.style.display='none'">${musicSvg}`;
    }
  }

  /** Toggle the per-song rename list below the edit panel.
   *  songArr: already-loaded array (attention rows) or null → loads from DB. */
  async function _dsToggleSongsList(rowEl, songArr, folderId) {
    const listEl = rowEl.querySelector('.ds-songs-edit-list');
    const btn    = rowEl.querySelector('.ds-track-edit-btn');
    if (!listEl || !btn) return;

    const isOpen = listEl.style.display !== 'none';
    if (isOpen) {
      listEl.style.display = 'none';
      btn.textContent = UI.t('edit_tracks_btn') || '✎ Editar canciones';
      btn.classList.remove('album-edit-track-btn--active');
      return;
    }

    // Load songs if not provided
    let songs = songArr?.length ? songArr : null;
    if (!songs) {
      try {
        const all = await DB.getAllMetaLight();
        songs = all.filter(m => m.folderId === folderId);
      } catch (_) { songs = []; }
    }

    if (!songs.length) {
      UI.showToast(UI.t('ds_no_songs'), 'info');
      return;
    }

    // Sort by track number ascending (songs without track go to end)
    const sorted = [...songs].sort((a, b) => {
      const ta = parseInt(a.track, 10);
      const tb = parseInt(b.track, 10);
      if (isNaN(ta) && isNaN(tb)) return 0;
      if (isNaN(ta)) return 1;
      if (isNaN(tb)) return -1;
      return ta - tb;
    });

    // Detect collection mode from the panel class
    const panel      = rowEl.querySelector('.album-edit-panel');
    const isColMode  = panel?.classList.contains('ds-mode-collection');

    // Build song rows with thumbnail + track# + name (+ artist/album in collection mode)
    const _noteSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" style="opacity:0.35"><path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg>`;
    const buildRow = (s) => {
      const name   = s.displayName || (typeof cleanTitle === 'function' ? cleanTitle(s.name || '') : (s.name || ''));
      const track  = s.track  || '';
      const artist = s.artist || '';
      const album  = s.album  || '';
      // Stable cover URL from light meta (blob injection happens async below)
      const coverUrl = (s.thumbnailUrl !== 'id3' ? (s.thumbnailUrl || '') : '')
        .replace(/^blob:.*|(?:googleusercontent|lh\d+\.).*/, '') || s.coverUrl || '';
      const el = document.createElement('div');
      el.className = 'ds-song-rename-row' + (isColMode ? ' ds-col-mode' : '');
      el.dataset.songId = s.id;
      el.innerHTML = `
        <div class="ds-song-thumb">${coverUrl ? `<img src="${_escHtml(coverUrl)}" alt="" onerror="this.style.display='none'">` : _noteSvg}</div>
        <input class="ds-track-num-input" type="number" min="1" value="${_escHtml(String(track))}" data-original="${_escHtml(String(track))}" placeholder="#">
        <input class="track-rename-input" value="${_escHtml(name)}" data-original="${_escHtml(name)}" placeholder="${UI.t('lbl_title') || 'Título'}">
        ${isColMode ? `
        <input class="ds-song-meta-input" data-meta="artist" value="${_escHtml(artist)}" data-original="${_escHtml(artist)}" placeholder="${UI.t('lbl_artist') || 'Artista'}">
        <input class="ds-song-meta-input" data-meta="album"  value="${_escHtml(album)}"  data-original="${_escHtml(album)}"  placeholder="${UI.t('lbl_album')  || 'Álbum'}">
        ` : ''}`;
      return el;
    };

    // Column header row
    listEl.innerHTML = '';
    const headerEl = document.createElement('div');
    headerEl.className = 'ds-songs-col-header' + (isColMode ? ' ds-col-mode' : '');
    headerEl.innerHTML = isColMode
      ? `<span class="ds-col-h-thumb"></span>
         <span class="ds-col-h-num">#</span>
         <span class="ds-col-h-name">${UI.t('lbl_title') || 'Título'}</span>
         <span class="ds-col-h-meta">${UI.t('lbl_artist') || 'Artista'}</span>
         <span class="ds-col-h-meta">${UI.t('lbl_album')  || 'Álbum'}</span>`
      : `<span class="ds-col-h-thumb"></span>
         <span class="ds-col-h-num">#</span>
         <span class="ds-col-h-name">${UI.t('lbl_title') || 'Título'}</span>`;
    listEl.appendChild(headerEl);
    sorted.forEach(s => listEl.appendChild(buildRow(s)));

    // Async: inject blob covers for songs that only have embedded ID3 art (no stable URL)
    sorted.forEach(async s => {
      const url = (s.thumbnailUrl !== 'id3' ? (s.thumbnailUrl || '') : '')
        .replace(/^blob:.*|(?:googleusercontent|lh\d+\.).*/, '') || s.coverUrl || '';
      if (url) return; // already shown
      try {
        const meta = await DB.getMeta(s.id).catch(() => null);
        if (!meta?.coverBlob) return;
        const blobUrl = URL.createObjectURL(meta.coverBlob);
        const thumb = listEl.querySelector(`[data-song-id="${CSS.escape(s.id)}"] .ds-song-thumb`);
        if (thumb) thumb.innerHTML = `<img src="${blobUrl}" alt="">`;
      } catch (_) {}
    });

    // Helper: re-sort rows visually by current track# values
    const _reorderRows = () => {
      const rows = [...listEl.querySelectorAll('.ds-song-rename-row')];
      rows.sort((a, b) => {
        const ta = parseInt(a.querySelector('.ds-track-num-input').value, 10);
        const tb = parseInt(b.querySelector('.ds-track-num-input').value, 10);
        if (isNaN(ta) && isNaN(tb)) return 0;
        if (isNaN(ta)) return 1;
        if (isNaN(tb)) return -1;
        return ta - tb;
      });
      rows.forEach(r => listEl.appendChild(r)); // re-append in sorted order
    };

    // Helper: resolve conflicts — if another row has same track#, cascade-bump it
    const _resolveConflicts = (changedRow) => {
      const changedNum = parseInt(changedRow.querySelector('.ds-track-num-input').value, 10);
      if (isNaN(changedNum)) return;
      const rows = [...listEl.querySelectorAll('.ds-song-rename-row')];
      // Collect occupied numbers excluding the row that just changed
      let bump = changedNum;
      const others = rows.filter(r => r !== changedRow);
      // Sort others by track# so cascade is clean
      others.sort((a, b) => parseInt(a.querySelector('.ds-track-num-input').value, 10) - parseInt(b.querySelector('.ds-track-num-input').value, 10));
      others.forEach(r => {
        const inp = r.querySelector('.ds-track-num-input');
        const n   = parseInt(inp.value, 10);
        if (n === bump) {
          bump++;
          inp.value = String(bump);
        }
      });
    };

    // Wire up track number input
    listEl.querySelectorAll('.ds-track-num-input').forEach(inp => {
      const songId = inp.closest('[data-song-id]')?.dataset.songId;
      if (!songId) return;
      const saveTrack = async () => {
        const val = inp.value.trim();
        const original = inp.dataset.original;
        if (val === original) return;
        const n = parseInt(val, 10);
        if (val !== '' && (isNaN(n) || n < 1)) { inp.value = original; return; }
        _resolveConflicts(inp.closest('.ds-song-rename-row'));
        _reorderRows();
        const patch = val === '' ? { track: '' } : { track: String(n) };
        try {
          await DB.setMeta(songId, patch);
          _liveMetaUpdate([songId], patch);
          inp.dataset.original = val;
          if (typeof Sync !== 'undefined') Sync.push('metadata');
        } catch (_) { inp.value = original; }
      };
      inp.addEventListener('blur', saveTrack);
      inp.addEventListener('keydown', e => {
        if (e.key === 'Enter')  { e.preventDefault(); saveTrack().then(() => inp.blur()); }
        if (e.key === 'Escape') { inp.value = inp.dataset.original; inp.blur(); }
      });
    });

    // Wire up name input
    listEl.querySelectorAll('.track-rename-input').forEach(inp => {
      const songId = inp.closest('[data-song-id]')?.dataset.songId;
      if (!songId) return;
      const save = async () => {
        const newName  = inp.value.trim();
        const original = inp.dataset.original;
        if (!newName || newName === original) return;
        try {
          await App.onTrackRename(songId, newName);
          inp.dataset.original = newName;
        } catch (_) { inp.value = original; }
      };
      inp.addEventListener('blur', save);
      inp.addEventListener('keydown', e => {
        if (e.key === 'Enter')  { e.preventDefault(); save().then(() => inp.blur()); }
        if (e.key === 'Escape') { inp.value = inp.dataset.original; inp.blur(); }
      });
    });

    // Wire up artist / album inputs (collection mode only)
    if (isColMode) {
      listEl.querySelectorAll('.ds-song-meta-input').forEach(inp => {
        const songId = inp.closest('[data-song-id]')?.dataset.songId;
        const field  = inp.dataset.meta; // 'artist' | 'album'
        if (!songId || !field) return;
        const save = async () => {
          const val      = inp.value.trim();
          const original = inp.dataset.original;
          if (val === original) return;
          try {
            const patch = { [field]: val, manualAt: Date.now() };
            await DB.setMeta(songId, patch);
            _liveMetaUpdate([songId], patch);
            inp.dataset.original = val;
          } catch (_) { inp.value = original; }
        };
        inp.addEventListener('blur', save);
        inp.addEventListener('keydown', e => {
          if (e.key === 'Enter')  { e.preventDefault(); save().then(() => inp.blur()); }
          if (e.key === 'Escape') { inp.value = inp.dataset.original; inp.blur(); }
        });
      });
    }

    listEl.style.display = 'block';
    btn.textContent = UI.t('edit_tracks_done') || '✓ Listo';
    btn.classList.add('album-edit-track-btn--active');
  }

  /** Asynchronously load a stable cover URL from DB and inject it into the row's art cell */
  async function _dsLoadCoverForRow(rowEl, folder) {
    const artEl = rowEl.querySelector('.lib-detail-entity-art');
    if (!artEl || artEl.querySelector('img')) return; // already has cover
    for (const song of (folder.songs || [])) {
      const meta = await DB.getMeta(song.id).catch(() => null);
      if (!meta) continue;
      const cover = meta.thumbnailUrl || meta.coverUrl || '';
      if (!cover || cover.startsWith('blob:') || /googleusercontent\.com|lh\d+\./i.test(cover)) continue;
      const musicSvg = `<svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor"><path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg>`;
      artEl.innerHTML = `<img src="${_escHtml(cover)}" alt="" style="position:absolute;inset:0;width:100%;height:100%;object-fit:cover;border-radius:inherit" onerror="this.style.display='none'">${musicSvg}`;
      // Populate cover input and update session data
      const coverIn = rowEl.querySelector('[data-field="coverUrl"]');
      if (coverIn && !coverIn.value) coverIn.value = cover;
      song.thumbnailLink = cover;
      break;
    }
  }

  function _dsBuildTable(folder) {
    const rows = folder.songs.map(song => {
      const mA  = song.missingArtist ? ' missing' : '';
      const mAl = song.missingAlbum  ? ' missing' : '';
      const mY  = song.missingYear   ? ' missing' : '';
      const mC  = song.missingCover  ? ' missing' : '';
      // coverUrl may be a blob object URL (session-only); prefer thumbnailLink for display
      const coverVal = song.thumbnailLink || song.coverUrl || '';
      // If song has embedded blob art, show a placeholder checkmark instead of URL
      const hasBlob = !!song.coverBlob;
      const thumb = coverVal
        ? `<img src="${_escHtml(coverVal)}" class="ds-cover-thumb" onerror="this.style.display='none'">`
        : hasBlob
          ? `<span class="ds-cover-thumb ds-cover-blob" title="Cover embebido (ID3)">♪</span>`
          : `<span class="ds-cover-thumb ds-cover-empty"></span>`;
      return `<tr data-song-id="${_escHtml(song.id)}">
        <td class="ds-table-filename" title="${_escHtml(song.name)}">${_escHtml(song.displayName || cleanTitle(song.name))}</td>
        <td><input class="ds-cell-input${mA}"  data-field="artist" value="${_escHtml(song.artist)}"  placeholder="Artista"></td>
        <td><input class="ds-cell-input${mAl}" data-field="album"  value="${_escHtml(song.album)}"   placeholder="Álbum"></td>
        <td class="ds-cover-cell">
          ${thumb}
          <input class="ds-cell-input${mC}" data-field="coverUrl" value="${_escHtml(coverVal)}" placeholder="URL cover…">
        </td>
        <td><input class="ds-cell-input${mY}"  data-field="year"   value="${_escHtml(song.year)}"    placeholder="Año" style="max-width:55px"></td>
        <td><input class="ds-cell-input"       data-field="track"  value="${_escHtml(song.track)}"   placeholder="#" style="max-width:40px"></td>
      </tr>`;
    }).join('');
    return `<table class="ds-table"><thead><tr>
      <th style="width:20%">Canción</th><th style="width:18%">Artista</th>
      <th style="width:18%">Álbum</th><th style="width:28%">Cover</th>
      <th style="width:9%">Año</th><th style="width:7%">Pista</th>
    </tr></thead><tbody>${rows}</tbody></table>`;
  }

  function _escHtml(str) {
    return String(str || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  /**
   * Returns true only for stable, cross-device-safe cover URLs that are worth
   * persisting to IndexedDB and syncing to other devices.
   *
   * Excluded (treated as unstable / session-only):
   *  • blob:   — created by the current browser session, gone on reload/other device
   *  • lh*.googleusercontent.com — Drive-generated thumbnailLink, expires in hours
   *  • *.googleapis.com thumbnails — same family of expiring Drive URLs
   *
   * Accepted: coverartarchive.org, Last.fm CDNs, AudD, any other permanent https URL.
   */
  function _isStableCoverUrl(url) {
    if (!url) return false;
    if (url.startsWith('blob:')) return false;
    if (/googleusercontent\.com|lh\d+\./i.test(url)) return false;
    return url.startsWith('https://') || url.startsWith('http://');
  }

  async function _dsToggleIgnore(folderId, rowEl) {
    const folder = _dsSession.folders[folderId];
    if (!folder) return;
    folder.status   = folder.status === 'ignored' ? 'needs_attention' : 'ignored';
    folder.attended = false;
    const ignored   = folder.status === 'ignored';
    rowEl.classList.toggle('ds-ignored', ignored);
    const dot    = rowEl.querySelector('.ds-status-dot');
    if (dot) dot.className = 'ds-status-dot ' + _dsDotClass(folder);
    const ignBtn = rowEl.querySelector('.ds-ignore-btn');
    if (ignBtn) { ignBtn.textContent = ignored ? '↩ Designorar' : '✕ Ignorar'; ignBtn.title = ignored ? 'Designorar' : 'Ignorar'; }
    _dsUpdateCounters();
    await _dsSaveSession();
  }

  function _dsApplyRow1(rowEl) {
    const rows = rowEl.querySelectorAll('.ds-table tbody tr');
    if (rows.length < 2) return;
    const first    = rows[0];
    const artist   = first.querySelector('[data-field="artist"]')?.value   || '';
    const album    = first.querySelector('[data-field="album"]')?.value    || '';
    const year     = first.querySelector('[data-field="year"]')?.value     || '';
    const coverUrl = first.querySelector('[data-field="coverUrl"]')?.value || '';
    for (let i = 1; i < rows.length; i++) {
      const aIn = rows[i].querySelector('[data-field="artist"]');
      const lIn = rows[i].querySelector('[data-field="album"]');
      const yIn = rows[i].querySelector('[data-field="year"]');
      const cIn = rows[i].querySelector('[data-field="coverUrl"]');
      if (aIn) { aIn.value = artist;   aIn.classList.remove('missing'); }
      if (lIn) { lIn.value = album;    lIn.classList.remove('missing'); }
      if (yIn) { yIn.value = year;     yIn.classList.remove('missing'); }
      if (cIn) { cIn.value = coverUrl; if (coverUrl) cIn.classList.remove('missing'); }
    }
  }

  async function _dsSaveFolderEdits(rowEl, folderId) {
    const folder  = _dsSession.folders[folderId];
    if (!folder) return;
    const saveBtn = rowEl.querySelector('.ds-save-btn');
    if (saveBtn) { saveBtn.disabled = true; saveBtn.textContent = UI.t('saving'); }
    try {
      const tableRows = rowEl.querySelectorAll('.ds-table tbody tr');
      let saved = 0;
      for (const tr of tableRows) {
        const songId = tr.dataset.songId;
        if (!songId) continue;
        const artist   = tr.querySelector('[data-field="artist"]')?.value?.trim()   || '';
        const album    = tr.querySelector('[data-field="album"]')?.value?.trim()    || '';
        const year     = tr.querySelector('[data-field="year"]')?.value?.trim()     || '';
        const track    = tr.querySelector('[data-field="track"]')?.value?.trim()    || '';
        const coverUrl = tr.querySelector('[data-field="coverUrl"]')?.value?.trim() || '';
        // Always write folderId so _loadAlbums can group this track into an album card,
        // and so the sync filter includes it (filter checks folderId || artist || album…)
        // manualAt is the LWW guard: prevents remote auto-enrichment from overwriting
        // manual edits during the 2-second push debounce window.
        const patch = { folderId, manualAt: Date.now() };
        if (artist)   patch.artist        = artist;
        if (album)    patch.album         = album;
        if (year)     patch.year          = year;
        if (track)    patch.track         = track;
        // thumbnailUrl is the stable, syncable field — thumbnailLink is the ephemeral Drive URL
        if (coverUrl && !coverUrl.startsWith('blob:')) patch.thumbnailUrl = coverUrl;
        if (Object.keys(patch).length > 0) {
          await DB.setMeta(songId, patch);
          saved++;
          if (artist)   tr.querySelector('[data-field="artist"]')?.classList.remove('missing');
          if (album)    tr.querySelector('[data-field="album"]')?.classList.remove('missing');
          if (year)     tr.querySelector('[data-field="year"]')?.classList.remove('missing');
          if (coverUrl) tr.querySelector('[data-field="coverUrl"]')?.classList.remove('missing');
          // Cache the cover as a local blob so it's available offline
          if (coverUrl && !coverUrl.startsWith('blob:')) {
            _cacheExternalCover(songId, coverUrl, true).catch(() => {});
          }

          // Update the in-memory session so re-renders show the saved values
          // (folder.songs is the source of truth for EP row rendering)
          const sessionSong = folder.songs?.find(s => s.id === songId);
          if (sessionSong) {
            if (artist)   { sessionSong.artist  = artist;   sessionSong.missingArtist = false; }
            if (album)    { sessionSong.album   = album;    sessionSong.missingAlbum  = false; }
            if (year)     { sessionSong.year    = year;     sessionSong.missingYear   = false; }
            if (track)    { sessionSong.track   = track; }
            if (coverUrl && !coverUrl.startsWith('blob:')) {
              sessionSong.thumbnailLink = coverUrl;
              sessionSong.missingCover  = false;
            }
          }

          // Propagate to Meta cache + Player queue → miniplayer updates instantly
          const livePatch = {};
          if (artist)                                livePatch.artist       = artist;
          if (album)                                 livePatch.album        = album;
          if (year)                                  livePatch.year         = year;
          if (coverUrl && !coverUrl.startsWith('blob:')) livePatch.thumbnailUrl = coverUrl;
          if (Object.keys(livePatch).length) _liveMetaUpdate([songId], livePatch);
        }
      }
      folder.attended = true;
      folder.status   = 'needs_attention';
      const dot = rowEl.querySelector('.ds-status-dot');
      if (dot) dot.className = 'ds-status-dot green';
      rowEl.classList.remove('ds-ignored');
      _dsUpdateCounters();
      await _dsSaveSession();
      if (typeof Sync !== 'undefined') Sync.push('metadata');
      if (_browseFolderId) _updateBrowseLegend(_browseFolderId);
      if (saveBtn) { saveBtn.textContent = UI.t('saved_ok'); setTimeout(() => { if(saveBtn){saveBtn.disabled=false;saveBtn.textContent=UI.t('save_btn');} }, 1800); }
      UI.showToast(`${saved} ${UI.t('lbl_songs_updated')}`);
    } catch (err) {
      console.error('[DeepScan] Save error:', err);
      if (saveBtn) { saveBtn.disabled = false; saveBtn.textContent = UI.t('save_btn'); }
      UI.showToast(UI.t('toast_save_error'), 'error');
    }
  }

  /* ── Tab switching ──────────────────────────────────────── */

  function _dsSwitchTab(tab) {
    document.querySelectorAll('.ds-tab').forEach(b => b.classList.toggle('active', b.dataset.dsTab === tab));
    document.querySelectorAll('.ds-tab-content').forEach(el => el.classList.toggle('active', el.id === 'ds-tab-' + tab));
    if (tab === 'artists') {
      // Reset toggle state when entering the artists tab
      _dsOnlyNoPhoto = false;
      document.getElementById('ds-toggle-no-photo')?.classList.remove('on');
      if (!_dsArtistsLoaded) _dsLoadArtists();
    }
  }

  /* ── Reset to originals ──────────────────────────────────── */

  async function _dsResetToOriginals() {
    if (_dsRunning) return; // block while scan is active

    // Collect all folder IDs tracked by the current session
    const allFolderIds = new Set([
      ...Object.keys(_dsSession?.folders        || {}),
      ...Object.keys(_dsSession?.completedList  || {}),
      ...Object.keys(_dsSession?.skippedList    || {}),
    ]);

    // Also include the selected folder even if no scan has run yet
    // (so Reset works immediately after "Send to scan", before pressing Start)
    if (_dsSession?.selectedFolderId) allFolderIds.add(_dsSession.selectedFolderId);

    if (allFolderIds.size === 0) return; // nothing to reset

    // Show confirmation dialog
    const confirmed = await _showDsResetDialog();
    if (!confirmed) return;

    // Disable button and show progress
    const resetBtn = document.getElementById('btn-ds-reset');
    const origHTML = resetBtn?.innerHTML;
    if (resetBtn) {
      resetBtn.disabled = true;
      resetBtn.textContent = UI.t('ds_resetting') || 'Restableciendo…';
    }

    try {
      // Get all metadata records, filter those belonging to tracked folders
      const allMeta = await DB.getAllMeta().catch(() => []);
      const toReset = allMeta.filter(m => m.folderId && allFolderIds.has(m.folderId));

      // Reset each song to virgin state (preserves starred, playCount, addedAt)
      // Also stamp skipAutoEnrich so opening the folder doesn't trigger MB/Discogs automatically.
      // Cleared by resetToVirgin when the user runs an explicit rescan.
      for (const m of toReset) {
        await DB.resetToVirgin(m.id).catch(() => {}); // estampa resetAt + skipAutoEnrich
        // Limpieza de sesión: sin esto, el cache en memoria seguía pintando el
        // cover viejo (Last.fm) durante toda la sesión aunque la DB ya estuviera virgen.
        if (typeof Meta !== 'undefined') Meta.revoke?.(m.id);
        _itemCache?.delete?.(m.id);
      }

      // Delete collection records for every tracked folder
      for (const folderId of allFolderIds) {
        await DB.deleteCollection(folderId).catch(() => {});
        // Remove from in-memory collection cache so UI updates immediately
        _collectionFolderIdsCache?.delete?.(folderId);
      }

      // Clear folder-level rescannedAt / manualAt from each tracked folder's own DB record.
      // The toReset filter above only finds SONG records (m.folderId is set).
      // Folder records themselves have m.id === folderId but no m.folderId, so they
      // are never touched by that loop — we must clear them explicitly here.
      for (const folderId of allFolderIds) {
        const folderRec = allMeta.find(m => m.id === folderId);
        if (folderRec && (folderRec.rescannedAt || folderRec.manualAt)) {
          delete folderRec.rescannedAt;
          delete folderRec.manualAt;
          await DB.bulkWriteMeta([folderRec]).catch(() => {});
        }
      }

      // Clear session lists — keep folder selection and settings
      if (_dsSession) {
        _dsSession.folders       = {};
        _dsSession.completedList = {};
        _dsSession.skippedList   = {};
        _dsSession.visited       = [];
        _dsSession.pendingQueue  = [];
        _dsSession.scannedFolders = 0;
        _dsSession.totalFolders   = 0;
        _dsSession.status         = 'idle';
        _dsSession.log            = [];
        // Force rescan mode so the next Start re-scans everything,
        // regardless of whether the Drive history was cleared successfully
        _dsSession.rescanMode    = 'rescan';
      }
      await _dsSaveSession();

      // Also remove these folders from the scan history so they are not
      // skipped on the next scan (rescanMode='skip' checks the history)
      try {
        const hist = await _dsLoadHistory();
        let histChanged = false;
        for (const folderId of allFolderIds) {
          if (hist.folders?.[folderId]) {
            delete hist.folders[folderId];
            histChanged = true;
          }
        }
        if (histChanged) await _dsSaveHistory();
      } catch (e) {
        console.warn('[DS] Could not clear scan history on reset:', e);
      }

      // Erase legend labels immediately for all reset folders
      allFolderIds.forEach(id => _eraseRescanLegend(id));

      // If the currently playing song was in the reset scope, clear its live gain.
      {
        const _ct = Player.getCurrentTrack?.();
        if (_ct && toReset.some(m => m.id === _ct.id)) {
          _normalizingSet.delete(_ct.id);
          Player.setNormalizerGain?.(1.0);
          _updateNormValueDisplay(null);
        }
      }

      // Push reset data to Drive so other devices see the virgin state
      if (typeof Sync !== 'undefined') {
        Sync.push('metadata');
        Sync.push('collections');
      }

      // Re-render the DS list area to reflect empty state
      _dsRenderAll();

    } finally {
      if (resetBtn) {
        resetBtn.disabled = false;
        if (origHTML) resetBtn.innerHTML = origHTML;
      }
    }
  }

  /**
   * Show the DS reset confirmation dialog.
   * Resolves true if confirmed, false if cancelled.
   */
  function _showDsResetDialog() {
    return new Promise(resolve => {
      const modal      = document.getElementById('ds-reset-dialog');
      const desc       = document.getElementById('ds-reset-desc');
      const confirmBtn = document.getElementById('btn-ds-reset-confirm');
      const cancelBtn  = document.getElementById('btn-ds-reset-cancel');
      const backdrop   = document.getElementById('ds-reset-backdrop');
      if (!modal) { resolve(false); return; }

      if (desc) desc.textContent = UI.t('ds_reset_confirm_body') || 'Reset all metadata for the scanned folders? This cannot be undone.';
      modal.style.display = 'flex';

      const finish = (result) => {
        modal.style.display = 'none';
        confirmBtn?.removeEventListener('click', onConfirm);
        cancelBtn?.removeEventListener('click',  onCancel);
        backdrop?.removeEventListener('click',   onCancel);
        resolve(result);
      };
      const onConfirm = () => finish(true);
      const onCancel  = () => finish(false);

      confirmBtn?.addEventListener('click', onConfirm, { once: true });
      cancelBtn?.addEventListener('click',  onCancel,  { once: true });
      backdrop?.addEventListener('click',   onCancel,  { once: true });
    });
  }

  /* ── Reset single DS row (context menu) ─────────────────── */

  async function onDsResetRow(item) {
    const folderId = item?.id || item?.folderId;
    if (!folderId || !_dsSession) return;

    // Show the same reset confirmation dialog
    const confirmed = await _showDsResetDialog();
    if (!confirmed) return;

    try {
      // Reset all songs in this folder AND every nested subfolder to virgin
      // state — antes solo tomaba los items con folderId === folderId (hijos
      // DIRECTOS); las subcarpetas (ej. carpetas de álbum dentro de la carpeta
      // de artista) quedaban intactas. Se arma el árbol con la metadata ya
      // cacheada localmente (el Deep Scan la pobló al recorrerla): un id
      // cuenta como "carpeta" si algún otro registro lo tiene como folderId
      // (o sea, tiene hijos), y se recorre recursivamente (BFS).
      // Also stamp skipAutoEnrich so opening the folder doesn't trigger MB/Discogs automatically.
      // Cleared by resetToVirgin when the user runs an explicit rescan.
      const allMeta = await DB.getAllMeta().catch(() => []);
      const childrenByParent = new Map();
      for (const m of allMeta) {
        if (!m.folderId) continue;
        if (!childrenByParent.has(m.folderId)) childrenByParent.set(m.folderId, []);
        childrenByParent.get(m.folderId).push(m);
      }
      const songs = [];
      const visitedFolders = new Set([folderId]);
      const frontier = [folderId];
      while (frontier.length) {
        const current = frontier.shift();
        for (const c of (childrenByParent.get(current) || [])) {
          songs.push(c);
          if (childrenByParent.has(c.id) && !visitedFolders.has(c.id)) {
            visitedFolders.add(c.id);
            frontier.push(c.id);
          }
        }
      }
      for (const m of songs) {
        await DB.resetToVirgin(m.id).catch(() => {}); // estampa resetAt + skipAutoEnrich
        if (typeof Meta !== 'undefined') Meta.revoke?.(m.id);
        _itemCache?.delete?.(m.id);
      }

      // Clear folder-level rescannedAt / manualAt from the folder's own DB record
      // (setMeta strips nulls so we need bulkWriteMeta for a direct put without those fields)
      // — ahora para folderId Y todas sus subcarpetas (visitedFolders).
      const folderRecsToClear = [];
      for (const fid of visitedFolders) {
        const rec = allMeta.find(m => m.id === fid);
        if (rec && (rec.rescannedAt || rec.manualAt)) {
          delete rec.rescannedAt;
          delete rec.manualAt;
          folderRecsToClear.push(rec);
        }
      }
      if (folderRecsToClear.length) await DB.bulkWriteMeta(folderRecsToClear).catch(() => {});

      // Delete collection record if it exists — folderId y subcarpetas
      for (const fid of visitedFolders) {
        await DB.deleteCollection(fid).catch(() => {});
        _collectionFolderIdsCache?.delete?.(fid);
      }
      if (typeof Sync !== 'undefined') {
        Sync.push('metadata');    // FIX: el reset por fila no pusheaba metadata —
        Sync.push('collections'); // el enrichment viejo volvía desde Drive
      }

      // Clear coverUrl from whichever session list holds this folder
      const sessionFolder = _dsSession.folders?.[folderId]
                         || _dsSession.completedList?.[folderId]
                         || _dsSession.skippedList?.[folderId];

      if (sessionFolder) {
        delete sessionFolder.coverUrl;
        // Clear song-level thumbnailLink/coverUrl from the session songs array
        if (Array.isArray(sessionFolder.songs)) {
          for (const s of sessionFolder.songs) {
            delete s.thumbnailLink;
            delete s.coverUrl;
            delete s.artist;
            delete s.album;
            delete s.year;
          }
        }
      }

      await _dsSaveSession();

      // Rebuild the row in-place so it reflects cleared state
      const oldRow = document.querySelector(`.ds-folder-row[data-folder-id="${CSS.escape(folderId)}"]`);
      if (oldRow && sessionFolder) {
        const isSimple = !Array.isArray(sessionFolder.songs);
        const newRow   = isSimple
          ? _dsBuildSimpleRow(sessionFolder, _dsSession.completedList?.[folderId] ? 'green' : 'yellow')
          : _dsBuildFolderRow(sessionFolder);
        oldRow.parentNode.replaceChild(newRow, oldRow);
      }

      // Erase legend labels immediately — no need to wait for next folder open
      _eraseRescanLegend(folderId);

    } catch (err) {
      console.warn('[DS] onDsResetRow failed:', err);
    }
  }

  /* ── Remove from DS list (context menu) ─────────────────── */

  function onDsRemoveFromList(item) {
    const folderId = item?.id || item?.folderId;
    if (!folderId || !_dsSession) return;

    // Remove from whichever list holds this folder
    if (_dsSession.folders)       delete _dsSession.folders[folderId];
    if (_dsSession.completedList) delete _dsSession.completedList[folderId];
    if (_dsSession.skippedList)   delete _dsSession.skippedList[folderId];

    // Remove the DOM row from any visible DS list
    const row = document.querySelector(`.ds-folder-row[data-folder-id="${CSS.escape(folderId)}"]`);
    if (row) row.remove();

    _dsSaveSession();
    _dsUpdateCounters();
  }

  /* ── Artistas tab ───────────────────────────────────────── */

  async function _dsLoadArtists() {
    _dsArtistsLoaded = true;
    const grid = document.getElementById('ds-artists-grid');
    if (!grid) return;
    grid.innerHTML = `<div class="ds-attention-empty" style="grid-column:1/-1">${UI.t('ds_loading_artists')}</div>`;

    try {
      // Extract unique artists from metadata.
      // When the artist field contains multiple names separated by ";" only the first is used.
      const all = await DB.getAllMetaLight().catch(() => []);
      const artistMap = new Map(); // lowercase key → display name (first occurrence wins)
      for (const m of all) {
        if (!m.artist) continue;
        const name = m.artist.split(';')[0].trim();
        if (!name) continue;
        const key = name.toLowerCase();
        if (!artistMap.has(key)) artistMap.set(key, name);
      }

      if (artistMap.size === 0) {
        grid.innerHTML = `<div class="ds-attention-empty" style="grid-column:1/-1">${UI.t('ds_no_artists')}</div>`;
        return;
      }

      // Build combined photo map:
      //   1. Auto-fetched via Last.fm / TheAudioDB (stored under 'artistImages')
      //   2. Manually set by user in this tool (stored under 'ds_artistPhotos')
      //   Manual entries override auto-fetched ones.
      const autoPhotos   = (await DB.getState('artistImages').catch(() => null))    || {};
      const manualPhotos = (await DB.getState('ds_artistPhotos').catch(() => null)) || {};
      // Merge: manual takes priority; skip null/undefined auto entries
      const photoMap = {};
      for (const [key] of artistMap) {
        const manual = manualPhotos[key];
        const auto   = autoPhotos[key];
        if (manual)      photoMap[key] = manual;
        else if (auto)   photoMap[key] = auto;
        // else: no photo
      }

      const artists = [...artistMap.entries()].sort((a, b) => a[0].localeCompare(b[0]));
      _dsRenderArtists(artists, photoMap);
    } catch (err) {
      console.error('[DS Artists]', err);
      if (grid) grid.innerHTML = `<div class="ds-attention-empty" style="grid-column:1/-1">${UI.t('ds_error_artists')}</div>`;
    }
  }

  function _dsRenderArtists(artists, photoMap) {
    const grid = document.getElementById('ds-artists-grid');
    if (!grid) return;
    grid.innerHTML = '';

    const withPhoto  = artists.filter(([k]) => photoMap[k]);
    const withoutPhoto = artists.filter(([k]) => !photoMap[k]);

    // Update counters
    _dsSetCounter('ds-art-con',   withPhoto.length);
    _dsSetCounter('ds-art-sin',   withoutPhoto.length);
    _dsSetCounter('ds-art-total', artists.length);

    const filtered = _dsOnlyNoPhoto ? withoutPhoto : artists;

    if (filtered.length === 0) {
      grid.innerHTML = `<div class="ds-attention-empty" style="grid-column:1/-1">${UI.t('ds_all_have_photo')}</div>`;
      return;
    }

    // Wire search input (once — idempotent via data attribute)
    const searchInput = document.getElementById('ds-artists-search');
    if (searchInput && !searchInput.dataset.wired) {
      searchInput.dataset.wired = '1';
      searchInput.addEventListener('input', () => {
        const q = norm(searchInput.value);
        grid.querySelectorAll('.ds-artist-card').forEach(c => {
          c.style.display = (!q || c.dataset.artistKey.includes(q)) ? '' : 'none';
        });
        const clearBtn = document.getElementById('btn-ds-search-clear');
        if (clearBtn) clearBtn.style.display = searchInput.value ? '' : 'none';
      });
      const dsClearBtn = document.getElementById('btn-ds-search-clear');
      dsClearBtn?.addEventListener('click', () => {
        searchInput.value = '';
        searchInput.focus();
        dsClearBtn.style.display = 'none';
        grid.querySelectorAll('.ds-artist-card').forEach(c => { c.style.display = ''; });
      });
    }
    // Clear any previous search when artists are re-rendered
    if (searchInput) { searchInput.value = ''; }
    const _dsClearBtnReset = document.getElementById('btn-ds-search-clear');
    if (_dsClearBtnReset) _dsClearBtnReset.style.display = 'none';

    for (const [key, name] of filtered) {
      const url = photoMap[key] || '';
      const initials = name.split(/\s+/).map(w => w[0]).join('').slice(0,2).toUpperCase();

      const card = document.createElement('div');
      card.className = 'ds-artist-card';
      card.dataset.artistKey = key;
      card.dataset.currentUrl = url;

      // Avatar: show image if available, always keep initials as fallback
      const avatarInner = url
        ? `<img src="${_escHtml(url)}" alt="" onerror="this.style.display='none';this.nextElementSibling.style.display=''"><span style="display:none">${_escHtml(initials)}</span>`
        : `<span>${_escHtml(initials)}</span>`;

      const urlBtnTitle = url ? UI.t('ds_edit_artist_url') : UI.t('ds_add_artist_url');
      card.innerHTML = `
        <div class="ds-artist-avatar">${avatarInner}</div>
        <span class="ds-artist-name" title="${_escHtml(name)}">${_escHtml(name)}</span>
        <button class="ds-artist-url-btn${url ? ' has-url' : ''}" title="${_escHtml(urlBtnTitle)}">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M3.9 12c0-1.71 1.39-3.1 3.1-3.1h4V7H7c-2.76 0-5 2.24-5 5s2.24 5 5 5h4v-1.9H7c-1.71 0-3.1-1.39-3.1-3.1zM8 13h8v-2H8v2zm9-6h-4v1.9h4c1.71 0 3.1 1.39 3.1 3.1s-1.39 3.1-3.1 3.1h-4V17h4c2.76 0 5-2.24 5-5s-2.24-5-5-5z"/></svg>
        </button>`;

      card.querySelector('.ds-artist-url-btn').addEventListener('click', (e) => {
        e.stopPropagation();
        _dsOpenArtistUrlModal(key, name, card.dataset.currentUrl);
      });

      grid.appendChild(card);
    }
  }

  /* ── Artist URL modal ────────────────────────────────────── */

  let _dsArtistUrlKey  = null;
  let _dsArtistUrlName = null;

  function _dsOpenArtistUrlModal(key, name, currentUrl) {
    _dsArtistUrlKey  = key;
    _dsArtistUrlName = name;
    const titleEl = document.getElementById('ds-artist-url-modal-title');
    const nameEl  = document.getElementById('ds-artist-url-modal-name');
    const input   = document.getElementById('ds-artist-url-input');
    if (titleEl) titleEl.textContent = UI.t('ds_artist_url_title');
    if (nameEl)  nameEl.textContent  = name;
    if (input)   input.value         = currentUrl || '';
    document.getElementById('ds-artist-url-modal').style.display = 'flex';
    setTimeout(() => input?.select(), 60);
  }

  async function _dsSaveArtistUrl() {
    const key    = _dsArtistUrlKey;
    const name   = _dsArtistUrlName;
    if (!key) return;
    const input   = document.getElementById('ds-artist-url-input');
    const newUrl  = (input?.value || '').trim();
    const saveBtn = document.getElementById('btn-ds-artist-url-save');
    if (saveBtn) saveBtn.disabled = true;
    try {
      const manual = await DB.getState('ds_artistPhotos').catch(() => ({})) || {};
      if (newUrl) { manual[key] = newUrl; } else { delete manual[key]; }
      await DB.setState('ds_artistPhotos', manual);

      const auto = await DB.getState('artistImages').catch(() => ({})) || {};
      if (newUrl) { auto[key] = newUrl; } else if (key in auto) { auto[key] = null; }
      await DB.setState('artistImages', auto);

      // Update the card avatar + button state in the grid
      const grid = document.getElementById('ds-artists-grid');
      const card = grid?.querySelector(`.ds-artist-card[data-artist-key="${CSS.escape(key)}"]`);
      if (card) {
        card.dataset.currentUrl = newUrl;
        const initials = name.split(/\s+/).map(w => w[0]).join('').slice(0,2).toUpperCase();
        const avatar = card.querySelector('.ds-artist-avatar');
        if (avatar) {
          avatar.innerHTML = newUrl
            ? `<img src="${_escHtml(newUrl)}" alt="" onerror="this.style.display='none';this.nextElementSibling.style.display=''"><span style="display:none">${_escHtml(initials)}</span>`
            : `<span>${_escHtml(initials)}</span>`;
        }
        const urlBtn = card.querySelector('.ds-artist-url-btn');
        if (urlBtn) {
          urlBtn.classList.toggle('has-url', !!newUrl);
          urlBtn.title = newUrl ? UI.t('ds_edit_artist_url') : UI.t('ds_add_artist_url');
        }
      }

      // Recount
      const allCards = [...(grid?.querySelectorAll('.ds-artist-card') || [])];
      const withPhotoCount = allCards.filter(c => {
        const img = c.querySelector('.ds-artist-avatar img');
        return img && img.src && img.style.display !== 'none';
      }).length;
      _dsSetCounter('ds-art-con',   withPhotoCount);
      _dsSetCounter('ds-art-sin',   allCards.length - withPhotoCount);
      _dsSetCounter('ds-art-total', allCards.length);

      UI.showToast(newUrl ? UI.t('toast_photo_saved') : UI.t('toast_photo_deleted'));
      _dsCloseModal('ds-artist-url-modal');
      _dsArtistUrlKey  = null;
      _dsArtistUrlName = null;
    } catch (err) {
      console.error('[DS] Save artist photo error:', err);
      UI.showToast(UI.t('toast_save_error'), 'error');
    }
    if (saveBtn) saveBtn.disabled = false;
  }

  /**
   * Background Last.fm thumbnail enrichment for the Library.
   * For each album folder that has artist+album
   * metadata but no thumbnailUrl, fetches a cover URL from Last.fm and stores
   * it so the album grid can show the image without the user entering each album.
   * Also triggers a metadata sync push so the URLs reach other devices.
   *
   * De-duplication:
   *   • In-memory: Lastfm module caches by "artist::album" → 1 request per unique album
   *   • Cross-session: once thumbnailUrl is in DB, song is excluded from candidates
   */
  // Max Last.fm album lookups per session (avoids flooding the API on first run).
  // Albums already tried (lfmThumbTried=true in DB) are skipped regardless of this cap.
  const LFM_THUMB_SESSION_CAP = 80;
  let _lfmThumbRunning = false; // guard: only one instance at a time

  async function _lfmThumbLibrary() {
    if (typeof Lastfm === 'undefined') return;
    if (_lfmThumbRunning) return; // already in progress — skip silently
    _lfmThumbRunning = true;

    try {
      const all = await DB.getAllMeta().catch(() => []);

      // Build one entry per folder: pick the most-common artist+album for the lookup.
      // Skip folders where:
      //   • any song already has thumbnailUrl (cover already resolved), OR
      //   • any song has lfmThumbTried=true (already attempted this session or previously)
      const folderData = new Map();
      for (const m of all) {
        if (!m.folderId || !m.artist || !m.album) continue;
        if (!folderData.has(m.folderId)) {
          folderData.set(m.folderId, {
            artistCounts: new Map(), albumCounts: new Map(),
            songIds: [], skip: false, repId: null,
          });
        }
        const f = folderData.get(m.folderId);
        if (f.skip) continue;
        // Skip only when cover is already a stable persistent URL.
        // Expired Drive thumbnailLinks (lh*.googleusercontent.com) and blob: URLs
        // must not block the Last.fm retry — treat them as "no cover".
        if (_isStableCoverUrl(m.thumbnailUrl) || m.lfmThumbTried) { f.skip = true; continue; }
        f.artistCounts.set(m.artist, (f.artistCounts.get(m.artist) || 0) + 1);
        f.albumCounts.set(m.album,   (f.albumCounts.get(m.album)   || 0) + 1);
        f.songIds.push(m.id);
        if (!f.repId) f.repId = m.id;
      }

      const _top = map => map.size > 0
        ? [...map.entries()].sort((a, b) => b[1] - a[1])[0][0]
        : null;

      const candidates = [];
      for (const [, f] of folderData) {
        if (f.skip || f.songIds.length === 0) continue;
        const artist = _top(f.artistCounts);
        const album  = _top(f.albumCounts);
        if (artist && album) candidates.push({ artist, album, songIds: f.songIds, repId: f.repId });
      }

      if (candidates.length === 0) return;
      const toTry = candidates.slice(0, LFM_THUMB_SESSION_CAP);
      console.log(`[LastFm] Thumbnail enrichment: ${toTry.length} albums to try…`);

      let fetched = 0;
      for (const { artist, album, songIds, repId } of toTry) {
        if (!Auth.getValidToken()) break;
        try {
          const url = await Lastfm.fetchCover(artist, album);
          if (repId) DB.setMeta(repId, { lfmThumbTried: true }).catch(() => {});
          if (!url) continue;
          // Only write to songs that don't have a manually-set cover
          await Promise.all(songIds.map(async id => {
            try {
              const sm = await DB.getMeta(id);
              if ((sm?.manualAt || 0) > 0) return; // respect manual cover
              if (sm?.coverBlob) return;             // respect ID3 embedded art
              if (sm?.skipAutoEnrich) return;        // item reseteado — sin auto-enrichment
              await DB.setMeta(id, { thumbnailUrl: url });
            } catch (_) {}
          }));
          fetched++;
        } catch (_) {}
        await new Promise(r => setTimeout(r, 150));
      }

      if (fetched > 0) {
        console.log(`[LastFm] Thumbnail enrichment: covers found for ${fetched} albums.`);
        if (typeof Sync !== 'undefined') Sync.push('metadata');
        if (!_libInDetail) {
          if (_currentLibTab === 'albums')  _loadAlbums();
          if (_currentLibTab === 'artists') _loadArtists();
        }
      }
    } finally {
      _lfmThumbRunning = false; // always release the lock, even on error
    }
  }

  /**
   * Infer and persist album metadata for a batch of audio files in the same folder.
   * @returns {number} count of files patched
   */
  async function _inferAlbumMeta(albumName, artistName, audioFiles, imageFiles) {
    // ── Find the best cover for this folder ─────────────────
    let coverUrl = null;

    // 1. Prefer a cover/folder/artwork image file in the folder
    const COVER_RE = /^(cover|folder|artwork|front|album)\./i;
    const IMAGE_EXT = /\.(jpg|jpeg|png|webp)$/i;
    const coverFile = imageFiles.find(f => COVER_RE.test(f.name) && IMAGE_EXT.test(f.name))
                   || imageFiles.find(f => IMAGE_EXT.test(f.name));
    if (coverFile?.thumbnailLink) coverUrl = coverFile.thumbnailLink;

    // 2. Most common thumbnailLink among audio files
    //    (happens when Drive generates artwork from embedded ID3 album art)
    if (!coverUrl) {
      const thumbs = audioFiles.map(f => f.thumbnailUrl).filter(Boolean);
      if (thumbs.length > 0) {
        const freq = new Map();
        for (const t of thumbs) freq.set(t, (freq.get(t) || 0) + 1);
        const best = [...freq.entries()].sort((a, b) => b[1] - a[1])[0];
        if (best) coverUrl = best[0];
      }
    }

    // 3. Fall back to any thumbnailUrl already stored in DB for songs in this folder
    if (!coverUrl) {
      for (const f of audioFiles) {
        const m = await DB.getMeta(f.id).catch(() => null);
        if (m?.thumbnailUrl) { coverUrl = m.thumbnailUrl; break; }
      }
    }

    // ── Determine artist label ───────────────────────────────
    // Only use parentName as artist if it's not the root folder
    const inferredArtist = (artistName && artistName !== CONFIG.ROOT_FOLDER_NAME)
      ? artistName
      : '';

    // ── Patch DB for each file ───────────────────────────────
    let count = 0;
    for (const file of audioFiles) {
      const existing = await DB.getMeta(file.id).catch(() => null);

      const patch = {};
      // Never overwrite values that were already enriched (ID3 / Last.fm / AudD),
      // and never overwrite fields the user manually edited (manualAt guard).
      const inferManual = (existing?.manualAt || 0) > 0;
      if (!existing?.album  && albumName      && !inferManual) patch.album  = albumName;
      // Only write inferred (folder-name) artist if there is no real artist yet.
      // Mark it so soft scan / ID3 enrichment can overwrite it with the real value.
      if (!existing?.artist && inferredArtist && !inferManual) {
        patch.artist           = inferredArtist;
        patch.artistInferred   = true;   // flag: came from folder name, not ID3/MB/Last.fm
      }
      // Only persist STABLE external URLs (MB, Last.fm, AudD, CAA…).
      // Drive thumbnailLinks (lh*.googleusercontent.com) expire in hours and are
      // worthless on other devices — storing them would block _lfmThumbLibrary from
      // ever retrying the album with a real, permanent cover URL.
      if (!existing?.thumbnailUrl && _isStableCoverUrl(coverUrl)) patch.thumbnailUrl = coverUrl;

      // Always ensure basic file info is present so the song is playable from Library
      if (!existing?.name)        patch.name        = file.name;
      if (!existing?.displayName) patch.displayName = file.displayName || cleanTitle(file.name);
      if (!existing?.folderId)    patch.folderId    = file.parents?.[0] || null;
      // Persist mimeType so format badge works without re-scanning Drive
      if (!existing?.mimeType && file.mimeType) patch.mimeType = file.mimeType;

      if (Object.keys(patch).length > 0) {
        await DB.setMeta(file.id, { id: file.id, ...patch });
        count++;
      }

      // Keep item in the in-memory cache so it's clickable from Library
      _cacheItem({
        ...file,
        folderId:    file.parents?.[0] || null,
        artist:      (existing?.artist || patch.artist || ''),
        album:       (existing?.album  || patch.album  || ''),
        thumbnailUrl:(existing?.thumbnailUrl || patch.thumbnailUrl || null),
      });
    }

    // Live-update the album card in the library while the scan is running.
    // This works even when coverUrl is an unstable Drive thumbnailLink — it
    // gives immediate visual feedback for the current session without persisting
    // the URL (stable URLs were already written to DB above and will survive reload).
    if (coverUrl && !_libInDetail && _currentLibTab === 'albums') {
      const fId = audioFiles[0]?.parents?.[0];
      if (fId) _updateAlbumCardCover(fId, coverUrl);
    }

    // NOTE: Sync.push('metadata') is NOT called here.
    // _inferAlbumMeta is called in a loop (BFS scan, rescan) and pushing per-folder
    // would saturate the debounce queue, causing one full metadata write per folder.
    // The caller (_fullLibraryRefresh) issues a single push after
    // the entire loop completes.
    return count;
  }

  /* ── Soft scan ───────────────────────────────────────────────
   * Lightweight ID3-only enrichment fired when the user opens a folder in browse.
   * Rules:
   *  • Skip if folder has rescannedAt (manual rescan already done)
   *  • Skip if any song in the folder has manualAt > 0 (manual edits present)
   *  • Only reads ID3 tags — no MusicBrainz / Last.fm / AudD calls
   *  • Only patches songs that are still missing artist, album, or cover
   *  • Runs fire-and-forget in background; yields between files to avoid blocking
   * ─────────────────────────────────────────────────────────── */

  /**
   * @param {string}   folderId
   * @param {Object[]} files  — audio file objects from Drive.listFolderAll
   */
  async function _softScanFolder(folderId, files) {
    if (!folderId || !files || files.length === 0) return;
    if (typeof Meta === 'undefined' || typeof Drive === 'undefined') return;

    try {
      // Guard 1: folder already rescanned OR manually edited at folder level → authoritative data exists
      const folderMeta = await DB.getMeta(folderId).catch(() => null);
      if (folderMeta?.rescannedAt || folderMeta?.manualAt) return;

      // Guard 2: build existing DB meta map
      const allMeta     = await DB.getAllMeta();
      const folderIdSet = new Set(files.map(f => f.id));

      // Build a quick lookup of existing DB meta for this folder's songs
      const existingMap = new Map();
      for (const m of allMeta) {
        if (folderIdSet.has(m.id)) existingMap.set(m.id, m);
      }

      // Capture the currently-playing song ID so we can move it to the front
      // of the candidates list if it's already a legitimate scan candidate.
      // We do NOT force-include it when softScannedAt is set — that would trigger
      // a redundant 1 MB download that competes with the audio stream.
      const currentTrackId = (typeof Player !== 'undefined') ? Player.getCurrentTrack()?.id : null;

      // Candidates: any file not yet soft-scanned AND not manually edited.
      // We intentionally ignore whether artist/album is already set — folder-name
      // inference (artistInferred) and stale data need to be replaced by real ID3.
      // rescannedAt = full manual rescan already done → skip (has authoritative data).
      // softScannedAt = already read real ID3 in a previous session → skip,
      //   UNLESS the record still carries a stale external cover URL that needs clearing.
      const candidates = files.filter(f => {
        const m = existingMap.get(f.id);
        if (!m) return true;                   // no data at all
        if (m.manualAt)     return false;      // user manually edited → never touch
        if (m.rescannedAt)  return false;      // full rescan done → authoritative
        if (m.softScannedAt) {
          // Fix C1 (bucle infinito): re-scan SOLO si quedó una URL VOLÁTIL
          // (googleusercontent caducada de versiones viejas). Las URLs estables
          // de enriquecimiento (Last.fm/CAA/AudD) son legítimas — tratarlas como
          // "stale" creaba el ciclo perpetuo: descargar 1MB → borrar URL →
          // re-enriquecer → volver a descargar en la próxima apertura…
          const staleUrl =
            (m.thumbnailUrl && m.thumbnailUrl !== 'id3' &&
             !m.thumbnailUrl.startsWith('blob:') && !_isStableCoverUrl(m.thumbnailUrl)) ||
            (m.coverUrl && !m.coverUrl.startsWith('blob:') && !_isStableCoverUrl(m.coverUrl));
          return !!staleUrl;                  // re-scan only if volatile URL present
        }
        return true;                           // anything else: scan to get real ID3
      });

      // Always scan the currently-playing song first so its metadata appears in the
      // browse row immediately — even before the rest of the folder is processed.
      if (currentTrackId) {
        const playingIdx = candidates.findIndex(f => f.id === currentTrackId);
        if (playingIdx > 0) {
          const [playing] = candidates.splice(playingIdx, 1);
          candidates.unshift(playing);
        }
      }

      if (candidates.length === 0) return;

      console.log(`[SoftScan] ${folderId}: scanning ${candidates.length} candidates`);
      let patched = 0;

      // Live artist set for real-time chip update — seed with artists already in DB
      const liveArtistSet = new Set();
      existingMap.forEach(m => { if (m.artist && !m.artistInferred) liveArtistSet.add(m.artist.split(';')[0].trim().toLowerCase()); });
      const inBrowse = () => _browseFolderId === folderId;

      for (const file of candidates) {
        // Show "Leyendo…" on this row immediately so the user sees progress one by one
        if (inBrowse()) UI.markBrowseSongScanning(file.id);

        try {
          // Fresh DB read — _onBlobReady may have written coverBlob to DB after
          // existingMap was built.  A stale map entry would make coverBlobToUse = null
          // and incorrectly clear a cover that was just stored by a concurrent parse.
          const existing = await DB.getMeta(file.id).catch(() => null) ?? existingMap.get(file.id) ?? null;

          // Secondary race-condition guard: manualAt / rescannedAt may have been written
          // to DB AFTER existingMap was built (e.g. user edited a track while the folder
          // was already open and the soft scan was in progress).  The candidates filter
          // used the stale snapshot and included this track; the fresh read above now
          // shows the true state.  Do NOT scan or overwrite — just clear the "Leyendo…"
          // indicator and apply whatever is already in DB to the DOM row.
          if ((existing?.manualAt || 0) > 0 || (existing?.rescannedAt || 0) > 0) {
            if (inBrowse()) {
              UI.updateBrowseSongMeta(file.id,
                existing?.artist      || null,
                existing?.album       || null,
                existing?.displayName || null);
              // Paint cover from DB if row doesn't have one yet
              const _rg  = document.querySelector(`#screen-browse .song-row[data-id="${CSS.escape(file.id)}"]`);
              if (_rg && !_rg.querySelector('.song-thumb img')) {
                const _mu = ((existing?.manualAt || 0) > 0)
                  && existing?.thumbnailUrl
                  && !existing.thumbnailUrl.startsWith('blob:')
                  && existing.thumbnailUrl !== 'id3'
                  ? existing.thumbnailUrl : null;
                const _cu = _mu
                  || (existing?.coverBlob && typeof Meta !== 'undefined'
                      ? Meta.injectCover(file.id, existing.coverBlob) : null)
                  || existing?.coverUrl || existing?.thumbnailUrl || null;
                if (_cu) _updateRowThumbnail(file.id, _cu, existing?.thumbnailUrl === 'id3');
              }
            }
            continue;
          }

          // Use cached blob (from prior play) or fetch just the first 256 KB
          let blob = await DB.getCachedBlob(file.id).catch(() => null);
          if (!blob) blob = await Drive.downloadFileHead(file.id, 1024 * 1024).catch(() => null);

          if (!blob) {
            if (inBrowse()) UI.updateBrowseSongMeta(file.id, existing?.artist || null, existing?.album || null, null);
            continue;
          }

          const parsed = await Meta.parse(file.id, blob).catch(() => null);

          if (!parsed) {
            if (inBrowse()) UI.updateBrowseSongMeta(file.id, existing?.artist || null, existing?.album || null, null);
            continue;
          }

          // Full ID3 reset: replace ALL metadata with what the ID3 tag says.
          // null = "not in ID3" and MUST overwrite stale inferred values, external URLs, etc.
          // Guards (manualAt / rescannedAt) were already filtered out above — these items
          // are never in the candidates list, so we never touch manually-edited songs.
          //
          // Cover: always replace, including clearing external URLs (Last.fm / AudD).
          //   • ID3 has cover  → coverBlob = blob, thumbnailUrl = 'id3', coverUrl = null
          //   • ID3 has no cover → coverBlob = null, thumbnailUrl = null, coverUrl = null
          //
          // We use DB.bulkWriteMeta (direct IndexedDB put) instead of DB.setMeta because
          // setMeta strips null values before merging — that would leave stale URLs intact.
          // By spreading existing first and then the patch, null values are stored literally
          // and overwrite the old data.
          // coverBlob priority:
          //   1. parsed.coverBlob — fresh extraction from the audio blob (best case)
          //   2. existing.coverBlob — blob already in DB from a previous full play/parse.
          //      Meta.parse returns from in-memory cache on cache-hits and strips coverBlob
          //      before caching, so parsed.coverBlob is undefined on a cache-hit even when
          //      the file does have a cover. Falling back to existing.coverBlob prevents
          //      incorrectly clearing a valid blob that was saved in a prior session.
          //   3. null — file genuinely has no embedded cover (or was never fully parsed)
          const coverBlobToUse = parsed.coverBlob ?? existing?.coverBlob ?? null;

          const patch = {
            softScannedAt:  Date.now(),
            displayName:    parsed.title  || null,
            artist:         parsed.artist || null,
            artistInferred: !parsed.artist,
            album:          parsed.album  || null,
            year:           parsed.year   || null,
            coverBlob:      coverBlobToUse,
            thumbnailUrl:   coverBlobToUse ? 'id3' : null,
            coverUrl:       null,
          };

          const newArtist  = patch.artist      ?? null;
          const newAlbum   = patch.album        ?? null;
          const newDisplay = patch.displayName  ?? null;

          // Direct put so null values actually clear existing fields in IndexedDB.
          await DB.bulkWriteMeta([{ ...(existing || {}), ...patch, id: file.id }]);
          // skipDbPersist=true: bulkWriteMeta just wrote a definitive record — _cacheItem
          // must NOT call DB.setMeta afterward (it would re-write file.thumbnailLink/thumbnailUrl
          // and undo the null we just stored).
          // thumbnailUrl is explicitly set to patch.thumbnailUrl (null or 'id3') so the
          // in-memory item reflects the authoritative post-scan state.
          _cacheItem({ ...file, folderId,
            thumbnailUrl: patch.thumbnailUrl,
            ...(newArtist  ? { artist:      newArtist  } : {}),
            ...(newAlbum   ? { album:       newAlbum   } : {}),
            ...(newDisplay ? { displayName: newDisplay } : {}),
          }, true);
          patched++;

          // Update visible Browse row immediately — title, artist · album + cover
          if (inBrowse()) {
            UI.updateBrowseSongMeta(file.id, newArtist, newAlbum, newDisplay);
            if (patch.coverBlob && typeof Meta !== 'undefined') {
              // Paint cover immediately. Meta.injectCover reuses the cached blob URL when
              // available (avoiding a duplicate createObjectURL call) or creates a new one.
              const coverUrl = Meta.injectCover(file.id, patch.coverBlob);
              if (coverUrl) _updateRowThumbnail(file.id, coverUrl, true);
            } else {
              // File has no embedded cover — clear any stale external URL from the DOM.
              // Also purge the Meta in-memory cache so _prefetchAndApplyFolderCovers
              // Pass 1 doesn't re-inject an old blob URL for this song.
              //
              // Race-condition guard: if the DOM img already carries data-cover-src='id3',
              // a concurrent _onBlobReady (or prior scan pass) confirmed this file DOES
              // have an embedded cover — our parsed.coverBlob came back null only because
              // Meta.parse returned from cache (coverBlob is always stripped from cache).
              // Don't revoke or clear in that case; the cover is still valid.
              const _eid = CSS.escape(file.id);
              const _row = document.querySelector(`#screen-browse .song-row[data-id="${_eid}"]`);
              const _img = _row?.querySelector('.song-thumb img');
              if (_img?.dataset.coverSrc !== 'id3') {
                if (typeof Meta !== 'undefined') Meta.revoke(file.id);
                if (_img) {
                  // Restore placeholder — _rowHasCover will now return false for this song
                  const _ph = document.createElement('div');
                  _ph.className = 'thumb-placeholder';
                  _img.replaceWith(_ph);
                }
              }
            }
          }

          // Update live artist set and chip in real-time
          if (newArtist) {
            liveArtistSet.add(newArtist.split(';')[0].trim().toLowerCase());
            if (inBrowse()) {
              const chipType = liveArtistSet.size > 3 ? 'collection' : 'album';
              UI.updateBrowseHeaderChip(chipType);
            }
          }

        } catch (_) {
          const fallback = existingMap.get(file.id) || null;
          if (inBrowse()) UI.updateBrowseSongMeta(file.id, fallback?.artist || null, fallback?.album || null, null);
        }

        // Yield between files — soft scan must never disrupt playback.
        // Skip the delay for the currently-playing song (already at position 0)
        // so its metadata appears in the browse row without any extra wait.
        if (file.id !== currentTrackId) {
          await new Promise(r => setTimeout(r, 50));
        }
      }

      if (patched === 0) return;
      console.log(`[SoftScan] ${folderId}: patched ${patched} file(s)`);

      // Re-apply cover thumbnails to the visible Browse rows.
      // _prefetchAndApplyFolderCovers ran before soft scan started, so any coverBlob
      // that was just extracted and saved to DB was missed. Re-run (non-force) so
      // those covers appear immediately without needing to re-enter the folder.
      if (_browseFolderId === folderId && _browseFiles.length > 0) {
        _prefetchAndApplyFolderCovers(folderId, _browseFiles, false).catch(() => {});
      }

      // Rebuild collection cache — new artist data may change classification.
      // _refreshCollectionCache now auto-refreshes the Collections tab if new IDs appear.
      await _refreshCollectionCache().catch(() => {});

      // Confirm final chip state based on authoritative cache (post-scan)
      if (inBrowse()) {
        const finalType = _collectionFolderIdsCache?.has(folderId) ? 'collection' : 'album';
        UI.updateBrowseHeaderChip(finalType);
      }

      // Refresh visible library tab if open (not in a detail view)
      if (!_libInDetail) {
        if (_currentLibTab === 'albums')  _loadAlbums();
        if (_currentLibTab === 'artists') _loadArtists();
        // Collections tab is handled by _refreshCollectionCache above when new IDs appear
      }

      // Sync new metadata to other devices
      if (typeof Sync !== 'undefined') Sync.push('metadata');
    } catch (err) {
      console.warn('[SoftScan] Error:', err);
    }
  }

  /**
   * Pre-play soft scan — called by the Player's onBeforePlay hook before audio
   * is fetched.  Blocks playback until the song has been ID3-scanned at least once,
   * so the miniplayer always shows real metadata from the very first play.
   *
   * Fast path: returns immediately if the song already has a scan stamp
   * (softScannedAt / manualAt / rescannedAt) — no extra work needed.
   *
   * Slow path: fetches the first 1 MB (or uses a cached blob), parses ID3 tags,
   * writes the result to DB, and updates the visible browse row if open.
   *
   * @param {DriveItem} item - the track that is about to play
   */
  /**
   * Inject a known cover into every currently-visible surface for a song.
   * Called from _preScanBeforePlay when a cover already exists in DB or was
   * just written — ensures home cards, browse rows and top-list rows all reflect
   * the cover without waiting for the next full _loadHomeData cycle.
   */
  /**
   * Resolutor ÚNICO de prioridad de portada (fix I8).
   * Regla canónica para TODAS las superficies (Home, player, browse, listas):
   *   1. URL manual (manualAt > 0) — el usuario la eligió, siempre gana
   *   2. Arte embebido (coverBlob / ID3) — mejor calidad, disponible offline
   *   3. URL externa ESTABLE (Last.fm / CAA / AudD)
   * Antes cada superficie tenía su propio orden (player y _ensureCoverVisible
   * ponían la externa sobre el blob) y la misma canción podía mostrar hasta
   * tres portadas distintas a la vez.
   * @returns {{ url: string, isId3: boolean } | null}
   */
  function _resolveCoverPriority(fileId, dbMeta) {
    if (!dbMeta) return null;
    if ((dbMeta.manualAt || 0) > 0 && _isStableCoverUrl(dbMeta.thumbnailUrl)) {
      return { url: dbMeta.thumbnailUrl, isId3: false };
    }
    if (dbMeta.coverBlob && typeof Meta !== 'undefined') {
      const u = Meta.injectCover(fileId, dbMeta.coverBlob);
      if (u) return { url: u, isId3: true };
    }
    const ext = [dbMeta.thumbnailUrl, dbMeta.coverUrl].find(u => _isStableCoverUrl(u));
    if (ext) return { url: ext, isId3: false };
    return null;
  }

  function _ensureCoverVisible(fileId, dbMeta) {
    const r = _resolveCoverPriority(fileId, dbMeta); // fix I8: orden canónico
    if (!r) return;
    _updateHomeCardThumbnail(fileId, r.url, r.isId3);
    _updateRowThumbnail(fileId, r.url, r.isId3);
    _updateTopListThumb(fileId, r.url, r.isId3);
  }

  async function _preScanBeforePlay(item) {
    if (!item?.id) return;
    if (item.isSoundrop) return;   // Soundrop tracks have no Drive file to scan
    if (typeof Meta === 'undefined' || typeof Drive === 'undefined') return;

    try {
      const existing = await DB.getMeta(item.id).catch(() => null);

      // ── Case 1: user manually edited → never overwrite; still paint cover if present ──
      if (existing?.manualAt) {
        _ensureCoverVisible(item.id, existing);
        return;
      }

      // ── Case 2: this device already has a local cover ────────────────────────────
      // coverBlob = embedded ID3 art stored in IDB (best quality, offline-capable).
      // valid thumbnailUrl = external URL from Last.fm / AudD / Drive CDN.
      // In both cases paint every visible surface and return — no network call needed.
      // NOTE: rescannedAt is deliberately NOT a fast-path here — it is synced from
      // other devices, so a song can arrive with rescannedAt but no local coverBlob.
      const hasLocalBlob   = !!existing?.coverBlob;
      // Fix C5: solo URLs estables cuentan — una googleusercontent caducada no es
      // "tener cover" (bloqueaba el re-scan y la portada quedaba rota).
      const hasLocalUrl    = _isStableCoverUrl(existing?.thumbnailUrl);
      if (hasLocalBlob || hasLocalUrl) {
        _ensureCoverVisible(item.id, existing);
        return;
      }

      // ── Case 3: already soft-scanned on THIS device ──────────────────────────────
      // The soft scan only downloads a 300 KB head — if the APIC frame extends beyond
      // that boundary the cover is missed. When the full audio blob is now available in
      // cache (because the user is about to play the song), we get a second chance.
      if (existing?.softScannedAt) {
        if (!existing?.coverBlob) {
          // Soft scan found no cover — try the full cached blob (if available) to catch
          // large embedded cover art that exceeds the 300 KB head download.
          const cachedBlob = await DB.getCachedBlob(item.id).catch(() => null);
          if (cachedBlob && cachedBlob.size > 300 * 1024) {
            // Force re-parse of the full file (bypass cache from the 1MB soft scan).
            const fullParsed = await Meta.parse(item.id, cachedBlob, true).catch(() => null);
            if (fullParsed?.coverBlob) {
              await DB.setMeta(item.id, { coverBlob: fullParsed.coverBlob, thumbnailUrl: 'id3' }).catch(() => {});
              _ensureCoverVisible(item.id, { ...existing, coverBlob: fullParsed.coverBlob });
              console.log('[PreScan] Full-blob cover found for', item.id);
            }
          }
        } else {
          _ensureCoverVisible(item.id, existing);
        }
        return;
      }

      // ── Slow path: download and scan ─────────────────────────────────────────────
      const folderId = item.parents?.[0] || item.folderId || null;
      const inBrowse = () => _browseFolderId === folderId;

      if (inBrowse()) UI.markBrowseSongScanning(item.id);

      // Prefer full cached blob (best quality, no network).
      // Fall back to 300 KB head download (the ID3 tag-size check below does a targeted
      // second fetch if the tag overflows this boundary).
      let blob = await DB.getCachedBlob(item.id).catch(() => null);
      const blobIsFullFile = !!blob;
      if (!blob) blob = await Drive.downloadFileHead(item.id, 300 * 1024).catch(() => null);

      if (!blob) {
        // Network failure — don't mark softScannedAt so we can retry next time
        if (inBrowse()) UI.updateBrowseSongMeta(item.id, existing?.artist || null, existing?.album || null, null);
        return;
      }

      // ── ID3 tag-size check (same as _softScanItems) ───────────────────────────
      if (!blobIsFullFile && blob.size >= 10) {
        try {
          const hdr = new Uint8Array(await blob.slice(0, 10).arrayBuffer());
          if (hdr[0] === 0x49 && hdr[1] === 0x44 && hdr[2] === 0x33) {
            const tagSize = ((hdr[6] & 0x7f) << 21) | ((hdr[7] & 0x7f) << 14)
                          | ((hdr[8] & 0x7f) << 7)  |  (hdr[9] & 0x7f);
            const needed  = 10 + tagSize;
            if (needed > blob.size) {
              const bigger = await Drive.downloadFileHead(item.id, needed + 1024).catch(() => null);
              if (bigger) blob = bigger;
            }
          }
        } catch (_) {}
      }

      // If the full audio file is cached, force re-parse so we bypass any stale 1MB
      // head result that may have missed a cover extending past the 1MB boundary.
      const parsed = blobIsFullFile
        ? await Meta.parse(item.id, blob, true).catch(() => null)
        : await Meta.parse(item.id, blob).catch(() => null);

      // Mark as scanned regardless of whether we found anything
      const patch = {
        softScannedAt:  Date.now(),
        displayName:    parsed?.title  || null,
        artist:         parsed?.artist || null,
        artistInferred: !parsed?.artist,
        album:          parsed?.album  || null,
        year:           parsed?.year   || null,
      };

      if (parsed?.coverBlob && !existing?.coverBlob) {
        patch.coverBlob = parsed.coverBlob;
        // Only mark as ID3 source if no external URL already exists.
        // External URL (Last.fm / AudD / rescanned) takes priority over ID3 blob.
        const _preHasUrl = existing?.thumbnailUrl && existing.thumbnailUrl !== 'id3'
          && !existing.thumbnailUrl.startsWith('blob:');
        if (!_preHasUrl) patch.thumbnailUrl = 'id3';
      }

      await DB.setMeta(item.id, { id: item.id, ...patch });
      _cacheItem({ ...item,
        ...(patch.artist      ? { artist:      patch.artist      } : {}),
        ...(patch.album       ? { album:       patch.album       } : {}),
        ...(patch.displayName ? { displayName: patch.displayName } : {}),
      });

      // Update browse row name/artist
      if (inBrowse()) {
        UI.updateBrowseSongMeta(item.id, patch.artist, patch.album, patch.displayName);
      }

      // Paint cover on EVERY visible surface — external URL wins over blob
      const _preScanExternalUrl = existing?.thumbnailUrl && existing.thumbnailUrl !== 'id3'
        && !existing.thumbnailUrl.startsWith('blob:') ? existing.thumbnailUrl : null;
      const _preScanCoverUrl = _preScanExternalUrl
        || (patch.coverBlob ? Meta.injectCover(item.id, patch.coverBlob) : null);
      if (_preScanCoverUrl) {
        _updateHomeCardThumbnail(item.id, _preScanCoverUrl, !_preScanExternalUrl);
        _updateRowThumbnail(item.id, _preScanCoverUrl, !_preScanExternalUrl);
        _updateTopListThumb(item.id, _preScanCoverUrl, !_preScanExternalUrl);
      }

      // Re-push recents so other devices get the enriched metadata (artist, name)
      // and the cover URL if it's an external URL — even if the recent was originally
      // pushed with a null thumbnail (because the scan hadn't finished yet at addRecent time).
      // _pushRecents now cross-references the metadata store, so this push carries the
      // freshly written softScannedAt patch including any external thumbnailUrl.
      if (typeof Sync !== 'undefined') Sync.push('recents');

      console.log(`[PreScan] ${item.id}: scanned before play — artist=${patch.artist}, album=${patch.album}, cover=${!!patch.coverBlob}`);
    } catch (err) {
      console.warn('[PreScan] Error:', err);
    }
  }

  /**
   * Propagate enriched album metadata to sibling songs in the same folder.
   * Called after _onBlobReady FINALIZE when a song is identified by ID3/Last.fm/AudD.
   * Only patches DB entries that are missing the field — never overwrites enriched values.
   *
   * @param {DriveItem} item  - the identified song (has .parents[0] = folderId)
   * @param {Object}    meta  - enriched metadata object (album, artist, year, coverUrl)
   */
  async function _propagateAlbumMeta(item, meta, folderCoverUrl = null) {
    const folderId = item.parents?.[0];
    if (!folderId) return;

    // ── What we propagate and why ────────────────────────────────────────────────
    // SAFE to propagate: year and folder-level cover (cover.jpg / folder.jpg).
    //   • year is the same for every track on an album and is harmless to share.
    //   • folderCoverUrl is a folder-wide image, not tied to any single track.
    //
    // UNSAFE to propagate: artist and album text.
    //   • These come from ONE song's ID3 tags.  If that song has correct tags but
    //     another song in the same folder is from a different album (compilation,
    //     download folder, etc.), writing the first song's artist/album into the
    //     sibling's DB record causes the sibling to later query Last.fm with the
    //     wrong key — and adopt a completely different song's cover art.
    //     This is the root cause of "cover bleeding."
    //   • Each song must discover its own artist/album from its own sources
    //     (ID3 tags → AudD fingerprint → appProperties from Drive).
    // ────────────────────────────────────────────────────────────────────────────
    const year     = meta.year || null;
    // Only propagate covers that came from the shared folder image, never track-specific art.
    const coverUrl = folderCoverUrl || null;
    if (!year && !coverUrl) return;

    try {
      const all = await DB.getAllMetaLight();
      let updated = 0;

      for (const m of all) {
        if (!m.id || m.id === item.id) continue;
        if (m.folderId !== folderId)   continue;    // only siblings in same folder

        const patch = {};
        if (year     && !m.year)         patch.year         = year;
        if (coverUrl && !m.thumbnailUrl) patch.thumbnailUrl = coverUrl;
        if (Object.keys(patch).length === 0) continue;

        await DB.setMeta(m.id, patch);
        updated++;
      }

      // Refresh the active library tab so updated album data shows immediately.
      // Skip if the user is inside a detail view — the list re-renders on back-navigation.
      if (updated > 0 && !_libInDetail) {
        if (_currentLibTab === 'albums')  _loadAlbums();
        if (_currentLibTab === 'artists') _loadArtists();
      }

      // Propagation writes year/cover to siblings — sync to Drive for cross-device
      if (updated > 0 && typeof Sync !== 'undefined') Sync.push('metadata');
    } catch (err) {
      console.warn('[App] _propagateAlbumMeta error:', err);
    }
  }

  /**
   * Aggregate all metadata into artists map.
   * Groups by artist name, counts albums and songs.
   */

  /* ── Paginated render helpers ─────────────────────────────── */

  /**
   * Render or extend the artist grid.
   * @param {boolean} reset – true = start from scratch (new data or new query)
   */
  function _renderArtistPage(reset = false) {
    if (_libInDetail) return;
    if (reset) {
      _libArtistObserver?.disconnect();
      _libArtistObserver = null;
      _libArtistOffset   = 0;
    }
    const q = norm((document.getElementById('lib-search-input')?.value || '').trim());
    const filtered = q
      ? _libAllArtists.filter(a => norm(a.name).includes(q))
      : _libAllArtists;

    const batch = filtered.slice(_libArtistOffset, _libArtistOffset + LIB_PAGE_SIZE);
    _libArtistOffset += batch.length;

    if (reset) {
      UI.renderArtists(batch);
      _setLibTabCount('artists', filtered.length);
    } else {
      UI.appendArtists(batch);
    }

    // If more items remain, attach an IntersectionObserver sentinel
    if (_libArtistOffset < filtered.length) {
      _libArtistObserver?.disconnect();
      const grid = document.querySelector('#lib-detail-content .lib-artist-grid');
      if (grid) {
        const sentinel = document.createElement('div');
        sentinel.className = 'lib-scroll-sentinel';
        grid.appendChild(sentinel);
        _libArtistObserver = new IntersectionObserver(entries => {
          if (entries[0].isIntersecting) {
            _libArtistObserver.disconnect();
            _libArtistObserver = null;
            sentinel.remove();
            _renderArtistPage(false);
          }
        }, { rootMargin: '200px' });
        _libArtistObserver.observe(sentinel);
      }
    }
  }

  /**
   * Render or extend the album grid.
   * @param {boolean} reset – true = start from scratch (new data or new query)
   */
  function _renderAlbumPage(reset = false) {
    if (_libInDetail) return;
    if (reset) {
      _libAlbumObserver?.disconnect();
      _libAlbumObserver = null;
      _libAlbumOffset   = 0;
    }
    const q = norm((document.getElementById('lib-search-input')?.value || '').trim());
    const filtered = q
      ? _libAllAlbums.filter(a =>
          norm(a.name + ' ' + (a.artist || '')).includes(q))
      : _libAllAlbums;

    const batch = filtered.slice(_libAlbumOffset, _libAlbumOffset + LIB_PAGE_SIZE);
    _libAlbumOffset += batch.length;

    if (reset) {
      UI.renderLibraryAlbums(batch);
      _setLibTabCount('albums', filtered.length);
    } else {
      UI.appendAlbums(batch);
    }
    // Async-inject ID3 blob covers after this batch is painted
    _patchGridBlobCovers(batch).catch(() => {});

    // If more items remain, attach an IntersectionObserver sentinel
    if (_libAlbumOffset < filtered.length) {
      _libAlbumObserver?.disconnect();
      const grid = document.querySelector('#lib-detail-content .lib-album-grid');
      if (grid) {
        const sentinel = document.createElement('div');
        sentinel.className = 'lib-scroll-sentinel';
        grid.style.position = 'relative'; // ensure sentinel is visible
        grid.appendChild(sentinel);
        _libAlbumObserver = new IntersectionObserver(entries => {
          if (entries[0].isIntersecting) {
            _libAlbumObserver.disconnect();
            _libAlbumObserver = null;
            sentinel.remove();
            _renderAlbumPage(false);
          }
        }, { rootMargin: '200px' });
        _libAlbumObserver.observe(sentinel);
      }
    }

    // Re-stamp rescan wave overlay if a lib rescan is mid-flight
    // (album cards were just re-rendered, erasing the overlay)
    if (_libRescanActiveFolderId) _setRescanOverlay(_libRescanActiveFolderId, true);

    // Show/hide batch-rescan button
    _syncLibRescanBtn();
  }

  async function _loadArtists() {
    if (_libInDetail) return; // don't replace a drill-down view
    try {
      const all = await DB.getAllMetaLight();
      const artistMap = new Map();
      all.forEach(m => {
        // Strip collaborators after ';' — e.g. "3 Doors Down;Josh Freese" → "3 Doors Down"
        const name = (m.artist || '').split(';')[0].trim();
        if (!name) return;
        const key = name.toLowerCase();
        if (!artistMap.has(key)) {
          artistMap.set(key, { name, songCount: 0, albumSet: new Set() });
        }
        const a = artistMap.get(key);
        a.songCount++;
        const album = (m.album || '').trim();
        if (album) a.albumSet.add(album.toLowerCase());
      });

      // Load persisted artist images (stored from previous TheAudioDB enrichment)
      const storedImages = (await DB.getState('artistImages').catch(() => null)) || {};

      const artists = Array.from(artistMap.values())
        .map(a => ({
          name:       a.name,
          songCount:  a.songCount,
          albumCount: a.albumSet.size || 1,
          imageUrl:   storedImages[a.name.toLowerCase()] || null,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));

      // Store full list and render first page
      _libAllArtists = artists;
      _renderArtistPage(true);

      // Fetch missing artist photos in background (non-blocking)
      _enrichArtistImages(artists, storedImages).catch(() => {});
    } catch (err) {
      console.error('[App] Load artists error:', err);
    }
  }

  /* ── Artist image enrichment ─────────────────────────────── */

  let _artistImgRunning = false;

  /**
   * For each artist not yet in storedImages, fetch a photo from TheAudioDB.
   * Updates the DOM avatar in real-time as images arrive.
   * Results are persisted to DB so they load instantly on next session.
   *
   * @param {Object[]} artists      — current artist list
   * @param {Object}   storedImages — { artistNameLower: url|null } already in DB
   */
  async function _enrichArtistImages(artists, storedImages) {
    if (typeof Lastfm?.fetchArtistImage !== 'function') return;
    if (_artistImgRunning) return;
    _artistImgRunning = true;

    try {
      // Only fetch artists with no stored result (undefined = never tried;
      // null = tried before and no image found — skip to save quota)
      const toFetch = artists.filter(a => !(a.name.toLowerCase() in storedImages));
      if (toFetch.length === 0) return;

      console.log(`[Artists] Fetching images for ${toFetch.length} artists…`);
      const updates = { ...storedImages };
      let fetched = 0;

      for (const artist of toFetch) {
        if (!Auth.getValidToken()) break;
        // Stop if the user navigated away from the artist grid
        if (_libInDetail || _currentLibTab !== 'artists') break;

        const key = artist.name.toLowerCase();
        const url = await Lastfm.fetchArtistImage(artist.name);
        updates[key] = url; // null stored so we don't retry next session

        if (url) {
          // Update the avatar DOM immediately — no full re-render needed
          document.querySelectorAll('.lib-artist-avatar[data-artist-key]').forEach(el => {
            if (el.dataset.artistKey === key) {
              el.style.background = '';
              el.style.color = '';
              el.innerHTML = `<img src="${url}" alt="" loading="lazy">`;
            }
          });
          fetched++;

          // Persist every 5 successful fetches so partial progress survives reload
          if (fetched % 5 === 0) DB.setState('artistImages', updates).catch(() => {});
        }

        await new Promise(r => setTimeout(r, 500)); // 500ms — polite to TheAudioDB
      }

      // Final persist
      if (toFetch.length > 0) await DB.setState('artistImages', updates).catch(() => {});
      if (fetched > 0) console.log(`[Artists] ${fetched} artist images loaded.`);
    } finally {
      _artistImgRunning = false;
    }
  }

  /**
   * Aggregate all metadata into albums map.
   * Groups by album name (+ artist), counts songs, picks a cover.
   */
  /**
   * Update the count badge on a library tab.
   * @param {'albums'|'artists'|'playlists'|'fav'} tab
   * @param {number} count
   */
  function _setLibTabCount(tab, count) {
    const el = document.getElementById(`lib-count-${tab}`);
    if (!el) return;
    el.textContent = count > 0 ? count : '';
  }

  /**
   * Pre-fetch counts for all library tabs from a single lightweight DB read.
   * Called whenever the library opens so chips show numbers immediately
   * without having to navigate to each tab.
   * @param {string} skipTab — the currently active tab (its loader will set the count itself)
   */
  async function _prefetchLibCounts(skipTab) {
    try {
      const [all, playlists, collections] = await Promise.all([
        DB.getAllMetaLight(),
        DB.getPlaylists().catch(() => []),
        DB.getAllCollections().catch(() => []),
      ]);

      // Artists: unique primary artist names
      if (skipTab !== 'artists') {
        const artistKeys = new Set();
        all.forEach(m => {
          const name = (m.artist || '').split(';')[0].trim().toLowerCase();
          if (name) artistKeys.add(name);
        });
        _setLibTabCount('artists', artistKeys.size);
      }

      // Favorites
      if (skipTab !== 'favorites') {
        _setLibTabCount('fav', all.filter(m => m.starred).length);
      }

      // Playlists
      if (skipTab !== 'playlists') {
        _setLibTabCount('playlists', playlists.length);
      }

      // Collections
      if (skipTab !== 'collections') {
        _setLibTabCount('collections', collections.length);
      }

    } catch (err) {
      // Non-critical — counts just stay empty if this fails
    }
  }

  /**
   * Maps a MIME type (or filename) to a short format badge label.
   * Falls back to uppercase extension if MIME is unknown.
   * @param {string} mimeType
   * @param {string} [filename]
   * @returns {string|null}
   */
  function _formatLabel(mimeType, filename) {
    const MIME_MAP = {
      'audio/mpeg':    'MP3', 'audio/mp3':       'MP3',
      'audio/flac':    'FLAC','audio/x-flac':    'FLAC',
      'audio/ogg':     'OGG', 'audio/vorbis':    'OGG',
      'audio/opus':    'OPUS',
      'audio/aac':     'AAC',
      'audio/mp4':     'AAC', 'audio/m4a':       'AAC', 'audio/x-m4a': 'AAC',
      'audio/wav':     'WAV', 'audio/x-wav':     'WAV',
      'audio/x-ms-wma':'WMA', 'audio/wma':       'WMA',
    };
    if (mimeType) {
      const base = mimeType.split(';')[0].trim().toLowerCase();
      if (MIME_MAP[base]) return MIME_MAP[base];
    }
    // Fallback: derive from filename extension
    if (filename) {
      const ext = filename.split('.').pop().toLowerCase();
      const EXT_MAP = { mp3:'MP3', flac:'FLAC', ogg:'OGG', opus:'OPUS', aac:'AAC', m4a:'AAC', wav:'WAV', wma:'WMA' };
      if (EXT_MAP[ext]) return EXT_MAP[ext];
    }
    return null;
  }

  /* ── Collections ─────────────────────────────────────────── */

  /**
   * Cache of collection folder IDs (Set<string>).
   * null = not yet computed; populated by _loadCollections/_loadAlbums.
   * Used to tag browse folders with folderType without an extra DB round-trip.
   */
  let _collectionFolderIdsCache  = null;
  let _allKnownFolderIdsCache    = null; // Set of all folderIds that have ≥1 song in DB
  let _folderSongCountCache      = null; // Map<folderId, songCount>

  /**
   * Determine whether a folder accumulator `f` is a collection, respecting
   * the user's manual forceType override stored in the collections DB store.
   * @param {{folderId:string, artistCounts:Map}} f
   * @param {Map<string,Object>} savedColMap  — from DB.getAllCollections()
   */
  function _isCollectionFolder(f, savedColMap) {
    const saved = savedColMap?.get(f.folderId);
    if (saved?.forceType === 'album')      return false;
    if (saved?.forceType === 'collection') return true;
    return f.artistCounts.size > 3;
  }

  /**
   * Build the folder accumulator map shared by _loadAlbums and _loadCollections.
   * Also loads savedColMap (DB overrides) and returns it together with the map.
   */
  async function _buildFolderMap() {
    const [all, savedCols] = await Promise.all([
      DB.getAllMetaLight(), // strips coverBlob binaries — fast bulk load
      DB.getAllCollections().catch(() => []),
    ]);

    const savedColMap     = new Map((savedCols || []).map(c => [c.id, c]));
    const folderSongCount = new Map();
    const rescannedMap    = new Map();
    const folderNameMap   = new Map(); // folderId → Drive folder name (stored on first browse)
    const folderCoverMap  = new Map(); // folderId → manually-set album-level cover URL

    all.forEach(m => {
      if (m.folderId) folderSongCount.set(m.folderId, (folderSongCount.get(m.folderId) || 0) + 1);
      if (m.rescannedAt) rescannedMap.set(m.id, m.rescannedAt);
      // Folder meta records have no folderId (their id IS the folderId)
      if (!m.folderId && m.name) folderNameMap.set(m.id, m.name);
      // Folder-level cover URL: set via "album edit → Guardar" without "Apply to All".
      // Stored on the folder's own metadata record (id === folderId) so it doesn't
      // pollute individual songs' thumbnailUrl and is immune to soft-scan overwrites.
      if (!m.folderId && _isStableCoverUrl(m.coverUrl)) folderCoverMap.set(m.id, m.coverUrl);
    });

    const folderMap = new Map();
    all.forEach(m => {
      // Only folderId is required to group a song under a folder.
      // album is NOT required here — songs without album tags still contribute
      // to artistCounts so that forceType:'collection' and the >3-artist rule
      // work even for folders whose songs haven't been fully scanned yet.
      if (!m.folderId) return;
      const album  = (m.album  || '').trim();
      const artist = (m.artist || '').split(';')[0].trim();
      if (!folderMap.has(m.folderId)) {
        folderMap.set(m.folderId, {
          folderId:       m.folderId,
          albumCounts:    new Map(),
          artistCounts:   new Map(),
          yearCounts:     new Map(),
          formatCounts:   new Map(),
          coverUrlCounts: new Map(),
          coverUrlList:   [],
          blobId:         null, // fileId of first song with coverBlob (blob loaded on demand)
          taggedCount:    0,
          hasManual:      false,
        });
      }
      const f = folderMap.get(m.folderId);
      f.taggedCount++;
      if (album) f.albumCounts.set(album, (f.albumCounts.get(album) || 0) + 1); // only when tagged
      if (artist) f.artistCounts.set(artist, (f.artistCounts.get(artist) || 0) + 1);
      if (m.year) f.yearCounts.set(m.year,   (f.yearCounts.get(m.year)   || 0) + 1);
      const fmt = _formatLabel(m.mimeType, m.name);
      if (fmt) f.formatCounts.set(fmt, (f.formatCounts.get(fmt) || 0) + 1);
      if (_isStableCoverUrl(m.thumbnailUrl)) {
        f.coverUrlCounts.set(m.thumbnailUrl, (f.coverUrlCounts.get(m.thumbnailUrl) || 0) + 1);
        if (!f.coverUrlList.includes(m.thumbnailUrl) && f.coverUrlList.length < 4) {
          f.coverUrlList.push(m.thumbnailUrl);
        }
      }
      if (!f.blobId && m.hasCoverBlob) f.blobId = m.id; // candidate for async blob cover
      if ((m.manualAt || 0) > 0) f.hasManual = true;
    });

    return { all, folderMap, folderSongCount, rescannedMap, savedColMap, folderNameMap, folderCoverMap };
  }

  /** Rebuild the in-memory cache of collection folder IDs (fire-and-forget). */
  async function _refreshCollectionCache() {
    try {
      const { folderMap, folderSongCount, savedColMap } = await _buildFolderMap();
      const ids = new Set();
      folderMap.forEach(f => { if (_isCollectionFolder(f, savedColMap)) ids.add(f.folderId); });

      // Detect new collection IDs that weren't in the previous cache.
      // This happens when the user browses a folder and enrichment fills in
      // artist tags — the folder now qualifies as a collection but the
      // Collections tab was never told.
      const prevCache = _collectionFolderIdsCache;
      const hasNewCollections = prevCache !== null &&
        [...ids].some(id => !prevCache.has(id));

      _collectionFolderIdsCache = ids;
      _allKnownFolderIdsCache   = new Set(folderSongCount.keys());
      _folderSongCountCache     = folderSongCount;

      // Auto-refresh the Collections tab if it's currently visible and
      // new collections just appeared (without the user having to re-click the tab).
      if (hasNewCollections && _currentLibTab === 'collections' && !_libInDetail) {
        _loadCollections();
      }
    } catch (_) {}
  }

  async function _loadCollections() {
    if (_libInDetail) return;
    try {
      const { folderMap, folderSongCount, rescannedMap, savedColMap, folderNameMap } = await _buildFolderMap();
      if (_libInDetail) return; // re-check after async gap — onCollectionClick may have set this

      const _top = map => map.size > 0
        ? [...map.entries()].sort((a, b) => b[1] - a[1])[0][0]
        : null;

      const colIds     = new Set();
      const collections = [];
      folderMap.forEach((f, folderId) => {
        if (!_isCollectionFolder(f, savedColMap)) return;
        colIds.add(folderId);
        const saved   = savedColMap.get(folderId) || {};
        // Name: only use the saved name when the user explicitly edited it (manualAt > 0).
        // Default is always the Drive folder name so renames in Drive are reflected automatically.
        const name    = (saved.manualAt && saved.name)
                      ? saved.name
                      : folderNameMap.get(folderId) || _top(f.albumCounts) || folderId;
        const format  = _top(f.formatCounts) || null;
        const songCount   = Math.max(f.taggedCount, folderSongCount.get(folderId) || 0);
        const rescannedAt = rescannedMap.get(folderId) || null;
        // hasManual: true when user manually edited name/cover in the collection modal
        // OR when any song in the folder has manual edits.
        const hasManual   = !!(saved.manualAt) || f.hasManual || false;
        const manualCoverUrl = saved.coverUrl || null;
        const mosaicUrls     = f.coverUrlList.slice(0, 4);
        // blobUrl is intentionally null here — injected async after render to avoid
        // stalling the grid on megabytes of IndexedDB blob data.
        const blobId = (!manualCoverUrl && mosaicUrls.length === 0) ? (f.blobId || null) : null;
        collections.push({ folderId, name, manualCoverUrl, mosaicUrls, blobUrl: null, blobId,
          songCount, format, rescannedAt, hasManual,
          artistCount: f.artistCounts.size, path: saved.path || null });
      });

      // Also include forceType:'collection' folders saved in DB that didn't appear
      // in folderMap (e.g. folder was moved via context-menu before its songs had folderId set)
      savedColMap.forEach((saved, folderId) => {
        if (saved.forceType !== 'collection') return;
        if (colIds.has(folderId)) return; // already included via folderMap
        colIds.add(folderId);
        const name         = saved.name || folderNameMap.get(folderId) || folderId;
        const songCount    = folderSongCount.get(folderId) || 0;
        const rescannedAt  = rescannedMap.get(folderId) || null;
        const hasManual    = !!(saved.manualAt);
        const manualCoverUrl = saved.coverUrl || null;
        collections.push({ folderId, name, manualCoverUrl, mosaicUrls: [], blobUrl: null,
          songCount, format: null, rescannedAt, hasManual, artistCount: 0, path: saved.path || null });
      });

      // Update global cache
      _collectionFolderIdsCache = colIds;
      _allKnownFolderIdsCache   = new Set(folderSongCount.keys());

      collections.sort((a, b) => a.name.localeCompare(b.name));
      _setLibTabCount('collections', collections.length);
      UI.renderCollections(collections);
      _domFilterLibItems();
      // Async-inject blob covers after the grid is painted (avoids pre-render stall)
      _patchGridBlobCovers(collections).catch(() => {});
    } catch (err) {
      console.error('[App] Load collections error:', err);
    }
  }

  /** Drill into a collection's detail view. */
  async function onCollectionClick(collection) {
    const libPane = _libDetailPane();
    if (libPane) _libScrollBeforeDetail = libPane.scrollTop;
    try {
      const all   = await DB.getAllMeta();
      const songs = all.filter(m => m.folderId === collection.folderId);

      // Backfill every visual field that callers (context menus, onGoToAlbum,
      // onGoToLibraryCollection) don't supply — they only pass { folderId, name }.
      const folderId  = collection.folderId;
      const folderRec = all.find(m => m.id === folderId);
      const savedCol  = await DB.getCollection(folderId).catch(() => null) || {};

      if (collection.mosaicUrls === undefined || collection.manualCoverUrl === undefined) {
        // Build mosaic from stable thumbnail URLs stored in DB (same logic as _loadCollections)
        const seenUrls  = new Set();
        const mosaicUrls = [];
        for (const m of songs) {
          if (mosaicUrls.length >= 4) break;
          if (_isStableCoverUrl(m.thumbnailUrl) && !seenUrls.has(m.thumbnailUrl)) {
            seenUrls.add(m.thumbnailUrl);
            mosaicUrls.push(m.thumbnailUrl);
          }
        }
        // Blob fallback: first song with a cover blob (for the header art)
        let blobUrl = null;
        if (mosaicUrls.length === 0 && !savedCol.coverUrl && typeof Meta !== 'undefined') {
          const withBlob = songs.find(m => m.coverBlob);
          if (withBlob) blobUrl = Meta.injectCover(withBlob.id, withBlob.coverBlob) || null;
        }

        // Count distinct artists for the subtitle
        const artistSet = new Set(songs.map(m => m.artist).filter(Boolean));

        // Compute format badge from song mimeTypes (same logic as _buildFolderMap)
        const fmtCounts = new Map();
        songs.forEach(m => {
          const fmt = _formatLabel(m.mimeType, m.name);
          if (fmt) fmtCounts.set(fmt, (fmtCounts.get(fmt) || 0) + 1);
        });
        const computedFormat = fmtCounts.size > 0
          ? [...fmtCounts.entries()].sort((a, b) => b[1] - a[1])[0][0]
          : null;

        collection = {
          ...collection,
          manualCoverUrl: savedCol.coverUrl || null,
          mosaicUrls,
          blobUrl,
          artistCount:    collection.artistCount ?? artistSet.size,
          format:         collection.format      ?? computedFormat,
          rescannedAt:    collection.rescannedAt ?? (folderRec?.rescannedAt || null),
          hasManual:      collection.hasManual   ?? (!!(savedCol.manualAt) || songs.some(m => (m.manualAt || 0) > 0)),
        };
      } else if (collection.rescannedAt === undefined || collection.hasManual === undefined) {
        // Minimal backfill when cover fields were already provided
        collection = {
          ...collection,
          rescannedAt: collection.rescannedAt ?? (folderRec?.rescannedAt || null),
          hasManual:   collection.hasManual   ?? (!!(savedCol.manualAt) || songs.some(m => (m.manualAt || 0) > 0)),
        };
      }

      const toMap = m => {
        const cached = _itemCache.get(m.id);
        const durSec = m.durationSec > 0 ? m.durationSec
                     : (cached?.durationMs > 0 ? cached.durationMs / 1000 : 0);
        return {
          id:           m.id,
          name:         m.name        || m.id,
          displayName:  m.displayName || m.name || m.id,
          artist:       m.artist      || '',
          album:        m.album       || '',
          year:         m.year        || '',
          track:        m.track       || '',
          thumbnailUrl: m.thumbnailUrl || m.coverUrl || null,
          folderId:     m.folderId    || null,
          durationSec:  durSec,
          size:         m.size        || cached?.size || 0,
        };
      };

      const sorted = songs.map(toMap).sort((a, b) =>
        (a.displayName || a.name).localeCompare(b.displayName || b.name)
      );
      const enriched = await Promise.all(sorted.map(async s => {
        const url = await _resolveCoverUrl(s.id, s.thumbnailUrl);
        return url ? { ...s, thumbnailUrl: url } : s;
      }));

      _libInDetail        = true;
      _libDetailRestoreFn = () => onCollectionClick(collection);
      _setLibSearchBarVisible(false);
      UI.renderLibraryCollectionDetail(collection, enriched);
      UI.setActiveSongRow(Player.getCurrentTrack()?.id ?? null);
      _scrollDetailToTop();
      if (enriched.length > 0 && Auth.getValidToken()) {
        _prefetchAndApplyFolderCovers(collection.folderId, enriched).catch(() => {});
        // Soft scan: lightweight ID3-only enrichment for songs not yet scanned.
        _softScanFolder(collection.folderId, enriched).catch(() => {});
      }
    } catch (err) {
      console.error('[App] onCollectionClick error:', err);
    }
  }

  /** Play all songs in a collection (same mechanism as onAlbumPlay). */
  async function onCollectionPlay(collection) {
    try {
      const all   = await DB.getAllMeta();
      const songs = all.filter(m => m.folderId === collection.folderId)
        .map(m => ({ id: m.id, name: m.name, displayName: m.displayName || m.name,
          artist: m.artist || '', thumbnailUrl: m.thumbnailUrl || null, folderId: m.folderId }));
      if (!songs.length) return;
      _resetRadio();
      songs.forEach(s => _cacheItem(s));
      Player.setQueue(songs, 0);
      _activateRadioForSongs(songs).catch(() => {}); // +25 per artist (various artists)
    } catch (err) { console.error('[App] onCollectionPlay error:', err); }
  }

  /** Queue all songs in a collection (same mechanism as onAlbumQueue). */
  async function onCollectionQueue(collection, mode = 'end') {
    try {
      const all   = await DB.getAllMeta();
      const songs = all.filter(m => m.folderId === collection.folderId)
        .map(m => ({ id: m.id, name: m.name, displayName: m.displayName || m.name,
          artist: m.artist || '', thumbnailUrl: m.thumbnailUrl || null, folderId: m.folderId }));
      if (!songs.length) return;
      if (mode === 'next') songs.forEach(s => Player.insertNext(s));
      else                 songs.forEach(s => Player.appendToQueue(s));
    } catch (err) { console.error('[App] onCollectionQueue error:', err); }
  }

  /**
   * Force-move a folder to albums (even if it has >3 artists).
   * Saves forceType:'album', patches the in-memory cache in-place, and
   * immediately updates the browse chip without requiring a re-render.
   */
  async function onMoveToAlbums(item) {
    const folderId = item.folderId || item.id;
    if (!folderId) return;
    await DB.saveCollection(folderId, { forceType: 'album' });
    if (typeof Sync !== 'undefined') Sync.push('collections');
    // Patch cache in-place (no full null-invalidation needed for type changes)
    _collectionFolderIdsCache?.delete(folderId);
    // Immediately update the chip in the current browse view
    UI.updateBrowseFolderChip?.(folderId, 'album');
    if (_currentLibTab === 'collections') _loadCollections();
    if (_currentLibTab === 'albums')      _loadAlbums();
    UI.showToast?.(UI.t('toast_moved_to_albums'), 'success');
  }

  /**
   * Force-move a folder to collections (even if it has ≤3 artists).
   * Saves forceType:'collection', patches the in-memory cache in-place, and
   * immediately updates the browse chip without requiring a re-render.
   */
  async function onMoveToCollections(item) {
    const folderId = item.folderId || item.id;
    if (!folderId) return;
    await DB.saveCollection(folderId, { forceType: 'collection' });
    if (typeof Sync !== 'undefined') Sync.push('collections');
    // Patch cache in-place
    if (_collectionFolderIdsCache) _collectionFolderIdsCache.add(folderId);
    // Immediately update the chip in the current browse view
    UI.updateBrowseFolderChip?.(folderId, 'collection');
    if (_currentLibTab === 'collections') _loadCollections();
    if (_currentLibTab === 'albums')      _loadAlbums();
    UI.showToast?.(UI.t('toast_moved_to_collections'), 'success');
  }

  /** Open the collection edit modal for a given collection. */
  function _openCollectionEditModal(collection) {
    const modal  = document.getElementById('collection-edit-modal');
    const nameIn = document.getElementById('collection-edit-name');
    const covIn  = document.getElementById('collection-edit-cover');
    if (!modal || !nameIn || !covIn) return;
    nameIn.value = collection.name           || '';
    covIn.value  = collection.manualCoverUrl || '';
    modal.dataset.folderId = collection.folderId;
    modal.style.display = '';
  }

  /** Close the collection edit modal. */
  function _closeCollectionEditModal() {
    const modal = document.getElementById('collection-edit-modal');
    if (modal) { modal.style.display = 'none'; modal.dataset.folderId = ''; }
  }

  async function _loadAlbums() {
    if (_libInDetail) return; // don't replace a drill-down view
    try {
      const { folderMap, folderSongCount, rescannedMap, savedColMap, folderCoverMap } = await _buildFolderMap();

      const _top = map => map.size > 0
        ? [...map.entries()].sort((a, b) => b[1] - a[1])[0][0]
        : null;

      // Build cache while we have the data
      const colIds = new Set();
      folderMap.forEach(f => { if (_isCollectionFolder(f, savedColMap)) colIds.add(f.folderId); });
      _collectionFolderIdsCache = colIds;
      _allKnownFolderIdsCache   = new Set(folderSongCount.keys());

      const albums = Array.from(folderMap.values())
        .filter(f => !_isCollectionFolder(f, savedColMap) && f.albumCounts.size > 0) // collections excluded; require ≥1 album-tagged song for a valid album name
        .map(f => {
          const name      = _top(f.albumCounts);
          const artist    = _top(f.artistCounts) || '';
          const artists   = [...f.artistCounts.keys()].join(' ');
          const year      = _top(f.yearCounts);
          const format    = _top(f.formatCounts) || null;
          const songCount = Math.max(f.taggedCount, folderSongCount.get(f.folderId) || 0);
          // Folder-level cover takes priority: set via album-edit "Guardar" without "Apply to All".
          // Falls back to the most common external thumbnailUrl across songs.
          const coverUrl  = folderCoverMap.get(f.folderId) || _top(f.coverUrlCounts) || null;
          // blobId passed for async cover injection after render (no sync blob load here)
          const blobId    = !coverUrl ? (f.blobId || null) : null;
          const rescannedAt = rescannedMap.get(f.folderId) || null;
          return { name, artist, artists, songCount, coverUrl, year, format,
            folderId: f.folderId, rescannedAt, hasManual: f.hasManual, blobId };
        })
        .sort(_albumCmp());

      _libAllAlbums = albums;
      _renderAlbumPage(true);
    } catch (err) {
      console.error('[App] Load albums error:', err);
    }
  }

  /**
   * Show albums for a given artist (drill-down from artist grid).
   */
  async function onArtistClick(artist) {
    // Save scroll position before drilling into artist detail — solo desde el LISTADO:
    // al volver de un álbum al artista no hay que pisar el scroll guardado del listado.
    const libPane = _libDetailPane();
    if (libPane && !_libInDetail) _libScrollBeforeDetail = libPane.scrollTop;
    _libBackArtist = null;
    try {
      const all = await DB.getAllMeta();
      const artistKey = artist.name.toLowerCase();

      const folderSongCount = new Map();
      all.forEach(m => { if (m.folderId) folderSongCount.set(m.folderId, (folderSongCount.get(m.folderId) || 0) + 1); });

      // rescannedAt per folder (folder's own DB record where id === folderId)
      const rescannedMap = new Map();
      all.forEach(m => { if (m.rescannedAt) rescannedMap.set(m.id, m.rescannedAt); });

      // Group by folderId — same rule as _loadAlbums, but scoped to this artist
      const folderMap = new Map();
      all.forEach(m => {
        if ((m.artist || '').split(';')[0].trim().toLowerCase() !== artistKey) return;
        const album = (m.album || '').trim();
        if (!album || !m.folderId) return;
        if (!folderMap.has(m.folderId)) {
          folderMap.set(m.folderId, {
            folderId:     m.folderId,
            albumCounts:  new Map(),
            yearCounts:   new Map(),
            formatCounts: new Map(),
            coverUrl:     null,
            hasBlobCover: false,
            taggedCount:  0,
            hasManual:    false,
          });
        }
        const f = folderMap.get(m.folderId);
        f.taggedCount++;
        f.albumCounts.set(album, (f.albumCounts.get(album) || 0) + 1);
        if (m.year) f.yearCounts.set(m.year, (f.yearCounts.get(m.year) || 0) + 1);
        const fmt = _formatLabel(m.mimeType, m.name);
        if (fmt) f.formatCounts.set(fmt, (f.formatCounts.get(fmt) || 0) + 1);
        if (!f.hasBlobCover) {
          if (m.coverBlob && typeof Meta !== 'undefined') {
            const url = Meta.injectCover(m.id, m.coverBlob);
            if (url) { f.coverUrl = url; f.hasBlobCover = true; }
          } else if (m.thumbnailUrl) {
            f.coverUrl = m.thumbnailUrl;
          }
        }
        if ((m.manualAt || 0) > 0) f.hasManual = true;
      });

      const _top = map => map.size > 0
        ? [...map.entries()].sort((a, b) => b[1] - a[1])[0][0]
        : null;

      const albums = Array.from(folderMap.values())
        .map(f => {
          const name      = _top(f.albumCounts);
          const year      = _top(f.yearCounts);
          const format    = _top(f.formatCounts) || null;
          const songCount = Math.max(f.taggedCount, folderSongCount.get(f.folderId) || 0);
          const rescannedAt = rescannedMap.get(f.folderId) || null;
          return { name, artist: artist.name, songCount, coverUrl: f.coverUrl, year, format, folderId: f.folderId, rescannedAt, hasManual: f.hasManual };
        })
        .sort((a, b) => a.name.localeCompare(b.name));

      _libInDetail        = true;
      _libDetailRestoreFn = () => onArtistClick(artist);
      _setLibSearchBarVisible(false);
      UI.renderLibraryArtistDetail(artist, albums);
      UI.setActiveSongRow(Player.getCurrentTrack()?.id ?? null);
      _scrollDetailToTop();
      const q = document.getElementById('lib-search-input')?.value || '';
      if (q) _onLibSearch(q);
    } catch (err) {
      console.error('[App] onArtistClick error:', err);
    }
  }

  /**
   * Show songs for a given album (drill-down from album grid or artist detail).
   */
  async function onAlbumClick(album, fromArtist) {
    // Save scroll position before drilling into album detail (solo desde un listado, ver onArtistClick)
    const libPane = _libDetailPane();
    if (libPane && !_libInDetail) _libScrollBeforeDetail = libPane.scrollTop;
    _libBackArtist = fromArtist || null;   // v3.5.738: gesto/tecla Atrás vuelve a este artista
    try {
      const all = await DB.getAllMeta();

      // When the album object carries a folderId (always the case after the new
      // folder-first grouping), use the folder as the canonical source of truth.
      // This guarantees that two albums with the same name in different folders
      // are always kept separate and show exactly the right tracks.
      let songs;
      if (album.folderId) {
        songs = all.filter(m => m.folderId === album.folderId);
      } else {
        // Fallback for album objects without folderId (e.g. from old cached data)
        const albumKey  = album.name.toLowerCase();
        const artistKey = (album.artist || '').toLowerCase();
        const tagged = all.filter(m => {
          const mAlbum  = (m.album  || '').trim().toLowerCase();
          const mArtist = (m.artist || '').trim().toLowerCase();
          const matchAlbum  = mAlbum === albumKey || (albumKey === '(sin álbum)' && !mAlbum);
          const matchArtist = !artistKey || mArtist === artistKey;
          return matchAlbum && matchArtist;
        });
        const folderIds = new Set(tagged.map(m => m.folderId).filter(Boolean));
        const taggedIds = new Set(tagged.map(m => m.id));
        const extra = folderIds.size > 0
          ? all.filter(m => m.folderId && folderIds.has(m.folderId) && !taggedIds.has(m.id))
          : [];
        songs = [...tagged, ...extra];
      }

      const toMap = m => {
        // _itemCache holds Drive API objects (with durationMs) for any file
        // that was browsed or played in this session — use as live fallback.
        const cached = _itemCache.get(m.id);
        const durSec = m.durationSec > 0 ? m.durationSec
                     : (cached?.durationMs > 0 ? cached.durationMs / 1000 : 0);
        return {
          id:           m.id,
          name:         m.name         || m.id,
          displayName:  m.displayName  || m.name || m.id,
          artist:       m.artist       || '',
          album:        m.album        || '',
          year:         m.year         || '',
          track:        m.track        || '',
          thumbnailUrl: m.thumbnailUrl || m.coverUrl || null,
          folderId:     m.folderId     || null,
          durationSec:  durSec,
          size:         m.size         || cached?.size || 0,
        };
      };

      // Sort: by track number (ID3, e.g. "3" or "3/12"), then by name
      const sorted = songs.map(toMap).sort((a, b) => {
        const ta = parseInt(a.track, 10);
        const tb = parseInt(b.track, 10);
        if (!isNaN(ta) && !isNaN(tb)) return ta - tb;
        if (!isNaN(ta)) return -1;
        if (!isNaN(tb)) return  1;
        return (a.displayName || a.name).localeCompare(b.displayName || b.name);
      });

      // Resolve covers
      const enriched = await Promise.all(sorted.map(async s => {
        const url = await _resolveCoverUrl(s.id, s.thumbnailUrl);
        return url ? { ...s, thumbnailUrl: url } : s;
      }));

      // ── Build a fresh album descriptor from the actual DB songs ──────────────
      // The `album` object from _libAllAlbums may be stale (built before the most
      // recent rescan). Reading directly from the loaded songs ensures the header
      // always shows current name / artist / year / cover, regardless of whether
      // _loadAlbums() was called after the last enrichment pass.
      const _topEntry = map => map.size > 0
        ? [...map.entries()].sort((a, b) => b[1] - a[1])[0][0]
        : null;
      const freshYearCounts   = new Map();
      const freshAlbumCounts  = new Map();
      const freshArtistCounts = new Map();
      let freshCoverUrl = null;
      for (const m of songs) {
        if (m.year)   freshYearCounts.set(m.year,   (freshYearCounts.get(m.year)   || 0) + 1);
        if (m.album)  freshAlbumCounts.set(m.album,  (freshAlbumCounts.get(m.album)  || 0) + 1);
        if (m.artist) freshArtistCounts.set(m.artist, (freshArtistCounts.get(m.artist) || 0) + 1);
        if (!freshCoverUrl && _isStableCoverUrl(m.thumbnailUrl)) freshCoverUrl = m.thumbnailUrl;
        if (!freshCoverUrl && m.coverBlob && typeof Meta !== 'undefined') {
          freshCoverUrl = Meta.injectCover(m.id, m.coverBlob) || null;
        }
      }
      // Prefer resolved cover from enriched songs (already went through _resolveCoverUrl)
      if (!freshCoverUrl) {
        for (const s of enriched) {
          if (s.thumbnailUrl) { freshCoverUrl = s.thumbnailUrl; break; }
        }
      }
      // Rescan/manual flags for dot-legend in album detail
      const _albumFolderId  = enriched.find(s => s.folderId)?.folderId || album.folderId || null;
      const _folderMetaRec  = _albumFolderId ? all.find(m => m.id === _albumFolderId) : null;
      const _albumHasManual = songs.some(s => (s.manualAt || 0) > 0);

      // Folder-level cover takes priority over any individual song cover.
      // This is set via "album edit → Guardar" (without "Apply to All") and stored
      // on the folder's own metadata record so it's immune to soft-scan overwrites.
      if (!freshCoverUrl && _isStableCoverUrl(_folderMetaRec?.coverUrl)) {
        freshCoverUrl = _folderMetaRec.coverUrl;
      }

      const freshAlbum = {
        ...album,
        name:        _topEntry(freshAlbumCounts)  || album.name     || '',
        artist:      _topEntry(freshArtistCounts) || album.artist   || '',
        year:        _topEntry(freshYearCounts)   || album.year     || null,
        coverUrl:    freshCoverUrl                || album.coverUrl || null,
        rescannedAt: _folderMetaRec?.rescannedAt  || null,
        hasManual:   _albumHasManual,
      };

      const backTarget = fromArtist ? 'artist' : 'albums';
      _libInDetail        = true;
      _libDetailRestoreFn = () => onAlbumClick(album, fromArtist);
      _setLibSearchBarVisible(false);
      UI.renderLibraryAlbumDetail(freshAlbum, enriched, backTarget, fromArtist || null);
      UI.setActiveSongRow(Player.getCurrentTrack()?.id ?? null);
      _scrollDetailToTop();

      // If a song from this album is already playing, paint its duration immediately.
      // Paint duration immediately if a song is already playing.
      // _onDurationReady already saved+painted when loadedmetadata fired,
      // but the album may have been opened after that — re-paint from the player.
      const nowPlaying = Player.getCurrentTrack();
      if (nowPlaying) {
        const dur = Player.getDuration();
        if (isFinite(dur) && dur > 0) {
          UI.updateLibrarySongDuration(nowPlaying.id, dur);
        }
      }

      // Background cover + metadata enrichment for songs in this album.
      // Uses the same multi-pass pipeline as the browse folder view:
      // DB → ID3 blob parse → Last.fm → folder cover.jpg
      // _updateRowThumbnail now targets both .song-row and .top-list-item rows.
      if (enriched.length > 0 && Auth.getValidToken()) {
        const folderId = enriched.find(s => s.folderId)?.folderId || null;
        _prefetchAndApplyFolderCovers(folderId, enriched).catch(() => {});
        // Soft scan: lightweight ID3-only enrichment for songs not yet scanned.
        // _softScanFolder respects per-file manualAt/rescannedAt/softScannedAt guards
        // and the folder-level rescannedAt/manualAt guard internally.
        _softScanFolder(folderId, enriched).catch(() => {});
      }

      // Duration is captured from the audio element when each song plays (_onProgress).
      // No Drive API durationMs fallback — it is unreliable for audio files.
    } catch (err) {
      console.error('[App] onAlbumClick error:', err);
    }
  }

  /**
   * Save manual album-level edits from the detail view header.
   * Writes artist / album / year / thumbnailUrl to every track in the album.
   *
   * @param {string}   folderId — canonical folder ID for the album
   * @param {{artist:string, album:string, year:string, coverUrl:string}} patch
   * @param {string[]} [songIds] — explicit list of song IDs shown in the album view.
   *   When provided, ALL these IDs are updated regardless of their stored folderId.
   *   This is essential because some tracks may have a null or different folderId in
   *   the DB (e.g. added before Deep Scan ran), and a pure folderId filter would miss them.
   *   Falls back to folderId-only filter when songIds is not passed (legacy callers).
   */
  /**
   * @param {string}        folderId
   * @param {Object}        patch        - { artist, album, year, coverUrl }
   * @param {string[]|null} songIds      - explicit song ID list (preferred over folderId-only filter)
   * @param {Object}        options
   * @param {boolean}       [options.applyCoverToAll=false]
   *   When true, the coverUrl is also written to every song's individual thumbnailUrl.
   *   When false (default), coverUrl is stored only as a folder-level cover on the
   *   folder's own metadata record — it shows in the album header and library card
   *   but does NOT overwrite individual songs' thumbnails (important: embedded ID3
   *   covers would silently ignore an external thumbnailUrl anyway, so this separation
   *   makes the intended behaviour explicit and avoids confusing soft-scan overwrites).
   */
  async function onAlbumEdit(folderId, patch, songIds = null, options = {}) {
    if (!folderId && !songIds?.length) throw new Error('folderId or songIds required');
    const all  = await DB.getAllMeta();
    let songs;
    if (songIds?.length) {
      // Prefer the explicit ID list — covers every track currently visible in the album,
      // even those whose DB record lacks folderId.
      const idSet = new Set(songIds);
      songs = all.filter(m => idSet.has(m.id));
      // Also pick up any additional tracks in the same folder that somehow weren't in
      // the view (e.g. added mid-session) so the folder stays consistent.
      if (folderId) {
        const extra = all.filter(m => m.folderId === folderId && !idSet.has(m.id));
        songs = [...songs, ...extra];
      }
    } else {
      songs = all.filter(m => m.folderId === folderId);
    }
    if (songs.length === 0) throw new Error('No songs found for album');

    const manualAt  = Date.now();
    // Guard: reject blob: Object URLs (ephemeral) and the 'id3' sentinel (not a real URL)
    const newCoverUrl = (patch.coverUrl &&
                         !patch.coverUrl.startsWith('blob:') &&
                         patch.coverUrl !== 'id3') ? patch.coverUrl : null;

    // ── Folder-level cover (always) ───────────────────────────────────────────
    // Store coverUrl on the folder's own metadata record (id === folderId).
    // This is the "album header cover" — shown in the album detail header and
    // library grid card, immune to soft-scan overwrites on individual songs.
    if (newCoverUrl && folderId) {
      await DB.setMeta(folderId, { coverUrl: newCoverUrl, manualAt }).catch(() => {});
    }

    // ── Individual songs ──────────────────────────────────────────────────────
    for (const m of songs) {
      const update = { folderId, manualAt };
      if (patch.artist)  update.artist = patch.artist;
      if (patch.album)   update.album  = patch.album;
      if (patch.year)    update.year   = patch.year;
      // Always write thumbnailUrl to every song — same behaviour as Deep Scan.
      if (newCoverUrl) update.thumbnailUrl = newCoverUrl;
      await DB.setMeta(m.id, update);
    }

    // ── Cover caching ─────────────────────────────────────────────────────────
    if (newCoverUrl) {
      // Cache for every song (offline availability) and the folder record
      for (const m of songs) {
        _cacheExternalCover(m.id, newCoverUrl, true).catch(() => {});
      }
      // Always cache on the folder record itself (used for album header / grid card)
      _cacheExternalCover(folderId, newCoverUrl, true).catch(() => {});
    } else {
      // No external URL provided — for songs with embedded art, ensure thumbnailUrl:'id3'
      // is correctly stamped (it may have been corrupted by a previous save of a blob: URL).
      if (typeof Meta !== 'undefined') {
        for (const m of songs) {
          if (m.coverBlob && m.thumbnailUrl !== 'id3') {
            await DB.setMeta(m.id, { thumbnailUrl: 'id3' }).catch(() => {});
            const url = Meta.injectCover(m.id, m.coverBlob);
            if (url) {
              _updateRowThumbnail(m.id, url, true);
            }
          }
        }
      }
    }

    // ── Live update ───────────────────────────────────────────────────────────
    // Propagate text edits to in-memory caches → miniplayer reflects changes instantly.
    // Cover URL: only propagate to individual home-card/queue surfaces if applyCoverToAll,
    // since without it the home items still show their own embedded covers.
    const liveDbPatch = {};
    if (patch.artist)                         liveDbPatch.artist       = patch.artist;
    if (patch.album)                          liveDbPatch.album        = patch.album;
    if (patch.year)                           liveDbPatch.year         = patch.year;
    if (newCoverUrl) liveDbPatch.thumbnailUrl = newCoverUrl;
    _liveMetaUpdate(songs.map(m => m.id), liveDbPatch);

    if (typeof Sync !== 'undefined') Sync.push('metadata');
    if (_browseFolderId) _updateBrowseLegend(_browseFolderId);
    _invalidateSuggestionsCache(); // new artist/album names now available as suggestions
    UI.showToast(`${songs.length} ${UI.t('lbl_songs_updated')}`);
  }

  /**
   * Reset a single song's metadata to its raw ID3 values.
   * Parses the file blob (from DB cache or Drive), writes ID3 fields to DB,
   * clears manualAt so future enrichment can run, and updates all live UI surfaces.
   * If the file has an embedded cover (coverBlob), stamps thumbnailUrl:'id3' so the
   * blob takes priority over any stale external URL.
   *
   * @param {string} songId
   */
  async function onSongResetId3(songId) {
    if (!songId) return;

    // Evict session cache so Meta.parse gives a truly fresh parse with coverBlob
    if (typeof Meta !== 'undefined') Meta.revoke(songId);

    let id3 = null;
    // Prefer the already-cached blob in IndexedDB (no network cost)
    let blob = await DB.getCachedBlob(songId).catch(() => null);
    // Fall back to downloading the file head from Drive
    if (!blob && typeof Drive !== 'undefined' && typeof Auth !== 'undefined' && Auth.getValidToken?.()) {
      blob = await Drive.downloadFileHead(songId).catch(() => null);
    }
    if (blob && typeof Meta !== 'undefined') {
      id3 = await Meta.parse(songId, blob).catch(() => null);
    }

    const dbMeta = await DB.getMeta(songId).catch(() => null);

    // Build DB patch — true wipe + rebuild from ID3 only.
    // We use DB.bulkWriteMeta (direct IndexedDB put, no null-stripping) so null values
    // actually overwrite stale Last.fm / AudD / manually-edited fields in the DB record.
    // Mirrors exactly what the DS scan does on a full reset.
    const freshBlob    = id3?.coverBlob;
    const existingBlob = dbMeta?.coverBlob;
    const coverBlobToUse = freshBlob ?? existingBlob ?? null;

    const dbPatch = {
      manualAt:       0,
      auddTried:      false,
      mbTried:        false,
      softScannedAt:  null,
      displayName:    id3?.title  || null,
      artist:         id3?.artist || null,
      artistInferred: !id3?.artist,
      album:          id3?.album  || null,
      year:           id3?.year   || null,
      coverBlob:      coverBlobToUse,
      thumbnailUrl:   coverBlobToUse ? 'id3' : null,
      coverUrl:       null,   // wipe stale Last.fm / AudD external cover URLs
      normalGain:     null,   // force re-analysis on next play
      normalGainDb:   null,
      // v3.5.511 — el reset es una nueva verdad (doctrina "una sola fuente"):
      //   • resetAt: sin él, el merge de sync re-llenaba (fill-only) la URL
      //     vieja desde Drive y "volvía a aparecer" tras unos segundos.
      //   • skipAutoEnrich: veta que Last.fm/AudD/CAA re-escriban una URL.
      resetAt:        Date.now(),
      skipAutoEnrich: true,
    };

    // Direct put so null values literally overwrite stale data in IndexedDB.
    await DB.bulkWriteMeta([{ ...(dbMeta || {}), ...dbPatch, id: songId }]);

    // Clear stale s_cover from Drive appProperties so it can't be re-applied by
    // _prefetchAndApplyFolderCovers on the next session open. Fails silently if
    // the property doesn't exist or the Drive.file scope is unavailable.
    if (typeof Drive !== 'undefined' && Drive.setAppProperties) {
      Drive.setAppProperties(songId, { s_cover: null }).catch(() => {});
    }

    // Live-update text fields — always apply (even null) so stale values clear in live UI.
    // thumbnailUrl:'id3' must NOT go through _liveMetaUpdate (would corrupt Meta cache).
    _liveMetaUpdate([songId], {
      displayName: dbPatch.displayName,
      artist:      dbPatch.artist,
      album:       dbPatch.album,
      year:        dbPatch.year,
    });

    // Update cover in all visible surfaces
    let coverUrl = null; // hoisted so the player-update block below can read it
    if (coverBlobToUse && typeof Meta !== 'undefined') {
      // Meta.parse already injected coverUrl into cache if blob was freshly parsed;
      // otherwise injectCover creates the Object URL now.
      coverUrl = id3?.coverUrl;
      if (!coverUrl) coverUrl = Meta.injectCover(songId, coverBlobToUse);
      if (coverUrl) {
        _updateRowThumbnail(songId, coverUrl, true);
        _updateHomeCardThumbnail(songId, coverUrl, true);
        Player.patchQueueItem?.(songId, { thumbnailUrl: coverUrl });
      }
    }

    // Meta.revoke() above destroyed the Object URL the player's <img> was using,
    // causing the cover to go blank immediately. If this song is still playing,
    // push the new coverUrl (or null when there is no embedded art) directly to
    // the player UI now so it never flickers blank.
    {
      const _ct = Player.getCurrentTrack?.();
      if (_ct?.id === songId) {
        const _ep = {
          ..._ct,
          displayName:  dbPatch.displayName,
          artist:       dbPatch.artist,
          albumName:    dbPatch.album,
          year:         dbPatch.year,
          thumbnailUrl: coverUrl,
        };
        UI.updateMiniPlayer?.(_ep, Player.isPlaying());
        UI.updateExpandedPlayer?.(_ep, Player.isPlaying());
      }
    }

    // If this song is currently playing, reset the live normalizer gain so it
    // doesn't keep running with the old value until the next play.
    {
      const _ct = Player.getCurrentTrack?.();
      if (_ct?.id === songId) {
        _normalizingSet.delete(songId);
        Player.setNormalizerGain?.(1.0);
        _updateNormValueDisplay(null);
      }
    }

    _invalidateSuggestionsCache();
    if (typeof Sync !== 'undefined') Sync.push('metadata');
    if (_browseFolderId) _updateBrowseLegend(_browseFolderId);
  }

  /**
   * Reset metadata of all songs in an album or collection to their raw ID3 values.
   * Mirrors onSongResetId3 exactly, but applied to every song in the album.
   * For each song: revokes session cache, downloads blob from DB cache or Drive,
   * does a fresh Meta.parse, writes all ID3 fields + cover to DB, and updates
   * every live UI surface (browse row, home card, player if currently playing).
   * Songs are processed in small batches to avoid blocking for large albums.
   *
   * @param {string}   folderId
   * @param {string[]} [songIds] — explicit list from the current album/collection view
   */
  async function onAlbumResetId3(folderId, songIds) {
    if (!folderId && !songIds?.length) throw new Error('folderId or songIds required');

    const all = await DB.getAllMeta();
    let songs;
    if (songIds?.length) {
      const idSet = new Set(songIds);
      songs = all.filter(m => idSet.has(m.id));
      if (folderId) {
        const extra = all.filter(m => m.folderId === folderId && !idSet.has(m.id));
        songs = [...songs, ...extra];
      }
    } else {
      songs = all.filter(m => m.folderId === folderId);
    }
    if (songs.length === 0) throw new Error('No songs found');

    const hasToken = typeof Auth !== 'undefined' && Auth.getValidToken?.();
    const canDrive = typeof Drive !== 'undefined' && hasToken;

    // Process songs in batches of 3 to avoid blocking on large albums
    const BATCH = 3;
    for (let i = 0; i < songs.length; i += BATCH) {
      const batch = songs.slice(i, i + BATCH);
      await Promise.all(batch.map(async (m) => {

        // 1. Evict session cache so Meta.parse gives a truly fresh parse with coverBlob
        if (typeof Meta !== 'undefined') Meta.revoke(m.id);

        // 2. Get the raw audio blob — prefer already-cached, fall back to Drive download
        let blob = await DB.getCachedBlob(m.id).catch(() => null);
        if (!blob && canDrive) {
          blob = await Drive.downloadFileHead(m.id).catch(() => null);
        }

        // 3. Fresh ID3 parse (coverBlob is only returned by a live parse, not from Meta cache)
        let id3 = null;
        if (blob && typeof Meta !== 'undefined') {
          id3 = await Meta.parse(m.id, blob).catch(() => null);
        }

        // 4. Build DB patch — true wipe + rebuild from ID3 only.
        // Use DB.bulkWriteMeta (direct put, no null-stripping) so null values actually
        // overwrite stale Last.fm / AudD / manually-edited fields. Mirrors DS scan behavior.
        const freshBlob      = id3?.coverBlob;
        const existingBlob   = m.coverBlob;
        const coverBlobToUse = freshBlob ?? existingBlob ?? null;

        const dbPatch = {
          manualAt:       0,
          auddTried:      false,
          mbTried:        false,
          softScannedAt:  null,
          displayName:    id3?.title  || null,
          artist:         id3?.artist || null,
          artistInferred: !id3?.artist,
          album:          id3?.album  || null,
          year:           id3?.year   || null,
          coverBlob:      coverBlobToUse,
          thumbnailUrl:   coverBlobToUse ? 'id3' : null,
          coverUrl:       null,   // wipe stale Last.fm / AudD external cover URLs
          normalGain:     null,   // force re-analysis — ID3 reset may change actual loudness
          normalGainDb:   null,
          // v3.5.511 — mismas marcas que onSongResetId3: resetAt bloquea el
          // re-llenado del merge de sync; skipAutoEnrich veta Last.fm/AudD/CAA.
          resetAt:        Date.now(),
          skipAutoEnrich: true,
        };

        // Direct put so null values literally overwrite stale data in IndexedDB.
        await DB.bulkWriteMeta([{ ...m, ...dbPatch, id: m.id }]).catch(() => {});

        // Clear stale s_cover from Drive appProperties (mismo fix que el reset
        // individual) — sin esto, _prefetchAndApplyFolderCovers lo re-aplicaba
        // en la siguiente sesión y la URL "volvía a aparecer".
        if (typeof Drive !== 'undefined' && Drive.setAppProperties) {
          Drive.setAppProperties(m.id, { s_cover: null }).catch(() => {});
        }

        // 5. Live-update text fields — always apply so stale values clear in live UI.
        _liveMetaUpdate([m.id], {
          displayName: dbPatch.displayName,
          artist:      dbPatch.artist,
          album:       dbPatch.album,
          year:        dbPatch.year,
        });

        // 6. Update cover in all visible surfaces
        let coverUrl = null;
        if (coverBlobToUse && typeof Meta !== 'undefined') {
          coverUrl = id3?.coverUrl;
          if (!coverUrl) coverUrl = Meta.injectCover(m.id, coverBlobToUse);
          if (coverUrl) {
            _updateRowThumbnail(m.id, coverUrl, true);
            _updateHomeCardThumbnail(m.id, coverUrl, true);
            Player.patchQueueItem?.(m.id, { thumbnailUrl: coverUrl });
          }
        }

        // 7. If this song is currently playing, refresh mini/expanded player immediately
        const _ct = Player.getCurrentTrack?.();
        if (_ct?.id === m.id) {
          const _ep = {
            ..._ct,
            displayName:  dbPatch.displayName,
            artist:       dbPatch.artist,
            albumName:    dbPatch.album,
            year:         dbPatch.year,
            thumbnailUrl: coverUrl,
          };
          UI.updateMiniPlayer?.(_ep, Player.isPlaying());
          UI.updateExpandedPlayer?.(_ep, Player.isPlaying());
        }
      }));
    }

    // If the currently playing song was among the reset batch, clear its live gain.
    {
      const _ct = Player.getCurrentTrack?.();
      if (_ct && songs.some(s => s.id === _ct.id)) {
        _normalizingSet.delete(_ct.id);
        Player.setNormalizerGain?.(1.0);
        _updateNormValueDisplay(null);
      }
    }

    _invalidateSuggestionsCache();
    if (typeof Sync !== 'undefined') Sync.push('metadata');
    if (_browseFolderId) _updateBrowseLegend(_browseFolderId);
    UI.showToast?.(`${songs.length} ${UI.t('toast_reset_id3_done')}`);
  }

  /**
   * Save individual song metadata edits (from the song-edit modal).
   * Writes all changed fields to DB, updates every in-memory layer and
   * visible UI surface immediately — no reload required.
   *
   * @param {string} songId
   * @param {{displayName?:string, artist?:string, album?:string, year?:string, coverUrl?:string}} patch
   */
  async function onSongEdit(songId, patch) {
    if (!songId) throw new Error('songId required');

    // Read existing meta BEFORE the write — needed for Soundrop reorganization comparison
    const existingMeta = await DB.getMeta(songId).catch(() => null);

    const dbPatch = { manualAt: Date.now() };
    if (patch.displayName) dbPatch.displayName  = patch.displayName;
    if (patch.artist)      dbPatch.artist       = patch.artist;
    if (patch.album)       dbPatch.album        = patch.album;
    if (patch.year)        dbPatch.year         = patch.year;

    // Cover URL — store as thumbnailUrl; also cache the blob for offline use
    const newCoverUrl = patch.coverUrl && !patch.coverUrl.startsWith('blob:')
      ? patch.coverUrl : null;
    if (newCoverUrl) {
      dbPatch.thumbnailUrl = newCoverUrl;
      _cacheExternalCover(songId, newCoverUrl, true).catch(() => {});
    }

    await DB.setMeta(songId, dbPatch);

    // Propagate to Meta cache + player queue + all visible surfaces
    _liveMetaUpdate([songId], dbPatch);

    // Also patch Meta cache title field (liveMetaUpdate uses 'displayName' → 'title')
    if (patch.displayName && typeof Meta !== 'undefined') {
      Meta.forcePatch(songId, { title: patch.displayName });
    }

    _invalidateSuggestionsCache();
    if (typeof Sync !== 'undefined') Sync.push('metadata');
    if (_browseFolderId) _updateBrowseLegend(_browseFolderId);

    // Refresh home if visible so recents/top-played cards show updated info
    if (UI.getCurrentView() === 'home') _loadHomeData().catch(() => {});

    // Soundrop file reorganization — trigger whenever the file lives inside the
    // Soundrop folder tree, regardless of any saved flag. This covers songs saved
    // before soundropSaved was introduced and songs synced from other devices.
    if (patch.artist || patch.album || patch.displayName) {
      _isInSoundropFolder(existingMeta?.folderId).then(inSoundrop => {
        if (inSoundrop) {
          _reorganizeSoundropFile(songId, existingMeta, patch).catch(err => {
            console.warn('[App] Soundrop reorganize failed:', err?.message);
          });
        }
      }).catch(err => console.warn('[App] _isInSoundropFolder error:', err));
    }
  }

  /**
   * Check if a folderId is anywhere in the Soundrop folder tree by walking
   * up the hierarchy (max 3 levels: album → artist → Soundrop root).
   * Strategy: local DB first (fast), Drive API fallback for folders not yet in DB
   * (e.g. songs saved before folderHierarchy was written). Caches Drive results.
   * @param {string} folderId
   * @returns {Promise<boolean>}
   */
  async function _isInSoundropFolder(folderId) {
    if (!folderId) return false;
    const canDrive = typeof Drive !== 'undefined' && typeof Auth !== 'undefined' && Auth.getValidToken?.();
    for (let depth = 0; depth < 3; depth++) {
      // 1. Try local DB first
      const meta = await DB.getMeta(folderId).catch(() => null);
      let name     = meta?.name     || null;
      let parentId = meta?.folderId || null;

      // 2. Fall back to Drive API if:
      //    a) folder not in DB at all (name is null), OR
      //    b) folder is in DB but parentId is null and it's not the Soundrop root itself
      //       (parentId missing = folder was stored without its parent, e.g. from an old scan)
      const needsDrive = canDrive && (!name || (!parentId && (name || '').trim().toLowerCase() !== 'soundrop'));
      if (needsDrive) {
        const info = await Drive.getFileInfo(folderId).catch(() => null);
        if (!info) return false;
        name     = info.name         || name || null;
        parentId = info.parents?.[0] || null;
        // Update DB with the real parentId so future calls are local
        DB.setMeta(folderId, { id: folderId, name, folderId: parentId || undefined }).catch(() => {});
      }

      if (!name) return false;
      if (name.trim().toLowerCase() === 'soundrop') return true;
      if (!parentId) return false;
      folderId = parentId;
    }
    return false;
  }

  /**
   * Move and/or rename a Soundrop-saved Drive file to match updated metadata.
   * Target path: Soundrop/{Artist}/{Album}/{Artist - Title.mp3}
   * Only reorganizes if the artist, album, or title actually changed.
   * Runs in the background — failures are non-fatal (logged only).
   *
   * @param {string} songId       — Drive file ID
   * @param {object} oldMeta      — DB meta snapshot before the edit
   * @param {object} patch        — fields that were just edited (may be partial)
   */
  async function _reorganizeSoundropFile(songId, oldMeta, patch) {
    if (!Auth.isAuthenticated() || typeof Drive === 'undefined') return;

    // Resolve effective values: edited value → existing DB value → empty
    const artist = (patch.artist      ?? oldMeta.artist      ?? '').trim();
    const album  = (patch.album       ?? oldMeta.album       ?? '').trim();
    const title  = (patch.displayName ?? oldMeta.displayName ?? oldMeta.name ?? '').trim();

    // Build new target folder path inside Soundrop root
    const soundropRootId = await Drive.findOrCreateFolder('Soundrop', _rootFolderId);
    let newFolderId = soundropRootId;
    if (artist) {
      newFolderId = await Drive.findOrCreateFolder(artist, soundropRootId);
      if (album) {
        newFolderId = await Drive.findOrCreateFolder(album, newFolderId);
      }
    }

    const oldFolderId = oldMeta.folderId;
    const folderChanged = oldFolderId && oldFolderId !== newFolderId;

    // Build new filename: "Artist - Title.mp3"  (or just "Title.mp3" if no artist)
    const newName = artist ? `${artist} - ${title}.mp3` : `${title}.mp3`;
    const nameChanged = newName !== (oldMeta.name ?? '');

    if (!folderChanged && !nameChanged) return; // nothing to do

    // Single PATCH call: move + rename together when both change
    await Drive.updateFileMeta(songId, {
      ...(nameChanged   ? { name: newName }                                    : {}),
      ...(folderChanged ? { addParents: newFolderId, removeParents: oldFolderId } : {}),
    });

    // Keep DB in sync with the new Drive state
    const dbUpdate = {};
    if (folderChanged) dbUpdate.folderId = newFolderId;
    if (nameChanged)   dbUpdate.name     = newName;
    await DB.setMeta(songId, dbUpdate);

    console.log(`[App] Soundrop reorganized: "${newName}" → ${artist || '(root)'}/${album || ''}`);
    UI.showToast(`📁 ${newName}`, 'success');
    // v3.5.521: sin deep-clean automático — las carpetas vacías que deje la
    // reorganización se borran solo manualmente (menú contextual → Eliminar).
  }

  /**
   * Scan the entire Soundrop folder tree and trash any empty subfolders.
   * Walks two levels deep (artist → album). Safe: never touches soundropRootId itself.
   * ⚠️ v3.5.521: YA NO SE LLAMA AUTOMÁTICAMENTE — decisión de Erick: las
   * carpetas (vacías o no) solo se borran de forma MANUAL desde el menú
   * contextual. Se conserva por si se quiere exponer como acción manual.
   * @param {string} soundropRootId
   */
  // Returns true if any folders were deleted (so the caller can decide to refresh).
  async function _deepCleanSoundropFolders(soundropRootId) {
    if (!soundropRootId) return false;

    let anyDeleted = false;

    // List artist-level folders
    const rootPage = await Drive.listFolder(soundropRootId).catch(() => null);
    if (!rootPage) return false;

    for (const artistFolder of rootPage.folders) {
      // List album-level folders inside this artist
      const artistPage = await Drive.listFolder(artistFolder.id).catch(() => null);
      if (!artistPage) continue;

      // Trash empty album-level folders
      for (const albumFolder of artistPage.folders) {
        const albumPage = await Drive.listFolder(albumFolder.id).catch(() => null);
        if (!albumPage) continue;
        if (albumPage.folders.length === 0 && albumPage.files.length === 0) {
          await Drive.trashFile(albumFolder.id).catch(() => {});
          DB.setMeta(albumFolder.id, { id: albumFolder.id, deletedAt: Date.now() }).catch(() => {});
          anyDeleted = true;
        }
      }

      // Re-check artist folder after potential album deletions
      const artistPage2 = await Drive.listFolder(artistFolder.id).catch(() => null);
      if (artistPage2 && artistPage2.folders.length === 0 && artistPage2.files.length === 0) {
        await Drive.trashFile(artistFolder.id).catch(() => {});
        DB.setMeta(artistFolder.id, { id: artistFolder.id, deletedAt: Date.now() }).catch(() => {});
        anyDeleted = true;
      }
    }
    return anyDeleted;
  }

  /**
   * Rename a single track's display name (from the album detail inline editor).
   * Writes to DB, patches in-memory caches, and syncs.
   * @param {string} songId
   * @param {string} newName
   */
  async function onTrackRename(songId, newName) {
    if (!songId || !newName?.trim()) return;
    const name = newName.trim();
    await DB.setMeta(songId, { displayName: name, manualAt: Date.now() });
    _liveMetaUpdate([songId], { displayName: name });
    if (typeof Sync !== 'undefined') Sync.push('metadata');
    if (_browseFolderId) _updateBrowseLegend(_browseFolderId);
  }

  /** Called from the "Nueva playlist" button rendered inside the Playlists tab. */
  async function _onNewPlaylist() {
    const name = prompt(UI.t('prompt_playlist_name'), UI.t('prompt_playlist_default'));
    if (!name || !name.trim()) return;
    await DB.createPlaylist(name.trim());
    UI.showToast(`"${name.trim()}" — ${UI.t('toast_pl_created')}`);
    _loadPlaylists();
    Sync.push('playlists');
  }

  async function onPlaylistClick(pl) {
    try {
      // Load full playlist from DB to get fresh songIds
      const fullPl = await DB.getPlaylist(pl.id).catch(() => pl);
      const songIds = (fullPl || pl).songIds || [];
      // lastPlayedAt se estampa solo cuando se REPRODUCE, no al navegar (ver onPlaylistPlay / onPlaylistDetailPlay)
      if (songIds.length === 0) {
        UI.renderPlaylistDetail([], pl.name, fullPl || pl);
        UI.setActiveSongRow(Player.getCurrentTrack()?.id ?? null);
        _libPlLastDetailPl = fullPl || pl; // remember for tab-switch restore
        if (!document.getElementById('lib-pl-two-col')) {
          _libInDetail        = true;
          _libDetailRestoreFn = () => onPlaylistClick(fullPl || pl);
        }
        return;
      }
      // Fetch cached metadata and resolve cover URL for each song
      const songs = (await Promise.all(
        songIds.map(async id => {
          const m = await DB.getMeta(id).catch(() => null);
          if (!m) return null;
          // Resolve cover via the same chain used by favorites: DB coverBlob → Meta cache
          const thumbnailUrl = await _resolveCoverUrl(id, m.thumbnailUrl);
          // Safety net for SD tracks: always reconstruct isSoundrop + videoId from the
          // id prefix if missing in DB (same logic as _loadHomeData).  Without this,
          // songs whose DB record lacks these fields play as Drive tracks and fail.
          const isSd    = m.isSoundrop || (id || '').startsWith('sd_');
          const videoId = m.videoId    || (isSd ? (id || '').slice(3) : null);
          // _playlistId lets the context menu offer "Remove from playlist"
          return { id, ...m, thumbnailUrl, _playlistId: (fullPl || pl).id,
                   isSoundrop: isSd || false, videoId: videoId || null };
        })
      )).filter(Boolean);
      UI.renderPlaylistDetail(songs, pl.name, fullPl || pl);
      UI.setActiveSongRow(Player.getCurrentTrack()?.id ?? null);
      _libPlLastDetailPl = fullPl || pl; // remember for tab-switch restore
      // Scroll left pane so the active playlist item is visible
      requestAnimationFrame(() => {
        const active = document.querySelector('#lib-pl-list-pane .lib-pl-item.active');
        active?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      });
      // Single-pane mode (mobile): detail takes over the content area — mark as
      // drill-down so nav Home → Library restores this playlist view.
      if (!document.getElementById('lib-pl-two-col')) {
        _libInDetail        = true;
        _libDetailRestoreFn = () => onPlaylistClick(fullPl || pl);
      }
      // Fetch durations from YouTube for SD tracks still missing durationSec
      const sdNoDur = songs.filter(s => s.isSoundrop && !(s.durationSec > 0) && s.videoId);
      if (sdNoDur.length && typeof Soundrop !== 'undefined') {
        Soundrop.fetchDurations(sdNoDur.map(s => s.videoId)).then(durMap => {
          sdNoDur.forEach(s => {
            const dur = durMap.get(s.videoId);
            if (!(dur > 0)) return;
            DB.setMeta(s.id, { durationSec: dur }).catch(() => {});
            UI.updateLibrarySongDuration(s.id, dur);
          });
        }).catch(() => {});
      }

      // Soft scan: ID3 metadata + covers for all songs in the playlist
      _softScanItems(songs).catch(() => {});
      // Drive fallback: fetch thumbnailLink for songs still without cover after local passes
      _driveThumbFallback(
        songs.filter(s => !s.thumbnailUrl),
        _songRowHasCover,
        _updateSongRowThumb
      ).catch(() => {});
    } catch (err) {
      console.error('[App] onPlaylistClick error:', err);
      UI.showToast(UI.t('toast_playlist_error'), 'error');
    }
  }

  /* ── Playlist actions (from sidebar context menu) ───────── */

  async function _getPlaylistSongs(pl) {
    const fullPl = await DB.getPlaylist(pl.id).catch(() => pl);
    const songIds = (fullPl || pl).songIds || [];
    return (await Promise.all(
      songIds.map(async id => {
        const cached = _itemCache.get(id);
        if (cached) return cached;
        const m = await DB.getMeta(id).catch(() => null);
        if (!m) return null;
        // Safety net: reconstruct isSoundrop + videoId from sd_ prefix if missing in DB
        const isSd    = m.isSoundrop || (id || '').startsWith('sd_');
        const videoId = m.videoId    || (isSd ? (id || '').slice(3) : null);
        return { id, ...m, isSoundrop: isSd || false, videoId: videoId || null };
      })
    )).filter(Boolean);
  }

  async function onPlaylistPlay(pl) {
    try {
      const songs = await _getPlaylistSongs(pl);
      if (songs.length === 0) { UI.showToast(UI.t('toast_playlist_empty'), 'error'); return; }
      // Stamp lastPlayedAt only on actual playback
      if (pl.id) DB.updatePlaylist(pl.id, { lastPlayedAt: Date.now() }).catch(() => {});
      _resetRadio();
      songs.forEach(s => _cacheItem(s));
      Player.setQueue(songs, 0);
      // v3.5.512: playlist = colección — radio agrega +25 por artista variado al agotarse
      _activateRadioForSongs(songs).catch(() => {});
    } catch (err) { UI.showToast(UI.t('toast_playlist_play_error'), 'error'); }
  }

  async function onPlaylistQueue(pl, mode) {
    try {
      const songs = await _getPlaylistSongs(pl);
      if (songs.length === 0) { UI.showToast(UI.t('toast_playlist_empty'), 'error'); return; }
      if (mode === 'next') Player.insertNext(songs);
      else                 Player.appendToQueue(songs);
      UI.showToast(mode === 'next' ? UI.t('play_next') : UI.t('play_after'));
    } catch (err) { UI.showToast(UI.t('toast_folder_error'), 'error'); }
  }

  async function onRenamePlaylist(pl) {
    const newName = prompt(UI.t('prompt_rename_playlist'), pl.name);
    if (!newName || newName.trim() === pl.name) return;
    await DB.updatePlaylist(pl.id, { name: newName.trim() });
    UI.showToast(`"${newName.trim()}" — ${UI.t('ctx_rename').toLowerCase()}`);
    _loadPlaylists();
    Sync.push('playlists');
  }

  async function onDeletePlaylist(pl) {
    // v3.5.515: popup propio de confirmación (ES/EN) — reutiliza el modal
    // genérico #eq-del-modal (título/mensaje/botones se setean al abrir).
    const modal = document.getElementById('eq-del-modal');
    if (!modal) {
      // Fallback sin modal: confirm nativo
      if (!confirm(`${UI.t('confirm_delete_playlist')} "${pl.name}"?`)) return;
      return _doDeletePlaylist(pl);
    }
    document.getElementById('eq-del-title').textContent = UI.t('pl_del_title') || 'Eliminar playlist';
    document.getElementById('eq-del-msg').textContent =
      `${UI.t('pl_del_msg') || '¿Eliminar la playlist'} "${pl.name}"?`;
    document.getElementById('btn-eq-del-cancel').textContent  = UI.t('cancel_btn')     || 'Cancelar';
    document.getElementById('btn-eq-del-confirm').textContent = UI.t('pl_del_confirm') || 'Eliminar';
    const close = () => { modal.style.display = 'none'; };
    // onclick (no addEventListener): el modal se reusa — evita acumular listeners
    document.getElementById('btn-eq-del-close').onclick      = close;
    document.getElementById('btn-eq-del-cancel').onclick     = close;
    document.getElementById('eq-del-modal-backdrop').onclick = close;
    document.getElementById('btn-eq-del-confirm').onclick = () => {
      close();
      _doDeletePlaylist(pl).catch(() => {});
    };
    modal.style.display = '';
  }

  async function _doDeletePlaylist(pl) {
    await DB.deletePlaylist(pl.id);
    UI.showToast(`"${pl.name}" — ${UI.t('ctx_delete').toLowerCase()}`);
    _loadPlaylists();
    Sync.pushNow('playlists'); // immediate — prevents reappearing on re-login if session ends before debounce fires
    // If this playlist was showing in detail pane, clear it
    const container = document.getElementById('lib-detail-content');
    if (container) container.innerHTML = '';
  }

  /**
   * Remove a single song from a playlist (called from song context menu).
   * @param {string} songId
   * @param {string} playlistId
   */
  async function onRemoveFromPlaylist(songId, playlistId) {
    try {
      await DB.removeFromPlaylist(playlistId, songId);
      UI.showToast(UI.t('toast_removed_pl'));
      // Refresh detail pane with updated song list
      const pl = await DB.getPlaylist(playlistId).catch(() => null);
      if (pl) onPlaylistClick(pl);
      // Refresh sidebar covers (song count may have changed)
      _loadPlaylists();
    } catch (err) {
      UI.showToast(UI.t('toast_pl_remove_error'), 'error');
    }
  }

  /* ── Queue panel actions ─────────────────────────────────── */

  /**
   * Jump to a specific queue position (called from queue panel item click).
   * @param {number} queueIndex
   */
  function onQueueItemClick(queueIndex) {
    Player.jumpTo(queueIndex);
    // Stay on queue panel so user can see the new current track highlighted
    const { queue, index } = Player.getQueue();
    UI.renderQueuePanel(queue, index);
    _prefetchQueueCovers(queue).catch(() => {});
  }

  /**
   * Remove a track from the queue (called from queue panel × button).
   * @param {number} queueIndex
   */
  function onQueueItemRemove(queueIndex) {
    Player.removeFromQueue(queueIndex);
    // renderQueuePanel will be called via _onQueueChange → already handles it
  }

  /* ── Mini-player events ──────────────────────────────────── */

  function onMiniPlayerClick(e) {
    // Prevent click-through when buttons are tapped
    if (e.target.closest('button')) return;
    const track = Player.getCurrentTrack();
    if (!track) return;
    // Queue open (mobile)? → close it to reveal the now-playing view
    if (UI.isQueuePanelVisible?.() && !window.matchMedia('(min-width: 768px)').matches) {
      UI.showQueuePanel(false);
      return;
    }
    // Make the player visible FIRST so _applyMarquee can measure the container width.
    // Calling updateExpandedPlayer while display:none causes clientWidth/scrollWidth = 0,
    // which breaks the marquee measurement even with rAF retries.
    UI.setExpandedPlayerVisible(true);
    const dur = Player.getDuration();
    const cur = Player.getCurrentTime?.() || 0;
    UI.updateExpandedPlayerProgress(cur, dur);
    UI.updateExpandedPlayer(_enrichTrack(track), Player.isPlaying());
  }

  function _closeExpandedPlayer() {
    UI.setExpandedPlayerVisible(false);
  }

  /* ── Lyrics helpers ─────────────────────────────────────────
   * Opens the lyrics panel, fetches/shows lyrics for the current
   * track. Lyrics are prefetched after all recognition passes, so
   * most of the time the result is already in cache.
   */
  // ── Lyrics font size ─────────────────────────────────────────────────────
  const LYRICS_FONT_MIN = 10;
  const LYRICS_FONT_MAX = 26;
  let _lyricsFontSize = parseInt(localStorage.getItem('savart_lyrics_font') || '14', 10);

  function _applyLyricsFontSize() {
    const sz = `${_lyricsFontSize}px`;
    const el1 = document.getElementById('lyrics-content');
    const el2 = document.getElementById('lyrics-content-overlay');
    if (el1) el1.style.fontSize = sz;
    if (el2) el2.style.fontSize = sz;
  }

  function _setLyricsFontSize(delta) {
    _lyricsFontSize = Math.max(LYRICS_FONT_MIN, Math.min(LYRICS_FONT_MAX, _lyricsFontSize + delta));
    localStorage.setItem('savart_lyrics_font', String(_lyricsFontSize));
    _applyLyricsFontSize();
  }

  // ── Desktop: is the lyrics overlay currently open? ───────────────────────
  function _isLyricsOverlayOpen() {
    return document.getElementById('overlay-lyrics')?.classList.contains('visible');
  }

  function _openLyricsView() {
    if (window.innerWidth >= 768) {
      // Desktop: centered overlay (like EQ), player column stays untouched
      document.getElementById('overlay-lyrics')?.classList.add('visible');
    } else {
      // Mobile: slide up inside expanded player (existing behaviour)
      const expanded = document.getElementById('player-expanded');
      if (!expanded) return;
      expanded.classList.remove('showing-queue');
      expanded.classList.add('showing-lyrics');
    }
    _applyLyricsFontSize();
    _loadLyricsForCurrentTrack();
  }

  function _closeLyricsView() {
    if (window.innerWidth >= 768) {
      // Desktop: hide overlay
      document.getElementById('overlay-lyrics')?.classList.remove('visible');
    } else {
      // Mobile: slide-down animation
      const expanded = document.getElementById('player-expanded');
      if (!expanded) return;
      expanded.classList.add('hiding-lyrics');
      const lyricsView = expanded.querySelector('.pexp-lyrics-view');
      const finish = () => expanded.classList.remove('showing-lyrics', 'hiding-lyrics');
      if (lyricsView) {
        lyricsView.addEventListener('animationend', finish, { once: true });
      }
      setTimeout(finish, 350); // fallback if animationend doesn't fire
    }
  }

  async function _loadLyricsForCurrentTrack() {
    // Desktop uses #lyrics-content-overlay inside #overlay-lyrics; mobile uses #lyrics-content
    const lyricsContent = window.innerWidth >= 768
      ? document.getElementById('lyrics-content-overlay')
      : document.getElementById('lyrics-content');
    if (!lyricsContent) return;

    const track = Player.getCurrentTrack();
    if (!track) {
      lyricsContent.innerHTML = `<div class="lyrics-status">${UI.t('lyrics_not_found')}</div>`;
      return;
    }

    // Resolve artist + title from in-memory meta cache, then DB
    const inMem  = (typeof Meta !== 'undefined') ? Meta.getCached(track.id) : null;
    const dbMeta = await DB.getMeta(track.id).catch(() => null);
    const artist = inMem?.artist || dbMeta?.artist || '';
    const title  = inMem?.title  || dbMeta?.displayName || track.displayName || track.name || '';

    if (!artist || !title) {
      lyricsContent.innerHTML = `<div class="lyrics-status">${UI.t('lyrics_not_found')}</div>`;
      return;
    }

    if (typeof Lyrics === 'undefined') {
      lyricsContent.innerHTML = `<div class="lyrics-status">${UI.t('lyrics_not_found')}</div>`;
      return;
    }

    // Check if already cached (prefetch may have completed)
    const cached = Lyrics.getCached(artist, title);
    if (cached !== undefined) {
      _renderLyricsContent(lyricsContent, cached, track.id);
      return;
    }

    // Show loading state, then fetch
    lyricsContent.innerHTML = `<div class="lyrics-status">${UI.t('lyrics_loading')}</div>`;
    const lyrics = await Lyrics.fetch(artist, title).catch(() => null);

    // Guard: track may have changed while fetching
    if (Player.getCurrentTrack()?.id !== track.id) return;
    _renderLyricsContent(lyricsContent, lyrics, track.id);
  }

  function _renderLyricsContent(container, lyrics) {
    if (!lyrics) {
      container.innerHTML = `<div class="lyrics-status">${UI.t('lyrics_not_found')}</div>`;
      return;
    }
    container.innerHTML = '';
    const div = document.createElement('div');
    div.textContent = lyrics;
    container.appendChild(div);
  }

  /**
   * Navigate Browse to the folder containing the currently playing track.
   */
  async function goToCurrentTrackFolder() {
    const track = Player.getCurrentTrack();
    if (!track) return;

    try {
      // Source 1: item cache (items browsed from Drive, have parents[])
      const cached   = _resolveItemById(track.id);
      let folderId   = cached?.parents?.[0]
                    || track?.parents?.[0]
                    || track?.folderId;

      // Source 2: ask Drive directly for this file's parent (always works)
      if (!folderId) {
        const fileInfo = await Drive.getFileInfo(track.id);
        folderId = fileInfo?.parents?.[0];
      }

      if (!folderId) { UI.showToast(UI.t('toast_no_folder')); return; }

      const folder = await Drive.getFileInfo(folderId);
      _breadcrumb  = [];
      _openFolder({ id: folder.id, name: folder.name });

      // On mobile the player is a full-screen overlay — close it so Browse is visible
      UI.setExpandedPlayerVisible(false);
    } catch (err) {
      UI.showToast(UI.t('toast_folder_open_error'), 'error');
    }
  }

  /* ── Folder play (from context menu "Reproducir") ────────── */

  /**
   * Play a folder immediately — fetches all playable songs and sets queue.
   * Different from onFolderClick() which navigates into the folder.
   */
  async function onFolderPlay(folder) {
    try {
      const { files } = await Drive.listFolderAll(folder.id);
      const playable  = files.filter(f => f.isPlayable);
      if (playable.length === 0) {
        UI.showToast(UI.t('toast_folder_no_songs'), 'error');
        return;
      }
      _resetRadio();
      playable.forEach(f => _cacheItem(f));
      Player.setQueue(playable, 0);
      _activateRadioForSongs(playable).catch(() => {}); // +25 artist songs after folder
      UI.showToast(`▶ ${folder.name} · ${playable.length} ${UI.t('songs').toLowerCase()}`);
    } catch (err) {
      UI.showToast(UI.t('toast_folder_error'), 'error');
      console.error('[App] onFolderPlay error:', err);
    }
  }

  /* ── Album context-menu actions (Library) ───────────────── */

  /**
   * Resolve album songs from DB (by folderId), sorted by track then name.
   * @param {Object} album — { folderId, name, artist }
   * @returns {Promise<Object[]>} playable song items
   */
  async function _resolveAlbumSongs(album) {
    const all = await DB.getAllMeta();
    const songs = album.folderId
      ? all.filter(m => m.folderId === album.folderId)
      : all.filter(m => (m.album || '').toLowerCase() === (album.name || '').toLowerCase());
    return songs
      .map(m => ({
        id:          m.id,
        name:        m.name        || m.id,
        displayName: m.displayName || m.name || m.id,
        artist:      m.artist      || '',
        album:       m.album       || album.name || '',
        year:        m.year        || '',
        track:       m.track       || '',
        thumbnailUrl:m.thumbnailUrl || null,
        folderId:    m.folderId    || null,
      }))
      .sort((a, b) => {
        const ta = parseInt(a.track, 10), tb = parseInt(b.track, 10);
        if (!isNaN(ta) && !isNaN(tb)) return ta - tb;
        if (!isNaN(ta)) return -1;
        if (!isNaN(tb)) return  1;
        return (a.displayName || a.name).localeCompare(b.displayName || b.name);
      });
  }

  /** Play all songs in an album immediately. */
  async function onAlbumPlay(album) {
    try {
      const songs = await _resolveAlbumSongs(album);
      if (!songs.length) { UI.showToast(UI.t('toast_folder_no_songs'), 'error'); return; }
      _resetRadio();
      songs.forEach(s => _cacheItem(s));
      Player.setQueue(songs, 0);
      _activateRadioForSongs(songs).catch(() => {}); // +25 artist songs after album
      UI.showToast(`▶ ${album.name} · ${songs.length} ${UI.t('songs').toLowerCase()}`);
    } catch (err) {
      UI.showToast(UI.t('toast_folder_error'), 'error');
    }
  }

  /** Insert/append album songs in the queue. mode = 'next' | 'end' */
  async function onAlbumQueue(album, mode) {
    try {
      const songs = await _resolveAlbumSongs(album);
      if (!songs.length) { UI.showToast(UI.t('toast_folder_no_songs'), 'error'); return; }
      songs.forEach(s => _cacheItem(s));
      if (mode === 'next') Player.insertNext(songs);
      else                 Player.appendToQueue(songs);
      UI.showToast(mode === 'next'
        ? `${songs.length} ${UI.t('songs').toLowerCase()} — ${UI.t('play_next').toLowerCase()}`
        : `${songs.length} ${UI.t('songs').toLowerCase()} — ${UI.t('play_after').toLowerCase()}`
      );
    } catch (err) {
      UI.showToast(UI.t('toast_folder_error'), 'error');
    }
  }

  /**
   * "Ir al álbum" — navigate to Library → Albums and open the album detail
   * that contains the given song. Falls back to a toast if the folder cannot
   * be resolved.
   * @param {DriveItem} song
   */
  /**
   * Navigate to the Library screen WITHOUT triggering _setLibTab(_currentLibTab),
   * which would kick off an async load of the current tab and race with the
   * tab we're about to set immediately after (albums / artists).
   */
  function _navToLibrary() {
    if (!window.matchMedia('(min-width: 768px)').matches) {
      UI.setExpandedPlayerVisible(false);
    }
    UI.showView('library');
    UI.updateSearchChipCounts(null);
    // [STALE-FIX] If sync completed while user was on another tab, re-render now.
    // To revert: remove this block (4 lines).
    if (_libStale && !_libInDetail) {
      _libStale = false;
      _setLibTab(_currentLibTab || 'albums');
    }
  }

  async function onGoToAlbum(song) {
    // Resolve the album folder ID using the same priority chain as onGoToFolder
    let folderId = song.parents?.[0] || song.folderId;

    if (!folderId) {
      const dbMeta = await DB.getMeta(song.id).catch(() => null);
      folderId = dbMeta?.folderId;
    }

    if (!folderId) {
      try {
        const fileInfo = await Drive.getFileInfo(song.id);
        folderId = fileInfo.parents?.[0];
      } catch (_) {}
    }

    if (!folderId) {
      UI.showToast(UI.t('toast_folder_unavailable'), 'error');
      return;
    }

    // Route to Collections or Albums depending on the folder's classification.
    // skipLoad=true prevents _loadAlbums/_loadCollections from rendering the full
    // list before onAlbumClick/onCollectionClick immediately replaces it with the
    // detail view — eliminates the visible flash of all albums/collections.
    _navToLibrary();
    if (isFolderCollection(folderId)) {
      const saved = await DB.getCollection(folderId).catch(() => null);
      const meta  = (typeof Meta !== 'undefined') ? Meta.getCached(song.id) : null;
      const collectionName = saved?.name || song.album || meta?.album || '';
      _setLibTab('collections', true);
      onCollectionClick({ folderId, name: collectionName }).catch(err => console.warn('[App] onGoToAlbum→collection:', err));
    } else {
      const meta  = (typeof Meta !== 'undefined') ? Meta.getCached(song.id) : null;
      const descriptor = {
        folderId,
        name:   song.album  || meta?.album  || song.displayName || song.name || '',
        artist: song.artist || meta?.artist || '',
      };
      _setLibTab('albums', true);
      onAlbumClick(descriptor, null).catch(err => console.warn('[App] onGoToAlbum:', err));
    }
  }

  /**
   * "Go to album" from a Browse folder that is classified as an album.
   * Switches to Library → Albums and drills into the album detail.
   * @param {{ id: string, name: string }} folder  — browse folder item
   */
  async function onGoToLibraryAlbum(folder) {
    const folderId = folder.id || folder.folderId;
    if (!folderId) return;
    _navToLibrary();
    _setLibTab('albums', true); // skipLoad — go straight to detail without flashing the list
    onAlbumClick({ folderId, name: folder.name || '' }, null)
      .catch(err => console.warn('[App] onGoToLibraryAlbum:', err));
  }

  /**
   * "Go to collection" from a Browse folder that is classified as a collection.
   * Switches to Library → Collections and drills into the collection detail.
   * @param {{ id: string, name: string }} folder  — browse folder item
   */
  async function onGoToLibraryCollection(folder) {
    const folderId = folder.id || folder.folderId;
    if (!folderId) return;
    _navToLibrary();
    _setLibTab('collections', true); // skipLoad — go straight to detail
    onCollectionClick({ folderId, name: folder.name || '' })
      .catch(err => console.warn('[App] onGoToLibraryCollection:', err));
  }

  /* ── Go to Artist ───────────────────────────────────────────
   * Navigates to Library → Artists tab and drills into the artist.
   * Builds the artist object directly from DB (like _loadArtists does)
   * so it works from any context without waiting for the list to render.
   * ──────────────────────────────────────────────────────────── */

  async function onGoToArtist(song) {
    const rawArtist = (song.artist || '').split(';')[0].trim();
    if (!rawArtist) {
      _navToLibrary();
      _setLibTab('artists');
      return;
    }
    try {
      const artistKey = rawArtist.toLowerCase();
      const all = await DB.getAllMeta();
      let songCount = 0;
      const albumSet = new Set();
      for (const m of all) {
        const name = (m.artist || '').split(';')[0].trim();
        if (name.toLowerCase() === artistKey) {
          songCount++;
          const album = (m.album || '').trim();
          if (album) albumSet.add(album.toLowerCase());
        }
      }
      const storedImages = (await DB.getState('artistImages').catch(() => null)) || {};
      const artist = {
        name:       rawArtist,
        songCount:  songCount || 1,
        albumCount: albumSet.size || 1,
        imageUrl:   storedImages[artistKey] || null,
      };
      _navToLibrary();
      _setLibTab('artists', true);
      onArtistClick(artist).catch(err => console.warn('[App] onGoToArtist:', err));
    } catch (err) {
      console.warn('[App] onGoToArtist:', err);
      _navToLibrary();
      _setLibTab('artists');
    }
  }

  /* ── Artist Radio ───────────────────────────────────────────
   * Loads all songs by the artist from DB, shuffles them, and starts playing.
   * ──────────────────────────────────────────────────────────── */

  async function onArtistRadio(song) {
    const rawArtist = (song.artist || '').split(';')[0].trim();
    if (!rawArtist) {
      UI.showToast(UI.t('toast_folder_no_songs'), 'error');
      return;
    }
    try {
      const artistKey = rawArtist.toLowerCase();
      const all = await DB.getAllMeta();
      let songs = all
        .filter(m => {
          const name = (m.artist || '').split(';')[0].trim();
          return name.toLowerCase() === artistKey && m.folderId;
        })
        .map(m => ({
          id:          m.id,
          name:        m.name         || m.id,
          displayName: m.displayName  || m.name || m.id,
          artist:      m.artist       || '',
          album:       m.album        || '',
          year:        m.year         || '',
          track:       m.track        || '',
          thumbnailUrl:m.thumbnailUrl || null,
          folderId:    m.folderId     || null,
        }));

      if (songs.length === 0) {
        UI.showToast(`${rawArtist} — ${UI.t('toast_folder_no_songs').toLowerCase()}`, 'error');
        return;
      }

      // Fisher-Yates shuffle
      for (let i = songs.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [songs[i], songs[j]] = [songs[j], songs[i]];
      }

      _resetRadio();
      songs.forEach(s => _cacheItem(s));
      Player.setQueue(songs, 0);
      UI.showToast(`${rawArtist} · ${songs.length} ${UI.t('songs').toLowerCase()}`);
    } catch (err) {
      console.error('[App] onArtistRadio error:', err);
      UI.showToast(UI.t('toast_folder_error'), 'error');
    }
  }

  /* ── Send to Deep Scan ──────────────────────────────────────
   * Loads a folder directly into the Deep Scan as its target.
   * If the scan is currently running or paused, shows a warning
   * dialog asking the user to confirm stopping before proceeding.
   * ──────────────────────────────────────────────────────────── */

  let _dsSendTarget = null; // folder pending confirmation

  /**
   * Public entry point — called from all folder context menus.
   * @param {{ id: string, name: string }} folder
   */
  function onSendToScan(folder) {
    if (!folder?.id) return;

    // Count unresolved attention items (not ignored, not attended)
    const attnCount = _dsSession
      ? Object.values(_dsSession.folders || {}).filter(f => f.status !== 'ignored' && !f.attended).length
      : 0;

    const titleEl   = document.getElementById('ds-send-scan-title');
    const descEl    = document.getElementById('ds-send-scan-desc');
    const confirmEl = document.getElementById('btn-ds-send-scan-confirm');

    if (_dsRunning) {
      // Scan is active (running or paused) — ask to stop first
      _dsSendTarget = folder;
      const stateKey = _dsPaused ? 'ds_send_scan_paused' : 'ds_send_scan_running';
      if (titleEl)   titleEl.textContent   = UI.t('ds_send_scan_title');
      if (descEl)    descEl.textContent    = UI.t('ds_send_scan_desc')
                                               .replace('{state}', UI.t(stateKey))
                                               .replace('{name}', folder.name);
      if (confirmEl) confirmEl.textContent = UI.t('ds_send_stop_and_send');
      document.getElementById('ds-send-scan-dialog').style.display = 'flex';

    } else if (attnCount > 0) {
      // Scan finished but has unresolved missing-data rows — warn before discarding
      _dsSendTarget = folder;
      if (titleEl)   titleEl.textContent   = UI.t('ds_send_scan_pending_title');
      if (descEl)    descEl.textContent    = UI.t('ds_send_scan_pending_desc')
                                               .replace('{count}', attnCount)
                                               .replace('{name}', folder.name);
      if (confirmEl) confirmEl.textContent = UI.t('ds_send_scan_discard_send');
      document.getElementById('ds-send-scan-dialog').style.display = 'flex';

    } else {
      _dsSendFolderToScan(folder);
    }
  }

  /** Actually loads the folder into Deep Scan and navigates there. */
  async function _dsSendFolderToScan(folder) {
    // Ensure session is loaded
    if (!_dsSession) await _dsLoadSession();

    // Stop any running scan first
    if (_dsRunning) _stopDeepScan();

    // Set target folder and reset all progress
    _dsSession.selectedFolderId   = folder.id;
    _dsSession.selectedFolderName = folder.name;
    _dsSession.pendingQueue       = [];
    _dsSession.visited            = [];
    _dsSession.status             = 'idle';
    _dsSession.scannedFolders     = 0;
    _dsSession.totalFolders       = 0;
    _dsSession.folders            = {};
    _dsSession.completedList      = {};
    _dsSession.skippedList        = {};
    _dsSession.log                = [];

    // Update the folder-bar (name, path, button label)
    _dsUpdateFolderBar?.();

    await _dsSaveSession();
    _dsUpdateControls?.();
    _dsUpdateProgress?.();
    _dsUpdateCounters?.();

    // Navigate to Deep Scan tab
    _openDeepScan();
  }

  /** Navigate Browse to the Drive folder of the album. */
  function onAlbumGoToFolder(album) {
    if (!album.folderId) return;
    onGoToFolder({ id: album.folderId, name: album.name, isFolder: true });
  }

  /**
   * Show the playlist picker for an album.
   * Uses a special _isAlbum marker so onAddToPlaylist adds ALL songs.
   */
  async function onAlbumShowPlaylistPicker(e, album) {
    try {
      const playlists = await DB.getPlaylists();
      // Pass a synthetic item with _isAlbum flag so onAddToPlaylist bulk-adds
      const item = { id: album.folderId || album.name, name: album.name, _isAlbum: true, _album: album };
      UI.showPlaylistPicker(e, item, playlists);
    } catch (err) {
      UI.showToast(UI.t('toast_pl_load_error'), 'error');
    }
  }

  /* ── Browse sort ─────────────────────────────────────────── */

  const SORT_LABELS = { name_asc: 'A–Z', name_desc: 'Z–A', size_desc: 'Tamaño' };
  let _sortMode = 'name_asc';
  let _sortDropdownOpen = false;

  /** Sort folders and files arrays in-place according to _sortMode. */
  function _sortItems(folders, files) {
    const cmp = (a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' });
    const cmpDesc = (a, b) => cmp(b, a);
    const bySize = (a, b) => ((parseInt(b.size) || 0) - (parseInt(a.size) || 0));

    if (_sortMode === 'name_asc') {
      folders.sort(cmp);
      files.sort(cmp);
    } else if (_sortMode === 'name_desc') {
      folders.sort(cmpDesc);
      files.sort(cmpDesc);
    } else if (_sortMode === 'size_desc') {
      folders.sort(cmp); // folders always A-Z
      files.sort(bySize);
    }
  }

  /** Update the sort button label and active state in the dropdown. */
  function _updateSortUI() {
    const label = document.getElementById('sort-label');
    if (label) label.textContent = SORT_LABELS[_sortMode] || _sortMode;
    document.querySelectorAll('.sort-option').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.mode === _sortMode);
    });
  }

  function _toggleSortDropdown(e) {
    e.stopPropagation();
    const dd = document.getElementById('sort-dropdown');
    const chevron = document.getElementById('sort-chevron');
    if (!dd) return;
    _sortDropdownOpen = !_sortDropdownOpen;
    dd.style.display = _sortDropdownOpen ? 'block' : 'none';
    if (chevron) chevron.style.transform = _sortDropdownOpen ? 'rotate(180deg)' : '';
    _updateSortUI();
  }

  function _closeSortDropdown() {
    const dd = document.getElementById('sort-dropdown');
    const chevron = document.getElementById('sort-chevron');
    if (dd) dd.style.display = 'none';
    if (chevron) chevron.style.transform = '';
    _sortDropdownOpen = false;
  }

  function _selectSortMode(mode) {
    _sortMode = mode;
    _updateSortUI();
    _closeSortDropdown();
    // Re-render current folder with new sort
    const currentFolder = _breadcrumb[_breadcrumb.length - 1];
    if (currentFolder) _openFolder(currentFolder, false);
  }

  /* ── Nav tab click ───────────────────────────────────────── */

  /* ── Radio Emisoras ──────────────────────────────────────── */

  /** Load the station catalog — ALL stations, hidden included — stamped with
   *  isPinned / isScreenFavorite / isHidden, and render the current tab. */
  async function _loadRadioData() {
    const [hidden, favIds, screenFavIds] = await Promise.all([
      DB.getRadioHidden(), DB.getRadioFavorites(), DB.getRadioScreenFavorites(),
    ]);
    const hiddenSet    = new Set(hidden);
    const favSet       = new Set(favIds);
    const screenFavSet = new Set(screenFavIds);
    const all          = (typeof RadioStations !== 'undefined') ? RadioStations.STATIONS : [];
    _radioStations = all
      .map(s => ({
        ...s,
        isPinned:         favSet.has(s.id),
        isScreenFavorite: screenFavSet.has(s.id),
        isHidden:         hiddenSet.has(s.id),
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'es'));
    await _hydrateRadioRecs();
    _renderRadioFiltered();
    _updateRadioTabCounts();
    _wireRadioSearch();
    _wireRadioTabs();
    // v3.5.671: refresca la lista de grabaciones desde Drive (1 vez por minuto como máximo)
    _loadRadioRecordings().then(changed => {
      if (!changed) return;
      _updateRadioTabCounts();
      if (_radioTab === 'recordings') _renderRadioFiltered();
    }).catch(() => {});
  }

  /** Stations belonging to a given Radio tab (before the search filter is applied). */
  function _radioStationsForTab(tab) {
    if (tab === 'favorites') return _radioStations.filter(s => s.isScreenFavorite && !s.isHidden);
    if (tab === 'deleted')   return _radioStations.filter(s => s.isHidden);
    return _radioStations.filter(s => !s.isHidden); // 'all' → Emisoras
  }

  /** Re-render the Radio list applying the current tab + search term. */
  function _renderRadioFiltered() {
    _syncRadioTabButtons();
    if (_radioTab === 'recordings') { _renderRadioRecordings(); return; }
    const searchInput = document.getElementById('radio-search-input');
    const q = norm(searchInput?.value || '');
    const tabStations = _radioStationsForTab(_radioTab);
    const filtered = q
      ? tabStations.filter(s => norm(s.name).includes(q) || norm(s.city || '').includes(q))
      : tabStations;
    const emptyMessage =
      _radioTab === 'favorites' ? UI.t('empty_radio_favorites') :
      _radioTab === 'deleted'   ? UI.t('empty_radio_deleted')   :
      undefined; // 'all' falls back to UI.renderRadioList's generic no_results message
    UI.renderRadioList(filtered, { emptyMessage });
  }

  /** Update the Emisoras / Favoritas / Borradas tab count chips. */
  function _updateRadioTabCounts() {
    const elAll = document.getElementById('radio-tab-count-all');
    const elFav = document.getElementById('radio-tab-count-favorites');
    const elDel = document.getElementById('radio-tab-count-deleted');
    const elRec = document.getElementById('radio-tab-count-recordings');
    if (elRec) elRec.textContent = _radioRecs.length > 0 ? String(_radioRecs.length) : '';
    const countAll = _radioStations.filter(s => !s.isHidden).length;
    const countFav = _radioStations.filter(s => s.isScreenFavorite && !s.isHidden).length;
    const countDel = _radioStations.filter(s => s.isHidden).length;
    if (elAll) elAll.textContent = countAll > 0 ? String(countAll) : '';
    if (elFav) elFav.textContent = countFav > 0 ? String(countFav) : '';
    if (elDel) elDel.textContent = countDel > 0 ? String(countDel) : '';
  }

  /** Wire the Radio screen's search bar (idempotent via data attribute). */
  function _wireRadioSearch() {
    const searchInput = document.getElementById('radio-search-input');
    const clearBtn     = document.getElementById('btn-radio-search-clear');
    if (searchInput && !searchInput.dataset.wired) {
      searchInput.dataset.wired = '1';
      searchInput.addEventListener('input', () => {
        _renderRadioFiltered();
        if (clearBtn) clearBtn.style.display = searchInput.value ? '' : 'none';
      });
      clearBtn?.addEventListener('click', () => {
        searchInput.value = '';
        searchInput.focus();
        clearBtn.style.display = 'none';
        _renderRadioFiltered();
      });
    }
  }

  /** Wire the Emisoras / Favoritas / Borradas tab buttons (idempotent via data attribute). */
  function _wireRadioTabs() {
    const tabs = document.getElementById('radio-tabs');
    if (!tabs || tabs.dataset.wired) return;
    tabs.dataset.wired = '1';
    tabs.querySelectorAll('.radio-tab').forEach(btn => {
      btn.addEventListener('click', () => {
        const tab = btn.dataset.tab;
        if (tab === _radioTab) {
          // Volver a tocar "Grabaciones" con un filtro de emisora activo lo quita (muestra todas)
          if (tab === 'recordings' && _radioRecStationFilter) { _radioRecStationFilter = null; _renderRadioFiltered(); }
          return;
        }
        _radioTab = tab;
        if (tab === 'recordings') {
          _radioRecStationFilter = null; // entrada manual a la pestaña → sin filtro
          _loadRadioRecordings({ force: true }).then(changed => {
            if (changed) { _updateRadioTabCounts(); if (_radioTab === 'recordings') _renderRadioFiltered(); }
          }).catch(() => {});
        }
        _renderRadioFiltered();
      });
    });
  }

  /** Marca como activa la pestaña de _radioTab (también al llegar desde "Ver grabaciones"). */
  function _syncRadioTabButtons() {
    document.querySelectorAll('#radio-tabs .radio-tab').forEach(b => b.classList.toggle('active', b.dataset.tab === _radioTab));
  }

  /* ── Grabaciones de radio (v3.5.671) ─────────────────────── */

  /** Convierte un archivo de Drive (carpeta Grabaciones de radio) en un registro de grabación. */
  function _radioRecFromDrive(f) {
    const ap = f.appProperties || {};
    const catalog = (typeof RadioStations !== 'undefined') ? RadioStations.STATIONS : [];
    const base = String(f.name || '').replace(/\.[^.]+$/, '').replace(/\s*\d{4}-\d{2}-\d{2} \d{2}\.\d{2}$/, '').trim();
    let startedAt = parseInt(ap.rec_startedAt, 10) || 0;
    if (!startedAt) {
      const m = String(f.name || '').match(/(\d{4})-(\d{2})-(\d{2}) (\d{2})\.(\d{2})/);
      if (m) startedAt = new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime();
    }
    let stationId   = ap.rec_stationId || null;
    let stationName = ap.rec_stationName || '';
    if (!stationId) { // grabaciones sin appProperties: se deduce por el nombre del archivo
      const st = catalog.find(s => norm(s.name) === norm(base));
      if (st) { stationId = st.id; stationName = stationName || st.name; }
    }
    return {
      id: f.id, name: f.name, mimeType: f.mimeType, size: f.size || 0, parents: f.parents || [],
      stationId, stationName: stationName || base, startedAt,
      durationMs: parseInt(ap.rec_durationMs, 10) || 0,
      title: ap.rec_title || '', // nombre personalizado (renombrar grabación)
    };
  }

  async function _hydrateRadioRecs() {
    if (_radioRecsHydrated) return;
    _radioRecsHydrated = true;
    try {
      const stored = await DB.getState('radioRecordings');
      if (Array.isArray(stored) && !_radioRecs.length) _radioRecs = stored;
    } catch (_) {}
  }

  function _persistRadioRecs() {
    DB.setState('radioRecordings', _radioRecs).catch(() => {});
  }

  /** Lee la carpeta "Grabaciones de radio" de Drive. Devuelve true si la lista cambió. */
  async function _loadRadioRecordings({ force = false } = {}) {
    await _hydrateRadioRecs();
    if (!force && Date.now() - _radioRecsSyncedAt < 60000) return false;
    if (typeof Drive === 'undefined' || !Auth.isAuthenticated()) return false;
    let folderId = null;
    try { folderId = localStorage.getItem(_RADIO_REC_FOLDER_KEY); } catch (_) {}
    let files = null;
    if (folderId) {
      try { files = (await Drive.listFolderAll(folderId)).files; } catch (_) { files = null; folderId = null; }
    }
    if (!files) {
      folderId = await Drive.findFolder(_RADIO_REC_FOLDER_NAME, 'root').catch(() => null);
      if (!folderId) { // aún no existe la carpeta → no hay grabaciones
        _radioRecsSyncedAt = Date.now();
        const changed = _radioRecs.length > 0;
        _radioRecs = []; if (changed) _persistRadioRecs();
        return changed;
      }
      try { localStorage.setItem(_RADIO_REC_FOLDER_KEY, folderId); } catch (_) {}
      files = (await Drive.listFolderAll(folderId)).files;
    }
    _radioRecsSyncedAt = Date.now();
    const next = files.map(_radioRecFromDrive)
      .sort((a, b) => (b.startedAt || 0) - (a.startedAt || 0));
    const changed = JSON.stringify(next) !== JSON.stringify(_radioRecs);
    _radioRecs = next;
    if (changed) _persistRadioRecs();
    return changed;
  }

  function radioStationHasRecordings(stationId) {
    return !!stationId && _radioRecs.some(r => r.stationId === stationId);
  }

  function _renderRadioRecordings() {
    const q = norm(document.getElementById('radio-search-input')?.value || '');
    let list = _radioRecs;
    if (_radioRecStationFilter) list = list.filter(r => r.stationId === _radioRecStationFilter);
    if (q) list = list.filter(r => norm(r.stationName || '').includes(q) || norm(r.name || '').includes(q));
    let filterName = null;
    if (_radioRecStationFilter) {
      const catalog = (typeof RadioStations !== 'undefined') ? RadioStations.STATIONS : [];
      filterName = catalog.find(s => s.id === _radioRecStationFilter)?.name
        || _radioRecs.find(r => r.stationId === _radioRecStationFilter)?.stationName || '';
    }
    UI.renderRadioRecordings(list, {
      emptyMessage: _radioRecStationFilter ? UI.t('empty_radio_recordings_station') : UI.t('empty_radio_recordings'),
      filterName,
      onClearFilter: () => { _radioRecStationFilter = null; _renderRadioFiltered(); },
    });
  }

  /** "Ver grabaciones" (3 puntos de la emisora) → pestaña Grabaciones filtrada por esa emisora. */
  function onViewRadioRecordings(station) {
    _radioRecStationFilter = station?.id || null;
    _radioTab = 'recordings';
    const si = document.getElementById('radio-search-input');
    if (si) si.value = '';
    onNavClick('radio'); // cierra el reproductor expandido en móvil y muestra la pantalla de Radio
    _renderRadioFiltered();
  }

  function _radioRecToTrack(r) {
    const when = r.startedAt ? new Date(r.startedAt).toLocaleString() : '';
    return {
      id: r.id, name: r.name, mimeType: r.mimeType, size: r.size, parents: r.parents,
      isAudio: true, isPlayable: true,
      displayName: r.title || `${r.stationName}${when ? ' · ' + when : ''}`,
      artist: r.stationName || '',
      albumName: _RADIO_REC_FOLDER_NAME,
      ...(r.durationMs > 0 ? { durationSec: Math.round(r.durationMs / 1000) } : {}),
    };
  }

  /** Reproduce una grabación (y deja el resto de la lista visible como cola). */
  function onRadioRecordingClick(rec, list) {
    const base = (Array.isArray(list) && list.length) ? list : [rec];
    const tracks = base.map(_radioRecToTrack);
    const idx = Math.max(0, base.findIndex(r => r.id === rec.id));
    _resetRadio();
    tracks.forEach(t => _cacheItem(t));
    Player.setQueue(tracks, idx);
  }

  /** Renombra una grabación (nombre del archivo en Drive + título mostrado). Reutiliza el modal "Cambiar nombre". */
  function onRenameRadioRecording(rec) {
    if (!rec?.id) return;
    const modal = document.getElementById('sd-ren-modal');
    if (!modal) return;
    const input   = document.getElementById('sd-ren-input');
    const btnSave = document.getElementById('btn-sd-ren-save');
    const extMatch = String(rec.name || '').match(/\.([A-Za-z0-9]{2,4})$/);
    const ext = extMatch ? extMatch[1] : 'mp3';
    const baseName = rec.title || String(rec.name || '').replace(/\.[^.]+$/, '');
    input.value = baseName;
    input.placeholder = UI.t('sd_ren_ph') || 'Nuevo nombre…';
    btnSave.disabled = false;
    modal.style.display = '';
    setTimeout(() => { input.focus(); input.select(); }, 50);

    const close = () => { modal.style.display = 'none'; };
    document.getElementById('btn-sd-ren-close').onclick      = close;
    document.getElementById('btn-sd-ren-cancel').onclick     = close;
    document.getElementById('sd-ren-modal-backdrop').onclick = close;

    const save = async () => {
      const newName = input.value.replace(/[\\/]+/g, ' ').replace(/\s+/g, ' ').trim();
      if (!newName || newName === baseName) { close(); return; }
      btnSave.disabled = true;
      const fullName = new RegExp('\\.' + ext + '$', 'i').test(newName) ? newName : `${newName}.${ext}`;
      try {
        await Drive.updateFileMeta(rec.id, { name: fullName });
        // Se reescriben TODAS las props: así la emisora sigue asociada aunque el
        // nombre ya no empiece con el de la emisora (grabaciones antiguas sin props).
        await Drive.setAppProperties(rec.id, {
          rec_stationId:   String(rec.stationId || ''),
          rec_stationName: String(rec.stationName || ''),
          rec_startedAt:   String(rec.startedAt || ''),
          rec_durationMs:  String(Math.round(rec.durationMs || 0)),
          rec_title:       newName,
        });
        // Si ya se reprodujo, el displayName guardado en la DB local mandaría sobre el nuevo
        DB.setMeta(rec.id, { displayName: newName, name: fullName }).catch(() => {});
        if (typeof Sync !== 'undefined') Sync.push('metadata');
        _radioRecs = _radioRecs.map(r => r.id === rec.id ? { ...r, name: fullName, title: newName } : r);
        _persistRadioRecs();
        close();
        if (_radioTab === 'recordings') _renderRadioFiltered();
        UI.showToast(UI.t('toast_radio_rec_renamed'));
      } catch (err) {
        console.error('[App] Rename radio recording failed:', err);
        UI.showToast(UI.t('toast_radio_rec_rename_failed'), 'error');
        btnSave.disabled = false;
      }
    };
    btnSave.onclick = save;
    input.onkeydown = (ev) => { if (ev.key === 'Enter') save(); };
  }

  async function onDeleteRadioRecording(rec) {
    try {
      await Drive.trashFile(rec.id);
      _radioRecs = _radioRecs.filter(r => r.id !== rec.id);
      _persistRadioRecs();
      _updateRadioTabCounts();
      if (_radioTab === 'recordings') _renderRadioFiltered();
      UI.showToast(UI.t('toast_radio_rec_deleted'));
    } catch (err) {
      console.error('[App] Delete radio recording failed:', err);
      UI.showToast(UI.t('toast_radio_rec_delete_failed'), 'error');
    }
  }

  /** Play a radio station immediately — direct stream, bypasses Drive/Soundrop. */
  function onRadioStationClick(station) {
    _resetRadio();
    // Resolve against the static catalog — favorited stations stored on Home only
    // keep { id, name, city }, not the stream URL(s), so always pull those from
    // the single source of truth (the catalog) rather than trusting the caller.
    const catalog = (typeof RadioStations !== 'undefined') ? RadioStations.STATIONS : [];
    const full = catalog.find(s => s.id === station.id) || station;
    const track = {
      id:           full.id,
      isRadio:      true,
      name:         full.name,
      displayName:  full.name,
      artist:       full.city || '',
      url:          full.url,
      urls:         full.urls || [],
      // Default to the station's own logo — may be upgraded to a real song
      // cover by _onRadioMetadata() if this stream happens to expose live
      // "now playing" data (best-effort — see js/icy-metadata.js).
      thumbnailUrl: full.logo || null,
      // Station identity, kept separately from the fields above so they
      // survive even after _onRadioMetadata() overwrites displayName/artist
      // with a live song title.
      stationName:  full.name,
      stationCity:  full.city || '',
      stationLogo:  full.logo || null,
    };
    Player.setQueue([track], 0);
  }

  /**
   * Best-effort live "now playing" update for a radio stream — see
   * js/icy-metadata.js for what this can and can't do and why. Fires at most
   * once every ~25s per station, only for the minority of streams whose
   * server exposes ICY metadata over a CORS-permitted connection.
   *
   * @param {string} rawTitle — the stream's raw StreamTitle text, usually
   *   formatted "Artist - Song" (Shoutcast/Icecast convention) but not
   *   guaranteed — some stations send just a title, a show name, or ad copy.
   */
  function _onRadioMetadata(rawTitle) {
    const track = Player.getCurrentTrack();
    if (!track || !track.isRadio || !rawTitle) return;

    const title = rawTitle.trim();
    if (!title) return;

    // "Artist - Song" is the near-universal convention for this field —
    // split on the first " - " and treat the rest as the title.
    let parsedArtist = '';
    let parsedTitle  = title;
    const dashIdx = title.indexOf(' - ');
    if (dashIdx > 0) {
      parsedArtist = title.slice(0, dashIdx).trim();
      parsedTitle  = title.slice(dashIdx + 3).trim();
    }
    if (!parsedTitle) return;

    const resolvedArtist = parsedArtist || track.stationName || track.name || '';
    const patch = {
      displayName: parsedTitle,
      artist:      resolvedArtist,
      liveSong:    { title: parsedTitle, artist: parsedArtist }, // guards the cover lookup below
    };
    const isCurrent = Player.patchQueueItem(track.id, patch);
    // _enrichTrack() prefers the Meta cache over track.* fields (it's the
    // authoritative source for library songs, patched from the DB in
    // _onTrackChange) — keep it in sync here too, or the station name/city
    // cached when this station started playing would keep shadowing the
    // live title/artist set above.
    if (typeof Meta !== 'undefined') {
      Meta.forcePatch(track.id, { title: parsedTitle, artist: resolvedArtist });
    }
    if (isCurrent) {
      const refreshed = Player.getCurrentTrack();
      const enriched  = _enrichTrack(refreshed);
      UI.updateMiniPlayer(enriched, Player.isPlaying());
      UI.updateExpandedPlayer(enriched, Player.isPlaying());
    }

    // Piggyback on the existing Last.fm cover lookup (same one used for
    // library songs) instead of building a radio-specific cover source —
    // it's a plain artist+title text lookup, no audio fingerprinting needed.
    if (parsedArtist && parsedTitle && typeof Lastfm !== 'undefined') {
      Lastfm.fetchCoverByTrack(parsedArtist, parsedTitle).then(coverUrl => {
        if (!coverUrl) return;
        const latest = Player.getCurrentTrack();
        // Bail if the station changed, or a newer song already superseded
        // this lookup, while the Last.fm request was in flight.
        if (!latest || latest.id !== track.id) return;
        if (latest.liveSong?.title !== parsedTitle || latest.liveSong?.artist !== parsedArtist) return;
        const stillCurrent = Player.patchQueueItem(track.id, { thumbnailUrl: coverUrl });
        if (typeof Meta !== 'undefined') {
          Meta.forcePatch(track.id, { coverUrl });
        }
        if (stillCurrent) {
          const refreshed2 = Player.getCurrentTrack();
          const enriched2  = _enrichTrack(refreshed2);
          UI.updateMiniPlayer(enriched2, Player.isPlaying());
          UI.updateExpandedPlayer(enriched2, Player.isPlaying());
        }
      }).catch(() => {});
    }
  }

  /** Resolve a station's current Pin/Favorite/Hidden flags for the player's 3-dot
   *  menu — the currently playing track object only carries playback fields (see
   *  onRadioStationClick above), so look the rest up fresh rather than trusting it. */
  async function getRadioStationForMenu(id) {
    await _hydrateRadioRecs(); // v3.5.671: para la opción "Ver grabaciones" del menú
    const cached = _radioStations.find(s => s.id === id);
    if (cached) return cached; // already stamped by _loadRadioData — cheap path
    const catalog = (typeof RadioStations !== 'undefined') ? RadioStations.STATIONS : [];
    const base = catalog.find(s => s.id === id);
    if (!base) return null;
    const [hidden, favIds, screenFavIds] = await Promise.all([
      DB.getRadioHidden(), DB.getRadioFavorites(), DB.getRadioScreenFavorites(),
    ]);
    return {
      ...base,
      isPinned:         favIds.includes(id),
      isScreenFavorite: screenFavIds.includes(id),
      isHidden:         hidden.includes(id),
    };
  }

  /** Toggle a station's "Pin to home" status (pins/unpins it to Home's "Emisoras" section). */
  async function onToggleRadioFavorite(station) {
    const nowPinned = await DB.toggleRadioFavorite(station);
    UI.showToast(nowPinned ? UI.t('toast_radio_pin_added') : UI.t('toast_radio_pin_removed'));
    const idx = _radioStations.findIndex(s => s.id === station.id);
    if (idx !== -1) _radioStations[idx] = { ..._radioStations[idx], isPinned: nowPinned };
    _renderRadioFiltered();
    _loadHomeData();
    if (typeof Sync !== 'undefined') Sync.push('radioFav'); // v3.5.660: sincroniza "Pin to home" entre dispositivos
  }

  /** Toggle a station's "Add to favorites" status — Radio screen's own "Favoritas"
   *  tab; unlike "Pin to home" this never touches the Home section. */
  async function onToggleRadioScreenFavorite(station) {
    const nowFav = await DB.toggleRadioScreenFavorite(station.id);
    UI.showToast(nowFav ? UI.t('toast_radio_fav_added') : UI.t('toast_radio_fav_removed'));
    const idx = _radioStations.findIndex(s => s.id === station.id);
    if (idx !== -1) _radioStations[idx] = { ..._radioStations[idx], isScreenFavorite: nowFav };
    _renderRadioFiltered();
    _updateRadioTabCounts();
    if (typeof Sync !== 'undefined') Sync.push('radioScreenFav'); // v3.5.660: sincroniza la pestaña "Favoritas" entre dispositivos
  }

  /** Delete a station — moves it to the Radio screen's "Borradas" tab (also clears
   *  its Pin-to-home and Add-to-favorites status, mirroring DB.hideRadioStation). */
  async function onHideRadioStation(station) {
    await DB.hideRadioStation(station.id);
    UI.showToast(UI.t('toast_radio_removed'));
    const idx = _radioStations.findIndex(s => s.id === station.id);
    if (idx !== -1) {
      _radioStations[idx] = { ..._radioStations[idx], isHidden: true, isPinned: false, isScreenFavorite: false };
    }
    _renderRadioFiltered();
    _updateRadioTabCounts();
    _loadHomeData();
    // v3.5.660: hideRadioStation() también limpia Pin-to-home y Favoritas — propagar
    // ambas listas (no-op vía hash-check si la emisora no estaba en alguna de ellas).
    if (typeof Sync !== 'undefined') { Sync.push('radioFav'); Sync.push('radioScreenFav'); }
  }

  /** Restore a deleted station from the "Borradas" tab back to "Emisoras". */
  async function onRestoreRadioStation(station) {
    await DB.restoreRadioStation(station.id);
    UI.showToast(UI.t('toast_radio_restored'));
    const idx = _radioStations.findIndex(s => s.id === station.id);
    if (idx !== -1) _radioStations[idx] = { ..._radioStations[idx], isHidden: false };
    _renderRadioFiltered();
    _updateRadioTabCounts();
  }

  function onNavClick(viewId) {
    // Close EQ overlay if open (mobile nav tap should dismiss it)
    const _eqOv = document.getElementById('overlay-eq');
    if (_eqOv?.classList.contains('visible')) {
      _closeWithAnimation('overlay-eq', '#screen-eq');
    }
    // On mobile, close the expanded player so the mini-player is visible again
    if (!window.matchMedia('(min-width: 768px)').matches) {
      UI.setExpandedPlayerVisible(false);
    }
    UI.showView(viewId);
    // Only clear chip counts when leaving browse entirely (not just switching tabs)
    if (viewId !== 'browse') UI.updateSearchChipCounts(null);
    if (viewId === 'home')    _loadHomeData();
    if (viewId === 'library') {
      if (_libDetailRestoreFn) {
        // User was inside a detail view — restore it instead of showing root list
        const restore = _libDetailRestoreFn;
        _libDetailRestoreFn = null;
        restore();
      } else {
        _setLibTab(_currentLibTab || 'albums');
      }
    }
    // Search is intentionally PRESERVED when switching tabs (home/library/settings/etc.)
    // so the user can return to Browse and find their results still there.
    // Search is only cleared when the user navigates INTO a folder (see _openFolder)
    // or explicitly clears the input.
    if (viewId === 'history') _loadHistory();
    if (viewId === 'settings') {
      // EQ is now a floating overlay — no longer built/reset on settings nav.
      // _loadCustomPresets keeps the saved-preset list up to date if new ones were added.
      _loadCustomPresets();
      // Refresh the YT account card every time Settings is opened
      document.dispatchEvent(new CustomEvent('savart:yt-sync-updated'));
    }
    if (viewId === 'browse') {
      const searchInp = document.getElementById('search-input');
      const hasTerm   = !!searchInp?.value.trim();
      if (hasTerm && _cachedSearchResults) {
        // Search is still active — restore the results UI without re-fetching
        const browseScreen  = document.getElementById('screen-browse');
        const browseList    = document.querySelector('#screen-browse .item-list:not(#search-results)');
        const searchResults = document.getElementById('search-results');
        const filters       = document.querySelector('.browse-search-filters');
        const clearBtn      = document.getElementById('btn-search-clear');
        if (browseScreen)  browseScreen.classList.add('search-active');
        if (browseList)    browseList.style.display    = 'none';
        if (searchResults) searchResults.style.display = '';
        if (filters)       filters.style.display       = '';
        if (clearBtn)      clearBtn.style.display      = '';
        const activeFilter = document.querySelector('[data-filter].active')?.dataset.filter || 'all';
        UI.updateSearchChipCounts(null);
        _renderCachedSearch(activeFilter);
      } else if (_breadcrumb.length === 0) {
        _breadcrumb = [{ id: _rootFolderId, name: _rootFolderName }];
        _openFolder({ id: _rootFolderId, name: _rootFolderName }, false);
      }
    }
    if (viewId === 'deep-scan') _openDeepScan();
    if (viewId === 'radio') _loadRadioData();
  }

  /**
   * Navigate Browse to the folder containing the currently playing track.
   * Sets breadcrumb to [Mi Drive → folder].
   * @returns {Promise<boolean>} true if navigated, false if no track/folder
   */
  async function _openCurrentTrackFolder() {
    const track = Player.getCurrentTrack();
    const folderId = track?.parents?.[0] || track?.folderId;
    if (!folderId) return false;

    try {
      const folder = await Drive.getFileInfo(folderId);
      _breadcrumb = [
        { id: _rootFolderId, name: _rootFolderName },
        { id: folder.id, name: folder.name },
      ];
      await _openFolder(folder, false);
      return true;
    } catch (err) {
      console.warn('[App] Could not navigate to track folder:', err);
      return false;
    }
  }

  /* ── Settings actions ────────────────────────────────────── */

  function onLogout() {
    if (confirm(UI.t('confirm_logout'))) {
      Auth.logout();
    }
  }

  /* ── YouTube Settings ─────────────────────────────────────── */

  function _initYTSettings() {
    function _updateYTUI() {
      const isAuth = typeof YTAuth !== 'undefined' && YTAuth.isAuthenticated();
      const disconnEl = document.getElementById('yt-auth-disconnected');
      const connEl    = document.getElementById('yt-auth-connected');
      if (disconnEl) disconnEl.style.display = isAuth ? 'none' : '';
      if (connEl)    connEl.style.display    = isAuth ? ''     : 'none';
      if (isAuth) {
        const user    = (typeof YTAuth !== 'undefined' && YTAuth.getUser?.()) || {};
        const nameEl  = document.getElementById('yt-account-name');
        const msgEl   = document.getElementById('yt-linked-here-msg');
        const avatarEl = document.getElementById('yt-account-avatar');
        if (nameEl) nameEl.textContent = user.name || '—';
        if (msgEl)  msgEl.textContent  = user.email
          ? UI.t('yt_linked_here').replace('%s', user.email)
          : '';
        if (avatarEl) {
          avatarEl.src = user.picture || '';
          avatarEl.style.display = user.picture ? '' : 'none';
        }
      } else {
        // Disconnected: show linked-elsewhere section when another device has a linked account
        DB.getState('yt_sync').then(d => {
          const elsewhereDiv = document.getElementById('yt-linked-elsewhere');
          const normalRow    = document.getElementById('yt-not-connected-row');
          const msgEl        = document.getElementById('yt-linked-elsewhere-msg');
          const linked       = d?.accountEmail || '';
          if (elsewhereDiv) elsewhereDiv.style.display = linked ? '' : 'none';
          if (normalRow)    normalRow.style.display    = linked ? 'none' : '';
          if (msgEl && linked) msgEl.textContent = UI.t('yt_linked_elsewhere').replace('%s', linked);
        }).catch(() => {});
      }
    }

    _updateYTUI();
    // Re-render when sync delivers YT account changes from another device
    document.addEventListener('savart:yt-sync-updated', _updateYTUI, { passive: true });

    // Forced logout dispatched by sync._applyRemote when another device requested account change
    document.addEventListener('savart:yt-forced-logout', async (e) => {
      if (typeof YTPlaylists !== 'undefined') YTPlaylists.stop();
      if (typeof YTAuth !== 'undefined' && YTAuth.isAuthenticated()) YTAuth.logout();
      try {
        const allPls = await DB.getPlaylists().catch(() => []);
        for (const pl of allPls) {
          if (pl.isYouTube) await DB.deletePlaylist(pl.id).catch(() => {});
        }
        Sync.push('playlists');
        if (UI.getCurrentView() === 'library') _setLibTab(_currentLibTab || 'playlists');
      } catch (_) {}
      // Mark handled so next poll doesn't re-fire this event
      const ytSync = (await DB.getState('yt_sync').catch(() => null)) || {};
      await DB.setState('yt_sync', { ...ytSync, forcedLogoutHandledAt: e.detail?.at || Date.now() });
      _updateYTUI();
      UI.showToast(UI.t('yt_forced_logout_toast'), 'info');
    }, { passive: true });

    // Helper: show change-account warning modal, then call onConfirm if accepted
    function _showYTChangeWarning(linkedEmail, onConfirm) {
      const modal     = document.getElementById('eq-del-modal');
      const titleEl   = document.getElementById('eq-del-title');
      const msgEl     = document.getElementById('eq-del-msg');
      const confirmEl = document.getElementById('btn-eq-del-confirm');
      const cancelEl  = document.getElementById('btn-eq-del-cancel');
      if (!modal) { onConfirm(); return; }

      if (titleEl) titleEl.textContent = UI.t('yt_change_title');
      if (msgEl) {
        msgEl.style.whiteSpace = 'pre-line';
        msgEl.textContent = (linkedEmail
          ? UI.t('yt_linked_here').replace('%s', linkedEmail) + '\n\n'
          : '') + UI.t('yt_change_msg');
      }
      if (confirmEl) {
        confirmEl.textContent      = UI.t('yt_change_confirm');
        confirmEl.style.background = 'var(--accent)';
        confirmEl.style.border     = 'none';
      }
      if (cancelEl) cancelEl.textContent = UI.t('cancel_btn') || 'Cancelar';
      modal.style.display = 'flex';

      const close = () => { modal.style.display = 'none'; };
      document.getElementById('btn-eq-del-confirm')?.addEventListener('click', () => { close(); onConfirm(); }, { once: true });
      document.getElementById('btn-eq-del-cancel')?.addEventListener('click',  close, { once: true });
      document.getElementById('btn-eq-del-close')?.addEventListener('click',   close, { once: true });
      document.getElementById('eq-del-modal-backdrop')?.addEventListener('click', close, { once: true });
    }

    // Helper: do the YT login and store account info in sync
    async function _doYTLogin() {
      if (typeof YTAuth === 'undefined') return;
      try {
        await YTAuth.login();
        const user = YTAuth.getUser?.() || {};
        const now  = Date.now();
        await DB.setState('yt_sync', {
          accountEmail:          user.email || '',
          accountName:           user.name  || '',
          updatedAt:             now,
          forcedLogout:          null,
          forcedLogoutHandledAt: now,
        });
        Sync.push('yt');
        if (typeof YTPlaylists !== 'undefined') YTPlaylists.start();
        _updateYTUI();
        UI.showToast(UI.t('settings_yt_connect') + ' ✓', 'success');
      } catch (err) {
        const msg = err?.message || '';
        if (msg !== 'popup_closed' && msg !== 'access_denied') {
          UI.showToast('Error al conectar YouTube', 'error');
        }
      }
    }

    // Helper: clear local YT playlists + write forced-logout to sync + local logout
    async function _clearYTDataAndRequestLogout() {
      const flAt = Date.now();
      try {
        const allPls = await DB.getPlaylists().catch(() => []);
        for (const pl of allPls) {
          if (pl.isYouTube) await DB.deletePlaylist(pl.id).catch(() => {});
        }
        Sync.push('playlists');
        if (UI.getCurrentView() === 'library') _setLibTab(_currentLibTab || 'playlists');
      } catch (_) {}
      if (typeof YTPlaylists !== 'undefined') YTPlaylists.stop();
      if (typeof YTAuth !== 'undefined' && YTAuth.isAuthenticated()) YTAuth.logout();
      // Write forced-logout; mark as handled on THIS device to avoid self-trigger on next poll
      await DB.setState('yt_sync', {
        accountEmail:          null,
        accountName:           null,
        updatedAt:             flAt,
        forcedLogout:          { at: flAt, requestedBy: 'this' },
        forcedLogoutHandledAt: flAt,
      });
      Sync.push('yt');
      _updateYTUI();
    }

    // btn-yt-login (inside #yt-linked-elsewhere — another device has a linked account)
    document.getElementById('btn-yt-login')?.addEventListener('click', async () => {
      const d = (await DB.getState('yt_sync').catch(() => null)) || {};
      if (d.accountEmail) {
        _showYTChangeWarning(d.accountEmail, async () => {
          await _clearYTDataAndRequestLogout();
          await _doYTLogin();
        });
      } else {
        await _doYTLogin();
      }
    });

    // btn-yt-login-plain (normal not-connected row)
    document.getElementById('btn-yt-login-plain')?.addEventListener('click', async () => {
      const d = (await DB.getState('yt_sync').catch(() => null)) || {};
      if (d.accountEmail) {
        _showYTChangeWarning(d.accountEmail, async () => {
          await _clearYTDataAndRequestLogout();
          await _doYTLogin();
        });
      } else {
        await _doYTLogin();
      }
    });

    // btn-yt-change (connected state — switch to another account)
    document.getElementById('btn-yt-change')?.addEventListener('click', async () => {
      const user  = (typeof YTAuth !== 'undefined' && YTAuth.getUser?.()) || {};
      const email = user.email || (await DB.getState('yt_sync').catch(() => null))?.accountEmail || '';
      _showYTChangeWarning(email, async () => {
        await _clearYTDataAndRequestLogout();
        await _doYTLogin();
      });
    });

    document.getElementById('btn-yt-logout')?.addEventListener('click', () => {
      if (typeof YTAuth === 'undefined') return;
      const modal    = document.getElementById('eq-del-modal');
      const titleEl  = document.getElementById('eq-del-title');
      const msgEl    = document.getElementById('eq-del-msg');
      const confirmEl = document.getElementById('btn-eq-del-confirm');
      const cancelEl  = document.getElementById('btn-eq-del-cancel');

      if (!modal) {
        if (typeof YTPlaylists !== 'undefined') YTPlaylists.stop();
        YTAuth.logout();
        _updateYTUI();
        return;
      }

      if (titleEl)   titleEl.textContent  = UI.t('settings_yt_logout_keep');
      if (msgEl)   { msgEl.textContent = ''; msgEl.style.whiteSpace = ''; }
      if (confirmEl) {
        confirmEl.textContent        = UI.t('settings_yt_delete');
        confirmEl.style.background   = 'var(--error, #e53935)';
        confirmEl.style.border       = 'none';
      }
      if (cancelEl)  cancelEl.textContent = UI.t('settings_yt_keep');
      modal.style.display = 'flex';

      const _closeModal = () => { modal.style.display = 'none'; };

      const onKeep = () => {
        _closeModal();
        if (typeof YTPlaylists !== 'undefined') YTPlaylists.stop();
        YTAuth.logout();
        // Clear yt_sync account info so other devices stop showing it as linked
        DB.getState('yt_sync').then(d => {
          DB.setState('yt_sync', { ...d, accountEmail: null, accountName: null, updatedAt: Date.now() });
          Sync.push('yt');
        }).catch(() => {});
        _updateYTUI();
      };

      const onDelete = async () => {
        _closeModal();
        try {
          const allPls = await DB.getPlaylists().catch(() => []);
          for (const pl of allPls) {
            if (pl.isYouTube) await DB.deletePlaylist(pl.id).catch(() => {});
          }
          Sync.push('playlists');
          if (UI.getCurrentView() === 'library') _setLibTab(_currentLibTab || 'playlists');
        } catch (_) {}
        if (typeof YTPlaylists !== 'undefined') YTPlaylists.stop();
        YTAuth.logout();
        const d = (await DB.getState('yt_sync').catch(() => null)) || {};
        await DB.setState('yt_sync', { ...d, accountEmail: null, accountName: null, updatedAt: Date.now() });
        Sync.push('yt');
        _updateYTUI();
      };

      document.getElementById('btn-eq-del-confirm')?.addEventListener('click', onDelete,   { once: true });
      document.getElementById('btn-eq-del-cancel')?.addEventListener('click',  onKeep,    { once: true });
      document.getElementById('btn-eq-del-close')?.addEventListener('click',   onKeep,    { once: true });
      document.getElementById('eq-del-modal-backdrop')?.addEventListener('click', onKeep, { once: true });
    });

    document.getElementById('btn-yt-sync')?.addEventListener('click', async () => {
      if (typeof YTPlaylists === 'undefined') return;
      const btn = document.getElementById('btn-yt-sync');
      if (btn) btn.disabled = true;
      try {
        await YTPlaylists.sync();
        UI.showToast('✓', 'success');
        if (UI.getCurrentView() === 'library') _setLibTab(_currentLibTab || 'playlists');
      } catch (_) {
        UI.showToast('Error al sincronizar', 'error');
      } finally {
        if (btn) btn.disabled = false;
      }
    });
  }

  /* ── YouTube Playlist actions ─────────────────────────────── */

  /**
   * Duplicates a YT playlist as a regular editable Savart playlist.
   */
  async function onDuplicatePlaylist(pl) {
    try {
      const name  = (pl.name || 'Playlist') + ' (copia)';
      const newPl = await DB.createPlaylist(name);
      await DB.updatePlaylist(newPl.id, { songIds: [...(pl.songIds || [])] });
      Sync.push('playlists');
      _loadPlaylists();
      if (UI.getCurrentView() === 'library') _setLibTab(_currentLibTab || 'playlists');
      UI.showToast(`"${name}" — ${UI.t('toast_pl_created')}`, 'success');
    } catch (_) {
      UI.showToast(UI.t('toast_pl_create_error'), 'error');
    }
  }

  /**
   * Opens the playlist picker to copy all songs of a YT playlist into another.
   */
  async function onCopyYTPlaylistTo(pl) {
    try {
      const playlists = await DB.getPlaylists();
      // Synthetic item: carries the songIds so onAddToPlaylist / onCreateAndAddPlaylist
      // can bulk-insert them (see _ytSongIds branch in each handler).
      const syntheticItem = { _ytSongIds: pl.songIds || [], name: pl.name };
      UI.showPlaylistPicker(
        { clientX: window.innerWidth / 2, clientY: window.innerHeight / 2 },
        syntheticItem,
        playlists,
      );
    } catch (_) {
      UI.showToast(UI.t('toast_pl_load_error'), 'error');
    }
  }

  function onLanguageChange(lang) {
    UI.setLanguage(lang);
    try { _aiApplyLang(); } catch (_) {}
    localStorage.setItem('savart_lang', lang);
    // Sync both lang toggles (sidebar + settings)
    document.querySelectorAll('.lang-btn, [data-lang]').forEach(el => {
      el.classList.toggle('active', el.dataset.lang === lang);
    });
    // Re-render dynamic player badges with new language prefix
    _updateSpeedBadge(Player.getTempo());
    if (_lastNormLinearGain != null) _updateNormValueDisplay(_lastNormLinearGain);
  }

  async function onClearCache() {
    await DB.clearCache();
    UI.showToast(UI.t('toast_cache_cleared'), 'success');
    _refreshCacheBar();
  }

  async function _refreshCacheBar() {
    try {
      const bytes      = await DB.getCacheSize();
      const limitBytes = (await DB.getState('cacheLimit')) || CONFIG.CACHE_LIMIT_DEFAULT;
      const pct        = Math.min(100, (bytes / limitBytes) * 100);
      const label      = document.getElementById('cache-size-label');
      const fill       = document.getElementById('cache-bar-fill');
      if (label) label.textContent = `${formatBytes(bytes)} / ${formatBytes(limitBytes)}`;
      if (fill)  fill.style.width  = `${pct}%`;
      // Sync the select to the saved limit value
      const sel = document.getElementById('select-cache-limit');
      if (sel) {
        // Find closest option
        const closest = [...sel.options].reduce((prev, opt) =>
          Math.abs(parseInt(opt.value) - limitBytes) < Math.abs(parseInt(prev.value) - limitBytes)
          ? opt : prev
        );
        sel.value = closest.value;
      }
    } catch (_) {}
  }

  /* ── Sleep timer ─────────────────────────────────────────── */
  let _sleepTimerId        = null;
  let _sleepCountdownId    = null;   // setInterval for live countdown UI
  let _sleepTimerEnd       = null;   // Date.now() + remaining ms
  let _lastSleepMins       = null;

  function _setTimerStatus(text) {
    ['sleep-timer-status', 'overlay-timer-status'].forEach(id => {
      const el = document.getElementById(id);
      if (el) el.textContent = text;
    });
  }

  function _setSleepTimerToggle(on) {
    const toggle = document.getElementById('sleep-timer-toggle');
    if (toggle) toggle.classList.toggle('on', on);
  }

  // Update the overlay slider + big-number display from remaining ms
  function _tickSleepCountdown() {
    if (!_sleepTimerEnd) return;
    const remaining = Math.max(0, _sleepTimerEnd - Date.now());
    const remMins   = Math.ceil(remaining / 60000);
    const slider    = document.getElementById('overlay-timer-slider');
    const numEl     = document.getElementById('overlay-timer-num');
    if (slider) slider.value = remMins;
    if (numEl)  numEl.textContent = remMins > 0 ? remMins : 'Off';
    // Sync active chip
    document.querySelectorAll('.timer-chip').forEach(p => {
      p.classList.toggle('active', parseInt(p.dataset.mins, 10) === remMins);
    });
    // Mark Off chip active when done
    if (remMins === 0) {
      document.querySelectorAll('.timer-chip[data-mins="off"]').forEach(p => p.classList.add('active'));
    }
  }

  function _clearSleepCountdown() {
    if (_sleepCountdownId) { clearInterval(_sleepCountdownId); _sleepCountdownId = null; }
    _sleepTimerEnd = null;
  }

  function _setSleepTimer(mins) {
    if (_sleepTimerId)  { clearTimeout(_sleepTimerId);   _sleepTimerId  = null; }
    _clearSleepCountdown();

    if (mins === 'off' || mins === 0 || mins === '0' || !mins) {
      _setTimerStatus('');
      _setSleepTimerToggle(false);
      document.querySelectorAll('.sleep-pill').forEach(p => p.classList.remove('active'));
      document.querySelectorAll('.timer-chip[data-mins="off"]').forEach(p => p.classList.add('active'));
      const slider = document.getElementById('overlay-timer-slider');
      const numEl  = document.getElementById('overlay-timer-num');
      if (slider) slider.value = 0;
      if (numEl)  numEl.textContent = 'Off';
      return;
    }
    if (mins === 'custom') {
      const val = parseInt(prompt(UI.t('prompt_sleep_mins'), '45'), 10);
      if (!isNaN(val) && val > 0) _setSleepTimer(val);
      return;
    }

    const minsInt = parseInt(mins, 10);
    const ms      = minsInt * 60 * 1000;
    _lastSleepMins  = minsInt;
    _sleepTimerEnd  = Date.now() + ms;
    _setSleepTimerToggle(true);

    // Countdown tick every 10 seconds — updates slider + number display
    _tickSleepCountdown(); // immediate first tick
    _sleepCountdownId = setInterval(() => {
      _tickSleepCountdown();
      if (Date.now() >= _sleepTimerEnd) _clearSleepCountdown();
    }, 10000);

    // The actual pause action
    _sleepTimerId = setTimeout(() => {
      Player.pause();
      UI.showToast(UI.t('toast_sleep_stopped'), 'default');
      _setTimerStatus('');
      _setSleepTimerToggle(false);
      _clearSleepCountdown();
      document.querySelectorAll('.sleep-pill').forEach(p => p.classList.remove('active'));
      document.querySelectorAll('.timer-chip[data-mins="off"]').forEach(p => p.classList.add('active'));
      const slider = document.getElementById('overlay-timer-slider');
      const numEl  = document.getElementById('overlay-timer-num');
      if (slider) slider.value = 0;
      if (numEl)  numEl.textContent = 'Off';
    }, ms);

    _setTimerStatus(`${minsInt} min`);
  }

  /* ── EQ screen ───────────────────────────────────────────── */

  // Factory EQ presets (gains for 12 bands: 32-63-125-250-500-1k-2k-4k-8k-12k-16k-20k)
  const EQ_PRESETS = {
    flat:      [ 0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0,  0],
    rock:      [+5, +4, +2,  0, -2, -3, -2,  0, +2, +4, +5, +3],
    pop:       [-1,  0, +1, +3, +4, +4, +3, +1,  0, -1, -1, -1],
    jazz:      [+4, +3, +1,  0,  0, -2, -2,  0, +1, +3, +4, +4],
    classical: [+5, +4, +3, +2,  0,  0,  0, +2, +3, +4, +4, +5],
    bass:      [+6, +5, +4, +2,  0,  0,  0,  0,  0,  0,  0,  0],
    vocal:     [-3, -2,  0, +2, +4, +4, +4, +2,  0, -1, -2, -3],
  };

  let _currentPreset    = 'flat';
  // v3.5.679: último preset CARGADO (de fábrica o custom). _currentPreset se pone en null en
  // cuanto se mueve un slider, así que no sirve para sugerir nombre al guardar.
  let _lastPreset       = null;   // { id, name, custom:bool }
  let _customPresets    = [];  // loaded from DB
  let _presetTombs      = [];  // v3.5.686: borrados de presets { id, deletedAt } — viajan con la sync
  let _eqBypassedGains  = null; // real gains stored while EQ is toggled off (module-scope so it survives between event handlers)
  let _eqGroupBars      = false; // true when all bands move together (same delta) on any drag

  function _buildEQSliders() {
    const container = document.getElementById('eq-sliders');
    if (!container) return;
    // Idempotency guard — sliders are wired once at boot; skip rebuild if already present
    // to avoid wiping live gains when settings nav or other callers trigger this.
    if (container.children.length === CONFIG.EQ_BANDS.length) return;
    container.innerHTML = '';

    CONFIG.EQ_BANDS.forEach((freq, i) => {
      const label = freq >= 1000 ? `${freq/1000}kHz` : `${freq}Hz`;
      const band  = document.createElement('div');
      band.className = 'eq-band';
      band.innerHTML = `
        <div class="eq-band-val" id="eq-val-${i}">0</div>
        <input type="range" class="eq-band-slider" min="-12" max="12" value="0" step="1"
               id="eq-slider-${i}" data-band="${i}">
        <div class="eq-band-label">${label}</div>
      `;
      container.appendChild(band);

      band.querySelector('input').addEventListener('input', (e) => {
        const gain = parseInt(e.target.value, 10);
        if (_eqGroupBars) {
          // Welded mode: apply the same delta to every band simultaneously
          const prevGains = Player.getEQGains();
          const delta     = gain - prevGains[i];
          const newGains  = prevGains.map((g, j) =>
            j === i ? gain : Math.max(-12, Math.min(12, g + delta))
          );
          Player.setEQGains(newGains);
          newGains.forEach((g, j) => {
            const sl  = document.getElementById(`eq-slider-${j}`);
            const val = document.getElementById(`eq-val-${j}`);
            if (sl)  sl.value = g;
            if (val) val.textContent = g > 0 ? `+${g}` : `${g}`;
          });
        } else {
          Player.setEQBand(i, gain);
          document.getElementById(`eq-val-${i}`).textContent = gain > 0 ? `+${gain}` : `${gain}`;
        }
        _currentPreset = null;
        document.querySelectorAll('.eq-preset-chip').forEach(c => c.classList.remove('active'));
        _updateEQPresetLabel();
        _saveSettings();
      });
    });

    // Sync disabled state with current toggle position
    const eqOn = document.getElementById('eq-toggle')?.classList.contains('on');
    container.classList.toggle('eq-off', !eqOn);
    document.getElementById('screen-eq')?.classList.toggle('eq-controls-off', !eqOn);
  }

  /**
   * Update the preset name label in the EQ header.
   * Shows the active preset name; clears it when no preset is active.
   */
  function _updateEQPresetLabel() {
    const el = document.getElementById('eq-preset-label');
    if (!el) return;
    if (!_currentPreset) { el.textContent = ''; return; }
    // Factory preset: read display name from the chip element (already translated)
    const chip = document.querySelector(`.eq-preset-chip[data-preset="${_currentPreset}"]`);
    if (chip) { el.textContent = chip.textContent.trim(); return; }
    // Custom preset: look up name in the in-memory array
    const custom = _customPresets.find(p => p.id === _currentPreset);
    el.textContent = custom ? custom.name : '';
  }

  function _applyEQPreset(preset) {
    const gains = EQ_PRESETS[preset];
    if (!gains) return;
    _currentPreset = preset;
    {
      const _chip = document.querySelector(`.eq-preset-chip[data-preset="${preset}"]`);
      _lastPreset = { id: preset, name: (_chip?.textContent || '').trim(), custom: false };
    }
    Player.setEQGains(gains);
    gains.forEach((g, i) => {
      const slider = document.getElementById(`eq-slider-${i}`);
      const valEl  = document.getElementById(`eq-val-${i}`);
      if (slider) slider.value = g;
      if (valEl)  valEl.textContent = g > 0 ? `+${g}` : `${g}`;
    });
    document.querySelectorAll('.eq-preset-chip').forEach(c => {
      c.classList.toggle('active', c.dataset.preset === preset);
    });
    _updateEQPresetLabel();
    _saveSettings();
  }

  function _loadCustomPresets() {
    try {
      _customPresets = JSON.parse(localStorage.getItem('savart_eq_presets') || '[]');
    } catch (_) { _customPresets = []; }
    _renderCustomPresets();
  }

  function _resetPreAmpBalance() {
    Player.setPreAmp?.(0);
    Player.setBalance?.(0);
    const preampSlider = document.getElementById('eq-preamp-slider');
    if (preampSlider) {
      preampSlider.value = 0;
      preampSlider.style.setProperty('--pb-pct', '50%');
    }
    const preampLabel = document.getElementById('eq-preamp-value');
    if (preampLabel) preampLabel.textContent = '0 dB';
    const balanceSlider = document.getElementById('eq-balance-slider');
    if (balanceSlider) {
      balanceSlider.value = 0;
      balanceSlider.style.setProperty('--pb-pct', '50%');
    }
    const balanceLabel = document.getElementById('eq-balance-value');
    if (balanceLabel) balanceLabel.textContent = UI.t('eq_balance_center') || 'Centro';
  }

  /**
   * v3.5.679: nombre sugerido al guardar = el del preset cargado (de fábrica o custom),
   * para poder pisarlo (mismo nombre) o renombrarlo (otro nombre).
   */
  function _suggestedPresetName() {
    if (_lastPreset?.name) return _lastPreset.name;
    if (_currentPreset) {   // restaurado de la sesión anterior (nunca pasó por una carga)
      const custom = _customPresets.find(p => p.id === _currentPreset);
      if (custom) return custom.name;
      const chip = document.querySelector(`.eq-preset-chip[data-preset="${_currentPreset}"]`);
      if (chip) return chip.textContent.trim();
    }
    return UI.t('prompt_eq_preset_default');
  }

  function _saveCustomPreset(name) {
    const gains = Player.getEQGains();
    // Mismo nombre que un preset custom existente → se sobrescribe en el sitio (conserva id y posición)
    const existing = _customPresets.find(p => (p.name || '').trim().toLowerCase() === name.trim().toLowerCase());
    if (existing) {
      existing.gains     = gains;
      existing.savedAt   = new Date().toLocaleDateString();
      existing.updatedAt = Date.now();   // v3.5.686: la sync mezcla por preset con este reloj
      _lastPreset = { id: existing.id, name: existing.name, custom: true };
      localStorage.setItem('savart_eq_presets', JSON.stringify(_customPresets));
      _renderCustomPresets();
      _saveSettings();
      UI.showToast(`"${existing.name}" ${UI.t('toast_preset_updated')}`);
      return;
    }
    const preset = { id: Date.now(), name, gains, savedAt: new Date().toLocaleDateString(), updatedAt: Date.now() };
    _customPresets.push(preset);
    _lastPreset = { id: preset.id, name, custom: true };
    localStorage.setItem('savart_eq_presets', JSON.stringify(_customPresets));
    _renderCustomPresets();
    _saveSettings();
  }

  function _deleteCustomPreset(id) {
    _customPresets = _customPresets.filter(p => p.id !== id);
    // v3.5.686: tombstone para que el borrado llegue a los demás dispositivos (60 días)
    _presetTombs = _presetTombs.filter(t => t.id !== id && Date.now() - t.deletedAt < 60 * 24 * 60 * 60 * 1000);
    _presetTombs.push({ id, deletedAt: Date.now() });
    localStorage.setItem('savart_eq_presets', JSON.stringify(_customPresets));
    _renderCustomPresets();
    _saveSettings();
  }

  /**
   * Popup de confirmación antes de borrar un preset custom del EQ.
   * Textos vía UI.t() — se resuelven al abrir, así respetan el idioma actual.
   */
  function _confirmDeletePreset(preset) {
    const modal = document.getElementById('eq-del-modal');
    if (!modal) { _deleteCustomPreset(preset.id); return; } // fallback sin modal

    document.getElementById('eq-del-title').textContent = UI.t('eq_del_title') || 'Eliminar preset';
    document.getElementById('eq-del-msg').textContent =
      `${UI.t('eq_del_msg') || '¿Eliminar el preset'} "${preset.name}"?`;
    document.getElementById('btn-eq-del-cancel').textContent  = UI.t('cancel_btn')      || 'Cancelar';
    document.getElementById('btn-eq-del-confirm').textContent = UI.t('eq_del_confirm')  || 'Eliminar';

    const close = () => { modal.style.display = 'none'; };
    // onclick (no addEventListener): el modal se reusa — evita acumular listeners
    document.getElementById('btn-eq-del-close').onclick        = close;
    document.getElementById('btn-eq-del-cancel').onclick       = close;
    document.getElementById('eq-del-modal-backdrop').onclick   = close;
    document.getElementById('btn-eq-del-confirm').onclick = () => {
      close();
      _deleteCustomPreset(preset.id);
      UI.showToast(`"${preset.name}" ${UI.t('toast_preset_deleted') || 'eliminado'}`);
    };
    modal.style.display = '';
  }

  function _renderCustomPresets() {
    const list = document.getElementById('eq-custom-list');
    if (!list) return;

    // Keep the "new" card at end
    list.innerHTML = '';

    _customPresets.forEach(preset => {
      const card = document.createElement('div');
      card.className = 'eq-custom-card';
      card.title = preset.name;
      // v3.5.685: barras arriba (más altas) y debajo la fila nombre + papelera
      card.innerHTML = `
        <svg class="eq-custom-sparkline" viewBox="0 0 120 34" preserveAspectRatio="none">
          ${_gainsToBars(preset.gains)}
        </svg>
        <div class="eq-custom-top-row">
          <div class="eq-custom-name">${UI.escHtml(preset.name)}</div>
          <button class="eq-custom-del-btn" data-action="del" data-id="${preset.id}" title="Eliminar">
            <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>
          </button>
        </div>
      `;
      // Click anywhere on card (except delete) applies the preset
      card.addEventListener('click', (e) => {
        if (e.target.closest('[data-action="del"]')) return;
        Player.setEQGains(preset.gains);
        _eqBypassedGains = null; // applying a preset clears any bypass state
        preset.gains.forEach((g, i) => {
          const s = document.getElementById(`eq-slider-${i}`);
          const v = document.getElementById(`eq-val-${i}`);
          if (s) s.value = g;
          if (v) v.textContent = g > 0 ? `+${g}` : `${g}`;
        });
        document.querySelectorAll('.eq-preset-chip').forEach(c => c.classList.remove('active'));
        document.querySelectorAll('.eq-custom-card').forEach(c => c.classList.remove('active'));
        card.classList.add('active');
        _currentPreset = preset.id;
        _lastPreset = { id: preset.id, name: preset.name, custom: true };
        _updateEQPresetLabel();
        _saveSettings();
        UI.showToast(`"${preset.name}" ${UI.t('toast_preset_loaded')}`);
      });
      card.querySelector('[data-action="del"]').addEventListener('click', (e) => {
        e.stopPropagation();
        _confirmDeletePreset(preset); // popup de confirmación (EN/ES)
      });
      list.appendChild(card);
    });

  }

  /**
   * v3.5.685: mini-gráfica de barras de un preset (una barra por banda, -12…+12 dB).
   * Las barras nacen de la base de la gráfica y su altura crece con la ganancia:
   * -12 dB = marca mínima, 0 dB = mitad, +12 dB = altura completa. Color gris.
   * Devuelve el contenido interno del <svg viewBox="0 0 120 34"> (1 unidad ≈ 1 px de alto).
   */
  function _gainsToBars(gains) {
    const W = 120, H = 34, TOP = 1;
    const n = gains.length, slot = W / n, bw = slot * 0.62;
    const maxH = H - TOP;
    let out = '';
    gains.forEach((g, i) => {
      const clamped = Math.max(-12, Math.min(12, g));
      const h = Math.max(1, (clamped + 12) / 24 * maxH);   // mínimo 1: una banda a -12 dB sigue visible
      const x = (i * slot + (slot - bw) / 2).toFixed(2);
      const y = (H - h).toFixed(2);
      out += `<rect x="${x}" y="${y}" width="${bw.toFixed(2)}" height="${h.toFixed(2)}" rx="0.8" fill="var(--text-muted)"/>`;
    });
    return out;
  }

  /* ── Ctrl sheet helpers ──────────────────────────────────── */

  /**
   * Open a ctrl-sheet overlay and sync its controls from the settings values.
   * @param {'overlay-speed'|'overlay-timer'} id
   */
  /* ── Grabar emisora (v3.5.670) ───────────────────────────── */
  const _RADIO_REC_FOLDER_KEY  = 'savart_radio_rec_folder';
  const _RADIO_REC_FOLDER_NAME = 'Grabaciones de radio';

  function _fmtRecMs(ms) {
    const s = Math.max(0, Math.floor(ms / 1000)), p2 = n => String(n).padStart(2, '0');
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
    return h ? `${h}:${p2(m)}:${p2(ss)}` : `${m}:${p2(ss)}`;
  }

  function _refreshRadioRecSheet() {
    const choose = document.getElementById('radio-rec-choose');
    const active = document.getElementById('radio-rec-active');
    if (!choose || !active) return;
    const st = Player.getRadioRecState();
    choose.style.display = st.recording ? 'none' : '';
    active.style.display = st.recording ? '' : 'none';
    if (st.recording) {
      const tEl = document.getElementById('radio-rec-time');
      const sEl = document.getElementById('radio-rec-size');
      if (tEl) tEl.textContent = _fmtRecMs(st.elapsedMs);
      if (sEl) sEl.textContent = `${(st.bytes / 1048576).toFixed(1)} MB`;
    } else {
      const sub = document.getElementById('radio-rec-start-sub');
      if (sub) sub.textContent = st.logMs > 1000
        ? `${UI.t('radio_rec_includes')} ${_fmtRecMs(st.logMs)}`
        : UI.t('radio_rec_from_start_sub');
    }
  }

  function _startRadioRec(fromStart) {
    _closeCtrlSheet('overlay-radio-rec');
    if (!Player.startRadioRecording({ fromStart })) {
      UI.showToast(UI.t('toast_radio_rec_unavailable'));
      return;
    }
    UI.showToast(UI.t('toast_radio_rec_started'));
    UI.updateRadioSeekButtons(Player.getRadioDvrState());
  }

  async function _uploadRadioRecording(rec) {
    if (!rec?.blob) return;
    const d  = new Date(rec.startedAt || Date.now());
    const p2 = n => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}.${p2(d.getMinutes())}`;
    const safeName = String(rec.stationName || 'Radio').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Radio';
    const filename = `${safeName} ${stamp}.${rec.ext}`;
    UI.showToast(UI.t('toast_radio_rec_saving'));
    try {
      if (typeof Drive === 'undefined' || !Auth.isAuthenticated()) throw new Error('no-auth');
      let folderId = null;
      try { folderId = localStorage.getItem(_RADIO_REC_FOLDER_KEY); } catch (_) {}
      let fileId = null;
      if (folderId) {
        try { fileId = await Drive.uploadFile(rec.blob, filename, rec.mime, folderId); } catch (_) { /* carpeta borrada/sin acceso → se vuelve a buscar */ }
      }
      if (!fileId) {
        folderId = await Drive.findOrCreateFolder(_RADIO_REC_FOLDER_NAME, 'root');
        try { localStorage.setItem(_RADIO_REC_FOLDER_KEY, folderId); } catch (_) {}
        fileId = await Drive.uploadFile(rec.blob, filename, rec.mime, folderId);
      }
      // v3.5.671: la emisora y datos de la grabación viajan en el propio archivo (appProperties)
      // → la pestaña Grabaciones y el filtro por emisora funcionan en cualquier dispositivo.
      const _props = {
        rec_stationId:   String(rec.stationId || ''),
        rec_stationName: String(rec.stationName || ''),
        rec_startedAt:   String(rec.startedAt || ''),
        rec_durationMs:  String(Math.round(rec.durationMs || 0)),
      };
      Drive.setAppProperties(fileId, _props).catch(() => {});
      await _hydrateRadioRecs();
      _radioRecs = [_radioRecFromDrive({
        id: fileId, name: filename, mimeType: rec.mime, size: rec.bytes, parents: [folderId], appProperties: _props,
      }), ..._radioRecs.filter(r => r.id !== fileId)];
      _persistRadioRecs();
      _updateRadioTabCounts();
      if (_radioTab === 'recordings' && UI.getCurrentView?.() === 'radio') _renderRadioFiltered();
      UI.showToast(UI.t('toast_radio_rec_saved'), 'success');
    } catch (err) {
      console.error('[App] Radio recording upload failed:', err);
      // Respaldo: que la grabación no se pierda — se descarga al dispositivo
      try {
        const url = URL.createObjectURL(rec.blob);
        const a = document.createElement('a');
        a.href = url; a.download = filename;
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      } catch (_) {}
      UI.showToast(UI.t('toast_radio_rec_failed'), 'error');
    }
  }

  function _openCtrlSheet(id) {
    if (id === 'overlay-speed') {
      // #tempo-slider was removed from Settings; read directly from the overlay slider
      // which is always in the DOM and kept up-to-date by _restoreSettings + input handler.
      const tSlider = document.getElementById('overlay-tempo-slider');
      const tValEl  = document.getElementById('overlay-tempo-val');
      const tVal    = parseFloat(tSlider?.value ?? 100);
      if (tValEl)  tValEl.textContent = (tVal / 100).toFixed(2) + '×';
      // Sync pin toggle with current track's pinned state
      const pinToggle = document.getElementById('speed-pin-toggle');
      if (pinToggle) pinToggle.classList.toggle('on', _speedPinnedToTrack);
    }

    // Timer: pills already synced via shared .sleep-pill querySelectorAll
    document.getElementById(id)?.classList.add('visible');
  }

  function _closeCtrlSheet(id) {
    _closeWithAnimation(id, '.ctrl-sheet-card');
  }

  /** Animated close: adds .closing, waits for animationend on cardSel, then removes .visible */
  function _closeWithAnimation(overlayId, cardSel) {
    const overlay = document.getElementById(overlayId);
    if (!overlay || !overlay.classList.contains('visible')) return;
    overlay.classList.add('closing');
    const card = cardSel ? overlay.querySelector(cardSel) : overlay;
    const finish = () => {
      overlay.classList.remove('visible', 'closing');
    };
    if (card) {
      card.addEventListener('animationend', finish, { once: true });
    }
    setTimeout(finish, 260); // fallback — just over the longest exit animation (0.22s)
  }

  /* ── Event binding ───────────────────────────────────────── */

  function _bindEvents() {
    // Login button
    document.getElementById('btn-login')?.addEventListener('click', () => {
      Auth.requestToken();
    });

    // Token banner renewal button
    document.getElementById('btn-renew-token')?.addEventListener('click', () => {
      Auth.requestToken();
    });

    // Nav tabs (mobile bottom nav + desktop sidebar)
    document.querySelectorAll('[data-nav]').forEach(el => {
      el.addEventListener('click', () => onNavClick(el.dataset.nav));
    });

    // Mini-player mobile controls
    document.querySelector('.btn-prev-mini')?.addEventListener('click', (e) => {
      e.stopPropagation(); Player.prev();
    });
    document.querySelector('.btn-play-mini')?.addEventListener('click', (e) => {
      e.stopPropagation(); Player.togglePlayPause();
    });
    document.querySelector('.btn-next-mini')?.addEventListener('click', (e) => {
      e.stopPropagation(); Player.next();
    });

    // Mini-player desktop controls (5 buttons)
    document.querySelector('.btn-prev-mini-desk')?.addEventListener('click', (e) => {
      e.stopPropagation(); Player.prev();
    });
    document.querySelector('.btn-play-mini-desk')?.addEventListener('click', (e) => {
      e.stopPropagation(); Player.togglePlayPause();
    });
    document.querySelector('.btn-next-mini-desk')?.addEventListener('click', (e) => {
      e.stopPropagation(); Player.next();
    });
    document.querySelector('.mini-skip-prev')?.addEventListener('click', (e) => {
      e.stopPropagation(); Player.seekTo(0);
    });
    document.querySelector('.mini-skip-next')?.addEventListener('click', (e) => {
      e.stopPropagation(); Player.next();
    });

    // Radio Emisoras: 15s/30s rewind/forward buttons — one shared handler for
    // all 16 instances (4 buttons × 4 player surfaces; see .radio-seek-btn).
    document.querySelectorAll('.radio-seek-btn').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const delta = parseInt(btn.dataset.seek, 10);
        if (!Number.isNaN(delta)) Player.radioSeekBy(delta);
      });
    });

    // Mini-player volume
    document.getElementById('mini-volume-slider')?.addEventListener('input', (e) => {
      e.stopPropagation();
      const vol = parseInt(e.target.value) / 100;
      Player.setVolume?.(vol);
    });

    // Desktop expanded-player volume slider
    document.getElementById('pexp-volume-slider')?.addEventListener('input', (e) => {
      e.stopPropagation();
      const pct = parseInt(e.target.value);
      const vol = pct / 100;
      Player.setVolume?.(vol);
      const label = document.getElementById('pexp-vol-label');
      if (label) label.textContent = pct + '%';
      e.target.style.setProperty('--vol-pct', pct + '%');
    });

    // Browse sort button → toggle dropdown
    document.getElementById('btn-browse-sort')?.addEventListener('click', _toggleSortDropdown);

    // Browse rescan button → force re-enrichment of current folder
    document.getElementById('btn-browse-rescan')?.addEventListener('click', onBrowseRescan);

    // Browse title 3-dot menu → same context menu options as a subfolder row
    document.getElementById('btn-browse-folder-more')?.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!_browseFolder) return;
      UI.showContextMenu(e, 'folder', _browseFolder);
    });

    // "Play results" button → queue all song results from the last search
    document.getElementById('btn-play-search-results')?.addEventListener('click', () => {
      if (!_lastSearchFiles.length) return;
      _resetRadio();
      Player.setQueue([..._lastSearchFiles], 0);
    });

    // Sort option clicks
    document.getElementById('sort-dropdown')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.sort-option');
      if (btn?.dataset.mode) _selectSortMode(btn.dataset.mode);
    });

    // Close dropdown on outside click
    document.addEventListener('click', (e) => {
      if (_sortDropdownOpen && !e.target.closest('#sort-wrap')) _closeSortDropdown();
    });

    // Mini-player expand
    document.getElementById('mini-player')?.addEventListener('click', onMiniPlayerClick);

    // Expanded player: close button (mobile)
    document.getElementById('btn-pexp-close')?.addEventListener('click', _closeExpandedPlayer);

    // Expanded player: 3-dot button → context menu for current track
    // (blue 3-dot) — a radio stream gets the same Pin to home / Add to favorites /
    // Delete-or-Restore menu as the Radio screen's rows, not the song menu.
    document.getElementById('btn-pexp-more')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      const track = Player.getCurrentTrack();
      if (!track) return;
      if (track.isRadio) {
        const station = await getRadioStationForMenu(track.id);
        if (station) UI.showContextMenu(e, 'radio_station', station);
      } else {
        UI.showContextMenu(e, 'player_song', track);
      }
    });

    // pexp-album and mini-artist clicks intentionally removed — no navigation on name tap

    // Expanded player: playback controls
    document.getElementById('btn-pexp-prev')?.addEventListener('click', () => Player.prev());
    document.getElementById('btn-pexp-next')?.addEventListener('click', () => Player.next());
    document.getElementById('btn-pexp-play')?.addEventListener('click', () => Player.togglePlayPause());
    document.getElementById('btn-pexp-shuffle')?.addEventListener('click', (e) => {
      const isOn = Player.toggleShuffle();
      e.currentTarget.classList.toggle('active', isOn);
      UI.showToast(isOn ? UI.t('toast_shuffle_on') : UI.t('toast_shuffle_off'));
    });
    document.getElementById('btn-pexp-repeat')?.addEventListener('click', (e) => {
      const mode = Player.cycleRepeat();
      const btn  = e.currentTarget;
      btn.classList.toggle('active', mode !== 'off');
      // Update aria-label and title to reflect current mode
      const labels = { off: UI.t('repeat_off'), all: UI.t('repeat_all'), one: UI.t('repeat_one') };
      btn.setAttribute('aria-label', labels[mode]);
      btn.setAttribute('title', labels[mode]);
      // Show '1' overlay for repeat-one mode
      let badge = btn.querySelector('.repeat-one-badge');
      if (mode === 'one') {
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'repeat-one-badge';
          badge.textContent = '1';
          btn.appendChild(badge);
        }
      } else {
        badge?.remove();
      }
    });

    // Expanded player: seek con DRAG (v3.5.525) — Pointer Events cubren mouse
    // y touch con una sola ruta. Tap/click simple = pointerdown+up en el mismo
    // punto (mismo resultado que el click seek anterior). Durante el drag, el
    // fill sigue al dedo/cursor (UI.previewSeek) y los ticks del player no
    // pisan la barra (UI.setSeekDragging); al soltar se hace el seek real.
    // La visibilidad del thumb es 100% CSS (:hover/:active + siempre en móvil)
    // — se eliminaron los mouseenter/leave que dejaban opacity:0 inline tras
    // un tap en touch y ocultaban el thumb para siempre.
    {
      const track = document.getElementById('pexp-progress-track');
      if (track) {
        const _pct = (ev) => {
          const rect = track.getBoundingClientRect();
          return Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width));
        };
        let dragging = false;
        // v3.5.664: radio + active DVR buffer → scrub within the retained
        // range instead of a normal song duration. Snapshotted once at
        // pointerdown (re-anchoring mid-drag as the live edge slides forward
        // would be confusing) and cleared when the drag ends. null means
        // "not scrubbing a radio buffer" — falls back to the original
        // Player.seekTo()-based behavior untouched.
        let _radioRange = null;
        track.addEventListener('pointerdown', (ev) => {
          const curTrack = Player.getCurrentTrack();
          if (curTrack?.isRadio) {
            const dvr = Player.getRadioDvrState();
            // No DVR buffer for this station (CORS-blocked, or still
            // connecting) — nothing to scrub, bail out before starting a drag.
            if (!dvr.available) return;
            _radioRange = { start: dvr.rangeStart, end: dvr.rangeEnd };
          } else {
            _radioRange = null;
          }
          dragging = true;
          UI.setSeekDragging(true);
          try { track.setPointerCapture(ev.pointerId); } catch (_) {}
          if (_radioRange) UI.previewRadioSeek(_pct(ev), _radioRange);
          else              UI.previewSeek(_pct(ev), Player.getDuration());
          ev.preventDefault();
        });
        track.addEventListener('pointermove', (ev) => {
          if (!dragging) return;
          if (_radioRange) UI.previewRadioSeek(_pct(ev), _radioRange);
          else              UI.previewSeek(_pct(ev), Player.getDuration());
        });
        track.addEventListener('pointerup', (ev) => {
          if (!dragging) return;
          dragging = false;
          const pct = _pct(ev);
          UI.setSeekDragging(false);
          if (_radioRange) {
            Player.radioSeekTo(_radioRange.start + pct * (_radioRange.end - _radioRange.start));
            _radioRange = null;
          } else {
            Player.seekTo(pct * Player.getDuration());
          }
        });
        track.addEventListener('pointercancel', () => {
          dragging = false;
          _radioRange = null;
          UI.setSeekDragging(false);
        });
      }
    }

    // Expanded player: favorite
    document.getElementById('btn-pexp-fav')?.addEventListener('click', async () => {
      const track = Player.getCurrentTrack();
      if (!track) return;
      await onToggleStar(track); // onToggleStar calls UI.setHeartActive internally
    });

    // Expanded player: EQ button → open EQ overlay
    // v3.5.663: disabled while a radio station plays (dimmed via CSS on
    // body.radio-track-active — see styles.css) — still tappable so we can
    // explain why instead of silently doing nothing.
    document.getElementById('btn-pexp-eq-open')?.addEventListener('click', () => {
      if (Player.getCurrentTrack()?.isRadio) { UI.showToast(UI.t('toast_radio_no_speed_eq')); return; }
      if (document.body.classList.contains('sd-track-active')) { UI.showToast(UI.t('toast_sd_no_eq')); return; }
      document.getElementById('overlay-eq')?.classList.add('visible');
    });

    // Expanded player: Speed (Tempo) → ctrl-sheet overlay on all screen sizes
    // v3.5.663: same radio guard as EQ above.
    document.getElementById('btn-pexp-speed')?.addEventListener('click', () => {
      if (Player.getCurrentTrack()?.isRadio) { UI.showToast(UI.t('toast_radio_no_speed_eq')); return; }
      _openCtrlSheet('overlay-speed');
    });

    // Expanded player: Timer → ctrl-sheet overlay on all screen sizes
    document.getElementById('btn-pexp-timer')?.addEventListener('click', () => {
      _openCtrlSheet('overlay-timer');
    });

    // v3.5.670: grabar emisora → hoja con "Desde ahora" / "Desde que sintonicé"
    document.getElementById('btn-pexp-rec')?.addEventListener('click', () => {
      const st = Player.getRadioRecState();
      if (!st.available) { UI.showToast(UI.t('toast_radio_rec_unavailable')); return; }
      _refreshRadioRecSheet();
      _openCtrlSheet('overlay-radio-rec');
    });
    document.getElementById('btn-radio-rec-now')?.addEventListener('click', () => _startRadioRec(false));
    document.getElementById('btn-radio-rec-start')?.addEventListener('click', () => _startRadioRec(true));
    document.getElementById('btn-radio-rec-stop')?.addEventListener('click', () => {
      _closeCtrlSheet('overlay-radio-rec');
      const r = Player.stopRadioRecording();
      if (r) _uploadRadioRecording(r); else UI.showToast(UI.t('toast_radio_rec_empty'));
      UI.updateRadioSeekButtons(Player.getRadioDvrState());
    });
    document.getElementById('btn-radio-rec-discard')?.addEventListener('click', () => {
      _closeCtrlSheet('overlay-radio-rec');
      Player.stopRadioRecording({ discard: true });
      UI.showToast(UI.t('toast_radio_rec_discarded'));
      UI.updateRadioSeekButtons(Player.getRadioDvrState());
    });
    // Grabación cerrada por el player (cambio de emisora / límite de tamaño) → subir
    window.addEventListener('savart:radiorec-finished', (e) => _uploadRadioRecording(e.detail));
    setInterval(() => {
      if (document.getElementById('overlay-radio-rec')?.classList.contains('visible')) _refreshRadioRecSheet();
    }, 1000);

    // Ctrl sheet close buttons + backdrop
    document.querySelectorAll('.ctrl-sheet').forEach(sheet => {
      const closeSheet = () => _closeWithAnimation(sheet.id, '.ctrl-sheet-card');
      sheet.querySelector('.ctrl-sheet-backdrop')?.addEventListener('click', closeSheet);
      sheet.querySelector('.ctrl-sheet-close-btn')?.addEventListener('click', closeSheet);
    });

    // Overlay tempo slider (inside overlay-speed)
    document.getElementById('overlay-tempo-slider')?.addEventListener('input', (e) => {
      const rate = parseFloat(e.target.value) / 100;
      Player.setTempo(rate);
      const display = rate.toFixed(2) + '×';
      const valEl = document.getElementById('overlay-tempo-val');
      if (valEl) valEl.textContent = display;
      // Keep settings slider in sync
      const s = document.getElementById('tempo-slider');
      if (s) s.value = e.target.value;
      const sv = document.getElementById('tempo-val');
      if (sv) sv.textContent = display;
      _updateSpeedBadge(rate);
      _saveSettings();
      // Auto-save to DB if this track has its speed pinned
      if (_speedPinnedToTrack) {
        const track = Player.getCurrentTrack();
        if (track?.id) {
          DB.setMeta(track.id, { customSpeed: rate, customSpeedAt: Date.now() }).catch(() => {});
          Sync.push('metadata');
        }
      }
    });

    // Expanded player: ⋮ more options (desktop header) → same menu as mobile topbar
    // Uses anchorRect so the menu right-aligns to the button, 25px below it.
    document.getElementById('btn-pexp-more-hdr')?.addEventListener('click', async (e) => {
      e.stopPropagation();
      const track = Player.getCurrentTrack();
      if (!track) return;
      const rect  = e.currentTarget.getBoundingClientRect();
      if (track.isRadio) {
        const station = await getRadioStationForMenu(track.id);
        if (station) UI.showContextMenu(e, 'radio_station', station, { anchorRect: rect, anchorGap: 25 });
      } else {
        UI.showContextMenu(e, 'player_song', track, { anchorRect: rect, anchorGap: 25 });
      }
    });

    // ── Soundrop download buttons (expanded + mini) ───────────
    // item is optional — falls back to current track (button press).
    // Stores the target on the modal so the save handler uses it.
    // ── SD save modal: visualViewport listener (mobile keyboard tracking) ──
    let _sdModalVvListener = null;

    function _sdModalAdjustViewport() {
      const modal = document.getElementById('sd-save-modal');
      if (!modal || modal.style.display === 'none') return;
      const vv = window.visualViewport;
      if (!vv) return;
      modal.style.top    = `${vv.offsetTop}px`;
      modal.style.height = `${vv.height}px`;
    }

    function _openSdSaveModal(item, playAfterSave = false) {
      const track = item || Player.getCurrentTrack();
      if (!track?.isSoundrop) return;
      // If already saved to Drive, show re-download confirmation first
      if (track.sdCached || _sdSavedVideoIds.has(track.videoId)) {
        _showSdRedownloadModal(track, playAfterSave);
        return;
      }
      document.getElementById('sd-save-modal')._sdItem = track; // save handler reads this
      document.getElementById('sd-save-title').value  = track.displayName || track.name || '';
      document.getElementById('sd-save-artist').value = track.artist || '';
      document.getElementById('sd-save-album').value  = track.album  || '';
      document.getElementById('sd-save-year').value   = track.year   || '';
      document.getElementById('sd-modal-save-label').textContent = UI.t('ctx_sd_download') || 'Guardar';
      document.getElementById('btn-sd-modal-save').disabled = false;
      const statusEl = document.getElementById('sd-save-status');
      if (statusEl) { statusEl.textContent = ''; statusEl.style.display = 'none'; }
      const modal = document.getElementById('sd-save-modal');
      // true cuando se llega desde el popup «Canción bloqueada»: al terminar el
      // guardado, la canción se reproduce de una vez.
      modal._playAfterSave = playAfterSave;
      modal.style.display = '';

      // Mobile: track visual viewport so card rises with keyboard
      if (window.innerWidth <= 767 && window.visualViewport) {
        // Reset inline styles from previous open
        modal.style.top    = '';
        modal.style.height = '';
        requestAnimationFrame(() => {
          _sdModalAdjustViewport();
          if (!_sdModalVvListener) {
            _sdModalVvListener = () => _sdModalAdjustViewport();
            window.visualViewport.addEventListener('resize', _sdModalVvListener);
          }
        });
      }
    }

    function _closeSdSaveModal() {
      const modal = document.getElementById('sd-save-modal');
      if (modal) { modal.style.display = 'none'; modal.style.top = ''; modal.style.height = ''; }
      if (_sdModalVvListener && window.visualViewport) {
        window.visualViewport.removeEventListener('resize', _sdModalVvListener);
        _sdModalVvListener = null;
      }
    }
    // Expose for context menu
    App.onSdDownload = (item) => _openSdSaveModal(item);
    App.onDownloadToDevice = (item) => _downloadSongToDevice(item);
    App.onDownloadFolderZip = (folder) => _downloadFolderZip(folder);

    // ── Re-download warning modal ──────────────────────────────
    function _showSdRedownloadModal(track, playAfterSave = false) {
      const modal = document.getElementById('sd-redownload-modal');
      if (!modal) { _openSdSaveModalDirect(track, playAfterSave); return; }
      modal._sdItem       = track;
      modal._playAfterSave = playAfterSave;
      document.getElementById('sd-redownload-title').textContent  = UI.t('sd_redownload_title');
      document.getElementById('sd-redownload-msg').textContent    = UI.t('sd_redownload_msg');
      document.getElementById('btn-sd-redownload-confirm').textContent = UI.t('sd_redownload_confirm');
      modal.style.display = '';
    }
    function _closeSdRedownloadModal() {
      const modal = document.getElementById('sd-redownload-modal');
      if (modal) { modal.style.display = 'none'; modal._sdItem = null; }
    }
    // Helper: open save modal skipping the already-saved check (user confirmed re-download)
    function _openSdSaveModalDirect(track, playAfterSave = false) {
      if (!track?.isSoundrop) return;
      document.getElementById('sd-save-modal')._sdItem = track;
      document.getElementById('sd-save-title').value  = track.displayName || track.name || '';
      document.getElementById('sd-save-artist').value = track.artist || '';
      document.getElementById('sd-save-album').value  = track.album  || '';
      document.getElementById('sd-save-year').value   = track.year   || '';
      document.getElementById('sd-modal-save-label').textContent = UI.t('ctx_sd_download') || 'Guardar';
      document.getElementById('btn-sd-modal-save').disabled = false;
      const statusEl = document.getElementById('sd-save-status');
      if (statusEl) { statusEl.textContent = ''; statusEl.style.display = 'none'; }
      const modal = document.getElementById('sd-save-modal');
      modal._playAfterSave = playAfterSave;
      modal.style.display = '';
      if (window.innerWidth <= 767 && window.visualViewport) {
        modal.style.top = ''; modal.style.height = '';
        requestAnimationFrame(() => {
          _sdModalAdjustViewport();
          if (!_sdModalVvListener) {
            _sdModalVvListener = () => _sdModalAdjustViewport();
            window.visualViewport.addEventListener('resize', _sdModalVvListener);
          }
        });
      }
    }
    document.getElementById('btn-sd-redownload-close')?.addEventListener('click',   () => _closeSdRedownloadModal());
    document.getElementById('btn-sd-redownload-cancel')?.addEventListener('click',  () => _closeSdRedownloadModal());
    document.getElementById('sd-redownload-backdrop')?.addEventListener('click',    () => _closeSdRedownloadModal());
    document.getElementById('btn-sd-redownload-confirm')?.addEventListener('click', () => {
      const modal = document.getElementById('sd-redownload-modal');
      const track = modal?._sdItem;
      const play  = modal?._playAfterSave;
      _closeSdRedownloadModal();
      if (track) _openSdSaveModalDirect(track, play);
    });

    // ── Soundrop delete (trash file/folder in Drive) ───────────
    // v3.5.518: popup propio de confirmación (ES/EN, reusa #eq-del-modal).
    // Carpetas: cuenta el contenido (2 niveles) y avisa "contiene X items que
    // también se eliminarán"; si está vacía, solo pide confirmación. Limpia la
    // DB local de todos los descendientes conocidos tras el borrado.
    App.onSoundropDelete = async (item) => {
      const isFolder = item.isFolder || item.type === 'folder'
        || item.mimeType === 'application/vnd.google-apps.folder';
      const label = item.displayName || item.name || (isFolder ? 'carpeta' : 'canción');

      // Nunca permitir borrar el root Soundrop
      if (isFolder && (item.name || '').trim().toLowerCase() === 'soundrop') {
        UI.showToast(UI.t('ctx_soundrop_delete_error'), 'error');
        return;
      }

      // Contar contenido de la carpeta (2 niveles) + recolectar ids para limpiar DB
      let itemCount = 0;
      const descendantIds = [];
      if (isFolder) {
        try {
          const { folders, files } = await Drive.listFolderAll(item.id);
          itemCount = folders.length + files.length;
          descendantIds.push(...files.map(f => f.id), ...folders.map(f => f.id));
          const subs = await Promise.all(
            folders.map(f => Drive.listFolderAll(f.id).catch(() => ({ folders: [], files: [] })))
          );
          subs.forEach(s => {
            itemCount += (s.folders?.length || 0) + (s.files?.length || 0);
            descendantIds.push(...(s.files || []).map(f => f.id), ...(s.folders || []).map(f => f.id));
          });
        } catch (_) { /* si falla el conteo, se confirma sin el detalle */ }
      }

      const doDelete = async () => {
        try {
          // 404 / "not found" = el archivo ya no existe en Drive (borrado desde
          // otro device o desde Drive web) → continuar con la limpieza local
          // en vez de mostrar error.
          try {
            await Drive.trashFile(item.id);
          } catch (err) {
            const msg = String(err?.message || err);
            if (!/404|not\s?found/i.test(msg)) throw err;
          }
          // Remove from local DB so it doesn't appear in Library / search
          await DB.deleteMeta(item.id).catch(() => {});
          await DB.removeCachedBlob(item.id).catch(() => {});
          for (const id of descendantIds) {
            DB.deleteMeta(id).catch(() => {});
            DB.removeCachedBlob(id).catch(() => {});
          }
          // Limpieza de pinned y playlists (v3.5.520): sin esto quedaban cards
          // pineadas y filas de playlist apuntando a ids ya borrados (fantasmas).
          try {
            const idSet = new Set([item.id, ...descendantIds]);
            const pinnedIds  = await DB.getState('pinned') || [];
            const keep       = pinnedIds.filter(id => !idSet.has(id));
            if (keep.length !== pinnedIds.length) {
              const pinnedMeta = await DB.getState('pinnedMeta') || {};
              idSet.forEach(id => delete pinnedMeta[id]);
              await DB.addPinTombstones(pinnedIds.filter(id => idSet.has(id))).catch(() => {});
              await DB.setState('pinned', keep);
              await DB.setState('pinnedMeta', pinnedMeta);
              if (typeof Sync !== 'undefined') Sync.push('pinned');
            }
            let plChanged = false;
            const pls = await DB.getPlaylists();
            for (const pl of pls) {
              const filtered = (pl.songIds || []).filter(id => !idSet.has(id));
              if (filtered.length !== (pl.songIds || []).length) {
                await DB.updatePlaylist(pl.id, { songIds: filtered });
                plChanged = true;
              }
            }
            if (plChanged && typeof Sync !== 'undefined') Sync.push('playlists');
            if (UI.getCurrentView() === 'home') _loadHomeData({ debounce: true });
          } catch (_) {}
          if (typeof Sync !== 'undefined') Sync.push('metadata');
          UI.showToast(UI.t('ctx_soundrop_deleted'));
          // Refresh browse to reflect the deletion
          if (_browseFolderId) {
            const cur = _browseFolder || { id: _browseFolderId, name: '' };
            _openFolder(cur, false).catch(() => {});
          }
        } catch (err) {
          console.error('[App] Soundrop delete error:', err);
          UI.showToast(UI.t('ctx_soundrop_delete_error'), 'error');
        }
      };

      // Popup de confirmación (reusa el modal genérico #eq-del-modal)
      const modal = document.getElementById('eq-del-modal');
      if (!modal) {
        if (confirm(`${UI.t('ctx_soundrop_delete_confirm')} "${label}"?`)) doDelete();
        return;
      }
      const q = isFolder
        ? `${UI.t('sd_del_folder_q') || '¿Eliminar la carpeta'} "${label}"?`
        : `${UI.t('ctx_soundrop_delete_confirm')} "${label}"?`;
      const extra = (isFolder && itemCount > 0)
        ? '\n' + (UI.t('sd_del_folder_items') || 'La carpeta contiene {x} items que también se eliminarán.')
            .replace('{x}', itemCount)
        : '';
      document.getElementById('eq-del-title').textContent = UI.t('sd_del_title') || 'Eliminar';
      const msgEl = document.getElementById('eq-del-msg');
      msgEl.style.whiteSpace = 'pre-line'; // el conteo va en su propia línea
      msgEl.textContent = q + extra;
      document.getElementById('btn-eq-del-cancel').textContent  = UI.t('cancel_btn')          || 'Cancelar';
      document.getElementById('btn-eq-del-confirm').textContent = UI.t('ctx_soundrop_delete') || 'Eliminar';
      const close = () => { modal.style.display = 'none'; };
      // onclick (no addEventListener): el modal se reusa — evita acumular listeners
      document.getElementById('btn-eq-del-close').onclick      = close;
      document.getElementById('btn-eq-del-cancel').onclick     = close;
      document.getElementById('eq-del-modal-backdrop').onclick = close;
      document.getElementById('btn-eq-del-confirm').onclick = () => { close(); doDelete(); };
      modal.style.display = '';
    };

    // ── Soundrop rename (v3.5.519) — renombrar carpeta del árbol Soundrop ──
    // El rename en Drive es por ID: los hijos referencian al padre por ID, así
    // que las rutas de los items NO se ven afectadas. Solo se actualiza el
    // nombre en Drive + DB local + superficies visibles (breadcrumb/título).
    App.onSoundropRename = async (item) => {
      if (!item?.id) return;
      // El root Soundrop no se renombra (la detección del árbol depende del nombre)
      if ((item.name || '').trim().toLowerCase() === 'soundrop') {
        UI.showToast(UI.t('sd_ren_error'), 'error');
        return;
      }
      const modal = document.getElementById('sd-ren-modal');
      if (!modal) return;
      const input   = document.getElementById('sd-ren-input');
      const btnSave = document.getElementById('btn-sd-ren-save');
      input.value = item.name || '';
      input.placeholder = UI.t('sd_ren_ph') || 'Nuevo nombre…';
      btnSave.disabled = false;
      modal.style.display = '';
      setTimeout(() => { input.focus(); input.select(); }, 50);

      const close = () => { modal.style.display = 'none'; };
      // onclick (no addEventListener): el modal se reusa — evita acumular listeners
      document.getElementById('btn-sd-ren-close').onclick      = close;
      document.getElementById('btn-sd-ren-cancel').onclick     = close;
      document.getElementById('sd-ren-modal-backdrop').onclick = close;

      const save = async () => {
        const newName = input.value.trim();
        if (!newName || newName === item.name) { close(); return; }
        btnSave.disabled = true;
        try {
          await Drive.updateFileMeta(item.id, { name: newName });
          await DB.setMeta(item.id, { name: newName }).catch(() => {});
          if (typeof Sync !== 'undefined') Sync.push('metadata');
          close();
          UI.showToast(`📁 "${newName}" — ${UI.t('sd_ren_done') || 'nombre actualizado'}`);
          // Actualizar superficies: breadcrumb + carpeta abierta + refresh del browse
          _breadcrumb.forEach(c => { if (c.id === item.id) c.name = newName; });
          if (_browseFolder?.id === item.id) _browseFolder.name = newName;
          if (_browseFolderId === item.id || _browseFolderId === (item.folderId || item.parents?.[0])) {
            const cur = _browseFolder || { id: _browseFolderId, name: '' };
            _openFolder(cur, false).catch(() => {});
          }
          // Pinned del Home (v3.5.520): el pin guarda un SNAPSHOT con name/
          // displayName — sin esto la card pineada mostraba el nombre viejo
          // para siempre (funcionaba por ID, pero con label stale).
          try {
            const pinnedMeta = await DB.getState('pinnedMeta') || {};
            if (pinnedMeta[item.id]) {
              pinnedMeta[item.id].name        = newName;
              pinnedMeta[item.id].displayName = newName;
              await DB.setState('pinnedMeta', pinnedMeta);
              if (typeof Sync !== 'undefined') Sync.push('pinned');
              if (UI.getCurrentView() === 'home') _loadHomeData({ debounce: true });
            }
          } catch (_) {}
        } catch (err) {
          console.error('[App] Soundrop rename error:', err);
          UI.showToast(UI.t('sd_ren_error'), 'error');
          btnSave.disabled = false;
        }
      };
      btnSave.onclick = save;
      input.onkeydown = (ev) => { if (ev.key === 'Enter') save(); };
    };

    // ── Soundrop move (v3.5.517) — explorador de carpetas del árbol Soundrop ──
    // Navegación tipo explorador: doble clic / doble tap ABRE una carpeta;
    // tap simple la SELECCIONA (toggle). "Mover" manda el archivo a la carpeta
    // seleccionada, o a la carpeta ABIERTA si no hay selección. "Crear" crea la
    // carpeta nueva DENTRO de la carpeta abierta, previa confirmación, y mueve.
    App.onSoundropMove = async (item) => {
      if (!item?.id || String(item.id).startsWith('sd_')) return; // solo archivos reales de Drive
      const modal = document.getElementById('sd-move-modal');
      if (!modal) return;
      const $g = (id) => document.getElementById(id);
      const listEl = $g('sd-move-list'), songEl = $g('sd-move-song');
      const pathEl = $g('sd-move-path'), btnUp = $g('btn-sd-move-up');
      const input  = $g('sd-move-new-input'), btnNew = $g('btn-sd-move-create');
      const tt = (k, fb) => UI.t(k) || fb;

      songEl.textContent = item.displayName || item.name || '';
      input.value        = '';
      input.placeholder  = tt('sd_move_new_ph', 'Nueva carpeta…');
      btnNew.disabled    = false;
      modal.style.display = '';

      const close = () => { modal.style.display = 'none'; };
      // onclick (no addEventListener): el modal se reusa — evita acumular listeners
      $g('btn-sd-move-close').onclick      = close;
      $g('sd-move-modal-backdrop').onclick = close;
      $g('btn-sd-move-cancel').onclick     = close;

      // Vistas: explorador ↔ confirmación de crear
      const showBrowse = () => {
        $g('sd-move-browse').style.display         = '';
        $g('sd-move-footer').style.display         = '';
        $g('sd-move-confirm').style.display        = 'none';
        $g('sd-move-confirm-footer').style.display = 'none';
      };
      const showConfirm = (msg) => {
        $g('sd-move-confirm-msg').textContent      = msg;
        $g('sd-move-browse').style.display         = 'none';
        $g('sd-move-footer').style.display         = 'none';
        $g('sd-move-confirm').style.display        = '';
        $g('sd-move-confirm-footer').style.display = '';
      };
      showBrowse();
      listEl.innerHTML = `<div class="sd-move-loading">${tt('sd_move_loading', 'Cargando carpetas…')}</div>`;

      // Carpeta actual del archivo (removeParents + guard "ya está ahí")
      const dbMeta    = await DB.getMeta(item.id).catch(() => null);
      let curFolderId = dbMeta?.folderId || item.folderId || item.parents?.[0] || null;
      if (!curFolderId) {
        const info = await Drive.getFileInfo(item.id).catch(() => null);
        curFolderId = info?.parents?.[0] || null;
      }

      let rootId = null;
      try { rootId = await Drive.findOrCreateFolder('Soundrop', _rootFolderId); }
      catch (_) { close(); UI.showToast(tt('sd_move_error', 'Error al mover'), 'error'); return; }

      // Estado del explorador
      let openId = rootId, openName = 'Soundrop';
      let selectedId = null, selectedName = null;
      const stack = [];                      // ancestros de la carpeta abierta
      let _lastTap = { id: null, ts: 0 };    // detección doble tap/clic

      const folderSvg = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M10 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V8c0-1.1-.9-2-2-2h-8l-2-2z"/></svg>`;

      const doMove = async (targetId, targetName) => {
        if (!targetId) return;
        if (targetId === curFolderId) { UI.showToast(tt('sd_move_same', 'Ya está en esa carpeta'), 'error'); return; }
        close();
        try {
          await Drive.updateFileMeta(item.id, {
            addParents: targetId,
            ...(curFolderId ? { removeParents: curFolderId } : {}),
          });
          await DB.setMeta(item.id, { folderId: targetId }).catch(() => {});
          if (typeof Sync !== 'undefined') Sync.push('metadata');
          UI.showToast(`📁 ${tt('sd_move_done', 'Movida a')} "${targetName}"`);
          // Refrescar browse si estamos viendo la carpeta origen o destino
          if (_browseFolderId === curFolderId || _browseFolderId === targetId) {
            const cur = _browseFolder || { id: _browseFolderId, name: '' };
            _openFolder(cur, false).catch(() => {});
          }
          // v3.5.521: sin limpieza automática de carpetas vacías tras el move —
          // el borrado de carpetas es solo manual.
        } catch (err) {
          console.error('[App] Soundrop move error:', err);
          UI.showToast(tt('sd_move_error', 'Error al mover'), 'error');
        }
      };

      const clearSelection = () => {
        selectedId = null; selectedName = null;
        listEl.querySelectorAll('.sd-move-row.selected').forEach(r => r.classList.remove('selected'));
      };

      const onRowTap = (f, el) => {
        const now = Date.now();
        if (_lastTap.id === f.id && (now - _lastTap.ts) < 400) {
          // Doble clic / doble tap → abrir la carpeta
          _lastTap = { id: null, ts: 0 };
          stack.push({ id: openId, name: openName });
          openId = f.id; openName = f.name;
          render();
          return;
        }
        _lastTap = { id: f.id, ts: now };
        // Tap simple → seleccionar (toggle)
        const wasSelected = el.classList.contains('selected');
        clearSelection();
        if (!wasSelected) { el.classList.add('selected'); selectedId = f.id; selectedName = f.name; }
      };

      const render = async () => {
        clearSelection();
        btnUp.style.display = stack.length ? '' : 'none';
        pathEl.textContent  = [...stack.map(s => s.name), openName].join(' / ');
        listEl.innerHTML    = `<div class="sd-move-loading">${tt('sd_move_loading', 'Cargando carpetas…')}</div>`;
        try {
          const { folders } = await Drive.listFolderAll(openId);
          listEl.innerHTML = '';
          if (!folders.length) {
            listEl.innerHTML = `<div class="sd-move-loading">${tt('sd_move_empty', '(sin subcarpetas)')}</div>`;
            return;
          }
          folders.forEach(f => {
            const el = document.createElement('div');
            el.className = 'sd-move-row';
            el.innerHTML = `${folderSvg}<span>${_escHtml(f.name)}</span>`;
            el.addEventListener('click', () => onRowTap(f, el));
            listEl.appendChild(el);
          });
        } catch (_) {
          listEl.innerHTML = `<div class="sd-move-loading">${tt('sd_move_error', 'Error')}</div>`;
        }
      };

      btnUp.onclick = () => {
        const prev = stack.pop();
        if (prev) { openId = prev.id; openName = prev.name; render(); }
      };

      // Mover → a la seleccionada, o a la carpeta abierta si no hay selección
      $g('btn-sd-move-go').onclick = () => {
        const targetId   = selectedId || openId;
        const targetName = selectedId ? selectedName : openName;
        doMove(targetId, targetName);
      };

      // Crear → confirmación: crea DENTRO de la carpeta ABIERTA y mueve el archivo
      btnNew.onclick = () => {
        const name = input.value.trim();
        if (!name) { input.focus(); return; }
        const msg = tt('sd_move_create_q', '¿Quieres crear la carpeta «{n}» dentro de la carpeta «{f}» y mover tu archivo?')
          .replace('{n}', name).replace('{f}', openName);
        showConfirm(msg);
        $g('btn-sd-move-confirm-cancel').onclick = () => showBrowse();
        $g('btn-sd-move-confirm-ok').onclick = async () => {
          const okBtn = $g('btn-sd-move-confirm-ok');
          okBtn.disabled = true;
          try {
            const newId = await Drive.findOrCreateFolder(name, openId);
            await doMove(newId, name);
          } catch (_) { UI.showToast(tt('sd_move_error', 'Error al mover'), 'error'); }
          okBtn.disabled = false;
          showBrowse();
        };
      };

      render();
    };

    document.getElementById('btn-pexp-sd-download')?.addEventListener('click', (e) => {
      e.stopPropagation();
      _openSdSaveModal();
    });
    document.getElementById('btn-pexp-video')?.addEventListener('click', (e) => {
      e.stopPropagation();
      _ytVideo.toggle();
    });

    _ytVideo.syncBtn();
    document.getElementById('btn-mini-sd-download')?.addEventListener('click', (e) => {
      e.stopPropagation();
      _openSdSaveModal();
    });

    // SD save modal: close / cancel
    document.getElementById('btn-sd-modal-close')?.addEventListener('click',  () => _closeSdSaveModal());
    document.getElementById('btn-sd-modal-cancel')?.addEventListener('click', () => _closeSdSaveModal());
    document.getElementById('sd-save-modal-backdrop')?.addEventListener('click', () => _closeSdSaveModal());

    // SD save modal: confirm → fetch blob, upload to Drive, write DB meta
    document.getElementById('btn-sd-modal-save')?.addEventListener('click', async () => {
      const modal = document.getElementById('sd-save-modal');
      const track = modal._sdItem || Player.getCurrentTrack();
      if (!track?.isSoundrop) return;

      const meta = {
        title:  document.getElementById('sd-save-title').value.trim()  || track.displayName || track.name,
        artist: document.getElementById('sd-save-artist').value.trim() || '',
        album:  document.getElementById('sd-save-album').value.trim()  || '',
        year:   document.getElementById('sd-save-year').value.trim()   || '',
      };

      const saveBtn   = document.getElementById('btn-sd-modal-save');
      const saveLabel = document.getElementById('sd-modal-save-label');
      const statusEl  = document.getElementById('sd-save-status');
      saveBtn.disabled = true;
      saveLabel.textContent = 'Guardando…';
      const _setStatus = (txt) => {
        if (statusEl) { statusEl.style.display = ''; statusEl.textContent = txt; }
      };

      try {
        const driveTrack = await _saveSdTrackToDrive(track, meta, (st) => {
          // Progreso en naranja bajo el hint del modal
          _setStatus(st === 'converting'  ? 'Convirtiendo… (los videos largos pueden tardar minutos)'
                   : st === 'downloading' ? 'Descargando audio…'
                   : 'Guardando en Drive…');
        });
        const playAfterSave = modal._playAfterSave === true;
        _closeSdSaveModal();
        modal._sdItem = null;
        modal._playAfterSave = false;
        saveBtn.disabled = false;
        saveLabel.textContent = 'Guardar';
        if (statusEl) { statusEl.textContent = ''; statusEl.style.display = 'none'; }
        // Flujo «Canción bloqueada»: reproducir de una vez. El item de la cola
        // ya fue reemplazado por el archivo de Drive (patchQueueItem) y el blob
        // quedó cacheado en IDB → arranca al instante, sin más requests.
        if (playAfterSave && driveTrack) {
          const { queue } = Player.getQueue();
          const idx = queue.findIndex(q => q.id === driveTrack.id);
          if (idx >= 0) Player.jumpTo(idx);
        }
      } catch (err) {
        console.error('[App] SD save error:', err);
        saveBtn.disabled = false;
        saveLabel.textContent = 'Guardar';
        if (statusEl) { statusEl.textContent = ''; statusEl.style.display = 'none'; }
        // Show the specific error step so it's easy to diagnose
        const msg = err?.message || UI.t('toast_sd_save_error');
        UI.showToast(msg, 'error', 6000);
      }
    });

    // SD blocked modal: YT deshabilitó el embedding → convertir + guardar + reproducir
    document.getElementById('btn-sd-blocked-close')?.addEventListener('click',  () => { _closeSdBlockedModal(); Player.next?.(); });
    document.getElementById('btn-sd-blocked-cancel')?.addEventListener('click', () => { _closeSdBlockedModal(); Player.next?.(); });
    document.getElementById('btn-sd-blocked-stop')?.addEventListener('click',   () => { _closeSdBlockedModal(); /* no next — detiene el flujo */ });
    document.getElementById('sd-blocked-modal-backdrop')?.addEventListener('click', () => { _closeSdBlockedModal(); Player.next?.(); });
    document.getElementById('btn-sd-blocked-convert')?.addEventListener('click', () => {
      const modal = document.getElementById('sd-blocked-modal');
      const track = modal?._sdItem;
      _closeSdBlockedModal();
      if (!track?.videoId) return;
      // Abrir el modal de guardado normal (título/artista/álbum/año) con la
      // marca de auto-reproducir al terminar — misma UX que "Guardar en Drive".
      _openSdSaveModal(track, /* playAfterSave */ true);
    });

    /**
     * Pipeline reutilizable: convierte un track Soundrop a MP3 (vía Worker, con
     * polling), lo sube a Drive, lo cachea en IDB, escribe metadata, reemplaza
     * las entradas sd_ en recents/history/cola y actualiza la UI.
     * Usado por el modal de guardado manual Y el popup de canción bloqueada.
     * @returns {Promise<Object>} driveTrack — item de Drive resultante
     */
    async function _saveSdTrackToDrive(track, meta, onStatus) {
        // 1. Download blob via Worker proxy (handles CORS for Android WebView)
        const blob = await Soundrop.fetchBlob(track.videoId, onStatus);
        try { onStatus?.('saving'); } catch (_) {}

        // 1b. (v3.5.587) Escribir la metadata del modal DIRECTO en el ID3 del
        // archivo ANTES de subirlo: título/artista/álbum/año + el cover que ya
        // trae el MP3 del conversor (Meta.parse lo extrae y lo devuelve
        // de-letterboxed). El MP3 viaja con su verdad — portable, sobrevive
        // resets de la DB y el soft-scan leerá exactamente estos datos.
        // Fail-open: si el tagging falla, se sube el blob original intacto.
        let uploadBlob = blob;
        if (typeof Meta !== 'undefined' && Meta.writeId3) {
          try {
            let coverBlob = null;
            const _tmpId = `sdtag_${track.videoId}`;
            try {
              const parsed = await Meta.parse(_tmpId, blob, true).catch(() => null);
              coverBlob = parsed?.coverBlob || null;
            } finally {
              Meta.revoke?.(_tmpId); // id temporal — no dejar entrada en el cache
            }
            uploadBlob = await Meta.writeId3(blob, {
              title:  meta.title,
              artist: meta.artist,
              album:  meta.album,
              year:   meta.year,
              coverBlob,
            });
          } catch (e) {
            console.warn('[App] ID3 write failed — subiendo blob original:', e?.message);
            uploadBlob = blob;
          }
        }

        // 2. Upload to Drive "Soundrop" folder
        const { fileId: driveId, folderId: driveFolderId, filename, folderHierarchy } = await Soundrop.saveToDrive(uploadBlob, meta, _rootFolderId);

        // 3. Cache the blob locally so it plays immediately from IndexedDB
        //    without re-downloading from Drive. Same mimeType logic as saveToDrive.
        //    Se cachea el blob TAGUEADO — idéntico byte a byte al archivo en Drive.
        const _blobMime = (uploadBlob.type && uploadBlob.type !== 'application/octet-stream')
          ? uploadBlob.type.split(';')[0].trim()
          : 'audio/mpeg';
        DB.setCachedBlob(driveId, uploadBlob, _blobMime).catch(err =>
          console.warn('[App] SD local cache write failed (non-fatal):', err)
        );
        // El mismo blob quedó cacheado bajo sd_<videoId> por el fallback de
        // reproducción — eliminar el duplicado huérfano (liberaba espacio solo
        // por evicción LRU eventual).
        DB.removeCachedBlob?.(`sd_${track.videoId}`).catch?.(() => {});

        // 4. Write Drive metadata to DB.
        // manualAt is always stamped (user manually entered all fields).
        // It acts as the LWW guard that prevents auto-enrichment (ID3/AudD/MB)
        // from overwriting the clean YouTube thumbnail and user-entered text.
        // folderId is included so other devices can build the correct album/folder
        // hierarchy without needing to rescan.
        await DB.setMeta(driveId, {
          name:         filename,
          displayName:  meta.title,
          artist:       meta.artist || undefined,
          album:        meta.album  || undefined,
          year:         meta.year   || undefined,
          folderId:     driveFolderId,
          thumbnailUrl: track.thumbnailUrl || undefined,
          manualAt:     Date.now(),
          soundropSaved: true,  // marks this as a Soundrop-saved file eligible for auto-reorganize
          videoId:      track.videoId || undefined, // reverse-lookup: detect duplicates in SD search results
        });
        // Keep the module-level set fresh so re-download check works immediately
        if (track.videoId) _sdSavedVideoIds.add(track.videoId);

        // Write folder hierarchy to DB so _isInSoundropFolder can walk it locally
        // without Drive API calls on future edits.
        if (Array.isArray(folderHierarchy)) {
          folderHierarchy.forEach(f => {
            DB.setMeta(f.id, { id: f.id, name: f.name, folderId: f.parentId || undefined }).catch(() => {});
          });
        }

        // Push full metadata sync (debounced 2 s)
        Sync.push('metadata');
        // Push hot delta immediately so other devices see this track in ~3 s
        Sync.pushHot([{ id: driveId }]).catch(() => {});

        // 5. Replace the Soundrop entry (sd_ id) with the Drive entry in both
        //    recents AND history, so the SD chip disappears and the card shows
        //    the correct metadata everywhere.
        const _savedDriveItem = {
          id:           driveId,
          name:         filename,
          displayName:  meta.title,
          type:         'song',
          mimeType:     'audio/mpeg',
          thumbnailUrl: track.thumbnailUrl || null,
          artist:       meta.artist,
          album:        meta.album,
          year:         meta.year,
          folderId:     driveFolderId || null,
          isSoundrop:   false,
          videoId:      null,
        };

        // Recents store
        await DB.removeRecent?.(track.id).catch(() => {});
        await DB.addRecent(_savedDriveItem).catch(() => {});
        Sync.push('recents');

        // History store — tombstone sd_ entry and add the Drive entry
        await DB.removeFromHistory(track.id).catch(() => {});
        await DB.addToHistory(_savedDriveItem).catch(() => {});
        Sync.push('history');

        // Update the player queue so the saved track reflects the Drive file.
        const driveTrack = {
          id:          driveId,
          name:        filename,
          displayName: meta.title,
          artist:      meta.artist,
          album:       meta.album,
          year:        meta.year,
          folderId:    driveFolderId,
          thumbnailUrl: track.thumbnailUrl || null,
          mimeType:    'audio/mpeg',
          isSoundrop:  false,
          videoId:     null,
        };
        // Register in in-memory item map so resolvers find it without a DB round-trip
        _cacheItem(driveTrack);
        Player.patchQueueItem(track.id, driveTrack);

        // Only update player UI if the saved track is the one currently loaded
        const nowPlaying = Player.getCurrentTrack();
        if (nowPlaying?.id === track.id || nowPlaying?.id === driveId) {
          document.getElementById('btn-pexp-sd-download').style.display = 'none';
          document.getElementById('btn-mini-sd-download').style.display = 'none';
          const playing = Player.isPlaying();
          UI.updateMiniPlayer(driveTrack, playing);
          UI.updateExpandedPlayer(driveTrack, playing);
          document.title = `${meta.title} — Savart`;
        }

        // Re-render home so the card gets fresh data + correct click closure
        _loadHomeData().catch(() => {});

        UI.showToast(UI.t('toast_sd_saved'));
        return driveTrack;
    }

    // Expanded player: Cola button → open queue panel
    document.getElementById('btn-pexp-queue')?.addEventListener('click', () => {
      const { queue, index } = Player.getQueue();
      UI.renderQueuePanel(queue, index);
      UI.showQueuePanel(true);
      _prefetchQueueCovers(queue).catch(() => {});
    });

    // Queue panel: back button → return to now playing
    document.getElementById('btn-queue-back')?.addEventListener('click', () => {
      UI.showQueuePanel(false);
    });

    // Desktop micro player: click left side (thumb/info) → close queue
    document.querySelector('#desk-micro-player .dmp-left')?.addEventListener('click', () => {
      UI.showQueuePanel(false);
    });
    // Desktop micro player: playback buttons
    document.getElementById('dmp-btn-prev')?.addEventListener('click', (e) => {
      e.stopPropagation(); Player.prev();
    });
    document.getElementById('dmp-btn-play')?.addEventListener('click', (e) => {
      e.stopPropagation(); Player.togglePlayPause();
    });
    document.getElementById('dmp-btn-next')?.addEventListener('click', (e) => {
      e.stopPropagation(); Player.next();
    });

    // Lyrics panel: open/close
    document.getElementById('btn-pexp-lyrics')?.addEventListener('click', _openLyricsView);
    document.getElementById('btn-lyrics-back')?.addEventListener('click', _closeLyricsView);
    // Lyrics desktop overlay: close + font size
    document.getElementById('btn-lyrics-overlay-back')?.addEventListener('click', _closeLyricsView);
    document.getElementById('btn-lyrics-overlay-minus')?.addEventListener('click', () => _setLyricsFontSize(-1));
    document.getElementById('btn-lyrics-overlay-plus')?.addEventListener('click',  () => _setLyricsFontSize(+1));
    // Lyrics mobile font size
    document.getElementById('btn-lyrics-font-minus')?.addEventListener('click', () => _setLyricsFontSize(-1));
    document.getElementById('btn-lyrics-font-plus')?.addEventListener('click',  () => _setLyricsFontSize(+1));

    // Mini-player desktop: Cola button → open queue panel
    document.getElementById('btn-mini-queue')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const { queue, index } = Player.getQueue();
      UI.renderQueuePanel(queue, index);
      UI.showQueuePanel(true);
      _prefetchQueueCovers(queue).catch(() => {});
      // On mobile, also open expanded player if not already visible
      if (!UI.isExpandedPlayerVisible()) UI.setExpandedPlayerVisible(true);
    });

    // Mini-player desktop progress seek
    // v3.5.664: same radio-DVR-aware mapping as the expanded player's bar —
    // scrub within the retained buffer instead of calling seekTo(Infinity)
    // (silently ignored today thanks to seekTo()'s isFinite() guard, but
    // this actually lets it seek now).
    document.getElementById('mini-progress-track')?.addEventListener('click', (e) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const pct  = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
      const curTrack = Player.getCurrentTrack();
      if (curTrack?.isRadio) {
        const dvr = Player.getRadioDvrState();
        if (dvr.available) Player.radioSeekTo(dvr.rangeStart + pct * (dvr.rangeEnd - dvr.rangeStart));
        return;
      }
      Player.seekTo(pct * Player.getDuration());
    });

    // Mini-player desktop: star
    document.getElementById('btn-mini-star')?.addEventListener('click', (e) => {
      e.stopPropagation();
      const track = Player.getCurrentTrack();
      if (track) onToggleStar(track);
    });

    // Settings: root folder picker — opens the Drive folder browser starting at Drive root
    document.getElementById('settings-root-folder-row')?.addEventListener('click', () => {
      _dsOpenFolderBrowser(({ id, name }) => {
        _rootFolderId   = id;
        _rootFolderName = name;
        // Persist locally (instant) and to shared DB (synced to other devices)
        try { localStorage.setItem('savart_root_folder_id',   id);   } catch (_) {}
        try { localStorage.setItem('savart_root_folder_name', name); } catch (_) {}
        const savedAt = Date.now();
        DB.getState('settings').then(s => {
          return DB.setState('settings', { ...(s || {}), rootFolderId: id, rootFolderName: name, savedAt });
        }).then(() => Sync.push('settings')).catch(() => {});
        const lbl = document.getElementById('root-folder-name');
        if (lbl) lbl.textContent = name;
        // Navigate browse to the new root
        _breadcrumb = [];
        _openFolder({ id, name }, false).catch(() => {});
        UI.showToast(`Carpeta raíz: ${name}`);
      }, { id: 'root', name: 'Drive' });
    });

    // Settings: full library refresh (scan all Drive, purge orphans)
    document.getElementById('btn-library-refresh')?.addEventListener('click', _fullLibraryRefresh);

    // Settings: scan a specific folder chosen by the user
    document.getElementById('btn-settings-folder-scan')?.addEventListener('click', () => {
      _dsOpenFolderBrowser(({ id, name, fullPath }) => {
        _scanSpecificFolder(id, fullPath || name);
      });
    });

    // Settings: open deep scan tool
    document.getElementById('btn-open-deep-scan')?.addEventListener('click', _openDeepScan);

    // Deep Scan: back button
    document.getElementById('btn-ds-back')?.addEventListener('click', () => onNavClick('settings'));

    // Deep Scan: playback controls
    document.getElementById('btn-ds-start')?.addEventListener('click', _startDeepScan);
    document.getElementById('btn-ds-restart')?.addEventListener('click', _restartDeepScan);
    // Pause button toggles: Pausar ↔ Continuar depending on current _dsPaused state
    document.getElementById('btn-ds-pause')?.addEventListener('click', () => {
      if (_dsPaused) _startDeepScan(); else _pauseDeepScan();
    });
    document.getElementById('btn-ds-stop')?.addEventListener('click',  _stopDeepScan);
    document.getElementById('btn-ds-reset')?.addEventListener('click', _dsResetToOriginals);

    // Deep Scan: open in new tab
    document.getElementById('btn-ds-new-tab')?.addEventListener('click', () => {
      const url = location.href.split('#')[0] + '#deep-scan';
      window.open(url, '_blank');
    });

    // Deep Scan: folder picker
    document.getElementById('btn-ds-change-folder')?.addEventListener('click', () => _dsOpenFolderBrowser());
    document.getElementById('btn-ds-modal-close')?.addEventListener('click',   () => _dsCloseModal('ds-folder-modal'));
    document.getElementById('ds-folder-modal-backdrop')?.addEventListener('click', () => _dsCloseModal('ds-folder-modal'));
    document.getElementById('btn-ds-modal-select')?.addEventListener('click',  _dsConfirmFolderSelect);

    // Deep Scan: artist photo URL modal
    const _closeArtistUrlModal = () => {
      _dsCloseModal('ds-artist-url-modal');
      _dsArtistUrlKey  = null;
      _dsArtistUrlName = null;
    };
    document.getElementById('ds-artist-url-backdrop')?.addEventListener('click', _closeArtistUrlModal);
    document.getElementById('btn-ds-artist-url-cancel')?.addEventListener('click', _closeArtistUrlModal);
    document.getElementById('btn-ds-artist-url-save')?.addEventListener('click', _dsSaveArtistUrl);
    document.getElementById('ds-artist-url-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') _dsSaveArtistUrl();
      if (e.key === 'Escape') _closeArtistUrlModal();
    });

    // Collection edit modal
    document.getElementById('collection-edit-backdrop')?.addEventListener('click', _closeCollectionEditModal);
    document.getElementById('btn-collection-edit-cancel')?.addEventListener('click', _closeCollectionEditModal);
    document.getElementById('btn-collection-edit-save')?.addEventListener('click', async () => {
      const modal    = document.getElementById('collection-edit-modal');
      const folderId = modal?.dataset?.folderId;
      if (!folderId) return;
      const name     = document.getElementById('collection-edit-name')?.value.trim() || '';
      const coverUrl = document.getElementById('collection-edit-cover')?.value.trim() || '';
      await DB.saveCollection(folderId, { name: name || undefined, coverUrl: coverUrl || undefined });
      if (typeof Sync !== 'undefined') Sync.push('collections');
      _closeCollectionEditModal();
      // Re-render the header inside the detail view with updated data
      if (_libInDetail && _currentLibTab === 'collections') {
        const savedCol = await DB.getCollection(folderId);
        const header   = document.getElementById('lib-collection-hdr');
        if (header && savedCol) {
          // Update name label
          const nameEl = header.querySelector('.lib-col-detail-name');
          if (nameEl && savedCol.name) nameEl.textContent = savedCol.name;
          // Update cover
          const coverEl = header.querySelector('.lib-col-detail-art');
          if (coverEl && savedCol.coverUrl) {
            coverEl.innerHTML = `<img src="${savedCol.coverUrl}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:var(--radius-md)">`;
          }
          // Show blue dot in back-row legend only
          // (dots are intentionally absent from the collection entity header)
          const container    = document.getElementById('lib-detail-content');
          const legendManual = container?.querySelector('.col-detail-legend-manual');
          if (legendManual) legendManual.style.display = '';
        }
      }
    });
    document.getElementById('btn-collection-apply-all')?.addEventListener('click', async () => {
      const modal    = document.getElementById('collection-edit-modal');
      const folderId = modal?.dataset?.folderId;
      const coverUrl = document.getElementById('collection-edit-cover')?.value.trim();
      if (!folderId || !coverUrl) return;

      const btn  = document.getElementById('btn-collection-apply-all');
      const orig = btn?.textContent;
      if (btn) { btn.disabled = true; btn.textContent = '…'; }

      try {
        const all  = await DB.getAllMeta();
        let songs  = all.filter(m => m.folderId === folderId);

        // Folder not yet scanned — no meta records have folderId set.
        // Fetch the file list directly from Drive and seed minimal meta entries
        // so the cover can be stamped on each file.
        if (songs.length === 0 && typeof Drive !== 'undefined' && Auth.getValidToken()) {
          try {
            const driveResult = await Drive.listFolderAll(folderId);
            const audioFiles  = (driveResult?.files || []).filter(f =>
              f.mimeType?.startsWith('audio/') ||
              /\.(mp3|m4a|flac|ogg|wav|aac|opus)$/i.test(f.name || '')
            );
            for (const f of audioFiles) {
              await DB.setMeta(f.id, {
                id:       f.id,
                folderId: folderId,
                name:     f.name     || f.id,
                mimeType: f.mimeType || null,
              });
            }
            if (audioFiles.length > 0) {
              const refreshed = await DB.getAllMeta();
              songs = refreshed.filter(m => m.folderId === folderId);
            }
          } catch (driveErr) {
            console.warn('[App] Apply-all: Drive fallback failed', driveErr);
          }
        }

        const now = Date.now();
        for (const m of songs) {
          // Stamp manualAt so _resolveCoverUrl returns this URL over blob/ID3 cache.
          await DB.setMeta(m.id, { thumbnailUrl: coverUrl, manualAt: now });
          // Evict the in-memory Meta cache so the next resolve reads from DB.
          if (typeof Meta !== 'undefined') Meta.revoke(m.id);
          // Update the cover in the collection detail song list row immediately.
          _updateRowThumbnail(m.id, coverUrl, false, true); // force (fix M8)
        }

        // Rebuild mosaic in the collection header with the new uniform cover.
        const header = document.getElementById('lib-collection-hdr');
        const artEl  = header?.querySelector('.lib-col-detail-art');
        if (artEl) {
          artEl.innerHTML = `<img src="${_escHtml(coverUrl)}" alt="" style="width:100%;height:100%;object-fit:cover;border-radius:var(--radius-sm)">`;
        }

        console.log(`[App] Applied cover to ${songs.length} songs in collection ${folderId}`);
        if (typeof Sync !== 'undefined') Sync.push('metadata');
        if (btn) { btn.textContent = `✓ ${songs.length}`; }
        setTimeout(() => { if (btn) { btn.disabled = false; btn.textContent = orig; } }, 2000);
      } catch (err) {
        console.error('[App] Apply all cover error:', err);
        if (btn) { btn.disabled = false; btn.textContent = orig; }
      }
    });

    // Deep Scan: send-to-scan warning dialog
    const _closeSendScanDialog = () => {
      _dsCloseModal('ds-send-scan-dialog');
      _dsSendTarget = null;
    };
    document.getElementById('ds-send-scan-backdrop')?.addEventListener('click', _closeSendScanDialog);
    document.getElementById('btn-ds-send-scan-cancel')?.addEventListener('click', _closeSendScanDialog);
    document.getElementById('btn-ds-send-scan-confirm')?.addEventListener('click', () => {
      const target = _dsSendTarget;
      _closeSendScanDialog();
      if (target) _dsSendFolderToScan(target);
    });

    // Deep Scan: rescan dialog
    document.getElementById('ds-rescan-backdrop')?.addEventListener('click', () => _dsCloseModal('ds-rescan-dialog'));
    document.getElementById('btn-ds-rescan-cancel')?.addEventListener('click', () => _dsCloseModal('ds-rescan-dialog'));
    document.getElementById('btn-ds-rescan-confirm')?.addEventListener('click', () => {
      const checked = document.querySelector('input[name="ds-rescan-mode"]:checked');
      if (_dsSession) _dsSession.rescanMode = checked?.value || 'skip';
      _dsCloseModal('ds-rescan-dialog');
    });

    // Deep Scan: tab switching
    document.querySelectorAll('.ds-tab').forEach(btn => {
      btn.addEventListener('click', () => _dsSwitchTab(btn.dataset.dsTab));
    });

    // Deep Scan: list toggle (Sin datos / Completas)
    const _dsSetListMode = (mode) => {
      _dsListMode = mode;
      document.getElementById('btn-ds-show-all')?.classList.toggle('active',     mode === 'all');
      document.getElementById('btn-ds-show-attn')?.classList.toggle('active',    mode === 'attn');
      document.getElementById('btn-ds-show-done')?.classList.toggle('active',    mode === 'done');
      document.getElementById('btn-ds-show-skipped')?.classList.toggle('active', mode === 'skipped');
      if (mode === 'all')     _dsRenderAllList();
      if (mode === 'attn')    _dsRenderAttentionList();
      if (mode === 'done')    _dsRenderCompletedList();
      if (mode === 'skipped') _dsRenderSkippedList();
    };
    document.getElementById('btn-ds-show-all')?.addEventListener('click',     () => { if (_dsListMode !== 'all')     _dsSetListMode('all');     });
    document.getElementById('btn-ds-show-attn')?.addEventListener('click',    () => { if (_dsListMode !== 'attn')    _dsSetListMode('attn');    });
    document.getElementById('btn-ds-show-done')?.addEventListener('click',    () => { if (_dsListMode !== 'done')    _dsSetListMode('done');    });
    document.getElementById('btn-ds-show-skipped')?.addEventListener('click', () => { if (_dsListMode !== 'skipped') _dsSetListMode('skipped'); });
    // "Mostrar" button under Completas counter (legacy, kept for safety)
    document.getElementById('btn-ds-show-complete')?.addEventListener('click', () => {
      if (_dsListMode !== 'done') _dsSetListMode('done');
    });

    // Deep Scan: artistas "Solo sin foto" toggle
    // Listener is on the label wrapper (not the toggle div) so the label's
    // default activation doesn't cause a second synthetic click on the div.
    document.querySelector('.ds-artists-toggle-wrap')?.addEventListener('click', async (e) => {
      e.preventDefault(); // stop label from re-dispatching click
      _dsOnlyNoPhoto = !_dsOnlyNoPhoto;
      document.getElementById('ds-toggle-no-photo')?.classList.toggle('on', _dsOnlyNoPhoto);
      // Re-render with same artist/photo data
      const all = await DB.getAllMetaLight().catch(() => []);
      const artistMap = new Map();
      for (const m of all) {
        if (!m.artist) continue;
        const name = m.artist.split(';')[0].trim();
        if (!name) continue;
        const key = name.toLowerCase();
        if (!artistMap.has(key)) artistMap.set(key, name);
      }
      const autoPhotos   = (await DB.getState('artistImages').catch(() => null))    || {};
      const manualPhotos = (await DB.getState('ds_artistPhotos').catch(() => null)) || {};
      const photoMap = {};
      for (const [key] of artistMap) {
        const manual = manualPhotos[key];
        const auto   = autoPhotos[key];
        if (manual)    photoMap[key] = manual;
        else if (auto) photoMap[key] = auto;
      }
      _dsRenderArtists([...artistMap.entries()].sort((a, b) => a[0].localeCompare(b[0])), photoMap);
    });

    // (Deep scan auto-open is handled in _onTokenReady after auth completes)

    // ── YouTube Settings ──────────────────────────────────────────────
    _initYTSettings();

    // Settings logout
    document.getElementById('btn-logout')?.addEventListener('click', onLogout);

    // Settings language toggle (both lang-btn and data-lang)
    document.querySelectorAll('.lang-btn, [data-lang]').forEach(el => {
      el.addEventListener('click', () => onLanguageChange(el.dataset.lang));
    });

    // Settings clear cache
    document.getElementById('btn-clear-cache')?.addEventListener('click', onClearCache);

    // DB Stats popup
    const _dbOverlay  = document.getElementById('overlay-db-stats');
    const _dbBody     = document.getElementById('db-stats-body');
    const _closeDbStats = () => { if (_dbOverlay) _dbOverlay.style.display = 'none'; };

    document.getElementById('btn-view-db-stats')?.addEventListener('click', async () => {
      if (!_dbOverlay || !_dbBody) return;
      _dbBody.innerHTML = `<div class="db-stats-loading">${UI.t('searching')}</div>`;
      _dbOverlay.style.display = 'flex';
      try {
        const { files, totalBytes } = await Sync.getDbStats();
        if (!files.length) {
          _dbBody.innerHTML = `<div class="db-stats-loading">${UI.t('no_results')}</div>`;
          return;
        }
        const fmt = b => b < 1024 ? `${b} B`
          : b < 1048576 ? `${(b/1024).toFixed(1)} KB`
          : `${(b/1048576).toFixed(2)} MB`;
        const rows = files.map(f =>
          `<div class="db-stats-row">
            <span class="db-stats-name">${f.name.replace('savart_','').replace('.json','')}</span>
            <span class="db-stats-size">${fmt(f.size)}</span>
          </div>`
        ).join('');
        _dbBody.innerHTML = rows +
          `<div class="db-stats-total">
            <span>${UI.t('db_total')}</span>
            <span>${fmt(totalBytes)}</span>
          </div>`;
      } catch (err) {
        _dbBody.innerHTML = `<div class="db-stats-error">${err.message || 'Error'}</div>`;
      }
    });

    document.getElementById('btn-db-stats-close')?.addEventListener('click', _closeDbStats);
    document.querySelector('#overlay-db-stats .db-stats-backdrop')?.addEventListener('click', _closeDbStats);

    // ── About popup ───────────────────────────────────────────
    // ── Offline toggle button ─────────────────────────────────
    document.getElementById('btn-offline-toggle')?.addEventListener('click', () => {
      _setOfflineMode(!_isOffline, true);
      UI.showToast(_isOffline ? UI.t('toast_offline_on') : UI.t('toast_offline_off'));
    });

    // ── Network online/offline events ─────────────────────────
    window.addEventListener('offline', () => {
      if (!_offlineManual) _setOfflineMode(true, false);
    });
    window.addEventListener('online', () => {
      if (!_offlineManual) {
        _setOfflineMode(false, false);
        // Try to silently renew token if it expired while we were offline
        if (!Auth.isAuthenticated()) Auth.autoAttemptRenewal();
      }
    });

    // ── Resume al volver a primer plano ─────────────────────────────────────
    // FIX (frescura del Home): en background el polling baja a 1/30 s y en
    // Android los timers pueden congelarse por completo — al volver a la app
    // no había NINGÚN disparo inmediato y los cambios de otros devices (ej.
    // una canción recién reproducida) tardaban "minutos" en aparecer. Ahora:
    // poll inmediato + refresco del Home si es la vista activa.
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) { try { Sync.flushQueue?.(); } catch (_) {} } // v3.5.714: subir la cola al salir
      if (document.hidden || _isOffline) return;
      if (typeof Sync !== 'undefined' && Auth.isAuthenticated()) {
        Sync.pollNow?.()?.catch?.(() => {});
      }
      if (UI.getCurrentView() === 'home') _loadHomeData({ debounce: true });
    });

    // ── Cover recortado (de-letterbox, v3.5.511) ─────────────────────────────
    // meta.js detectó y recortó franjas negras horneadas en un coverBlob
    // persistido (MP3s convertidos de Soundrop) — repintar todas las
    // superficies visibles con la versión limpia.
    document.addEventListener('savart:cover-recropped', (e) => {
      const { fileId, url } = e.detail || {};
      if (!fileId || !url) return;
      // Respetar el canon: si el resolutor dicta URL manual/externa para este
      // item, NO pintar el ID3 recortado encima (regla: manual nunca se pisa).
      DB.getMeta(fileId).then(m => {
        const r = _resolveCoverPriority(fileId, m);
        if (!r?.isId3) return;
        _updateHomeCardThumbnail(fileId, url, true);
        _updateTopListThumb(fileId, url, true);
        _updatePinnedItemCover(fileId, url, true);
        _updateRowThumbnail(fileId, url, true);
        _updateSongRowThumb(fileId, url, true);
        Player.patchQueueItem?.(fileId, { thumbnailUrl: url });
        const _ct = Player.getCurrentTrack?.();
        if (_ct?.id === fileId) {
          document.querySelectorAll('.pexp-art img, #mini-player .mini-thumb img, #dmp-thumb-img')
            .forEach(im => { im.src = url; im.style.display = ''; });
        }
      }).catch(() => {});
    });

    // Restore manual offline preference from previous session
    try {
      if (localStorage.getItem('savart_offline_manual') === '1') {
        _setOfflineMode(true, true);
      }
    } catch (_) {}

    const _aboutOverlay  = document.getElementById('overlay-about');
    const _closeAbout    = () => { if (_aboutOverlay) _aboutOverlay.style.display = 'none'; };

    document.getElementById('btn-home-info')?.addEventListener('click', () => {
      if (!_aboutOverlay) return;
      // SW version via message channel — shown as "V x.x.xxx"
      const swVerEl = document.getElementById('about-sw-version');
      if (swVerEl) {
        // Show version immediately from the global — always reliable on both
        // web and Android/Capacitor (set inline in index.html, bumped in sync
        // with sw.js so the value is always correct).
        swVerEl.textContent = window.SAVART_VERSION ? `V ${window.SAVART_VERSION}` : '—';
        // Optionally confirm via active SW message (pure bonus — won't change
        // anything on Android/Capacitor where SW never registers).
        if ('serviceWorker' in navigator) {
          navigator.serviceWorker.ready.then(reg => {
            const sw = reg.active;
            if (!sw) return;
            const mc = new MessageChannel();
            mc.port1.onmessage = e => {
              if (e.data?.version) swVerEl.textContent = `V ${e.data.version}`;
            };
            sw.postMessage({ type: 'GET_VERSION' }, [mc.port2]);
          }).catch(() => {});
        }
      }
      // Current year
      const yearEl = document.getElementById('about-year');
      if (yearEl) yearEl.textContent = new Date().getFullYear();
      _aboutOverlay.style.display = 'flex';
    });

    document.getElementById('btn-about-close')?.addEventListener('click', _closeAbout);
    document.querySelector('#overlay-about .about-backdrop')?.addEventListener('click', _closeAbout);

    // Cache limit selector
    document.getElementById('select-cache-limit')?.addEventListener('change', async (e) => {
      const bytes = parseInt(e.target.value, 10);
      if (!bytes) return;
      await DB.setState('cacheLimit', bytes);
      // Evicción inmediata (fix): al BAJAR el límite, antes el espacio no se
      // liberaba hasta que se cacheara la siguiente canción.
      await DB.evictIfNeeded?.().catch?.(() => {});
      _refreshCacheBar();
      UI.showToast(`${UI.t('settings_cache_limit')}: ${formatBytes(bytes)}`, 'success');
    });

    // Tempo slider
    document.getElementById('tempo-slider')?.addEventListener('input', (e) => {
      const rate = parseFloat(e.target.value) / 100;
      Player.setTempo(rate);
      document.getElementById('tempo-val').textContent = rate.toFixed(2) + '×';
      _saveSettings();
    });

    // Step buttons (±) next to sliders
    document.querySelectorAll('.step-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const targetId = btn.dataset.target;
        const dir      = parseInt(btn.dataset.dir, 10);
        const slider   = document.getElementById(targetId);
        if (!slider) return;
        const step = parseFloat(slider.step) || 1;
        const newVal = Math.min(
          parseFloat(slider.max),
          Math.max(parseFloat(slider.min), parseFloat(slider.value) + dir * step)
        );
        slider.value = newVal;
        slider.dispatchEvent(new Event('input', { bubbles: true }));
      });
    });

    // Sleep timer pills
    document.querySelectorAll('.sleep-pill').forEach(pill => {
      pill.addEventListener('click', () => {
        document.querySelectorAll('.sleep-pill').forEach(p => p.classList.remove('active'));
        pill.classList.add('active');
        _setSleepTimer(pill.dataset.mins);
      });
    });

    // Overlay timer slider — same slider-with-steps pattern as tempo
    const _timerSlider = document.getElementById('overlay-timer-slider');
    const _timerNumEl  = document.getElementById('overlay-timer-num');
    if (_timerSlider) {
      _timerSlider.addEventListener('input', () => {
        const v = parseInt(_timerSlider.value, 10);
        if (_timerNumEl) _timerNumEl.textContent = v === 0 ? 'Off' : v;
        document.querySelectorAll('.timer-chip').forEach(p => {
          const pv = p.dataset.mins === 'off' ? 0 : parseInt(p.dataset.mins, 10);
          p.classList.toggle('active', pv === v);
        });
        _setSleepTimer(v === 0 ? 'off' : v);
      });
    }

    // Sleep timer toggle (settings desktop)
    document.getElementById('sleep-timer-toggle')?.addEventListener('click', (e) => {
      const isNowOn = e.currentTarget.classList.toggle('on');
      if (!isNowOn) {
        // Turn off: cancel timer, clear pill selection
        if (_sleepTimerId) { clearTimeout(_sleepTimerId); _sleepTimerId = null; }
        _setTimerStatus('');
        document.querySelectorAll('.sleep-pill').forEach(p => p.classList.remove('active'));
      } else {
        // Turn on: restore last chosen duration, or wait for user to pick a pill
        if (_lastSleepMins) {
          _setSleepTimer(_lastSleepMins);
          document.querySelectorAll('.sleep-pill').forEach(p => {
            p.classList.toggle('active', p.dataset.mins === String(_lastSleepMins));
          });
        } else {
          // No duration chosen yet — revert toggle, user must pick a pill first
          e.currentTarget.classList.remove('on');
        }
      }
    });

    // Speed pin toggle — save/remove custom speed for current track
    document.getElementById('speed-pin-toggle')?.addEventListener('click', async (e) => {
      const isOn = e.currentTarget.classList.toggle('on');
      _speedPinnedToTrack = isOn;
      const track = Player.getCurrentTrack();
      if (!track?.id) return;
      const rate = parseFloat(document.getElementById('overlay-tempo-slider')?.value ?? 100) / 100;
      if (isOn) {
        // Pin current speed to this track
        if (_globalSpeedBeforePin === null) _globalSpeedBeforePin = rate;
        await DB.setMeta(track.id, { customSpeed: rate, customSpeedAt: Date.now() });
      } else {
        // Unpin — FIX: setMeta filtra los null, así que customSpeed nunca se
        // borraba (la canción volvía a fijarse en el próximo track-change).
        // Borrado real vía bulkWriteMeta (put directo, sin merge).
        const rec = await DB.getMeta(track.id).catch(() => null);
        if (rec) {
          delete rec.customSpeed;
          rec.customSpeedAt = Date.now(); // el unpin también viaja por sync (LWW)
          await DB.bulkWriteMeta([rec]).catch(() => {});
        }
        _globalSpeedBeforePin = null;
      }
      Sync.push('metadata');
    });

    // EQ close button → close EQ overlay (animated)
    const _closeEq = () => _closeWithAnimation('overlay-eq', '#screen-eq');
    document.getElementById('btn-eq-close')?.addEventListener('click', _closeEq);

    // Settings row "Abrir EQ" button → open EQ overlay
    document.getElementById('btn-open-eq')?.addEventListener('click', () => {
      document.getElementById('overlay-eq')?.classList.add('visible');
    });

    // EQ overlay backdrop → close on outside click (animated)
    document.querySelector('#overlay-eq .eq-overlay-backdrop')?.addEventListener('click', _closeEq);

    // EQ toggle on/off — bypasses EQ nodes and disables controls
    // _eqBypassedGains is module-scoped (defined above _buildEQSliders) so it
    // survives across calls to _bindEvents and persists until restored on reload.

    function _applyEQToggleState(isOn) {
      document.getElementById('eq-sliders')?.classList.toggle('eq-off', !isOn);
      document.getElementById('screen-eq')?.classList.toggle('eq-controls-off', !isOn);
    }

    document.getElementById('eq-toggle')?.addEventListener('click', (e) => {
      const isOn = e.currentTarget.classList.toggle('on');
      _applyEQToggleState(isOn);
      if (!isOn) {
        _eqBypassedGains = Player.getEQGains();
        Player.setEQGains(new Array(12).fill(0));
      } else {
        if (_eqBypassedGains) {
          Player.setEQGains(_eqBypassedGains);
          _eqBypassedGains = null;
        }
      }
      _saveSettings();
    });

    // EQ pre-amp slider
    document.getElementById('eq-preamp-slider')?.addEventListener('input', (e) => {
      const db  = parseFloat(e.target.value);
      Player.setPreAmp?.(db);
      const label = document.getElementById('eq-preamp-value');
      if (label) label.textContent = (db >= 0 ? '+' : '') + db.toFixed(1) + ' dB';
      const pct = ((db + 12) / 24 * 100).toFixed(1);
      e.target.style.setProperty('--pb-pct', pct + '%');
    });

    // EQ balance slider
    document.getElementById('eq-balance-slider')?.addEventListener('input', (e) => {
      const val = parseInt(e.target.value);
      Player.setBalance?.(val / 100);
      const label = document.getElementById('eq-balance-value');
      if (label) {
        label.textContent = val === 0
          ? (UI.t('eq_balance_center') || 'Centro')
          : (val < 0 ? 'L ' + Math.abs(val) : 'R ' + val);
      }
      const pct = ((val + 100) / 200 * 100).toFixed(1);
      e.target.style.setProperty('--pb-pct', pct + '%');
    });

    // Normalizer toggle
    document.getElementById('eq-norm-toggle')?.addEventListener('click', (e) => {
      const isOn = e.currentTarget.classList.toggle('on');
      Player.setNormalizerEnabled?.(isOn);
      // Apply/remove gain for the current track immediately
      const current = Player.getCurrentTrack();
      if (current) {
        if (isOn) {
          DB.getMeta(current.id).then(dbMeta => {
            if (typeof dbMeta?.normalGain === 'number') {
              Player.setNormalizerGain(dbMeta.normalGain);
              _updateNormValueDisplay(dbMeta.normalGain);
            } else {
              // Trigger analysis now (blob may already be cached in IndexedDB)
              DB.getCachedBlob(current.id).then(blob => {
                if (blob) _analyzeTrackLoudness(current.id, blob).catch(() => {});
              }).catch(() => {});
            }
          }).catch(() => {});
        } else {
          Player.setNormalizerGain(1.0);
          // Keep EQ label so user can see what was applied; hide the player badge
          const normBadge = document.getElementById('pexp-badge-norm');
          if (normBadge) normBadge.style.display = 'none';
        }
      }
      _saveSettings();
    });

    // Live Gain toggle
    document.getElementById('eq-live-gain-toggle')?.addEventListener('click', (e) => {
      const isOn = e.currentTarget.classList.toggle('on');
      Player.setLiveGainEnabled?.(isOn);
      _saveSettings();
    });

    // EQ reset
    document.getElementById('btn-eq-reset')?.addEventListener('click', () => {
      Player.resetEQ();
      _applyEQPreset('flat'); // _applyEQPreset already calls _saveSettings
      // Also reset pre-amp and balance
      _resetPreAmpBalance();
    });

    // EQ factory preset chips
    document.querySelectorAll('.eq-preset-chip').forEach(chip => {
      chip.addEventListener('click', () => _applyEQPreset(chip.dataset.preset));
    });

    // EQ group bars toggle — all bands move by the same delta when any bar is dragged
    document.getElementById('btn-eq-group')?.addEventListener('click', () => {
      _eqGroupBars = !_eqGroupBars;
      const btn = document.getElementById('btn-eq-group');
      btn?.classList.toggle('active', _eqGroupBars);
      btn?.setAttribute('aria-pressed', String(_eqGroupBars));
    });

    // EQ save custom preset
    document.getElementById('btn-eq-save')?.addEventListener('click', async () => {
      // v3.5.742: modal propio de Savart en vez del prompt() del navegador
      const name = await _askText({ title: UI.t('eq_save_preset_title'), value: _suggestedPresetName(), placeholder: UI.t('prompt_eq_preset_default') });
      if (name !== null) _saveCustomPreset(name.trim() || UI.t('prompt_eq_preset_default'));
    });

    // My Presets drawer toggle
    document.getElementById('eq-presets-toggle')?.addEventListener('click', () => {
      const btn    = document.getElementById('eq-presets-toggle');
      const drawer = document.getElementById('eq-presets-drawer');
      if (!btn || !drawer) return;
      const isOpen = btn.getAttribute('aria-expanded') === 'true';
      btn.setAttribute('aria-expanded', String(!isOpen));
      drawer.classList.toggle('open', !isOpen);
    });

    // Settings: UI zoom picker (4 steps — scales whole interface like browser zoom)
    document.querySelectorAll('.text-size-btn').forEach(btn => {
      btn.addEventListener('click', () => _applyUiZoom(btn.dataset.size));
    });

    // Settings: Clear home — checkboxes enable/disable the clear button
    const _clearHomeBtn = document.getElementById('btn-clear-home');
    const _syncClearBtn = () => {
      const anyChecked = [...document.querySelectorAll('.clear-home-cb')].some(c => c.checked);
      if (_clearHomeBtn) _clearHomeBtn.disabled = !anyChecked;
    };
    // Listen on both 'change' and 'input' for belt-and-suspenders checkbox tracking
    document.querySelectorAll('.clear-home-cb').forEach(cb => {
      cb.addEventListener('change', _syncClearBtn);
      cb.addEventListener('input',  _syncClearBtn);
    });
    // Also delegate from the container so any programmatic change is caught
    document.querySelector('.clear-home-checks')
      ?.addEventListener('change', _syncClearBtn);

    if (_clearHomeBtn) {
      _clearHomeBtn.addEventListener('click', async () => {
        const checked = [...document.querySelectorAll('.clear-home-cb:checked')].map(c => c.dataset.store);
        if (!checked.length) {
          UI.showToast(UI.t('settings_clear_selected') + ': 0', 'error');
          return;
        }
        // Show spinner + "Cleaning…" in the button label while the operation runs
        const _clearSpan  = _clearHomeBtn.querySelector('span');
        const _clearIcon  = document.getElementById('btn-clear-home-icon');
        const _clearHint  = document.getElementById('clear-home-hint');
        const _clearOrigLabel = _clearSpan?.textContent || '';
        // Swap trash icon → spinner SVG
        const _spinnerSvg = '<svg id="btn-clear-home-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><circle cx="12" cy="12" r="9" stroke-dasharray="28 56" stroke-dashoffset="0"/></svg>';
        _clearHomeBtn.disabled = true;
        _clearHomeBtn.classList.add('clearing');
        if (_clearIcon) _clearIcon.outerHTML = _spinnerSvg;
        if (_clearSpan) _clearSpan.textContent = UI.t('settings_clearing');
        if (_clearHint) _clearHint.style.display = '';

        const _restoreBtn = () => {
          _clearHomeBtn.classList.remove('clearing');
          // Restore trash icon
          const _curIcon = document.getElementById('btn-clear-home-icon');
          if (_curIcon) _curIcon.outerHTML = '<svg id="btn-clear-home-icon" width="13" height="13" viewBox="0 0 24 24" fill="currentColor"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg>';
          if (_clearSpan) _clearSpan.textContent = _clearOrigLabel;
          if (_clearHint) _clearHint.style.display = 'none';
        };

        try {
          const ops = {
            recents:    () => DB.clearRecents(),
            playcounts: () => DB.clearPlaycounts(),
            pinned:     () => DB.clearPinned(),
            history:    () => DB.clearHistory(),
            playlists:  () => DB.clearPlaylists(),
            starred:    () => DB.clearStarred(),
          };
          await Promise.all(checked.map(store => ops[store]?.()));

          // Stamp homeCleared so readHome() / _applyRemote('home') can skip a stale
          // home snapshot on next boot (guards ALL sections, not just playcounts).
          const _nowTs = Date.now();
          await DB.setState('homeCleared', _nowTs);

          // Stamp per-section clearedAt timestamps ONLY when that section was actually cleared.
          // Each timestamp is the signal _push* and _pushHome() embed so OTHER devices
          // know to discard their own records for that section.  Using a single homeCleared
          // for all sections was wrong: clearing Recents would also poison the playcounts
          // clearedAt signal, making Device B throw away Most Played data it never cleared.
          if (checked.includes('playcounts')) {
            await DB.setState('playCountsClearedAt', _nowTs);
          }
          if (checked.includes('recents')) {
            await DB.setState('recentsClearedAt', _nowTs);
          }
          if (checked.includes('history')) {
            await DB.setState('historyClearedAt', _nowTs);
          }

          // Push affected sync stores to Drive so other devices see the cleared state.
          // Sync.push() is void (starts a debounced timer) — do NOT call .catch() on it.
          const syncKeys = {
            recents:    'recents',
            pinned:     'pinned',
            history:    'history',
            playlists:  'playlists',
            playcounts: 'playcounts',  // clearPlaycounts modifies metadata IDB store
            starred:    'favorites',   // clearStarred → sync type is 'favorites'
          };
          checked.forEach(store => { if (syncKeys[store]) Sync.push(syncKeys[store]); });

          // Await the home re-render so the user sees the cleared state immediately
          // when they navigate back — not after a second async render cycle.
          await _loadHomeData();

          // Uncheck all, restore button, show success
          document.querySelectorAll('.clear-home-cb').forEach(c => { c.checked = false; });
          _restoreBtn();
          _syncClearBtn();
          UI.showToast(UI.t('toast_cleared'));
        } catch (err) {
          console.error('[App] clearHome error:', err);
          _restoreBtn();
          UI.showToast(UI.t('toast_clear_error'), 'error');
          // Still uncheck and try to refresh home even on error
          document.querySelectorAll('.clear-home-cb').forEach(c => { c.checked = false; });
          _syncClearBtn();
          _loadHomeData().catch(() => {});
        }
      });
    }

    // Settings: reset all normalizer gains
    document.getElementById('btn-reset-norm-gains')?.addEventListener('click', async () => {
      const btn  = document.getElementById('btn-reset-norm-gains');
      const hint = document.getElementById('reset-norm-hint');
      if (!btn) return;

      // Spinner state
      const origHTML = btn.innerHTML;
      btn.disabled   = true;
      btn.innerHTML  = `<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><circle cx="12" cy="12" r="9" stroke-dasharray="28 56" stroke-dashoffset="0"/></svg> <span>${UI.t('settings_resetting_norm')}</span>`;
      if (hint) hint.style.display = '';

      try {
        const count = await DB.clearNormGains();
        // Clear the in-memory normalizing set so running analyses don't re-save stale values
        _normalizingSet.clear();
        // Push metadata to Drive so other devices also lose the stale gains
        Sync.push('metadata');
        btn.innerHTML = origHTML;
        btn.disabled  = false;
        if (hint) hint.style.display = 'none';
        UI.showToast(UI.t('settings_reset_norm_ok')(count), 'success');
      } catch (err) {
        console.error('[App] resetNormGains error:', err);
        btn.innerHTML = origHTML;
        btn.disabled  = false;
        if (hint) hint.style.display = 'none';
        UI.showToast(UI.t('settings_reset_norm_err'), 'error');
      }
    });

    // Browse: back button — never navigates above MSK (CONFIG.ROOT_FOLDER_ID)
    document.getElementById('btn-browse-back')?.addEventListener('click', async () => {
      const currentFolder = _breadcrumb[_breadcrumb.length - 1];
      if (!currentFolder) return;

      // Already at root — nowhere to go up
      if (currentFolder.id === _rootFolderId) return;

      // If we navigated here manually, the previous breadcrumb entry is the real parent
      if (_breadcrumb.length > 1) {
        const parent = _breadcrumb[_breadcrumb.length - 2];
        _breadcrumb = _breadcrumb.slice(0, -1);
        _openFolder(parent, false);
        return;
      }

      // Single entry in breadcrumb (opened directly from Recents/Home/Search):
      // Ask Drive for the actual parent — but clamp to MSK root.
      const btn = document.getElementById('btn-browse-back');
      if (btn) btn.disabled = true;
      try {
        const info     = await Drive.getFileInfo(currentFolder.id);
        const parentId = info.parents?.[0];

        // If parent is MSK, above MSK, or unknown → land at MSK
        if (!parentId || parentId === _rootFolderId || parentId === 'root') {
          _breadcrumb = [{ id: _rootFolderId, name: _rootFolderName }];
          _openFolder({ id: _rootFolderId, name: _rootFolderName }, false);
        } else {
          // Navigate to parent only if it's within the MSK subtree
          // (we can't easily verify ancestry, so we trust Drive hierarchy)
          const parentInfo = await Drive.getFileInfo(parentId);
          _breadcrumb = [{ id: parentInfo.id, name: parentInfo.name }];
          _openFolder(parentInfo, false);
        }
      } catch (err) {
        UI.showToast(UI.t('toast_back_error'), 'error');
      } finally {
        if (btn) btn.disabled = false;
      }
    });

    // Keyboard: Escape — close queue panel first, then expanded player
    // Spacebar — play/pause (unless focus is inside an input/textarea/select/contenteditable)
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (UI.isQueuePanelVisible()) {
          UI.showQueuePanel(false);
        } else if (UI.isExpandedPlayerVisible()) {
          _closeExpandedPlayer();
        }
      }

      if (e.key === ' ') {
        const tag = document.activeElement?.tagName?.toLowerCase();
        const editable = document.activeElement?.isContentEditable;
        if (tag === 'input' || tag === 'textarea' || tag === 'select' || editable) return;
        e.preventDefault();
        Player.togglePlayPause();
      }
    });

    // Library: tab clicks
    document.querySelectorAll('#lib-sidebar .lib-tab').forEach(el => {
      el.addEventListener('click', () => _setLibTab(el.dataset.tab));
    });

    // Library: search input (debounced — re-renders paginated list after 400ms idle)
    document.getElementById('lib-search-input')?.addEventListener('input', (e) => {
      clearTimeout(_libSearchDebounce);
      _libSearchDebounce = setTimeout(() => _onLibSearch(), 400);
      const clearBtn = document.getElementById('btn-lib-search-clear');
      if (clearBtn) clearBtn.style.display = e.target.value ? '' : 'none';
    });

    // Library: search clear button
    document.getElementById('btn-lib-search-clear')?.addEventListener('click', () => {
      const input = document.getElementById('lib-search-input');
      if (input) { input.value = ''; input.focus(); }
      const clearBtn = document.getElementById('btn-lib-search-clear');
      if (clearBtn) clearBtn.style.display = 'none';
      clearTimeout(_libSearchDebounce);
      _onLibSearch();
    });

    // Library: batch rescan visible album search results
    document.getElementById('btn-lib-rescan')?.addEventListener('click', onLibRescan);

    // Library: album sort dropdown
    document.getElementById('btn-lib-album-sort')?.addEventListener('click', _toggleLibAlbumSortDropdown);
    document.getElementById('lib-album-sort-dropdown')?.addEventListener('click', (e) => {
      const btn = e.target.closest('.lib-album-sort-option');
      if (!btn) return;
      const mode = btn.dataset.mode;
      _closeLibAlbumSortDropdown();
      if (mode === _libAlbumSortMode) return;
      _libAlbumSortMode = mode;
      _updateLibAlbumSortUI();
      // Re-sort in-memory without re-fetching DB
      _libAllAlbums.sort(_albumCmp());
      _renderAlbumPage(true);
    });
    document.addEventListener('click', (e) => {
      if (_libAlbumSortOpen && !e.target.closest('#lib-album-sort-wrap')) _closeLibAlbumSortDropdown();
    });

    // Refresh cache bar when settings is opened
    document.querySelectorAll('[data-nav="settings"]').forEach(el => {
      el.addEventListener('click', _refreshCacheBar);
    });

  }

  /* ── Expose ─────────────────────────────────────────────── */
  /**
   * Synchronous check: is the given folderId classified as a collection?
   * Used by ui.js context menu to label songs correctly ("Ir a la colección" vs "Ir al álbum").
   * Accepts a song/folder item or a raw folderId string.
   */
  function isFolderCollection(folderIdOrItem) {
    if (!_collectionFolderIdsCache) return false;
    if (!folderIdOrItem) return false;
    // Accept both a raw ID string and an item object
    const id = typeof folderIdOrItem === 'string'
      ? folderIdOrItem
      : (folderIdOrItem.folderId || folderIdOrItem.parents?.[0] || null);
    return id ? _collectionFolderIdsCache.has(id) : false;
  }

  return {
    boot,
    // Called by UI event handlers
    onHomeCardClick,
    onHistorySongClick,
    onPlaylistHomeCardClick,
    onPlaylistDetailPlay,
    onFolderClick,
    onGoToFolder,
    onGoToAlbum,
    onGoToLibraryAlbum,
    onGoToLibraryCollection,
    isFolderCollection,
    isBrowseSoundropCtx: () => _browseSoundropCtx,
    onGoToArtist,
    onArtistRadio,
    onSendToScan,
    onFolderPlay,
    onBreadcrumbClick,
    onSongClick,
    // Context menu actions
    onToggleStar,
    onTogglePin,
    onFolderQueue,
    onShowPlaylistPicker,
    onAddToPlaylist,
    onCreateAndAddPlaylist,
    onRemoveFromTopPlayed,
    onRemoveFromHistory,
    onRemoveFromHistoryItem,
    // Nav
    onNavClick,
    // Radio Emisoras
    onRadioStationClick,
    getRadioStationForMenu,
    onToggleRadioFavorite,
    onToggleRadioScreenFavorite,
    onHideRadioStation,
    onRestoreRadioStation,
    radioStationHasRecordings,
    onViewRadioRecordings,
    onRadioRecordingClick,
    onRenameRadioRecording,
    onDeleteRadioRecording,
    // Settings
    onLogout,
    onLanguageChange,
    onClearCache,
    // Queue panel
    onQueueItemClick,
    onQueueItemRemove,
    // Internal (exposed for UI / inline scripts)
    liveMetaUpdate: _liveMetaUpdate,
    cacheExternalCover: _cacheExternalCover,
    _cacheItem,
    _resolveItemById,
    _doSearch,
    _renderCachedSearch,
    _loadStarred,
    _loadPlaylists,
    _loadCollections,
    _loadArtists,
    _loadAlbums,
    _setLibTab,
    _libGoBack,
    _libClearLastPlaylistDetail: () => { _libPlLastDetailPl = null; },
    _onNewPlaylist,
    onArtistClick,
    onAlbumClick,
    onCollectionClick,
    onCollectionPlay,
    onCollectionQueue,
    onMoveToAlbums,
    onMoveToCollections,
    _openCollectionEditModal,
    onAlbumRescan,
    stopAlbumRescan,
    onSongEdit,
    onSongResetId3,
    onAlbumEdit,
    onAlbumResetId3,
    getMetaSuggestions,
    onAlbumPlay,
    onAlbumQueue,
    onAlbumGoToFolder,
    onAlbumShowPlaylistPicker,
    onTrackRename,
    onBrowseRescan,

    onPlaylistClick,
    onPlaylistPlay,
    onPlaylistQueue,
    onRenamePlaylist,
    onDeletePlaylist,
    onRemoveFromPlaylist,
    onDuplicatePlaylist,
    onCopyYTPlaylistTo,
    // Library batch rescan
    onLibRescan,
    // Deep Scan
    _openDeepScan,
    _startDeepScan,
    _pauseDeepScan,
    _stopDeepScan,
    _dsOpenFolderBrowser,
    _dsLoadArtists,
    onDsRemoveFromList,
    onDsResetRow,
    _dsResetToOriginals,
  };
})();

/* ── Global image-error guard ─────────────────────────────── */
// Captures ALL <img> load failures in the capture phase (before onerror).
// Hides the element immediately so the browser's broken-image icon never renders.
document.addEventListener('error', (e) => {
  if (e.target && e.target.tagName === 'IMG') {
    e.target.style.display = 'none';
  }
}, true /* capture: fires even for imgs without an onerror attr */);

/* ── Auto-boot when DOM is ready ──────────────────────────── */
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', App.boot);
} else {
  App.boot();
}
