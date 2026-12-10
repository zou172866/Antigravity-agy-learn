import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

export function defaultArchiveDir() {
  return process.env.AGY_LEARN_ARCHIVE_DIR || path.join(os.homedir(), '.gemini', 'config', 'skills', 'learn');
}

function todayIsoDate() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function timestampSlug() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${String(d.getMilliseconds()).padStart(3, '0')}`;
}

function stripInlineMd(str) {
  return String(str ?? '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();
}

function normalizeKey(str) {
  return stripInlineMd(str).replace(/\s+/g, ' ').toLowerCase();
}

export function levelBar(level) {
  const lvl = Math.max(0, Math.min(5, Math.round(Number(level) || 0)));
  return `[${'█'.repeat(lvl)}${'░'.repeat(5 - lvl)}]`;
}

function splitMarkdownTableRow(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|')) return null;
  const inner = trimmed.replace(/^\|/, '').replace(/\|$/, '');
  return inner.split('|').map((c) => c.trim());
}

function isTableSeparator(cells) {
  return Array.isArray(cells) && cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function parseMarkdownTable(lines, startIdx) {
  const rows = [];
  let i = startIdx;
  while (i < lines.length && lines[i].trim().startsWith('|')) {
    const cells = splitMarkdownTableRow(lines[i]);
    if (cells) rows.push({ lineIdx: i, cells });
    i++;
  }
  if (rows.length < 2 || !isTableSeparator(rows[1].cells)) {
    return { headers: [], rows: [], endIdx: startIdx };
  }
  return {
    headers: rows[0].cells,
    rows: rows.slice(2),
    endIdx: i,
  };
}

function splitTopLevelItems(text) {
  const items = [];
  let cur = '';
  let depth = 0;
  for (const ch of String(text ?? '')) {
    if (ch === '（' || ch === '(') depth++;
    else if ((ch === '）' || ch === ')') && depth > 0) depth--;
    if ((ch === '、' || ch === '，' || ch === ',') && depth === 0) {
      if (cur.trim()) items.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) items.push(cur.trim());
  return items;
}

function parseTermAnchor(rawItem, group) {
  const clean = rawItem.trim();
  const m = /^(?:`([^`]+)`|([^（(]+?))\s*[（(]([^）)]+)[）)]$/.exec(clean);
  if (m) {
    const term = stripInlineMd(m[1] || m[2]);
    const anchor = stripInlineMd(m[3]);
    return { group, term, anchor };
  }
  return { group, term: stripInlineMd(clean), anchor: '' };
}

function extractMarkdownLinks(text) {
  const files = [];
  const conversations = [];
  const urls = [];
  const re = /\[([^\]]+)\]\(([^)]+)\)/g;
  let m;
  while ((m = re.exec(String(text ?? ''))) !== null) {
    const label = stripInlineMd(m[1]);
    const href = m[2].trim();
    if (href.startsWith('file:///')) {
      const fsPath = decodeURIComponent(href.slice('file:///'.length));
      files.push({ label, uri: href, path: fsPath });
    } else if (href.startsWith('conversation://')) {
      conversations.push({ label, uri: href, id: href.slice('conversation://'.length) });
    } else if (/^https?:\/\//i.test(href)) {
      urls.push({ label, url: href });
    }
  }
  return { files, conversations, urls };
}

function extractCommits(text) {
  const commits = [];
  const seen = new Set();
  const src = String(text ?? '');
  const segRe = /提交[：:]?\s*([^\n·]+)/g;
  let sm;
  while ((sm = segRe.exec(src)) !== null) {
    const seg = sm[1];
    const hashRe = /`([0-9a-f]{7,40})`/g;
    let hm;
    while ((hm = hashRe.exec(seg)) !== null) {
      if (!seen.has(hm[1])) {
        seen.add(hm[1]);
        commits.push(hm[1]);
      }
    }
  }
  return commits;
}

function detectPluginName(text) {
  const s = String(text ?? '').toLowerCase();
  if (s.includes('agy-dart')) return 'agy-dart';
  if (s.includes('agy-cmd')) return 'agy-cmd';
  if (s.includes('agy-ignore')) return 'agy-ignore';
  if (s.includes('agy-human')) return 'agy-human';
  return '';
}

function normalizeCardPlugin(sectionPlugin, title, anchorsText) {
  if (sectionPlugin) return sectionPlugin;
  const fromTitle = detectPluginName(title);
  if (fromTitle) return fromTitle;
  const fromAnchors = detectPluginName(anchorsText);
  if (fromAnchors) return fromAnchors;
  return '技能/其他';
}

