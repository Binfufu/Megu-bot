/**
 * **「按回复内容选表情」闸门**(2026-12-11)。
 *
 * 覆盖:affect 字段的封闭词表与可选性、默认库机械赋值的可复现性、语气判定的
 * "判不准就不发"、正文闸(代码/链接/引用/已有 emoji/颜文字)、候选筛选(只认
 * `requiresTopic === false` 且非 `topic-bound`)、概率只减不发现、贴在最后一条末尾、
 * 以及**接线哨兵**(迁移入口不吃旧池、未迁移入口一字不变)。
 *
 * 不读任何私有语料、不联网、不碰生产配置;新模块用**动态 import**,缺失时逐条红而不是整份崩。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as emojiLibrary from '../src/emoji-library.js';

const {
  EMOJI_LIBRARY_DEFAULT_FILE,
  EMOJI_TEST_FILE,
  buildEffectiveLibrary,
  parseEmojiTest,
  validateEntry,
  validateLibraryDocument,
} = emojiLibrary;
/** 本轮新增的导出:用命名空间取,缺失时**逐条红**而不是整份 import 崩。 */
const AFFECTS = emojiLibrary.AFFECTS;
const affectForEmojiInfo = emojiLibrary.affectForEmojiInfo;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const std = parseEmojiTest(fs.readFileSync(path.join(ROOT, EMOJI_TEST_FILE), 'utf8'));
const rawDefault = JSON.parse(fs.readFileSync(path.join(ROOT, EMOJI_LIBRARY_DEFAULT_FILE), 'utf8'));
const checkedDefault = validateLibraryDocument(rawDefault, std);
assert.ok(checkedDefault.ok, `默认库必须能过校验：${checkedDefault.error ?? ''}`);
const defaultLibrary = checkedDefault.value;

/** 官方 group/subgroup/name(按码位查),用来核"机械赋值"是否可复现。 */
function officialInfoOf(entry) {
  if (entry.codepoints === null) return null;
  return std.fullyQualified.get(entry.codepoints.replace(/U\+/gu, '')) ?? null;
}

const loadSpokenEmoji = () => import('../src/spoken-emoji.js');

const cases = [];
const test = (name, fn) => cases.push([name, fn]);

// ---------------------------------------------------------------------------
// 1) affect 字段:封闭词表 + 可选(旧覆盖文档仍能加载)
// ---------------------------------------------------------------------------
test('affect:封闭词表 6 项,未知值拒,缺省/null 都过(不升 schemaVersion)', () => {
  assert.deepEqual([...AFFECTS], ['joy', 'sadness', 'anger', 'surprise', 'tired', 'tease']);
  const base = {
    id: 'emoji-1f604',
    glyph: '😄',
    codepoints: 'U+1F604',
    name: 'grinning face with smiling eyes',
    aliases: ['grinning face with smiling eyes'],
    rank: null,
    enabled: true,
    review: 'canonical',
    reason: null,
    usages: [{ purpose: 'tone', label: '开心', requiresTopic: false, topicHint: '', forbidden: [] }],
  };
  for (const affect of AFFECTS) {
    const ok = validateEntry({ ...base, affect }, std);
    assert.ok(ok.ok, `${affect} 必须被接受：${ok.error ?? ''}`);
    assert.equal(ok.value.affect, affect);
  }
  assert.equal(validateEntry({ ...base, affect: null }, std).ok, true, 'null 明确 = 永不自动选');
  const legacy = validateEntry(base, std);
  assert.ok(legacy.ok, `旧条目(无 affect)必须仍能加载：${legacy.error ?? ''}`);
  assert.equal(legacy.value.affect, null, '缺省按 null 处理');
  for (const bad of ['joy ', 'JOY', 'happy', '', 1, true, ['joy']]) {
    const rejected = validateEntry({ ...base, affect: bad }, std);
    assert.equal(rejected.ok, false, `未知 affect 必须拒：${JSON.stringify(bad)}`);
    assert.equal(rejected.error, 'bad_entry');
  }
});

test('默认库:479 条 / 452-25-2 / 启用 78 一字不变,且 78 条每条都有 affect(或明确 null)', () => {
  assert.equal(defaultLibrary.entries.length, 479);
  const byReview = (state) => defaultLibrary.entries.filter((one) => one.review === state).length;
  assert.equal(byReview('canonical'), 452);
  assert.equal(byReview('normalized'), 25);
  assert.equal(byReview('needs-review'), 2);
  const enabled = defaultLibrary.entries.filter((one) => one.enabled);
  assert.equal(enabled.length, 78);
  for (const entry of enabled) {
    assert.ok('affect' in rawDefault.entries.find((one) => one.id === entry.id),
      `${entry.id} 必须显式写 affect 字段(不许"碰巧没有")`);
    assert.ok(entry.affect === null || AFFECTS.includes(entry.affect), `${entry.id} affect 越界`);
  }
});

