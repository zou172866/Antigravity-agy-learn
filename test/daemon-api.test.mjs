import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { createDaemon, computeCodeRev } from '../src/daemon.mjs';
import { defaultArchiveDir } from '../src/learn-archive.mjs';
import { TurnJob } from '../src/agy-runner.mjs';

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

function createMockRunner() {
  const jobs = new Map();
  const killedSlugs = [];
  let mode = 'normal'; // 'normal' | 'slow_stop'

  return {
    setMode(next) {
      mode = next;
    },
    killedSlugs,
    isAvailable() {
      return true;
    },
    async listModels() {
      return [
        { id: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon (Medium)' },
        { id: 'gemini-4-carbon-low', label: 'Gemini 4 Carbon (Low)' },
      ];
    },
    isSessionWarm() {
      return false;
    },
    getJob(jobId) {
      return jobs.get(jobId) || null;
    },
    killBySlug(slug) {
      killedSlugs.push(slug);
    },
    async runOneShot() {
      return {
        ok: true,
        text: JSON.stringify({
          title: 'mock 准备好的标题',
          scope: '一句话范围说明',
          brief: '完整知识底稿',
          misconceptions: ['误解1 → 真相1', '误解2 → 真相2'],
          starters: ['追问1', '追问2', '追问3'],
          sources: [],
        }),
      };
    },
    startTurn({ jobId, slug, qaId, sessionKey, onConversationId, onBlocksProgress, onComplete }) {
      const job = new TurnJob({ jobId, slug, qaId, sessionKey });
      jobs.set(jobId, job);

      if (mode === 'slow_stop') {
        let timer = null;
        let partialText = '';
        job.stopFn = () => {
          if (job.done) return false;
          if (timer) clearTimeout(timer);
          const qa = onComplete({
            text: partialText,
            usage: { input_tokens: 12, output_tokens: 8 },
            conversationId: 'conv-stopped-123',
            deniedActions: [],
            interrupted: true,
          });
          job.finish({
            qa,
            usage: { input_tokens: 12, output_tokens: 8 },
            text: partialText,
            interrupted: true,
            conversationId: 'conv-stopped-123',
          });
          return true;
        };

        setTimeout(() => {
          if (job.done) return;
          onConversationId?.('conv-stopped-123');
          job.push('status', { text: '在读 daemon.mjs' });
          const chunk = '{"t":"text","md":"部分已生成内容"}';
          partialText = chunk;
          job.push('delta', { text: chunk });
        }, 25);

        timer = setTimeout(() => {
          if (job.done) return;
          const qa = onComplete({
            text: partialText,
            usage: { input_tokens: 20, output_tokens: 10 },
            conversationId: 'conv-stopped-123',
            deniedActions: [],
            interrupted: false,
          });
          job.finish({ qa, usage: { input_tokens: 20, output_tokens: 10 }, text: partialText });
        }, 5000);
        timer.unref?.();
        return { job, promise: Promise.resolve() };
      }

      const lines = [
        '{"t":"text","md":"核心规律：SSE 和轮询共享同一个游标序列。"}\n',
        '{"t":"view","kind":"draw","title":"流式图","alt":"单向推送","svg":"<svg viewBox=\\"0 0 400 180\\"><rect x=\\"10\\" y=\\"10\\" width=\\"120\\" height=\\"60\\"/></svg>"}\n',
        '{"t":"view","kind":"retell_diff","userTitle":"你讲的","fixedTitle":"正确版","userSvg":"<svg viewBox=\\"0 0 320 160\\"><text x=\\"10\\" y=\\"30\\">用户模型</text></svg>","fixedSvg":"<svg viewBox=\\"0 0 320 160\\"><text x=\\"10\\" y=\\"30\\">修正模型</text></svg>","allCorrect":false,"summary":"对比说明"}\n',
      ];

      let fullText = '';
      setTimeout(() => {
        onConversationId?.('conv-mock-001');
        job.push('status', { text: '在查资料' });
      }, 15);
      setTimeout(() => {
        fullText += lines[0];
        job.push('delta', { text: lines[0] });
        const b = onBlocksProgress?.(fullText);
        if (b) job.push('blocks', { blocks: b });
      }, 35);
      setTimeout(() => {
        fullText += lines[1];
        job.push('delta', { text: lines[1] });
        const b = onBlocksProgress?.(fullText);
        if (b) job.push('blocks', { blocks: b });
      }, 65);
      setTimeout(() => {
        fullText += lines[2];
        job.push('delta', { text: lines[2] });
        const b = onBlocksProgress?.(fullText);
        if (b) job.push('blocks', { blocks: b });
        const usage = { input_tokens: 120, output_tokens: 80, duration_ms: 95 };
        const qa = onComplete({
          text: fullText,
          usage,
          conversationId: 'conv-mock-001',
          deniedActions: [],
          interrupted: false,
        });
        job.finish({ qa, usage, text: fullText, conversationId: 'conv-mock-001' });
      }, 95);

      return { job, promise: Promise.resolve() };
    },
    stopJob(jobId) {
      const job = jobs.get(jobId);
      if (!job) return { ok: false, found: false, interrupted: false };
      if (job.done) return { ok: true, found: true, interrupted: job.interrupted };
      return { ok: true, found: true, interrupted: Boolean(job.stopFn?.()) };
    },
  };
}

function rawHttpRequest({ port, method = 'GET', reqPath = '/', headers = {}, body = '' }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: '127.0.0.1', port, method, path: reqPath, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

test('daemon API full lifecycle: all 15 routes, SSE, POST-poll cursor handoff, stop, mutate, soft-delete, security & static serving', async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-learn-daemon-test-'));
  const tmpData = path.join(tmpRoot, 'data');
  const tmpArchive = path.join(tmpRoot, 'archive');
  copyDirRecursive(defaultArchiveDir(), tmpArchive);

  const openedUrls = [];
  const mockRunner = createMockRunner();
  const daemon = createDaemon({
    port: 0,
    dataDir: tmpData,
    archiveDir: tmpArchive,
    runner: mockRunner,
    openBrowserImpl: (url) => openedUrls.push(url),
    enablePrepareTopic: true,
  });

  const info = await daemon.start();
  const base = info.baseUrl;
  const csrfHeaders = {
    'Content-Type': 'application/json',
    'X-Agy-Learn-Token': info.csrfToken,
    Origin: base,
  };
  const proxyHeaders = {
    'Content-Type': 'application/json',
    'X-Agy-Learn-Proxy': '1',
    Origin: base,
  };

  try {
    // --- Static assets & CSRF token injection ---
    const idxRes = await fetch(`${base}/`);
    assert.equal(idxRes.status, 200);
    const idxHtml = await idxRes.text();
    assert.ok(idxHtml.includes(`window.__AGY_LEARN_TOKEN__=${JSON.stringify(info.csrfToken)}`));
    assert.ok(idxHtml.includes(`name="agy-learn-token" content="${info.csrfToken}"`));

    const preloadRes = await fetch(`${base}/preload.js`);
    assert.equal(preloadRes.status, 200);
    assert.ok((await preloadRes.text()).includes(info.csrfToken));

    for (const asset of ['/_vendor/marked.min.js', '/_vendor/purify.min.js', '/styles.css', '/app.js', '/svg-engine.js', '/retell.js', '/archive-view.js']) {
      const r = await fetch(`${base}${asset}`);
      assert.equal(r.status, 200, `expected 200 for ${asset}`);
    }
    const traversal = await rawHttpRequest({ port: info.port, reqPath: '/_vendor/..%2f..%2fpackage.json', headers: { Host: `127.0.0.1:${info.port}` } });
    assert.equal(traversal.status, 404);

    // --- Security rejections (CSRF, Origin, Host, Sec-Fetch-Site) ---
    const noCsrf = await fetch(`${base}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme: 'dark' }),
    });
    assert.equal(noCsrf.status, 403);
    assert.equal((await noCsrf.json()).error, 'forbidden_csrf');

    const badOrigin = await fetch(`${base}/api/settings`, {
      method: 'POST',
      headers: { ...csrfHeaders, Origin: 'https://evil.example' },
      body: JSON.stringify({ theme: 'dark' }),
    });
    assert.equal(badOrigin.status, 403);
    assert.equal((await badOrigin.json()).error, 'forbidden_origin');

    const badFetchSite = await fetch(`${base}/api/health`, {
      headers: { 'Sec-Fetch-Site': 'cross-site' },
    });
    assert.equal(badFetchSite.status, 403);
    assert.equal((await badFetchSite.json()).error, 'forbidden_fetch_site');

    const badHost = await rawHttpRequest({
      port: info.port,
      reqPath: '/api/health',
      headers: { Host: `evil.example:${info.port}` },
    });
    assert.equal(badHost.status, 403);
    assert.equal(JSON.parse(badHost.text).error, 'forbidden_host');

    // --- 1. /api/health (GET & repeated POST via proxy header) ---
    const healthGet = await (await fetch(`${base}/api/health`)).json();
    assert.equal(healthGet.ok, true);
    assert.equal(healthGet.app, 'agy-learn');
    assert.equal(healthGet.port, info.port);
    assert.equal(healthGet.archiveFound, true);
    assert.equal(healthGet.models.length, 2);

    for (let i = 0; i < 3; i++) {
      const healthPost = await fetch(`${base}/api/health`, { method: 'POST', headers: proxyHeaders, body: '{}' });
      assert.equal(healthPost.status, 200);
      assert.equal((await healthPost.json()).app, 'agy-learn');
    }

    // --- 2. /api/settings ---
    const setRes = await (
      await fetch(`${base}/api/settings`, {
        method: 'POST',
        headers: csrfHeaders,
        body: JSON.stringify({ model: 'gemini-4-carbon-low', readAnywhere: true, theme: 'dark' }),
      })
    ).json();
    assert.equal(setRes.ok, true);
    assert.deepEqual(setRes.settings, { model: 'gemini-4-carbon-low', readAnywhere: true, theme: 'dark' });

    // --- 3. /api/home (GET & POST) ---
    const homePost = await (await fetch(`${base}/api/home`, { method: 'POST', headers: proxyHeaders, body: '{}' })).json();
    assert.equal(homePost.ok, true);
    assert.equal(homePost.settings.model, 'gemini-4-carbon-low');
    assert.equal(homePost.archiveSummary.totalCardsCount, 48);

    // --- 4. /api/archive (GET & POST) ---
    const archData = await (await fetch(`${base}/api/archive`, { method: 'POST', headers: proxyHeaders, body: '{}' })).json();
    assert.equal(archData.ok, true);
    assert.equal(archData.totalCardsCount, 48);
    assert.equal(archData.skills.length, 6);

    // --- 5. /api/archive/card-complete ---
    const ccRes = await (
      await fetch(`${base}/api/archive/card-complete`, {
        method: 'POST',
        headers: csrfHeaders,
        body: JSON.stringify({
          batchFile: '2026-11-28-plugins-changelog.md',
          cardId: 'N4',
          note: '集成测试过关',
        }),
      })
    ).json();
    assert.equal(ccRes.ok, true);
    assert.equal(ccRes.batchProgress.text, '1 / 13');
    assert.ok(fs.existsSync(path.join(tmpData, '_backup')));

    // --- 6. /api/archive/skill-update ---
    const skRes = await (
      await fetch(`${base}/api/archive/skill-update`, {
        method: 'POST',
        headers: csrfHeaders,
        body: JSON.stringify({
          skillName: 'JSON 配置文件',
          level: 3,
          note: 'API 更新测试',
          addToReview: { title: 'API 复习项', cue: '检查字段' },
        }),
      })
    ).json();
    assert.equal(skRes.ok, true);
    assert.equal(skRes.skills.find((s) => s.name === 'JSON 配置文件')?.level, 3);

    // --- 7. /api/topic/new & background prepareTopic ---
    const topicNew = await (
      await fetch(`${base}/api/topic/new`, {
        method: 'POST',
        headers: csrfHeaders,
        body: JSON.stringify({
          q: '带我学卡片 N1',
          mode: 'card',
          cardRef: { batchFile: '2026-11-28-plugins-changelog.md', cardId: 'N1' },
        }),
      })
    ).json();
    assert.equal(topicNew.ok, true);
    const slug = topicNew.topic.slug;
    assert.ok(slug);
    assert.equal(topicNew.topic.cardRef.plugin, 'agy-dart');

    // Wait briefly for mock runOneShot background preparation
    await new Promise((r) => setTimeout(r, 40));

    // --- 8. /api/topic/get ---
    const topicGet = await (
      await fetch(`${base}/api/topic/get`, {
        method: 'POST',
        headers: csrfHeaders,
        body: JSON.stringify({ slug }),
      })
    ).json();
    assert.equal(topicGet.ok, true);
    assert.equal(topicGet.topic.brief, '完整知识底稿');
    assert.equal(topicGet.topic.misconceptions.length, 2);
    assert.ok(topicGet.rev);

    // --- 9 & 10 & 11. /api/turn/start + native SSE /api/turn/stream + POST /api/turn/poll handoff ---
    const turnStart = await (
      await fetch(`${base}/api/turn/start`, {
        method: 'POST',
        headers: csrfHeaders,
        body: JSON.stringify({ slug, q: '什么是游标？', mode: 'learn' }),
      })
    ).json();
    assert.equal(turnStart.ok, true);
    const { jobId, qaId } = turnStart;

    // Receive first 2 SSE events, disconnect mid-stream, and finish via POST /api/turn/poll!
    const sseReceived = [];
    await new Promise((resolve, reject) => {
      const req = http.get(`${base}/api/turn/stream?jobId=${encodeURIComponent(jobId)}&cursor=0`, (res) => {
        assert.equal(res.statusCode, 200);
        assert.match(String(res.headers['content-type']), /text\/event-stream/);
        let buf = '';
        res.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          const frames = buf.split('\n\n');
          buf = frames.pop() || '';
          for (const frame of frames) {
            const dataLine = frame.split('\n').find((l) => l.startsWith('data: '));
            if (dataLine) {
              sseReceived.push(JSON.parse(dataLine.slice(6)));
              if (sseReceived.length >= 2) {
                req.destroy();
                resolve();
                return;
              }
            }
          }
        });
        res.on('end', resolve);
      });
      req.on('error', (err) => {
        if (sseReceived.length >= 2) resolve();
        else reject(err);
      });
    });

    assert.ok(sseReceived.length >= 2, 'should have received >= 2 SSE events before disconnect');
    let cursor = sseReceived[sseReceived.length - 1].seq + 1;
    const pollReceived = [];
    let pollDone = false;
    let finalQa = null;
    for (let tries = 0; tries < 40 && !pollDone; tries++) {
      const pollRes = await (
        await fetch(`${base}/api/turn/poll`, {
          method: 'POST',
          headers: csrfHeaders,
          body: JSON.stringify({ jobId, cursor }),
        })
      ).json();
      assert.equal(pollRes.ok, true);
      for (const ev of pollRes.events) pollReceived.push(ev);
      cursor = pollRes.nextCursor;
      pollDone = pollRes.done;
      if (pollRes.qa) finalQa = pollRes.qa;
      if (!pollDone) await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(pollDone, true);
    assert.ok(finalQa && finalQa.id === qaId);

    // Combine SSE + Poll events and verify strictly contiguous 0..N-1 seq (zero drops, zero dups!)
    const combined = [...sseReceived, ...pollReceived];
    const seqs = combined.map((e) => e.seq);
    assert.deepEqual(
      seqs,
      Array.from({ length: seqs.length }, (_, i) => i),
      `expected contiguous 0-based seqs without drops/dups, got ${JSON.stringify(seqs)}`
    );
    assert.equal(combined[combined.length - 1].type, 'done');

    // --- 12. /api/turn/stop mid-turn ---
    mockRunner.setMode('slow_stop');
    const slowStart = await (
      await fetch(`${base}/api/turn/start`, {
        method: 'POST',
        headers: csrfHeaders,
        body: JSON.stringify({ slug, q: '长回答中途停止测试', thread: 'note-1', anchor: { qa: qaId, start: 0, end: 4, text: '核心规律' } }),
      })
    ).json();
    await new Promise((r) => setTimeout(r, 50));
    const stopRes = await (
      await fetch(`${base}/api/turn/stop`, {
        method: 'POST',
        headers: csrfHeaders,
        body: JSON.stringify({ jobId: slowStart.jobId }),
      })
    ).json();
    assert.equal(stopRes.ok, true);
    assert.equal(stopRes.interrupted, true);

    const stoppedPoll = await (
      await fetch(`${base}/api/turn/poll`, {
        method: 'POST',
        headers: csrfHeaders,
        body: JSON.stringify({ jobId: slowStart.jobId, cursor: 0 }),
      })
    ).json();
    assert.equal(stoppedPoll.done, true);
    assert.equal(stoppedPoll.interrupted, true);
    assert.equal(stoppedPoll.qa.interrupted, true);

    const afterStopTopic = await (
      await fetch(`${base}/api/topic/get`, {
        method: 'POST',
        headers: csrfHeaders,
        body: JSON.stringify({ slug }),
      })
    ).json();
    assert.equal(afterStopTopic.topic.conversationIds['note-1'], 'conv-stopped-123');

    // --- 13. /api/qa/mutate (mark, color, keepModel [draw + retell_diff user/fixed], deleteThread) ---
    const markRes = await (
      await fetch(`${base}/api/qa/mutate`, {
        method: 'POST',
        headers: csrfHeaders,
        body: JSON.stringify({
          slug,
          action: 'mark',
          qaId,
          payload: { marks: [{ id: 'm1', start: 0, end: 4, text: '核心规律' }] },
        }),
      })
    ).json();
    assert.equal(markRes.ok, true);
    assert.equal(markRes.qa.marks.length, 1);

    const colorRes = await (
      await fetch(`${base}/api/qa/mutate`, {
        method: 'POST',
        headers: csrfHeaders,
        body: JSON.stringify({ slug, action: 'color', qaId: slowStart.qaId, payload: { color: 'teal' } }),
      })
    ).json();
    assert.equal(colorRes.ok, true);
    assert.equal(colorRes.qa.color, 'teal');

    // keepModel on draw (block 1), retell_diff fixed (block 2), retell_diff user (block 2)
    await fetch(`${base}/api/qa/mutate`, {
      method: 'POST',
      headers: csrfHeaders,
      body: JSON.stringify({ slug, action: 'keepModel', qaId, payload: { blockIndex: 1 } }),
    });
    await fetch(`${base}/api/qa/mutate`, {
      method: 'POST',
      headers: csrfHeaders,
      body: JSON.stringify({ slug, action: 'keepModel', qaId, payload: { blockIndex: 2, side: 'fixed' } }),
    });
    await fetch(`${base}/api/qa/mutate`, {
      method: 'POST',
      headers: csrfHeaders,
      body: JSON.stringify({ slug, action: 'keepModel', qaId, payload: { blockIndex: 2, side: 'user' } }),
    });

    const homeWithModels = await (await fetch(`${base}/api/home`)).json();
    assert.equal(homeWithModels.mindModels.length, 3, 'expected draw + fixed + user mind models');
    assert.ok(homeWithModels.mindModels.some((m) => m.side === 'user'));
    assert.ok(homeWithModels.mindModels.some((m) => m.side === 'fixed'));

    // deleteThread soft-deletes note-1 to _deleted/
    const delThreadRes = await (
      await fetch(`${base}/api/qa/mutate`, {
        method: 'POST',
        headers: csrfHeaders,
        body: JSON.stringify({ slug, action: 'deleteThread', qaId: slowStart.qaId, payload: { thread: 'note-1' } }),
      })
    ).json();
    assert.equal(delThreadRes.ok, true);
    assert.ok(delThreadRes.movedTo.startsWith('_deleted/'));
    assert.ok(fs.existsSync(path.join(tmpData, delThreadRes.movedTo, `${slowStart.qaId}.json`)));

    // --- 14. /api/open-browser ---
    const ob1 = await (
      await fetch(`${base}/api/open-browser`, {
        method: 'POST',
        headers: csrfHeaders,
        body: JSON.stringify({ path: `/#topic=${slug}` }),
      })
    ).json();
    assert.equal(ob1.ok, true);
    assert.equal(ob1.url, `${base}/#topic=${slug}`);
    assert.equal(openedUrls[0], `${base}/#topic=${slug}`);

    const obEvil = await (
      await fetch(`${base}/api/open-browser`, {
        method: 'POST',
        headers: csrfHeaders,
        body: JSON.stringify({ path: 'https://evil.example/steal' }),
      })
    ).json();
    assert.equal(obEvil.url, `${base}/`);

    // --- 15. /api/topic/delete (soft delete to _deleted/) ---
    const delTopic = await (
      await fetch(`${base}/api/topic/delete`, {
        method: 'POST',
        headers: csrfHeaders,
        body: JSON.stringify({ slug }),
      })
    ).json();
    assert.equal(delTopic.ok, true);
    assert.ok(delTopic.movedTo.startsWith('_deleted/'));
    assert.ok(fs.existsSync(path.join(tmpData, delTopic.movedTo, 'topic.json')));
    assert.ok(mockRunner.killedSlugs.includes(slug));

    const gone = await fetch(`${base}/api/topic/get`, {
      method: 'POST',
      headers: csrfHeaders,
      body: JSON.stringify({ slug }),
    });
    assert.equal(gone.status, 404);
  } finally {
    await daemon.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('computeCodeRev hashes src and web by mtime + size deterministically and detects size changes even with identical or older mtime', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-learn-coderev-test-'));

  try {
    // Missing src/ and web/ directories gracefully yield '0'
    assert.equal(computeCodeRev(tmpRoot), '0');

    const srcDir = path.join(tmpRoot, 'src');
    const nestedDir = path.join(srcDir, 'nested');
    const webDir = path.join(tmpRoot, 'web');
    const hiddenDir = path.join(srcDir, '.cache');
    fs.mkdirSync(nestedDir, { recursive: true });
    fs.mkdirSync(webDir, { recursive: true });
    fs.mkdirSync(hiddenDir, { recursive: true });

    const targetFile = path.join(srcDir, 'daemon.mjs');
    const nestedFile = path.join(nestedDir, 'helper.mjs');
    const webFile = path.join(webDir, 'app.js');
    const hiddenFile = path.join(srcDir, '.hidden.mjs');
    const hiddenNestedFile = path.join(hiddenDir, 'ignored.mjs');

    fs.writeFileSync(targetFile, 'export const v = 1;\n', 'utf8');
    fs.writeFileSync(nestedFile, 'export const h = 1;\n', 'utf8');
    fs.writeFileSync(webFile, 'console.log("hi");\n', 'utf8');
    fs.writeFileSync(hiddenFile, 'secret-1', 'utf8');
    fs.writeFileSync(hiddenNestedFile, 'cached-1', 'utf8');

    const rev1 = computeCodeRev(tmpRoot);
    assert.match(rev1, /^[0-9a-f]{16}$/, 'expected 16-char sha256 hex digest');
    // Deterministic across repeated calls with no changes
    assert.equal(computeCodeRev(tmpRoot), rev1);
    assert.equal(computeCodeRev(tmpRoot), rev1);

    // Hidden files and hidden directories are ignored
    fs.writeFileSync(hiddenFile, 'secret-updated-longer-payload', 'utf8');
    fs.writeFileSync(hiddenNestedFile, 'cached-updated-longer-payload', 'utf8');
    assert.equal(computeCodeRev(tmpRoot), rev1);

    // Change file size while resetting mtimeMs to the exact same timestamp
    const origStat = fs.statSync(targetFile);
    const origAtime = new Date(origStat.atimeMs);
    const origMtime = new Date(origStat.mtimeMs);
    fs.writeFileSync(targetFile, 'export const v = 1; // extra bytes changing file size\n', 'utf8');
    fs.utimesSync(targetFile, origAtime, origMtime);

    const sameMtimeStat = fs.statSync(targetFile);
    assert.equal(Math.floor(sameMtimeStat.mtimeMs), Math.floor(origStat.mtimeMs));
    assert.notEqual(sameMtimeStat.size, origStat.size);

    const revSameMtime = computeCodeRev(tmpRoot);
    assert.match(revSameMtime, /^[0-9a-f]{16}$/);
    assert.notEqual(revSameMtime, rev1, 'computeCodeRev must change when size changes with identical mtime');
    assert.equal(computeCodeRev(tmpRoot), revSameMtime);

    // Change file size while resetting mtimeMs to an older timestamp
    const olderMtime = new Date(Math.floor(origStat.mtimeMs) - 60_000);
    fs.writeFileSync(targetFile, 'export const v = 2; // even longer payload to change size again\n', 'utf8');
    fs.utimesSync(targetFile, olderMtime, olderMtime);

    const olderStat = fs.statSync(targetFile);
    assert.ok(olderStat.mtimeMs < origStat.mtimeMs);
    const revOlderMtime = computeCodeRev(tmpRoot);
    assert.notEqual(revOlderMtime, rev1, 'computeCodeRev must change when size changes with older mtime');
    assert.notEqual(revOlderMtime, revSameMtime);

    // Nested file and web file changes are also reflected
    const nestedOrig = fs.statSync(nestedFile);
    fs.writeFileSync(nestedFile, 'export const h = 123456789;\n', 'utf8');
    fs.utimesSync(nestedFile, new Date(nestedOrig.atimeMs), new Date(nestedOrig.mtimeMs));
    const revNested = computeCodeRev(tmpRoot);
    assert.notEqual(revNested, revOlderMtime);

    const webOrig = fs.statSync(webFile);
    fs.writeFileSync(webFile, 'console.log("updated web bundle");\n', 'utf8');
    fs.utimesSync(webFile, new Date(webOrig.atimeMs), new Date(webOrig.mtimeMs));
    const revWeb = computeCodeRev(tmpRoot);
    assert.notEqual(revWeb, revNested);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
