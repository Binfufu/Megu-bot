#!/usr/bin/env node
/**
 * **「按回复内容选表情」端到端探针**(2026-12-11,第一版验收门)。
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
import { splitSpokenLines } from '../src/mood.js';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..');
const MODEL_URL = 'https://invalid.test/v1/chat/completions';
const DEFAULT_GROUP = 'g-emoji-probe';

/** 正文里出现任何 RGI emoji 就算"带了表情"。 */
const HAS_EMOJI = /\p{RGI_Emoji}/v;

const blocksOf = (content) => (Array.isArray(content) ? content : [{ type: 'text', text: String(content ?? '') }]);
const textOf = (content) => blocksOf(content).filter((b) => b.type === 'text').map((b) => b.text).join('\n');
const lastUserText = (body) => {
  const messages = body?.messages ?? [];
  for (let i = messages.length - 1; i >= 0; i -= 1) if (messages[i].role === 'user') return textOf(messages[i].content);
  return '';
};

/** 合成回复(全部【暂定】语气的对照样本;不含任何 emoji / 颜文字 / 代码 / 链接)。 */
const REPLY = {
  plain: '今天天气不错，我们去操场走走吧。',
  joy: '笑死，这也太逗了。第二句在这里。',
  amb: '笑死，我真的气死。',
  code: '笑死，看这段：\n```js\nfoo(1, 2);\n```\n就这样。',
  url: '笑死，详情看 https://example.invalid/a 。',
  own: '笑死，这也太逗了 😂。',
  kao: '笑死，这也太逗了 (￣ω￣;)。',
};

/** marker → 这一轮模型回什么(task/knowledge/严肃三轮的正文同样带 joy 语气,专测闸门)。 */
const REPLY_BY_MARKER = Object.freeze({
  plain: REPLY.plain,
  joy: REPLY.joy,
  amb: REPLY.amb,
  code: REPLY.code,
  url: REPLY.url,
  own: REPLY.own,
  kao: REPLY.kao,
  task: REPLY.joy,
  know: REPLY.joy,
  serious: REPLY.joy,
});

/** 整条只由 emoji(与空白)组成 = "单独一条 emoji 泡"。 */
const isStandaloneEmoji = (content) => HAS_EMOJI.test(content)
  && String(content).replace(/\p{RGI_Emoji}/gv, '').trim() === '';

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

