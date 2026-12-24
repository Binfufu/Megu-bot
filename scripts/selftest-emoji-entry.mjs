/** 合成夹具驱动 QQ 的真实分句、切块、工具槽位和逐块回调，无平台请求。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { GroupContext, stripSafetyPlaceholders } from '../src/group-context.js';
import * as emoji from '../src/spoken-emoji.js';
import { createTurnDecision, groupLinesForDelivery } from '../src/turn-policy.js';
import { turnPolicyFor } from '../src/serious.js';
import { splitSpokenLines } from '../src/mood.js';
import { getBodyTheme } from '../src/body-theme.js';
import { breakBeforeKaomoji } from '../src/style.js';
import { createBurstQueue } from '../src/burst-queue.js';
import { normalizeDispatch } from '../src/qq.js';
import { createWebChat, WEB_CHAT_MAX_CHARS, limitWebChatText, publicChatRows } from '../src/webchat.js';
import { detectPotion, renderStatDeltas } from '../src/stats.js';
import { describeTurnEnd } from '../src/runner-contract.js';

const source = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
function slice(start, end) {
  const begin = source.indexOf(start);
  const stop = source.indexOf(end, begin);
  assert.ok(begin > 0 && stop > begin, start);
  return source.slice(begin, stop);
}

const DEFAULT_ENTRIES = [{
  glyph: '😂', id: 'joy', sendable: true, affect: 'joy',
  usages: [{ purpose: 'tone', requiresTopic: false, forbidden: [] }],
}];

function fixture({ reject = () => null, width = 4, gap = async () => {}, afterSend = () => {}, entries = DEFAULT_ENTRIES, wrap = value => value, potionDetector = () => 'mana' } = {}) {
  const calls = [], outbound = [], chunks = [], complete = [], first = [], statuses = [];
  const settled = [], potions = [];
  const settle = (step) => (text) => { settled.push(step); return text; };
  const ledger = emoji.createRecentLibraryEmoji?.();
  const send = async (target, payload) => {
    calls.push(payload);
    const error = reject(calls.length);
    if (error) throw error;
    await afterSend(calls.length);
    return { id: String(calls.length) };
  };
  const message = {
    scene: 'c2c', targetId: 'fixture', messageId: 'trigger',
    __onChunkDelivered: (chunk) => chunks.push(chunk),
    __onFirstDelivered: () => first.push(calls.length),
    __onSpokenLineDelivered: (index) => complete.push(index),
  };
  const sandbox = {
    ...emoji, emojiLedger: ledger, MAX_PASSIVE_SEQ: 5, LAST_OUTBOUND_MAX: 200,
    config: { policy: {
      maxChars: width, spoken: { enabled: true, maxChars: 60, emojiChance: 1 }, style: {},
      stats: { enabled: true }, warmup: {}, replyTimeoutMs: 1000,
    } },
    getBodyTheme, renderStatDeltas, describeTurnEnd, detectPotion: potionDetector, CURRENCY: { name: '币' },
    settleIntake: settle('intake'), applyAcceptedRelation: settle('relation'), settleStory: settle('story'),
    emojiLibraryStore: { effective: () => ({ entries }) },
    splitSpokenLines, groupLinesForDelivery, api: { sendDirect: send, sendGroup: send },
    hasLeakedControlMarkup: () => false, outgoingNameLabels: () => [],
    sanitizeOutgoingText: (text) => text.replace(/^@x\s*/u, '').replace(/[ \t]+$/gm, '').trim(),
    breakBeforeKaomoji: wrap, spokenLineGap: gap, applyTypingJitter: async () => {},
    stateStore: { applyPotion: kind => { potions.push(kind); return { stats: {}, event: { ...event, detail: {} } }; }, recordOutbound: (row) => outbound.push(row) }, lastBotUtteranceAt: new Map(),
    lastOutboundMessageIds: new Map(), conversationKeyFor: () => 'session',
    log: {
      info(line) { if (String(line).startsWith('[emoji]')) statuses.push(line); },
      warn(line) { if (String(line).startsWith('[emoji]')) statuses.push(line); },
      debug(line) { statuses.push(line); },
    },
    describeError: () => 'synthetic',
    stripSafetyPlaceholders,
  };
  const functions = [
    slice('export function chunkText(', '\n/** Durable, restart-safe SDK session id').replace(/^export /, ''),
    slice('  function recordStatDeltas(', '\n  /**\n   * **喝药剂**'),
    slice('  function settlePotion(', '\n  // ----'),
    slice('  function composeReply(', '\n  /**\n   * React to a small gesture'),
    slice('  function planSpokenLines(', '\n  /**\n   * **段间的自然间隔**'),
    slice('  async function sendSpokenLines(', '\n  /**\n   * 「打字抖动」'),
    slice('  async function sendChunked(', '\n  /**\n   * **释放咏唱技能**'),
  ];
  const api = vm.runInNewContext(functions.join('\n') +
    '\n({ composeReply, composeReplyParts, settlePotion, recordStatDeltas, statDeltaLine,' +
    ' planSpokenLines, sendSpokenLines, sendFinalReplyAfterTools, sendChunked })', sandbox);
  return { ...api, message, ledger, calls, outbound, chunks, complete, first, statuses, settled, potions, policy: sandbox.config.policy, log: sandbox.log };
}

const cases = [];
const test = (name, run) => cases.push([name, run]);
const error = (code) => Object.assign(new Error('fixture'), { code });
const plannedEmoji = { lineIndex: 0, glyph: '😂', sessionKey: 'session', target: { start: 2, end: 4, line: '好的😂' } };

test('主动装饰 证据只改安全场景，空依据拒绝，不继承、不授权、不携带安全原文', () => {
  const config = { policy: { seriousGuard: true } };
  const reflex = vm.runInNewContext(
    slice('  function buildTurnDecision(', '\n  /** Draw this turn\'s style instructions') + '\nreflexTurnDecision',
    { config, turnPolicyFor, createTurnDecision, botIdentity: () => 'fixture', memoryCfg: {}, log: { info() {} }, stripSafetyPlaceholders },
  );
  const sample = (text, extra) => reflex('probe', { text, ...extra });
  assert.equal(sample('在吗').sceneEvidence.grief, 'clear');
  assert.equal(sample('').sceneEvidence.grief, 'unknown');
  assert.equal(sample('在吗', { decorationSafetyText: '  ' }).sceneEvidence.grief, 'unknown');
  const clear = sample('', { decorationSafetyText: '帮我写一段代码' });
  assert.equal(clear.mode, 'chat');
  assert.equal(clear.slots.currentRequest, '');
  assert.equal(clear.knowledge.authorized, false);
  assert.equal(clear.sceneEvidence.grief, 'clear');
  assert.ok(!JSON.stringify(clear).includes('帮我写'));
  for (const enabled of [true, false]) {
    config.policy.seriousGuard = enabled;
    const seen = sample('', { decorationSafetyText: '我住院了' });
    assert.ok(Object.isFrozen(seen) && Object.isFrozen(seen.sceneEvidence));
    assert.equal(seen.sceneEvidence['serious-comfort'], 'hit');
    assert.equal(seen.sceneEvidence.grief, 'hit');
    assert.equal(seen.sceneEvidence.conflict, 'unknown');
    assert.deepEqual(seen.noteGates, sample('').noteGates);
    assert.equal(seen.seriousNote, null);
    assert.ok(!JSON.stringify(seen).includes('住院'));
    assert.equal(sample('我住院了', { decorationSafetyText: '平常' }).sceneEvidence.grief, 'hit');
  }
});

test('T07G R3 decorationSafetyText 占位符不作安全依据，真实正文保留', () => {
  const config = { policy: { seriousGuard: true } };
  const reflex = vm.runInNewContext(
    slice('  function buildTurnDecision(', '\n  /** Draw this turn\'s style instructions') + '\nreflexTurnDecision',
    { config, turnPolicyFor, createTurnDecision, botIdentity: () => 'fixture', memoryCfg: {}, log: { info() {} }, stripSafetyPlaceholders },
  );
  const sample = (text, extra) => reflex('probe', { text, ...extra });
  const auto = (decision) => emoji.decideTurnDecoration({
    text: '好耶。明天见！', decision, moodDecision: { kaomoji: null }, snapshot: null,
    chance: 1, random: () => 0, recent: [], maxChars: 60, platformMaxChars: 1500, lines: ['好耶', '明天见！'],
  });
  for (const placeholder of ['[表情：开玩笑]', '[图片][图片]', '[大表情][表情：笑][戳一戳]']) {
    // 暖群式拼接（topic + 安全背景）只有占位：不得判 clear/授权自动装饰，等价空依据 unknown。
    const warm = sample(placeholder, {
      decorationSafetyText: [placeholder, ''].join('\n'), useSafetyForNotes: true,
    });
    assert.equal(warm.sceneEvidence.grief, 'unknown', placeholder);
    assert.equal(warm.sceneEvidence['serious-comfort'], 'unknown', placeholder);
    assert.equal(auto(warm).reason, 'scene_unknown', placeholder);
    // 主动入口只有 decorationSafetyText 是占位（message.content 为空）同样 unknown。
    const only = sample('', { decorationSafetyText: placeholder });
    assert.equal(only.sceneEvidence.grief, 'unknown', placeholder);
    assert.equal(auto(only).reason, 'scene_unknown', placeholder);
    // 占位 + 真实严重正文仍 hit。
    const hit = sample('', { decorationSafetyText: '[表情：开玩笑]我住院了[图片]' });
    assert.equal(hit.sceneEvidence.grief, 'hit', placeholder);
    assert.equal(auto(hit).reason, 'serious_hit', placeholder);
    // 占位 + 真实普通正文仍是 clear（真实正文保留判定）。
    const clear = sample('', { decorationSafetyText: '[表情：开玩笑]平常聊天[图片]' });
    assert.equal(clear.sceneEvidence.grief, 'clear', placeholder);
  }
  // 暖群 topic 是占位、安全背景真实严重：仍 hit，且 useSafetyForNotes 照旧收敛提示。
  const mixed = sample('[表情：开玩笑]', {
    decorationSafetyText: ['[表情：开玩笑]', '我住院了'].join('\n'), useSafetyForNotes: true,
  });
  assert.equal(mixed.sceneEvidence.grief, 'hit');
  assert.ok(mixed.seriousNote, '暖群 useSafetyForNotes 仍须采纳严重背景');
  assert.equal(auto(mixed).reason, 'serious_hit');
});

test('主动装饰 none 保持分条且既不选库也不碰旧池', () => {
  const t = fixture({ width: 60 });
  const plans = [];
  const lines = t.planSpokenLines('好耶。明天见！', null, {
    emojiPolicy: 'none', emojiSessionKey: 'session', onEmojiPlanned: (p) => plans.push(p),
    decision: createTurnDecision({ content: '在吗' }, { seriousPolicy: turnPolicyFor('在吗') }),
  });
  assert.deepEqual(Array.from(lines), ['好耶', '明天见！']);
  assert.deepEqual(plans, []);
  assert.deepEqual(t.statuses, []);
});

