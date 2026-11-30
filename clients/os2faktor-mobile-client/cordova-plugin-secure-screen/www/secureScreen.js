var exec = require('cordova/exec');

var SecureScreen = {
  /** Blocks screenshots, screen recording and the app switcher preview */
  enable: function () {
    return new Promise(function (resolve, reject) {
      exec(resolve, reject, 'SecureScreenPlugin', 'enable', []);
    });
  },

  /** Allows screenshots again */
  disable: function () {
    return new Promise(function (resolve, reject) {
      exec(resolve, reject, 'SecureScreenPlugin', 'disable', []);
    });
  }
};

module.exports = SecureScreen;
