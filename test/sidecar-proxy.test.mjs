import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { pathToFileURL } from 'node:url';

import {
  STATIC_PAGE_ROUTES,
  PROXY_API_ROUTES,
  OPEN_BROWSER_ROUTE,
  FAST_METADATA_ROUTE,
  shouldUseSidecarSdk,
  isElectronHostExecutable,
  buildDaemonSpawnSpec,
  ensureDaemonRunning,
  registerSidecarRoutes,
  createAsyncConversationMetadataHandler,
  installFastConversationMetadataRoute,
} from '../sidecars/panel/server.mjs';
import { createDaemon } from '../src/daemon.mjs';
import { defaultArchiveDir } from '../src/learn-archive.mjs';

const NOTIFIER_HOOKS_DIR = path.join(
  os.homedir(),
  '.gemini',
  'config',
  'plugins',
  'xiaozhi-task-notifier',
  'hooks'
);

test('shouldUseSidecarSdk enforces strict 4-env gate (rejects empty ANTIGRAVITY_SIDECAR_UI_TOKEN)', () => {
  const validEnv = {
    ANTIGRAVITY_LS_ADDRESS: '127.0.0.1:49999',
    ANTIGRAVITY_CSRF_TOKEN: 'csrf-abc',
    ANTIGRAVITY_SIDECAR_WEB_PORT: '51234',
    ANTIGRAVITY_SIDECAR_UI_TOKEN: 'ui-token-xyz',
  };

  assert.equal(shouldUseSidecarSdk(validEnv, true), true);
  assert.equal(shouldUseSidecarSdk(validEnv, false), false);
  assert.equal(shouldUseSidecarSdk({ ...validEnv, SIDECAR_FORCE_HTTP: '1' }, true), false);
  assert.equal(shouldUseSidecarSdk({ ...validEnv, ANTIGRAVITY_SIDECAR_UI_TOKEN: '' }, true), false);
  assert.equal(shouldUseSidecarSdk({ ...validEnv, ANTIGRAVITY_SIDECAR_UI_TOKEN: '   ' }, true), false);
  assert.equal(shouldUseSidecarSdk({ ...validEnv, ANTIGRAVITY_LS_ADDRESS: '' }, true), false);
  assert.equal(shouldUseSidecarSdk({ ...validEnv, ANTIGRAVITY_CSRF_TOKEN: '' }, true), false);
  assert.equal(shouldUseSidecarSdk({ ...validEnv, ANTIGRAVITY_SIDECAR_WEB_PORT: '' }, true), false);
});

