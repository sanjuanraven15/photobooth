/*
 * Photobooth → Google Drive uploader (Google Apps Script web app).
 *
 * Paste this whole file into your project at https://script.google.com,
 * replace PASTE-THE-TOKEN-HERE with the token (DRIVE_TOKEN in js/config.js),
 * then Deploy (Execute as: Me, Who has access: Anyone). After every change:
 * Deploy → Manage deployments → Edit → Version: New version → Deploy.
 * Full steps: README.md, "Phones on any network: Google Drive".
 *
 * The booth (GitHub Pages, or the PC through api/cloud.php) sends each strip
 * (PNG) and video (MP4/WebM) here. It is saved in the Drive folder below,
 * which is shared "anyone with the link can view", so the QR code opens it
 * on any phone, on any network. GET ?action=list gives the newest strips for
 * the "featured strips" on the booth's start screen.
 *
 * On a public website the booth's code (and so this URL and the token) can be
 * read by anyone, so this script only accepts real PNG / MP4 / WebM files
 * named like booth strips, up to MAX_MB, and at most MAX_UPLOADS_PER_10_MIN.
 */

const TOKEN = 'PASTE-THE-TOKEN-HERE';  // must equal DRIVE_TOKEN in js/config.js
const FOLDER_ID = '1Mk7SWeSWapF9drQDgP0UkJpb1L-Odiz0'; // Drive folder for the captures (from its link: …/folders/<ID>)
const FOLDER_NAME = 'Photobooth Captures';   // used only when FOLDER_ID is empty

const MAX_MB = 40;                    // a strip is ~1-3 MB, a video ~3-8 MB
const MAX_UPLOADS_PER_10_MIN = 60;    // one session = 2 uploads (photo + video)

const NAME_RE = /^strip-[A-Za-z0-9_-]{1,60}\.(png|mp4|webm)$/;
const TYPES = { png: 'image/png', mp4: 'video/mp4', webm: 'video/webm' };

function doGet(e) {
  const p = (e && e.parameter) || {};
  if (p.action === 'list') {
    try {
      return reply({ ok: true, files: listStrips(Math.min(Number(p.limit) || 4, 12)) });
    } catch (err) {
      return reply({ ok: false, error: String(err && err.message || err) });
    }
  }
  return reply({ ok: true, app: 'photobooth-drive' });
}

function doPost(e) {
  try {
    const req = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (!TOKEN || TOKEN === 'PASTE-THE-TOKEN-HERE' || req.token !== TOKEN) {
      return reply({ ok: false, error: 'Wrong token.' });
    }
    const name = String(req.name || '');
    if (!NAME_RE.test(name)) return reply({ ok: false, error: 'Bad file name.' });
    const ext = name.split('.').pop();
    const data = String(req.data || '');
    if (!data || data.length > MAX_MB * 1024 * 1024 * 4 / 3 + 4) {
      return reply({ ok: false, error: 'The file is empty or larger than ' + MAX_MB + ' MB.' });
    }
    if (!underRateLimit()) return reply({ ok: false, error: 'Too many uploads, try again in a few minutes.' });

    const bytes = Utilities.base64Decode(data);
    if (!looksLike(ext, bytes)) return reply({ ok: false, error: 'The file is not a real ' + ext.toUpperCase() + '.' });

    const folder = getFolder();
    const same = folder.getFilesByName(name);          // a retry: keep the first upload
    const file = same.hasNext() ? same.next() : folder.createFile(Utilities.newBlob(bytes, TYPES[ext], name));
    // Files inherit the folder's sharing: share the folder "Anyone with the link → Viewer".
    // Sharing each file as well is only a fallback; some accounts are not allowed
    // to do it ("Access denied: DriveApp"), and the upload still counts.
    try {
      const access = file.getSharingAccess();
      if (access !== DriveApp.Access.ANYONE_WITH_LINK && access !== DriveApp.Access.ANYONE) {
        file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      }
    } catch (shareErr) {
      console.warn('Could not share ' + name + ' by itself (the folder sharing applies): ' + shareErr);
    }
    return reply({ ok: true, id: file.getId() });
  } catch (err) {
    return reply({ ok: false, error: String(err && err.message || err) });
  }
}

/** Check the first bytes: PNG signature, MP4 "ftyp" box, WebM/EBML header. */
function looksLike(ext, b) {
  const at = function (i) { return (b[i] + 256) % 256; };
  if (b.length < 12) return false;
  if (ext === 'png') {
    return [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every(function (v, i) { return at(i) === v; });
  }
  if (ext === 'mp4') return at(4) === 0x66 && at(5) === 0x74 && at(6) === 0x79 && at(7) === 0x70;
  if (ext === 'webm') return at(0) === 0x1a && at(1) === 0x45 && at(2) === 0xdf && at(3) === 0xa3;
  return false;
}

/** At most MAX_UPLOADS_PER_10_MIN uploads in the current 10-minute window. */
function underRateLimit() {
  const cache = CacheService.getScriptCache();
  const key = 'uploads-' + Math.floor(Date.now() / 600000);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const n = Number(cache.get(key) || 0) + 1;
    cache.put(key, String(n), 700);
    return n <= MAX_UPLOADS_PER_10_MIN;
  } finally {
    lock.releaseLock();
  }
}

/** Newest strip PNGs in the folder (names start with the date and time). */
function listStrips(limit) {
  const it = getFolder().getFilesByType(MimeType.PNG);
  const all = [];
  while (it.hasNext()) {
    const f = it.next();
    const name = f.getName();
    if (/^strip-[A-Za-z0-9_-]{1,60}\.png$/.test(name) && !f.isTrashed()) all.push({ id: f.getId(), name: name });
  }
  all.sort(function (a, b) { return a.name < b.name ? 1 : a.name > b.name ? -1 : 0; });
  return all.slice(0, limit);
}

function getFolder() {
  if (FOLDER_ID) return DriveApp.getFolderById(FOLDER_ID);
  const lock = LockService.getScriptLock();
  lock.waitLock(20000); // two uploads at once must not create two folders
  try {
    const props = PropertiesService.getScriptProperties();
    const id = props.getProperty('folderId');
    if (id) {
      try {
        const f = DriveApp.getFolderById(id);
        if (!f.isTrashed()) return f;
      } catch (e) { /* deleted: make a new one */ }
    }
    const folder = DriveApp.createFolder(FOLDER_NAME);
    props.setProperty('folderId', folder.getId());
    return folder;
  } finally {
    lock.releaseLock();
  }
}

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** Run this once from the editor (▶ Run) to grant Drive access before deploying. */
function authorize() {
  Logger.log('Drive folder: ' + getFolder().getUrl());
  Logger.log('Newest strips: ' + JSON.stringify(listStrips(4)));
}
