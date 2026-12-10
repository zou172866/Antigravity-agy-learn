import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import readline from 'node:readline';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { defaultArchiveDir } from './learn-archive.mjs';

const execFileAsync = promisify(execFile);

export const DEFAULT_MODEL = 'gemini-4-carbon-low';
export const SILENT_TAG = '[agy-learn:silent]';

export const FALLBACK_MODELS = Object.freeze([
  { id: 'gemini-4-carbon-low', label: 'Gemini 4 Carbon (Low · 极速推荐)' },
  { id: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon (Medium)' },
  { id: 'gemini-4-carbon-high', label: 'Gemini 4 Carbon (High)' },
  { id: 'gemini-4-neon-low', label: 'Gemini 4 Neon (Low)' },
  { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
  { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
  { id: 'gemini-4-hydrogen-medium', label: 'Gemini 4 Hydrogen (Medium)' },
  { id: 'gemini-4-hydrogen-high', label: 'Gemini 4 Hydrogen (High)' },
  { id: 'claude-sonnet-5-5-medium', label: 'Claude Sonnet 5.5 (Medium)' },
  { id: 'claude-opus-5-5-medium', label: 'Claude Opus 5.5 (Medium)' },
]);

export function resolveAgyBinary() {
  if (process.env.AGY_BIN && process.env.AGY_BIN.trim()) {
    return process.env.AGY_BIN.trim();
  }
  const winDefault = path.join(
    process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'),
    'agy',
    'bin',
    'agy.exe'
  );
  if (fs.existsSync(winDefault)) {
    return winDefault;
  }
  const fixedWin = 'C:\\Users\\Administrator\\AppData\\Local\\agy\\bin\\agy.exe';
  if (fs.existsSync(fixedWin)) {
    return fixedWin;
  }
  return 'agy';
}

export function isAgyBinaryAvailable(agyBin = resolveAgyBinary()) {
  if (!agyBin) return false;
  if (path.isAbsolute(agyBin)) {
    return fs.existsSync(agyBin);
  }
  return true;
}

export function parseModelsOutput(stdout) {
  const models = [];
  const seen = new Set();
  for (const rawLine of String(stdout ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^fetching\b/i.test(line)) continue;
    const parts = line.split(/\t+/);
    const id = (parts[0] || '').trim();
    if (!id || !/^[a-z0-9][a-z0-9._-]{1,80}$/i.test(id)) continue;
    if (seen.has(id)) continue;
    seen.add(id);
    const label = (parts[1] || id).trim();
    models.push({ id, label });
  }
  return models;
}

let modelCache = { at: 0, models: null };
const MODEL_CACHE_TTL_MS = 5 * 60 * 1000;

export async function listModels({ agyBin = resolveAgyBinary(), forceRefresh = false } = {}) {
  const now = Date.now();
  if (!forceRefresh && modelCache.models && now - modelCache.at < MODEL_CACHE_TTL_MS) {
    return modelCache.models;
  }
  try {
    const { stdout } = await execFileAsync(agyBin, ['models'], {
      timeout: 8000,
      windowsHide: true,
      maxBuffer: 512 * 1024,
    });
    const parsed = parseModelsOutput(stdout);
    if (parsed.length > 0) {
      modelCache = { at: now, models: parsed };
      return parsed;
    }
  } catch {
    // Fallback to static model list
  }
  return [...FALLBACK_MODELS];
}

/**
 * Build exact verified spawn arguments for agy.exe stream-json mode.
 * NEVER passes -p, --effort, --mode plan, or --sandbox.
 */
export function buildAgySpawnArgs({
  modelId = DEFAULT_MODEL,
  learnArchiveDir = '',
  extraAddDirs = [],
  conversationId = '',
  allowReadTools = false,
} = {}) {
  const args = [
    '--input-format',
    'stream-json',
    '--output-format',
    'stream-json',
    '--disable-slash-commands',
    '--model',
    modelId || DEFAULT_MODEL,
  ];

  if (allowReadTools) {
    const dirSet = new Set();
    for (const dir of [learnArchiveDir, ...(Array.isArray(extraAddDirs) ? extraAddDirs : [])]) {
      const trimmed = String(dir ?? '').trim();
      if (!trimmed) continue;
      const resolved = path.resolve(trimmed);
      if (!dirSet.has(resolved)) {
        dirSet.add(resolved);
        args.push('--add-dir', resolved);
      }
    }
  }

  const denyRules = allowReadTools
    ? ['command(*)', 'write_file(*)']
    : ['command(*)', 'write_file(*)', 'read_file(*)', 'read_url(*)', 'execute_url(*)'];

  args.push(
    '--settings',
    JSON.stringify({
      permissions: {
        deny: denyRules,
      },
    })
  );

  if (conversationId && String(conversationId).trim()) {
    args.push('--resume', String(conversationId).trim());
  }

  return args;
}

export function formatUserTurnNdjson(content, { prependSilent = true } = {}) {
  let body = String(content ?? '');
  if (prependSilent && !body.startsWith(SILENT_TAG)) {
    body = `${SILENT_TAG}\n${body}`;
  }
  return JSON.stringify({
    event: 'user',
    message: {
      role: 'user',
      content: body,
    },
  }) + '\n';
}

const NON_CUMULATIVE_USAGE_KEYS = new Set(['duration_ms', 'duration_seconds']);

export function computeUsageDelta(current, previous) {
  if (!current || typeof current !== 'object') return null;
  const prev = previous && typeof previous === 'object' ? previous : {};
  const delta = {};
  for (const [key, val] of Object.entries(current)) {
    if (typeof val === 'number' && Number.isFinite(val)) {
      if (NON_CUMULATIVE_USAGE_KEYS.has(key)) {
        delta[key] = val;
      } else {
        const p = typeof prev[key] === 'number' && Number.isFinite(prev[key]) ? prev[key] : 0;
        delta[key] = val >= p ? val - p : val;
      }
    } else if (val && typeof val === 'object' && !Array.isArray(val)) {
      delta[key] = computeUsageDelta(val, prev[key]);
    } else {
      delta[key] = val;
    }
  }
  return delta;
}

function safeParseJsonObject(value) {
  if (value && typeof value === 'object') return value;
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // ignore
    }
  }
  return {};
}

function shorten(value, max = 36) {
  const s = String(value ?? '').replace(/\s+/g, ' ').trim();
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

function basenameOf(filePath) {
  const s = String(filePath ?? '').trim();
  if (!s) return '';
  return s.split(/[\\/]/).filter(Boolean).pop() || s;
}

export function formatToolStatus(toolName, rawInput = {}) {
  const name = String(toolName ?? '').trim().toLowerCase();
  const input = safeParseJsonObject(rawInput);

  if (
    name === 'read_file' ||
    name === 'view_file' ||
    name === 'read' ||
    name === 'view_file_outline' ||
    name === 'view_code_item'
  ) {
    const file = basenameOf(input.Path || input.path || input.AbsolutePath || input.file_path || input.filePath);
    return file ? `在读 ${file}` : '在读文件';
  }

  if (name === 'grep_search' || name === 'grep' || name === 'search_code' || name === 'ripgrep') {
    const q = shorten(input.Query || input.query || input.pattern || input.Pattern);
    return q ? `在搜「${q}」` : '在搜代码';
  }

  if (name === 'find_by_name' || name === 'list_dir' || name === 'glob' || name === 'find_files') {
    const pat = shorten(
      input.Pattern || input.pattern || basenameOf(input.SearchDirectory || input.DirectoryPath || input.path)
    );
    return pat ? `在找文件 ${pat}` : '在找文件';
  }

  if (name === 'search_web' || name === 'websearch' || name === 'web_search') {
    const q = shorten(input.query || input.Query);
    return q ? `在网上搜「${q}」` : '在网上搜资料';
  }

  if (name === 'read_url_content' || name === 'webfetch' || name === 'fetch_url') {
    const rawUrl = String(input.Url || input.url || '').trim();
    if (rawUrl) {
      try {
        return `在看网页 ${new URL(rawUrl).host}`;
      } catch {
        return `在看网页 ${shorten(rawUrl, 28)}`;
      }
    }
    return '在看网页';
  }

  return '在查资料';
}

export function classifyErrorCode(message) {
  const s = String(message ?? '');
  if (/not logged in|login|auth|credential|unauthorized|401/i.test(s)) return 'session_expired';
  if (/429|rate.?limit|quota|exhausted|overloaded|capacity|529/i.test(s)) return 'rate_limited';
  if (/ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|network|fetch failed|socket hang up/i.test(s)) return 'network';
  if (/too long|context length|token limit/i.test(s)) return 'prompt_too_large';
  if (/denied|permission/i.test(s)) return 'permission_denied';
  return 'upstream_error';
}

export function parseAgyEventLine(line) {
  const trimmed = String(line ?? '').trim();
  if (!trimmed || !trimmed.startsWith('{')) return null;
  let ev;
  try {
    ev = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!ev || typeof ev !== 'object') return null;

  const kind = String(ev.event || ev.type || '').toLowerCase();

  if (kind === 'init') {
    const initObj = ev.init && typeof ev.init === 'object' ? ev.init : ev;
    return {
      kind: 'init',
      conversationId: String(
        initObj.conversation_id || initObj.conversationId || initObj.session_id || ev.conversation_id || ev.conversationId || ev.session_id || ''
      ),
      raw: ev,
    };
  }

  if (kind === 'step_update') {
    const su = ev.step_update && typeof ev.step_update === 'object' ? ev.step_update : ev;
    const stepType = String(su.step_type || su.stepType || su.step?.type || '').toLowerCase();
    const status = String(su.state || su.status || su.step_status || su.step?.status || '').toUpperCase();
    const stepIndex = su.step_index ?? su.stepIndex ?? su.index ?? null;
    const textDelta =
      typeof su.text_delta === 'string'
        ? su.text_delta
        : typeof su.delta?.text === 'string'
          ? su.delta.text
          : typeof su.delta === 'string'
            ? su.delta
            : '';
    const fullText =
      typeof su.response === 'string'
        ? su.response
        : typeof su.text === 'string'
          ? su.text
          : typeof su.content === 'string'
            ? su.content
            : '';
    const toolName = String(
      su.tool_name || su.toolName || su.tool_info?.name || su.tool || su.name || su.step?.tool_name || su.step?.name || ''
    );
    const toolInput =
      su.tool_info?.parameters ?? su.tool_input ?? su.toolInput ?? su.arguments ?? su.args ?? su.input ?? su.step?.input ?? {};
    const toolErrorMessage = String(
      su.tool_info?.error?.message || su.error?.message || (typeof su.error === 'string' ? su.error : '') || ''
    );
    const baseUsage = su.usage || su.step?.usage || null;
    const durationSec = typeof su.duration_seconds === 'number' && Number.isFinite(su.duration_seconds) ? su.duration_seconds : null;
    const usage = baseUsage
      ? {
          ...baseUsage,
          ...(durationSec !== null && baseUsage.duration_ms == null ? { duration_ms: Math.round(durationSec * 1000) } : {}),
        }
      : null;
    const denied = Boolean(
      su.denied || status === 'DENIED' || (status === 'ERROR' && /permission denied|deny rule/i.test(toolErrorMessage))
    );
    const conversationId = String(su.conversation_id || su.conversationId || ev.conversation_id || ev.conversationId || '');

    return {
      kind: 'step_update',
      stepType,
      status,
      stepIndex,
      textDelta,
      fullText,
      toolName,
      toolInput,
      toolErrorMessage,
      usage,
      denied,
      conversationId,
      raw: ev,
    };
  }

  if (kind === 'result') {
    const r = ev.result && typeof ev.result === 'object' ? ev.result : ev;
    const status = String(r.status || r.subtype || ev.status || ev.subtype || '').toUpperCase();
    const isError = Boolean(r.is_error || ev.is_error || status === 'ERROR' || status === 'FAILED');
    const deniedActions = Array.isArray(r.denied_actions)
      ? r.denied_actions
      : Array.isArray(r.deniedActions)
        ? r.deniedActions
        : Array.isArray(ev.denied_actions)
          ? ev.denied_actions
          : Array.isArray(ev.deniedActions)
            ? ev.deniedActions
            : [];
    const responseText =
      typeof r.response === 'string'
        ? r.response
        : typeof r.text === 'string'
          ? r.text
          : typeof ev.response === 'string'
            ? ev.response
            : typeof ev.result === 'string'
              ? ev.result
              : typeof ev.text === 'string'
                ? ev.text
                : '';
    const errorMessage = isError
      ? String(
          r.error?.message ||
            r.error ||
            r.message ||
            ev.error?.message ||
            ev.error ||
            ev.message ||
            (typeof ev.result === 'string' ? ev.result : '') ||
            'agy returned ERROR'
        )
      : '';
    const baseUsage = r.usage || ev.usage || null;
    const durationSec =
      typeof r.duration_seconds === 'number' && Number.isFinite(r.duration_seconds)
        ? r.duration_seconds
        : typeof ev.duration_seconds === 'number' && Number.isFinite(ev.duration_seconds)
          ? ev.duration_seconds
          : null;
    const durationMs = durationSec !== null ? Math.round(durationSec * 1000) : null;
    const usage = baseUsage
      ? { ...baseUsage, ...(durationMs !== null && baseUsage.duration_ms == null ? { duration_ms: durationMs } : {}) }
      : durationMs !== null
        ? { duration_ms: durationMs }
        : null;

    return {
      kind: 'result',
      status,
      isError,
      errorMessage,
      responseText,
      usage,
      deniedActions,
      conversationId: String(r.conversation_id || r.conversationId || ev.conversation_id || ev.conversationId || ''),
      raw: ev,
    };
  }

  return { kind: kind || 'unknown', raw: ev };
}

export class TurnJob {
  constructor({ jobId, slug, qaId, sessionKey, maxEvents = 2000 }) {
    this.jobId = jobId;
    this.slug = slug;
    this.qaId = qaId;
    this.sessionKey = sessionKey;
    this.maxEvents = maxEvents;
    this.createdAt = Date.now();
    this.finishedAt = 0;
    this.seq = 0;
    this.events = [];
    this.subscribers = new Set();
    this.done = false;
    this.interrupted = false;
    this.text = '';
    this.qa = null;
    this.usage = null;
    this.error = null;
    this.conversationId = '';
    this.deniedActions = [];
    this.stopFn = null;
  }

  push(type, payload = {}) {
    const seq = this.seq;
    this.seq += 1;
    const event = { seq, type, ...payload };
    this.events.push(event);
    if (this.events.length > this.maxEvents) {
      this.events.splice(0, this.events.length - this.maxEvents);
    }
    for (const listener of [...this.subscribers]) {
      try {
        listener(event);
      } catch {
        this.subscribers.delete(listener);
      }
    }
    return event;
  }

  finish({ qa = null, usage = null, text = '', interrupted = false, conversationId = '', deniedActions = [] } = {}) {
    if (this.done) return;
    this.done = true;
    this.finishedAt = Date.now();
    this.qa = qa;
    this.usage = usage;
    this.text = text;
    this.interrupted = Boolean(interrupted);
    this.conversationId = conversationId || this.conversationId;
    this.deniedActions = deniedActions;
    this.push('done', {
      qa,
      usage,
      text,
      interrupted: this.interrupted,
      conversationId: this.conversationId,
      deniedActions,
    });
    this.subscribers.clear();
  }

  fail({ code = 'upstream_error', message = 'Execution failed', qa = null, deniedActions = [] } = {}) {
    if (this.done) return;
    this.done = true;
    this.finishedAt = Date.now();
    this.qa = qa;
    this.error = { code, message };
    this.deniedActions = deniedActions;
    this.push('error', { code, message, qa, deniedActions });
    this.subscribers.clear();
  }

  poll(cursor = 0) {
    const c = Number.isFinite(Number(cursor)) ? Math.max(0, Number(cursor)) : 0;
    const events = this.events.filter((e) => e.seq >= c);
    return {
      ok: true,
      jobId: this.jobId,
      events,
      nextCursor: this.seq,
      done: this.done,
      interrupted: this.interrupted,
      ...(this.done ? { qa: this.qa, usage: this.usage } : {}),
      ...(this.error ? { error: this.error } : {}),
    };
  }

  subscribe(cursor, listener) {
    const c = Number.isFinite(Number(cursor)) ? Math.max(0, Number(cursor)) : 0;
    for (const ev of this.events) {
      if (ev.seq >= c) {
        listener(ev);
      }
    }
    if (this.done) {
      return () => {};
    }
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }
}

export class AgySessionPool {
  constructor({
    agyBin = resolveAgyBinary(),
    learnArchiveDir = defaultArchiveDir(),
    spawnImpl = spawn,
    listModelsImpl = null,
    idleTimeoutMs = 20 * 60 * 1000,
    jobRetentionMs = 30 * 60 * 1000,
  } = {}) {
    this.agyBin = agyBin;
    this.learnArchiveDir = learnArchiveDir;
    this.spawnImpl = spawnImpl;
    this.listModelsImpl = listModelsImpl;
    this.idleTimeoutMs = idleTimeoutMs;
    this.jobRetentionMs = jobRetentionMs;

    this.sessions = new Map();
    this.jobs = new Map();
    this.oneShots = new Set();

    this._gcTimer = setInterval(() => this._cleanup(), 60 * 1000);
    if (typeof this._gcTimer.unref === 'function') {
      this._gcTimer.unref();
    }
  }

  isAvailable() {
    return isAgyBinaryAvailable(this.agyBin);
  }

  async listModels(opts = {}) {
    if (typeof this.listModelsImpl === 'function') {
      return this.listModelsImpl(opts);
    }
    return listModels({ agyBin: this.agyBin, ...opts });
  }

  getJob(jobId) {
    return this.jobs.get(String(jobId ?? '')) || null;
  }

  isSessionWarm(
    sessionKey,
    { modelId = DEFAULT_MODEL, cwd = process.cwd(), extraAddDirs = [], allowReadTools = false } = {}
  ) {
    const slot = this.sessions.get(sessionKey);
    if (!slot || slot.dead || !slot.child || slot.child.killed || slot.child.exitCode !== null) {
      return false;
    }
    const addDirsKey = this._makeAddDirsKey(extraAddDirs);
    return (
      slot.modelId === modelId &&
      slot.cwd === cwd &&
      slot.addDirsKey === addDirsKey &&
      slot.allowReadTools === Boolean(allowReadTools) &&
      slot.turnCount > 0
    );
  }

  _makeAddDirsKey(extraAddDirs = []) {
    return (Array.isArray(extraAddDirs) ? extraAddDirs : [])
      .map((d) => path.resolve(String(d)))
      .sort()
      .join('|');
  }

  _spawnSession({ sessionKey, modelId, cwd, extraAddDirs, conversationId, allowReadTools = false }) {
    const canRead = Boolean(allowReadTools);
    const existingDirs = canRead
      ? (Array.isArray(extraAddDirs) ? extraAddDirs : []).filter((d) => {
          try {
            return d && fs.existsSync(d);
          } catch {
            return false;
          }
        })
      : [];
    const archiveDirToPass =
      canRead && this.learnArchiveDir && fs.existsSync(this.learnArchiveDir) ? this.learnArchiveDir : '';
    const args = buildAgySpawnArgs({
      modelId,
      learnArchiveDir: archiveDirToPass,
      extraAddDirs: existingDirs,
      conversationId,
      allowReadTools: canRead,
    });

    const child = this.spawnImpl(this.agyBin, args, {
      cwd: cwd && fs.existsSync(cwd) ? cwd : process.cwd(),
      env: { ...process.env, AGY_LEARN_SILENT: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
    });

    const slot = {
      sessionKey,
      child,
      modelId,
      cwd,
      addDirsKey: this._makeAddDirsKey(extraAddDirs),
      allowReadTools: canRead,
      conversationId: conversationId || '',
      turnCount: 0,
      prevCumulativeUsage: null,
      busy: false,
      dead: false,
      lastUsedAt: Date.now(),
      stderr: '',
      activeTurn: null,
      queue: [],
    };

    child.stdin.on('error', () => {
      // Ignore EPIPE when child exits
    });

    child.stderr.on('data', (chunk) => {
      slot.stderr = (slot.stderr + Buffer.from(chunk).toString('utf8')).slice(-4000);
    });

    const rl = readline.createInterface({ input: child.stdout });
    rl.on('line', (line) => {
      const parsed = parseAgyEventLine(line);
      if (!parsed) return;
      this._handleStreamEvent(slot, parsed);
    });

    child.on('error', (err) => {
      slot.dead = true;
      const turn = slot.activeTurn;
      slot.activeTurn = null;
      slot.busy = false;
      if (turn) {
        const code = err?.code === 'ENOENT' ? 'no_cli' : classifyErrorCode(err?.message);
        turn.reject({ code, message: err?.message || 'Failed to spawn agy', text: turn.text });
      }
      this._drainQueueError(slot, { code: 'upstream_error', message: err?.message || 'Process error' });
    });

    child.on('close', (exitCode, signal) => {
      slot.dead = true;
      rl.close();
      const turn = slot.activeTurn;
      slot.activeTurn = null;
      slot.busy = false;
      if (turn && !turn.settled) {
        if (turn.interrupted) {
          turn.resolve({
            text: turn.text,
            usage: turn.stepUsage,
            conversationId: slot.conversationId,
            deniedActions: turn.deniedActions,
            interrupted: true,
          });
        } else if (turn.text) {
          turn.resolve({
            text: turn.text,
            usage: turn.stepUsage,
            conversationId: slot.conversationId,
            deniedActions: turn.deniedActions,
            interrupted: false,
          });
        } else {
          const msg = slot.stderr.trim() || `agy exited unexpectedly (code=${exitCode}, signal=${signal})`;
          turn.reject({
            code: classifyErrorCode(msg),
            message: msg.slice(0, 500),
            text: turn.text,
            deniedActions: turn.deniedActions,
          });
        }
      }
      this._drainQueueError(slot, { code: 'upstream_error', message: 'Session closed unexpectedly' });
    });

    this.sessions.set(sessionKey, slot);
    return slot;
  }

  _drainQueueError(slot, err) {
    while (slot.queue.length > 0) {
      const next = slot.queue.shift();
      next.reject(err);
    }
  }

  _handleStreamEvent(slot, parsed) {
    if (parsed.kind === 'init' && parsed.conversationId) {
      slot.conversationId = parsed.conversationId;
      if (slot.activeTurn?.onConversationId) {
        slot.activeTurn.onConversationId(parsed.conversationId);
      }
      return;
    }

    const turn = slot.activeTurn;
    if (!turn || turn.settled) return;

    if (parsed.kind === 'step_update') {
      if (parsed.conversationId && !slot.conversationId) {
        slot.conversationId = parsed.conversationId;
        if (turn.onConversationId) turn.onConversationId(parsed.conversationId);
      }
      if (parsed.stepType === 'tool' || parsed.stepType === 'tool_call' || parsed.stepType === 'tool_use') {
        const statusText = formatToolStatus(parsed.toolName, parsed.toolInput);
        if (parsed.denied) {
          turn.deniedActions.push({
            tool: parsed.toolName,
            input: parsed.toolInput,
            ...(parsed.toolErrorMessage ? { error: parsed.toolErrorMessage } : {}),
          });
        }
        const statusKey = `${parsed.stepIndex ?? ''}:${statusText}`;
        if (statusKey !== turn.lastStatusKey) {
          turn.lastStatusKey = statusKey;
          const shouldReset = Boolean(turn.text && !turn.text.trim().startsWith('{'));
          if (shouldReset) turn.text = '';
          turn.onStatus(statusText, shouldReset);
        }
        return;
      }

      if (parsed.stepType === 'agent_response') {
        if (parsed.textDelta) {
          turn.sawDeltaInStep = true;
          turn.text += parsed.textDelta;
          turn.onDelta(parsed.textDelta, turn.text);
        } else if (parsed.status === 'DONE' && !turn.sawDeltaInStep && parsed.fullText) {
          turn.text += parsed.fullText;
          turn.onDelta(parsed.fullText, turn.text);
        }
        if (parsed.status === 'DONE') {
          if (parsed.usage) turn.stepUsage = parsed.usage;
          turn.sawDeltaInStep = false;
        }
        return;
      }

      if (parsed.status === 'DONE' && parsed.usage) {
        turn.stepUsage = parsed.usage;
      }
      return;
    }

    if (parsed.kind === 'result') {
      if (parsed.conversationId) {
        slot.conversationId = parsed.conversationId;
        if (turn.onConversationId) turn.onConversationId(parsed.conversationId);
      }

      const turnUsage = parsed.usage
        ? computeUsageDelta(parsed.usage, slot.prevCumulativeUsage)
        : turn.stepUsage;
      if (parsed.usage) {
        slot.prevCumulativeUsage = parsed.usage;
      }

      const deniedActions = [...turn.deniedActions, ...(parsed.deniedActions || [])];
      slot.activeTurn = null;
      slot.busy = false;
      slot.lastUsedAt = Date.now();

      if (parsed.isError) {
        turn.reject({
          code: classifyErrorCode(parsed.errorMessage),
          message: parsed.errorMessage.slice(0, 500),
          text: turn.text || parsed.responseText,
          usage: turnUsage,
          deniedActions,
        });
      } else {
        const finalText = turn.text || parsed.responseText || '';
        turn.resolve({
          text: finalText,
          usage: turnUsage,
          conversationId: slot.conversationId,
          deniedActions,
          interrupted: false,
        });
      }

      this._pumpNext(slot);
    }
  }

  _pumpNext(slot) {
    if (slot.busy || slot.dead || slot.queue.length === 0) return;
    const next = slot.queue.shift();
    this._startTurnOnSlot(slot, next);
  }

  _startTurnOnSlot(slot, turn) {
    slot.busy = true;
    slot.lastUsedAt = Date.now();
    slot.turnCount += 1;
    slot.activeTurn = turn;

    const line = formatUserTurnNdjson(turn.prompt, { prependSilent: slot.turnCount === 1 });
    try {
      slot.child.stdin.write(line, 'utf8');
    } catch (err) {
      slot.dead = true;
      slot.busy = false;
      slot.activeTurn = null;
      turn.reject({ code: 'upstream_error', message: err?.message || 'Failed writing to agy stdin', text: turn.text });
    }
  }

  _ensureSlot({ sessionKey, modelId, cwd, extraAddDirs, conversationId, allowReadTools = false }) {
    const existing = this.sessions.get(sessionKey);
    const addDirsKey = this._makeAddDirsKey(extraAddDirs);
    const canRead = Boolean(allowReadTools);

    if (
      existing &&
      !existing.dead &&
      existing.child &&
      !existing.child.killed &&
      existing.child.exitCode === null &&
      existing.modelId === modelId &&
      existing.cwd === cwd &&
      existing.addDirsKey === addDirsKey &&
      existing.allowReadTools === canRead
    ) {
      return existing;
    }

    const resumeId = conversationId || existing?.conversationId || '';
    if (existing && existing.child && !existing.dead) {
      existing.dead = true;
      try {
        existing.child.kill();
      } catch {
        // ignore
      }
    }

    return this._spawnSession({
      sessionKey,
      modelId,
      cwd,
      extraAddDirs,
      conversationId: resumeId,
      allowReadTools: canRead,
    });
  }

  /**
   * Start a streaming turn backed by a TurnJob ring buffer.
   * Returns { job, promise } where promise resolves on completion.
   */
  startTurn({
    jobId,
    slug,
    qaId,
    sessionKey,
    prompt,
    modelId = DEFAULT_MODEL,
    cwd = process.cwd(),
    extraAddDirs = [],
    allowReadTools = false,
    conversationId = '',
    onConversationId = null,
    onBlocksProgress = null,
    onComplete = null,
    onError = null,
  }) {
    const job = new TurnJob({ jobId, slug, qaId, sessionKey });
    this.jobs.set(jobId, job);

    const slot = this._ensureSlot({
      sessionKey,
      modelId,
      cwd,
      extraAddDirs,
      allowReadTools,
      conversationId,
    });

    const promise = new Promise((resolve) => {
      const turn = {
        jobId,
        prompt,
        text: '',
        stepUsage: null,
        deniedActions: [],
        sawDeltaInStep: false,
        lastStatusKey: '',
        interrupted: false,
        settled: false,
        onConversationId: (cid) => {
          job.conversationId = cid;
          if (typeof onConversationId === 'function') onConversationId(cid);
        },
        onStatus: (text, reset = false) => {
          job.push('status', { text, ...(reset ? { reset: true } : {}) });
        },
        onDelta: (delta, fullText) => {
          job.text = fullText;
          job.push('delta', { text: delta });
          if (typeof onBlocksProgress === 'function') {
            const blocks = onBlocksProgress(fullText);
            if (blocks) {
              job.push('blocks', { blocks });
            }
          }
        },
        resolve: (result) => {
          if (turn.settled) return;
          turn.settled = true;
          const qa = typeof onComplete === 'function' ? onComplete(result) : null;
          job.finish({
            qa,
            usage: result.usage,
            text: result.text,
            interrupted: result.interrupted,
            conversationId: result.conversationId,
            deniedActions: result.deniedActions,
          });
          resolve({ ok: true, ...result, qa });
        },
        reject: (err) => {
          if (turn.settled) return;
          turn.settled = true;
          const qa = typeof onError === 'function' ? onError(err) : null;
          job.fail({
            code: err?.code || 'upstream_error',
            message: err?.message || 'Turn failed',
            qa,
            deniedActions: err?.deniedActions || [],
          });
          resolve({ ok: false, error: err, qa });
        },
      };

      job.stopFn = () => {
        if (turn.settled) return false;
        turn.interrupted = true;
        // Preserve conversationId on slot before killing child so next turn resumes via --resume
        if (slot.activeTurn === turn) {
          slot.dead = true;
          try {
            slot.child.kill();
          } catch {
            // ignore
          }
          // Ensure immediate resolution even if close event is delayed
          setTimeout(() => {
            if (!turn.settled) {
              turn.resolve({
                text: turn.text,
                usage: turn.stepUsage,
                conversationId: slot.conversationId,
                deniedActions: turn.deniedActions,
                interrupted: true,
              });
            }
          }, 250);
          return true;
        }
        const qIdx = slot.queue.indexOf(turn);
        if (qIdx >= 0) {
          slot.queue.splice(qIdx, 1);
          turn.resolve({
            text: '',
            usage: null,
            conversationId: slot.conversationId,
            deniedActions: [],
            interrupted: true,
          });
          return true;
        }
        return false;
      };

      if (slot.busy) {
        slot.queue.push(turn);
      } else {
        this._startTurnOnSlot(slot, turn);
      }
    });

    return { job, promise };
  }

  stopJob(jobId) {
    const job = this.getJob(jobId);
    if (!job) return { ok: false, found: false, interrupted: false };
    if (job.done) return { ok: true, found: true, interrupted: job.interrupted };
    const interrupted = typeof job.stopFn === 'function' ? job.stopFn() : false;
    return { ok: true, found: true, interrupted };
  }

  /**
   * Run a single isolated turn (used for background prepareTopic) and terminate child immediately on completion.
   */
  runOneShot({
    prompt,
    modelId = DEFAULT_MODEL,
    cwd = process.cwd(),
    extraAddDirs = [],
    allowReadTools = false,
    timeoutMs = 90000,
  } = {}) {
    const canRead = Boolean(allowReadTools);
    const existingDirs = canRead
      ? (Array.isArray(extraAddDirs) ? extraAddDirs : []).filter((d) => {
          try {
            return d && fs.existsSync(d);
          } catch {
            return false;
          }
        })
      : [];
    const archiveDirToPass =
      canRead && this.learnArchiveDir && fs.existsSync(this.learnArchiveDir) ? this.learnArchiveDir : '';
    const args = buildAgySpawnArgs({
      modelId,
      learnArchiveDir: archiveDirToPass,
      extraAddDirs: existingDirs,
      allowReadTools: canRead,
    });

    const child = this.spawnImpl(this.agyBin, args, {
      cwd: cwd && fs.existsSync(cwd) ? cwd : process.cwd(),
      env: { ...process.env, AGY_LEARN_SILENT: '1' },
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
    });

    this.oneShots.add(child);

    return new Promise((resolve) => {
      let text = '';
      let stderr = '';
      let settled = false;
      let conversationId = '';

      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.oneShots.delete(child);
        try {
          child.stdin.end();
        } catch {
          // ignore
        }
        try {
          child.kill();
        } catch {
          // ignore
        }
        resolve(result);
      };

      const timer = setTimeout(() => {
        finish({ ok: false, error: 'timeout', message: 'One-shot timed out', text, conversationId });
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();

      child.stdin.on('error', () => {});
      child.stderr.on('data', (chunk) => {
        stderr = (stderr + Buffer.from(chunk).toString('utf8')).slice(-4000);
      });

      const rl = readline.createInterface({ input: child.stdout });
      rl.on('line', (line) => {
        const parsed = parseAgyEventLine(line);
        if (!parsed) return;
        if (parsed.kind === 'init' && parsed.conversationId) {
          conversationId = parsed.conversationId;
        } else if (parsed.kind === 'step_update' && parsed.stepType === 'agent_response') {
          if (parsed.textDelta) text += parsed.textDelta;
          else if (parsed.status === 'DONE' && !text && parsed.fullText) text += parsed.fullText;
        } else if (parsed.kind === 'result') {
          if (parsed.isError) {
            finish({ ok: false, error: classifyErrorCode(parsed.errorMessage), message: parsed.errorMessage, text, conversationId });
          } else {
            finish({ ok: true, text: text || parsed.responseText || '', usage: parsed.usage, conversationId });
          }
        }
      });

      child.on('error', (err) => {
        finish({ ok: false, error: err?.code === 'ENOENT' ? 'no_cli' : 'upstream_error', message: err?.message || 'spawn error', text, conversationId });
      });

      child.on('close', () => {
        rl.close();
        if (!settled) {
          finish(text ? { ok: true, text, conversationId } : { ok: false, error: classifyErrorCode(stderr), message: stderr.trim(), text, conversationId });
        }
      });

      try {
        child.stdin.write(formatUserTurnNdjson(prompt, { prependSilent: true }), 'utf8');
      } catch (err) {
        finish({ ok: false, error: 'upstream_error', message: err?.message || 'stdin write error', text, conversationId });
      }
    });
  }

  killBySlug(slug) {
    const prefix = `topic:${slug}:`;
    for (const [key, slot] of this.sessions.entries()) {
      if (key.startsWith(prefix)) {
        slot.dead = true;
        try {
          slot.child.kill();
        } catch {
          // ignore
        }
        this.sessions.delete(key);
      }
    }
    for (const job of this.jobs.values()) {
      if (job.slug === slug && !job.done && typeof job.stopFn === 'function') {
        job.stopFn();
      }
    }
  }

  _cleanup() {
    const now = Date.now();
    for (const [key, slot] of this.sessions.entries()) {
      if (!slot.busy && now - slot.lastUsedAt > this.idleTimeoutMs) {
        slot.dead = true;
        try {
          slot.child.kill();
        } catch {
          // ignore
        }
        this.sessions.delete(key);
      }
    }
    for (const [jobId, job] of this.jobs.entries()) {
      if (job.done && job.finishedAt && now - job.finishedAt > this.jobRetentionMs) {
        this.jobs.delete(jobId);
      }
    }
  }

  closeAll() {
    clearInterval(this._gcTimer);
    for (const slot of this.sessions.values()) {
      slot.dead = true;
      try {
        slot.child.kill();
      } catch {
        // ignore
      }
    }
    this.sessions.clear();
    for (const child of this.oneShots) {
      try {
        child.kill();
      } catch {
        // ignore
      }
    }
    this.oneShots.clear();
  }
}
