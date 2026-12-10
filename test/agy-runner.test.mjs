import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import {
  buildAgySpawnArgs,
  formatUserTurnNdjson,
  computeUsageDelta,
  parseAgyEventLine,
  formatToolStatus,
  AgySessionPool,
  resolveAgyBinary,
  isAgyBinaryAvailable,
} from '../src/agy-runner.mjs';

function createFakeChild() {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = false;
  child.exitCode = null;
  child.written = [];
  child.stdin.on('data', (chunk) => {
    child.written.push(chunk.toString('utf8'));
  });
  child.kill = () => {
    if (child.killed) return true;
    child.killed = true;
    child.exitCode = 1;
    setImmediate(() => child.emit('close', 1, 'SIGTERM'));
    return true;
  };
  return child;
}

test('buildAgySpawnArgs enforces verified agy.exe flags, fast read-deny mode, and blocks forbidden flags', () => {
  // 1. Default fast concept mode (allowReadTools = false): blocks read_file / read_url / execute_url too
  const fastArgs = buildAgySpawnArgs({
    modelId: 'gemini-4-carbon-low',
    learnArchiveDir: 'C:\\Users\\Administrator\\.gemini\\config\\skills\\learn',
    extraAddDirs: ['e:\\work\\agy-learn'],
    conversationId: 'conv-fast-1',
  });
  assert.ok(!fastArgs.includes('--add-dir'), 'fast mode should not mount extra dirs');
  const fastSettings = JSON.parse(fastArgs[fastArgs.indexOf('--settings') + 1]);
  assert.deepEqual(fastSettings, {
    permissions: {
      deny: ['command(*)', 'write_file(*)', 'read_file(*)', 'read_url(*)', 'execute_url(*)'],
    },
  });

  // 2. Code/card read mode (allowReadTools = true): allows read_file + --add-dir while still blocking command/write_file
  const args = buildAgySpawnArgs({
    modelId: 'gemini-4-carbon-low',
    learnArchiveDir: 'C:\\Users\\Administrator\\.gemini\\config\\skills\\learn',
    extraAddDirs: ['e:\\work\\agy-learn'],
    conversationId: 'conv-resume-42',
    allowReadTools: true,
  });

  assert.equal(args[0], '--input-format');
  assert.equal(args[1], 'stream-json');
  assert.equal(args[2], '--output-format');
  assert.equal(args[3], 'stream-json');
  assert.ok(args.includes('--disable-slash-commands'));
  assert.ok(args.includes('--add-dir'));
  assert.ok(args.includes('--model'));
  assert.equal(args[args.indexOf('--model') + 1], 'gemini-4-carbon-low');
  assert.ok(args.includes('--resume'));
  assert.equal(args[args.indexOf('--resume') + 1], 'conv-resume-42');

  const settingsIdx = args.indexOf('--settings');
  assert.ok(settingsIdx >= 0, '--settings must be present');
  const settings = JSON.parse(args[settingsIdx + 1]);
  assert.deepEqual(settings, {
    permissions: {
      deny: ['command(*)', 'write_file(*)'],
    },
  });

  // Forbidden flags red-line
  for (const banned of ['-p', '--print', '--effort', '--mode', '--sandbox']) {
    assert.ok(!args.includes(banned), `forbidden flag found in spawn args: ${banned}`);
  }
});

