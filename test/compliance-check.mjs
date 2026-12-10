import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createDaemon } from '../src/daemon.mjs';
import { defaultArchiveDir, loadLearnArchive } from '../src/learn-archive.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '..');
const LEARN_SKILL_PATH = path.join(os.homedir(), '.gemini', 'config', 'skills', 'learn', 'SKILL.md');

// Build banned font regexes dynamically so this audit file itself contains no literal banned font names.
const BANNED_FONT_PATTERNS = [
  ['Micro', 'soft\\s+YaHei(?:\\s+UI)?'],
  ['微软', '雅黑'],
  ['Ping', 'Fang\\s+SC'],
  ['Hira', 'gino\\s+Sans\\s+GB'],
  ['ST', 'Song'],
  ['ST', 'Zhongsong'],
  ['Song', 'ti\\s+SC'],
  ['Sim', 'Sun'],
  ['Sim', 'Hei'],
  ['Fang', 'Song'],
  ['Kai', 'Ti'],
  ['Deng', 'Xian'],
  ['华', '文[\\u4e00-\\u9fa5A-Za-z]+'],
  ['方', '正[\\u4e00-\\u9fa5A-Za-z]+'],
  ['汉', '仪[\\u4e00-\\u9fa5A-Za-z]+'],
  ['Bahn', 'schrift'],
  ['Con', 'solas'],
  ['Se', 'goe\\s+UI'],
  ['\\bAr', 'ial\\b'],
  ['Hel', 'vetica(?:\\s+Neue)?'],
  ['Times\\s+New\\s+Ro', 'man'],
  ['Cam', 'bria'],
  ['Geor', 'gia'],
  ['DIN\\s+Alter', 'nate'],
  ['\\bSF\\s+P', 'ro\\b'],
  ['\\bSF\\s+M', 'ono\\b'],
  ['\\bMen', 'lo\\b'],
  ['\\bMon', 'aco\\b'],
  ['ms', 'yh(?:bd)?\\.ttc'],
  ['sim', 'sun\\.ttc'],
  ['st', 'song\\.ttf'],
  ['ar', 'ial\\.ttf'],
  ['bahn', 'schrift\\.ttf'],
  ['con', 'solab\\.ttf'],
].map(([a, b]) => new RegExp(a + b, 'i'));

const EXTERNAL_CDN_RE =
  /https?:\/\/(?:cdn\.|unpkg\.com|cdnjs\.|fonts\.googleapis\.com|fonts\.gstatic\.com|esm\.sh|cdn\.jsdelivr\.net|ajax\.googleapis\.com)/i;

const SKIP_DIRS = new Set(['.git', 'node_modules', '_deleted', '_backup']);
const TEXT_EXTS = new Set(['.mjs', '.js', '.css', '.html', '.json', '.md', '.ps1', '.vbs', '.svg', '.txt']);

function collectFiles(rootDir) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (TEXT_EXTS.has(ext) || entry.name.endsWith('LICENSE')) out.push(full);
      }
    }
  };
  walk(rootDir);
  return out;
}

function runFontAndCdnAudit() {
  const files = collectFiles(PROJECT_ROOT);
  if (fs.existsSync(LEARN_SKILL_PATH)) files.push(LEARN_SKILL_PATH);

  const fontHits = [];
  const cdnHits = [];

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8');
    const lines = content.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const re of BANNED_FONT_PATTERNS) {
        const m = re.exec(line);
        if (m) {
          fontHits.push({ file, line: i + 1, match: m[0], snippet: line.trim().slice(0, 140) });
        }
      }
      if (EXTERNAL_CDN_RE.test(line) && !file.endsWith('compliance-check.mjs')) {
        cdnHits.push({ file, line: i + 1, snippet: line.trim().slice(0, 140) });
      }
    }

    // Strict check in web/: no external http(s) URLs in HTML/CSS/JS except SVG XMLNS
    if (file.startsWith(path.join(PROJECT_ROOT, 'web') + path.sep)) {
      const urlRe = /https?:\/\/[^\s"'`)<>]+/gi;
      for (let i = 0; i < lines.length; i++) {
        let m;
        while ((m = urlRe.exec(lines[i])) !== null) {
          const u = m[0];
          if (u === 'http://www.w3.org/2000/svg' || /^http:\/\/127\.0\.0\.1(?::\d+)?/.test(u)) continue;
          cdnHits.push({ file, line: i + 1, snippet: `Unexpected external URL in web/: ${u}` });
        }
      }
    }
  }

  return { scannedFiles: files.length, fontHits, cdnHits };
}

function findHeadlessBrowser() {
  const candidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return null;
}

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) copyDirRecursive(s, d);
    else if (entry.isFile()) fs.copyFileSync(s, d);
  }
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
    this.ws = null;
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', (err) => reject(err));
      ws.addEventListener('message', (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id && this.pending.has(msg.id)) {
          const { res, rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
          else res(msg.result);
        } else if (msg.method) {
          const cbs = this.listeners.get(msg.method) || [];
          for (const cb of cbs) cb(msg.params);
        }
      });
    });
  }

  on(method, cb) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(cb);
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { res: resolve, rej: reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) {
      throw new Error(`Eval error: ${r.exceptionDetails.text || JSON.stringify(r.exceptionDetails)}`);
    }
    return r.result?.value;
  }

  async screenshot(filePath) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, Buffer.from(data, 'base64'));
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

async function waitFor(fn, timeoutMs = 8000, intervalMs = 80) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const val = await fn();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw lastErr || new Error('waitFor timed out');
}

