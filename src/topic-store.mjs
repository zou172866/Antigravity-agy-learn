import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,79}$/;
export const ID_RE = /^[A-Za-z0-9_-]{1,80}$/;

export const DEFAULT_SETTINGS = Object.freeze({
  model: 'gemini-4-carbon-low',
  readAnywhere: false,
  theme: 'auto',
});

export function defaultDataDir() {
  return process.env.AGY_LEARN_HOME || path.join(os.homedir(), '.agy-learn');
}

function readJsonSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function deleteTimestamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function generateId(prefix = '') {
  const core = Date.now().toString(36) + crypto.randomBytes(3).toString('hex');
  return prefix ? `${prefix}-${core}` : core;
}

/**
 * Extract the first balanced JSON object from raw model output (tolerates code fences or prose).
 */
export function parseJsonObjectFromText(raw) {
  const text = String(raw ?? '');
  for (let i = text.indexOf('{'); i >= 0; i = text.indexOf('{', i + 1)) {
    let depth = 0;
    let inStr = false;
    for (let j = i; j < text.length; j++) {
      const ch = text[j];
      if (inStr) {
        if (ch === '\\') j++;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          try {
            const parsed = JSON.parse(text.slice(i, j + 1));
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              return parsed;
            }
          } catch {
            // Keep scanning for next object
          }
          break;
        }
      }
    }
  }
  return null;
}

function normalizeBlock(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const t = typeof obj.t === 'string' ? obj.t.trim() : '';
  if (!['text', 'view', 'quiz', 'saved', 'fold'].includes(t)) return null;

  if (t === 'text') {
    const md = typeof obj.md === 'string' ? obj.md : '';
    return md.trim() ? { t: 'text', md } : null;
  }

  if (t === 'quiz') {
    const question = typeof obj.question === 'string' ? obj.question.trim() : '';
    if (!question) return null;
    const choices = Array.isArray(obj.choices)
      ? obj.choices.map((c) => String(c ?? '').trim()).filter(Boolean)
      : [];
    const hints = Array.isArray(obj.hints)
      ? obj.hints.map((h) => String(h ?? '').trim()).filter(Boolean).slice(0, 6)
      : [];
    return {
      t: 'quiz',
      question,
      choices,
      hints,
      concept: typeof obj.concept === 'string' ? obj.concept.trim() : '',
    };
  }

  if (t === 'view') {
    const kind = typeof obj.kind === 'string' ? obj.kind.trim() : 'draw';
    return { ...obj, t: 'view', kind };
  }

  return obj;
}

/**
 * Parse NDJSON blocks from model response, supporting accidental code fences,
 * multi-line JSON objects, and a forgiving fallback to a markdown text block.
 */
