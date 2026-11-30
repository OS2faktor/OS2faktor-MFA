const test = require('node:test');
const assert = require('node:assert');

global.jsSHA = require('../www/lib/jssha-3.3.2/sha.js');
const TotpService = require('../www/js/totpService.js');
const totp = new TotpService();

function asciiSecret(text) {
  return totp.base32Encode(new TextEncoder().encode(text));
}

test('RFC 6238 test vectors', () => {
  const secrets = {
    SHA1: asciiSecret('12345678901234567890'),
    SHA256: asciiSecret('12345678901234567890123456789012'),
    SHA512: asciiSecret('1234567890123456789012345678901234567890123456789012345678901234')
  };
  const vectors = [
    [59, '94287082', '46119246', '90693936'],
    [1111111109, '07081804', '68084774', '25091201'],
    [1111111111, '14050471', '67062674', '99943326'],
    [1234567890, '89005924', '91819424', '93441116'],
    [2000000000, '69279037', '90698825', '38618901'],
    [20000000000, '65353130', '77737706', '47863826']
  ];

  for (const [seconds, sha1, sha256, sha512] of vectors) {
    for (const [algorithm, expected] of [['SHA1', sha1], ['SHA256', sha256], ['SHA512', sha512]]) {
      const entry = { secret: secrets[algorithm], algorithm, digits: 8, period: 30 };
      assert.strictEqual(totp.getCodes(entry, seconds * 1000).current, expected, `${algorithm} at ${seconds}`);
    }
  }
});

test('current, next and seconds remaining', () => {
  const entry = totp.createEntry({ issuer: 'Test', secret: asciiSecret('12345678901234567890') });
  const codes = totp.getCodes(entry, 1111111109 * 1000);
  const later = totp.getCodes(entry, (1111111109 + 30) * 1000);

  assert.strictEqual(codes.current, '081804');
  assert.strictEqual(codes.next, later.current);
  assert.strictEqual(codes.secondsRemaining, 30 - (1111111109 % 30));
  assert.strictEqual(totp.formatCode('081804'), '081 804');
  assert.strictEqual(totp.formatCode('07081804'), '0708 1804');
});

test('base32 decoding and encoding', () => {
  assert.deepStrictEqual(Array.from(totp.base32Decode('JBSWY3DPEHPK3PXP')),
    [0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x21, 0xde, 0xad, 0xbe, 0xef]);
  assert.deepStrictEqual(totp.base32Decode('jbsw y3dp-ehpk 3pxp===='), totp.base32Decode('JBSWY3DPEHPK3PXP'));
  assert.strictEqual(totp.base32Encode(totp.base32Decode('JBSWY3DPEHPK3PXP')), 'JBSWY3DPEHPK3PXP');
  assert.throws(() => totp.base32Decode('JBSWY3DPEHPK3PX1'), totp.TotpError);
});

test('createEntry validation', () => {
  const secret = 'JBSWY3DPEHPK3PXP';
  assert.deepStrictEqual(totp.createEntry({ issuer: ' Firma ', account: 'a@b.dk', secret: secret.toLowerCase() }),
    { issuer: 'Firma', account: 'a@b.dk', secret, algorithm: 'SHA1', digits: 6, period: 30 });
  assert.throws(() => totp.createEntry({ issuer: 'X', secret: '' }), /ikke angivet/);
  assert.throws(() => totp.createEntry({ issuer: 'X', secret: 'JBSWY3DP' }), /for kort/);
  assert.throws(() => totp.createEntry({ issuer: 'X', secret, algorithm: 'MD5' }), /understøttes ikke/);
  assert.throws(() => totp.createEntry({ issuer: 'X', secret, digits: 7 }), /6 eller 8/);
  assert.throws(() => totp.createEntry({ issuer: 'X', secret, period: 0 }), /Intervallet/);
  assert.throws(() => totp.createEntry({ secret }), /udsteder eller en konto/);
});

