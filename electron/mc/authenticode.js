// Authenticode check of a downloaded Windows program: the file must carry a signature Windows trusts AND be signed by the expected
// company. Get-AuthenticodeSignature (Windows PowerShell 5.1) gives Status = Valid when the file is unchanged since signing and the
// chain goes up to a trusted root. It does NOT check revocation - a known limit, taken on purpose: an online revocation check brings
// its own failures (no access to the CA, timeouts) into every start.
// The signer is matched by fields of the certificate subject that a renewal by the same company keeps (see `signer` in hardmine.js),
// not by thumbprint: a code-signing certificate is renewed every year or so and gets a new thumbprint.
// The path goes to PowerShell in an environment variable, never inside the command text (a crafted file name cannot become code).
const path = require('path');
const { execFile } = require('child_process');

const TIMEOUT_MS = 15_000; // a cold PowerShell takes a few seconds; more means it hangs
const PATH_VAR = 'ETERNAL_AUTHENTICODE_PATH';
// No [Console]::OutputEncoding here: assigning it is refused in Constrained Language Mode and, with 'Stop', would fail every check.
// The answer comes in the console code page (on Russian Windows StatusMessage arrives garbled): harmless for the decision - Status
// and the compared subject fields are ASCII, and bytes >= 0x80 never form a JSON quote; only the reason in launcher.log suffers.
const SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  `$s = Get-AuthenticodeSignature -LiteralPath $env:${PATH_VAR}`,
  "$subject = ''; if ($s.SignerCertificate) { $subject = $s.SignerCertificate.Subject }",
  '[pscustomobject]@{ Status = [string]$s.Status; Subject = $subject; Message = [string]$s.StatusMessage } | ConvertTo-Json -Compress',
].join('; ');
const ENCODED = Buffer.from(SCRIPT, 'utf16le').toString('base64');

// Windows' own PowerShell by full path: a powershell.exe earlier in PATH must not be the one asked.
const powershellPath = () => path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

// Subject "CN=X, O=X, L=Dubai, C=AE" -> its parts (keys upper-cased); a quoted value may hold commas (STREET="A1, Dubai").
function subjectParts(subject) {
  const parts = {};
  const re = /(?:^|,\s*)([A-Za-z.0-9]+)=("(?:[^"]|"")*"|[^,]*)/g;
  for (const m of String(subject || '').matchAll(re)) {
    const key = m[1].toUpperCase();
    let value = m[2].trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1).replace(/""/g, '"');
    // A field met twice (O=Evil, O=FUIX...) is ambiguous: null never equals an expected value, so the check refuses.
    parts[key] = key in parts ? null : value;
  }
  return parts;
}

// A decision about the file: { ok: true } or { ok: false, verdict: true, reason } (not Valid, or signed by someone else).
// signer: { FIELD: value } - every field must be in the subject with exactly that value.
function verdict({ Status, Subject, Message } = {}, signer) {
  if (Status !== 'Valid') return { ok: false, verdict: true, reason: `signature ${Status || 'missing'}: ${Message || ''}`.trim() };
  const parts = subjectParts(Subject);
  const wrong = Object.entries(signer).filter(([k, v]) => parts[k.toUpperCase()] !== v);
  if (!Object.keys(signer).length || wrong.length) return { ok: false, verdict: true, reason: `signed by someone else: ${Subject}` };
  return { ok: true };
}

// -> { ok: true } | { ok: false, verdict: true, reason } - the file is bad
//    | { ok: false, failed: true, reason } - the check could not be done (timeout, no PowerShell, garbage): says nothing about the file.
// Never throws. execImpl is for tests: they must never run a real program.
function checkSignature(file, signer, { execImpl = execFile } = {}) {
  const failed = (reason) => ({ ok: false, failed: true, reason: `check failed: ${reason}` });
  return new Promise((resolve) => {
    try {
      execImpl(powershellPath(), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', ENCODED], {
        env: { ...process.env, [PATH_VAR]: file }, windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: 64 * 1024,
      }, (err, stdout) => {
        if (err) { resolve(failed(`${err.code || ''} ${err.message}`.trim())); return; }
        let out;
        try { out = JSON.parse(String(stdout).trim()); } catch { resolve(failed(`unreadable answer ${String(stdout).slice(0, 200)}`)); return; }
        if (!out || typeof out !== 'object' || typeof out.Status !== 'string') { resolve(failed(`unexpected answer ${String(stdout).slice(0, 200)}`)); return; }
        resolve(verdict(out, signer));
      });
    } catch (err) {
      resolve(failed(err.message));
    }
  });
}

module.exports = { checkSignature, verdict, subjectParts };
