/**
 * Safe system browser launcher for agy-learn ("大屏网页打开").
 *
 * Security & portability invariants:
 *   - Accepts ONLY loopback HTTP URLs (`http://127.0.0.1:<port>/...`, `localhost`, `[::1]`).
 *   - Never invokes a shell (`shell: false`, `windowsHide: true`, `detached: true`).
 *   - Suppresses real OS spawns under `node --test` unless a custom `spawnFn` is injected.
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function isSafeLoopbackUrl(rawUrl) {
  if (typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > 512 || /[\r\n\t\0"'<>\\`]/.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:") return false;
    if (parsed.username || parsed.password) return false;
    if (!LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase())) return false;
    const portNum = Number(parsed.port);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return false;
    return true;
  } catch {
    return false;
  }
}

export function sanitizeBrowserPath(rawPath = "/") {
  if (typeof rawPath !== "string") return "/";
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed === "/") return "/";
  if (trimmed.length > 384 || /[\r\n\t\0"'<>\\`]/.test(trimmed)) {
    return "/";
  }
  const normalized = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  if (normalized.startsWith("//") || normalized.includes("..")) {
    return "/";
  }
  try {
    const testUrl = new URL(normalized, "http://127.0.0.1:4719");
    if (testUrl.origin !== "http://127.0.0.1:4719") return "/";
    return `${testUrl.pathname}${testUrl.search}${testUrl.hash}`;
  } catch {
    return "/";
  }
}

export function isBrowserLaunchSuppressed(env = process.env) {
  return Boolean(
    env?.AGY_LEARN_DISABLE_OS_BROWSER === "1" ||
      (typeof env?.NODE_TEST_CONTEXT === "string" && env.NODE_TEST_CONTEXT.trim() !== "") ||
      (Array.isArray(process.execArgv) && process.execArgv.includes("--test"))
  );
}

export function findChromiumBrowser({
  platform = process.platform,
  env = process.env,
  existsSync = fs.existsSync
} = {}) {
  const candidates = [];
  if (platform === "win32") {
    const pf = env?.ProgramFiles || "C:\\Program Files";
    const pf86 = env?.["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
    const localApp = env?.LOCALAPPDATA || "";
    candidates.push(
      { kind: "edge", file: path.win32.join(pf86, "Microsoft", "Edge", "Application", "msedge.exe") },
      { kind: "edge", file: path.win32.join(pf, "Microsoft", "Edge", "Application", "msedge.exe") },
      ...(localApp ? [{ kind: "edge", file: path.win32.join(localApp, "Microsoft", "Edge", "Application", "msedge.exe") }] : []),
      { kind: "chrome", file: path.win32.join(pf, "Google", "Chrome", "Application", "chrome.exe") },
      { kind: "chrome", file: path.win32.join(pf86, "Google", "Chrome", "Application", "chrome.exe") },
      ...(localApp ? [{ kind: "chrome", file: path.win32.join(localApp, "Google", "Chrome", "Application", "chrome.exe") }] : [])
    );
  } else if (platform === "darwin") {
    candidates.push(
      { kind: "chrome", file: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" },
      { kind: "edge", file: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge" },
      { kind: "brave", file: "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser" }
    );
  } else {
    candidates.push(
      { kind: "chrome", file: "/usr/bin/google-chrome" },
      { kind: "chrome", file: "/usr/bin/google-chrome-stable" },
      { kind: "chromium", file: "/usr/bin/chromium" },
      { kind: "chromium", file: "/usr/bin/chromium-browser" },
      { kind: "edge", file: "/usr/bin/microsoft-edge" }
    );
  }

  for (const item of candidates) {
    try {
      if (item.file && existsSync(item.file)) {
        return { executable: item.file, kind: item.kind };
      }
    } catch {
      // ignore probe failure
    }
  }
  return null;
}

export function buildBrowserLaunchSpec(
  url,
  {
    appMode = false,
    platform = process.platform,
    env = process.env,
    existsSync = fs.existsSync
  } = {}
) {
  if (!isSafeLoopbackUrl(url)) {
    return null;
  }
  const browser = findChromiumBrowser({ platform, env, existsSync });
  if (browser) {
    return {
      cmd: browser.executable,
      args: appMode ? [`--app=${url}`, "--new-window"] : [url],
      mode: appMode ? "app" : "browser",
      browser: browser.kind
    };
  }
  if (platform === "win32") {
    return {
      cmd: "explorer.exe",
      args: [url],
      mode: "browser",
      browser: "default"
    };
  }
  if (platform === "darwin") {
    return {
      cmd: "open",
      args: [url],
      mode: "browser",
      browser: "default"
    };
  }
  return {
    cmd: "xdg-open",
    args: [url],
    mode: "browser",
    browser: "default"
  };
}

export function openBrowserWindow(
  url,
  {
    appMode = false,
    platform = process.platform,
    env = process.env,
    existsSync = fs.existsSync,
    spawnFn = spawn
  } = {}
) {
  const spec = buildBrowserLaunchSpec(url, { appMode, platform, env, existsSync });
  if (!spec) {
    return { ok: false, launched: false, error: "invalid_loopback_url" };
  }

  if (spawnFn === spawn && isBrowserLaunchSuppressed(env)) {
    return {
      ok: true,
      launched: false,
      suppressedInTest: true,
      url,
      mode: spec.mode,
      browser: spec.browser
    };
  }

  try {
    const child = spawnFn(spec.cmd, spec.args, {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      shell: false
    });
    child?.on?.("error", () => {});
    child?.unref?.();
    return {
      ok: true,
      launched: true,
      url,
      mode: spec.mode,
      browser: spec.browser
    };
  } catch (err) {
    return {
      ok: false,
      launched: false,
      url,
      mode: spec.mode,
      browser: spec.browser,
      error: String(err?.message || err || "browser_launch_failed")
    };
  }
}
