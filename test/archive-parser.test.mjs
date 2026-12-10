import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  defaultArchiveDir,
  loadLearnArchive,
  summarizeArchive,
  markCardComplete,
  updateSkillLevel,
  addReviewItem,
  unlockTerms,
} from '../src/learn-archive.mjs';

const REAL_ARCHIVE_DIR = defaultArchiveDir();

function snapshotFiles(rootDir) {
  const result = new Map();
  const walk = (dir) => {
    if (!fs.existsSync(dir)) return;
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const buf = fs.readFileSync(full);
        const st = fs.statSync(full);
        result.set(full, {
          mtimeMs: st.mtimeMs,
          sha256: crypto.createHash('sha256').update(buf).digest('hex'),
        });
      }
    }
  };
  walk(rootDir);
  return result;
}

function copyDirRecursive(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(s, d);
    } else if (entry.isFile()) {
      fs.copyFileSync(s, d);
    }
  }
}

const realSnapshotBefore = snapshotFiles(REAL_ARCHIVE_DIR);

test('parses real learner-memory.md and 3 changes/*.md accurately (read-only)', () => {
  const archive = loadLearnArchive(REAL_ARCHIVE_DIR);

  assert.equal(archive.archiveFound, true);
  assert.equal(archive.skills.length, 6, 'expected 6 foundation skills');
  assert.equal(archive.projects.length, 1, 'expected 1 project archive');
  assert.equal(archive.projects[0].name, 'agy-dart');
  assert.equal(archive.projects[0].completedStages, 3);
  assert.equal(archive.projects[0].totalStages, 5);
  assert.equal(archive.projects[0].currentStage, 4);
  assert.equal(archive.projects[0].roadmap.length, 5);
  assert.equal(archive.reviewPool.length, 3, 'expected 3 review pool items');
  assert.ok(archive.whitelist.length >= 11, `expected >= 11 whitelist terms, got ${archive.whitelist.length}`);
  assert.ok(archive.learner.blockedZone.length > 0, 'blockedZone should be extracted');

  assert.equal(archive.changeBatches.length, 3, 'expected 3 change batch files');
  const byFile = new Map(archive.changeBatches.map((b) => [b.fileName, b]));
  assert.equal(byFile.get('2026-11-28-plugins-changelog.md')?.totalCount, 13);
  assert.equal(byFile.get('2026-11-27-plugins-changelog.md')?.totalCount, 12);
  assert.equal(byFile.get('history-all-plugins-backlog.md')?.totalCount, 23);
  assert.equal(archive.totalCardsCount, 48, 'expected 13 + 12 + 23 = 48 total cards');

  const n4 = byFile.get('2026-11-28-plugins-changelog.md').cards.find((c) => c.id === 'N4');
  assert.ok(n4, 'expected card N4');
  assert.equal(n4.plugin, 'agy-dart');
  assert.ok(n4.anchors.files.length >= 2, 'N4 should have clickable file anchors');
  assert.ok(n4.anchors.commits.length >= 2, 'N4 should have commit hashes');

  const summary = summarizeArchive(archive);
  assert.equal(summary.totalCardsCount, 48);
  assert.equal(summary.skillsCount, 6);
  assert.equal(summary.projectsCount, 1);
  assert.equal(summary.reviewPoolCount, 3);
  assert.equal(summary.currentProject.name, 'agy-dart');
});