async function runBrowserCheck() {
  const browserExe = findHeadlessBrowser();
  assert.ok(browserExe, 'Headless Edge/Chrome executable not found');

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-learn-browser-check-'));
  const tmpData = path.join(tmpRoot, 'data');
  const tmpArchive = path.join(tmpRoot, 'archive');
  const browserProfile = path.join(tmpRoot, 'edge-profile');
  copyDirRecursive(defaultArchiveDir(), tmpArchive);

  const archiveSnapshot = loadLearnArchive(tmpArchive);
  const expectedPendingCards = archiveSnapshot.totalCardsCount - archiveSnapshot.unlockedCardsCount;
  assert.ok(
    archiveSnapshot.totalCardsCount >= 48,
    `Archive expected >= 48 total cards, got ${archiveSnapshot.totalCardsCount}`
  );
  assert.ok(
    expectedPendingCards >= 48,
    `Archive expected >= 48 pending cards, got ${expectedPendingCards}`
  );

  const daemon = createDaemon({
    port: 0,
    dataDir: tmpData,
    archiveDir: tmpArchive,
    enablePrepareTopic: false,
    runner: {
      isAvailable: () => true,
      listModels: async () => [{ id: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon (Medium)' }],
      isSessionWarm: () => false,
      getJob: () => null,
      stopJob: () => ({ ok: false, found: false }),
      killBySlug: () => {},
      startTurn: () => ({ job: null, promise: Promise.resolve() }),
    },
  });

  // Seed realistic sample topic with single-SVG steps + data-detail + instance (filePath) + quiz + retell_diff
  const topic = daemon.store.createTopic({
    q: '单实例守护进程与侧边栏是怎么配合的？',
    title: '守护进程与侧边栏双栖架构',
    scope: '演示分步翻页 SVG、双层细节开关、10 秒小题与复述双图纠偏',
    mode: 'card',
    cardRef: {
      id: 'N4',
      cardId: 'N4',
      batchFile: '2026-11-28-plugins-changelog.md',
      title: '避坑 #1890（4× 扣费）',
      plugin: 'agy-dart',
    },
    preparing: false,
  });

  const stepSvg = [
    '<svg viewBox="0 0 600 320">',
    '<defs><marker id="arr" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto"><path d="M0 0 L10 5 L0 10 z" style="fill:var(--ink-2)"/></marker></defs>',
    '<g data-step="1">',
    '<rect x="20" y="50" width="160" height="72" rx="10" style="fill:var(--sheet);stroke:var(--accent);stroke-width:2"/>',
    '<text x="100" y="90" text-anchor="middle" font-size="15" style="fill:var(--ink)">浏览器 / 侧边栏</text>',
    '<g data-detail="1"><text x="100" y="112" text-anchor="middle" font-size="12" style="fill:var(--ink-3)">sidecars/panel/server.mjs</text></g>',
    '</g>',
    '<g data-say="1"><text x="20" y="34" font-size="15" style="fill:var(--ink)">第一步：界面先向本机回环地址发请求</text></g>',
    '<g data-step="2">',
    '<line x1="180" y1="86" x2="250" y2="86" style="stroke:var(--accent);stroke-width:2" marker-end="url(#arr)"/>',
    '<rect x="255" y="50" width="165" height="72" rx="10" style="fill:var(--accent-soft);stroke:var(--accent);stroke-width:2"/>',
    '<text x="337" y="90" text-anchor="middle" font-size="15" style="fill:var(--ink)">守护进程 4719</text>',
    '</g>',
    '<g data-step="2-2"><rect x="251" y="46" width="173" height="80" rx="12" fill="none" style="stroke:var(--marker);stroke-width:4"/></g>',
    '<g data-say="2"><text x="240" y="154" font-size="15" style="fill:var(--ink)">第二步：单实例守护服务统一管会话和写盘</text></g>',
    '<g data-step="3">',
    '<rect x="445" y="50" width="135" height="72" rx="10" style="fill:var(--ok-soft);stroke:var(--ok);stroke-width:2"/>',
    '<text x="512" y="90" text-anchor="middle" font-size="15" style="fill:var(--ink)">只读 agy 引擎</text>',
    '</g>',
    '<g data-say="3"><text x="320" y="210" font-size="15" style="fill:var(--ink)">第三步：AI 只读思考，绝不越权改文件</text></g>',
    '</svg>',
  ].join('');

  const qaMain = daemon.store.saveQA(topic.slug, {
    id: 'qa-sample-main',
    q: '浏览器和 Antigravity 侧边栏为什么共用同一个守护进程？',
    thread: '',
    mode: 'card',
    blocks: [
      { t: 'text', md: '核心规律：把本地核心引擎拆成单实例守护进程，关掉 Antigravity 也不会中断浏览器学习。' },
      {
        t: 'view',
        kind: 'steps',
        title: '双栖共享单实例守护架构',
        alt: '左侧双入口，中间 4719 守护进程，右侧只读 agy 引擎',
        steps: [
          { say: '界面向本机回环地址发请求' },
          { say: '单实例守护服务统一管会话和写盘' },
          { say: 'AI 只读思考，绝不越权改文件' },
        ],
        svg: stepSvg,
      },
      {
        t: 'view',
        kind: 'instance',
        title: '守护进程只读拦截配置',
        filePath: 'e:/work/agy-learn/src/agy-runner.mjs',
        lang: 'js',
        code: "permissions: {\n  deny: ['command(*)', 'write_file(*)']\n}",
        marks: [{ line: 2, note: '必须带括号 (*)，裸写工具名会被忽略' }],
      },
      {
        t: 'quiz',
        question: '如果关闭了 Antigravity 客户端，独立浏览器里正在学的页面会立刻断掉吗？',
        choices: ['A. 会断掉，因为网页服务嵌在侧边栏进程里', 'B. 不会断掉，因为独立守护进程在 127.0.0.1:4719 独立常驻', 'C. 需要重新配 API Key 才能继续'],
        hints: [
          'R0: 回想图中中间那个方块叫什么',
          'R1: 想想侧边栏代理和核心服务是不是同一个进程',
          'R2: 缩小到 A 和 B，看看谁持有 HTTP 端口',
          'R3: 关键词是「单实例守护进程」',
          'R4: Sidecar 只负责转发，守护进程独立于 Antigravity 存活',
          'R5: 选 B，因为守护进程独立常驻在 4719 端口',
        ],
        concept: '单实例本地守护服务',
      },
    ],
  });

  daemon.store.saveQA(topic.slug, {
    id: 'qa-sample-retell',
    q: '我觉得侧边栏直接连大模型，然后网页自己也连一份大模型',
    thread: 'rt-sample-1',
    retell: { qa: qaMain.id },
    mode: 'retell',
    blocks: [
      { t: 'text', md: '你记住了有两个入口，但漏掉了中间统一管会话和写盘的单实例守护进程。' },
      {
        t: 'view',
        kind: 'retell_diff',
        userTitle: '你讲的模型',
        fixedTitle: '单实例守护双栖架构',
        userSvg:
          '<svg viewBox="0 0 560 220"><rect x="20" y="30" width="160" height="60" rx="8" style="fill:var(--sheet);stroke:var(--ink-3)"/><text x="100" y="65" text-anchor="middle" font-size="14" style="fill:var(--ink)">侧边栏与网页各自直连</text><rect x="210" y="30" width="140" height="60" rx="8" fill="none" stroke-dasharray="6 4" style="stroke:var(--r-contrast);stroke-width:2"/><text x="280" y="65" text-anchor="middle" font-size="13" style="fill:var(--r-contrast)">漏掉：守护进程</text></svg>',
        fixedSvg:
          '<svg viewBox="0 0 560 220"><rect x="20" y="30" width="160" height="60" rx="8" style="fill:var(--sheet);stroke:var(--ink-3)"/><text x="100" y="65" text-anchor="middle" font-size="14" style="fill:var(--ink)">双入口统一请求</text><rect x="210" y="30" width="150" height="60" rx="8" style="fill:var(--marker);stroke:var(--accent);stroke-width:2"/><text x="285" y="65" text-anchor="middle" font-size="14" style="fill:var(--marker-ink)">单实例守护 4719</text></svg>',
        allCorrect: false,
        summary: '补上中间单实例守护层，避免双进程端口冲突并共享会话池。',
        kept: new Date().toISOString(),
        keptFixed: new Date().toISOString(),
      },
    ],
  });

  const info = await daemon.start();
  let browserProc = null;
  let cdp = null;

  try {
    browserProc = spawn(
      browserExe,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        '--remote-debugging-port=0',
        `--user-data-dir=${browserProfile}`,
        'about:blank',
      ],
      { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true }
    );

    let stderrText = '';
    const wsUrl = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Edge CDP startup timeout. stderr=${stderrText}`)), 15000);
      browserProc.stderr.on('data', (chunk) => {
        stderrText += chunk.toString('utf8');
        const m = /DevTools listening on (ws:\/\/[^\s]+)/.exec(stderrText);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      browserProc.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Edge exited early (${code}): ${stderrText}`));
      });
    });

    const cdpPort = new URL(wsUrl).port;
    const targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
    const pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    assert.ok(pageTarget, 'No CDP page target found');

    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();

    const consoleErrors = [];
    const pageExceptions = [];
    const failedRequests = [];
    const reqUrls = new Map();

    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') {
        const text = (p.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        consoleErrors.push(text);
      }
    });
    cdp.on('Runtime.exceptionThrown', (p) => {
      pageExceptions.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'Unknown exception');
    });
    cdp.on('Log.entryAdded', (p) => {
      if (p.entry?.level === 'error') {
        consoleErrors.push(`[Log] ${p.entry.text} (${p.entry.url || ''})`);
      }
    });
    cdp.on('Network.requestWillBeSent', (p) => {
      reqUrls.set(p.requestId, p.request?.url || '');
    });
    cdp.on('Network.responseReceived', (p) => {
      if (p.response && p.response.status >= 400) {
        failedRequests.push(`${p.response.status} ${p.response.url}`);
      }
    });
    cdp.on('Network.loadingFailed', (p) => {
      if (!p.canceled) {
        failedRequests.push(`FAILED ${reqUrls.get(p.requestId) || p.requestId}: ${p.errorText}`);
      }
    });

    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });

    await cdp.send('Page.navigate', { url: `${info.baseUrl}/` });

    // Wait for Home Cockpit to load real archive pending cards
    await waitFor(async () => {
      const count = await cdp.eval(`document.querySelectorAll('#archive-cockpit .change-card').length`);
      return count === expectedPendingCards;
    });

    const homeCheck = await cdp.eval(`(() => {
      const skills = document.querySelectorAll('#archive-cockpit .skill-item').length;
      const reviews = document.querySelectorAll('#archive-cockpit .review-card').length;
      const cards = document.querySelectorAll('#archive-cockpit .change-card').length;
      const modelsVisible = !document.getElementById('models-section').hidden;
      const topicsCount = document.querySelectorAll('#topics-list .topic-card').length;
      const bodyFont = getComputedStyle(document.body).fontFamily;
      const bodyBg = getComputedStyle(document.body).backgroundColor;
      const palette = document.documentElement.getAttribute('data-palette');
      const paletteBtn = document.getElementById('btn-palette');
      const palettePressed = paletteBtn ? paletteBtn.getAttribute('aria-pressed') : null;
      const paletteTitle = paletteBtn ? paletteBtn.getAttribute('title') : null;
      const macaronIco = document.getElementById('palette-ico-macaron');
      const sakuraIco = document.getElementById('palette-ico-sakura');
      const classicIco = document.getElementById('palette-ico-classic');
      const macaronIconVisible = Boolean(macaronIco && !macaronIco.hasAttribute('hidden') && getComputedStyle(macaronIco).display !== 'none');
      const sakuraIconHidden = Boolean(sakuraIco && sakuraIco.hasAttribute('hidden') && getComputedStyle(sakuraIco).display === 'none');
      const classicIconHidden = Boolean(classicIco && classicIco.hasAttribute('hidden') && getComputedStyle(classicIco).display === 'none');
      const overflowX = document.documentElement.scrollWidth > document.documentElement.clientWidth;
      return {
        skills,
        reviews,
        cards,
        modelsVisible,
        topicsCount,
        bodyFont,
        bodyBg,
        palette,
        palettePressed,
        paletteTitle,
        macaronIconVisible,
        sakuraIconHidden,
        classicIconHidden,
        overflowX,
      };
    })()`);

    assert.equal(homeCheck.cards, expectedPendingCards, `Home expected ${expectedPendingCards} change cards, got ${homeCheck.cards}`);
    assert.equal(homeCheck.skills, 6, `Home expected 6 skills, got ${homeCheck.skills}`);
    assert.equal(homeCheck.reviews, 3, `Home expected 3 review items, got ${homeCheck.reviews}`);
    assert.equal(homeCheck.modelsVisible, true, 'Mind models section should be visible');
    assert.equal(homeCheck.topicsCount, 1, 'Seeded sample topic should be visible');
    assert.match(homeCheck.bodyFont, /Source Han Sans CN/i);
    assert.equal(homeCheck.palette, 'macaron', 'Default data-palette must be macaron');
    assert.equal(homeCheck.palettePressed, 'true', '#btn-palette aria-pressed should default to true');
    assert.equal(homeCheck.paletteTitle, '当前：马卡龙配色（点此切换至樱花粉雪）');
    assert.equal(homeCheck.macaronIconVisible, true, '#palette-ico-macaron should be visible in macaron mode');
    assert.equal(homeCheck.sakuraIconHidden, true, '#palette-ico-sakura should be hidden in macaron mode');
    assert.equal(homeCheck.classicIconHidden, true, '#palette-ico-classic should be hidden in macaron mode');
    assert.equal(homeCheck.bodyBg, 'rgb(244, 244, 240)', 'Macaron light body background should be #F4F4F0');
    assert.equal(homeCheck.overflowX, false, 'Home desktop should have zero horizontal overflow');

    // Toggle palette 3-way cycle:
    // macaron -> sakura (light + dark + reload) -> classic (light + reload anti-FOUC) -> macaron
    await cdp.eval(`document.getElementById('btn-palette').click()`);
    const sakuraCheck = await cdp.eval(`(() => {
      const btn = document.getElementById('btn-palette');
      const macaronIco = document.getElementById('palette-ico-macaron');
      const sakuraIco = document.getElementById('palette-ico-sakura');
      const classicIco = document.getElementById('palette-ico-classic');
      return {
        palette: document.documentElement.getAttribute('data-palette'),
        stored: localStorage.getItem('agy-learn-palette'),
        pressed: btn.getAttribute('aria-pressed'),
        title: btn.getAttribute('title'),
        macaronHidden: Boolean(macaronIco && macaronIco.hasAttribute('hidden') && getComputedStyle(macaronIco).display === 'none'),
        sakuraVisible: Boolean(sakuraIco && !sakuraIco.hasAttribute('hidden') && getComputedStyle(sakuraIco).display !== 'none'),
        classicHidden: Boolean(classicIco && classicIco.hasAttribute('hidden') && getComputedStyle(classicIco).display === 'none'),
        bodyBg: getComputedStyle(document.body).backgroundColor,
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    })()`);
    assert.equal(sakuraCheck.palette, 'sakura', 'First #btn-palette click must switch to sakura');
    assert.equal(sakuraCheck.stored, 'sakura', 'Sakura palette must persist to localStorage');
    assert.equal(sakuraCheck.pressed, 'true', '#btn-palette aria-pressed should be true in sakura mode');
    assert.equal(sakuraCheck.title, '当前：樱花粉雪配色（点此切回经典）');
    assert.equal(sakuraCheck.macaronHidden, true, '#palette-ico-macaron should be hidden in sakura mode');
    assert.equal(sakuraCheck.sakuraVisible, true, '#palette-ico-sakura should be visible in sakura mode');
    assert.equal(sakuraCheck.classicHidden, true, '#palette-ico-classic should be hidden in sakura mode');
    assert.equal(sakuraCheck.bodyBg, 'rgb(255, 245, 248)', 'Sakura light body background should be #FFF5F8');
    assert.equal(sakuraCheck.overflowX, false, 'Sakura light desktop should have zero horizontal overflow');

    // Verify orthogonal dark mode under sakura, then restore light mode
    await cdp.eval(`(() => {
      document.getElementById('btn-theme').click();
      document.getElementById('btn-theme').click();
    })()`);
    const sakuraDarkCheck = await cdp.eval(`(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      palette: document.documentElement.getAttribute('data-palette'),
      bodyBg: getComputedStyle(document.body).backgroundColor,
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    }))()`);
    assert.equal(sakuraDarkCheck.theme, 'dark', 'Theme toggle should switch sakura to dark mode');
    assert.equal(sakuraDarkCheck.palette, 'sakura', 'Switching to dark mode must keep data-palette=sakura');
    assert.equal(sakuraDarkCheck.bodyBg, 'rgb(26, 14, 20)', 'Sakura dark body background should be #1A0E14');
    assert.equal(sakuraDarkCheck.overflowX, false, 'Sakura dark desktop should have zero horizontal overflow');
    await cdp.eval(`document.getElementById('btn-theme').click()`);
    const sakuraBackLight = await cdp.eval(`(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      bodyBg: getComputedStyle(document.body).backgroundColor,
    }))()`);
    assert.equal(sakuraBackLight.theme, 'light', 'Third theme click should cycle sakura back to auto/light');
    assert.equal(sakuraBackLight.bodyBg, 'rgb(255, 245, 248)', 'Sakura should restore light background #FFF5F8');

    // Reload in sakura to verify anti-FOUC persistence for sakura as well
    await cdp.send('Page.reload', { ignoreCache: true });
    await waitFor(async () => {
      const count = await cdp.eval(`document.querySelectorAll('#archive-cockpit .change-card').length`);
      return count === expectedPendingCards;
    });
    const reloadedSakura = await cdp.eval(`(() => {
      const sakuraIco = document.getElementById('palette-ico-sakura');
      return {
        palette: document.documentElement.getAttribute('data-palette'),
        stored: localStorage.getItem('agy-learn-palette'),
        pressed: document.getElementById('btn-palette').getAttribute('aria-pressed'),
        sakuraVisible: Boolean(sakuraIco && !sakuraIco.hasAttribute('hidden') && getComputedStyle(sakuraIco).display !== 'none'),
        bodyBg: getComputedStyle(document.body).backgroundColor,
      };
    })()`);
    assert.equal(reloadedSakura.palette, 'sakura', 'Reload must preserve sakura palette from localStorage');
    assert.equal(reloadedSakura.stored, 'sakura');
    assert.equal(reloadedSakura.pressed, 'true');
    assert.equal(reloadedSakura.sakuraVisible, true, '#palette-ico-sakura should remain visible after reload');
    assert.equal(reloadedSakura.bodyBg, 'rgb(255, 245, 248)');

    // Second click: sakura -> classic (persist in localStorage) -> reload -> verify anti-FOUC
    await cdp.eval(`document.getElementById('btn-palette').click()`);
    const classicCheck = await cdp.eval(`(() => {
      const btn = document.getElementById('btn-palette');
      const macaronIco = document.getElementById('palette-ico-macaron');
      const sakuraIco = document.getElementById('palette-ico-sakura');
      const classicIco = document.getElementById('palette-ico-classic');
      return {
        palette: document.documentElement.getAttribute('data-palette'),
        stored: localStorage.getItem('agy-learn-palette'),
        pressed: btn.getAttribute('aria-pressed'),
        title: btn.getAttribute('title'),
        macaronHidden: Boolean(macaronIco && macaronIco.hasAttribute('hidden') && getComputedStyle(macaronIco).display === 'none'),
        sakuraHidden: Boolean(sakuraIco && sakuraIco.hasAttribute('hidden') && getComputedStyle(sakuraIco).display === 'none'),
        classicVisible: Boolean(classicIco && !classicIco.hasAttribute('hidden') && getComputedStyle(classicIco).display !== 'none'),
        bodyBg: getComputedStyle(document.body).backgroundColor,
        overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      };
    })()`);
    assert.equal(classicCheck.palette, 'classic', 'Second #btn-palette click must switch from sakura to classic');
    assert.equal(classicCheck.stored, 'classic', 'Classic palette must persist to localStorage');
    assert.equal(classicCheck.pressed, 'false', '#btn-palette aria-pressed should be false in classic mode');
    assert.equal(classicCheck.title, '当前：经典编辑风配色（点此切回马卡龙）');
    assert.equal(classicCheck.macaronHidden, true, '#palette-ico-macaron should be hidden in classic mode');
    assert.equal(classicCheck.sakuraHidden, true, '#palette-ico-sakura should be hidden in classic mode');
    assert.equal(classicCheck.classicVisible, true, '#palette-ico-classic should be visible in classic mode');
    assert.equal(classicCheck.bodyBg, 'rgb(250, 249, 245)', 'Classic light body background should be #FAF9F5');
    assert.equal(classicCheck.overflowX, false, 'Classic desktop should have zero horizontal overflow');

    await cdp.send('Page.reload', { ignoreCache: true });
    await waitFor(async () => {
      const count = await cdp.eval(`document.querySelectorAll('#archive-cockpit .change-card').length`);
      return count === expectedPendingCards;
    });
    const reloadedPalette = await cdp.eval(`(() => ({
      palette: document.documentElement.getAttribute('data-palette'),
      stored: localStorage.getItem('agy-learn-palette'),
      pressed: document.getElementById('btn-palette').getAttribute('aria-pressed'),
    }))()`);
    assert.equal(reloadedPalette.palette, 'classic', 'Reload must preserve classic palette from localStorage');
    assert.equal(reloadedPalette.stored, 'classic');
    assert.equal(reloadedPalette.pressed, 'false');

    // Third click: classic -> macaron
    await cdp.eval(`document.getElementById('btn-palette').click()`);
    const restoredMacaron = await cdp.eval(`(() => ({
      palette: document.documentElement.getAttribute('data-palette'),
      stored: localStorage.getItem('agy-learn-palette'),
      pressed: document.getElementById('btn-palette').getAttribute('aria-pressed'),
      bodyBg: getComputedStyle(document.body).backgroundColor,
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    }))()`);
    assert.equal(restoredMacaron.palette, 'macaron', 'Third click must restore macaron palette');
    assert.equal(restoredMacaron.stored, 'macaron', 'Restored macaron palette must persist to localStorage');
    assert.equal(restoredMacaron.pressed, 'true');
    assert.equal(restoredMacaron.bodyBg, 'rgb(244, 244, 240)');
    assert.equal(restoredMacaron.overflowX, false, 'Restored macaron desktop should have zero horizontal overflow');

    // Verify cross-tab storage event sync across all 3 palettes
    const storageSync = await cdp.eval(`(() => {
      const states = [];
      for (const val of ['sakura', 'classic', 'macaron']) {
        window.dispatchEvent(new StorageEvent('storage', { key: 'agy-learn-palette', newValue: val }));
        states.push({
          expected: val,
          palette: document.documentElement.getAttribute('data-palette'),
          pressed: document.getElementById('btn-palette').getAttribute('aria-pressed'),
        });
      }
      return states;
    })()`);
    assert.deepEqual(storageSync, [
      { expected: 'sakura', palette: 'sakura', pressed: 'true' },
      { expected: 'classic', palette: 'classic', pressed: 'false' },
      { expected: 'macaron', palette: 'macaron', pressed: 'true' },
    ], 'Cross-tab storage event must sync sakura/classic/macaron');

    // Verify orthogonal data-theme dark toggle preserves data-palette="macaron", then restore auto
    await cdp.eval(`(() => {
      document.getElementById('btn-theme').click();
      document.getElementById('btn-theme').click();
    })()`);
    const macaronDarkCheck = await cdp.eval(`(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      palette: document.documentElement.getAttribute('data-palette'),
      bodyBg: getComputedStyle(document.body).backgroundColor,
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    }))()`);
    assert.equal(macaronDarkCheck.theme, 'dark', 'Theme toggle should switch to dark mode');
    assert.equal(macaronDarkCheck.palette, 'macaron', 'Switching to dark mode must keep data-palette=macaron');
    assert.equal(macaronDarkCheck.bodyBg, 'rgb(15, 17, 22)', 'Macaron dark body background should be #0F1116');
    assert.equal(macaronDarkCheck.overflowX, false, 'Macaron dark desktop should have zero horizontal overflow');
    await cdp.eval(`document.getElementById('btn-theme').click()`);
    const themeBackLight = await cdp.eval(`document.documentElement.getAttribute('data-theme')`);
    assert.equal(themeBackLight, 'light', 'Third theme click should cycle back to auto/light');

    // Test filter tab (2026-11-28 -> 13 cards, then back to all -> expectedPendingCards)
    await cdp.eval(`document.querySelector('[data-filter-batch="2026-11-28"]').click()`);
    const batch28Count = await cdp.eval(`document.querySelectorAll('#archive-cockpit .change-card').length`);
    assert.equal(batch28Count, 13, `Expected 13 cards for 2026-11-28 batch, got ${batch28Count}`);
    await cdp.eval(`document.querySelector('[data-filter-batch="all"]').click()`);

    const shotDir = process.env.AGY_LEARN_SCREENSHOT_DIR || '';
    const screenshots = [];
    if (shotDir) {
      const p = path.join(shotDir, 'home-desktop.png');
      await cdp.screenshot(p);
      screenshots.push({ path: p, desc: `Home Cockpit (1440x900) Macaron Light with ${expectedPendingCards} cards, 6 skills, and Mind Models` });
    }

    // Open Study Page for seeded topic
    await cdp.eval(`document.querySelector('[data-open-topic="${topic.slug}"]').click()`);
    await waitFor(async () => {
      return await cdp.eval(`!document.getElementById('study-view').hidden && Boolean(document.querySelector('.st'))`);
    });

    // Test single-SVG step pagination (.st-off / .st-said) & dual-layer [data-detail] toggle & instance anchor & quiz R0-R5
    const step1 = await cdp.eval(`(() => {
      const st = document.querySelector('.st');
      const s2Off = st.querySelector('[data-step="2"]').classList.contains('st-off');
      const say1Said = st.querySelector('[data-say="1"]').classList.contains('st-said');
      const detailEl = document.querySelector('[data-detail="1"]');
      const detailDisplayBefore = getComputedStyle(detailEl).display;
      const detailBtn = document.querySelector('[data-detail-toggle]');
      const instanceAnchorCount = document.querySelectorAll('.v-instance .in-filebar .anchor-link').length;
      return { s2Off, say1Said, detailDisplayBefore, detailBtnHidden: detailBtn ? detailBtn.hidden : true, instanceAnchorCount };
    })()`);

    assert.equal(step1.s2Off, true, 'Step 2 element should start hidden (.st-off)');
    assert.equal(step1.say1Said, false, 'Step 1 narration should NOT start dimmed');
    assert.equal(step1.detailDisplayBefore, 'none', '[data-detail="1"] should be hidden by default');
    assert.equal(step1.detailBtnHidden, false, 'Detail toggle button should be visible when SVG has [data-detail]');

    // Click Next step -> step 2 (wait 420ms for 0.3s opacity transition to settle)
    await cdp.eval(`document.querySelector('.st [data-stmove="1"]').click()`);
    await new Promise((r) => setTimeout(r, 420));
    const step2 = await cdp.eval(`(() => {
      const st = document.querySelector('.st');
      return {
        counter: st.querySelector('.st-counter').textContent.trim(),
        s2Off: st.querySelector('[data-step="2"]').classList.contains('st-off'),
        s22Off: st.querySelector('[data-step="2-2"]').classList.contains('st-off'),
        say1Said: st.querySelector('[data-say="1"]').classList.contains('st-said'),
        say1Opacity: Number(getComputedStyle(st.querySelector('[data-say="1"]')).opacity),
      };
    })()`);
    assert.equal(step2.counter, '2 / 3');
    assert.equal(step2.s2Off, false, 'Step 2 should be visible on page 2');
    assert.equal(step2.s22Off, false, 'data-step="2-2" highlight ring should be visible on page 2');
    assert.equal(step2.say1Said, true, 'Step 1 narration should get .st-said on page 2');
    assert.ok(Math.abs(step2.say1Opacity - 0.28) < 0.05, `Expected .st-said opacity ~0.28, got ${step2.say1Opacity}`);

    // Click Next again -> step 3, check data-step="2-2" hides again, then Prev -> step 2
    await cdp.eval(`document.querySelector('.st [data-stmove="1"]').click()`);
    const s22OnStep3 = await cdp.eval(`document.querySelector('.st [data-step="2-2"]').classList.contains('st-off')`);
    assert.equal(s22OnStep3, true, 'data-step="2-2" highlight ring must turn off on step 3');
    await cdp.eval(`document.querySelector('.st [data-stmove="-1"]').click()`);

    // Toggle [data-detail] ON
    await cdp.eval(`document.querySelector('[data-detail-toggle]').click()`);
    const detailAfter = await cdp.eval(`getComputedStyle(document.querySelector('[data-detail="1"]')).display`);
    assert.notEqual(detailAfter, 'none', '[data-detail="1"] must reveal after clicking detail toggle');

    // Quiz R0-R5 hints + choice + confidence pill
    await cdp.eval(`(() => {
      document.querySelector('[data-quiz-choice][data-idx="1"]').click();
      document.querySelector('[data-quiz-conf][data-conf="有点把握"]').click();
      document.querySelector('[data-quiz-hint]').click();
      document.querySelector('[data-quiz-hint]').click();
    })()`);
    const quizState = await cdp.eval(`(() => ({
      selectedChoice: Boolean(document.querySelector('[data-quiz-choice][data-idx="1"].selected')),
      selectedConf: Boolean(document.querySelector('[data-quiz-conf][data-conf="有点把握"].selected')),
      hintsShown: document.querySelectorAll('.quiz-hint-item').length,
      submitDisabled: document.querySelector('[data-quiz-submit]').disabled,
    }))()`);
    assert.equal(quizState.selectedChoice, true);
    assert.equal(quizState.selectedConf, true);
    assert.equal(quizState.hintsShown, 2, 'Two progressive hints (R0, R1) should be revealed');
    assert.equal(quizState.submitDisabled, false);

    if (shotDir) {
      const p = path.join(shotDir, 'study-desktop.png');
      await cdp.screenshot(p);
      screenshots.push({ path: p, desc: 'Study Page (1440x900) with step SVG, revealed detail layer, and quiz R0-R1' });
    }

    // Retell page (dual SVGs rendered)
    await cdp.eval(`document.getElementById('btn-retells').click()`);
    await waitFor(async () => await cdp.eval(`document.querySelectorAll('.rt-card').length > 0`));
    await cdp.eval(`document.querySelector('.rt-card').click()`);
    await waitFor(async () => await cdp.eval(`Boolean(document.querySelector('.retell-diff-grid'))`));
    const retellCheck = await cdp.eval(`(() => ({
      userSvg: Boolean(document.querySelector('.retell-pane.user-pane svg')),
      fixedSvg: Boolean(document.querySelector('.retell-pane.fixed-pane svg')),
      overflowX: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    }))()`);
    assert.equal(retellCheck.userSvg, true, 'Retell userSvg must render');
    assert.equal(retellCheck.fixedSvg, true, 'Retell fixedSvg must render');
    assert.equal(retellCheck.overflowX, false, 'Retell desktop should have zero horizontal overflow');

    if (shotDir) {
      const p = path.join(shotDir, 'retell-desktop.png');
      await cdp.screenshot(p);
      screenshots.push({ path: p, desc: 'Retell Dual-SVG Diff Page (1440x900)' });
    }

    // Narrow Sidecar Aux Pane viewport (400x800) - check Retell, Study, and Home for zero horizontal overflow
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 400,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await new Promise((r) => setTimeout(r, 120));

    const narrowRetellOverflow = await cdp.eval(`(() => ({
      doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      scroll: document.getElementById('stream-scroll').scrollWidth - document.getElementById('stream-scroll').clientWidth,
    }))()`);

    await cdp.eval(`document.getElementById('btn-brand-root').click()`);
    await new Promise((r) => setTimeout(r, 120));
    const narrowStudyOverflow = await cdp.eval(`(() => ({
      doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      scroll: document.getElementById('stream-scroll').scrollWidth - document.getElementById('stream-scroll').clientWidth,
    }))()`);

    if (shotDir) {
      const p = path.join(shotDir, 'study-sidecar-400x800.png');
      await cdp.screenshot(p);
      screenshots.push({ path: p, desc: 'Narrow Sidecar Study Page (400x800)' });
    }

    await cdp.eval(`document.getElementById('btn-home').click()`);
    await waitFor(async () => await cdp.eval(`!document.getElementById('home-view').hidden`));
    await new Promise((r) => setTimeout(r, 150));
    const narrowHomeOverflow = await cdp.eval(`(() => {
      const topbar = document.getElementById('topbar');
      const pbtn = document.getElementById('btn-palette');
      const rect = pbtn ? pbtn.getBoundingClientRect() : { width: 0, height: 0 };
      return {
        doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
        home: document.getElementById('home-view').scrollWidth - document.getElementById('home-view').clientWidth,
        topbar: topbar ? topbar.scrollWidth - topbar.clientWidth : 0,
        paletteBtnWidth: rect.width,
        palette: document.documentElement.getAttribute('data-palette'),
      };
    })()`);
    assert.ok(narrowHomeOverflow.paletteBtnWidth >= 28, `#btn-palette must remain visible at 400x800, got width=${narrowHomeOverflow.paletteBtnWidth}`);
    assert.equal(narrowHomeOverflow.palette, 'macaron');
    assert.ok(narrowHomeOverflow.topbar <= 1, `Topbar overflowed at 400x800: ${narrowHomeOverflow.topbar}`);

    // Verify 3-way palette toggle works cleanly at 400x800 sidecar width with zero overflow
    await cdp.eval(`document.getElementById('btn-palette').click()`);
    const narrowSakuraOverflow = await cdp.eval(`(() => ({
      palette: document.documentElement.getAttribute('data-palette'),
      bodyBg: getComputedStyle(document.body).backgroundColor,
      doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      home: document.getElementById('home-view').scrollWidth - document.getElementById('home-view').clientWidth,
    }))()`);
    assert.equal(narrowSakuraOverflow.palette, 'sakura', 'Narrow 400x800 first palette click should switch to sakura');
    assert.equal(narrowSakuraOverflow.bodyBg, 'rgb(255, 245, 248)', 'Narrow 400x800 sakura background should be #FFF5F8');
    assert.ok(narrowSakuraOverflow.doc <= 1 && narrowSakuraOverflow.home <= 1, `Sakura 400x800 overflow: ${JSON.stringify(narrowSakuraOverflow)}`);

    // Also verify sakura + dark at 400x800 narrow sidecar width
    await cdp.eval(`(() => {
      document.getElementById('btn-theme').click();
      document.getElementById('btn-theme').click();
    })()`);
    const narrowSakuraDarkOverflow = await cdp.eval(`(() => ({
      theme: document.documentElement.getAttribute('data-theme'),
      palette: document.documentElement.getAttribute('data-palette'),
      bodyBg: getComputedStyle(document.body).backgroundColor,
      doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      home: document.getElementById('home-view').scrollWidth - document.getElementById('home-view').clientWidth,
    }))()`);
    assert.equal(narrowSakuraDarkOverflow.theme, 'dark');
    assert.equal(narrowSakuraDarkOverflow.palette, 'sakura');
    assert.equal(narrowSakuraDarkOverflow.bodyBg, 'rgb(26, 14, 20)');
    assert.ok(narrowSakuraDarkOverflow.doc <= 1 && narrowSakuraDarkOverflow.home <= 1, `Sakura dark 400x800 overflow: ${JSON.stringify(narrowSakuraDarkOverflow)}`);
    await cdp.eval(`document.getElementById('btn-theme').click()`);

    await cdp.eval(`document.getElementById('btn-palette').click()`);
    const narrowClassicOverflow = await cdp.eval(`(() => ({
      palette: document.documentElement.getAttribute('data-palette'),
      doc: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      home: document.getElementById('home-view').scrollWidth - document.getElementById('home-view').clientWidth,
    }))()`);
    assert.equal(narrowClassicOverflow.palette, 'classic', 'Narrow 400x800 second palette click should switch to classic');
    assert.ok(narrowClassicOverflow.doc <= 1 && narrowClassicOverflow.home <= 1, `Classic 400x800 overflow: ${JSON.stringify(narrowClassicOverflow)}`);

    await cdp.eval(`document.getElementById('btn-palette').click()`);
    const narrowRestoredPalette = await cdp.eval(`document.documentElement.getAttribute('data-palette')`);
    assert.equal(narrowRestoredPalette, 'macaron', 'Narrow 400x800 third click should restore macaron');

    if (shotDir) {
      const p = path.join(shotDir, 'home-sidecar-400x800.png');
      await cdp.screenshot(p);
      screenshots.push({ path: p, desc: 'Narrow Sidecar Home Cockpit (400x800)' });
    }

    return {
      consoleErrors,
      pageExceptions,
      failedRequests,
      instanceAnchorCount: step1.instanceAnchorCount,
      narrowRetellOverflow,
      narrowStudyOverflow,
      narrowHomeOverflow,
      screenshots,
    };
  } finally {
    cdp?.close();
    try {
      browserProc?.kill();
    } catch {
      // ignore
    }
    await daemon.close();
    setTimeout(() => {
      try {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      } catch {
        // ignore locked edge profile on Windows
      }
    }, 300).unref?.();
  }
}

