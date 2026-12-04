import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const [ios, android] = await Promise.all([
  readFile(new URL('./ios/capacitor.config.ts', import.meta.url), 'utf8'),
  readFile(new URL('./android/capacitor.config.ts', import.meta.url), 'utf8'),
]);

test('Spellbook mobile shells use matching app identity and bundled catalog', () => {
  for (const config of [ios, android]) {
    assert.match(config, /appId:\s*'com\.companionintelligence\.spellbook'/);
    assert.match(config, /appName:\s*'Companion Spellbook'/);
    assert.match(config, /webDir:\s*'\.\.\/\.\.\/dist'/);
    assert.match(config, /process\.env\.CAP_SERVER_URL/);
  }
});

test('Spellbook ships a bundled webview by default, not a remote development URL', () => {
  assert.match(ios, /server:\s*\{\s*\.\.\./s);
  assert.match(android, /server:\s*\{\s*androidScheme:\s*'https'/s);
  assert.match(ios, /CAP_SERVER_URL\s*\?/);
  assert.match(android, /CAP_SERVER_URL\s*\?/);
});

const read = (file) => readFile(new URL(file, import.meta.url), 'utf8');

test('the iOS app bundles its privacy manifest, and the store build matches what it declares', async () => {
  const [project, manifest, release] = await Promise.all([
    read('./ios/ios/App/App.xcodeproj/project.pbxproj'),
    read('./ios/ios/App/App/PrivacyInfo.xcprivacy'),
    read('../.github/workflows/mobile-release.yml'),
  ]);
  const resources = project.split('/* Begin PBXResourcesBuildPhase section */')[1].split('/* End')[0];
  assert.match(resources, /PrivacyInfo\.xcprivacy in Resources/);
  assert.match(manifest, /<key>NSPrivacyTracking<\/key>\s*<false\/>/);
  assert.match(manifest, /<key>NSPrivacyCollectedDataTypes<\/key>\s*<array\/>/);
  // Error reporting or analytics in the store build would make the manifest wrong.
  assert.doesNotMatch(release, /^\s*(VITE_SENTRY_DSN|GA_MEASUREMENT_ID):/m);
});

test('the export options template names the app and only takes what the release workflow fills', async () => {
  const [template, release] = await Promise.all([read('./ios/ExportOptions.plist.template'), read('../.github/workflows/mobile-release.yml')]);
  const placeholders = [...new Set(template.match(/__[A-Z_]+__/g))].sort();
  assert.deepEqual(placeholders, ['__APPLE_TEAM_ID__', '__PROVISIONING_PROFILE_UUID__']);
  for (const placeholder of placeholders) assert.ok(release.includes(placeholder), `the workflow fills ${placeholder}`);
  assert.match(template, /<key>com\.companionintelligence\.spellbook<\/key>/);
});

test('Android release versions and the upload key come only from the environment', async () => {
  const gradle = await read('./android/android/app/build.gradle');
  for (const name of ['VERSION_CODE', 'VERSION_NAME', 'KEYSTORE_PATH', 'KEYSTORE_PASSWORD', 'KEY_ALIAS', 'KEY_PASSWORD']) {
    assert.ok(gradle.includes(`System.getenv('ANDROID_${name}')`), `ANDROID_${name} is read from the environment`);
  }
  assert.doesNotMatch(gradle, /(storePassword|keyPassword|keyAlias)\s*=?\s*['"]/);
});
