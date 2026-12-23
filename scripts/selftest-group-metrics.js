/**
 * **群聊锚点观测层闸门**(1.215.1,2026-12-10)。
 *
 * 五层判据:
 *  ① 分桶边界(`bucketCount` / `bucketAgeMs` / `bucketSeqGap` / `bucketGroups`);
 *  ② 点构造(完整输入 → 预期 key 集合逐项相等;非法枚举 / 未知 key / 非数字 value 必须抛错);
 *  ③ **隐私闸门**(点里不许出现 http / openid / data: / `m-` / `@` / 中文字符,value 必须是 number);
 *  ④ 报表(临时 state.db 灌合成点 → `metric-report --json` 的 `anchor` 段与灌入一致;空锚点时百分比为 `—`);
 *  ⑤ 回归(`createGroupAnchor` 新增的三个只读诊断字段)。
 *
 * 只用合成数据,不读真实聊天/日志/图片。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  ANCHOR_METRIC_KEYS, AGE_BUCKETS, COUNT_BUCKETS, GROUP_BUCKETS, QUOTE_STATES, SEQ_GAP_BUCKETS,
  assertAnchorMetricPoints, bucketAgeMs, bucketCount, bucketGroups, bucketSeqGap, buildAnchorMetricPoints,
} from '../src/group-metrics.js';
import { createGroupAnchor } from '../src/group-anchor.js';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..');
const REPORT = path.join(ROOT, 'scripts', 'metric-report.js');
const SCOPE = 'bot::group::g-unit';

const cases = [];
const test = (name, fn) => cases.push([name, fn]);

/** 合成消息(与 `selftest-group-anchor.js` 同一形状)。 */
function msg(over = {}) {
  return {
    scene: 'group', targetId: 'g-unit', messageId: 'm1', senderId: 'u-a', senderName: '甲',
    content: '', images: [], isMention: false, replyToMessageId: null, mentions: [], ...over,
  };
}
function image(name) {
  return { url: `https://isolated-qq-cdn.invalid/${name}.png`, mimeType: 'image/png', filename: `${name}.png`, size: 64 };
}

// ── ① 分桶边界 ──────────────────────────────────────────────────────────
test('bucketCount:0/1/2/3/4/9', () => {
  assert.equal(bucketCount(0), '0');
  assert.equal(bucketCount(1), '1');
  assert.equal(bucketCount(2), '2');
  assert.equal(bucketCount(3), '3');
  assert.equal(bucketCount(4), '4plus');
  assert.equal(bucketCount(9), '4plus');
  assert.throws(() => bucketCount(Number.NaN));
  assert.throws(() => bucketCount(-1));
});

test('bucketGroups:0/1/2/3', () => {
  assert.equal(bucketGroups(0), '0');
  assert.equal(bucketGroups(1), '1');
  assert.equal(bucketGroups(2), '2');
  assert.equal(bucketGroups(3), '3plus');
  assert.throws(() => bucketGroups(Number.NaN));
});

test('bucketAgeMs:各档边界 + NaN/null → unknown', () => {
  assert.equal(bucketAgeMs(29_999), '≤30s');
  assert.equal(bucketAgeMs(30_000), '≤30s');
  assert.equal(bucketAgeMs(30_001), '≤60s');
  assert.equal(bucketAgeMs(60_000), '≤60s');
  assert.equal(bucketAgeMs(60_001), '≤120s');
  assert.equal(bucketAgeMs(120_000), '≤120s');
  assert.equal(bucketAgeMs(120_001), '≤180s');
  assert.equal(bucketAgeMs(180_000), '≤180s');
  assert.equal(bucketAgeMs(180_001), '≤600s');
  assert.equal(bucketAgeMs(600_000), '≤600s');
  assert.equal(bucketAgeMs(600_001), '>600s');
  assert.equal(bucketAgeMs(Number.NaN), 'unknown');
  assert.equal(bucketAgeMs(null), 'unknown');
  assert.equal(bucketAgeMs(undefined), 'unknown');
});

test('bucketSeqGap:1/2/3/4/99/null', () => {
  assert.equal(bucketSeqGap(1), '1');
  assert.equal(bucketSeqGap(2), '2');
  assert.equal(bucketSeqGap(3), '3');
  assert.equal(bucketSeqGap(4), '4plus');
  assert.equal(bucketSeqGap(99), '4plus');
  assert.equal(bucketSeqGap(null), 'unknown');
  assert.equal(bucketSeqGap(Number.NaN), 'unknown');
});

