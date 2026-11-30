/// TotpUiService
/// =============
/// UI for the TOTP codes: the list on the main page, adding, deleting, import,
/// export, and the choice of keeping the codes when the device is reset
function TotpUiService() {
  var TICK_MILLIS = 500;
  var LONG_PRESS_MILLIS = 600;
  var LONG_PRESS_MAX_MOVE = 10;
  var EXPIRING_SECONDS = 5;
  var EXPORT_TIMEOUT_MILLIS = 2 * 60 * 1000;
  var SAVE_FAILED = 'Der opstod en fejl, og TOTP-koden blev ikke gemt. Prøv igen.';
  var DELETE_ALL_FAILED = 'Der opstod en fejl, og TOTP-koderne blev ikke slettet. Prøv igen.';

  var timer = null;
  var rendered = [];
  var exportState = null;
  var importState = null;

  // ------------------------------------------------------------------------
  // helpers
  // ------------------------------------------------------------------------

  function countText(count) {
    return count == 1 ? '1 TOTP-kode' : count + ' TOTP-koder';
  }

  function labelOf(entry) {
    return entry.issuer ? entry.issuer + (entry.account ? ' (' + entry.account + ')' : '') : entry.account;
  }

  // buttons are 1-based in the handler, like navigator.notification.confirm
  function confirmDialog(message, title, buttons, handler) {
    if (browserOnly) {
      handler(window.confirm(message) ? 1 : 2);
      return;
    }

    navigator.notification.confirm(message, handler, title, buttons);
  }

  function alertDialog(message, title, handler) {
    if (browserOnly) {
      window.alert(message);
      if (handler) {
        handler();
      }
      return;
    }

    navigator.notification.alert(message, handler || function() {}, title, 'OK');
  }

  function showToast(message) {
    var toast = $('#totp-toast');
    toast.text(message).stop(true, true).fadeIn(150);
    window.clearTimeout(toast.data('timeout'));
    toast.data('timeout', window.setTimeout(function() {
      toast.fadeOut(300);
    }, 1500));
  }

  // The textarea copy is tried first because it only works while the tap is being handled. Old WebViews
  // (e.g. 69 on Android 8-9) reject navigator.clipboard, and by the time that rejection arrives the tap is over
  function copyText(text) {
    if (copyWithTextarea(text)) {
      return Promise.resolve();
    }

    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }

    return Promise.reject();
  }

  function copyWithTextarea(text) {
    var textarea = $('<textarea readonly class="totp-copy-buffer"></textarea>').val(text).appendTo('body');
    var copied = false;

    try {
      textarea[0].select();
      textarea[0].setSelectionRange(0, text.length);
      copied = document.execCommand('copy');
    }
    catch (e) {
      copied = false;
    }

    textarea.remove();

    return copied;
  }

  function setSecureScreen(enabled) {
    if (window.SecureScreen) {
      (enabled ? SecureScreen.enable() : SecureScreen.disable()).catch(function(error) {
        logService.logg("Kunne ikke ændre skærmbeskyttelse: " + error);
      });
    }
  }

  function showBox(selector) {
    uiService.hideBoxes();
    $(selector).show();
    $('#navbar').collapse('hide');
  }

  // ------------------------------------------------------------------------
  // main page list
  // ------------------------------------------------------------------------

  this.init = function() {
    var pressTimer = null;
    var pressStart = null;
    var suppressClick = false;

    function cancelPress() {
      window.clearTimeout(pressTimer);
      pressTimer = null;
    }

    $('#totp-list').on('touchstart', '.totp-item', function(e) {
      var item = $(this);
      var touch = e.originalEvent.touches[0];
      pressStart = { x: touch.clientX, y: touch.clientY };
      suppressClick = false;

      cancelPress();
      pressTimer = window.setTimeout(function() {
        pressTimer = null;
        suppressClick = true;
        totpUiService.confirmDelete(item.data('id'));
      }, LONG_PRESS_MILLIS);
    });

    $('#totp-list').on('touchmove', '.totp-item', function(e) {
      var touch = e.originalEvent.touches[0];
      if (pressStart && (Math.abs(touch.clientX - pressStart.x) > LONG_PRESS_MAX_MOVE || Math.abs(touch.clientY - pressStart.y) > LONG_PRESS_MAX_MOVE)) {
        cancelPress();
      }
    });

    $('#totp-list').on('touchend touchcancel', '.totp-item', cancelPress);

    // the WebView's own long press menu would otherwise pop up
    $('#totp-list').on('contextmenu', '.totp-item', function(e) {
      e.preventDefault();
    });

    $('#totp-list').on('click', '.totp-item', function() {
      if (suppressClick) {
        suppressClick = false;
        return;
      }

      totpUiService.copyCode($(this).data('id'));
    });

    $('#totp-list').on('scroll', updateMoreIndicator);

    // the list is often rendered while the main page is still hidden (uiService.update shows it 250 ms later),
    // so count again whenever the list gets laid out or changes size. ResizeObserver needs WebView 64+, older
    // WebViews only recount on resize and once the page is shown (see showMain), but the app must still start
    if (window.ResizeObserver) {
      new ResizeObserver(updateMoreIndicator).observe($('#totp-list')[0]);
    }
    else {
      window.addEventListener('resize', updateMoreIndicator);
    }
  }

  /// shows how many codes are hidden below the visible part of the list, so users know to scroll
  function updateMoreIndicator() {
    var list = $('#totp-list')[0];
    var visibleBottom = list.getBoundingClientRect().bottom;
    var hidden = 0;

    $(list).children('.totp-item').each(function() {
      if (this.getBoundingClientRect().bottom > visibleBottom + 1) {
        hidden++;
      }
    });

    $('#totp-more-text').text(hidden == 1 ? '1 kode mere' : hidden + ' koder mere');
    $('#totp-more').toggle(hidden > 0);
  }

  this.scrollDown = function() {
    var list = $('#totp-list')[0];
    // a page at a time, keeping the fade's height of the last visible code on screen
    list.scrollBy({ top: list.clientHeight - $('#totp-more').outerHeight(), behavior: 'smooth' });
  }

  this.isAvailable = function() {
    return dbService.isSet('deviceId') && dbService.isSet('isPinCodeRegistered') && !remoteDeletePending();
  }

  /// called by uiService.update when the main page (#box-scan) is shown
  this.showMain = function() {
    var available = totpUiService.isAvailable();
    var entries = totpStorage.list();

    $('.totpMenuItem').toggle(available);
    $('#totp-requires-pin').toggle(!available);

    if (!available || entries.length == 0) {
      $('#totp-codes').hide();
      $('#totp-empty').show();
      return;
    }

    $('#totp-empty').hide();
    $('#totp-codes').show();

    var list = $('#totp-list').empty();
    rendered = [];

    entries.forEach(function(entry) {
      var current = $('<span class="totp-current"></span>');
      var next = $('<span class="totp-next"></span>');
      var bar = $('<div class="totp-progress-bar"></div>');
      var item = $('<div class="totp-item" role="button"></div>').attr('data-id', entry.id);

      var title = $('<div class="totp-title"></div>').append($('<span class="totp-issuer"></span>').text(entry.issuer || entry.account));
      if (entry.issuer && entry.account) {
        title.append(' ', $('<span class="totp-account"></span>').text('(' + entry.account + ')'));
      }
      item.append(title, $('<div class="totp-code-line"></div>').append(current, ' ', next), $('<div class="totp-progress"></div>').append(bar));
      list.append(item);

      rendered.push({ entry: entry, counter: -1, item: item, current: current, next: next, bar: bar });
    });

    tick();
    window.clearInterval(timer);
    timer = window.setInterval(tick, TICK_MILLIS);
    updateMoreIndicator();

    // without ResizeObserver, count again once uiService.update has shown the page (after 250 ms)
    if (!window.ResizeObserver) {
      window.setTimeout(updateMoreIndicator, 300);
    }
  }

  function tick() {
    var now = Date.now();

    rendered.forEach(function(row) {
      var counter = totpService.counterAt(row.entry, now);
      if (counter != row.counter) {
        var codes = totpService.getCodes(row.entry, now);
        row.counter = counter;
        row.current.text(totpService.formatCode(codes.current));
        row.next.text('(næste: ' + totpService.formatCode(codes.next) + ')');
      }

      var remaining = row.entry.period - (now / 1000) % row.entry.period;
      row.bar.css('width', (remaining / row.entry.period * 100) + '%');
      row.item.toggleClass('expiring', remaining <= EXPIRING_SECONDS);
    });
  }

  /// called by uiService.hideBoxes, stops everything that only runs while a TOTP page is shown
  this.onHide = function() {
    window.clearInterval(timer);
    timer = null;
    rendered = [];

    if (exportState) {
      window.clearTimeout(exportState.timeout);
      exportState = null;
      $('#totp-export-qr').empty();
      setSecureScreen(false);
    }
  }

  this.copyCode = function(id) {
    var entry = totpStorage.find(id);
    if (!entry) {
      return;
    }

    var code = totpService.getCodes(entry, Date.now()).current;
    copyText(code).then(function() {
      showToast('Koden er kopieret');
    }, function() {
      showToast('Koden kunne ikke kopieres');
    });
  }

  this.confirmDelete = function(id) {
    var entry = totpStorage.find(id);
    if (!entry) {
      return;
    }

    confirmDialog('Vil du slette TOTP-koden for ' + labelOf(entry) + '? Den kan ikke gendannes, og du kan miste adgangen til tjenesten, hvis du ikke har en anden måde at logge ind på.',
      'Slet TOTP-kode', ['Slet', 'Annuller'], function(button) {
        if (button == 1) {
          totpStorage.remove(id);
          logService.logg("TOTP-kode slettet");
          totpUiService.showMain();
        }
      });
  }

  // ------------------------------------------------------------------------
  // adding
  // ------------------------------------------------------------------------

  this.openAdd = function() {
    showBox('#box-totp-add');

    $('#totp-add-form')[0].reset();
    $('#totp-add-advanced').hide();
    $('#totp-add-advanced-toggle').attr('aria-expanded', 'false');
    $('#totpAddErrorMsg').hide();
  }

  this.toggleAdvanced = function() {
    var advanced = $('#totp-add-advanced').toggle();
    $('#totp-add-advanced-toggle').attr('aria-expanded', advanced.is(':visible') ? 'true' : 'false');
  }

  this.saveManual = function() {
    var entry;
    try {
      entry = totpService.createEntry({
        issuer: $('#totp-add-issuer').val(),
        account: $('#totp-add-account').val(),
        secret: $('#totp-add-secret').val(),
        algorithm: $('#totp-add-algorithm').val(),
        digits: $('#totp-add-digits').val(),
        period: $('#totp-add-period').val()
      });
    }
    catch (e) {
      $('#totpAddErrorMsg').text(e.message).show();
      return;
    }

    if (totpStorage.contains(entry)) {
      $('#totpAddErrorMsg').text('Denne TOTP-kode findes allerede.').show();
      return;
    }

    totpStorage.addAll([entry], function(result) {
      if (result.failed) {
        $('#totpAddErrorMsg').text(SAVE_FAILED).show();
        return;
      }

      logService.logg("TOTP-kode tilføjet manuelt");
      uiService.update();
      showToast('TOTP-koden er tilføjet');
    });
  }

  /// used by both "Scan QR-kode" when adding and by the import menu item, both kinds of QR codes are accepted
  this.scan = function() {
    $('#navbar').collapse('hide');

    qrService.scan().then(function(text) {
      if (text != null) {
        handleScannedText(text);
      }
      else if (importState) {
        // cancelled while importing a multi part export, the QR codes scanned so far are already saved
        finishImport();
      }
    }, function(message) {
      // the scanner failed while importing a multi part export, finish with what was saved once the error is closed
      alertDialog(message, 'QR-scanner', importState ? finishImport : null);
    });
  }

  this.scanImport = function() {
    importState = null;
    totpUiService.scan();
  }

  function handleScannedText(text) {
    var result;
    try {
      result = totpService.parseScannedText(text);
    }
    catch (e) {
      if (!(e instanceof totpService.TotpError)) {
        logService.logg("Fejl ved læsning af QR-kode: " + e);
      }
      alertDialog(e instanceof totpService.TotpError ? e.message : 'QR-koden kunne ikke læses.', 'Ugyldig QR-kode');
      return;
    }

    if (result.type == 'single') {
      addScannedEntry(result.entry);
    }
    else {
      importBatch(result);
    }
  }

  function addScannedEntry(entry) {
    if (totpStorage.contains(entry)) {
      alertDialog('Denne TOTP-kode findes allerede.', 'Tilføj TOTP-kode');
      return;
    }

    confirmDialog('Vil du tilføje TOTP-koden for ' + labelOf(entry) + '?', 'Tilføj TOTP-kode', ['Tilføj', 'Annuller'], function(button) {
      if (button == 1) {
        totpStorage.addAll([entry], function(result) {
          if (result.failed) {
            alertDialog(SAVE_FAILED, 'Tilføj TOTP-kode');
            return;
          }

          logService.logg("TOTP-kode tilføjet via QR-kode");
          uiService.update();
          showToast('TOTP-koden er tilføjet');
        });
      }
    });
  }

  // ------------------------------------------------------------------------
  // import (Google Authenticator compatible, possibly several QR codes)
  // ------------------------------------------------------------------------

  function importBatch(batch) {
    if (!importState || importState.batchId != batch.batchId) {
      importState = { batchId: batch.batchId, scanned: {}, added: 0, existing: 0, unsupported: 0, failed: 0 };
    }

    // the same QR code scanned twice
    if (importState.scanned[batch.batchIndex]) {
      continueImport(batch);
      return;
    }

    importState.scanned[batch.batchIndex] = true;
    importState.unsupported += batch.unsupported;

    totpStorage.addAll(batch.entries, function(result) {
      importState.added += result.added;
      importState.existing += result.existing;
      if (result.failed) {
        importState.failed += batch.entries.length - result.existing;
      }

      continueImport(batch);
    });
  }

  /// asks for the next QR code of a multi part export, or finishes the import
  function continueImport(batch) {
    var scannedCount = Object.keys(importState.scanned).length;
    if (scannedCount < batch.batchSize) {
      confirmDialog('QR-kode ' + scannedCount + ' af ' + batch.batchSize + ' er importeret. Scan den næste QR-kode.',
        'Importer TOTP-koder', ['Scan næste', 'Afslut'], function(button) {
          if (button == 1) {
            totpUiService.scan();
          }
          else {
            finishImport();
          }
        });
      return;
    }

    finishImport();
  }

  function finishImport() {
    var message = countText(importState.added) + ' importeret.';
    if (importState.existing > 0) {
      message += ' ' + countText(importState.existing) + ' fandtes allerede.';
    }
    if (importState.unsupported > 0) {
      message += ' ' + countText(importState.unsupported) + ' kunne ikke importeres, fordi typen ikke understøttes.';
    }
    if (importState.failed > 0) {
      message += ' ' + countText(importState.failed) + ' kunne ikke gemmes på grund af en fejl.';
    }

    logService.logg("TOTP import: " + message);
    importState = null;

    uiService.update();
    alertDialog(message, 'Importer TOTP-koder');
  }

  // ------------------------------------------------------------------------
  // export
  // ------------------------------------------------------------------------

  this.openExport = function() {
    if (totpStorage.count() == 0) {
      $('#navbar').collapse('hide');
      alertDialog('Der er ingen TOTP-koder at eksportere.', 'Eksporter TOTP-koder');
      return;
    }

    showBox('#box-totp-export-auth');

    var pin6 = dbService.isSet('isPin6');
    $('#box-totp-export-auth .pin6').toggle(pin6);
    pinboxes = $('#box-totp-export-auth ' + (pin6 ? '.pin6-pinfill' : '.pin4-pinfill'));
    pinboxes.removeClass('filled');
    pin = '';

    $('#totpExportAuthErrorMsg').hide();

    var biometrics = dbService.getValue('biometrics') === 'true';
    $('#totpExportBioButton').toggle(biometrics);

    // like the login page, ask for the fingerprint right away (after the menu has closed)
    if (biometrics) {
      window.setTimeout(function() {
        if ($('#box-totp-export-auth').is(':visible')) {
          totpUiService.exportBiometric();
        }
      }, 250);
    }
  }

  this.exportPinEntered = function(enteredPin) {
    backendService.validatePincode(enteredPin, function(result) {
      if (result.valid) {
        showExport();
      }
      else if (result.locked) {
        $('#totpExportAuthErrorMsg').text('2-faktor enheden er låst indtil ' + result.lockedUntil).show();
      }
      else {
        $('#totpExportAuthErrorMsg').text('Forkert pin!').show();
      }
    });
  }

  this.exportBiometric = function() {
    Fingerprint.show({
      description: "Bekræft eksport af TOTP-koder"
    }, function() {
      showExport();
    }, function(error) {
      logService.logg("Biometri ikke godkendt til eksport " + error.message);
      $('#totpExportAuthErrorMsg').text('Biometrisk godkendelse fejlede').show();
    });
  }

  function showExport() {
    // the PIN is checked online, the user may have tapped Annuller while waiting for the answer
    if (!$('#box-totp-export-auth').is(':visible')) {
      return;
    }

    var result = totpService.buildMigrationUris(totpStorage.list());

    showBox('#box-totp-export');
    setSecureScreen(true);

    exportState = {
      uris: result.uris,
      index: 0,
      timeout: window.setTimeout(function() {
        logService.logg("Eksport lukket automatisk");
        uiService.update();
      }, EXPORT_TIMEOUT_MILLIS)
    };

    if (result.excluded.length > 0) {
      $('#totp-export-excluded')
        .text(countText(result.excluded.length) + ' kan ikke eksporteres, fordi de skifter med et andet interval end 30 sekunder: ' +
          result.excluded.map(labelOf).join(', '))
        .show();
    }
    else {
      $('#totp-export-excluded').hide();
    }

    logService.logg("TOTP-koder vist til eksport");
    showExportPage();
  }

  function showExportPage() {
    var count = exportState.uris.length;

    if (count == 0) {
      $('#totp-export-qr').empty();
      $('#totp-export-page').text('');
      $('#totp-export-nav').hide();
      return;
    }

    $('#totp-export-qr').html(qrService.render(exportState.uris[exportState.index]));
    $('#totp-export-page').text(count > 1 ? 'QR-kode ' + (exportState.index + 1) + ' af ' + count : '');
    $('#totp-export-nav').toggle(count > 1);
    $('#totp-export-prev').prop('disabled', exportState.index == 0);
    $('#totp-export-next').prop('disabled', exportState.index == count - 1);
  }

  this.exportPage = function(delta) {
    if (exportState) {
      exportState.index = Math.max(0, Math.min(exportState.uris.length - 1, exportState.index + delta));
      showExportPage();
    }
  }

  // ------------------------------------------------------------------------
  // device reset
  // ------------------------------------------------------------------------

  /// shows the TOTP warning in a reset box, if there are any TOTP codes
  this.prepareResetChoice = function(boxSelector) {
    var count = totpStorage.count();
    var choice = $(boxSelector + ' .totp-reset-choice');

    choice.toggle(count > 0);
    choice.find('.totp-count').text(countText(count));
    choice.find('input[value="keep"]').prop('checked', true);
  }

  /// runs reset() after asking for confirmation if the TOTP codes are to be deleted
  this.resetWithChoice = function(boxSelector, reset) {
    var count = totpStorage.count();
    var keepCodes = $(boxSelector + ' .totp-reset-choice input[value="keep"]').is(':checked');
    var deleteCodes = count > 0 && !keepCodes;

    if (!deleteCodes) {
      reset();
      return;
    }

    confirmDialog('Er du sikker? ' + countText(count) + ' slettes permanent og kan ikke gendannes.',
      'Slet TOTP-koder', ['Slet og nulstil', 'Annuller'], function(button) {
        if (button == 1) {
          // the device is only reset once the codes are really gone, so a failed delete can be retried
          totpStorage.removeAll(function(deleted) {
            if (!deleted) {
              alertDialog(DELETE_ALL_FAILED + ' Enheden er ikke nulstillet.', 'Slet TOTP-koder');
              return;
            }

            reset();
          });
        }
      });
  }

  // ------------------------------------------------------------------------
  // device deleted centrally
  // ------------------------------------------------------------------------

  /// called when the backend reports that the device no longer exists
  this.onDeviceDeletedCentrally = function() {
    if (totpStorage.count() > 0) {
      dbService.setValue('totpDeletePending', true);
    }
  }

  function remoteDeletePending() {
    return dbService.getValue('totpDeletePending') === 'true';
  }

  this.isRemoteDeletePending = remoteDeletePending;

  this.deleteAfterRemoteDelete = function(handler) {
    if (!remoteDeletePending()) {
      handler();
      return;
    }

    var count = totpStorage.count();
    totpStorage.removeAll(function(deleted) {
      if (deleted) {
        dbService.deleteValue('totpDeletePending');
        logService.logg(countText(count) + " slettet, fordi enheden er slettet centralt");
      }
      else {
        logService.logg("Kunne ikke slette " + countText(count) + " efter central sletning");
      }

      handler();
    });
  }
}
