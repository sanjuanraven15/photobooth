# Photobooth kiosk

A hand-drawn, black-ink photobooth that runs in the browser. Plain HTML, CSS and
vanilla JavaScript: no framework, no build step and no database. The only
server-side piece is one optional PHP file (`api/save.php`) that lets any device
on the network save its strips into this PC's `Captures` folder.

Guests step into the booth, choose b&w or color and one of 7 frames (5
Christmas frames + classic white + film negative, all carrying the
FUJI-HAYA ELECTRIC CORP. OF PHILS. logo and name), take 4 photos, watch the
strip "print" into the delivery slot, then print it or scan a QR code to
download it on their phone. The b&w filter only changes the photos; the frame
keeps its colors.

### Video strip (MP4)

Besides the printed photo strip, every session also makes a **moving strip**:
the booth records the **whole countdown before each photo** (10 frames a
second), then plays each clip in its slot in **fast-forward** (3× by default),
ends on the real photo for half a second and **loops**. It is recorded as an
MP4 (600 × 1800, 6 seconds; every slot keeps looping on its own). It is made while the "printing"
animation runs and saved next to the photo in `Captures`
(`strip-…png` + `strip-…mp4`). On the result screen **View QR for video** shows
"making video…" until it is saved, then opens a QR code for the video; the
phone page plays it and has a download button. The gallery (`G`) has a
**Video QR** button for every strip that has a video.

MP4 needs a recent Chrome / Edge (2024 or newer) or Safari; older browsers
make a WebM video instead. No video is made when the device has no camera.
Set `VIDEO: false` in `js/config.js` to switch it off.

The landing screen shows the **4 newest strips from the `Captures` folder**,
and the kiosk returns to that screen by itself after **10 seconds** without a
touch, click or key (60 seconds while a QR code is open).

```
index.html          kiosk (all booth screens, one page)
view.html           phone page opened from the QR code
css/style.css       all styles (kiosk + phone page + print)
js/config.js        settings: the only file you normally edit
js/app.js           screen flow / state machine, sounds, keyboard
js/camera.js        front camera, mirrored capture
js/video.js         moving strip: clips before each photo → MP4
js/strip.js         strip composition on a 600 × 1800 canvas
js/frames.js        frame definitions (drawn in code)
js/storage.js       Captures folder + localStorage history
api/save.php        saves strips and videos from any device into Captures (PHP / XAMPP)
api/cloud.php       copies them to Google Drive (QR codes that work on any network)
api/cloud-config.php  Drive web app URL + secret token (never served to browsers)
google-drive/Code.gs  the Google Apps Script to paste into your Google account
lib/qrcode.min.js   offline QR code generator (no CDN)
assets/fonts/       self-hosted Montserrat (SIL OFL)
assets/frames/      optional PNG frame overlays
assets/images/      company logo (logo.png) printed on every frame
Captures/           finished strips are saved here (C:\xampp\htdocs\photobooth\Captures)
```

---

## 1. Run it with a static server

Any static file server works. It must serve this project folder, so that the
strips in `Captures` can be opened from phones and shown as featured strips.

**Option A: XAMPP Apache** (recommended, already set up on this PC)

Start Apache in the XAMPP Control Panel. Then open the booth:

| Device | Address |
| --- | --- |
| this PC | `http://localhost/photobooth/` |
| any other device (tablet, laptop) on the same network | `https://10.10.100.105/photobooth/` |

**Other devices must use `https://`.** Browsers only allow the camera on
`https` or on `localhost`; on `http://10.10.100.105` the booth shows "oh no! The
camera only works on https". XAMPP's built-in certificate is self-signed, so
the first time each device opens the https address the browser warns that the
connection is not private: tap **Advanced → Proceed to 10.10.100.105**
(Safari: **Show Details → visit this website**). The browser remembers it.

