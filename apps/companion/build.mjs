#!/usr/bin/env node
/**
 * Builds HO[LO] Engine.
 *
 *   pnpm engine:build                        the native piece for this computer (then `pnpm engine` runs it)
 *   pnpm engine:build --release              the download for this computer: dist/holo-engine-<os>-<arch>[.exe]
 *   pnpm engine:build --release win32-x64    …for another computer (Windows and Linux build anywhere with Zig;
 *                                            macOS builds on a Mac, where Apple's frameworks are)
 *   pnpm engine:build --test-plugins         also HO[LO]'s own test plugins (CI's plugin hosting tests)
 *
 * Beside the native piece, the plugin helper (plugins/*.cpp: holo-plugins), which hosts VST3, CLAP, AU
 * and LV2 plugins in processes of their own. It's C++ against headers fetched at the releases pinned
 * below and checked: CLAP and the VST3 SDK's interfaces (both MIT), LV2's (ISC), stb_image_write
 * (public domain). On Linux, libX11's headers come from the system (libx11-dev); the library itself is
 * loaded at run time.
 *
 * The native piece is one C file (native/holo_native.c) with miniaudio (fetched once, the release
 * pinned below and checked), compiled by Zig (`zig cc`, which cross-compiles with nothing else
 * installed) or this computer's C compiler. A download is Node's own
 * binary with the app inside it (a single executable application): the JavaScript bundled into three
 * files, the native piece as an asset. Set ZIG to Zig's path if it isn't on the PATH.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, delimiter, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const nativeDir = join(here, 'native');
const out = join(nativeDir, 'build');
const dist = join(here, 'dist');
const cache = join(here, '.cache');
const host = `${process.platform}-${process.arch}`;

/** miniaudio (public domain or MIT-0, by David Reid): one header, this release, these bytes. */
const MINIAUDIO = {
  version: '0.11.25',
  sha256: 'ac7af4de748b7e26b777f37e01cee313a308a7296a3eb080e2906b320cc55c89',
};

async function miniaudio() {
  const file = join(cache, `miniaudio-${MINIAUDIO.version}.h`);
  const check = (bytes) => createHash('sha256').update(bytes).digest('hex') === MINIAUDIO.sha256;
  if (existsSync(file) && check(readFileSync(file))) return file;
  const url = `https://raw.githubusercontent.com/mackron/miniaudio/${MINIAUDIO.version}/miniaudio.h`;
  console.log(`miniaudio ${MINIAUDIO.version}: ${url}`);
  const bytes = Buffer.from(await (await fetch(url)).arrayBuffer());
  if (!check(bytes)) throw new Error(`miniaudio.h from ${url} isn’t the release this build expects`);
  mkdirSync(cache, { recursive: true });
  writeFileSync(file, bytes);
  return file;
}

/** The plugin helper's headers: each a release, these bytes. */
const DEPS = {
  clap: {
    url: 'https://github.com/free-audio/clap/archive/refs/tags/1.2.11.tar.gz',
    sha256: 'a107b95a7a3e2f5aed661f2774cd0d49e4e7f8e340c33819606a1101aa700a14',
    into: 'clap-1.2.11',
  },
  vst3: {
    url: 'https://github.com/steinbergmedia/vst3_pluginterfaces/archive/refs/tags/v3.8.1_build_84.tar.gz',
    sha256: '19e88e225b6ecb4a3c429d3ff2fd511be9c6c8b8b1c7e86b05949b45c0553e2d',
    // the SDK's sources say "pluginterfaces/…": the repository's root is that folder
    into: 'vst3-3.8.1/pluginterfaces',
  },
  lv2: {
    url: 'https://github.com/lv2/lv2/archive/refs/tags/v1.18.10.tar.gz',
    sha256: '250a9a213551795f7f11ea44ae1013a1a9ee2dbb910dc2616a954797bd0e272f',
    into: 'lv2-1.18.10',
  },
  stb: {
    url: 'https://raw.githubusercontent.com/nothings/stb/6b5799bae8a1fe3792691ef4b72ae26434c3e799/stb_image_write.h',
    sha256: '5d89edc8bffd848f3e138b2a1dbec67aadbed591894bde16ade7c83dc233af9b',
    into: 'stb-6b5799b/stb_image_write.h',
  },
};