test('私聊清理后空段不计首条、整行或被动槽', async () => {
  const t = fixture();
  assert.equal(await t.sendSpokenLines(t.message, ['@x', '正文']), 1);
  assert.deepEqual(t.first, [1]);
  assert.deepEqual(t.complete, [1]);
  assert.deepEqual(t.calls.map((p) => p.msgSeq), [1]);
});

test('首块失败可继续，第二块失败保留已用槽，仅完整行回报', async () => {
  const t = fixture({ reject: (n) => [1, 3].includes(n) ? error(400) : null });
  await t.sendSpokenLines(t.message, ['失败', '一二三四五', '继续'], { initialSeq: 2 });
  assert.deepEqual(t.calls.map((p) => p.msgSeq), [3, 3, 4, 4]);
  assert.deepEqual(t.first, [2]);
  assert.deepEqual(t.complete, [2]);
  assert.deepEqual(t.chunks, ['一二三四', '继续']);
});

test('工具占四槽，单行跨槽转主动；五槽用完不追发', async () => {
  const t = fixture();
  assert.equal(await t.sendFinalReplyAfterTools(t.message, ['一二三四五', '继续'], { initialSeq: 4 }), 2);
  assert.deepEqual(t.calls.map((p) => p.msgSeq), [5, undefined, undefined]);
  assert.deepEqual(t.outbound.map((p) => p.kind), ['passive', 'active', 'active']);
  assert.deepEqual(t.first, [1]);
  assert.equal(await t.sendFinalReplyAfterTools(t.message, ['省略'], { initialSeq: 5, plannedEmoji }), 0);
  assert.equal(t.calls.length, 3);
});

test('多块途中取消，首块已答但整行未送达', async () => {
  const t = fixture();
  t.message.__floorCancelled = () => t.calls.length > 0;
  await t.sendSpokenLines(t.message, ['一二三四五', '下一句']);
  assert.deepEqual(t.first, [1]);
  assert.deepEqual(t.complete, []);
  assert.equal(t.calls.length, 1);
});

test('工具 JM 回调只登记被动成功槽，保留两种返回值', async () => {
  const t = fixture();
  const seq = [];
  const result = await t.sendChunked(t.message, '一二三四五', { startSeq: 4, onPassiveSent: (i) => seq.push(i) });
  assert.equal(result.sent, 2);
  assert.deepEqual(seq, [5]);
  assert.equal(await t.sendChunked(t.message, '主动', { active: true }), 1);
});

test('文字点名主动拒绝只回退一次，被动失败就停', async () => {
  const t = fixture({ reject: (n) => n === 1 ? error(40034105) : n === 3 ? { passiveExpired: true } : null });
  const passiveFallback = { trigger: { messageId: 'original' }, seq: 0, delivered: 0 };
  const message = { ...t.message, scene: 'group', messageId: undefined };
  await t.sendSpokenLines(message, ['一二三四五', '下一句'], { passiveFallback });
  assert.deepEqual(t.calls.map((p) => p.msgSeq), [undefined, 1, 2]);
  assert.equal(passiveFallback.stopped, true);
  assert.equal(passiveFallback.delivered, 1);
  assert.deepEqual(t.first, [2]);
  assert.deepEqual(t.complete, []);
});

test('实例与会话隔离，待发临时避重，reset 令迟到回执失效', async () => {
  const a = emoji.createRecentLibraryEmoji(), b = emoji.createRecentLibraryEmoji();
  const finish = a.reserve('key', '😂');
  assert.deepEqual(a.recent('key'), []);
  assert.deepEqual(a.recentForSelection('key'), ['😂']);
  assert.deepEqual(a.recentForSelection('other'), []);
  assert.deepEqual(b.recentForSelection('key'), []);
  finish(false);
  assert.deepEqual(a.recent('key'), []);
  assert.deepEqual(a.recentForSelection('key'), []);
  const late = a.reserve('key', '😂');
  a.reset('key');
  for (const glyph of ['😄', '😅', '😆', '😉']) a.reserve('key', glyph)(true);
  late(true);
  finish(true);
  assert.deepEqual(a.recent('key'), ['😉', '😆', '😅']);
  a.reserve('', '😂')(true);
  assert.deepEqual(a.recent(''), []);

  // 真实出口已递交 QQ 请求，但回执晚于重置和新一轮成功。
  const hold = Promise.withResolvers();
  const t = fixture({ afterSend: (n) => n === 1 ? hold.promise : undefined });
  const lateSend = t.sendFinalReplyAfterTools(t.message, ['好的😂'], { plannedEmoji });
  assert.equal(t.calls.length, 1);
  assert.deepEqual(t.ledger.recent('session'), []);
  assert.deepEqual(t.ledger.recentForSelection('session'), ['😂']);
  t.ledger.reset('session');
  const next = { scene: 'c2c', targetId: 'fixture', messageId: 'next' };
  await t.sendFinalReplyAfterTools(next, ['好的😄'], { plannedEmoji: { ...plannedEmoji, glyph: '😄', target: { start: 2, end: 4, line: '好的😄' } } });
  hold.resolve();
  assert.equal(await lateSend, 1);
  assert.deepEqual(t.ledger.recent('session'), ['😄']);
  assert.equal('__onSpokenLineDelivered' in next, false);
});

test('规划只报告元数据，已授权颜文字占槽，空键、工具满槽与拆条关闭均不贴', () => {
  const t = fixture({ width: 60 });
  const decision = createTurnDecision({ content: '在吗' }, { seriousPolicy: turnPolicyFor('在吗') });
  const planned = [];
  const options = { decision, emojiPolicy: 'library', emojiSessionKey: 'session', onEmojiPlanned: (info) => planned.push(info) };
  const plan = (text, extra, mood = null) => Array.from(t.planSpokenLines(text, mood, { ...options, ...extra }));
  assert.deepEqual(plan('笑死', { emojiSessionKey: '' }), ['笑死']);
  assert.deepEqual(plan('笑死', { initialSeq: 5 }), ['笑死']);
  assert.deepEqual(plan('笑死(￣ω￣;)', {}, { kaomoji: '(￣ω￣;)' }), ['笑死(￣ω￣;)']);
  assert.ok(t.statuses.includes('[emoji] reason=kaomoji_present'));
  t.policy.style.pack = { emoji: { enabled: false } };
  assert.deepEqual(plan('笑死'), ['笑死']);
  assert.ok(t.statuses.includes('[emoji] reason=style_disabled'));
  t.policy.style.pack = { split: { enabled: false } };
  assert.deepEqual(plan('笑死\n明天'), ['笑死\n明天']);
  t.policy.style.pack = {};
  t.policy.spoken.enabled = false;
  assert.deepEqual(plan('笑死\n明天'), ['笑死\n明天']);
  t.policy.spoken.enabled = true;
  assert.deepEqual(plan('笑死\n明天'), ['笑死', '明天😂']);
  // T05：获准颜文字占槽也要报告元数据（供 GroupContext 语义剥离）；随后自动 Emoji 才记账。
  assert.equal(planned.length, 2);
  assert.equal(planned[0].kind, 'kaomoji');
  assert.equal(planned[0].glyph, '(￣ω￣;)');
  assert.equal(planned[0].lineIndex, 0);
  assert.deepEqual(Array.from(planned[0].semanticLines), ['笑死']);
  assert.equal(planned[1].kind, 'emoji');
  assert.equal(planned[1].lineIndex, 1);
  assert.deepEqual(Array.from(planned[1].semanticLines), ['笑死', '明天']);
  assert.deepEqual(t.ledger.recent('session'), []);
});

const event = { manaDelta: 45, staminaDelta: 5 };
const delta = renderStatDeltas([event]);
const limit = { kind: 'max-tokens' };
const note = '（回复达到输出长度上限，已被截断）';
const errorReason = (code) => ({ kind: 'error', error: { code } });
test('组装兼容字符串，协议只结算一次，超时和无输出占位没有角色台词', () => {
  const t = fixture();
  const deltas = [];
  t.recordStatDeltas(event, deltas);
  assert.equal(t.composeReply({ text: '明天见！', reason: limit }, null, { deltas }), ['明天见！', delta, note].join('\n'));
  assert.deepEqual(t.settled, ['intake', 'relation', 'story']);
  assert.equal(t.statDeltaLine(deltas), '');
  const timeout = t.composeReplyParts({ text: '笑死。', timedOut: true });
  assert.equal(timeout.spokenText, '');
  assert.match(timeout.body, /等待超时/);
  assert.equal(t.settled.length, 3);
  const empty = t.composeReplyParts({ text: '', reason: { kind: 'completed' } });
  assert.equal(empty.spokenText, '');
  assert.equal(empty.body, '（本轮没有产生可发送的输出）');
});

const tails = [
  { name: '状态增量', text: '笑死。', stats: true, expected: ['笑死😂', delta] },
  { name: '截断说明', text: '笑死。', reason: limit, expected: ['笑死😂', note] },
  { name: '多句台词与两种尾行', text: '笑死。明天见！', stats: true, reason: limit,
    expected: ['笑死', '明天见！😂', delta, note] },
  { name: '仅有状态与带语气词的说明', text: '', stats: true, reason: errorReason('笑死'),
    expected: [delta, '（本轮出错：笑死）'] },
  { name: '尾行不能提供语气', text: '明天见！', reason: errorReason('笑死'),
    expected: ['明天见！', '（本轮出错：笑死）'] },
  { name: '尾行不能制造语气歧义', text: '笑死。', reason: errorReason('气死'),
    expected: ['笑死😂', '（本轮出错：气死）'] },
  { name: '外观像说明的角色台词仍属正文', text: '笑死。\n' + note, reason: limit,
    expected: ['笑死', note + '😂', note] },
  { name: '分条封顶混合行保留原分条且不贴', text: '笑死。明天见！', stats: true, reason: limit,
    maxLines: 2, expected: ['笑死', '明天见！\n' + delta + '\n' + note] },
  { name: '目标行失败后尾行成功不补记', text: '笑死。', stats: true, failure: 1,
    expected: ['笑死😂', delta] },
  { name: '目标行成功后尾行失败不回滚', text: '笑死。', reason: limit, failure: 2,
    expected: ['笑死😂', note] },
];
for (const { name, text, stats, reason = { kind: 'completed' }, maxLines = 5, failure, expected } of tails) {
  test('尾行隔离 ' + name, async () => {
    const t = fixture({ width: 60, reject: (n) => n === failure ? error(400) : null });
    t.policy.style.pack = { split: { maxLinesPerTurn: maxLines } };
    const deltas = [];
    if (stats) t.recordStatDeltas(event, deltas);
    const { body, spokenText } = t.composeReplyParts({ text, reason }, t.message, { deltas });
    assert.equal(spokenText, text);
    assert.equal(body, [text, stats && delta, describeTurnEnd(reason)].filter(Boolean).join('\n'));
    assert.deepEqual(t.settled, ['intake', 'relation', 'story']);
    assert.equal(t.statDeltaLine(deltas), '');
    const planned = [];
    const lines = t.planSpokenLines(body, null, {
      spokenText, decision: createTurnDecision({ content: '在吗' }, { seriousPolicy: turnPolicyFor('在吗') }),
      emojiPolicy: 'library', emojiSessionKey: 'session', initialSeq: 1,
      onEmojiPlanned: (plan) => planned.push(plan),
    });
    const delivered = await t.sendFinalReplyAfterTools(t.message, lines, { initialSeq: 1, plannedEmoji: planned[0] });
    assert.deepEqual(t.calls.map((p) => p.content), expected);
    const target = expected.findIndex((line) => line.endsWith('😂'));
    assert.deepEqual(planned.filter(p => p.kind !== 'none').map((p) => p.lineIndex), target < 0 ? [] : [target]);
    assert.deepEqual(t.calls.map((p) => p.msgSeq), expected.map((_, i) => 2 + i - (failure && i >= failure ? 1 : 0)));
    const success = expected.filter((_, i) => i + 1 !== failure);
    const roleCount = text ? text.includes('\n') || text.includes('。明天') ? 2 : 1 : 0;
    const semantic = expected.slice(0, roleCount).filter((_, i) => i + 1 !== failure)
      .map(line => line.split('\n')[0].replace(/😂$/u, ''));
    assert.equal(delivered, semantic.length);
    assert.deepEqual(t.outbound.map((row) => row.text), success);
    assert.deepEqual(t.chunks, semantic);
    assert.deepEqual(t.ledger.recent('session'), target >= 0 && target + 1 !== failure ? ['😂'] : []);
  });
}