test('默认库:affect 与"官方 group/subgroup + 显式覆盖表"逐条一致(机械可复现)', () => {
  for (const entry of defaultLibrary.entries) {
    const info = officialInfoOf(entry);
    const expected = info === null ? null : affectForEmojiInfo(info);
    assert.equal(entry.affect, expected,
      `${entry.id}(${info?.subgroup ?? '无字形'} / ${info?.name ?? ''}) affect 与机械口径不一致`);
  }
});

test('默认库:不因排名给 🛫/🟨/🦌 赋 affect', () => {
  for (const id of ['emoji-1f6eb', 'emoji-1f7e8', 'emoji-1f98c']) {
    const entry = defaultLibrary.entries.find((one) => one.id === id);
    assert.ok(entry, `${id} 必须在库里`);
    assert.equal(entry.affect, null, `${id} 不许有 affect`);
  }
});

test('生效库:条目带 affect,候选筛选只认 sendable + affect 非空 + 非 topic-bound 用法', async () => {
  const built = buildEffectiveLibrary({ defaultLibrary, override: null, std });
  assert.ok(built.ok, built.error);
  const snapshot = built.value;
  assert.equal(snapshot.counts.total, 479);
  assert.equal(snapshot.counts.enabled, 78);
  const m = await loadSpokenEmoji();
  const candidates = m.libraryCandidates(snapshot);
  assert.ok(candidates.length > 0, '默认库必须有候选');
  for (const entry of candidates) {
    assert.equal(entry.sendable, true);
    assert.notEqual(entry.affect, null);
    assert.ok(entry.usages.some((u) => u.requiresTopic === false && u.purpose !== 'topic-bound'),
      `${entry.id} 没有非话题用法却进了候选`);
  }
  // 🛫 只有 topic-bound 用法 ⇒ 永远不是候选
  assert.equal(candidates.some((one) => one.id === 'emoji-1f6eb'), false);
  // 六种 affect 都要有候选(否则正例无从谈起)
  for (const affect of AFFECTS) {
    assert.ok(candidates.some((one) => one.affect === affect), `默认库里 ${affect} 没有任何候选`);
  }
});

// ---------------------------------------------------------------------------
// 2) 语气判定:封闭词表、零 I/O、判不准就不发
// ---------------------------------------------------------------------------
test('语气判定:零命中 → null;同一 affect 多个词 → 该 affect;两个不同 affect → null', async () => {
  const m = await loadSpokenEmoji();
  assert.equal(m.detectAffect('今天天气不错，我们去操场走走吧'), null, '零命中必须 null');
  assert.equal(m.detectAffect(''), null);
  assert.equal(m.detectAffect('笑死'), 'joy');
  assert.equal(m.detectAffect('哈哈，真香'), 'joy', '同一 affect 两个词仍算一个');
  assert.equal(m.detectAffect('笑死，我真的气死'), null, '两个不同 affect = 歧义 = 不发');
  assert.equal(m.detectAffect('呜呜'), 'sadness');
  assert.equal(m.detectAffect('气死'), 'anger');
  assert.equal(m.detectAffect('什么鬼'), 'surprise');
  assert.equal(m.detectAffect('好困'), 'tired');
  assert.equal(m.detectAffect('绷不住'), 'tease');
  assert.equal(m.detectAffect('离谱'), null, '离谱同时在 anger/surprise ⇒ 歧义不发(保留)');
  // 词表是封闭的:只收通用网络语气词,且只有这六组
  assert.deepEqual(Object.keys(m.TONE_WORDS).sort(), [...AFFECTS].sort());
  for (const words of Object.values(m.TONE_WORDS)) {
    assert.ok(Array.isArray(words) && words.length > 0 && words.every((w) => typeof w === 'string' && w !== ''));
  }
});

test('语气词表:只收 ≥2 字的词;实测被单字子串误判的词逐条必须 null', async () => {
  const m = await loadSpokenEmoji();
  // 实测误判(单字 includes 必误命中,中文无词边界)—— 逐条钉死。
  const misjudged = [
    ['乐观', 'tease'], ['困难', 'tired'], ['积累', 'tired'], ['累积', 'tired'],
    ['香港', 'joy'], ['典型', 'tease'], ['爽约', 'joy'], ['音乐', 'tease'],
  ];
  for (const [word, was] of misjudged) {
    assert.equal(m.detectAffect(word), null, `「${word}」曾被误判成 ${was}，必须 null`);
  }
  for (const [affect, words] of Object.entries(m.TONE_WORDS)) {
    for (const word of words) {
      assert.ok([...word].length >= 2, `${affect} 词表不许有单字词：「${word}」`);
    }
  }
  // 多字写法仍要能命中
  assert.equal(m.detectAffect('笑死'), 'joy');
  assert.equal(m.detectAffect('真香'), 'joy');
  assert.equal(m.detectAffect('好困'), 'tired');
  assert.equal(m.detectAffect('绷不住'), 'tease');
});