async function fetchChecked(name) {
  const dep = DEPS[name];
  const dest = join(cache, dep.into);
  const mark = join(cache, `${dep.into.split('/')[0]}.ok`);
  if (existsSync(mark) && readFileSync(mark, 'utf8').trim() === dep.sha256) return dest;
  console.log(`${name}: ${dep.url}`);
  const bytes = Buffer.from(await (await fetch(dep.url)).arrayBuffer());
  const got = createHash('sha256').update(bytes).digest('hex');
  if (got !== dep.sha256) throw new Error(`${name} from ${dep.url} isn’t the release this build expects (${got})`);
  mkdirSync(dirname(dest), { recursive: true });
  if (dep.url.endsWith('.tar.gz')) {
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(dest, { recursive: true });
    const tgz = join(cache, `${name}.tar.gz`);
    writeFileSync(tgz, bytes);
    // (paths relative to where tar runs: a Windows drive letter is a remote host to GNU tar, Git Bash's)
    execFileSync('tar', ['-xzf', `${name}.tar.gz`, '-C', relative(cache, dest), '--strip-components=1'], {
      cwd: cache,
    });
    rmSync(tgz);
  } else writeFileSync(dest, bytes);
  writeFileSync(mark, `${dep.sha256}\n`);
  return dest;
}

/** libX11's headers for a Linux helper built by Zig (which brings its own C library's, not X11's). */
function x11Headers() {
  const dir = join(cache, 'x11-include');
  if (existsSync(join(dir, 'X11', 'Xlib.h'))) return dir;
  const sys = '/usr/include/X11';
  if (!existsSync(join(sys, 'Xlib.h')))
    throw new Error('The Linux plugin helper needs libX11’s headers: install libx11-dev (or libX11-devel)');
  mkdirSync(dir, { recursive: true });
  execFileSync('cp', ['-R', sys, join(dir, 'X11')]);
  return dir;
}

const args = process.argv.slice(2);
const release = args.includes('--release');
const testPlugins = args.includes('--test-plugins');
const targets = args.filter((a) => !a.startsWith('--'));
if (!targets.length) targets.push(host);

const ZIG = {
  'win32-x64': 'x86_64-windows-gnu',
  'win32-arm64': 'aarch64-windows-gnu',
  'linux-x64': 'x86_64-linux-gnu.2.28',
  'linux-arm64': 'aarch64-linux-gnu.2.28',
};
const LIBS = {
  win32: ['-lwinmm', '-lavrt'],
  linux: ['-ldl', '-lpthread', '-lm', '-lrt'],
  darwin: [
    '-framework',
    'CoreMIDI',
    '-framework',
    'CoreAudio',
    '-framework',
    'AudioToolbox',
    '-framework',
    'CoreFoundation',
  ],
};

function zig() {
  const z = process.env.ZIG || 'zig';
  try {
    execFileSync(z, ['version'], { stdio: 'ignore' });
    return z;
  } catch {
    return null;
  }
}

