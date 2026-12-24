/**
 * T05 展示层判据：模型自写 Emoji/颜文字与自动附加走同一准入。
 *
 * 覆盖：受保护区域、功能/语义符号、获准颜文字优先、自写 Emoji 唯一句尾准入、
 * 多枚/非句尾/未获准移除且不补抽、不产生空段/独立装饰泡、|D| ≤ 1 且两类互斥、
 * 自动路径回归、对账只按已知装饰元数据允许差异（不全局忽略 Emoji）。
 *
 * 只用合成夹具；不读真实聊天/日志/角色卡/世界书/生产库；不联网。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DECORATION_REASONS,
  admitWrittenEmoji,
  decideTurnDecoration,
  decorationRanges,
  displayDecorationRanges,
  planDisplayDecoration,
  protectedRanges,
  suppressWrittenDecorations,
} from '../src/spoken-emoji.js';
import { splitSpokenLines } from '../src/mood.js';
import { createTurnDecision } from '../src/turn-policy.js';
import { turnPolicyFor } from '../src/serious.js';
import { matchOutbound } from '../src/transcript.js';

const FACE = '(￣ω￣;)';
const OTHER_FACE = '(・ω・)';
const tone = { purpose: 'tone', requiresTopic: false, forbidden: [] };
const EMOJI = [
  { id: 'joy-a', glyph: '😂', sendable: true, affect: 'joy', usages: [tone] },
  { id: 'joy-b', glyph: '😄', sendable: true, affect: 'joy', usages: [tone] },
  { id: 'sad-a', glyph: '😢', sendable: true, affect: 'sadness', usages: [tone] },
];
const snapshot = { entries: EMOJI };
const decisionFor = (content = '在吗', options = {}) => createTurnDecision(
  { content }, { seriousPolicy: turnPolicyFor(content, options) },
);
const chat = decisionFor('在吗');
const split = (value) => splitSpokenLines(value, { maxChars: 60, maxLines: 5 });
const base = (extra = {}) => ({
  decision: chat, moodDecision: null, snapshot, chance: 1, random: () => 0, recent: [],
  maxChars: 60, platformMaxChars: 1500, split, ...extra,
});
const plan = (text, extra = {}) => planDisplayDecoration({ ...base(extra), text });

function assertInvariant(result, label) {
  const displayText = result.displayLines.join('\n');
  assert.equal(result.displayLines.length, result.semanticLines.length, `${label}: 展示/语义行数对齐`);
  assert.ok(result.displayLines.every((line) => String(line).trim() !== ''), `${label}: 不产生空段`);
  assert.ok(result.semanticLines.every((line) => String(line).trim() !== ''), `${label}: 语义不产生空段`);
  const ranges = displayDecorationRanges(displayText);
  const total = ranges.emoji.length + ranges.kaomoji.length;
  assert.ok(total <= 1, `${label}: |D|=${total} 必须 ≤ 1（${JSON.stringify(result.displayLines)}）`);
  if (total === 1) {
    assert.notEqual(result.kind, 'none', `${label}: 有装饰时 kind 不能是 none`);
    assert.ok(result.decoration, `${label}: 有装饰时必须有元数据`);
    if (result.kind === 'emoji') {
      assert.equal(ranges.emoji.length, 1, `${label}: 只属于 Emoji`);
      assert.equal(ranges.kaomoji.length, 0, `${label}: 不同时出现颜文字`);
      assert.equal(displayText.slice(ranges.emoji[0].start, ranges.emoji[0].end), result.decoration.glyph, `${label}: glyph 与展示一致`);
    } else {
      assert.equal(result.kind, 'kaomoji', `${label}: kind 只能是 emoji/kaomoji`);
      assert.equal(ranges.kaomoji.length, 1, `${label}: 只属于颜文字`);
      assert.equal(ranges.emoji.length, 0, `${label}: 不同时出现 Emoji`);
      assert.equal(displayText.slice(ranges.kaomoji[0].start, ranges.kaomoji[0].end), result.decoration.glyph, `${label}: glyph 与展示一致`);
    }
  } else {
    assert.equal(result.kind, 'none', `${label}: 无装饰时 kind=none`);
    assert.equal(result.decoration, null, `${label}: 无装饰时无元数据`);
  }
  // 不出现只含一枚可选装饰的独立泡（标点+装饰也不算；功能/受保护符号不算 D）。
  for (const line of result.displayLines) {
    const one = displayDecorationRanges(line);
    if (one.emoji.length + one.kaomoji.length !== 1) continue;
    const range = one.emoji[0] ?? one.kaomoji[0];
    const rest = `${line.slice(0, range.start)}${line.slice(range.end)}`
      .replace(/[\s。！？!?；;，,、…~～.]/gu, '');
    assert.ok(rest.length > 0, `${label}: 独立装饰泡 ${JSON.stringify(line)}`);
  }
}

const cases = [];
const test = (name, run) => cases.push([name, run]);

// ---------------------------------------------------------------------------
// 1) 受保护区域与功能符号
// ---------------------------------------------------------------------------
test('保护区域：代码/行内代码/URL/引用块/成对引号原样保留；普通括号动作与【补充】不误保护', () => {
  const text = [
    '笑死，看 `😂` 和 https://example.invalid/a😂 。',
    '```js',
    'foo(1, 2); // 😂',
    '```',
    '> 引用里的😂',
    '＞ 全角引用😂',
    '【引用材料】',
    '原文😂',
    '【引用结束】',
    '【引用材料 https://example.invalid/q 】',
    '[引用] 行内引用😂',
    '她说“😂太逗了”和「(￣ω￣;)」以及『😂』',
    '（把帽檐往下压了压）',
    '【补充说明】',
  ].join('\n');
  const ranges = protectedRanges(text);
  const kinds = new Set(ranges.map((range) => range.kind));
  for (const kind of ['code', 'url', 'quote', 'verbatim']) assert.ok(kinds.has(kind), `缺少保护类型 ${kind}`);
  const covered = (needle) => {
    const at = text.indexOf(needle);
    assert.ok(at >= 0, needle);
    return ranges.some((range) => range.start <= at && range.end >= at + needle.length);
  };
  for (const needle of ['`😂`', 'https://example.invalid/a😂', 'foo(1, 2); // 😂', '> 引用里的😂', '＞ 全角引用😂',
    '【引用材料】\n原文😂\n【引用结束】', '【引用材料 https://example.invalid/q 】', '[引用] 行内引用😂',
    '“😂太逗了”', '「(￣ω￣;)」', '『😂』']) {
    assert.ok(covered(needle), `应受保护：${needle}`);
  }
  for (const needle of ['（把帽檐往下压了压）', '【补充说明】']) {
    const at = text.indexOf(needle);
    assert.equal(ranges.some((range) => range.start < at + needle.length && range.end > at), false, `不应保护：${needle}`);
  }
  // 未闭合引号/围栏：保守保护到文末。
  assert.ok(protectedRanges('她说“笑死😂').some((range) => range.kind === 'verbatim' && range.end === '她说“笑死😂'.length));
  assert.ok(protectedRanges('看：\n```js\nfoo("😂")\n').some((range) => range.kind === 'code' && range.end === '看：\n```js\nfoo("😂")\n'.length));
  // 行首 > 才算引用；正文中间的 > 不保护。
  assert.equal(protectedRanges('1 > 0 笑死😂').some((range) => range.kind === 'quote'), false);
});

test('功能/语义符号保护：告警、勾选、方向、键帽、旗帜不计入 D；表情面仍算装饰候选', () => {
  for (const glyph of ['⚠️', '✅', '❌', '➡️', '1️⃣', '🇨🇳', '⏰', '🔴']) {
    const text = `提示${glyph}结束`;
    const ranges = displayDecorationRanges(text);
    assert.equal(ranges.emoji.length + ranges.kaomoji.length, 0, `${glyph} 应作为功能/语义符号保护`);
    const result = plan(text);
    assert.equal(result.kind, 'none', glyph);
    assert.equal(result.displayLines.join(''), text, `${glyph} 原样保留`);
    assertInvariant(result, `功能符号 ${glyph}`);
  }
  for (const glyph of ['😂', '😢', '❤️', '✨', '🛫']) {
    const ranges = displayDecorationRanges(`笑死${glyph}`);
    assert.equal(ranges.emoji.length, 1, `${glyph} 应算可选装饰候选`);
  }
});

// ---------------------------------------------------------------------------
// 2) 自写 Emoji：同一准入
// ---------------------------------------------------------------------------
test('自写 Emoji：唯一句尾且准入通过 → 保留原位置、不再追加；语义文本剥离；只掷一次概率', () => {
  let draws = 0;
  const result = plan('笑死，这也太逗了 😂。', { random: () => { draws += 1; return 0; } });
  assert.equal(result.kind, 'emoji');
  assert.equal(result.reason, 'written_emoji_admitted');
  assert.equal(result.decoration.glyph, '😂');
  assert.equal(result.decoration.modelWritten, true);
  assert.equal(result.decoration.source, 'written');
  assert.equal(result.decoration.id, 'joy-a');
  assert.equal(result.decoration.affect, 'joy');
  assert.deepEqual(result.displayLines, ['笑死，这也太逗了 😂']);
  assert.deepEqual(result.semanticLines, ['笑死，这也太逗了']);
  assert.equal(result.lineIndex, 0);
  assert.equal(draws, 1, '自写只做概率检查，不另抽字形');
  assertInvariant(result, '自写获准');
  // 无空格 / 句末标点在 Emoji 前 / 独立成行：都不产生独立装饰泡。
  for (const [text, display, semantic] of [
    ['笑死😂。', ['笑死😂'], ['笑死']],
    ['笑死😂！', ['笑死😂！'], ['笑死！']],
    ['笑死。\n😂', ['笑死😂'], ['笑死']],
    ['好耶。你几点到？😂', ['好耶', '你几点到？😂'], ['好耶', '你几点到？']],
  ]) {
    const one = plan(text);
    assert.equal(one.kind, 'emoji', text);
    assert.deepEqual(one.displayLines, display, text);
    assert.deepEqual(one.semanticLines, semantic, text);
    assertInvariant(one, text);
  }
});

test('自写 Emoji：未获准（affect/场景/概率/库/候选/recent/整轮闸门）→ 移除且不补抽', () => {
  const reject = (text, extra, rejectReason) => {
    const result = plan(text, { random: () => 0, ...extra });
    assert.equal(result.kind, 'none', `${text} ${JSON.stringify(extra)}`);
    assert.equal(result.reason, 'written_emoji_rejected', `${text} ${JSON.stringify(extra)}`);
    assert.equal(result.rejectReason, rejectReason, `${text} ${JSON.stringify(extra)}`);
    assert.equal(result.decoration, null);
    assert.equal(result.displayLines.join(''), text.replace(/\s*\p{RGI_Emoji}\s*[。！!]?$/v, '').replace(/[。！!]$/u, ''), `${text}: 只移除装饰`);
    assert.equal(displayDecorationRanges(result.displayLines.join('')).emoji.length, 0, `${text}: 不补抽`);
    assertInvariant(result, `拒绝 ${text}`);
  };
  reject('今天天气不错 😂。', {}, 'tone_none');
  reject('呜呜 😂。', {}, 'affect_mismatch');
  reject('笑死 😂。', { chance: 0 }, 'chance_missed');
  reject('笑死 😂。', { chance: 0.5, random: () => 0.9 }, 'chance_missed');
  reject('笑死 😂。', { libraryEnabled: false }, 'library_off');
  reject('笑死 😂。', { snapshot: null }, 'library_unavailable');
  reject('笑死 😂。', { snapshot: { entries: [] } }, 'candidate_empty');
  reject('笑死 😂。', { recent: ['😂'] }, 'recent');
  reject('笑死 🛫。', {}, 'candidate_empty');
  reject('笑死 😂。', { decision: decisionFor('我住院了') }, 'serious_hit');
  reject('笑死 😂。', { decision: decisionFor('帮我分析线程池死锁，给复现和修复步骤') }, 'mode_not_chat');
  reject('笑死 😂。', { style: { emoji: { enabled: false } } }, 'style_disabled');
  reject('笑死 😂。', { moodDecision: undefined }, 'mood_gate_closed');
  // 全部候选都在 recent 时软复用（与自动路径同一规则）。
  const soft = plan('笑死 😂。', { recent: ['😂', '😄'] });
  assert.equal(soft.kind, 'emoji');
  assert.equal(soft.decoration.glyph, '😂');
  // 只写一枚未入库 Emoji：移除后不追加替代。
  const unknown = plan('笑死 🛫。');
  assert.equal(unknown.reason, 'written_emoji_rejected');
  assert.equal(unknown.rejectReason, 'candidate_empty');
  assert.deepEqual(unknown.displayLines, ['笑死']);
});

test('自写 Emoji：多枚/非句尾/只有装饰 → 移除且不补抽，不空段、不独立泡', () => {
  for (const [text, display, reason] of [
    ['笑死😂😂。', ['笑死'], 'written_multi_removed'],
    ['笑死😂 好耶😄', ['笑死 好耶'], 'written_multi_removed'],
    ['今天😂真开心', ['今天😂真开心'], 'body_blocked'],
    ['笑死😂。明天见😄。', ['笑死', '明天见'], 'written_multi_removed'],
    ['😂', [], 'written_emoji_rejected'],
    ['😂。', [], 'written_emoji_rejected'],
  ]) {
    const result = plan(text);
    assert.equal(result.kind, 'none', text);
    assert.equal(result.reason, reason, text);
    assert.deepEqual(result.displayLines, display, text);
    assert.deepEqual(result.semanticLines, display, text);
    assert.equal(displayDecorationRanges(result.displayLines.join('')).emoji.length, 0, `${text}: 不出现第二枚`);
    assertInvariant(result, text);
  }
});

// ---------------------------------------------------------------------------
// 3) 颜文字：获准优先、未获准移除、重复只留第一枚
// ---------------------------------------------------------------------------
test('获准颜文字：保留第一枚、移除 Emoji 与其他颜文字；语义文本剥离；不追加 Emoji', () => {
  const mood = { kaomoji: FACE };
  for (const [text, display, semantic] of [
    ['笑死，这也太逗了 (￣ω￣;)。', ['笑死，这也太逗了 (￣ω￣;)'], ['笑死，这也太逗了']],
    ['笑死😂(￣ω￣;)。', ['笑死(￣ω￣;)'], ['笑死']],
    ['笑死😂，好耶(￣ω￣;)。', ['笑死，好耶(￣ω￣;)'], ['笑死，好耶']],
    ['笑死(￣ω￣;)。好耶(￣ω￣;)。', ['笑死(￣ω￣;)', '好耶'], ['笑死', '好耶']],
    ['笑死(・ω・)好耶(￣ω￣;)。', ['笑死好耶(￣ω￣;)'], ['笑死好耶']],
    ['好耶。你几点到？(￣ω￣;)。', ['好耶', '你几点到？(￣ω￣;)'], ['好耶', '你几点到？']],
    ['好耶，你几点到(￣ω￣;)？', ['好耶，你几点到(￣ω￣;)？'], ['好耶，你几点到？']],
    ['(￣ω￣;)好耶', ['(￣ω￣;)好耶'], ['好耶']],
  ]) {
    const result = plan(text, { moodDecision: mood });
    assert.equal(result.kind, 'kaomoji', text);
    assert.equal(result.reason, 'kaomoji_present', text);
    assert.equal(result.decoration.glyph, FACE, text);
    assert.equal(result.decoration.modelWritten, true, text);
    assert.deepEqual(result.displayLines, display, text);
    assert.deepEqual(result.semanticLines, semantic, text);
    assertInvariant(result, `获准颜文字 ${text}`);
  }
  // 获准颜文字不写 Emoji recent；不调用自动路径的随机数。
  let draws = 0;
  const one = plan('笑死(￣ω￣;)。', { moodDecision: mood, random: () => { draws += 1; return 0; } });
  assert.equal(one.kind, 'kaomoji');
  assert.equal(draws, 0, '获准颜文字占槽后不掷 Emoji 概率');
});

test('未获准颜文字：普通聊天明确装饰移除且不补抽；只有颜文字/只有获准颜文字不产生独立泡', () => {
  for (const [text, display, reason] of [
    ['笑死，这也太逗了 (￣ω￣;)。', ['笑死，这也太逗了'], 'written_kaomoji_removed'],
    ['(・ω・)', [], 'written_kaomoji_removed'],
    ['笑死(・ω・)。好耶', ['笑死', '好耶'], 'written_kaomoji_removed'],
    ['笑死(・ω・)好耶(・ω・)', ['笑死好耶'], 'written_multi_removed'],
  ]) {
    const result = plan(text);
    assert.equal(result.kind, 'none', text);
    assert.equal(result.reason, reason, text);
    assert.deepEqual(result.displayLines, display, text);
    assert.deepEqual(result.semanticLines, display, text);
    assert.equal(displayDecorationRanges(result.displayLines.join('')).kaomoji.length, 0, `${text}: 不补抽`);
    assertInvariant(result, `未获准颜文字 ${text}`);
  }
  // 只有获准颜文字一条：不制造独立装饰泡（丢弃，不发送）。
  const only = plan('(￣ω￣;)', { moodDecision: { kaomoji: FACE } });
  assert.equal(only.kind, 'none');
  assert.equal(only.reason, 'written_kaomoji_removed');
  assert.deepEqual(only.displayLines, []);
  assert.deepEqual(only.semanticLines, []);
  assertInvariant(only, '只有获准颜文字');
  // 整轮闸门关闭时获准颜文字也失效（严肃/风格/模式）。
  for (const [extra, label] of [
    [{ decision: decisionFor('我住院了') }, 'serious'],
    [{ style: { emoji: { enabled: false } } }, 'style'],
    [{ decision: decisionFor('帮我分析线程池死锁，给复现和修复步骤') }, 'task'],
  ]) {
    const result = plan('笑死(￣ω￣;)。', { moodDecision: { kaomoji: FACE }, ...extra });
    assert.equal(result.kind, 'none', label);
    assert.equal(result.reason, 'written_kaomoji_removed', label);
    assert.deepEqual(result.displayLines, ['笑死'], label);
    assertInvariant(result, `闸门关闭 ${label}`);
  }
});

// ---------------------------------------------------------------------------
// 4) 受保护内容 / 功能符号与装饰共存
// ---------------------------------------------------------------------------
test('保护区域内的 Emoji/颜文字原样保留且不计入 D；不追加、不误删', () => {
  const texts = [
    '笑死，看这段：\n```js\nfoo(1, 2); // 😂\n```\n就这样。',
    '笑死，用 `😂` 就行。',
    '笑死，详情看 https://example.invalid/a😂 。',
    '> 笑死😂\n> 这也太逗了',
    '笑死。\n【引用材料】\n原文😂\n【引用结束】',
    '她说“😂太逗了”然后笑死。',
    '笑死「(￣ω￣;)」',
    '笑死。\n```js\nconst x = "😂";\n```',
  ];
  for (const text of texts) {
    const result = plan(text);
    assert.equal(result.kind, 'none', text);
    assert.equal(result.decoration, null, text);
    assert.equal(displayDecorationRanges(result.displayLines.join('\n')).emoji.length
      + displayDecorationRanges(result.displayLines.join('\n')).kaomoji.length, 0, `${text}: 受保护字形不计入 D`);
    assert.ok(result.displayLines.join('\n').includes('😂') || result.displayLines.join('\n').includes('(￣ω￣;)'), `${text}: 受保护字形原样保留`);
    assertInvariant(result, `保护 ${text}`);
  }
  // 受保护内容 + 句尾自写获准 Emoji：受保护内容保留，句尾 Emoji 走准入。
  const mixed = plan('看 `😂` 和 https://example.invalid/a😂 ，笑死😂。');
  assert.equal(mixed.kind, 'none', '正文含代码/URL 时自写 Emoji 也按同一正文闸拒绝');
  assert.equal(mixed.reason, 'written_emoji_rejected');
  assert.equal(mixed.rejectReason, 'body_blocked');
  assert.ok(mixed.displayLines.join('\n').includes('`😂`'));
  assert.ok(mixed.displayLines.join('\n').includes('https://example.invalid/a😂'));
  assert.equal(mixed.displayLines.join('\n').endsWith('😂'), false, '句尾未获准 Emoji 被移除');
  assertInvariant(mixed, '保护+句尾');
  // 引文/引用块不含装饰时，句尾自写 Emoji 仍可准入；受保护内容不删。
  const quoted = plan('她说“太逗了”笑死😂。');
  assert.equal(quoted.kind, 'emoji');
  assert.equal(quoted.decoration.glyph, '😂');
  assert.ok(quoted.displayLines.join('\n').includes('“太逗了”'));
  assertInvariant(quoted, '引文+句尾');
  // 功能符号 + 句尾自写 Emoji：功能符号保留，但正文已有 RGI 时同一准入拒绝第二枚。
  const warned = plan('⚠️ 注意安全，笑死😂。');
  assert.equal(warned.kind, 'none');
  assert.equal(warned.reason, 'written_emoji_rejected');
  assert.equal(warned.rejectReason, 'body_has_decoration');
  assert.ok(warned.displayLines.join('\n').includes('⚠️ 注意安全'));
  assert.equal(warned.displayLines.join('\n').endsWith('😂'), false);
  assertInvariant(warned, '功能符号+句尾');
});

// ---------------------------------------------------------------------------
// 5) 自动路径回归 + 拆条关闭
// ---------------------------------------------------------------------------
test('无自写装饰时自动路径与 T02/T03/T04 同口径；含受保护区域不追加', () => {
  const auto = plan('笑死。好耶。');
  assert.equal(auto.kind, 'emoji');
  assert.equal(auto.reason, 'emoji_selected');
  assert.equal(auto.source, 'auto');
  assert.equal(auto.decoration.modelWritten, false);
  assert.equal(auto.decoration.glyph, '😂');
  assert.deepEqual(auto.displayLines, ['笑死', '好耶😂']);
  assert.deepEqual(auto.semanticLines, ['笑死', '好耶']);
  assert.equal(auto.lineIndex, 1);
  assertInvariant(auto, '自动');
  // 自动选择同样遵守 recent。
  const second = plan('笑死。好耶。', { recent: ['😂'] });
  assert.equal(second.decoration.glyph, '😄');
  // 语气不明/歧义/概率未中/库关：与 T02 原因码一致。
  assert.equal(plan('今天天气不错').reason, 'tone_none');
  assert.equal(plan('笑死，我真的气死。').reason, 'tone_ambiguous');
  assert.equal(plan('笑死。', { chance: 0 }).reason, 'chance_missed');
  assert.equal(plan('笑死。', { libraryEnabled: false }).reason, 'library_off');
  // 受保护区域存在时不自动追加（引文/引用块/功能符号都不作为落点）。
  for (const text of ['笑死，“哈哈”。', '笑死。\n【引用材料】\n原文\n【引用结束】', '笑死。\n> 引用', '笑死，用 `x` 就行。', '笑死，看 https://example.invalid/a 。']) {
    const result = plan(text);
    assert.equal(result.kind, 'none', text);
    assert.equal(result.reason, 'body_blocked', text);
    assert.equal(displayDecorationRanges(result.displayLines.join('\n')).emoji.length, 0, text);
    assertInvariant(result, `自动阻断 ${text}`);
  }
  // 拆条关闭（纯文字包）：不自动追加；无装饰时原样整条。
  const single = (value) => (String(value ?? '').trim() === '' ? [] : [String(value)]);
  const off = plan('笑死。好耶。', { auto: false, split: single });
  assert.equal(off.kind, 'none');
  assert.equal(off.reason, null);
  assert.deepEqual(off.displayLines, ['笑死。好耶。']);
  assert.deepEqual(off.semanticLines, ['笑死。好耶。']);
  // 拆条关闭时自写未获准 Emoji 仍被抑制；获准 Emoji 保留原标点顺序。
  const offReject = plan('今天天气不错 😂。', { auto: false, split: single });
  assert.equal(offReject.kind, 'none');
  assert.equal(offReject.reason, 'written_emoji_rejected');
  assert.deepEqual(offReject.displayLines, ['今天天气不错。']);
  const offAdmit = plan('笑死😂。', { auto: false, split: single });
  assert.equal(offAdmit.kind, 'emoji');
  assert.deepEqual(offAdmit.displayLines, ['笑死😂。']);
  assert.deepEqual(offAdmit.semanticLines, ['笑死。']);
  assertInvariant(offAdmit, '拆条关闭自写');
});

// ---------------------------------------------------------------------------
// 6) 不变量批量 + 元数据/原因码
// ---------------------------------------------------------------------------
test('不变量批量：|D| ≤ 1、两类互斥、kind/glyph 与展示一致、无空段/独立装饰泡', () => {
  const faceMoods = [null, { kaomoji: FACE }];
  const texts = [
    '今天天气不错，我们去操场走走吧。',
    '笑死，这也太逗了。第二句在这里。',
    '笑死😂。', '笑死😂😂。', '笑死😂😄。', '笑死😂 好耶😄', '今天😂真开心', '😂', '😂。',
    '笑死，这也太逗了 😂。', '笑死，这也太逗了 (￣ω￣;)。', '笑死(￣ω￣;)。', '笑死(・ω・)。',
    '笑死😂(￣ω￣;)。', '笑死(￣ω￣;)😂。', '笑死(￣ω￣;)。好耶(￣ω￣;)。', '好耶。你几点到？(￣ω￣;)。',
    '好耶。你几点到？😂', '笑死。\n😂', '笑死。\n(￣ω￣;)', '笑死。\n(・ω・)', '笑死。\n😂。',
    '笑死，看 `😂` 和 https://example.invalid/a😂 。', '笑死，看这段：\n```js\nfoo(1, 2); // 😂\n```\n就这样。',
    '> 笑死😂\n> 这也太逗了', '笑死。\n【引用材料】\n原文😂\n【引用结束】', '她说“😂太逗了”然后笑死。',
    '笑死「(￣ω￣;)」', '⚠️ 注意安全', '笑死😂。⚠️ 注意', '⚠️ 注意，笑死😂。', '1️⃣ 先做这个', '🇨🇳 加油',
    '笑死。\n😂\n下一句', '好耶。\n(￣ω￣;)\n下一句', '笑死(￣ω￣;)。\n(￣ω￣;)好耶',
  ];
  for (const moodDecision of faceMoods) {
    for (const text of texts) {
      const result = plan(text, { moodDecision });
      assertInvariant(result, `${moodDecision ? 'mood' : 'plain'} ${JSON.stringify(text)}`);
    }
  }
  for (const code of ['written_emoji_admitted', 'written_emoji_rejected', 'written_kaomoji_removed',
    'written_nonfinal_removed', 'written_multi_removed']) {
    assert.ok(DECORATION_REASONS.includes(code), `DECORATION_REASONS 缺少 ${code}`);
  }
});

// ---------------------------------------------------------------------------
// 7) 对账：默认严格；只按已知装饰元数据允许差异，不全局忽略 Emoji
// ---------------------------------------------------------------------------
test('对账：默认严格（装饰差异不掩盖）；仅按已知装饰元数据允许本轮差异，真实丢字仍红', () => {
  const at = 1_000_000;
  const event = (text) => [{ role: 'her', at, text }];
  const row = (text) => [{ at, text }];
  // 默认：任何差异都 same=false —— 不全局忽略 Emoji。
  for (const [written, sent] of [
    ['笑死😂', '笑死'], ['笑死', '笑死😂'], ['笑死😄', '笑死'], ['笑死😂', '笑死😄'],
    ['笑死', '笑死'], ['笑死😂', '笑死😂'],
  ]) {
    const matched = matchOutbound(event(written), row(sent)).get(0);
    assert.equal(matched.same, written === sent, `${written} vs ${sent}`);
  }
  // 已知本轮装饰元数据：只允许列出的确切字形差异。
  const known = (meta) => new Map([[0, meta]]);
  assert.equal(matchOutbound(event('笑死😂'), row('笑死'), { knownDecorations: known({ removed: [{ start: 2, end: 4, glyph: '😂' }] }) }).get(0).same, true,
    '已知移除的装饰允许差异');
  assert.equal(matchOutbound(event('笑死'), row('笑死😂'), { knownDecorations: known({ appended: [{ start: 2, end: 4, glyph: '😂' }] }) }).get(0).same, true,
    '已知追加的装饰允许差异');
  assert.equal(matchOutbound(event('笑死😂'), row('笑死'), { knownDecorations: known({ removed: ['😄'] }) }).get(0).same, false,
    '元数据没列出的 Emoji 丢失仍必须报不同');
  assert.equal(matchOutbound(event('笑死😂'), row('笑死'), { knownDecorations: known({ removed: [{ start: 2, end: 4, glyph: '😂' }] }) }).get(0).same, true);
  assert.equal(matchOutbound(event('笑死😂'), row('笑'), { knownDecorations: known({ removed: [{ start: 2, end: 4, glyph: '😂' }] }) }).get(0).same, false,
    '真实丢字不能被装饰元数据掩盖');
  assert.equal(matchOutbound(event('笑死😂'), row('笑死😄'), { knownDecorations: known({ removed: [{ start: 2, end: 4, glyph: '😂' }] }) }).get(0).same, false,
    '换成别的 Emoji 仍必须报不同');
  assert.equal(matchOutbound(event('笑死😂'), row('笑死'), { knownDecorations: known({ removed: [{ start: 2, end: 4, glyph: '😂' }] }) }).get(0).same, true);
  // 已知元数据只作用于对应事件下标。
  const two = matchOutbound(
    [{ role: 'her', at, text: '笑死😂' }, { role: 'her', at: at + 120_000, text: '好耶😂' }],
    [{ at, text: '笑死' }, { at: at + 120_000, text: '好耶' }],
    { knownDecorations: new Map([[0, { removed: [{ start: 2, end: 4, glyph: '😂' }] }]]) },
  );
  assert.equal(two.get(0).same, true);
  assert.equal(two.get(1).same, false, '未给元数据的另一轮仍严格');
});

for (const text of [
  '🍎和🍌你选哪个？', '我选🍎，你选🍌', '🍎、🍌', '🍎 🍌', '🍎 苹果\n🍌 香蕉',
  '笑死 🍎 是水果', '今天 😂 真开心', '笑死(...)', '笑死（ω＞α）', "笑死 '(^_^)😂'",
  '结论（x＞0）', '（ω 是角速度）', '笑死（x＞0）', '笑死（ω 是角速度）',
  '笑死 https://example.invalid/中文😂?图=😄&a=1;b=2', '看 `a;  b 😂` 再说',
  '笑死\n```js\na;  b 😂\n\nc(^_^)\n```', '> 笑死;  😂\n> (^_^)',
  '“笑死;  😂\n 「(^_^)」”', '【引用材料】\n笑死;  😂\n【引用结束】', '✅ 笑死;  ⚠️',
]) {
  test('T07F 内容与保护区逐字保留 ' + text.slice(0, 12), () => {
    const out = plan(text);
    assert.equal(out.displayLines.join('\n'), text);
    assert.deepEqual(out.displayLines, out.semanticLines);
    assert.equal(out.kind, 'none');
  });
}

for (const text of ['笑死😂✨', '笑死😂 😄', '笑死(^_^)😂', '笑死(・😂ω・)(・😄ω・)', '笑死(^😂_^)', '笑死(・(^_^)ω・)', '笑死(T_T)😄']) {
  test('T07F 混写不能产生新颜文字 ' + text, () => {
    const out = plan(text);
    assert.deepEqual(out.displayLines, ['笑死']);
    assert.deepEqual(out.semanticLines, ['笑死']);
    assert.equal(out.kind, 'none');
  });
}
test('T07F 代码内的引号不影响外部装饰位置', () => {
  assert.deepEqual(plan('看 `a=";  😂` 笑死😂').displayLines, ['看 `a=";  😂` 笑死']);
});
test('T07F 并列内容不能掩盖独立句尾装饰，空格不能绕过混写互斥', () => {
  for (const [text, expected] of [
    ['🍎和🍌你选哪个？笑死😂', '🍎和🍌你选哪个？笑死'],
    ['我选🍎，你选🍌。笑死😂 (^_^)', '我选🍎，你选🍌。笑死'],
    ['笑死😂 (^_^)', '笑死'],
    ['笑死😂  (・ω・)', '笑死'],
  ]) assert.deepEqual(plan(text, { suppress: true }).displayLines, [expected]);
  const kept = plan('笑死😂 (^_^)', { moodDecision: { kaomoji: '(^_^)' } });
  assert.deepEqual(kept.displayLines, ['笑死 (^_^)']);
  assert.deepEqual(kept.semanticLines, ['笑死']);
  assert.equal(kept.kind, 'kaomoji');
});
test('T07F ASCII 获准通道与未获准通道共用一个额度', () => {
  const out = plan('笑死(^_^)😂', { moodDecision: { kaomoji: '(^_^)' } });
  assert.deepEqual(out.displayLines, ['笑死(^_^)']);
  assert.deepEqual(out.semanticLines, ['笑死']);
  assert.equal(out.kind, 'kaomoji');
});
test('T07F 不能用任意字符串、引文同字形或不精确位置掩盖丢字', () => {
  const same = (text, sent, removed) => matchOutbound([{ role: 'her', at: 100, text }], [{ at: 100, text: sent }],
    { knownDecorations: [{ removed }] }).get(0).same;
  assert.equal(same('笑死😂。“😂”', '笑死。“😂”', [{ start: 2, end: 4, glyph: '😂' }]), true);
  assert.equal(same('笑死😂。“😂”', '笑死😂。“”', [{ start: 6, end: 8, glyph: '😂' }]), false);
  assert.equal(same('笑死😂。“😂”', '笑死😂。“”', ['😂'] /* 裸字形无效 */), false);
  assert.equal(same('笑死', '笑', ['死']), false);
  assert.equal(same('笑死', '笑', [{ start: 1, end: 2, glyph: '死' }]), false);
  assert.equal(same('笑死😂', '笑死', [{ start: 2, end: 3, glyph: '😂' }]), false);
});

