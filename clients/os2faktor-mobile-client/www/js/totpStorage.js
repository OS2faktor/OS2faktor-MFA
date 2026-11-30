/// TotpStorage
/// ===========
/// Stores the TOTP entries in the totp table of the SQL database, and keeps a
/// copy in memory like DBService does. The entries are deliberately NOT removed
/// by dbService.deleteAll().
function TotpStorage() {
  var entries = [];
  // entries whose insert has not completed yet, so a quick second add (e.g. a double tap on Gem) is still a duplicate
  var inserting = [];

  function database() {
    return dbService.getDatabase();
  }

  function logError(action) {
    return function(error) {
      logService.logg("TOTP database fejl ved " + action + ": " + (error && error.message));
    };
  }

  this.init = function(handler) {
    if (browserOnly) {
      handler(true);
      return;
    }

    database().transaction(function(tx) {
      tx.executeSql('CREATE TABLE IF NOT EXISTS totp (id INTEGER PRIMARY KEY AUTOINCREMENT, issuer TEXT, account TEXT, secret TEXT, algorithm TEXT, digits INTEGER, period INTEGER)');

      tx.executeSql('SELECT * FROM totp ORDER BY id', [], function(tx, rs) {
        entries = [];
        for (var i = 0; i < rs.rows.length; i++) {
          var row = rs.rows.item(i);
          entries.push({
            id: row.id,
            issuer: row.issuer,
            account: row.account,
            secret: row.secret,
            algorithm: row.algorithm,
            digits: row.digits,
            period: row.period
          });
        }
      });
    }, function(error) {
      logService.logg("TOTP database initialisering fejlede: " + error.message);
      handler(false);
    }, function() {
      handler(true);
    });
  }

  this.list = function() {
    return entries.slice();
  }

  this.count = function() {
    return entries.length;
  }

  this.find = function(id) {
    for (var i = 0; i < entries.length; i++) {
      if (entries[i].id == id) {
        return entries[i];
      }
    }

    return null;
  }

  this.contains = function(entry) {
    return entries.concat(inserting).some(function(other) {
      return totpService.isSameEntry(other, entry);
    });
  }

  /// Adds the entries (validated by totpService.createEntry) that are not stored already, in one transaction.
  this.addAll = function(newEntries, handler) {
    var toAdd = [];
    var existing = 0;

    newEntries.forEach(function(entry) {
      var duplicate = totpStorage.contains(entry) || toAdd.some(function(other) {
        return totpService.isSameEntry(other, entry);
      });

      if (duplicate) {
        existing++;
        return;
      }

      toAdd.push({
        issuer: entry.issuer,
        account: entry.account,
        secret: entry.secret,
        algorithm: entry.algorithm,
        digits: entry.digits,
        period: entry.period
      });
    });

    function done(failed) {
      handler({ added: failed ? 0 : toAdd.length, existing: existing, failed: failed });
    }

    if (toAdd.length == 0) {
      done(false);
      return;
    }

    // no database when running in a desktop browser during development
    if (browserOnly) {
      toAdd.forEach(function(stored) {
        stored.id = entries.reduce(function(max, entry) { return Math.max(max, entry.id); }, 0) + 1;
        entries.push(stored);
      });
      done(false);
      return;
    }

    inserting = inserting.concat(toAdd);

    function insertCompleted() {
      inserting = inserting.filter(function(entry) {
        return toAdd.indexOf(entry) < 0;
      });
    }

    database().transaction(function(tx) {
      toAdd.forEach(function(stored) {
        tx.executeSql('INSERT INTO totp (issuer, account, secret, algorithm, digits, period) VALUES (?, ?, ?, ?, ?, ?)',
          [stored.issuer, stored.account, stored.secret, stored.algorithm, stored.digits, stored.period], function(tx, rs) {
            // assign newly created id to the result
            stored.id = rs.insertId;
          });
      });
    }, function(error) {
      insertCompleted();
      logError('oprettelse')(error);
      done(true);
    }, function() {
      insertCompleted();
      entries = entries.concat(toAdd);
      done(false);
    });
  }

  this.remove = function(id) {
    entries = entries.filter(function(entry) {
      return entry.id != id;
    });

    if (!browserOnly) {
      database().transaction(function(tx) {
        tx.executeSql('DELETE FROM totp WHERE id = ?', [id]);
      }, logError('sletning'));
    }
  }

  this.removeAll = function(handler) {
    function deleted() {
      entries = [];
      logService.logg("Alle TOTP-koder slettet");
      handler(true);
    }

    if (browserOnly) {
      deleted();
      return;
    }

    database().transaction(function(tx) {
      tx.executeSql('DELETE FROM totp');
    }, function(error) {
      logError('sletning af alle')(error);
      handler(false);
    }, deleted);
  }
}