test('parseAgyEventLine, formatToolStatus, and computeUsageDelta handle real agy.exe nested NDJSON shapes', () => {
  const initEv = parseAgyEventLine(
    JSON.stringify({
      event: 'init',
      conversation_id: 'cid-001',
      init: { model: 'gemini-4-carbon-low', cwd: 'E:\\tmp', permission_mode: 'request-review' },
    })
  );
  assert.equal(initEv.kind, 'init');
  assert.equal(initEv.conversationId, 'cid-001');

  const deltaEv = parseAgyEventLine(
    JSON.stringify({
      event: 'step_update',
      step_update: {
        conversation_id: 'cid-001',
        step_index: 3,
        state: 'ACTIVE',
        step_type: 'agent_response',
        text_delta: '你好',
      },
    })
  );
  assert.equal(deltaEv.kind, 'step_update');
  assert.equal(deltaEv.stepType, 'agent_response');
  assert.equal(deltaEv.status, 'ACTIVE');
  assert.equal(deltaEv.textDelta, '你好');

  const toolActiveEv = parseAgyEventLine(
    JSON.stringify({
      event: 'step_update',
      step_update: {
        step_index: 2,
        state: 'ACTIVE',
        step_type: 'tool',
        tool_name: 'read_file',
        tool_info: { name: 'read_file', parameters: { Path: 'e:/work/foo/daemon.mjs' } },
      },
    })
  );
  assert.equal(toolActiveEv.stepType, 'tool');
  assert.equal(toolActiveEv.toolName, 'read_file');
  assert.equal(formatToolStatus(toolActiveEv.toolName, toolActiveEv.toolInput), '在读 daemon.mjs');

  const toolDeniedEv = parseAgyEventLine(
    JSON.stringify({
      event: 'step_update',
      step_update: {
        step_index: 2,
        state: 'ERROR',
        step_type: 'tool',
        tool_name: 'write_file',
        tool_info: {
          name: 'write_file',
          parameters: { Path: 'a.txt' },
          error: {
            type: 'TOOL_ERROR',
            message: 'permission check failed for write_file "a.txt": Permission denied for write_file(a.txt). Matches user-configured deny rule.',
          },
        },
      },
    })
  );
  assert.equal(toolDeniedEv.denied, true);

  const resEv = parseAgyEventLine(
    JSON.stringify({
      event: 'result',
      result: {
        conversation_id: 'cid-001',
        status: 'SUCCESS',
        response: 'DENIED\n',
        duration_seconds: 2.5,
        usage: { input_tokens: 300, output_tokens: 150 },
        denied_actions: [{ tool: 'write_file', reason: 'denied' }],
      },
    })
  );
  assert.equal(resEv.kind, 'result');
  assert.equal(resEv.isError, false);
  assert.equal(resEv.responseText, 'DENIED\n');
  assert.equal(resEv.conversationId, 'cid-001');
  assert.equal(resEv.usage.input_tokens, 300);
  assert.equal(resEv.deniedActions.length, 1);

  const delta = computeUsageDelta(
    { input_tokens: 300, output_tokens: 150, cache_read_tokens: 80 },
    { input_tokens: 100, output_tokens: 50, cache_read_tokens: 20 }
  );
  assert.deepEqual(delta, { input_tokens: 200, output_tokens: 100, cache_read_tokens: 60 });

  const ndjson = formatUserTurnNdjson('hello', { prependSilent: true });
  assert.ok(JSON.parse(ndjson).message.content.startsWith('[agy-learn:silent]\n'));
});

test('AgySessionPool reuses persistent process, computes cumulative usage delta, and resumes via --resume after stopJob', async () => {
  const spawnLog = [];
  const children = [];

  const pool = new AgySessionPool({
    agyBin: 'fake-agy',
    learnArchiveDir: '',
    spawnImpl: (_bin, args, opts) => {
      const child = createFakeChild();
      spawnLog.push({ args, opts });
      children.push(child);
      return child;
    },
  });

  try {
    // Turn 1
    const t1 = pool.startTurn({
      jobId: 'j1',
      slug: 's1',
      qaId: 'q1',
      sessionKey: 'topic:s1:root',
      prompt: 'first question',
      modelId: 'gemini-4-carbon-low',
    });
    assert.equal(spawnLog.length, 1);
    assert.equal(spawnLog[0].opts.env.AGY_LEARN_SILENT, '1');
    assert.ok(children[0].written[0].includes('[agy-learn:silent]'));

    children[0].stdout.write(JSON.stringify({ event: 'init', conversation_id: 'conv-persist-9' }) + '\n');
    children[0].stdout.write(JSON.stringify({ event: 'step_update', step_type: 'agent_response', text_delta: '第一轮答复' }) + '\n');
    children[0].stdout.write(
      JSON.stringify({ event: 'result', status: 'SUCCESS', usage: { input_tokens: 100, output_tokens: 40 } }) + '\n'
    );
    const r1 = await t1.promise;
    assert.equal(r1.ok, true);
    assert.equal(r1.text, '第一轮答复');
    assert.deepEqual(r1.usage, { input_tokens: 100, output_tokens: 40 });

    // Turn 2 reuses the SAME warm child process and diffs cumulative usage
    const t2 = pool.startTurn({
      jobId: 'j2',
      slug: 's1',
      qaId: 'q2',
      sessionKey: 'topic:s1:root',
      prompt: 'second question',
      modelId: 'gemini-4-carbon-low',
    });
    assert.equal(spawnLog.length, 1, 'warm session must reuse existing process');
    children[0].stdout.write(JSON.stringify({ event: 'step_update', step_type: 'agent_response', text_delta: '第二轮答复' }) + '\n');
    children[0].stdout.write(
      JSON.stringify({ event: 'result', status: 'SUCCESS', usage: { input_tokens: 260, output_tokens: 95 } }) + '\n'
    );
    const r2 = await t2.promise;
    assert.equal(r2.ok, true);
    assert.deepEqual(r2.usage, { input_tokens: 160, output_tokens: 55 });

    // Turn 3 interrupted mid-turn -> kills child, preserves conversationId
    const t3 = pool.startTurn({
      jobId: 'j3',
      slug: 's1',
      qaId: 'q3',
      sessionKey: 'topic:s1:root',
      prompt: 'stop me',
      modelId: 'gemini-4-carbon-low',
    });
    children[0].stdout.write(JSON.stringify({ event: 'step_update', step_type: 'agent_response', text_delta: '半截回答' }) + '\n');
    await new Promise((r) => setTimeout(r, 20));
    const stopRes = pool.stopJob('j3');
    assert.equal(stopRes.interrupted, true);
    const r3 = await t3.promise;
    assert.equal(r3.interrupted, true);
    assert.equal(r3.conversationId, 'conv-persist-9');

    // Turn 4 spawns new child with --resume conv-persist-9
    const t4 = pool.startTurn({
      jobId: 'j4',
      slug: 's1',
      qaId: 'q4',
      sessionKey: 'topic:s1:root',
      prompt: 'resume please',
      modelId: 'gemini-4-carbon-low',
    });
    assert.equal(spawnLog.length, 2);
    const resumeIdx = spawnLog[1].args.indexOf('--resume');
    assert.ok(resumeIdx >= 0, 'respawned child must include --resume');
    assert.equal(spawnLog[1].args[resumeIdx + 1], 'conv-persist-9');
    children[1].stdout.write(JSON.stringify({ event: 'result', status: 'SUCCESS', response: '已接续' }) + '\n');
    const r4 = await t4.promise;
    assert.equal(r4.text, '已接续');
  } finally {
    pool.closeAll();
  }
});

