import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkPackage } from '../scripts/check-android-16kb.mjs';

const script = fileURLToPath(new URL('../scripts/check-android-16kb.mjs', import.meta.url));

/** A minimal arm64 ELF header with one PT_LOAD segment of the given alignment. */
function elf(alignment) {
  const bytes = Buffer.alloc(64 + 56);
  bytes.writeUInt32BE(0x7f454c46, 0);
  bytes[4] = 2;
  bytes[5] = 1;
  bytes.writeBigUInt64LE(64n, 32);
  bytes.writeUInt16LE(56, 54);
  bytes.writeUInt16LE(1, 56);
  bytes.writeUInt32LE(1, 64);
  bytes.writeBigUInt64LE(BigInt(alignment), 64 + 48);
  return bytes;
}

/** A zip of stored entries; `align` pads the local header so the data starts on that boundary. */
function zip(files) {
  const locals = [];
  const directory = [];
  let offset = 0;
  for (const { name, data = Buffer.alloc(0), align } of files) {
    const nameBytes = Buffer.from(name);
    const padding = align ? (align - ((offset + 30 + nameBytes.length) % align)) % align : 0;
    const local = Buffer.alloc(30 + nameBytes.length + padding);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(padding, 28);
    nameBytes.copy(local, 30);
    const central = Buffer.alloc(46 + nameBytes.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt32LE(offset, 42);
    nameBytes.copy(central, 46);
    locals.push(local, data);
    directory.push(central);
    offset += local.length + data.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, central, end]);
}

const apk = (...files) => zip([{ name: 'AndroidManifest.xml' }, ...files]);
const aab = (...files) => zip([{ name: 'BundleConfig.pb' }, { name: 'base/manifest/AndroidManifest.xml' }, ...files]);

test('an APK without native code passes', () => {
  assert.deepEqual(checkPackage(apk({ name: 'classes.dex' })), { bundle: false, libraries: [], problems: [] });
});

test('a library linked for 16 KB pages and stored on a boundary passes', () => {
  const result = checkPackage(apk({ name: 'lib/arm64-v8a/libgood.so', data: elf(0x4000), align: 0x4000 }));
  assert.deepEqual(result.libraries, ['lib/arm64-v8a/libgood.so']);
  assert.deepEqual(result.problems, []);
});

test('a library linked for 4 KB pages fails, in an APK or a bundle', () => {
  const inApk = checkPackage(apk({ name: 'lib/x86_64/libold.so', data: elf(0x1000), align: 0x4000 }));
  assert.match(inApk.problems.join(), /libold\.so: ELF LOAD alignment 0x1000/);
  const inBundle = checkPackage(aab({ name: 'base/lib/arm64-v8a/libold.so', data: elf(0x1000) }));
  assert.match(inBundle.problems.join(), /ELF LOAD alignment 0x1000/);
});

test('an uncompressed library off a 16 KiB boundary fails in an APK only', () => {
  const library = { name: 'lib/arm64-v8a/libshifted.so', data: elf(0x4000), align: 0x1000 };
  assert.match(checkPackage(apk({ name: 'pad', data: Buffer.alloc(4096) }, library)).problems.join(), /16 KiB boundary/);
  const bundled = { ...library, name: 'base/lib/arm64-v8a/libshifted.so' };
  assert.deepEqual(checkPackage(aab({ name: 'pad', data: Buffer.alloc(4096) }, bundled)).problems, []);
});

test('32-bit ABIs are outside the rule and are not checked', () => {
  assert.deepEqual(checkPackage(apk({ name: 'lib/armeabi-v7a/lib32.so', data: Buffer.from('not elf') })).libraries, []);
});

test('a file that is not an Android package is refused rather than passed', () => {
  assert.throws(() => checkPackage(zip([{ name: 'readme.txt' }])), /not an APK or app bundle/);
});

test('a bundle with native code fails when its config cannot be checked', async () => {
  const directory = await mkdtemp(path.join(tmpdir(), 'spellbook-16kb-'));
  try {
    const file = path.join(directory, 'app.aab');
    await writeFile(file, aab({ name: 'base/lib/arm64-v8a/libgood.so', data: elf(0x4000) }));
    const env = { ...process.env };
    delete env.BUNDLETOOL_JAR;
    const run = spawnSync(process.execPath, [script, file], { env, encoding: 'utf8' });
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stdout, /BUNDLETOOL_JAR/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