test('确切字形只从续接文本移除，过期转主动、真实留痕与成功记账各一次', async () => {
  const t = fixture({ reject: (n) => n === 1 ? { passiveExpired: true } : null });
  await t.sendFinalReplyAfterTools(t.message, ['好的😂', '原😄'], { plannedEmoji });
  assert.deepEqual(t.chunks, ['好的', '原😄']);
  assert.deepEqual(t.outbound.map((r) => r.text), ['好的😂', '原😄']);
  assert.deepEqual(t.first, [2]);
  assert.deepEqual(t.ledger.recent('session'), ['😂']);
});

test('正文剥空、字形被替代、取消和发送失败都不记账', async () => {
  for (const line of ['@x😂', '替代', '取消😂', '失败😂']) {
    const t = fixture({ reject: () => line.startsWith('失败') ? error(400) : null });
    t.message.__floorCancelled = () => line.startsWith('取消');
    const target = line === '替代' ? plannedEmoji.target : { line, start: 2, end: 4 };
    await t.sendFinalReplyAfterTools(t.message, [line], { plannedEmoji: { ...plannedEmoji, target } });
    assert.deepEqual(t.ledger.recent('session'), []);
    assert.ok(!t.calls.some((p) => p.content === '😂'));
  }
  const superseded = fixture();
  assert.equal(await superseded.sendFinalReplyAfterTools(superseded.message, ['好的😂'], {
    plannedEmoji, superseded: () => true,
  }), 1);
  assert.deepEqual(superseded.ledger.recent('session'), []);
});

test('异常退出释放待发占用并恢复原回调', async () => {
  const t = fixture({ gap: async () => { throw error(400); } });
  const original = t.message.__onSpokenLineDelivered;
  await assert.rejects(t.sendFinalReplyAfterTools(t.message, ['先发', '好的😂'], {
    plannedEmoji: { ...plannedEmoji, lineIndex: 1 },
  }));
  assert.equal(t.message.__onSpokenLineDelivered, original);
  assert.deepEqual(t.ledger.recent('session'), []);
  assert.deepEqual(t.ledger.recentForSelection('session'), []);
});

// ---------------------------------------------------------------------------
// T05：模型自写装饰的展示层交付、语义剥离与账本
// ---------------------------------------------------------------------------
const T05_ENTRIES = [
  { glyph: '😂', id: 'joy-a', sendable: true, affect: 'joy', usages: [{ purpose: 'tone', requiresTopic: false, forbidden: [] }] },
  { glyph: '😄', id: 'joy-b', sendable: true, affect: 'joy', usages: [{ purpose: 'tone', requiresTopic: false, forbidden: [] }] },
];
const t05Decision = () => createTurnDecision({ content: '在吗' }, { seriousPolicy: turnPolicyFor('在吗') });

test('T05 自写获准 Emoji：原位置展示、语义剥离、成功才记账、失败释放待发占用', async () => {
  const t = fixture({ width: 60, entries: T05_ENTRIES });
  const planned = [];
  const options = {
    decision: t05Decision(), emojiPolicy: 'library', emojiSessionKey: 'session',
    onEmojiPlanned: (info) => planned.push(info),
  };
  const lines = Array.from(t.planSpokenLines('笑死，这也太逗了 😂。', null, options));
  assert.deepEqual(lines, ['笑死，这也太逗了 😂']);
  assert.equal(planned.length, 1);
  assert.equal(planned[0].kind, 'emoji');
  assert.equal(planned[0].modelWritten, true);
  assert.equal(planned[0].source, 'written');
  assert.equal(planned[0].glyph, '😂');
  assert.equal(planned[0].lineIndex, 0);
  assert.equal(planned[0].sessionKey, 'session');
  assert.deepEqual(Array.from(planned[0].semanticLines), ['笑死，这也太逗了']);
  assert.ok(t.statuses.includes('[emoji] reason=written_emoji_admitted'));
  assert.deepEqual(t.ledger.recent('session'), [], '规划不记账');
  assert.deepEqual(t.ledger.recentForSelection('session'), [], 'QQ 规划阶段不占位，发送时 reserve');
  assert.equal(await t.sendFinalReplyAfterTools(t.message, lines, { plannedEmoji: planned[0] }), 1);
  assert.deepEqual(t.calls.map((p) => p.content), ['笑死，这也太逗了😂']);
  assert.deepEqual(t.outbound.map((r) => r.text), ['笑死，这也太逗了😂'], '留痕记实际展示文本');
  assert.deepEqual(t.chunks, ['笑死，这也太逗了'], 'GroupContext 收到未装饰语义文本');
  assert.deepEqual(t.ledger.recent('session'), ['😂'], '完整送达后才记账');
  assert.deepEqual(t.ledger.recentForSelection('session'), ['😂']);

  // 发送失败：不记 recent，pending 释放。
  const failed = fixture({ width: 60, entries: T05_ENTRIES, reject: () => error(400) });
  const failedPlanned = [];
  const failedLines = Array.from(failed.planSpokenLines('笑死，这也太逗了 😂。', null, {
    ...options, onEmojiPlanned: (info) => failedPlanned.push(info),
  }));
  assert.deepEqual(failedLines, ['笑死，这也太逗了 😂']);
  await failed.sendFinalReplyAfterTools(failed.message, failedLines, { plannedEmoji: failedPlanned[0] });
  assert.deepEqual(failed.calls.map((p) => p.content), ['笑死，这也太逗了😂']);
  assert.deepEqual(failed.outbound, []);
  assert.deepEqual(failed.chunks, []);
  assert.deepEqual(failed.ledger.recent('session'), []);
  assert.deepEqual(failed.ledger.recentForSelection('session'), [], '失败后 pending 释放');

  // 下一轮自动选择避开已记的 😂（与自动路径共用同一 recent）。
  const nextPlanned = [];
  const nextLines = Array.from(t.planSpokenLines('笑死。明天见。', null, {
    ...options, onEmojiPlanned: (info) => nextPlanned.push(info),
  }));
  assert.deepEqual(nextLines, ['笑死', '明天见😄']);
  assert.equal(nextPlanned[0].source, 'auto');
  assert.equal(nextPlanned[0].modelWritten, false);
});

test('T05 获准颜文字：占槽保留、语义剥离、不写 Emoji 账本；混写只留颜文字', async () => {
  const t = fixture({ width: 60 });
  const planned = [];
  const options = {
    decision: t05Decision(), emojiPolicy: 'library', emojiSessionKey: 'session',
    onEmojiPlanned: (info) => planned.push(info),
  };
  const lines = Array.from(t.planSpokenLines('好耶。你几点到？(￣ω￣;)。', { kaomoji: '(￣ω￣;)' }, options));
  assert.deepEqual(lines, ['好耶', '你几点到？(￣ω￣;)']);
  assert.equal(planned.length, 1);
  assert.equal(planned[0].kind, 'kaomoji');
  assert.equal(planned[0].glyph, '(￣ω￣;)');
  assert.equal(planned[0].source, 'mood');
  assert.equal(planned[0].modelWritten, true);
  assert.equal(planned[0].lineIndex, 1);
  assert.deepEqual(Array.from(planned[0].semanticLines), ['好耶', '你几点到？']);
  assert.ok(t.statuses.includes('[emoji] reason=kaomoji_present'));
  assert.equal(await t.sendFinalReplyAfterTools(t.message, lines, { plannedEmoji: planned[0] }), 2);
  assert.deepEqual(t.calls.map((p) => p.content), ['好耶', '你几点到？(￣ω￣;)']);
  assert.deepEqual(t.outbound.map((r) => r.text), ['好耶', '你几点到？(￣ω￣;)']);
  assert.deepEqual(t.chunks, ['好耶', '你几点到？']);
  assert.deepEqual(t.ledger.recent('session'), [], '颜文字不进 Emoji recent');
  assert.deepEqual(t.ledger.recentForSelection('session'), []);

  // 混写 Emoji + 获准颜文字：只留颜文字；Emoji 不记账、不追加。
  const mixed = fixture({ width: 60, entries: T05_ENTRIES });
  const mixedPlanned = [];
  const mixedLines = Array.from(mixed.planSpokenLines('笑死😂(￣ω￣;)。', { kaomoji: '(￣ω￣;)' }, {
    decision: t05Decision(), emojiPolicy: 'library', emojiSessionKey: 'session',
    onEmojiPlanned: (info) => mixedPlanned.push(info),
  }));
  assert.deepEqual(mixedLines, ['笑死(￣ω￣;)']);
  assert.equal(mixedPlanned.length, 1);
  assert.equal(mixedPlanned[0].kind, 'kaomoji');
  assert.deepEqual(Array.from(mixedPlanned[0].semanticLines), ['笑死']);
  await mixed.sendFinalReplyAfterTools(mixed.message, mixedLines, { plannedEmoji: mixedPlanned[0] });
  assert.deepEqual(mixed.calls.map((p) => p.content), ['笑死(￣ω￣;)']);
  assert.deepEqual(mixed.chunks, ['笑死']);
  assert.deepEqual(mixed.ledger.recent('session'), []);
});