// 字面预期独立于生产分类器。即使有语气词，正文中的对象仍要保留。
for (const text of [
  '我选🍎，你呢？', '点🔔，就能打开通知。', '我选🍎', '点击🔔。', '我选🍎。笑死', '笑死，我选🍎',
  '好耶，点🔔，就能打开通知。', '钥匙是🔑', '最小值（0.0）不能再低了。', '（0.0）',
  '点击👍，就能完成点赞。', '选择❤️，关闭收藏。', '图标是🔥', '我选✨', '点击🤝，选择好友。', '按钮是🙏',
  '笑死（＞＝＜）', '笑死（０＋０）', '笑死（0÷0）', '笑死（0＜0）',
  '笑死（0.0）', '笑死（0-0）', '笑死（０．０）', '笑死（2×3÷4）', '笑死（1.2+0.3）',
  '笑死（x-x）', '笑死（ω+ω）', '笑死（0^0）', '笑死(⊙﹏?)',
]) {
  test('T07G R2 内容与疑似脸保留且零抽取 ' + text, () => {
    let draws = 0;
    const out = plan(text, { random: () => { draws++; return 0; } });
    assert.deepEqual(out.displayLines, [text]);
    assert.deepEqual(out.semanticLines, [text]);
    assert.equal(out.kind, 'none');
    assert.equal(draws, 0);
  });
}
for (const [text, expected] of [
  ['笑死(๑•̀ㅂ•́)😂', '笑死'], ['笑死(๑•‿•๑)😂', '笑死'], ['笑死(0_0)😂', '笑死'],
  ['笑死(╥﹏╥)', '笑死'], ['笑死(╥﹏╥)😂', '笑死'], ['笑死(T^T)😂', '笑死'],
  ['笑死(╥😂﹏╥)', '笑死'], ['笑死(T^T) (╥﹏╥)😂', '笑死'],
  ['笑死(⊙﹏?)😂', '笑死(⊙﹏?)'], ['我选🍎😂', '我选🍎'],
]) {
  test('T07G R2 不让表情混写或变异 ' + text, () => {
    const out = plan(text);
    assert.deepEqual(out.displayLines, [expected]);
    assert.deepEqual(out.semanticLines, [expected]);
    assert.equal(out.kind, 'none');
    assert.equal(out.decoration, null);
  });
}
test('T07G R2 明确脸只允许本轮获准的一枚', () => {
  for (const kaomoji of ['(╥﹏╥)', '(T^T)']) {
    const out = plan('笑死' + kaomoji + '😂', { moodDecision: { kaomoji } });
    assert.equal(out.kind, 'kaomoji');
    assert.deepEqual(out.displayLines, ['笑死' + kaomoji]);
    assert.deepEqual(out.semanticLines, ['笑死']);
  }
});
test('T07G R2 对账不认可水果、铃铛、数值的误删', () => {
  for (const [text, sent, start, glyph] of [
    ['我选🍎，你呢？', '我选，你呢？', 2, '🍎'], ['点🔔，就能打开通知。', '点，就能打开通知。', 1, '🔔'],
    ['最小值（0.0）不能再低了。', '最小值不能再低了。', 3, '（0.0）'],
  ]) {
    const removed = [{ start, end: start + glyph.length, glyph }];
    for (const options of [{}, { knownDecorations: [{ removed }] }]) {
      assert.equal(matchOutbound([{ role: 'her', at: 100, text }], [{ at: 100, text: sent }], options).get(0).same, false);
    }
  }
});

