import test from 'node:test';
import assert from 'node:assert/strict';

import {
  getAnswerSpec,
  getTopicSpec,
  buildTurnPrompt,
  buildTopicPrepPrompt,
} from '../src/prompt-builder.mjs';

const SAMPLE_ARCHIVE = {
  archiveFound: true,
  learner: {
    summary: '代码基础：零基础起步；AI 直觉：强',
    blockedZone: '底层 syscall、V8 GC 细节',
  },
  whitelist: [
    { term: 'Rules', anchor: '写死便签' },
    { term: 'MCP', anchor: '外接工具箱' },
    { term: 'Hooks', anchor: '到点自动跑的门卫' },
  ],
  skills: [
    { name: 'JSON 配置文件', level: 2 },
    { name: 'SQLite 轻量数据库', level: 3 },
  ],
};

const SAMPLE_TOPIC = {
  slug: 'sse-cursor-demo',
  title: 'SSE 与轮询游标对齐',
  scope: '理解单实例守护进程如何用游标衔接 SSE 与 POST 轮询',
  projectPath: 'e:/work/agy-learn',
  brief: '守护进程统一持有 TurnJob 缓冲队列，事件按 0..N-1 递增编号。',
  misconceptions: ['以为断线只能重跑 → 实际可凭游标切到轮询补齐'],
};

const STEADY_QAS = [
  {
    id: 'qa-1',
    q: '什么是 SSE？',
    blocks: [
      { t: 'text', md: '服务端单向持续推事件的长连接。' },
      { t: 'view', kind: 'draw', title: 'SSE 推流图', alt: '左侧守护进程向右推事件到浏览器' },
    ],
  },
  { id: 'qa-2', q: '什么是游标？', blocks: [{ t: 'text', md: '严格递增的事件序号。' }] },
  { id: 'qa-3', q: '断线怎么办？', blocks: [{ t: 'text', md: '带着最后收到的 seq+1 切 POST 轮询。' }] },
];

test('answer-spec.md preserves all renderer contracts, SVG security bans, font constraint, and terminology anchor rule', () => {
  const spec = getAnswerSpec();

  // NDJSON output contract & 7 block schemas
  assert.match(spec, /NDJSON/);
  assert.match(spec, /禁止 Markdown 代码块标记/);
  for (const schemaToken of [
    '"t":"text"',
    '"kind":"draw"',
    '"kind":"steps"',
    '"kind":"retell_diff"',
    '"kind":"compare"',
    '"kind":"instance"',
    '"t":"quiz"',
    '"userSvg"',
    '"fixedSvg"',
    '"allCorrect"',
    '"filePath"',
    '"marks"',
    '"choices"',
    '"hints"',
    '"concept"',
    'R0',
    'R5',
  ]) {
    assert.ok(spec.includes(schemaToken), `answer-spec.md missing schema token: ${schemaToken}`);
  }

  // SVG step/say/detail/marker protocol & all 13 semantic CSS variables
  for (const svgAnchor of [
    'viewBox',
    'data-step="N"',
    'data-step="N-N"',
    'data-say="N"',
    'data-detail="1"',
    '<defs><marker',
    'stroke-dasharray="6 4"',
    'font-variant-numeric: lining-nums tabular-nums',
    '--ink',
    '--ink-2',
    '--ink-3',
    '--rule',
    '--sheet',
    '--paper',
    '--code-bg',
    '--accent',
    '--accent-soft',
    '--marker',
    '--ok',
    '--r-causes',
    '--r-contrast',
  ]) {
    assert.ok(spec.includes(svgAnchor), `answer-spec.md missing SVG/CSS anchor: ${svgAnchor}`);
  }

  // Hard constraints: unique open-source font, SVG forbidden tags/attrs, 6KB cap, read-only & self-source/secret bans
  assert.ok(spec.includes("'Source Han Sans CN', sans-serif"), 'missing unique open-source font rule');
  for (const bannedTag of ['<script>', '<style>', '<image>', '<foreignObject>', '<a>', 'on*']) {
    assert.ok(spec.includes(bannedTag), `answer-spec.md missing forbidden SVG item: ${bannedTag}`);
  }
  assert.match(spec, /6KB/);
  assert.match(spec, /严禁读取\s*`agy-learn`\s*自身/);
  assert.match(spec, /严禁输出真实密钥/);
  assert.match(spec, /只读/);

  // Terminology anchor guidance: plain-language intuition -> industry-standard term + short plain-language anchor
  assert.match(spec, /大白话.*行业标准真术语/);
  assert.match(spec, /精准词表/);

  // De-duplicated slogan inflation
  assert.ok(!spec.includes('最高优先级'), 'answer-spec.md should not keep redundant 最高优先级 slogans');
});

