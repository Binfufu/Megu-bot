/** P0 compatibility: deterministic formatting/planning only, never the known lifecycle bugs.
 * Reuses the existing selftest-turn-policy production-closure VM harness, not a second formatter.
 * PRNG: reuses scripts/selftest-play.js seededRandom (0408103 baseline), Numerical Recipes
 * LCG a=1664525,c=1013904223, modulo 2^32; Math.imul makes integer arithmetic explicit.
 * Reference: https://www.nr.com/ (Numerical Recipes, asOf 2026-10-30); test-only seed.
 * node scripts/chat-style-legacy-golden.mjs --verify
 * Capture is exclusive and must target a NEW reviewed fixture, never overwrite a baseline.
 *
 * T06：旧 40 池退役（G2）。原 `seeded-emoji-sequence` 案例记录的是旧随机插泡；默认策略
 * 已改为保守 `none`，该案例的新输出固定为 4 次普通分条 `["收到","待会儿见"]`（不再带
 * 任何旧池 Emoji）。**旧 golden 原件 `scripts/fixtures/chat-style-legacy-v1.json` 一个
 * 字节不改**；这项差异登记在 `REGISTERED_LEGACY_DIFFS`，由本文件 `--verify` 与
 * `selftest-chat-style-baseline.mjs` 共同逐字钉死；其余 20 个案例仍须逐字一致。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { buildMoodNote, splitSpokenLines } from '../src/mood.js';
import { groupLinesForDelivery } from '../src/turn-policy.js';
import { DEMO_STYLE_NUDGES, SPOKEN_STANDING_NOTES, breakBeforeKaomoji, pickNudges, rememberNudges } from '../src/style.js';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT = path.join(ROOT, 'scripts/fixtures/chat-style-legacy-v1.json');
const SEED = 20261030;
function seeded(fn) {
  let state = SEED >>> 0;
  const saved = Math.random;
  Math.random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
  try { return fn(); } finally { Math.random = saved; }
}
function planner({ enabled = true, emojiChance = 0, maxChars = 20, wire = 'production' } = {}) {
  const source = fs.readFileSync(path.join(ROOT, 'src/index.js'), 'utf8');
  const start = source.indexOf('  function planSpokenLines(');
  const end = source.indexOf('\n  /**', start);
  assert.ok(start >= 0 && end > start, 'production planner boundary missing');
  const body = wire === 'mutation' ? 'function planSpokenLines(text) { return [text]; }' : source.slice(start, end);
  return vm.runInNewContext(body + '\nplanSpokenLines', {
    config: { policy: { spoken: { enabled, maxChars, emojiChance }, maxChars: 40 } },
    splitSpokenLines, groupLinesForDelivery, MAX_PASSIVE_SEQ: 5,
    Math,
    log: { info() {}, warn() {}, debug() {} },
  });
}

/**
 * 已登记的有意差异（`snapshot()` 实际输出相对旧 golden 原件的差异必须**恰好**等于此表）。
 * 旧 golden 原件 `scripts/fixtures/chat-style-legacy-v1.json` 一个字节不改：
 *   · 标点收窄（2026-10-31 主人拍板）与去机械化 mood-note（2026-10-30 主人拍板）为既有登记项；
 *   · `seeded-emoji-sequence` 为 T06 旧 40 池退役（G2）新增登记项：默认策略改为保守 none，
 *     不再随机插泡；分条/标点不变，旧池 Emoji 不得回归。
 */
