/* ============================================================
   Savart — Drive module
   Google Drive API v3 — all requests via fetch() + Bearer token
   ============================================================
   Design decisions:
   - No gapi.client — it wraps away Range headers and adds bloat.
   - All calls check Auth.getValidToken() and throw AuthError if null.
   - listFolder is lazy (per-folder, no global index).
   - downloadFile downloads the full blob in one shot (best for caching).
     For large files (>30MB) a streaming approach can be added later.
   ============================================================ */

const Drive = (() => {

  /* ── Custom error class ────────────────────────────────── */
  class DriveError extends Error {
    constructor(message, status) {
      super(message);
      this.name = 'DriveError';
      this.status = status;
    }
  }

  class AuthError extends Error {
    constructor() {
      super('No valid access token. User must re-authenticate.');
      this.name = 'AuthError';
    }
  }

  /* ── Internal fetch helper ─────────────────────────────── */
  /**
   * Authenticated fetch to Drive API.
   * Throws AuthError if no token, DriveError on HTTP errors.
   */
  async function _fetch(url, options = {}) {
    const token = Auth.getValidToken();
    if (!token) throw new AuthError();

    const response = await fetch(url, {
      ...options,
      headers: {
        'Authorization': `Bearer ${token}`,
        ...(options.headers || {}),
      },
    });

    if (!response.ok) {
      // v3.5.641 (audit M7): un 401 significa token inválido/revocado —
      // antes caía al DriveError genérico y el player lo trataba como
      // error de descarga (auto-skip de toda la cola) en vez de pedir
      // reautenticación.
      if (response.status === 401) throw new AuthError();
      const body = await response.text().catch(() => '');
      throw new DriveError(
        `Drive API ${response.status}: ${body.slice(0, 200)}`,
        response.status
      );
    }

    return response;
  }

  /* ── listFolder ─────────────────────────────────────────── */
  /**
   * List the contents of a Drive folder.
   * Returns folders first, then audio files, in alphabetical order.
   *
   * @param {string} folderId  - Drive folder ID ('root' for My Drive root)
   * @param {string} [pageToken] - for pagination (internal use)
   * @returns {Promise<{ folders: DriveItem[], files: DriveItem[], nextPageToken: string|null }>}
   */
  async function listFolder(folderId, pageToken = null) {
    const params = new URLSearchParams({
      q: `'${folderId}' in parents and trashed = false`,
      pageSize: CONFIG.FOLDER_PAGE_SIZE,
      fields: `nextPageToken,files(${CONFIG.FILE_FIELDS})`,
      orderBy: 'folder,name',
    });

    if (pageToken) params.set('pageToken', pageToken);

    const url = `${CONFIG.API_BASE}/files?${params}`;
    const res = await _fetch(url);
    const data = await res.json();

    const folders = [];
    const files   = [];

    for (const item of (data.files || [])) {
      if (isFolder(item.mimeType)) {
        folders.push(_normalizeItem(item));
      } else if (isAudio(item.mimeType)) {
        files.push(_normalizeItem(item));
      }
      // Ignore non-audio, non-folder items
    }

    return {
      folders,
      files,
      nextPageToken: data.nextPageToken || null,
    };
  }

  /**
   * Fetches ALL pages of a folder (auto-paginates).
   * Use for folders with >1000 items.
   *
   * @param {string} folderId
   * @returns {Promise<{ folders: DriveItem[], files: DriveItem[] }>}
   */
  async function listFolderAll(folderId) {
    const allFolders = [];
    const allFiles   = [];
    let pageToken = null;

    do {
      const page = await listFolder(folderId, pageToken);
      allFolders.push(...page.folders);
      allFiles.push(...page.files);
      pageToken = page.nextPageToken;
    } while (pageToken);

    return { folders: allFolders, files: allFiles };
  }

  /**
   * List folder contents for library scanning (auto-paginates).
   * Unlike listFolder, also returns image files (used to detect album covers).
   *
   * @param {string} folderId
   * @returns {Promise<{ folders: DriveItem[], audioFiles: DriveItem[], imageFiles: Object[] }>}
   */
  async function listFolderScan(folderId) {
    const allFolders = [];
    const allAudio   = [];
    const allImages  = [];
    let pageToken    = null;

    do {
      const params = new URLSearchParams({
        q:         `'${folderId}' in parents and trashed = false`,
        pageSize:  CONFIG.FOLDER_PAGE_SIZE,
        fields:    `nextPageToken,files(${CONFIG.FILE_FIELDS})`,
        orderBy:   'folder,name',
      });
      if (pageToken) params.set('pageToken', pageToken);

      const res  = await _fetch(`${CONFIG.API_BASE}/files?${params}`);
      const data = await res.json();

      for (const raw of (data.files || [])) {
        if (isFolder(raw.mimeType)) {
          allFolders.push(_normalizeItem(raw));
        } else if (isAudio(raw.mimeType)) {
          allAudio.push(_normalizeItem(raw));
        } else if (raw.mimeType?.startsWith('image/')) {
          allImages.push({ id: raw.id, name: raw.name, thumbnailLink: raw.thumbnailLink || null });
        }
      }
      pageToken = data.nextPageToken || null;
    } while (pageToken);

    return { folders: allFolders, audioFiles: allAudio, imageFiles: allImages };
  }

  /* ── searchFiles ─────────────────────────────────────────── */
  /**
   * Search audio files by name across Drive (within a root folder if provided).
   * NOTE: Drive's 'name contains' is NOT recursive into subfolder structure —
   * it searches the entire Drive regardless of folder hierarchy.
   * To restrict to a subtree, use the 'in parents' constraint with specific folders
   * (not scalable for deep trees without a server-side index).
   *
   * @param {string} term         - search term
   * @param {string} [rootId]     - limit results to files that have this folder as an ancestor
   *                                (only works for direct children; Drive API limitation)
   * @param {string} [pageToken]
   * @returns {Promise<{ folders: DriveItem[], files: DriveItem[], nextPageToken: string|null }>}
   */
  /**
   * Strip diacritics and lowercase a string for accent-insensitive matching.
   * "Música" → "musica", "niño" → "nino"
   */
  function _normalizeTerm(str) {
    return str.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
  }

  /**
   * Given a normalized (accent-free) string, return all single-vowel-accented variants.
   * e.g. "reggaeton" → ["réggaeton", "reggáeton", "reggaéton", "reggaetón"]
   * This lets us find "reggaetón" files when the user types "reggaeton", since
   * Drive's `name contains` is accent-sensitive.
   * We limit to single-substitution variants to keep the query count manageable.
   */
  function _accentVariants(str) {
    const accentMap = { a: 'á', e: 'é', i: 'í', o: 'ó', u: 'ú', n: 'ñ' };
    const variants = new Set();
    for (let i = 0; i < str.length; i++) {
      const accented = accentMap[str[i]];
      if (accented) {
        variants.add(str.slice(0, i) + accented + str.slice(i + 1));
      }
    }
    return variants;
  }

  /**
   * Execute a single Drive files.list query for `name contains safeTerm`.
   * @param {string} safeTerm  - already-escaped search term
   * @param {'mixed'|'folders'} mode
   *   'mixed'   → audio + folders combined (pageSize 100)
   *   'folders' → folders only, dedicated page (pageSize 50)
   *              Guarantees folder results even when 100+ songs crowd them out.
   * Returns { folders, files }.
   */
  async function _driveSearchQuery(safeTerm, mode = 'mixed') {
    const mimeFilter = mode === 'folders'
      ? `mimeType = 'application/vnd.google-apps.folder'`
      : `(mimeType contains 'audio/' or mimeType = 'application/vnd.google-apps.folder')`;
    const q = `${mimeFilter} and name contains '${safeTerm}' and trashed = false`;
    const params = new URLSearchParams({
      q,
      pageSize: mode === 'folders' ? '50' : '100',
      fields: `nextPageToken,files(${CONFIG.FILE_FIELDS})`,
      orderBy: 'name',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    });
    const res  = await _fetch(`${CONFIG.API_BASE}/files?${params}`);
    const data = await res.json();
    const folders = [], files = [];
    for (const raw of (data.files || [])) {
      const item = _normalizeItem(raw);
      if (item.isFolder) folders.push(item);
      else               files.push(item);
    }
    return { folders, files };
  }

  /**
   * @param {Function|null} [onPartial] — v3.5.553: callback opcional que recibe
   *   el resultado de la query PRINCIPAL (término exacto, mixed) apenas llega,
   *   sin esperar a las queries de expansión (variantes de acento / palabras).
   *   Permite pintar resultados de inmediato; el set completo llega en el return.
   */
  async function searchFiles(term, rootId = null, onPartial = null) {
    // v3.5.754: con el índice local listo, la búsqueda NO consulta Drive (instantánea,
    // sin acentos, por varias palabras y por carpetas padre). Drive queda de respaldo
    // mientras el índice se construye o si falla.
    if (typeof DriveIndex !== 'undefined' && DriveIndex.isReady()) {
      try {
        DriveIndex.touch();
        return DriveIndex.search(term, rootId);
      } catch (e) { console.warn('[DriveIndex] search failed — fallback to Drive', e); }
    }
    const normalized = _normalizeTerm(term);

    // Build deduplicated set of terms to search.
    // Each term fires TWO parallel queries: one mixed (audio+folders) and one
    // folders-only. The folders-only query guarantees folder results even when
    // 100+ songs occupy the first page of the mixed query.
    const querySet = new Set();
    // v3.5.641 (audit B5): escapar backslashes ANTES que comillas — si no,
    // un término con '\' terminaba produciendo un query de Drive inválido
    // (400 error) porque el backslash se colaba sin escapar.
    const safe = s => s.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    const primaryTerm = safe(term.trim());
    querySet.add(primaryTerm);
    querySet.add(safe(normalized));
    // Single-accent variants so "reggaeton" finds "reggaetón" folders/files
    for (const w of normalized.split(/\s+/)) {
      if (w.length >= 3) {
        querySet.add(safe(w));
        for (const v of _accentVariants(w)) querySet.add(safe(v));
      }
    }

    const terms = [...querySet];

    // v3.5.688: frases contiguas dentro de la consulta (solo si tiene 3+ palabras). Drive busca
    // `name contains` con la cadena COMPLETA, así que "arjona se fue" no encuentra "Se Fue.mp3"
    // (el artista suele estar en la carpeta, no en el nombre del archivo). Las sub-frases
    // ("arjona se", "se fue") sí lo encuentran; el filtrado fino lo hace _fuzzyRank con el contexto.
    const _words = normalized.split(/\s+/).filter(Boolean);
    const phraseSet = new Set();
    if (_words.length >= 3) {
      for (let len = 2; len < _words.length; len++) {
        for (let i = 0; i + len <= _words.length; i++) {
          const ph = _words.slice(i, i + len).join(' ');
          if (ph.length >= 4) phraseSet.add(safe(ph));
        }
      }
    }
    const phrases = [...phraseSet].filter(p => !querySet.has(p)).slice(0, 8);

    // Fire mixed queries + dedicated folder queries in parallel.
    // La query principal va primero y alimenta onPartial (primer pintado).
    const primaryQ = _driveSearchQuery(primaryTerm, 'mixed');
    if (onPartial) primaryQ.then(r => { try { onPartial(r); } catch (_) {} }).catch(() => {});
    const allQueries = [
      primaryQ,
      ...terms.filter(q => q !== primaryTerm).map(q => _driveSearchQuery(q, 'mixed')),
      ...phrases.map(q => _driveSearchQuery(q, 'mixed')),
      ...terms.map(q => _driveSearchQuery(q, 'folders')),
    ];
    const settled = await Promise.allSettled(allQueries);

    // Merge + deduplicate by id
    const folderMap = new Map();
    const fileMap   = new Map();
    for (const r of settled) {
      if (r.status !== 'fulfilled') continue;
      for (const f of r.value.folders) if (!folderMap.has(f.id)) folderMap.set(f.id, f);
      for (const f of r.value.files)   if (!fileMap.has(f.id))   fileMap.set(f.id, f);
    }

    return {
      folders: [...folderMap.values()],
      files:   [...fileMap.values()],
      nextPageToken: null,
    };
  }

  /* ── downloadFile ─────────────────────────────────────────── */
  /**
   * Download a file's content as a Blob.
   * This is the main method for fetching audio files before playback.
   * The returned Blob can be stored in IndexedDB for offline caching.
   *
   * @param {string} fileId
   * @param {Function} [onProgress] - called with (loadedBytes, totalBytes)
   * @returns {Promise<Blob>}
   */
  async function downloadFile(fileId, onProgress = null, signal = null) {
    const url = `${CONFIG.API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`;
    const res = await _fetch(url, signal ? { signal } : {});

    // Stream with progress reporting if callback provided
    if (onProgress && res.body) {
      const contentLength = parseInt(res.headers.get('Content-Length') || '0', 10);
      const reader = res.body.getReader();
      const chunks = [];
      let loaded = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        loaded += value.byteLength;
        if (contentLength) onProgress(loaded, contentLength);
      }

      return new Blob(chunks, { type: res.headers.get('Content-Type') || 'audio/mpeg' });
    }

    return res.blob();
  }

  /* ── getFolderModifiedTime ───────────────────────────────── */
  /**
   * Returns the modifiedTime (ISO string) of a single folder.
   * Extremely lightweight: requests only the modifiedTime field (~80 bytes response).
   * Used to detect whether a folder has changed since the last library scan.
   *
   * @param {string} folderId
   * @returns {Promise<string|null>}  ISO date string, or null on error.
   */
  async function getFolderModifiedTime(folderId) {
    const url = `${CONFIG.API_BASE}/files/${encodeURIComponent(folderId)}?fields=modifiedTime`;
    try {
      const res  = await _fetch(url);
      const data = await res.json();
      return data.modifiedTime || null;
    } catch {
      return null;
    }
  }

  /* ── getFileInfo ─────────────────────────────────────────── */
  /**
   * Fetch metadata for a single file.
   * @param {string} fileId
   * @returns {Promise<DriveItem>}
   */
  async function getFileInfo(fileId) {
    const params = new URLSearchParams({
      fields: CONFIG.FILE_FIELDS,
    });
    const url = `${CONFIG.API_BASE}/files/${encodeURIComponent(fileId)}?${params}`;
    const res = await _fetch(url);
    const data = await res.json();
    return _normalizeItem(data);
  }

  /* ── downloadFileHead ───────────────────────────────────── */
  /**
   * Download only the first `bytes` bytes of a file (Range request).
   * Used to read ID3 tags without fetching the entire audio file.
   * Returns a Blob with the partial content.
   *
   * @param {string} fileId
   * @param {number} [bytes=1048576]  — how many bytes to fetch (default 1MB)
   * @returns {Promise<Blob>}
   */
  async function downloadFileHead(fileId, bytes = 1048576, signal = null) {
    const url = `${CONFIG.API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`;
    const res = await _fetch(url, {
      headers: { 'Range': `bytes=0-${bytes - 1}` },
      ...(signal ? { signal } : {}),
    });
    return res.blob();
  }

  /** v3.5.771: últimos `bytes` bytes de un archivo (para la etiqueta ID3v1 de 128 bytes). */
  async function downloadFileTail(fileId, bytes = 128, size = 0) {
    const url = `${CONFIG.API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`;
    const range = size > bytes ? `bytes=${size - bytes}-${size - 1}` : `bytes=-${bytes}`;
    const res = await _fetch(url, { headers: { 'Range': range } });
    const blob = await res.blob();
    // Si el servidor ignoró el rango y mandó todo, quedarse con el final
    return blob.size > bytes ? blob.slice(blob.size - bytes) : blob;
  }

  /* ── findCoverImage ──────────────────────────────────────── */
  /**
   * Find a cover art image file in a Drive folder.
   * Looks for common filenames (cover, folder, artwork, front) first.
   * Returns the file ID and thumbnailLink of the best match, or null.
   *
   * @param {string} folderId
   * @returns {Promise<{ id: string, thumbnailLink: string|null }|null>}
   */
  async function findCoverImage(folderId) {
    const params = new URLSearchParams({
      q:         `'${folderId}' in parents and trashed = false and mimeType contains 'image/'`,
      pageSize:  '10',
      fields:    'files(id,name,mimeType,thumbnailLink)',
      orderBy:   'name',
    });

    const url  = `${CONFIG.API_BASE}/files?${params}`;
    const res  = await _fetch(url);
    const data = await res.json();
    const imgs = data.files || [];
    if (imgs.length === 0) return null;

    // Prefer common cover art filenames
    const PRIORITY = /^(cover|folder|artwork|front|album)\./i;
    // v3.5.771: evitar contraportadas / CD / interiores cuando hay otra imagen ("… back.jpg")
    const NOT_FRONT = /\b(back|contra|trasera|inlay|inside|interior|cd\d*|disc\d*|disco|tray|booklet|label)\b/i;
    const LIKELY    = /\b(cover|front|portada|folder|album|caratula)\b/i;
    const best = imgs.find(f => PRIORITY.test(f.name))
              || imgs.find(f => LIKELY.test(f.name) && !NOT_FRONT.test(f.name))
              || imgs.find(f => !NOT_FRONT.test(f.name))
              || imgs[0];
    return { id: best.id, name: best.name, thumbnailLink: best.thumbnailLink || null };
  }

  /* ── Normalize Drive API item ──────────────────────────── */
  /**
   * Normalize a raw Drive API file object into a consistent shape.
   * @param {Object} raw - raw Drive API file object
   * @returns {DriveItem}
   */
  function _normalizeItem(raw) {
    return {
      id:            raw.id,
      name:          raw.name,
      mimeType:      raw.mimeType,
      size:          parseInt(raw.size || '0', 10),
      parents:       raw.parents || [],
      thumbnailUrl:  raw.thumbnailLink || null,
      durationMs:    parseInt(raw.videoMediaMetadata?.durationMillis || '0', 10),
      appProperties: raw.appProperties || null,  // cross-device metadata sync (s_cover, s_title, s_artist, s_album)
      // Derived
      isFolder:     isFolder(raw.mimeType),
      isAudio:      isAudio(raw.mimeType),
      isPlayable:   isPlayable(raw.mimeType),
      isWma:        isUnplayable(raw.mimeType),
      displayName:  cleanTitle(raw.name),
    };
  }

  /* ── setAppProperties ──────────────────────────────────── */
  /**
   * Write private app metadata to a Drive file's appProperties.
   * Used keys: s_cover (cover URL), s_title, s_artist, s_album.
   * These sync automatically across all devices sharing the same Google account.
   *
   * Requires the drive.file scope. Fails silently if scope is not granted
   * (e.g. user authenticated before this scope was added) — data is still
   * saved to local IndexedDB as a fallback.
   *
   * @param {string} fileId
   * @param {Object} props  — key/value pairs to merge into appProperties
   * @returns {Promise<void>}
   */
  async function setAppProperties(fileId, props) {
    if (!fileId || !props || Object.keys(props).length === 0) return;
    try {
      await _fetch(
        `${CONFIG.API_BASE}/files/${encodeURIComponent(fileId)}?supportsAllDrives=true`,
        {
          method:  'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body:    JSON.stringify({ appProperties: props }),
        }
      );
    } catch (_) {
      // Silently ignore: scope not granted yet, or network error.
      // Metadata is still persisted in local IndexedDB.
    }
  }

  /* ── listAllAudioFiles ───────────────────────────────────── */
  /**
   * Fetch one page of ALL audio files across Drive.
   * Used by the background collection scanner to discover unseen folders.
   * Returns minimal objects — no full _normalizeItem overhead.
   *
   * @param {string|null} pageToken  — pass null for first page, then nextPageToken for subsequent pages
   * @returns {Promise<{ files: Array<{id,name,mimeType,parents}>, nextPageToken: string|null }>}
   */
  async function listAllAudioFiles(pageToken = null) {
    const params = new URLSearchParams({
      q:         `mimeType contains 'audio/' and trashed = false`,
      pageSize:  '1000',
      fields:    'nextPageToken,files(id,name,mimeType,parents)',
      supportsAllDrives:          'true',
      includeItemsFromAllDrives:  'true',
    });
    if (pageToken) params.set('pageToken', pageToken);
    const res  = await _fetch(`${CONFIG.API_BASE}/files?${params}`);
    const data = await res.json();
    return {
      files: (data.files || []).map(f => ({
        id:       f.id       || '',
        name:     f.name     || '',
        mimeType: f.mimeType || '',
        parents:  f.parents  || [],
      })),
      nextPageToken: data.nextPageToken || null,
    };
  }

  /* ── findOrCreateFolder ──────────────────────────────────── */
  /**
   * Find (or create) a Drive folder with the given name inside parentId.
   * Returns the folder ID.
   *
   * @param {string} name      — folder name
   * @param {string} parentId  — parent folder ID ('root' = My Drive root)
   * @returns {Promise<string>}
   */
  async function findOrCreateFolder(name, parentId = 'root') {
    // Search for existing folder
    const q   = `name='${name.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.folder' and '${parentId}' in parents and trashed=false`;
    const url = `${CONFIG.API_BASE}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&spaces=drive`;
    const res = await _fetch(url);
    const data = await res.json();
    if (data.files && data.files.length > 0) return data.files[0].id;

    // Create it
    const createRes = await _fetch(`${CONFIG.API_BASE}/files`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        mimeType: 'application/vnd.google-apps.folder',
        parents: [parentId],
      }),
    });
    const created = await createRes.json();
    _notifyMutation({ created: created.id });
    return created.id;
  }

  /**
   * v3.5.671: like findOrCreateFolder but NEVER creates — returns the folder ID or null.
   * @param {string} name
   * @param {string} parentId
   * @returns {Promise<string|null>}
   */
  async function findFolder(name, parentId = 'root') {
    const q   = `name='${name.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}' and mimeType='application/vnd.google-apps.folder' and '${parentId}' in parents and trashed=false`;
    const url = `${CONFIG.API_BASE}/files?q=${encodeURIComponent(q)}&fields=files(id,name)&spaces=drive`;
    const res = await _fetch(url);
    const data = await res.json();
    return (data.files && data.files.length > 0) ? data.files[0].id : null;
  }

  /* ── uploadFile ─────────────────────────────────────────── */
  /**
   * Upload a Blob to Drive using multipart upload.
   * Returns the new file's Drive ID.
   *
   * @param {Blob}   blob      — file data
   * @param {string} filename  — file name in Drive
   * @param {string} mimeType  — e.g. 'audio/mpeg'
   * @param {string} parentId  — Drive folder ID
   * @returns {Promise<string>}
   */
  async function uploadFile(blob, filename, mimeType, parentId) {
    const token = Auth.getValidToken();
    if (!token) throw new AuthError();

    const metadata = JSON.stringify({ name: filename, parents: [parentId] });
    const boundary = '-------savart_boundary_314159';

    const metaPart = [
      `--${boundary}`,
      'Content-Type: application/json; charset=UTF-8',
      '',
      metadata,
    ].join('\r\n');

    const bodyParts = [
      metaPart,
      `--${boundary}`,
      `Content-Type: ${mimeType}`,
      '',
      '',   // blank line; actual blob follows
    ].join('\r\n');

    // Build multipart body as Uint8Array
    const encoder  = new TextEncoder();
    const bodyHead = encoder.encode(bodyParts);
    const blobArr  = new Uint8Array(await blob.arrayBuffer());
    const tail     = encoder.encode(`\r\n--${boundary}--`);

    const combined = new Uint8Array(bodyHead.byteLength + blobArr.byteLength + tail.byteLength);
    combined.set(bodyHead, 0);
    combined.set(blobArr, bodyHead.byteLength);
    combined.set(tail, bodyHead.byteLength + blobArr.byteLength);

    const res = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id',
      {
        method:  'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': `multipart/related; boundary="${boundary}"`,
        },
        body: combined,
      }
    );
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new DriveError(`Upload failed ${res.status}: ${txt.slice(0, 200)}`, res.status);
    }
    const data = await res.json();
    _notifyMutation({ created: data.id });
    return data.id;
  }

  /* ── updateFileMeta ─────────────────────────────────────── */
  /**
   * Move and/or rename a Drive file in a single PATCH request.
   *
   * @param {string} fileId
   * @param {object} opts
   * @param {string} [opts.name]          — new filename (omit to keep current)
   * @param {string} [opts.addParents]    — new parent folder ID
   * @param {string} [opts.removeParents] — old parent folder ID to remove
   * @returns {Promise<{id, name, parents}>}
   */
  /* ── trashFile ──────────────────────────────────────────── */

  /**
   * Move a file or folder to Drive trash.
   * Safer than permanent delete — user can recover from Drive trash.
   * (Restaurada en v3.5.521 — se perdió en un refactor y TODOS los deletes
   * de Soundrop tiraban TypeError "Drive.trashFile is not a function".)
   * @param {string} fileId
   */
  async function trashFile(fileId) {
    const url = `${CONFIG.API_BASE}/files/${encodeURIComponent(fileId)}?fields=id`;
    await _fetch(url, {
      method:  'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify({ trashed: true }),
    });
    _notifyMutation({ removed: fileId });
  }

  /** v3.5.754: avisa que la app cambió algo en Drive (índice local + caché de búsqueda). */
  function _notifyMutation(detail) {
    try {
      if (detail?.removed && typeof DriveIndex !== 'undefined') DriveIndex.removeLocal(detail.removed);
      document.dispatchEvent(new CustomEvent('savart:drive-mutated', { detail: detail || {} }));
    } catch (_) {}
  }

  async function updateFileMeta(fileId, { name, addParents, removeParents } = {}) {
    const params = new URLSearchParams({ fields: 'id,name,parents' });
    if (addParents)    params.set('addParents',    addParents);
    if (removeParents) params.set('removeParents', removeParents);

    const body = {};
    if (name) body.name = name;

    const url = `${CONFIG.API_BASE}/files/${fileId}?${params}`;
    const res = await _fetch(url, {
      method:  'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(body),
    });
    const _out = await res.json();
    _notifyMutation({ updated: fileId });
    return _out;
  }

  /* ── Expose ─────────────────────────────────────────────── */
  return {
    listFolder,
    listFolderAll,
    listFolderScan,
    listAllAudioFiles,
    searchFiles,
    downloadFile,
    downloadFileHead,
    downloadFileTail,
    getFileInfo,
    getFolderModifiedTime,
    findCoverImage,
    setAppProperties,
    findOrCreateFolder,
    findFolder,
    uploadFile,
    updateFileMeta,
    trashFile,
    AuthError,
    DriveError,
    // Internos para DriveIndex (v3.5.754)
    _fetch,
    _normalizeItem,
  };
})();