test('T05 未获准/多枚/非句尾/只有装饰：移除且不补抽、不记账、不空段', async () => {
  const t = fixture({ width: 60, entries: T05_ENTRIES });
  const options = { decision: t05Decision(), emojiPolicy: 'library', emojiSessionKey: 'session' };
  const run = (text, mood = null) => {
    const planned = [];
    const lines = Array.from(t.planSpokenLines(text, mood, {
      ...options, onEmojiPlanned: (info) => planned.push(info),
    }));
    return { lines, planned };
  };
  // 未获准颜文字：普通聊天明确装饰，移除且不补抽。
  let one = run('笑死，这也太逗了 (￣ω￣;)。');
  assert.deepEqual(one.lines, ['笑死，这也太逗了']);
  assert.deepEqual(one.planned, []);
  assert.ok(t.statuses.includes('[emoji] reason=written_kaomoji_removed'));
  // 未获准 Emoji（无语气）：移除且不补抽。
  t.statuses.length = 0;
  one = run('今天天气不错，我们去操场走走吧 😂。');
  assert.deepEqual(one.lines, ['今天天气不错，我们去操场走走吧']);
  assert.deepEqual(one.planned, []);
  assert.ok(t.statuses.includes('[emoji] reason=written_emoji_rejected'));
  // 多枚 Emoji：全部移除，不出现第二枚/不补抽。
  t.statuses.length = 0;
  one = run('笑死😂😂。');
  assert.deepEqual(one.lines, ['笑死']);
  assert.deepEqual(one.planned, []);
  assert.ok(t.statuses.includes('[emoji] reason=written_multi_removed'));
  // 句中用途不明的 Emoji 保留，不补抽。
  t.statuses.length = 0;
  one = run('今天😂真开心');
  assert.deepEqual(one.lines, ['今天😂真开心']);
  assert.deepEqual(one.planned, []);
  assert.ok(t.statuses.includes('[emoji] reason=body_blocked'));
  // 只有装饰：整条移除后不发空段、不产生独立装饰泡、不发送。
  t.statuses.length = 0;
  one = run('😂');
  assert.deepEqual(one.lines, []);
  assert.deepEqual(one.planned, []);
  assert.ok(t.statuses.includes('[emoji] reason=written_emoji_rejected'));
  const before = t.calls.length;
  assert.equal(await t.sendFinalReplyAfterTools(t.message, one.lines, {}), 0);
  assert.equal(t.calls.length, before, '空展示不发任何消息');
  assert.deepEqual(t.ledger.recent('session'), []);
  assert.deepEqual(t.ledger.recentForSelection('session'), []);
});

test('T05 尾行只处理角色台词：自写获准 Emoji 语义剥离，尾行不贴/不剥', async () => {
  const t = fixture({ width: 60 });
  const deltas = [];
  t.recordStatDeltas(event, deltas);
  const { body, spokenText } = t.composeReplyParts({ text: '笑死😂。', reason: { kind: 'completed' } }, t.message, { deltas });
  assert.equal(spokenText, '笑死😂。');
  assert.equal(body, ['笑死😂。', delta].join('\n'));
  const planned = [];
  const lines = Array.from(t.planSpokenLines(body, null, {
    decision: t05Decision(), emojiPolicy: 'library', emojiSessionKey: 'session',
    spokenText, initialSeq: 1, onEmojiPlanned: (info) => planned.push(info),
  }));
  assert.deepEqual(lines, ['笑死😂', delta]);
  assert.equal(planned.length, 1);
  assert.equal(planned[0].lineIndex, 0);
  assert.deepEqual(Array.from(planned[0].semanticLines), ['笑死']);
  assert.equal(await t.sendFinalReplyAfterTools(t.message, lines, { initialSeq: 1, plannedEmoji: planned[0] }), 1);
  assert.deepEqual(t.calls.map((p) => p.content), ['笑死😂', delta]);
  assert.deepEqual(t.chunks, ['笑死']);
  assert.deepEqual(t.outbound.map((r) => r.text), ['笑死😂', delta]);
  assert.deepEqual(t.ledger.recent('session'), ['😂']);
});

test('T05 拆条关闭：纯文字包抑制未获准自写 Emoji 且不自动追加；允许时保留获准 Emoji 与标点', () => {
  const t = fixture({ width: 60 });
  const options = { decision: t05Decision(), emojiPolicy: 'library', emojiSessionKey: 'session' };
  let planned = [];
  t.policy.style.pack = { split: { enabled: false, maxLinesPerTurn: 1 }, emoji: { enabled: false, chanceMax: 0 } };
  let lines = Array.from(t.planSpokenLines('笑死。\n😂', null, {
    ...options, onEmojiPlanned: (info) => planned.push(info),
  }));
  assert.deepEqual(lines, ['笑死。']);
  assert.deepEqual(planned, []);
  assert.ok(t.statuses.includes('[emoji] reason=written_emoji_rejected'));

  // 无装饰原样整条，不自动追加（与迁移前一致）。
  t.statuses.length = 0;
  planned = [];
  assert.deepEqual(Array.from(t.planSpokenLines('笑死。\n好耶。', null, {
    ...options, onEmojiPlanned: (info) => planned.push(info),
  })), ['笑死。\n好耶。']);
  assert.deepEqual(planned, []);
  assert.deepEqual(t.statuses, []);

  // 允许 Emoji 的拆条关闭包：自写句尾获准 Emoji 保留原标点顺序，语义仍剥离。
  t.policy.style.pack = { split: { enabled: false, maxLinesPerTurn: 1 }, emoji: { enabled: true, chanceMax: 1 } };
  planned = [];
  lines = Array.from(t.planSpokenLines('笑死😂。', null, {
    ...options, onEmojiPlanned: (info) => planned.push(info),
  }));
  assert.deepEqual(lines, ['笑死😂。']);
  assert.equal(planned.length, 1);
  assert.equal(planned[0].kind, 'emoji');
  assert.equal(planned[0].source, 'written');
  assert.deepEqual(Array.from(planned[0].semanticLines), ['笑死。']);

  // 工具占满被动槽：不规划、不装饰。
  planned = [];
  assert.deepEqual(Array.from(t.planSpokenLines('笑死😂。', null, {
    ...options, initialSeq: 5, onEmojiPlanned: (info) => planned.push(info),
  })), ['笑死。']);
  assert.deepEqual(planned, []);
});

test('T05 空会话键：不自动追加/不记账；自写未获准装饰仍抑制，获准颜文字独立保留', () => {
  const t = fixture({ width: 60 });
  const options = { decision: t05Decision(), emojiPolicy: 'library', emojiSessionKey: '' };
  const planned = [];
  const lines = Array.from(t.planSpokenLines('今天天气不错 😂。', null, {
    ...options, onEmojiPlanned: (info) => planned.push(info),
  }));
  assert.deepEqual(lines, ['今天天气不错']);
  assert.deepEqual(planned, []);
  assert.ok(t.statuses.includes('[emoji] reason=written_emoji_rejected'));
  // 无装饰仍原样、不掷骰。
  t.statuses.length = 0;
  assert.deepEqual(Array.from(t.planSpokenLines('笑死。', null, options)), ['笑死']);
  assert.deepEqual(t.statuses, []);
  // 获准颜文字不依赖 Emoji 账本：空键仍占槽保留，并把语义交给 GroupContext。
  const facePlanned = [];
  const faceLines = Array.from(t.planSpokenLines('好耶(￣ω￣;)。', { kaomoji: '(￣ω￣;)' }, {
    ...options, onEmojiPlanned: (info) => facePlanned.push(info),
  }));
  assert.deepEqual(faceLines, ['好耶(￣ω￣;)']);
  assert.equal(facePlanned.length, 1);
  assert.equal(facePlanned[0].kind, 'kaomoji');
  assert.deepEqual(Array.from(facePlanned[0].semanticLines), ['好耶']);
  assert.deepEqual(t.ledger.recent(''), []);
});

// ---------------------------------------------------------------------------
// T06：安全状态行（每轮恰好一行；固定入口/结果/原因/0-1/来源；隐私哨兵不入行）
// ---------------------------------------------------------------------------
const statusLinesOf = (t) => t.statuses.filter((line) => line.startsWith('[emoji] entry='));
const statusLoggerFor = (t) => (outcome) => emoji.logDecorationStatus(outcome, t.log);

