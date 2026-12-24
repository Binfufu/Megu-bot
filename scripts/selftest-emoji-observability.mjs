/**
 * **Emoji 安全状态行 / 运营口径判据**（T06）。
 *
 * 只验「能不能在只取状态行的前提下统计」，不读真实聊天/日志正文：
 *   ① 状态行只允许固定枚举/安全码/0-1 数字；合成哨兵（中文正文、@、http、data:、glyph、
 *      条目 ID、会话键、事件 ID、异常原文）从任何字段灌入都必须整行丢弃，绝不回显；
 *   ② 日志落行器永远不抛：日志函数抛错、缺 logger、字段 getter 抛错都不打断发送；
 *   ③ index.js 的固定入口映射：10 个 planSpokenLines 调用点都显式 emojiEntry（只来自固定
 *      字面量/固定三元式，不含动态 label/事件 ID/会话键）+ onEmojiOutcome；启动加载行/失败行
 *      字段齐全；终态行只由 planned 元数据（已白名单映射）拼装；
 *   ④ README 里的状态行示例逐行可被 formatter 复算；启动行示例与真实默认库 info() 完全一致。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  AFFECTS,
} from '../src/emoji-library.js';
import { createEmojiLibraryStore } from '../src/emoji-library-store.js';
import {
  DECORATION_ENTRIES,
  DECORATION_REASONS,
  DECORATION_RESULTS,
  DECORATION_SOURCES,
  decorationStatusSource,
  formatDecorationStatus,
  logDecorationStatus,
} from '../src/spoken-emoji.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const indexSource = fs.readFileSync(path.join(ROOT, 'src', 'index.js'), 'utf8');
const code = indexSource.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
const readme = fs.readFileSync(path.join(ROOT, 'content', 'emoji', 'README.md'), 'utf8');

const cases = [];
const test = (name, fn) => cases.push([name, fn]);

/** 合成隐私哨兵：只用于断言"不泄漏"，不是任何真实数据。 */
const SENTINELS = Object.freeze([
  'SENTINEL正文甲：今天真开心',
  '@SENTINEL昵称',
  'https://sentinel.invalid/path?q=1',
  'data:text/plain;base64,U0VOVElORUw=',
  'qqbot-group-99887766',
  'event-SENTINEL-ACTIVE-0001',
  'nick-SENTINEL-用户',
  '1234567890',
  '😂',
  'emoji-1f602',
  'SENTINEL-RAW-ERROR: EACCES /secret/path',
  'SENTINEL 带 空格\n换行',
  'SENTINEL,逗号=等号',
]);

const valid = Object.freeze({
  entry: 'at', result: 'delivered', reason: 'emoji_selected', count: 1, source: 'auto',
});
const VALID_LINE = '[emoji] entry=at result=delivered reason=emoji_selected count=1 source=auto';
const STATUS_SHAPE = /^\[emoji\] entry=[a-z_]+ result=[a-z]+ reason=[a-z_]+ count=[01] source=[a-z_]+$/u;

test('状态行:固定枚举/原因词表；未知字段值整行丢弃（含 T05 五码 + T06 七码）', () => {
  // 枚举是冻结闭表
  for (const list of [DECORATION_ENTRIES, DECORATION_REASONS, DECORATION_RESULTS, DECORATION_SOURCES]) {
    assert.equal(Object.isFrozen(list), true, '状态行枚举必须冻结');
    assert.equal(new Set(list).size, list.length, '枚举不得重复');
    assert.ok(list.every((one) => typeof one === 'string' && /^[a-z_]+$/u.test(one)), '枚举只含安全小写码');
  }
  for (const code of ['written_emoji_admitted', 'written_emoji_rejected', 'written_kaomoji_removed',
    'written_nonfinal_removed', 'written_multi_removed']) {
    assert.ok(DECORATION_REASONS.includes(code), `DECORATION_REASONS 缺 T05 码 ${code}`);
  }
  for (const code of ['policy_none', 'spoken_disabled', 'auto_disabled', 'passive_full',
    'send_failed', 'cancelled', 'save_failed']) {
    assert.ok(DECORATION_REASONS.includes(code), `DECORATION_REASONS 缺 T06 状态码 ${code}`);
  }
  // 闭表成员逐个可成行；形状固定、纯 ASCII、无 @ / http / data: / 中文 / glyph
  for (const entry of DECORATION_ENTRIES) {
    const line = formatDecorationStatus({ ...valid, entry, result: 'skipped', reason: 'tone_none', count: 0, source: 'none' });
    assert.ok(line, `entry=${entry} 应可成行`);
    assert.match(line, STATUS_SHAPE);
    assert.doesNotMatch(line, /[^\x20-\x7E]/u, '状态行只含 ASCII 固定码/数字');
    assert.doesNotMatch(line, /@|https?:|data:/i);
  }
  for (const reason of DECORATION_REASONS) {
    assert.ok(formatDecorationStatus({ ...valid, result: 'skipped', reason, count: 0, source: 'none' }), `reason=${reason}`);
  }
  for (const result of DECORATION_RESULTS) {
    assert.ok(formatDecorationStatus({ ...valid, result }), `result=${result}`);
  }
  for (const source of DECORATION_SOURCES) {
    assert.ok(formatDecorationStatus({ ...valid, source }), `source=${source}`);
  }
  assert.equal(formatDecorationStatus(valid), VALID_LINE);
  // 固定字段顺序与字面量
  assert.equal(formatDecorationStatus({
    entry: 'web', result: 'failed', reason: 'save_failed', count: 0, source: 'written',
  }), '[emoji] entry=web result=failed reason=save_failed count=0 source=written');
});