/* ============================================================
   Savart — DriveIndex (v3.5.754)
   Índice local de TODO el Drive (carpetas + audio): nombre, carpeta
   padre, tipo y tamaño. Se guarda en IndexedDB (store 'state').
   ============================================================
   - Primera vez: se construye en segundo plano con files.list
     (1000 por página). Se puede reanudar si la app se cierra.
   - Después: una sola consulta a la Changes API devuelve solo lo
     que cambió desde la última vez.
   - Con el índice listo, Drive.searchFiles() busca aquí (sin red),
     y Explorar / el asistente IA listan carpetas sin esperar a Drive.
   ============================================================ */
const DriveIndex = (() => {
  const KEY_DATA = 'drive_index_v1';        // columnas (pesado)
  const KEY_META = 'drive_index_meta_v1';   // token + fechas (liviano)
  const FOLDER   = 'application/vnd.google-apps.folder';
  const FIELDS   = 'id,name,mimeType,size,parents,appProperties,videoMediaMetadata(durationMillis)';
  const MAX_FILES   = 400;
  const MAX_FOLDERS = 150;
  const STALE_MS    = 3 * 60 * 1000;        // touch(): re-sincroniza si pasó este tiempo

  /* ── Estado en memoria (columnas paralelas) ── */
  let _ids = [], _names = [], _norm = [], _pid = [], _mime = [], _size = [];
  let _ap  = new Map();    // id → appProperties
  let _dur = new Map();    // id → durationMs
  let _idx = new Map();    // id → posición
  let _holes = 0;          // posiciones borradas (se compactan al guardar)

  let _token = null, _rootId = null, _owner = '';
  let _builtAt = 0, _syncedAt = 0, _buildPage = null;
  let _ready = false, _building = false, _syncP = null, _dirty = false, _started = false;
  let _error = null, _lastChange = 0;
  let _rootGetter = () => null;

  let _children = null;          // Map(parentId → posiciones[])
  let _pc = new Map();           // caché de rutas: parentId → { s, u }
  let _pcStop = undefined;

  const _listeners = new Set();
  let _syncTimer = null;

  const _n = (str) => (str || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const _api = () => CONFIG.API_BASE;

  function _emit() {
    const st = status();
    for (const cb of _listeners) { try { cb(st); } catch (_) {} }
    try { document.dispatchEvent(new CustomEvent('savart:drive-index', { detail: st })); } catch (_) {}
  }

  function status() {
    return {
      state: _building ? 'building' : (_ready ? (_syncP ? 'syncing' : 'ready') : (_error ? 'error' : 'none')),
      count: _idx.size, builtAt: _builtAt, syncedAt: _syncedAt, error: _error,
    };
  }

  function _invalidate() { _children = null; if (_pc.size) _pc.clear(); _dirty = true; _lastChange = Date.now(); }

  function _reset() {
    _ids = []; _names = []; _norm = []; _pid = []; _mime = []; _size = [];
    _ap = new Map(); _dur = new Map(); _idx = new Map(); _holes = 0;
    _children = null; _pc = new Map(); _pcStop = undefined;
  }

  /** Inserta o actualiza un elemento (acepta el objeto crudo de Drive o uno normalizado). true si cambió algo. */
  function _put(raw) {
    const id = raw && raw.id;
    if (!id) return false;
    const mt  = raw.mimeType || '';
    const isF = mt === FOLDER;
    if (!isF && !isAudio(mt)) return _remove(id, false);
    const name = raw.name || '';
    const pid  = (raw.parents && raw.parents[0]) || '';
    const size = parseInt(raw.size || '0', 10) || 0;
    const ap   = raw.appProperties && Object.keys(raw.appProperties).length ? raw.appProperties : null;
    const dur  = parseInt((raw.videoMediaMetadata && raw.videoMediaMetadata.durationMillis) || raw.durationMs || '0', 10) || 0;

    let i = _idx.get(id);
    let changed = false;
    if (i === undefined) {
      i = _ids.length;
      _ids.push(id); _idx.set(id, i);
      _names.push(''); _norm.push(''); _pid.push(''); _mime.push(''); _size.push(0);
      changed = true;
    }
    if (_names[i] !== name) { _names[i] = name; _norm[i] = _n(isF ? name : name.replace(/\.[^.]+$/, '')); changed = true; }
    if (_pid[i] !== pid)  { const j = _idx.get(pid); _pid[i] = j !== undefined ? _ids[j] : pid; changed = true; }
    if (_mime[i] !== mt)  { _mime[i] = mt; changed = true; }
    if (_size[i] !== size) { _size[i] = size; changed = true; }
    const oldAp = _ap.get(id) || null;
    if (JSON.stringify(oldAp) !== JSON.stringify(ap)) { if (ap) _ap.set(id, ap); else _ap.delete(id); changed = true; }
    if ((_dur.get(id) || 0) !== dur) { if (dur) _dur.set(id, dur); else _dur.delete(id); changed = true; }
    if (changed) _invalidate();
    return changed;
  }

  function _childMap() {
    if (_children) return _children;
    const m = new Map();
    for (let i = 0; i < _ids.length; i++) {
      if (_ids[i] === null) continue;
      const p = _pid[i];
      let a = m.get(p);
      if (!a) { a = []; m.set(p, a); }
      a.push(i);
    }
    _children = m;
    return m;
  }

  /** Quita un elemento; con cascade, también todo lo que cuelga de él. true si existía. */
  function _remove(id, cascade = true) {
    const i = _idx.get(id);
    if (i === undefined) return false;
    const queue = [id];
    if (cascade && _mime[i] === FOLDER) {
      const cm = _childMap();
      for (let q = 0; q < queue.length; q++) {
        const kids = cm.get(queue[q]);
        if (kids) for (const k of kids) if (_ids[k] !== null) queue.push(_ids[k]);
      }
    }
    for (const rid of queue) {
      const k = _idx.get(rid);
      if (k === undefined) continue;
      _idx.delete(rid); _ap.delete(rid); _dur.delete(rid);
      _ids[k] = null; _names[k] = ''; _norm[k] = ''; _pid[k] = ''; _mime[k] = ''; _size[k] = 0;
      _holes++;
    }
    _invalidate();
    return true;
  }

  function _compact() {
    if (!_holes) return;
    const ids = [], names = [], norm = [], pid = [], mime = [], size = [];
    for (let i = 0; i < _ids.length; i++) {
      if (_ids[i] === null) continue;
      ids.push(_ids[i]); names.push(_names[i]); norm.push(_norm[i]); pid.push(_pid[i]); mime.push(_mime[i]); size.push(_size[i]);
    }
    _ids = ids; _names = names; _norm = norm; _pid = pid; _mime = mime; _size = size;
    _idx = new Map(); for (let i = 0; i < _ids.length; i++) _idx.set(_ids[i], i);
    _holes = 0; _children = null; _pc.clear();
  }

  /* ── Persistencia ── */
  async function _persist(partial = false) {
    if (typeof DB === 'undefined') return;
    _compact();
    const mimes = [], mimeIx = new Map();
    const mcol = new Array(_ids.length), par = new Array(_ids.length);
    for (let i = 0; i < _ids.length; i++) {
      let m = mimeIx.get(_mime[i]);
      if (m === undefined) { m = mimes.length; mimes.push(_mime[i]); mimeIx.set(_mime[i], m); }
      mcol[i] = m;
      const j = _idx.get(_pid[i]);
      par[i] = j !== undefined ? j : _pid[i];       // número = posición del padre; texto = id fuera del índice
    }
    const data = {
      v: 1, owner: _owner, complete: !partial, savedAt: Date.now(),
      ids: _ids, names: _names, par, mcol, mimes, size: _size,
      ap: [..._ap.entries()], dur: [..._dur.entries()],
    };
    await DB.setState(KEY_DATA, data);
    _dirty = false;
    await _persistMeta(partial);
  }

  async function _persistMeta(partial = false) {
    if (typeof DB === 'undefined') return;
    await DB.setState(KEY_META, {
      v: 1, owner: _owner, token: _token, rootId: _rootId,
      builtAt: _builtAt, syncedAt: _syncedAt,
      complete: !partial, buildPage: partial ? _buildPage : null, savedAt: Date.now(),
    });
  }

  async function _load() {
    if (typeof DB === 'undefined') return false;
    const [meta, data] = await Promise.all([
      DB.getState(KEY_META).catch(() => null),
      DB.getState(KEY_DATA).catch(() => null),
    ]);
    if (!meta || !data || meta.v !== 1 || data.v !== 1) return false;
    if ((meta.owner || '') !== _owner || (data.owner || '') !== _owner) return false;   // otra cuenta
    if (!Array.isArray(data.ids) || !meta.token) return false;
    // Construcción a medias: solo se reanuda si es reciente (el pageToken de Drive caduca)
    const partial = !meta.complete || !data.complete;
    if (partial && (!meta.buildPage || Date.now() - (meta.savedAt || 0) > 3 * 3600 * 1000)) return false;

    _reset();
    _ids = data.ids; _names = data.names; _size = data.size;
    const n = _ids.length;
    _norm = new Array(n); _pid = new Array(n); _mime = new Array(n);
    for (let i = 0; i < n; i++) _idx.set(_ids[i], i);
    for (let i = 0; i < n; i++) {
      const mt = data.mimes[data.mcol[i]] || '';
      _mime[i] = mt;
      const nm = _names[i] || '';
      _norm[i] = _n(mt === FOLDER ? nm : nm.replace(/\.[^.]+$/, ''));
      const p = data.par[i];
      _pid[i] = typeof p === 'number' ? (_ids[p] || '') : (p || '');
    }
    _ap  = new Map(data.ap  || []);
    _dur = new Map(data.dur || []);
    _token = meta.token; _rootId = meta.rootId || null;
    _builtAt = meta.builtAt || 0; _syncedAt = meta.syncedAt || 0;
    _buildPage = partial ? meta.buildPage : null;
    _ready = !partial;
    _dirty = false;
    return true;
  }

  /* ── Red ── */
  async function _getJSON(url, tries = 3) {
    let lastErr = null;
    for (let t = 0; t < tries; t++) {
      try {
        const res = await Drive._fetch(url);
        return await res.json();
      } catch (e) {
        lastErr = e;
        if (e && e.name === 'AuthError') throw e;
        const st = e && e.status;
        if (st && st !== 429 && st < 500 && st !== 403) throw e;   // 4xx definitivo
        await new Promise(r => setTimeout(r, 1200 * (t + 1) * (t + 1)));
      }
    }
    throw lastErr;
  }

  /* ── Construcción completa ── */
  async function _build(resume = false) {
    if (_building) return;
    _building = true; _error = null;
    _emit();
    try {
      if (!resume) {
        const st = await _getJSON(`${_api()}/changes/startPageToken?supportsAllDrives=true`);
        const rt = await _getJSON(`${_api()}/files/root?fields=id`).catch(() => null);
        _reset();
        _ready = false;
        _token = st.startPageToken; _rootId = (rt && rt.id) || null;
        _buildPage = null; _builtAt = 0;
      }
      let pageToken = _buildPage, pages = 0;
      do {
        const params = new URLSearchParams({
          q: `trashed = false and (mimeType = '${FOLDER}' or mimeType contains 'audio/')`,
          pageSize: '1000',
          fields: `nextPageToken,files(${FIELDS})`,
          supportsAllDrives: 'true',
          includeItemsFromAllDrives: 'true',
        });
        if (pageToken) params.set('pageToken', pageToken);
        const data = await _getJSON(`${_api()}/files?${params}`);
        for (const f of (data.files || [])) _put(f);
        pageToken = data.nextPageToken || null;
        _buildPage = pageToken;
        pages++;
        _emit();
        if (pageToken && pages % 15 === 0) await _persist(true).catch(() => {});
      } while (pageToken);
      _builtAt = Date.now(); _syncedAt = Date.now(); _buildPage = null;
      _ready = true;
      await _persist(false).catch(e => console.warn('[DriveIndex] persist failed', e));
      console.log(`[DriveIndex] built — ${_idx.size} items`);
    } catch (e) {
      // Token de página caducado al reanudar → empezar de cero la próxima vez
      if (resume && e && e.status === 400) { _buildPage = null; _reset(); try { await DB.setState(KEY_META, null); } catch (_) {} }
      _error = (e && e.name) || 'error';
      console.warn('[DriveIndex] build stopped:', e);
    } finally {
      _building = false;
      _emit();
    }
  }

  /** Recorre una carpeta (y sus subcarpetas nuevas) para sumar su contenido al índice. */
  async function _crawl(folderId, budget) {
    const queue = [folderId];
    while (queue.length && budget.n > 0) {
      const id = queue.shift();
      budget.n--;
      let res;
      try { res = await Drive.listFolderAll(id); } catch (_) { continue; }
      for (const f of res.folders) { const known = _idx.has(f.id); _put(f); if (!known) queue.push(f.id); }
      for (const f of res.files) _put(f);
    }
  }

  /* ── Sincronización incremental (Changes API) ── */
  function sync() {
    if (!_ready || _building || !_token) return Promise.resolve(false);
    if (_syncP) return _syncP;
    _syncP = (async () => {
      let changed = 0;
      const startTok = _token;
      const prevSync = _syncedAt;
      const crawl = [];
      try {
        let tok = _token;
        while (tok) {
          const params = new URLSearchParams({
            pageToken: tok, pageSize: '1000', includeRemoved: 'true', spaces: 'drive',
            supportsAllDrives: 'true', includeItemsFromAllDrives: 'true', restrictToMyDrive: 'false',
            fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FIELDS},trashed,createdTime))`,
          });
          const data = await _getJSON(`${_api()}/changes?${params}`);
          for (const c of (data.changes || [])) {
            const f = c.file;
            if (c.removed || !f || f.trashed) { if (_remove(c.fileId, true)) changed++; continue; }
            const isF   = f.mimeType === FOLDER;
            const known = _idx.has(f.id);
            if (_put(f)) changed++;
            // Carpeta que ya existía en Drive pero no en el índice (restaurada de la papelera,
            // recién compartida…): Drive no lista a sus hijos como cambios → se recorre.
            if (isF && !known && f.createdTime && Date.parse(f.createdTime) < prevSync - 120000) crawl.push(f.id);
          }
          if (data.nextPageToken) tok = data.nextPageToken;
          else { _token = data.newStartPageToken || tok; tok = null; }
        }
        if (crawl.length) {
          const budget = { n: 300 };
          for (const id of crawl) await _crawl(id, budget);
          changed++;
        }
        _syncedAt = Date.now(); _error = null;
        if (changed && _dirty) await _persist(false).catch(() => {});
        else if (_token !== startTok || Date.now() - prevSync > 3600 * 1000) await _persistMeta(false).catch(() => {});
        if (changed) console.log(`[DriveIndex] sync — ${changed} change(s), ${_idx.size} items`);
        return changed > 0;
      } catch (e) {
        if (e && e.name === 'AuthError') return false;
        const st = e && e.status;
        if (st === 400 || st === 404 || st === 410) {
          // Token de cambios inválido/caducado → reconstruir
          console.warn('[DriveIndex] change token rejected — rebuilding');
          _syncP = null;
          _ready = false;
          _build(false);
          return false;
        }
        console.warn('[DriveIndex] sync failed:', e);
        return false;
      } finally {
        _syncP = null;
        _emit();
      }
    })();
    _emit();
    return _syncP;
  }

  /** Sincroniza en segundo plano si la última vez fue hace rato. No bloquea. */
  function touch() {
    if (!_ready || _building || _syncP) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    if (Date.now() - _syncedAt > STALE_MS) sync().catch(() => {});
  }

  /** Sincroniza pronto (tras un cambio hecho desde la app). */
  function syncSoon(ms = 4000) {
    clearTimeout(_syncTimer);
    _syncTimer = setTimeout(() => { if (_ready) sync().catch(() => {}); }, ms);
  }

  /**
   * Arranca el índice: lo carga de IndexedDB y sincroniza; si no existe, lo construye.
   * @param {{ owner?: string, getRoot?: Function }} opts
   */
  let _startP = null;
  function start(opts = {}) {
    if (opts.getRoot) _rootGetter = opts.getRoot;
    const owner = (opts.owner || '').toLowerCase();
    if (_startP) return _startP;                       // carga en curso
    if (_started && owner === _owner) {
      if (_ready) touch(); else if (!_building) _build(!!_buildPage);
      return Promise.resolve();
    }
    _started = true; _owner = owner;
    _ready = false;
    _startP = (async () => {
      try {
        const ok = await _load();
        if (ok && _ready) { _emit(); sync().catch(() => {}); return; }
        if (ok && _buildPage) { _build(true); return; }
      } catch (e) { console.warn('[DriveIndex] load failed', e); }
      _build(false);
    })().finally(() => { _startP = null; });
    return _startP;
  }

  /** Borra el índice y lo construye de nuevo. */
  async function rebuild() {
    if (_building) return;
    _ready = false; _buildPage = null;
    await _build(false);
  }

  /* ── Consultas ── */
  function isReady() { return _ready; }

  function _item(i, pathNorm) {
    const id = _ids[i];
    const it = Drive._normalizeItem({
      id, name: _names[i], mimeType: _mime[i], size: _size[i],
      parents: _pid[i] ? [_pid[i]] : [],
      appProperties: _ap.get(id) || null,
      videoMediaMetadata: _dur.has(id) ? { durationMillis: _dur.get(id) } : undefined,
    });
    if (pathNorm) it._idxPath = pathNorm;
    return it;
  }

  const _P_TOP = { s: '', u: true };
  const _P_OUT = { s: '', u: false };

  /** Ruta normalizada (nombres de las carpetas padre) y si cuelga de `stop`. */
  function _pinfo(pid, stop, depth) {
    if (stop && pid === stop) return _P_TOP;
    if (!pid) return stop ? _P_OUT : _P_TOP;
    let c = _pc.get(pid);
    if (c) return c;
    const i = _idx.get(pid);
    if (i === undefined || depth > 40) c = stop ? _P_OUT : _P_TOP;
    else {
      const up = _pinfo(_pid[i], stop, depth + 1);
      c = { s: up.s ? up.s + ' ' + _norm[i] : _norm[i], u: up.u };
    }
    _pc.set(pid, c);
    return c;
  }

  function _stopFor(rootId) {
    let stop = rootId === undefined || rootId === null ? _rootGetter() : rootId;
    if (!stop || stop === 'root' || stop === _rootId) stop = null;
    // Raíz configurada que el índice no conoce (p. ej. carpeta fuera de alcance): sin filtro
    if (stop && !_idx.has(stop)) stop = null;
    if (_pcStop !== stop) { _pc.clear(); _pcStop = stop; }
    return stop;
  }

  /** Distancia de edición acotada (devuelve > max si la supera). */
  function _lev(a, b, max) {
    const la = a.length, lb = b.length;
    if (Math.abs(la - lb) > max) return max + 1;
    let prev = new Array(lb + 1), cur = new Array(lb + 1);
    for (let j = 0; j <= lb; j++) prev[j] = j;
    for (let i = 1; i <= la; i++) {
      cur[0] = i;
      let rowMin = cur[0];
      const ca = a.charCodeAt(i - 1);
      for (let j = 1; j <= lb; j++) {
        const v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (ca === b.charCodeAt(j - 1) ? 0 : 1));
        cur[j] = v; if (v < rowMin) rowMin = v;
      }
      if (rowMin > max) return max + 1;
      const t = prev; prev = cur; cur = t;
    }
    return prev[lb];
  }

  /**
   * Busca en el índice. Cada palabra debe aparecer en el nombre del elemento o en
   * el de alguna de sus carpetas padre (por debajo de la raíz). Sin acentos.
   * Devuelve la misma forma que Drive.searchFiles: { folders, files, nextPageToken }.
   */
  function search(term, rootId) {
    const q = _n(term).trim().replace(/\s+/g, ' ');
    const words = q.split(' ').filter(Boolean);
    const out = { folders: [], files: [], nextPageToken: null };
    if (!words.length) return out;
    const stop = _stopFor(rootId);
    const nW = words.length;

    // [tier A: todas las palabras en el nombre] [B: parte en el nombre] [C: solo en las carpetas]
    const fo = [[], [], []], fi = [[], [], []];
    for (let i = 0; i < _ids.length; i++) {
      if (_ids[i] === null) continue;
      const nm = _norm[i];
      let inName = 0;
      for (let w = 0; w < nW; w++) if (nm.indexOf(words[w]) !== -1) inName++;
      const pi = _pinfo(_pid[i], stop, 0);
      if (!pi.u) continue;
      let tier;
      if (inName === nW) tier = 0;
      else {
        if (!pi.s) continue;
        let ok = true;
        for (let w = 0; w < nW; w++) {
          if (nm.indexOf(words[w]) === -1 && pi.s.indexOf(words[w]) === -1) { ok = false; break; }
        }
        if (!ok) continue;
        tier = inName > 0 ? 1 : 2;
      }
      (_mime[i] === FOLDER ? fo : fi)[tier].push(i);
    }

    let total = fo[0].length + fo[1].length + fo[2].length + fi[0].length + fi[1].length + fi[2].length;

    // Sin resultados exactos → tolerancia a errores de tipeo (1 letra; 2 en palabras largas)
    if (!total) {
      const fuzzyW = words.map(w => ({ w, max: w.length >= 8 ? 2 : (w.length >= 4 ? 1 : 0) }));
      for (let i = 0; i < _ids.length; i++) {
        if (_ids[i] === null) continue;
        const pi = _pinfo(_pid[i], stop, 0);
        if (!pi.u) continue;
        const hay = _norm[i] + (pi.s ? ' ' + pi.s : '');
        let hw = null, ok = true;
        for (const { w, max } of fuzzyW) {
          if (hay.indexOf(w) !== -1) continue;
          if (!max) { ok = false; break; }
          if (!hw) hw = hay.split(/[\s\-_.,()\[\]]+/);
          let hit = false;
          for (const h of hw) { if (h && _lev(w, h, max) <= max) { hit = true; break; } }
          if (!hit) { ok = false; break; }
        }
        if (ok) (_mime[i] === FOLDER ? fo : fi)[1].push(i);
      }
    }

    const rank = (i) => {
      const nm = _norm[i];
      if (nm === q) return 0;
      if (nm.startsWith(q)) return 1;
      if (nm.indexOf(' ' + q) !== -1) return 2;
      return 3;
    };
    const pick = (tiers, max) => {
      const res = [];
      for (let t = 0; t < 3 && res.length < max; t++) {
        let arr = tiers[t];
        if (!arr.length) continue;
        if (arr.length <= 20000) {
          const keyed = arr.map(i => ({ i, r: t === 0 ? rank(i) : 3, n: _norm[i] }));
          keyed.sort((a, b) => (a.r - b.r) || (a.n < b.n ? -1 : a.n > b.n ? 1 : 0));
          arr = keyed.map(k => k.i);
        }
        for (const i of arr) { if (res.length >= max) break; res.push(i); }
      }
      return res;
    };
    out.folders = pick(fo, MAX_FOLDERS).map(i => _item(i, _pinfo(_pid[i], stop, 0).s));
    out.files   = pick(fi, MAX_FILES).map(i => _item(i, _pinfo(_pid[i], stop, 0).s));
    return out;
  }

  /** Contenido directo de una carpeta según el índice, o null si no la conoce. */
  function listFolder(folderId) {
    if (!_ready || !folderId) return null;
    let id = folderId;
    if (id === 'root') { if (!_rootId) return null; id = _rootId; }
    else if (!_idx.has(id) && id !== _rootId) return null;
    const kids = _childMap().get(id) || [];
    const folders = [], files = [];
    for (const i of kids) {
      if (_ids[i] === null) continue;
      (_mime[i] === FOLDER ? folders : files).push(_item(i));
    }
    const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    folders.sort(byName); files.sort(byName);
    return { folders, files };
  }

  /** { id, name, parents, mimeType } de una carpeta/archivo del índice, o null. */
  function getInfo(id) {
    if (!_ready) return null;
    const i = _idx.get(id);
    if (i === undefined) return null;
    return _item(i);
  }

  /** true/false si el elemento (o carpeta) cuelga de rootId; undefined si el índice no lo conoce. */
  function isUnder(id, rootId) {
    if (!_ready || !id) return undefined;
    if (!rootId || rootId === 'root' || rootId === _rootId) return true;
    if (id === rootId) return true;
    if (!_idx.has(rootId)) return undefined;
    let cur = id;
    for (let d = 0; d < 40 && cur; d++) {
      if (cur === rootId) return true;
      const i = _idx.get(cur);
      if (i === undefined) return d === 0 ? undefined : false;
      cur = _pid[i];
    }
    return false;
  }

  /** Ajusta el índice al listado fresco de una carpeta que Drive acaba de devolver. */
  function reconcileFolder(folderId, folders, files) {
    if (!_ready || !folderId) return;
    let id = folderId;
    if (id === 'root') { if (!_rootId) return; id = _rootId; }
    if (!_idx.has(id) && id !== _rootId) return;
    const seen = new Set();
    let changed = false;
    for (const f of [...(folders || []), ...(files || [])]) {
      seen.add(f.id);
      // El listado es "hijos de id": si el item no trae parents, se asume esta carpeta
      const raw = (f.parents && f.parents.length) ? f : { ...f, parents: [id] };
      if (_put(raw)) changed = true;
    }
    const kids = (_childMap().get(id) || []).slice();
    for (const i of kids) {
      const kid = _ids[i];
      if (kid !== null && !seen.has(kid)) { if (_remove(kid, true)) changed = true; }
    }
    if (changed) _schedulePersist();
  }

  let _persistTimer = null;
  function _schedulePersist() {
    clearTimeout(_persistTimer);
    _persistTimer = setTimeout(() => { if (_ready && _dirty && !_building) _persist(false).catch(() => {}); }, 20000);
  }

  /** La app movió algo a la papelera: quitarlo ya del índice (sin esperar al sync). */
  function removeLocal(id) {
    if (!_ready) return;
    if (_remove(id, true)) _schedulePersist();
  }

  function onStatus(cb) { _listeners.add(cb); return () => _listeners.delete(cb); }

  return {
    start, rebuild, sync, touch, syncSoon,
    isReady, status, onStatus,
    search, listFolder, getInfo, isUnder,
    reconcileFolder, removeLocal,
    /** Cambia cada vez que cambia el contenido del índice (para invalidar cachés). */
    gen: () => _lastChange,
  };
})();