With Apache, strips are saved through `api/save.php` straight into
`C:\xampp\htdocs\photobooth\Captures`, from every device, with no folder
setup (step 5 is skipped). Apache already has a Windows Firewall rule, so
nothing to do in step 3.

**Option B: Python** (listens on all network interfaces)

```powershell
cd C:\xampp\htdocs\photobooth
python -m http.server 5500
```

**Option C: VS Code Live Server**

Open the project folder in VS Code and click **Go Live**. The included
`.vscode/settings.json` already:

- uses port 5500,
- listens on all interfaces (`"host": "0.0.0.0"`) so phones can connect,
- does not open a browser by itself (open `http://localhost:5500` yourself),
- **ignores `Captures/**`**, otherwise Live Server reloads the kiosk every time
  a strip is saved.

**Open the kiosk** in the latest Chrome or Edge at:

```
http://localhost:5500
```

The camera only works on `localhost` or `https`, so the kiosk PC must use
`localhost`, not its LAN IP. Press the small fullscreen button in the top-right
corner (or F11) for kiosk mode.

---

## 2. Set the LAN address for the QR codes

Phones open `<PUBLIC_BASE_URL>/view.html?f=<file>`, so the kiosk needs to
know the PC's address on the Wi-Fi. It is set to
`http://10.10.100.105/photobooth` (XAMPP). Plain `http` is used on purpose:
phones that scan the QR code get no certificate warning, and the phone page
does not need the camera.

1. Open PowerShell and run:

   ```powershell
   ipconfig
   ```

2. Find your Wi-Fi (or Ethernet) adapter and copy its **IPv4 Address**,
   for example `192.168.1.50`.
3. Put it in `js/config.js`:

   ```js
   PUBLIC_BASE_URL: 'http://192.168.1.50/photobooth',   // XAMPP
   PUBLIC_BASE_URL: 'http://192.168.1.50:5500',         // Python / Live Server
   ```

If the PC's IP changes, also use the new IP in the https address of the other
devices.

Tip: give the PC a fixed IP (a DHCP reservation in your router) so the address
does not change between events.

---

## 3. Allow port 5500 through Windows Firewall

Phones cannot reach the PC until Windows allows incoming connections on 5500.
Run PowerShell **as Administrator**:

```powershell
New-NetFirewallRule -DisplayName "Photobooth 5500" -Direction Inbound -Protocol TCP -LocalPort 5500 -Action Allow -Profile Private,Domain
```

Also make sure the Wi-Fi network is set to **Private** in Windows
(Settings → Network & internet → Wi-Fi → your network → Private network).
If Windows shows a firewall prompt for Python or VS Code the first time the
server starts, click **Allow** for private networks.

To check from a phone, open `http://192.168.1.50:5500/view.html` in its browser;
you should see the PHOTOBOOTH sign.

---

## 4. Phones on any network: Google Drive

Without Google Drive, the QR codes open this PC's address, so guests' phones
must be on the **same Wi-Fi network** as the kiosk (guest networks with
"client isolation" block this).

With Google Drive set up, every strip and video is also copied to a folder in
your Google Drive, shared as "anyone with the link can view", and the QR codes
open that Drive link instead: guests can download on **mobile data or any
Wi-Fi**, and the links keep working after the event, even with this PC off.
The booth PC needs internet for this.

**One-time setup (about 5 minutes):**

1. Open <https://script.google.com> with the Google account that should keep
   the photos → **New project**.
2. Delete the sample code and paste all of `google-drive/Code.gs`.
3. Open `api/cloud-config.php` in a text editor, copy the `token` value and put
   it in place of `PASTE-THE-TOKEN-HERE` in the script. Save (Ctrl+S).
4. Choose the function **authorize** at the top and press **▶ Run**. Google
   asks for permission: *Review permissions* → pick the account → *Advanced* →
   *Go to … (unsafe)* → *Allow* (it is your own script). The log shows the
   link of the Drive folder the files go to (`FOLDER_ID` in the script; empty
   = a new folder "Photobooth Captures").