// ── ② 点构造 ────────────────────────────────────────────────────────────
const FULL_INPUT = {
  entry: 'at',
  evidence: 'same_exchange',
  disposition: 'answer',
  candidateCount: 2,
  attachedCount: 2,
  sourceKinds: ['same', 'same'],
  triggerAttachmentCount: 0,
  triggerSeqMissing: true,
  selectedOldestAgeMs: 45_000,
  selectedOldestSeqGap: 2,
  sameExchangeGroups: 1,
  priorImageDeltaMs: 20_000,
  quote: { present: true, inSnapshot: true, knownOutbound: false, missing: false },
  droppedFetchFailed: 1,
  truncated: 0,
};

test('点构造:完整输入 → 预期 key 集合逐项相等', () => {
  const points = buildAnchorMetricPoints(FULL_INPUT);
  const actual = new Map(points.map((point) => [point.key, point.value]));
  const expected = new Map([
    ['anchor.turn', 1],
    ['anchor.entry.at', 1],
    ['anchor.evidence.same_exchange', 1],
    ['anchor.disposition.answer', 1],
    ['anchor.cand.2', 1],
    ['anchor.attached.2', 1],
    ['anchor.same_groups.1', 1],
    ['anchor.drop.fetch_failed', 1],
    ['anchor.source.same', 2],
    ['anchor.trigger_attach.0', 1],
    ['anchor.trigger_seq_missing', 1],
    ['anchor.selected_oldest.≤60s', 1],
    ['anchor.selected_gap.2', 1],
    ['anchor.prior_image_delta.≤30s', 1],
    ['anchor.quote.present', 1],
    ['anchor.quote.in_snapshot', 1],
  ]);
  assert.deepEqual([...actual.keys()].sort(), [...expected.keys()].sort());
  for (const [key, value] of expected) assert.equal(actual.get(key), value, key);
  // 不该出现的:候选>0 但实带=0、截断。
  assert.ok(!actual.has('anchor.cand_gt0_attached0'));
  assert.ok(!actual.has('anchor.drop.truncated'));
});

test('点构造:cand>0 且 attached=0 → cand_gt0_attached0', () => {
  const points = buildAnchorMetricPoints({ ...FULL_INPUT, attachedCount: 0, sourceKinds: [], droppedFetchFailed: 0 });
  const keys = points.map((point) => point.key);
  assert.ok(keys.includes('anchor.cand_gt0_attached0'));
  assert.ok(keys.includes('anchor.attached.0'));
});

test('点构造:无引用 → 四个引用点一个都不发;无触发 → 序号点不发', () => {
  const points = buildAnchorMetricPoints({
    entry: 'self', evidence: 'standalone', disposition: 'answer',
    candidateCount: 0, attachedCount: 0, sourceKinds: [],
  });
  const keys = points.map((point) => point.key);
  for (const state of QUOTE_STATES) assert.ok(!keys.includes(`anchor.quote.${state}`), state);
  assert.ok(!keys.includes('anchor.trigger_seq_missing'));
  assert.ok(!keys.some((key) => key.startsWith('anchor.selected_oldest.')));
  assert.ok(!keys.some((key) => key.startsWith('anchor.selected_gap.')));
  assert.ok(!keys.some((key) => key.startsWith('anchor.prior_image_delta.')));
  assert.ok(keys.includes('anchor.trigger_attach.0'));
});

test('点构造:非法 entry / evidence / disposition / 计数 一律抛错', () => {
  assert.throws(() => buildAnchorMetricPoints({ ...FULL_INPUT, entry: 'bogus' }));
  assert.throws(() => buildAnchorMetricPoints({ ...FULL_INPUT, evidence: 'bogus' }));
  assert.throws(() => buildAnchorMetricPoints({ ...FULL_INPUT, disposition: 'bogus' }));
  assert.throws(() => buildAnchorMetricPoints({ ...FULL_INPUT, candidateCount: Number.NaN }));
  assert.throws(() => buildAnchorMetricPoints({ ...FULL_INPUT, attachedCount: -1 }));
  assert.throws(() => buildAnchorMetricPoints({ ...FULL_INPUT, sourceKinds: ['bogus'] }));
  assert.throws(() => buildAnchorMetricPoints(null));
});

test('闸门:未知 key / 非数字 value 抛错', () => {
  assert.throws(() => assertAnchorMetricPoints([{ key: 'anchor.bogus', value: 1 }]));
  assert.throws(() => assertAnchorMetricPoints([{ key: 'anchor.turn', value: '1' }]));
  assert.throws(() => assertAnchorMetricPoints([{ key: 'anchor.turn', value: Number.NaN }]));
  assert.deepEqual(assertAnchorMetricPoints([{ key: 'anchor.turn', value: 1 }]), [{ key: 'anchor.turn', value: 1 }]);
});

