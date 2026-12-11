/*
 * Photobooth kiosk — storage.
 *
 * 1. Captures folder
 *    a) Server save (api/save.php, needs PHP, e.g. XAMPP Apache): the strip is
 *       uploaded to the PC and written into Captures. Works from ANY device
 *       that opens the booth (tablet, second PC) and needs no setup. Used
 *       whenever api/save.php answers.
 *    b) File System Access API (Chrome / Edge on the PC itself, static servers
 *       without PHP): the operator picks the project's Captures folder once. The directory
 *    handle is kept in IndexedDB (localStorage cannot hold a handle) and every
 *    finished strip is written there as strip-YYYYMMDD-HHMMSS-xxxx.png, where
 *    the static server can hand it to phones via view.html.
 *    Browsers without the API fall back to a normal download.
 *    c) Google Drive only (static hosting such as GitHub Pages, where PHP does
 *       not run): when CONFIG.DRIVE_SCRIPT_URL is set, every strip and video is
 *       sent straight from the browser to the Apps Script web app
 *       (google-drive/Code.gs) and the QR codes open the Drive copy. Nothing
 *       is kept on the device unless an upload fails (then it is downloaded).
 *
 * 2. localStorage key "photobooth.strips"
 *    Small history records { id, filename, createdAt, filter, frameId, thumb,
 *    savedTo }, newest first, capped at CONFIG.MAX_LOCAL_RECORDS. These feed the
 *    "featured strips" window and the operator gallery.
 *
 * Exposed as window.BoothStorage (window.Storage is a built-in browser class).
 */