/** The native piece for one target, compiled where it can be. */
function buildNative(target, header) {
  const [os, arch] = target.split('-');
  const file = join(out, `holo_native-${target}.node`);
  mkdirSync(out, { recursive: true });
  const common = [
    '-O2',
    '-g0',
    '-std=c11',
    '-fvisibility=hidden',
    '-shared',
    `-DHOLO_MINIAUDIO="${header}"`,
    '-o',
    file,
    join(nativeDir, 'holo_native.c'),
  ];
  let cmd;
  let argv;
  if (os === 'darwin') {
    if (process.platform !== 'darwin') throw new Error('macOS builds on a Mac (Apple’s frameworks are only there)');
    cmd = 'cc';
    argv = ['-arch', arch === 'x64' ? 'x86_64' : 'arm64', '-mmacosx-version-min=11.0', ...common, ...LIBS.darwin];
  } else {
    const z = zig();
    const triple = ZIG[target];
    if (z && triple) {
      cmd = z;
      argv = ['cc', '-target', triple, ...(os === 'win32' ? [] : ['-fPIC']), ...common, ...LIBS[os]];
    } else if (target === host) {
      cmd = process.env.CC || 'cc';
      argv = ['-fPIC', ...common, ...LIBS[os]];
    } else {
      throw new Error(
        `Building for ${target} needs Zig (https://ziglang.org/download/): set ZIG or put zig on the PATH`,
      );
    }
  }
  console.log(`native ${target}: ${cmd} ${argv.join(' ')}`);
  execFileSync(cmd, argv, { stdio: 'inherit' });
  return file;
}

/** The plugin helper's sources for an OS. */
function helperSources(os, deps) {
  const p = (f) => join(here, 'plugins', f);
  const common = [
    'common.cpp',
    'host.cpp',
    'jpeg.cpp',
    'lib.cpp',
    'main.cpp',
    'shm.cpp',
    'fmt_clap.cpp',
    'fmt_vst3.cpp',
    'vst3_iids.cpp',
  ].map(p);
  common.push(join(deps.vst3, 'base', 'funknown.cpp'));
  if (os === 'linux') return [...common, p('ui_x11.cpp'), p('fmt_lv2.cpp')];
  if (os === 'win32') return [...common, p('ui_win.cpp')];
  return [...common, p('ui_mac.mm'), p('fmt_au.mm')];
}

async function helperDeps() {
  const clap = await fetchChecked('clap');
  const vst3 = await fetchChecked('vst3');
  const lv2 = await fetchChecked('lv2');
  const stb = await fetchChecked('stb');
  return { clap, vst3, lv2, stb };
}

function includes(deps) {
  return [
    '-I',
    join(deps.clap, 'include'),
    '-I',
    dirname(deps.vst3),
    '-I',
    join(deps.lv2, 'include'),
    '-I',
    dirname(deps.stb),
  ];
}

/** One compiler call, by Zig where it can (cross-compiling), else this computer's. */
function compile(target, lang, argv) {
  const [os, arch] = target.split('-');
  if (os === 'darwin') {
    if (process.platform !== 'darwin') throw new Error('macOS builds on a Mac (Apple’s frameworks are only there)');
    const cmd = lang === 'c' ? 'cc' : 'c++';
    console.log(`${cmd} ${argv.join(' ')}`);
    execFileSync(cmd, ['-mmacosx-version-min=11.0', ...argv], { stdio: 'inherit' });
    return;
  }
  const z = zig();
  const triple = ZIG[target];
  if (z && triple) {
    const all = [lang === 'c' ? 'cc' : 'c++', '-target', triple, ...argv];
    console.log(`${z} ${all.join(' ')}`);
    execFileSync(z, all, { stdio: 'inherit' });
  } else if (target === host) {
    const cmd = lang === 'c' ? process.env.CC || 'cc' : process.env.CXX || 'c++';
    console.log(`${cmd} ${argv.join(' ')}`);
    execFileSync(cmd, argv, { stdio: 'inherit' });
  } else {
    throw new Error(`Building for ${target} needs Zig (https://ziglang.org/download/): set ZIG or put zig on the PATH`);
  }
  void arch;
}

