import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.join(here, '..');
const repoRoot = path.join(desktop, '../..');
const config = JSON.parse(await readFile(path.join(here, '../src-tauri/tauri.conf.json'), 'utf8'));
const pkg = JSON.parse(await readFile(path.join(here, '../package.json'), 'utf8'));

test('Spellbook desktop bundles the web catalog and uses its Vite dev server', () => {
  assert.equal(config.productName, 'Companion Spellbook');
  assert.equal(config.build.devUrl, 'http://localhost:5173');
  // frontendDist is relative to src-tauri/, so it must climb to the repository root,
  // where `npm run build` writes dist/.
  assert.equal(path.resolve(desktop, 'src-tauri', config.build.frontendDist), path.resolve(repoRoot, 'dist'));
  assert.match(config.build.beforeDevCommand, /--port 5173 --strictPort/);
  assert.equal(config.build.serverUrl, undefined);
  assert.equal(pkg.devDependencies['@tauri-apps/cli'], '2.12.4');
});

test('Spellbook can make outbound HTTPS requests without allowing cleartext services', () => {
  const csp = config.app.security.csp;
  assert.match(csp, /connect-src[^;]*https:/);
  assert.match(csp, /connect-src[^;]*http:\/\/localhost:\*/);
  assert.doesNotMatch(csp, /connect-src[^;]*http:\/\/(?!localhost:\*)/);
});

test('desktop build and dev generate all required platform icons first', () => {
  assert.deepEqual(config.bundle.icon, ['icons/32x32.png', 'icons/128x128.png', 'icons/128x128@2x.png', 'icons/icon.icns', 'icons/icon.ico']);
  assert.match(pkg.scripts.icons, /^tauri icon /);
  assert.match(pkg.scripts.build, /npm run icons && tauri build/);
  // The icons are not committed, and the shell does not compile without them, in dev either.
  assert.match(pkg.scripts.dev, /npm run icons && tauri dev/);
});

test('every exact crate pin in Cargo.toml is a version Cargo.lock records', async () => {
  // Windows runners check files out with CRLF line endings.
  const [manifest, lock] = await Promise.all(
    ['Cargo.toml', 'Cargo.lock'].map(async (file) => (await readFile(path.join(desktop, 'src-tauri', file), 'utf8')).replace(/\r\n/g, '\n'))
  );
  const pins = [...manifest.matchAll(/^([\w-]+) = \{ version = "=([\d.]+)"/gm)];
  assert.ok(pins.length >= 2, 'tauri and tauri-build are pinned exactly');
  for (const [, name, version] of pins) {
    assert.ok(lock.includes(`name = "${name}"\nversion = "${version}"\n`), `${name} ${version} is not in Cargo.lock`);
  }
});

test('the icon source is a square brand asset of at least 1024 px that is in the repository', async () => {
  const [, source] = pkg.scripts.icons.match(/^tauri icon (\S+) /) ?? [];
  assert.ok(source, 'the icons script names its source file');
  const png = await readFile(path.resolve(desktop, source));
  assert.equal(png.subarray(1, 4).toString('latin1'), 'PNG');
  const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
  assert.equal(width, height);
  assert.ok(width >= 1024, `${source} is ${width}px`);
});
