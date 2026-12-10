#!/usr/bin/env node
/**
 * agy-learn Antigravity Auxiliary Sidecar Server:
 * - Strict 4-env gate before activating `sidecar_sdk` (blocks empty-token fail-open).
 * - Serves `web/*` and `vendor/*` via `app.page()` wrapped in `try/catch` with `Cache-Control: no-store`.
 * - Registers ALL `/api/*` routes as POST-only and proxies to the single-instance local daemon (`src/daemon.mjs`).
 * - Overrides `/_sidecar/get-conversation-metadata` asynchronously AFTER `await app.run()` so built-in
 *   synchronous `execFileSync` never blocks the Node event loop.
 * - Falls back cleanly to starting/opening `src/daemon.mjs` when run outside Antigravity.
 */
import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createHostLivenessGuard } from "./host-liveness.mjs";
import { isSafeLoopbackUrl, openBrowserWindow, sanitizeBrowserPath } from "./popout-window.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_PLUGIN_ROOT = path.resolve(__dirname, "../..");

export const DEFAULT_DAEMON_PORT = 4719;
export const FAST_METADATA_ROUTE = "/_sidecar/get-conversation-metadata";
export const OPEN_BROWSER_ROUTE = "/api/open-browser";

export const NO_STORE_HEADERS = Object.freeze({
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff"
});

export const STATIC_PAGE_ROUTES = Object.freeze([
  Object.freeze({ route: "/", relPath: ["web", "index.html"], contentType: "text/html; charset=utf-8" }),
  Object.freeze({ route: "/styles.css", relPath: ["web", "styles.css"], contentType: "text/css; charset=utf-8" }),
  Object.freeze({ route: "/app.js", relPath: ["web", "app.js"], contentType: "application/javascript; charset=utf-8" }),
  Object.freeze({ route: "/svg-engine.js", relPath: ["web", "svg-engine.js"], contentType: "application/javascript; charset=utf-8" }),
  Object.freeze({ route: "/retell.js", relPath: ["web", "retell.js"], contentType: "application/javascript; charset=utf-8" }),
  Object.freeze({ route: "/archive-view.js", relPath: ["web", "archive-view.js"], contentType: "application/javascript; charset=utf-8" }),
  Object.freeze({ route: "/_vendor/marked.min.js", relPath: ["vendor", "marked.min.js"], contentType: "application/javascript; charset=utf-8" }),
  Object.freeze({ route: "/_vendor/purify.min.js", relPath: ["vendor", "purify.min.js"], contentType: "application/javascript; charset=utf-8" })
]);

export const PROXY_API_ROUTES = Object.freeze([
  "/api/health",
  "/api/home",
  "/api/settings",
  "/api/archive",
  "/api/archive/card-complete",
  "/api/archive/skill-update",
  "/api/topic/new",
  "/api/topic/get",
  "/api/topic/delete",
  "/api/qa/mutate",
  "/api/turn/start",
  "/api/turn/poll",
  "/api/turn/stop"
]);

const _daemonStartInFlight = new Map();

const STRIPPED_DAEMON_ENV_KEYS = new Set([
  "ELECTRON_RUN_AS_NODE",
  "ELECTRON_NO_ATTACH_CONSOLE",
  "VSCODE_IPC_HOOK",
  "CHROME_CRASHPAD_PIPE_NAME"
]);

export function resolveDaemonPort(env = process.env) {
  const parsed = Number.parseInt(String(env?.AGY_LEARN_PORT ?? ""), 10);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535 ? parsed : DEFAULT_DAEMON_PORT;
}

export function isElectronHostExecutable(execPath = process.execPath, versions = process.versions) {
  const trimmed = String(execPath || "").trim();
  const base = trimmed ? path.basename(trimmed) : "";
  if (/^node(?:js)?(?:[\d.-]+)?(?:\.exe)?$/i.test(base)) {
    return false;
  }
  if (versions && typeof versions === "object" && Boolean(versions.electron)) {
    return true;
  }
  return Boolean(base);
}

