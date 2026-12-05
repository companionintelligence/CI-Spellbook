import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { workflowStep } from './workflow-step.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const script = fileURLToPath(new URL('../scripts/ci/signing-gate.sh', import.meta.url));
const skip = process.platform === 'win32' && 'the gate runs in bash on the runner; checked on macOS and Linux';

function gate(mode, secrets, names = ['FIRST_SECRET', 'SECOND_SECRET']) {
  const env = { PATH: process.env.PATH, MODE: mode, ...secrets };
  return spawnSync('bash', [script, 'Test', ...names], { env, encoding: 'utf8' });
}

/** Names as a platform with a shared identifier and an upload step passes them. */
const split = ['OWN_SECRET', '--shared', 'SHARED_ID', '--upload', 'UPLOAD_ONE', 'UPLOAD_TWO'];

test('the outputs are appended to GITHUB_OUTPUT, and printed only where that is not set', { skip }, async () => {
  // gate() gives the script a socket as stdout, which on Linux cannot be opened again by path.
  const printed = gate('dry-run', {});
  assert.equal(printed.status, 0, printed.stderr);
  assert.equal(printed.stderr, '');
  assert.ok(printed.stdout.endsWith('\nready=false\nupload=false\n'), printed.stdout);

  const dir = await mkdtemp(path.join(tmpdir(), 'signing-gate-'));
  try {
    const output = path.join(dir, 'output');
    await writeFile(output, 'earlier=1\n');
    const run = gate('sign', { FIRST_SECRET: 'value-one', SECOND_SECRET: 'value-two', GITHUB_OUTPUT: output });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(await readFile(output, 'utf8'), 'earlier=1\nready=true\nupload=false\n');
    assert.doesNotMatch(run.stdout, /ready=|upload=/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a dry run never signs, even with every secret present', { skip }, () => {
  const run = gate('dry-run', { FIRST_SECRET: 'value-one', SECOND_SECRET: 'value-two' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^ready=false\nupload=false$/m);
  assert.match(run.stdout, /dry run/);
});

test('with no secrets a sign run builds unsigned and says which secrets were missing', { skip }, () => {
  const run = gate('sign', {});
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^ready=false\nupload=false$/m);
  assert.match(run.stdout, /FIRST_SECRET SECOND_SECRET/);
});

test('a partly configured platform fails and names what is missing', { skip }, () => {
  const run = gate('upload', { FIRST_SECRET: 'value-one', SECOND_SECRET: '' });
  assert.equal(run.status, 1);
  assert.match(run.stdout, /::error::.*SECOND_SECRET/);
  assert.doesNotMatch(run.stdout, /ready=/);
});

test('with every secret present the job signs, and no value is ever printed', { skip }, () => {
  const run = gate('sign', { FIRST_SECRET: 'value-one', SECOND_SECRET: 'value-two' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /^ready=true\nupload=false$/m);
  assert.doesNotMatch(run.stdout + run.stderr, /value-(one|two)/);
});

test('a shared identifier alone does not make a platform configured', { skip }, () => {
  for (const mode of ['sign', 'upload']) {
    const run = gate(mode, { SHARED_ID: 'value-id' }, split);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /^ready=false\nupload=false$/m);
    const wanted = mode === 'upload' ? 'OWN_SECRET UPLOAD_ONE UPLOAD_TWO' : 'OWN_SECRET';
    assert.match(run.stdout, new RegExp(`not signed or uploaded, because none of these secrets is set: ${wanted}$`, 'm'));
  }
});

test('a platform with its own signing secrets still needs the shared identifier', { skip }, () => {
  const run = gate('sign', { OWN_SECRET: 'value-own' }, split);
  assert.equal(run.status, 1);
  assert.match(run.stdout, /::error::.*signing is only partly configured\. Missing secrets: SHARED_ID$/m);
});

test('an upload run with no upload secret signs, and the run summary says why nothing was uploaded', { skip }, async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'signing-gate-'));
  try {
    const summary = path.join(dir, 'summary');
    const run = gate('upload', { OWN_SECRET: 'value-own', SHARED_ID: 'value-id', GITHUB_STEP_SUMMARY: summary }, split);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /^ready=true\nupload=false$/m);
    assert.match(await readFile(summary, 'utf8'), /Not uploading, because none of these secrets is set: UPLOAD_ONE UPLOAD_TWO$/m);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('only an upload run with every signing and upload secret uploads', { skip }, () => {
  const all = { OWN_SECRET: 'value-own', SHARED_ID: 'value-id', UPLOAD_ONE: 'value-one', UPLOAD_TWO: 'value-two' };
  for (const [mode, outputs] of [['upload', /^ready=true\nupload=true$/m], ['sign', /^ready=true\nupload=false$/m], ['dry-run', /^ready=false\nupload=false$/m]]) {
    const run = gate(mode, all, split);
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, outputs, mode);
    assert.doesNotMatch(run.stdout + run.stderr, /value-(own|id|one|two)/);
  }
});

