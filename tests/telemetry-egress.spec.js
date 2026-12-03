/**
 * What error reporting sends, with the real SDK in a real browser (src/lib/telemetry.js).
 *
 * The app is built as the published image builds it (`vite build`), with a DSN of its own and
 * every sample-rate and switch variable set to the most a build could ask for. A browser then
 * arrives from a link that carries a query string, searches and clicks in the real app, and
 * runs tests/support/egress-probe.js. Every request to the ingest host is read in full: URL,
 * headers, envelope and items, a replay recording inflated. Every host is answered here, so
 * nothing leaves the machine. One shelf is made to fail, so the app's own `captureException`
 * runs too.
 *
 *   npx playwright test telemetry-egress
 *
 * What arrived is written to `ingest.txt` in the test's output directory, to read when it fails.
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, inflateSync } from 'node:zlib';

import { expect, test } from '@playwright/test';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PROBE = fileURLToPath(new URL('./support/egress-probe.js', import.meta.url));

const ORIGIN = 'https://spellbook.invalid';
const DSN = 'https://publickey@o1.ingest.sentry.invalid/4200';
const INGEST = 'https://o1.ingest.sentry.invalid/';

/** A shelf that is answered with a 500, once reporting has had time to start. */
const FAILING_SHELF = '/markdown/hardware-edge.md';

/** As much as a build could ask for. Anything the code reads from the build is switched on here. */
const BUILD_ENV = {
  VITE_SENTRY_DSN: DSN,
  // With no release the SDK sends no release-health session, and that is one of the ways out.
  VITE_SENTRY_RELEASE: 'ci-spellbook@egress-test',
  VITE_CI_ENVIRONMENT: 'egress-test',
  VITE_SENTRY_TRACES_SAMPLE_RATE: '1',
  VITE_SENTRY_REPLAYS_SESSION_SAMPLE_RATE: '1',
  VITE_SENTRY_REPLAYS_ON_ERROR_SAMPLE_RATE: '1',
  VITE_SENTRY_ENABLE_METRICS: 'true',
  VITE_SENTRY_ENABLE_LOGS: 'true',
  GA_MEASUREMENT_ID: '',
  NODE_ENV: 'production',
};

/** The reader's data, in each place a page holds it. All of it is invented. */
const DATA = {
  typed: 'colonoscopy',
  linked: 'vasectomy reversal',
  referred: 'bankruptcy attorney',
  anchor: 'sobriety-journal',
  logged: 'miscarriage support',
  routed: 'eviction notice',
  requested: 'restraining order',
  quoted: 'paternity test',
  person: 'Wilhelmina Featherstone',
  fileName: 'divorce-settlement.pdf',
  noteTitle: 'Fertility clinic questions',
  answer: 'I started seeing a therapist',
};

/** A distinctive word of each of the above: finding one, URL-encoded or not, means it left. */
const FORBIDDEN = [
  'colonoscopy',
  'vasectomy',
  'bankruptcy',
  'sobriety',
  'miscarriage',
  'eviction',
  'restraining',
  'paternity',
  'Wilhelmina',
  'Featherstone',
  'divorce',
  'Fertility',
  'therapist',
];

/** Errors, and release-health sessions, which carry nothing from the page. Anything else is a new way out. */
const ALLOWED_ITEMS = ['client_report', 'event', 'session', 'sessions'];

const TYPES = {
  '.css': 'text/css',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.md': 'text/markdown; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp',
};

/**
 * A script in the HTML itself, as a proxy or an extension may add. It is parsed before the SDK
 * starts, so the error it throws reaches the global handler with the page's address as the file.
 */
const INLINE_SCRIPT = `<script>
  document.addEventListener('egress:inline', () => { throw new Error('inline script failed'); });
</script>`;

// The worker only handles page loads with no network, and its script fetch would not be answered here.
test.use({ serviceWorkers: 'block' });

let dist;

test.beforeAll(() => {
  test.setTimeout(240_000);
  dist = mkdtempSync(join(tmpdir(), 'spellbook-egress-'));
  execFileSync(
    process.execPath,
    [join(ROOT, 'node_modules/vite/bin/vite.js'), 'build', '--outDir', dist, '--emptyOutDir', '--logLevel', 'error'],
    { cwd: ROOT, env: { ...process.env, ...BUILD_ENV }, stdio: 'pipe' },
  );
});