export function buildDaemonSpawnSpec({
  pluginRoot = DEFAULT_PLUGIN_ROOT,
  env = process.env,
  port = resolveDaemonPort(env),
  execPath = process.execPath,
  versions = process.versions
} = {}) {
  const daemonScript = path.join(pluginRoot, "src", "daemon.mjs");
  const cleanEnv = { ...(env || {}), AGY_LEARN_PORT: String(port) };
  for (const key of Object.keys(cleanEnv)) {
    if (STRIPPED_DAEMON_ENV_KEYS.has(key.toUpperCase())) {
      delete cleanEnv[key];
    }
  }
  // Antigravity launches sidecars via `agy-node.cmd` (`ELECTRON_RUN_AS_NODE=1` + `Antigravity.exe`).
  // Spawning `process.execPath` when it is an Electron host binary WITHOUT `ELECTRON_RUN_AS_NODE=1`
  // launches a second GUI Electron instance, steals OS window focus via `second-instance`, and never
  // executes `src/daemon.mjs`.
  if (isElectronHostExecutable(execPath, versions)) {
    cleanEnv.ELECTRON_RUN_AS_NODE = "1";
  }
  const nodeOptions = String(cleanEnv.NODE_OPTIONS || "");
  const hasSemiSpaceFlag = /(?:^|\s)--max-semi-space-size(?:=|\s|$)/.test(nodeOptions);
  const args = hasSemiSpaceFlag
    ? [daemonScript, "run"]
    : ["--max-semi-space-size=4", daemonScript, "run"];
  return { execPath, daemonScript, args, env: cleanEnv };
}

/**
 * Enable `SidecarApp` ONLY when the SDK is available AND all 4 host env vars are non-empty.
 * Prevents `sidecar_sdk`'s empty `ANTIGRAVITY_SIDECAR_UI_TOKEN` fail-open bypass.
 */
export function shouldUseSidecarSdk(env = process.env, sdkAvailable = false) {
  if (!sdkAvailable) return false;
  if (env?.SIDECAR_FORCE_HTTP === "1") return false;
  return Boolean(
    env?.ANTIGRAVITY_LS_ADDRESS?.trim() &&
      env?.ANTIGRAVITY_CSRF_TOKEN?.trim() &&
      env?.ANTIGRAVITY_SIDECAR_WEB_PORT?.trim() &&
      env?.ANTIGRAVITY_SIDECAR_UI_TOKEN?.trim()
  );
}

function makeResponse(SidecarResponse, body, { status = 200, contentType = "application/json; charset=utf-8", headers = NO_STORE_HEADERS } = {}) {
  if (typeof SidecarResponse === "function") {
    return new SidecarResponse(body, { status, contentType, headers });
  }
  return { body, status, contentType, headers };
}

function makeJsonResponse(SidecarResponse, payload, status = 200) {
  return makeResponse(SidecarResponse, JSON.stringify(payload), {
    status,
    contentType: "application/json; charset=utf-8",
    headers: NO_STORE_HEADERS
  });
}

function defaultSleep(ms) {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

export async function checkDaemonHealth({
  port = DEFAULT_DAEMON_PORT,
  fetchFn = fetch,
  timeoutMs = 1200
} = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetchFn(`http://127.0.0.1:${port}/api/health`, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: ctrl.signal
    });
    if (!res?.ok) return { ok: false, status: res?.status || 0 };
    const data = await res.json();
    if (data && data.ok === true && data.app === "agy-learn") {
      return { ok: true, health: data };
    }
    return { ok: false, status: res.status };
  } catch (err) {
    return { ok: false, error: String(err?.message || err || "health_check_failed") };
  } finally {
    clearTimeout(timer);
  }
}

export async function ensureDaemonRunning({
  port = resolveDaemonPort(process.env),
  pluginRoot = DEFAULT_PLUGIN_ROOT,
  env = process.env,
  execPath = process.execPath,
  versions = process.versions,
  fetchFn = fetch,
  spawnFn = spawn,
  timeoutMs = 5000,
  pollIntervalMs = 150,
  sleepFn = defaultSleep
} = {}) {
  const probe = await checkDaemonHealth({ port, fetchFn, timeoutMs: Math.min(1200, timeoutMs) });
  if (probe.ok) {
    return { ok: true, alreadyRunning: true, started: false, port, health: probe.health };
  }

  const inflightKey = `${port}:${pluginRoot}`;
  if (_daemonStartInFlight.has(inflightKey)) {
    return _daemonStartInFlight.get(inflightKey);
  }

  const startPromise = (async () => {
    const { execPath: spawnExecPath, daemonScript, args, env: cleanEnv } = buildDaemonSpawnSpec({
      pluginRoot,
      port,
      env,
      execPath,
      versions
    });
    if (!fs.existsSync(daemonScript)) {
      return { ok: false, port, error: `daemon_script_missing:${daemonScript}` };
    }

    try {
      const child = spawnFn(spawnExecPath, args, {
        cwd: pluginRoot,
        env: cleanEnv,
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        shell: false
      });
      child?.on?.("error", () => {});
      child?.unref?.();
    } catch (err) {
      return { ok: false, port, error: String(err?.message || err || "daemon_spawn_failed") };
    }

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await sleepFn(pollIntervalMs);
      const nextProbe = await checkDaemonHealth({ port, fetchFn, timeoutMs: 1000 });
      if (nextProbe.ok) {
        return { ok: true, alreadyRunning: false, started: true, port, health: nextProbe.health };
      }
    }
    return { ok: false, port, error: "daemon_start_timeout" };
  })().finally(() => {
    _daemonStartInFlight.delete(inflightKey);
  });

  _daemonStartInFlight.set(inflightKey, startPromise);
  return startPromise;
}

