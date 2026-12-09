/* ============================================================
   Savart — DB module
   IndexedDB wrapper: audio blob cache + metadata + app state
   ============================================================
   Stores:
   - blobs      : { id (fileId), blob, mimeType, size, savedAt, lastUsed }
   - metadata   : { id (fileId), name, displayName, artist, album, duration,
                    coverUrl, coverBlob, playCount, starred, folderId }
   - state      : { key, value }  — playback state, last folder, etc.
   - playlists  : { id, name, songIds[], createdAt, updatedAt }
   - recents    : { id (fileId), name, type ('song'|'folder'), folderId, accessedAt }
   - history    : { id (fileId), name, displayName, artist, thumbnailUrl, folderId, playedAt }
   ============================================================ */

const DB = (() => {

  let _db = null;

  /* ── Open / migrate ─────────────────────────────────────── */

  /**
   * Initialize IndexedDB. Must be called before any other DB method.
   * Returns a Promise that resolves when the DB is ready.
   */
  function open() {
    if (_db) return Promise.resolve(_db);

    return new Promise((resolve, reject) => {
      const req = indexedDB.open(CONFIG.DB_NAME, CONFIG.DB_VERSION);

      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        const oldVersion = event.oldVersion;

        // blobs store
        if (!db.objectStoreNames.contains('blobs')) {
          const blobStore = db.createObjectStore('blobs', { keyPath: 'id' });
          blobStore.createIndex('lastUsed', 'lastUsed', { unique: false });
          blobStore.createIndex('savedAt',  'savedAt',  { unique: false });
        }

        // metadata store
        if (!db.objectStoreNames.contains('metadata')) {
          const metaStore = db.createObjectStore('metadata', { keyPath: 'id' });
          metaStore.createIndex('folderId',  'folderId',  { unique: false });
          metaStore.createIndex('starred',   'starred',   { unique: false });
          metaStore.createIndex('playCount', 'playCount', { unique: false });
        } else {
          // Migration: add missing indexes to an existing metadata store.
          // Indexes were only created when the store was first built, so older
          // DB instances that predate these indexes never received them.
          const metaStore = event.target.transaction.objectStore('metadata');
          if (!metaStore.indexNames.contains('folderId')) {
            metaStore.createIndex('folderId',  'folderId',  { unique: false });
          }
          if (!metaStore.indexNames.contains('starred')) {
            metaStore.createIndex('starred',   'starred',   { unique: false });
          }
          if (!metaStore.indexNames.contains('playCount')) {
            metaStore.createIndex('playCount', 'playCount', { unique: false });
          }
        }

        // state store (key-value)
        if (!db.objectStoreNames.contains('state')) {
          db.createObjectStore('state', { keyPath: 'key' });
        }

        // playlists store
        if (!db.objectStoreNames.contains('playlists')) {
          db.createObjectStore('playlists', { keyPath: 'id' });
        }

        // recents store
        if (!db.objectStoreNames.contains('recents')) {
          const recentsStore = db.createObjectStore('recents', { keyPath: 'id' });
          recentsStore.createIndex('accessedAt', 'accessedAt', { unique: false });
        }

        // history store (v2+)
        if (oldVersion < 2 && !db.objectStoreNames.contains('history')) {
          const historyStore = db.createObjectStore('history', { keyPath: 'id' });
          historyStore.createIndex('playedAt', 'playedAt', { unique: false });
        }

        // collections store (v5+) — { id (=folderId), name, coverUrl, updatedAt }
        if (!db.objectStoreNames.contains('collections')) {
          db.createObjectStore('collections', { keyPath: 'id' });
        }

        // folders_cache store (v6+) — offline folder snapshot
        // { id (=folderId), folders: [...], files: [...], cachedAt: timestamp }
        if (oldVersion < 6 && !db.objectStoreNames.contains('folders_cache')) {
          db.createObjectStore('folders_cache', { keyPath: 'id' });
        }

        console.log(`[DB] Upgraded from v${oldVersion} to v${CONFIG.DB_VERSION}`);
      };

      req.onsuccess = (event) => {
        _db = event.target.result;
        _metaInvalidate();
        _db.onerror = (e) => console.error('[DB] Unhandled error:', e.target.error);
        // v3.5.641 (audit M8): otra pestaña/sesión pidió una versión más nueva
        // de la DB (bump de DB_VERSION) — esta conexión bloquea su upgrade.
        // Cerrar aquí deja avanzar al otro lado; esta pestaña queda sin DB
        // hasta que el usuario recargue (mejor que quedarse colgada o corromper
        // datos con dos versiones de schema abiertas a la vez).
        _db.onversionchange = () => {
          console.warn('[DB] Versión nueva detectada en otra pestaña — cerrando conexión.');
          _db.close();
          _db = null;
        };
        console.log('[DB] Opened:', CONFIG.DB_NAME);
        resolve(_db);
      };

      req.onerror = (event) => {
        console.error('[DB] Failed to open:', event.target.error);
        reject(event.target.error);
      };

      // v3.5.641 (audit M8): sin este handler, un bump de DB_VERSION con otra
      // pestaña/sesión abierta dejaba el open() colgado para siempre (ni
      // onsuccess ni onerror disparan mientras esté bloqueado) — boot() nunca
      // resolvía. onblocked SÍ dispara; avisamos y dejamos que el otro lado
      // (onversionchange de esa pestaña vieja) se cierre solo.
      req.onblocked = () => {
        console.warn('[DB] Open bloqueado por otra pestaña con una versión anterior abierta.');
      };
    });
  }

  /* ── Internal helpers ───────────────────────────────────── */

  function _tx(storeName, mode = 'readonly') {
    if (!_db) throw new Error('[DB] Database not open. Call DB.open() first.');
    const tx = _db.transaction(storeName, mode);
    if (storeName === 'metadata' && mode === 'readwrite') _metaChanged(tx);
    return tx.objectStore(storeName);
  }

  /* ── Caché en memoria de la tabla metadata (v3.5.738) ─────────────────────
     La biblioteca puede tener decenas de miles de canciones (71k en la de Erick):
     cada getAll() de 'metadata' costaba ~300 ms en una Mac (1-2 s en un teléfono)
     y 17 pantallas lo hacían en cada entrada (pestaña Álbumes, artista, álbum…).
     Ahora se lee una vez y se guarda en memoria hasta la próxima escritura:
     - toda transacción readwrite sobre 'metadata' invalida la caché al abrirse
       y otra vez al terminar (así una lectura que corría en paralelo no la deja vieja);
     - otras pestañas de la app avisan sus escrituras por BroadcastChannel;
     - cada llamada recibe COPIAS de los registros: si quien llama los modifica
       sin guardarlos, la caché no se contamina. */
  let _metaCache = null, _metaVer = 0, _metaLoad = null, _metaLoadVer = -1;
  const _metaBC = (typeof BroadcastChannel !== 'undefined') ? new BroadcastChannel('savart-meta') : null;
  if (_metaBC) _metaBC.onmessage = () => { _metaVer++; _metaCache = null; };
  function _metaInvalidate() { _metaVer++; _metaCache = null; }
  function _metaChanged(tx) {
    _metaInvalidate();
    const done = () => { _metaInvalidate(); try { _metaBC?.postMessage(1); } catch (_) {} };
    try {
      tx.addEventListener('complete', done);
      tx.addEventListener('abort', done);
    } catch (_) { done(); }
  }
  function _metaTxRW() {
    const tx = _db.transaction('metadata', 'readwrite');
    _metaChanged(tx);
    return tx;
  }

  /* v3.5.757: escritura de UN registro sin tirar la caché. setMeta es la escritura más
     frecuente (escaneo ligero, portadas, cada canción que suena) y antes invalidaba la
     caché completa: la siguiente pantalla volvía a leer las ~70 mil filas. Ahora, al
     confirmarse la transacción, se reemplaza solo ese registro dentro de la caché.
     Si hay una lectura completa en curso se descarta su resultado (como antes). */
  let _metaIdx = null, _metaIdxFor = null;   // id → posición en _metaCache
  function _metaWriteThrough(tx, recs) {
    if (!Array.isArray(recs)) recs = [recs];
    if (_metaLoad) _metaVer++;               // lectura en vuelo: no cachear un resultado quizá viejo
    const cacheAtOpen = _metaCache;
    const done = () => {
      try {
        if (_metaCache && _metaCache === cacheAtOpen) {
          if (_metaIdxFor !== _metaCache) {
            _metaIdx = new Map();
            for (let i = 0; i < _metaCache.length; i++) _metaIdx.set(_metaCache[i].id, i);
            _metaIdxFor = _metaCache;
          }
          for (const rec of recs) {
            if (!rec?.id) continue;
            const i = _metaIdx.get(rec.id);
            if (i === undefined) { _metaIdx.set(rec.id, _metaCache.length); _metaCache.push(rec); }
            else _metaCache[i] = rec;
          }
        } else if (_metaCache) {
          _metaInvalidate();                 // la caché cambió de mano mientras se escribía
        }
      } catch (_) { _metaInvalidate(); }
      try { _metaBC?.postMessage(1); } catch (_) {}
    };
    try {
      tx.addEventListener('complete', done);
      tx.addEventListener('abort', () => _metaInvalidate());
    } catch (_) { _metaInvalidate(); }
  }
  function _loadAllMetaRaw() {
    if (_metaCache) return Promise.resolve(_metaCache);
    if (_metaLoad && _metaLoadVer === _metaVer) return _metaLoad;
    const ver = _metaVer;
    const p = _promisify(_tx('metadata').getAll()).then(all => {
      all = all || [];
      if (ver === _metaVer) _metaCache = all;   // solo si nada se escribió mientras se leía
      return all;
    }).finally(() => { if (_metaLoad === p) _metaLoad = null; });
    _metaLoad = p; _metaLoadVer = ver;
    return p;
  }

  function _promisify(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror  = () => reject(request.error);
    });
  }

  /* ── Blob cache ─────────────────────────────────────────── */

  /**
   * Get a cached blob for a fileId.
   * Also updates lastUsed for LRU tracking.
   * @param {string} fileId
   * @returns {Promise<Blob|null>}
   */
  async function getCachedBlob(fileId) {
    const store = _tx('blobs', 'readwrite');
    const entry = await _promisify(store.get(fileId));
    if (!entry) return null;

    // Touch lastUsed
    entry.lastUsed = Date.now();
    store.put(entry);

    return entry.blob;
  }

  /**
   * Store a blob in the cache.
   * Triggers LRU eviction if cache limit is exceeded.
   * @param {string} fileId
   * @param {Blob} blob
   * @param {string} mimeType
   */
  async function setCachedBlob(fileId, blob, mimeType) {
    const now = Date.now();
    const store = _tx('blobs', 'readwrite');
    await _promisify(store.put({
      id:       fileId,
      blob,
      mimeType: mimeType || blob.type || 'audio/mpeg',
      size:     blob.size,
      savedAt:  now,
      lastUsed: now,
    }));

    // Async eviction — don't await so playback isn't blocked
    _evictIfNeeded().catch(e => console.warn('[DB] Eviction error:', e));
  }

  /**
   * Remove a specific blob from the cache.
   * @param {string} fileId
   */
  async function removeCachedBlob(fileId) {
    const store = _tx('blobs', 'readwrite');
    return _promisify(store.delete(fileId));
  }

  /**
   * Check if a file is cached.
   * @param {string} fileId
   * @returns {Promise<boolean>}
   */
  async function isCached(fileId) {
    const store = _tx('blobs');
    const entry = await _promisify(store.get(fileId));
    return !!entry;
  }

  /**
   * Get total bytes used by the blob cache.
   * @returns {Promise<number>}
   */
  async function getCacheSize() {
    const store = _tx('blobs');
    const entries = await _promisify(store.getAll());
    return entries.reduce((sum, e) => sum + (e.size || 0), 0);
  }

  /**
   * Clear the entire blob cache.
   * @returns {Promise<void>}
   */
  async function clearCache() {
    const store = _tx('blobs', 'readwrite');
    return _promisify(store.clear());
  }

  /**
   * LRU eviction: remove least recently used blobs until we're under the limit.
   */
  async function _evictIfNeeded() {
    const limitKey   = await getState('cacheLimit');
    const limitBytes = limitKey ?? CONFIG.CACHE_LIMIT_DEFAULT;

    const store   = _tx('blobs', 'readwrite');
    const entries = await _promisify(store.getAll());
    const totalBytes = entries.reduce((sum, e) => sum + (e.size || 0), 0);

    if (totalBytes <= limitBytes) return;

    // Sort by lastUsed ascending (oldest first)
    entries.sort((a, b) => a.lastUsed - b.lastUsed);

    let freed = 0;
    const toDelete = [];
    for (const entry of entries) {
      if (totalBytes - freed <= limitBytes) break;
      toDelete.push(entry.id);
      freed += entry.size || 0;
    }

    for (const id of toDelete) {
      await _promisify(store.delete(id));
    }

    if (toDelete.length > 0) {
      console.log(`[DB] Evicted ${toDelete.length} blobs (freed ~${Math.round(freed / 1024 / 1024)} MB)`);
    }
  }

  /* ── Metadata ───────────────────────────────────────────── */

  /**
   * Get metadata for a file.
   * @param {string} fileId
   * @returns {Promise<Object|null>}
   */
  async function getMeta(fileId) {
    const store = _tx('metadata');
    return _promisify(store.get(fileId));
  }

  /**
   * Get all metadata records (used for Artists / Albums aggregation in Library).
   * @returns {Promise<Object[]>}
   */
  async function getAllMeta() {
    const all = await _loadAllMetaRaw();
    return all.map(m => ({ ...m }));
  }

  /**
   * Remove normalGain and normalGainDb from every metadata record.
   * Used to force re-analysis after changing the normalizer algorithm/targets.
   * Writes directly to the store (bypasses setMeta's null-stripping logic).
   * @returns {Promise<number>} number of records cleared
   */
  async function clearNormGains() {
    const ts    = Date.now(); // timestamp so other devices know when gains were cleared
    const store = _tx('metadata', 'readwrite');
    const all   = await _promisify(store.getAll());
    if (!all?.length) return 0;
    let count = 0;
    for (const record of all) {
      if ('normalGain' in record || 'normalGainDb' in record) {
        const { normalGain, normalGainDb, ...rest } = record; // eslint-disable-line no-unused-vars
        rest.normalGainClearedAt = ts; // propagated via sync so other devices also clear
        await _promisify(store.put(rest));
        count++;
      }
    }
    return count;
  }

  /**
   * Like getAllMeta() but strips coverBlob from every record to avoid loading
   * megabytes of image binary data during library listing.
   * Records that had a coverBlob get a lightweight `hasCoverBlob: true` flag
   * so callers can still detect which files have a persisted blob cover.
   * @returns {Promise<Object[]>}
   */
  async function getAllMetaLight() {
    const all = await _loadAllMetaRaw();
    return all.map(m => {
      if (!m.coverBlob) return { ...m };
      // eslint-disable-next-line no-unused-vars
      const { coverBlob, ...rest } = m;
      return { ...rest, hasCoverBlob: true };
    });
  }

  /**
   * Save or update metadata for a file.
   * Merges with existing metadata if present.
   * @param {string} fileId
   * @param {Object} meta
   */
  async function setMeta(fileId, meta) {
    if (!_db) throw new Error('[DB] Database not open. Call DB.open() first.');
    const tx      = _db.transaction('metadata', 'readwrite');
    const store   = tx.objectStore('metadata');
    const existing = await _promisify(store.get(fileId)) || { id: fileId, playCount: 0, starred: false };
    // Strip null/undefined values so we never overwrite valid existing data with empty values.
    // Callers often pass optional fields that may be absent — merging them as-is would clear
    // previously persisted thumbnailUrls, display names, etc.
    const cleanMeta = Object.fromEntries(
      Object.entries(meta).filter(([, v]) => v !== undefined && v !== null)
    );
    // Guard central (fix C6): NUNCA persistir object URLs de sesión como cover.
    // Un 'blob:…' muere al recargar la app — persistirlo pisaba el centinela 'id3'
    // y dejaba canciones sin ruta de recuperación de portada. Toda la clase de
    // bugs se cierra aquí, sin depender de que cada caller lo recuerde.
    for (const k of ['thumbnailUrl', 'coverUrl']) {
      if (typeof cleanMeta[k] === 'string' && cleanMeta[k].startsWith('blob:')) delete cleanMeta[k];
    }
    const rec = { ...existing, ...cleanMeta, id: fileId };
    _metaWriteThrough(tx, rec);
    store.put(rec);
    // Resuelve al CONFIRMARSE la transacción (la caché ya quedó actualizada): quien lea
    // justo después de `await setMeta()` ve el dato nuevo, venga de la caché o de IndexedDB.
    return new Promise((resolve, reject) => {
      tx.addEventListener('complete', () => resolve(fileId));
      tx.addEventListener('error',    () => reject(tx.error));
      tx.addEventListener('abort',    () => reject(tx.error));
    });
  }

  /**
   * Increment play count for a file.
   * @param {string} fileId
   */
  async function incrementPlayCount(fileId) {
    const meta = await getMeta(fileId) || { id: fileId, playCount: 0, starred: false };
    meta.playCount = (meta.playCount || 0) + 1;
    meta.playedAt  = Date.now(); // stamp time of play — used by clearedAt merge to decide if this record survives
    // Re-surface the song if it was previously hidden from top-played.
    // Explícito con flag=false + timestamp (fix I7): `delete` no funcionaba —
    // setMeta mergea con el registro existente y el flag viejo sobrevivía.
    // El timestamp hace LWW contra el hide de otros devices.
    if (meta.hiddenFromTopPlayed) {
      meta.hiddenFromTopPlayed = false;
      meta.hiddenChangedAt     = Date.now();
    }
    return setMeta(fileId, meta);
  }

  /**
   * Toggle starred status for a file.
   * @param {string} fileId
   * @returns {Promise<boolean>} new starred value
   */
  async function toggleStar(fileId) {
    const meta = await getMeta(fileId) || { id: fileId, playCount: 0, starred: false };
    meta.starred = !meta.starred;
    if (meta.starred) meta.starredAt = Date.now(); // LWW: record exact moment of starring
    else              delete meta.starredAt;
    await setMeta(fileId, meta);
    return meta.starred;
  }

  /**
   * Get all starred songs.
   * @returns {Promise<Object[]>}
   */
  async function getStarred() {
    try {
      const store = _tx('metadata');
      const index = store.index('starred');
      const result = await _promisify(index.getAll(IDBKeyRange.only(true)));
      return result || [];
    } catch (_e) {
      // Fallback: full scan (index may be missing in older DB instances)
      console.warn('[DB] starred index unavailable, falling back to full scan');
      const store = _tx('metadata');
      const all = await _promisify(store.getAll());
      return (all || []).filter(m => m && m.starred === true);
    }
  }

  /**
   * Get top played songs.
   * @param {number} limit
   * @returns {Promise<Object[]>}
   */
  async function getTopPlayed(limit = CONFIG.TOP_PLAYED_MAX) {
    // Light (fix I1): corre en CADA render del Home — no retener los coverBlobs
    // de toda la biblioteca solo para ordenar por playCount. Los callers que
    // necesiten el blob de los 12 ganadores lo leen por id (getMeta).
    const entries = await getAllMetaLight();
    return entries
      .filter(e => e.playCount > 0 && !e.hiddenFromTopPlayed)
      .sort((a, b) => b.playCount - a.playCount)
      .slice(0, limit);
  }

  /**
   * Same as getTopPlayed but includes songs hidden from the top-played list.
   * Used by the sync playcounts merge so hidden items are treated as known local
   * records — preventing the remote value from being re-upserted as if it were new.
   */
  async function getAllPlaycounts() {
    // v3.5.757: usa la caché en memoria. Antes leía la tabla completa de IndexedDB en cada
    // sincronización (tras cada canción / carpeta abierta) y, mientras esa lectura corría,
    // cualquier otra consulta a la metadata (abrir una carpeta, pintar portadas) esperaba.
    const entries = await _loadAllMetaRaw();
    return entries.filter(e => e.playCount > 0 || e.hiddenFromTopPlayed).map(e => ({ ...e }));
  }

  /* ── State (key-value) ──────────────────────────────────── */

  /**
   * Get a value from the state store.
   * @param {string} key
   * @returns {Promise<any>}
   */
  async function getState(key) {
    const store = _tx('state');
    const entry = await _promisify(store.get(key));
    return entry ? entry.value : undefined;
  }

  /**
   * Set a value in the state store.
   * @param {string} key
   * @param {any} value
   */
  async function setState(key, value) {
    const store = _tx('state', 'readwrite');
    return _promisify(store.put({ key, value }));
  }

  /* ── Recents ─────────────────────────────────────────────── */

  /**
   * Add an item to the recents list.
   * Replaces existing entry for the same id.
   * @param {{ id, name, type, folderId, mimeType, thumbnailUrl }} item
   */
  async function addRecent(item) {
    const store = _tx('recents', 'readwrite');
    // Preserve the item's own accessedAt if it was set (e.g. synced from another device).
    // Fall back to Date.now() for regular use where no timestamp is provided.
    await _promisify(store.put({ ...item, accessedAt: item.accessedAt ?? Date.now() }));
    await _trimRecents();
  }

  /**
   * Bulk-write recents in a SINGLE IndexedDB transaction.
   * All puts are queued synchronously before any await, so the transaction
   * never auto-commits mid-batch (avoids the IDB async-deadlock issue).
   * Used by Sync to apply remote data without per-item overhead.
   * @param {Object[]} items
   */
  async function bulkPutRecents(items) {
    if (!_db) return;
    // Live items are capped at RECENTS_MAX; tombstones are exempt from the cap
    // so they survive next to a full list and _trimRecents() can apply them later.
    const all        = (items || []).filter(r => r && r.id);
    const live       = all.filter(r => !r.removedAt).slice(0, CONFIG.RECENTS_MAX);
    const tombstones = all.filter(r =>  r.removedAt);
    const valid      = [...live, ...tombstones];
    if (!valid.length) return;
    await new Promise((resolve, reject) => {
      const tx    = _db.transaction('recents', 'readwrite');
      const store = tx.objectStore('recents');
      tx.oncomplete = resolve;
      tx.onerror    = () => reject(tx.error);
      tx.onabort    = () => reject(tx.error);
      // Fire all get()s synchronously so the transaction stays open,
      // then merge+put inside each onsuccess — preserves thumbnailUrl when remote sends null
      for (const item of valid) {
        const clean = Object.fromEntries(
          Object.entries(item).filter(([, v]) => v !== undefined && v !== null)
        );
        const req = store.get(item.id);
        req.onsuccess = () => {
          const existing = req.result || {};
          store.put({ ...existing, ...clean, id: item.id, accessedAt: clean.accessedAt ?? existing.accessedAt ?? Date.now() });
        };
      }
    });
    await _trimRecents();
  }

  /**
   * Bulk-write metadata rows in a SINGLE IndexedDB transaction.
   * Used by Sync to apply remote playcounts without per-item overhead.
   * Unlike setMeta, this does a direct put (no get+merge) so it's safe
   * inside a single readwrite transaction opened without any prior await.
   * @param {Object[]} items  — each must have an `id` field
   */
  async function bulkPutMeta(items) {
    if (!_db) return;
    const valid = (items || []).filter(r => r && r.id);
    if (!valid.length) return;
    await new Promise((resolve, reject) => {
      const tx    = _metaTxRW();
      const store = tx.objectStore('metadata');
      tx.oncomplete = resolve;
      tx.onerror    = () => reject(tx.error);
      tx.onabort    = () => reject(tx.error);
      // Fire all get()s synchronously so the transaction stays open,
      // then merge+put inside each onsuccess — preserves coverBlob, thumbnailUrl, etc.
      for (const item of valid) {
        const clean = Object.fromEntries(
          Object.entries(item).filter(([, v]) => v !== undefined && v !== null)
        );
        const req = store.get(item.id);
        req.onsuccess = () => {
          const existing = req.result || { playCount: 0, starred: false };
          // thumbnailUrl — fill-only: synced records carry thumbnailUrl for convenience
          // on new devices only — never overwrite an existing cover or blob.
          const safeClean = { ...clean };
          if ('thumbnailUrl' in safeClean) {
            const hasExisting = (existing.thumbnailUrl && existing.thumbnailUrl !== 'id3')
                             || existing.coverBlob;
            if (hasExisting) delete safeClean.thumbnailUrl;
          }
          const merged   = { ...existing, ...safeClean, id: item.id };
          // Never restore playCount while the song is (post-merge) hidden.
          // Usa el flag MERGEADO (fix I7): un patch que des-oculta (flag=false)
          // debe poder llevar su playCount; antes se zereaba por el flag viejo.
          if (merged.hiddenFromTopPlayed === true && 'playCount' in safeClean) merged.playCount = 0;
          store.put(merged);
        };
      }
    });
  }

  /**
   * Apply remote play-count records using MAX(local, remote) per song.
   * Runs in a single IndexedDB transaction so there's no per-song round-trip.
   * Prevents a lower remote count from overwriting a higher local count when
   * two devices have played the same song a different number of times.
   * @param {Object[]} items — each must have { id, playCount }
   */
  async function bulkApplyPlaycounts(items) {
    if (!_db) return;
    const valid = (items || []).filter(r => r && r.id);
    if (!valid.length) return;
    await new Promise((resolve, reject) => {
      const tx    = _metaTxRW();
      const store = tx.objectStore('metadata');
      tx.oncomplete = resolve;
      tx.onerror    = () => reject(tx.error);
      tx.onabort    = () => reject(tx.error);
      for (const item of valid) {
        const clean = Object.fromEntries(
          Object.entries(item).filter(([, v]) => v !== undefined && v !== null)
        );
        const req = store.get(item.id);
        req.onsuccess = () => {
          const existing  = req.result || { playCount: 0 };
          // Flag hidden por LWW (fix I7): gana el lado con hiddenChangedAt más
          // nuevo. Sin timestamps en ninguno de los dos lados (registros legacy),
          // se conserva el comportamiento anterior: OR permanente + count 0.
          const exTs  = existing.hiddenChangedAt || 0;
          const remTs = item.hiddenChangedAt     || 0;
          let hidden;
          if      (remTs > exTs) hidden = !!item.hiddenFromTopPlayed;
          else if (exTs > remTs) hidden = !!existing.hiddenFromTopPlayed;
          else                   hidden = !!(existing.hiddenFromTopPlayed || item.hiddenFromTopPlayed);
          // Contador: MAX salvo oculto (el hide zerea en todos los devices; tras
          // un unhide el MAX arranca de los counts post-hide, sin regresiones).
          const mergedCount = hidden ? 0 : Math.max(existing.playCount || 0, item.playCount || 0);
          // thumbnailUrl — fill-only: never overwrite an existing cover URL or blob.
          // Synced playcounts carry thumbnailUrl only for display convenience on new devices.
          const safeClean = { ...clean };
          if ('thumbnailUrl' in safeClean) {
            const hasExisting = (existing.thumbnailUrl && existing.thumbnailUrl !== 'id3')
                             || existing.coverBlob;
            if (hasExisting) delete safeClean.thumbnailUrl;
          }
          store.put({ ...existing, ...safeClean, id: item.id, playCount: mergedCount,
                      hiddenFromTopPlayed: hidden,
                      ...(Math.max(exTs, remTs) > 0 ? { hiddenChangedAt: Math.max(exTs, remTs) } : {}) });
        };
      }
    });
  }

  /**
   * Write pre-merged complete records in a single transaction.
   * Unlike bulkPutMeta, this does NOT strip nulls or add defaults — the caller
   * is responsible for providing fully-formed records (typically: spread of existing
   * record + applied patch). Used by the sync metadata merge for performance.
   * @param {Object[]} records — complete records, each must have an `id` field
   */
  async function bulkWriteMeta(records) {
    if (!_db || !records?.length) return;
    await new Promise((resolve, reject) => {
      // v3.5.757: lotes chicos (el escaneo ligero escribe de a UNA canción) actualizan la
      // caché en memoria en vez de tirarla; los lotes grandes la invalidan como antes.
      let tx;
      if (records.length <= 200) {
        tx = _db.transaction('metadata', 'readwrite');
        _metaWriteThrough(tx, records.filter(r => r?.id).map(r => ({ ...r })));
      } else {
        tx = _metaTxRW();
      }
      const store = tx.objectStore('metadata');
      tx.oncomplete = resolve;
      tx.onerror    = () => reject(tx.error);
      tx.onabort    = () => reject(tx.error);
      for (const rec of records) {
        if (rec?.id) store.put(rec);
      }
    });
  }

  /**
   * Get recent items, most recent first.
   * @param {number} limit
   * @returns {Promise<Object[]>}
   */
  async function getRecents(limit = CONFIG.RECENTS_MAX) {
    const store   = _tx('recents');
    const entries = await _promisify(store.getAll());
    return entries
      .filter(e => !e.removedAt)          // hide tombstones from callers
      .sort((a, b) => b.accessedAt - a.accessedAt)
      .slice(0, limit);
  }

  /** Returns ALL recents store records, including tombstones. Used by sync push. */
  async function getRecentsAll() {
    const store = _tx('recents');
    return _promisify(store.getAll());
  }

  async function _trimRecents() {
    const store   = _tx('recents', 'readwrite');
    const entries = await _promisify(store.getAll());
    // Purge tombstones older than 7 days — they've had enough time to propagate
    const week = Date.now() - (CONFIG.TOMBSTONE_MAX_DAYS || 30) * 24 * 60 * 60 * 1000;
    for (const e of entries) {
      if (e.removedAt && e.removedAt < week) await _promisify(store.delete(e.id));
    }
    // Trim live items beyond RECENTS_MAX
    const live = entries.filter(e => !e.removedAt);
    if (live.length <= CONFIG.RECENTS_MAX) return;
    live.sort((a, b) => a.accessedAt - b.accessedAt);
    const toDelete = live.slice(0, live.length - CONFIG.RECENTS_MAX);
    for (const e of toDelete) await _promisify(store.delete(e.id));
  }

  /* ── Playlists ───────────────────────────────────────────── */

  function _uuid() {
    return crypto.randomUUID
      ? crypto.randomUUID()
      : `pl-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  /**
   * Create a new playlist.
   * @param {string} name
   * @returns {Promise<Object>} the new playlist
   */
  async function createPlaylist(name) {
    const pl = {
      id:        _uuid(),
      name,
      songIds:   [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    const store = _tx('playlists', 'readwrite');
    await _promisify(store.put(pl));
    return pl;
  }

  /**
   * Write a playlist directly (used by Sync to apply remote data).
   * Unlike createPlaylist(), this preserves the existing id.
   * @param {Object} pl — full playlist object with id
   */
  async function putPlaylist(pl) {
    const store = _tx('playlists', 'readwrite');
    return _promisify(store.put(pl));
  }

  /**
   * Get all playlists.
   * @returns {Promise<Object[]>}
   */
  async function getPlaylists() {
    const store = _tx('playlists');
    const pls   = await _promisify(store.getAll());
    // v3.5.606: orden SOLO por reproducción real (lastPlayedAt). Antes se usaba
    // max(lastPlayedAt, updatedAt) y updatedAt se bumpea con CUALQUIER escritura
    // (prefetch de coverUrls al navegar, renames, add-song…) → navegar una
    // playlist la "pintaba" al frente de Recent playlists sin haberla reproducido.
    // updatedAt queda solo como desempate entre nunca-reproducidas.
    return pls.sort((a, b) => {
      const pa = a.lastPlayedAt || 0;
      const pb = b.lastPlayedAt || 0;
      if (pa !== pb) return pb - pa;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
  }

  /**
   * Get a single playlist by id.
   * @param {string} id
   */
  async function getPlaylist(id) {
    const store = _tx('playlists');
    return _promisify(store.get(id));
  }

  /**
   * Update playlist fields (partial update).
   * @param {string} id
   * @param {Object} changes
   */
  async function updatePlaylist(id, changes) {
    const store    = _tx('playlists', 'readwrite');
    const existing = await _promisify(store.get(id));
    if (!existing) throw new Error(`Playlist ${id} not found`);
    return _promisify(store.put({ ...existing, ...changes, id, updatedAt: Date.now() }));
  }

  /**
   * Delete a playlist.
   * @param {string} id
   */
  async function deletePlaylist(id) {
    const store = _tx('playlists', 'readwrite');
    return _promisify(store.delete(id));
  }

  /**
   * Add a song to a playlist (avoids duplicates).
   * @param {string} playlistId
   * @param {string} fileId
   */
  async function addToPlaylist(playlistId, fileId) {
    const pl = await getPlaylist(playlistId);
    if (!pl) return;
    if (!pl.songIds.includes(fileId)) {
      pl.songIds.push(fileId);
      await updatePlaylist(playlistId, { songIds: pl.songIds });
    }
  }

  /**
   * Remove a song from a playlist.
   * @param {string} playlistId
   * @param {string} fileId
   */
  async function removeFromPlaylist(playlistId, fileId) {
    const pl = await getPlaylist(playlistId);
    if (!pl) return;
    await updatePlaylist(playlistId, {
      songIds: pl.songIds.filter(id => id !== fileId),
    });
  }

  /* ── Pinned folders ─────────────────────────────────────── */

  /**
   * Get pinned folder IDs (stored in state).
   * @returns {Promise<string[]>}
   */
  async function getPinned() {
    return (await getState('pinned')) || [];
  }

  /**
   * Pin or unpin any item (folder or song) to the Fijadas section.
   * Stores enough display fields so the pinned card renders correctly.
   * @param {{ id, name, displayName?, type?, thumbnailUrl?, isFolder? }} item
   * @returns {Promise<boolean>} true if now pinned, false if unpinned
   */
  async function togglePin(item) {
    const pinned = await getPinned();
    const stored = await getState('pinnedMeta') || {};
    const idx    = pinned.indexOf(item.id);
    if (idx === -1) {
      pinned.push(item.id);
      stored[item.id] = {
        id:           item.id,
        name:         item.name,
        displayName:  item.displayName  || item.name,
        type:         item.type         || (item.isFolder ? 'folder' : 'song'),
        thumbnailUrl: item.thumbnailUrl || item.thumbnailLink || null,
        artist:       item.artist       || null,
        folderId:     item.folderId     || item.parents?.[0]  || null,
        folderType:   item.folderType   || null,
        pinnedAt:     Date.now(),
        // Preserve Soundrop identity so the SD chip and replay work correctly.
        ...(item.isSoundrop || (item.id || '').startsWith('sd_')
          ? { isSoundrop: true, videoId: item.videoId || item.id.slice(3) }
          : {}),
      };
      await setState('pinned', pinned);
      await setState('pinnedMeta', stored);
      // Volver a fijar anula la lápida de un unpin anterior
      const tombs = await getPinTombstones();
      if (tombs[item.id]) { delete tombs[item.id]; await setState('pinTombstones', tombs); }
      return true;
    } else {
      pinned.splice(idx, 1);
      delete stored[item.id];
      await setState('pinned', pinned);
      await setState('pinnedMeta', stored);
      // Lápida (v3.5.692): sin ella, un snapshot remoto que todavía traía la card
      // (el push del unpin aún no llegaba a Drive) la resucitaba al recargar.
      await addPinTombstones([item.id]);
      return false;
    }
  }

  /** Lápidas de unpin { id: removedAt } — viajan por sync para que el borrado gane al merge. */
  async function getPinTombstones() {
    const t = await getState('pinTombstones');
    return (t && typeof t === 'object' && !Array.isArray(t)) ? t : {};
  }

  /** Marca ids como "desfijados ahora". */
  async function addPinTombstones(ids) {
    const tombs = await getPinTombstones();
    const now = Date.now();
    for (const id of ids || []) if (id) tombs[id] = now;
    await setState('pinTombstones', tombs);
  }

  /**
   * Remove a single item from the recents list.
   * Writes a tombstone { id, removedAt } instead of a hard delete so that
   * other devices learn about the removal via sync (getRecents filters these out).
   * @param {string} id
   */
  async function removeRecent(id) {
    const store = _tx('recents', 'readwrite');
    // Keep display fields so the tombstone is self-describing, but stamp removedAt.
    const existing = await _promisify(store.get(id));
    await _promisify(store.put({ ...(existing || {}), id, removedAt: Date.now() }));
  }

  /**
   * Clear all recents (used by LWW sync to replace with remote data).
   */
  async function clearRecents() {
    const store = _tx('recents', 'readwrite');
    return _promisify(store.clear());
  }

  /**
   * Clear all playlists (used by LWW sync to replace with remote data).
   */
  async function clearPlaylists() {
    const store = _tx('playlists', 'readwrite');
    return _promisify(store.clear());
  }

  /**
   * Get full pinned folder objects.
   * @returns {Promise<Object[]>}
   */
  async function getPinnedFolders() {
    let meta = await getState('pinnedMeta') || {};

    // ── Auto-repair for the 3.5.1 sync bug ───────────────────────────────────
    // That version's init() passed the whole { meta: {...}, order: [...] } wrapper
    // object directly to _mergePinned instead of unwrapping .meta first, so the
    // corrupted wrapper got written to IndexedDB as `pinnedMeta`.
    //
    // Detection: the object has BOTH a 'meta' key that is a non-array plain object
    // AND an 'order' key that is an array — no legitimate pinned-item record would
    // have those exact key names simultaneously.
    if (meta && typeof meta.meta === 'object' && !Array.isArray(meta.meta)
        && Array.isArray(meta.order)) {
      console.warn('[DB] pinnedMeta corruption detected — auto-repairing (3.5.1 format bug)…');
      const repaired = meta.meta || {};
      const repairedOrder = meta.order.filter(id => repaired[id]); // drop 'meta'/'order' entries
      await setState('pinnedMeta', repaired);
      await setState('pinned', repairedOrder);
      meta = repaired;
    }

    // ── Ghost-pin cleanup ─────────────────────────────────────────────────────
    // Remove entries that have no name and no displayName — these are orphaned
    // references left over from sync bugs or interrupted pin operations. They show
    // as blank cards with only a music-note icon on the home screen.
    const ghostIds = Object.keys(meta).filter(id => {
      const item = meta[id];
      return !item || (!item.name && !item.displayName);
    });
    if (ghostIds.length > 0) {
      console.warn(`[DB] Removing ${ghostIds.length} ghost pin(s) with no name reference…`);
      for (const id of ghostIds) delete meta[id];
      const order = await getState('pinned') || [];
      const cleanOrder = order.filter(id => meta[id]);
      await setState('pinnedMeta', meta);
      await setState('pinned', cleanOrder);
    }

    return Object.values(meta);
  }

  /* ── Radio Emisoras (pin a inicio + favoritas de Radio + borradas) ─────────
       v3.5.653 — Terminología UI vs. nombres internos (no renombrados para no
       romper datos ya guardados):
         - "Pin to home"      → radioFavorites / radioFavoritesMeta / toggleRadioFavorite
                                 (agrega la emisora a la sección "Emisoras" del Home)
         - "Add to favorites" → radioScreenFavorites / radioScreenFavoritesMeta /
                                 toggleRadioScreenFavorite (alimenta la pestaña
                                 "Favoritas" dentro de la propia pantalla de Radio,
                                 no toca el Home)
         - "Delete"           → radioHidden / hideRadioStation (ahora visible en la
                                 pestaña "Borradas", ya no desaparece para siempre;
                                 esta lista SÍ sigue siendo local-only por dispositivo)
         - "Restore"          → restoreRadioStation (deshace el Delete)
       v3.5.660 — "Pin to home" y "Favoritas" ahora sincronizan entre dispositivos
       (ver js/sync.js: tipos 'radioFav' y 'radioScreenFav'); "Borradas" se queda
       local-only a propósito (es papelera, no un estado que valga la pena llevar
       de un dispositivo a otro). radioScreenFavoritesMeta es el mapa id→{id,
       favoritedAt} que le da a "Favoritas" el mismo merge LWW por-item que ya
       tenía "Pin to home" (radioFavoritesMeta) — sin timestamps por ítem, dos
       dispositivos no podrían distinguir "se borró en el otro" de "se agregó
       offline en este".                                                          */

  /**
   * Get favorited ("pinned to home") radio station IDs.
   * @returns {Promise<string[]>}
   */
  async function getRadioFavorites() {
    return (await getState('radioFavorites')) || [];
  }

  /**
   * Toggle a station's "Pin to home" status (pins/unpins it to the Home "Emisoras" section).
   * @param {{ id, name, city? }} station
   * @returns {Promise<boolean>} true if now pinned, false if removed
   */
  async function toggleRadioFavorite(station) {
    const favs = await getRadioFavorites();
    const meta = await getState('radioFavoritesMeta') || {};
    const idx  = favs.indexOf(station.id);
    if (idx === -1) {
      favs.push(station.id);
      meta[station.id] = {
        id:          station.id,
        name:        station.name,
        city:        station.city || '',
        favoritedAt: Date.now(),
      };
      await setState('radioFavorites', favs);
      await setState('radioFavoritesMeta', meta);
      return true;
    } else {
      favs.splice(idx, 1);
      delete meta[station.id];
      await setState('radioFavorites', favs);
      await setState('radioFavoritesMeta', meta);
      return false;
    }
  }

  /**
   * Get full pinned station objects for the Home "Emisoras" section,
   * most recently pinned first.
   * @returns {Promise<Object[]>}
   */
  async function getRadioFavoriteStations() {
    const meta = await getState('radioFavoritesMeta') || {};
    return Object.values(meta).sort((a, b) => (b.favoritedAt || 0) - (a.favoritedAt || 0));
  }

  /**
   * Get "Add to favorites" station IDs — these feed the Radio screen's own
   * "Favoritas" tab and never touch the Home section. Just IDs: display data
   * (name, city, stream URL, logo…) always comes from the static catalog
   * (RadioStations.STATIONS), the single source of truth.
   * @returns {Promise<string[]>}
   */
  async function getRadioScreenFavorites() {
    return (await getState('radioScreenFavorites')) || [];
  }

  /**
   * Toggle a station's "Add to favorites" status (Radio screen's "Favoritas" tab).
   * @param {string} id
   * @returns {Promise<boolean>} true if now favorited, false if removed
   */
  async function toggleRadioScreenFavorite(id) {
    const favs = await getRadioScreenFavorites();
    const meta = await getState('radioScreenFavoritesMeta') || {};
    const idx  = favs.indexOf(id);
    if (idx === -1) {
      favs.push(id);
      meta[id] = { id, favoritedAt: Date.now() };
      await setState('radioScreenFavorites', favs);
      await setState('radioScreenFavoritesMeta', meta);
      return true;
    } else {
      favs.splice(idx, 1);
      delete meta[id];
      await setState('radioScreenFavorites', favs);
      await setState('radioScreenFavoritesMeta', meta);
      return false;
    }
  }

  /**
   * Get hidden ("deleted") station IDs — shown in the Radio screen's "Borradas" tab.
   * @returns {Promise<string[]>}
   */
  async function getRadioHidden() {
    return (await getState('radioHidden')) || [];
  }

  /**
   * Hide ("delete") a station — moves it to the "Borradas" tab and clears it from
   * both "Pin to home" and "Add to favorites", mirroring how a deleted item drops
   * out of every other list.
   * @param {string} id
   */
  async function hideRadioStation(id) {
    const hidden = await getRadioHidden();
    if (!hidden.includes(id)) {
      hidden.push(id);
      await setState('radioHidden', hidden);
    }
    const favs = await getRadioFavorites();
    if (favs.includes(id)) {
      const meta = await getState('radioFavoritesMeta') || {};
      delete meta[id];
      await setState('radioFavorites', favs.filter(f => f !== id));
      await setState('radioFavoritesMeta', meta);
    }
    const screenFavs = await getRadioScreenFavorites();
    if (screenFavs.includes(id)) {
      const screenMeta = await getState('radioScreenFavoritesMeta') || {};
      delete screenMeta[id];
      await setState('radioScreenFavorites', screenFavs.filter(f => f !== id));
      await setState('radioScreenFavoritesMeta', screenMeta);
    }
  }

  /**
   * Restore a previously deleted station — removes it from "Borradas" so it
   * reappears in "Emisoras". Does not restore any pin/favorite it had before
   * being deleted; the user re-adds those if they still want them.
   * @param {string} id
   */
  async function restoreRadioStation(id) {
    const hidden = await getRadioHidden();
    const idx = hidden.indexOf(id);
    if (idx !== -1) {
      hidden.splice(idx, 1);
      await setState('radioHidden', hidden);
    }
  }

  /* ── History ────────────────────────────────────────────── */

  /**
   * Add (or update) a song in the playback history.
   * Each song appears at most once; replaying bumps its playedAt to now.
   * Trims to HISTORY_MAX items and drops entries older than HISTORY_MAX_DAYS.
   * @param {{ id, name, displayName, artist, thumbnailUrl, folderId }} item
   */
  async function addToHistory(item) {
    if (!item || !item.id) return;
    const store = _tx('history', 'readwrite');
    const safeThumb = (item.thumbnailUrl && !item.thumbnailUrl.startsWith('blob:') && item.thumbnailUrl !== 'id3')
      ? item.thumbnailUrl : (item.thumbnailLink || null); // thumbnailLink = stable Drive CDN fallback
    await _promisify(store.put({
      id:           item.id,
      name:         item.name        || '',
      displayName:  item.displayName || item.name || '',
      artist:       item.artist      || '',
      thumbnailUrl: safeThumb,
      folderId:     item.parents?.[0] || item.folderId || null,
      isSoundrop:   item.isSoundrop  || false,
      videoId:      item.videoId     || null,
      playedAt:     Date.now(),
    }));
    await _trimHistory();
  }

  /**
   * Get history items, most recently played first.
   * Automatically drops entries older than HISTORY_MAX_DAYS.
   * @param {number} limit
   * @returns {Promise<Object[]>}
   */
  async function getHistory(limit = CONFIG.HISTORY_MAX) {
    const store   = _tx('history');
    const entries = await _promisify(store.getAll());
    const cutoff  = Date.now() - CONFIG.HISTORY_MAX_DAYS * 24 * 60 * 60 * 1000;
    return entries
      .filter(e => !e.removedAt && (e.playedAt || 0) >= cutoff)  // hide tombstones
      .sort((a, b) => b.playedAt - a.playedAt)
      .slice(0, limit);
  }

  /**
   * Bulk-write history rows in a single IndexedDB transaction.
   * Used by Sync to apply remote history without per-item overhead.
   * @param {Object[]} items
   */
  async function bulkPutHistory(items) {
    if (!_db) return;
    // Cap only LIVE rows — tombstones don't count toward HISTORY_MAX (same rule as
    // _trimHistory and bulkPutRecents). Capping the combined array silently dropped
    // all tombstones whenever history was full, letting deleted items resurrect.
    const all        = (items || []).filter(r => r && r.id);
    const live       = all.filter(r => !r.removedAt).slice(0, CONFIG.HISTORY_MAX);
    const tombstones = all.filter(r => r.removedAt);
    const valid      = [...live, ...tombstones];
    if (!valid.length) return;
    await new Promise((resolve, reject) => {
      const tx    = _db.transaction('history', 'readwrite');
      const store = tx.objectStore('history');
      tx.oncomplete = resolve;
      tx.onerror    = () => reject(tx.error);
      tx.onabort    = () => reject(tx.error);
      for (const item of valid) {
        // Don't stamp playedAt on tombstones — they're deletion markers, not plays.
        store.put(item.removedAt ? { ...item } : { ...item, playedAt: item.playedAt ?? Date.now() });
      }
    });
    await _trimHistory();
  }

  /**
   * Remove a single item from the history.
   * @param {string} id
   */
  async function removeFromHistory(id) {
    // Tombstone — same pattern as removeRecent — so sync LWW doesn't restore the item on next login.
    const store    = _tx('history', 'readwrite');
    const existing = await _promisify(store.get(id));
    await _promisify(store.put({ ...(existing || {}), id, removedAt: Date.now() }));
  }

  /** Returns ALL history store records, including tombstones. Used by sync push. */
  async function getHistoryAll() {
    const store = _tx('history');
    return _promisify(store.getAll());
  }

  /**
   * Clear all history (used by LWW sync to replace with remote data).
   */
  async function clearHistory() {
    const store = _tx('history', 'readwrite');
    return _promisify(store.clear());
  }

  /** Clear all pinned items (ids list + metadata object in state store). */
  async function clearPinned() {
    await setState('pinned',     []);
    await setState('pinnedMeta', {});
  }

  /** Reset playCount to 0 on every metadata record (also removes hiddenFromTopPlayed). */
  async function clearPlaycounts() {
    // Step 1: read all records (first transaction — auto-commits after getAll)
    const readStore = _tx('metadata', 'readwrite');
    const records   = await _promisify(readStore.getAll());
    if (!records.length) return;
    // Step 2: write all records in a SINGLE transaction (all puts issued
    // synchronously so the transaction stays open until they all complete)
    const writeStore = _tx('metadata', 'readwrite');
    await Promise.all(records.map(r => {
      r.playCount = 0;
      delete r.hiddenFromTopPlayed;
      return _promisify(writeStore.put(r));
    }));
  }

  /** Set starred = false on every metadata record (also removes starredAt). */
  async function clearStarred() {
    // Step 1: read all records (first transaction — auto-commits after getAll)
    const readStore = _tx('metadata', 'readwrite');
    const records   = await _promisify(readStore.getAll());
    if (!records.length) return;
    // Step 2: write all records in a SINGLE transaction (all puts issued
    // synchronously so the transaction stays open until they all complete)
    const writeStore = _tx('metadata', 'readwrite');
    await Promise.all(records.map(r => {
      r.starred = false;
      delete r.starredAt;
      return _promisify(writeStore.put(r));
    }));
  }

  /** Trim history: remove oldest entries beyond HISTORY_MAX and older than HISTORY_MAX_DAYS. */
  async function _trimHistory() {
    const store   = _tx('history', 'readwrite');
    const entries = await _promisify(store.getAll());
    const cutoff  = Date.now() - CONFIG.HISTORY_MAX_DAYS * 24 * 60 * 60 * 1000;
    const week    = Date.now() - (CONFIG.TOMBSTONE_MAX_DAYS || 30) * 24 * 60 * 60 * 1000;

    // Purge tombstones older than 7 days (they've propagated to all devices by then)
    // Drop stale live entries by age
    for (const e of entries) {
      if (e.removedAt && e.removedAt < week)  { await _promisify(store.delete(e.id)); continue; }
      if (!e.removedAt && (e.playedAt || 0) < cutoff) await _promisify(store.delete(e.id));
    }

    // Trim live entries to hard limit (keep most recent); tombstones don't count toward limit
    const remaining = entries.filter(e => !e.removedAt && (e.playedAt || 0) >= cutoff);
    if (remaining.length <= CONFIG.HISTORY_MAX) return;
    remaining.sort((a, b) => a.playedAt - b.playedAt);
    const toDelete = remaining.slice(0, remaining.length - CONFIG.HISTORY_MAX);
    for (const e of toDelete) await _promisify(store.delete(e.id));
  }

  /**
   * Clear enrichment fields so a song can be fully re-enriched from scratch.
   * Preserves user data (starred, playCount, starredAt) and basic file info
   * (id, name, displayName, folderId, coverBlob).
   * Called by the Rescan action before re-running the enrichment pipeline.
   * @param {string} fileId
   */
  async function clearEnrichment(fileId) {
    const store    = _tx('metadata', 'readwrite');
    const existing = await _promisify(store.get(fileId));
    if (!existing) return;
    // Only clear enrichment flags and cover data — preserve artist/album/year/track
    // so that MusicBrainz can use them as context for a more accurate re-lookup.
    // MB will overwrite them if it finds a better match; without this context, MB
    // searches by title alone and returns random incorrect results.
    const CLEAR_FIELDS = [
      'mbTried', 'auddTried', 'mbReleaseMbid',
      'thumbnailUrl', 'coverUrl',
      // coverBlob (embedded ID3 art) is intentionally preserved — it requires
      // downloading the audio file to obtain and should survive rescans.
      'lfmThumbTried',  // re-attempt Last.fm after rescan
    ];
    for (const f of CLEAR_FIELDS) delete existing[f];
    return _promisify(store.put(existing));
  }

  /**
   * Clear manual-ownership fields so that auto-enrichment can fully overwrite.
   * Clears: manualAt, coverBlob, displayName
   * Preserves: artist, album, year, track (still useful as MB search context)
   * @param {string} fileId
   */
  async function clearManualOverrides(fileId) {
    const store    = _tx('metadata', 'readwrite');
    const existing = await _promisify(store.get(fileId));
    if (!existing) return;
    delete existing.manualAt;
    delete existing.coverBlob;
    delete existing.displayName;
    return _promisify(store.put(existing));
  }

  /**
   * Full virgin reset for a rescan: wipes all enrichment AND manual data,
   * leaving the record as if the file had never been scanned.
   *
   * Only user-interaction data survives:
   *   starred, playCount, playedAt, addedAt
   *
   * Everything else — displayName, artist, album, year, track, covers,
   * manualAt, MB/AudD flags — is deleted so the pipeline starts from scratch
   * using only the original filename as input.
   *
   * @param {string} fileId
   */
  async function resetToVirgin(fileId, resetAt = Date.now()) {
    const store    = _tx('metadata', 'readwrite');
    const existing = await _promisify(store.get(fileId));
    if (!existing) return;

    // Preserve only the identity + user-interaction fields
    const keep = {};
    for (const f of ['id', 'name', 'folderId', 'starred', 'starredAt', 'playCount', 'playedAt',
                     'addedAt', 'hiddenFromTopPlayed', 'hiddenChangedAt',
                     'isSoundrop', 'videoId', 'embedBlocked']) {
      if (existing[f] !== undefined) keep[f] = existing[f];
    }
    // resetAt: timestamp del reset — viaja por sync (SYNC_FIELDS) para que los
    // demás devices también dejen el item virgen y no re-suban su enrichment
    // viejo (sin esto, el merge fill-only deshacía el reset en segundos).
    // skipAutoEnrich: un item reseteado solo puede recuperar datos de una
    // fuente de verdad explícita (su ID3 vía scan, un rescan o un manual edit)
    // — nunca del enriquecimiento automático (Last.fm/CAA/AudD/Drive thumb).
    keep.resetAt        = resetAt;
    keep.skipAutoEnrich = true;
    return _promisify(store.put(keep));
  }

  /**
   * Global orphan purge: removes ALL metadata records whose IDs are not in liveIds.
   * Use after a full Drive BFS scan to reconcile the entire DB against Drive.
   *
   * @param {string[]} liveIds  All file IDs currently found in Drive.
   * @returns {Promise<number>} Number of orphan records deleted.
   */
  async function purgeAllOrphans(liveIds) {
    if (!Array.isArray(liveIds)) return 0;
    const liveSet = new Set(liveIds);
    const store   = _tx('metadata', 'readwrite');
    const all     = await _promisify(store.getAll());
    let removed   = 0;
    for (const rec of all) {
      if (rec.id && !liveSet.has(rec.id)) {
        await _promisify(store.delete(rec.id));
        removed++;
      }
    }
    return removed;
  }

  /**
   * Remove metadata records for a folder whose file IDs are no longer in Drive.
   * Uses the folderId index for efficiency — only scans records for that folder.
   *
   * @param {string}   folderId  The Drive folder ID that was rescanned.
   * @param {string[]} liveIds   Array of file IDs currently present in Drive.
   * @returns {Promise<number>}  Number of orphan records deleted.
   */
  /**
   * Lightweight movement reconciliation — detects files moved in Drive without a full rescan.
   * Called silently while the user navigates Browse; only touches the folderId field.
   *
   * Two cases handled:
   *  A) Files DB has for this folder that Drive no longer lists → set folderId = null
   *     (they were moved out; the next folder the user visits will pick them up via case B)
   *  B) Files Drive lists for this folder that DB has with a different folderId → update folderId
   *     (they were moved in from another folder)
   *
   * @param {string}   folderId    The Drive folder ID just opened.
   * @param {string[]} liveFileIds Array of Drive file IDs currently in the folder.
   * @returns {Promise<number>}    Total number of DB records updated (0 = no change needed).
   */
  /* ── Background collection scan log ─────────────────────── */

  /**
   * Return the array of folder IDs already processed by the background
   * collection scanner.  Persisted in the `state` store so it survives
   * across sessions; new Drive folders are NOT in this list until the
   * scanner sees them.
   * @returns {Promise<string[]>}
   */
  async function getBgScannedFolders() {
    return (await getState('bg_scan_checked_folders')) || [];
  }

  /**
   * Append newly-processed folder IDs to the persistent scan log.
   * Deduplicates automatically; no-op when ids is empty.
   * @param {string[]} ids
   */
  async function addBgScannedFolders(ids) {
    if (!ids || ids.length === 0) return;
    const existing = (await getState('bg_scan_checked_folders')) || [];
    const merged   = [...new Set([...existing, ...ids])];
    await setState('bg_scan_checked_folders', merged);
  }

  async function reconcileFolderContents(folderId, liveFileIds) {
    if (!folderId || !Array.isArray(liveFileIds)) return 0;
    const liveSet = new Set(liveFileIds);
    let changed = 0;

    await new Promise((resolve, reject) => {
      // v3.5.757: esta función corre en CADA apertura de carpeta y casi nunca cambia nada.
      // Antes abría la transacción invalidando la caché de metadata siempre — la siguiente
      // pantalla releía las ~70 mil filas. Ahora la caché solo se invalida si hubo cambios.
      const tx    = _db.transaction('metadata', 'readwrite');
      const store = tx.objectStore('metadata');
      if (_metaLoad) _metaVer++;   // lectura completa en vuelo: su resultado no se cachea
      const _fin = () => { if (changed > 0) { _metaInvalidate(); try { _metaBC?.postMessage(1); } catch (_) {} } };
      tx.oncomplete = () => { _fin(); resolve(); };
      tx.onerror    = () => { _metaInvalidate(); reject(tx.error); };
      tx.onabort    = () => { _metaInvalidate(); reject(tx.error); };

      // Case A: records DB thinks belong here but Drive doesn't list → clear folderId
      const req = store.index('folderId').getAll(IDBKeyRange.only(folderId));
      req.onsuccess = () => {
        for (const rec of req.result) {
          if (!liveSet.has(rec.id)) {
            store.put({ ...rec, folderId: null });
            changed++;
          }
        }

        // Case B: live files whose DB record has a wrong folderId → correct it
        // Use a counter so we close the tx only after all gets complete
        let pending = liveFileIds.length;
        if (pending === 0) return; // tx will complete naturally

        for (const fileId of liveFileIds) {
          const gr = store.get(fileId);
          gr.onsuccess = () => {
            const rec = gr.result;
            if (rec && rec.folderId && rec.folderId !== folderId) {
              store.put({ ...rec, folderId });
              changed++;
            }
            // last one — nothing special needed, tx auto-commits
          };
        }
      };
    });

    return changed;
  }

  async function purgeOrphans(folderId, liveIds) {
    if (!folderId || !Array.isArray(liveIds)) return 0;
    const liveSet = new Set(liveIds);
    const store   = _tx('metadata', 'readwrite');
    const index   = store.index('folderId');
    // Fetch all metadata records belonging to this folder
    const records = await _promisify(index.getAll(IDBKeyRange.only(folderId)));
    let removed   = 0;
    for (const rec of records) {
      if (!liveSet.has(rec.id)) {
        await _promisify(store.delete(rec.id));
        removed++;
      }
    }
    return removed;
  }

  /* ── Collections ────────────────────────────────────────── */

  /**
   * Get saved overrides for a collection (name, coverUrl).
   * @param {string} folderId
   * @returns {Promise<Object|null>}
   */
  async function getCollection(folderId) {
    const store = _tx('collections');
    return _promisify(store.get(folderId));
  }

  /**
   * Save/update collection overrides (name, coverUrl).
   * @param {string} folderId
   * @param {Object} changes  — { name?, coverUrl? }
   */
  async function saveCollection(folderId, changes) {
    const store    = _tx('collections', 'readwrite');
    const existing = await _promisify(store.get(folderId)) || { id: folderId };
    const now      = Date.now();
    // manualAt marks that the user explicitly edited the collection's name or cover.
    // Pass manualAt:0 in changes to clear the flag (e.g. on a full reset).
    const manualAt = (changes.manualAt !== undefined) ? changes.manualAt
                   : (changes.name !== undefined || changes.coverUrl !== undefined) ? now
                   : (existing.manualAt || 0);
    return _promisify(store.put({ ...existing, ...changes, id: folderId, manualAt, updatedAt: now }));
  }

  /**
   * Get all saved collection overrides.
   * @returns {Promise<Object[]>}
   */
  async function getAllCollections() {
    const store = _tx('collections');
    return _promisify(store.getAll());
  }

  /**
   * Delete a collection record entirely (used by Reset to originals).
   * @param {string} folderId
   */
  async function deleteCollection(folderId) {
    const store = _tx('collections', 'readwrite');
    return _promisify(store.delete(folderId));
  }

  /**
   * Remove a single metadata record by file ID.
   * @param {string} fileId
   */
  async function deleteMeta(fileId) {
    const store = _tx('metadata', 'readwrite');
    return _promisify(store.delete(fileId));
  }

  /* ── Folder cache (offline browse) ─────────────────────── */

  /**
   * Persist a folder's contents for offline use.
   * @param {string}   folderId
   * @param {object[]} folders
   * @param {object[]} files
   */
  async function saveFolderCache(folderId, folders, files) {
    const store = _tx('folders_cache', 'readwrite');
    return _promisify(store.put({ id: folderId, folders, files, cachedAt: Date.now() }));
  }

  /**
   * Retrieve a cached folder snapshot.
   * Returns { id, folders, files, cachedAt } or null.
   * @param {string} folderId
   */
  async function getFolderCache(folderId) {
    const store = _tx('folders_cache');
    const entry = await _promisify(store.get(folderId));
    return entry || null;
  }

  /* ── Expose ─────────────────────────────────────────────── */
  return {
    open,
    // Blobs
    getCachedBlob,
    setCachedBlob,
    removeCachedBlob,
    isCached,
    getCacheSize,
    clearCache,
    evictIfNeeded: _evictIfNeeded, // evicción manual (ej. al bajar el límite en Ajustes)
    // Metadata
    getMeta,
    getAllMeta,
    getAllMetaLight,
    setMeta,
    clearNormGains,
    incrementPlayCount,
    toggleStar,
    getStarred,
    getTopPlayed,
    getAllPlaycounts,
    // State
    getState,
    setState,
    // Recents
    addRecent,
    getRecents,
    getRecentsAll,
    // Playlists
    createPlaylist,
    putPlaylist,
    getPlaylists,
    getPlaylist,
    updatePlaylist,
    deletePlaylist,
    addToPlaylist,
    removeFromPlaylist,
    // Bulk writes (sync)
    bulkPutRecents,
    bulkPutMeta,
    bulkApplyPlaycounts,
    bulkWriteMeta,
    // Recents management
    removeRecent,
    clearRecents,
    clearPlaylists,
    // History
    addToHistory,
    getHistory,
    getHistoryAll,
    bulkPutHistory,
    removeFromHistory,
    clearHistory,
    clearPinned,
    clearPlaycounts,
    clearStarred,
    // Pins
    getPinned,
    getPinTombstones,
    addPinTombstones,
    togglePin,
    getPinnedFolders,
    // Radio Emisoras
    getRadioFavorites,
    toggleRadioFavorite,
    getRadioFavoriteStations,
    getRadioScreenFavorites,
    toggleRadioScreenFavorite,
    getRadioHidden,
    hideRadioStation,
    restoreRadioStation,
    // Rescan
    clearEnrichment,
    clearManualOverrides,
    resetToVirgin,
    purgeOrphans,
    purgeAllOrphans,
    // Collections
    getCollection,
    saveCollection,
    getAllCollections,
    deleteCollection,
    deleteMeta,
    // Folder cache (offline browse)
    saveFolderCache,
    getFolderCache,
    // Background collection scan log
    getBgScannedFolders,
    addBgScannedFolders,
    // Movement reconciliation
    reconcileFolderContents,
  };
})();
