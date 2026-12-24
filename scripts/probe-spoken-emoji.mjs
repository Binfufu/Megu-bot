#!/usr/bin/env node
/**
 * **「按回复内容选表情」端到端探针**(群 @、私聊直答、合并和短答续接)。
 *
 * 形状照 `scripts/probe-group-anchor.mjs`:子进程跑**真实 `main()`**,只把 QQ 传输/令牌与
 * 模型换成夹具;断言落在**最终出站 payload** 上(逐条 `content` / `msgId` / `msgSeq`),
 * 不是纯函数、不是 grep、不是手写期望请求。
 *
 * 只用原创合成文本;不读真实聊天/日志/图片/角色卡;不启动真实网络。
 *
 * 用法:`node scripts/probe-spoken-emoji.mjs [--case <名字>]`
 */

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { syncBuiltinESMExports } from 'node:module';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..');
const MODEL_URL = 'https://invalid.test/v1/chat/completions';
const blocksOf = (content) => (Array.isArray(content) ? content : [{ type: 'text', text: String(content ?? '') }]);
const textOf = (content) => blocksOf(content).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
const lastUserText = (body) => {
  const messages = body?.messages ?? [];
  for (let i = messages.length - 1; i >= 0; i -= 1) if (messages[i].role === 'user') return textOf(messages[i].content);
  return '';
};

/** 合成回复。 */
const REPLY = {
  plain: '今天天气不错，我们去操场走走吧。',
  joy: '笑死，这也太逗了。第二句在这里。',
  amb: '笑死，我真的气死。',
  code: '笑死，看这段：\n```js\nfoo(1, 2);\n```\n就这样。',
  url: '笑死，详情看 https://example.invalid/a 。',
  own: '笑死，这也太逗了 😂。',
  kao: '笑死，这也太逗了 (￣ω￣;)。',
};

/** 覆盖文档:只留一条 sadness 候选(用于"语气与候选不匹配")。 */
const SADNESS_ONLY_OVERRIDE = {
  schemaVersion: 1,
  revision: 1,
  inheritDefault: false,
  overrides: {},
  removed: [],
  added: [{
    id: 'emoji-1f622-0001',
    glyph: '😢',
    codepoints: 'U+1F622',
    name: 'crying face',
    aliases: ['crying face'],
    rank: null,
    enabled: true,
    review: 'canonical',
    reason: null,
    affect: 'sadness',
    usages: [{ purpose: 'tone', label: '难过流泪', requiresTopic: false, topicHint: '', forbidden: [] }],
  }],
  order: [],
};

/** 覆盖文档:只留一条 topic-bound 候选(🛫),本轮不该被当成普通候选。 */
const TOPIC_BOUND_ONLY_OVERRIDE = {
  schemaVersion: 1,
  revision: 1,
  inheritDefault: false,
  overrides: {},
  removed: [],
  added: [{
    id: 'emoji-1f6eb-0001',
    glyph: '🛫',
    codepoints: 'U+1F6EB',
    name: 'airplane departure',
    aliases: ['airplane departure'],
    rank: null,
    enabled: true,
    review: 'canonical',
    reason: null,
    affect: 'joy',
    usages: [{
      purpose: 'topic-bound', label: '出发/起飞', requiresTopic: true,
      topicHint: '出发、起飞、赶行程', forbidden: [],
    }],
  }],
  order: [],
};

