<?php
/*
 * Google Drive upload settings (used by api/cloud.php only; never sent to browsers).
 *
 * drive_script_url  the "Web app" URL from Apps Script → Deploy, ending in /exec.
 *                   Leave it empty to switch Google Drive off: the QR codes then
 *                   use the booth's own address (same network only).
 * token             secret shared with google-drive/Code.gs: paste the SAME value
 *                   into TOKEN there. Generated for this booth; keep it private.
 */
return [
    'drive_script_url' => 'https://script.google.com/macros/s/AKfycbzxqE4d2qL4a6Ywcq6a0E9E00bOJgB992KL4O2oqyKTaF4Y3q2ayKz8v3RI8eOvU6g3/exec',
    'token' => '1bca8103b7c119ef015d3328620df42cef2e3321',
];
