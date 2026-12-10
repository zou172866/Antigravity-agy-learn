#!/usr/bin/env node
import crypto from 'node:crypto';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  generateCsrfToken,
  validateRequestSecurity,
  readJsonBody,
  sendJson,
  sendText,
  resolveSafeStaticPath,
  sanitizeLocalRoutePath,
  SECURITY_HEADERS,
} from './http-security.mjs';
import {
  defaultArchiveDir,
  loadLearnArchive,
  summarizeArchive,
  markCardComplete,
  updateSkillLevel,
} from './learn-archive.mjs';
import {
  defaultDataDir,
  TopicStore,
  generateId,
  parseBlocksFromText,
  parseJsonObjectFromText,
} from './topic-store.mjs';
import {
  DEFAULT_MODEL,
  FALLBACK_MODELS,
  AgySessionPool,
} from './agy-runner.mjs';
import {
  buildTurnPrompt,
  buildTopicPrepPrompt,
} from './prompt-builder.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(HERE, '..');
const SELF_FILE = fileURLToPath(import.meta.url);

export const APP_ID = 'agy-learn';
export const DEFAULT_PORT = 4719;
export const DEFAULT_HOST = '127.0.0.1';

const MIME_TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
});

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function computeCodeRev(rootDir = PROJECT_ROOT) {
  const targets = ['src', 'web'];
  const entries = [];

  const walk = (absDir, relPrefix) => {
    let names = [];
    try {
      names = fs.readdirSync(absDir);
    } catch {
      return;
    }
    for (const name of names) {
      if (name.startsWith('.')) continue;
      const fullPath = path.join(absDir, name);
      const relPosix = `${relPrefix}/${name}`;
      let lst;
      try {
        lst = fs.lstatSync(fullPath);
      } catch {
        continue;
      }
      if (lst.isSymbolicLink()) {
        let st;
        try {
          st = fs.statSync(fullPath);
        } catch {
          continue;
        }
        if (st.isFile()) {
          entries.push({
            relPosix,
            sig: `${relPosix}:${Math.floor(st.mtimeMs)}:${st.size}`,
          });
        }
        continue;
      }
      if (lst.isDirectory()) {
        walk(fullPath, relPosix);
      } else if (lst.isFile()) {
        entries.push({
          relPosix,
          sig: `${relPosix}:${Math.floor(lst.mtimeMs)}:${lst.size}`,
        });
      }
    }
  };

  for (const dirName of targets) {
    walk(path.join(rootDir, dirName), dirName);
  }

  if (entries.length === 0) return '0';
  entries.sort((a, b) => (a.relPosix < b.relPosix ? -1 : a.relPosix > b.relPosix ? 1 : 0));
  const parts = entries.map((e) => e.sig);
  return crypto.createHash('sha256').update(parts.join('\n')).digest('hex').slice(0, 16);
}

export function launchSystemBrowser(url) {
  const safeUrl = String(url ?? '');
  if (!/^http:\/\/(127\.0\.0\.1|localhost):\d+\//.test(safeUrl)) {
    throw new Error('Refusing to open non-loopback URL');
  }
  if (process.platform === 'win32') {
    const child = spawn('explorer.exe', [safeUrl], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      shell: false,
    });
    child.unref();
    return;
  }
  const opener = process.platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(opener, [safeUrl], {
    detached: true,
    stdio: 'ignore',
    shell: false,
  });
  child.unref();
}

function injectCsrfIntoHtml(html, csrfToken) {
  const safeToken = String(csrfToken || '');
  const snippet = `<meta name="agy-learn-token" content="${safeToken}"><script>window.__AGY_LEARN_TOKEN__=${JSON.stringify(safeToken)};</script>`;
  if (/<head(\s[^>]*)?>/i.test(html)) {
    return html.replace(/<head(\s[^>]*)?>/i, (m) => `${m}\n  ${snippet}`);
  }
  return `${snippet}\n${html}`;
}