export function parseLearnerMemory(markdown) {
  const text = String(markdown ?? '');
  const lines = text.split(/\r?\n/);

  let lastUpdated = '';
  const lastUpdatedMatch = /^-\s+\*\*最后更新\*\*[：:]\s*(.+)$/m.exec(text);
  if (lastUpdatedMatch) lastUpdated = lastUpdatedMatch[1].trim();

  const learner = {
    summary: '',
    codingLevel: '',
    aiIntuition: '',
    computerBasics: '',
    goal: '',
    traits: [],
    preferences: [],
    blockedZone: '',
  };
  const whitelist = [];
  const skills = [];
  const projects = [];
  const reviewPool = [];
  const changeQueue = [];

  // Split into top-level ## sections
  const sections = [];
  let curSec = null;
  for (let i = 0; i < lines.length; i++) {
    const h2 = /^##\s+(.+)$/.exec(lines[i]);
    if (h2) {
      if (curSec) sections.push(curSec);
      curSec = { heading: h2[1].trim(), startIdx: i, lines: [] };
    } else if (curSec) {
      curSec.lines.push(lines[i]);
    }
  }
  if (curSec) sections.push(curSec);

  for (const sec of sections) {
    // Section 1: Learner profile, preferences, whitelist
    if (/学习者.*画像/.test(sec.heading)) {
      let sub = 'profile';
      for (const line of sec.lines) {
        const h3 = /^###\s+(.+)$/.exec(line);
        if (h3) {
          if (/教学偏好|防过载/.test(h3[1])) sub = 'prefs';
          else if (/术语白名单/.test(h3[1])) sub = 'whitelist';
          else sub = 'other';
          continue;
        }
        if (sub === 'profile') {
          const m = /^-\s+\*\*(.+?)\*\*[：:]\s*(.+)$/.exec(line.trim());
          if (m) {
            const label = m[1].trim();
            const val = stripInlineMd(m[2]);
            learner.traits.push({ label, value: val });
            if (/代码/.test(label)) learner.codingLevel = val;
            else if (/AI|大模型/.test(label)) learner.aiIntuition = val;
            else if (/底层|电脑/.test(label)) learner.computerBasics = val;
            else if (/目标/.test(label)) learner.goal = val;
          }
        } else if (sub === 'prefs') {
          const t = line.trim();
          if (t && !t.startsWith('---')) {
            learner.preferences.push(stripInlineMd(t.replace(/^\d+\.\s*|^-\s*/, '')));
          }
        } else if (sub === 'whitelist') {
          const m = /^-\s+\*\*(.+?)\*\*[：:]\s*(.+)$/.exec(line.trim());
          if (m) {
            const rawGroup = m[1].trim();
            const val = m[2].trim();
            if (/未解锁|禁堆/.test(rawGroup)) {
              learner.blockedZone = stripInlineMd(val);
            } else {
              const group = rawGroup.replace(/[（(][^）)]*[）)]/g, '').trim();
              for (const item of splitTopLevelItems(val)) {
                const parsed = parseTermAnchor(item, group);
                if (parsed.term) whitelist.push(parsed);
              }
            }
          }
        }
      }
      learner.summary = learner.traits.map((t) => `${t.label}：${t.value}`).join('；');
      continue;
    }

    // Section 2: Skill tree table
    if (/技能树/.test(sec.heading)) {
      for (let i = 0; i < sec.lines.length; i++) {
        if (sec.lines[i].trim().startsWith('|')) {
          const tbl = parseMarkdownTable(sec.lines, i);
          for (const row of tbl.rows) {
            if (row.cells.length < 3) continue;
            const name = stripInlineMd(row.cells[0]);
            const anchor = stripInlineMd(row.cells[1]);
            const lvlCell = row.cells[2];
            const lvlMatch = /Lv\.?\s*(\d)/i.exec(lvlCell);
            const level = lvlMatch ? Math.max(0, Math.min(5, Number(lvlMatch[1]))) : 0;
            const barMatch = /(\[[█░]{5}\])/.exec(lvlCell);
            const bar = barMatch ? barMatch[1] : levelBar(level);
            const note = stripInlineMd(row.cells[3] || '');
            skills.push({ name, anchor, level, bar, note });
          }
          i = tbl.endIdx - 1;
        }
      }
      continue;
    }

    // Section 3+: Project archive(s)
    if (/项目档案/.test(sec.heading)) {
      const nameMatch = /项目档案[：:]\s*(.+)$/.exec(sec.heading);
      const proj = {
        name: stripInlineMd(nameMatch ? nameMatch[1] : sec.heading),
        path: '',
        statusText: '',
        completedStages: 0,
        currentStage: 1,
        totalStages: 0,
        roadmap: [],
        conceptCards: [],
        reviewItems: [],
        breakpoint: { completed: '', inProgress: '', summary: '' },
      };

      let sub = 'meta';
      for (let i = 0; i < sec.lines.length; i++) {
        const line = sec.lines[i];
        const h3 = /^###\s+(.+)$/.exec(line);
        if (h3) {
          const title = h3[1].trim();
          if (/路线图/.test(title)) sub = 'roadmap';
          else if (/概念卡片/.test(title)) sub = 'concepts';
          else if (/待复习|卡壳池/.test(title)) sub = 'review';
          else if (/断点/.test(title)) sub = 'breakpoint';
          else sub = 'other';
          continue;
        }

        if (sub === 'meta') {
          const pm = /^-\s+\*\*项目路径\*\*[：:]\s*(.+)$/.exec(line.trim());
          if (pm) proj.path = stripInlineMd(pm[1]);
          const sm = /^-\s+\*\*当前状态\*\*[：:]\s*(.+)$/.exec(line.trim());
          if (sm) {
            proj.statusText = stripInlineMd(sm[1]);
            const ratio = /(\d+)\s*\/\s*(\d+)/.exec(proj.statusText);
            if (ratio) {
              proj.completedStages = Number(ratio[1]);
              proj.totalStages = Number(ratio[2]);
            }
            const cur = /正进行\s*第\s*(\d+)\s*关/.exec(proj.statusText);
            if (cur) proj.currentStage = Number(cur[1]);
            else proj.currentStage = Math.min(proj.totalStages || 1, proj.completedStages + 1);
          }
        } else if (sub === 'roadmap' && line.trim().startsWith('|')) {
          const tbl = parseMarkdownTable(sec.lines, i);
          for (const row of tbl.rows) {
            if (row.cells.length < 3) continue;
            const stageLabel = stripInlineMd(row.cells[0]);
            const title = stripInlineMd(row.cells[1]);
            const status = stripInlineMd(row.cells[2]);
            const anchor = stripInlineMd(row.cells[3] || '');
            let statusKind = 'locked';
            if (/✅|已通关|完成/.test(status)) statusKind = 'done';
            else if (/▶|进行中/.test(status)) statusKind = 'in_progress';
            proj.roadmap.push({ stage: stageLabel, title, status, statusKind, anchor });
          }
          if (!proj.totalStages && proj.roadmap.length) proj.totalStages = proj.roadmap.length;
          i = tbl.endIdx - 1;
        } else if (sub === 'concepts') {
          const cm = /^\d+\.\s+(.+)$/.exec(line.trim());
          if (cm) {
            const raw = cm[1];
            const links = extractMarkdownLinks(raw);
            const split = raw.split(/[：:]/);
            const titlePart = split[0].split(/→/)[0];
            proj.conceptCards.push({
              title: stripInlineMd(titlePart),
              description: stripInlineMd(split.slice(1).join('：') || raw),
              files: links.files,
            });
          }
        } else if (sub === 'review') {
          const rm = /^-\s+(.+)$/.exec(line.trim());
          if (rm) {
            const raw = rm[1];
            const headMatch = /^\*\*(?:\[([^\]]+)\]\s*)?(.+?)\*\*[：:]\s*(.+)$/.exec(raw);
            let status = '待巩固';
            let title = '';
            let detail = '';
            if (headMatch) {
              status = (headMatch[1] || '待巩固').trim();
              title = stripInlineMd(headMatch[2]);
              detail = stripInlineMd(headMatch[3]);
            } else {
              const idx = raw.indexOf('：');
              title = stripInlineMd(idx >= 0 ? raw.slice(0, idx) : raw);
              detail = stripInlineMd(idx >= 0 ? raw.slice(idx + 1) : '');
            }
            const cueMatch = /降维口诀[：:]\s*(.+?)(?:（[^）]*）)?$/.exec(detail);
            const cue = cueMatch ? cueMatch[1].trim() : detail;
            const item = { title, status, detail, cue, project: proj.name };
            proj.reviewItems.push(item);
            reviewPool.push(item);
          }
        } else if (sub === 'breakpoint') {
          const bm = /^-\s+\*\*(.+?)\*\*[：:]\s*(.+)$/.exec(line.trim());
          if (bm) {
            const k = bm[1].trim();
            const v = stripInlineMd(bm[2]);
            if (/已完成/.test(k)) proj.breakpoint.completed = v;
            else if (/正在进行|下一步/.test(k)) proj.breakpoint.inProgress = v;
          }
        }
      }

      proj.breakpoint.summary = [
        proj.breakpoint.completed ? `已完成：${proj.breakpoint.completed}` : '',
        proj.breakpoint.inProgress ? `正在进行：${proj.breakpoint.inProgress}` : '',
      ]
        .filter(Boolean)
        .join('\n');

      projects.push(proj);
      continue;
    }

    // Section 4: Change backlog queue
    if (/待学改动队列/.test(sec.heading)) {
      for (let i = 0; i < sec.lines.length; i++) {
        if (sec.lines[i].trim().startsWith('|')) {
          const tbl = parseMarkdownTable(sec.lines, i);
          for (const row of tbl.rows) {
            if (row.cells.length < 4) continue;
            const batchLabel = stripInlineMd(row.cells[0]);
            const targets = stripInlineMd(row.cells[1]);
            const links = extractMarkdownLinks(row.cells[2]);
            const fileName = links.files[0]?.label || stripInlineMd(row.cells[2]);
            const filePath = links.files[0]?.path || '';
            const progressText = stripInlineMd(row.cells[3]);
            const pm = /(\d+)\s*\/\s*(\d+)/.exec(progressText);
            const doneCount = pm ? Number(pm[1]) : 0;
            const totalCount = pm ? Number(pm[2]) : 0;
            const recommendation = stripInlineMd(row.cells[4] || '');
            changeQueue.push({
              batchLabel,
              targets,
              fileName,
              filePath,
              doneCount,
              totalCount,
              progressText,
              recommendation,
            });
          }
          i = tbl.endIdx - 1;
        }
      }
    }
  }

  return {
    lastUpdated,
    learner,
    whitelist,
    skills,
    projects,
    reviewPool,
    changeQueue,
  };
}