test('正文闸:代码块/行内代码/URL/引用块 ⇒ 阻断;普通正文不阻断', async () => {
  const m = await loadSpokenEmoji();
  assert.equal(m.bodyBlocksEmoji('笑死，这也太逗了'), false);
  assert.equal(m.bodyBlocksEmoji('笑死，看这段：\n```js\nfoo(1, 2);\n```'), true, '围栏代码块');
  assert.equal(m.bodyBlocksEmoji('笑死，用 `npm i` 就行'), true, '行内代码');
  assert.equal(m.bodyBlocksEmoji('笑死，详情看 https://example.invalid/a'), true, 'URL');
  assert.equal(m.bodyBlocksEmoji('> 笑死\n> 这也太逗了'), true, '引用块');
});

test('正文闸:自带 Unicode emoji 或颜文字 ⇒ 阻断', async () => {
  const m = await loadSpokenEmoji();
  assert.equal(m.hasEmojiOrKaomoji('笑死，这也太逗了'), false);
  assert.equal(m.hasEmojiOrKaomoji('笑死 😂'), true, '自带 emoji');
  assert.equal(m.hasEmojiOrKaomoji('笑死 (￣ω￣;)'), true, '自带颜文字');
  assert.equal(m.hasEmojiOrKaomoji('（把帽檐往下压了压）'), false, '括号里的动作是正文,不是颜文字');
});

test('选表情:概率只减不发现;快照 null / 候选空 / affect 不匹配 ⇒ 一律 null', async () => {
  const m = await loadSpokenEmoji();
  const snapshot = buildEffectiveLibrary({ defaultLibrary, override: null, std }).value;
  const pick = (text, extra = {}) => m.chooseLibraryEmoji({
    text, snapshot, chance: 1, random: () => 0, recent: [], ...extra,
  });
  assert.equal(pick('今天天气不错'), null, '判不出语气 ⇒ 不发');
  assert.equal(pick('笑死', { snapshot: null }), null, '库未加载 ⇒ 不发');
  assert.equal(pick('笑死', { chance: 0 }), null, '概率上限 0 ⇒ 不发');
  assert.equal(pick('笑死', { chance: 0.5, random: () => 0.5 }), null, '骰值 ≥ 概率 ⇒ 不发');
  const hit = pick('笑死');
  assert.ok(hit && typeof hit.glyph === 'string' && hit.affect === 'joy', `joy 语气必须选得到：${JSON.stringify(hit)}`);
  // 避开最近用过的(同一 affect 至少两个候选时才看得出)
  const joy = m.libraryCandidates(snapshot).filter((one) => one.affect === 'joy');
  assert.ok(joy.length >= 2, 'joy 候选至少两条,否则去重判据无从检验');
  const second = pick('笑死', { recent: [joy[0].glyph] });
  assert.notEqual(second.glyph, joy[0].glyph, '不许连着两轮同一枚');
  // 候选只剩 topic-bound ⇒ 不发
  const topicOnly = {
    entries: [{
      id: 'emoji-1f6eb', glyph: '🛫', sendable: true, affect: 'joy',
      usages: [{ purpose: 'topic-bound', requiresTopic: true }],
    }],
  };
  assert.equal(m.chooseLibraryEmoji({ text: '笑死', snapshot: topicOnly, chance: 1, random: () => 0, recent: [] }), null);
});

test('贴法:只贴最后一条末尾;最后一条是代码/URL/引用或超上限 ⇒ 放弃这一枚', async () => {
  const m = await loadSpokenEmoji();
  const opts = { maxChars: 60, platformMaxChars: 1500 };
  assert.equal(m.emojiLineFor(['第一句', '第二句'], '😂', opts), '第二句😂');
  assert.equal(m.emojiLineFor(['第一句', '```js\nfoo();\n```'], '😂', opts), null, '最后一条是代码 ⇒ 放弃');
  assert.equal(m.emojiLineFor(['看 https://example.invalid/a'], '😂', opts), null, '最后一条含 URL ⇒ 放弃');
  assert.equal(m.emojiLineFor(['> 引用'], '😂', opts), null, '最后一条是引用块 ⇒ 放弃');
  assert.equal(m.emojiLineFor(['刚好卡在上限上的长长长长长长长长长长长长'], '😂', { ...opts, maxChars: 20 }),
    null, '贴完超该行上限 ⇒ 放弃');
  assert.equal(m.emojiLineFor([], '😂', opts), null, '没有分句 ⇒ 放弃');
});