function collectTopicExtraDirs(topic, settings) {
  const dirs = new Set();
  const addPath = (p) => {
    const raw = String(p ?? '').trim();
    if (!raw || !path.isAbsolute(raw)) return;
    try {
      const st = fs.statSync(raw);
      dirs.add(st.isDirectory() ? raw : path.dirname(raw));
    } catch {
      // ignore missing paths
    }
  };

  if (topic?.projectPath) addPath(topic.projectPath);
  if (topic?.cardRef?.repoPath) addPath(topic.cardRef.repoPath);
  if (Array.isArray(topic?.sources)) {
    for (const s of topic.sources) addPath(s?.path);
  }
  if (Array.isArray(topic?.cardRef?.anchors?.files)) {
    for (const f of topic.cardRef.anchors.files) addPath(f?.path);
  }
  if (settings?.readAnywhere && topic?.projectPath) {
    addPath(path.dirname(topic.projectPath));
  }
  return [...dirs].slice(0, 8);
}

function enrichCardRef(cardRef, archive) {
  if (!cardRef || typeof cardRef !== 'object') return null;
  const batchFile = String(cardRef.batchFile || '').trim();
  const cardId = String(cardRef.cardId || cardRef.id || '').trim();
  if (!cardId || !archive?.changeBatches) return cardRef;

  for (const batch of archive.changeBatches) {
    if (batchFile && batch.fileName !== batchFile) continue;
    const found = batch.cards.find((c) => c.id === cardId);
    if (found) {
      return {
        ...found,
        ...cardRef,
        id: found.id,
        cardId: found.id,
        batchFile: batch.fileName,
      };
    }
  }
  return cardRef;
}

