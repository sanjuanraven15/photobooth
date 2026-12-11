<?php
/*
 * Photobooth kiosk — save finished strips into the Captures folder.
 *
 * Lets ANY device that opens the booth (a tablet, a second PC, ...) store its
 * strips in C:\xampp\htdocs\photobooth\Captures, where phones can download
 * them through the QR code. Needs PHP (XAMPP Apache); with a plain static
 * server the kiosk falls back to the File System Access API or a download.
 *
 *   GET  api/save.php                     -> {"ok":true,"writable":true,"files":[newest PNGs first]}
 *   POST api/save.php?name=strip-....png  (body: the file bytes)
 *                                         -> {"ok":true,"filename":"strip-....png"}
 *
 * Accepted: the photo strip (strip-YYYYMMDD-HHMMSS-xxxx.png) and its moving
 * version (same name .mp4 or .webm). The file content is checked to really be
 * a PNG / MP4 / WebM, existing files are never overwritten, and nothing outside
 * Captures is touched.
 */

declare(strict_types=1);

const MAX_BYTES = 38 * 1024 * 1024;           // strip PNG ~1-3 MB, video ~3-8 MB (XAMPP post_max_size is 40M)
const NAME_RE = '/^strip-[A-Za-z0-9_-]{1,60}\.(png|mp4|webm)$/';
const PNG_RE = '/^strip-[A-Za-z0-9_-]{1,60}\.png$/';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

$dir = realpath(__DIR__ . '/../Captures');

function reply(int $code, array $body): void
{
    http_response_code($code);
    echo json_encode($body, JSON_UNESCAPED_SLASHES);
    exit;
}

if ($dir === false || !is_dir($dir)) {
    reply(500, ['ok' => false, 'error' => 'The Captures folder is missing.']);
}

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';

if ($method === 'GET') {
    $files = [];
    foreach (scandir($dir) ?: [] as $f) {
        if (preg_match(PNG_RE, $f)) $files[] = $f;
    }
    rsort($files, SORT_STRING); // names start with the timestamp: newest first
    reply(200, ['ok' => true, 'writable' => is_writable($dir), 'files' => array_slice($files, 0, 50)]);
}

if ($method !== 'POST') {
    header('Allow: GET, POST');
    reply(405, ['ok' => false, 'error' => 'Use GET or POST.']);
}

$name = (string)($_GET['name'] ?? '');
if (!preg_match(NAME_RE, $name)) {
    reply(400, ['ok' => false, 'error' => 'Bad file name.']);
}

$length = (int)($_SERVER['CONTENT_LENGTH'] ?? 0);
if ($length <= 0 || $length > MAX_BYTES) {
    reply(413, ['ok' => false, 'error' => 'The image is empty or too large.']);
}

$data = file_get_contents('php://input', false, null, 0, MAX_BYTES + 1);
if ($data === false || strlen($data) === 0 || strlen($data) > MAX_BYTES) {
    reply(413, ['ok' => false, 'error' => 'The image is empty or too large.']);
}

// The content must match the extension.
$ext = strtolower(pathinfo($name, PATHINFO_EXTENSION));
if ($ext === 'png') {
    $info = strncmp($data, "\x89PNG\r\n\x1a\n", 8) === 0 ? @getimagesizefromstring($data) : false;
    if ($info === false || ($info[2] ?? 0) !== IMAGETYPE_PNG) {
        reply(415, ['ok' => false, 'error' => 'This is not a PNG image.']);
    }
} elseif ($ext === 'mp4') {
    if (strlen($data) < 12 || substr($data, 4, 4) !== 'ftyp') {
        reply(415, ['ok' => false, 'error' => 'This is not an MP4 video.']);
    }
} elseif ($ext === 'webm') {
    if (strncmp($data, "\x1a\x45\xdf\xa3", 4) !== 0) {
        reply(415, ['ok' => false, 'error' => 'This is not a WebM video.']);
    }
}

$target = $dir . DIRECTORY_SEPARATOR . $name;
if (file_exists($target)) {
    reply(409, ['ok' => false, 'error' => 'A strip with this name already exists.']);
}

// Write to a temporary file first, then rename, so phones never load half a file.
$tmp = $dir . DIRECTORY_SEPARATOR . '.upload-' . bin2hex(random_bytes(6)) . '.tmp';
if (file_put_contents($tmp, $data, LOCK_EX) !== strlen($data)) {
    @unlink($tmp);
    reply(500, ['ok' => false, 'error' => 'Could not write into the Captures folder.']);
}
if (!@rename($tmp, $target)) {
    @unlink($tmp);
    reply(500, ['ok' => false, 'error' => 'Could not write into the Captures folder.']);
}

reply(201, ['ok' => true, 'filename' => $name]);