test('T06 状态行：跳过即时一行、选中待送达一行；auto/written/kaomoji/失败/取消/策略旁路全覆盖', async () => {
  // 固定骰值 0：自动选择稳定取候选池第一枚（😂），避免真实 Math.random 让断言抖动。
  const savedRandom = Math.random;
  Math.random = () => 0;
  try {
  const t = fixture({ width: 60, entries: T05_ENTRIES });
  const decision = t05Decision();
  let planned = [];
  const options = (extra = {}) => ({
    decision, emojiPolicy: 'library', emojiSessionKey: 'session', emojiEntry: 'at',
    onEmojiOutcome: statusLoggerFor(t), onEmojiPlanned: (info) => { planned.push(info); },
    ...extra,
  });
  const plan = (text, extra = {}, mood = null) => Array.from(t.planSpokenLines(text, mood, options(extra)));
  const reset = () => { t.statuses.length = 0; planned = []; };

  // ① 跳过（无语气）：规划阶段即时一行 skipped/tone_none，count=0 source=none；没有 planned 元数据。
  reset();
  assert.deepEqual(plan('今天天气不错，我们去操场走走吧。'), ['今天天气不错，我们去操场走走吧']);
  assert.deepEqual(planned, []);
  assert.deepEqual(statusLinesOf(t), ['[emoji] entry=at result=skipped reason=tone_none count=0 source=none']);

  // ② 自动选中：规划只发 selected 回调（不落行），目标行送达后恰好一行 delivered。
  reset();
  let lines = plan('笑死。');
  assert.deepEqual(lines, ['笑死😂']);
  assert.equal(planned.length, 1);
  assert.equal(planned[0].entry, 'at');
  assert.equal(planned[0].reason, 'emoji_selected');
  assert.deepEqual(statusLinesOf(t), [], '选中/保留先不落行，等发送结果（避免一选一达两行）');
  assert.equal(await t.sendFinalReplyAfterTools(t.message, lines, { plannedEmoji: planned[0] }), 1);
  assert.deepEqual(statusLinesOf(t), ['[emoji] entry=at result=delivered reason=emoji_selected count=1 source=auto']);

  // ③ 自写获准 Emoji：写入完整链路 → delivered source=written；入口随调用点固定映射。
  reset();
  t.ledger.reset('session'); // 清掉 ② 的 recent，避免"有更新候选时旧字形按 recent 拒"干扰本场景
  lines = plan('笑死，这也太逗了 😂。', { emojiEntry: 'direct' });
  assert.deepEqual(lines, ['笑死，这也太逗了 😂']);
  assert.equal(planned[0].source, 'written');
  assert.deepEqual(statusLinesOf(t), []);
  assert.equal(await t.sendFinalReplyAfterTools(t.message, lines, { plannedEmoji: planned[0] }), 1);
  assert.deepEqual(statusLinesOf(t), ['[emoji] entry=direct result=delivered reason=written_emoji_admitted count=1 source=written']);

  // ④ 获准颜文字：不写 Emoji 账本，但目标行（含颜文字）送达 → delivered source=kaomoji。
  reset();
  const ledgerBefore = Array.from(t.ledger.recent('session'));
  lines = plan('好耶。你几点到？(￣ω￣;)。', { emojiEntry: 'named' }, { kaomoji: '(￣ω￣;)' });
  assert.deepEqual(lines, ['好耶', '你几点到？(￣ω￣;)']);
  assert.equal(planned[0].kind, 'kaomoji');
  assert.deepEqual(statusLinesOf(t), []);
  assert.equal(await t.sendFinalReplyAfterTools(t.message, lines, { plannedEmoji: planned[0] }), 2);
  assert.deepEqual(statusLinesOf(t), ['[emoji] entry=named result=delivered reason=kaomoji_present count=1 source=kaomoji']);
  assert.deepEqual(Array.from(t.ledger.recent('session')), ledgerBefore, '颜文字不得写 Emoji recent');

  // ⑤ 自写未获准 Emoji：展示层移除 → skipped/written_emoji_rejected，count=0 source=none。
  reset();
  assert.deepEqual(plan('今天天气不错，我们去操场走走吧 😂。'), ['今天天气不错，我们去操场走走吧']);
  assert.deepEqual(statusLinesOf(t), ['[emoji] entry=at result=skipped reason=written_emoji_rejected count=0 source=none']);

  // ⑥ 自写多枚：展示层全部移除 → skipped/written_multi_removed（不补抽，也不落 delivered）。
  reset();
  assert.deepEqual(plan('笑死😂😂。'), ['笑死']);
  assert.deepEqual(statusLinesOf(t), ['[emoji] entry=at result=skipped reason=written_multi_removed count=0 source=none']);

  // ⑦ 策略旁路：none（含 heal）→ policy_none；工具满槽 → passive_full；拆条关闭+纯文字包 → style_disabled。
  reset();
  assert.deepEqual(plan('笑死。', { emojiPolicy: 'none', emojiEntry: 'selfcare' }), ['笑死']);
  assert.deepEqual(statusLinesOf(t), ['[emoji] entry=selfcare result=skipped reason=policy_none count=0 source=none']);
  reset();
  assert.deepEqual(plan('笑死。', { initialSeq: 5 }), ['笑死']);
  assert.deepEqual(statusLinesOf(t), ['[emoji] entry=at result=skipped reason=passive_full count=0 source=none']);
  reset();
  t.policy.style.pack = { split: { enabled: false, maxLinesPerTurn: 1 }, emoji: { enabled: false, chanceMax: 0 } };
  assert.deepEqual(plan('笑死。'), ['笑死。']);
  assert.deepEqual(statusLinesOf(t), ['[emoji] entry=at result=skipped reason=style_disabled count=0 source=none']);
  t.policy.style.pack = {};

  // ⑧ 保真/结构轮：不进入装饰准入 → skipped/format_preserved；任务轮 → mode_not_chat。
  reset();
  const urlTurn = createTurnDecision({ content: '看 https://example.invalid/x 这个' }, { seriousPolicy: turnPolicyFor('看 https://example.invalid/x 这个') });
  assert.equal(plan('看 https://example.invalid/x 这个', { decision: urlTurn }).join('\n'), '看 https://example.invalid/x 这个');
  assert.deepEqual(statusLinesOf(t), ['[emoji] entry=at result=skipped reason=format_preserved count=0 source=none']);
  reset();
  const taskTurn = createTurnDecision({ content: '帮我分析线程池死锁，给复现和修复步骤' }, { seriousPolicy: turnPolicyFor('帮我分析线程池死锁，给复现和修复步骤') });
  assert.equal(plan('帮我分析线程池死锁，给复现和修复步骤', { decision: taskTurn }).join('\n'), '帮我分析线程池死锁，给复现和修复步骤');
  assert.deepEqual(statusLinesOf(t), ['[emoji] entry=at result=skipped reason=mode_not_chat count=0 source=none']);

  // ⑨ 合成哨兵正文（含 @/URL/data:/中文/glyph）：跳过行的 reason 只给展示层固定结果码；
  //    [emoji] 状态行是纯 ASCII 固定枚举，绝不含哨兵/正文/@/http/data:/glyph/条目 ID/会话键。
  reset();
  const sentinelReply = '笑死 SENTINEL正文甲 @SENTINEL昵称 https://sentinel.invalid/x data:text/plain 123456789 😂。';
  const sentinelLines = plan(sentinelReply, { emojiEntry: 'at' });
  assert.ok(Array.isArray(sentinelLines));
  const sentinelStatuses = statusLinesOf(t);
  assert.equal(sentinelStatuses.length, 1, '哨兵轮仍恰好一行状态行');
  for (const line of sentinelStatuses) {
    assert.match(line, /^\[emoji\] entry=[a-z_]+ result=[a-z]+ reason=[a-z_]+ count=[01] source=[a-z_]+$/u, line);
    for (const banned of ['SENTINEL', '@', 'http', 'data:', '😂', 'emoji-1f602', 'session', 'qqbot-']) {
      assert.equal(line.includes(banned), false, `状态行泄漏禁止项 ${banned}：${line}`);
    }
    assert.doesNotMatch(line, /[^\x20-\x7E]/u, '状态行必须纯 ASCII 固定码');
  }

  // ⑩ 选中但发送失败 / 取消：distinguishable（failed + send_failed|cancelled，count=0，source 保留原计划来源）。
  const failed = fixture({ width: 60, entries: T05_ENTRIES, reject: () => error(400) });
  const failedPlanned = [];
  const failedLines = Array.from(failed.planSpokenLines('笑死。', null, {
    ...options(), emojiEntry: 'burst',
    onEmojiOutcome: statusLoggerFor(failed), onEmojiPlanned: (info) => failedPlanned.push(info),
  }));
  assert.deepEqual(failedLines, ['笑死😂']);
  assert.deepEqual(statusLinesOf(failed), []);
  await failed.sendFinalReplyAfterTools(failed.message, failedLines, { plannedEmoji: failedPlanned[0] });
  assert.deepEqual(statusLinesOf(failed), ['[emoji] entry=burst result=failed reason=send_failed count=0 source=auto']);
  assert.deepEqual(Array.from(failed.ledger.recent('session')), [], '发送失败不记 recent');

  const cancelled = fixture({ width: 60, entries: T05_ENTRIES });
  const cancelledPlanned = [];
  const cancelledLines = Array.from(cancelled.planSpokenLines('笑死。', null, {
    ...options(), emojiEntry: 'follow',
    onEmojiOutcome: statusLoggerFor(cancelled), onEmojiPlanned: (info) => cancelledPlanned.push(info),
  }));
  cancelled.message.__floorCancelled = () => true;
  await cancelled.sendFinalReplyAfterTools(cancelled.message, cancelledLines, { plannedEmoji: cancelledPlanned[0] });
  assert.deepEqual(statusLinesOf(cancelled), ['[emoji] entry=follow result=failed reason=cancelled count=0 source=auto']);
  assert.equal(cancelled.calls.length, 0, '取消时未发送');
  // 对照：同一输入未取消时 delivered 且记账；入口/结果不同必须可区分。
  const ok = fixture({ width: 60, entries: T05_ENTRIES });
  const okPlanned = [];
  const okLines = Array.from(ok.planSpokenLines('笑死。', null, {
    ...options(), emojiEntry: 'follow',
    onEmojiOutcome: statusLoggerFor(ok), onEmojiPlanned: (info) => okPlanned.push(info),
  }));
  assert.equal(await ok.sendFinalReplyAfterTools(ok.message, okLines, { plannedEmoji: okPlanned[0] }), 1);
  assert.deepEqual(statusLinesOf(ok), ['[emoji] entry=follow result=delivered reason=emoji_selected count=1 source=auto']);
  assert.deepEqual(Array.from(ok.ledger.recent('session')), ['😂']);
  } finally {
    Math.random = savedRandom;
  }
});