const CASES = {
  /** 默认库:无语气词 / 歧义 / 正文已带代码·链接·emoji·颜文字 / task / knowledge / 严肃 / 正例。 */
  'default-library': {
    env: {},
    async run(ctx) {
      const { turn, check } = ctx;
      check('默认库已加载且有 joy 候选(非空过前提)', ctx.libraryLoaded === true && ctx.joyGlyphs.length > 0,
        `joy=${JSON.stringify(ctx.joyGlyphs)}`);
      // ① 正文没有任何语气词 ⇒ 0 枚(旧实现会随机发,这一条必须红)
      const plain = await turn({ group: 'g-plain', user: '今天有什么安排 [[CASE:plain]]', reply: REPLY.plain });
      check('无语气词 ⇒ 0 枚', plain.every((row) => !HAS_EMOJI.test(row.content)),
        `sent=${JSON.stringify(plain.map((row) => row.content))}`);
      // ② 命中两个不同 affect ⇒ 0 枚
      const amb = await turn({ group: 'g-amb', user: '你觉得呢 [[CASE:amb]]', reply: REPLY.amb });
      check('命中两个不同 affect ⇒ 0 枚', amb.every((row) => !HAS_EMOJI.test(row.content)),
        `sent=${JSON.stringify(amb.map((row) => row.content))}`);
      // ③ 正文含围栏代码块 ⇒ 0 枚
      const code = await turn({ group: 'g-code', user: '看看这个 [[CASE:code]]', reply: REPLY.code });
      check('正文含代码块 ⇒ 0 枚', code.every((row) => !HAS_EMOJI.test(row.content)),
        `sent=${JSON.stringify(code.map((row) => row.content))}`);
      // ④ 正文含 URL ⇒ 0 枚
      const url = await turn({ group: 'g-url', user: '这个链接呢 [[CASE:url]]', reply: REPLY.url });
      check('正文含 URL ⇒ 0 枚', url.every((row) => !HAS_EMOJI.test(row.content)),
        `sent=${JSON.stringify(url.map((row) => row.content))}`);
      // ⑤ 正文自带 emoji ⇒ 不叠加(只允许正文原本那一枚)
      const own = await turn({ group: 'g-own', user: '哈哈你看 [[CASE:own]]', reply: REPLY.own });
      const ownEmoji = own.flatMap((row) => [...row.content.matchAll(/\p{RGI_Emoji}/gv)].map((m) => m[0]));
      check('正文自带 emoji ⇒ 不叠加(仍只有正文那一枚)', ownEmoji.length === 1 && ownEmoji[0] === '😂',
        `sent=${JSON.stringify(own.map((row) => row.content))}`);
      // ⑥ 正文自带颜文字 ⇒ 0 枚
      const kao = await turn({ group: 'g-kao', user: '这个表情 [[CASE:kao]]', reply: REPLY.kao });
      check('正文自带颜文字 ⇒ 0 枚', kao.every((row) => !HAS_EMOJI.test(row.content)),
        `sent=${JSON.stringify(kao.map((row) => row.content))}`);
      // ⑦ task 轮 ⇒ 0 枚(allowEmoji=false + mode≠chat)
      const task = await turn({ group: 'g-task', user: '帮我排查一下这个报错 [[CASE:task]]', reply: REPLY.joy });
      check('task 轮 ⇒ 0 枚', task.every((row) => !HAS_EMOJI.test(row.content)),
        `sent=${JSON.stringify(task.map((row) => row.content))}`);
      // ⑧ knowledge 轮 ⇒ 0 枚
      const know = await turn({ group: 'g-know', user: '解释一下光合作用的原理 [[CASE:know]]', reply: REPLY.joy });
      check('knowledge 轮 ⇒ 0 枚', know.every((row) => !HAS_EMOJI.test(row.content)),
        `sent=${JSON.stringify(know.map((row) => row.content))}`);
      // ⑨ 严肃轮(noteGates.includeMoodLength=false)⇒ 0 枚
      const serious = await turn({ group: 'g-serious', user: '我奶奶住院了 [[CASE:serious]]', reply: REPLY.joy });
      check('严肃轮 ⇒ 0 枚', serious.every((row) => !HAS_EMOJI.test(row.content)),
        `sent=${JSON.stringify(serious.map((row) => row.content))}`);
      // ⑩ 正例:joy 语气 + 库里有 joy 候选 ⇒ 恰好 1 枚,贴在最后一条分句末尾
      const joy = await turn({ group: 'g-joy', user: '哈哈哈哈 [[CASE:joy]]', reply: REPLY.joy });
      const expected = ctx.expectedLines(REPLY.joy);
      const joyRows = joy.filter((row) => HAS_EMOJI.test(row.content));
      check('正例:恰好 1 枚', joyRows.length === 1,
        `sent=${JSON.stringify(joy.map((row) => row.content))}`);
      check('正例:不新增消息(条数 = 分句条数)', joy.length === expected.length,
        `sent=${joy.length} expected=${expected.length} ${JSON.stringify(joy.map((row) => row.content))}`);
      const last = joy[joy.length - 1];
      check('正例:贴在最后一条分句末尾',
        joyRows.length === 1 && joyRows[0] === last && ctx.joyGlyphs.length > 0
        && last.content === `${expected[expected.length - 1]}${ctx.joyGlyphs[0]}`,
        `last=${JSON.stringify(last?.content)} expected=${JSON.stringify(expected[expected.length - 1])} joy=${JSON.stringify(ctx.joyGlyphs)}`);
      check('正例:没有任何一条是"单独一枚 emoji"', joy.every((row) => !isStandaloneEmoji(row.content)),
        `sent=${JSON.stringify(joy.map((row) => row.content))}`);
      check('正例:msg_seq 连续且不新增消息', joy.every((row, i) => row.msgId !== null && Number(row.msgSeq) === i + 1),
        `sent=${JSON.stringify(joy.map((row) => ({ msgSeq: row.msgSeq, msgId: row.msgId })))}`);
    },
  },

  /** 语气与候选 affect 不匹配 ⇒ 0 枚(库里只有 sadness 候选,正文是 joy)。 */
  'affect-mismatch': {
    env: {},
    library: SADNESS_ONLY_OVERRIDE,
    async run(ctx) {
      // 非空过前提:覆盖文件真的生效、候选真的只有 sadness 那一条。
      ctx.check('覆盖文件真的加载了(不是被拒后空过)', ctx.libraryLoaded === true, `candidates=${JSON.stringify(ctx.candidates)}`);
      ctx.check('候选只有 sadness 一条',
        ctx.candidates.length === 1 && ctx.candidates[0].affect === 'sadness',
        `candidates=${JSON.stringify(ctx.candidates)}`);
      const rows = await ctx.turn({ group: 'g-mismatch', user: '哈哈哈哈 [[CASE:joy]]', reply: REPLY.joy });
      ctx.check('joy 语气 + 只有 sadness 候选 ⇒ 0 枚', rows.every((row) => !HAS_EMOJI.test(row.content)),
        `sent=${JSON.stringify(rows.map((row) => row.content))}`);
    },
  },

  /** 候选只剩 topic-bound 条目 ⇒ 0 枚。 */
  'topic-bound-only': {
    env: {},
    library: TOPIC_BOUND_ONLY_OVERRIDE,
    async run(ctx) {
      ctx.check('覆盖文件真的加载了(不是被拒后空过)', ctx.libraryLoaded === true, `candidates=${JSON.stringify(ctx.candidates)}`);
      ctx.check('🛫 只有 topic-bound 用法 ⇒ 按规格它不是候选', ctx.candidates.length === 0,
        `candidates=${JSON.stringify(ctx.candidates)}`);
      const rows = await ctx.turn({ group: 'g-topic', user: '哈哈哈哈 [[CASE:joy]]', reply: REPLY.joy });
      ctx.check('候选只剩 topic-bound ⇒ 0 枚', rows.every((row) => !HAS_EMOJI.test(row.content)),
        `sent=${JSON.stringify(rows.map((row) => row.content))}`);
    },
  },

  /** 库未加载(覆盖文件非法)⇒ 0 枚,且不回退旧池。 */
  'library-unloaded': {
    env: {},
    rawLibrary: '{ 这不是合法 JSON',
    async run(ctx) {
      ctx.check('库确实没加载(坏覆盖文件)', ctx.libraryLoaded === false, `candidates=${JSON.stringify(ctx.candidates)}`);
      const rows = await ctx.turn({ group: 'g-unloaded', user: '哈哈哈哈 [[CASE:joy]]', reply: REPLY.joy });
      ctx.check('库未加载 ⇒ 0 枚(不回退旧池)', rows.every((row) => !HAS_EMOJI.test(row.content)),
        `sent=${JSON.stringify(rows.map((row) => row.content))}`);
    },
  },

  /** 显式关掉 QQBOT_SPOKEN_EMOJI_LIBRARY ⇒ 0 枚,且不回退旧池。 */
  'library-off': {
    env: { QQBOT_SPOKEN_EMOJI_LIBRARY: '0' },
    async run(ctx) {
      const rows = await ctx.turn({ group: 'g-off', user: '哈哈哈哈 [[CASE:joy]]', reply: REPLY.joy });
      ctx.check('QQBOT_SPOKEN_EMOJI_LIBRARY=0 ⇒ 0 枚(不回退旧池)',
        rows.every((row) => !HAS_EMOJI.test(row.content)),
        `sent=${JSON.stringify(rows.map((row) => row.content))}`);
    },
  },

  /** 含 emoji 那一条发送失败 ⇒ 不记账;同一会话下一轮仍选同一枚。 */
  'send-failure-no-ledger': {
    env: {},
    failEmojiOnce: true,
    async run(ctx) {
      const first = await ctx.turn({ group: 'g-ledger', user: '哈哈哈哈 [[CASE:joy]]', reply: REPLY.joy });
      const attempted = ctx.failedAttempts;
      ctx.check('第 1 轮:带 emoji 那条确实没发出去', attempted.length === 1,
        `attempted=${JSON.stringify(attempted)}`);
      ctx.check('第 1 轮:其余分句照发', first.length > 0 && first.every((row) => !HAS_EMOJI.test(row.content)),
        `sent=${JSON.stringify(first.map((row) => row.content))}`);
      const second = await ctx.turn({ group: 'g-ledger', user: '哈哈哈哈 [[CASE:joy]]', reply: REPLY.joy });
      const secondEmoji = second.flatMap((row) => [...row.content.matchAll(/\p{RGI_Emoji}/gv)].map((m) => m[0]));
      const firstEmoji = attempted.flatMap((row) => [...row.content.matchAll(/\p{RGI_Emoji}/gv)].map((m) => m[0]));
      ctx.check('第 2 轮:没有因"上次没发出去"被误判为已用过(选同一枚)',
        secondEmoji.length === 1 && firstEmoji.length === 1 && secondEmoji[0] === firstEmoji[0],
        `first=${JSON.stringify(firstEmoji)} second=${JSON.stringify(secondEmoji)}`);
    },
  },

  /** 未迁移入口(私聊合并)仍走旧随机:单独一条 emoji 泡照旧。 */
  'legacy-entry-burst': {
    env: { QQBOT_C2C_DEBOUNCE_MS: '50' },
    async run(ctx) {
      const rows = await ctx.turn({
        scene: 'c2c', group: 'c-private', user: '在吗 [[CASE:joy]]', reply: REPLY.joy, isMention: false,
      });
      ctx.check('未迁移入口仍插"单独一条 emoji 泡"(旧语义一字不变)',
        rows.some((row) => isStandaloneEmoji(row.content)),
        `sent=${JSON.stringify(rows.map((row) => row.content))}`);
    },
  },
};