5. **Deploy → New deployment** → type **Web app** → *Execute as*: **Me**,
   *Who has access*: **Anyone** → **Deploy**. Copy the **Web app URL**
   (it ends in `/exec`).
6. Paste that URL into `drive_script_url` in `api/cloud-config.php`, save.
7. Reload the booth (Ctrl+F5). After the next session the **View QR** button
   shows "uploading…" for a few seconds, then the QR opens drive.google.com.

Notes:
- Share the Drive folder as **Anyone with the link → Viewer** (Share button on
  the folder). Every uploaded file inherits it, so the QR links open for guests.
- The token keeps strangers from uploading to your Drive: keep
  `api/cloud-config.php` private (browsers get 403 for it).
- If the account belongs to a company (Google Workspace) whose admin blocks
  sharing outside the company, Drive refuses "anyone with the link": use an
  account that allows it.
- Changed the script later? **Deploy → Manage deployments → Edit → New
  version**, so the same URL keeps working.
- If an upload fails (no internet), the QR shows the booth's own address and
  says "connect to the booth Wi-Fi". The files are always saved in `Captures`.
- To switch Drive off, empty `drive_script_url`.
- Drive may need a few minutes before a new video plays in the preview; the
  download button works right away.

---

## 4b. Hosting on GitHub Pages (no PC server)

GitHub Pages serves the booth over **https** (so the camera works on any
tablet or PC) but it cannot run PHP: `api/save.php` and `api/cloud.php` do
nothing there, and nothing is saved in `Captures`. Instead the browser sends
every strip and video **straight to Google Drive** through the Apps Script:

1. Set up the Apps Script as in section 4 (steps 1-5), and paste the newest
   `google-drive/Code.gs` (it also lists the featured strips). After every
   change: **Deploy → Manage deployments → ✏️ Edit → Version: New version →
   Deploy** (the `/exec` URL stays the same).
2. In `js/config.js` fill in:
   - `DRIVE_SCRIPT_URL`: the Web app URL ending in `/exec`
   - `DRIVE_TOKEN`: the same value as `TOKEN` in the Apps Script
3. Push the project to GitHub → repository **Settings → Pages** → *Source*:
   **Deploy from a branch**, branch `main`, folder `/ (root)` → Save.
4. Open `https://<your-user>.github.io/<repository>/` on the booth device.

What changes on Pages:
- No "choose Captures folder" setup. After the print, **View QR** shows
  "uploading…" for a few seconds, then a QR for the Drive file. The video
  works the same way.
- The featured strips on the start screen are the newest strips in the Drive
  folder.
- If an upload fails (no internet), the photo / video is **downloaded on the
  booth device** so it is not lost, and the QR window says so.
- Everything on a public website can be read, including `DRIVE_SCRIPT_URL` and
  `DRIVE_TOKEN`. The Apps Script therefore only accepts real PNG / MP4 / WebM
  files named like booth strips, up to 40 MB each and 60 uploads per 10
  minutes, and only into your folder; nobody can read, change or delete other
  files through it. Delete junk from the Drive folder if it ever appears, or
  change the token (in the script and in `config.js`) to lock out old copies.
- `api/cloud-config.php` is not used on Pages; GitHub would show its contents
  as plain text, so leave it out of the repository.
- The XAMPP setup keeps working as before: when `api/save.php` answers, the
  booth saves on the PC and copies to Drive through `api/cloud.php` (the token
  then stays on the PC).

---

## 5. First-time Captures folder setup (operator, without XAMPP only)

With XAMPP Apache this step is not needed: `api/save.php` saves the strips.
With Python or Live Server (no PHP), the first time the kiosk opens on the PC
an **operator setup** window appears:

1. Click **Select Captures folder**.
2. Choose the `Captures` folder **inside this project**
   (`C:\xampp\htdocs\photobooth\Captures`) and allow the browser to edit files
   in it. Browsers never write to disk without this one-time choice.
