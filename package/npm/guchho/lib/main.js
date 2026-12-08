"use strict";

const child_process = require("child_process");
const path = require("path");
const fs = require("fs");

const { PLATFORM_PACKAGES, getPlatformPackageKey } = require("./platforms");

function getPlatformKey() {
  return getPlatformPackageKey();
}

function getBinaryName() {
  return process.platform === "win32" ? "guchho.exe" : "guchho";
}

// The file about to be run must be executable. It normally is, but a package
// packed from a tree whose files lost their permission bits installs a binary
// with no execute bit, and spawning it fails with EACCES before guchho can
// say anything. Re-applying the mode costs nothing when it is already right
// and repairs the install when it is not. A chmod that itself fails is
// ignored: the spawn below reports the real error either way.
function ensureExecutable(file) {
  if (process.platform !== "win32") {
    try {
      if ((fs.statSync(file).mode & 0o111) === 0) {
        fs.chmodSync(file, 0o755);
      }
    } catch {
      // Leave it to the spawn to fail with something worth reading.
    }
  }
  return file;
}

// Whether a build directory name is for this platform and architecture.
//
// The names come from the CMake presets: "release-win32-x64", "debug-linux-arm64",
// and a toolchain suffix on some, so the platform and arch are two adjacent
// pieces in the middle rather than a prefix. They are matched as whole pieces
// rather than as a substring, because a substring match on "win32-x64" also
// accepts "win32-x64backup" and would then run a binary for a different
// machine.
function matchesPlatform(dirName, [platform, arch]) {
  const parts = dirName.split("-");
  return parts.some((part, i) => part === platform && parts[i + 1] === arch);
}

function getBinaryPath() {
  const platformKey = getPlatformKey();
  const hostKey = `${process.platform}-${process.arch}`;
  const binaryName = getBinaryName();

  // An explicit override, before anything is searched. This has to be here
  // rather than only in the test helper: this is the function that decides
  // which file is run, so an override that only the tests honoured would leave
  // the tests exercising one binary and the package another. The two used to
  // be separate searches that could disagree, and the only thing that made
  // them agree was that neither was set.
  //
  // A name that is set but wrong is stopped on rather than fallen through
  // from. Silently using a different binary is the one outcome nobody could
  // debug from the result, because everything would pass and none of it would
  // be about the binary that was asked for.
  const override = process.env.GUCHHO_BINARY;
  if (override) {
    if (!fs.existsSync(override)) {
      throw new Error(
        `GUCHHO_BINARY is set to "${override}", which is not a file. ` +
          `Point it at a Guchho binary, or unset it to use the one that ships with the package.`
      );
    }
    return ensureExecutable(override);
  }

  // 1. Check for platform-specific package (installed via optionalDependencies)
  const platformPkg = PLATFORM_PACKAGES[platformKey];
  if (platformPkg) {
    try {
      const pkgDir = path.dirname(require.resolve(`${platformPkg}/package.json`));
      const binary = path.join(pkgDir, "bin", binaryName);
      if (fs.existsSync(binary)) {
        return ensureExecutable(binary);
      }
    } catch {
      // Package not installed, fall through
    }
  }

  // 2. Check for locally built binary (development mode)
  // When installed via npm, __dirname is node_modules/guchho/lib/
  // When running from source, __dirname is package/npm/guchho/lib/
  const projectRoot = path.resolve(__dirname, "..", "..", "..", "..");
  const buildDir = path.join(projectRoot, "build");

  // The binary install.js copied next to the shim, if one is there. Ahead of
  // anything in build/, because that is the one a published install put here.
  const installed = path.join(__dirname, "..", "bin", binaryName);
  if (fs.existsSync(installed)) {
    return ensureExecutable(installed);
  }

  // Fall back to something in the build tree, for running against a checkout.
  // Where more than one build exists, the most recently written one wins. A
  // repository built for two toolchains has more than one, and taking them in
  // directory order means a tree rebuilt a minute ago is still served by a
  // binary from last month — which then fails in ways that look like a bug in
  // the code just changed, because it never ran.
  if (fs.existsSync(buildDir)) {
    const wanted = [process.platform === "win32" ? "win32" : process.platform, process.arch];
    const candidates = [];

    for (const entry of fs.readdirSync(buildDir, { withFileTypes: true })) {
      if (!entry.isDirectory() || !matchesPlatform(entry.name, wanted)) {
        continue;
      }
      // MSVC puts it one level deeper than the Ninja and Unix generators do,
      // and both are layouts this project produces.
      candidates.push(path.join(buildDir, entry.name, "bin", "Release", binaryName));
      candidates.push(path.join(buildDir, entry.name, "bin", binaryName));
    }

    const present = candidates.filter((candidate) => fs.existsSync(candidate));
    if (present.length > 0) {
      present.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
      return ensureExecutable(present[0]);
    }
  }

  throw new Error(
    `Could not find guchho binary for ${platformKey}.\n` +
      `Please install the platform-specific package:\n` +
      `  npm install ${platformPkg || `@guchho/${hostKey}`}\n` +
      `Or build from source: https://github.com/guchho/guchho#readme`
  );
}