test('状态行:隐私硬判据——任一字段灌入合成哨兵/动态值都整行丢弃，输出不含哨兵/正文/@/http/data:/glyph', () => {
  const written = [];
  const logger = { info: (line) => written.push(line) };
  for (const field of ['entry', 'result', 'reason', 'source']) {
    for (const sentinel of SENTINELS) {
      const line = formatDecorationStatus({ ...valid, [field]: sentinel });
      assert.equal(line, null, `${field} 灌入哨兵必须整行丢弃`);
      assert.equal(logDecorationStatus({ ...valid, [field]: sentinel }, logger), false, `${field} 不得落行`);
    }
  }
  for (const badCount of ['1', '0', 'SENTINEL', -1, 2, 0.5, 1.5, Number.NaN, Number.POSITIVE_INFINITY, true, null, undefined, [1], { n: 1 }]) {
    assert.equal(formatDecorationStatus({ ...valid, count: badCount }), null, `count=${String(badCount)} 必须拒`);
  }
  for (const bad of [null, undefined, 'SENTINEL', 1, [], () => {}, { toString: () => 'SENTINEL' }]) {
    assert.equal(formatDecorationStatus(bad), null);
  }
  // 额外动态字段不能混入行里（格式只认五个白名单字段）
  const extra = formatDecorationStatus({ ...valid, label: 'SENTINEL动态label', eventId: 'SENTINEL-event', sessionKey: 'SENTINEL-key', glyph: '😂', body: 'SENTINEL正文' });
  assert.equal(extra, VALID_LINE, '白名单外字段不参与拼装');
  assert.equal(written.length, 0, '整轮哨兵注入后一条都没写出');
  assert.doesNotMatch(VALID_LINE, /SENTINEL|@|https?:|data:|[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/u);
  // 输出白名单字符集：除固定前缀与字段名外，只可能是枚举值/0|1
  assert.match(VALID_LINE, STATUS_SHAPE);
});

test('状态行:落行器永远不抛（日志抛错/缺 logger/字段 getter 抛错），发送与记账不受影响', () => {
  // 日志函数抛错：吞掉，返回 false，错误原文（含哨兵）不回流
  let captured = '';
  const throwing = { info: (line) => { captured = String(line); throw new Error('SENTINEL-RAW-ERROR'); } };
  assert.equal(logDecorationStatus(valid, throwing), false, '日志函抛错不得外抛');
  assert.equal(captured, VALID_LINE, '传给日志的只有安全行本身');
  assert.doesNotMatch(captured, /SENTINEL/);
  // 缺 logger / info 非函数 / logger 是 null
  assert.equal(logDecorationStatus(valid, null), false);
  assert.equal(logDecorationStatus(valid, undefined), false);
  assert.equal(logDecorationStatus(valid, {}), false);
  assert.equal(logDecorationStatus(valid, { info: 'SENTINEL' }), false);
  // 字段 getter 抛错：同样不抛、不落行
  const hostile = { get entry() { throw new Error('SENTINEL-RAW-ERROR'); } };
  assert.equal(logDecorationStatus(hostile, { info() { throw new Error('should not be called'); } }), false);
  // 正常落行：恰好一次、只一行、返回值 true
  const lines = [];
  assert.equal(logDecorationStatus(valid, { info: (line) => lines.push(line) }), true);
  assert.deepEqual(lines, [VALID_LINE]);
  // 非法字段不落行
  assert.equal(logDecorationStatus({ ...valid, entry: 'SENTINEL-@' }, { info: (line) => lines.push(line) }), false);
  assert.deepEqual(lines, [VALID_LINE], '非法行不得追加');
  // decorationStatusSource：只映射固定枚举，绝不回显原值
  assert.equal(decorationStatusSource({ kind: 'kaomoji', source: 'mood' }), 'kaomoji');
  assert.equal(decorationStatusSource({ kind: 'emoji', source: 'written' }), 'written');
  assert.equal(decorationStatusSource({ kind: 'emoji', source: 'auto' }), 'auto');
  for (const bad of [null, undefined, {}, { kind: 'emoji', source: 'SENTINEL' }, { kind: 'SENTINEL', source: 'auto' }]) {
    assert.equal(decorationStatusSource(bad), 'none');
  }
  assert.ok(AFFECTS.every((affect) => /^[a-z]+$/u.test(affect)));
});

test('状态行:index.js 10 个入口固定映射（不输出动态 label/事件 ID/会话键）；启动加载/失败行字段齐全', () => {
  // 1) 10 个调用点都显式固定 emojiEntry + 跳过即时回调；值与表达式只能是已批准的固定映射
  const calls = [...code.matchAll(/(?<!function )\bplanSpokenLines\([\s\S]*?\);/g)];
  assert.equal(calls.length, 10, '十个 planSpokenLines 调用点');
  const allowedEntryExpr = new Map([
    ["message.scene === 'group' ? 'at' : 'direct'", ['at', 'direct']],
    ["'burst'", ['burst']],
    ["named ? 'named' : addressed ? 'follow' : 'ambient'", ['named', 'follow', 'ambient']],
    ["kind === 'poke' ? 'poke' : 'face'", ['poke', 'face']],
    ["'morning'", ['morning']],
    ["'warmup'", ['warmup']],
    ["'selfcare'", ['selfcare']],
    ["'story'", ['story']],
    ["'web'", ['web']],
  ]);
  const seenEntries = new Set();
  for (const [call] of calls) {
    const m = /emojiEntry:\s*([^,\n]+),/.exec(call);
    assert.ok(m, '每个入口都必须显式给固定 emojiEntry（不得依赖默认/动态值）');
    const expr = m[1].trim();
    assert.ok(allowedEntryExpr.has(expr), `emojiEntry 表达式不在固定映射表：${expr}`);
    for (const entry of allowedEntryExpr.get(expr)) seenEntries.add(entry);
    assert.match(call, /onEmojiOutcome: reportEmojiOutcome,/, '每个入口都要接跳过即时回调');
    assert.doesNotMatch(call, /emojiEntry:[^\n]*(?:label|conversationKey|eventId|pending|message\.messageId|senderId|targetId)/,
      'emojiEntry 不得引用动态 label/会话键/事件 ID/身份');
  }
  assert.deepEqual([...seenEntries].sort(), ['ambient', 'at', 'burst', 'direct', 'face', 'follow', 'morning', 'named', 'poke', 'selfcare', 'story', 'warmup', 'web']);
  for (const entry of seenEntries) assert.ok(DECORATION_ENTRIES.includes(entry), `${entry} 必须在固定枚举里`);
  // 2) 跳过即时回调：只落 skipped；选中留给发送/保存出口
  assert.match(code, /const reportEmojiOutcome = \(outcome\) => \{\s*if \(!outcome \|\| outcome\.result === 'selected'\) return;\s*logDecorationStatus\(outcome, log\);\s*\};/,
    '跳过状态行只在 reportEmojiOutcome 落；selected 不在此落');
  // 3) 状态行落点只允许三处 → 全部只拼固定字段/planned 白名单映射，不拼动态 label/glyph/正文/异常
  const logCalls = [...code.matchAll(/logDecorationStatus\(([\s\S]*?),\s*log\)/g)].map((m) => m[1]);
  assert.equal(logCalls.length, 4, '状态行落点恰好四处：跳过即时 / QQ 终态 / 网页 confirm / 网页 release');
  for (const site of logCalls) {
    assert.doesNotMatch(site, /\b(?:label|conversationKey|eventId|messageId|senderId|targetId|glyph|body|text|err|error\.message|describeError)\b/,
      '状态行落点不得直接拼接动态 label/会话/事件/身份/glyph/正文/异常原文');
  }
  // 4) 启动加载行：保留既有 source/条目/启用 字段，补 revision/eligible/static；失败行只给固定码
  assert.match(indexSource, /\[emoji库\] 已加载：source=\$\{info\.source\} revision=\$\{info\.loadedRevision\} 条目=\$\{info\.counts\.total\}[\s`+]*启用=\$\{info\.counts\.enabled\} eligible=\$\{info\.eligible\} static=\$\{info\.staticEligible\}/,
    '启动加载行字段顺序/名称');
  assert.match(indexSource, /\[emoji库\] 未生效：error=\$\{emojiLibraryLoad\.error\} revision=0 eligible=0 static=0 —— 装饰表情整轮关闭（不回退旧随机池）/,
    '启动失败行只给固定错误码与 0 计数');
  assert.equal((indexSource.match(/\[emoji库\] 已加载/g) ?? []).length, 1, '启动加载行只有一处');
  // 5) 选取日志不输出动态数据：只有固定 reason 码/数字/字数
  assert.doesNotMatch(code, /log\.(?:info|warn|debug)\(`?\[emoji\][^\n]*\$\{[^}]*(?:glyph|message\.|sessionKey|eventId|label)/,
    '[emoji] 相关日志不得插值 glyph/会话键/事件/动态 label');
});

test('状态行:README 示例逐行可由 formatter 复算；默认库真实 info() 生成的启动行与 README 示例一致', () => {
  // 1) README 中所有 `[emoji] entry=...` 示例行，必须能被 formatter 复算（不是手写跑偏的"文档口径"）
  const exampleLines = [...readme.matchAll(/^\[emoji\] entry=[a-z_]+ result=.*$/gmu)].map((m) => m[0]);
  assert.ok(exampleLines.length >= 10, 'README 至少给出 10 条真实格式示例');
  for (const line of exampleLines) {
    const parsed = Object.fromEntries(line.replace(/^\[emoji\] /u, '').split(' ').map((pair) => {
      const at = pair.indexOf('=');
      return [pair.slice(0, at), pair.slice(at + 1)];
    }));
    assert.equal(formatDecorationStatus({
      entry: parsed.entry, result: parsed.result, reason: parsed.reason,
      count: Number(parsed.count), source: parsed.source,
    }), line, `README 示例不可复算/不在白名单：${line}`);
    assert.doesNotMatch(line, /SENTINEL|@|https?:|data:|[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/u, `README 示例不得含哨兵/glyph：${line}`);
  }
  const documentedReasons = new Set(exampleLines.map((line) => /reason=([a-z_]+)/u.exec(line)[1]));
  for (const reason of ['emoji_selected', 'written_emoji_admitted', 'kaomoji_present', 'tone_none', 'scene_unknown',
    'written_emoji_rejected', 'send_failed', 'cancelled', 'save_failed', 'style_disabled', 'policy_none']) {
    assert.ok(documentedReasons.has(reason), `README 示例缺少 reason=${reason}`);
  }
  // 2) 启动行示例必须与真实默认库 info() 输出逐字一致（防文档把 27/30/477/78 写反）
  const store = createEmojiLibraryStore({
    file: path.join(ROOT, 'data', '__t06_readme_probe__', 'emoji-library.json'),
    rootDir: ROOT,
    log: { warn() {}, info() {}, error() {} },
  });
  const loaded = store.load();
  assert.ok(loaded.ok, loaded.error);
  const info = store.info();
  assert.equal(info.counts.total, 479);
  assert.equal(info.counts.enabled, 78);
  assert.equal(info.counts.sendable, 477);
  assert.equal(info.eligible, 27);
  assert.equal(info.staticEligible, 30);
  const expectedStartup = `[emoji库] 已加载：source=${info.source} revision=${info.loadedRevision} 条目=${info.counts.total} 启用=${info.counts.enabled} eligible=${info.eligible} static=${info.staticEligible}`;
  assert.equal(expectedStartup, '[emoji库] 已加载：source=default revision=0 条目=479 启用=78 eligible=27 static=30');
  assert.ok(readme.includes(expectedStartup), 'README 启动行示例必须与真实 info() 逐字一致');
  assert.ok(readme.includes('[emoji库] 未生效：error=bad_json revision=0 eligible=0 static=0'), 'README 失败行示例');
  // 3) README 隐私/口径关键词
  for (const needle of ['隐私硬判据', '只由固定枚举', '不包含**正文', '不打断规划、发送或保存', '每轮恰好一行', 'entry=<entry> result=<delivered|failed|skipped>']) {
    assert.ok(readme.includes(needle), `README 缺少状态行口径：${needle}`);
  }
});

export function registerEmojiObservabilityTests({ test: registerTest } = {}) {
  const testFn = typeof registerTest === 'function' ? registerTest : registerTest?.test;
  if (typeof testFn !== 'function') throw new TypeError('registerEmojiObservabilityTests 需要 test');
  for (const [name, fn] of cases) testFn(name, fn);
}

const SELF_FILE = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SELF_FILE)) {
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