test('atomic write-back on temp archive copy (markCardComplete, updateSkillLevel, addReviewItem, unlockTerms)', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-learn-archive-test-'));
  const tmpArchive = path.join(tmpRoot, 'archive');
  const tmpBackup = path.join(tmpRoot, '_backup');

  try {
    copyDirRecursive(REAL_ARCHIVE_DIR, tmpArchive);

    // 1. markCardComplete on N4 with note and newTerms
    const res1 = markCardComplete({
      archiveDir: tmpArchive,
      backupDir: tmpBackup,
      batchFile: '2026-11-28-plugins-changelog.md',
      cardId: 'N4',
      note: '已掌握 #1890 四倍扣费机制与默认 1x Agent 避坑原则。',
      newTerms: [{ term: 'Stream-JSON', anchor: '按行实时传消息的管道格式' }],
    });
    assert.equal(res1.ok, true);
    assert.equal(res1.batchProgress.done, 1);
    assert.equal(res1.batchProgress.total, 13);
    assert.equal(res1.batchProgress.text, '1 / 13');

    const batchMd = fs.readFileSync(path.join(tmpArchive, 'changes', '2026-11-28-plugins-changelog.md'), 'utf8');
    assert.match(batchMd, /### 卡片 N4 · `✅ 已学`/);
    assert.match(batchMd, /\*\*总进度\*\*：`1 \/ 13`/);
    assert.match(batchMd, /`agy-dart` 1\/6/);
    assert.match(batchMd, /- \*\*学习笔记\*\*：已掌握 #1890/);

    const memMd1 = fs.readFileSync(path.join(tmpArchive, 'learner-memory.md'), 'utf8');
    assert.match(memMd1, /2026-11-28-plugins-changelog\.md.*`1 \/ 13` 卡片/);
    assert.match(memMd1, /`Stream-JSON`（按行实时传消息的管道格式）/);

    const reloaded1 = loadLearnArchive(tmpArchive);
    assert.equal(reloaded1.unlockedCardsCount, 1);
    assert.equal(reloaded1.totalCardsCount, 48);
    assert.ok(reloaded1.whitelist.some((w) => w.term === 'Stream-JSON'));

    // Backups created for both files
    const backups = fs.readdirSync(tmpBackup);
    assert.ok(backups.some((f) => f.endsWith('-2026-11-28-plugins-changelog.md')), 'batch backup missing');
    assert.ok(backups.some((f) => f.endsWith('-learner-memory.md')), 'memory backup missing');

    // 2. updateSkillLevel on existing skill + addToReview
    const res2 = updateSkillLevel({
      archiveDir: tmpArchive,
      backupDir: tmpBackup,
      skillName: 'SQLite 轻量数据库',
      level: 4,
      note: '网页实测能独立定位写盘与索引',
      addToReview: { title: 'SSE 与 POST 轮询游标对齐', cue: '游标严格单调递增防止重复与漏帧' },
    });
    assert.equal(res2.ok, true);
    const sqliteSkill = res2.skills.find((s) => s.name === 'SQLite 轻量数据库');
    assert.equal(sqliteSkill?.level, 4);
    assert.equal(sqliteSkill?.bar, '[████░]');
    assert.equal(res2.reviewPool.length, 4);
    assert.ok(res2.reviewPool.some((r) => r.title === 'SSE 与 POST 轮询游标对齐'));

    // 3. updateSkillLevel adding a brand new skill
    const res3 = updateSkillLevel({
      archiveDir: tmpArchive,
      backupDir: tmpBackup,
      skillName: 'SSE 实时事件流',
      level: 3,
      anchor: '服务器主动往网页推字的单向水龙头',
      note: '新增测试技能',
    });
    assert.equal(res3.skills.length, 7);
    assert.equal(res3.skills.find((s) => s.name === 'SSE 实时事件流')?.level, 3);

    // 4. addReviewItem deduplication
    const res4a = addReviewItem({
      archiveDir: tmpArchive,
      backupDir: tmpBackup,
      title: '原子写回与备份顺序',
      cue: '先备份，再写 .tmp，最后 rename',
    });
    assert.equal(res4a.reviewPool.length, 5);
    const res4b = addReviewItem({
      archiveDir: tmpArchive,
      backupDir: tmpBackup,
      title: '原子写回与备份顺序',
      cue: '重复添加应被忽略',
    });
    assert.equal(res4b.reviewPool.length, 5, 'duplicate review item should not be appended twice');

    // 5. unlockTerms + deduplication
    const res5 = unlockTerms({
      archiveDir: tmpArchive,
      backupDir: tmpBackup,
      terms: [
        { term: 'Stream-JSON', anchor: '重复词应跳过' },
        { term: 'CSRF Token', anchor: '防冒充请求的暗语口令' },
      ],
    });
    assert.ok(res5.whitelist.some((w) => w.term === 'CSRF Token'));
    assert.equal(
      res5.whitelist.filter((w) => w.term.toLowerCase() === 'stream-json').length,
      1,
      'duplicate whitelist term should not be added twice'
    );

    // 6. Path traversal & invalid cardId rejection
    assert.throws(
      () => markCardComplete({ archiveDir: tmpArchive, backupDir: tmpBackup, batchFile: '../learner-memory.md', cardId: 'N1' }),
      /Invalid batchFile/
    );
    assert.throws(
      () => markCardComplete({ archiveDir: tmpArchive, backupDir: tmpBackup, batchFile: '2026-11-28-plugins-changelog.md', cardId: 'NO_SUCH_CARD' }),
      /not found/i
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('real user archive files remain 100% untouched (mtime & sha256 identical)', () => {
  const realSnapshotAfter = snapshotFiles(REAL_ARCHIVE_DIR);
  assert.equal(realSnapshotAfter.size, realSnapshotBefore.size, 'real archive file count changed!');
  for (const [filePath, before] of realSnapshotBefore.entries()) {
    const after = realSnapshotAfter.get(filePath);
    assert.ok(after, `real archive file missing: ${filePath}`);
    assert.equal(after.sha256, before.sha256, `real archive content modified: ${filePath}`);
    assert.equal(after.mtimeMs, before.mtimeMs, `real archive mtime modified: ${filePath}`);
  }
});
