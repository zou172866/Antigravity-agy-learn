/* Agy Learn · Dedicated Retell Page, Retell Collection, and Dual-SVG Comparison helpers. */
(function (global) {
  'use strict';

  var E = global.AgySvgEngine;
  var esc = E.esc;
  var arr = E.arr;

  var RT_PAGE = '~r';

  var ICON_RETELL = '<svg viewBox="0 0 24 24" aria-hidden="true">' +
    '<path d="M5 4.5h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-7.5L7 21v-3.5H5a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2z"/>' +
    '<path d="M14.9 11.3a2.9 2.9 0 1 1-1-2.4M14.3 7.1l-.4 1.8 1.8.4"/>' +
    '</svg>';

  function plain(t) {
    return String(t == null ? '' : t).replace(/\s+/g, ' ').trim();
  }

  function shortText(s, n) {
    var t = plain(s);
    return t.length > n ? t.slice(0, n) + '…' : t;
  }

  function retellOf(qas, draft, threadId) {
    if (!threadId || threadId === RT_PAGE) return null;
    for (var i = 0; i < qas.length; i++) {
      if (qas[i].thread === threadId && qas[i].retell) {
        return qas[i].retell;
      }
    }
    if (draft && draft.t === threadId && draft.retell) {
      return draft.retell;
    }
    return null;
  }

  function retellPages(qas, draft, currentPage) {
    var lastAt = {};
    var seen = {};
    var list = [];
    for (var i = 0; i < qas.length; i++) {
      var q = qas[i];
      if (!q.thread) continue;
      var at = String(q.at || '');
      if (lastAt[q.thread] == null || at > lastAt[q.thread]) {
        lastAt[q.thread] = at;
      }
      if (q.retell && !seen[q.thread]) {
        seen[q.thread] = true;
        list.push(q.thread);
      }
    }
    list.sort(function (a, b) {
      return String(lastAt[b] || '').localeCompare(String(lastAt[a] || ''));
    });
    if (draft && draft.retell && draft.t === currentPage && !seen[draft.t]) {
      list.unshift(draft.t);
    }
    return list;
  }

  function retellsOf(qas, draft, currentPage, qaId) {
    var pages = retellPages(qas, draft, currentPage);
    return pages.filter(function (t) {
      var r = retellOf(qas, draft, t);
      if (!r || r.qa !== qaId) return false;
      return qas.some(function (q) { return q.thread === t; });
    });
  }

  function renderRetellButton(qaId, hasRetells) {
    return '<button type="button" class="ico-circle rt-btn' + (hasRetells ? ' on' : '') + '"' +
      ' data-retell="' + esc(qaId) + '"' +
      ' title="' + (hasRetells ? '查看或继续复述' : '用自己的话复述这个概念') + '"' +
      ' aria-label="复述">' + ICON_RETELL + '</button>';
  }

  function renderRetellHead(threadId, srcQa, tagAttr, colorPickerHtml, hasQAs) {
    var titleText = srcQa ? shortText(srcQa.q, 60) : '原回答已移除';
    var jumpBtn = srcQa
      ? '<button type="button" class="btn sm" data-goqa="' + esc(srcQa.id) + '">看原回答</button>'
      : '<span class="hint">原来的回答找不到了</span>';

    var introHint = !hasQAs
      ? '<div class="rt-prompt-box">' +
          '<b>不看原回答，凭记忆讲一遍：</b>在下方输入框用你自己的大白话讲出刚才这个概念是怎么运转的。' +
          '发送后，AI 会并排画出「你讲的模型」（错处标红、漏项画虚线空框）和「改过来的正确模型」（沿用你的结构、改处黄高亮）。' +
        '</div>'
      : '';

    return '<section class="thread-head rt-head"' + tagAttr + '>' +
      '<div style="display:flex;align-items:flex-start;justify-content:space-between;gap:10px;flex-wrap:wrap">' +
        '<h1 class="rt-title">' + ICON_RETELL + '<span>复述「' + esc(titleText) + '」</span></h1>' +
        '<div style="display:flex;align-items:center;gap:10px">' +
          jumpBtn +
          (colorPickerHtml || '') +
        '</div>' +
      '</div>' +
      '<p class="hint" style="margin-top:6px">此处隐藏原回答以检验真实理解；点右上角书签可把满意的纠偏图收进首页「思维模型」。</p>' +
    '</section>' + introHint;
  }

  function renderRetellCollection(qas, draft, currentPage, helpers) {
    var pages = retellPages(qas, draft, currentPage).filter(function (t) {
      return qas.some(function (q) { return q.thread === t; });
    });

    if (!pages.length) {
      return '<section class="empty-topic">' +
        '<h1>复述合集</h1>' +
        '<p class="hint">这个话题还没有复述记录。把鼠标移到任意回答白框右上角，点「复述」图标即可开始。</p>' +
      '</section>';
    }

    var cards = pages.map(function (t) {
      var qs = qas.filter(function (q) { return q.thread === t; });
      var head = qs[0];
      var keptCount = 0;
      for (var i = 0; i < qs.length; i++) {
        var bs = arr(qs[i].blocks);
        for (var j = 0; j < bs.length; j++) {
          if (bs[j] && (bs[j].kept || bs[j].keptUser || bs[j].keptFixed || bs[j].userKept || bs[j].fixedKept)) keptCount++;
        }
      }
      var label = helpers.pageLabel(t);
      var tag = helpers.tagAttr(t);
      var ago = helpers.ago(qs[qs.length - 1].at);
      var meta = [
        qs.length > 1 ? qs.length + ' 轮对话' : '',
        keptCount ? '已收藏 ' + keptCount + ' 张思维模型' : '',
        ago
      ].filter(Boolean).join(' · ');

      return '<button type="button" class="rt-card" data-go="' + esc(t) + '"' + tag + '>' +
        '<b>' + esc(label) + '</b>' +
        '<p>' + esc(head ? plain(head.q) : '') + '</p>' +
        '<span>' + esc(meta) + '</span>' +
      '</button>';
    }).join('');

    return '<section>' +
      '<div class="section-head" style="margin-bottom:14px"><h2>复述合集</h2><span class="section-meta num">' + pages.length + ' 页</span></div>' +
      '<div class="rt-grid">' + cards + '</div>' +
    '</section>';
  }

  global.AgyRetell = {
    RT_PAGE: RT_PAGE,
    ICON_RETELL: ICON_RETELL,
    retellOf: retellOf,
    retellPages: retellPages,
    retellsOf: retellsOf,
    renderRetellButton: renderRetellButton,
    renderRetellHead: renderRetellHead,
    renderRetellCollection: renderRetellCollection
  };
})(window);