// T07H O1：非 chat 保真轮“仅抑制、不抽取”纯函数。只删明确可选装饰本身，
// 保护区/不确定/排版/空白一字不动；去掉嵌套装饰后形成的新脸也只继续削装饰。
test('T07H 非 chat 仅抑制 helper：只删明确装饰，内容/排版逐字保留', () => {
  for (const text of [
    '我选🍎，你呢？', '（0.0）', '(＝ω＝)', '笑死（＞＝＜）', '笑死(⊙﹏?)',
    '```js\nconst a = "😂"; // (^_^)\n  b(1,  2);\n```',
    '看 `a;  😂(^_^)` 和 https://example.invalid/a😂 等',
    '> 引用 笑死😂(・ω・)',
    '她说“笑死😂(・ω・)”真的',
    '  a;  b\n\n  - 列表\n  - 第二项',
  ]) {
    assert.deepEqual(suppressWrittenDecorations(text), { text, removed: 0 }, text);
  }
  for (const [text, expected, removed] of [
    ['笑死😂(・ω・)', '笑死', 2],
    ['笑死😂！', '笑死！', 1],
    ['笑死(^_^)', '笑死', 1],
    ['笑死(╥﹏╥)', '笑死', 1],
    ['笑死(・(^_^)ω・)', '笑死', 2],
    ['笑死(・😂ω・)(・😄ω・)', '笑死', 2],
    ['笑死😂✨', '笑死', 2],
    ['说明：笑死😂(・ω・) 保留两个  空格', '说明：笑死 保留两个  空格', 2],
    ['今天天气不错 😂。', '今天天气不错 。', 1],
    ['😂(・ω・)', '', 2],
  ]) {
    assert.deepEqual(suppressWrittenDecorations(text), { text: expected, removed }, text);
  }
});

export function registerEmojiDisplayTests({ test: register }) {
  for (const [name, run] of cases) register('Emoji 展示 ' + name, run);
}

const SELF_FILE = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SELF_FILE)) {
  let passed = 0;
  for (const [name, run] of cases) {
    try {
      await run();
      passed += 1;
      console.log(`✅ ${name}`);
    } catch (err) {
      console.error(`❌ ${name}`);
      console.error(String(err?.stack ?? err));
      process.exitCode = 1;
    }
  }
  console.log(`${passed}/${cases.length} 通过`);
}