export async function proxyApiToDaemon(
  route,
  rawData,
  {
    port = resolveDaemonPort(process.env),
    pluginRoot = DEFAULT_PLUGIN_ROOT,
    env = process.env,
    fetchFn = fetch,
    spawnFn = spawn,
    ensureDaemonFn = ensureDaemonRunning,
    timeoutMs = 30_000
  } = {}
) {
  const ensured = await ensureDaemonFn({ port, pluginRoot, env, fetchFn, spawnFn });
  if (!ensured?.ok) {
    return {
      status: 503,
      body: {
        ok: false,
        error: "daemon_unavailable",
        detail: ensured?.error || "Unable to reach or start agy-learn daemon"
      }
    };
  }

  const payload = rawData && typeof rawData === "object" && !Array.isArray(rawData) ? rawData : {};
  const origin = `http://127.0.0.1:${port}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  timer.unref?.();

  try {
    const res = await fetchFn(`${origin}${route}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        Accept: "application/json",
        "X-Agy-Learn-Proxy": "1",
        Origin: origin
      },
      body: JSON.stringify(payload),
      signal: ctrl.signal
    });
    const text = await res.text();
    let parsed;
    try {
      parsed = text ? JSON.parse(text) : { ok: res.ok };
    } catch {
      parsed = { ok: false, error: "invalid_daemon_response", status: res.status };
    }
    return { status: res.status || 200, body: parsed };
  } catch (err) {
    return {
      status: 502,
      body: {
        ok: false,
        error: "daemon_proxy_failed",
        detail: String(err?.message || err || "proxy_error")
      }
    };
  } finally {
    clearTimeout(timer);
  }
}

function isSafeConversationId(val) {
  return typeof val === "string" && /^[a-zA-Z0-9._-]{1,128}$/.test(val) && !val.startsWith("-");
}

/**
 * Non-blocking async replacement for `sidecar_sdk`'s built-in synchronous
 * `execFileSync` `/_sidecar/get-conversation-metadata` route.
 */