test('some of the upload secrets, or upload secrets without the signing ones, fail and name what is missing', { skip }, () => {
  const signing = { OWN_SECRET: 'value-own', SHARED_ID: 'value-id' };
  const half = gate('upload', { ...signing, UPLOAD_ONE: 'value-one' }, split);
  assert.equal(half.status, 1);
  assert.match(half.stdout, /::error::.*upload is only partly configured\. Missing secrets: UPLOAD_TWO$/m);
  const unsigned = gate('upload', { SHARED_ID: 'value-id', UPLOAD_ONE: 'value-one', UPLOAD_TWO: 'value-two' }, split);
  assert.equal(unsigned.status, 1);
  assert.match(unsigned.stdout, /::error::.*signing is only partly configured\. Missing secrets: OWN_SECRET$/m);
  for (const run of [half, unsigned]) assert.doesNotMatch(run.stdout, /ready=/);
});

// The gate step of each release job, as the workflows write it.
const gates = {
  ios: ['mobile-release.yml', 'ios'],
  android: ['mobile-release.yml', 'android'],
  macos: ['desktop-build.yml', 'macos'],
  windows: ['desktop-build.yml', 'windows-sign'],
};

/** Runs a job's gate step with only the given secrets set, and returns what it wrote. */
async function jobGate(platform, mode, secrets) {
  const step = await workflowStep(...gates[platform], 'Decide whether to sign');
  const dir = await mkdtemp(path.join(tmpdir(), 'signing-gate-'));
  try {
    const env = { PATH: process.env.PATH, MODE: mode, GITHUB_OUTPUT: path.join(dir, 'output'), GITHUB_STEP_SUMMARY: path.join(dir, 'summary'), ...secrets };
    const run = spawnSync('bash', ['-e', '-c', step.run], { cwd: root, env, encoding: 'utf8' });
    const read = (file) => readFile(path.join(dir, file), 'utf8').catch(() => '');
    return { status: run.status, log: run.stdout + run.stderr, output: await read('output'), summary: await read('summary') };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

const withSecrets = (...names) => Object.fromEntries(names.map((name) => [name, 'value']));
const iosSigning = ['APPLE_TEAM_ID', 'IOS_DIST_CERT_P12_BASE64', 'IOS_DIST_CERT_PASSWORD', 'IOS_PROVISIONING_PROFILE_BASE64'];
const macosSigning = ['APPLE_TEAM_ID', 'APPLE_CERTIFICATE', 'APPLE_CERTIFICATE_PASSWORD', 'APPLE_ID', 'APPLE_PASSWORD'];
const androidSigning = ['ANDROID_KEYSTORE_BASE64', 'ANDROID_KEYSTORE_PASSWORD', 'ANDROID_KEY_ALIAS', 'ANDROID_KEY_PASSWORD'];

test('with only one Apple platform configured, the other one builds unsigned instead of failing', { skip }, async () => {
  // APPLE_TEAM_ID is the one secret the iOS and macOS jobs share.
  const cases = [['ios', 'sign', withSecrets('APPLE_TEAM_ID')], ['ios', 'upload', withSecrets('APPLE_TEAM_ID')], ['macos', 'sign', withSecrets('APPLE_TEAM_ID')]];
  for (const [platform, mode, secrets] of cases) {
    const run = await jobGate(platform, mode, secrets);
    assert.equal(run.status, 0, `${platform} ${mode}: ${run.log}`);
    assert.equal(run.output, 'ready=false\nupload=false\n', `${platform} ${mode}`);
  }
  for (const [platform, secrets] of [['ios', iosSigning], ['macos', macosSigning]]) {
    const configured = await jobGate(platform, 'sign', withSecrets(...secrets));
    assert.equal(configured.output, 'ready=true\nupload=false\n', configured.log);
    const noTeam = await jobGate(platform, 'sign', withSecrets(...secrets.slice(1)));
    assert.equal(noTeam.status, 1, `${platform} without APPLE_TEAM_ID`);
    assert.match(noTeam.log, /::error::.*Missing secrets: APPLE_TEAM_ID$/m);
  }
});

test('a store upload run without the upload key signs and says why it did not upload', { skip }, async () => {
  for (const [platform, signing, missing] of [
    ['ios', iosSigning, 'APPSTORE_KEY_ID APPSTORE_ISSUER_ID APPSTORE_PRIVATE_KEY'],
    ['android', androidSigning, 'PLAY_SERVICE_ACCOUNT_JSON'],
  ]) {
    const run = await jobGate(platform, 'upload', withSecrets(...signing));
    assert.equal(run.status, 0, run.log);
    assert.equal(run.output, 'ready=true\nupload=false\n', platform);
    assert.ok(run.summary.includes(`Not uploading, because none of these secrets is set: ${missing}\n`), run.summary);
    const full = await jobGate(platform, 'upload', withSecrets(...signing, ...missing.split(' ')));
    assert.equal(full.output, 'ready=true\nupload=true\n', full.log);
  }
});

test('a partly configured Windows job still fails', { skip }, async () => {
  const run = await jobGate('windows', 'sign', withSecrets('AZURE_TENANT_ID', 'AZURE_CLIENT_ID'));
  assert.equal(run.status, 1);
  assert.match(run.log, /::error::Windows signing is only partly configured/);
});

test('each gate is passed every secret it asks about, and only an upload run reads the upload secrets', async () => {
  for (const [platform, where] of Object.entries(gates)) {
    const step = await workflowStep(...where, 'Decide whether to sign');
    const [, args] = step.run.match(/signing-gate\.sh \w+ (.*)$/s);
    let upload = false;
    for (const name of args.trim().split(/\s+/)) {
      if (name === '--upload') upload = true;
      if (name.startsWith('--')) continue;
      assert.ok(step.env[name]?.includes(`secrets.${name}`), `${platform}: ${name} is passed from its secret`);
      assert.equal(step.env[name].includes("inputs.mode == 'upload'"), upload, `${platform}: ${name} is read in the right mode`);
    }
  }
});

test('the store upload steps run only in upload mode and only when the gate says to upload', async () => {
  for (const [job, name] of [['ios', 'Upload to App Store Connect (TestFlight)'], ['android', 'Upload to Google Play internal testing']]) {
    const step = await workflowStep('mobile-release.yml', job, name);
    assert.equal(step.if, "inputs.mode == 'upload' && steps.signing.outputs.upload == 'true'");
  }
});

test('every Azure signing step sets cache-dependencies: false', async () => {
  const workflows = new URL('../.github/workflows/', import.meta.url);
  const steps = [];
  for (const file of await readdir(workflows)) {
    const text = (await readFile(new URL(file, workflows), 'utf8')).replace(/\r\n/g, '\n');
    for (const step of text.split(/^(?= {6}- )/m)) {
      if (/^\s+(?:- )?uses: azure\/artifact-signing-action@/im.test(step)) steps.push([file, step]);
    }
  }
  assert.ok(steps.length > 0, 'a workflow signs with Azure Artifact Signing');
  for (const [file, step] of steps) {
    assert.match(step, /^ {8}with:\n(?: {10}.*\n)*? {10}cache-dependencies: false$/m, `${file}: ${step.split('\n')[0].trim()}`);
  }
});
