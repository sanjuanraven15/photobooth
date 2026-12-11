<?php
/*
 * Photobooth kiosk — copy a saved strip / video to Google Drive.
 *
 * The QR codes then open the Drive copy, so guests can download on any
 * network (mobile data, home Wi-Fi), not only on the booth's network.
 * The upload goes through a small Google Apps Script web app in the
 * operator's Google account (google-drive/Code.gs); its URL and a secret
 * token live in api/cloud-config.php, which is never sent to browsers.
 *
 *   GET  api/cloud.php                         -> {"ok":true,"enabled":true|false}
 *   POST api/cloud.php?name=strip-....png      (no body: the file is read from Captures)
 *                                              -> {"ok":true,"url":"https://drive.google.com/file/d/…/view"}
 */

declare(strict_types=1);

const NAME_RE = '/^strip-[A-Za-z0-9_-]{1,60}\.(png|mp4|webm)$/';

header('Content-Type: application/json; charset=utf-8');
header('Cache-Control: no-store');
header('X-Content-Type-Options: nosniff');

function reply(int $code, array $body): void
{
    http_response_code($code);
    echo json_encode($body, JSON_UNESCAPED_SLASHES);
    exit;
}

$cfgFile = __DIR__ . '/cloud-config.php';
$cfg = is_file($cfgFile) ? (require $cfgFile) : [];
$scriptUrl = trim((string)($cfg['drive_script_url'] ?? ''));
$token = (string)($cfg['token'] ?? '');
$enabled = $scriptUrl !== '' && strlen($token) >= 16 && preg_match('#^https?://#', $scriptUrl) === 1;

$method = $_SERVER['REQUEST_METHOD'] ?? 'GET';
if ($method === 'GET') {
    reply(200, ['ok' => true, 'enabled' => $enabled]);
}
if ($method !== 'POST') {
    header('Allow: GET, POST');
    reply(405, ['ok' => false, 'error' => 'Use GET or POST.']);
}
if (!$enabled) {
    reply(503, ['ok' => false, 'error' => 'Google Drive upload is not set up (api/cloud-config.php).']);
}

$name = (string)($_GET['name'] ?? '');
if (!preg_match(NAME_RE, $name)) {
    reply(400, ['ok' => false, 'error' => 'Bad file name.']);
}
$dir = realpath(__DIR__ . '/../Captures');
$path = $dir === false ? false : realpath($dir . DIRECTORY_SEPARATOR . $name);
if ($path === false || dirname($path) !== $dir || !is_file($path)) {
    reply(404, ['ok' => false, 'error' => 'That file is not in Captures.']);
}

// Already uploaded? (a second press of the button, or the gallery)
$dataDir = __DIR__ . '/data';
if (!is_dir($dataDir)) @mkdir($dataDir, 0775, true);
$linksFile = $dataDir . '/cloud-links.json';

function readLinks(string $file): array
{
    $raw = is_file($file) ? @file_get_contents($file) : false;
    $links = $raw ? json_decode($raw, true) : null;
    return is_array($links) ? $links : [];
}

$known = readLinks($linksFile);
if (!empty($known[$name])) {
    reply(200, ['ok' => true, 'url' => $known[$name], 'cached' => true]);
}

@set_time_limit(180);
$bytes = file_get_contents($path);
if ($bytes === false || $bytes === '') {
    reply(500, ['ok' => false, 'error' => 'Could not read the file.']);
}
$payload = json_encode(['token' => $token, 'name' => $name, 'data' => base64_encode($bytes)]);
unset($bytes);

// Apps Script answers a POST with a redirect to the result: curl follows it as a GET.
$ch = curl_init($scriptUrl);
curl_setopt_array($ch, [
    CURLOPT_POST => true,
    CURLOPT_POSTFIELDS => $payload,
    CURLOPT_HTTPHEADER => ['Content-Type: application/json'],
    CURLOPT_RETURNTRANSFER => true,
    CURLOPT_FOLLOWLOCATION => true,
    CURLOPT_MAXREDIRS => 5,
    CURLOPT_CONNECTTIMEOUT => 15,
    CURLOPT_TIMEOUT => 150,
]);
$body = curl_exec($ch);
$err = curl_error($ch);
$status = (int)curl_getinfo($ch, CURLINFO_RESPONSE_CODE);
curl_close($ch);
unset($payload);

if ($body === false) {
    reply(502, ['ok' => false, 'error' => 'No connection to Google: ' . $err]);
}
$res = json_decode((string)$body, true);
if (!is_array($res)) {
    // usually an HTML page: the web app is not deployed for "Anyone", or the URL is wrong
    reply(502, ['ok' => false, 'error' => 'Google answered with HTTP ' . $status . ', not the uploader. Check the web app URL and that access is "Anyone".']);
}
if (empty($res['ok']) || !preg_match('/^[A-Za-z0-9_-]{10,200}$/', (string)($res['id'] ?? ''))) {
    reply(502, ['ok' => false, 'error' => 'Google Drive: ' . (string)($res['error'] ?? 'upload failed')]);
}

$url = 'https://drive.google.com/file/d/' . $res['id'] . '/view?usp=sharing';

// Remember the link (locked: photo and video uploads can finish at the same time).
$fh = @fopen($linksFile, 'c+');
if ($fh) {
    flock($fh, LOCK_EX);
    $links = json_decode((string)stream_get_contents($fh), true);
    if (!is_array($links)) $links = [];
    $links[$name] = $url;
    ftruncate($fh, 0);
    rewind($fh);
    fwrite($fh, json_encode($links, JSON_UNESCAPED_SLASHES | JSON_PRETTY_PRINT));
    fflush($fh);
    flock($fh, LOCK_UN);
    fclose($fh);
}

reply(200, ['ok' => true, 'url' => $url]);