let currentRequests = [];

async function child(dir, caseName) {
  const spec = CASES[caseName];
  if (!spec) throw new Error(`未知用例: ${caseName}`);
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

  if (spec.library) {
    fs.mkdirSync(path.join(dir), { recursive: true });
    fs.writeFileSync(path.join(dir, 'emoji-library.json'), `${JSON.stringify(spec.library, null, 2)}\n`, 'utf8');
  }
  if (spec.rawLibrary) {
    fs.mkdirSync(path.join(dir), { recursive: true });
    fs.writeFileSync(path.join(dir, 'emoji-library.json'), spec.rawLibrary, 'utf8');
  }

  const requests = [];
  const sent = [];
  const unexpected = [];
  const rejections = [];
  const failedAttempts = [];
  currentRequests = requests;
  process.on('unhandledRejection', (err) => rejections.push(String(err?.message ?? err)));

  globalThis.fetch = async (url, options) => {
    const target = String(url);
    if (target === MODEL_URL) {
      const body = JSON.parse(options.body);
      requests.push(body);
      const marker = /\[\[CASE:([a-z0-9-]+)\]\]/.exec(lastUserText(body))?.[1] ?? '';
      const reply = REPLY_BY_MARKER[marker] ?? REPLY.plain;
      return {
        ok: true, status: 200,
        json: async () => ({
          choices: [{ message: { content: reply } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 10 },
        }),
      };
    }
    if (target.startsWith('https://api.bot.qq.com/')) {
      return { ok: true, status: 200, json: async () => ({}), text: async () => '{}' };
    }
    unexpected.push(target);
    return { ok: false, status: 599, text: async () => 'unexpected external network' };
  };
  globalThis.WebSocket = class { constructor() { throw new Error('unexpected real WebSocket'); } };

  const { TokenManager, QqGateway, QqApi } = await import('../src/qq.js');
  TokenManager.prototype.get = async () => 'fake-token';
  let outboundSeq = 0;
  let failEmojiOnce = spec.failEmojiOnce === true;
  const capture = (scene) => async (target, payload) => {
    const content = payload?.content ?? '';
    if (failEmojiOnce && HAS_EMOJI.test(content)) {
      failEmojiOnce = false;
      failedAttempts.push({ scene, target, content, msgSeq: payload?.msgSeq ?? null });
      const err = new Error('isolated send failure');
      err.code = 'isolated-send-failure';
      throw err;
    }
    outboundSeq += 1;
    const id = `fake-outbound-${outboundSeq}`;
    sent.push({
      scene, target, content, msgId: payload?.msgId ?? null, msgSeq: payload?.msgSeq ?? null, id,
    });
    return { id };
  };
  QqApi.prototype.sendDirect = capture('c2c');
  QqApi.prototype.sendGroup = capture('group');
  let gateway = null;
  QqGateway.prototype.stop = function () {};
  QqGateway.prototype.start = function () {
    gateway = this;
    setImmediate(() => this.emit('ready', { user: { username: '隔离测试助手' } }));
  };

  const { main } = await import('../src/index.js');
  Math.random = () => 0; // 钉死骰子:概率闸必过、挑选必取候选表第一项
  await main();

  const results = [];
  const check = (name, ok, detail = '') => results.push({ name, ok: Boolean(ok), detail: String(detail) });
  const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

  /** 独立读一遍生效库,按**规格**重述候选规则(不 import 实现模块)。 */
  const { createEmojiLibraryStore } = await import('../src/emoji-library-store.js');
  const store = createEmojiLibraryStore({
    file: path.join(dir, 'emoji-library.json'), rootDir: ROOT, log: { warn() {}, info() {} },
  });
  const loaded = store.load();
  const snapshot = loaded.ok ? store.effective() : null;
  const joyGlyphs = (snapshot?.entries ?? [])
    .filter((entry) => entry.sendable === true && entry.affect === 'joy'
      && entry.usages.some((usage) => usage.requiresTopic === false && usage.purpose !== 'topic-bound'))
    .map((entry) => entry.glyph);
  /** 全部候选(按规格重述的规则)——用例靠它证明"库真的加载了、候选真的是这些"。 */
  const candidates = (snapshot?.entries ?? [])
    .filter((entry) => entry.sendable === true && entry.affect !== null
      && entry.usages.some((usage) => usage.requiresTopic === false && usage.purpose !== 'topic-bound'))
    .map((entry) => ({ id: entry.id, affect: entry.affect, glyph: entry.glyph }));
  const libraryLoaded = snapshot !== null;

  let emitSeq = 0;
  const emit = async ({ scene = 'group', targetId, senderId = 'u-a', senderName = '甲', content, isMention = true }) => {
    emitSeq += 1;
    const messageId = `m-probe-${senderId}-${Date.now()}-${emitSeq}`;
    gateway.emit('message', {
      scene, senderId, senderName, targetId, content, images: [],
      messageId, isMention, replyToMessageId: null, mentions: [], timestamp: Date.now(),
    });
    await sleep(30);
    return { messageId };
  };

  /** 发一轮并等它**发完**(出站条数稳定)。 */
  const turn = async ({ scene = 'group', group, user, reply, isMention = true }) => {
    const before = sent.length;
    const beforeRequests = requests.length;
    await emit({ scene, targetId: group, content: user, isMention });
    const deadline = Date.now() + 25_000;
    let stableSince = 0;
    let lastCount = sent.length;
    while (Date.now() < deadline) {
      await sleep(50);
      if (requests.length === beforeRequests) continue; // 模型还没回
      if (sent.length !== lastCount) { lastCount = sent.length; stableSince = Date.now(); continue; }
      if (sent.length > before && Date.now() - stableSince > 400) break;
      if (sent.length === before && Date.now() - stableSince > 4000) break; // 一条都没发(闸门挡住)
    }
    return sent.slice(before);
  };

  let failure = null;
  try {
    await spec.run({
      emit, turn, check, sleep, dir, sent, requests, joyGlyphs, candidates, libraryLoaded, failedAttempts,
      expectedLines: (text) => splitSpokenLines(text, { maxChars: 60, maxLines: 5 }),
    });
  } catch (err) {
    failure = String(err?.stack ?? err);
    check('用例执行未抛错', false, failure);
  }
  check('没有意外外部网络', unexpected.length === 0, JSON.stringify(unexpected));
  check('没有未处理拒绝', rejections.length === 0, JSON.stringify(rejections).slice(0, 300));

  let logTail = '';
  try {
    logTail = fs.readFileSync(path.join(dir, 'bridge.log'), 'utf8').split('\n').slice(-60).join('\n');
  } catch { /* 没有日志文件也不影响判据 */ }
  fs.writeFileSync(path.join(dir, 'probe.json'), JSON.stringify({
    case: caseName, checks: results, sent: sent.map((row) => row.content.slice(0, 120)),
    joyGlyphs, failedAttempts, unexpected, rejections, failure, logTail,
  }, null, 2));
  process.exit(results.every((row) => row.ok) ? 0 : 1);
}

export function probeSpokenEmoji(dir, caseName) {
  fs.mkdirSync(dir, { recursive: true });
  const result = spawnSync(process.execPath, [SELF, '--child', path.resolve(dir), caseName],
    { stdio: 'inherit', timeout: 180_000 });
  if (result.error) throw result.error;
  const file = path.join(dir, 'probe.json');
  if (!fs.existsSync(file)) {
    return {
      status: result.status,
      report: { case: caseName, checks: [{ name: '子进程写回报告', ok: false, detail: `exit=${result.status}` }], sent: [] },
    };
  }
  return { status: result.status, report: JSON.parse(fs.readFileSync(file, 'utf8')) };
}

if (process.argv[2] === '--child') {
  await child(process.argv[3], process.argv[4]);
} else if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  const only = process.argv.includes('--case') ? process.argv[process.argv.indexOf('--case') + 1] : null;
  const names = only ? [only] : Object.keys(CASES);
  const base = path.resolve('data/index', 'spoken-emoji-' + new Date().toISOString().replace(/[:.]/g, '-'));
  let failed = 0;
  const lines = [];
  for (const name of names) {
    const { status, report } = probeSpokenEmoji(path.join(base, name), name);
    const bad = report.checks.filter((row) => !row.ok);
    failed += bad.length;
    lines.push(`${bad.length === 0 ? 'PASS' : 'FAIL'} ${name} (exit ${status}, ${report.checks.length - bad.length}/${report.checks.length})`);
    for (const row of bad) lines.push(`    ✗ ${row.name} — ${row.detail.slice(0, 240)}`);
  }
  console.log(lines.join('\n'));
  console.log(`\n${names.length} 个用例，${failed} 条断言未过；产物 ${base}`);
  process.exit(failed === 0 ? 0 : 1);
}
