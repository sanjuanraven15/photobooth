/*
 * Photobooth kiosk — configuration.
 *
 * This is the only file you normally need to edit. It is loaded by both the
 * kiosk (index.html) and the phone page (view.html) as a classic script, so
 * CONFIG becomes a global (note: a const global, so use CONFIG, not window.CONFIG).
 */
const CONFIG = {
  // Base URL that PHONES use to reach this PC on the local Wi-Fi.
  // Find the PC's IPv4 address with `ipconfig`. Examples:
  //   Python / Live Server on port 5500 : 'http://192.168.1.50:5500'
  //   XAMPP Apache (htdocs/photobooth)  : 'http://192.168.1.50/photobooth'
  PUBLIC_BASE_URL: 'http://10.10.100.105/photobooth', // PC's LAN IP, used for QR codes

  // Folder inside the project where finished strips are written
  // (C:\xampp\htdocs\photobooth\Captures). Must match the folder picked in
  // the one-time operator setup.
  CAPTURES_DIR: 'Captures',

  SHOTS: 4,                 // photos per session (the strip has 4 slots)
  FIRST_COUNTDOWN_SECONDS: 5, // countdown before the 1st photo (time to get ready)
  COUNTDOWN_SECONDS: 3,     // countdown before photos 2, 3 and 4
  REVIEW_SECONDS: 2,        // the 4 photos are shown this long, then printing starts by itself
  VIDEO: true,              // also make a moving strip (MP4) of every countdown, in fast-forward
  VIDEO_SPEED: 3,           // fast-forward: 3 = the countdowns play three times faster
  VIDEO_SECONDS: 6,         // length of the video file (the clips loop until then)
  DELIVERY_SECONDS: 4,      // "PHOTOS DELIVERED HERE IN N SECONDS"
  MAX_LOCAL_RECORDS: 30,    // strip history kept in localStorage (operator gallery)
  IDLE_RESET_SECONDS: 10,   // back to the "enter" screen after this much inactivity
  QR_IDLE_SECONDS: 60,      // longer while the QR code is open, so guests can scan it

  // Google Drive (google-drive/Code.gs web app). Needed on GitHub Pages / any
  // static website: the browser uploads every strip and video there and the
  // QR codes open the Drive copy. Leave DRIVE_SCRIPT_URL empty to switch it off.
  //   DRIVE_SCRIPT_URL: the Web app URL ending in /exec
  //   DRIVE_TOKEN:      the same value as TOKEN in the Apps Script
  // On a public website these two values can be read by anyone; the script
  // only accepts real booth photos/videos, so the worst case is junk strips.
  DRIVE_SCRIPT_URL: 'https://script.google.com/macros/s/AKfycbzxqE4d2qL4a6Ywcq6a0E9E00bOJgB992KL4O2oqyKTaF4Y3q2ayKz8v3RI8eOvU6g3/exec',
  DRIVE_TOKEN: '1bca8103b7c119ef015d3328620df42cef2e3321',

  // Printed in the footer of every frame, next to the logo.
  COMPANY_NAME: 'FUJI-HAYA ELECTRIC CORP. OF PHILS.',
  COMPANY_LOGO: 'assets/images/logo.png',

  // Social handles shown with "tag me" on the result screen.
  // Write the handle only (e.g. '@fujihaya'); an empty string hides the icon.
  // The kiosk shows them as text only (a kiosk must never navigate away);
  // the phone page turns them into real profile links.
  SOCIALS: { tiktok: '', instagram: '' } // empty = hide icon
};
