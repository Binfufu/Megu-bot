#!/usr/bin/env node
/**
 * T05 模型正文自写装饰「同一准入」QQ 真入口 E2E。
 *
 * 子进程跑真实 `main()` + 假模型/假 QQ；断言落在最终 QQ payload、出站留痕、
 * 未装饰历史、语义续接（问句/确认）与实例 Emoji recent 账本上。
 * 只用合成夹具；不读真实聊天/日志/角色卡/世界书；不联网。
 *
 * 用法：node scripts/probe-emoji-display.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..');
const MODEL_URL = 'https://invalid.test/v1/chat/completions';
const FACE = '(￣ω￣;)';
const SCENARIOS = [
  'group-written-admitted', 'group-written-rejected-tone', 'group-written-rejected-affect',
  'group-approved-kaomoji', 'group-approved-plus-emoji', 'group-unapproved-kaomoji',
  'group-multi-emoji', 'group-code-emoji', 'group-url-emoji', 'group-tail-written',
  'private-written', 'group-question-written', 'group-question-approved', 'group-fail-no-ledger',
  'group-only-decoration', 'group-auto-regression',
  'group-question-written-follow1', 'group-question-written-follow2',
  'group-question-approved-ack', 'group-question-approved-follow',
  'tail-auto', 'tail-auto-follow', 'tail-written', 'tail-written-follow',
  'tail-face', 'tail-face-follow', 'punct-written', 'protected-inline',
  'chat-log', 'chat-python', 'chat-api', 'chat-inline', 'cry-face', 'ascii-face', 'content-fruit', 'content-number',
];

function isolate(dir) {
  for (const key of Object.keys(process.env)) if (/^(QQ_|QQBOT_|DSH_)/.test(key)) delete process.env[key];
  const envFile = path.join(dir, 'bots', 'fixture', '.env');
  fs.mkdirSync(path.dirname(envFile), { recursive: true });
  fs.writeFileSync(envFile, '');
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '合成测试助手');
  Object.assign(process.env, {
    QQBOT_ENV_FILE: envFile, QQ_APP_ID: 'fixture', QQ_CLIENT_SECRET: 'fixture',
    QQBOT_ENGINE: 'own', QQBOT_LLM_KEY: 'fixture', QQBOT_LLM_BASEURL: 'https://invalid.test/v1',
    QQBOT_WORKSPACE: dir, QQBOT_LOCK_FILE: path.join(dir, 'bot.lock'),
    QQBOT_STATE_DB: path.join(dir, 'state.db'), QQBOT_MEMORY_DB: path.join(dir, 'memory.db'),
    QQBOT_LOG_FILE: path.join(dir, 'bridge.log'), QQBOT_LEGACY_STATE_FILE: '',
    QQBOT_ACCESS_MODE: 'open', QQBOT_STATS: 'true', QQBOT_GROWTH: 'false',
    QQBOT_SELFCARE: 'false', QQBOT_WARMUP: 'false', QQBOT_ANNOUNCE: 'false',
    QQBOT_ANNOUNCE_TRIGGER: 'manual', QQBOT_PANEL: 'false', QQBOT_MEMORY: 'true',
    QQBOT_MEMORY_SUMMARY: 'false', QQBOT_MEMORY_EMBEDDING: 'false',
    QQBOT_MEMORY_CONSOLIDATE_MINUTES: '0', QQBOT_MEMORY_ARCHIVE_MINUTES: '9999',
    QQBOT_MOOD: 'true', QQBOT_MOOD_KAOMOJI_CHANCE: '0', QQBOT_SERIOUS_GUARD: '1',
    QQBOT_REPLY_JITTER_MS: '0', QQBOT_KEYWORD_JITTER_MS: 'off',
    QQBOT_C2C_DEBOUNCE_MS: '0', QQBOT_GROUP_MODE: 'auto', QQBOT_GROUP_KEYWORDS: '测试助手',
    QQBOT_GROUP_DEBOUNCE_MS: '50', QQBOT_GROUP_GAP_MS: '0',
    QQBOT_GROUP_WINDOW_MS: '60000', QQBOT_GROUP_MIN_MESSAGES: '9',
    QQBOT_GROUP_COOLDOWN_MS: '120000', QQBOT_GROUP_ENGAGED_COOLDOWN_MS: '15000',
    QQBOT_MAX_IMAGES: '3', QQBOT_STYLE_PACK: 'legacy-online',
    QQBOT_SPOKEN_MAX_DELAY_MS: '0', QQBOT_SPOKEN_EMOJI_CHANCE: '1', QQBOT_SPOKEN_MAX_CHARS: '60',
  });
}

function expose() {
  registerHooks({
    load(url, context, next) {
      const result = next(url, context);
      if (url.endsWith('/src/mood.js') && globalThis.fixtureMoodHook) {
        return {
          ...result,
          source: String(result.source).replace('export function decideMood(', 'function originalMood(') +
            '\nexport function decideMood(...args) { const base = originalMood(...args); return globalThis.fixtureMood ? { ...base, kaomoji: globalThis.fixtureMood } : base; }',
        };
      }
      if (!url.endsWith('/src/index.js')) return result;
      let source = String(result.source);
      const insert = (at, code) => {
        if (source.split(at).length !== 2) throw new Error('missing hook: ' + at);
        source = source.replace(at, code + '\n' + at);
      };
      insert("  gateway.on('message', (message) => {", [
        'globalThis.active = { handleMessage, groupContext, stateStore, emojiLedger, conversationKeyFor, sessionIdFor };',
      ].join('\n'));
      insert('    if (!config.policy.growth.enabled) return null;', 'globalThis.turnFixture?.history.push(turn.replyText);');
      // 捕获异步续接的真实完成信号。仅部分失败用例缩小出站切口，制造展示和语义块数不等。
      source = source.replaceAll('void maybeGroupReply(message.targetId,', 'globalThis.turnFixture.follow = maybeGroupReply(message.targetId,')
        .replace('chunkText(cleaned, config.policy.maxChars)', 'chunkText(cleaned, globalThis.turnFixture.width ?? config.policy.maxChars)');
      return { ...result, source };
    },
  });
}

async function child(dir) {
  isolate(dir);
  globalThis.fixtureMoodHook = true;
  globalThis.fixtureMood = null;
  const checks = [];
  const check = (name, ok) => { if (!/^[a-z0-9-]+$/.test(name)) throw new Error('bad check name'); checks.push({ name, ok: Boolean(ok) }); };
  expose();
  let current = null;
  let errors = 0;
  let rejections = 0;
  let unexpected = 0;
  let sequence = 0;
  let loadedLine = '';
  const parsePairs = (text) => Object.fromEntries(String(text).split(' ').map((pair) => {
    const at = pair.indexOf('=');
    return at > 0 ? [pair.slice(0, at), pair.slice(at + 1)] : [pair, ''];
  }));
  process.on('unhandledRejection', () => { rejections += 1; });
  globalThis.WebSocket = class { constructor() { unexpected += 1; throw new Error('offline'); } };
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target === MODEL_URL) {
      current.requests.push(lastUserText(JSON.parse(options.body)));
      return {
        ok: true,
        status: 200,
        json: async () => ({
          choices: [{ message: { content: current.reply }, finish_reason: current.truncated ? 'length' : 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }),
      };
    }
    const match = /^https:\/\/api\.bot\.qq\.com\/v2\/(users|groups)\/([^/]+)\/messages$/.exec(target);
    if (match && options.method === 'POST') {
      const body = JSON.parse(options.body);
      const failed = current.failAt === current.sent.length + 1 || Boolean(current.fail) && /\p{RGI_Emoji}/v.test(body.content);
      if (failed) current.fail = false;
      current.sent.push({ ...body, kind: match[1], target: match[2], failed });
      return {
        ok: !failed, status: failed ? 400 : 200,
        json: async () => (failed ? { code: 40034006 } : { id: 'out-' + (++sequence) }),
      };
    }
    if (target.startsWith('https://api.bot.qq.com/') && (options.method ?? 'GET') === 'GET') {
      return { ok: true, status: 200, json: async () => ({}) };
    }
    unexpected += 1;
    throw new Error('offline');
  };
  Math.random = () => current?.roll ?? 0;
  const { log } = await import('../src/log.js');
  log.error = () => { errors += 1; };
  log.warn = () => {};
  log.info = (line) => {
    if (String(line).startsWith('[emoji库] 已加载')) loadedLine = String(line);
    if (String(line).startsWith('[emoji] entry=')) current?.statuses.push(String(line));
  };
  log.debug = (line) => {
    if (line.startsWith('[emoji] reason=')) current.reasons.push(line.slice('[emoji] reason='.length));
  };
  const { TokenManager, QqGateway } = await import('../src/qq.js');
  TokenManager.prototype.get = async () => 'fixture';
  QqGateway.prototype.stop = () => {};
  QqGateway.prototype.start = function () {
    setImmediate(() => this.emit('ready', { user: { username: '测试助手' } }));
  };
  const { main } = await import('../src/index.js');
  await main();
  check('startup-loaded-fields', loadedLine.includes('source=default revision=0 条目=479 启用=78 eligible=27 static=30'));
  const active = globalThis.active;
  const originalRecord = active.stateStore.recordOutbound.bind(active.stateStore);
  active.stateStore.recordOutbound = (row) => {
    current.recorded.push(row.text);
    return originalRecord(row);
  };
  const delivered = active.groupContext.delivered.bind(active.groupContext);
  active.groupContext.delivered = (...args) => {
    current.semantic.push(args[3]);
    return delivered(...args);
  };
  const emojiModule = await import('../src/spoken-emoji.js');
  // 基线（无 T05 导出）退回旧范围统计，让探针如实报告行为红而不是在导入处中断。
  const displayDecorationRanges = emojiModule.displayDecorationRanges
    ?? ((text) => emojiModule.decorationRanges(text));
  const { EMOJI_LIBRARY_DEFAULT_FILE, EMOJI_TEST_FILE, parseEmojiTest, buildEffectiveLibrary } = await import('../src/emoji-library.js');
  const std = parseEmojiTest(fs.readFileSync(path.join(ROOT, EMOJI_TEST_FILE), 'utf8'));
  const defaultLibrary = JSON.parse(fs.readFileSync(path.join(ROOT, EMOJI_LIBRARY_DEFAULT_FILE), 'utf8'));
  const snapshot = buildEffectiveLibrary({ defaultLibrary, std }).value;
  const joyPool = snapshot.entries.filter((e) => e.sendable && e.affect === 'joy' && e.usages.some((u) =>
    u.requiresTopic === false && u.purpose !== 'topic-bound'
    && u.forbidden.every((s) => ['grief', 'serious-comfort'].includes(s)))).map((e) => e.glyph);
  check('pool-joy', joyPool.length === 9);


  let counter = 0;
  async function turn({ scene = 'group', id = 'fixture', reply, content = '测试助手 在吗', isMention = true, mood = null, fail = false, roll = 0, truncated = false, width, failAt }) {
    current = globalThis.turnFixture = { reply, mood, fail, roll, truncated, width, failAt, semantic: [], sent: [], reasons: [], history: [], recorded: [], requests: [], statuses: [] };
    globalThis.fixtureMood = mood;
    const messageId = 'in-' + (++counter);
    const senderId = scene === 'c2c' ? 'user-openid' : 'speaker';
    await active.handleMessage({
      scene, targetId: id, senderId, senderName: '甲', messageId, timestamp: Date.now(),
      content, images: [], isMention, isPoke: false, isFace: false, mentions: [], replyToMessageId: null,
    });
    await current.follow;
    return {
      ...current, messageId, kind: scene === 'c2c' ? 'users' : 'groups', target: id,
      key: active.conversationKeyFor({ scene, targetId: id }), ledger: active.emojiLedger,
    };
  }

  function verify(name, t, { expected, reasons = [], statusReason = reasons[0], emoji = 0, kaomoji = 0, rawEmoji = emoji, follow = false, history, recent, fail = false }) {
    const prefix = name + '-';
    const sent = t.sent;
    const successful = sent.filter((row) => !row.failed);
    const payload = sent.map((row) => row.content);
    check(prefix + 'payload', sent.length === expected.length && payload.every((text, i) => text === expected[i]));
    check(prefix + 'wire', sent.every((row, i) => row.kind === t.kind && row.target === t.target && row.msg_type === 0
      && (follow ? row.msg_id === undefined && row.msg_seq === undefined : row.msg_id === t.messageId && row.msg_seq === i + 1)));
    check(prefix + 'delivered', successful.length === expected.length - Number(!!fail) && successful.every((row, i) => row.content === expected[i]));
    check(prefix + 'reason', t.reasons.length === reasons.length && t.reasons.every((code, i) => code === reasons[i]));
    // 装饰判定看整条回复语境（前一句的语气词可决定句尾 Emoji 是否装饰），与规划层同一口径。
    const visible = displayDecorationRanges(payload.join('\n'));
    check(prefix + 'decoration', visible.emoji.length === emoji
      && visible.kaomoji.length === kaomoji
      && !(visible.emoji.length > 0 && visible.kaomoji.length > 0)
      && visible.emoji.length + visible.kaomoji.length <= 1);
    const rawCount = payload.flatMap((text) => text.match(/\p{RGI_Emoji}/gv) ?? []).length;
    check(prefix + 'raw-emoji', rawCount === rawEmoji);
    check(prefix + 'recorded', fail
      ? t.recorded.length === 0
      : t.recorded.length === successful.length && t.recorded.every((text, i) => text === successful[i].content));
    if (history !== undefined) {
      check(prefix + 'history', t.history.length === history.length && t.history.every((text, i) => text === history[i]));
    }
    if (recent !== undefined) {
      const actual = active.emojiLedger.recent(t.key);
      check(prefix + 'recent', actual.length === recent.length && actual.every((glyph, i) => glyph === recent[i]));
    }
    // T06：每轮恰好一行安全状态行；入口按真实路由固定映射（follow / direct / at），
    // 结果按实际送达区分 delivered / failed / skipped，且行内只有固定枚举/数字。
    const statuses = t.statuses ?? [];
    check(prefix + 'status-one', statuses.length === 1);
    const line = statuses[0] ?? '';
    const fields = parsePairs(line.replace(/^\[emoji\] /u, ''));
    check(prefix + 'status-shape', /^\[emoji\] entry=[a-z_]+ result=[a-z]+ reason=[a-z_]+ count=[01] source=[a-z_]+$/u.test(line)
      && !/[^\x20-\x7E]/u.test(line) && !/@|https?:|data:/i.test(line));
    check(prefix + 'status-entry', fields.entry === (follow ? 'follow' : t.kind === 'users' ? 'direct' : 'at'));
    const expectedStatus = fail
      ? { result: 'failed', reason: 'send_failed', count: '0', source: emoji > 0 && reasons.includes('written_emoji_admitted') ? 'written' : emoji > 0 ? 'auto' : 'kaomoji' }
      : emoji > 0 || kaomoji > 0
        ? { result: 'delivered', reason: reasons[0], count: '1', source: emoji > 0 ? (reasons.includes('written_emoji_admitted') ? 'written' : 'auto') : 'kaomoji' }
        : { result: 'skipped', reason: statusReason, count: '0', source: 'none' };
    check(prefix + 'status-outcome', fields.result === expectedStatus.result && fields.reason === expectedStatus.reason
      && fields.count === expectedStatus.count && fields.source === expectedStatus.source);
  }

  // 1) 群 @：自写句尾 Emoji 获准 → 保留原枚、不追加、记账、原文入历史。
  const r1 = '笑死，这也太逗了 😂。';
  let t = await turn({ id: 'fixture', reply: r1 });
  verify('group-written-admitted', t, {
    expected: ['笑死，这也太逗了😂'], reasons: ['written_emoji_admitted'], emoji: 1, history: [r1], recent: ['😂'],
  });

  // 2) 未获准（无语气）→ 移除、不补抽、不记账；历史仍是原文。
  const r2 = '今天天气不错，我们去操场走走吧 😂。';
  t = await turn({ id: 'fixture', reply: r2 });
  verify('group-written-rejected-tone', t, {
    expected: ['今天天气不错，我们去操场走走吧'], reasons: ['written_emoji_rejected'], emoji: 0, history: [r2], recent: ['😂'],
  });

  // 3) 未获准（affect 不匹配）→ 移除、不补抽。
  const r3 = '呜呜，真的好难过 😂。';
  t = await turn({ id: 'fixture', reply: r3 });
  verify('group-written-rejected-affect', t, {
    expected: ['呜呜，真的好难过'], reasons: ['written_emoji_rejected'], emoji: 0, history: [r3], recent: ['😂'],
  });

  // 4) 获准颜文字（mood 本轮完整字面）→ 保留、不追加 Emoji、不写 Emoji recent。
  const r4 = '好耶，今天真开心(￣ω￣;)。';
  t = await turn({ id: 'fixture', reply: r4, mood: FACE });
  verify('group-approved-kaomoji', t, {
    expected: ['好耶，今天真开心(￣ω￣;)'], reasons: ['kaomoji_present'], emoji: 0, kaomoji: 1, history: [r4], recent: ['😂'],
  });

  // 5) 获准颜文字 + Emoji 混写 → 只留颜文字，Emoji 移除、不记账。
  const r5 = '笑死😂，今天真开心(￣ω￣;)。';
  t = await turn({ id: 'fixture', reply: r5, mood: FACE });
  verify('group-approved-plus-emoji', t, {
    expected: ['笑死，今天真开心(￣ω￣;)'], reasons: ['kaomoji_present'], emoji: 0, kaomoji: 1, history: [r5], recent: ['😂'],
  });

  // 6) 未获准颜文字（mood 未给）→ 移除、不补抽。
  const r6 = '好耶，今天真开心(・ω・)。';
  t = await turn({ id: 'fixture', reply: r6 });
  verify('group-unapproved-kaomoji', t, {
    expected: ['好耶，今天真开心'], reasons: ['written_kaomoji_removed'], emoji: 0, history: [r6], recent: ['😂'],
  });

  // 7) 多枚 Emoji → 全部移除、不补抽、不出现第二枚。
  const r7 = '笑死😂😂。';
  t = await turn({ id: 'fixture', reply: r7 });
  verify('group-multi-emoji', t, {
    expected: ['笑死'], reasons: ['written_multi_removed'], emoji: 0, history: [r7], recent: ['😂'],
  });

  // 8) 伪代码里的 Emoji：受保护原样保留，不追加、不误删。
  const r8 = '笑死，看这段：\n```js\nfoo(1, 2); // 😂\n```\n就这样。';
  t = await turn({ id: 'fixture', reply: r8 });
  verify('group-code-emoji', t, {
    expected: [r8],
    reasons: ['body_blocked'], emoji: 0, rawEmoji: 1, history: [r8], recent: ['😂'],
  });
  check('group-code-emoji-kept', t.sent.map((row) => row.content).join('\n').includes('foo(1, 2); // 😂'));

  // 9) 链接里的 Emoji：受保护原样保留，不追加。
  const r9 = '笑死，详情看 https://example.invalid/a😂 。';
  t = await turn({ id: 'fixture', reply: r9 });
  verify('group-url-emoji', t, {
    expected: [r9],
    reasons: ['body_blocked'], emoji: 0, rawEmoji: 1, history: [r9], recent: ['😂'],
  });
  check('group-url-emoji-kept', t.sent.map((row) => row.content).join('\n').includes('https://example.invalid/a😂'));

  // 10) 尾行（状态增量）只处理角色台词：自写获准 Emoji 保留、尾行不被贴/剥。
  const r10 = '笑死😂。';
  t = await turn({ id: 'fixture-w', reply: r10, content: '给你一瓶蓝药' });
  const delta = t.sent[1]?.content ?? '';
  verify('group-tail-written', t, {
    expected: ['笑死😂', delta], reasons: ['written_emoji_admitted'], emoji: 1, history: [r10 + '\n' + delta], recent: ['😂'],
  });
  check('group-tail-delta', /^\[/.test(delta) && delta.length > 2);

  // 11) 私聊直答：自写获准 Emoji 同样保留、独立会话键记账。
  const r11 = '笑死😄。';
  t = await turn({ scene: 'c2c', id: 'user-openid', reply: r11, content: '在吗' });
  verify('private-written', t, {
    expected: ['笑死😄'], reasons: ['written_emoji_admitted'], emoji: 1, history: [r11], recent: ['😄'],
  });
  check('private-key', t.key.includes('c2c'));

  // 12) 群问句：自写获准 Emoji 只从语义文本剥离 → 群上下文本轮仍识别问句，短答/纠正续接。
  const wj = await turn({ id: 'clock-w', reply: '好耶。你几点到？😂' });
  verify('group-question-written', wj, {
    expected: ['好耶', '你几点到？😂'], reasons: ['written_emoji_admitted'], emoji: 1, history: ['好耶。你几点到？😂'], recent: ['😂'],
  });
  const wf1 = await turn({ id: 'clock-w', reply: '收到。', content: '六点', isMention: false });
  verify('group-question-written-follow1', wf1, {
    expected: ['收到'], reasons: ['tone_none'], follow: true, history: ['收到。'], recent: ['😂'],
  });
  const wf2 = await turn({ id: 'clock-w', reply: '时间改好了。', content: '哦不对，七点', isMention: false });
  verify('group-question-written-follow2', wf2, {
    expected: ['时间改好了'], reasons: ['tone_none'], follow: true, history: ['时间改好了。'], recent: ['😂'],
  });

  // 13) 群问句 + 确认：获准颜文字剥离语义后仍识别问句；确认收到后仍识别钟点纠正。
  const kq = await turn({ id: 'clock-k', reply: '好耶。你几点到？(￣ω￣;)', mood: FACE });
  verify('group-question-approved', kq, {
    expected: ['好耶', '你几点到？(￣ω￣;)'], reasons: ['kaomoji_present'], emoji: 0, kaomoji: 1,
    history: ['好耶。你几点到？(￣ω￣;)'], recent: [],
  });
  const ka = await turn({ id: 'clock-k', reply: '收到(￣ω￣;)', content: '六点', isMention: false, mood: FACE });
  verify('group-question-approved-ack', ka, {
    expected: ['收到(￣ω￣;)'], reasons: ['kaomoji_present'], emoji: 0, kaomoji: 1, follow: true,
    history: ['收到(￣ω￣;)'], recent: [],
  });
  const kc = await turn({ id: 'clock-k', reply: '时间改好了(￣ω￣;)', content: '哦不对，七点', isMention: false, mood: FACE });
  verify('group-question-approved-follow', kc, {
    expected: ['时间改好了(￣ω￣;)'], reasons: ['kaomoji_present'], emoji: 0, kaomoji: 1, follow: true,
    history: ['时间改好了(￣ω￣;)'], recent: [],
  });

  // 14) 发送失败：自写获准 Emoji 不记账、pending 释放、不补抽。
  const rf = '笑死😂。';
  t = await turn({ id: 'fail-g', reply: rf, fail: true });
  verify('group-fail-no-ledger', t, {
    expected: ['笑死😂'], reasons: ['written_emoji_admitted'], emoji: 1, fail: true, recent: [],
  });
  check('group-fail-no-pending', active.emojiLedger.recentForSelection(t.key).length === 0);
  check('group-fail-history-skipped', t.history.length === 0);

  // 15) 只有未获准装饰：整条移除，不发空段/独立装饰泡。
  t = await turn({ id: 'only-d', reply: '(・ω・)' });
  verify('group-only-decoration', t, {
    expected: [], reasons: ['written_kaomoji_removed'], emoji: 0, recent: [],
  });
  check('group-only-decoration-nothing-sent', t.recorded.length === 0 && t.history.length === 0);

  // 16) 无自写装饰：自动路径与 T02/T03/T04 同口径（取本组首个 joy 候选）。
  const ra = '笑死，这也太逗了。第二句在这里。';
  t = await turn({ id: 'auto-g', reply: ra });
  verify('group-auto-regression', t, {
    expected: ['笑死，这也太逗了', '第二句在这里' + joyPool[0]], reasons: ['emoji_selected'], emoji: 1,
    history: [ra], recent: [joyPool[0]],
  });

  // 实际 GroupContext 既要认出问句，也不能看到未送达的后半句或程序尾行。
  for (const [name, mark, reason] of [
    ['auto', joyPool[0], 'emoji_selected'], ['written', '😂', 'written_emoji_admitted'], ['face', FACE, 'kaomoji_present'],
  ]) {
    const id = 'tail-' + name;
    const isFace = name === 'face';
    const reply = '好耶。你几点到？' + (name === 'auto' ? '' : mark);
    const ask = await turn({ id, reply, mood: isFace ? FACE : null, truncated: true, content: '给你一瓶蓝药' });
    const amount = ask.sent[2]?.content ?? '';
    const note = '（回复达到输出长度上限，已被截断）';
    const recent = isFace ? [] : [mark];
    check(id + '-delta', /^\[.+\]$/u.test(amount));
    check(id + '-semantic', JSON.stringify(ask.semantic) === JSON.stringify(['好耶', '你几点到？']));
    verify(id, ask, {
      expected: ['好耶', '你几点到？' + mark, amount, note], reasons: [reason],
      emoji: Number(!isFace), kaomoji: Number(isFace), recent, history: [[reply, amount, note].join('\n')],
    });
    const answer = await turn({ id, reply: '收到。', content: '六点', isMention: false });
    verify(id + '-follow', answer, {
      expected: ['收到'], reasons: ['tone_none'], follow: true, history: ['收到。'], recent,
    });
  }
  const punctuation = '笑死😂！  ！';
  verify('punct-written', await turn({ id: 'punct', reply: punctuation }), {
    expected: ['笑死😂！！'], reasons: ['written_emoji_admitted'], emoji: 1, recent: ['😂'], history: [punctuation],
  });
  const inline = '看 `a;  b 😂` 与 https://example.invalid/中文😂?图=😄';
  verify('protected-inline', await turn({ id: 'inline', reply: inline }), {
    expected: [inline], reasons: ['body_blocked'], rawEmoji: 3, history: [inline], recent: [],
  });
  for (const [name, content] of [
    ['chat-log', '我住院了，今天写日志'], ['chat-python', '今天学 Python'],
    ['chat-api', '我住院了，今天看 API'], ['chat-inline', '我住院了，今天看 `x`'],
  ]) {
    const reply = '笑死😂(・ω・)';
    verify(name, await turn({ id: name, content, reply }), {
      expected: ['笑死'], history: [reply], recent: [], statusReason: 'format_preserved',
    });
  }
  for (const [name, reply, expected, reason, rawEmoji] of [
    ['cry-face', '笑死(╥﹏╥)😂', '笑死', 'written_multi_removed', 0],
    ['ascii-face', '笑死(T^T)😂', '笑死', 'written_multi_removed', 0],
    ['content-fruit', '我选🍎，你呢？', '我选🍎，你呢？', 'body_blocked', 1],
    ['content-number', '最小值（0.0）不能再低了。', '最小值（0.0）不能再低了。', 'body_blocked', 0],
  ]) {
    verify(name, await turn({ id: name, reply }), {
      expected: [expected], reasons: [reason], rawEmoji, history: [reply], recent: [],
    });
  }
  const part = await turn({ id: 'partial', reply: '好的(^_^)你几点到？', mood: '(^_^)', width: 8, failAt: 2 });
  check('partial-wire', JSON.stringify(part.sent.map(row => [row.content, row.msg_seq, row.failed]))
    === JSON.stringify([['好的(^_^)你', 1, false], ['几点到？', 2, true]]));
  check('partial-recorded', JSON.stringify(part.recorded) === JSON.stringify(['好的(^_^)你']));
  check('partial-semantic', JSON.stringify(part.semantic) === JSON.stringify(['好的你']));
  check('partial-status', part.statuses.length === 1 && part.statuses[0] === '[emoji] entry=at result=failed reason=send_failed count=0 source=kaomoji');
  check('partial-route', active.groupContext.route({
    targetId: 'partial', senderId: 'speaker', content: '六点', messageId: 'after-failure',
  }, [], null) === 'ambient');
  check('transport', unexpected === 0 && errors === 0 && rejections === 0);
  fs.writeFileSync(path.join(dir, 'probe.json'), JSON.stringify({ complete: true, checks }));
  process.exit(checks.every((row) => row.ok) ? 0 : 1);
}

function lastUserText(body) {
  const messages = body?.messages ?? [];
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].role === 'user') {
      const content = messages[i].content;
      return Array.isArray(content) ? content.filter((b) => b.type === 'text').map((b) => b.text).join('\n') : String(content ?? '');
    }
  }
  return '';
}

if (process.argv[2] === '--child') {
  try { await child(process.argv[3]); } catch (err) {

    process.exit(1);
  }
} else if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  const outDir = path.resolve('data/index/emoji-finish/T07H', 'probe-display-' + Date.now());
  fs.mkdirSync(outDir, { recursive: true });
  const base = fs.mkdtempSync(path.join(outDir, 'run-'));
  const result = spawnSync(process.execPath, [SELF, '--child', base], {
    stdio: 'ignore', timeout: 120_000, env: { ...process.env, TEMP: base, TMP: base, TMPDIR: base },
  });
  let report = null;
  try { report = JSON.parse(fs.readFileSync(path.join(base, 'probe.json'), 'utf8')); } catch { report = null; }
  const checks = report?.checks;
  const valid = report?.complete === true && Array.isArray(checks)
    && checks.every((row) => typeof row?.ok === 'boolean' && /^[a-z0-9-]+$/.test(row.name))
    && checks.length === new Set(checks.map((row) => row.name)).size;
  let failed = 0;
  if (!valid) {
    failed = 1;
    console.log('FAIL probe-emoji-display (invalid/incomplete report)');

  } else {
    const names = new Set(checks.map((row) => row.name));
    const required = ['startup-loaded-fields', 'pool-joy', 'transport', 'group-code-emoji-kept', 'group-url-emoji-kept',
      'group-tail-delta', 'private-key', 'group-fail-no-pending', 'group-fail-history-skipped',
      'group-only-decoration-nothing-sent', 'partial-wire', 'partial-recorded', 'partial-semantic', 'partial-status', 'partial-route'];
    for (const name of SCENARIOS) {
      const fields = ['payload', 'wire', 'delivered', 'reason', 'decoration', 'raw-emoji', 'recorded', 'recent',
        'status-one', 'status-shape', 'status-entry', 'status-outcome'];
      if (!['group-fail-no-ledger', 'group-only-decoration'].includes(name)) fields.push('history');
      if (['tail-auto', 'tail-written', 'tail-face'].includes(name)) fields.push('delta', 'semantic');
      required.push(...fields.map(field => name + '-' + field));
    }
    const missing = required.filter(key => !names.has(key));
    const bad = checks.filter((row) => !row.ok);
    failed = bad.length + missing.length;
    for (const name of missing) console.log('  FAIL missing-scenario ' + name);
    for (const row of bad) console.log('  FAIL ' + row.name);
    if (result.status !== 0 && bad.length + missing.length === 0) {
      console.log('  FAIL child-exit status=' + result.status);
      failed += 1;
    }
    console.log(`${failed ? 'FAIL' : 'PASS'} probe-emoji-display (${checks.length - bad.length}/${checks.length} checks, ${missing.length} missing scenarios)`);
  }
  console.log(`evidence: ${outDir}`);
  process.exitCode = failed ? 1 : 0;
}