test('白名单:与规格表逐项对齐(不多不少)', () => {
  const expected = [
    'anchor.turn',
    ...['at', 'named', 'second_person', 'self'].map((entry) => `anchor.entry.${entry}`),
    ...['own_attachment', 'exact_quote', 'same_exchange', 'standalone', 'ambiguous', 'missing', 'skip']
      .map((evidence) => `anchor.evidence.${evidence}`),
    ...['answer', 'clarify', 'unavailable', 'skip'].map((disposition) => `anchor.disposition.${disposition}`),
    ...COUNT_BUCKETS.map((bucket) => `anchor.cand.${bucket}`),
    ...COUNT_BUCKETS.map((bucket) => `anchor.attached.${bucket}`),
    'anchor.cand_gt0_attached0',
    'anchor.drop.truncated',
    'anchor.drop.fetch_failed',
    ...['own', 'quote', 'same'].map((kind) => `anchor.source.${kind}`),
    ...COUNT_BUCKETS.map((bucket) => `anchor.trigger_attach.${bucket}`),
    'anchor.trigger_seq_missing',
    ...AGE_BUCKETS.map((bucket) => `anchor.selected_oldest.${bucket}`),
    ...SEQ_GAP_BUCKETS.map((bucket) => `anchor.selected_gap.${bucket}`),
    ...AGE_BUCKETS.map((bucket) => `anchor.prior_image_delta.${bucket}`),
    ...QUOTE_STATES.map((state) => `anchor.quote.${state}`),
    ...GROUP_BUCKETS.map((bucket) => `anchor.same_groups.${bucket}`),
  ];
  assert.deepEqual([...ANCHOR_METRIC_KEYS].sort(), [...expected].sort());
  assert.equal(new Set(ANCHOR_METRIC_KEYS).size, ANCHOR_METRIC_KEYS.length, '白名单不许有重复 key');
});

// ── ③ 隐私闸门 ──────────────────────────────────────────────────────────
test('隐私闸门:任意输入产出的点里不许有 http/openid/data:/m-/@/中文,value 全是 number', () => {
  const inputs = [
    FULL_INPUT,
    { ...FULL_INPUT, entry: 'self', evidence: 'standalone', disposition: 'skip', candidateCount: 0, attachedCount: 0, sourceKinds: [], quote: null, priorImageDeltaMs: null },
    { ...FULL_INPUT, evidence: 'exact_quote', sourceKinds: ['quote'], quote: { present: true, inSnapshot: false, knownOutbound: true, missing: false } },
    { ...FULL_INPUT, evidence: 'missing', disposition: 'unavailable', candidateCount: 0, attachedCount: 0, sourceKinds: [], droppedFetchFailed: 2, truncated: 3 },
    { ...FULL_INPUT, evidence: 'ambiguous', disposition: 'clarify', candidateCount: 0, attachedCount: 0, sourceKinds: [], sameExchangeGroups: 2 },
  ];
  for (const input of inputs) {
    const points = buildAnchorMetricPoints(input);
    const text = JSON.stringify(points);
    for (const forbidden of ['http', 'openid', 'data:', 'm-', '@']) {
      assert.ok(!text.includes(forbidden), `指标点里不许出现 ${forbidden}: ${text}`);
    }
    assert.ok(!/[\u4e00-\u9fff]/u.test(text), `指标点里不许出现中文字符: ${text}`);
    for (const point of points) assert.equal(typeof point.value, 'number');
  }
});