const HELPER_LIBS = {
  win32: ['-luser32', '-lgdi32', '-lole32', '-lavrt', '-lshell32', '-ldwmapi', '-lshlwapi', '-static'],
  linux: ['-ldl', '-lpthread', '-lrt'],
  darwin: [
    'Cocoa',
    'AudioToolbox',
    'AudioUnit',
    'CoreAudio',
    'CoreAudioKit',
    'CoreFoundation',
    'AVFoundation',
    'CoreGraphics',
    'CoreMedia',
    'CoreVideo',
    'IOSurface',
    'QuartzCore',
  ]
    .flatMap((f) => ['-framework', f])
    .concat(['-weak_framework', 'ScreenCaptureKit']),
};

/** The plugin helper for one target: native/build/holo-plugins-<target>[.exe] (a universal binary on macOS). */
async function buildHelper(target, deps) {
  const [os] = target.split('-');
  // (a format module built from this helper: its own name, and its format's sources and flags)
  const name = process.env.HOLO_HELPER_NAME || 'holo-plugins';
  const file = join(process.env.HOLO_HELPER_OUT || out, `${name}-${target}${os === 'win32' ? '.exe' : ''}`);
  const extra = (process.env.HOLO_HELPER_EXTRA || '').split(delimiter).filter(Boolean);
  const flags = (process.env.HOLO_HELPER_FLAGS || '').split(' ').filter(Boolean);
  // (its headers' folders, paths with spaces in them too)
  for (const dir of (process.env.HOLO_HELPER_INCLUDE || '').split(delimiter).filter(Boolean)) flags.push('-I', dir);
  const argv = [
    '-std=c++17',
    '-O2',
    '-g0',
    '-fvisibility=hidden',
    ...includes(deps),
    '-I',
    join(here, 'plugins'),
    ...(extra.length ? ['-DHOLO_EXTRA_FORMATS', ...flags] : []),
  ];
  if (os === 'linux') argv.push('-isystem', x11Headers());
  if (os === 'darwin') argv.push('-arch', 'arm64', '-arch', 'x86_64', '-fobjc-arc');
  if (os === 'win32') argv.push('-DUNICODE', '-D_UNICODE', '-DNOMINMAX', '-DWIN32_LEAN_AND_MEAN');
  mkdirSync(dirname(file), { recursive: true });
  argv.push('-o', file, ...helperSources(os, deps), ...extra, ...HELPER_LIBS[os]);
  compile(target, 'c++', argv);
  if (os === 'win32') await iconForWindows(file);
  return file;
}