(function () {
  'use strict';

  const LS_KEY = 'photobooth.strips';
  const DB_NAME = 'photobooth';
  const DB_STORE = 'handles';
  const HANDLE_KEY = 'captures';
  const RW = { mode: 'readwrite' };

  const SAVE_API = 'api/save.php';

  let dirHandle = null;
  /** 'server' | 'drive' | 'ready' | 'needs-setup' | 'needs-permission' | 'unsupported' */
  let status = 'needs-setup';

  /* ---------------------------------------------------- server save */

  /** Does api/save.php answer and can it write into Captures? */
  async function probeServer() {
    try {
      const res = await fetch(SAVE_API, { cache: 'no-store' });
      if (!res.ok) return false;
      const data = await res.json();
      return !!(data && data.ok && data.writable);
    } catch (e) {
      return false; // static server without PHP: api/save.php is served as text or 404
    }
  }

  async function uploadStrip(blob, filename) {
    const res = await fetch(SAVE_API + '?name=' + encodeURIComponent(filename), {
      method: 'POST',
      headers: { 'Content-Type': (blob.type || 'application/octet-stream').split(';')[0] },
      body: blob
    });
    let data = null;
    try { data = await res.json(); } catch (e) { /* not JSON */ }
    if (!res.ok || !data || !data.ok) {
      throw new Error((data && data.error) || 'HTTP ' + res.status);
    }
  }

  /* ------------------------------------------------------ IndexedDB */

  function openDb() {
    return new Promise(function (resolve, reject) {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function () { req.result.createObjectStore(DB_STORE); };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  function idbRequest(mode, fn) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        const tx = db.transaction(DB_STORE, mode);
        const req = fn(tx.objectStore(DB_STORE));
        tx.oncomplete = function () { db.close(); resolve(req.result); };
        tx.onerror = function () { db.close(); reject(tx.error); };
        tx.onabort = function () { db.close(); reject(tx.error); };
      });
    });
  }

  const idbGet = (key) => idbRequest('readonly', (s) => s.get(key));
  const idbSet = (key, val) => idbRequest('readwrite', (s) => s.put(val, key));

  /* ------------------------------------------------- Captures folder */

  function isSupported() {
    return typeof window.showDirectoryPicker === 'function' && window.isSecureContext;
  }

  /** Load the saved handle and find out what the operator needs to do. */
  async function init() {
    if (await probeServer()) {
      status = 'server';
      return status;
    }
    if (driveDirect()) {
      status = 'drive'; // static website: Google Drive is the storage
      return status;
    }
    if (!isSupported()) {
      status = 'unsupported';
      return status;
    }
    try {
      dirHandle = (await idbGet(HANDLE_KEY)) || null;
    } catch (e) {
      console.warn('[storage] could not read the saved folder handle:', e);
      dirHandle = null;
    }
    if (!dirHandle) {
      status = 'needs-setup';
      return status;
    }
    try {
      const perm = await dirHandle.queryPermission(RW);
      status = perm === 'granted' ? 'ready' : 'needs-permission';
    } catch (e) {
      console.warn('[storage] permission check failed:', e);
      status = 'needs-permission';
    }
    return status;
  }

  /**
   * Write a tiny probe file and fetch it back over HTTP. Proves the picked
   * folder really is the Captures folder the static server is serving.
   */
  async function verifyServed(handle) {
    const name = 'probe-' + Math.random().toString(36).slice(2, 10) + '.txt';
    try {
      const fh = await handle.getFileHandle(name, { create: true });
      const w = await fh.createWritable();
      await w.write('photobooth folder check');
      await w.close();
      const res = await fetch(CONFIG.CAPTURES_DIR + '/' + name + '?t=' + Date.now(), { cache: 'no-store' });
      return res.ok;
    } catch (e) {
      return false;
    } finally {
      try { await handle.removeEntry(name); } catch (e) { /* already gone */ }
    }
  }

  /**
   * Show the folder picker. Must be called from a click.
   * @returns {Promise<{ok:boolean, code?:string, handle?:FileSystemDirectoryHandle, served?:boolean, name?:string, error?:string}>}
   */
  async function pickFolder() {
    let handle;
    try {
      handle = await window.showDirectoryPicker({ id: 'photobooth-captures', mode: 'readwrite' });
    } catch (e) {
      if (e && e.name === 'AbortError') return { ok: false, code: 'cancelled' };
      return { ok: false, code: 'error', error: (e && e.message) || String(e) };
    }
    if (handle.name !== CONFIG.CAPTURES_DIR) {
      return { ok: false, code: 'wrong-name', name: handle.name };
    }
    let perm = await handle.queryPermission(RW);
    if (perm !== 'granted') perm = await handle.requestPermission(RW);
    if (perm !== 'granted') return { ok: false, code: 'denied' };
    const served = await verifyServed(handle);
    return { ok: true, handle: handle, served: served };
  }

  /** Remember a picked folder for every future session. */
  async function useFolder(handle) {
    dirHandle = handle;
    status = 'ready';
    try {
      await idbSet(HANDLE_KEY, handle);
    } catch (e) {
      console.warn('[storage] could not persist the folder handle:', e);
    }
  }

  /** Re-grant access after a browser restart. Must be called from a click. */
  async function reconnect() {
    if (!dirHandle) return false;
    try {
      const perm = await dirHandle.requestPermission(RW);
      status = perm === 'granted' ? 'ready' : 'needs-permission';
    } catch (e) {
      console.warn('[storage] reconnect failed:', e);
      status = 'needs-permission';
    }
    return status === 'ready';
  }

  /** strip-YYYYMMDD-HHMMSS-xxxx.png */
  function makeFilename(date) {
    const d = date || new Date();
    const p = (n) => String(n).padStart(2, '0');
    const rand = Math.random().toString(36).slice(2, 6).padEnd(4, '0');
    return 'strip-' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' +
      p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds()) + '-' + rand + '.png';
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
  }

  /**
   * Save a finished strip. Uploads it to the PC (api/save.php) or writes into
   * the picked Captures folder when possible, otherwise downloads it with the
   * same name.
   * @returns {Promise<{ok:boolean, savedTo:'captures'|'download', filename:string, reason?:string}>}
   */
  async function saveStrip(blob, filename) {
    if (status === 'drive') {
      // uploaded to Google Drive by cloudUpload() right after (downloaded if that fails)
      return { ok: true, savedTo: 'drive', filename: filename };
    }
    let reason = status === 'unsupported' ? 'unsupported' : 'not-set-up';
    if (status === 'server') {
      try {
        await uploadStrip(blob, filename);
        return { ok: true, savedTo: 'captures', filename: filename };
      } catch (e) {
        console.warn('[storage] uploading to the PC failed:', e);
        reason = 'upload-error';
      }
    }
    if (dirHandle) {
      try {
        let perm = await dirHandle.queryPermission(RW);
        if (perm !== 'granted') {
          // Works while the click that started printing still counts as a user gesture.
          try { perm = await dirHandle.requestPermission(RW); } catch (e) { /* no gesture left */ }
        }
        if (perm === 'granted') {
          const fh = await dirHandle.getFileHandle(filename, { create: true });
          const w = await fh.createWritable();
          await w.write(blob);
          await w.close();
          status = 'ready';
          return { ok: true, savedTo: 'captures', filename: filename };
        }
        status = 'needs-permission';
        reason = 'permission';
      } catch (e) {
        console.warn('[storage] writing to Captures failed, downloading instead:', e);
        reason = 'write-error';
      }
    }
    downloadBlob(blob, filename);
    return { ok: false, savedTo: 'download', filename: filename, reason: reason };
  }

  /**
   * URLs of the newest strips in the Captures folder, newest first.
   * Reads the folder directly when it is connected; otherwise reads the
   * static server's directory listing of /Captures/ (Python http.server,
   * Live Server and XAMPP Apache all provide one). File names start with the
   * timestamp, so sorting by name sorts by time.
   */
  async function listCaptures(limit) {
    const re = /^strip-[\w-]+\.png$/;
    let names = [];
    if (status === 'drive') {
      return listDrive(limit || 4);
    }
    if (status === 'server') {
      try {
        const res = await fetch(SAVE_API, { cache: 'no-store' });
        const data = await res.json();
        names = (data && Array.isArray(data.files) ? data.files : []).filter((n) => re.test(n));
      } catch (e) {
        names = [];
      }
    } else if (dirHandle && status === 'ready') {
      try {
        for await (const entry of dirHandle.values()) {
          if (entry.kind === 'file' && re.test(entry.name)) names.push(entry.name);
        }
      } catch (e) {
        console.warn('[storage] could not list the Captures folder:', e);
        names = [];
      }
    } else {
      try {
        const res = await fetch(CONFIG.CAPTURES_DIR + '/', { cache: 'no-store' });
        if (res.ok) {
          const html = await res.text();
          const found = html.match(/strip-[\w-]+\.png/g) || [];
          names = Array.from(new Set(found)).filter((n) => re.test(n));
        }
      } catch (e) {
        names = []; // server offline or no listing: show placeholders
      }
    }
    names.sort().reverse();
    return names.slice(0, limit || 4).map((n) => CONFIG.CAPTURES_DIR + '/' + encodeURIComponent(n));
  }

  /* ---------------------------------------------------- localStorage */

  function getRecords() {
    try {
      const list = JSON.parse(localStorage.getItem(LS_KEY) || '[]');
      return Array.isArray(list) ? list : [];
    } catch (e) {
      console.warn('[storage] strip history was unreadable and has been ignored:', e);
      return [];
    }
  }

  function isQuotaError(e) {
    return !!e && (e.name === 'QuotaExceededError' || e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      e.code === 22 || e.code === 1014);
  }

  /** Add a record (newest first). Drops the oldest records while storage is full. */
  function addRecord(rec) {
    const max = CONFIG.MAX_LOCAL_RECORDS || 30;
    const list = [rec].concat(getRecords().filter((r) => r.id !== rec.id)).slice(0, max);
    while (list.length) {
      try {
        localStorage.setItem(LS_KEY, JSON.stringify(list));
        return true;
      } catch (e) {
        if (isQuotaError(e) && list.length > 1) {
          list.pop(); // drop the oldest and retry
          continue;
        }
        console.warn('[storage] could not save the strip history:', e);
        return false;
      }
    }
    return false;
  }

  /** Change fields of a stored record in place (keeps its position). */
  function updateRecord(id, patch) {
    const list = getRecords();
    const rec = list.find((r) => r.id === id);
    if (!rec) return false;
    Object.assign(rec, patch);
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(list));
      return true;
    } catch (e) {
      console.warn('[storage] could not update the strip history:', e);
      return false;
    }
  }

  /* ---------- Google Drive copy (api/cloud.php, or straight from the browser) ---------- */

  const CLOUD_API = 'api/cloud.php';
  let cloudProbe = null;

  /** Drive web app set in config.js (needed on static hosting like GitHub Pages). */
  function driveDirect() {
    return typeof CONFIG.DRIVE_SCRIPT_URL === 'string' &&
      /^https?:\/\/\S+$/.test(CONFIG.DRIVE_SCRIPT_URL.trim()) && !!CONFIG.DRIVE_TOKEN;
  }

  function driveUrl(query) {
    const base = CONFIG.DRIVE_SCRIPT_URL.trim();
    return base + (base.indexOf('?') === -1 ? '?' : '&') + query;
  }

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      const r = new FileReader();
      r.onload = function () { resolve(String(r.result).slice(String(r.result).indexOf(',') + 1)); };
      r.onerror = function () { reject(r.error); };
      r.readAsDataURL(blob);
    });
  }

  function driveViewUrl(id) {
    return 'https://drive.google.com/file/d/' + encodeURIComponent(id) + '/view?usp=sharing';
  }

  /** Newest strips in the Drive folder, as picture URLs for the featured strips. */
  async function listDrive(limit) {
    try {
      const res = await fetch(driveUrl('action=list&limit=' + limit), { cache: 'no-store' });
      const data = await res.json();
      if (!data || !data.ok || !Array.isArray(data.files)) return [];
      return data.files.slice(0, limit).map(function (f) {
        return 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(f.id) + '&sz=w600';
      });
    } catch (e) {
      console.warn('[storage] could not list the Drive folder:', e);
      return [];
    }
  }

  /** POST the file to the Apps Script web app (plain-text body: no CORS preflight). */
  async function driveUpload(blob, filename, signal) {
    const body = JSON.stringify({ token: CONFIG.DRIVE_TOKEN, name: filename, data: await blobToBase64(blob) });
    const res = await fetch(CONFIG.DRIVE_SCRIPT_URL.trim(), {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: body,
      redirect: 'follow',
      signal: signal
    });
    let data = null;
    try { data = await res.json(); } catch (e) { /* not JSON */ }
    if (data && data.ok && /^[\w-]{10,200}$/.test(String(data.id || ''))) {
      return { ok: true, url: driveViewUrl(data.id) };
    }
    return { ok: false, error: (data && data.error) || 'Google answered HTTP ' + res.status };
  }

  /** True when strips get a Google Drive copy (api/cloud.php set up, or drive mode). */
  function cloudEnabled() {
    if (status === 'drive') return Promise.resolve(true);
    if (!cloudProbe) {
      cloudProbe = fetch(CLOUD_API, { cache: 'no-store' })
        .then(function (r) { return r.ok ? r.json() : null; })
        .then(function (d) { return !!(d && d.enabled); })
        .catch(function () { return false; });
    }
    return cloudProbe;
  }

  /**
   * Copy a file to Google Drive: through api/cloud.php (the file is already in
   * Captures), or in drive mode straight from the browser. In drive mode a
   * failed upload downloads the file on this device, so it is never lost.
   * @param {string} filename
   * @param {Blob} [blob]  the file itself (needed in drive mode)
   * @returns {Promise<{ok: boolean, url?: string, error?: string, downloaded?: boolean}>}
   */
  async function cloudUpload(filename, blob, timeoutMs) {
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(function () { ctrl.abort(); }, timeoutMs || 120000) : null;
    if (status === 'drive') {
      let r;
      try {
        r = await driveUpload(blob, filename, ctrl ? ctrl.signal : undefined);
      } catch (e) {
        r = { ok: false, error: e.name === 'AbortError' ? 'the upload took too long' : (e.message || String(e)) };
      } finally {
        clearTimeout(timer);
      }
      if (!r.ok && blob) {
        downloadBlob(blob, filename);
        r.downloaded = true;
      }
      return r;
    }
    try {
      const res = await fetch(CLOUD_API + '?name=' + encodeURIComponent(filename), {
        method: 'POST',
        cache: 'no-store',
        signal: ctrl ? ctrl.signal : undefined
      });
      let data = null;
      try { data = await res.json(); } catch (e) { /* not JSON */ }
      if (res.ok && data && data.ok && data.url) return { ok: true, url: data.url };
      return { ok: false, error: (data && data.error) || 'HTTP ' + res.status };
    } catch (e) {
      return { ok: false, error: e.name === 'AbortError' ? 'the upload took too long' : e.message };
    } finally {
      clearTimeout(timer);
    }
  }

  window.BoothStorage = {
    init: init,
    isSupported: isSupported,
    getStatus: function () { return status; },
    pickFolder: pickFolder,
    useFolder: useFolder,
    reconnect: reconnect,
    makeFilename: makeFilename,
    saveStrip: saveStrip,
    listCaptures: listCaptures,
    getRecords: getRecords,
    addRecord: addRecord,
    cloudEnabled: cloudEnabled,
    cloudUpload: cloudUpload,
    updateRecord: updateRecord
  };
})();
