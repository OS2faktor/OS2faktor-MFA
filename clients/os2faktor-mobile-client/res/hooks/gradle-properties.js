// Adds custom properties to platforms/android/gradle.properties, which Cordova
// generates without a config.xml option for arbitrary keys.
const fs = require('fs');
const path = require('path');
const { ConfigParser } = require('cordova-common');

module.exports = function (context) {
    const root = context.opts.projectRoot;
    const file = path.join(root, 'platforms', 'android', 'gradle.properties');
    if (!fs.existsSync(file)) return;

    const config = new ConfigParser(path.join(root, 'config.xml'));
    const properties = {
        // cordova-android 13 ships AGP 8.3.0, which is only tested up to compileSdk 34
        'android.suppressUnsupportedCompileSdk': '36',
        // read by cordova-plugin-insets' kotlin-harmonizer.gradle, which otherwise forces kotlin-stdlib 1.8.22
        'kotlin.version': config.getPreference('GradlePluginKotlinVersion', 'android'),
        // on Windows, starting Gradle's file system watcher from a Node-spawned process (i.e. cordova) takes ~20s
        'org.gradle.vfs.watch': 'false'
    };

    let content = fs.readFileSync(file, 'utf-8');
    for (const [key, value] of Object.entries(properties)) {
        if (!value) continue;
        const line = `${key}=${value}`;
        const pattern = new RegExp(`^${key.replace(/\./g, '\\.')}=.*$`, 'm');
        if (pattern.test(content)) {
            content = content.replace(pattern, line);
        } else {
            content = content.replace(/\n?$/, `\n${line}\n`);
        }
    }
    fs.writeFileSync(file, content, 'utf-8');

    // Cordova also runs `gradle wrapper` in platforms/android/tools on every build, which
    // hits the same file system watcher delay
    const toolsDir = path.join(root, 'platforms', 'android', 'tools');
    if (fs.existsSync(toolsDir)) {
        fs.writeFileSync(path.join(toolsDir, 'gradle.properties'), 'org.gradle.vfs.watch=false\n', 'utf-8');
    }
};