test('buildDaemonSpawnSpec sanitizes Electron env vars, injects AGY_LEARN_PORT, and caps --max-semi-space-size=4 unless overridden', () => {
  const pluginRoot = path.join(os.tmpdir(), 'agy-learn-spawn-spec-root');
  const pollutedEnv = {
    PATH: 'C:\\Windows\\System32',
    CUSTOM_FLAG: 'keep-me',
    ELECTRON_RUN_AS_NODE: '1',
    ELECTRON_NO_ATTACH_CONSOLE: '1',
    VSCODE_IPC_HOOK: '\\\\.\\pipe\\vscode-ipc-test',
    CHROME_CRASHPAD_PIPE_NAME: '\\\\.\\pipe\\crashpad-test',
    NODE_OPTIONS: '--max-old-space-size=512',
  };

  const spec = buildDaemonSpawnSpec({ pluginRoot, port: 4820, env: pollutedEnv });
  const expectedScript = path.join(pluginRoot, 'src', 'daemon.mjs');

  assert.equal(spec.daemonScript, expectedScript);
  assert.deepEqual(spec.args, ['--max-semi-space-size=4', expectedScript, 'run']);
  assert.equal(spec.env.AGY_LEARN_PORT, '4820');
  assert.equal(spec.env.PATH, 'C:\\Windows\\System32');
  assert.equal(spec.env.CUSTOM_FLAG, 'keep-me');
  assert.equal('ELECTRON_RUN_AS_NODE' in spec.env, false);
  assert.equal('ELECTRON_NO_ATTACH_CONSOLE' in spec.env, false);
  assert.equal('VSCODE_IPC_HOOK' in spec.env, false);
  assert.equal('CHROME_CRASHPAD_PIPE_NAME' in spec.env, false);

  // Does not mutate caller's env object
  assert.equal(pollutedEnv.ELECTRON_RUN_AS_NODE, '1');
  assert.equal(pollutedEnv.VSCODE_IPC_HOOK, '\\\\.\\pipe\\vscode-ipc-test');

  // Omits --max-semi-space-size=4 when NODE_OPTIONS already specifies --max-semi-space-size=16
  const overridden = buildDaemonSpawnSpec({
    pluginRoot,
    port: 4821,
    env: { ...pollutedEnv, NODE_OPTIONS: '--max-semi-space-size=16' },
  });
  assert.deepEqual(overridden.args, [expectedScript, 'run']);
  assert.equal(overridden.env.AGY_LEARN_PORT, '4821');
  assert.equal('ELECTRON_RUN_AS_NODE' in overridden.env, false);
  assert.equal('CHROME_CRASHPAD_PIPE_NAME' in overridden.env, false);

  // Also detects space-separated form in NODE_OPTIONS
  const overriddenSpace = buildDaemonSpawnSpec({
    pluginRoot,
    port: 4822,
    env: { NODE_OPTIONS: '--trace-warnings --max-semi-space-size 32' },
  });
  assert.deepEqual(overriddenSpace.args, [expectedScript, 'run']);
});