// 每项给出输入、模拟模型实际返回和独立的出站预期。未写 suffix 表示不追加。
const only = (library, reason) => ({ library, turns: [{ reason }] });
const OVERRIDE = { ...TOPIC_BOUND_ONLY_OVERRIDE, added: [{
  ...TOPIC_BOUND_ONLY_OVERRIDE.added[0], usages: SADNESS_ONLY_OVERRIDE.added[0].usages,
}] };
const CASES = {
  'default-library': { turns: [
    { reply: REPLY.plain, reason: 'tone_none' }, { reply: REPLY.amb, reason: 'tone_ambiguous' },
    { reply: REPLY.code, reason: 'body_blocked' }, { reply: REPLY.url, reason: 'body_blocked' },
    // T05:模型自写句尾 Emoji 走同一准入；本库 joy 候选齐全、概率 1，😂 获准保留（占槽不追加）。
    // 未获准颜文字（本场景 mood 关闭）从展示层移除且不补抽。
    { reply: REPLY.own, emoji: 1, reason: 'written_emoji_admitted' },
    { reply: REPLY.kao, kaomoji: 0, reason: 'written_kaomoji_removed' },
    { input: '帮我分析线程池死锁，给复现和修复步骤', preserve: true },
    { input: '有什么区别', preserve: true },
    { input: '看 https://example.invalid/x 这个', preserve: true },
    { input: '我住院了', reason: 'serious_hit' }, { reply: '气死了。', reason: 'scene_unknown' },
    { reply: '笑死' + '哈'.repeat(58), reason: 'length_limit' },
    { roll: 0.2, reason: 'chance_missed' },
    // T05：turn-4 获准的自写 😂 也计入 recent；turn-13 取首个未用 joy[0]，turn-14 因而取 joy[2]。
    { suffix: 0 }, { suffix: 2 }, { target: 'other', suffix: 0 },
  ] },
  'guard-off': { env: { QQBOT_SERIOUS_GUARD: '0' }, turns: [{ input: '我住院了', reason: 'serious_hit' }] },
  'affect-mismatch': { library: SADNESS_ONLY_OVERRIDE, turns: [
    { reason: 'affect_mismatch' }, { reply: '难过了。', suffix: '😢' },
  ] },
  'topic-bound-only': only(TOPIC_BOUND_ONLY_OVERRIDE, 'topic_required'),
  'override-positive': { library: OVERRIDE, turns: [{ suffix: '🛫' }] },
  'library-empty': only({ ...OVERRIDE, added: [] }, 'candidate_empty'),
  'library-unloaded': { rawLibrary: '{', turns: [{ reason: 'library_unavailable' }] },
  'library-off': { env: { QQBOT_SPOKEN_EMOJI_LIBRARY: '0' }, turns: [
    { reason: 'library_off' }, { direct: true, reason: 'library_off' },
  ] },
  'send-failure-no-ledger': { turns: [{ fail: true, suffix: 0 }, { suffix: 0 }, { suffix: 1 }] },
  'reply-tail': { env: { QQBOT_C2C_DEBOUNCE_MS: '65' }, turns: [
    { truncated: true, suffix: 0 },
    { truncated: true, reply: REPLY.plain, reason: 'tone_none' },
    { truncated: true, direct: true, burst: 2, suffix: 0 },
    { direct: true, burst: 1, suffix: 1 },
  ] },
  'reply-stats': { env: { QQBOT_STATS: 'true' }, turns: [
    { input: '给你一瓶蓝药', potion: true, suffix: 0 },
    { input: '再给你一瓶蓝药', potion: true, truncated: true, suffix: 1 },
    { suffix: 2 },
  ] },
  'private-direct': { turns: [
    { direct: true, suffix: 0 }, { direct: true, suffix: 1 },
    { direct: true, reset: true }, { direct: true, suffix: 0 },
  ] },
  'private-burst': { defaultWindow: true, turns: [
    { direct: true, burst: 1, suffix: 0 }, { direct: true, burst: 2, suffix: 1 },
    { direct: true, face: true, suffix: 2 }, { direct: true, reset: true },
  ] },
  'burst-failure': { env: { QQBOT_C2C_DEBOUNCE_MS: '65' }, turns: [
    { direct: true, burst: 1, fail: true, suffix: 0 },
    { direct: true, burst: 1, mention: false, suffix: 0 },
    { direct: true, burst: 2, first: '我住院了', reason: 'serious_hit' },
  ] },
  'group-clock': { turns: [
    { reply: '好耶。你几点到？', suffix: 0 },
    // T04：群聊续接（follow）已迁到真库准入；短答没有语气词时固定记录 tone_none，不再走旧池。
    // 续接行为仍逐项断言：自发入口交付、短答原文、主动消息不带 msg_id/msg_seq、零装饰。
    { follow: '六点', reply: '收到。', reason: 'tone_none' },
    { follow: '哦不对，七点', reply: '时间改好了。', reason: 'tone_none' },
  ] },
};

