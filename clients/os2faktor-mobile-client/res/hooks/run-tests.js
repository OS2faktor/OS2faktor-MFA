// Runs the unit tests in test/ before every build (also `cordova run`) and stops the build if one fails.
// The output is only shown when a test fails. Skipped when test/ is not there, e.g. in the Docker build,
// which only copies the folders it needs.
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

module.exports = function (context) {
    const testDir = path.join(context.opts.projectRoot, 'test');
    if (!fs.existsSync(testDir)) {
        return;
    }

    const files = fs.readdirSync(testDir)
        .filter(name => name.endsWith('.test.js'))
        .map(name => path.join(testDir, name));
    if (files.length == 0) {
        return;
    }

    const result = spawnSync(process.execPath, ['--test'].concat(files), {
        cwd: context.opts.projectRoot,
        encoding: 'utf-8'
    });

    if (result.status !== 0) {
        console.error(result.stdout + result.stderr);
        throw new Error('Unit tests failed, see the output above. Run `npm test` to rerun them.');
    }

    console.log('Unit tests passed (' + files.length + ' file' + (files.length == 1 ? '' : 's') + ')');
};