test.afterAll(() => {
  if (dist) rmSync(dist, { recursive: true, force: true });
});

const isFile = (path) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

/** Answer the app and everything else; record what goes to the ingest host. */
async function answerEveryHost(context) {
  const sent = [];
  const cors = { 'access-control-allow-origin': '*' };

  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());

    if (request.url().startsWith(INGEST)) {
      sent.push({
        url: request.url(),
        headers: JSON.stringify(await request.allHeaders()),
        body: request.postDataBuffer(),
      });

      return route.fulfill({ headers: cors, contentType: 'application/json', body: '{}' });
    }

    if (url.origin !== ORIGIN) {
      return route.fulfill({ headers: cors, body: '' });
    }

    if (url.pathname === '/api/config/telemetry') {
      return route.fulfill({ contentType: 'application/json', body: '{"enabled":true}' });
    }

    if (url.pathname === FAILING_SHELF) {
      await new Promise((later) => setTimeout(later, 2_000));

      return route.fulfill({ status: 500, body: 'unavailable' });
    }

    if (url.pathname === '/egress-probe.js') {
      return route.fulfill({ contentType: 'text/javascript', body: readFileSync(PROBE) });
    }

    const file = join(dist, decodeURIComponent(url.pathname));

    if (isFile(file)) {
      return route.fulfill({ contentType: TYPES[extname(file)], body: readFileSync(file) });
    }

    // As nginx does: any other page load gets the app.
    if (request.isNavigationRequest()) {
      const html = readFileSync(join(dist, 'index.html'), 'utf8');

      return route.fulfill({ contentType: TYPES['.html'], body: html.replace('</body>', `${INLINE_SCRIPT}</body>`) });
    }

    return route.fulfill({ contentType: 'application/json', body: '{}' });
  });

  return sent;
}

/** An envelope's header and its items as text. What cannot be read throws: nothing goes unsearched. */
function readEnvelope(raw) {
  const body = raw[0] === 0x1f && raw[1] === 0x8b ? gunzipSync(raw) : raw;
  let at = 0;
  const line = () => {
    const end = body.indexOf('\n', at);
    const found = body.subarray(at, end === -1 ? body.length : end);
    at += found.length + 1;

    return found;
  };

  const header = line().toString('utf8');
  const items = [];

  while (at < body.length) {
    const itemHeader = line().toString('utf8');

    if (!itemHeader) continue;

    const { type, length } = JSON.parse(itemHeader);
    let payload;

    if (length === undefined) {
      payload = line();
    } else {
      payload = body.subarray(at, at + length);
      at += length + 1;
    }

    if (type === 'replay_recording') {
      // `{"segment_id":n}`, a newline, then the events: JSON, or zlib when the SDK's compression worker ran.
      const recorded = payload.subarray(payload.indexOf('\n') + 1);
      payload = recorded[0] === '['.charCodeAt(0) ? recorded : inflateSync(recorded);
    }

    items.push({ type, text: `${itemHeader}\n${payload.toString('utf8')}` });
  }

  return { header, items };
}

/** Which forbidden words turn up in `text`, with enough around the first of each to find the culprit. */
function leaksIn(label, text) {
  const lower = text.toLowerCase();

  return FORBIDDEN.flatMap((word) => {
    const found = lower.indexOf(word.toLowerCase());

    return found === -1
      ? []
      : [`${label} holds "${word}": …${text.slice(Math.max(0, found - 70), found + word.length + 30)}…`];
  });
}

/** The client `initTelemetry` made, from the global the SDK keeps it on. Runs in the page. */
const findClient = `(() => {
  const sentry = window.__SENTRY__;
  return sentry?.[sentry.version]?.defaultCurrentScope?.getClient();
})()`;