export function parseChangeBatch(markdown, fileName = '') {
  const text = String(markdown ?? '');
  const lines = text.split(/\r?\n/);

  let title = fileName.replace(/\.md$/i, '');
  const h1 = /^#\s+(.+)$/m.exec(text);
  if (h1) title = stripInlineMd(h1[1]);

  let recordedAt = '';
  const recMatch = /^>\s*\*\*记录时间\*\*[：:]\s*(.+)$/m.exec(text);
  if (recMatch) recordedAt = stripInlineMd(recMatch[1]);

  let purpose = '';
  const purpMatch = /^>\s*\*\*用途\*\*[：:]\s*(.+)$/m.exec(text);
  if (purpMatch) purpose = stripInlineMd(purpMatch[1]);

  const sources = [];
  const sections = [];
  const cards = [];
  const recommendedOrder = [];

  let currentSection = null;
  let currentCard = null;
  let inAnchorSublist = false;
  let inSourcesSection = false;
  let inRecommendedSection = false;

  const finalizeCard = () => {
    if (!currentCard) return;
    const rawAnchorText = currentCard._anchorLines.join('\n');
    const links = extractMarkdownLinks(rawAnchorText);
    const commits = extractCommits(rawAnchorText);
    const plugin = normalizeCardPlugin(currentSection?.plugin || '', currentCard.title, rawAnchorText);
    cards.push({
      id: currentCard.id,
      batchFile: fileName,
      status: currentCard.status,
      title: currentCard.title,
      plugin,
      sectionTitle: currentSection?.title || '',
      repoPath: currentSection?.repoPath || '',
      summary: currentCard.summary,
      concepts: currentCard.concepts,
      note: currentCard.note || '',
      anchors: {
        files: links.files,
        conversations: links.conversations,
        urls: links.urls,
        commits,
        text: stripInlineMd(rawAnchorText),
      },
    });
    if (currentSection) {
      currentSection.cardIds.push(currentCard.id);
    }
    currentCard = null;
    inAnchorSublist = false;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];

    const h2 = /^##\s+(.+)$/.exec(line);
    if (h2) {
      finalizeCard();
      const heading = stripInlineMd(h2[1]);
      inSourcesSection = /来源|参考/.test(heading) && !/推荐慢学/.test(heading);
      inRecommendedSection = /推荐慢学/.test(heading);
      if (!inSourcesSection && !inRecommendedSection && !/怎么用/.test(heading)) {
        const plugin = detectPluginName(heading);
        currentSection = {
          title: heading,
          plugin,
          repoPath: '',
          cardIds: [],
        };
        sections.push(currentSection);
      } else {
        currentSection = null;
      }
      continue;
    }

    if (inSourcesSection && line.trim().startsWith('|')) {
      const tbl = parseMarkdownTable(lines, i);
      for (const row of tbl.rows) {
        if (row.cells.length < 4) continue;
        const cardIds = [...row.cells[3].matchAll(/`?([A-Za-z]{1,3}\d+)`?/g)].map((m) => m[1]);
        sources.push({
          source: stripInlineMd(row.cells[0]),
          linkText: stripInlineMd(row.cells[1]),
          links: extractMarkdownLinks(row.cells[1]),
          conversations: extractMarkdownLinks(row.cells[2]).conversations,
          cardIds,
        });
      }
      i = tbl.endIdx - 1;
      continue;
    }

    if (inRecommendedSection) {
      const om = /^\d+\.\s+\*\*(.+?)\*\*[：:]?\s*(.*)$/.exec(line.trim());
      if (om) {
        const ids = [...line.matchAll(/`([A-Za-z]{1,3}\d+)`/g)].map((m) => m[1]);
        recommendedOrder.push({
          group: stripInlineMd(om[1]),
          description: stripInlineMd(om[2]),
          cardIds: ids,
        });
      }
      continue;
    }

    const cardHead = /^###\s+卡片\s+([A-Za-z0-9_-]+)\s*·\s*`?(⏳\s*待学|✅\s*已学)`?\s*(.+)$/.exec(line.trim());
    if (cardHead) {
      finalizeCard();
      currentCard = {
        id: cardHead[1].trim(),
        status: cardHead[2].includes('✅') ? 'done' : 'pending',
        title: stripInlineMd(cardHead[3]),
        summary: '',
        concepts: '',
        note: '',
        _anchorLines: [],
      };
      inAnchorSublist = false;
      continue;
    }

    if (!currentCard && currentSection) {
      const repoMatch = /^-\s+\*\*代码仓库\*\*[：:]\s*(.+)$/.exec(line.trim());
      if (repoMatch) {
        const links = extractMarkdownLinks(repoMatch[1]);
        currentSection.repoPath = links.files[0]?.path || stripInlineMd(repoMatch[1]);
      }
      continue;
    }

    if (currentCard) {
      const trimmed = line.trim();
      if (!trimmed || trimmed === '---') {
        if (trimmed === '---') finalizeCard();
        continue;
      }

      if (inAnchorSublist && /^\s{2,}-\s+/.test(line)) {
        currentCard._anchorLines.push(trimmed);
        continue;
      }

      const fieldMatch = /^-\s+\*\*(.+?)\*\*[：:]\s*(.*)$/.exec(trimmed);
      if (fieldMatch) {
        const key = fieldMatch[1].trim();
        const val = fieldMatch[2].trim();
        inAnchorSublist = false;
        if (/一句话干嘛用/.test(key)) {
          currentCard.summary = stripInlineMd(val);
        } else if (/核心概念/.test(key)) {
          currentCard.concepts = stripInlineMd(val);
        } else if (/代码锚点|对应改动/.test(key)) {
          inAnchorSublist = true;
          if (val) currentCard._anchorLines.push(val);
        } else if (/学习笔记/.test(key)) {
          currentCard.note = stripInlineMd(val);
        }
      }
    }
  }
  finalizeCard();

  const doneCount = cards.filter((c) => c.status === 'done').length;
  const totalCount = cards.length;
  const dateMatch = /^(\d{4}-\d{2}-\d{2})/.exec(fileName);

  return {
    fileName,
    batchId: fileName.replace(/\.md$/i, ''),
    date: dateMatch ? dateMatch[1] : '',
    title,
    purpose,
    recordedAt,
    doneCount,
    totalCount,
    progressText: `${doneCount} / ${totalCount}`,
    sources,
    sections: sections.filter((s) => s.cardIds.length > 0),
    cards,
    recommendedOrder,
  };
}

