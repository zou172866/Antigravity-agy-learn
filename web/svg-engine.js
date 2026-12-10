/* Agy Learn · SVG Sanitizer, Single-SVG Step Pager, Dual-Layer Detail Toggle,
 * NDJSON Progressive Streaming Repair, and Block Renderer.
 */
(function (global) {
  'use strict';

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var idSeq = 0;
  var purifyHooked = false;

  var CONFIDENCE_LEVELS = [
    { key: 'guess', label: '蒙的' },
    { key: 'unsure', label: '拿不准' },
    { key: 'fair', label: '有点把握' },
    { key: 'sure', label: '很笃定' }
  ];

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function arr(v) {
    return Array.isArray(v) ? v : [];
  }

  function str(v) {
    return typeof v === 'string' && v.trim().length > 0;
  }

  function ensurePurifyHooks() {
    if (purifyHooked || !global.DOMPurify) return;
    purifyHooked = true;

    global.DOMPurify.addHook('afterSanitizeAttributes', function (el) {
      if (el.tagName === 'A') {
        var href = el.getAttribute('href') || '';
        if (/^https?:/i.test(href)) {
          el.setAttribute('target', '_blank');
          el.setAttribute('rel', 'noopener noreferrer');
        } else if (/^file:/i.test(href)) {
          el.setAttribute('data-file-uri', href);
          el.setAttribute('class', (el.getAttribute('class') ? el.getAttribute('class') + ' ' : '') + 'file-anchor-link');
        }
      }
    });

    global.DOMPurify.addHook('uponSanitizeAttribute', function (node, data) {
      if (!node || node.namespaceURI !== SVG_NS) return;
      var name = String(data.attrName || '').toLowerCase();
      var val = String(data.attrValue || '').trim();
      if (name.indexOf('on') === 0) {
        data.keepAttr = false;
        return;
      }
      if ((name === 'href' || name === 'xlink:href') && val && val[0] !== '#') {
        data.keepAttr = false;
        return;
      }
      if (/url\(\s*['"]?(?!#)/i.test(val)) {
        data.keepAttr = false;
        return;
      }
      if (name === 'font-family') {
        data.attrValue = "'Source Han Sans CN', sans-serif";
      } else if (name === 'style' && /font-family/i.test(val)) {
        data.attrValue = val.replace(/font-family\s*:[^;]+/gi, "font-family:'Source Han Sans CN',sans-serif");
      }
    });
  }

  function renderMarkdown(src) {
    ensurePurifyHooks();
    var text = String(src == null ? '' : src);
    if (global.marked && global.DOMPurify) {
      try {
        var rawHtml = global.marked.parse(text, { breaks: true, gfm: true });
        return global.DOMPurify.sanitize(rawHtml, {
          ADD_ATTR: ['target', 'rel', 'data-file-uri'],
          ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|file):|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i
        });
      } catch (e) {
        /* fallback to escaped paragraphs */
      }
    }
    return text
      .split(/\n{2,}/)
      .map(function (p) { return '<p>' + esc(p).replace(/\n/g, '<br>') + '</p>'; })
      .join('');
  }

  function sanitizeSvg(src) {
    ensurePurifyHooks();
    var s = String(src || '').trim();
    if (!s || !/^<svg[\s>]/i.test(s)) return '';
    if (!global.DOMPurify) return '';
    return global.DOMPurify.sanitize(s, {
      USE_PROFILES: { svg: true, svgFilters: true },
      FORBID_TAGS: ['script', 'style', 'foreignObject', 'image', 'a', 'iframe', 'object', 'embed'],
      FORBID_ATTR: ['onload', 'onerror', 'onclick', 'onmouseover', 'onfocus'],
      ADD_ATTR: ['data-step', 'data-say', 'data-detail', 'viewBox', 'preserveAspectRatio', 'marker-end', 'marker-start', 'marker-mid', 'stroke-dasharray']
    });
  }

  function hasDetailAttr(svgStr) {
    return /\bdata-detail\s*=/i.test(String(svgStr || ''));
  }

  function iconBookmark(on) {
    return '<svg viewBox="0 0 24 24" aria-hidden="true">' +
      '<path d="M7 3.5h10a1 1 0 0 1 1 1V20.5l-6-4-6 4V4.5a1 1 0 0 1 1-1z"/>' +
      '<path class="k-mark" d="' + (on ? 'M9 10.2l2.2 2.2 4-4.2' : 'M12 7v6.5M8.75 10.25h6.5') + '"/>' +
      '</svg>';
  }

  function toFileUri(p) {
    var s = String(p || '').trim();
    if (!s) return '';
    if (/^file:\/\//i.test(s)) return s;
    var normalized = s.replace(/\\/g, '/');
    if (/^[a-zA-Z]:\//.test(normalized)) return 'file:///' + normalized;
    if (normalized[0] === '/') return 'file://' + normalized;
    return normalized;
  }

  function detailBtnHTML(key, isOpen, visible) {
    return '<button type="button" class="detail-toggle' + (isOpen ? ' on' : '') + '"' +
      ' data-detail-toggle="' + esc(key) + '"' +
      (visible ? '' : ' hidden') +
      ' aria-pressed="' + (isOpen ? 'true' : 'false') + '">' +
      (isOpen ? '收起底层细节' : '展开底层细节 / 文件路径') +
      '</button>';
  }

  function keepBtnHTML(qaId, blockIdx, subKind, kept) {
    if (!qaId && qaId !== 0) return '';
    return '<button type="button" class="ico-circle keep-btn' + (kept ? ' on' : '') + '"' +
      ' data-keep="' + esc(qaId) + '" data-i="' + esc(blockIdx) + '"' +
      (subKind ? ' data-sub="' + esc(subKind) + '"' : '') +
      ' title="' + (kept ? '已收进思维模型（点此取消）' : '收进首页「思维模型」') + '"' +
      ' aria-label="' + (kept ? '已收进思维模型' : '收进思维模型') + '">' +
      iconBookmark(!!kept) + '</button>';
  }

  function renderDrawInner(svgSrc, key, detailOpen) {
    var clean = sanitizeSvg(svgSrc);
    if (!clean) return '';
    return '<div class="dw' + (detailOpen ? '' : ' detail-hidden') + '" data-dw-key="' + esc(key) + '">' + clean + '</div>';
  }

  var VIEW_RENDERERS = {
    draw: function (v, opts) {
      var detailOpen = opts.detailOpen && opts.detailOpen.has(opts.key);
      return renderDrawInner(v.svg, opts.key, detailOpen);
    },

    steps: function (v, opts) {
      var detailOpen = opts.detailOpen && opts.detailOpen.has(opts.key);
      var rawSteps = arr(v.steps).slice(0, 20);
      var isSingleSvg = str(v.svg) || !rawSteps.some(function (x) { return x && str(x.svg); });
      var steps = rawSteps.filter(function (x) {
        return x && (isSingleSvg ? (str(x.md) || str(x.say) || str(x.title)) : str(x.svg));
      });

      if (isSingleSvg && !steps.length) {
        return renderDrawInner(v.svg, opts.key, detailOpen);
      }

      var hasExternalCaptions = steps.some(function (x) { return str(x.md); });
      var saysInSvg = isSingleSvg && steps.length > 0 && !hasExternalCaptions;

      var framesHtml = steps.map(function (step, i) {
        var cap = str(step.md) ? '<div class="md">' + renderMarkdown(step.md) + '</div>'
          : (str(step.say) && !saysInSvg ? '<div class="md">' + renderMarkdown(step.say) + '</div>' : '');
        var frameSvg = isSingleSvg ? '' : renderDrawInner(step.svg, opts.key + ':f' + i, detailOpen);
        return '<div class="st-frame' + (i === 0 ? ' on' : '') + '">' + cap + frameSvg + '</div>';
      }).join('');

      var dotsHtml = steps.map(function (_, i) {
        return '<button type="button" class="st-dot' + (i === 0 ? ' on' : '') + '"' +
          ' data-stgo="' + i + '" aria-label="第 ' + (i + 1) + ' 步" title="第 ' + (i + 1) + ' 步"></button>';
      }).join('');

      var picHtml = isSingleSvg
        ? '<div class="st-pic">' + renderDrawInner(v.svg, opts.key, detailOpen) + '</div>'
        : '';

      return '<div class="st' + (isSingleSvg ? ' layer' : '') + (saysInSvg ? ' says' : '') + '"' +
        ' data-key="' + esc(opts.key) + '" tabindex="0">' +
        '<div class="st-stage">' + framesHtml + '</div>' +
        picHtml +
        '<div class="st-bar">' +
          '<button type="button" class="btn sm" data-stmove="-1" disabled>上一步</button>' +
          '<div class="st-dots">' + dotsHtml + '</div>' +
          '<span class="st-counter num">1 / ' + steps.length + '</span>' +
          '<button type="button" class="btn sm" data-stmove="1"' + (steps.length > 1 ? '' : ' disabled') + '>下一步</button>' +
        '</div>' +
      '</div>';
    },

    retell_diff: function (v, opts) {
      var userSvg = str(v.userSvg) ? v.userSvg : '';
      var fixedSvg = str(v.fixedSvg) ? v.fixedSvg : '';
      var allCorrect = Boolean(v.allCorrect) || !fixedSvg;
      var userKey = opts.key + ':user';
      var fixedKey = opts.key + ':fixed';
      var uOpen = opts.detailOpen && opts.detailOpen.has(userKey);
      var fOpen = opts.detailOpen && opts.detailOpen.has(fixedKey);
      var canKeep = Boolean(opts.qaId && !opts.live);

      var userKept = Boolean(v.keptUser || v.userKept || (allCorrect && v.kept));
      var fixedKept = Boolean(v.keptFixed || v.fixedKept || (!allCorrect && v.kept));

      var html = '<div class="retell-diff-grid' + (allCorrect ? ' single' : '') + '">';

      if (userSvg) {
        html += '<div class="retell-pane user-pane' + (allCorrect ? ' perfect' : '') + '">' +
          '<div class="retell-pane-head">' +
            '<span class="retell-pane-title">' + esc(v.userTitle || '你讲的模型') + '</span>' +
            '<div class="view-tools">' +
              detailBtnHTML(userKey, uOpen, hasDetailAttr(userSvg)) +
              (canKeep ? keepBtnHTML(opts.qaId, opts.blockIdx, 'user', userKept) : '') +
            '</div>' +
          '</div>' +
          renderDrawInner(userSvg, userKey, uOpen) +
        '</div>';
      }

      if (!allCorrect && fixedSvg) {
        html += '<div class="retell-pane fixed-pane">' +
          '<div class="retell-pane-head">' +
            '<span class="retell-pane-title">' + esc(v.fixedTitle || '改过来的正确模型') + '</span>' +
            '<div class="view-tools">' +
              detailBtnHTML(fixedKey, fOpen, hasDetailAttr(fixedSvg)) +
              (canKeep ? keepBtnHTML(opts.qaId, opts.blockIdx, 'fixed', fixedKept) : '') +
            '</div>' +
          '</div>' +
          renderDrawInner(fixedSvg, fixedKey, fOpen) +
        '</div>';
      }

      html += '</div>';
      if (str(v.summary)) {
        html += '<p class="retell-summary">' + esc(v.summary) + '</p>';
      }
      return html;
    },

    compare: function (v) {
      var items = arr(v.items).slice(0, 6);
      var rows = arr(v.rows).slice(0, 12);
      if (!items.length && !rows.length) return '';
      var val = function (r, j) {
        var vs = arr(r.values);
        return esc(vs[j] == null ? '' : vs[j]);
      };
      var grid = '<div class="cv-grid" style="grid-template-columns:minmax(84px,.8fr) repeat(' + Math.max(1, items.length) + ',minmax(0,1fr))">' +
        '<div class="cv-h">维度</div>' +
        items.map(function (it) { return '<div class="cv-h">' + esc(typeof it === 'string' ? it : it.name) + '</div>'; }).join('') +
        rows.map(function (r) {
          return '<div class="cv-a">' + esc(r.aspect) + '</div>' +
            items.map(function (_, j) { return '<div>' + val(r, j) + '</div>'; }).join('');
        }).join('') +
      '</div>';

      var cards = '<div class="cv-cards">' +
        items.map(function (it, j) {
          var name = typeof it === 'string' ? it : it.name;
          return '<div class="cv-card"><b>' + esc(name) + '</b><dl>' +
            rows.map(function (r) {
              return '<div><dt>' + esc(r.aspect) + '</dt><dd>' + val(r, j) + '</dd></div>';
            }).join('') +
          '</dl></div>';
        }).join('') +
      '</div>';

      return grid + cards + (str(v.bottom) ? '<p class="hint">' + esc(v.bottom) + '</p>' : '');
    },

    instance: function (v) {
      var pathVal = str(v.filePath) ? v.filePath : (str(v.path) ? v.path : (str(v.file) ? v.file : ''));
      var fileBar = pathVal
        ? '<div class="in-filebar"><button type="button" class="anchor-link" data-file-uri="' + esc(toFileUri(pathVal)) + '" data-file-path="' + esc(pathVal) + '" title="点击打开或复制文件路径">📄 ' + esc(pathVal) + '</button></div>'
        : '';

      if (str(v.code)) {
        var lines = String(v.code).replace(/\n$/, '').split('\n').slice(0, 60);
        var marks = arr(v.marks).filter(function (m) { return m && Number.isInteger(Number(m.line)); });
        var startLine = Number.isInteger(Number(v.startLine)) ? Number(v.startLine) : 1;
        var markMap = {};
        marks.forEach(function (m, idx) { markMap[Number(m.line)] = idx + 1; });

        var codeHtml = '<div class="in-code"><pre>' + lines.map(function (ln, idx) {
          var lnNo = startLine + idx;
          var badgeNo = markMap[lnNo] || markMap[idx + 1] || 0;
          return '<span class="in-l' + (badgeNo ? ' mk' : '') + '"><i>' + lnNo + '</i>' +
            esc(ln) + (badgeNo ? '<em>' + badgeNo + '</em>' : '') + '</span>';
        }).join('') + '</pre></div>';

        var notesHtml = marks.length
          ? '<ol class="in-notes">' + marks.map(function (m) {
              return '<li>第 ' + esc(m.line) + ' 行：' + esc(m.note) + '</li>';
            }).join('') + '</ol>'
          : '';

        return fileBar + codeHtml + notesHtml;
      }

      var rows = arr(v.rows).slice(0, 16);
      if (rows.length) {
        return fileBar + '<dl class="in-rows">' + rows.map(function (r) {
          return '<div><dt>' + esc(r.label) + '</dt><dd>' + esc(r.value) + '</dd></div>';
        }).join('') + '</dl>';
      }
      return fileBar;
    },

    flow: function (v) {
      var steps = arr(v.steps).slice(0, 12);
      return '<ol class="in-notes">' + steps.map(function (s) {
        return '<li><b>' + esc(s.title) + '</b>' + (str(s.body) ? ' — ' + esc(s.body) : '') + '</li>';
      }).join('') + '</ol>';
    },

    cause: function (v) {
      var chain = arr(v.chain).slice(0, 10);
      return '<div class="md">' + chain.map(function (c, i) {
        return (i ? '<p class="hint">↓ 所以</p>' : '') + '<p>' + esc(c.text || c) + '</p>';
      }).join('') + (str(v.flip) ? '<blockquote>' + esc(v.flip) + '</blockquote>' : '') + '</div>';
    }
  };

  function renderViewBlock(v, opts) {
    opts = opts || {};
    var fn = VIEW_RENDERERS[v.kind];
    if (!fn) return '';
    var inner = '';
    try {
      inner = fn(v, opts);
    } catch (e) {
      if (opts.live) return '';
      inner = '<p class="hint">这张图未能完整渲染。</p>';
    }
    if (!inner && opts.live) return '';

    var isSvgSingle = v.kind === 'draw' || v.kind === 'steps';
    var showDetailBtn = isSvgSingle && hasDetailAttr(v.svg);
    var detailOpen = opts.detailOpen && opts.detailOpen.has(opts.key);
    var showKeepBtn = !opts.live && opts.qaId && (v.kind === 'draw' || v.kind === 'steps') && (opts.allowKeep !== false);

    var headHtml = '';
    if (str(v.title) || showDetailBtn || showKeepBtn) {
      headHtml = '<div class="view-head">' +
        '<figcaption class="vt">' + esc(v.title || '') + '</figcaption>' +
        '<div class="view-tools">' +
          (isSvgSingle ? detailBtnHTML(opts.key, detailOpen, showDetailBtn) : '') +
          (showKeepBtn ? keepBtnHTML(opts.qaId, opts.blockIdx, '', !!v.kept) : '') +
        '</div>' +
      '</div>';
    }

    return '<figure class="view-fig v-' + esc(v.kind) + '" data-fig-key="' + esc(opts.key) + '"' +
      ' aria-label="' + esc(v.alt || v.title || '图解') + '">' +
      headHtml + inner + '</figure>';
  }

  function renderQuizBlock(b, opts) {
    opts = opts || {};
    var key = opts.key || 'quiz';
    var qState = (opts.quizStates && opts.quizStates.get(key)) || {
      choice: -1,
      confidence: '',
      revealedHints: 0,
      submitted: false
    };
    var choices = arr(b.choices);
    var hints = arr(b.hints);
    var revealed = Math.min(qState.revealedHints || 0, hints.length);
    var canSubmit = !opts.live && !opts.busy && (choices.length ? qState.choice >= 0 : true);

    var choicesHtml = choices.length
      ? '<div class="quiz-choices">' + choices.map(function (c, idx) {
          return '<button type="button" class="quiz-choice' + (qState.choice === idx ? ' selected' : '') + '"' +
            ' data-quiz-choice="' + esc(key) + '" data-idx="' + idx + '">' + esc(c) + '</button>';
        }).join('') + '</div>'
      : '';

    var confHtml = '<div class="quiz-conf-row">' +
      '<span class="quiz-conf-label">把握度自评：</span>' +
      CONFIDENCE_LEVELS.map(function (lv) {
        return '<button type="button" class="conf-pill' + (qState.confidence === lv.label ? ' selected' : '') + '"' +
          ' data-quiz-conf="' + esc(key) + '" data-conf="' + esc(lv.label) + '">' + esc(lv.label) + '</button>';
      }).join('') +
    '</div>';

    var hintsListHtml = revealed > 0
      ? '<div class="quiz-hints-list">' + hints.slice(0, revealed).map(function (h, idx) {
          var cleanHint = String(h == null ? '' : h).replace(/^R\d+\s*[:：]\s*/i, '');
          return '<div class="quiz-hint-item"><b class="num">R' + idx + '</b>' + esc(cleanHint) + '</div>';
        }).join('') + '</div>'
      : '';

    var hintBtnHtml = hints.length > 0
      ? '<button type="button" class="btn sm" data-quiz-hint="' + esc(key) + '"' +
          (revealed >= hints.length ? ' disabled' : '') + '>' +
          (revealed === 0 ? '要一点提示（R0）' : (revealed < hints.length ? '下一级提示（R' + revealed + '）' : '已展开全部提示')) +
        '</button>'
      : '';

    var cardPassBtn = opts.isCardTopic && opts.cardRef
      ? '<button type="button" class="btn sm soft-ok" data-card-pass="1">过关！标记卡片已学</button>'
      : '';

    return '<div class="quiz-box" data-quiz-key="' + esc(key) + '">' +
      '<div class="quiz-head">' +
        '<span class="quiz-label">10 秒过关小题</span>' +
        (str(b.concept) ? '<span class="badge">' + esc(b.concept) + '</span>' : '') +
      '</div>' +
      '<p class="quiz-q">' + esc(b.question || '') + '</p>' +
      choicesHtml +
      confHtml +
      hintsListHtml +
      '<div class="quiz-foot">' +
        '<div class="quiz-foot-left">' + hintBtnHtml + '</div>' +
        '<div class="quiz-foot-right">' +
          cardPassBtn +
          '<button type="button" class="btn sm accent" data-quiz-submit="' + esc(key) + '"' +
            (canSubmit ? '' : ' disabled') + '>' +
            (qState.submitted ? '重新提交作答' : '提交作答') +
          '</button>' +
        '</div>' +
      '</div>' +
    '</div>';
  }

  function renderBlock(b, opts) {
    if (!b || typeof b !== 'object') return '';
    opts = opts || {};
    if (b.t === 'text' && str(b.md)) {
      return '<div class="md a-text' + (opts.typing ? ' typing' : '') + '">' + renderMarkdown(b.md) + '</div>';
    }
    if (b.t === 'view') {
      return renderViewBlock(b, opts);
    }
    if (b.t === 'quiz' && str(b.question)) {
      return renderQuizBlock(b, opts);
    }
    return '';
  }

  /* ---------- Progressive NDJSON Scanner & Partial JSON Repair ---------- */
  function scan(text) {
    var s = String(text || '');
    var objs = [];
    var depth = 0;
    var start = -1;
    var inStr = false;
    var escp = false;

    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (inStr) {
        if (escp) escp = false;
        else if (ch === '\\') escp = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') {
        if (depth > 0) inStr = true;
        continue;
      }
      if (ch === '{') {
        if (depth === 0) start = i;
        depth++;
      } else if (ch === '}' && depth > 0) {
        depth--;
        if (depth === 0) {
          try {
            objs.push(JSON.parse(s.slice(start, i + 1)));
          } catch (e) {
            /* skip malformed line */
          }
          start = -1;
        }
      }
    }
    return { objs: objs, tail: depth > 0 ? start : -1 };
  }

  function repair(s) {
    var src = String(s || '');
    if (!src) return null;
    var stack = [];
    var cuts = [];
    var inStr = false;
    var escp = false;

    function closers() {
      var out = '';
      for (var j = stack.length - 1; j >= 0; j--) {
        out += stack[j] === '{' ? '}' : ']';
      }
      return out;
    }

    for (var i = 0; i < src.length; i++) {
      var ch = src[i];
      if (inStr) {
        if (escp) escp = false;
        else if (ch === '\\') escp = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{' || ch === '[') stack.push(ch);
      else if (ch === '}' || ch === ']') {
        stack.pop();
        cuts.push([i + 1, closers()]);
      } else if (ch === ',') {
        cuts.push([i, closers()]);
      }
    }

    var firstTry = inStr
      ? src.slice(0, escp ? -1 : undefined).replace(/\\u[0-9a-fA-F]{0,3}$/, '') + '"' + closers()
      : src + closers();
    var tries = [firstTry];
    for (var k = cuts.length - 1; k >= 0 && tries.length < 6; k--) {
      tries.push(src.slice(0, cuts[k][0]) + cuts[k][1]);
    }
    for (var t = 0; t < tries.length; t++) {
      try {
        return JSON.parse(tries[t]);
      } catch (e) {
        /* try next cut */
      }
    }
    return null;
  }

  function toBlocks(objs, rawFallback) {
    var blocks = [];
    for (var i = 0; i < objs.length; i++) {
      var o = objs[i];
      if (!o || typeof o !== 'object') continue;
      if (o.t === 'text' && str(o.md)) {
        blocks.push({ t: 'text', md: String(o.md) });
      } else if (o.t === 'view' && VIEW_RENDERERS[o.kind]) {
        blocks.push(o);
      } else if (o.t === 'quiz' && str(o.question)) {
        blocks.push(o);
      }
    }
    if (!blocks.length && str(rawFallback)) {
      blocks.push({ t: 'text', md: String(rawFallback).trim() });
    }
    return blocks;
  }

  /* ---------- DOM Hydration: Unique ID Prefixing, Detail Check, Step Paging ---------- */
  function hydrateSvgs(root) {
    if (!root) return;
    var svgs = root.querySelectorAll('.dw svg');
    for (var i = 0; i < svgs.length; i++) {
      var svg = svgs[i];
      if (svg.dataset.fixed === '1') continue;
      svg.dataset.fixed = '1';

      var vb = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
      if (vb.length === 4 && vb[2] > 0) {
        svg.style.maxWidth = Math.max(vb[2], 320) + 'px';
      }
      svg.removeAttribute('width');
      svg.removeAttribute('height');

      // Reveal detail toggle button if DOM contains any [data-detail]
      var dw = svg.closest('.dw');
      if (dw && svg.querySelector('[data-detail]')) {
        var key = dw.dataset.dwKey;
        if (key) {
          var btn = root.querySelector('[data-detail-toggle="' + CSS.escape(key) + '"]');
          if (btn) btn.hidden = false;
        }
      }

      // Prefix all IDs & references uniquely per SVG
      var idNodes = svg.querySelectorAll('[id]');
      if (!idNodes.length) continue;
      var pre = 'agyd' + (++idSeq) + '-';
      var idMap = {};
      for (var j = 0; j < idNodes.length; j++) {
        var oldId = idNodes[j].id;
        if (!oldId) continue;
        idMap[oldId] = pre + oldId;
        idNodes[j].id = pre + oldId;
      }

      var rewrite = function (val) {
        return val
          .replace(/url\(\s*['"]?#([^'")\s]+)['"]?\s*\)/g, function (m, id) {
            return idMap[id] ? 'url(#' + idMap[id] + ')' : m;
          })
          .replace(/^#(.+)$/, function (m, id) {
            return idMap[id] ? '#' + idMap[id] : m;
          });
      };

      var allEls = svg.querySelectorAll('*');
      for (var k = 0; k < allEls.length; k++) {
        var attrs = Array.prototype.slice.call(allEls[k].attributes);
        for (var a = 0; a < attrs.length; a++) {
          var nextVal = rewrite(attrs[a].value);
          if (nextVal !== attrs[a].value) {
            allEls[k].setAttribute(attrs[a].name, nextVal);
          }
        }
      }
    }
  }

  function stepOf(st) {
    if (!st) return 0;
    var dots = st.querySelectorAll('.st-dot');
    for (var i = 0; i < dots.length; i++) {
      if (dots[i].classList.contains('on')) return i;
    }
    return 0;
  }

  function setStep(st, k, stepAtMap, onChanged) {
    if (!st) return;
    var dots = st.querySelectorAll('.st-dot');
    var frames = st.querySelectorAll('.st-frame');
    var total = Math.max(dots.length, frames.length);
    if (!total) return;

    var idx = Math.max(0, Math.min(total - 1, k));
    for (var i = 0; i < frames.length; i++) {
      frames[i].classList.toggle('on', i === idx);
    }
    for (var j = 0; j < dots.length; j++) {
      dots[j].classList.toggle('on', j === idx);
    }

    var prevBtn = st.querySelector('[data-stmove="-1"]');
    var nextBtn = st.querySelector('[data-stmove="1"]');
    if (prevBtn) prevBtn.disabled = idx === 0;
    if (nextBtn) nextBtn.disabled = idx === total - 1;

    var counter = st.querySelector('.st-counter');
    if (counter) counter.textContent = (idx + 1) + ' / ' + total;

    // [data-step="N"] or [data-step="N-M"]
    var stepEls = st.querySelectorAll('.st-pic [data-step]');
    for (var s = 0; s < stepEls.length; s++) {
      var el = stepEls[s];
      var m = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(el.getAttribute('data-step') || '');
      if (m) {
        var from = parseInt(m[1], 10);
        var to = m[2] != null ? parseInt(m[2], 10) : null;
        var off = (idx + 1 < from) || (to !== null && idx + 1 > to);
        el.classList.toggle('st-off', off);
      }
    }

    // [data-say="N"]: hidden before step N, full opacity on step N, dimmed (0.28) after step N
    var sayEls = st.querySelectorAll('.st-pic [data-say]');
    for (var q = 0; q < sayEls.length; q++) {
      var sayEl = sayEls[q];
      var n = parseInt(sayEl.getAttribute('data-say') || '', 10);
      if (!n) continue;
      sayEl.classList.toggle('st-off', idx + 1 < n);
      sayEl.classList.toggle('st-said', idx + 1 > n);
    }

    if (stepAtMap && st.dataset.key) {
      stepAtMap[st.dataset.key] = idx;
    }
    if (typeof onChanged === 'function') onChanged(idx);
  }

  function applySteps(root, stepAtMap) {
    if (!root) return;
    var blocks = root.querySelectorAll('.st');
    for (var i = 0; i < blocks.length; i++) {
      var st = blocks[i];
      var saved = stepAtMap && st.dataset.key && stepAtMap[st.dataset.key] != null
        ? stepAtMap[st.dataset.key]
        : 0;
      setStep(st, saved, stepAtMap);
    }
  }

  global.AgySvgEngine = {
    esc: esc,
    arr: arr,
    str: str,
    toFileUri: toFileUri,
    renderMarkdown: renderMarkdown,
    sanitizeSvg: sanitizeSvg,
    renderBlock: renderBlock,
    renderViewBlock: renderViewBlock,
    scan: scan,
    repair: repair,
    toBlocks: toBlocks,
    hydrateSvgs: hydrateSvgs,
    applySteps: applySteps,
    setStep: setStep,
    stepOf: stepOf,
    iconBookmark: iconBookmark,
    CONFIDENCE_LEVELS: CONFIDENCE_LEVELS
  };
})(window);