export function createAsyncConversationMetadataHandler({
  execFileFn = execFile,
  env = process.env,
  nowFn = Date.now,
  ttlMs = 60_000,
  maxEntries = 64,
  timeoutMs = 8000,
  SidecarResponse = null
} = {}) {
  const cache = new Map();
  const inFlight = new Map();

  const readCache = (convId, nowMs) => {
    const hit = cache.get(convId);
    if (!hit) return null;
    if (hit.expiresAt <= nowMs) {
      cache.delete(convId);
      return null;
    }
    cache.delete(convId);
    cache.set(convId, hit);
    return hit.payload;
  };

  const writeCache = (convId, payload, nowMs) => {
    if (ttlMs <= 0 || maxEntries <= 0) return;
    if (cache.has(convId)) {
      cache.delete(convId);
    } else {
      while (cache.size >= maxEntries) {
        const oldest = cache.keys().next().value;
        if (oldest === undefined) break;
        cache.delete(oldest);
      }
    }
    cache.set(convId, { payload, expiresAt: nowMs + ttlMs });
  };

  const runAsync = (conversationId) =>
    new Promise((resolve, reject) => {
      const exe = env?.ANTIGRAVITY_AGENTAPI_EXE;
      const file = exe || "agentapi";
      const args = exe
        ? ["agentapi", "get-conversation-metadata", conversationId]
        : ["get-conversation-metadata", conversationId];
      execFileFn(
        file,
        args,
        { encoding: "utf8", timeout: timeoutMs, windowsHide: true, env },
        (err, stdout) => {
          if (err) return reject(err);
          const trimmed = String(stdout || "").trim();
          if (!trimmed) return resolve({});
          try {
            resolve(JSON.parse(trimmed));
          } catch {
            resolve({ raw: trimmed });
          }
        }
      );
    });

  const handler = async (rawData) => {
    if (rawData !== undefined && (!rawData || typeof rawData !== "object" || Array.isArray(rawData))) {
      return makeJsonResponse(SidecarResponse, { error: "Request body must be a JSON object" }, 400);
    }
    const conversationId = typeof rawData?.conversationId === "string" ? rawData.conversationId.trim() : "";
    if (!isSafeConversationId(conversationId)) {
      return makeJsonResponse(SidecarResponse, { error: "invalid_conversation_id" }, 400);
    }

    const nowMs = nowFn();
    const cached = readCache(conversationId, nowMs);
    if (cached) return cached;

    const existing = inFlight.get(conversationId);
    if (existing) return existing;

    const task = (async () => {
      try {
        const result = await runAsync(conversationId);
        if (result && typeof result === "object" && !result.error) {
          writeCache(conversationId, result, nowFn());
        }
        return result && typeof result === "object" ? result : {};
      } catch (err) {
        return { error: String(err?.message || err || "get_conversation_metadata_failed") };
      }
    })().finally(() => {
      if (inFlight.get(conversationId) === task) {
        inFlight.delete(conversationId);
      }
    });

    inFlight.set(conversationId, task);
    return task;
  };

  handler.clearCache = () => {
    cache.clear();
    inFlight.clear();
  };
  handler.getCacheSize = () => cache.size;
  return handler;
}

export function installFastConversationMetadataRoute(app, options = {}) {
  if (!app || typeof app.api !== "function") return null;
  const handler = createAsyncConversationMetadataHandler(options);
  app.api(FAST_METADATA_ROUTE, handler, "POST");
  return handler;
}