const PUNCT_WHY = '标点收窄（2026-10-31 主人拍板）：只去每条末尾单个普通中文句号，其它标点原样保留';
export const REGISTERED_LEGACY_DIFFS = Object.freeze([
  { id: 'sentences', why: PUNCT_WHY, output: ['好呀', '明天再见！'] },
  { id: 'question', why: PUNCT_WHY, output: ['这次到了吗？', '我还在等'] },
  { id: 'pauses', why: PUNCT_WHY, output: ['蓝色，或者绿色：你来挑'] },
  { id: 'url', why: PUNCT_WHY, output: ['看 https://example.invalid/a?x=1&y=2。然后回来'] },
  { id: 'numbers', why: PUNCT_WHY, output: ['12:30 见，', '带上 1,000 个样品'] },
  { id: 'line-budget', why: PUNCT_WHY, output: ['甲', '乙', '丙', '丁', '戊。己。庚'] },
  { id: 'long-soft', why: PUNCT_WHY, output: ['先去看一眼窗外的天气，', '再带上桌面上的雨伞，', '然后就可以放心出门了'] },
  { id: 'decision-length', why: PUNCT_WHY, output: ['先去看看门口，', '再回到座位，然后把笔记写完'] },
  {
    id: 'seeded-emoji-sequence',
    why: '旧 40 池退役（G2/T06）：默认策略改为保守 none，不再随机插泡；分条/标点行为不变，旧 golden 原件不改',
    output: Array.from({ length: 4 }, () => ['收到', '待会儿见']),
  },
  {
    id: 'standing-notes',
    why: `${PUNCT_WHY}；2026-11-03 主人要求生成侧明确疑问、反问与诧异复述自然带问号`,
    output: [
      '像发聊天消息一样说话：一次说一个意思，句子短，别写成一段书面话。',
      '日常句末不加普通句号；句中标点照常保留，逗号用于停顿；无语时可用句号，颜文字、链接和数字照常。',
      '疑问、反问和诧异复述自然带问号，不因短句或分条省略语气标点；感叹号按语气自然使用，不给普通陈述句硬加问叹号。',
      '说完就停，不要总结，也不要客套收尾。',
    ],
  },
  { id: 'mood-note', why: '去机械化：不再强制「语气词用「X」」（2026-10-30 主人拍板）' },
]);
export function snapshot({ mutate = false } = {}) {
  return seeded(() => {
    const run = planner({ wire: mutate ? 'mutation' : 'production' });
    const cases = [
      ['sentences', '好呀。明天再见！'],
      ['question', '这次到了吗？我还在等。'],
      ['pauses', '蓝色，或者绿色：你来挑。'],
      ['paragraphs', '第一段说完了。\n\n第二段另说。'],
      ['url', '看 https://example.invalid/a?x=1&y=2。然后回来。'],
      ['code', '```js\nconst x = { a: 1, b: 2 };\nconsole.log(x);\n```'],
      ['face', '可以呀 (￣ω￣;)。这下放心了。'],
      ['numbers', '12:30 见，带上 1,000 个样品。'],
      ['long-unbroken', '一'.repeat(75)],
      ['line-budget', '甲。乙。丙。丁。戊。己。庚。'],
      ['empty', '   \n'],
      ['whitespace', '  第一项\t第二项  \n  第三项  '],
      ['long-soft', '先去看一眼窗外的天气，再带上桌面上的雨伞，然后就可以放心出门了。'],
    ].map(([id, input]) => ({ id, input, output: Array.from(run(input, null)) }));
    cases.push({ id: 'decision-length', output: Array.from(run('先去看看门口，再回到座位，然后把笔记写完。', { maxChars: 8 })) });
    const faithful = '解释：\n```json\n{ "a": 1, "b": 2 }\n```\n最后一行。';
    cases.push({ id: 'preserve-format', input: faithful, output: Array.from(run(faithful, null, { preserveFormatting: true })) });
    cases.push({ id: 'disabled', output: Array.from(planner({ enabled: false })(' 原样。\n\n 原样！', null)) });
    const emojiRun = planner({ emojiChance: 1 });
    // T06：emojiChance=1 也不再插泡（默认 none = 只分条）；输出固定为 4 次普通分条。
    cases.push({ id: 'seeded-emoji-sequence', output: Array.from({ length: 4 }, () => Array.from(emojiRun('收到。待会儿见。', null))) });
    // 旧池退役前该案例每次消费 3 次 random（掷骰 / 选池 / 随机插位），4 次共 12 次。为让同一
    // seeded 随机流上**后续非 emoji 案例**（seeded-neutral-nudges 等）逐字不变，这里只推进
    // 随机流相同次数，不调用任何旧池函数；golden 差异集合因此恰好只有 seeded-emoji-sequence。
    for (let i = 0; i < 12; i += 1) Math.random();
    let recent = [];
    const draws = Array.from({ length: 6 }, () => {
      const picked = pickNudges(2, recent, DEMO_STYLE_NUDGES);
      recent = rememberNudges(recent, picked);
      return picked;
    });
    cases.push({ id: 'seeded-neutral-nudges', output: draws });
    cases.push({ id: 'standing-notes', output: [...SPOKEN_STANDING_NOTES] });
    cases.push({ id: 'mood-note', output: buildMoodNote({ mood: 'plain', label: '合成平静', maxSentences: 2, maxChars: 38, interjection: '唔', kaomoji: '(・_・)' }) });
    cases.push({ id: 'kaomoji-width', output: breakBeforeKaomoji('这是一句用于检查气泡宽度的原创合成文字 (￣▽￣)', { maxWidth: 32 }) });
    return { schemaVersion: 1, scope: 'legacy-format-and-planning-only; no lifecycle/classification golden', seed: SEED, cases };
  });
}
export function checkRegisteredDiffs(actual, expected) {
  assert.equal(actual.scope, expected.scope);
  assert.deepEqual(actual.cases.map((one) => one.id), expected.cases.map((one) => one.id), '案例清单不许变');
  assert.equal(actual.schemaVersion, expected.schemaVersion);
  assert.equal(actual.seed, expected.seed);
  const diffs = expected.cases
    .map((one, index) => JSON.stringify(one) === JSON.stringify(actual.cases[index]) ? null : one.id)
    .filter(Boolean);
  assert.deepEqual(diffs, REGISTERED_LEGACY_DIFFS.map((one) => one.id), `未登记的 golden 差异:${diffs.join(',')}`);
  for (const item of REGISTERED_LEGACY_DIFFS) {
    if (!('output' in item)) continue; // mood-note 在下方单独校验
    assert.deepEqual(actual.cases.find((one) => one.id === item.id).output, item.output,
      `${item.id}: 新输出必须逐字等于登记值`);
  }
  const before = expected.cases.find(one => one.id === 'mood-note').output;
  const after = actual.cases.find(one => one.id === 'mood-note').output;
  assert.equal(typeof before, 'string');
  assert.match(before, /语气词用「/);
  assert.equal(after, before.replace(/；语气词用「[^」]*」/, ''));
  assert.doesNotMatch(after, /语气词用/);
}