test('buildDaemonSpawnSpec and ensureDaemonRunning enforce ELECTRON_RUN_AS_NODE=1 when execPath is Electron host binary', async () => {
  const pluginRoot = path.join(os.tmpdir(), 'agy-learn-electron-host-root');
  const winElectronPath = 'C:\\Users\\Administrator\\AppData\\Local\\Programs\\antigravity\\Antigravity.exe';
  const macElectronPath = '/Applications/Antigravity.app/Contents/MacOS/Antigravity';

  assert.equal(isElectronHostExecutable('D:\\node\\node.exe', { node: '22.0.0' }), false);
  assert.equal(isElectronHostExecutable('/usr/local/bin/node', { node: '24.22.0', electron: '44.9.1' }), false);
  assert.equal(isElectronHostExecutable(winElectronPath, { node: '24.22.0', electron: '44.9.1' }), true);
  assert.equal(isElectronHostExecutable(macElectronPath, { node: '24.22.0' }), true);

  const winSpec = buildDaemonSpawnSpec({
    pluginRoot,
    port: 4823,
    execPath: winElectronPath,
    versions: { node: '24.22.0', electron: '44.9.1' },
    env: {
      PATH: 'C:\\Windows\\System32',
      electron_run_as_node: '1',
      ELECTRON_NO_ATTACH_CONSOLE: '1',
      VSCODE_IPC_HOOK: '\\\\.\\pipe\\vscode-ipc-test',
      CHROME_CRASHPAD_PIPE_NAME: '\\\\.\\pipe\\crashpad-test',
    },
  });
  assert.equal(winSpec.execPath, winElectronPath);
  assert.equal(winSpec.env.ELECTRON_RUN_AS_NODE, '1');
  assert.equal('electron_run_as_node' in winSpec.env, false);
  assert.equal('ELECTRON_NO_ATTACH_CONSOLE' in winSpec.env, false);
  assert.equal('VSCODE_IPC_HOOK' in winSpec.env, false);
  assert.equal('CHROME_CRASHPAD_PIPE_NAME' in winSpec.env, false);

  // Even when incoming env omits ELECTRON_RUN_AS_NODE, Electron host execPath still injects it
  const macSpec = buildDaemonSpawnSpec({
    pluginRoot,
    port: 4824,
    execPath: macElectronPath,
    versions: { node: '24.22.0', electron: '44.9.1' },
    env: { PATH: '/usr/bin' },
  });
  assert.equal(macSpec.env.ELECTRON_RUN_AS_NODE, '1');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-learn-ensure-electron-'));
  const daemonScript = path.join(tmpRoot, 'src', 'daemon.mjs');
  fs.mkdirSync(path.dirname(daemonScript), { recursive: true });
  fs.writeFileSync(daemonScript, '// stub\n', 'utf8');
  try {
    const spawnCalls = [];
    let checks = 0;
    const res = await ensureDaemonRunning({
      port: 4827,
      pluginRoot: tmpRoot,
      execPath: winElectronPath,
      versions: { node: '24.22.0', electron: '44.9.1' },
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        VSCODE_IPC_HOOK: '\\\\.\\pipe\\ipc',
        CHROME_CRASHPAD_PIPE_NAME: '\\\\.\\pipe\\crashpad',
      },
      fetchFn: async () => {
        checks += 1;
        if (checks === 1) throw new Error('ECONNREFUSED');
        return { ok: true, status: 200, json: async () => ({ ok: true, app: 'agy-learn', pid: 9999 }) };
      },
      spawnFn: (ep, args, opts) => {
        spawnCalls.push({ ep, args, opts });
        return { on() {}, unref() {} };
      },
      sleepFn: async () => {},
      timeoutMs: 1000,
      pollIntervalMs: 1,
    });
    assert.equal(res.ok, true);
    assert.equal(spawnCalls.length, 1);
    assert.equal(spawnCalls[0].ep, winElectronPath);
    assert.equal(spawnCalls[0].opts.env.ELECTRON_RUN_AS_NODE, '1');
    assert.equal('VSCODE_IPC_HOOK' in spawnCalls[0].opts.env, false);
    assert.equal('CHROME_CRASHPAD_PIPE_NAME' in spawnCalls[0].opts.env, false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('ensureDaemonRunning forwards sanitized env and capped args into injected spawnFn', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-learn-ensure-daemon-'));
  const daemonScript = path.join(tmpRoot, 'src', 'daemon.mjs');
  fs.mkdirSync(path.dirname(daemonScript), { recursive: true });
  fs.writeFileSync(daemonScript, '// stub daemon for spawn test\n', 'utf8');

  try {
    const spawnCalls = [];
    const fakeSpawn = (execPath, args, opts) => {
      spawnCalls.push({ execPath, args, opts });
      return { on() {}, unref() {} };
    };

    let healthChecks = 0;
    const fakeFetch = async () => {
      healthChecks += 1;
      if (healthChecks === 1) {
        throw new Error('ECONNREFUSED');
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, app: 'agy-learn', pid: 4242 }),
      };
    };

    const res = await ensureDaemonRunning({
      port: 4825,
      pluginRoot: tmpRoot,
      env: {
        KEEP_VAR: 'preserved',
        ELECTRON_RUN_AS_NODE: '1',
        ELECTRON_NO_ATTACH_CONSOLE: '1',
        VSCODE_IPC_HOOK: '\\\\.\\pipe\\vscode',
        CHROME_CRASHPAD_PIPE_NAME: '\\\\.\\pipe\\crashpad',
      },
      fetchFn: fakeFetch,
      spawnFn: fakeSpawn,
      sleepFn: async () => {},
      timeoutMs: 1000,
      pollIntervalMs: 1,
    });

    assert.equal(res.ok, true);
    assert.equal(res.started, true);
    assert.equal(res.alreadyRunning, false);
    assert.equal(res.port, 4825);
    assert.equal(spawnCalls.length, 1);

    const call = spawnCalls[0];
    assert.equal(call.execPath, process.execPath);
    assert.deepEqual(call.args, ['--max-semi-space-size=4', daemonScript, 'run']);
    assert.equal(call.opts.cwd, tmpRoot);
    assert.equal(call.opts.detached, true);
    assert.equal(call.opts.stdio, 'ignore');
    assert.equal(call.opts.windowsHide, true);
    assert.equal(call.opts.shell, false);
    assert.equal(call.opts.env.AGY_LEARN_PORT, '4825');
    assert.equal(call.opts.env.KEEP_VAR, 'preserved');
    assert.equal('ELECTRON_RUN_AS_NODE' in call.opts.env, false);
    assert.equal('ELECTRON_NO_ATTACH_CONSOLE' in call.opts.env, false);
    assert.equal('VSCODE_IPC_HOOK' in call.opts.env, false);
    assert.equal('CHROME_CRASHPAD_PIPE_NAME' in call.opts.env, false);

    // Second invocation with NODE_OPTIONS already specifying --max-semi-space-size=16
    healthChecks = 0;
    const res2 = await ensureDaemonRunning({
      port: 4826,
      pluginRoot: tmpRoot,
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        NODE_OPTIONS: '--max-semi-space-size=16',
      },
      fetchFn: fakeFetch,
      spawnFn: fakeSpawn,
      sleepFn: async () => {},
      timeoutMs: 1000,
      pollIntervalMs: 1,
    });
    assert.equal(res2.ok, true);
    assert.equal(spawnCalls.length, 2);
    assert.deepEqual(spawnCalls[1].args, [daemonScript, 'run']);
    assert.equal(spawnCalls[1].opts.env.AGY_LEARN_PORT, '4826');
    assert.equal('ELECTRON_RUN_AS_NODE' in spawnCalls[1].opts.env, false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('registerSidecarRoutes registers 8 guarded static pages and 14 POST-only API proxy routes working against live daemon', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-learn-sidecar-test-'));
  const daemon = createDaemon({
    port: 0,
    dataDir: path.join(tmpRoot, 'data'),
    archiveDir: defaultArchiveDir(),
    enablePrepareTopic: false,
    runner: {
      isAvailable: () => true,
      listModels: async () => [{ id: 'gemini-4-carbon-medium', label: 'Carbon Medium' }],
      isSessionWarm: () => false,
      getJob: () => null,
      stopJob: () => ({ ok: false, found: false }),
      killBySlug: () => {},
      startTurn: () => ({ job: null, promise: Promise.resolve() }),
    },
  });
  const info = await daemon.start();

  try {
    const pages = new Map();
    const apis = new Map();
    const fakeApp = {
      page(route, handler) {
        pages.set(route, handler);
      },
      api(route, handler, method = 'POST') {
        apis.set(route, { handler, method });
      },
    };

    const openedUrls = [];
    registerSidecarRoutes(fakeApp, {
      port: info.port,
      openBrowserFn: (url) => {
        openedUrls.push(url);
        return { ok: true, launched: true, browser: 'edge', url };
      },
    });

    // 8 static page routes
    assert.equal(pages.size, 8);
    for (const item of STATIC_PAGE_ROUTES) {
      assert.ok(pages.has(item.route), `missing static route ${item.route}`);
      const resp = pages.get(item.route)();
      assert.equal(resp.status, 200);
      assert.equal(resp.headers['Cache-Control'], 'no-store');
      assert.ok(resp.body.length > 0);
    }

    // Error boundary: missing files never throw unhandled exceptions
    const badPages = new Map();
    registerSidecarRoutes(
      { page: (r, h) => badPages.set(r, h), api: () => {} },
      {
        port: info.port,
        readFileSyncFn: () => {
          throw new Error('ENOENT simulated');
        },
      }
    );
    assert.equal(badPages.get('/')().status, 500);
    assert.equal(badPages.get('/app.js')().status, 404);

    // Exactly 14 POST-only API routes (13 proxied + /api/open-browser)
    const expectedRoutes = [...PROXY_API_ROUTES, OPEN_BROWSER_ROUTE];
    assert.equal(expectedRoutes.length, 14);
    assert.equal(apis.size, 14);
    for (const route of expectedRoutes) {
      const entry = apis.get(route);
      assert.ok(entry, `missing sidecar API route ${route}`);
      assert.equal(entry.method, 'POST', `${route} must be POST-only`);
    }

    // Live proxy calls against daemon
    const healthResp = await apis.get('/api/health').handler({});
    assert.equal(healthResp.status, 200);
    const healthJson = JSON.parse(healthResp.body);
    assert.equal(healthJson.ok, true);
    assert.equal(healthJson.app, 'agy-learn');

    const homeResp = await apis.get('/api/home').handler({});
    assert.equal(homeResp.status, 200);
    assert.equal(JSON.parse(homeResp.body).archiveSummary.totalCardsCount, 48);

    const archResp = await apis.get('/api/archive').handler({});
    assert.equal(archResp.status, 200);
    assert.equal(JSON.parse(archResp.body).totalCardsCount, 48);

    const createResp = await apis.get('/api/topic/new').handler({ q: '边栏中文开题测试 🚀' });
    assert.equal(createResp.status, 200);
    const created = JSON.parse(createResp.body);
    assert.equal(created.ok, true);
    assert.ok(created.topic.title.includes('边栏中文开题测试'));

    const obResp = await apis.get('/api/open-browser').handler({ path: `/#topic=${created.topic.slug}` });
    assert.equal(obResp.status, 200);
    assert.equal(openedUrls[0], `http://127.0.0.1:${info.port}/#topic=${created.topic.slug}`);
  } finally {
    await daemon.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('safeAsciiJson from web/app.js escapes all non-ASCII to \\uXXXX and survives byte-split sidecar_sdk body += chunk', () => {
  const appSource = fs.readFileSync(path.resolve('web/app.js'), 'utf8');
  const fnMatch = /function safeAsciiJson\(obj\)\s*\{[\s\S]*?\n  \}/.exec(appSource);
  assert.ok(fnMatch, 'safeAsciiJson function not found in web/app.js');

  const safeAsciiJson = vm.runInNewContext(`(${fnMatch[0]})`);
  const payload = {
    q: '学习存档驾驶舱·复述双图纠偏：中文标点「」与表情 ✅⏳🚀🎉',
    nested: { note: '多字节 UTF-8 跨 TCP 分片不乱码' },
  };
  const encoded = safeAsciiJson(payload);
  assert.ok(/^[\x00-\x7f]+$/.test(encoded), 'encoded JSON must be 100% pure ASCII');
  assert.ok(encoded.includes('\\u'), 'encoded JSON should contain \\uXXXX escapes');

  // Simulate sidecar_sdk's buggy `let body = ''; req.on('data', c => { body += c; })` with 1-byte chunks
  const rawBytes = Buffer.from(encoded, 'utf8');
  let reassembled = '';
  for (let i = 0; i < rawBytes.length; i++) {
    reassembled += rawBytes.subarray(i, i + 1);
  }
  const decoded = JSON.parse(reassembled);
  assert.deepEqual(decoded, payload);
  assert.ok(!JSON.stringify(decoded).includes('\uFFFD'), 'must contain zero replacement chars');
});

test('async /_sidecar/get-conversation-metadata override caches, coalesces in-flight calls, and rejects unsafe IDs', async () => {
  let execCalls = 0;
  const fakeExecFile = (_file, args, _opts, cb) => {
    execCalls += 1;
    setTimeout(() => {
      cb(null, JSON.stringify({ ok: true, id: args[args.length - 1], call: execCalls }));
    }, 20);
  };

  const registered = new Map();
  const fakeApp = {
    api(route, handler, method) {
      registered.set(route, { handler, method });
    },
  };

  const handler = installFastConversationMetadataRoute(fakeApp, {
    execFileFn: fakeExecFile,
    ttlMs: 60_000,
  });
  assert.ok(handler);
  assert.equal(registered.get(FAST_METADATA_ROUTE)?.method, 'POST');

  // Reject unsafe conversation IDs
  const bad1 = await handler({ conversationId: '../etc/passwd' });
  assert.equal(bad1.status, 400);
  const bad2 = await handler({ conversationId: '--help' });
  assert.equal(bad2.status, 400);

  // Concurrent calls coalesce into 1 execFile invocation
  const [r1, r2] = await Promise.all([
    handler({ conversationId: 'conv-abc-123' }),
    handler({ conversationId: 'conv-abc-123' }),
  ]);
  assert.equal(execCalls, 1);
  assert.deepEqual(r1, r2);

  // Subsequent call hits TTL cache
  const r3 = await handler({ conversationId: 'conv-abc-123' });
  assert.equal(execCalls, 1);
  assert.equal(r3.id, 'conv-abc-123');

  // Also test createAsyncConversationMetadataHandler direct export
  assert.equal(typeof createAsyncConversationMetadataHandler, 'function');
});

test('xiaozhi-task-notifier on-stop and on-pre-invocation silence [agy-learn:silent] and AGY_LEARN_SILENT=1 while preserving normal turns', async () => {
  const onStopMod = await import(pathToFileURL(path.join(NOTIFIER_HOOKS_DIR, 'on-stop.mjs')).href);
  const onPreMod = await import(pathToFileURL(path.join(NOTIFIER_HOOKS_DIR, 'on-pre-invocation.mjs')).href);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-learn-notifier-test-'));
  const silentTranscript = path.join(tmpDir, 'silent.jsonl');
  const normalTranscript = path.join(tmpDir, 'normal.jsonl');

  try {
    fs.writeFileSync(
      silentTranscript,
      JSON.stringify({ type: 'USER_INPUT', text: '[agy-learn:silent]\n请画图讲解' }) + '\n',
      'utf8'
    );
    fs.writeFileSync(
      normalTranscript,
      JSON.stringify({ type: 'USER_INPUT', text: '帮我重构这个模块' }) + '\n',
      'utf8'
    );

    // 1. AGY_LEARN_SILENT=1 env
    assert.equal(onStopMod.isAgyLearnSilent(normalTranscript, { env: { AGY_LEARN_SILENT: '1' } }), true);
    assert.equal(onPreMod.isAgyLearnSilent(normalTranscript, { env: { AGY_LEARN_SILENT: '1' } }), true);

    // 2. [agy-learn:silent] in transcript
    assert.equal(onStopMod.isAgyLearnSilent(silentTranscript, { env: {} }), true);
    assert.equal(onPreMod.isAgyLearnSilent(silentTranscript, { env: {} }), true);

    // 3. [agy-learn:silent] in lastUserInput
    assert.equal(onStopMod.isAgyLearnSilent('', { env: {}, lastUserInput: '[agy-learn:silent]\nhi' }), true);
    assert.equal(onPreMod.isAgyLearnSilent('', { env: {}, lastUserInput: '[agy-learn:silent]\nhi' }), true);

    // 4. classifyStopEvent returns agy_learn_silent skip
    const skipVerdict = onStopMod.classifyStopEvent(
      { transcriptPath: silentTranscript, fullyIdle: true, terminationReason: 'NO_TOOL_CALL' },
      { enabled: true }
    );
    assert.deepEqual(skipVerdict, { shouldNotify: false, kind: 'skip', reason: 'agy_learn_silent' });

    // 5. evaluatePreInvocation returns {} immediately without calling fetchFn
    let fetchCalled = false;
    const preSkip = await onPreMod.evaluatePreInvocation(
      { transcriptPath: silentTranscript, conversationId: 'conv-silent-1', invocationNum: 1 },
      {
        fetchFn: () => {
          fetchCalled = true;
          throw new Error('fetch should not be called on silent turn');
        },
      }
    );
    assert.deepEqual(preSkip, {});
    assert.equal(fetchCalled, false);

    // 6. Normal turn still notifies normally (when AGY_LEARN_SILENT is not set)
    const prevEnv = process.env.AGY_LEARN_SILENT;
    delete process.env.AGY_LEARN_SILENT;
    try {
      assert.equal(onStopMod.isAgyLearnSilent(normalTranscript, { env: {} }), false);
      const normalVerdict = onStopMod.classifyStopEvent(
        { transcriptPath: normalTranscript, fullyIdle: true, terminationReason: 'NO_TOOL_CALL' },
        { enabled: true }
      );
      assert.equal(normalVerdict.shouldNotify, true);
      assert.equal(normalVerdict.kind, 'done');
    } finally {
      if (prevEnv !== undefined) process.env.AGY_LEARN_SILENT = prevEnv;
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
