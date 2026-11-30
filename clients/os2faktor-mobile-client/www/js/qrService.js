/// QrService
/// =========
/// Scans QR codes with the camera (com.outsystems.plugins.barcode) and renders
/// QR codes (www/lib/qrcode-generator-2.0.4/qrcode.js)
function QrService() {
  var ERROR_CANCELLED = 'OS-PLUG-BARC-0006';
  var ERROR_NO_CAMERA_ACCESS = 'OS-PLUG-BARC-0007';

  /// The plugin's README says the result is the scanned text, but it is { ScanResult: text, format: ... },
  /// sent as an object on iOS and as that object serialized to a JSON string on Android
  function scannedText(result) {
    if (typeof result == 'string') {
      try {
        var parsed = JSON.parse(result);
        if (parsed && typeof parsed.ScanResult == 'string') {
          return parsed.ScanResult;
        }
      }
      catch (e) {
        // not JSON, so it is the scanned text itself
      }

      return result;
    }

    return (result && typeof result.ScanResult == 'string') ? result.ScanResult : '';
  }

  /// resolves with the scanned text, or null if the user cancelled. Rejects with a user facing message
  this.scan = function() {
    return new Promise(function(resolve, reject) {
      if (browserOnly || !window.cordova || !cordova.plugins || !cordova.plugins.OSBarcode) {
        reject('QR-scanneren er ikke tilgængelig på denne enhed.');
        return;
      }

      cordova.plugins.OSBarcode.scanBarcode({
        scanInstructions: 'Placer QR-koden i rammen',
        cameraDirection: 1,
        scanOrientation: 1,
        scanButton: false,
        hint: OSBarcodeConstants.Hint.QR_CODE,
        androidScanningLibrary: OSBarcodeConstants.AndroidScanningLibrary.MLKIT,
        cancelButtonAccessibilityLabel: 'Annuller',
        torchButtonOnAccessibilityLabel: 'Sluk lygten',
        torchButtonOffAccessibilityLabel: 'Tænd lygten'
      }, function(result) {
        resolve(scannedText(result));
      }, function(error) {
        var code = error && error.code;

        if (code == ERROR_CANCELLED) {
          resolve(null);
        }
        else if (code == ERROR_NO_CAMERA_ACCESS) {
          reject('OS2faktor har ikke adgang til kameraet. Giv adgang i telefonens indstillinger og prøv igen.');
        }
        else {
          logService.logg("QR scanning fejlede: " + JSON.stringify(error));
          reject('Der opstod en fejl under scanningen. Prøv igen.');
        }
      });
    });
  }

  /// returns an svg tag (string) with the QR code for the given text
  this.render = function(text) {
    var qr = qrcode(0, 'L');
    qr.addData(text, 'Byte');
    qr.make();

    return qr.createSvgTag({ cellSize: 4, margin: 4, scalable: true });
  }
}
