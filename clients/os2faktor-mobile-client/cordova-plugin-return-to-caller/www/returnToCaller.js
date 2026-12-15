var exec = require('cordova/exec');

var ReturnToCaller = {
  /** Sends the app to the back; Android shows the app that was in front before it */
  moveToBack: function () {
    return new Promise(function (resolve, reject) {
      exec(resolve, reject, 'ReturnToCallerPlugin', 'moveToBack', []);
    });
  }
};

module.exports = ReturnToCaller;