function sortBatchFiles(files) {
  return [...files].sort((a, b) => {
    const aIsHistory = /^history/i.test(a);
    const bIsHistory = /^history/i.test(b);
    if (aIsHistory !== bIsHistory) return aIsHistory ? 1 : -1;
    return b.localeCompare(a);
  });
}

export function loadLearnArchive(archiveDir = defaultArchiveDir()) {
  const memoryPath = path.join(archiveDir, 'learner-memory.md');
  const changesDir = path.join(archiveDir, 'changes');
  const archiveFound = fs.existsSync(memoryPath) || fs.existsSync(changesDir);

  let parsedMemory = {
    lastUpdated: '',
    learner: {
      summary: '',
      codingLevel: '',
      aiIntuition: '',
      computerBasics: '',
      goal: '',
      traits: [],
      preferences: [],
      blockedZone: '',
    },
    whitelist: [],
    skills: [],
    projects: [],
    reviewPool: [],
    changeQueue: [],
  };

  if (fs.existsSync(memoryPath)) {
    parsedMemory = parseLearnerMemory(fs.readFileSync(memoryPath, 'utf8'));
  }

  const changeBatches = [];
  if (fs.existsSync(changesDir)) {
    const files = sortBatchFiles(
      fs
        .readdirSync(changesDir)
        .filter((f) => f.endsWith('.md') && !f.startsWith('.'))
    );
    for (const fileName of files) {
      const fullPath = path.join(changesDir, fileName);
      try {
        const md = fs.readFileSync(fullPath, 'utf8');
        changeBatches.push(parseChangeBatch(md, fileName));
      } catch {
        // Skip unreadable files gracefully
      }
    }
  }

  const totalCardsCount = changeBatches.reduce((sum, b) => sum + b.totalCount, 0);
  const unlockedCardsCount = changeBatches.reduce((sum, b) => sum + b.doneCount, 0);

  return {
    archiveFound,
    archivePath: archiveDir,
    lastUpdated: parsedMemory.lastUpdated,
    learner: parsedMemory.learner,
    whitelist: parsedMemory.whitelist,
    skills: parsedMemory.skills,
    projects: parsedMemory.projects,
    reviewPool: parsedMemory.reviewPool,
    changeQueue: parsedMemory.changeQueue,
    changeBatches,
    unlockedCardsCount,
    totalCardsCount,
  };
}