/** HO[LO]'s test plugins for one target, into native/build/test-plugins/<target>/. */
async function buildTestPlugins(target, deps) {
  const [os, arch] = target.split('-');
  const dir = join(out, 'test-plugins', target);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const src = (f) => join(here, 'test-plugins', f);
  const shared = os === 'win32' ? ['-shared'] : os === 'darwin' ? ['-bundle'] : ['-shared', '-fPIC'];
  const macArch = os === 'darwin' ? ['-arch', 'arm64', '-arch', 'x86_64'] : [];
  // CLAP: a file on Windows and Linux, a bundle on macOS
  const clapOut = (name) => {
    if (os !== 'darwin') return join(dir, `${name}.clap`);
    const b = join(dir, `${name}.clap`, 'Contents', 'MacOS');
    mkdirSync(b, { recursive: true });
    writeFileSync(join(dir, `${name}.clap`, 'Contents', 'Info.plist'), plist(name, 'org.holo-desk.test'));
    return join(b, name);
  };
  const macView = os === 'darwin' ? [src('holo_test_mac.m'), '-framework', 'Cocoa', '-fobjc-arc'] : [];
  const lm = os === 'win32' ? ['-luser32', '-lgdi32'] : os === 'linux' ? ['-ldl', '-lm'] : [];
  for (const [name, defs] of [
    ['holo-test', []],
    ['holo-test-crash', ['-DHOLO_TEST_CRASH_ONLY']],
  ])
    compile(target, 'c', [
      '-std=c11',
      '-O2',
      '-g0',
      ...macArch,
      ...shared,
      ...defs,
      '-I',
      join(deps.clap, 'include'),
      '-o',
      clapOut(name),
      src('holo_test.c'),
      ...macView,
      ...lm,
    ]);
  // VST3: a bundle everywhere
  const vst3 = join(dir, 'holo-test.vst3', 'Contents');
  const sub =
    os === 'win32'
      ? `${arch === 'arm64' ? 'arm64' : 'x86_64'}-win`
      : os === 'linux'
        ? `${arch === 'arm64' ? 'aarch64' : 'x86_64'}-linux`
        : 'MacOS';
  mkdirSync(join(vst3, sub), { recursive: true });
  if (os === 'darwin') writeFileSync(join(vst3, 'Info.plist'), plist('holo-test', 'org.holo-desk.test.vst3'));
  const vst3Bin = join(vst3, sub, os === 'win32' ? 'holo-test.vst3' : os === 'linux' ? 'holo-test.so' : 'holo-test');
  compile(target, 'c++', [
    '-std=c++17',
    '-O2',
    '-g0',
    '-fvisibility=hidden',
    ...macArch,
    ...shared,
    '-I',
    dirname(deps.vst3),
    ...(os === 'win32' ? ['-DUNICODE', '-D_UNICODE'] : []),
    '-o',
    vst3Bin,
    src('holo_test_vst3.cpp'),
    join(here, 'plugins', 'vst3_iids.cpp'),
    join(deps.vst3, 'base', 'funknown.cpp'),
    ...(os === 'win32'
      ? ['-luser32', '-lgdi32', '-lole32']
      : os === 'linux'
        ? ['-ldl']
        : ['-framework', 'CoreFoundation']),
  ]);
  // LV2 (Linux): a bundle of the plugin and its description
  if (os === 'linux') {
    const lv2 = join(dir, 'holo-test.lv2');
    mkdirSync(lv2, { recursive: true });
    compile(target, 'c', [
      '-std=c11',
      '-O2',
      '-g0',
      ...shared,
      '-I',
      join(deps.lv2, 'include'),
      '-o',
      join(lv2, 'holo-test.so'),
      src('holo_test_lv2.c'),
      '-lm',
    ]);
    for (const f of ['manifest.ttl', 'holo-test.ttl'])
      copyFileSync(join(here, 'test-plugins', 'holo-test.lv2', f), join(lv2, f));
  }
  return dir;
}

/**
 * The Windows Engine's own name, version and icon, in place of Node's: Windows shows them where it names
 * the program (its firewall's question when a plugin host serves, Task Manager, a file's properties).
 * Node's signature goes with the change (the app put in it would break it anyway).
 */
async function nameForWindows(exe) {
  const { NtExecutable, NtExecutableResource, Resource } = await import('resedit');
  const { version } = JSON.parse(readFileSync(join(here, 'package.json'), 'utf8'));
  const [major = 0, minor = 0, patch = 0] = String(version)
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  const pe = NtExecutable.from(readFileSync(exe), { ignoreCert: true });
  const res = NtExecutableResource.from(pe);
  const info = Resource.VersionInfo.fromEntries(res.entries)[0] ?? Resource.VersionInfo.createEmpty();
  const langs = info.getAllLanguagesForStringValues();
  for (const lang of langs.length ? langs : [{ lang: 1033, codepage: 1200 }]) {
    info.setFileVersion(major, minor, patch, 0, lang.lang);
    info.setProductVersion(major, minor, patch, 0, lang.lang);
    info.setStringValues(lang, {
      FileDescription: 'HO[LO] Engine',
      ProductName: 'HO[LO] Engine',
      CompanyName: 'HO[LO] Desk',
      InternalName: 'holo-engine',
      OriginalFilename: basename(exe),
      FileVersion: String(version),
      ProductVersion: String(version),
      LegalCopyright: 'The HO[LO] Desk authors (MIT); Node.js contributors (MIT)',
    });
  }
  info.outputToResourceEntries(res.entries);
  await withIcon(res);
  res.outputResource(pe);
  writeFileSync(exe, Buffer.from(pe.generate()));
}