export function createDaemon({
  port = Number(process.env.AGY_LEARN_PORT) || DEFAULT_PORT,
  host = DEFAULT_HOST,
  dataDir = defaultDataDir(),
  archiveDir = defaultArchiveDir(),
  webDir = path.join(PROJECT_ROOT, 'web'),
  vendorDir = path.join(PROJECT_ROOT, 'vendor'),
  runner = null,
  csrfToken = generateCsrfToken(),
  openBrowserImpl = launchSystemBrowser,
  enablePrepareTopic = process.env.AGY_LEARN_PREPARE_TOPIC === '1',
} = {}) {
  const store = new TopicStore(dataDir);
  const ownsRunner = !runner;
  const activeRunner =
    runner ||
    new AgySessionPool({
      learnArchiveDir: archiveDir,
    });

  const codeRev = computeCodeRev(PROJECT_ROOT);
  const openSseStreams = new Set();
  let boundPort = Number(port) || 0;
  let server = null;

  function getPort() {
    if (server && server.listening) {
      const addr = server.address();
      if (addr && typeof addr === 'object' && addr.port) {
        boundPort = addr.port;
      }
    }
    return boundPort;
  }

  async function prepareTopicInBackground(topic, q) {
    if (!enablePrepareTopic || typeof activeRunner.runOneShot !== 'function') {
      store.patchTopic(topic.slug, { preparing: false });
      return;
    }
    try {
      const archive = loadLearnArchive(archiveDir);
      const settings = store.getSettings();
      const prompt = buildTopicPrepPrompt({
        q,
        mode: topic.mode,
        cardRef: topic.cardRef,
        projectPath: topic.projectPath,
        archive,
      });
      const extraAddDirs = collectTopicExtraDirs(topic, settings);
      const cwd = topic.projectPath && fs.existsSync(topic.projectPath) ? topic.projectPath : store.topicDir(topic.slug);
      const res = await activeRunner.runOneShot({
        prompt,
        modelId: settings.model || DEFAULT_MODEL,
        cwd,
        extraAddDirs,
      });

      const latest = store.getTopic(topic.slug);
      if (!latest) return; // Deleted while preparing

      const parsed = res?.ok ? parseJsonObjectFromText(res.text) : null;
      const patch = { preparing: false };
      if (parsed) {
        const cleanStr = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : '');
        const newTitle = cleanStr(parsed.title, 60);
        if (newTitle) {
          patch.title =
            latest.mode === 'card' && latest.cardRef?.id && !newTitle.includes(latest.cardRef.id)
              ? `${latest.cardRef.id} · ${newTitle}`
              : newTitle;
        }
        const newScope = cleanStr(parsed.scope, 360);
        if (newScope) patch.scope = newScope;
        const newBrief = cleanStr(parsed.brief, 12000);
        if (newBrief) patch.brief = newBrief;
        if (Array.isArray(parsed.misconceptions)) {
          patch.misconceptions = parsed.misconceptions
            .map((m) => (typeof m === 'string' ? m.trim().slice(0, 300) : ''))
            .filter(Boolean)
            .slice(0, 6);
        }
        if (Array.isArray(parsed.starters)) {
          patch.starters = parsed.starters
            .map((s) => cleanStr(s, 200))
            .filter(Boolean)
            .slice(0, 4);
        }
        if (Array.isArray(parsed.sources)) {
          const existingSources = Array.isArray(latest.sources) ? [...latest.sources] : [];
          for (const item of parsed.sources) {
            const urlVal = cleanStr(item?.url, 500);
            const pathVal = cleanStr(item?.path, 500);
            const noteVal = cleanStr(item?.note, 300);
            if (!urlVal && !pathVal) continue;
            if (pathVal && existingSources.some((e) => e.path === pathVal)) continue;
            if (urlVal && existingSources.some((e) => e.url === urlVal)) continue;
            existingSources.push({
              ...(urlVal ? { url: urlVal } : {}),
              ...(pathVal ? { path: pathVal } : {}),
              note: noteVal,
            });
          }
          patch.sources = existingSources.slice(0, 12);
        }
      }
      store.patchTopic(topic.slug, patch);
    } catch {
      store.patchTopic(topic.slug, { preparing: false });
    }
  }

  function handleSseStream(req, res, url) {
    const jobId = String(url.searchParams.get('jobId') || '').trim();
    const cursor = Number(url.searchParams.get('cursor') || 0);
    const job = typeof activeRunner.getJob === 'function' ? activeRunner.getJob(jobId) : null;
    if (!job) {
      return sendJson(res, 404, { ok: false, error: 'job_not_found' });
    }

    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': 'text/event-stream; charset=utf-8',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(': connected\n\n');
    openSseStreams.add(res);

    let closed = false;
    let unsubscribe = () => {};
    let heartbeat = null;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      unsubscribe();
      openSseStreams.delete(res);
    };

    heartbeat = setInterval(() => {
      if (closed || res.writableEnded || res.destroyed) {
        cleanup();
        return;
      }
      res.write(': ping\n\n');
    }, 15000);
    if (typeof heartbeat.unref === 'function') heartbeat.unref();

    req.on('close', cleanup);
    res.on('close', cleanup);

    unsubscribe = job.subscribe(cursor, (ev) => {
      if (closed || res.writableEnded || res.destroyed) return;
      res.write(`id: ${ev.seq}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`);
      if (ev.type === 'done' || ev.type === 'error') {
        cleanup();
        res.end();
      }
    });

    if (job.done && !closed) {
      cleanup();
      if (!res.writableEnded && !res.destroyed) res.end();
    }
  }

  function serveStatic(req, res, pathname) {
    if (pathname === '/preload.js') {
      const stub = `window.__AGY_LEARN_TOKEN__ = ${JSON.stringify(csrfToken)};\n`;
      return sendText(res, 200, 'text/javascript; charset=utf-8', stub);
    }

    if (pathname === '/favicon.ico') {
      const icoPath = path.join(webDir, 'favicon.ico');
      if (!fs.existsSync(icoPath)) {
        res.writeHead(204, { ...SECURITY_HEADERS });
        return res.end();
      }
    }

    if (pathname.startsWith('/_vendor/')) {
      const rel = pathname.slice('/_vendor/'.length);
      const target = resolveSafeStaticPath(vendorDir, rel);
      const ext = target ? path.extname(target).toLowerCase() : '';
      const mime = MIME_TYPES[ext];
      if (!target || !mime || !fs.existsSync(target) || !fs.statSync(target).isFile()) {
        return sendJson(res, 404, { ok: false, error: 'not_found' });
      }
      const data = fs.readFileSync(target);
      return sendText(res, 200, mime, data, { 'Cache-Control': 'public, max-age=86400' });
    }

    const rel = pathname === '/' ? 'index.html' : pathname.slice(1);
    const target = resolveSafeStaticPath(webDir, rel);
    if (target && fs.existsSync(target) && fs.statSync(target).isFile()) {
      const ext = path.extname(target).toLowerCase();
      const mime = MIME_TYPES[ext] || 'application/octet-stream';
      if (ext === '.html') {
        const html = injectCsrfIntoHtml(fs.readFileSync(target, 'utf8'), csrfToken);
        return sendText(res, 200, mime, html);
      }
      return sendText(res, 200, mime, fs.readFileSync(target));
    }

    // SPA fallback for client routes without extension
    if (!path.extname(pathname)) {
      const indexFile = path.join(webDir, 'index.html');
      if (fs.existsSync(indexFile)) {
        const html = injectCsrfIntoHtml(fs.readFileSync(indexFile, 'utf8'), csrfToken);
        return sendText(res, 200, 'text/html; charset=utf-8', html);
      }
    }

    return sendJson(res, 404, { ok: false, error: 'not_found' });
  }

  async function handleRequest(req, res) {
    const currentPort = getPort();
    const sec = validateRequestSecurity(req, { port: currentPort, csrfToken });
    if (!sec.ok) {
      return sendJson(res, sec.status, { ok: false, error: sec.error, message: sec.message });
    }

    const method = String(req.method || 'GET').toUpperCase();
    const url = new URL(req.url || '/', `http://${host}:${currentPort}`);
    const pathname = url.pathname;

    if (!pathname.startsWith('/api/')) {
      if (method !== 'GET' && method !== 'HEAD') {
        return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      }
      return serveStatic(req, res, pathname);
    }

    // SSE endpoint (GET only)
    if (pathname === '/api/turn/stream') {
      if (method !== 'GET') return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
      return handleSseStream(req, res, url);
    }

    // Read-only routes supporting BOTH GET and POST (for Sidecar POST-only mode)
    if (pathname === '/api/health' && (method === 'GET' || method === 'POST')) {
      const archive = loadLearnArchive(archiveDir);
      const models =
        typeof activeRunner.listModels === 'function'
          ? await activeRunner.listModels()
          : [...FALLBACK_MODELS];
      const agyAvailable =
        typeof activeRunner.isAvailable === 'function' ? Boolean(activeRunner.isAvailable()) : true;
      return sendJson(res, 200, {
        ok: true,
        app: APP_ID,
        pid: process.pid,
        port: currentPort,
        codeRev,
        agyAvailable,
        models,
        defaultModel: DEFAULT_MODEL,
        archiveFound: archive.archiveFound,
      });
    }

    if (pathname === '/api/home' && (method === 'GET' || method === 'POST')) {
      const archive = loadLearnArchive(archiveDir);
      return sendJson(res, 200, {
        ok: true,
        topics: store.listTopics(),
        mindModels: store.listMindModels(),
        settings: store.getSettings(),
        archiveSummary: summarizeArchive(archive),
      });
    }

    if (pathname === '/api/archive' && (method === 'GET' || method === 'POST')) {
      const archive = loadLearnArchive(archiveDir);
      return sendJson(res, 200, {
        ok: true,
        ...archive,
      });
    }

    // All remaining API routes are strictly POST
    if (method !== 'POST') {
      return sendJson(res, 405, { ok: false, error: 'method_not_allowed' });
    }

    const bodyResult = await readJsonBody(req);
    if (!bodyResult.ok) {
      return sendJson(res, bodyResult.status, {
        ok: false,
        error: bodyResult.error,
        message: bodyResult.message,
      });
    }
    const body = bodyResult.body;

    if (pathname === '/api/settings') {
      const settings = store.updateSettings(body);
      return sendJson(res, 200, { ok: true, settings });
    }

    if (pathname === '/api/archive/card-complete') {
      try {
        const result = markCardComplete({
          archiveDir,
          backupDir: store.backupDir,
          batchFile: body.batchFile,
          cardId: body.cardId,
          note: body.note,
          newTerms: body.newTerms,
        });
        return sendJson(res, 200, result);
      } catch (err) {
        const status = err.code === 'BATCH_NOT_FOUND' || err.code === 'CARD_NOT_FOUND' ? 404 : 400;
        return sendJson(res, status, { ok: false, error: err.code || 'card_complete_failed', message: err.message });
      }
    }

    if (pathname === '/api/archive/skill-update') {
      try {
        const result = updateSkillLevel({
          archiveDir,
          backupDir: store.backupDir,
          skillName: body.skillName,
          level: body.level,
          note: body.note,
          anchor: body.anchor,
          addToReview: body.addToReview,
        });
        return sendJson(res, 200, result);
      } catch (err) {
        const status = err.code === 'ARCHIVE_NOT_FOUND' ? 404 : 400;
        return sendJson(res, status, { ok: false, error: err.code || 'skill_update_failed', message: err.message });
      }
    }

    if (pathname === '/api/topic/new') {
      const archive = loadLearnArchive(archiveDir);
      const enrichedCard = enrichCardRef(body.cardRef, archive);
      let q = String(body.q ?? '').trim();
      if (!q && enrichedCard?.id) {
        q = `带我学卡片 ${enrichedCard.id}：${enrichedCard.title || ''}`.trim();
      }
      if (!q || q.length > 6000) {
        return sendJson(res, 400, { ok: false, error: 'invalid_question', message: 'q must be 1..6000 chars.' });
      }

      const topic = store.createTopic({
        q,
        mode: body.mode || (enrichedCard ? 'card' : 'free'),
        cardRef: enrichedCard,
        projectPath: body.projectPath || '',
        preparing: Boolean(enablePrepareTopic),
      });

      if (enablePrepareTopic) {
        prepareTopicInBackground(topic, q).catch(() => {});
      }

      return sendJson(res, 200, { ok: true, topic, slug: topic.slug });
    }

    if (pathname === '/api/topic/get') {
      const slug = String(body.slug ?? '').trim();
      const topic = store.getTopic(slug);
      if (!topic) {
        return sendJson(res, 404, { ok: false, error: 'topic_not_found' });
      }
      return sendJson(res, 200, {
        ok: true,
        topic,
        qas: store.listQAs(slug),
        rev: store.getTopicRev(slug),
      });
    }

    if (pathname === '/api/topic/delete') {
      const slug = String(body.slug ?? '').trim();
      if (typeof activeRunner.killBySlug === 'function') {
        activeRunner.killBySlug(slug);
      }
      const deleted = store.deleteTopic(slug);
      if (!deleted) {
        return sendJson(res, 404, { ok: false, error: 'topic_not_found' });
      }
      return sendJson(res, 200, deleted);
    }

    if (pathname === '/api/qa/mutate') {
      try {
        const result = store.mutateQA(String(body.slug ?? '').trim(), {
          action: body.action,
          qaId: body.qaId,
          payload: body.payload,
        });
        return sendJson(res, 200, result);
      } catch (err) {
        const status = err.code === 'TOPIC_NOT_FOUND' || err.code === 'QA_NOT_FOUND' ? 404 : 400;
        return sendJson(res, status, { ok: false, error: err.code || 'qa_mutate_failed', message: err.message });
      }
    }

    if (pathname === '/api/turn/start') {
      const slug = String(body.slug ?? '').trim();
      const topic = store.getTopic(slug);
      if (!topic) {
        return sendJson(res, 404, { ok: false, error: 'topic_not_found' });
      }
      const q = String(body.q ?? '').trim();
      if (!q || q.length > 12000) {
        return sendJson(res, 400, { ok: false, error: 'invalid_question', message: 'q must be 1..12000 chars.' });
      }

      const settings = store.getSettings();
      const modelId = String(body.model || settings.model || DEFAULT_MODEL).trim();
      const thread = String(body.thread ?? '').trim();
      const threadKey = thread || 'root';
      const sessionKey = `topic:${slug}:${threadKey}`;
      const mode = String(body.mode || (body.retell ? 'retell' : body.anchor ? 'side_note' : topic.mode === 'card' ? 'card' : 'learn'));
      const allowReadTools =
        !['retell', 'quiz_eval', 'review', 'side_note'].includes(mode) &&
        Boolean(
          mode === 'card' ||
            topic.cardRef ||
            (topic.projectPath && fs.existsSync(topic.projectPath)) ||
            settings.readAnywhere
        );
      const extraAddDirs = allowReadTools ? collectTopicExtraDirs(topic, settings) : [];
      const cwd =
        allowReadTools && topic.projectPath && fs.existsSync(topic.projectPath)
          ? topic.projectPath
          : store.topicDir(slug);
      const savedConvId = topic.conversationIds?.[threadKey] || '';
      const isWarmProcess =
        typeof activeRunner.isSessionWarm === 'function'
          ? activeRunner.isSessionWarm(sessionKey, { modelId, cwd, extraAddDirs, allowReadTools })
          : false;

      const archive = loadLearnArchive(archiveDir);
      const qas = store.listQAs(slug);
      const prompt = buildTurnPrompt({
        topic,
        qas,
        archive,
        q,
        mode,
        thread,
        anchor: body.anchor ?? null,
        retell: body.retell ?? null,
        confidence: body.confidence || '',
        hintLevel: body.hintLevel ?? 0,
        isWarmProcess,
        allowReadTools,
      });

      const jobId = generateId('job');
      const qaId = generateId('qa');
      const startedAt = new Date().toISOString();
      let lastEmittedBlocksCount = 0;

      activeRunner.startTurn({
        jobId,
        slug,
        qaId,
        sessionKey,
        prompt,
        modelId,
        cwd,
        extraAddDirs,
        allowReadTools,
        conversationId: savedConvId,
        onConversationId: (cid) => {
          store.setConversationId(slug, threadKey, cid);
        },
        onBlocksProgress: (fullText) => {
          if (!fullText.includes('\n')) return null;
          const parsed = parseBlocksFromText(fullText);
          if (parsed.length > lastEmittedBlocksCount && parsed.some((b) => b.t !== 'text' || fullText.trim().startsWith('{'))) {
            lastEmittedBlocksCount = parsed.length;
            return parsed;
          }
          return null;
        },
        onComplete: (result) => {
          const blocks = parseBlocksFromText(result.text || '');
          return store.saveQA(slug, {
            id: qaId,
            at: startedAt,
            q,
            thread,
            anchor: body.anchor ?? null,
            retell: body.retell ?? null,
            mode,
            confidence: body.confidence || '',
            hintLevel: body.hintLevel ?? 0,
            blocks,
            rawText: result.text || '',
            interrupted: Boolean(result.interrupted),
            model: modelId,
            usage: result.usage ?? null,
          });
        },
        onError: (err) => {
          if (err?.text && err.text.trim()) {
            const blocks = parseBlocksFromText(err.text);
            return store.saveQA(slug, {
              id: qaId,
              at: startedAt,
              q,
              thread,
              anchor: body.anchor ?? null,
              retell: body.retell ?? null,
              mode,
              confidence: body.confidence || '',
              hintLevel: body.hintLevel ?? 0,
              blocks,
              rawText: err.text,
              interrupted: true,
              model: modelId,
              usage: err.usage ?? null,
            });
          }
          return null;
        },
      });

      return sendJson(res, 200, { ok: true, jobId, qaId });
    }

    if (pathname === '/api/turn/poll') {
      const jobId = String(body.jobId ?? '').trim();
      const cursor = Number(body.cursor ?? 0);
      const job = typeof activeRunner.getJob === 'function' ? activeRunner.getJob(jobId) : null;
      if (!job) {
        return sendJson(res, 404, { ok: false, error: 'job_not_found' });
      }
      return sendJson(res, 200, job.poll(cursor));
    }

    if (pathname === '/api/turn/stop') {
      const jobId = String(body.jobId ?? '').trim();
      const stopped = typeof activeRunner.stopJob === 'function' ? activeRunner.stopJob(jobId) : { ok: false, found: false };
      if (!stopped.found) {
        return sendJson(res, 404, { ok: false, error: 'job_not_found' });
      }
      return sendJson(res, 200, { ok: true, interrupted: true });
    }

    if (pathname === '/api/open-browser') {
      const routePath = sanitizeLocalRoutePath(body.path || '/');
      const targetUrl = `http://${host}:${currentPort}${routePath}`;
      try {
        if (typeof openBrowserImpl === 'function') {
          openBrowserImpl(targetUrl);
        }
        return sendJson(res, 200, { ok: true, url: targetUrl });
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: 'open_browser_failed', message: err.message });
      }
    }

    if (pathname === '/api/shutdown') {
      sendJson(res, 200, { ok: true, stopping: true });
      setTimeout(() => {
        close().catch(() => {}).finally(() => process.exit(0));
      }, 30);
      return;
    }

    return sendJson(res, 404, { ok: false, error: 'not_found' });
  }

  server = http.createServer((req, res) => {
    handleRequest(req, res).catch((err) => {
      if (!res.headersSent && !res.writableEnded) {
        sendJson(res, 500, { ok: false, error: 'internal_error', message: err?.message || 'Internal error' });
      } else if (!res.writableEnded) {
        res.end();
      }
    });
  });

  function start() {
    return new Promise((resolve, reject) => {
      const onError = (err) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        const actualPort = getPort();
        resolve({
          port: actualPort,
          host,
          baseUrl: `http://${host}:${actualPort}`,
          csrfToken,
          codeRev,
        });
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, host);
    });
  }

  async function close() {
    for (const res of [...openSseStreams]) {
      try {
        res.end();
      } catch {
        // ignore
      }
    }
    openSseStreams.clear();
    if (ownsRunner && typeof activeRunner.closeAll === 'function') {
      activeRunner.closeAll();
    }
    if (server && server.listening) {
      await new Promise((resolve) => server.close(() => resolve()));
    }
  }

  return {
    server,
    start,
    close,
    getPort,
    csrfToken,
    store,
    runner: activeRunner,
    codeRev,
  };
}

