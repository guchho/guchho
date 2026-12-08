"use strict";

const fs = require("fs");
const child_process = require("child_process");

const PLATFORM_PACKAGES = {
  "aix-ppc64": "@guchho/aix-ppc64",
  "android-arm": "@guchho/android-arm",
  "android-arm64": "@guchho/android-arm64",
  "android-x64": "@guchho/android-x64",
  "darwin-arm64": "@guchho/darwin-arm64",
  "darwin-x64": "@guchho/darwin-x64",
  "freebsd-arm64": "@guchho/freebsd-arm64",
  "freebsd-x64": "@guchho/freebsd-x64",
  "linux-arm": "@guchho/linux-arm",
  "linux-arm64": "@guchho/linux-arm64",
  "linux-arm64-musl": "@guchho/linux-arm64-musl",
  "linux-ia32": "@guchho/linux-ia32",
  "linux-loong64": "@guchho/linux-loong64",
  "linux-mips64el": "@guchho/linux-mips64el",
  "linux-ppc64": "@guchho/linux-ppc64",
  "linux-riscv64": "@guchho/linux-riscv64",
  "linux-s390x": "@guchho/linux-s390x",
  "linux-x64": "@guchho/linux-x64",
  "netbsd-arm64": "@guchho/netbsd-arm64",
  "netbsd-x64": "@guchho/netbsd-x64",
  "openbsd-arm64": "@guchho/openbsd-arm64",
  "openbsd-x64": "@guchho/openbsd-x64",
  "openharmony-arm64": "@guchho/openharmony-arm64",
  "sunos-x64": "@guchho/sunos-x64",
  "win32-arm64": "@guchho/win32-arm64",
  "win32-ia32": "@guchho/win32-ia32",
  "win32-x64": "@guchho/win32-x64",
};

function isMuslLoaderPath(file) {
  return typeof file === "string" && /(^|\/)ld-musl-[^/]+\.so(?:\.\d+)?$/.test(file);
}

function detectMuslByFilesystem() {
  const candidates = ["/lib/ld-musl-aarch64.so.1", "/lib/ld-musl-armhf.so.1", "/lib/ld-musl-x86_64.so.1"];
  for (const file of candidates) {
    try {
      if (fs.existsSync(file)) {
        return true;
      }
    } catch {
      // ignore
    }
  }

  try {
    for (const file of fs.readdirSync("/lib")) {
      if (isMuslLoaderPath(`/lib/${file}`)) {
        return true;
      }
    }
  } catch {
    // ignore
  }

  try {
    for (const file of fs.readdirSync("/usr/local/lib")) {
      if (isMuslLoaderPath(`/usr/local/lib/${file}`)) {
        return true;
      }
    }
  } catch {
    // ignore
  }

  return false;
}

function detectMuslByLdd() {
  try {
    const result = child_process.spawnSync("ldd", ["--version"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out = `${result.stdout || ""}\n${result.stderr || ""}`.toLowerCase();
    if (out.includes("musl")) {
      return true;
    }
  } catch {
    // ignore
  }
  return false;
}

function isMuslLinux() {
  if (process.platform !== "linux") {
    return false;
  }

  // Node exposes glibc runtime version on glibc-linked runtimes. Its absence
  // is not sufficient alone, but combined with musl markers it is a strong
  // signal. We prefer explicit musl markers to avoid false positives.
  let report = null;
  try {
    if (typeof process.report === "object" && typeof process.report.getReport === "function") {
      report = process.report.getReport();
    }
  } catch {
    report = null;
  }

  const hasGlibc = Boolean(report && report.header && report.header.glibcVersionRuntime);
  if (hasGlibc) {
    return false;
  }

  if (detectMuslByFilesystem()) {
    return true;
  }
  if (detectMuslByLdd()) {
    return true;
  }

  // On a musl-linked Node with no glibc runtime and no ldd/filesystem proof,
  // stay conservative and do not guess.
  return false;
}

function getPlatformPackageKey(platform = process.platform, arch = process.arch) {
  const key = `${platform}-${arch}`;
  if (key === "linux-arm64" && isMuslLinux()) {
    return "linux-arm64-musl";
  }
  return key;
}

module.exports = { PLATFORM_PACKAGES, getPlatformPackageKey, isMuslLinux };