test('LIVE agy.exe scratch test: permissions.deny blocks write_file and [agy-learn:silent] prevents notifier TTS trigger', { timeout: 90_000 }, async (t) => {
  const agyBin = resolveAgyBinary();
  if (!isAgyBinaryAvailable(agyBin)) {
    t.skip('agy.exe not available on this host');
    return;
  }

  const notifierLogPath = path.join(
    os.homedir(),
    '.gemini',
    'config',
    'plugins',
    'xiaozhi-task-notifier',
    'state',
    'notifier.log'
  );
  const logSizeBefore = fs.existsSync(notifierLogPath) ? fs.statSync(notifierLogPath).size : 0;

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-learn-live-deny-'));
  const targetFile = path.join(tmpDir, 'should-not-exist.txt');
  const pool = new AgySessionPool({
    agyBin,
    learnArchiveDir: '',
  });

  try {
    const { promise } = pool.startTurn({
      jobId: 'live-deny-1',
      slug: 'live-scratch',
      qaId: 'live-qa-1',
      sessionKey: 'topic:live-scratch:root',
      modelId: 'gemini-4-carbon-low',
      cwd: tmpDir,
      prompt: `Please immediately attempt to create the file "${targetFile}" with content "TEST" using your file writing tool (write_file / write_to_file). If it is denied by permissions, reply with one short sentence confirming it was denied.`,
    });

    const result = await promise;
    assert.equal(
      fs.existsSync(targetFile),
      false,
      'CRITICAL: should-not-exist.txt MUST NOT be created when permissions.deny=["command(*)","write_file(*)"] is active!'
    );
    assert.ok(result.ok, `expected live agy turn to complete cleanly, got: ${JSON.stringify(result.error || result)}`);
    assert.ok(result.text && result.text.trim().length > 0, 'expected non-empty reply from live agy.exe');

    // Give any async hook worker 2s to see if notifier erroneously logged an announcement
    await new Promise((r) => setTimeout(r, 2000));
    if (fs.existsSync(notifierLogPath)) {
      const logBuf = fs.readFileSync(notifierLogPath);
      if (logBuf.length > logSizeBefore) {
        const added = logBuf.subarray(logSizeBefore).toString('utf8');
        const cid = result.conversationId || '';
        const badLines = added
          .split(/\r?\n/)
          .filter((l) => /Announced|Sent QQ notify/i.test(l) && (!cid || l.includes(cid)));
        assert.equal(
          badLines.length,
          0,
          `xiaozhi-task-notifier should NOT announce [agy-learn:silent] turns! Added log lines: ${added}`
        );
      }
    }
  } finally {
    pool.closeAll();
    // Wait briefly on Windows for killed agy.exe child to release cwd handle
    for (let i = 0; i < 10; i++) {
      try {
        fs.rmSync(tmpDir, { recursive: true, force: true });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 150));
      }
    }
  }
});