function planTurn(t, text, extra = {}, mood = null) {
  let planned;
  const lines = t.planSpokenLines(text, mood, {
    decision: t05Decision(), emojiPolicy: 'library', emojiSessionKey: 'session', emojiEntry: 'at',
    onEmojiOutcome: statusLoggerFor(t), onEmojiPlanned: (info) => { planned = info; }, ...extra,
  });
  return { lines, planned };
}
for (const scenario of ['cap', 'url', 'off', 'heal', 'full', 'library']) {
  test('T07F 常规出口抑制混写 ' + scenario, async () => {
    const t = fixture({ width: 80 });
    const extra = {};
    const raw = '笑死😂(・ω・)';
    let text = raw;
    let expected = ['笑死'];
    if (scenario === 'cap') {
      extra.spokenText = '一。二。三。四。' + raw;
      text = extra.spokenText + '\n[状态;  😂]';
      expected = ['一', '二', '三', '四', '笑死\n[状态;  😂]'];
    }
    if (scenario === 'url') {
      const content = '我住院了 https://example.invalid/';
      extra.decision = createTurnDecision({ content }, { seriousPolicy: turnPolicyFor(content) });
      assert.equal(extra.decision.mode, 'chat');
      assert.equal(extra.decision.outputPolicy.preserveFormatting, true);
      assert.equal(extra.decision.sceneEvidence.grief, 'hit');
      text = '`a;  😂` ' + raw;
      expected = ['`a;  😂` 笑死'];
    }
    if (scenario === 'off') t.policy.spoken.enabled = false;
    if (scenario === 'off' || scenario === 'library') t.policy.spoken.emojiLibrary = false;
    if (scenario === 'heal') Object.assign(extra, { emojiEntry: 'selfcare', emojiPolicy: 'none' });
    if (scenario === 'full') extra.initialSeq = 5;
    const { lines, planned } = planTurn(t, text, extra);
    assert.deepEqual(Array.from(lines), expected);
    assert.equal(planned?.kind ?? 'none', 'none');
    await t.sendFinalReplyAfterTools(t.message, lines, { ...extra, plannedEmoji: planned });
    assert.deepEqual(t.calls.map(p => p.content), scenario === 'full' ? [] : expected);
    assert.match(statusLinesOf(t)[0], /result=skipped .*count=0/);
    if (scenario === 'cap') assert.deepEqual(t.chunks, ['一', '二', '三', '四', '笑死']);
  });
}
test('T07H 任务与知识保真：真实正文逐字保留，闲聊式装饰抑制', () => {
  const raw = '笑死😂(・ω・)\n  a;  b';
  for (const mode of ['task', 'knowledge']) {
    const t = fixture({ width: 80 });
    const decision = Object.freeze({ ...t05Decision(), mode, outputPolicy: { preserveFormatting: true } });
    const { lines, planned } = planTurn(t, raw, { decision });
    assert.deepEqual(Array.from(lines), ['笑死\n  a;  b'], mode);
    assert.equal(planned?.kind ?? 'none', 'none', mode);
    assert.deepEqual(t.ledger.recent('session'), [], mode);
    assert.deepEqual(statusLinesOf(t), ['[emoji] entry=at result=skipped reason=mode_not_chat count=0 source=none'], mode);
  }
});
for (const suffix of ['！', '……', '  ？！', '。', '，', '！  ！']) {
  test('T07F 标点前实际送达与 recent ' + suffix, async () => {
    const t = fixture({ width: 60 });
    const { lines, planned } = planTurn(t, '笑死😂' + suffix);
    assert.equal(planned.lineIndex, 0);
    const punct = suffix === '。' ? '' : suffix.replace(/  /g, ' ').replace('！ ！', '！！');
    assert.deepEqual(Array.from(lines), ['笑死😂' + punct]);
    await t.sendFinalReplyAfterTools(t.message, lines, { plannedEmoji: planned });
    assert.deepEqual(t.outbound.map(r => r.text), ['笑死😂' + punct]);
    assert.deepEqual(t.ledger.recent('session'), ['😂']);
    assert.match(statusLinesOf(t)[0], /result=delivered .*count=1/);
  });
}
test('T07F 目标行长度复核，不把孤立标点当落点', () => {
  const t = fixture({ width: 60 });
  const { lines, planned } = planTurn(t, '笑死😂！  ！', {}, { maxChars: 5 });
  assert.equal(planned, undefined);
  assert.deepEqual(Array.from(lines), ['笑死！！']);
});
test('T07F 首行颜文字单泡、提及剥空与标点隔断都不能误确认', async () => {
  for (const [text, expected] of [['(^_^)\n稍后见', ['稍后见']], ['@x (^_^)', []], ['好耶！\n。\n😂', ['好耶！']]]) {
    const t = fixture({ width: 60 });
    const { lines, planned } = planTurn(t, text, {}, { kaomoji: '(^_^)' });
    await t.sendFinalReplyAfterTools(t.message, lines, { plannedEmoji: planned });
    assert.deepEqual(t.calls.map(r => r.content), expected);
    assert.deepEqual(t.ledger.recent('session'), []);
    assert.doesNotMatch(statusLinesOf(t)[0], /delivered/);
  }
});
test('T07F 保护段行尾空白与换行逐字进入 QQ，不能把受保护颜文字另排一行', async () => {
  const t = fixture({ width: 100 });
  const text = '```js\na;  b  \n  😂  \n```\n> 原文(^_^)';
  const { lines, planned } = planTurn(t, text);
  await t.sendFinalReplyAfterTools(t.message, lines, { plannedEmoji: planned });
  assert.deepEqual(t.outbound.map(row => row.text), [text]);
  assert.deepEqual(t.chunks, [text]);
});
test('T07F 去提及后只剩装饰与标点不算成功，换代不确认旧预订', async () => {
  const line = '@x 😂！';
  const t = fixture({ width: 60 });
  assert.equal(await t.sendFinalReplyAfterTools(t.message, [line], {
    plannedEmoji: { ...plannedEmoji, target: { line, start: 3, end: 5 } },
  }), 0);
  assert.deepEqual(t.calls, []);
  assert.deepEqual(t.ledger.recentForSelection('session'), []);
  const reset = fixture({ width: 60, afterSend: () => reset.ledger.reset('session') });
  const { lines, planned } = planTurn(reset, '笑死😂！');
  await reset.sendFinalReplyAfterTools(reset.message, lines, { plannedEmoji: planned });
  assert.deepEqual(reset.ledger.recentForSelection('session'), []);
  assert.match(statusLinesOf(reset)[0], /result=failed .*count=0/);
});
test('T07F 引文同形不能代替被替换的目标', async () => {
  const t = fixture({ width: 60 });
  const { lines, planned } = planTurn(t, '她说“(^_^)”好耶(^_^)', {}, { kaomoji: '(^_^)' });
  assert.equal(planned.kind, 'kaomoji');
  lines[0] = '她说“(^_^)”好耶';
  await t.sendFinalReplyAfterTools(t.message, lines, { plannedEmoji: planned });
  assert.deepEqual(t.chunks, ['她说“(^_^)”好耶']);
  assert.match(statusLinesOf(t)[0], /result=failed/);
});
test('T07F 首次或次条失败只确认实际含目标的台词', async () => {
  for (const failure of [1, 2]) {
    const t = fixture({ width: 60, reject: i => i === failure ? error(400) : null });
    const { lines, planned } = planTurn(t, '笑死😂！  ！\n' + delta, { spokenText: '笑死😂！  ！' });
    await t.sendFinalReplyAfterTools(t.message, lines, { plannedEmoji: planned });
    assert.deepEqual(t.outbound.map(r => r.text), [failure === 1 ? delta : '笑死😂！！']);
    assert.deepEqual(t.chunks, failure === 1 ? [] : ['笑死！！']);
    assert.deepEqual(t.ledger.recent('session'), failure === 1 ? [] : ['😂']);
    assert.match(statusLinesOf(t)[0], failure === 1 ? /result=failed/ : /result=delivered/);
  }
});
test('T07F 分块失败只交付已发语义，首块即建立已答关系', async () => {
  const t = fixture({ width: 60, reject: n => n === 2 ? error(400) : null });
  const { lines, planned } = planTurn(t, '好的(^_^)明天我们见面，你几点到？', {}, { kaomoji: '(^_^)' });
  assert.equal(planned.kind, 'kaomoji');
  t.policy.maxChars = 8;
  const sent = await t.sendFinalReplyAfterTools(t.message, lines, { plannedEmoji: planned });
  assert.deepEqual(t.first, [1]);
  assert.equal(t.calls.length, 2);
  assert.deepEqual(t.chunks, [t.outbound[0].text.replace('(^_^)', '')]);
  assert.ok(!t.chunks.join('').includes('？'));
  assert.deepEqual(t.chunks, ['好的明天我们见面']);
  assert.equal(sent, 1);
  assert.match(statusLinesOf(t)[0], /result=failed/);
});
test('T07F 规划日志抛错不影响正文', () => {
  const t = fixture({ width: 60 });
  t.log.debug = t.log.info = () => { throw new Error('fixture'); };
  assert.deepEqual(Array.from(planTurn(t, '笑死😂😂').lines), ['笑死']);
});
test('T07F 原始安全快照排除空缓冲、图片、手势、昵称、游标之后与被排除消息', () => {
  const g = new GroupContext();
  const add = (content, extra) => g.record('g', { sender: '开玩笑', content, ...extra }, 100);
  add('', { hasImage: true });
  add('  ');
  add('[附件]');
  add('[戳一戳]', { gesture: true });
  add('[表情]', { gesture: true });
  assert.equal(g.safetyText('g', 100), '');
  add('我住院了');
  add('好耶', { messageId: 'skip' });
  const cursor = g.recent('g', 100).at(-1);
  add('后来');
  assert.equal(g.safetyText('g', 100, 'skip', cursor), '我住院了');
  assert.match(g.render('g', 100, 'skip', cursor), /开玩笑/);
});
test('T07F QQ 药剂结算后网页先组装不取走增量', () => {
  const t = fixture({ width: 60 });
  const qq = [], web = [];
  t.settlePotion({ content: '合成' }, qq);
  const a = t.composeReplyParts({ text: '网页', reason: { kind: 'completed' } }, null, { deltas: web });
  const b = t.composeReplyParts({ text: '答话', reason: { kind: 'completed' } }, t.message, { deltas: qq });
  assert.equal(a.body, '网页');
  assert.equal(b.body, '答话\n' + delta);
  assert.deepEqual(t.settled, ['intake', 'relation', 'story', 'intake', 'relation', 'story']);
});

for (const content of ['我住院了，今天写日志', '今天学 Python', '我住院了，今天看 API', '我住院了，今天看 `x`']) {
  test('T07G R1 chat 来信结构信号不豁免回复 ' + content, async () => {
    const decision = createTurnDecision({ content }, { seriousPolicy: turnPolicyFor(content) });
    assert.equal(decision.mode, 'chat');
    assert.equal(decision.structural, true);
    assert.equal(decision.sceneEvidence.grief, content.startsWith('我住院') ? 'hit' : 'clear');
    const code = '```python\nprint("笑死😂(・ω・)");  # 😂\n```';
    for (const [reply, expected] of [
      ['笑死😂(・ω・)', '笑死'], ['好耶！', '好耶！'], [code, code],
      ['`x;  😂(・ω・)` 笑死😂(・ω・)', '`x;  😂(・ω・)` 笑死'],
      ['她说“笑死😂(・ω・)”笑死😂', '她说“笑死😂(・ω・)”笑死'],
      [code + '\n笑死😂(・ω・)', code + '\n笑死'],
    ]) {
      const t = fixture({ width: 200 });
      const { lines, planned } = planTurn(t, reply, { decision });
      assert.deepEqual(Array.from(lines), [expected]);
      await t.sendFinalReplyAfterTools(t.message, lines, { plannedEmoji: planned });
      assert.deepEqual(t.outbound.map(row => row.text), [expected]);
      assert.deepEqual(t.ledger.recentForSelection('session'), []);
      assert.match(statusLinesOf(t)[0], /result=skipped .*count=0/);
    }
  });
}

const longQuote = '> ' + '原文'.repeat(10) + '(^_^)';
test('T07G R2 QQ 只换行获准目标，引用内不换行', async () => {
  for (const [role, rendered] of [['好耶', '好耶'], ['正文'.repeat(6), '正文'.repeat(6) + '\n']]) {
    const t = fixture({ width: 200, wrap: breakBeforeKaomoji });
    t.policy.style.kaomojiBreakWidth = 16;
    const { lines, planned } = planTurn(t, longQuote + '\n' + role + '(^_^)', {}, { kaomoji: '(^_^)' });
    assert.equal(planned.kind, 'kaomoji');
    const expected = longQuote + '\n' + rendered + '(^_^)';
    await t.sendFinalReplyAfterTools(t.message, lines, { plannedEmoji: planned });
    assert.deepEqual(t.calls.map(r => r.content), [expected]);
    assert.deepEqual(t.outbound.map(r => r.text), [expected]);
    assert.deepEqual(t.chunks, [longQuote + '\n' + role]);
    assert.match(statusLinesOf(t)[0], /result=delivered .*count=1 source=kaomoji/);
    assert.deepEqual(t.ledger.recentForSelection('session'), []);
  }
});
for (const text of ['笑死(╥﹏╥)', '笑死(╥﹏╥)😂', '笑死(T^T)😂']) {
  test('T07G R2 QQ 无未授权颜文字、无误记账 ' + text, async () => {
    const t = fixture({ width: 60 });
    const { lines, planned } = planTurn(t, text);
    await t.sendFinalReplyAfterTools(t.message, lines, { plannedEmoji: planned });
    assert.deepEqual(t.calls.map(row => row.content), ['笑死']);
    assert.deepEqual(t.ledger.recentForSelection('session'), []);
    assert.match(statusLinesOf(t)[0], /result=skipped .*count=0/);
  });
}

test('T07G R3 QQ 真实归一化与带标签连续占位不提供安全证据', () => {
  const g = new GroupContext();
  const label = Buffer.from(JSON.stringify({ text: '笑' })).toString('base64');
  for (const [raw, expected] of [
    ['<faceType=3,faceId="489">', '[大表情]'],
    ['<faceType=1,ext="' + label + '">', '[表情：笑]'],
    ['<faceType=3,ext="' + label + '">[戳一戳]', '[戳一戳：笑]'],
    ['[图片][图片]', '[图片][图片]'],
    ['[附件：文件] [大表情：笑][表情][图片]', '[附件：文件] [大表情：笑][表情][图片]'],
  ]) {
    const msg = normalizeDispatch('GROUP_MESSAGE_CREATE', {
      group_openid: 'g', author: { member_openid: 'fixture' }, id: 'a', content: raw,
      attachments: [{ content_type: 'image/png', url: 'https://example.invalid/image.png' }],
    });
    assert.equal(msg.content, expected);
    assert.equal(msg.images.length, 1);
    assert.equal(msg.isFace, false);
    g.record('g', { content: msg.content, hasImage: true });
    assert.equal(g.safetyText('g'), '');
    assert.ok(g.render('g').includes(expected));
  }
  g.record('g', { content: '[图片]我住院了[表情：开玩笑][附件]' });
  assert.equal(g.safetyText('g'), '我住院了');
});