test('topic-spec.md preserves JSON contract, read-only/secret rules, and terminology anchor guidance', () => {
  const spec = getTopicSpec();
  for (const field of ['title', 'scope', 'sources', 'brief', 'misconceptions', 'starters']) {
    assert.ok(spec.includes(`**${field}**`), `topic-spec.md missing field doc: ${field}`);
  }
  assert.match(spec, /只读/);
  assert.match(spec, /严禁泄露/);
  assert.match(spec, /大白话.*行业标准真术语/);

  const prepPrompt = buildTopicPrepPrompt({
    q: '每次我想让网页自动更新又不想刷新，这个叫啥？',
    mode: 'free',
    projectPath: 'e:/work/agy-learn',
    archive: SAMPLE_ARCHIVE,
  });
  assert.ok(prepPrompt.includes(spec.trim()));
  assert.ok(prepPrompt.includes('e:/work/agy-learn'));
  assert.ok(prepPrompt.includes('每次我想让网页自动更新又不想刷新'));
});

test('buildTurnPrompt covers cold vs warm and allowReadTools false vs true with intact hard constraints and slim warm turns', () => {
  const coldNoTools = buildTurnPrompt({
    topic: SAMPLE_TOPIC,
    qas: [],
    archive: SAMPLE_ARCHIVE,
    q: '什么是游标？',
    mode: 'learn',
    isWarmProcess: false,
    allowReadTools: false,
  });

  const coldWithTools = buildTurnPrompt({
    topic: SAMPLE_TOPIC,
    qas: [],
    archive: SAMPLE_ARCHIVE,
    q: '帮我核对 daemon.mjs 怎么管游标',
    mode: 'learn',
    isWarmProcess: false,
    allowReadTools: true,
  });

  const warmNoTools = buildTurnPrompt({
    topic: SAMPLE_TOPIC,
    qas: STEADY_QAS,
    archive: SAMPLE_ARCHIVE,
    q: '如果断网 3 秒怎么办？',
    mode: 'learn',
    isWarmProcess: true,
    allowReadTools: false,
  });

  const warmWithTools = buildTurnPrompt({
    topic: SAMPLE_TOPIC,
    qas: STEADY_QAS,
    archive: SAMPLE_ARCHIVE,
    q: '这段代码里 cursor 从几开始？',
    mode: 'learn',
    isWarmProcess: true,
    allowReadTools: true,
  });

  // 1. Cold turns carry full answer-spec.md + learner context + topic context + concise tool boundary
  for (const coldPrompt of [coldNoTools, coldWithTools]) {
    assert.ok(coldPrompt.includes(getAnswerSpec().trim()), 'cold turn must embed full answer-spec.md');
    assert.ok(coldPrompt.includes('【学习者画像与术语白名单】'));
    assert.ok(coldPrompt.includes('【当前学习话题上下文】'));
    assert.ok(coldPrompt.includes('【本轮工具边界】'));
    assert.ok(coldPrompt.includes('NDJSON'));
    assert.ok(coldPrompt.includes("'Source Han Sans CN', sans-serif"));
    assert.ok(coldPrompt.includes('6KB'));
    assert.match(coldPrompt, /agy-learn/);
    assert.ok(!coldPrompt.includes('极速直答硬规则（最高优先级）'), 'cold turn must not repeat bloated priority wall');
  }
  assert.match(coldNoTools, /无需调用任何工具/);
  assert.match(coldWithTools, /1~2 个锚点文件/);
  assert.match(coldWithTools, /≤80 行/);
  assert.match(coldWithTools, /严禁读取 agy-learn 自身源码/);

  // 2. Warm turns omit full answer-spec.md & long security/tool-list wall, keeping 1 compact constraint line
  for (const warmPrompt of [warmNoTools, warmWithTools]) {
    assert.ok(!warmPrompt.includes('## 严格输出格式（NDJSON）'), 'warm turn must not resend answer-spec.md');
    assert.ok(!warmPrompt.includes('【学习者画像与术语白名单】'), 'warm turn must not resend learner archive');
    assert.ok(!warmPrompt.includes('【本轮工具边界】'), 'warm turn should merge tool & output rules into 1 line');
    assert.ok(!warmPrompt.includes('最高优先级'), 'warm turn must not contain redundant priority slogans');
    assert.ok(!warmPrompt.includes('read_file/list_dir'), 'warm turn must not repeat verbose tool-name ban list');
    assert.ok(warmPrompt.includes('NDJSON'));
    assert.ok(warmPrompt.includes("'Source Han Sans CN', sans-serif"));
    assert.ok(warmPrompt.includes('6KB'));

    const constraintLines = warmPrompt.split('\n').filter((line) => line.startsWith('【本轮约束】'));
    assert.equal(constraintLines.length, 1, 'warm turn must contain exactly one compact 【本轮约束】 line');
    assert.ok(constraintLines[0].length <= 130, `warm constraint line too long (${constraintLines[0].length} chars)`);
  }

  assert.match(warmNoTools, /工具：本轮禁用，直接单步直答/);
  assert.match(warmWithTools, /工具：仅分段只读 1~2 个业务锚点文件（每段 ≤80 行，严禁读 agy-learn 源码）/);

  // 3. Warm prompts are dramatically slimmer than cold prompts
  assert.ok(
    warmNoTools.length < coldNoTools.length * 0.15,
    `expected warmNoTools (${warmNoTools.length}) < 15% of coldNoTools (${coldNoTools.length})`
  );
  assert.ok(
    warmWithTools.length < coldWithTools.length * 0.15,
    `expected warmWithTools (${warmWithTools.length}) < 15% of coldWithTools (${coldWithTools.length})`
  );
  assert.ok(warmNoTools.length < 360, `expected steady warmNoTools < 360 chars, got ${warmNoTools.length}`);
  assert.ok(warmWithTools.length < 400, `expected steady warmWithTools < 400 chars, got ${warmWithTools.length}`);
});