test("the reader's data stays out of Sentry, whatever the build asks for", async ({ page, context }, testInfo) => {
  test.setTimeout(90_000);

  const sent = await answerEveryHost(context);

  // Arrived from a search, on a link that carries one.
  await page.goto(`${ORIGIN}/?q=${encodeURIComponent(DATA.linked)}#${DATA.anchor}`, {
    referer: `${ORIGIN}/start?from=${encodeURIComponent(DATA.referred)}`,
  });
  expect(await page.evaluate(() => document.referrer)).toContain('bankruptcy');
  await page.waitForFunction(`Boolean(${findClient})`);

  // The app's own failure path: the shelf that cannot be loaded.
  await expect(page.getByText('Search is missing one shelf')).toBeVisible({ timeout: 15_000 });

  // The reader searches and picks a shelf.
  await page.getByRole('textbox', { name: 'Search the Spellbook' }).pressSequentially(DATA.typed);
  await expect(page.getByText(`Nothing on the shelves matches “${DATA.typed}”`)).toBeVisible();
  await page.locator('.no-results-shelf').first().click();

  await page.evaluate((data) => {
    window.egressData = data;
  }, DATA);
  await page.addScriptTag({ url: `${ORIGIN}/egress-probe.js` });
  await page.waitForFunction(() => window.egressDone);

  // Real time: past the 5 s the SDK wants before it sends a replay, and the idle second that ends a trace.
  await page.waitForTimeout(6_000);
  await page.evaluate(`(async () => {
    const client = ${findClient};
    await client.getIntegrationByName('Replay')?.flush();
    await client.flush(5000);
  })()`);

  // A request whose body could not be read would be one nobody searched.
  expect(sent.filter((request) => !request.body)).toEqual([]);

  const envelopes = sent.map((request) => ({ ...request, ...readEnvelope(request.body) }));
  const items = envelopes.flatMap((envelope) => envelope.items);
  const report = envelopes
    .map((envelope) =>
      [envelope.url, envelope.headers, envelope.header, ...envelope.items.map((item) => item.text)].join('\n'),
    )
    .join('\n\n');

  writeFileSync(testInfo.outputPath('ingest.txt'), report);

  const events = items
    .filter((item) => item.type === 'event')
    .map((item) => item.text)
    .join('\n');

  // Reporting still works: the errors arrive, with the stack and the request trail that explain them.
  expect(events).toContain('Failed to fetch /markdown/hardware-edge.md: 500');
  expect(events).toContain('inline script failed');
  expect(events).toContain('uncaught: GET');
  expect(events).toContain('listener failed');
  expect(events).toContain('captured as promise rejection');
  expect(events).toContain('/assets/main-');
  expect(events).toContain('/egress-probe.js');
  expect(events).toContain('/api/search');

  // Soft, so that one run reports what leaked, what kind of item left, and how the client is set.
  const leaks = new Set(
    envelopes.flatMap((envelope) => [
      ...leaksIn('request', `${envelope.url}\n${envelope.headers}\n${envelope.header}`),
      ...envelope.items.flatMap((item) => leaksIn(item.type, item.text)),
    ]),
  );
  expect.soft([...leaks]).toEqual([]);
  expect
    .soft([...new Set(items.map((item) => item.type))].filter((type) => !ALLOWED_ITEMS.includes(type)))
    .toEqual([]);

  // A trace or a replay sampled at a low rate would slip past one run, so the client is asked too.
  const settings = await page.evaluate(`(() => {
    const client = ${findClient};
    const options = client.getOptions();
    return {
      tracing: client.getIntegrationByName('BrowserTracing') !== undefined,
      replay: client.getIntegrationByName('Replay') !== undefined,
      tracesSampleRate: options.tracesSampleRate ?? 0,
      replaysSessionSampleRate: options.replaysSessionSampleRate ?? 0,
      replaysOnErrorSampleRate: options.replaysOnErrorSampleRate ?? 0,
      logs: options.enableLogs ?? false,
      metrics: options.enableMetrics ?? true,
    };
  })()`);
  expect.soft(settings).toEqual({
    tracing: false,
    replay: false,
    tracesSampleRate: 0,
    replaysSessionSampleRate: 0,
    replaysOnErrorSampleRate: 0,
    logs: false,
    metrics: false,
  });
});