/**
 * HO[LO] Engine's icon (apps/companion/assets/holo-engine.ico: tools/icons.mjs's studio frame in gold and
 * orange) in a program's resources: in place of the one it has, else as icon 1 (what the plugin helper's
 * windows load).
 */
async function withIcon(res) {
  const { Data, Resource } = await import('resedit');
  const icon = Data.IconFile.from(readFileSync(join(here, 'assets', 'holo-engine.ico')));
  const group = Resource.IconGroupEntry.fromEntries(res.entries)[0];
  Resource.IconGroupEntry.replaceIconsForResource(
    res.entries,
    group?.id ?? 1,
    group?.lang ?? 1033,
    icon.icons.map((i) => i.data),
  );
}

/** The plugin helper on Windows: HO[LO] Engine's icon, for its plugin windows and where Windows names it. */
async function iconForWindows(exe) {
  const { NtExecutable, NtExecutableResource } = await import('resedit');
  const pe = NtExecutable.from(readFileSync(exe));
  const res = NtExecutableResource.from(pe);
  await withIcon(res);
  res.outputResource(pe);
  writeFileSync(exe, Buffer.from(pe.generate()));
}

function plist(name, id) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>${name}</string>
<key>CFBundleIdentifier</key><string>${id}</string>
<key>CFBundleName</key><string>${name}</string>
<key>CFBundlePackageType</key><string>BNDL</string>
<key>CFBundleVersion</key><string>1.0.0</string>
</dict></plist>
`;
}

/**
 * This Node is built against musl (Alpine, as in HO[LO]'s Docker image): its binary would run on no
 * other Linux, so the Linux download takes nodejs.org's (glibc) build of the same version instead.
 */
const musl = process.platform === 'linux' && !process.report?.getReport?.()?.header?.glibcVersionRuntime;

/** Node's binary for a target, the same version as the one building (the app's blob is made for it). */
async function nodeBinary(target) {
  if (target === host && !musl) return process.execPath;
  const [os, arch] = target.split('-');
  const v = process.version;
  const dir = join(cache, `node-${v}-${target}`);
  const bin = join(dir, os === 'win32' ? 'node.exe' : 'node');
  if (existsSync(bin)) return bin;
  mkdirSync(dir, { recursive: true });
  const base = `https://nodejs.org/dist/${v}`;
  const sums = await (await fetch(`${base}/SHASUMS256.txt`)).text();
  const name = os === 'win32' ? `win-${arch}/node.exe` : `node-${v}-${os}-${arch}.tar.gz`;
  const want = sums
    .split('\n')
    .find((l) => l.endsWith(`  ${name}`))
    ?.split(' ')[0];
  if (!want) throw new Error(`nodejs.org has no ${name} for ${v}`);
  console.log(`node ${target}: ${base}/${name}`);
  const bytes = Buffer.from(await (await fetch(`${base}/${name}`)).arrayBuffer());
  const got = createHash('sha256').update(bytes).digest('hex');
  if (got !== want) throw new Error(`${name}: checksum ${got} isn’t nodejs.org’s ${want}`);
  if (os === 'win32') writeFileSync(bin, bytes);
  else {
    const tgz = join(dir, 'node.tar.gz');
    writeFileSync(tgz, bytes);
    execFileSync('tar', ['-xzf', 'node.tar.gz', '--strip-components=2', `node-${v}-${os}-${arch}/bin/node`], {
      cwd: dir,
    });
    rmSync(tgz);
  }
  return bin;
}

/**
 * The JavaScript, four files: the main thread, the render thread, the threads that render ahead, and
 * the thread a render of its own runs on (through installed plugins).
 */
