#!/usr/bin/env node
// Fails when an APK or app bundle carries a native library that a 16 KB-page Android device cannot
// load. Google Play requires 16 KB page support in app updates from 2027-02-01. Spellbook ships no
// native code of its own today, so this passes with a note until a dependency brings some.
//
// For every arm64-v8a and x86_64 library: each ELF PT_LOAD segment must be aligned to at least
// 0x4000, and in an APK an uncompressed library must start on a 16 KiB boundary. A bundle with
// native code must also ask for PAGE_ALIGNMENT_16K, read with `bundletool dump config` from the jar
// named by BUNDLETOOL_JAR. The workflows also run `zipalign -c -P 16 -v 4` on APKs.
//
//   node scripts/check-android-16kb.mjs <app.apk|app.aab>
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { inflateRawSync } from 'node:zlib';

const PAGE = 0x4000;

/** Name, compression method, data offset and bytes of every entry in a zip file. */
function zipEntries(zip) {
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error('not a zip file');
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  if (count === 0xffff || at === 0xffffffff) throw new Error('ZIP64 files are not supported');

  const entries = [];
  for (let index = 0; index < count; index += 1) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error('broken zip central directory');
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const header = zip.readUInt32LE(at + 42);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    // The data offset comes from the local header: zipalign pads that one.
    const offset = header + 30 + zip.readUInt16LE(header + 26) + zip.readUInt16LE(header + 28);
    const bytes = () => {
      const stored = zip.subarray(offset, offset + size);
      if (method === 0) return stored;
      if (method === 8) return inflateRawSync(stored);
      throw new Error(`compression method ${method} is not supported`);
    };
    entries.push({ name, method, offset, bytes });
    at += 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return entries;
}

/** p_align of every PT_LOAD segment of a 64-bit little-endian ELF file. */
export function loadAlignments(elf) {
  if (elf.length < 64 || elf.readUInt32BE(0) !== 0x7f454c46 || elf[4] !== 2 || elf[5] !== 1) {
    throw new Error('not a 64-bit little-endian ELF file');
  }
  const table = Number(elf.readBigUInt64LE(32));
  const entrySize = elf.readUInt16LE(54);
  const alignments = [];
  for (let index = 0; index < elf.readUInt16LE(56); index += 1) {
    const at = table + index * entrySize;
    if (elf.readUInt32LE(at) === 1) alignments.push(Number(elf.readBigUInt64LE(at + 48)));
  }
  return alignments;
}

export function checkPackage(zip) {
  const entries = zipEntries(zip);
  const bundle = entries.some((entry) => entry.name === 'BundleConfig.pb');
  const manifest = bundle ? 'base/manifest/AndroidManifest.xml' : 'AndroidManifest.xml';
  if (!entries.some((entry) => entry.name === manifest)) throw new Error(`not an APK or app bundle: no ${manifest}`);

  const pattern = bundle ? /^[^/]+\/lib\/(arm64-v8a|x86_64)\/[^/]+\.so$/ : /^lib\/(arm64-v8a|x86_64)\/[^/]+\.so$/;
  const libraries = entries.filter((entry) => pattern.test(entry.name));
  const problems = [];
  for (const library of libraries) {
    try {
      const alignments = loadAlignments(library.bytes());
      if (alignments.length === 0 || Math.min(...alignments) < PAGE) {
        const found = alignments.map((value) => `0x${value.toString(16)}`).join(', ') || 'none';
        problems.push(`${library.name}: ELF LOAD alignment ${found}, needs 0x4000 or more`);
      }
    } catch (error) {
      problems.push(`${library.name}: ${error.message}`);
    }
    if (!bundle && library.method === 0 && library.offset % PAGE !== 0) {
      problems.push(`${library.name}: stored uncompressed but not on a 16 KiB boundary`);
    }
  }
  return { bundle, libraries: libraries.map((entry) => entry.name), problems };
}

function bundleConfigProblem(file, jar) {
  if (!jar) return 'set BUNDLETOOL_JAR so the bundle config can be checked for PAGE_ALIGNMENT_16K';
  const dump = spawnSync('java', ['-jar', jar, 'dump', 'config', `--bundle=${file}`], { encoding: 'utf8' });
  if (dump.status !== 0) return `bundletool dump config failed: ${dump.stderr || dump.error?.message}`;
  if (!dump.stdout.includes('PAGE_ALIGNMENT_16K')) return 'the bundle config does not ask for PAGE_ALIGNMENT_16K';
  return null;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const file = process.argv[2];
  if (!file) {
    console.error('usage: node scripts/check-android-16kb.mjs <app.apk|app.aab>');
    process.exit(2);
  }
  const { bundle, libraries, problems } = checkPackage(readFileSync(file));
  if (bundle && libraries.length > 0) {
    const problem = bundleConfigProblem(file, process.env.BUNDLETOOL_JAR);
    if (problem) problems.push(problem);
  }
  if (problems.length > 0) {
    for (const problem of problems) console.log(`::error title=16 KB page size::${file}: ${problem}`);
    process.exitCode = 1;
  } else if (libraries.length === 0) {
    console.log(`${file}: no 64-bit native libraries, so 16 KB page support needs nothing more.`);
  } else {
    console.log(`${file}: all ${libraries.length} 64-bit native libraries support 16 KB pages.`);
  }
}