export function parseBlocksFromText(raw) {
  const source = String(raw ?? '').trim();
  if (!source) return [];

  // Strip surrounding fenced code blocks if present
  const cleaned = source
    .replace(/^```(?:json|jsonl|ndjson)?\s*\r?\n/gim, '')
    .replace(/\r?\n```\s*$/gim, '');

  const blocks = [];

  // Pass 1: fast line-by-line NDJSON parse
  const lines = cleaned.split(/\r?\n/);
  let allParsedLinewise = true;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (!trimmed.startsWith('{')) {
      allParsedLinewise = false;
      continue;
    }
    try {
      const obj = JSON.parse(trimmed);
      const norm = normalizeBlock(obj);
      if (norm) blocks.push(norm);
    } catch {
      allParsedLinewise = false;
    }
  }

  if (blocks.length > 0 && allParsedLinewise) {
    return blocks;
  }

  // Pass 2: balanced-brace extraction for multi-line or mixed output
  const scanned = [];
  let i = 0;
  while (i < cleaned.length) {
    const start = cleaned.indexOf('{', i);
    if (start < 0) break;
    let depth = 0;
    let inStr = false;
    let end = -1;
    for (let j = start; j < cleaned.length; j++) {
      const ch = cleaned[j];
      if (inStr) {
        if (ch === '\\') j++;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    if (end > start) {
      try {
        const obj = JSON.parse(cleaned.slice(start, end + 1));
        const norm = normalizeBlock(obj);
        if (norm) scanned.push(norm);
        i = end + 1;
        continue;
      } catch {
        // Not valid JSON, advance by 1
      }
    }
    i = start + 1;
  }

  if (scanned.length > 0) {
    return scanned;
  }
  if (blocks.length > 0) {
    return blocks;
  }

  // Forgiving fallback: render plain markdown text rather than losing the reply
  return [{ t: 'text', md: source }];
}

export class TopicStore {
  constructor(dataDir = defaultDataDir()) {
    this.dataDir = path.resolve(dataDir);
    fs.mkdirSync(this.dataDir, { recursive: true });
  }

  get backupDir() {
    return path.join(this.dataDir, '_backup');
  }

  get deletedDir() {
    return path.join(this.dataDir, '_deleted');
  }

  get settingsPath() {
    return path.join(this.dataDir, 'settings.json');
  }

  getSettings() {
    const saved = readJsonSafe(this.settingsPath);
    if (!saved || typeof saved !== 'object') {
      return { ...DEFAULT_SETTINGS };
    }
    const theme = ['auto', 'light', 'dark'].includes(saved.theme) ? saved.theme : DEFAULT_SETTINGS.theme;
    return {
      model: typeof saved.model === 'string' && saved.model.trim() ? saved.model.trim() : DEFAULT_SETTINGS.model,
      readAnywhere: Boolean(saved.readAnywhere),
      theme,
    };
  }

  updateSettings(patch = {}) {
    const current = this.getSettings();
    const next = { ...current };
    if (typeof patch.model === 'string' && patch.model.trim()) {
      next.model = patch.model.trim().slice(0, 120);
    }
    if (typeof patch.readAnywhere === 'boolean') {
      next.readAnywhere = patch.readAnywhere;
    }
    if (typeof patch.theme === 'string' && ['auto', 'light', 'dark'].includes(patch.theme)) {
      next.theme = patch.theme;
    }
    writeJsonAtomic(this.settingsPath, next);
    return next;
  }

  topicDir(slug) {
    if (!SLUG_RE.test(String(slug ?? ''))) return null;
    return path.join(this.dataDir, slug);
  }

  topicFile(slug) {
    const dir = this.topicDir(slug);
    return dir ? path.join(dir, 'topic.json') : null;
  }

  qaDir(slug) {
    const dir = this.topicDir(slug);
    return dir ? path.join(dir, 'data', 'qa') : null;
  }

  qaFile(slug, qaId) {
    const dir = this.qaDir(slug);
    if (!dir || !ID_RE.test(String(qaId ?? ''))) return null;
    return path.join(dir, `${qaId}.json`);
  }

  createTopic({
    q = '',
    mode = 'free',
    cardRef = null,
    projectPath = '',
    title = '',
    scope = '',
    sources = [],
    brief = '',
    misconceptions = [],
    starters = [],
    preparing = true,
  } = {}) {
    let slug;
    do {
      slug = generateId();
    } while (fs.existsSync(path.join(this.dataDir, slug)));

    const now = new Date().toISOString();
    const plainQ = String(q || '').replace(/\s+/g, ' ').trim();
    const defaultTitle =
      title.trim() ||
      (cardRef?.id && cardRef?.title ? `${cardRef.id} · ${cardRef.title}` : '') ||
      (plainQ.length > 28 ? `${plainQ.slice(0, 28)}…` : plainQ || '新的学习话题');

    const initialSources = Array.isArray(sources) ? [...sources] : [];
    if (cardRef?.anchors?.files?.length) {
      for (const f of cardRef.anchors.files) {
        if (f?.path && !initialSources.some((s) => s.path === f.path)) {
          initialSources.push({ path: f.path, note: f.label || '卡片代码锚点' });
        }
      }
    }

    const topic = {
      schema: 1,
      slug,
      title: defaultTitle.slice(0, 80),
      scope: String(scope || cardRef?.summary || '').trim().slice(0, 400),
      mode: ['free', 'card', 'checkpoint', 'review'].includes(mode) ? mode : 'free',
      cardRef: cardRef && typeof cardRef === 'object' ? cardRef : null,
      projectPath: String(projectPath || cardRef?.repoPath || '').trim(),
      sources: initialSources.slice(0, 12),
      brief: String(brief || '').trim(),
      misconceptions: Array.isArray(misconceptions) ? misconceptions : [],
      starters: Array.isArray(starters) ? starters : [],
      preparing: Boolean(preparing),
      conversationIds: {},
      createdAt: now,
      updatedAt: now,
    };

    const dir = path.join(this.dataDir, slug);
    fs.mkdirSync(path.join(dir, 'data', 'qa'), { recursive: true });
    writeJsonAtomic(path.join(dir, 'topic.json'), topic);
    return topic;
  }

  getTopic(slug) {
    const file = this.topicFile(slug);
    if (!file || !fs.existsSync(file)) return null;
    return readJsonSafe(file);
  }

  saveTopic(slug, topic) {
    const file = this.topicFile(slug);
    if (!file) throw new Error(`Invalid slug: ${slug}`);
    const next = { ...topic, slug, updatedAt: new Date().toISOString() };
    writeJsonAtomic(file, next);
    return next;
  }

  patchTopic(slug, patch = {}) {
    const existing = this.getTopic(slug);
    if (!existing) return null;
    const next = { ...existing, ...patch, slug, updatedAt: new Date().toISOString() };
    if (patch.preparing === false) delete next.preparing;
    writeJsonAtomic(this.topicFile(slug), next);
    return next;
  }

  setConversationId(slug, threadKey, conversationId) {
    const existing = this.getTopic(slug);
    if (!existing || !conversationId) return null;
    const conversationIds = {
      ...(existing.conversationIds && typeof existing.conversationIds === 'object' ? existing.conversationIds : {}),
      [threadKey || 'root']: conversationId,
    };
    return this.patchTopic(slug, { conversationIds });
  }

  deleteTopic(slug) {
    const dir = this.topicDir(slug);
    if (!dir || !fs.existsSync(path.join(dir, 'topic.json'))) {
      return null;
    }
    const targetName = `${deleteTimestamp()}-${slug}`;
    const dest = path.join(this.deletedDir, targetName);
    fs.mkdirSync(this.deletedDir, { recursive: true });
    fs.renameSync(dir, dest);
    return { ok: true, movedTo: path.relative(this.dataDir, dest).replace(/\\/g, '/') };
  }

  listTopicSlugs() {
    let entries = [];
    try {
      entries = fs.readdirSync(this.dataDir);
    } catch {
      return [];
    }
    return entries.filter((name) => SLUG_RE.test(name) && fs.existsSync(path.join(this.dataDir, name, 'topic.json')));
  }

  listQAs(slug) {
    const dir = this.qaDir(slug);
    if (!dir || !fs.existsSync(dir)) return [];
    let names = [];
    try {
      names = fs.readdirSync(dir).filter((n) => n.endsWith('.json'));
    } catch {
      return [];
    }
    const qas = [];
    for (const name of names) {
      const qa = readJsonSafe(path.join(dir, name));
      if (qa && typeof qa === 'object') {
        qas.push({ id: qa.id || name.slice(0, -5), ...qa });
      }
    }
    qas.sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')) || String(a.id).localeCompare(String(b.id)));
    return qas;
  }

  getQA(slug, qaId) {
    const file = this.qaFile(slug, qaId);
    if (!file || !fs.existsSync(file)) return null;
    return readJsonSafe(file);
  }

  saveQA(slug, qa) {
    const id = qa?.id && ID_RE.test(qa.id) ? qa.id : generateId('qa');
    const file = this.qaFile(slug, id);
    if (!file) throw new Error(`Invalid QA target: ${slug}/${id}`);
    const record = {
      id,
      at: qa.at || new Date().toISOString(),
      q: String(qa.q ?? ''),
      thread: String(qa.thread ?? ''),
      anchor: qa.anchor ?? null,
      retell: qa.retell ?? null,
      mode: qa.mode || 'learn',
      confidence: qa.confidence || '',
      hintLevel: Number.isFinite(Number(qa.hintLevel)) ? Number(qa.hintLevel) : 0,
      blocks: Array.isArray(qa.blocks) ? qa.blocks : [],
      rawText: typeof qa.rawText === 'string' ? qa.rawText : '',
      interrupted: Boolean(qa.interrupted),
      marks: Array.isArray(qa.marks) ? qa.marks : [],
      qmarks: Array.isArray(qa.qmarks) ? qa.qmarks : [],
      color: typeof qa.color === 'string' ? qa.color : '',
      quizState: qa.quizState ?? null,
      model: typeof qa.model === 'string' ? qa.model : '',
      usage: qa.usage ?? null,
    };
    writeJsonAtomic(file, record);
    return record;
  }

  getTopicRev(slug) {
    const topicPath = this.topicFile(slug);
    if (!topicPath || !fs.existsSync(topicPath)) return null;
    const topicMtime = fs.statSync(topicPath).mtimeMs;
    const dir = this.qaDir(slug);
    let qaCount = 0;
    let latestQaMtime = 0;
    if (dir && fs.existsSync(dir)) {
      for (const n of fs.readdirSync(dir)) {
        if (!n.endsWith('.json')) continue;
        qaCount++;
        try {
          const mt = fs.statSync(path.join(dir, n)).mtimeMs;
          if (mt > latestQaMtime) latestQaMtime = mt;
        } catch {
          // ignore race
        }
      }
    }
    return `${Math.floor(topicMtime)}:${qaCount}:${Math.floor(latestQaMtime)}`;
  }

  listTopics() {
    const topics = [];
    for (const slug of this.listTopicSlugs()) {
      const topic = this.getTopic(slug);
      if (!topic) continue;
      const qas = this.listQAs(slug);
      const retellThreads = new Set(qas.filter((q) => q.retell && q.thread).map((q) => q.thread));
      const asked = qas.filter((q) => !retellThreads.has(q.thread) && !q.retell);
      const lastAsked = asked[asked.length - 1];
      const latestAt = qas[qas.length - 1]?.at || topic.updatedAt || topic.createdAt || '';
      topics.push({
        slug,
        title: topic.title || slug,
        scope: topic.scope || '',
        mode: topic.mode || 'free',
        cardRef: topic.cardRef || null,
        projectPath: topic.projectPath || '',
        count: asked.length,
        totalQas: qas.length,
        retellCount: retellThreads.size,
        last: lastAsked?.q || '',
        at: latestAt,
        createdAt: topic.createdAt || '',
        updatedAt: topic.updatedAt || '',
        preparing: Boolean(topic.preparing),
      });
    }
    topics.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    return topics;
  }

  listMindModels() {
    const models = [];
    for (const slug of this.listTopicSlugs()) {
      const topic = this.getTopic(slug);
      if (!topic) continue;
      const project = topic.title || slug;
      for (const qa of this.listQAs(slug)) {
        const blocks = Array.isArray(qa.blocks) ? qa.blocks : [];
        blocks.forEach((b, idx) => {
          if (!b || b.t !== 'view') return;
          if (b.kind === 'retell_diff') {
            const keptFixed = b.keptFixed || b.kept;
            if (keptFixed && typeof b.fixedSvg === 'string' && b.fixedSvg.trim()) {
              models.push({
                slug,
                project,
                qaId: qa.id,
                qa: qa.id,
                thread: qa.thread || '',
                blockIndex: idx,
                i: idx,
                side: 'fixed',
                kind: 'retell_diff',
                title: b.fixedTitle || b.title || qa.q || '正确模型',
                alt: b.summary || b.alt || '',
                svg: b.fixedSvg,
                kept: keptFixed,
                at: keptFixed,
              });
            }
            if (b.keptUser && typeof b.userSvg === 'string' && b.userSvg.trim()) {
              models.push({
                slug,
                project,
                qaId: qa.id,
                qa: qa.id,
                thread: qa.thread || '',
                blockIndex: idx,
                i: idx,
                side: 'user',
                kind: 'retell_diff',
                title: b.userTitle || '你讲的模型',
                alt: b.summary || '',
                svg: b.userSvg,
                kept: b.keptUser,
                at: b.keptUser,
              });
            }
            return;
          }
          if (b.kept && typeof b.svg === 'string' && b.svg.trim()) {
            models.push({
              slug,
              project,
              qaId: qa.id,
              qa: qa.id,
              thread: qa.thread || '',
              blockIndex: idx,
              i: idx,
              kind: b.kind || 'draw',
              title: b.title || qa.q || '思维模型',
              alt: b.alt || '',
              svg: b.svg,
              kept: b.kept,
              at: b.kept,
            });
          }
        });
      }
    }
    models.sort((a, b) => String(b.at).localeCompare(String(a.at)));
    return models;
  }

  mutateQA(slug, { action, qaId, payload = {} } = {}) {
    if (!this.getTopic(slug)) {
      const err = new Error(`Topic not found: ${slug}`);
      err.code = 'TOPIC_NOT_FOUND';
      throw err;
    }

    if (action === 'deleteThread') {
      const qas = this.listQAs(slug);
      const threadId = String(payload?.thread || '').trim();
      const targetQa = qaId ? qas.find((q) => q.id === qaId) : null;
      const effectiveThread = threadId || targetQa?.thread || '';

      let toDelete = [];
      if (effectiveThread) {
        toDelete = qas.filter((q) => q.thread === effectiveThread || q.id === qaId);
      } else if (targetQa) {
        toDelete = [targetQa];
      }

      if (!toDelete.length) {
        const err = new Error('Target QA or thread not found');
        err.code = 'QA_NOT_FOUND';
        throw err;
      }

      const destDir = path.join(this.deletedDir, `${slug}-notes`, 'qa');
      fs.mkdirSync(destDir, { recursive: true });
      const deletedIds = [];
      for (const item of toDelete) {
        const src = this.qaFile(slug, item.id);
        if (src && fs.existsSync(src)) {
          const dest = path.join(destDir, `${item.id}.json`);
          fs.renameSync(src, dest);
          deletedIds.push(item.id);
        }
      }
      return {
        ok: true,
        deletedIds,
        movedTo: path.relative(this.dataDir, destDir).replace(/\\/g, '/'),
      };
    }

    const qa = this.getQA(slug, qaId);
    if (!qa) {
      const err = new Error(`QA not found: ${qaId}`);
      err.code = 'QA_NOT_FOUND';
      throw err;
    }

    if (action === 'mark') {
      if (Array.isArray(payload?.marks)) {
        qa.marks = payload.marks;
      }
      if (Array.isArray(payload?.qmarks)) {
        qa.qmarks = payload.qmarks;
      }
      if (payload?.add) {
        const target = payload.target === 'q' ? 'qmarks' : 'marks';
        const list = Array.isArray(qa[target]) ? [...qa[target]] : [];
        const entry = { id: payload.add.id || generateId('m'), ...payload.add };
        list.push(entry);
        qa[target] = list;
      }
      if (payload?.removeId) {
        qa.marks = (qa.marks || []).filter((m) => m?.id !== payload.removeId);
        qa.qmarks = (qa.qmarks || []).filter((m) => m?.id !== payload.removeId);
      }
      const saved = this.saveQA(slug, qa);
      return { ok: true, qa: saved };
    }

    if (action === 'color') {
      const color = typeof payload === 'string' ? payload : String(payload?.color ?? '');
      qa.color = color.trim().slice(0, 32);
      const saved = this.saveQA(slug, qa);
      return { ok: true, qa: saved };
    }

    if (action === 'keepModel') {
      const idx = Number(payload?.blockIndex ?? payload?.i ?? payload?.index ?? -1);
      if (!Number.isInteger(idx) || idx < 0 || idx >= (qa.blocks?.length || 0)) {
        const err = new Error(`Invalid block index: ${idx}`);
        err.code = 'INVALID_BLOCK_INDEX';
        throw err;
      }
      const block = { ...qa.blocks[idx] };
      const now = new Date().toISOString();
      if (block.kind === 'retell_diff' && payload?.side === 'user') {
        const want = typeof payload?.kept === 'boolean' ? payload.kept : !block.keptUser;
        if (want) block.keptUser = now;
        else delete block.keptUser;
      } else if (block.kind === 'retell_diff') {
        const want = typeof payload?.kept === 'boolean' ? payload.kept : !(block.keptFixed || block.kept);
        if (want) {
          block.kept = now;
          block.keptFixed = now;
        } else {
          delete block.kept;
          delete block.keptFixed;
        }
      } else {
        const want = typeof payload?.kept === 'boolean' ? payload.kept : !block.kept;
        if (want) block.kept = now;
        else delete block.kept;
      }
      qa.blocks = qa.blocks.map((b, i) => (i === idx ? block : b));
      const saved = this.saveQA(slug, qa);
      return { ok: true, qa: saved };
    }

    if (action === 'quizState') {
      qa.quizState = payload && typeof payload === 'object' ? payload : null;
      const saved = this.saveQA(slug, qa);
      return { ok: true, qa: saved };
    }

    const err = new Error(`Unsupported qa mutate action: ${action}`);
    err.code = 'INVALID_ACTION';
    throw err;
  }
}