export function summarizeArchive(archive) {
  const primaryProject = archive.projects?.[0] || null;
  return {
    archiveFound: Boolean(archive.archiveFound),
    lastUpdated: archive.lastUpdated || '',
    totalCardsCount: archive.totalCardsCount || 0,
    unlockedCardsCount: archive.unlockedCardsCount || 0,
    pendingCardsCount: Math.max(0, (archive.totalCardsCount || 0) - (archive.unlockedCardsCount || 0)),
    batchesCount: Array.isArray(archive.changeBatches) ? archive.changeBatches.length : 0,
    skillsCount: Array.isArray(archive.skills) ? archive.skills.length : 0,
    projectsCount: Array.isArray(archive.projects) ? archive.projects.length : 0,
    reviewPoolCount: Array.isArray(archive.reviewPool) ? archive.reviewPool.length : 0,
    whitelistCount: Array.isArray(archive.whitelist) ? archive.whitelist.length : 0,
    currentProject: primaryProject
      ? {
          name: primaryProject.name,
          path: primaryProject.path,
          completedStages: primaryProject.completedStages,
          currentStage: primaryProject.currentStage,
          totalStages: primaryProject.totalStages,
          statusText: primaryProject.statusText,
        }
      : null,
  };
}

function backupFile(srcPath, backupDir) {
  if (!fs.existsSync(srcPath)) return null;
  fs.mkdirSync(backupDir, { recursive: true });
  const dest = path.join(backupDir, `${timestampSlug()}-${path.basename(srcPath)}`);
  fs.copyFileSync(srcPath, dest);
  return dest;
}

function atomicWriteText(targetPath, content) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, content, 'utf8');
  fs.renameSync(tmpPath, targetPath);
}

function assertSafeBatchFileName(batchFile) {
  const name = String(batchFile ?? '').trim();
  if (!name || name !== path.basename(name) || !name.endsWith('.md') || name.includes('..') || /[/\\]/.test(name)) {
    const err = new Error(`Invalid batchFile: ${batchFile}`);
    err.code = 'INVALID_BATCH_FILE';
    throw err;
  }
  return name;
}