3. The kiosk writes a small test file, loads it back through the server and
   deletes it. If that works, the folder is remembered (in IndexedDB) and the
   window closes.

After a browser restart, Chrome may ask for permission again. A small
**Reconnect Captures folder** button then appears in the bottom-left corner;
click it once and choose **Allow**.

Each strip is saved as `Captures/strip-YYYYMMDD-HHMMSS-xxxx.png`.

**Fallback:** in browsers without the File System Access API (or if you skip the
setup), every strip is downloaded instead and the kiosk shows an operator
warning. The QR code for such a strip only works after you move the downloaded
file into `Captures`.

### Operator shortcuts

| Key | Where | What it does |
| --- | --- | --- |
| `G` | landing screen | gallery of past strips, each with its own View QR |
| `Enter` / `Space` | booth | the green button |
| `←` / `→` | frame select | previous / next frame |
| `B` / `C` | booth | b&w / color filter |

The featured strips on the landing screen are the 4 newest `strip-*.png` files
in `Captures` (newest first; empty grey strips until there are 4). They refresh
every time the kiosk returns to the landing screen.

The operator gallery (`G`) lives in this browser's localStorage
(`photobooth.strips`, last 30 strips, small thumbnails only). The full-size PNGs
are the files in `Captures`.

---

## 6. Settings (`js/config.js`)

| Setting | Meaning |
| --- | --- |
| `PUBLIC_BASE_URL` | `http://<PC-LAN-IP>:5500`, used in QR codes |
| `CAPTURES_DIR` | folder name for saved strips (`Captures`) |
| `SHOTS` | photos per session (4) |
| `FIRST_COUNTDOWN_SECONDS` | countdown before the 1st photo (5) |
| `COUNTDOWN_SECONDS` | countdown before photos 2–4 (3) |
| `REVIEW_SECONDS` | how long the 4 photos are shown before the strip prints by itself (2) |
| `VIDEO` | also make the moving MP4 strip with its own QR code (`true`) |
| `VIDEO_SPEED` | fast-forward speed of the countdown clips (`3` = 3× faster) |
| `VIDEO_SECONDS` | length of the video file; the clips loop until then (`6`) |
| `DRIVE_SCRIPT_URL` | Google Apps Script web app URL (`…/exec`); needed on GitHub Pages (`''` = off) |
| `DRIVE_TOKEN` | the same secret as `TOKEN` in `google-drive/Code.gs` |
| `DELIVERY_SECONDS` | "PHOTOS DELIVERED HERE IN N SECONDS" |
| `MAX_LOCAL_RECORDS` | strips kept in the localStorage history |
| `IDLE_RESET_SECONDS` | go back to the "enter" screen after this much inactivity (10; never while capturing or printing) |
| `QR_IDLE_SECONDS` | idle time while a QR code is open, so guests have time to scan (60) |
| `COMPANY_NAME` | name printed on every frame (`FUJI-HAYA ELECTRIC CORP. OF PHILS.`) |
| `COMPANY_LOGO` | logo printed next to it (`assets/images/logo.png`; a square PNG works best) |
| `SOCIALS` | `{ tiktok: '@you', instagram: '@you' }`; empty hides the icon. The kiosk shows them as text, the phone page links to the profiles. |

---

## 7. Adding new frames

Frames live in `js/frames.js`. The strip is a 600 × 1800 px canvas
(2 × 6 in at 300 dpi) with 4 photo slots. The built-in frames are, in order:
christmas red, candy cane, christmas lights, snowy night, gold ornaments,
classic white and film negative.

Every built-in frame keeps a 250 px footer (`marginBottom: 250`) and calls the
shared `footer()` helper, which draws a greeting, the date and the company
badge (logo + name). Use the same footer in a new frame to keep the branding,
or call `Frames.drawBrand(ctx, w, centerY, color)` for the badge alone.

### A frame drawn in code