async function main() {
  let failures = 0;

  // 1. Font & CDN audit
  const audit = runFontAndCdnAudit();
  console.log(`[compliance] Scanned ${audit.scannedFiles} files for banned fonts & external CDNs.`);
  if (audit.fontHits.length > 0) {
    failures++;
    console.error('[FAIL] Banned font hits:');
    for (const h of audit.fontHits) console.error(`  ${h.file}:${h.line} (${h.match}) -> ${h.snippet}`);
  } else {
    console.log('[PASS] Open-source font compliance: 0 banned commercial/system font references.');
  }
  if (audit.cdnHits.length > 0) {
    failures++;
    console.error('[FAIL] External CDN / URL hits:');
    for (const h of audit.cdnHits) console.error(`  ${h.file}:${h.line} -> ${h.snippet}`);
  } else {
    console.log('[PASS] Zero external CDN URLs.');
  }

  // 2. Headless browser verification
  const browser = await runBrowserCheck();
  console.log('[compliance] Browser checks summary:', JSON.stringify({
    consoleErrors: browser.consoleErrors,
    pageExceptions: browser.pageExceptions,
    failedRequests: browser.failedRequests,
    instanceAnchorCount: browser.instanceAnchorCount,
    narrowRetellOverflow: browser.narrowRetellOverflow,
    narrowStudyOverflow: browser.narrowStudyOverflow,
    narrowHomeOverflow: browser.narrowHomeOverflow,
  }, null, 2));

  if (browser.consoleErrors.length > 0) {
    failures++;
    console.error('[FAIL] Console errors:', browser.consoleErrors);
  }
  if (browser.pageExceptions.length > 0) {
    failures++;
    console.error('[FAIL] Uncaught page exceptions:', browser.pageExceptions);
  }
  if (browser.failedRequests.length > 0) {
    failures++;
    console.error('[FAIL] Failed asset/API requests (>=400):', browser.failedRequests);
  }
  if (browser.instanceAnchorCount < 1) {
    failures++;
    console.error('[FAIL] instance block with filePath (from answer-spec.md) rendered 0 clickable code anchors!');
  }
  for (const [label, ov] of [
    ['narrowRetell', browser.narrowRetellOverflow],
    ['narrowStudy', browser.narrowStudyOverflow],
    ['narrowHome', browser.narrowHomeOverflow],
  ]) {
    if (ov.doc > 1 || (ov.scroll ?? 0) > 1 || (ov.home ?? 0) > 1) {
      failures++;
      console.error(`[FAIL] Horizontal overflow at 400x800 in ${label}:`, ov);
    }
  }

  for (const s of browser.screenshots) {
    console.log(`Screenshot: ${s.path} | ${s.desc}`);
  }

  if (failures > 0) {
    console.error(`[compliance] FAILED with ${failures} violation group(s).`);
    process.exit(1);
  }
  console.log('[PASS] ALL compliance and headless browser checks PASSED.');
}

main().catch((err) => {
  console.error('[compliance] Fatal error:', err);
  process.exit(1);
});
