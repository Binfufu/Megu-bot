/**
 * **「按回复内容选表情」闸门**(2026-12-11)。
 *
 * 覆盖:affect 字段的封闭词表与可选性、默认库机械赋值的可复现性、语气判定的
 * "判不准就不发"、正文闸、三态场景与用途、单轮装饰互斥、概率只减不发现、贴在最后一条末尾、
 * 以及**接线哨兵**(迁移入口不吃旧池、未迁移入口一字不变)。
 *
 * 不读任何私有语料、不联网、不碰生产配置;新模块用**动态 import**,缺失时逐条红而不是整份崩。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import * as emojiLibrary from '../src/emoji-library.js';
import { turnPolicyFor } from '../src/serious.js';
import { createTurnDecision, groupLinesForDelivery } from '../src/turn-policy.js';
import { splitSpokenLines } from '../src/mood.js';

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
const evidence = (state) => Object.freeze(Object.fromEntries(
  emojiLibrary.FORBIDDEN_SCENES.map((scene) => [scene, state]),
));
const turn = (content = '在吗', enabled = true) =>
  createTurnDecision({ content }, { seriousPolicy: turnPolicyFor(content, { enabled }) });
const tone = { purpose: 'tone', requiresTopic: false, forbidden: [] };
const joy = { id: 'emoji-1f602', glyph: '😂', sendable: true, affect: 'joy', usages: [tone] };
const face = '(￣ω￣;)';
const options = (extra = {}) => ({
  text: '笑死', decision: turn(), moodDecision: { kaomoji: face }, snapshot: { entries: [joy] },
  chance: 1, random: () => 0, recent: [], ...extra,
});
const noDraw = () => assert.fail('本轮不应掷骰');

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
  assert.equal(enabled.filter((one) => one.affect === null).length, 48);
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

test('生效库:五场景全 clear 时 30 个候选，六种 affect 都可选', async () => {
  const built = buildEffectiveLibrary({ defaultLibrary, override: null, std });
  assert.ok(built.ok, built.error);
  const snapshot = built.value;
  assert.equal(snapshot.counts.total, 479);
  assert.equal(snapshot.counts.enabled, 78);
  const m = await loadSpokenEmoji();
  const candidates = m.libraryCandidates(snapshot, evidence('clear'));
  assert.equal(candidates.length, 30);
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

test('生效库:普通轮 27 个候选，三枚 anger 均被未知场景挡住', async () => {
  const m = await loadSpokenEmoji();
  const snapshot = buildEffectiveLibrary({ defaultLibrary, override: null, std }).value;
  const decision = turn('气死，绷不住');
  const pool = m.libraryCandidates(snapshot, decision.sceneEvidence);
  assert.equal(pool.length, 27);
  assert.equal(pool.some((entry) => entry.affect === 'anger'), false);
  assert.equal(m.decideTurnDecoration(options({ snapshot, decision, text: '气死', random: noDraw })).reason, 'scene_unknown');
  assert.equal(m.decideTurnDecoration(options({ snapshot, decision, text: '呜呜' })).emoji.affect, 'sadness');
});

test('生效库:全 unknown 或旧接口缺证据仅余 17，joy 仍可用', async () => {
  const m = await loadSpokenEmoji();
  const snapshot = buildEffectiveLibrary({ defaultLibrary, override: null, std }).value;
  const pool = m.libraryCandidates(snapshot, evidence('unknown'));
  assert.equal(pool.length, 17);
  assert.deepEqual(m.libraryCandidates(snapshot), pool);
  assert.equal(pool.filter((entry) => entry.affect === 'joy').length, 9);
  assert.equal(m.chooseLibraryEmoji({ snapshot, text: '呜呜', chance: 1, random: noDraw }), null);
});

for (const scene of emojiLibrary.FORBIDDEN_SCENES) {
  test(`用途:${scene} 只认明确 clear，hit / unknown / 缺证据均拒`, async () => {
    const m = await loadSpokenEmoji();
    const entry = { ...joy, usages: [{ ...tone, forbidden: [scene] }] };
    const snapshot = { entries: [entry] };
    for (const state of ['clear', 'hit', 'unknown', undefined]) {
      const sceneEvidence = { ...evidence('clear'), [scene]: state };
      const allowed = state === 'clear';
      assert.equal(m.libraryCandidates(snapshot, sceneEvidence).length, allowed ? 1 : 0, String(state));
      const picked = m.chooseLibraryEmoji(options({ snapshot, sceneEvidence, random: allowed ? () => 0 : noDraw }));
      assert.equal(picked?.glyph ?? null, allowed ? entry.glyph : null);
    }
  });
}

test('用途:同一 usage 同时过话题与全部禁令，任一完整可用的 usage 即可', async () => {
  const m = await loadSpokenEmoji();
  const constrained = { ...tone, forbidden: ['grief', 'conflict'] };
  const topic = { ...tone, purpose: 'topic-bound' };
  const sceneEvidence = turn().sceneEvidence;
  const candidates = (...usages) => m.libraryCandidates({ entries: [{ ...joy, usages }] }, sceneEvidence);
  assert.equal(candidates(constrained, topic).length, 0);
  assert.equal(candidates(constrained, { ...tone, requiresTopic: true }).length, 0);
  assert.equal(candidates(topic, { ...tone, forbidden: ['grief'] }).length, 1);
  assert.equal(candidates(constrained, tone).length, 1);
  for (const entry of [{ ...joy, sendable: false }, { ...joy, affect: null }, { ...joy, affect: 'other' },
    { ...joy, usages: [] }, { ...joy, usages: [{ ...tone, forbidden: null }] }]) {
    assert.deepEqual(m.libraryCandidates({ entries: [entry] }, evidence('clear')), []);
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
// 3) 普通聊天单轮装饰。只测准入，展示层保护与剥离由调用方负责。
// ---------------------------------------------------------------------------
test('分类:RGI 字形与颜文字不交，返回可直接 slice 的 UTF-16 范围', async () => {
  const m = await loadSpokenEmoji();
  for (const [text, emoji, kaomoji] of [
    ['😂', ['😂'], []], [face, [], [face]], ['（把帽檐往下压了压）', [], []],
    [`先😂${face}👩‍💻❤️🇨🇳1️⃣（・ω・）`, ['😂', '👩‍💻', '❤️', '🇨🇳', '1️⃣'], [face, '（・ω・）']],
    ['(ω😂)', ['😂'], []], ['❤', [], []],
  ]) {
    const ranges = m.decorationRanges(text);
    assert.deepEqual(ranges.emoji.map((r) => text.slice(r.start, r.end)), emoji);
    assert.deepEqual(ranges.kaomoji.map((r) => text.slice(r.start, r.end)), kaomoji);
    assert.equal(m.hasEmojiOrKaomoji(text), emoji.length + kaomoji.length > 0);
  }
});

test('单轮:获准颜文字优先，纯颜文字、两类混写或重复都只给一个颜文字结论，零抽样', async () => {
  const m = await loadSpokenEmoji();
  const mixed = options({ text: `笑死${face}。好耶`, lines: [`笑死${face}`, '好耶'] });
  assert.deepEqual(m.decideTurnDecoration(mixed), { kind: 'kaomoji', kaomoji: face, reason: 'kaomoji_present' });
  for (const text of [face, `笑死${face}`, `笑死😂${face}`, `笑死${face}😂${face}`]) {
    const params = options({ text, random: noDraw });
    assert.equal(m.approvedKaomoji(params), face);
    assert.equal(m.hasApprovedKaomoji(params), true);
    assert.deepEqual(m.decideTurnDecoration(params), { kind: 'kaomoji', kaomoji: face, reason: 'kaomoji_present' });
  }
  assert.equal(m.decideTurnDecoration(options({
    text: face, snapshot: null, libraryEnabled: false, chance: 0, random: noDraw,
  })).kind, 'kaomoji', '真库关闭不取消 mood 的独立授权');
  // ASCII 颜文字同样需要本轮授权，数学和自然语言括号不算。
  assert.equal(m.hasEmojiOrKaomoji('(^_^)'), true);
  for (const text of ['（x＞0）', '（ω 是角速度）']) assert.equal(m.hasEmojiOrKaomoji(text), false);
  assert.equal(m.decideTurnDecoration(options({
    text: '笑死(^_^)', moodDecision: { kaomoji: '(^_^)' }, random: noDraw,
  })).kind, 'kaomoji');
});

test('单轮:已有 Emoji 或未获准颜文字都不追加、不补抽，纯 Emoji 不能当颜文字授权', async () => {
  const m = await loadSpokenEmoji();
  const split = options({ text: '笑死😂。好耶', lines: ['笑死😂', '好耶'] });
  assert.deepEqual(m.decideTurnDecoration(split), { kind: 'none', reason: 'body_has_decoration' });
  assert.equal(m.decideTurnDecoration({ ...split, text: '笑死。好耶', random: noDraw }).reason, 'body_has_decoration');
  for (const extra of [
    { text: '😂' }, { text: '笑死😂' }, { text: '笑死(・ω・)' }, { text: '笑死(・ω・)😂' },
    { text: `笑死${face}`, moodDecision: null }, { text: `笑死${face}`, moodDecision: { kaomoji: null } },
    { text: '笑死😂', moodDecision: { kaomoji: '😂' } },
    { text: `笑死${face}${face}`, moodDecision: { kaomoji: face + face } },
  ]) {
    const params = options({ ...extra, random: noDraw });
    assert.equal(m.hasApprovedKaomoji(params), false);
    assert.deepEqual(m.decideTurnDecoration(params), { kind: 'none', reason: 'body_has_decoration' });
  }
});

test('单轮:无装饰只选一枚，mood 提示没写出不占槽；长度只看末句，超限不换一枚', async () => {
  const m = await loadSpokenEmoji();
  const lines = Object.freeze(['笑死', '好耶']);
  const params = options({ text: lines.join('。'), lines, maxChars: 4, platformMaxChars: 4 });
  const selected = { kind: 'emoji', emoji: { glyph: joy.glyph, id: joy.id, affect: 'joy' }, reason: 'emoji_selected' };
  assert.deepEqual(m.decideTurnDecoration(params), selected);
  assert.deepEqual(m.decideTurnDecoration({ ...params, moodDecision: null }), selected);
  for (const limits of [{ maxChars: 3 }, { platformMaxChars: 3 }]) {
    assert.deepEqual(m.decideTurnDecoration({ ...params, ...limits }), { kind: 'none', reason: 'length_limit' });
  }
  assert.equal(m.decideTurnDecoration(options({ moodDecision: { maxChars: 3 } })).reason, 'length_limit');
  assert.equal(m.decideTurnDecoration(options({ maxChars: 3, moodDecision: { maxChars: 60 } })).reason, 'length_limit');
  assert.equal(m.decideTurnDecoration(options({ maxChars: 60, moodDecision: { maxChars: 3 } })).reason, 'length_limit');
  assert.equal(m.decideTurnDecoration(options({ lines: ['笑死', '  '], random: noDraw })).reason, 'body_blocked');
});

test('整轮:无禁令的候选仍受严肃否决，关闭严肃防护也不能放行两类装饰', async () => {
  const m = await loadSpokenEmoji();
  for (const enabled of [false, true]) {
    const decision = turn('我住院了', enabled);
    const params = options({ decision });
    assert.equal(m.libraryCandidates(params.snapshot, decision.sceneEvidence).length, 1);
    assert.deepEqual(m.decideTurnDecoration(params), { kind: 'none', reason: 'serious_hit' });
    assert.equal(m.chooseLibraryEmoji({ ...params, sceneEvidence: decision.sceneEvidence }), null);
    assert.equal(m.approvedKaomoji(params), null);
    assert.equal(m.decideTurnDecoration({ ...params, text: face }).kind, 'none');
    assert.equal(m.admitWrittenEmoji({ ...params, glyph: joy.glyph }).reason, 'serious_hit');
  }
});

test('整轮:缺决策、证据缺失或未冻结、非聊天、结构、风格和提示闸门均拒两类装饰', async () => {
  const m = await loadSpokenEmoji();
  const chat = turn();
  const withDecision = (patch) => ({ decision: Object.freeze({ ...chat, ...patch }) });
  assert.deepEqual(m.decideTurnDecoration(), { kind: 'none', reason: 'decision_missing' });
  for (const [extra, reason] of [
    [{ decision: null }, 'decision_missing'],
    [{ decision: { ...chat } }, 'decision_missing'],
    [{ moodDecision: undefined }, 'mood_gate_closed'],
    [withDecision({ sceneEvidence: undefined }), 'scene_unknown'],
    [withDecision({ sceneEvidence: Object.freeze({ grief: 'clear' }) }), 'scene_unknown'],
    [withDecision({ sceneEvidence: { ...chat.sceneEvidence } }), 'scene_unknown'],
    [withDecision({ sceneEvidence: Object.freeze({ ...chat.sceneEvidence, grief: 'hit' }) }), 'serious_hit'],
    [withDecision({ sceneEvidence: Object.freeze({ ...chat.sceneEvidence, 'serious-comfort': 'hit' }) }), 'serious_hit'],
    [{ decision: createTurnDecision({ content: '在吗' }) }, 'scene_unknown'],
    [{ decision: turn('帮我分析线程池死锁，给复现和修复步骤') }, 'mode_not_chat'],
    [{ decision: turn('有什么区别') }, 'mode_not_chat'],
    [{ decision: turn('看 https://example.invalid/x 这个') }, 'format_preserved'],
    [withDecision({ outputPolicy: { ...chat.outputPolicy, allowEmoji: false } }), 'emoji_not_allowed'],
    [withDecision({ noteGates: { includeMoodLength: false } }), 'mood_gate_closed'],
    [{ style: { emoji: { enabled: false } } }, 'style_disabled'],
  ]) {
    const params = options({ ...extra, random: noDraw });
    assert.deepEqual(m.decideTurnDecoration(params), { kind: 'none', reason });
    assert.equal(m.approvedKaomoji(params), null);
    assert.equal(m.decideTurnDecoration({ ...params, text: face }).kind, 'none');
    assert.equal(m.admitWrittenEmoji({ ...params, glyph: joy.glyph }).reason, reason);
  }
});

test('同一准入:真库、正文、语气、用途、风格上限、概率和长度均有固定原因', async () => {
  const m = await loadSpokenEmoji();
  const usage = (patch) => ({ snapshot: { entries: [{ ...joy, usages: [{ ...tone, ...patch }] }] } });
  const chat = turn();
  const conflict = Object.freeze({ ...chat, sceneEvidence: Object.freeze({ ...chat.sceneEvidence, conflict: 'hit' }) });
  assert.equal(m.decideTurnDecoration(options({ decision: conflict })).kind, 'emoji', '非严肃场景仅按用途拒绝');
  for (const [extra, reason] of [
    [{ libraryEnabled: false }, 'library_off'], [{ snapshot: null }, 'library_unavailable'],
    [{ snapshot: { entries: [] } }, 'candidate_empty'],
    [{ text: '笑死 https://example.invalid' }, 'body_blocked'],
    [{ text: '在吗' }, 'tone_none'], [{ text: '离谱' }, 'tone_ambiguous'], [{ text: '呜呜' }, 'affect_mismatch'],
    [usage({ requiresTopic: true }), 'topic_required'], [usage({ purpose: 'topic-bound' }), 'topic_required'],
    [usage({ forbidden: ['conflict'] }), 'scene_unknown'],
    [{ ...usage({ forbidden: ['conflict'] }), decision: conflict }, 'scene_hit'],
    [{ chance: 0 }, 'chance_missed'], [{ chance: 0.12, random: () => 0.12 }, 'chance_missed'],
    [{ style: { emoji: { chanceMax: 0.1 } }, random: () => 0.1 }, 'chance_missed'],
    [{ maxChars: 3 }, 'length_limit'],
  ]) {
    const params = options(extra);
    const expected = { kind: 'none', reason };
    assert.deepEqual(m.decideTurnDecoration(params), expected);
    assert.deepEqual(m.admitWrittenEmoji({ ...params, glyph: joy.glyph }), expected);
  }
});

test('同一准入:自写仅验指定字形，recent 有新避旧、全旧软复用；不记账、不补抽', async () => {
  const m = await loadSpokenEmoji();
  const other = { ...joy, id: 'emoji-1f604', glyph: '😄' };
  const snapshot = { entries: [joy, other] };
  const params = options({ snapshot, recent: Object.freeze([joy.glyph]) });
  assert.equal(m.RECENT_LIBRARY_EMOJI, 3);
  assert.equal(m.decideTurnDecoration(params).emoji.glyph, other.glyph);
  assert.equal(m.admitWrittenEmoji({ ...params, glyph: joy.glyph, random: noDraw }).reason, 'recent');
  assert.equal(m.admitWrittenEmoji({ ...params, glyph: '🛫', random: noDraw }).reason, 'candidate_empty');
  assert.equal(m.admitWrittenEmoji({ ...params, random: noDraw }).reason, 'candidate_empty');
  const allRecent = { ...params, recent: Object.freeze([joy.glyph, other.glyph]) };
  assert.equal(m.decideTurnDecoration(allRecent).emoji.glyph, joy.glyph);
  let draws = 0;
  const written = m.admitWrittenEmoji({ ...allRecent, glyph: other.glyph, random: () => { draws += 1; return 0; } });
  assert.equal(written.emoji.glyph, other.glyph);
  assert.equal(draws, 1, '只做概率检查，不另抽字形');
});

// ---------------------------------------------------------------------------
// 4) 接线哨兵(T06):旧 40 池彻底退役;默认/未知策略保守 none;只有显式 library 走真库+展示层
// ---------------------------------------------------------------------------
test('接线（T06）：旧池退役——默认/未知策略保守 none、不随机不回退；显式 library 走真库+展示层', async () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'index.js'), 'utf8');
  const begin = source.indexOf('  function planSpokenLines(');
  assert.ok(begin > 0, 'planSpokenLines 必须存在');
  const end = source.indexOf('\n  /**\n   * **段间的自然间隔**', begin);
  assert.ok(end > begin, 'planSpokenLines 切片边界');
  const block = source.slice(begin, end).replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  // ① 旧池/旧随机分支/旧全局 recent 在 planSpokenLines 与整个运行时里一律归零
  for (const banned of ['maybeSpokenEmoji', 'recentSpokenEmoji', 'SPOKEN_EMOJI_POOL', 'pickAvoiding']) {
    assert.equal(block.includes(banned), false, `planSpokenLines 不得再引用旧池符号 ${banned}`);
  }
  assert.doesNotMatch(source, /maybeSpokenEmoji|SPOKEN_EMOJI_POOL|recentSpokenEmoji/,
    'src/index.js 全文件不得残留旧池函数/旧池/旧全局 recent');
  const moodSource = fs.readFileSync(path.join(ROOT, 'src', 'mood.js'), 'utf8');
  assert.doesNotMatch(moodSource, /SPOKEN_EMOJI_POOL|maybeSpokenEmoji/,
    'src/mood.js 不得残留旧池常量/旧函数');
  // ② 默认与未知/旧策略一律保守 none；只有显式 library 进入真库+展示层同准入
  assert.match(block, /emojiPolicy = 'none'/, "默认策略必须是保守 'none'");
  assert.match(block, /const policy = emojiPolicy === 'library' \? 'library' : 'none';/,
    '只有显式 library 生效；其余（含未知/旧 legacy）一律归一 none');
  assert.match(block, /policy === 'none' \? 'policy_none'/);
  assert.match(block, /planDisplayDecoration\([\s\S]*?auto: selectable && !single && !capped,[\s\S]*?suppress: Boolean\(blocked \|\| capped\)/);
  assert.match(block, /const lines = display\.displayLines\.slice\(\);[\s\S]*?for \(const line of tailLines\)/);
  // ③ 行为反证：默认/未知/旧策略在 Math.random 必炸的沙箱里只分条、不掷骰、不插任何 emoji
  const run = vm.runInNewContext(source.slice(begin, end) + '\nplanSpokenLines', {
    config: { policy: { spoken: { enabled: true, maxChars: 60, emojiChance: 1 }, maxChars: 1500 } },
    splitSpokenLines, groupLinesForDelivery, MAX_PASSIVE_SEQ: 5,
    Math: { min: Math.min, max: Math.max, floor: Math.floor, random: () => { throw new Error('random must not be called'); } },
    log: { info() {}, warn() {}, debug() {} },
  });
  for (const emojiPolicy of [undefined, 'none', 'legacy', 'wat', '']) {
    const outcomes = [];
    const out = run('笑死。明天见！', null, {
      label: '测', emojiPolicy, emojiEntry: 'at',
      onEmojiOutcome: (info) => outcomes.push(info),
    });
    assert.deepEqual(Array.from(out), ['笑死', '明天见！'], `策略 ${String(emojiPolicy)} 只分条、不插 emoji`);
    assert.deepEqual(outcomes.map((one) => ({ ...one })), [{ entry: 'at', result: 'skipped', reason: 'policy_none', count: 0, source: 'none' }],
      `策略 ${String(emojiPolicy)} 必须报 fixed skipped/policy_none`);
  }
});

test('接线:十个入口必须显式选策略，九处 QQ 规划统一交付，治疗纯文字，网页走真库与展示层', () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'index.js'), 'utf8');
  const code = source.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const calls = [...code.matchAll(/(?<!function )\bplanSpokenLines\([\s\S]*?\);/g)];
  assert.equal(calls.length, 10);
  assert.equal(calls.filter(([call]) => /\bemojiPolicy:/.test(call)).length, 10);
  assert.equal(calls.filter(([call]) => /label, decision: turnDecision, emojiPolicy: 'none'/.test(call)).length, 0,
    'T05 后网页不再显式 none；仅治疗入口以三元式走 none');
  assert.equal(calls.filter(([call]) => /emojiPolicy: decision\.action === 'heal' \? 'none' : 'library'/.test(call)).length, 1,
    '只有治疗入口的纯文字策略保留 none');
  assert.equal(calls.filter(([call]) => /emojiPolicy: 'library'/.test(call)).length, 9, '其余九个入口显式 library');
  for (const [label, target, variable, tools, entryExpr] of [
    ["'答话'", 'message', 'replyLines', true, "message.scene === 'group' ? 'at' : 'direct'"],
    ['`合并答话(', 'merged', 'replyLines', true, "'burst'"],
    ["'自发发言'", 'synthetic', 'lines', true, "named ? 'named' : addressed ? 'follow' : 'ambient'"],
    ['`${label}反应`', 'synthetic', 'lines', false, "kind === 'poke' ? 'poke' : 'face'"],
    ["'早安问候'", 'synthetic', 'replyLines', false, "'morning'"],
    ["'暖群发言'", 'synthetic', 'lines', false, "'warmup'"],
    ["'她自己出门'", 'synthetic', 'lines', false, "'selfcare'"],
    ["'她自己过日子'", 'synthetic', 'lines', false, "'selfcare'"],
    ["'事件钩子收尾'", 'synthetic', 'lines', false, "'story'"],
  ]) {
    const self = label === "'自发发言'";
    const matches = calls.filter(([call]) => call.includes(self ? '...selfSpeech,' : 'label: ' + label));
    assert.equal(matches.length, 1, label);
    const [plan] = matches[0];
    assert.match(plan, label === "'早安问候'" ? /^planSpokenLines\(body, null, \{/ : /^planSpokenLines\(body, mood, \{/);
    if (self) {
      assert.match(code, /const selfSpeech = \{ label: '自发发言', decision: turnDecision \};[\s\S]{0,1500}?decision: selfSpeech\.decision,[\s\S]{0,150}?planSpokenLines\(body, mood, \{\s*\.\.\.selfSpeech,/);
      assert.doesNotMatch(plan, /\b(?:decision|addressed):/);
    } else assert.match(plan, /decision: turnDecision,/);
    assert.match(plan, label === "'她自己过日子'"
      ? /emojiPolicy: decision\.action === 'heal' \? 'none' : 'library',/ : /emojiPolicy: 'library',/);
    assert.match(plan, /emojiSessionKey: conversationKey,\s*spokenText,/);
    if (tools) assert.match(plan, /\bspokenText,\s*initialSeq: outbound\.seq,/);
    assert.match(plan, /onEmojiPlanned: \(info\) => \{ plannedEmoji = info; \}/);
    // T06：每个入口的固定状态行入口枚举 + 跳过即时落行回调（不把动态 label/事件 ID 带进状态行）。
    assert.ok(plan.includes(`emojiEntry: ${entryExpr},`), `${label}: 固定 emojiEntry 映射缺失`);
    assert.match(plan, /onEmojiOutcome: reportEmojiOutcome,/);
    const start = matches[0].index + plan.length;
    const dispatch = code.slice(start, start + 1800).match(/await sendFinalReplyAfterTools\((\w+), (\w+), \{([^}]*)\}\);/);
    assert.equal(dispatch?.[1], target, label);
    assert.equal(dispatch[2], variable, label);
    assert.match(dispatch[3], tools ? /initialSeq: outbound\.seq,\s*plannedEmoji\b/ : /\bplannedEmoji\b/);
  }
  // T05：网页入口迁到真库 + 会话键 + 展示层语义/记账元数据。
  const web = calls.filter(([call]) => /label,\s*decision: turnDecision,\s*emojiPolicy: 'library'/.test(call));
  assert.equal(web.length, 1, '网页入口应显式 library 且保留入口决策');
  assert.match(web[0][0], /emojiSessionKey: conversationKey,\s*spokenText,\s*onEmojiPlanned: \(info\) => \{ plannedEmoji = info; \}/);
  assert.match(web[0][0], /emojiEntry: 'web',\s*onEmojiOutcome: reportEmojiOutcome,/);
  // 跳过状态行只在 reportEmojiOutcome 里即时落；选中/保留留给发送或保存出口落终态（每轮恰好一行）。
  assert.match(code, /const reportEmojiOutcome = \(outcome\) => \{\s*if \(!outcome \|\| outcome\.result === 'selected'\) return;\s*logDecorationStatus\(outcome, log\);/);
});

test('接线:统一出口只在完整目标行成功后确认，失败、取消、空段均释放在途占用', async () => {
  const source = fs.readFileSync(path.join(ROOT, 'src', 'index.js'), 'utf8');
  const begin = source.indexOf('  async function sendSpokenLines(');
  const end = source.indexOf('  async function applyTypingJitter(', begin);
  assert.ok(begin > 0 && end > begin, '统一出口切片边界');
  const { createRecentLibraryEmoji, decorationStatusSource, logDecorationStatus } = await loadSpokenEmoji();
  for (const mode of ['ok', 'empty', 'partial', 'failed', 'cancelled', 'superseded', 'replaced', 'exception']) {
    const ledger = createRecentLibraryEmoji();
    const events = [];
    const statusLines = [];
    const message = { scene: 'c2c', messageId: 'test' };
    const send = vm.runInNewContext(source.slice(begin, end) + '\nsendFinalReplyAfterTools', {
      MAX_PASSIVE_SEQ: 5,
      log: { warn() {}, info: (line) => statusLines.push(line) },
      describeError: () => 'fixture',
      decorationStatusSource, logDecorationStatus,
      emojiLedger: { reserve(key, glyph) {
        events.push('reserve');
        const finish = ledger.reserve(key, glyph);
        return (ok) => { events.push(ok ? 'confirm' : 'release'); return finish(ok); };
      } },
      spokenLineGap: async () => { if (mode === 'exception') throw new Error('gap'); },
      sendChunked: async (msg, line, { plannedGlyph, onChunkSent }) => {
        if (!plannedGlyph) { onChunkSent(line); return { sent: 1, complete: true, deliveredGlyph: joy.glyph }; }
        events.push('send');
        if (mode === 'failed') throw new Error('fixture');
        if (mode === 'empty') return undefined;
        onChunkSent('目标');
        if (mode === 'cancelled') msg.__floorCancelled = () => true;
        return { sent: 1, complete: mode !== 'partial', deliveredGlyph: mode === 'replaced' ? null : plannedGlyph };
      },
    });
    const pending = send(message, ['前句', '目标' + joy.glyph], {
      plannedEmoji: {
        sessionKey: 'fixture', glyph: joy.glyph, lineIndex: 1,
        kind: 'emoji', source: 'auto', reason: 'emoji_selected', entry: 'at',
      },
      superseded: () => mode === 'superseded',
    });
    assert.deepEqual(ledger.recent('fixture'), [], mode);
    if (mode === 'exception') await assert.rejects(pending, /gap/);
    else await pending;
    const expected = mode === 'exception' ? ['reserve'] : ['reserve', 'send'];
    if (mode === 'ok') expected.push('confirm');
    assert.deepEqual(events, [...expected, 'release'], mode);
    assert.deepEqual(ledger.recent('fixture'), mode === 'ok' ? [joy.glyph] : [], mode);
    assert.deepEqual(ledger.recentForSelection('fixture'), ledger.recent('fixture'), mode);
    assert.equal('__onSpokenLineDelivered' in message, false, mode);
    // T06：每轮恰好一行终态状态行；选中但目标行未真正送达必须可区分（failed + 固定原因，count=0）。
    const expectedLine = mode === 'ok'
      ? `[emoji] entry=at result=delivered reason=emoji_selected count=1 source=auto`
      : `[emoji] entry=at result=failed reason=${['cancelled', 'superseded'].includes(mode) ? 'cancelled' : 'send_failed'} count=0 source=auto`;
    assert.deepEqual(statusLines, [expectedLine], `${mode}: 状态行唯一且固定枚举`);
  }
  // 日志写失败/抛错绝不能打断发送或记账。
  const ledger = createRecentLibraryEmoji();
  const events = [];
  const sendWithDeadLog = vm.runInNewContext(source.slice(begin, end) + '\nsendFinalReplyAfterTools', {
    MAX_PASSIVE_SEQ: 5,
    log: { warn() {}, info() { throw new Error('log sink down'); } },
    describeError: () => 'fixture',
    decorationStatusSource, logDecorationStatus,
    emojiLedger: { reserve(key, glyph) {
      events.push('reserve');
      const finish = ledger.reserve(key, glyph);
      return (ok) => { events.push(ok ? 'confirm' : 'release'); return finish(ok); };
    } },
    spokenLineGap: async () => {},
    sendChunked: async (msg, line, { plannedGlyph, onChunkSent }) => {
      if (!plannedGlyph) { onChunkSent(line); return { sent: 1, complete: true, deliveredGlyph: joy.glyph }; }
      events.push('send');
      onChunkSent('目标');
      return { sent: 1, complete: true, deliveredGlyph: plannedGlyph };
    },
  });
  const message = { scene: 'c2c', messageId: 'test' };
  assert.equal(await sendWithDeadLog(message, ['前句', '目标' + joy.glyph], {
    plannedEmoji: {
      sessionKey: 'fixture', glyph: joy.glyph, lineIndex: 1,
      kind: 'emoji', source: 'auto', reason: 'emoji_selected', entry: 'at',
    },
  }), 2, '状态行写入抛错不打断发送');
  assert.deepEqual(events, ['reserve', 'send', 'confirm', 'release']);
  assert.deepEqual(ledger.recent('fixture'), [joy.glyph], '状态行写入抛错不影响送达记账');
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