async function bundle() {
  const { build } = await import('rolldown');
  for (const [entry, name] of [
    ['src/sea.ts', 'main.cjs'],
    ['src/render.ts', 'render.cjs'],
    ['src/ahead-thread.ts', 'ahead.cjs'],
    ['src/plugins/render-job-thread.ts', 'job.cjs'],
  ]) {
    await build({
      input: join(here, entry),
      platform: 'node',
      // ws asks for these two optional speed-ups and does without them
      external: [/^node:/, 'bufferutil', 'utf-8-validate'],
      output: { file: join(dist, name), format: 'cjs', codeSplitting: false },
      logLevel: 'warn',
    });
  }
}

async function single(target, native, plugins) {
  const [os, arch] = target.split('-');
  const name = `holo-engine-${os === 'win32' ? 'windows' : os === 'darwin' ? 'macos' : os}-${arch}`;
  const exe = join(dist, os === 'win32' ? `${name}.exe` : name);
  const blob = join(dist, `${name}.blob`);
  const config = join(dist, `${name}.sea.json`);
  writeFileSync(
    config,
    JSON.stringify({
      main: join(dist, 'main.cjs'),
      output: blob,
      disableExperimentalSEAWarning: true,
      useSnapshot: false,
      useCodeCache: false,
      assets: {
        'render.cjs': join(dist, 'render.cjs'),
        'ahead.cjs': join(dist, 'ahead.cjs'),
        'job.cjs': join(dist, 'job.cjs'),
        'holo_native.node': native,
        // the plugin helper (a universal binary on macOS: Intel-only plugins run in it under Rosetta)
        'holo-plugins': plugins,
        // the fingerprint of the engine inside: told to every studio that connects
        'engine.txt': join(dist, 'engine.txt'),
      },
    }),
  );
  execFileSync(process.execPath, ['--experimental-sea-config', config], { stdio: 'inherit' });
  copyFileSync(await nodeBinary(target), exe);
  chmodSync(exe, 0o755);
  if (os === 'win32') await nameForWindows(exe);
  if (os === 'darwin') execFileSync('codesign', ['--remove-signature', exe]);
  const { inject } = await import('postject');
  await inject(exe, 'NODE_SEA_BLOB', readFileSync(blob), {
    sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
    ...(os === 'darwin' ? { machoSegmentName: 'NODE_SEA' } : {}),
    overwrite: true,
  });
  if (os === 'darwin') execFileSync('codesign', ['--sign', '-', exe]);
  rmSync(blob);
  rmSync(config);
  console.log(`built ${exe}`);
}

// (--helper-only: the plugin helper alone, as a format module built from it asks)
const helperOnly = args.includes('--helper-only');
if (helperOnly) {
  const d = await helperDeps();
  for (const t of targets) console.log(`built ${await buildHelper(t, d)}`);
  process.exit(0);
}
const header = await miniaudio();
const natives = new Map(targets.map((t) => [t, buildNative(t, header)]));
const deps = await helperDeps();
const helpers = new Map();
for (const t of targets) helpers.set(t, await buildHelper(t, deps));
if (testPlugins) for (const t of targets) await buildTestPlugins(t, deps);
if (release) {
  mkdirSync(dist, { recursive: true });
  await bundle();
  // the engine these downloads carry (liveSource): what a studio compares its own with, and what the
  // studio's host says of the downloads it offers (engine.json, beside them)
  const { liveSource } = await import('../../packages/music/src/identity.ts');
  const engine = liveSource(join(here, '../..'));
  writeFileSync(join(dist, 'engine.txt'), `${engine}\n`);
  for (const t of targets) await single(t, natives.get(t), helpers.get(t));
  writeFileSync(
    join(dist, 'engine.json'),
    `${JSON.stringify({ engine, version: JSON.parse(readFileSync(join(here, 'package.json'), 'utf8')).version, targets }, null, 2)}\n`,
  );
}
