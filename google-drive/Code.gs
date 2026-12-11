/*
 * Photobooth → Google Drive uploader (Google Apps Script web app).
 *
 * Paste this whole file into a new project at https://script.google.com,
 * replace PASTE-THE-TOKEN-HERE with the token from api/cloud-config.php,
 * then Deploy → New deployment → Web app (Execute as: Me, Who has access:
 * Anyone). Full steps: README.md, "Google Drive (QR codes from anywhere)".
 *
 * The booth PC sends each strip (PNG) and video (MP4/WebM) here. It is saved
 * in the Drive folder "Photobooth Captures" and shared as "anyone with the
 * link can view", so the QR code opens it on any phone, on any network.
 */

const TOKEN = 'PASTE-THE-TOKEN-HERE';  // must equal 'token' in api/cloud-config.php
const FOLDER_ID = '1Mk7SWeSWapF9drQDgP0UkJpb1L-Odiz0'; // Drive folder for the captures (from its link: …/folders/<ID>)
const FOLDER_NAME = 'Photobooth Captures';

const NAME_RE = /^strip-[A-Za-z0-9_-]{1,60}\.(png|mp4|webm)$/;
const TYPES = { png: 'image/png', mp4: 'video/mp4', webm: 'video/webm' };

function doGet() {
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
    const type = TYPES[name.split('.').pop()];
    const bytes = Utilities.base64Decode(String(req.data || ''));
    if (!bytes.length) return reply({ ok: false, error: 'The file is empty.' });

    const folder = getFolder();
    const same = folder.getFilesByName(name);          // a retry: keep the first upload
    const file = same.hasNext() ? same.next() : folder.createFile(Utilities.newBlob(bytes, type, name));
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
}