Add an object to the `FRAMES` array:

```js
{
  id: 'mint-stars',               // unique id, stored with each strip
  name: 'mint stars',             // label under the preview
  background: '#bff0dc',          // canvas fill
  slotLayout: {                   // all values in 600-px-wide units
    marginX: 40, marginTop: 40, marginBottom: 250, gap: 26, radius: 10
    // insets: [{ top, right, bottom, left }]  optional, per slot (e.g. a polaroid)
  },
  draw(ctx, w, h, date, slots) {  // behind the photos
    // ctx is a 2D canvas context; slots = [{ x, y, w, h, r }, …] in pixels
  },
  drawOver(ctx, w, h, date, slots) { // optional: on top of the photos
    ctx.font = '48px "Gochi Hand", cursive';
    ctx.textAlign = 'center';
    ctx.fillText(Frames.formatDate(date), w / 2, h - 190);
    Frames.drawBrand(ctx, w, h - 78 * (w / 600), '#1418b8'); // logo + company name
  }
}
```

Scale your drawing with `const s = w / 600;` so it also looks right in the small
preview. The camera preview automatically uses the slot shape of the chosen
frame, so what guests see is what gets printed.

### A frame from a PNG overlay

1. Design a **transparent PNG, 600 × 1800 px**, with transparent holes where
   the 4 photos go. Save it in `assets/frames/`, e.g. `assets/frames/party.png`.
2. Register it at the bottom of `js/frames.js` with a `slotLayout` that matches
   the holes:

   ```js
   Frames.registerPngFrame({
     id: 'party',
     name: 'party time',
     overlayPng: 'assets/frames/party.png',
     background: '#ffffff',
     slotLayout: { marginX: 36, marginTop: 36, marginBottom: 250, gap: 24, radius: 0 }
   });
   ```

The PNG is drawn last, over the photos, then the b&w filter is applied to the
whole strip if that was chosen.

---

## 8. Printing

The **print** button on the result screen calls `window.print()`. The print
stylesheet hides everything except the strip and prints it at its real size,
2 × 6 in, centered. In the print dialog choose your photo printer and set
margins to **None** and scale to **100 %**.

For an unattended kiosk you can start Chrome with `--kiosk --kiosk-printing`
to print straight to the default printer without the dialog:

```powershell
& "C:\Program Files\Google\Chrome\Application\chrome.exe" --kiosk --kiosk-printing http://localhost:5500
```

---

## Troubleshooting

- **"oh no! The camera only works on https"**: on another device, open
  `https://10.10.100.105/photobooth/` (with **https**), accept the certificate
  warning once, then allow the camera. On the PC itself `http://localhost/...`
  also works.
- **No camera on the device**: the booth still runs and every photo is
  black. A virtual camera that is not running (for example **OBS Virtual
  Camera** while OBS is closed) counts as no camera; if a real webcam is also
  connected, the booth uses the real one. A real webcam that is busy in another
  app (Zoom, Teams) still shows "oh no!" so the guest can close that app and
  press **try again**.
- **Strip downloaded on the tablet instead of saved**: the device could not
  reach `api/save.php`. Check that Apache is running in XAMPP and that the
  device is still on the same network.
- **Camera blocked**: click the camera icon in Chrome's address bar, allow it,
  then press **try again** in the booth.
- **Phone says "Photo not found yet"**: the file is not in `Captures` yet. Check
  the setup (step 5) or move a downloaded strip into `Captures`.
- **Phone cannot open the page at all**: check `PUBLIC_BASE_URL`, the firewall
  rule (step 3) and that the phone is on the same Wi-Fi (step 4).
- **A change to `config.js` (or any file) doesn't show up**: Chrome may keep
  the old file cached. Press **Ctrl + F5** on the kiosk to reload everything.
- **Kiosk reloads after each photo (Live Server)**: keep the
  `liveServer.settings.ignoreFiles` entry from `.vscode/settings.json`.
