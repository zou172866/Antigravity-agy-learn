#!/usr/bin/env node
/**
 * Local installer for the agy-learn Antigravity plugin and Windows desktop shortcut.
 *
 * Copies clean plugin runtime files into `~/.gemini/config/plugins/agy-learn` (zero junk/temp),
 * validates the installed plugin with `agy plugin validate --strict --json`, and optionally
 * creates the hidden-launch Windows Desktop shortcut ("Agy Learn.lnk").
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_SOURCE_ROOT = path.resolve(__dirname, "..");

export const INSTALL_FILES = Object.freeze(["plugin.json", "package.json", "README.md"]);
export const INSTALL_DIRS = Object.freeze(["src", "web", "vendor", "sidecars", "skills", "scripts"]);

const IGNORED_DIRS = new Set(["node_modules", ".git", "_deleted", "_backup", "__pycache__", "test", ".vscode"]);
const IGNORED_FILE_RE = /^(?:\.DS_Store|Thumbs\.db|desktop\.ini)$|\.(?:tmp|bak|log|swp)$/i;

export function resolveDefaultTargetDir(env = process.env) {
  if (typeof env?.AGY_LEARN_PLUGIN_DIR === "string" && env.AGY_LEARN_PLUGIN_DIR.trim()) {
    return path.resolve(env.AGY_LEARN_PLUGIN_DIR.trim());
  }
  return path.join(os.homedir(), ".gemini", "config", "plugins", "agy-learn");
}

export function resolveAgyBinary(env = process.env) {
  if (typeof env?.AGY_BIN === "string" && env.AGY_BIN.trim() && fs.existsSync(env.AGY_BIN.trim())) {
    return env.AGY_BIN.trim();
  }
  const winCandidate = path.join(os.homedir(), "AppData", "Local", "agy", "bin", "agy.exe");
  if (process.platform === "win32" && fs.existsSync(winCandidate)) {
    return winCandidate;
  }
  return process.platform === "win32" ? "agy.exe" : "agy";
}

function shouldIgnoreEntry(name, isDir) {
  if (isDir) return IGNORED_DIRS.has(name);
  return IGNORED_FILE_RE.test(name);
}

function copyFilteredRecursive(srcDir, dstDir) {
  fs.mkdirSync(dstDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    const isDir = entry.isDirectory();
    if (shouldIgnoreEntry(entry.name, isDir)) continue;
    const srcPath = path.join(srcDir, entry.name);
    const dstPath = path.join(dstDir, entry.name);
    if (isDir) {
      copyFilteredRecursive(srcPath, dstPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, dstPath);
    }
  }
}

function listRelativeTree(rootDir, relPrefix = "", out = { files: new Set(), dirs: new Set() }) {
  if (!fs.existsSync(rootDir)) return out;
  const current = relPrefix ? path.join(rootDir, relPrefix) : rootDir;
  for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
    const rel = relPrefix ? path.join(relPrefix, entry.name) : entry.name;
    if (entry.isDirectory()) {
      out.dirs.add(rel);
      listRelativeTree(rootDir, rel, out);
    } else if (entry.isFile()) {
      out.files.add(rel);
    }
  }
  return out;
}

function copyFileAtomic(srcPath, dstPath) {
  fs.mkdirSync(path.dirname(dstPath), { recursive: true });
  const tmpPath = `${dstPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.copyFileSync(srcPath, tmpPath);
    fs.renameSync(tmpPath, dstPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    if (err?.code === "EPERM" || err?.code === "EBUSY" || err?.code === "EXDEV") {
      fs.copyFileSync(srcPath, dstPath);
      return;
    }
    throw err;
  }
}

export function syncPluginTree({ sourceRoot = DEFAULT_SOURCE_ROOT, targetDir = resolveDefaultTargetDir() } = {}) {
  for (const file of INSTALL_FILES) {
    const full = path.join(sourceRoot, file);
    if (!fs.existsSync(full)) {
      throw new Error(`Missing required source file: ${full}`);
    }
  }
  for (const dir of INSTALL_DIRS) {
    const full = path.join(sourceRoot, dir);
    if (!fs.existsSync(full)) {
      throw new Error(`Missing required source directory: ${full}`);
    }
  }

  const parentDir = path.dirname(targetDir);
  fs.mkdirSync(parentDir, { recursive: true });
  const stagingDir = path.join(parentDir, `.agy-learn-staging-${process.pid}-${Date.now()}`);

  try {
    fs.mkdirSync(stagingDir, { recursive: true });
    for (const file of INSTALL_FILES) {
      fs.copyFileSync(path.join(sourceRoot, file), path.join(stagingDir, file));
    }
    for (const dir of INSTALL_DIRS) {
      copyFilteredRecursive(path.join(sourceRoot, dir), path.join(stagingDir, dir));
    }

    const stagedTree = listRelativeTree(stagingDir);

    if (!fs.existsSync(targetDir)) {
      fs.renameSync(stagingDir, targetDir);
      return { targetDir, copiedFiles: stagedTree.files.size, removedStale: 0 };
    }

    // Overwrite files atomically and prune stale files/directories cleanly.
    for (const relFile of stagedTree.files) {
      copyFileAtomic(path.join(stagingDir, relFile), path.join(targetDir, relFile));
    }

    const existingTree = listRelativeTree(targetDir);
    let removedStale = 0;
    for (const relFile of existingTree.files) {
      if (!stagedTree.files.has(relFile)) {
        try {
          fs.unlinkSync(path.join(targetDir, relFile));
          removedStale += 1;
        } catch {
          // ignore locked file
        }
      }
    }
    const staleDirs = [...existingTree.dirs]
      .filter((d) => !stagedTree.dirs.has(d))
      .sort((a, b) => b.length - a.length);
    for (const relDir of staleDirs) {
      try {
        fs.rmSync(path.join(targetDir, relDir), { recursive: true, force: true });
        removedStale += 1;
      } catch {
        // ignore locked dir
      }
    }

    return { targetDir, copiedFiles: stagedTree.files.size, removedStale };
  } finally {
    if (fs.existsSync(stagingDir)) {
      try {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      } catch {
        // ignore staging cleanup failure
      }
    }
  }
}

export function validateInstalledPlugin(targetDir, { env = process.env } = {}) {
  const agyBin = resolveAgyBinary(env);
  try {
    const stdout = execFileSync(agyBin, ["plugin", "validate", targetDir, "--strict", "--json"], {
      encoding: "utf8",
      windowsHide: true,
      shell: false
    });
    const trimmed = String(stdout || "").trim();
    const parsed = trimmed ? JSON.parse(trimmed) : {};
    const findings = Array.isArray(parsed.findings) ? parsed.findings : [];
    const blocking = findings.filter((f) => f?.severity === "error" || f?.severity === "warning");
    return { ok: blocking.length === 0, result: parsed, raw: trimmed };
  } catch (err) {
    const trimmed = String(err?.stdout || "").trim();
    if (trimmed) {
      try {
        const parsed = JSON.parse(trimmed);
        return { ok: false, result: parsed, raw: trimmed, error: String(err?.message || err) };
      } catch {
        // fall through to throw
      }
    }
    throw err;
  }
}

export function createDesktopShortcut(targetDir, { shortcutName = "Agy Learn", desktopDir = "" } = {}) {
  if (process.platform !== "win32") {
    return { skipped: true, reason: "non_windows" };
  }
  const psScript = path.join(targetDir, "scripts", "create-shortcut.ps1");
  if (!fs.existsSync(psScript)) {
    throw new Error(`Shortcut script not found: ${psScript}`);
  }
  const args = [
    "-NoProfile",
    "-ExecutionPolicy",
    "Bypass",
    "-File",
    psScript,
    "-RootDir",
    targetDir,
    "-ShortcutName",
    shortcutName
  ];
  if (desktopDir) {
    args.push("-DesktopDir", desktopDir);
  }
  const stdout = execFileSync("powershell.exe", args, {
    encoding: "utf8",
    windowsHide: true,
    shell: false
  });
  return { skipped: false, output: String(stdout || "").trim() };
}

function parseCliArgs(argv) {
  const opts = {
    noShortcut: false,
    skipValidate: false,
    targetDir: resolveDefaultTargetDir(),
    desktopDir: ""
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--no-shortcut") {
      opts.noShortcut = true;
    } else if (arg === "--skip-validate") {
      opts.skipValidate = true;
    } else if (arg === "--target" && argv[i + 1]) {
      opts.targetDir = path.resolve(argv[++i]);
    } else if (arg === "--desktop" && argv[i + 1]) {
      opts.desktopDir = path.resolve(argv[++i]);
    }
  }
  return opts;
}

export function installLocalPlugin(options = {}) {
  const sourceRoot = options.sourceRoot || DEFAULT_SOURCE_ROOT;
  const targetDir = options.targetDir || resolveDefaultTargetDir();
  const syncRes = syncPluginTree({ sourceRoot, targetDir });

  let validation = { skipped: true, ok: true };
  if (!options.skipValidate) {
    validation = validateInstalledPlugin(targetDir);
  }

  let shortcut = { skipped: true, reason: "disabled_by_flag" };
  if (!options.noShortcut) {
    shortcut = createDesktopShortcut(targetDir, { desktopDir: options.desktopDir || "" });
  }

  return { sync: syncRes, validation, shortcut };
}

function isDirectRun(metaUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try {
    return path.resolve(fileURLToPath(metaUrl)) === path.resolve(argv1);
  } catch {
    return false;
  }
}

if (isDirectRun(import.meta.url)) {
  const cli = parseCliArgs(process.argv.slice(2));
  try {
    const res = installLocalPlugin(cli);
    console.log(
      `[agy-learn install] synced ${res.sync.copiedFiles} files -> ${res.sync.targetDir}` +
        (res.sync.removedStale ? ` (removed ${res.sync.removedStale} stale entries)` : "")
    );
    if (!res.validation.skipped) {
      console.log(JSON.stringify(res.validation.result, null, 2));
      if (!res.validation.ok) {
        console.error("[agy-learn install] plugin validation reported findings.");
        process.exit(1);
      }
    }
    if (!res.shortcut.skipped && res.shortcut.output) {
      console.log(`[agy-learn install] ${res.shortcut.output}`);
    }
  } catch (err) {
    console.error("[agy-learn install] failed:", err?.message || err);
    process.exit(1);
  }
}
