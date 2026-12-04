import assert from 'node:assert/strict';
import { createVerify, generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { jwtAssertion, parseServiceAccount, uploadToInternalTrack } from '../scripts/upload-play-internal.mjs';

// A throwaway key made for this run only.
const { privateKey, publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const account = { client_email: 'uploader@project.iam.gserviceaccount.com', private_key: privateKey };

/** Records each request and answers like the Play Developer API. */
function play({ failAt } = {}) {
  const requests = [];
  const fetch = async (url, init = {}) => {
    requests.push({ url, method: init.method, body: init.body, headers: init.headers });
    if (failAt && url.includes(failAt)) return new Response('{"error":"refused"}', { status: 403 });
    if (url.includes('oauth2.googleapis.com')) return Response.json({ access_token: 'token' });
    if (url.endsWith('/edits')) return Response.json({ id: 'edit-1' });
    if (url.includes('/bundles')) return Response.json({ versionCode: 4242 });
    return Response.json({});
  };
  return { fetch, requests };
}

const quiet = () => {};

test('the sign-in assertion is a JWT signed with the service account key', () => {
  const [header, claims, signature] = jwtAssertion(account, 1000).split('.');
  assert.deepEqual(JSON.parse(Buffer.from(claims, 'base64url')), {
    iss: account.client_email,
    scope: 'https://www.googleapis.com/auth/androidpublisher',
    aud: 'https://oauth2.googleapis.com/token',
    iat: 1000,
    exp: 4600,
  });
  assert.ok(createVerify('RSA-SHA256').update(`${header}.${claims}`).verify(publicKey, signature, 'base64url'));
});

test('a bundle goes to internal testing only, as a draft, without cancelling a review', async () => {
  const api = play();
  assert.equal(await uploadToInternalTrack({ account, bundle: Buffer.from('aab'), fetch: api.fetch, log: quiet }), 4242);
  const steps = api.requests.map((request) => `${request.method} ${request.url.replace(/^https:\/\/[^/]+/, '')}`);
  const app = '/androidpublisher/v3/applications/com.companionintelligence.spellbook';
  assert.deepEqual(steps, [
    'POST /token',
    `POST ${app}/edits`,
    `POST /upload${app}/edits/edit-1/bundles?uploadType=media`,
    `PUT ${app}/edits/edit-1/tracks/internal`,
    `POST ${app}/edits/edit-1:commit?changesInReviewBehavior=ERROR_IF_IN_REVIEW`,
  ]);
  assert.deepEqual(JSON.parse(api.requests[3].body), {
    track: 'internal',
    releases: [{ status: 'draft', versionCodes: ['4242'] }],
  });
  assert.ok(steps.every((step) => !step.includes('production')));
});

test('a refused step deletes the open edit and reports the failure', async () => {
  const api = play({ failAt: ':commit' });
  await assert.rejects(
    uploadToInternalTrack({ account, bundle: Buffer.from('aab'), status: 'completed', fetch: api.fetch, log: quiet }),
    /Committing the edit failed with HTTP 403/
  );
  assert.equal(api.requests.at(-1).method, 'DELETE');
});

test('only draft and completed releases are allowed, and nothing is sent otherwise', async () => {
  const api = play();
  await assert.rejects(uploadToInternalTrack({ account, bundle: Buffer.from('aab'), status: 'inProgress', fetch: api.fetch }), /draft or completed/);
  assert.equal(api.requests.length, 0);
});

test('a malformed service account secret fails without quoting it', () => {
  assert.throws(() => parseServiceAccount('{"private_key": "SECRET-MATERIAL" oops'), (error) => !error.message.includes('SECRET-MATERIAL'));
  assert.throws(() => parseServiceAccount('{}'), /client_email and private_key/);
});
