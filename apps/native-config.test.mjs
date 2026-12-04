import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { workflowStep } from './workflow-step.mjs';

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

const importStep = () => workflowStep('mobile-release.yml', 'ios', 'Import the distribution certificate and profile');

// The repository is public, and xcodebuild prints the signing identity and the profile name.
test('the iOS job masks the signing identity before it archives', async () => {
  const [signing, archive] = await Promise.all([importStep(), workflowStep('mobile-release.yml', 'ios', 'Archive (Release)')]);
  assert.match(signing.run, /::add-mask::/);
  assert.ok(signing.at < archive.at, 'the names are masked before xcodebuild runs');
});

test('the iOS import step masks the holder, profile and team names, and prints them nowhere else', { skip: process.platform !== 'darwin' && 'the step reads the profile with plutil, as on the macOS runner' }, async () => {
  const certificate = Buffer.from('a stand-in certificate');
  const hash = createHash('sha1').update(certificate).digest('hex').toUpperCase();
  const uuid = '00000000-1111-2222-3333-444444444444';
  const profile = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
  <key>Name</key><string>Example Store Profile</string>
  <key>TeamName</key><string>Example Team Name</string>
  <key>UUID</key><string>${uuid}</string>
  <key>TeamIdentifier</key><array><string>ABCDE12345</string></array>
  <key>Entitlements</key><dict><key>application-identifier</key><string>ABCDE12345.com.companionintelligence.spellbook</string></dict>
  <key>DeveloperCertificates</key><array><data>${certificate.toString('base64')}</data></array>
</dict></plist>`;
  const identities = ['Apple Distribution: Example Holder (ABCDE12345)', 'Apple Distribution: Second (Example) Holder (ABCDE12345)'];
  const listing = identities.map((name, i) => `  ${i + 1}) ${i ? '0'.repeat(40) : hash} "${name}"`).join('\n');
  // A shell function takes precedence over PATH, so the keychain of this Mac is never touched.
  const keychain = `security() {
  case $1 in
    find-identity) printf '%s\\n' '${listing}' '     2 valid identities found' ;;
    cms) cat "$4" ;;
  esac
}
`;
  const { run } = await importStep();
  const dir = await mkdtemp(path.join(tmpdir(), 'ios-signing-'));
  try {
    const env = {
      PATH: process.env.PATH,
      HOME: path.join(dir, 'home'),
      RUNNER_TEMP: dir,
      GITHUB_ENV: path.join(dir, 'env'),
      APPLE_TEAM_ID: 'ABCDE12345',
      CERT_BASE64: Buffer.from('a stand-in p12').toString('base64'),
      CERT_PASSWORD: 'unused',
      PROFILE_BASE64: Buffer.from(profile).toString('base64'),
    };
    const step = spawnSync('bash', ['-e', '-c', keychain + run], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(step.status, 0, step.stderr + step.stdout);
    const masked = [...step.stdout.matchAll(/^::add-mask::(.*)$/gm)].map((match) => match[1]);
    for (const value of [...identities, 'Example Holder', 'Second (Example) Holder', 'Example Store Profile', 'Example Team Name']) {
      assert.ok(masked.includes(value), `${value} is not masked; masked: ${masked.join(', ')}`);
    }
    assert.doesNotMatch((step.stdout + step.stderr).replace(/^::add-mask::.*$/gm, ''), /Example|Holder/);
    assert.equal(await readFile(path.join(dir, 'env'), 'utf8'), `PROFILE_UUID=${uuid}\n`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Android release versions and the upload key come only from the environment', async () => {
  const gradle = await read('./android/android/app/build.gradle');
  for (const name of ['VERSION_CODE', 'VERSION_NAME', 'KEYSTORE_PATH', 'KEYSTORE_PASSWORD', 'KEY_ALIAS', 'KEY_PASSWORD']) {
    assert.ok(gradle.includes(`System.getenv('ANDROID_${name}')`), `ANDROID_${name} is read from the environment`);
  }
  assert.doesNotMatch(gradle, /(storePassword|keyPassword|keyAlias)\s*=?\s*['"]/);
});