test('buildTurnPrompt preserves special mode directives (side_note, retell, quiz_eval, card, review)', () => {
  const sideNote = buildTurnPrompt({
    mode: 'side_note',
    anchor: { text: '游标严格单调递增' },
    q: '为什么必须单调递增？',
    isWarmProcess: true,
  });
  assert.match(sideNote, /侧栏备注卡片/);
  assert.match(sideNote, /游标严格单调递增/);

  const retell = buildTurnPrompt({
    mode: 'retell',
    qas: STEADY_QAS,
    retell: { qa: 'qa-1' },
    q: '我觉得 SSE 就是浏览器不停发请求',
    isWarmProcess: true,
  });
  assert.match(retell, /kind="retell_diff"/);
  assert.match(retell, /作为对照基准的原回答/);
  assert.match(retell, /什么是 SSE/);

  const quizEval = buildTurnPrompt({
    mode: 'quiz_eval',
    confidence: '很笃定',
    hintLevel: 2,
    topic: { slug: 'card-n4', title: 'N4', cardRef: { id: 'N4', title: '避坑 #1890' } },
    q: '我选 A',
    isWarmProcess: true,
  });
  assert.match(quizEval, /很笃定/);
  assert.match(quizEval, /R2/);
  assert.match(quizEval, /N4/);

  const review = buildTurnPrompt({
    mode: 'review',
    q: '开始抽查',
    isWarmProcess: true,
  });
  assert.match(review, /间隔复习三阶抽查/);
});