for (const busy of [false, true]) {
  const potion = '给你一瓶蓝药';
  for (const [order, expected] of [
    [[potion, '在吗'], '[体力+5 魔力+45]'], [['在吗', potion], '[体力+5 魔力+45]'],
    [[potion, potion], '[体力+10 魔力+90]'],
  ]) {
    test('T07G R4 真实合并队列 ' + (busy ? '忙时延期 ' : '') + order.join(' → '), async () => {
      const t = fixture({ width: 100, potionDetector: detectPotion });
      let waiting = busy;
      const ready = [];
      const queue = createBurstQueue({
        intervalMs: 10, setTimer: () => ({}), clearTimer() {}, isBusy: () => waiting,
        onReady: (key, bursts, msg) => ready.push({ key, bursts, msg }),
      });
      order.forEach((content, i) => {
        const msg = { ...t.message, messageId: 'm' + i, content, __turnDeltas: [] };
        t.settlePotion(msg, msg.__turnDeltas);
        queue.push(msg, 'session');
        if (waiting) assert.equal(queue.flush('session'), false);
      });
      waiting = false;
      assert.equal(t.composeReplyParts({ text: '网页', reason: { kind: 'completed' } }).body, '网页');
      assert.equal(queue.flush('session'), true);
      assert.equal(queue.flush('session'), false);
      assert.equal(ready.length, 1);
      const { bursts, msg } = ready[0];
      assert.equal(msg.messageId, 'm1');
      assert.deepEqual(bursts.map(b => b.text), order);
      assert.deepEqual(t.potions, order.filter(value => value === potion).map(() => 'mana'));
      const deltas = msg.__turnDeltas;
      const { body, spokenText } = t.composeReplyParts({ text: '答话', reason: { kind: 'completed' } }, msg, { deltas });
      assert.equal(body, '答话\n' + expected);
      assert.equal(deltas.length, 0);
      assert.equal(t.statDeltaLine(deltas), '');
      const { lines, planned } = planTurn(t, body, { spokenText });
      await t.sendFinalReplyAfterTools(msg, lines, { plannedEmoji: planned });
      assert.deepEqual(t.calls.map(p => [p.content, p.msgId, p.msgSeq]), [['答话', 'm1', 1], [expected, 'm1', 2]]);
      assert.deepEqual(t.outbound.map(row => row.text), ['答话', expected]);
      assert.deepEqual(t.chunks, ['答话']);
    });
  }
}

test('T07G R6 成功日志抛错不影响目标、槽位及记账', async () => {
  const t = fixture({ width: 60 });
  const { lines, planned } = planTurn(t, '笑死😂！\n' + delta, { spokenText: '笑死😂！' });
  const info = t.log.info;
  let thrown = 0;
  t.log.info = line => {
    if (line.startsWith('出站：已发')) { thrown++; throw new Error('fixture'); }
    info(line);
  };
  const spoken = await t.sendFinalReplyAfterTools(t.message, lines, { plannedEmoji: planned, initialSeq: 2 });
  assert.equal(thrown, 2);
  assert.equal(spoken, 1);
  assert.deepEqual(t.calls.map(row => [row.content, row.msgSeq]), [['笑死😂！', 3], [delta, 4]]);
  assert.deepEqual(t.outbound.map(row => row.text), ['笑死😂！', delta]);
  assert.deepEqual(t.complete, [0, 1]);
  assert.deepEqual(t.ledger.recent('session'), ['😂']);
  assert.deepEqual(statusLinesOf(t), ['[emoji] entry=at result=delivered reason=written_emoji_admitted count=1 source=written']);
});

// 真实网页轮、增量组装、保存和公开回放。只替换模型及状态库，独立核对每一行。
async function webRound({ enabled, text, stats = false, truncated = false, mood = null, content = '在吗' }) {
  const t = fixture({ width: 1500 });
  t.policy.spoken.enabled = enabled;
  const run = vm.runInNewContext(
    slice('  async function runWebChatTurn(', '\n  // ---------------------------------------------------------------------------\n  // **身份绑定**') + '\nrunWebChatTurn',
    { config: { policy: t.policy }, log: { ...t.log, error() {} }, conversationKeyFor: () => 'session',
      buildTurnDecision: () => createTurnDecision({ content }, { seriousPolicy: turnPolicyFor(content) }),
      semaphore: { acquire() {}, release() {} }, runner: { sessionIdFor: () => 'session',
        runTurn: async () => ({ text, reason: { kind: truncated ? 'max-tokens' : 'completed' } }) },
      moodFor: (_key, _text, deltas) => { if (stats) t.recordStatDeltas(event, deltas); return mood; },
      copypastaFor: () => null, turnFacts: () => [], turnNotes: () => [], withStyleNudge: v => v,
      withTurnFacts: v => v, buildToolContext: () => null, recordTurnMetrics() {}, recordTurn() {},
      composeReplyParts: t.composeReplyParts, planSpokenLines: t.planSpokenLines,
      webChatMaxChars: WEB_CHAT_MAX_CHARS, limitWebChatText, reportEmojiOutcome: statusLoggerFor(t),
      emojiLedger: t.ledger, logDecorationStatus: emoji.logDecorationStatus, decorationStatusSource: emoji.decorationStatusSource },
  );
  let planned;
  const saved = new Map();
  const chat = createWebChat({
    store: { getMeta: key => saved.get(key), setMeta: (key, value) => saved.set(key, value) },
    runTurn: async () => (planned = await run({ scene: 'web', content })),
  });
  const out = await chat.say({ playerId: 'fixture', text: content });
  const rows = chat.history('fixture').filter(row => row.who === 'her');
  return { t, planned, out, rows, replay: publicChatRows(rows) };
}
function checkWebResult({ planned, out, rows, replay }, expected) {
  assert.equal(out.ok, true);
  assert.equal(out.reply, expected.join('\n'));
  assert.equal(planned.text, out.reply);
  assert.deepEqual(Array.from(planned.segments), expected);
  assert.deepEqual(rows.map(row => row.text), expected);
  assert.deepEqual(replay.map(row => row.text), expected);
}
test('T07G R1/R2 网页结构来信和引用内的脸', async () => {
  const plain = await webRound({ enabled: true, text: '笑死😂(・ω・)', content: '我住院了，今天写日志' });
  checkWebResult(plain, ['笑死']);
  const text = longQuote + '\n好耶(^_^)';
  const quoted = await webRound({ enabled: true, text, mood: { kaomoji: '(^_^)' } });
  checkWebResult(quoted, [text]);
  assert.deepEqual(quoted.t.ledger.recentForSelection('session'), []);
  assert.match(statusLinesOf(quoted.t)[0], /result=delivered .*count=1 source=kaomoji/);
});
const endNote = '（回复达到输出长度上限，已被截断）';
for (const enabled of [false, true]) {
  for (const [stats, truncated, tails] of [
    [true, false, ['[体力+5 魔力+45]']], [false, true, [endNote]], [true, true, ['[体力+5 魔力+45]', endNote]],
  ]) {
    test('T07G R5 网页 498 字完整尾行 ' + [enabled, stats, truncated].join('/'), async () => {
      const text = '字'.repeat(498);
      const result = await webRound({ enabled, text, stats, truncated });
      checkWebResult(result, [text, ...tails]);
      assert.deepEqual(result.t.ledger.recentForSelection('session'), []);
      const qq = fixture({ width: 1500 });
      qq.policy.spoken.enabled = enabled;
      const { lines, planned } = planTurn(qq, [text, ...tails].join('\n'), { spokenText: text });
      await qq.sendFinalReplyAfterTools(qq.message, lines, { plannedEmoji: planned });
      assert.deepEqual(qq.outbound.map(row => row.text), enabled ? [text, ...tails] : [[text, ...tails].join('\n')]);
      assert.deepEqual(qq.chunks, [text]);
    });
  }
}
test('T07G R5 网页溢出分离尾行，目标仅按实际保存的正文记账', async () => {
  const text = '字'.repeat(494) + '笑死😂';
  const result = await webRound({ enabled: true, text, stats: true, truncated: true, mood: { maxChars: 500 } });
  checkWebResult(result, [text, '[体力+5 魔力+45]', endNote]);
  assert.deepEqual(result.t.ledger.recent('session'), ['😂']);
  assert.match(statusLinesOf(result.t)[0], /result=delivered .*count=1 source=written/);
  const over = await webRound({ enabled: false, text: '字'.repeat(499) + 'e\u0301', stats: true, truncated: true });
  checkWebResult(over, ['字'.repeat(499), '[体力+5 魔力+45]', endNote]);
});

test('T07G R5 预算边界恰满保留同一行，超过 1 单元则尾行完整独立', async () => {
  const tail = '[体力+5 魔力+45]';
  const exact = '字'.repeat(500 - tail.length - 1);
  checkWebResult(await webRound({ enabled: false, text: exact, stats: true }), [exact + '\n' + tail]);
  checkWebResult(await webRound({ enabled: false, text: exact + '字', stats: true }), [exact + '字', tail]);
});

test('T07G R6 回退日志与成功日志均抛错时仍确认实发', async () => {
  const t = fixture({ width: 60, reject: n => n === 1 ? { passiveExpired: true } : null });
  const { lines, planned } = planTurn(t, '笑死😂！');
  t.log.warn = t.log.info = () => { throw new Error('fixture'); };
  assert.equal(await t.sendFinalReplyAfterTools(t.message, lines, { plannedEmoji: planned }), 1);
  assert.deepEqual(t.calls.map(row => [row.content, row.msgSeq]), [['笑死😂！', 1], ['笑死😂！', undefined]]);
  assert.deepEqual(t.outbound.map(row => row.text), ['笑死😂！']);
  assert.deepEqual(t.ledger.recent('session'), ['😂']);
});

// T07H O1：主人拍板——task/knowledge 等非 chat 保真轮不再整条旁路展示层；
// 真实正文逐字保真，闲聊式自写装饰仅抑制、不抽取、不自动追加、不写 recent。
test('T07H O1 任务/知识轮抑制闲聊式装饰并保真（QQ 出口）', async () => {
  for (const [content, mode, reply, expected] of [
    ['我住院了，帮我查一下术后注意事项', 'task', '笑死😂(・ω・)', '笑死'],
    ['我住院了，为什么会这样？', 'knowledge', '笑死😂(・ω・)', '笑死'],
    ['我住院了，帮我查一下术后注意事项', 'task', '笑死😂！', '笑死！'],
    ['我住院了，帮我查一下术后注意事项', 'task', '笑死(^_^)', '笑死'],
    ['我住院了，帮我查一下术后注意事项', 'task', '笑死(╥﹏╥)', '笑死'],
  ]) {
    const t = fixture({ width: 80 });
    const decision = createTurnDecision({ content }, { seriousPolicy: turnPolicyFor(content) });
    assert.equal(decision.mode, mode, content);
    assert.equal(decision.sceneEvidence.grief, 'hit', content);
    const { lines, planned } = planTurn(t, reply, { decision });
    assert.deepEqual(Array.from(lines), [expected], reply);
    assert.equal(planned?.kind ?? 'none', 'none', reply);
    assert.equal(await t.sendFinalReplyAfterTools(t.message, lines, { plannedEmoji: planned }), 1, reply);
    assert.deepEqual(t.calls.map(row => row.content), [expected], reply);
    assert.deepEqual(t.outbound.map(row => row.text), [expected], reply);
    assert.deepEqual(t.ledger.recent('session'), [], reply);
    assert.deepEqual(statusLinesOf(t), ['[emoji] entry=at result=skipped reason=mode_not_chat count=0 source=none'], reply);
  }
});