async function child(dir, caseName) {
  const spec = CASES[caseName];
  for (const key of Object.keys(process.env)) if (/^(QQ_|QQBOT_|DSH_)/.test(key)) delete process.env[key];
  const envFile = path.join(dir, 'bots', 'isolated-emoji-probe', '.env');
  fs.mkdirSync(path.dirname(envFile), { recursive: true });
  fs.writeFileSync(envFile, '');
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '你是隔离测试助手。');
  Object.assign(process.env, {
    QQBOT_ENV_FILE: envFile, QQ_APP_ID: 'isolated-test', QQ_CLIENT_SECRET: 'not-a-real-secret',
    QQBOT_ENGINE: 'own', QQBOT_LLM_KEY: 'fake-key', QQBOT_LLM_BASEURL: 'https://invalid.test/v1',
    QQBOT_WORKSPACE: dir, QQBOT_LOCK_FILE: path.join(dir, 'bot.lock'),
    QQBOT_STATE_DB: path.join(dir, 'state.db'), QQBOT_MEMORY_DB: path.join(dir, 'memory.db'),
    QQBOT_LOG_FILE: path.join(dir, 'bridge.log'), QQBOT_LEGACY_STATE_FILE: '',
    QQBOT_ACCESS_MODE: 'open', QQBOT_STATS: 'false', QQBOT_GROWTH: 'false',
    QQBOT_SELFCARE: 'false', QQBOT_WARMUP: 'false', QQBOT_MOOD: 'false',
    QQBOT_ANNOUNCE: 'false', QQBOT_ANNOUNCE_TRIGGER: 'manual', QQBOT_PANEL: 'false',
    QQBOT_MEMORY: 'true', QQBOT_MEMORY_SUMMARY: 'false', QQBOT_MEMORY_EMBEDDING: 'false',
    QQBOT_MEMORY_CONSOLIDATE_MINUTES: '0', QQBOT_MEMORY_ARCHIVE_MINUTES: '9999',
    QQBOT_WARMUP_TICK_MS: '50', QQBOT_C2C_DEBOUNCE_MS: '0', QQBOT_REPLY_JITTER_MS: '0',
    QQBOT_KEYWORD_JITTER_MS: 'off',
    QQBOT_GROUP_MODE: 'auto', QQBOT_GROUP_KEYWORDS: '测试助手',
    QQBOT_GROUP_DEBOUNCE_MS: '50', QQBOT_GROUP_COOLDOWN_MS: '1', QQBOT_GROUP_ENGAGED_COOLDOWN_MS: '1',
    QQBOT_GROUP_MIN_MESSAGES: '1', QQBOT_GROUP_WINDOW_MS: '60000', QQBOT_GROUP_GAP_MS: '0',
    QQBOT_MAX_IMAGES: '3', QQBOT_STYLE_PACK: 'legacy-online',
    // 段间打字间隔关掉(判据要的是"这一轮真的发完了");emoji 概率拉满 = 旧实现必发。
    QQBOT_SPOKEN_MAX_DELAY_MS: '0', QQBOT_SPOKEN_EMOJI_CHANCE: '1',
    QQBOT_SPOKEN_MAX_CHARS: '60',
    ...(spec.env ?? {}),
  });

  if (spec.defaultWindow) delete process.env.QQBOT_C2C_DEBOUNCE_MS;
  Object.assign(process.env, {
    QQBOT_GROUP_MIN_MESSAGES: '9', QQBOT_GROUP_COOLDOWN_MS: '120000', QQBOT_GROUP_ENGAGED_COOLDOWN_MS: '15000',
  });
  if (spec.library || spec.rawLibrary) {
    fs.writeFileSync(path.join(dir, 'emoji-library.json'), spec.rawLibrary ?? JSON.stringify(spec.library));
  }

  // 子进程只用公开回退和合成实例，在加载应用模块前隔离私有内容。
  for (const method of ['readFileSync', 'readdirSync']) {
    const original = fs[method];
    fs[method] = function (target, ...args) {
      if (typeof target !== 'number') {
        const relative = path.relative(ROOT, target instanceof URL ? fileURLToPath(target) : String(target)).replaceAll('\\', '/');
        if (/^content\/(?:local|packs|worlds)(?:\/|$)/i.test(relative)) {
          throw Object.assign(new Error('isolated fixture'), { code: 'ENOENT' });
        }
      }
      return original.call(this, target, ...args);
    };
  }
  syncBuiltinESMExports();
  const checks = [];
  const check = (name, ok) => checks.push({ name, ok: Boolean(ok) });
  let unexpected = 0;
  let rejections = 0;
  let errors = 0;
  let current;
  let loaded;
  let loadedLine = '';
  let failedLine = '';
  let gateway;
  const sent = [];
  const recorded = [];
  const requests = [];
  const routes = [];
  const reasons = [];
  const statusLines = [];
  const queued = [];
  process.on('unhandledRejection', () => { rejections += 1; });
  globalThis.WebSocket = class { constructor() { unexpected += 1; throw new Error('offline'); } };
  globalThis.fetch = async (url, options) => {
    const target = String(url);
    if (target === MODEL_URL) {
      const input = lastUserText(JSON.parse(options.body));
      const matches = current && input.includes(current.marker) && (!current.first || input.includes(current.first));
      const reply = matches ? current.reply : REPLY.plain;
      requests.push({ matches, reply });
      return { ok: true, status: 200, json: async () => ({
        choices: [{ message: { content: reply }, finish_reason: current?.truncated ? 'length' : 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }) };
    }
    const match = /^https:\/\/api\.bot\.qq\.com\/v2\/(users|groups)\/([^/]+)\/messages$/.exec(target);
    if (match && options.method === 'POST') {
      const body = JSON.parse(options.body);
      const failed = current?.fail && /\p{RGI_Emoji}/v.test(body.content);
      if (failed) current.fail = false;
      sent.push({ ...body, kind: match[1], target: match[2], failed });
      return { ok: !failed, status: failed ? 400 : 200, json: async () => failed ? { code: 40034006 } : { id: 'out-' + sent.length } };
    }
    if (target.startsWith('https://api.bot.qq.com/') && (options?.method ?? 'GET') === 'GET') {
      return { ok: true, status: 200, json: async () => ({}) };
    }
    unexpected += 1;
    throw new Error('offline');
  };
  const { log } = await import('../src/log.js');
  // 仅观察合成进程的固定完成信号，不读取日志文件，不收集原始日志。
  log.info = (line) => {
    if (line.startsWith('[emoji库] 已加载')) {
      loaded = /source=([a-z+-]+)/.exec(line)?.[1];
      loadedLine = line;
    }
    if (line.startsWith('[emoji] entry=')) statusLines.push(line);
    if (line.startsWith('已回复会话=')) routes.push('direct');
    if (line.startsWith('已回复(合并 ')) routes.push('burst-' + /合并 (\d+)/.exec(line)?.[1]);
    if (line.startsWith('自发发言 群=')) routes.push('follow');
    if (line.startsWith('连发合并：进窗口')) queued.push(line.includes('窗口 3000ms'));
  };
  log.warn = (line) => {
    if (line.startsWith('[emoji库] 未生效')) {
      loaded = 'unavailable';
      if (line.includes('error=')) failedLine = line;
    }
  };
  log.debug = (line) => {
    if (line.startsWith('[emoji] reason=')) reasons.push(line.slice('[emoji] reason='.length));
  };
  log.error = () => { errors += 1; };
  const { TokenManager, QqGateway } = await import('../src/qq.js');
  TokenManager.prototype.get = async () => 'fake-token';
  QqGateway.prototype.stop = function () {};
  QqGateway.prototype.start = function () {
    gateway = this;
    setImmediate(() => this.emit('ready', { user: { username: '隔离测试助手' } }));
  };
  const { SqliteStateStore } = await import('../src/sqlite-store.js');
  // 只观察本合成实例当次结算生成的增量，独立核对状态行的原文、位置和次数。
  const deltas = [];
  if (spec.turns.some((t) => t.potion)) {
    const { renderStatDeltas } = await import('../src/stats.js');
    const applyPotion = SqliteStateStore.prototype.applyPotion;
    SqliteStateStore.prototype.applyPotion = function (...args) {
      const result = applyPotion.apply(this, args);
      deltas.push(renderStatDeltas([result.event]));
      return result;
    };
  }
  const record = SqliteStateStore.prototype.recordOutbound;
  SqliteStateStore.prototype.recordOutbound = function (row) {
    const result = record.call(this, row);
    recorded.push(row.text);
    return result;
  };
  const { main } = await import('../src/index.js');
  const { splitSpokenLines } = await import('../src/mood.js');
  const { decorationRanges, libraryEligibleCounts } = await import('../src/spoken-emoji.js');
  const { EMOJI_LIBRARY_DEFAULT_FILE, EMOJI_TEST_FILE, parseEmojiTest, buildEffectiveLibrary, validateOverrideDocument } = await import('../src/emoji-library.js');
  const { isMergeable } = await import('../src/burst.js');
  Math.random = () => current?.roll ?? 0;
  await main();
  check('runtime-source', loaded === (spec.rawLibrary ? 'unavailable' : spec.library ? 'override-only' : 'default'));
  const std = parseEmojiTest(fs.readFileSync(path.join(ROOT, EMOJI_TEST_FILE), 'utf8'));
  const defaultLibrary = JSON.parse(fs.readFileSync(path.join(ROOT, EMOJI_LIBRARY_DEFAULT_FILE), 'utf8'));
  const snapshot = buildEffectiveLibrary({ defaultLibrary, std }).value;
  // T06：启动加载行必须带 revision/eligible/static（保留 source/条目/启用）；失败行只给固定码。
  const parsePairs = (text) => Object.fromEntries(String(text).split(' ').map((pair) => {
    const at = pair.indexOf('=');
    return at > 0 ? [pair.slice(0, at), pair.slice(at + 1)] : [pair, ''];
  }));
  const loadedPairs = loadedLine ? parsePairs(loadedLine.slice(loadedLine.indexOf('：') + 1)) : null;
  if (spec.rawLibrary) {
    check('runtime-loaded-fields', failedLine.includes('error=bad_json revision=0 eligible=0 static=0'));
  } else {
    const expectedInfo = spec.library
      ? (() => {
        const checked = validateOverrideDocument(spec.library, std, { knownIds: new Set(defaultLibrary.entries.map((one) => one.id)) });
        const built = buildEffectiveLibrary({ defaultLibrary, override: checked.value, std });
        return { total: built.value.counts.total, enabled: built.value.counts.enabled, ...libraryEligibleCounts(built.value) };
      })()
      : { total: 479, enabled: 78, eligible: 27, staticEligible: 30 };
    check('runtime-loaded-fields', Boolean(loadedPairs)
      && loadedPairs.source === (spec.library ? 'override-only' : 'default')
      && loadedPairs.revision === (spec.library ? '1' : '0')
      && loadedPairs['条目'] === String(expectedInfo.total)
      && loadedPairs['启用'] === String(expectedInfo.enabled)
      && loadedPairs.eligible === String(expectedInfo.eligible)
      && loadedPairs.static === String(expectedInfo.staticEligible));
  }
  const pool = snapshot.entries.filter((e) => e.sendable && e.affect && e.usages.some((usage) =>
    usage.requiresTopic === false && usage.purpose !== 'topic-bound'
    && usage.forbidden.every((s) => ['grief', 'serious-comfort'].includes(s))));
  const joy = pool.filter((e) => e.affect === 'joy').map((e) => e.glyph);
  check('default-pool', pool.length === 27 && joy.length === 9);
  check('routing', ['isFace', 'isPoke'].every((key) => !isMergeable({ scene: 'c2c', [key]: true }))
    && !isMergeable({ scene: 'c2c', content: '/重置' }));
  let sequence = 0;
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  for (const [i, scenario] of spec.turns.entries()) {
    const { input = '在吗', direct, burst, reset, follow, suffix, reply = REPLY.joy, target = 'fixture' } = scenario;
    const start = sent.length;
    const beforeRecorded = recorded.length;
    const beforeDeltas = deltas.length;
    const req = requests.length;
    const done = routes.length;
    const planned = reasons.length;
    const statusBefore = statusLines.length;
    const pending = queued.length;
    const marker = follow ?? `[[CASE:${i}]]`;
    current = { ...scenario, roll: follow ? 0.99 : scenario.roll, marker, reply };
    let message;
    for (let n = 0; n < (burst || 1); n++) {
      const content = reset ? '/重置' : follow ?? (burst === 2 && !n ? scenario.first ?? '先说第一句' : input + ' ' + marker);
      if (burst === 2 && !n) current.first = content;
      message = {
        scene: direct ? 'c2c' : 'group', senderId: direct ? target : 'speaker', senderName: '甲',
        targetId: target, content, images: [], messageId: 'in-' + ++sequence,
        isMention: scenario.mention ?? !follow, isFace: Boolean(scenario.face),
        replyToMessageId: null, mentions: [], timestamp: Date.now(),
      };
      gateway.emit('message', message);
      await sleep(30);
    }
    const deadline = Date.now() + 9000;
    const complete = () => reset ? recorded.length > beforeRecorded : routes.length > done;
    while (!complete() && Date.now() < deadline) await sleep(20);
    const verify = (name, ok) => check('turn-' + i + '-' + name, ok);
    verify('completed', complete());
    if (!complete()) break;
    const rows = sent.slice(start);
    const route = burst ? 'burst-' + burst : follow ? 'follow' : 'direct';
    verify('route', reset ? routes.length === done : routes.length === done + 1 && routes[done] === route);
    verify('window', queued.length === pending + (burst || 0)
      && (!spec.defaultWindow || queued.slice(pending).every(Boolean)));
    verify('model', reset ? requests.length === req : requests.length === req + 1
      && requests[req]?.matches && requests[req]?.reply === reply);
    let expected;
    if (reset) expected = ['（会话已重置，角色卡已重新加载）'];
    else if (scenario.preserve || reply === REPLY.code || reply === REPLY.url) expected = [reply];
    else if (reply === REPLY.joy) expected = ['笑死，这也太逗了', '第二句在这里'];
    else if (reply === '好耶。你几点到？') expected = ['好耶', '你几点到？'];
    // T05:未获准颜文字从展示层移除；自写获准 Emoji 保留原位置/空格（仅展示层处理）。
    else if (reply === REPLY.own) expected = ['笑死，这也太逗了😂'];
    else if (reply === REPLY.kao) expected = ['笑死，这也太逗了'];
    else expected = splitSpokenLines(reply, { maxChars: 60, maxLines: 5 });
    if (suffix !== undefined) expected[expected.length - 1] += typeof suffix === 'number' ? joy[suffix] : suffix;
    if (scenario.potion) {
      const delta = deltas[beforeDeltas];
      verify('potion', deltas.length === beforeDeltas + 1 && delta && rows[expected.length]?.content === delta);
      expected.push(delta);
    }
    if (scenario.truncated) {
      const note = '（回复达到输出长度上限，已被截断）';
      expected.push(note);
      verify('tail', rows.length > 1 && rows.at(-1).content === note);
    }
    verify('count', rows.length > 0 && rows.length === expected.length);
    const successful = rows.filter((row) => !row.failed);
    verify('delivered', successful.length > 0 && successful.length === expected.length - Number(!!scenario.fail)
      && !!rows.at(-1)?.failed === !!scenario.fail);
    verify('content', rows.length > 0 && rows.every((row, j) => row.content === expected[j]
      && row.content.replace(/\p{RGI_Emoji}/gv, '').trim().length > 0));
    verify('wire', rows.length > 0 && rows.every((row, j) => row.kind === (direct ? 'users' : 'groups')
      && row.target === target && row.msg_type === 0 && (follow ? row.msg_id === undefined && row.msg_seq === undefined
        : row.msg_id === message.messageId && row.msg_seq === j + 1)));
    const marks = rows.map((row) => decorationRanges(row.content));
    verify('decoration', rows.length > 0 && marks.flatMap((m) => m.emoji).length === (scenario.emoji ?? Number(suffix !== undefined))
      && marks.flatMap((m) => m.kaomoji).length === (scenario.kaomoji ?? 0));
    const reason = scenario.reason ?? (suffix !== undefined ? 'emoji_selected' : null);
    verify('reason', reason ? reasons.length === planned + 1 && reasons[planned] === reason : reasons.length === planned);
    // T06：每轮普通聊天恰好一行安全状态行（固定入口/结果/原因/0-1/来源；纯 ASCII 固定码）。
    const turnStatuses = statusLines.slice(statusBefore);
    const turnReasons = reasons.slice(planned);
    const expectedEntry = burst ? 'burst' : follow ? 'follow' : direct ? 'direct' : 'at';
    if (reset) {
      verify('status-none', turnStatuses.length === 0);
    } else {
      verify('status-one', turnStatuses.length === 1);
      const line = turnStatuses[0] ?? '';
      const fields = parsePairs(line.replace(/^\[emoji\] /u, ''));
      verify('status-shape', /^\[emoji\] entry=[a-z_]+ result=[a-z]+ reason=[a-z_]+ count=[01] source=[a-z_]+$/u.test(line)
        && !/[^\x20-\x7E]/u.test(line) && !/@|https?:|data:/i.test(line));
      verify('status-entry', fields.entry === expectedEntry);
      verify('status-outcome', scenario.fail
        ? fields.result === 'failed' && fields.reason === 'send_failed' && fields.count === '0'
          && ['auto', 'written', 'kaomoji'].includes(fields.source)
        : fields.result === 'delivered'
          ? fields.count === '1' && ['auto', 'written', 'kaomoji'].includes(fields.source)
            && fields.reason === turnReasons[turnReasons.length - 1]
          : fields.result === 'skipped' && fields.count === '0' && fields.source === 'none'
            && (turnReasons.length
              ? fields.reason === turnReasons[turnReasons.length - 1]
              : ['mode_not_chat', 'format_preserved'].includes(fields.reason)));
    }
    verify('cleanup', !['__onFirstDelivered', '__onChunkDelivered', '__onSpokenLineDelivered'].some((k) => k in message));
    if (follow) {
      // 续接轮：短答必须单条原文送达、走主动消息、固定 tone_none（不回落旧池），不因迁移放宽。
      verify('follow-continuation', rows.length === 1 && rows[0].content === expected[0]
        && rows[0].kind === 'groups' && rows[0].target === target
        && rows[0].msg_id === undefined && rows[0].msg_seq === undefined
        && reasons.length === planned + 1 && reasons[planned] === 'tone_none');
    }
  }
  const delivered = sent.filter((row) => !row.failed);
  check('outbound', recorded.length > 0 && delivered.length === recorded.length
    && recorded.every((text, i) => text === delivered[i].content));
  check('offline', unexpected === 0);
  check('no-errors', errors === 0 && rejections === 0);
  fs.writeFileSync(path.join(dir, 'probe.json'), JSON.stringify({ case: caseName, checks }));
  process.exit(checks.every((row) => row.ok) ? 0 : 1);
}

export function probeSpokenEmoji(dir, caseName) {
  const spec = CASES[caseName];
  fs.mkdirSync(dir, { recursive: true });
  const base = fs.mkdtempSync(path.join(dir, 'run-'));
  const result = spawnSync(process.execPath, [SELF, '--child', base, caseName],
    { stdio: 'ignore', timeout: 90_000, env: { ...process.env, TEMP: base, TMP: base, TMPDIR: base } });
  let report;
  try { report = JSON.parse(fs.readFileSync(path.join(base, 'probe.json'), 'utf8')); }
  catch { report = null; }
  const checks = report?.checks;
  const valid = report?.case === caseName && Array.isArray(checks)
    && checks.every((item) => typeof item?.ok === 'boolean' && /^[a-z0-9-]+$/.test(item.name))
    && checks.length === new Set(checks.map((row) => row.name)).size;
  if (!valid) {
    report = { case: caseName, checks: [{ name: 'invalid-report', ok: false }] };
  } else if (checks.length !== 7 + spec.turns.reduce((n, t) => n + 11 + Number(!!t.truncated) + Number(!!t.potion) + Number(!!t.follow) + (t.reset ? 1 : 4), 0)) {
    checks.push({ name: 'incomplete-report', ok: false });
  }
  if (result.error || result.signal || (result.status !== 0 && !report.checks.some((row) => !row.ok))) {
    report.checks.push({ name: 'child-exit', ok: false });
  }
  return { status: result.status, report };
}

if (process.argv[2] === '--child') {
  await child(process.argv[3], process.argv[4]);
} else if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  const only = process.argv.indexOf('--case');
  const names = only < 0 ? Object.keys(CASES) : [process.argv[only + 1]];
  if (!names.length || names.some((name) => !Object.hasOwn(CASES, name))) process.exit(2);
  const base = path.resolve('data/index/emoji-finish/T07H', 'spoken-' + Date.now());
  let failed = 0;
  let total = 0;
  for (const name of names) {
    const { status, report } = probeSpokenEmoji(path.join(base, name), name);
    const bad = report.checks.filter((row) => !row.ok);
    total += report.checks.length;
    failed += bad.length;
    console.log(`${bad.length ? 'FAIL' : 'PASS'} ${name} (exit ${status}, ${report.checks.length - bad.length}/${report.checks.length})`);
    for (const row of bad) console.log('  FAIL ' + row.name);
  }
  console.log(`${names.length} cases, ${total - failed}/${total} checks, ${failed} failed`);
  process.exitCode = failed ? 1 : 0;
}