// ---------- CLI Lifecycle (start / run / stop / status) ----------

async function probeHealth(port) {
  try {
    const res = await fetch(`http://${DEFAULT_HOST}:${port}/api/health`, {
      signal: AbortSignal.timeout(1000),
    });
    const data = await res.json();
    if (data && data.app === APP_ID && data.ok) {
      return { status: 'running', data };
    }
    return { status: 'other' };
  } catch (err) {
    if (err?.name === 'SyntaxError') return { status: 'other' };
    return { status: 'down' };
  }
}

function pidFilePath(dataDir) {
  return path.join(dataDir, 'daemon.pid');
}

function removePidFile(dataDir) {
  try {
    fs.unlinkSync(pidFilePath(dataDir));
  } catch {
    // ignore
  }
}

async function cliStop(port, dataDir, { quiet = false } = {}) {
  const probe = await probeHealth(port);
  if (probe.status === 'running') {
    try {
      await fetch(`http://${DEFAULT_HOST}:${port}/api/shutdown`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Agy-Learn-Proxy': '1',
          Origin: `http://${DEFAULT_HOST}:${port}`,
        },
        body: '{}',
        signal: AbortSignal.timeout(1500),
      });
    } catch {
      if (probe.data?.pid) {
        try {
          process.kill(probe.data.pid);
        } catch {
          // already gone
        }
      }
    }
    for (let i = 0; i < 30; i++) {
      await sleep(100);
      const next = await probeHealth(port);
      if (next.status === 'down') break;
    }
    removePidFile(dataDir);
    if (!quiet) console.log('agy-learn daemon stopped.');
    return true;
  }

  // Fallback to PID file if health check missed
  const pFile = pidFilePath(dataDir);
  if (fs.existsSync(pFile)) {
    const pid = Number(fs.readFileSync(pFile, 'utf8').trim());
    if (Number.isInteger(pid) && pid > 0) {
      try {
        process.kill(pid);
      } catch {
        // already dead
      }
    }
    removePidFile(dataDir);
    if (!quiet) console.log('agy-learn daemon stopped.');
    return true;
  }

  if (!quiet) console.log('agy-learn daemon is not running.');
  return false;
}

