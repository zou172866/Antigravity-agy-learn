/* Agy Learn · Learning Archive Cockpit (Skills, Project Checkpoints,
 * Review Pool, Term Whitelist, and 48-Card Change Backlog).
 */
(function (global) {
  'use strict';

  var E = global.AgySvgEngine;
  var esc = E.esc;
  var arr = E.arr;
  var str = E.str;
  var toFileUri = E.toFileUri;

  var filterState = {
    batch: 'all',
    plugin: 'all',
    status: 'pending'
  };

  var PLUGIN_TABS = [
    { key: 'all', label: '全部' },
    { key: 'agy-dart', label: 'agy-dart' },
    { key: 'agy-cmd', label: 'agy-cmd' },
    { key: 'agy-ignore', label: 'agy-ignore' },
    { key: 'agy-human', label: 'agy-human' },
    { key: 'other', label: '技能/其他' }
  ];

  var STATUS_TABS = [
    { key: 'pending', label: '待学' },
    { key: 'done', label: '已学' },
    { key: 'all', label: '全部' }
  ];

  function classifyBatchKey(batch) {
    var fn = String((batch && (batch.fileName || batch.batchId || batch.title)) || '');
    if (fn.indexOf('2026-11-28') >= 0) return '2026-11-28';
    if (fn.indexOf('2026-11-27') >= 0) return '2026-11-27';
    if (/history/i.test(fn) || /历史/.test(String(batch && batch.title || ''))) return 'history';
    return batch && (batch.date || batch.fileName || batch.batchId) || 'other';
  }

  function batchShortLabel(batch) {
    var key = classifyBatchKey(batch);
    if (key === '2026-11-28') return '2026-11-28';
    if (key === '2026-11-27') return '2026-11-27';
    if (key === 'history') return '历史全量';
    return batch.date || batch.title || batch.fileName || '其他批次';
  }

  function normalizePlugin(card) {
    var p = String((card && card.plugin) || '').trim().toLowerCase();
    if (p === 'agy-dart' || p === 'agy-cmd' || p === 'agy-ignore' || p === 'agy-human') {
      return p;
    }
    return 'other';
  }

  function collectAllCards(archive) {
    var batches = arr(archive && archive.changeBatches);
    var list = [];
    for (var i = 0; i < batches.length; i++) {
      var b = batches[i];
      var bKey = classifyBatchKey(b);
      var bFile = b.fileName || b.batchFile || '';
      var cards = arr(b.cards);
      for (var j = 0; j < cards.length; j++) {
        var c = cards[j];
        list.push({
          id: c.id || '',
          batchKey: bKey,
          batchFile: c.batchFile || bFile,
          batchLabel: batchShortLabel(b),
          status: c.status === 'done' ? 'done' : 'pending',
          title: c.title || '',
          plugin: c.plugin || '',
          pluginNorm: normalizePlugin(c),
          repoPath: c.repoPath || '',
          summary: c.summary || '',
          concepts: c.concepts || '',
          note: c.note || '',
          anchors: c.anchors || {}
        });
      }
    }
    return list;
  }

  function renderSkillItem(s) {
    var lv = Math.max(0, Math.min(5, Math.round(Number(s.level) || 0)));
    var segs = '';
    for (var i = 1; i <= 5; i++) {
      segs += '<span class="skill-seg' + (i <= lv ? ' on' + (lv >= 4 ? ' high' : '') : '') + '"></span>';
    }
    return '<div class="skill-item" title="' + esc(s.note || s.anchor || '') + '">' +
      '<div class="skill-row">' +
        '<span class="skill-name">' + esc(s.name) + '</span>' +
        '<span class="skill-lv num">Lv.' + lv + '</span>' +
      '</div>' +
      '<div class="skill-bar-track" aria-label="等级 ' + lv + ' / 5">' + segs + '</div>' +
      (str(s.anchor) ? '<div class="skill-anchor">' + esc(s.anchor) + '</div>' : '') +
      (str(s.note) ? '<div class="hint">' + esc(s.note) + '</div>' : '') +
    '</div>';
  }

  function renderProjectCard(p, compact) {
    var total = Math.max(1, Number(p.totalStages) || arr(p.roadmap).length || 5);
    var done = Math.max(0, Math.min(total, Number(p.completedStages) || 0));
    var pct = Math.round((done / total) * 100);
    var roadmap = arr(p.roadmap);
    var bp = p.breakpoint || {};
    var bpText = typeof bp === 'string' ? bp : (bp.inProgress || bp.summary || bp.completed || '');

    var pillsHtml = !compact && roadmap.length
      ? '<div class="roadmap-pills">' + roadmap.map(function (st) {
          var cls = st.statusKind === 'done' ? 'done' : (st.statusKind === 'in_progress' ? 'active' : '');
          return '<span class="stage-pill ' + cls + '" title="' + esc(st.title || '') + '">' +
            esc(st.stage || '') + (st.statusKind === 'done' ? ' ✓' : (st.statusKind === 'in_progress' ? ' ▶' : '')) +
          '</span>';
        }).join('') + '</div>'
      : '';

    return '<div class="project-card">' +
      '<div class="project-top">' +
        '<div>' +
          '<div class="project-name">' + esc(p.name || '当前项目') + '</div>' +
          '<div class="hint num">已通关 ' + done + ' / ' + total + ' 关 · 当前第 ' + esc(p.currentStage || (done + 1)) + ' 关</div>' +
        '</div>' +
        '<button type="button" class="btn sm accent" data-resume-project="' + esc(p.name || '') + '">继续闯关</button>' +
      '</div>' +
      '<div class="project-progress-bar"><div class="project-progress-fill" style="width:' + pct + '%"></div></div>' +
      pillsHtml +
      (str(bpText) ? '<div class="breakpoint-box"><b>断点：</b>' + esc(bpText) + '</div>' : '') +
    '</div>';
  }

  function renderReviewCard(item, idx) {
    return '<div class="review-card">' +
      '<div class="review-info">' +
        '<div class="review-title">' +
          '<span class="badge warn">' + esc(item.status || '待巩固') + '</span> ' +
          esc(item.title || '') +
        '</div>' +
        (str(item.cue || item.detail) ? '<div class="review-desc">' + esc(item.cue || item.detail) + '</div>' : '') +
      '</div>' +
      '<button type="button" class="btn sm soft-accent" data-review-idx="' + idx + '">10 秒抽查复习</button>' +
    '</div>';
  }

  function renderWhitelist(whitelist) {
    var items = arr(whitelist);
    if (!items.length) return '';
    return '<details class="whitelist-details">' +
      '<summary>' +
        '<span>已解锁术语白名单（正文与图解直接双标复用）</span>' +
        '<span class="badge num">' + items.length + ' 项</span>' +
      '</summary>' +
      '<div class="whitelist-body">' +
        items.map(function (w) {
          var term = typeof w === 'string' ? w : (w.term || '');
          var anchor = typeof w === 'object' && w ? (w.anchor || '') : '';
          return '<span class="term-pill">' + esc(term) + (anchor ? '<em>（' + esc(anchor) + '）</em>' : '') + '</span>';
        }).join('') +
      '</div>' +
    '</details>';
  }

  function renderCardAnchors(card) {
    var anchors = card.anchors || {};
    var files = Array.isArray(anchors) ? anchors : arr(anchors.files);
    var commits = arr(anchors.commits);
    if (!files.length && !commits.length) return '';

    var fileChips = files.slice(0, 4).map(function (f) {
      var label = typeof f === 'string' ? f : (f.label || f.path || '源码');
      var pathVal = typeof f === 'string' ? f : (f.path || f.uri || f.href || label);
      var uri = typeof f === 'object' && str(f.uri) ? f.uri : (typeof f === 'object' && str(f.href) ? f.href : toFileUri(pathVal));
      return '<button type="button" class="anchor-link" data-file-uri="' + esc(uri) + '" data-file-path="' + esc(pathVal) + '" title="' + esc(pathVal) + '">📄 ' + esc(label) + '</button>';
    }).join('');

    var commitChips = commits.slice(0, 2).map(function (c) {
      return '<span class="badge num">' + esc(c) + '</span>';
    }).join('');

    return '<div class="cc-anchors">' + fileChips + commitChips + '</div>';
  }

  function renderChangeCard(card, completingKey) {
    var isDone = card.status === 'done';
    var key = card.batchFile + '::' + card.id;
    var isBusy = completingKey === key;

    return '<article class="change-card' + (isDone ? ' done' : '') + '" data-card-id="' + esc(card.id) + '" data-batch-file="' + esc(card.batchFile) + '">' +
      '<div class="cc-head">' +
        '<div class="cc-id-group">' +
          '<span class="cc-id num">' + esc(card.id) + '</span>' +
          '<span class="cc-plugin">' + esc(card.plugin || card.batchLabel) + '</span>' +
        '</div>' +
        '<span class="badge ' + (isDone ? 'ok' : 'warn') + '">' + (isDone ? '✅ 已学' : '⏳ 待学') + '</span>' +
      '</div>' +
      '<h4 class="cc-title">' + esc(card.title) + '</h4>' +
      (str(card.summary) ? '<p class="cc-summary">' + esc(card.summary) + '</p>' : '') +
      (str(card.concepts) ? '<div class="cc-concepts"><b>核心概念：</b>' + esc(card.concepts) + '</div>' : '') +
      renderCardAnchors(card) +
      '<div class="cc-actions">' +
        '<button type="button" class="btn sm accent" data-start-card="' + esc(card.id) + '" data-batch-file="' + esc(card.batchFile) + '">开讲这张卡片</button>' +
        (isDone
          ? '<span class="hint">已归档同步</span>'
          : '<button type="button" class="btn sm" data-complete-card="' + esc(card.id) + '" data-batch-file="' + esc(card.batchFile) + '"' + (isBusy ? ' disabled' : '') + '>' + (isBusy ? '写回中…' : '标为已学') + '</button>') +
      '</div>' +
    '</article>';
  }

  function renderCockpit(container, archive, opts) {
    if (!container) return;
    opts = opts || {};
    if (!archive || !archive.archiveFound) {
      container.innerHTML = '<div class="panel-card">' +
        '<div class="panel-head"><h3>学习存档驾驶舱</h3><span class="badge">未检测到存档</span></div>' +
        '<p class="hint">尚未找到全局 learn 存档（learner-memory.md / changes/*.md）。你可以直接在上方的输入框里开始任意新话题学习。</p>' +
      '</div>';
      return;
    }

    var skills = arr(archive.skills);
    var projects = arr(archive.projects);
    var reviewPool = arr(archive.reviewPool);
    var batches = arr(archive.changeBatches);
    var allCards = collectAllCards(archive);
    var totalCards = Number(archive.totalCardsCount) || allCards.length;
    var doneCards = Number(archive.unlockedCardsCount) || allCards.filter(function (c) { return c.status === 'done'; }).length;

    // Build batch tabs dynamically while guaranteeing 2026-11-28, 2026-11-27, history order
    var batchTabs = [{ key: 'all', label: '全部批次', done: doneCards, total: totalCards }];
    var seenBatch = {};
    for (var i = 0; i < batches.length; i++) {
      var b = batches[i];
      var bKey = classifyBatchKey(b);
      if (seenBatch[bKey]) continue;
      seenBatch[bKey] = true;
      batchTabs.push({
        key: bKey,
        label: batchShortLabel(b),
        done: Number(b.doneCount) || 0,
        total: Number(b.totalCount) || arr(b.cards).length
      });
    }

    var filteredCards = allCards.filter(function (c) {
      if (filterState.batch !== 'all' && c.batchKey !== filterState.batch) return false;
      if (filterState.plugin !== 'all' && c.pluginNorm !== filterState.plugin) return false;
      if (filterState.status !== 'all' && c.status !== filterState.status) return false;
      return true;
    });

    var skillsHtml = skills.length
      ? '<div class="skill-list">' + skills.map(renderSkillItem).join('') + '</div>'
      : '<p class="hint">暂无技能树记录。</p>';

    var projectsHtml = projects.length
      ? projects.map(function (p) { return renderProjectCard(p, false); }).join('')
      : '<p class="hint">暂无进行中的项目闯关。</p>';

    var reviewHtml = reviewPool.length
      ? '<div class="review-list">' + reviewPool.map(renderReviewCard).join('') + '</div>'
      : '<p class="hint">当前复习池已清空，状态很稳。</p>';

    var batchTabsHtml = batchTabs.map(function (t) {
      return '<button type="button" class="tab-btn' + (filterState.batch === t.key ? ' active' : '') + '"' +
        ' data-filter-batch="' + esc(t.key) + '">' +
        esc(t.label) + ' <span class="num">(' + t.done + '/' + t.total + ')</span></button>';
    }).join('');

    var pluginTabsHtml = PLUGIN_TABS.map(function (t) {
      return '<button type="button" class="tab-btn' + (filterState.plugin === t.key ? ' active' : '') + '"' +
        ' data-filter-plugin="' + esc(t.key) + '">' + esc(t.label) + '</button>';
    }).join('');

    var statusTabsHtml = STATUS_TABS.map(function (t) {
      return '<button type="button" class="tab-btn' + (filterState.status === t.key ? ' active' : '') + '"' +
        ' data-filter-status="' + esc(t.key) + '">' + esc(t.label) + '</button>';
    }).join('');

    var cardsGridHtml = filteredCards.length
      ? '<div class="cards-grid">' + filteredCards.map(function (c) {
          return renderChangeCard(c, opts.completingKey);
        }).join('') + '</div>'
      : '<p class="hint">当前筛选条件下没有匹配卡片，试试切换「状态」或「批次」。</p>';

    container.innerHTML =
      '<div class="section-head">' +
        '<h2>学习存档驾驶舱</h2>' +
        '<span class="section-meta num">已消化 ' + doneCards + ' / ' + totalCards + ' 张待学卡片' +
          (str(archive.lastUpdated) ? ' · 同步于 ' + esc(archive.lastUpdated) : '') + '</span>' +
      '</div>' +

      '<div class="cockpit-grid">' +
        '<div class="panel-card">' +
          '<div class="panel-head">' +
            '<h3>电脑地基技能树</h3>' +
            '<span class="badge accent num">Lv.0–Lv.5 · ' + skills.length + ' 项</span>' +
          '</div>' +
          skillsHtml +
        '</div>' +

        '<div class="panel-card">' +
          '<div class="panel-head">' +
            '<h3>项目闯关与复习池</h3>' +
            '<span class="badge ok num">' + projects.length + ' 项目 · ' + reviewPool.length + ' 待复习</span>' +
          '</div>' +
          projectsHtml +
          '<div class="panel-head" style="margin-top:6px"><h3>间隔复习抽查</h3></div>' +
          reviewHtml +
          renderWhitelist(archive.whitelist) +
        '</div>' +

        '<div class="panel-card full">' +
          '<div class="panel-head">' +
            '<h3>待学改动卡片清单</h3>' +
            '<span class="badge num">当前显示 ' + filteredCards.length + ' / 共 ' + totalCards + ' 张</span>' +
          '</div>' +
          '<div class="filter-bar">' +
            '<div class="filter-row"><span class="filter-label">批次</span>' + batchTabsHtml + '</div>' +
            '<div class="filter-row"><span class="filter-label">插件</span>' + pluginTabsHtml + '</div>' +
            '<div class="filter-row"><span class="filter-label">状态</span>' + statusTabsHtml + '</div>' +
          '</div>' +
          cardsGridHtml +
        '</div>' +
      '</div>';
  }

  function renderDrawer(container, archive) {
    if (!container) return;
    if (!archive || !archive.archiveFound) {
      container.innerHTML = '<p class="hint">未检测到全局学习存档。</p>';
      return;
    }
    var skills = arr(archive.skills);
    var projects = arr(archive.projects);
    var reviewPool = arr(archive.reviewPool);
    var totalCards = Number(archive.totalCardsCount) || 0;
    var doneCards = Number(archive.unlockedCardsCount) || 0;

    container.innerHTML =
      '<div style="display:flex;flex-direction:column;gap:16px">' +
        '<div class="panel-card">' +
          '<div class="panel-head"><h3>待学卡片总进度</h3><span class="badge accent num">' + doneCards + ' / ' + totalCards + '</span></div>' +
          '<div class="project-progress-bar"><div class="project-progress-fill" style="width:' + (totalCards ? Math.round((doneCards / totalCards) * 100) : 0) + '%"></div></div>' +
        '</div>' +
        (projects.length ? '<div style="display:flex;flex-direction:column;gap:10px">' + projects.map(function (p) { return renderProjectCard(p, true); }).join('') + '</div>' : '') +
        (skills.length ? '<div class="panel-card"><div class="panel-head"><h3>电脑地基技能树</h3></div><div class="skill-list">' + skills.map(renderSkillItem).join('') + '</div></div>' : '') +
        (reviewPool.length ? '<div class="panel-card"><div class="panel-head"><h3>待复习抽查</h3></div><div class="review-list">' + reviewPool.map(renderReviewCard).join('') + '</div></div>' : '') +
        renderWhitelist(archive.whitelist) +
      '</div>';
  }

  function findCard(archive, batchFile, cardId) {
    var all = collectAllCards(archive);
    for (var i = 0; i < all.length; i++) {
      if (all[i].id === cardId && (!batchFile || all[i].batchFile === batchFile)) {
        return all[i];
      }
    }
    return null;
  }

  function setFilter(kind, value) {
    if (kind === 'batch' || kind === 'plugin' || kind === 'status') {
      filterState[kind] = value;
    }
  }

  global.AgyArchiveView = {
    renderCockpit: renderCockpit,
    renderDrawer: renderDrawer,
    findCard: findCard,
    setFilter: setFilter,
    getFilterState: function () { return Object.assign({}, filterState); },
    collectAllCards: collectAllCards
  };
})(window);
