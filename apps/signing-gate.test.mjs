import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../scripts/ci/signing-gate.sh', import.meta.url));
const skip = process.platform === 'win32' && 'the gate runs in bash on the runner; checked on macOS and Linux';

function gate(mode, secrets) {
  const env = { PATH: process.env.PATH, MODE: mode, ...secrets };
  return spawnSync('bash', [script, 'Test', 'FIRST_SECRET', 'SECOND_SECRET'], { env, encoding: 'utf8' });
}

test('a dry run never signs, even with every secret present', { skip }, () => {
  const run = gate('dry-run', { FIRST_SECRET: 'value-one', SECOND_SECRET: 'value-two' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /ready=false/);
  assert.match(run.stdout, /dry run/);
});

test('with no secrets a sign run builds unsigned and says which secrets were missing', { skip }, () => {
  const run = gate('sign', {});
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /ready=false/);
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
  assert.match(run.stdout, /ready=true/);
  assert.doesNotMatch(run.stdout + run.stderr, /value-(one|two)/);
});