export function checkPlannerMutation(changed, expected) {
  assert.throws(() => checkRegisteredDiffs(changed, expected), { code: 'ERR_ASSERTION' });
}

export function verifyGolden(file = DEFAULT) {
  const expected = JSON.parse(fs.readFileSync(file, 'utf8'));
  const actual = snapshot();
  checkRegisteredDiffs(actual, expected);
  checkPlannerMutation(snapshot({ mutate: true }), expected);
  return { passed: actual.cases.length + 1, failed: 0, cases: actual.cases.length, negativeControls: 1 };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const argv = process.argv.slice(2);
    if (argv.length === 2 && argv[0] === '--capture') {
      const out = path.resolve(argv[1]);
      assert.ok(out.startsWith(path.join(ROOT, 'scripts', 'fixtures') + path.sep), 'capture only into fixture directory');
      fs.mkdirSync(path.dirname(out), { recursive: true });
      fs.writeFileSync(out, JSON.stringify(snapshot(), null, 2) + '\n', { flag: 'wx' });
      console.log(JSON.stringify({ captured: true, cases: snapshot().cases.length }));
    } else {
      assert.ok(argv.length === 0 || (argv.length === 1 && argv[0] === '--verify'), 'invalid arguments');
      console.log(JSON.stringify(verifyGolden()));
    }
  } catch { console.error('LEGACY_GOLDEN_FAILED'); process.exitCode = 1; }
}