// ---------------------------------------------------------------------------
// 3) 接线哨兵:迁移入口不吃旧池,未迁移入口一字不变
// ---------------------------------------------------------------------------
test('接线:planSpokenLines 分 legacy/library 两路;library 路不许碰 maybeSpokenEmoji', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'index.js'), 'utf8');
  const begin = source.indexOf('  function planSpokenLines(');
  assert.ok(begin > 0, 'planSpokenLines 必须存在');
  const end = source.indexOf('\n  /**\n   * **段间的自然间隔**', begin);
  assert.ok(end > begin, 'planSpokenLines 切片边界');
  const block = source.slice(begin, end).replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(block, /emojiPolicy/, 'planSpokenLines 必须显式区分 emojiPolicy');
  assert.match(block, /'library'/, "要有 'library' 分支");
  assert.match(block, /'legacy'/, "要有 'legacy' 默认分支");
  assert.match(block, /maybeSpokenEmoji\(/, 'legacy 分支必须仍调旧池(未迁移入口一字不变)');
  const libraryAt = block.indexOf("'library'");
  const legacyCallAt = block.indexOf('maybeSpokenEmoji(');
  assert.ok(libraryAt < legacyCallAt, 'library 分支必须在 legacy 掷骰之前分流(不许先掷骰再决定)');
});

test('接线:只有「答话」一个入口传 library,其余调用点一个都不传', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'index.js'), 'utf8');
  const code = source.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const calls = [...code.matchAll(/planSpokenLines\(/g)].length - 1; // 减掉定义那一处
  assert.equal(calls, 10, `planSpokenLines 调用点应仍是 10 处(实测 ${calls})`);
  const library = [...code.matchAll(/emojiPolicy:\s*'library'/g)].length;
  assert.equal(library, 1, `只有一处入口可以传 'library'(实测 ${library})`);
  assert.match(code, /planSpokenLines\(body, mood, \{[\s\S]{0,240}?label: '答话'[\s\S]{0,240}?emojiPolicy: 'library'/,
    "传 'library' 的必须是「答话」那一处");
});

test('接线:含 emoji 那一条真的送达之后才记账', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'index.js'), 'utf8');
  const strip = (text) => text.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const begin = source.indexOf('  async function sendSpokenLines(');
  const end = source.indexOf('\n  /**\n   * 工具先发过东西后', begin);
  assert.ok(begin > 0 && end > begin, 'sendSpokenLines 切片边界');
  const block = strip(source.slice(begin, end));
  assert.match(block, /__onSpokenLineDelivered/, 'sendSpokenLines 必须逐条回报"这条真的发出去了"');
  // 记账只能在回报之后发生:入口里 remember 必须在送达回调里
  const code = strip(source);
  const entryAt = code.indexOf("label: '答话'");
  const entryBlock = code.slice(entryAt, entryAt + 2600);
  assert.match(entryBlock, /__onSpokenLineDelivered/, '答话入口必须挂逐条送达回调');
  assert.match(entryBlock, /rememberLibraryEmoji/, '答话入口必须在回调里记账');
  const hookAt = entryBlock.indexOf('__onSpokenLineDelivered');
  const rememberAt = entryBlock.indexOf('rememberLibraryEmoji');
  assert.ok(hookAt >= 0 && rememberAt > hookAt, '记账必须写在送达回调之内(不许在发送前就记)');
});

test('接线:启动时按实例建库并 load 一次;env 开关默认开', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'index.js'), 'utf8');
  assert.match(source, /createEmojiLibraryStore\(/, '启动必须建库');
  assert.match(source, /createEmojiLibraryStore\(\{[\s\S]{0,400}?runtimeWired: true/,
    '建库必须显式声明 runtimeWired: true(否则 info() 会说反话)');
  assert.match(source, /emojiLibraryStore\.load\(\)|emojiLibrary\.load\(\)/, '启动必须 load 一次');
  const config = fs.readFileSync(path.join(ROOT, 'src', 'config.js'), 'utf8');
  assert.match(config, /QQBOT_SPOKEN_EMOJI_LIBRARY/, 'config.js 必须认这个开关');
  assert.match(config, /asBool\('QQBOT_SPOKEN_EMOJI_LIBRARY', true\)/, '开关默认必须是开');
});

export function registerSpokenEmojiTests(register) {
  const testFn = typeof register === 'function' ? register : register?.test;
  if (typeof testFn !== 'function') throw new TypeError('registerSpokenEmojiTests 需要 test');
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
      console.error(String(err?.message ?? err));
      process.exitCode = 1;
    }
  }
  console.log(`${passed}/${cases.length} 通过`);
}