test('parses otpauth:// URIs', () => {
  const result = totp.parseScannedText('otpauth://totp/ACME%20Co:john.doe%2Btag@email.com?secret=JBSWY3DPEHPK3PXP&issuer=ACME+Co&algorithm=SHA256&digits=8&period=60');
  assert.strictEqual(result.type, 'single');
  assert.deepStrictEqual(result.entry, {
    issuer: 'ACME Co', account: 'john.doe+tag@email.com', secret: 'JBSWY3DPEHPK3PXP',
    algorithm: 'SHA256', digits: 8, period: 60
  });

  const labelOnly = totp.parseScannedText('otpauth://totp/Example:alice?secret=JBSWY3DPEHPK3PXP');
  assert.strictEqual(labelOnly.entry.issuer, 'Example');
  assert.strictEqual(labelOnly.entry.account, 'alice');
  assert.strictEqual(labelOnly.entry.period, 30);

  assert.throws(() => totp.parseScannedText('otpauth://hotp/X?secret=JBSWY3DPEHPK3PXP&counter=1'), /HOTP/);
  assert.throws(() => totp.parseScannedText('https://example.com'), totp.TotpError);
});

test('Google Authenticator export round trip', () => {
  const entries = [];
  for (let i = 0; i < 23; i++) {
    entries.push(totp.createEntry({ issuer: 'Tjeneste ' + i, account: 'bruger' + i + '@kommune.dk', secret: asciiSecret('secret-number-' + i + '-abcdefgh') }));
  }
  entries.push(totp.createEntry({ issuer: 'Æøå', account: 'ottecifre', secret: asciiSecret('another-secret-value'), algorithm: 'SHA512', digits: 8 }));
  const sixtySeconds = totp.createEntry({ issuer: 'Lang', secret: asciiSecret('sixty-second-secret'), period: 60 });

  const result = totp.buildMigrationUris(entries.concat([sixtySeconds]));
  assert.strictEqual(result.uris.length, 5);
  assert.deepStrictEqual(result.excluded, [sixtySeconds]);

  const imported = [];
  result.uris.forEach((uri, index) => {
    assert.match(uri, /^otpauth-migration:\/\/offline\?data=/);
    const batch = totp.parseScannedText(uri);
    assert.strictEqual(batch.type, 'migration');
    assert.strictEqual(batch.batchSize, 5);
    assert.strictEqual(batch.batchIndex, index);
    assert.strictEqual(batch.unsupported, 0);
    imported.push(...batch.entries);
  });

  assert.deepStrictEqual(imported, entries);
});

test('parses a hand built Google Authenticator payload with HOTP and unspecified enums', () => {
  // OtpParameters: secret "Hello!\xde\xad\xbe\xef", name "Issuer:alice", issuer "Issuer", enums left unspecified (0)
  const secret = [0x48, 0x65, 0x6c, 0x6c, 0x6f, 0x21, 0xde, 0xad, 0xbe, 0xef];
  const name = [...new TextEncoder().encode('Issuer:alice')];
  const issuer = [...new TextEncoder().encode('Issuer')];
  const totpParams = [0x0a, secret.length, ...secret, 0x12, name.length, ...name, 0x1a, issuer.length, ...issuer, 0x30, 2];
  const hotpParams = [0x0a, secret.length, ...secret, 0x12, 1, 0x78, 0x30, 1, 0x38, 5];
  const payload = [0x0a, totpParams.length, ...totpParams, 0x0a, hotpParams.length, ...hotpParams, 0x10, 1, 0x18, 1, 0x20, 0, 0x28, 42];
  const data = encodeURIComponent(Buffer.from(payload).toString('base64'));

  const batch = totp.parseScannedText('otpauth-migration://offline?data=' + data);
  assert.strictEqual(batch.unsupported, 1);
  assert.strictEqual(batch.batchId, 42);
  assert.deepStrictEqual(batch.entries, [
    { issuer: 'Issuer', account: 'alice', secret: 'JBSWY3DPEHPK3PXP', algorithm: 'SHA1', digits: 6, period: 30 }
  ]);
});

test('isSameEntry compares what generates the codes', () => {
  const a = totp.createEntry({ issuer: 'A', secret: 'JBSWY3DPEHPK3PXP' });
  const b = totp.createEntry({ issuer: 'B', secret: 'jbsw y3dp ehpk 3pxp' });
  assert.ok(totp.isSameEntry(a, b));
  assert.ok(!totp.isSameEntry(a, Object.assign({}, b, { digits: 8 })));
});