function updateMemoryLastUpdated(md, dateStr) {
  if (/^-\s+\*\*最后更新\*\*[：:]\s*.+$/m.test(md)) {
    return md.replace(/^(-\s+\*\*最后更新\*\*[：:]\s*).+$/m, `$1${dateStr}`);
  }
  return md;
}

function applyUnlockTermsToMemory(md, terms) {
  if (!Array.isArray(terms) || terms.length === 0) return md;
  const cleanTerms = terms
    .map((t) => ({
      term: String(t?.term ?? '').trim(),
      anchor: String(t?.anchor ?? '').trim(),
    }))
    .filter((t) => t.term);
  if (!cleanTerms.length) return md;

  const lines = md.split(/\r?\n/);
  const wlHeaderIdx = lines.findIndex((l) => /^###\s+已解锁术语白名单/.test(l));
  if (wlHeaderIdx < 0) return md;

  let endIdx = lines.length;
  for (let i = wlHeaderIdx + 1; i < lines.length; i++) {
    if (/^##/.test(lines[i]) || lines[i].trim() === '---') {
      endIdx = i;
      break;
    }
  }

  const sectionText = lines.slice(wlHeaderIdx, endIdx).join('\n').toLowerCase();
  const toAdd = cleanTerms.filter((t) => !sectionText.includes(t.term.toLowerCase()));
  if (!toAdd.length) return md;

  const formatted = toAdd.map((t) => (t.anchor ? `\`${t.term}\`（${t.anchor}）` : `\`${t.term}\``));
  const customLineIdx = lines.findIndex(
    (l, idx) => idx > wlHeaderIdx && idx < endIdx && /^-\s+\*\*网页新解锁术语\*\*[：:]/.test(l.trim())
  );

  if (customLineIdx >= 0) {
    lines[customLineIdx] = `${lines[customLineIdx].trimEnd()}、${formatted.join('、')}`;
  } else {
    // Insert right before 未解锁禁堆区 if present, otherwise at end of whitelist section
    const blockedIdx = lines.findIndex(
      (l, idx) => idx > wlHeaderIdx && idx < endIdx && /未解锁|禁堆/.test(l)
    );
    const insertAt = blockedIdx >= 0 ? blockedIdx : endIdx;
    lines.splice(insertAt, 0, `- **网页新解锁术语**：${formatted.join('、')}`);
  }
  return lines.join('\n');
}

function recomputeBatchHeaderProgress(md, parsedBatch) {
  const sectionCounts = new Map();
  for (const card of parsedBatch.cards) {
    const key = card.plugin || '其他';
    const entry = sectionCounts.get(key) || { done: 0, total: 0 };
    entry.total++;
    if (card.status === 'done') entry.done++;
    sectionCounts.set(key, entry);
  }

  return md.replace(/^(>\s*\*\*总进度\*\*[：:]\s*)`?\d+\s*\/\s*\d+`?([^\n]*)$/m, (_, prefix, rest) => {
    let updatedRest = rest.replace(/(`?agy-dart`?\s*)\d+\s*\/\s*\d+/gi, (m, p) => {
      const c = sectionCounts.get('agy-dart');
      return c ? `${p}${c.done}/${c.total}` : m;
    });
    updatedRest = updatedRest.replace(/(`?agy-cmd`?\s*)\d+\s*\/\s*\d+/gi, (m, p) => {
      const c = sectionCounts.get('agy-cmd');
      return c ? `${p}${c.done}/${c.total}` : m;
    });
    updatedRest = updatedRest.replace(/(`?agy-ignore`?\s*)\d+\s*\/\s*\d+/gi, (m, p) => {
      const c = sectionCounts.get('agy-ignore');
      return c ? `${p}${c.done}/${c.total}` : m;
    });
    updatedRest = updatedRest.replace(/(`?agy-human`?\s*)\d+\s*\/\s*\d+/gi, (m, p) => {
      const c = sectionCounts.get('agy-human');
      return c ? `${p}${c.done}/${c.total}` : m;
    });
    updatedRest = updatedRest.replace(/(联动\/技能\s*)\d+\s*\/\s*\d+/g, (m, p) => {
      // Combine non-dart, non-cmd cards in the 2026-11-28 batch
      const otherDone = parsedBatch.cards.filter((c) => c.plugin !== 'agy-dart' && c.plugin !== 'agy-cmd' && c.status === 'done').length;
      const otherTotal = parsedBatch.cards.filter((c) => c.plugin !== 'agy-dart' && c.plugin !== 'agy-cmd').length;
      return otherTotal > 0 ? `${p}${otherDone}/${otherTotal}` : m;
    });
    return `${prefix}\`${parsedBatch.doneCount} / ${parsedBatch.totalCount}\`${updatedRest}`;
  });
}

export function markCardComplete({
  archiveDir = defaultArchiveDir(),
  backupDir,
  batchFile,
  cardId,
  note = '',
  newTerms = [],
} = {}) {
  const safeFile = assertSafeBatchFileName(batchFile);
  const safeCardId = String(cardId ?? '').trim();
  if (!safeCardId || !/^[A-Za-z0-9_-]{1,24}$/.test(safeCardId)) {
    const err = new Error(`Invalid cardId: ${cardId}`);
    err.code = 'INVALID_CARD_ID';
    throw err;
  }

  const targetBatchPath = path.join(archiveDir, 'changes', safeFile);
  if (!fs.existsSync(targetBatchPath)) {
    const err = new Error(`Batch file not found: ${safeFile}`);
    err.code = 'BATCH_NOT_FOUND';
    throw err;
  }

  const effectiveBackupDir = backupDir || path.join(os.homedir(), '.agy-learn', '_backup');
  const originalBatch = fs.readFileSync(targetBatchPath, 'utf8');
  const lines = originalBatch.split(/\r?\n/);

  const headingRe = new RegExp(`^###\\s+卡片\\s+${safeCardId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*·\\s*\`?(⏳\\s*待学|✅\\s*已学)\`?(\\s+.*)$`);
  const cardIdx = lines.findIndex((l) => headingRe.test(l.trim()));
  if (cardIdx < 0) {
    const err = new Error(`Card ${safeCardId} not found in ${safeFile}`);
    err.code = 'CARD_NOT_FOUND';
    throw err;
  }

  lines[cardIdx] = lines[cardIdx].replace(/`?⏳\s*待学`?/, '`✅ 已学`');

  const trimmedNote = String(note ?? '').trim().replace(/\r?\n/g, ' ');
  if (trimmedNote) {
    let nextBoundary = lines.length;
    for (let i = cardIdx + 1; i < lines.length; i++) {
      if (/^#{2,3}\s+/.test(lines[i]) || lines[i].trim() === '---') {
        nextBoundary = i;
        break;
      }
    }
    const existingNoteIdx = lines.findIndex(
      (l, idx) => idx > cardIdx && idx < nextBoundary && /^-\s+\*\*学习笔记\*\*[：:]/.test(l.trim())
    );
    if (existingNoteIdx >= 0) {
      lines[existingNoteIdx] = `- **学习笔记**：${trimmedNote}`;
    } else {
      let insertAt = nextBoundary;
      while (insertAt > cardIdx + 1 && !lines[insertAt - 1].trim()) insertAt--;
      lines.splice(insertAt, 0, `- **学习笔记**：${trimmedNote}`);
    }
  }

  let updatedBatch = lines.join('\n');
  const parsedBatch = parseChangeBatch(updatedBatch, safeFile);
  updatedBatch = recomputeBatchHeaderProgress(updatedBatch, parsedBatch);

  backupFile(targetBatchPath, effectiveBackupDir);
  atomicWriteText(targetBatchPath, updatedBatch);

  const updatedAt = todayIsoDate();
  const memoryPath = path.join(archiveDir, 'learner-memory.md');
  if (fs.existsSync(memoryPath)) {
    let memoryMd = fs.readFileSync(memoryPath, 'utf8');
    memoryMd = updateMemoryLastUpdated(memoryMd, updatedAt);

    // Update queue table row referencing safeFile
    const memLines = memoryMd.split(/\r?\n/);
    for (let i = 0; i < memLines.length; i++) {
      if (memLines[i].trim().startsWith('|') && memLines[i].includes(safeFile)) {
        memLines[i] = memLines[i].replace(
          /`?\d+\s*\/\s*\d+`?(\s*卡片)/,
          `\`${parsedBatch.doneCount} / ${parsedBatch.totalCount}\`$1`
        );
      }
    }
    memoryMd = memLines.join('\n');
    memoryMd = applyUnlockTermsToMemory(memoryMd, newTerms);

    backupFile(memoryPath, effectiveBackupDir);
    atomicWriteText(memoryPath, memoryMd);
  }

  return {
    ok: true,
    batchFile: safeFile,
    cardId: safeCardId,
    batchProgress: {
      done: parsedBatch.doneCount,
      total: parsedBatch.totalCount,
      text: `${parsedBatch.doneCount} / ${parsedBatch.totalCount}`,
    },
    updatedAt,
  };
}

function appendReviewItemToMemory(md, item) {
  const title = String(item?.title ?? '').trim();
  if (!title) return md;
  const cue = String(item?.cue ?? item?.detail ?? '').trim().replace(/\r?\n/g, ' ');
  const status = String(item?.status ?? '待巩固').trim();

  const lines = md.split(/\r?\n/);
  const revHeaderIdx = lines.findIndex((l) => /^###\s+待复习/.test(l));
  if (revHeaderIdx < 0) return md;

  let endIdx = lines.length;
  for (let i = revHeaderIdx + 1; i < lines.length; i++) {
    if (/^#{2,3}\s+/.test(lines[i]) || lines[i].trim() === '---') {
      endIdx = i;
      break;
    }
  }

  const key = normalizeKey(title);
  const exists = lines.slice(revHeaderIdx + 1, endIdx).some((l) => normalizeKey(l).includes(key));
  if (exists) return md;

  let insertAt = endIdx;
  while (insertAt > revHeaderIdx + 1 && !lines[insertAt - 1].trim()) insertAt--;
  lines.splice(insertAt, 0, `- **[${status}] ${title}**：${cue || '待间隔复习抽查。'}`);
  return lines.join('\n');
}

export function updateSkillLevel({
  archiveDir = defaultArchiveDir(),
  backupDir,
  skillName,
  level,
  note,
  anchor = '',
  addToReview = null,
} = {}) {
  const memoryPath = path.join(archiveDir, 'learner-memory.md');
  if (!fs.existsSync(memoryPath)) {
    const err = new Error('learner-memory.md not found');
    err.code = 'ARCHIVE_NOT_FOUND';
    throw err;
  }

  const targetName = String(skillName ?? '').trim();
  if (!targetName) {
    const err = new Error('skillName is required');
    err.code = 'INVALID_SKILL';
    throw err;
  }
  const numLevel = Number(level);
  if (!Number.isFinite(numLevel) || numLevel < 0 || numLevel > 5) {
    const err = new Error('level must be between 0 and 5');
    err.code = 'INVALID_LEVEL';
    throw err;
  }
  const lvl = Math.round(numLevel);
  const bar = levelBar(lvl);
  const levelCell = `\`Lv.${lvl}\` \`${bar}\``;

  const effectiveBackupDir = backupDir || path.join(os.homedir(), '.agy-learn', '_backup');
  let md = fs.readFileSync(memoryPath, 'utf8');
  const lines = md.split(/\r?\n/);

  const skillSecIdx = lines.findIndex((l) => /^##\s+.*技能树/.test(l));
  if (skillSecIdx >= 0) {
    let tableStart = -1;
    let tableEnd = -1;
    for (let i = skillSecIdx + 1; i < lines.length; i++) {
      if (/^##\s+/.test(lines[i])) break;
      if (lines[i].trim().startsWith('|')) {
        if (tableStart < 0) tableStart = i;
        tableEnd = i + 1;
      } else if (tableStart >= 0) {
        break;
      }
    }

    if (tableStart >= 0) {
      const targetKey = normalizeKey(targetName);
      let matched = false;
      for (let i = tableStart + 2; i < tableEnd; i++) {
        const cells = splitMarkdownTableRow(lines[i]);
        if (!cells || cells.length < 3) continue;
        if (normalizeKey(cells[0]) === targetKey) {
          cells[2] = levelCell;
          if (typeof note === 'string' && note.trim()) {
            cells[3] = note.trim().replace(/\|/g, '｜').replace(/\r?\n/g, ' ');
          }
          lines[i] = `| ${cells.join(' | ')} |`;
          matched = true;
          break;
        }
      }
      if (!matched) {
        const safeName = targetName.replace(/\|/g, '｜');
        const safeAnchor = String(anchor || '待补充锚点').replace(/\|/g, '｜');
        const safeNote = String(note || '网页学习新增技能').replace(/\|/g, '｜').replace(/\r?\n/g, ' ');
        lines.splice(tableEnd, 0, `| **${safeName}** | ${safeAnchor} | ${levelCell} | ${safeNote} |`);
      }
    }
  }

  md = lines.join('\n');
  if (addToReview && typeof addToReview === 'object') {
    md = appendReviewItemToMemory(md, addToReview);
  }
  const updatedAt = todayIsoDate();
  md = updateMemoryLastUpdated(md, updatedAt);

  backupFile(memoryPath, effectiveBackupDir);
  atomicWriteText(memoryPath, md);

  const reparsed = parseLearnerMemory(md);
  return {
    ok: true,
    skills: reparsed.skills,
    reviewPool: reparsed.reviewPool,
    updatedAt,
  };
}

export function addReviewItem({
  archiveDir = defaultArchiveDir(),
  backupDir,
  title,
  cue = '',
  status = '待巩固',
} = {}) {
  const memoryPath = path.join(archiveDir, 'learner-memory.md');
  if (!fs.existsSync(memoryPath)) {
    const err = new Error('learner-memory.md not found');
    err.code = 'ARCHIVE_NOT_FOUND';
    throw err;
  }
  const effectiveBackupDir = backupDir || path.join(os.homedir(), '.agy-learn', '_backup');
  let md = fs.readFileSync(memoryPath, 'utf8');
  md = appendReviewItemToMemory(md, { title, cue, status });
  const updatedAt = todayIsoDate();
  md = updateMemoryLastUpdated(md, updatedAt);
  backupFile(memoryPath, effectiveBackupDir);
  atomicWriteText(memoryPath, md);

  const reparsed = parseLearnerMemory(md);
  return { ok: true, reviewPool: reparsed.reviewPool, updatedAt };
}

export function unlockTerms({
  archiveDir = defaultArchiveDir(),
  backupDir,
  terms = [],
} = {}) {
  const memoryPath = path.join(archiveDir, 'learner-memory.md');
  if (!fs.existsSync(memoryPath)) {
    const err = new Error('learner-memory.md not found');
    err.code = 'ARCHIVE_NOT_FOUND';
    throw err;
  }
  const effectiveBackupDir = backupDir || path.join(os.homedir(), '.agy-learn', '_backup');
  let md = fs.readFileSync(memoryPath, 'utf8');
  md = applyUnlockTermsToMemory(md, terms);
  const updatedAt = todayIsoDate();
  md = updateMemoryLastUpdated(md, updatedAt);
  backupFile(memoryPath, effectiveBackupDir);
  atomicWriteText(memoryPath, md);

  const reparsed = parseLearnerMemory(md);
  return { ok: true, whitelist: reparsed.whitelist, updatedAt };
}