// ── ④ 报表 ──────────────────────────────────────────────────────────────
/** 造一个只含 `metric_point` / `metric` 的临时库(报表只读它)。 */
function seedDb(dir, points) {
  const file = path.join(dir, 'state.db');
  const db = new DatabaseSync(file);
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS metric_point (
      id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, key TEXT NOT NULL,
      value REAL NOT NULL DEFAULT 1, scope TEXT);
      CREATE TABLE IF NOT EXISTS metric (key TEXT PRIMARY KEY, value INTEGER NOT NULL);`);
    const insert = db.prepare('INSERT INTO metric_point (ts, key, value, scope) VALUES (?, ?, ?, ?)');
    const bump = db.prepare(
      `INSERT INTO metric (key, value) VALUES (?, 1) ON CONFLICT(key) DO UPDATE SET value = value + 1`,
    );
    const now = Date.now();
    for (const point of points) {
      insert.run(point.ts ?? now, point.key, point.value ?? 1, point.scope ?? 'scope');
      bump.run(`count:${point.key}`);
    }
  } finally { db.close(); }
  return file;
}

function runReport(dbFile, args = ['--json']) {
  const result = spawnSync(process.execPath, [REPORT, ...args], {
    env: { ...process.env, QQBOT_STATE_DB: dbFile },
    encoding: 'utf8',
  });
  return result;
}

test('报表:灌入合成点 → --json 的 anchor 段计数与灌入一致', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'group-metrics-'));
  const points = [
    { key: 'anchor.turn', value: 1 }, { key: 'anchor.entry.at', value: 1 },
    { key: 'anchor.evidence.own_attachment', value: 1 }, { key: 'anchor.disposition.answer', value: 1 },
    { key: 'anchor.cand.2', value: 1 }, { key: 'anchor.attached.2', value: 1 },
    { key: 'anchor.trigger_attach.2', value: 1 }, { key: 'anchor.source.own', value: 2 },
    { key: 'anchor.turn', value: 1 }, { key: 'anchor.entry.self', value: 1 },
    { key: 'anchor.evidence.standalone', value: 1 }, { key: 'anchor.disposition.answer', value: 1 },
    { key: 'anchor.cand.0', value: 1 }, { key: 'anchor.attached.0', value: 1 },
    { key: 'anchor.trigger_attach.0', value: 1 },
    { key: 'anchor.turn', value: 1 }, { key: 'anchor.entry.named', value: 1 },
    { key: 'anchor.evidence.same_exchange', value: 1 }, { key: 'anchor.disposition.answer', value: 1 },
    { key: 'anchor.cand.1', value: 1 }, { key: 'anchor.attached.0', value: 1 },
    { key: 'anchor.cand_gt0_attached0', value: 1 }, { key: 'anchor.drop.fetch_failed', value: 1 },
    { key: 'anchor.selected_oldest.>600s', value: 1 }, { key: 'anchor.selected_gap.4plus', value: 1 },
  ];
  const dbFile = seedDb(dir, points);
  const result = runReport(dbFile);
  assert.equal(result.status, 0, result.stderr || result.stdout);
  const json = JSON.parse(result.stdout);
  assert.equal(json.anchor.turn, 3);
  assert.equal(json.anchor.entry.at, 1);
  assert.equal(json.anchor.entry.self, 1);
  assert.equal(json.anchor.entry.named, 1);
  assert.equal(json.anchor.evidence.own_attachment, 1);
  assert.equal(json.anchor.evidence.standalone, 1);
  assert.equal(json.anchor.evidence.same_exchange, 1);
  assert.equal(json.anchor.cand['2'], 1);
  assert.equal(json.anchor.attached['0'], 2);
  assert.equal(json.anchor.candGt0Attached0, 1);
  assert.equal(json.anchor.dropFetchFailed, 1);
  assert.equal(json.anchor.source.own, 2);
  assert.equal(json.anchor.selectedOldest['>600s'], 1);
  assert.equal(json.anchor.selectedGap['4plus'], 1);
  // 既有字段一个字没动。
  assert.equal(json.bot, 'megumin');
  assert.ok(Array.isArray(json.daily));
  assert.ok('latency' in json && 'outcomes' in json && 'messages' in json && 'warmup' in json);
});

test('引用子类按有引用的轮次计算', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'group-metrics-'));
  const db = seedDb(dir, ['turn', 'quote.present', 'quote.in_snapshot'].map(key => ({ key: 'anchor.' + key, value: 1 })));
  const result = runReport(db, []);
  assert.equal(result.status, 0);
  assert.match(result.stdout, /in_snapshot 1（100(?:\.0+)?%）/);
});

test('报表:没有锚点时文本报表的百分比是 —(不是 0)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'group-metrics-'));
  const dbFile = seedDb(dir, [{ key: 'turn.ms', value: 12 }, { key: 'turn.total', value: 1 }, { key: 'turn.reply', value: 1 }]);
  const result = runReport(dbFile, []);
  assert.ok(result.stdout.includes('── 锚点（群聊接对话） ──'), result.stdout.slice(-800));
  assert.ok(result.stdout.includes('分母 anchor.turn = 0'), result.stdout.slice(-800));
  assert.ok(result.stdout.includes('—'), result.stdout.slice(-800));
});

// ── ⑤ 回归:createGroupAnchor 新增的三个只读诊断字段 ─────────────────────
test('诊断字段:own_attachment → gap=0、age≈0', () => {
  const base = 1_700_000_000_000;
  let clock = base;
  const anchor = createGroupAnchor({ now: () => clock });
  const trigger = msg({ messageId: 'm1', content: '这两张哪个好？', images: [image('A1'), image('A2')], isMention: true });
  anchor.note(SCOPE, trigger, 2);
  const out = anchor.select({ scope: SCOPE, trigger, anchorSeq: 2 });
  assert.equal(out.evidence, 'own_attachment');
  assert.equal(out.selectedSeqGap, 0);
  assert.equal(out.selectedAgeMs, 0);
  assert.equal(out.sameExchangeGroups, 0);
});

test('诊断字段:same_exchange → gap 等于中间隔的条数', () => {
  const base = 1_700_000_000_000;
  let clock = base;
  const anchor = createGroupAnchor({ now: () => clock });
  anchor.note(SCOPE, msg({ messageId: 'm0', content: '看这个', images: [image('A')] }), 1);
  anchor.markAnswered(SCOPE, 'm0');
  anchor.note(SCOPE, msg({ messageId: 'm1', content: '闲聊一' }), 2);
  clock = base + 5_000;
  const trigger = msg({ messageId: 'm2', content: '这个呢' });
  anchor.note(SCOPE, trigger, 3);
  const out = anchor.select({ scope: SCOPE, trigger, anchorSeq: 3 });
  assert.equal(out.evidence, 'same_exchange');
  assert.equal(out.selectedSeqGap, 2);
  assert.equal(out.selectedAgeMs, 5_000);
  assert.equal(out.sameExchangeGroups, 1);
});

test('诊断字段:exact_quote → gap 按被引那条算', () => {
  const anchor = createGroupAnchor();
  anchor.note(SCOPE, msg({ messageId: 'm0', content: '看这个', images: [image('A')] }), 1);
  const trigger = msg({ messageId: 'm1', content: '这张图里是什么？', replyToMessageId: 'm0', isMention: true });
  anchor.note(SCOPE, trigger, 4);
  const out = anchor.select({ scope: SCOPE, trigger, anchorSeq: 4 });
  assert.equal(out.evidence, 'exact_quote');
  assert.equal(out.selectedSeqGap, 3);
  assert.equal(out.sameExchangeGroups, 0);
});

test('诊断字段:sameExchangeGroups 多组歧义=2 / 唯一=1 / 未走到=0', () => {
  const anchor = createGroupAnchor();
  anchor.note(SCOPE, msg({ messageId: 'm0', content: '看这个', images: [image('A')] }), 1);
  anchor.markAnswered(SCOPE, 'm0');
  anchor.note(SCOPE, msg({ messageId: 'm1', content: '还有这个', images: [image('B')] }), 2);
  const ambiguous = msg({ messageId: 'm2', content: '你觉得刚才那个呢？' });
  anchor.note(SCOPE, ambiguous, 3);
  const two = anchor.select({ scope: SCOPE, trigger: ambiguous, anchorSeq: 3 });
  assert.equal(two.evidence, 'ambiguous');
  assert.equal(two.sameExchangeGroups, 2);
  assert.equal(two.selectedAgeMs, null);
  assert.equal(two.selectedSeqGap, null);

  const single = createGroupAnchor();
  single.note(SCOPE, msg({ messageId: 'n0', content: '看这个', images: [image('A')] }), 1);
  single.markAnswered(SCOPE, 'n0');
  const one = msg({ messageId: 'n1', content: '这个呢' });
  single.note(SCOPE, one, 2);
  assert.equal(single.select({ scope: SCOPE, trigger: one, anchorSeq: 2 }).sameExchangeGroups, 1);

  const none = createGroupAnchor();
  const plain = msg({ messageId: 'k1', content: '明天几点开会？', isMention: true });
  none.note(SCOPE, plain, 1);
  assert.equal(none.select({ scope: SCOPE, trigger: plain, anchorSeq: 1 }).sameExchangeGroups, 0);
});

export function registerGroupMetricsTests(register) {
  const testFn = typeof register === 'function' ? register : register?.test;
  if (typeof testFn !== 'function') throw new TypeError('registerGroupMetricsTests 需要 test');
  for (const [name, fn] of cases) testFn(name, fn);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SELF)) {
  let passed = 0;
  for (const [name, fn] of cases) {
    try {
      await fn();
      passed += 1;
      console.log(`✅ ${name}`);
    } catch (err) {
      console.error(`❌ ${name}`);
      console.error(err);
      process.exitCode = 1;
    }
  }
  console.log(`${passed}/${cases.length} 通过`);
}
