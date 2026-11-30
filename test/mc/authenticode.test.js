// Authenticode check of the HardMine starter (electron/mc/authenticode.js): only a Valid signature by the expected company passes.
// Catches silent breakage: a signature by someone else (or by nobody) accepted, the company matched by a look-alike subject (same O in
// another country, no registration number, the name only in CN or OU), a file path landing inside the PowerShell command text, a
// check that could not run passing as «valid» or as a verdict on the file (the caller deletes files only on a verdict).
// NEVER a real program here: PowerShell is replaced by a fake execFile.
const test = require('node:test');
const assert = require('node:assert/strict');
const { checkSignature, verdict, subjectParts } = require('../../electron/mc/authenticode');

const ORG = 'FUIX CLOUD SOFTWARE - FZCO';
const SIGNER = { O: ORG, C: 'AE', SERIALNUMBER: '67998' };
// The subject of HardMine's EV certificate as Get-AuthenticodeSignature prints it.
const REAL = `E=andrei@fuix.net, CN=${ORG}, O=${ORG}, STREET="Building A1, Dubai Digital Park, Dubai Silicon Oasis", L=Dubai, S=Dubai, C=AE, `
  + 'OID.1.3.6.1.4.1.311.60.2.1.2=Dubai, OID.1.3.6.1.4.1.311.60.2.1.3=AE, SERIALNUMBER=67998, OID.2.5.4.15=Private Organization';

test('verdict: Valid and signed by the company (O + C + SERIALNUMBER) passes; anything else is a verdict against the file', () => {
  assert.deepEqual(verdict({ Status: 'Valid', Subject: REAL }, SIGNER), { ok: true });
  for (const status of ['NotSigned', 'HashMismatch', 'NotTrusted', 'UnknownError', '', undefined]) {
    const v = verdict({ Status: status, Subject: REAL }, SIGNER);
    assert.equal(v.ok, false, `accepted status ${status}`);
    assert.equal(v.verdict, true);
  }
  for (const subject of [
    `CN=x, O=${ORG}, C=US, SERIALNUMBER=67998`, // same name, other country
    `CN=x, O=${ORG}, C=AE`, // no registration number
    `CN=x, O=${ORG}, C=AE, SERIALNUMBER=67999`,
    `CN=${ORG}, O=Other, C=AE, SERIALNUMBER=67998`, // the name only in CN
    `CN=x, OU=${ORG}, C=AE, SERIALNUMBER=67998`,
    `CN=x, O="${ORG}, Fake", C=AE, SERIALNUMBER=67998`,
    '',
  ]) {
    const v = verdict({ Status: 'Valid', Subject: subject }, SIGNER);
    assert.equal(v.ok, false, `accepted signer ${subject}`);
    assert.equal(v.verdict, true);
  }
  assert.equal(verdict({ Status: 'Valid', Subject: REAL }, {}).ok, false, 'an empty expectation must not accept everything');
});

test('subject parsing keeps quoted commas inside one value and reads OID keys', () => {
  const p = subjectParts(REAL);
  assert.equal(p.STREET, 'Building A1, Dubai Digital Park, Dubai Silicon Oasis');
  assert.equal(p.SERIALNUMBER, '67998');
  assert.equal(p['OID.2.5.4.15'], 'Private Organization');
  assert.deepEqual(subjectParts('CN="A, B", O=C'), { CN: 'A, B', O: 'C' });
});

test('checkSignature: the path goes in an environment variable, never into the command', async () => {
  const file = 'C:\\x\\a\'; Remove-Item -Recurse C:\\ ;\'.exe';
  let seen;
  const ok = await checkSignature(file, SIGNER, {
    execImpl: (exe, args, opts, cb) => { seen = { exe, args, opts }; cb(null, JSON.stringify({ Status: 'Valid', Subject: REAL })); },
  });
  assert.deepEqual(ok, { ok: true });
  assert.match(seen.exe, /WindowsPowerShell[\\/]v1\.0[\\/]powershell\.exe$/i);
  const command = seen.args.join(' ');
  assert.ok(!command.includes('Remove-Item') && !command.includes('C:\\x'), 'the path must not be in the arguments');
  const script = Buffer.from(seen.args[seen.args.indexOf('-EncodedCommand') + 1], 'base64').toString('utf16le');
  assert.ok(!script.includes('OutputEncoding'), 'assigning OutputEncoding fails in Constrained Language Mode');
  assert.ok(Object.values(seen.opts.env).includes(file), 'the path goes through the environment');
  assert.equal(seen.opts.windowsHide, true);
  assert.ok(seen.opts.timeout > 0);
});

test('checkSignature: an answer with non-ASCII and quotes (as ConvertTo-Json escapes it) is read', async () => {
  const subject = 'CN=Тест "Кавычки", O=ООО "Ромашка", C=RU, SERIALNUMBER=1';
  const stdout = JSON.stringify({ Status: 'Valid', Subject: subject }).replace(/[^\x00-\x7f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
  const v = await checkSignature('a.exe', { O: 'ООО "Ромашка"', C: 'RU', SERIALNUMBER: '1' }, { execImpl: (e, a, o, cb) => cb(null, `${stdout}\r\n`) });
  assert.deepEqual(v, { ok: true });
});

test('checkSignature: a check that could not run is «failed», not a verdict', async () => {
  const cases = [
    (e, a, o, cb) => cb(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }), ''),
    (e, a, o, cb) => cb(null, 'not json'),
    (e, a, o, cb) => cb(null, 'null'),
    () => { throw new Error('ENOENT powershell'); },
  ];
  for (const execImpl of cases) {
    // eslint-disable-next-line no-await-in-loop
    const v = await checkSignature('a.exe', SIGNER, { execImpl });
    assert.equal(v.ok, false);
    assert.equal(v.failed, true);
    assert.ok(!v.verdict);
  }
});

test('a compared field met twice in the subject is ambiguous and refused, in either order', () => {
  for (const subject of [`O=${ORG}, O=Evil, C=AE, SERIALNUMBER=67998`, `O=Evil, O=${ORG}, C=AE, SERIALNUMBER=67998`,
    `O=${ORG}, C=AE, SERIALNUMBER=67998, SERIALNUMBER=1`]) {
    assert.equal(verdict({ Status: 'Valid', Subject: subject }, SIGNER).ok, false, `accepted ${subject}`);
  }
  assert.equal(subjectParts('O=a, O=b').O, null);
});
