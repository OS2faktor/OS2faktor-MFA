/// TotpService
/// ===========
/// Pure TOTP logic without UI or storage: base32, parsing of otpauth:// URIs,
/// Google Authenticator's otpauth-migration:// export format, and generating
/// codes as defined in RFC 6238. Requires jsSHA (www/lib/jssha-3.3.2/sha.js).
///
/// An entry is a plain object:
///   { issuer, account, secret (base32), algorithm ('SHA1' | 'SHA256' | 'SHA512'), digits (6 | 8), period (seconds) }
function TotpService() {
  var BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  var HASH_NAMES = { 'SHA1': 'SHA-1', 'SHA256': 'SHA-256', 'SHA512': 'SHA-512' };
  var MIN_SECRET_BYTES = 10;
  var MAX_PERIOD = 300;

  // enum values from Google Authenticator's MigrationPayload protobuf
  var MIGRATION_ALGORITHMS = { 1: 'SHA1', 2: 'SHA256', 3: 'SHA512' };
  var MIGRATION_DIGITS = { 1: 6, 2: 8 };
  var MIGRATION_TYPE_TOTP = 2;
  // the migration format has no period field, Google Authenticator always uses 30 seconds
  var MIGRATION_PERIOD = 30;
  // 5 entries give a QR code of about 85x85 modules, which scans reliably from another phone's screen
  var MIGRATION_BATCH_SIZE = 5;

  var self = this;

  /// Error with a user facing (danish) message
  function TotpError(message) {
    this.name = 'TotpError';
    this.message = message;
  }
  TotpError.prototype = Object.create(Error.prototype);
  this.TotpError = TotpError;

  // ------------------------------------------------------------------------
  // base32
  // ------------------------------------------------------------------------

  this.normalizeSecret = function(secret) {
    return String(secret || '').replace(/[\s-]/g, '').replace(/=+$/, '').toUpperCase();
  }

  this.base32Decode = function(secret) {
    var input = self.normalizeSecret(secret);
    if (!/^[A-Z2-7]+$/.test(input)) {
      throw new TotpError('Nøglen er ugyldig. Den må kun indeholde bogstaverne A-Z og tallene 2-7.');
    }

    var bytes = [];
    var bits = 0;
    var value = 0;
    for (var i = 0; i < input.length; i++) {
      value = (value << 5) | BASE32_ALPHABET.indexOf(input.charAt(i));
      bits += 5;

      if (bits >= 8) {
        bits -= 8;
        bytes.push((value >>> bits) & 0xff);
        value &= (1 << bits) - 1;
      }
    }

    return new Uint8Array(bytes);
  }

  this.base32Encode = function(bytes) {
    var output = '';
    var bits = 0;
    var value = 0;
    for (var i = 0; i < bytes.length; i++) {
      value = (value << 8) | bytes[i];
      bits += 8;

      while (bits >= 5) {
        bits -= 5;
        output += BASE32_ALPHABET.charAt((value >>> bits) & 0x1f);
      }
      value &= (1 << bits) - 1;
    }

    if (bits > 0) {
      output += BASE32_ALPHABET.charAt((value << (5 - bits)) & 0x1f);
    }

    return output;
  }

  // ------------------------------------------------------------------------
  // validation
  // ------------------------------------------------------------------------

  function isMissing(value) {
    return value === undefined || value === null || value === '';
  }

  /// validates and normalizes an entry, throws TotpError if it is not usable
  this.createEntry = function(fields) {
    var entry = {
      issuer: String(fields.issuer || '').trim(),
      account: String(fields.account || '').trim(),
      secret: self.normalizeSecret(fields.secret),
      algorithm: String(fields.algorithm || 'SHA1').toUpperCase().replace('-', ''),
      digits: isMissing(fields.digits) ? 6 : parseInt(fields.digits, 10),
      period: isMissing(fields.period) ? 30 : parseInt(fields.period, 10)
    };

    if (entry.secret.length == 0) {
      throw new TotpError('Der er ikke angivet en nøgle.');
    }

    if (self.base32Decode(entry.secret).length < MIN_SECRET_BYTES) {
      throw new TotpError('Nøglen er for kort. Kontroller at den er indtastet korrekt.');
    }

    if (!HASH_NAMES[entry.algorithm]) {
      throw new TotpError('Algoritmen ' + entry.algorithm + ' understøttes ikke.');
    }

    if (entry.digits != 6 && entry.digits != 8) {
      throw new TotpError('Kun koder med 6 eller 8 cifre understøttes.');
    }

    if (isNaN(entry.period) || entry.period < 1 || entry.period > MAX_PERIOD) {
      throw new TotpError('Intervallet skal være mellem 1 og ' + MAX_PERIOD + ' sekunder.');
    }

    if (entry.issuer.length == 0 && entry.account.length == 0) {
      throw new TotpError('Angiv en udsteder eller en konto, så koden kan genkendes.');
    }

    return entry;
  }

  /// two entries are the same if they generate the same codes
  this.isSameEntry = function(a, b) {
    return self.normalizeSecret(a.secret) == self.normalizeSecret(b.secret) &&
      a.algorithm == b.algorithm &&
      a.digits == b.digits &&
      a.period == b.period;
  }

  // ------------------------------------------------------------------------
  // code generation (RFC 4226 / RFC 6238)
  // ------------------------------------------------------------------------

  this.generateHotp = function(entry, counter) {
    var message = new Uint8Array(8);
    var high = Math.floor(counter / 0x100000000);
    var low = counter >>> 0;
    for (var i = 3; i >= 0; i--) {
      message[i] = high & 0xff;
      message[i + 4] = low & 0xff;
      high >>>= 8;
      low >>>= 8;
    }

    var hmac = new jsSHA(HASH_NAMES[entry.algorithm], 'UINT8ARRAY', {
      hmacKey: { value: self.base32Decode(entry.secret), format: 'UINT8ARRAY' }
    });
    hmac.update(message);
    var hash = hmac.getHash('UINT8ARRAY');

    var offset = hash[hash.length - 1] & 0x0f;
    var binary = ((hash[offset] & 0x7f) << 24) |
      (hash[offset + 1] << 16) |
      (hash[offset + 2] << 8) |
      hash[offset + 3];

    var code = String(binary % Math.pow(10, entry.digits));
    while (code.length < entry.digits) {
      code = '0' + code;
    }

    return code;
  }

  this.counterAt = function(entry, timeMillis) {
    return Math.floor(timeMillis / 1000 / entry.period);
  }

  /// returns the current and next code, and how many seconds the current code is still valid
  this.getCodes = function(entry, timeMillis) {
    var counter = self.counterAt(entry, timeMillis);

    return {
      counter: counter,
      current: self.generateHotp(entry, counter),
      next: self.generateHotp(entry, counter + 1),
      secondsRemaining: entry.period - Math.floor(timeMillis / 1000) % entry.period
    };
  }

  /// "123456" -> "123 456", "12345678" -> "1234 5678"
  this.formatCode = function(code) {
    var half = code.length / 2;
    return code.substring(0, half) + ' ' + code.substring(half);
  }

  // ------------------------------------------------------------------------
  // otpauth:// URIs
  // ------------------------------------------------------------------------

  function decodeComponent(value, plusIsSpace) {
    try {
      return decodeURIComponent(plusIsSpace ? value.replace(/\+/g, ' ') : value);
    }
    catch (e) {
      throw new TotpError('QR-koden indeholder ugyldige tegn.');
    }
  }

  function parseQuery(query) {
    var params = {};
    if (!query) {
      return params;
    }

    var pairs = query.split('&');
    for (var i = 0; i < pairs.length; i++) {
      var index = pairs[i].indexOf('=');
      if (index > 0) {
        params[pairs[i].substring(0, index).toLowerCase()] = decodeComponent(pairs[i].substring(index + 1), true);
      }
    }

    return params;
  }

  function parseOtpauth(text) {
    var match = /^otpauth:\/\/([^\/?#]+)\/([^?#]*)(?:\?([^#]*))?/i.exec(text);
    if (!match) {
      throw new TotpError('QR-koden er ikke en gyldig TOTP-kode.');
    }

    if (match[1].toLowerCase() == 'hotp') {
      throw new TotpError('Tællerbaserede koder (HOTP) understøttes ikke, kun tidsbaserede koder (TOTP).');
    }

    if (match[1].toLowerCase() != 'totp') {
      throw new TotpError('QR-koden er ikke en gyldig TOTP-kode.');
    }

    var label = decodeComponent(match[2], false);
    var params = parseQuery(match[3]);
    var labelIssuer = '';
    var account = label;
    var separator = label.indexOf(':');
    if (separator >= 0) {
      labelIssuer = label.substring(0, separator);
      account = label.substring(separator + 1);
    }

    return self.createEntry({
      issuer: params.issuer || labelIssuer,
      account: account,
      secret: params.secret,
      algorithm: params.algorithm,
      digits: params.digits,
      period: params.period
    });
  }

  // ------------------------------------------------------------------------
  // otpauth-migration:// (Google Authenticator export) - minimal protobuf
  // ------------------------------------------------------------------------

  function ProtoReader(bytes) {
    var pos = 0;

    this.hasMore = function() {
      return pos < bytes.length;
    }

    this.readVarint = function() {
      var result = 0;
      var factor = 1;
      var b;
      do {
        if (pos >= bytes.length) {
          throw new TotpError('QR-koden er beskadiget.');
        }
        b = bytes[pos++];
        result += (b & 0x7f) * factor;
        factor *= 128;
      } while (b & 0x80);

      return result;
    }

    this.readBytes = function() {
      var length = this.readVarint();
      if (pos + length > bytes.length) {
        throw new TotpError('QR-koden er beskadiget.');
      }
      var result = bytes.subarray(pos, pos + length);
      pos += length;

      return result;
    }

    this.skip = function(wireType) {
      if (wireType == 0) {
        this.readVarint();
      }
      else if (wireType == 1) {
        pos += 8;
      }
      else if (wireType == 2) {
        this.readBytes();
      }
      else if (wireType == 5) {
        pos += 4;
      }
      else {
        throw new TotpError('QR-koden er beskadiget.');
      }
    }

    /// calls handler(fieldNumber, wireType) for each field, the handler must consume or skip the value
    this.forEachField = function(handler) {
      while (this.hasMore()) {
        var tag = this.readVarint();
        handler(Math.floor(tag / 8), tag % 8);
      }
    }
  }

  function ProtoWriter() {
    var bytes = [];

    this.writeVarint = function(value) {
      while (value > 0x7f) {
        bytes.push((value % 128) | 0x80);
        value = Math.floor(value / 128);
      }
      bytes.push(value);
    }

    this.writeVarintField = function(field, value) {
      this.writeVarint(field * 8);
      this.writeVarint(value);
    }

    this.writeBytesField = function(field, value) {
      this.writeVarint(field * 8 + 2);
      this.writeVarint(value.length);
      for (var i = 0; i < value.length; i++) {
        bytes.push(value[i]);
      }
    }

    this.writeStringField = function(field, value) {
      this.writeBytesField(field, new TextEncoder().encode(value));
    }

    this.toBytes = function() {
      return new Uint8Array(bytes);
    }
  }

  function base64ToBytes(value) {
    var binary;
    try {
      binary = atob(value.replace(/-/g, '+').replace(/_/g, '/').replace(/\s/g, ''));
    }
    catch (e) {
      throw new TotpError('QR-koden er beskadiget.');
    }

    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }

    return bytes;
  }

  function bytesToBase64(bytes) {
    var binary = '';
    for (var i = 0; i < bytes.length; i++) {
      binary += String.fromCharCode(bytes[i]);
    }

    return btoa(binary);
  }

  function decodeOtpParameters(bytes) {
    var reader = new ProtoReader(bytes);
    var decoder = new TextDecoder();
    var raw = { secret: null, name: '', issuer: '', algorithm: 1, digits: 1, type: MIGRATION_TYPE_TOTP };

    reader.forEachField(function(field, wireType) {
      if (field == 1 && wireType == 2) {
        raw.secret = reader.readBytes();
      }
      else if (field == 2 && wireType == 2) {
        raw.name = decoder.decode(reader.readBytes());
      }
      else if (field == 3 && wireType == 2) {
        raw.issuer = decoder.decode(reader.readBytes());
      }
      else if (field == 4 && wireType == 0) {
        raw.algorithm = reader.readVarint();
      }
      else if (field == 5 && wireType == 0) {
        raw.digits = reader.readVarint();
      }
      else if (field == 6 && wireType == 0) {
        raw.type = reader.readVarint();
      }
      else {
        reader.skip(wireType);
      }
    });

    return raw;
  }

  function parseMigration(text) {
    var match = /[?&]data=([^&#]*)/.exec(text);
    if (!match) {
      throw new TotpError('QR-koden er ikke en gyldig eksport.');
    }

    var reader = new ProtoReader(base64ToBytes(decodeComponent(match[1], false)));
    var result = { entries: [], unsupported: 0, batchSize: 1, batchIndex: 0, batchId: 0 };

    reader.forEachField(function(field, wireType) {
      if (field == 1 && wireType == 2) {
        var raw = decodeOtpParameters(reader.readBytes());
        var algorithm = raw.algorithm == 0 ? 'SHA1' : MIGRATION_ALGORITHMS[raw.algorithm];
        var digits = raw.digits == 0 ? 6 : MIGRATION_DIGITS[raw.digits];

        if (raw.type != MIGRATION_TYPE_TOTP || !raw.secret || !algorithm || !digits) {
          result.unsupported++;
          return;
        }

        // Google Authenticator uses "issuer:account" as name for some accounts
        var account = raw.name;
        if (raw.issuer && account.indexOf(raw.issuer + ':') == 0) {
          account = account.substring(raw.issuer.length + 1);
        }

        try {
          result.entries.push(self.createEntry({
            issuer: raw.issuer,
            account: account.trim(),
            secret: self.base32Encode(raw.secret),
            algorithm: algorithm,
            digits: digits,
            period: MIGRATION_PERIOD
          }));
        }
        catch (e) {
          result.unsupported++;
        }
      }
      else if (field == 3 && wireType == 0) {
        result.batchSize = reader.readVarint();
      }
      else if (field == 4 && wireType == 0) {
        result.batchIndex = reader.readVarint();
      }
      else if (field == 5 && wireType == 0) {
        result.batchId = reader.readVarint();
      }
      else {
        reader.skip(wireType);
      }
    });

    return result;
  }

  /// Builds Google Authenticator compatible export URIs, split in batches so each QR code stays scannable.
  /// Returns { uris: [...], excluded: [entries that cannot be represented in the format] }
  this.buildMigrationUris = function(entries) {
    var exportable = [];
    var excluded = [];
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].period == MIGRATION_PERIOD) {
        exportable.push(entries[i]);
      }
      else {
        excluded.push(entries[i]);
      }
    }

    var batchCount = Math.ceil(exportable.length / MIGRATION_BATCH_SIZE);
    var batchId = Math.floor(Math.random() * 0x7fffffff);
    var uris = [];

    for (var batch = 0; batch < batchCount; batch++) {
      var payload = new ProtoWriter();
      var slice = exportable.slice(batch * MIGRATION_BATCH_SIZE, (batch + 1) * MIGRATION_BATCH_SIZE);

      for (var j = 0; j < slice.length; j++) {
        var parameters = new ProtoWriter();
        parameters.writeBytesField(1, self.base32Decode(slice[j].secret));
        parameters.writeStringField(2, slice[j].account || slice[j].issuer);
        if (slice[j].issuer) {
          parameters.writeStringField(3, slice[j].issuer);
        }
        parameters.writeVarintField(4, { 'SHA1': 1, 'SHA256': 2, 'SHA512': 3 }[slice[j].algorithm]);
        parameters.writeVarintField(5, slice[j].digits == 8 ? 2 : 1);
        parameters.writeVarintField(6, MIGRATION_TYPE_TOTP);

        payload.writeBytesField(1, parameters.toBytes());
      }

      payload.writeVarintField(2, 1);
      payload.writeVarintField(3, batchCount);
      payload.writeVarintField(4, batch);
      payload.writeVarintField(5, batchId);

      uris.push('otpauth-migration://offline?data=' + encodeURIComponent(bytesToBase64(payload.toBytes())));
    }

    return { uris: uris, excluded: excluded };
  }

  // ------------------------------------------------------------------------
  // scanned QR codes
  // ------------------------------------------------------------------------

  /// Parses the text of a scanned QR code. Returns
  ///   { type: 'single', entry }                                                   for otpauth://
  ///   { type: 'migration', entries, unsupported, batchSize, batchIndex, batchId } for otpauth-migration://
  /// and throws TotpError for anything else
  this.parseScannedText = function(text) {
    text = String(text || '').trim();

    if (/^otpauth:\/\//i.test(text)) {
      return { type: 'single', entry: parseOtpauth(text) };
    }

    if (/^otpauth-migration:\/\//i.test(text)) {
      var migration = parseMigration(text);
      migration.type = 'migration';

      return migration;
    }

    throw new TotpError('QR-koden er ikke en TOTP-kode eller en eksport af TOTP-koder.');
  }
}

if (typeof module !== 'undefined') {
  module.exports = TotpService;
}
