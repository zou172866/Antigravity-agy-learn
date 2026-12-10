/* Agy Learn · Main SPA Controller, Dual-Mode Transport (SSE + Sidecar POST-Poll),
 * Highlight-to-Ask Side Rail, 18-Color Picker, 10s Quiz, and Sidecar Bridges.
 */
(function (global) {
  'use strict';

  var E = global.AgySvgEngine;
  var R = global.AgyRetell;
  var AV = global.AgyArchiveView;
  var esc = E.esc;
  var arr = E.arr;
  var str = E.str;

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var IS_SIDECAR = Boolean(global.sidecar && typeof global.sidecar.fetch === 'function');
  var DEFAULT_STARTERS = [
    '把「一次性脚本」和「后台常驻进程」画成对比图讲明白',
    '大模型是怎么靠 KV-Cache 省钱和提速的？',
    '为什么一个软件要拆成前后端，它们靠本地端口怎么对话？'
  ];

  var PAGE_TAGS = [
    ['red', '红'], ['pink', '粉'], ['coral', '珊瑚'], ['orange', '橙'], ['brown', '棕'], ['sand', '沙'],
    ['lime', '青柠'], ['green', '绿'], ['mint', '薄荷'], ['teal', '青'], ['cyan', '湖蓝'], ['sky', '天蓝'],
    ['indigo', '靛蓝'], ['violet', '紫罗兰'], ['purple', '紫'], ['magenta', '品红'], ['gray', '灰'], ['slate', '石板']
  ];

  var $ = function (id) { return document.getElementById(id); };
  var nowIso = function () { return new Date().toISOString(); };
  var newId = function () { return Date.now().toString(36) + Math.random().toString(36).slice(2, 6); };
  var plain = function (t) { return String(t == null ? '' : t).replace(/\s+/g, ' ').trim(); };
  var shortText = function (s, n) { var t = plain(s); return t.length > n ? t.slice(0, n) + '…' : t; };

  /* ---------- Dual-Mode Transport & UTF-8 Safety ---------- */
  function safeAsciiJson(obj) {
    return JSON.stringify(obj == null ? {} : obj).replace(/[\u0080-\uffff]/g, function (ch) {
      return '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0');
    });
  }

  function readCsrfToken() {
    if (str(global.__AGY_LEARN_TOKEN__)) return global.__AGY_LEARN_TOKEN__.trim();
    var meta = document.querySelector('meta[name="agy-learn-token"]');
    return meta && str(meta.content) ? meta.content.trim() : '';
  }

  async function refreshCsrfToken() {
    if (IS_SIDECAR) return '';
    try {
      var res = await global.fetch('/preload.js', { cache: 'no-store' });
      if (!res.ok) return '';
      var body = await res.text();
      var m = /__AGY_LEARN_TOKEN__\s*=\s*"([A-Za-z0-9_-]{16,128})"/.exec(body);
      if (!m) return '';
      var nextToken = m[1];
      global.__AGY_LEARN_TOKEN__ = nextToken;
      var meta = document.querySelector('meta[name="agy-learn-token"]');
      if (meta) meta.setAttribute('content', nextToken);
      return nextToken;
    } catch (e) {
      return '';
    }
  }

  async function apiCall(route, payload, opts) {
    opts = opts || {};
    var headers = { 'Content-Type': 'application/json' };
    var method = IS_SIDECAR ? 'POST' : (opts.method || (payload !== undefined ? 'POST' : 'GET'));
    var fetchOpts = { method: method, headers: headers, cache: 'no-store' };

    if (!IS_SIDECAR) {
      var token = readCsrfToken();
      if (token) headers['X-Agy-Learn-Token'] = token;
      if (method !== 'GET') {
        fetchOpts.body = JSON.stringify(payload == null ? {} : payload);
      } else {
        delete headers['Content-Type'];
      }
    } else {
      fetchOpts.body = safeAsciiJson(payload == null ? {} : payload);
    }

    var fn = IS_SIDECAR ? global.sidecar.fetch.bind(global.sidecar) : global.fetch.bind(global);
    var res = await fn(route, fetchOpts);
    var text = await res.text();
    var data = null;
    try { data = text ? JSON.parse(text) : {}; } catch (e) { data = { ok: false, error: text || 'invalid_json' }; }
    if (!res.ok) {
      if (!IS_SIDECAR && !opts._csrfRetried && res.status === 403 && data && data.error === 'forbidden_csrf') {
        var refreshed = await refreshCsrfToken();
        if (refreshed) {
          return apiCall(route, payload, Object.assign({}, opts, { _csrfRetried: true }));
        }
      }
      var err = new Error((data && (data.message || data.error)) || ('HTTP ' + res.status));
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  /* ---------- Application State ---------- */
  var S = {
    view: 'home', // 'home' | 'study'
    online: false,
    health: null,
    models: [],
    settings: { model: 'gemini-4-carbon-low', readAnywhere: false, theme: 'auto' },
    archive: null,
    topics: [],
    mindModels: [],
    workspacePath: '',
    workspaceLabel: '',

    // Study workspace state
    slug: '',
    topic: null,
    qas: [],
    rev: '',
    page: '', // '' = root, '~r' = retells, or threadId
    historyStack: [],
    draft: null, // { t, anchor } or { t, retell }
    activeCard: null,
    cardInputs: {},
    pending: null, // { jobId, qaId, q, t, anchor, retell, card, mode, text, blocks, status, phase, started, aborted, es, pollTimer, tickTimer }
    stepAt: {},
    detailOpen: new Set(),
    quizStates: new Map(),

    // UI transient state
    selInfo: null,
    cpopThread: null,
    delTopicArm: null,
    delTopicTimer: 0,
    delNoteArm: null,
    delNoteTimer: 0,
    completingCardKey: '',
    lastUsage: null,
    modalJumpTarget: null
  };

  /* ---------- Theme Sync (Standalone + Sidecar Host Luminance) ---------- */
  function parseLuminance(raw) {
    var s = String(raw || '').trim().toLowerCase();
    if (!s || s === 'transparent') return null;
    var r, g, b;
    if (s[0] === '#') {
      var h = s.slice(1);
      if (h.length === 3 || h.length === 4) {
        r = parseInt(h[0] + h[0], 16);
        g = parseInt(h[1] + h[1], 16);
        b = parseInt(h[2] + h[2], 16);
      } else if (h.length === 6 || h.length === 8) {
        r = parseInt(h.slice(0, 2), 16);
        g = parseInt(h.slice(2, 4), 16);
        b = parseInt(h.slice(4, 6), 16);
      } else {
        return null;
      }
    } else {
      var m = s.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/);
      if (!m) return null;
      r = Number(m[1]);
      g = Number(m[2]);
      b = Number(m[3]);
    }
    if (!isFinite(r) || !isFinite(g) || !isFinite(b)) return null;
    return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
  }

  function readHostBackground() {
    var root = document.documentElement;
    var cs = null;
    try { cs = global.getComputedStyle(root); } catch (e) {}
    var vars = ['--background', '--vscode-sideBar-background', '--vscode-editor-background'];
    for (var i = 0; i < vars.length; i++) {
      var inlineVal = root.style ? root.style.getPropertyValue(vars[i]) : '';
      if (str(inlineVal)) return inlineVal.trim();
      if (cs) {
        var compVal = cs.getPropertyValue(vars[i]);
        if (str(compVal)) return compVal.trim();
      }
    }
    return '';
  }

  function applyTheme(pref, persist) {
    var root = document.documentElement;
    var mode = pref || root.getAttribute('data-theme-pref') || (IS_SIDECAR ? 'host' : 'auto');
    var actual = 'light';

    if (IS_SIDECAR && (mode === 'host' || mode === 'auto')) {
      mode = 'host';
      var lum = parseLuminance(readHostBackground());
      actual = lum !== null && lum < 0.44 ? 'dark' : 'light';
    } else if (mode === 'dark') {
      actual = 'dark';
    } else if (mode === 'light') {
      actual = 'light';
    } else {
      mode = 'auto';
      actual = global.matchMedia && global.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }

    root.setAttribute('data-theme', actual);
    root.setAttribute('data-theme-pref', mode);

    setSvgHidden($('theme-ico-auto'), !(mode === 'auto' || mode === 'host'));
    setSvgHidden($('theme-ico-light'), mode !== 'light');
    setSvgHidden($('theme-ico-dark'), mode !== 'dark');
    var btn = $('btn-theme');
    if (btn) {
      var tip = mode === 'light' ? '当前：浅色主题（点此切换）'
        : (mode === 'dark' ? '当前：护眼暗黑（点此切换）'
          : (IS_SIDECAR ? '当前：跟随宿主主题（点此切换）' : '当前：跟随系统（点此切换）'));
      btn.title = tip;
      btn.setAttribute('aria-label', tip);
    }

    if (persist && !IS_SIDECAR) {
      try { localStorage.setItem('agy-learn-theme', mode); } catch (e) {}
      S.settings.theme = mode;
      apiCall('/api/settings', { theme: mode }).catch(function () {});
    }
  }

  var PALETTE_STORAGE_KEY = 'agy-learn-palette';
  var PALETTE_ORDER = ['macaron', 'sakura', 'classic'];

  function normalizePalette(raw) {
    var val = String(raw || '').toLowerCase();
    if (val === 'sakura') return 'sakura';
    if (val === 'classic') return 'classic';
    return 'macaron';
  }

  function setSvgHidden(el, isHidden) {
    if (!el) return;
    if (isHidden) el.setAttribute('hidden', '');
    else el.removeAttribute('hidden');
  }

  function applyPalette(palette, persist) {
    var root = document.documentElement;
    var next = normalizePalette(palette != null ? palette : root.getAttribute('data-palette'));
    root.setAttribute('data-palette', next);

    setSvgHidden($('palette-ico-macaron'), next !== 'macaron');
    setSvgHidden($('palette-ico-sakura'), next !== 'sakura');
    setSvgHidden($('palette-ico-classic'), next !== 'classic');
    var btn = $('btn-palette');
    if (btn) {
      var tip = next === 'macaron'
        ? '当前：马卡龙配色（点此切换至樱花粉雪）'
        : (next === 'sakura'
          ? '当前：樱花粉雪配色（点此切回经典）'
          : '当前：经典编辑风配色（点此切回马卡龙）');
      btn.title = tip;
      btn.setAttribute('aria-label', tip);
      btn.setAttribute('aria-pressed', next === 'classic' ? 'false' : 'true');
    }

    if (persist) {
      try { localStorage.setItem(PALETTE_STORAGE_KEY, next); } catch (e) {}
    }
    return next;
  }

  function setupThemeObservers() {
    applyTheme(document.documentElement.getAttribute('data-theme-pref'), false);
    applyPalette(document.documentElement.getAttribute('data-palette'), false);

    global.addEventListener('storage', function (ev) {
      if (ev && ev.key === PALETTE_STORAGE_KEY) {
        applyPalette(ev.newValue, false);
      }
    });

    if (IS_SIDECAR) {
      global.addEventListener('message', function (ev) {
        if (ev && ev.data && ev.data.type === 'theme-change') {
          requestAnimationFrame(function () {
            if (document.documentElement.getAttribute('data-theme-pref') === 'host') {
              applyTheme('host', false);
            }
          });
        }
      });
      if (typeof MutationObserver === 'function') {
        var mo = new MutationObserver(function () {
          if (document.documentElement.getAttribute('data-theme-pref') === 'host') {
            applyTheme('host', false);
          }
        });
        mo.observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'class'] });
      }
    } else if (global.matchMedia) {
      var mq = global.matchMedia('(prefers-color-scheme: dark)');
      var onChange = function () {
        if (document.documentElement.getAttribute('data-theme-pref') === 'auto') {
          applyTheme('auto', false);
        }
      };
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange);
      else if (typeof mq.addListener === 'function') mq.addListener(onChange);
    }
  }

  /* ---------- Sidecar Bridges (Workspace & File Anchor) ---------- */
  function decodeFileUri(uri) {
    var s = String(uri || '').trim();
    if (!s) return '';
    if (!/^file:/i.test(s)) return s;
    try {
      var u = new URL(s);
      var p = decodeURIComponent(u.pathname || '');
      if (/^\/[a-zA-Z]:\//.test(p)) p = p.slice(1);
      return p;
    } catch (e) {
      return s.replace(/^file:\/\/\/?/i, '');
    }
  }

  function updateWorkspaceFromUris(uris) {
    var list = arr(uris).map(decodeFileUri).filter(Boolean);
    if (!list.length) return;
    S.workspacePath = list[0];
    var parts = S.workspacePath.replace(/\\/g, '/').split('/').filter(Boolean);
    S.workspaceLabel = parts[parts.length - 1] || S.workspacePath;
    var pill = $('workspace-pill');
    if (pill) {
      pill.textContent = S.workspaceLabel;
      pill.title = '当前工作区：' + S.workspacePath;
      pill.hidden = false;
    }
  }

  function initSidecarBridges() {
    if (!IS_SIDECAR) return;
    if ($('btn-open-browser')) $('btn-open-browser').hidden = false;
    if (typeof global.sidecar.getWorkspaceUris === 'function') {
      Promise.resolve(global.sidecar.getWorkspaceUris())
        .then(updateWorkspaceFromUris)
        .catch(function () {});
    }
    if (typeof global.sidecar.onWorkspaceChange === 'function') {
      try {
        global.sidecar.onWorkspaceChange(function (uris) {
          updateWorkspaceFromUris(uris);
        });
      } catch (e) {}
    }
  }

  function openCodeAnchor(uri, displayPath) {
    var targetUri = E.toFileUri(uri || displayPath);
    var cleanPath = displayPath || decodeFileUri(targetUri);
    if (IS_SIDECAR && global.sidecar && global.sidecar.ui && typeof global.sidecar.ui.toggleAuxPane === 'function') {
      try {
        global.sidecar.ui.toggleAuxPane({ tabType: 'fileView', uri: targetUri });
        toast('已在 Antigravity 中打开：' + shortText(cleanPath, 44));
        return;
      } catch (e) {
        /* fallback to clipboard */
      }
    }
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      navigator.clipboard.writeText(cleanPath).then(function () {
        toast('已复制路径：' + shortText(cleanPath, 52));
      }).catch(function () {
        toast('文件路径：' + cleanPath);
      });
    } else {
      toast('文件路径：' + cleanPath);
    }
  }

  /* ---------- Utilities ---------- */
  var toastTimer = 0;
  function toast(msg) {
    var el = $('toast');
    if (!el) return;
    el.textContent = String(msg || '');
    el.hidden = !msg;
    clearTimeout(toastTimer);
    if (msg) {
      toastTimer = setTimeout(function () { el.hidden = true; }, 3400);
    }
  }

  function ago(iso) {
    var t = Date.parse(iso);
    if (!t) return '';
    var s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 60) return '刚刚';
    if (s < 3600) return Math.floor(s / 60) + ' 分钟前';
    if (s < 86400) return Math.floor(s / 3600) + ' 小时前';
    if (s < 2 * 86400) return '昨天';
    var d = new Date(t);
    var sameYear = d.getFullYear() === new Date().getFullYear();
    return (sameYear ? '' : d.getFullYear() + ' 年 ') + (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日';
  }

  function fitTextarea(el, maxH) {
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = Math.min(maxH || 160, el.scrollHeight + 2) + 'px';
  }

  function setConnBadge(state, label) {
    var el = $('conn-badge');
    if (!el) return;
    el.setAttribute('data-state', state);
    el.textContent = label;
  }

  function populateModels(models, activeModel) {
    var sel = $('model-select');
    if (!sel) return;
    var list = arr(models).map(function (m) {
      if (typeof m === 'string') return { id: m, label: m };
      return { id: m.id || m.name || '', label: m.label || m.name || m.id || '' };
    }).filter(function (m) { return str(m.id); });

    if (!list.length) {
      list = [
        { id: 'gemini-4-carbon-low', label: 'Gemini 4 Carbon (Low · 极速推荐)' },
        { id: 'gemini-4-carbon-medium', label: 'Gemini 4 Carbon (Medium)' },
        { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' }
      ];
    }
    S.models = list;
    var target = activeModel || S.settings.model || list[0].id;
    if (!list.some(function (m) { return m.id === target; })) {
      list.unshift({ id: target, label: target });
    }
    sel.innerHTML = list.map(function (m) {
      return '<option value="' + esc(m.id) + '">' + esc(m.label) + '</option>';
    }).join('');
    sel.value = target;
    S.settings.model = target;
  }

  /* ---------- Topic & Thread Tree Helpers ---------- */
  function pageOf(qa) { return (qa && qa.thread) || ''; }
  function pageQAs(t) { return S.qas.filter(function (q) { return pageOf(q) === t; }); }
  function qaById(id) {
    for (var i = 0; i < S.qas.length; i++) if (S.qas[i].id === id) return S.qas[i];
    return null;
  }

  function anchorOf(t) {
    if (!t || t === R.RT_PAGE) return null;
    if (S.draft && S.draft.t === t && S.draft.anchor) return S.draft.anchor;
    for (var i = 0; i < S.qas.length; i++) {
      if (S.qas[i].thread === t && S.qas[i].anchor) return S.qas[i].anchor;
    }
    return null;
  }

  function notesOn(qaId) {
    var seen = {};
    var out = [];
    for (var i = 0; i < S.qas.length; i++) {
      var q = S.qas[i];
      if (q.anchor && q.anchor.qa === qaId && q.thread && !seen[q.thread]) {
        seen[q.thread] = true;
        out.push({ t: q.thread, anchor: q.anchor });
      }
    }
    if (S.draft && S.draft.anchor && S.draft.anchor.qa === qaId && !seen[S.draft.t]) {
      out.push({ t: S.draft.t, anchor: S.draft.anchor });
    }
    out.sort(function (a, b) { return (a.anchor.start || 0) - (b.anchor.start || 0); });
    return out;
  }

  function headOf(t) {
    if (!t || t === R.RT_PAGE) return null;
    for (var i = 0; i < S.qas.length; i++) {
      if (S.qas[i].thread === t && (S.qas[i].anchor || S.qas[i].retell)) return S.qas[i];
    }
    var qs = pageQAs(t);
    return qs.length ? qs[0] : null;
  }

  function colorOf(t) {
    var h = headOf(t);
    var c = h && h.color;
    return c && PAGE_TAGS.some(function (pair) { return pair[0] === c; }) ? c : '';
  }

  function tagAttr(t) {
    var c = colorOf(t);
    return c ? ' data-tag="' + esc(c) + '"' : '';
  }

  function cpickHTML(t) {
    return '<button type="button" class="cpick" data-cpick="' + esc(t) + '"' + tagAttr(t) + ' title="给这一页标颜色">颜色</button>';
  }

  function pageLabel(t) {
    if (!t) return (S.topic && S.topic.title) || '学习话题';
    if (t === R.RT_PAGE) return '复述';
    var r = R.retellOf(S.qas, S.draft, t);
    if (r) {
      var src = qaById(r.qa);
      return src ? plain(src.q) : '原回答已移除';
    }
    var an = anchorOf(t);
    return an ? plain(an.text) : t;
  }

  function parentOf(t) {
    if (!t) return '';
    if (t === R.RT_PAGE) return '';
    if (R.retellOf(S.qas, S.draft, t)) return R.RT_PAGE;
    var an = anchorOf(t);
    var src = an && qaById(an.qa);
    return src ? pageOf(src) : '';
  }

  function pathTo(t) {
    var out = [];
    var cur = t;
    for (var n = 0; cur && n < 30; n++) {
      out.unshift(cur);
      cur = parentOf(cur);
    }
    return out;
  }

  function notePagesTree(t) {
    var out = [t];
    for (var i = 0; i < out.length; i++) {
      var qs = pageQAs(out[i]);
      for (var j = 0; j < qs.length; j++) {
        var ns = notesOn(qs[j].id);
        for (var k = 0; k < ns.length; k++) {
          if (out.indexOf(ns[k].t) < 0) out.push(ns[k].t);
        }
      }
    }
    return out;
  }

  /* ---------- Topbar & View Switching ---------- */
  function syncTopbar() {
    var inStudy = S.view === 'study' && Boolean(S.topic);
    $('home-view').hidden = inStudy;
    $('study-view').hidden = !inStudy;

    $('btn-back').hidden = !inStudy || (S.historyStack.length === 0 && !S.page && $('mapview').hidden);
    $('btn-outline-drawer').hidden = !inStudy;
    $('btn-map').hidden = !inStudy;
    $('btn-archive-drawer').hidden = !inStudy;

    var hasRetells = inStudy && R.retellPages(S.qas, S.draft, S.page).some(function (t) { return pageQAs(t).length > 0; });
    $('btn-retells').hidden = !hasRetells;
    $('btn-retells').classList.toggle('on', inStudy && (S.page === R.RT_PAGE || Boolean(R.retellOf(S.qas, S.draft, S.page))));

    var brandBtn = $('btn-brand-root');
    if (inStudy) {
      brandBtn.textContent = (S.topic && S.topic.title) || '学习中…';
      brandBtn.title = '点击回到本话题开头页';
      document.title = ((S.topic && S.topic.title) || 'Agy Learn') + ' · Agy Learn';
    } else {
      brandBtn.textContent = 'Agy Learn';
      brandBtn.title = '回到首页';
      document.title = 'Agy Learn · 可视化带学私教';
    }
  }

  function showHome() {
    stopActiveStream(false);
    closeAllPopovers();
    $('mapview').hidden = true;
    S.view = 'home';
    S.slug = '';
    S.topic = null;
    S.qas = [];
    S.page = '';
    S.draft = null;
    S.activeCard = null;
    S.historyStack = [];
    updateHash('');
    syncTopbar();
    refreshHomeData();
  }

  function updateHash(hashStr) {
    try {
      var target = hashStr ? '#' + hashStr : '#';
      if (global.location.hash !== target) {
        global.history.replaceState(null, '', hashStr ? '#' + hashStr : global.location.pathname + global.location.search);
      }
    } catch (e) {}
  }

  function currentRoutePath() {
    if (S.view === 'study' && S.slug) {
      var q = 'topic=' + encodeURIComponent(S.slug);
      if (S.page) q += '&t=' + encodeURIComponent(S.page);
      return '/#' + q;
    }
    return '/';
  }

  /* ---------- Home Data & Rendering ---------- */
  async function loadHealth() {
    try {
      var h = await apiCall('/api/health', undefined, { method: 'GET' });
      S.health = h;
      S.online = Boolean(h && h.ok);
      setConnBadge(S.online ? 'online' : 'offline', S.online ? (h.agyAvailable === false ? '服务在线（未检测到 agy）' : '本地引擎就绪') : '服务离线');
      populateModels(h && h.models, (S.settings && S.settings.model) || (h && h.defaultModel));
    } catch (e) {
      S.online = false;
      setConnBadge('offline', '未连上本机守护服务');
    }
  }

  async function refreshHomeData() {
    try {
      var results = await Promise.all([
        apiCall('/api/home', undefined, { method: 'GET' }).catch(function () { return null; }),
        apiCall('/api/archive', undefined, { method: 'GET' }).catch(function () { return null; })
      ]);
      var home = results[0];
      var archive = results[1];
      if (home) {
        S.topics = arr(home.topics);
        S.mindModels = arr(home.mindModels || home.models);
        if (home.settings && typeof home.settings === 'object') {
          S.settings = Object.assign({}, S.settings, home.settings);
          populateModels(S.models, S.settings.model);
          if ($('toggle-read-anywhere')) $('toggle-read-anywhere').checked = Boolean(S.settings.readAnywhere);
        }
      }
      if (archive) {
        S.archive = archive;
      }
      renderHome();
    } catch (e) {
      /* keep previous data */
    }
  }

  function renderHome() {
    // Starter prompts ONLY when no topics exist
    var startersEl = $('home-starters');
    if (startersEl) {
      startersEl.hidden = S.topics.length > 0;
      if (!startersEl.hidden) {
        startersEl.innerHTML = DEFAULT_STARTERS.map(function (q, i) {
          return '<button type="button" class="starter-chip" data-home-starter="' + i + '">' + esc(q) + '</button>';
        }).join('');
      }
    }

    // Archive Cockpit
    AV.renderCockpit($('archive-cockpit'), S.archive, { completingKey: S.completingCardKey });

    // Recent Topics
    var topicsSec = $('topics-section');
    var topicsList = $('topics-list');
    topicsSec.hidden = S.topics.length === 0;
    if ($('topics-count')) $('topics-count').textContent = S.topics.length + ' 个话题';
    topicsList.innerHTML = S.topics.map(function (t) {
      var slug = t.slug || '';
      var isArmed = S.delTopicArm === slug;
      var meta = [
        t.count ? t.count + ' 个问答' : '',
        t.preparing ? '正在准备底稿…' : '',
        t.mode === 'card' ? '待学卡片' : (t.mode === 'checkpoint' ? '项目闯关' : (t.mode === 'review' ? '抽查复习' : '')),
        ago(t.at || t.updatedAt || t.createdAt)
      ].filter(Boolean).join(' · ');

      return '<div class="topic-wrap">' +
        '<button type="button" class="topic-card" data-open-topic="' + esc(slug) + '">' +
          '<b>' + esc(t.title || slug) + '</b>' +
          '<p>' + esc(t.last || t.scope || '点击进入继续学习') + '</p>' +
          '<span class="meta">' + esc(meta) + '</span>' +
        '</button>' +
        '<button type="button" class="topic-del' + (isArmed ? ' arm' : '') + '" data-del-topic="' + esc(slug) + '">' +
          (isArmed ? '确定删除' : '删除') +
        '</button>' +
      '</div>';
    }).join('');

    // Mind Models Gallery
    var modelsSec = $('models-section');
    var modelsList = $('models-list');
    modelsSec.hidden = S.mindModels.length === 0;
    if ($('models-count')) $('models-count').textContent = S.mindModels.length + ' 张已收藏';
    modelsList.innerHTML = S.mindModels.map(function (m, idx) {
      var svgHtml = E.sanitizeSvg(m.svg);
      var meta = [m.project || m.topicTitle || m.slug, ago(m.at || m.kept)].filter(Boolean).join(' · ');
      return '<button type="button" class="model-card" data-open-model="' + idx + '" title="' + esc(m.alt || m.title || '') + '">' +
        '<div class="dw">' + svgHtml + '</div>' +
        '<b>' + esc(m.title || '思维模型') + '</b>' +
        '<span class="meta">' + esc(meta) + '</span>' +
      '</button>';
    }).join('');
    E.hydrateSvgs(modelsList);
  }

  /* ---------- Creating & Opening Topics ---------- */
  async function startNewTopic(qText, opts) {
    opts = opts || {};
    var q = String(qText || '').trim();
    if (!q) return;
    if (!S.online) {
      toast('尚未连接到本地学习守护服务，请检查服务是否运行。');
      return;
    }
    var homeStatus = $('home-status');
    if (homeStatus) { homeStatus.textContent = '正在建档并打开学习页…'; homeStatus.hidden = false; }
    try {
      var payload = {
        q: q,
        mode: opts.mode || 'free'
      };
      if (opts.cardRef) payload.cardRef = opts.cardRef;
      var projPath = opts.projectPath || (opts.cardRef && opts.cardRef.repoPath) || S.workspacePath || '';
      if (projPath) payload.projectPath = projPath;

      var res = await apiCall('/api/topic/new', payload, { method: 'POST' });
      var topic = (res && res.topic) || res;
      var slug = topic && topic.slug;
      if (!slug) throw new Error('missing_slug');

      if (homeStatus) { homeStatus.textContent = ''; homeStatus.hidden = true; }
      if ($('home-ask-input')) { $('home-ask-input').value = ''; fitTextarea($('home-ask-input'), 180); }

      await openTopic(slug, { autoAsk: opts.autoAsk !== false ? q : '', autoMode: opts.turnMode || (opts.mode === 'card' ? 'card' : (opts.mode === 'review' ? 'review' : 'learn')) });
    } catch (e) {
      if (homeStatus) { homeStatus.textContent = '开题失败：' + (e.message || '请稍后重试'); homeStatus.hidden = false; }
      toast('开题失败：' + (e.message || '请稍后重试'));
    }
  }

  async function openTopic(slug, opts) {
    opts = opts || {};
    stopActiveStream(false);
    closeAllPopovers();
    try {
      var data = await apiCall('/api/topic/get', { slug: slug }, { method: 'POST' });
      if (!data || !data.topic) throw new Error('topic_not_found');

      S.view = 'study';
      S.slug = slug;
      S.topic = data.topic;
      S.qas = arr(data.qas);
      S.rev = data.rev || '';
      S.page = opts.thread || '';
      S.draft = null;
      S.activeCard = null;
      S.historyStack = [];
      S.lastUsage = null;

      updateHash('topic=' + encodeURIComponent(slug) + (S.page ? '&t=' + encodeURIComponent(S.page) : ''));
      syncTopbar();
      renderStudy(true);

      if (opts.qaId) {
        scrollToQA(opts.qaId, true);
      }

      if (str(opts.autoAsk) && S.qas.length === 0) {
        sendTurn(opts.autoAsk, { mode: opts.autoMode || 'learn' });
      }
    } catch (e) {
      toast('打开话题失败：' + (e.message || '找不到该话题'));
    }
  }

  async function pollTopicPreparing() {
    if (S.view !== 'study' || !S.slug || !S.topic || !S.topic.preparing) return;
    try {
      var data = await apiCall('/api/topic/get', { slug: S.slug }, { method: 'POST' });
      if (data && data.topic) {
        var changed = data.topic.title !== S.topic.title || Boolean(data.topic.preparing) !== Boolean(S.topic.preparing);
        S.topic = data.topic;
        if (changed) {
          syncTopbar();
          if (!S.pending) renderStudy(false);
        }
      }
    } catch (e) {}
  }

  /* ---------- Study Page Navigation ---------- */
  function navigatePage(nextPage, opts) {
    opts = opts || {};
    closeAllPopovers();
    $('mapview').hidden = true;

    if (opts.pushHistory !== false && nextPage !== S.page) {
      S.historyStack.push({
        page: S.page,
        scrollTop: $('stream-scroll') ? $('stream-scroll').scrollTop : 0
      });
      if (S.historyStack.length > 40) S.historyStack.shift();
    }

    S.page = nextPage || '';
    if (opts.retellQaId) {
      S.draft = { t: S.page, retell: { qa: opts.retellQaId } };
    } else if (S.draft && S.draft.retell && S.draft.t !== S.page) {
      S.draft = null;
    }

    S.activeCard = opts.noteThread || null;
    updateHash('topic=' + encodeURIComponent(S.slug) + (S.page ? '&t=' + encodeURIComponent(S.page) : ''));
    syncTopbar();
    renderStudy(false);

    if (opts.qaId) {
      scrollToQA(opts.qaId, opts.flash !== false);
    } else if (opts.restoreScroll != null && $('stream-scroll')) {
      $('stream-scroll').scrollTop = opts.restoreScroll;
    } else if ($('stream-scroll')) {
      $('stream-scroll').scrollTop = 0;
    }
  }

  function goBack() {
    if (!$('mapview').hidden) {
      $('mapview').hidden = true;
      syncTopbar();
      return;
    }
    if (S.historyStack.length > 0) {
      var prev = S.historyStack.pop();
      navigatePage(prev.page, { pushHistory: false, restoreScroll: prev.scrollTop });
      return;
    }
    if (S.page) {
      navigatePage(parentOf(S.page), { pushHistory: false });
      return;
    }
    showHome();
  }

  function scrollToQA(qaId, flash) {
    var el = document.querySelector('#main .qa[data-qa="' + CSS.escape(qaId) + '"]');
    if (!el) return;
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (flash) {
      var box = el.querySelector('.qa-a');
      if (box) {
        box.classList.remove('flash');
        void box.offsetWidth;
        box.classList.add('flash');
      }
    }
  }

  /* ---------- Study Rendering ---------- */
  function tocHTML() {
    var onPath = new Set(pathTo(S.page));
    function kidsOf(t) {
      if (t === R.RT_PAGE) {
        return R.retellPages(S.qas, S.draft, S.page);
      }
      var qs = pageQAs(t);
      var out = [];
      for (var i = 0; i < qs.length; i++) {
        var ns = notesOn(qs[i].id);
        for (var j = 0; j < ns.length; j++) {
          if (pageQAs(ns[j].t).length) out.push(ns[j].t);
        }
      }
      return out;
    }
    function renderNode(t) {
      var label = pageLabel(t);
      var kids = kidsOf(t);
      var isRoot = !t || t === R.RT_PAGE;
      var cls = 'toc-item' + (isRoot ? ' root' : '') + (t === S.page ? ' now' : (onPath.has(t) ? ' on-path' : ''));
      return '<li><button type="button" class="' + cls + '" data-go="' + esc(t) + '"' + tagAttr(t) + ' title="' + esc(label) + '"><span>' + esc(label) + '</span></button>' +
        (kids.length ? '<ul>' + kids.map(renderNode).join('') + '</ul>' : '') + '</li>';
    }
    var retells = R.retellPages(S.qas, S.draft, S.page);
    var rtHtml = retells.length ? '<li class="toc-group">' + renderNode(R.RT_PAGE).replace(/^<li>/, '') : '';
    return '<p class="toc-title">页目录</p><ul>' + renderNode('') + rtHtml + '</ul>';
  }

  function trailHTML() {
    if (!S.page) return '';
    var steps = [''].concat(pathTo(S.page));
    return '<nav class="trail-inline" aria-label="页面路径"><span class="hint">当前位置</span><ol>' +
      steps.map(function (t) {
        var lbl = pageLabel(t);
        if (t === S.page) return '<li class="now">' + esc(shortText(lbl, 28)) + '</li>';
        return '<li><button type="button" data-go="' + esc(t) + '" title="' + esc(lbl) + '">' + esc(shortText(lbl, 28)) + '</button></li>';
      }).join('') +
    '</ol></nav>';
  }

  function contextBannerHTML() {
    if (S.page || !S.topic) return '';
    if (S.topic.mode === 'card' && S.topic.cardRef) {
      var ref = S.topic.cardRef;
      var cardId = ref.cardId || ref.id || '';
      var batchFile = ref.batchFile || '';
      var liveCard = S.archive ? AV.findCard(S.archive, batchFile, cardId) : null;
      var isDone = liveCard && liveCard.status === 'done';
      return '<div class="context-banner">' +
        '<div class="context-banner-text">' +
          '<b>待学卡片 ' + esc(cardId) + ' · ' + esc(ref.title || S.topic.title) + '</b>' +
          '<span>' + esc(ref.plugin || batchFile) + ' · 学懂并答完 10 秒小题后，可一键同步回全局学习存档</span>' +
        '</div>' +
        (isDone
          ? '<span class="badge ok">✅ 已同步标记为已学</span>'
          : '<button type="button" class="btn sm ok" data-card-pass="1">标为已学并写回存档</button>') +
      '</div>';
    }
    return '';
  }

  function threadHeadHTML(t) {
    var r = R.retellOf(S.qas, S.draft, t);
    if (r) {
      var src = qaById(r.qa);
      var picker = headOf(t) ? cpickHTML(t) : '';
      return R.renderRetellHead(t, src, tagAttr(t), picker, pageQAs(t).length > 0);
    }
    var an = anchorOf(t);
    if (!an) {
      return '<div class="thread-head"><p class="hint">找不到这条备注。<button type="button" class="linkish" data-go="">回到主学习页</button></p></div>';
    }
    var srcQa = qaById(an.qa);
    var delBtn = delNoteHTML(t);
    return '<section class="thread-head"' + tagAttr(t) + '>' +
      '<div class="q-quote">' + esc(an.text) + '</div>' +
      '<div class="hint" style="display:flex;align-items:center;flex-wrap:wrap;gap:8px">' +
        (srcQa ? '<span>出自「' + esc(shortText(srcQa.q, 38)) + '」</span>' : '') +
        '<button type="button" class="linkish" data-back-note="' + esc(t) + '">回到原文</button>' +
        (headOf(t) ? cpickHTML(t) : '') +
        delBtn +
      '</div>' +
    '</section>';
  }

  function delNoteLabel(t) {
    if (S.delNoteArm !== t) return '删除';
    var more = notePagesTree(t).length - 1;
    return more > 0 ? '连下面 ' + more + ' 条备注一起删' : '确定删除';
  }

  function delNoteHTML(t) {
    if (!headOf(t)) return '';
    if (S.pending && notePagesTree(t).indexOf(S.pending.t) >= 0) return '';
    return '<button type="button" class="cdel' + (S.delNoteArm === t ? ' arm' : '') + '" data-del-note="' + esc(t) + '">' + esc(delNoteLabel(t)) + '</button>';
  }

  function qaHTML(qa) {
    var inRetell = Boolean(R.retellOf(S.qas, S.draft, pageOf(qa)));
    var blocks = arr(qa.blocks);
    var isCardTopic = Boolean(S.topic && S.topic.mode === 'card' && S.topic.cardRef);

    var inner = blocks.map(function (b, idx) {
      return E.renderBlock(b, {
        key: qa.id + ':' + idx,
        qaId: qa.id,
        blockIdx: idx,
        detailOpen: S.detailOpen,
        quizStates: S.quizStates,
        busy: Boolean(S.pending),
        isCardTopic: isCardTopic,
        cardRef: S.topic && S.topic.cardRef,
        allowKeep: true
      });
    }).join('');

    var hasRetells = R.retellsOf(S.qas, S.draft, S.page, qa.id).length > 0;
    var rtBtn = inRetell ? '' : R.renderRetellButton(qa.id, hasRetells);

    return '<article class="qa" id="qa-' + esc(qa.id) + '" data-qa="' + esc(qa.id) + '">' +
      '<div class="qa-q">' + esc(qa.q) + '</div>' +
      '<div class="qa-a">' +
        (inner || '<p class="hint">（无内容）</p>') +
        (qa.interrupted ? '<p class="hint">回答已中途停止，上面是已生成的部分；下轮提问会自动接着当前上下文继续。</p>' : '') +
        rtBtn +
      '</div>' +
    '</article>';
  }

  function pendingInnerHTML() {
    var p = S.pending;
    if (!p) return '';
    var html = '';
    if (str(p.text)) {
      var scanned = E.scan(p.text);
      var doneBlocks = E.toBlocks(scanned.objs, '');
      html = doneBlocks.map(function (b, i) {
        return E.renderBlock(b, {
          key: 'pending:' + i,
          live: true,
          detailOpen: S.detailOpen,
          quizStates: S.quizStates,
          busy: true
        });
      }).join('');

      var partial = scanned.tail >= 0 ? E.repair(p.text.slice(scanned.tail)) : null;
      if (partial && partial.t === 'text' && str(partial.md)) {
        html += E.renderBlock(partial, { key: 'pending:' + doneBlocks.length, live: true, typing: true });
        p.phase = '正在撰写…';
      } else if (partial && partial.t === 'view') {
        html += E.renderBlock(partial, {
          key: 'pending:' + doneBlocks.length,
          live: true,
          detailOpen: S.detailOpen
        });
        p.phase = '正在画图…';
      } else if (partial && partial.t === 'quiz') {
        html += E.renderBlock(partial, { key: 'pending:' + doneBlocks.length, live: true, quizStates: S.quizStates, busy: true });
        p.phase = '正在出 10 秒小题…';
      } else if (!doneBlocks.length && scanned.tail < 0 && str(p.text)) {
        html += '<div class="md a-text typing">' + E.renderMarkdown(p.text) + '</div>';
      }
    } else if (arr(p.blocks).length > 0) {
      html = p.blocks.map(function (b, i) {
        return E.renderBlock(b, {
          key: 'pending:' + i,
          live: true,
          detailOpen: S.detailOpen,
          quizStates: S.quizStates,
          busy: true
        });
      }).join('');
    }

    return html + '<div class="status-pill" id="pending-status">' + esc(pendingStatusText()) + '</div>';
  }

  function pendingStatusText() {
    var p = S.pending;
    if (!p) return '';
    var sec = Math.max(0, Math.round((Date.now() - p.started) / 1000));
    var label = p.status || p.phase || (str(p.text) ? '正在回答' : '正在思考');
    return label + ' · ' + sec + ' 秒';
  }

  function noteCardHTML(n) {
    var qs = pageQAs(n.t);
    var isPend = S.pending && S.pending.t === n.t;
    var isDraft = S.draft && S.draft.t === n.t;
    var count = qs.length + (isPend ? 1 : 0);

    var body = qs.map(function (q) {
      var blocksHtml = arr(q.blocks).map(function (b, idx) {
        return E.renderBlock(b, {
          key: q.id + ':' + idx,
          qaId: q.id,
          blockIdx: idx,
          detailOpen: S.detailOpen,
          quizStates: S.quizStates,
          busy: Boolean(S.pending),
          allowKeep: false
        });
      }).join('');
      return '<div class="cq">' + esc(q.q) + '</div><div class="ca">' + blocksHtml + '</div>';
    }).join('');

    if (isPend) {
      body += '<div class="cq">' + esc(S.pending.q) + '</div><div class="ca" id="pending">' + pendingInnerHTML() + '</div>';
    }

    var btns = (count > 1 ? '<span class="num">' + count + ' 轮问答</span>' : '<span></span>') +
      (isDraft && !isPend
        ? '<button type="button" class="linkish" data-cancel-draft="1">取消</button>'
        : (qs.length ? '<span class="card-acts">' + cpickHTML(n.t) + delNoteHTML(n.t) + '</span>' : ''));

    return '<div class="note-card' + (S.activeCard === n.t ? ' on' : '') + '"' +
      ' data-note-card="' + esc(n.t) + '" data-qa="' + esc(n.anchor.qa) + '"' + tagAttr(n.t) + '>' +
      '<div class="note-card-head" data-note-head="' + esc(n.t) + '">' +
        '<div class="card-quote">' + esc(n.anchor.text) + '</div>' +
        (qs.length ? '<button type="button" class="card-expand-btn" data-expand-note="' + esc(n.t) + '" title="展开为完整学习页">整页 ↗</button>' : '') +
      '</div>' +
      (body ? '<div class="card-body">' + body + '</div>' : '') +
      '<div class="card-foot">' +
        '<textarea class="card-input" rows="1" data-note-input="' + esc(n.t) + '" placeholder="' + (count ? '继续追问这段…' : '想问这段什么？（Enter 发送）') + '">' + esc(S.cardInputs[n.t] || '') + '</textarea>' +
        '<div class="card-btns">' + btns + '</div>' +
      '</div>' +
    '</div>';
  }

  function emptyTopicHTML() {
    var starters = arr(S.topic && S.topic.starters).filter(str);
    return '<section class="empty-topic">' +
      '<h1>' + esc((S.topic && S.topic.title) || '新话题') + '</h1>' +
      (S.topic && str(S.topic.scope) ? '<p class="hint" style="font-size:14.5px">' + esc(S.topic.scope) + '</p>' : '') +
      (starters.length
        ? '<div class="empty-starters">' + starters.map(function (q, i) {
            return '<button type="button" class="fq-btn" data-topic-starter="' + i + '">' + esc(q) + '</button>';
          }).join('') + '</div>'
        : '<p class="hint">在下方输入你想弄懂的问题，AI 会边讲边画帮你搭出清晰的思维模型。</p>') +
    '</section>';
  }

  function renderStudy(scrollToBottom) {
    if (S.view !== 'study') return;
    var scrollEl = $('stream-scroll');
    var prevTop = scrollEl ? scrollEl.scrollTop : 0;
    var atBottom = scrollEl ? (scrollEl.scrollHeight - prevTop - scrollEl.clientHeight < 90) : false;
    var focusedInput = document.activeElement && document.activeElement.dataset && document.activeElement.dataset.noteInput;

    var t = S.page;
    var qs = pageQAs(t);
    var pendHere = S.pending && S.pending.t === t && !S.pending.card;

    var mainHtml = '';
    if (t === R.RT_PAGE) {
      mainHtml = R.renderRetellCollection(S.qas, S.draft, S.page, {
        pageLabel: pageLabel,
        tagAttr: tagAttr,
        ago: ago
      });
    } else {
      var head = t ? threadHeadHTML(t) : contextBannerHTML();
      var qaList = qs.map(qaHTML).join('');
      if (pendHere) {
        qaList += '<article class="qa"><div class="qa-q">' + esc(S.pending.q) + '</div><div class="qa-a" id="pending">' + pendingInnerHTML() + '</div></article>';
      }
      mainHtml = head + (qaList || (!t ? emptyTopicHTML() : ''));
    }

    var notes = [];
    for (var i = 0; i < qs.length; i++) {
      notes = notes.concat(notesOn(qs[i].id));
    }

    var tocMarkup = tocHTML();
    if ($('outline-drawer-body')) $('outline-drawer-body').innerHTML = tocMarkup;

    $('stream').innerHTML =
      '<nav class="toc" aria-label="页目录">' + tocMarkup + '</nav>' +
      '<div class="main" id="main">' + trailHTML() + mainHtml + '</div>' +
      '<aside class="rail" id="rail" aria-label="划词备注栏">' + notes.map(noteCardHTML).join('') + '</aside>';

    E.hydrateSvgs($('stream'));
    E.applySteps($('stream'), S.stepAt);

    for (var j = 0; j < qs.length; j++) {
      applyMarksToDOM(qs[j]);
      applyAnchorsToDOM(qs[j]);
    }

    document.querySelectorAll('.card-input').forEach(function (el) {
      if (el.value) fitTextarea(el, 110);
    });
    if (focusedInput) {
      var targetInp = document.querySelector('[data-note-input="' + CSS.escape(focusedInput) + '"]');
      if (targetInp) targetInp.focus({ preventScroll: true });
    }

    observeRailLayout();
    layoutRail();
    renderComposer();
    syncTopbar();

    if (scrollEl) {
      scrollEl.scrollTop = (scrollToBottom || atBottom) ? scrollEl.scrollHeight : prevTop;
    }
  }

  function renderPendingLive() {
    var el = $('pending');
    if (!S.pending) { renderStudy(false); return; }
    if (!el) { renderComposer(); return; }
    var scrollEl = $('stream-scroll');
    var atBottom = scrollEl && (scrollEl.scrollHeight - scrollEl.scrollTop - scrollEl.clientHeight < 90);

    el.innerHTML = pendingInnerHTML();
    E.hydrateSvgs(el);
    E.applySteps(el, S.stepAt);
    layoutRail();
    renderComposer();
    if (scrollEl && atBottom && !el.closest('.note-card')) {
      scrollEl.scrollTop = scrollEl.scrollHeight;
    }
  }

  function renderComposer() {
    var busy = Boolean(S.pending);
    var inCollection = S.page === R.RT_PAGE;
    var inRetell = Boolean(R.retellOf(S.qas, S.draft, S.page));
    var inp = $('ask-input');

    $('ask-form').hidden = inCollection;
    $('btn-send').hidden = busy;
    $('btn-send').disabled = busy || !S.online;
    $('btn-stop').hidden = !busy;
    if (inp) {
      inp.disabled = !S.online;
      inp.placeholder = inRetell
        ? '不看原回答，用自己的话讲一遍你理解的模型…（Enter / Ctrl+Enter 发送）'
        : '想到什么就问…（Enter / Ctrl+Enter 发送，Shift+Enter 换行）';
    }

    var st = $('ask-status');
    if (st) {
      st.textContent = !S.online ? '尚未连接本地学习引擎' : (busy ? 'AI 回答中 · ' + pendingStatusText() : '');
      st.hidden = !st.textContent;
    }

    var um = $('usage-meta');
    if (um) {
      var u = S.lastUsage;
      var inTok = u && (u.inputTokens || u.input_tokens || 0);
      var outTok = u && (u.outputTokens || u.output_tokens || 0);
      var durMs = u && (u.durationMs || u.duration_ms || 0);
      if (durMs || inTok || outTok) {
        var parts = [];
        if (durMs) parts.push((durMs / 1000).toFixed(1) + 's');
        if (inTok) parts.push('输入 ' + inTok);
        if (outTok) parts.push('输出 ' + outTok);
        um.textContent = parts.join(' · ');
        um.hidden = false;
      } else {
        um.hidden = true;
      }
    }
  }

  /* ---------- Right Rail Alignment ---------- */
  var railRo = null;
  var railFrame = 0;
  function observeRailLayout() {
    if (typeof ResizeObserver !== 'function') return;
    if (!railRo) {
      railRo = new ResizeObserver(function () {
        if (!railFrame) {
          railFrame = requestAnimationFrame(function () {
            railFrame = 0;
            layoutRail();
          });
        }
      });
    }
    railRo.disconnect();
    var main = $('main');
    if (main) railRo.observe(main);
    document.querySelectorAll('#rail .note-card').forEach(function (c) { railRo.observe(c); });
  }

  function layoutRail() {
    var rail = $('rail');
    var main = $('main');
    if (!rail || !main) return;
    var cards = Array.prototype.slice.call(rail.querySelectorAll('.note-card'));
    for (var i = 0; i < cards.length; i++) {
      var b = cards[i].querySelector('.card-body');
      if (b) b.classList.toggle('clip', b.scrollHeight > b.clientHeight + 2);
    }
    if (!cards.length || global.getComputedStyle(cards[0]).position !== 'absolute') {
      rail.style.minHeight = '';
      return;
    }
    var base = rail.getBoundingClientRect().top;
    var z = rail.currentCSSZoom || 1;
    var items = cards.map(function (c) {
      var anchorEl = main.querySelector('.cm[data-t="' + CSS.escape(c.dataset.noteCard) + '"]')
        || main.querySelector('.qa[data-qa="' + CSS.escape(c.dataset.qa) + '"]');
      var want = anchorEl ? (anchorEl.getBoundingClientRect().top - base) / z - 8 : 0;
      return { c: c, want: Math.max(0, want), h: c.offsetHeight };
    }).sort(function (a, b) { return a.want - b.want; });

    var GAP = 12;
    var pos = items.map(function (x) { return x.want; });
    var activeIdx = items.findIndex(function (x) { return x.c.dataset.noteCard === S.activeCard; });
    if (activeIdx >= 0) {
      for (var u = activeIdx - 1; u >= 0; u--) {
        pos[u] = Math.min(pos[u], pos[u + 1] - items[u].h - GAP);
      }
    }
    for (var d = 0; d < items.length; d++) {
      pos[d] = Math.max(pos[d], d ? pos[d - 1] + items[d - 1].h + GAP : 0);
    }
    for (var p = 0; p < items.length; p++) {
      items[p].c.style.top = Math.round(pos[p]) + 'px';
    }
    var last = items[items.length - 1];
    rail.style.minHeight = Math.ceil(pos[items.length - 1] + last.h + 24) + 'px';
  }

  function activateCard(t) {
    S.activeCard = t || null;
    document.querySelectorAll('#rail .note-card').forEach(function (c) {
      c.classList.toggle('on', c.dataset.noteCard === S.activeCard);
    });
    document.querySelectorAll('#main .cm').forEach(function (s) {
      s.classList.toggle('on', s.dataset.t === S.activeCard);
    });
    layoutRail();
  }

  function dropEmptyDraft() {
    var d = S.draft;
    if (!d || d.retell || str(S.cardInputs[d.t]) || (S.pending && S.pending.t === d.t)) return false;
    S.draft = null;
    if (S.activeCard === d.t) S.activeCard = null;
    renderStudy(false);
    return true;
  }

  /* ---------- Dual-Mode Streaming Turn Execution ---------- */
  function stopActiveStream(callServer) {
    var p = S.pending;
    if (!p) return;
    p.aborted = true;
    if (p.es) { try { p.es.close(); } catch (e) {} p.es = null; }
    if (p.pollTimer) { clearTimeout(p.pollTimer); p.pollTimer = 0; }
    if (p.tickTimer) { clearInterval(p.tickTimer); p.tickTimer = 0; }
    if (callServer && p.jobId) {
      apiCall('/api/turn/stop', { jobId: p.jobId }, { method: 'POST' }).catch(function () {});
    }
  }

  async function sendTurn(question, opts) {
    opts = opts || {};
    var q = String(question || '').trim();
    if (!q) return;
    if (!S.online) { toast('本地学习引擎未连接。'); return; }
    if (S.pending) { toast('上一轮还在回答中，请稍候或先点停止。'); return; }

    var t = opts.thread != null ? opts.thread : S.page;
    var draft = S.draft && S.draft.t === t ? S.draft : null;
    var anchor = opts.anchor || (draft && draft.anchor) || null;
    var retell = opts.retell || (draft && !pageQAs(t).length ? draft.retell : null) || R.retellOf(S.qas, S.draft, t);
    var mode = opts.mode || (retell ? 'retell' : (opts.card ? 'side_note' : (S.topic && S.topic.mode === 'card' ? 'card' : 'learn')));

    var p = {
      jobId: '',
      qaId: '',
      q: q,
      t: t,
      anchor: anchor,
      retell: retell,
      card: Boolean(opts.card),
      mode: mode,
      text: '',
      blocks: [],
      status: '正在启动…',
      phase: '',
      started: Date.now(),
      cursor: 0,
      aborted: false,
      es: null,
      pollTimer: 0,
      tickTimer: 0,
      raf: 0
    };

    S.pending = p;
    if (p.card) {
      delete S.cardInputs[t];
      S.activeCard = t;
    } else if ($('ask-input')) {
      $('ask-input').value = '';
      fitTextarea($('ask-input'), 150);
    }

    renderStudy(!p.card);
    p.tickTimer = setInterval(function () {
      var el = $('pending-status');
      if (el) el.textContent = pendingStatusText();
      renderComposer();
    }, 1000);

    try {
      var reqBody = {
        slug: S.slug,
        q: q,
        thread: t || '',
        mode: mode,
        model: S.settings.model
      };
      if (anchor) reqBody.anchor = anchor;
      if (retell) reqBody.retell = retell;
      if (opts.confidence) reqBody.confidence = opts.confidence;
      if (opts.hintLevel != null) reqBody.hintLevel = opts.hintLevel;

      var started = await apiCall('/api/turn/start', reqBody, { method: 'POST' });
      if (!started || !started.jobId) throw new Error('turn_start_failed');
      p.jobId = started.jobId;
      p.qaId = started.qaId || '';

      if (IS_SIDECAR || typeof global.EventSource !== 'function') {
        startPollLoop(p);
      } else {
        startSseStream(p);
      }
    } catch (e) {
      cleanupPending(p);
      toast('提问失败：' + (e.message || '请重试'));
      renderStudy(false);
    }
  }

  function schedulePendingRender(p) {
    if (p.raf) return;
    p.raf = requestAnimationFrame(function () {
      p.raf = 0;
      if (S.pending === p) renderPendingLive();
    });
  }

  function applyStreamEvent(p, ev) {
    if (!ev || typeof ev !== 'object') return false;
    var type = ev.type || ev.event || '';

    if (type === 'status') {
      p.status = ev.status || ev.message || ev.text || '';
      if (ev.reset) { p.text = ''; p.blocks = []; }
      schedulePendingRender(p);
      return false;
    }
    if (type === 'delta') {
      var chunk = typeof ev.delta === 'string' ? ev.delta : (typeof ev.text === 'string' ? ev.text : '');
      if (chunk) {
        p.text += chunk;
        p.status = '';
        schedulePendingRender(p);
      }
      return false;
    }
    if (type === 'blocks' && Array.isArray(ev.blocks)) {
      p.blocks = ev.blocks;
      p.status = '';
      schedulePendingRender(p);
      return false;
    }
    if (type === 'done') {
      finishPendingTurn(p, ev.qa, ev.usage, Boolean(ev.interrupted));
      return true;
    }
    if (type === 'error') {
      var msg = ev.message || ev.error || '回答出错';
      if (ev.qa) {
        finishPendingTurn(p, ev.qa, ev.usage, true);
      } else {
        cleanupPending(p);
        renderStudy(false);
      }
      toast(msg);
      return true;
    }
    return false;
  }

  function startSseStream(p) {
    var url = '/api/turn/stream?jobId=' + encodeURIComponent(p.jobId) + '&cursor=' + encodeURIComponent(p.cursor || 0);
    var token = readCsrfToken();
    if (token) url += '&token=' + encodeURIComponent(token);

    var es = new EventSource(url);
    p.es = es;
    var settled = false;

    function handleNamed(typeName, rawData) {
      if (settled || S.pending !== p) return;
      var parsed = null;
      try { parsed = JSON.parse(rawData); } catch (e) { parsed = { text: rawData }; }
      if (parsed && typeof parsed === 'object') {
        if (!parsed.type) parsed.type = typeName;
        if (typeof parsed.seq === 'number') p.cursor = Math.max(p.cursor, parsed.seq + 1);
        else if (typeof parsed.cursor === 'number') p.cursor = Math.max(p.cursor, parsed.cursor);
      }
      if (applyStreamEvent(p, parsed)) {
        settled = true;
        try { es.close(); } catch (e) {}
      }
    }

    ['status', 'delta', 'blocks', 'done', 'error'].forEach(function (evName) {
      es.addEventListener(evName, function (e) {
        if (evName === 'error' && typeof e.data !== 'string') return;
        handleNamed(evName, e.data);
      });
    });

    es.onmessage = function (e) {
      if (settled || S.pending !== p) return;
      try {
        var obj = JSON.parse(e.data);
        handleNamed(obj.type || obj.event || 'delta', e.data);
      } catch (err) {}
    };

    es.onerror = function () {
      if (settled || p.aborted || S.pending !== p) return;
      try { es.close(); } catch (e) {}
      p.es = null;
      // Graceful fallback to POST /api/turn/poll
      startPollLoop(p);
    };
  }

  function startPollLoop(p) {
    if (p.aborted || S.pending !== p) return;
    async function tick() {
      if (p.aborted || S.pending !== p) return;
      try {
        var res = await apiCall('/api/turn/poll', { jobId: p.jobId, cursor: p.cursor || 0 }, { method: 'POST' });
        if (S.pending !== p) return;
        if (typeof res.nextCursor === 'number') {
          p.cursor = res.nextCursor;
        }
        var evs = arr(res.events);
        var ended = false;
        for (var i = 0; i < evs.length; i++) {
          if (applyStreamEvent(p, evs[i])) {
            ended = true;
            break;
          }
        }
        if (!ended && res.done) {
          finishPendingTurn(p, res.qa, res.usage, Boolean(res.interrupted));
          return;
        }
        if (!ended && !p.aborted) {
          p.pollTimer = setTimeout(tick, 120);
        }
      } catch (e) {
        if (S.pending === p && !p.aborted) {
          p.pollTimer = setTimeout(tick, 450);
        }
      }
    }
    tick();
  }

  function cleanupPending(p) {
    if (p.es) { try { p.es.close(); } catch (e) {} p.es = null; }
    if (p.pollTimer) { clearTimeout(p.pollTimer); p.pollTimer = 0; }
    if (p.tickTimer) { clearInterval(p.tickTimer); p.tickTimer = 0; }
    if (p.raf) { cancelAnimationFrame(p.raf); p.raf = 0; }
    if (S.pending === p) S.pending = null;
  }

  function finishPendingTurn(p, serverQa, usage, interrupted) {
    cleanupPending(p);
    if (usage) S.lastUsage = usage;

    var finalQa = serverQa && serverQa.id ? serverQa : {
      id: p.qaId || newId(),
      at: nowIso(),
      q: p.q,
      thread: p.t || '',
      anchor: p.anchor || null,
      retell: p.retell || null,
      mode: p.mode,
      blocks: arr(p.blocks).length ? p.blocks : E.toBlocks(E.scan(p.text).objs, p.text),
      interrupted: Boolean(interrupted)
    };

    // Preserve step pagination position from streaming pending:* to settled qaId:*
    Object.keys(S.stepAt).forEach(function (k) {
      if (k.indexOf('pending:') === 0) {
        S.stepAt[finalQa.id + ':' + k.slice(8)] = S.stepAt[k];
        delete S.stepAt[k];
      }
    });

    var existingIdx = S.qas.findIndex(function (x) { return x.id === finalQa.id; });
    if (existingIdx >= 0) S.qas[existingIdx] = finalQa;
    else S.qas.push(finalQa);

    if (S.draft && S.draft.t === p.t) {
      S.draft = null;
    }

    renderStudy(!p.card);
    // Sync latest topic metadata if preparing finished in background
    pollTopicPreparing();
  }

  /* ---------- Highlight-to-Ask & Persistent Yellow Marks ---------- */
  function answerRoot(qaId) { return document.querySelector('#main .qa[data-qa="' + CSS.escape(qaId) + '"] .qa-a'); }
  function questionRoot(qaId) { return document.querySelector('#main .qa[data-qa="' + CSS.escape(qaId) + '"] .qa-q'); }

  function textOffset(root, node, off) {
    var r = document.createRange();
    r.setStart(root, 0);
    r.setEnd(node, off);
    return r.toString().length;
  }

  function locateRange(full, item) {
    if (!item || !str(item.text)) return null;
    var a = Number(item.start);
    var b = Number(item.end);
    if (isFinite(a) && isFinite(b) && a >= 0 && b > a && plain(full.slice(a, b)) === plain(item.text)) {
      return [a, b];
    }
    var idx = full.indexOf(item.text);
    if (idx < 0) return null;
    return [idx, idx + item.text.length];
  }

  function wrapRange(root, start, end, makeEl) {
    var w = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    var nodes = [];
    for (var n = w.nextNode(); n; n = w.nextNode()) nodes.push(n);
    var pos = 0;
    for (var i = 0; i < nodes.length; i++) {
      var node = nodes[i];
      var len = node.data.length;
      var a = Math.max(start, pos) - pos;
      var b = Math.min(end, pos + len) - pos;
      pos += len;
      if (b <= a || !node.data.slice(a, b).trim()) continue;
      // Avoid wrapping inside UI controls like quiz buttons / detail buttons
      if (node.parentElement && node.parentElement.closest('button, input, textarea, .st-bar, .quiz-foot')) continue;
      var target = node;
      if (a > 0) target = target.splitText(a);
      if (b - a < target.data.length) target.splitText(b - a);
      var wrapper = makeEl(target.parentNode && target.parentNode.namespaceURI === SVG_NS);
      target.parentNode.insertBefore(wrapper, target);
      wrapper.appendChild(target);
    }
  }

  function applyMarksToDOM(qa) {
    ['a', 'q'].forEach(function (which) {
      var root = which === 'q' ? questionRoot(qa.id) : answerRoot(qa.id);
      var list = arr(which === 'q' ? qa.qmarks : qa.marks);
      if (!root || !list.length) return;
      var full = root.textContent;
      list.forEach(function (m, idx) {
        var r = locateRange(full, m);
        if (r) {
          wrapRange(root, r[0], r[1], function (isSvg) {
            var el = isSvg ? document.createElementNS(SVG_NS, 'tspan') : document.createElement('mark');
            el.setAttribute('class', 'hl');
            el.dataset.m = String(idx);
            el.dataset.in = which;
            return el;
          });
        }
      });
    });
  }

  function applyAnchorsToDOM(qa) {
    var root = answerRoot(qa.id);
    if (!root) return;
    var full = root.textContent;
    var ns = notesOn(qa.id);
    for (var i = 0; i < ns.length; i++) {
      var note = ns[i];
      var r = locateRange(full, note.anchor);
      if (r) {
        wrapRange(root, r[0], r[1], function (isSvg) {
          var el = isSvg ? document.createElementNS(SVG_NS, 'tspan') : document.createElement('span');
          el.setAttribute('class', 'cm' + (S.activeCard === note.t ? ' on' : ''));
          el.dataset.t = note.t;
          var c = colorOf(note.t);
          if (c) el.dataset.tag = c;
          return el;
        });
      }
    }
  }

  function trimRange(full, start, end) {
    var a = Math.min(start, end);
    var b = Math.max(start, end);
    while (a < b && /\s/.test(full[a])) a++;
    while (b > a && /\s/.test(full[b - 1])) b--;
    return [a, b];
  }

  function readSelectionInfo() {
    var sel = global.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    var r = sel.getRangeAt(0);
    var findContainer = function (n) {
      var el = n.nodeType === 1 ? n : n.parentElement;
      return el && el.closest('#main .qa[data-qa] .qa-a, #main .qa[data-qa] .qa-q');
    };
    var root = findContainer(r.startContainer);
    if (!root || root !== findContainer(r.endContainer)) return null;
    if (!sel.toString().trim()) return null;
    var qaEl = root.closest('.qa');
    var qa = qaEl && qaById(qaEl.dataset.qa);
    if (!qa) return null;
    return {
      qa: qa,
      in: root.classList.contains('qa-q') ? 'q' : 'a',
      start: textOffset(root, r.startContainer, r.startOffset),
      end: textOffset(root, r.endContainer, r.endOffset),
      full: root.textContent,
      rect: r.getBoundingClientRect()
    };
  }

  function showSelBar(info, rect) {
    S.selInfo = info;
    var bar = $('selbar');
    bar.innerHTML =
      (info.in === 'a' ? '<button type="button" data-sb="note">问 AI</button>' : '') +
      (info.markIdx != null
        ? '<button type="button" data-sb="unmark">取消标黄</button>'
        : '<button type="button" data-sb="mark">标黄</button>');
    bar.hidden = false;
    var w = bar.offsetWidth;
    var h = bar.offsetHeight;
    var topLimit = $('topbar').getBoundingClientRect().bottom + 6;
    var top = rect.top - h - 10 < topLimit ? rect.bottom + 10 : rect.top - h - 10;
    bar.style.top = Math.min(global.innerHeight - h - 8, Math.max(topLimit, top)) + 'px';
    bar.style.left = Math.max(8, Math.min(global.innerWidth - w - 8, rect.left + rect.width / 2 - w / 2)) + 'px';
  }

  function hideSelBar() {
    $('selbar').hidden = true;
    S.selInfo = null;
  }

  function handleSelAction(act) {
    var info = S.selInfo;
    hideSelBar();
    var sel = global.getSelection();
    if (sel) sel.removeAllRanges();
    if (!info) return;

    var trimmed = trimRange(info.full, info.start, info.end);
    var a = trimmed[0];
    var b = trimmed[1];
    if (b <= a) return;

    if (act === 'note') {
      if (S.draft && S.pending && S.pending.t === S.draft.t) {
        toast('当前备注还在回答，请稍等。');
        return;
      }
      var threadId = newId();
      S.draft = {
        t: threadId,
        anchor: { qa: info.qa.id, start: a, end: b, text: info.full.slice(a, b) }
      };
      S.activeCard = threadId;
      renderStudy(false);
      var inp = document.querySelector('[data-note-input="' + CSS.escape(threadId) + '"]');
      if (inp) inp.focus({ preventScroll: true });
      return;
    }

    var key = info.in === 'q' ? 'qmarks' : 'marks';
    var list = arr(info.qa[key]).slice();
    if (act === 'mark') {
      var keep = [];
      for (var i = 0; i < list.length; i++) {
        var m = list[i];
        if (m.end < a || m.start > b) keep.push(m);
        else { a = Math.min(a, m.start); b = Math.max(b, m.end); }
      }
      keep.push({ id: newId(), start: a, end: b, text: info.full.slice(a, b) });
      keep.sort(function (x, y) { return x.start - y.start; });
      info.qa[key] = keep;
    } else if (act === 'unmark' && info.markIdx != null) {
      list.splice(info.markIdx, 1);
      info.qa[key] = list;
    }
    renderStudy(false);
    var payload = {};
    payload[key] = info.qa[key];
    apiCall('/api/qa/mutate', { slug: S.slug, action: 'mark', qaId: info.qa.id, payload: payload }, { method: 'POST' })
      .catch(function () { toast('标记保存失败，请稍后重试。'); });
  }

  /* ---------- 18-Color Picker, Keep Model & Soft Delete ---------- */
  function openColorPop(btn, threadId) {
    var pop = $('cpop');
    var cur = colorOf(threadId);
    pop.innerHTML = PAGE_TAGS.map(function (pair) {
      return '<button type="button" class="sw' + (pair[0] === cur ? ' on' : '') + '" data-tag="' + pair[0] + '" data-set-color="' + pair[0] + '" title="' + pair[1] + '" aria-label="' + pair[1] + '"></button>';
    }).join('') + (cur ? '<button type="button" class="sw-none" data-set-color="">清除颜色</button>' : '');
    pop.hidden = false;
    S.cpopThread = threadId;
    var r = btn.getBoundingClientRect();
    var w = pop.offsetWidth;
    var h = pop.offsetHeight;
    pop.style.left = Math.max(8, Math.min(global.innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + 'px';
    pop.style.top = (r.bottom + 6 + h > global.innerHeight - 8 ? r.top - h - 6 : r.bottom + 6) + 'px';
  }

  function closeColorPop() {
    $('cpop').hidden = true;
    S.cpopThread = null;
  }

  async function applyPageColor(threadId, color) {
    var head = headOf(threadId);
    if (!head) return;
    head.color = color || '';
    renderStudy(false);
    if (!$('mapview').hidden) openMapOverlay();
    try {
      await apiCall('/api/qa/mutate', {
        slug: S.slug,
        action: 'color',
        qaId: head.id,
        payload: { color: color || '' }
      }, { method: 'POST' });
    } catch (e) {
      toast('保存页签颜色失败。');
    }
  }

  async function toggleKeepDiagram(qaId, blockIndex, subKind) {
    var qa = qaById(qaId);
    var b = qa && arr(qa.blocks)[blockIndex];
    if (!b) return;
    var ts = nowIso();
    if (b.kind === 'retell_diff' && subKind === 'user') {
      if (b.keptUser) delete b.keptUser; else b.keptUser = ts;
    } else if (b.kind === 'retell_diff') {
      if (b.keptFixed || b.kept) { delete b.keptFixed; delete b.kept; }
      else { b.keptFixed = ts; b.kept = ts; }
    } else {
      if (b.kept) delete b.kept; else b.kept = ts;
    }
    renderStudy(false);
    try {
      var res = await apiCall('/api/qa/mutate', {
        slug: S.slug,
        action: 'keepModel',
        qaId: qaId,
        payload: { blockIndex: blockIndex, side: subKind || undefined }
      }, { method: 'POST' });
      if (res && res.qa) {
        var idx = S.qas.findIndex(function (x) { return x.id === qaId; });
        if (idx >= 0) S.qas[idx] = res.qa;
        renderStudy(false);
      }
      toast('已更新首页「思维模型」收藏');
    } catch (e) {
      toast('更新思维模型收藏失败。');
    }
  }

  async function deleteNoteThread(threadId) {
    var pages = notePagesTree(threadId);
    var parent = parentOf(threadId);
    S.delNoteArm = null;
    clearTimeout(S.delNoteTimer);

    // Delete leaf threads up to target
    var toDeleteThreads = pages.slice().reverse();
    try {
      for (var i = 0; i < toDeleteThreads.length; i++) {
        var tid = toDeleteThreads[i];
        var h = headOf(tid);
        await apiCall('/api/qa/mutate', {
          slug: S.slug,
          action: 'deleteThread',
          qaId: h ? h.id : '',
          payload: { thread: tid }
        }, { method: 'POST' });
      }
      S.qas = S.qas.filter(function (q) { return pages.indexOf(pageOf(q)) < 0; });
      if (pages.indexOf(S.page) >= 0) {
        navigatePage(parent, { pushHistory: false });
      } else {
        renderStudy(false);
      }
      toast('已将备注移入回收目录');
    } catch (e) {
      toast('删除备注失败：' + (e.message || ''));
    }
  }

  /* ---------- Topic Map Overlay ---------- */
  function openMapOverlay() {
    var cols = [];
    function collect(t, depth) {
      if (!cols[depth]) cols[depth] = [];
      cols[depth].push(t);
      var qs = pageQAs(t);
      for (var i = 0; i < qs.length; i++) {
        var ns = notesOn(qs[i].id);
        for (var j = 0; j < ns.length; j++) {
          if (pageQAs(ns[j].t).length) collect(ns[j].t, depth + 1);
        }
      }
    }
    collect('', 0);
    var rts = R.retellPages(S.qas, S.draft, S.page).filter(function (t) { return pageQAs(t).length > 0; });
    if (rts.length) cols.push(rts);

    var html = cols.map(function (colPages, idx) {
      var title = idx === 0 ? '主学习页' : (rts.length && idx === cols.length - 1 ? '复述页' : '第 ' + idx + ' 层备注');
      var blocks = colPages.map(function (t) {
        var qs = pageQAs(t);
        return '<div class="mblock' + (t === S.page ? ' cur' : '') + '"' + tagAttr(t) + '>' +
          '<button type="button" class="mb-h" data-go="' + esc(t) + '">' + esc(pageLabel(t)) + '</button>' +
          qs.map(function (q) {
            return '<button type="button" class="mb-q" data-go="' + esc(t) + '" data-qa="' + esc(q.id) + '">' + esc(shortText(q.q, 60)) + '</button>';
          }).join('') +
        '</div>';
      }).join('');
      return '<div class="map-col"><span class="hint">' + esc(title) + '</span>' + blocks + '</div>';
    }).join('');

    $('map-scroll').innerHTML = S.qas.length ? '<div class="map-tree">' + html + '</div>' : '<p class="hint">本话题还没有问答记录。</p>';
    $('mapview').hidden = false;
    syncTopbar();
  }

  /* ---------- Archive Actions (Card Complete / Checkpoint / Review) ---------- */
  async function completeCard(batchFile, cardId) {
    if (!batchFile || !cardId) {
      toast('缺少卡片批次信息，无法写回存档。');
      return;
    }
    var key = batchFile + '::' + cardId;
    S.completingCardKey = key;
    if (S.view === 'home') renderHome();

    try {
      var res = await apiCall('/api/archive/card-complete', { batchFile: batchFile, cardId: cardId }, { method: 'POST' });
      var fresh = await apiCall('/api/archive', undefined, { method: 'GET' });
      S.archive = fresh;
      S.completingCardKey = '';
      if (S.view === 'home') renderHome();
      else {
        renderStudy(false);
        if (!$('archive-drawer').hidden) AV.renderDrawer($('archive-drawer-body'), S.archive);
      }
      var prog = res && res.batchProgress ? (res.batchProgress.text || '') : '';
      toast('卡片 ' + cardId + ' 已标为已学并同步写回存档' + (prog ? '（本批 ' + prog + '）' : ''));
    } catch (e) {
      S.completingCardKey = '';
      if (S.view === 'home') renderHome();
      toast('写回学习存档失败：' + (e.message || ''));
    }
  }

  function closeAllPopovers() {
    hideSelBar();
    closeColorPop();
    if ($('outline-drawer')) $('outline-drawer').hidden = true;
    if ($('archive-drawer')) $('archive-drawer').hidden = true;
    if ($('modal')) $('modal').hidden = true;
  }

  /* ---------- Event Delegation & Keyboard Shortcuts ---------- */
  function bindEvents() {
    // Topbar actions
    $('btn-home').addEventListener('click', showHome);
    $('btn-back').addEventListener('click', goBack);
    $('btn-brand-root').addEventListener('click', function () {
      if (S.view === 'study') navigatePage('');
      else showHome();
    });
    $('btn-retells').addEventListener('click', function () { navigatePage(R.RT_PAGE); });
    $('btn-map').addEventListener('click', openMapOverlay);
    $('map-close').addEventListener('click', function () { $('mapview').hidden = true; syncTopbar(); });

    $('btn-outline-drawer').addEventListener('click', function () {
      $('outline-drawer-body').innerHTML = tocHTML();
      $('outline-drawer').hidden = false;
    });
    $('outline-drawer-close').addEventListener('click', function () { $('outline-drawer').hidden = true; });
    $('outline-drawer').addEventListener('click', function (e) {
      if (e.target === $('outline-drawer')) $('outline-drawer').hidden = true;
    });

    $('btn-archive-drawer').addEventListener('click', function () {
      AV.renderDrawer($('archive-drawer-body'), S.archive);
      $('archive-drawer').hidden = false;
    });
    $('archive-drawer-close').addEventListener('click', function () { $('archive-drawer').hidden = true; });
    $('archive-drawer').addEventListener('click', function (e) {
      if (e.target === $('archive-drawer')) $('archive-drawer').hidden = true;
    });

    $('model-select').addEventListener('change', function (e) {
      var val = e.target.value;
      S.settings.model = val;
      apiCall('/api/settings', { model: val }, { method: 'POST' }).catch(function () {});
      toast('已切换模型：' + val);
    });

    $('toggle-read-anywhere').addEventListener('change', function (e) {
      var checked = Boolean(e.target.checked);
      S.settings.readAnywhere = checked;
      apiCall('/api/settings', { readAnywhere: checked }, { method: 'POST' }).catch(function () {});
      toast(checked ? '已开启跨目录读码权限' : '已切换为仅读当前项目与学习档案');
    });

    if ($('btn-palette')) {
      $('btn-palette').addEventListener('click', function () {
        var cur = normalizePalette(document.documentElement.getAttribute('data-palette'));
        var next = PALETTE_ORDER[(PALETTE_ORDER.indexOf(cur) + 1) % PALETTE_ORDER.length];
        applyPalette(next, true);
        var msg = next === 'sakura'
          ? '已切换为樱花粉雪配色'
          : (next === 'classic' ? '已切回经典编辑风配色' : '已切换为马卡龙配色');
        toast(msg);
      });
    }

    $('btn-theme').addEventListener('click', function () {
      var cur = document.documentElement.getAttribute('data-theme-pref') || (IS_SIDECAR ? 'host' : 'auto');
      var order = IS_SIDECAR ? ['host', 'light', 'dark'] : ['auto', 'light', 'dark'];
      var next = order[(order.indexOf(cur) + 1) % order.length];
      applyTheme(next, true);
    });

    $('btn-open-browser').addEventListener('click', async function () {
      try {
        var res = await apiCall('/api/open-browser', { path: currentRoutePath() }, { method: 'POST' });
        toast('已在系统浏览器打开：' + ((res && res.url) || '大屏网页'));
      } catch (e) {
        toast('拉起系统浏览器失败：' + (e.message || ''));
      }
    });

    // Home ask form
    var homeInput = $('home-ask-input');
    homeInput.addEventListener('input', function () { fitTextarea(homeInput, 180); });
    homeInput.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        startNewTopic(homeInput.value, { mode: 'free' });
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        startNewTopic(homeInput.value, { mode: 'free' });
      }
    });
    $('home-ask-form').addEventListener('submit', function (e) {
      e.preventDefault();
      startNewTopic(homeInput.value, { mode: 'free' });
    });

    // Study composer
    var askInput = $('ask-input');
    askInput.addEventListener('input', function () { fitTextarea(askInput, 150); });
    askInput.addEventListener('keydown', function (e) {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        sendTurn(askInput.value);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
        e.preventDefault();
        sendTurn(askInput.value);
      }
    });
    $('ask-form').addEventListener('submit', function (e) {
      e.preventDefault();
      sendTurn(askInput.value);
    });
    $('btn-stop').addEventListener('click', function () {
      var cur = S.pending;
      if (!cur) return;
      if (cur.jobId) {
        apiCall('/api/turn/stop', { jobId: cur.jobId }, { method: 'POST' }).catch(function () {});
        toast('正在停止回答，下轮提问会自动接续上下文…');
        setTimeout(function () {
          if (S.pending === cur) {
            finishPendingTurn(cur, null, null, true);
          }
        }, 1500);
      } else {
        stopActiveStream(false);
        cleanupPending(cur);
        renderStudy(false);
      }
    });

    // Side note card inputs
    $('stream').addEventListener('input', function (e) {
      var inp = e.target.closest && e.target.closest('[data-note-input]');
      if (!inp) return;
      S.cardInputs[inp.dataset.noteInput] = inp.value;
      fitTextarea(inp, 110);
      layoutRail();
    });
    $('stream').addEventListener('keydown', function (e) {
      var inp = e.target.closest && e.target.closest('[data-note-input]');
      if (inp) {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          sendTurn(inp.value, { thread: inp.dataset.noteInput, card: true });
          return;
        }
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
          e.preventDefault();
          sendTurn(inp.value, { thread: inp.dataset.noteInput, card: true });
          return;
        }
        if (e.key === 'Escape') {
          e.preventDefault();
          inp.blur();
          if (!dropEmptyDraft()) activateCard(null);
        }
        return;
      }
      // Keyboard Left/Right on focused step diagram
      var st = e.target.closest && e.target.closest('.st');
      if (st && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        var delta = e.key === 'ArrowLeft' ? -1 : 1;
        E.setStep(st, E.stepOf(st) + delta, S.stepAt, layoutRail);
      }
    });

    // Modal controls
    $('modal-close').addEventListener('click', function () { $('modal').hidden = true; });
    $('modal').addEventListener('click', function (e) { if (e.target === $('modal')) $('modal').hidden = true; });
    $('modal-jump').addEventListener('click', function () {
      var tgt = S.modalJumpTarget;
      $('modal').hidden = true;
      if (tgt && tgt.slug) {
        openTopic(tgt.slug, { thread: tgt.thread || '', qaId: tgt.qaId || '' });
      }
    });

    // Selection bar
    $('selbar').addEventListener('mousedown', function (e) { e.preventDefault(); });
    $('selbar').addEventListener('click', function (e) {
      var b = e.target.closest('[data-sb]');
      if (b) handleSelAction(b.dataset.sb);
    });

    document.addEventListener('mouseup', function (e) {
      if (S.view !== 'study') return;
      if ($('selbar').contains(e.target)) return;
      if (e.target.closest && e.target.closest('#main .hl') && global.getSelection().isCollapsed) return;
      setTimeout(function () {
        var info = readSelectionInfo();
        if (info) showSelBar(info, info.rect);
        else hideSelBar();
      }, 0);
    });

    $('stream-scroll').addEventListener('scroll', function () {
      if (!$('cpop').hidden) closeColorPop();
      if (!$('selbar').hidden) hideSelBar();
    }, { passive: true });

    // Global Escape handler (prevents host stealing Escape)
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        var anyOpen = !$('modal').hidden || !$('mapview').hidden || !$('outline-drawer').hidden || !$('archive-drawer').hidden || !$('selbar').hidden || !$('cpop').hidden;
        if (anyOpen) {
          e.preventDefault();
          e.stopPropagation();
          closeAllPopovers();
          $('mapview').hidden = true;
          syncTopbar();
        }
      }
    });

    // Unified click delegation
    document.addEventListener('click', function (e) {
      var x = e.target;

      // File anchor clicks (anywhere: change cards, instance code blocks, markdown file:/// links)
      var fileBtn = x.closest('[data-file-uri]');
      if (fileBtn) {
        e.preventDefault();
        openCodeAnchor(fileBtn.dataset.fileUri, fileBtn.dataset.filePath || fileBtn.textContent);
        return;
      }

      // 2-click delete topic on Home
      var delTopicBtn = x.closest('[data-del-topic]');
      if (delTopicBtn) {
        e.preventDefault();
        var slug = delTopicBtn.dataset.delTopic;
        if (S.delTopicArm === slug) {
          S.delTopicArm = null;
          clearTimeout(S.delTopicTimer);
          apiCall('/api/topic/delete', { slug: slug }, { method: 'POST' }).then(function () {
            S.topics = S.topics.filter(function (t) { return t.slug !== slug; });
            S.mindModels = S.mindModels.filter(function (m) { return m.slug !== slug; });
            renderHome();
            toast('已移入回收目录 _deleted/');
          }).catch(function () { toast('删除失败，请稍后重试。'); });
        } else {
          S.delTopicArm = slug;
          clearTimeout(S.delTopicTimer);
          S.delTopicTimer = setTimeout(function () { S.delTopicArm = null; renderHome(); }, 5000);
          renderHome();
        }
        return;
      }
      if (S.delTopicArm) { S.delTopicArm = null; clearTimeout(S.delTopicTimer); if (S.view === 'home') renderHome(); }

      // 2-click delete note thread
      var delNoteBtn = x.closest('[data-del-note]');
      if (delNoteBtn) {
        var tid = delNoteBtn.dataset.delNote;
        if (S.delNoteArm === tid) {
          deleteNoteThread(tid);
        } else {
          S.delNoteArm = tid;
          clearTimeout(S.delNoteTimer);
          S.delNoteTimer = setTimeout(function () { S.delNoteArm = null; renderStudy(false); }, 5000);
          renderStudy(false);
        }
        return;
      }
      if (S.delNoteArm) { S.delNoteArm = null; clearTimeout(S.delNoteTimer); if (S.view === 'study') renderStudy(false); }

      // Color picker
      var cpick = x.closest('[data-cpick]');
      if (cpick) { openColorPop(cpick, cpick.dataset.cpick); return; }
      var sw = x.closest('[data-set-color]');
      if (sw) { applyPageColor(S.cpopThread, sw.dataset.setColor); closeColorPop(); return; }
      if (!$('cpop').hidden) closeColorPop();

      // Home starter prompt
      var hs = x.closest('[data-home-starter]');
      if (hs) {
        var q = DEFAULT_STARTERS[Number(hs.dataset.homeStarter)];
        if (q) startNewTopic(q, { mode: 'free' });
        return;
      }

      // Archive filter tabs
      var fb = x.closest('[data-filter-batch]');
      if (fb) { AV.setFilter('batch', fb.dataset.filterBatch); renderHome(); return; }
      var fp = x.closest('[data-filter-plugin]');
      if (fp) { AV.setFilter('plugin', fp.dataset.filterPlugin); renderHome(); return; }
      var fs = x.closest('[data-filter-status]');
      if (fs) { AV.setFilter('status', fs.dataset.filterStatus); renderHome(); return; }

      // Start change card topic
      var sc = x.closest('[data-start-card]');
      if (sc) {
        var card = AV.findCard(S.archive, sc.dataset.batchFile, sc.dataset.startCard);
        if (card) {
          startNewTopic('带我学待学卡片 ' + card.id + '：' + card.title, {
            mode: 'card',
            turnMode: 'card',
            cardRef: {
              batchFile: card.batchFile,
              cardId: card.id,
              title: card.title,
              plugin: card.plugin,
              summary: card.summary,
              concepts: card.concepts,
              repoPath: card.repoPath
            },
            projectPath: card.repoPath || S.workspacePath
          });
        }
        return;
      }

      // Complete change card manually
      var cc = x.closest('[data-complete-card]');
      if (cc) {
        completeCard(cc.dataset.batchFile, cc.dataset.completeCard);
        return;
      }

      // Complete current card topic from study banner / quiz
      if (x.closest('[data-card-pass]')) {
        var ref = S.topic && S.topic.cardRef;
        if (ref) completeCard(ref.batchFile, ref.cardId || ref.id);
        return;
      }

      // Resume project checkpoint
      var rp = x.closest('[data-resume-project]');
      if (rp) {
        var projName = rp.dataset.resumeProject;
        var proj = arr(S.archive && S.archive.projects).find(function (p) { return p.name === projName; }) || arr(S.archive && S.archive.projects)[0];
        $('archive-drawer').hidden = true;
        if (proj) {
          var bp = proj.breakpoint && (proj.breakpoint.inProgress || proj.breakpoint.summary) || '';
          startNewTopic('继续闯关项目 ' + proj.name + ' 第 ' + (proj.currentStage || 1) + ' 关' + (bp ? '（接上次断点：' + shortText(bp, 70) + '）' : ''), {
            mode: 'checkpoint',
            turnMode: 'learn',
            projectPath: proj.path || S.workspacePath
          });
        }
        return;
      }

      // Review pool 10s check
      var rv = x.closest('[data-review-idx]');
      if (rv) {
        var item = arr(S.archive && S.archive.reviewPool)[Number(rv.dataset.reviewIdx)];
        $('archive-drawer').hidden = true;
        if (item) {
          startNewTopic('给我来一道 10 秒抽查复习题：' + item.title, {
            mode: 'review',
            turnMode: 'review'
          });
        }
        return;
      }

      // Open existing topic from Home
      var ot = x.closest('[data-open-topic]');
      if (ot) { openTopic(ot.dataset.openTopic); return; }

      // Open mind model lightbox
      var om = x.closest('[data-open-model]');
      if (om) {
        var m = S.mindModels[Number(om.dataset.openModel)];
        if (m) {
          $('modal-title').textContent = m.title || '思维模型';
          $('modal-body').innerHTML = '<div class="dw">' + E.sanitizeSvg(m.svg) + '</div>' +
            (str(m.alt) ? '<p class="hint" style="margin-top:12px">' + esc(m.alt) + '</p>' : '');
          E.hydrateSvgs($('modal-body'));
          S.modalJumpTarget = { slug: m.slug, thread: m.thread || '', qaId: m.qaId || m.qa || '' };
          $('modal-jump').hidden = !m.slug;
          $('modal').hidden = false;
        }
        return;
      }

      // Topic starter inside empty study page
      var ts = x.closest('[data-topic-starter]');
      if (ts) {
        var sq = arr(S.topic && S.topic.starters)[Number(ts.dataset.topicStarter)];
        if (sq) sendTurn(sq);
        return;
      }

      // Dual-layer [data-detail] toggle
      var dt = x.closest('[data-detail-toggle]');
      if (dt) {
        var dKey = dt.dataset.detailToggle;
        var nextOpen = !S.detailOpen.has(dKey);
        if (nextOpen) S.detailOpen.add(dKey); else S.detailOpen.delete(dKey);
        dt.classList.toggle('on', nextOpen);
        dt.setAttribute('aria-pressed', nextOpen ? 'true' : 'false');
        dt.textContent = nextOpen ? '收起底层细节' : '展开底层细节 / 文件路径';
        var dwEl = document.querySelector('.dw[data-dw-key="' + CSS.escape(dKey) + '"]');
        if (dwEl) dwEl.classList.toggle('detail-hidden', !nextOpen);
        layoutRail();
        return;
      }

      // Step pagination buttons & dots
      var sm = x.closest('[data-stmove], [data-stgo]');
      if (sm) {
        var stEl = sm.closest('.st');
        var nextIdx = sm.dataset.stgo != null ? Number(sm.dataset.stgo) : (E.stepOf(stEl) + Number(sm.dataset.stmove));
        E.setStep(stEl, nextIdx, S.stepAt, layoutRail);
        return;
      }

      // Quiz interactions
      var qc = x.closest('[data-quiz-choice]');
      if (qc) {
        var qk = qc.dataset.quizChoice;
        var stObj = S.quizStates.get(qk) || { choice: -1, confidence: '', revealedHints: 0, submitted: false };
        stObj.choice = Number(qc.dataset.idx);
        S.quizStates.set(qk, stObj);
        renderStudy(false);
        return;
      }
      var qf = x.closest('[data-quiz-conf]');
      if (qf) {
        var qk2 = qf.dataset.quizConf;
        var stObj2 = S.quizStates.get(qk2) || { choice: -1, confidence: '', revealedHints: 0, submitted: false };
        stObj2.confidence = qf.dataset.conf;
        S.quizStates.set(qk2, stObj2);
        renderStudy(false);
        return;
      }
      var qh = x.closest('[data-quiz-hint]');
      if (qh) {
        var qk3 = qh.dataset.quizHint;
        var stObj3 = S.quizStates.get(qk3) || { choice: -1, confidence: '', revealedHints: 0, submitted: false };
        stObj3.revealedHints = (stObj3.revealedHints || 0) + 1;
        S.quizStates.set(qk3, stObj3);
        renderStudy(false);
        return;
      }
      var qsub = x.closest('[data-quiz-submit]');
      if (qsub) {
        var qk4 = qsub.dataset.quizSubmit;
        var parts = qk4.split(':');
        var srcQa = qaById(parts[0]);
        var quizBlock = srcQa && arr(srcQa.blocks)[Number(parts[1])];
        var stObj4 = S.quizStates.get(qk4) || { choice: -1, confidence: '', revealedHints: 0, submitted: false };
        var pickedText = quizBlock && arr(quizBlock.choices)[stObj4.choice]
          ? arr(quizBlock.choices)[stObj4.choice]
          : '我的作答';
        var confLabel = stObj4.confidence || '未选把握度';
        var hintLv = stObj4.revealedHints || 0;
        stObj4.submitted = true;
        S.quizStates.set(qk4, stObj4);
        sendTurn('我选：' + pickedText + '（把握度：' + confLabel + (hintLv ? '，用了 R0–R' + (hintLv - 1) + ' 提示' : '，未看提示') + '）', {
          mode: 'quiz_eval',
          confidence: confLabel,
          hintLevel: hintLv
        });
        return;
      }

      // Retell icon on QA card
      var rtb = x.closest('[data-retell]');
      if (rtb) {
        var targetQaId = rtb.dataset.retell;
        var existing = R.retellsOf(S.qas, S.draft, S.page, targetQaId);
        if (existing.length) {
          navigatePage(existing[0]);
        } else if (S.draft && S.draft.retell && S.draft.retell.qa === targetQaId) {
          navigatePage(S.draft.t);
        } else {
          navigatePage(newId(), { retellQaId: targetQaId });
          if ($('ask-input') && !$('ask-input').disabled) $('ask-input').focus({ preventScroll: true });
        }
        return;
      }

      // Bookmark mind model icon
      var kp = x.closest('[data-keep]');
      if (kp) {
        toggleKeepDiagram(kp.dataset.keep, Number(kp.dataset.i), kp.dataset.sub || '');
        return;
      }

      // Jump to source QA from Retell page ("看原回答")
      var gq = x.closest('[data-goqa]');
      if (gq) {
        var source = qaById(gq.dataset.goqa);
        if (source) navigatePage(pageOf(source), { qaId: source.id, flash: true });
        return;
      }

      // Navigate via TOC / Trail / Map / Retell Collection
      var goEl = x.closest('[data-go]');
      if (goEl) {
        $('outline-drawer').hidden = true;
        navigatePage(goEl.dataset.go, { qaId: goEl.dataset.qa || '', flash: Boolean(goEl.dataset.qa) });
        return;
      }

      // Back to parent passage from Note page
      var bn = x.closest('[data-back-note]');
      if (bn) {
        navigatePage(parentOf(bn.dataset.backNote), { noteThread: bn.dataset.backNote });
        return;
      }

      // Cancel draft note
      if (x.closest('[data-cancel-draft]')) {
        if (S.draft) delete S.cardInputs[S.draft.t];
        dropEmptyDraft();
        return;
      }

      // Expand note card to full page (clicking header or expand button)
      var exp = x.closest('[data-expand-note]');
      if (exp) {
        navigatePage(exp.dataset.expandNote);
        return;
      }
      var nh = x.closest('[data-note-head]');
      if (nh && global.getSelection().isCollapsed) {
        var nt = nh.dataset.noteHead;
        if (pageQAs(nt).length) { navigatePage(nt); return; }
      }

      // Activate side rail note card
      var nc = x.closest('[data-note-card]');
      if (nc) {
        var ct = nc.dataset.noteCard;
        if (S.draft && S.draft.t !== ct) dropEmptyDraft();
        if (S.activeCard !== ct) activateCard(ct);
        return;
      }

      if (!global.getSelection().isCollapsed) return;

      // Click underlined anchor in QA text -> focus matching note card
      var cm = x.closest('#main .cm');
      if (cm) {
        if (S.draft && S.draft.t !== cm.dataset.t) dropEmptyDraft();
        activateCard(cm.dataset.t);
        return;
      }

      // Click existing yellow highlight -> offer unmark or ask AI
      var hl = x.closest('#main .hl');
      if (hl) {
        var qaNode = hl.closest('.qa');
        var qaObj = qaNode && qaById(qaNode.dataset.qa);
        var w = hl.dataset.in === 'q' ? 'q' : 'a';
        var mIdx = Number(hl.dataset.m);
        var mItem = qaObj && arr(w === 'q' ? qaObj.qmarks : qaObj.marks)[mIdx];
        if (mItem) {
          var rRoot = w === 'q' ? questionRoot(qaObj.id) : answerRoot(qaObj.id);
          showSelBar({
            qa: qaObj,
            in: w,
            markIdx: mIdx,
            start: mItem.start,
            end: mItem.end,
            full: rRoot ? rRoot.textContent : mItem.text
          }, hl.getBoundingClientRect());
        }
        return;
      }

      if (x.closest('#stream')) {
        if (!dropEmptyDraft()) activateCard(null);
      }
    });
  }

  /* ---------- Hash Routing & Boot ---------- */
  async function bootFromHash() {
    var h = String(global.location.hash || '').replace(/^#/, '');
    if (!h) {
      syncTopbar();
      return;
    }
    var params = new URLSearchParams(h);
    var slug = params.get('topic') || params.get('slug');
    var thread = params.get('t') || '';
    var qaId = params.get('q') || '';
    if (slug) {
      await openTopic(slug, { thread: thread, qaId: qaId });
    } else {
      syncTopbar();
    }
  }

  async function boot() {
    setupThemeObservers();
    initSidecarBridges();
    bindEvents();
    syncTopbar();

    await loadHealth();
    await refreshHomeData();
    await bootFromHash();

    // Gentle periodic sync for Home preparing titles / external archive updates
    setInterval(function () {
      if (document.visibilityState === 'hidden') return;
      if (S.view === 'home') {
        var typing = $('home-ask-input') && str($('home-ask-input').value);
        if (!typing && !S.delTopicArm) refreshHomeData();
      } else if (S.view === 'study') {
        pollTopicPreparing();
      }
    }, 5000);
  }

  global.AgyLearnApp = {
    isSidecar: IS_SIDECAR,
    safeAsciiJson: safeAsciiJson,
    state: S,
    applyPalette: applyPalette,
    openTopic: openTopic,
    showHome: showHome,
    refreshHomeData: refreshHomeData
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(window);