async function cliRun(port, dataDir) {
  const daemon = createDaemon({ port, dataDir });
  fs.mkdirSync(dataDir, { recursive: true });

  try {
    const info = await daemon.start();
    fs.writeFileSync(pidFilePath(dataDir), String(process.pid) + '\n', 'utf8');
    console.log(`${new Date().toISOString()} agy-learn listening on ${info.baseUrl}/ (pid=${process.pid}, data=${dataDir})`);
  } catch (err) {
    if (err?.code === 'EADDRINUSE') {
      console.error(`Port ${port} is already in use. Set AGY_LEARN_PORT to choose another port.`);
    } else {
      console.error('Failed to start agy-learn daemon:', err);
    }
    process.exit(1);
  }

  const shutdown = () => {
    removePidFile(dataDir);
    daemon
      .close()
      .catch(() => {})
      .finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

async function cliStart(port, dataDir, { openBrowser = true } = {}) {
  const expectedRev = computeCodeRev(PROJECT_ROOT);
  let probe = await probeHealth(port);

  if (probe.status === 'other') {
    console.error(`Port ${port} is occupied by another service. Set AGY_LEARN_PORT to override.`);
    process.exit(1);
  }

  if (probe.status === 'running' && probe.data.codeRev !== expectedRev) {
    await cliStop(port, dataDir, { quiet: true });
    probe = { status: 'down' };
  }

  if (probe.status === 'down') {
    fs.mkdirSync(dataDir, { recursive: true });
    const logPath = path.join(dataDir, 'daemon.log');
    const logFd = fs.openSync(logPath, 'a');
    const child = spawn(process.execPath, [SELF_FILE, 'run'], {
      detached: true,
      stdio: ['ignore', logFd, logFd],
      windowsHide: true,
      env: { ...process.env, AGY_LEARN_PORT: String(port), AGY_LEARN_HOME: dataDir },
    });
    child.unref();
    fs.closeSync(logFd);

    for (let i = 0; i < 60; i++) {
      await sleep(100);
      probe = await probeHealth(port);
      if (probe.status === 'running') break;
    }

    if (probe.status !== 'running') {
      console.error(`Failed to start agy-learn daemon. Check log: ${logPath}`);
      process.exit(1);
    }
  }

  const url = `http://${DEFAULT_HOST}:${port}/`;
  if (openBrowser) {
    launchSystemBrowser(url);
  }
  console.log(`agy-learn ready: ${url}`);
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SELF_FILE);

if (isMain) {
  const cmd = (process.argv[2] || 'start').toLowerCase();
  const port = Number(process.env.AGY_LEARN_PORT) || DEFAULT_PORT;
  const dataDir = defaultDataDir();

  if (cmd === 'run') {
    await cliRun(port, dataDir);
  } else if (cmd === 'stop') {
    await cliStop(port, dataDir);
  } else if (cmd === 'status') {
    const probe = await probeHealth(port);
    console.log(JSON.stringify(probe, null, 2));
  } else {
    const noBrowser = process.argv.includes('--no-browser');
    await cliStart(port, dataDir, { openBrowser: !noBrowser });
  }
}