function spawnBinary(args, options = {}) {
  const binaryPath = getBinaryPath();
  const spawnOptions = {
    stdio: "inherit",
    ...options,
  };

  return new Promise((resolve, reject) => {
    const child = child_process.spawn(binaryPath, args, spawnOptions);
    child.on("close", (code) => {
      if (code !== 0) {
        const err = new Error(`guchho exited with code ${code}`);
        err.status = code;
        reject(err);
      } else {
        resolve(code);
      }
    });
    child.on("error", reject);
  });
}

// ---------------------------------------------------------------------------
// Engine resolution
// ---------------------------------------------------------------------------
//
// Which engine runs a command: the pure-WebAssembly build in-process, or a
// native binary as a child process. The order is the contract:
//
//   1. GUCHHO_BINARY — an explicit path, spawned natively. Wins over everything:
//      a name that is set but wrong is stopped on rather than fallen through
//      from, same as inside getBinaryPath.
//   2. GUCHHO_BACKEND=wasm — the WebAssembly engine, or an error naming the
//      package to install if it is not there.
//   3. GUCHHO_BACKEND=native — the native binary, never the WebAssembly one.
//   4. Default: WebAssembly first whenever @guchho/wasm is installed (it is
//      opt-in, so its presence is the caller asking for it), then the native
//      platform package / local build tree.
//
// Returns { type: "wasm" } or { type: "native", binaryPath }. The wasm engine
// is loaded by the caller through require("@guchho/wasm") — resolution only
// decides, it does not load.

function canResolveWasm() {
  try {
    require.resolve("@guchho/wasm");
    return true;
  } catch {
    return false;
  }
}

function resolveEngine() {
  const override = process.env.GUCHHO_BINARY;
  if (override) {
    if (!fs.existsSync(override)) {
      throw new Error(
        `GUCHHO_BINARY is set to "${override}", which is not a file. ` +
          `Point it at a Guchho binary, or unset it to use the one that ships with the package.`
      );
    }
    return { type: "native", binaryPath: ensureExecutable(override) };
  }

  const backend = process.env.GUCHHO_BACKEND;

  if (backend === "wasm") {
    if (!canResolveWasm()) {
      throw new Error(
        `GUCHHO_BACKEND=wasm, but @guchho/wasm is not installed. ` +
          `Install it with: npm install @guchho/wasm`
      );
    }
    return { type: "wasm" };
  }

  if (backend === "native") {
    return { type: "native", binaryPath: getBinaryPath() };
  }

  if (backend !== undefined) {
    throw new Error(
      `GUCHHO_BACKEND is set to "${backend}", which is not one of "wasm" or "native".`
    );
  }

  if (canResolveWasm()) {
    return { type: "wasm" };
  }

  try {
    return { type: "native", binaryPath: getBinaryPath() };
  } catch {
    throw new Error(
      `No Guchho engine found for ${getPlatformKey()}.\n` +
        `Install the native binary: npm install -D @guchho/${getPlatformKey()}\n` +
        `Or use the pure-WASM engine: npm install @guchho/wasm`
    );
  }
}

module.exports = {
  getBinaryPath,
  getPlatformKey,
  spawnBinary,
  resolveEngine,
};