export function registerSidecarRoutes(
  app,
  {
    pluginRoot = DEFAULT_PLUGIN_ROOT,
    port = resolveDaemonPort(process.env),
    env = process.env,
    SidecarResponse = null,
    fetchFn = fetch,
    spawnFn = spawn,
    ensureDaemonFn = ensureDaemonRunning,
    openBrowserFn = openBrowserWindow,
    readFileSyncFn = fs.readFileSync
  } = {}
) {
  if (typeof app.page === "function") {
    for (const asset of STATIC_PAGE_ROUTES) {
      app.page(asset.route, () => {
        try {
          const fullPath = path.join(pluginRoot, ...asset.relPath);
          const content = readFileSyncFn(fullPath, "utf8");
          return makeResponse(SidecarResponse, content, {
            status: 200,
            contentType: asset.contentType,
            headers: NO_STORE_HEADERS
          });
        } catch (err) {
          const isHtml = asset.route === "/";
          const safeMsg = String(err?.message || "Asset unavailable").replace(/[<>&"]/g, "");
          if (isHtml) {
            const fallbackHtml =
              `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>agy-learn</title>` +
              `<style>body{font-family:'Source Han Sans CN',sans-serif;padding:20px;line-height:1.6}</style>` +
              `</head><body><h3>agy-learn 界面加载失败</h3><p>${safeMsg}</p></body></html>`;
            return makeResponse(SidecarResponse, fallbackHtml, {
              status: 500,
              contentType: "text/html; charset=utf-8",
              headers: NO_STORE_HEADERS
            });
          }
          return makeResponse(SidecarResponse, `/* Asset unavailable: ${safeMsg} */\n`, {
            status: 404,
            contentType: asset.contentType,
            headers: NO_STORE_HEADERS
          });
        }
      });
    }
  }

  for (const route of PROXY_API_ROUTES) {
    app.api(
      route,
      async (rawData) => {
        const out = await proxyApiToDaemon(route, rawData, {
          port,
          pluginRoot,
          env,
          fetchFn,
          spawnFn,
          ensureDaemonFn
        });
        return makeJsonResponse(SidecarResponse, out.body, out.status);
      },
      "POST"
    );
  }

  app.api(
    OPEN_BROWSER_ROUTE,
    async (rawData) => {
      const ensured = await ensureDaemonFn({ port, pluginRoot, env, fetchFn, spawnFn });
      if (!ensured?.ok) {
        return makeJsonResponse(
          SidecarResponse,
          { ok: false, error: "daemon_unavailable", detail: ensured?.error || "failed_to_start_daemon" },
          503
        );
      }
      const rawPath = rawData && typeof rawData === "object" && typeof rawData.path === "string" ? rawData.path : "/";
      const safePath = sanitizeBrowserPath(rawPath);
      const targetUrl = `http://127.0.0.1:${port}${safePath}`;
      if (!isSafeLoopbackUrl(targetUrl)) {
        return makeJsonResponse(SidecarResponse, { ok: false, error: "invalid_loopback_url" }, 400);
      }
      const launchRes = openBrowserFn(targetUrl, { env });
      if (!launchRes?.ok) {
        return makeJsonResponse(
          SidecarResponse,
          { ok: false, url: targetUrl, error: launchRes?.error || "browser_launch_failed" },
          500
        );
      }
      return makeJsonResponse(SidecarResponse, {
        ok: true,
        url: targetUrl,
        launched: Boolean(launchRes.launched),
        browser: launchRes.browser || "default"
      });
    },
    "POST"
  );
}

export function maybeStartHostLivenessGuard({
  env = process.env,
  onHostGone,
  createGuard = createHostLivenessGuard
} = {}) {
  if (env?.AGY_LEARN_DISABLE_LIVENESS_GUARD === "1") return null;
  const guard = createGuard({
    lsAddress: env?.ANTIGRAVITY_LS_ADDRESS,
    onHostGone
  });
  guard.start();
  return guard;
}

export function isDirectRun(metaUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  try {
    return path.resolve(fileURLToPath(metaUrl)) === path.resolve(argv1);
  } catch {
    return false;
  }
}

async function loadSidecarSdk() {
  try {
    const userSdk = path.join(os.homedir(), ".gemini", "config", "node_modules", "sidecar_sdk", "index.mjs");
    const mod = await import(pathToFileURL(userSdk).href);
    return { SidecarApp: mod.SidecarApp || null, SidecarResponse: mod.Response || null };
  } catch {
    try {
      const mod = await import("sidecar_sdk");
      return { SidecarApp: mod.SidecarApp || null, SidecarResponse: mod.Response || null };
    } catch {
      return { SidecarApp: null, SidecarResponse: null };
    }
  }
}

export async function start({ pluginRoot = DEFAULT_PLUGIN_ROOT, env = process.env } = {}) {
  const port = resolveDaemonPort(env);
  const { SidecarApp, SidecarResponse } = await loadSidecarSdk();

  if (shouldUseSidecarSdk(env, Boolean(SidecarApp))) {
    const app = new SidecarApp();
    let shuttingDown = false;
    let livenessGuard = null;

    const shutdownCleanly = async (code = 0) => {
      if (shuttingDown) return;
      shuttingDown = true;
      livenessGuard?.stop?.();
      try {
        await app.close?.();
      } catch {
        // ignore close error
      }
      process.exit(code);
    };

    process.once("SIGTERM", () => {
      void shutdownCleanly(0);
    });
    process.once("SIGINT", () => {
      void shutdownCleanly(0);
    });

    livenessGuard = maybeStartHostLivenessGuard({
      env,
      onHostGone: () => {
        void shutdownCleanly(0);
      }
    });

    registerSidecarRoutes(app, { pluginRoot, port, env, SidecarResponse });
    await app.run();

    // CRITICAL: override SidecarApp's synchronous execFileSync metadata route AFTER app.run().
    installFastConversationMetadataRoute(app, { SidecarResponse, env });

    // Warm up the single-instance local daemon in the background.
    void ensureDaemonRunning({ port, pluginRoot, env }).catch(() => {});
    return { mode: "sidecar", app, port };
  }

  // Standalone fallback outside Antigravity: delegate directly to src/daemon.mjs.
  const daemonScript = path.join(pluginRoot, "src", "daemon.mjs");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [daemonScript, ...process.argv.slice(2)], {
      cwd: pluginRoot,
      env,
      stdio: "inherit",
      shell: false
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code && code !== 0) {
        process.exitCode = code;
      }
      resolve({ mode: "standalone", exitCode: code ?? 0, port });
    });
  });
}

if (isDirectRun(import.meta.url)) {
  start().catch((err) => {
    console.error("[agy-learn sidecar] fatal startup error:", err?.message || err);
    process.exit(1);
  });
}