test('T07H O1 任务/知识真实内容逐字保真，仅删明确装饰', async () => {
  const content = '我住院了，帮我查一下术后注意事项';
  const decision = createTurnDecision({ content }, { seriousPolicy: turnPolicyFor(content) });
  assert.equal(decision.mode, 'task');
  const code = '```js\nconst a = "😂"; // (^_^)\n  const b = 1;  \n```';
  const raw = code + '\n说明：笑死😂(・ω・)';
  const expected = code + '\n说明：笑死';
  const t = fixture({ width: 200 });
  const { lines, planned } = planTurn(t, raw, { decision });
  assert.deepEqual(Array.from(lines), [expected], '代码块逐字保留，仅块外明确装饰移除');
  assert.equal(await t.sendFinalReplyAfterTools(t.message, lines, { plannedEmoji: planned }), 1);
  assert.deepEqual(t.calls.map(row => row.content), [expected]);
  assert.deepEqual(t.chunks, [expected]);
  assert.deepEqual(t.outbound.map(row => row.text), [expected]);
  assert.deepEqual(t.ledger.recent('session'), []);
  assert.deepEqual(statusLinesOf(t), ['[emoji] entry=at result=skipped reason=mode_not_chat count=0 source=none']);

  // 无装饰的 JSON/缩进/连续空格/空行/列表：与旧 verbatim 输出逐字一致（单组保真，不拆不 trim）。
  const plain = '{\n  "步骤": ["检查配置", "修复"],\n  "说明": "保留  两个空格"\n}\n\n  - 列表项一\n  - 列表项二';
  const tp = fixture({ width: 200 });
  const plainPlan = planTurn(tp, plain, { decision });
  assert.deepEqual(Array.from(plainPlan.lines), [plain]);
  assert.equal(await tp.sendFinalReplyAfterTools(tp.message, plainPlan.lines, { plannedEmoji: plainPlan.planned }), 1);
  assert.deepEqual(tp.calls.map(row => row.content), [plain]);
  assert.deepEqual(tp.outbound.map(row => row.text), [plain]);
  assert.deepEqual(tp.ledger.recent('session'), []);
  assert.deepEqual(statusLinesOf(tp), ['[emoji] entry=at result=skipped reason=mode_not_chat count=0 source=none']);

  // 行内代码 / URL / 引用 / 成对引号内是真实内容：逐字保留；外部明确装饰仍移除。
  // 不确定/受保护形状（水果、数值、疑似脸）保留原文且零抽取。
  for (const [reply, want] of [
    ['看 `a;  😂(^_^)` 就行', '看 `a;  😂(^_^)` 就行'],
    ['详情 https://example.invalid/a😂?q=(^_^) 结束', '详情 https://example.invalid/a😂?q=(^_^) 结束'],
    ['> 引用 笑死😂(・ω・)\n笑死😂(・ω・)', '> 引用 笑死😂(・ω・)\n笑死'],
    ['她说“笑死😂(・ω・)”真的', '她说“笑死😂(・ω・)”真的'],
    ['我选🍎，你呢？', '我选🍎，你呢？'],
    ['（0.0）', '（0.0）'],
    ['(＝ω＝)', '(＝ω＝)'],
    ['笑死（＞＝＜）', '笑死（＞＝＜）'],
    ['笑死(⊙﹏?)', '笑死(⊙﹏?)'],
  ]) {
    const tt = fixture({ width: 200 });
    const got = planTurn(tt, reply, { decision });
    assert.deepEqual(Array.from(got.lines), [want], reply);
    assert.equal(got.planned?.kind ?? 'none', 'none', reply);
    await tt.sendFinalReplyAfterTools(tt.message, got.lines, { plannedEmoji: got.planned });
    assert.deepEqual(tt.calls.map(row => row.content), [want], reply);
    assert.deepEqual(tt.outbound.map(row => row.text), [want], reply);
    assert.deepEqual(tt.ledger.recent('session'), [], reply);
    assert.deepEqual(statusLinesOf(tt), ['[emoji] entry=at result=skipped reason=mode_not_chat count=0 source=none'], reply);
  }
  // knowledge 轮同样保留不确定/受保护内容且零抽取。
  const kContent = '我住院了，为什么会这样？';
  const kDecision = createTurnDecision({ content: kContent }, { seriousPolicy: turnPolicyFor(kContent) });
  assert.equal(kDecision.mode, 'knowledge');
  for (const keep of ['我选🍎，你呢？', '（0.0）', '(＝ω＝)', '笑死（＞＝＜）', '笑死(⊙﹏?)']) {
    const tk = fixture({ width: 200 });
    const got = planTurn(tk, keep, { decision: kDecision });
    assert.deepEqual(Array.from(got.lines), [keep], keep);
    await tk.sendFinalReplyAfterTools(tk.message, got.lines, { plannedEmoji: got.planned });
    assert.deepEqual(tk.outbound.map(row => row.text), [keep], keep);
    assert.deepEqual(tk.ledger.recent('session'), [], keep);
  }
});

test('T07H O1 任务/知识混合混写、多枚与残形清除，不留自写装饰', () => {
  const content = '帮我分析线程池死锁，给复现和修复步骤';
  const decision = createTurnDecision({ content }, { seriousPolicy: turnPolicyFor(content) });
  for (const [reply, expected, mood] of [
    ['笑死😂✨', '笑死', null],
    ['笑死😂😂。', '笑死。', null],
    ['笑死(・😂ω・)(・😄ω・)', '笑死', null],
    ['笑死(・(^_^)ω・)', '笑死', null],
    ['笑死(╥😂﹏╥)', '笑死', null],
    // 非 chat 不装饰：即使本轮 mood 获准颜文字（或原回复自带获准字形）也一并抑制、不保留、不补抽。
    ['好耶(^_^)！', '好耶！', { kaomoji: '(^_^)' }],
    ['笑死(╥﹏╥)😂', '笑死', { kaomoji: '(╥﹏╥)' }],
  ]) {
    const t = fixture({ width: 80 });
    const { lines, planned } = planTurn(t, reply, { decision }, mood);
    assert.deepEqual(Array.from(lines), [expected], reply);
    assert.equal(planned?.kind ?? 'none', 'none', reply);
    assert.deepEqual(statusLinesOf(t), ['[emoji] entry=at result=skipped reason=mode_not_chat count=0 source=none'], reply);
    assert.deepEqual(t.ledger.recent('session'), [], reply);
  }
});

test('T07H O1 长代码块分条、尾行与 msg_seq 保持', async () => {
  const content = '我住院了，帮我查一下术后注意事项';
  const decision = createTurnDecision({ content }, { seriousPolicy: turnPolicyFor(content) });
  const code = '```js\nconst a = "😂"; // (^_^)\n  const b = 1;  \n```';
  const role = code + '\n结束：笑死😂(・ω・)';
  const tail = '[体力+5 魔力+45]';
  const group1 = '```js\nconst a = "😂"; // (^_^)';
  const group2 = '  const b = 1;  \n```\n结束：笑死';
  const t = fixture({ width: 40 });
  const { lines, planned } = planTurn(t, role + '\n' + tail, { decision, spokenText: role });
  assert.deepEqual(Array.from(lines), [group1, group2 + '\n' + tail]);
  assert.equal(planned?.kind ?? 'none', 'none');
  assert.equal(await t.sendFinalReplyAfterTools(t.message, lines, { plannedEmoji: planned }), 2);
  assert.deepEqual(t.calls.map(row => [row.content, row.msgSeq]), [[group1, 1], [group2 + '\n' + tail, 2]]);
  assert.deepEqual(t.outbound.map(row => row.text), [group1, group2 + '\n' + tail]);
  assert.deepEqual(t.ledger.recent('session'), []);
  assert.deepEqual(statusLinesOf(t), ['[emoji] entry=at result=skipped reason=mode_not_chat count=0 source=none']);
});

test('T07H O1 非 chat 空展示/纯尾行/发送失败边界不破坏', async () => {
  const content = '我住院了，帮我查一下术后注意事项';
  const decision = createTurnDecision({ content }, { seriousPolicy: turnPolicyFor(content) });
  const status = ['[emoji] entry=at result=skipped reason=mode_not_chat count=0 source=none'];

  // 只有装饰：清成空段不发任何消息、不补抽、不写 recent。
  const t = fixture({ width: 80 });
  const { lines, planned } = planTurn(t, '😂(・ω・)', { decision });
  assert.deepEqual(Array.from(lines), []);
  assert.equal(await t.sendFinalReplyAfterTools(t.message, lines, { plannedEmoji: planned }), 0);
  assert.deepEqual(t.calls, []);
  assert.deepEqual(t.outbound, []);
  assert.deepEqual(t.ledger.recent('session'), []);
  assert.deepEqual(statusLinesOf(t), status);

  // 纯尾行：角色台词只剩装饰被清空，程序尾行原样发出、不被当装饰。
  const t2 = fixture({ width: 80 });
  const tail = '[体力+5 魔力+45]';
  const p2 = planTurn(t2, '😂\n' + tail, { decision, spokenText: '😂' });
  assert.deepEqual(Array.from(p2.lines), [tail]);
  // 与旧“仅有状态/说明”尾行的既有口径一致：尾行真实发出并留痕，但不计作角色语义交付数。
  assert.equal(await t2.sendFinalReplyAfterTools(t2.message, p2.lines, { plannedEmoji: p2.planned }), 0);
  assert.deepEqual(t2.calls.map(row => row.content), [tail]);
  assert.deepEqual(t2.outbound.map(row => row.text), [tail]);
  assert.deepEqual(t2.ledger.recent('session'), []);
  assert.deepEqual(statusLinesOf(t2), status);

  // 发送失败：规划仍只落 skipped/mode_not_chat；不记 recordOutbound/recent，异常留在既有发送失败路径。
  const t3 = fixture({ width: 80, reject: () => error(400) });
  const p3 = planTurn(t3, '笑死😂(・ω・)', { decision });
  assert.deepEqual(Array.from(p3.lines), ['笑死']);
  assert.equal(await t3.sendFinalReplyAfterTools(t3.message, p3.lines, { plannedEmoji: p3.planned }), 0);
  assert.deepEqual(t3.calls.map(row => row.content), ['笑死']);
  assert.deepEqual(t3.outbound, []);
  assert.deepEqual(t3.ledger.recent('session'), []);
  assert.deepEqual(statusLinesOf(t3), status);
});

export function registerEmojiEntryTests({ test }) {
  for (const [name, run] of cases) test('Emoji 交付 ' + name, run);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let failed = 0;
  for (const [name, run] of cases) {
    try { await run(); } catch (err) { console.error('FAIL ' + name); console.error(String(err?.stack ?? err)); failed++; }
  }
  console.log((cases.length - failed) + '/' + cases.length + ' passed');
  process.exitCode = failed ? 1 : 0;
}
