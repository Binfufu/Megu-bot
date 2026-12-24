#!/usr/bin/env node
/**
 * 主动入口离线探针。真实 main 的闭包只在子进程内暴露给合成调度器。
 * 定时入口从已选定的目标/活动开始，群路由从 handleMessage 开始。
 * 不启动网关或外部网络，不读取私有内容和已有实例数据。
 */
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..');
const joy = '好耶。明天见！';
const serious = '我住院了';
const normal = '风筝比赛开始了';
const cases = {
  group: [
    { route: 'named', background: serious, nickname: '开玩笑', skip: 'serious_hit' },
    { route: 'ambient', background: serious, nickname: '开玩笑', skip: 'serious_hit' },
    { route: 'named' }, { route: 'named', fallback: true },
    { route: 'named', background: serious, skip: 'serious_hit' },
    { route: 'named', text: serious, skip: 'serious_hit' },
    { route: 'ambient', background: normal },
    { route: 'ambient', background: serious, skip: 'serious_hit' },
    { route: 'poke', background: normal }, { route: 'face', background: normal },
    { route: 'poke', skip: 'scene_unknown' }, { route: 'face', background: serious, skip: 'serious_hit' },
    // T07H O1：真实 handleMessage 的 task/knowledge 轮；只抑制闲聊式装饰，raw reply 留 recordTurn。
    { route: 'named', text: '我住院了，帮我查一下术后注意事项', reply: '笑死😂(・ω・)', expected: ['笑死'], skip: 'mode_not_chat' },
    { route: 'named', text: '我住院了，为什么会这样？', reply: '笑死😂(・ω・)', expected: ['笑死'], skip: 'mode_not_chat' },
    { route: 'named', text: '帮我分析线程池死锁，给复现和修复步骤', reply: '笑死😂！', expected: ['笑死！'], skip: 'mode_not_chat' },
  ],
  reflex: [
    { route: 'poke', image: true, skip: 'scene_unknown' },
    { route: 'face', background: '   ', skip: 'scene_unknown' },
    { route: 'poke', background: serious, nickname: '开玩笑', skip: 'serious_hit' },
    { route: 'face', gestures: true, skip: 'scene_unknown' },
    { route: 'poke', background: normal, reply: '😂😂', expected: [], skip: 'written_multi_removed' },
    { route: 'face', background: normal, reply: '好耶', fail: true },
    { route: 'poke', background: normal, fail: true },
  ],
  placeholders: [
    { route: 'poke', sticker: true, skip: 'scene_unknown' },
    { route: 'face', background: '[表情：笑]', skip: 'scene_unknown' },
    { route: 'poke', background: '[图片][图片]', skip: 'scene_unknown' },
    { route: 'face', background: '[附件：图片][大表情：笑][戳一戳]', skip: 'scene_unknown' },
    { route: 'poke', background: '[表情：开玩笑]我住院了[图片]', skip: 'serious_hit' },
    { route: 'named', addressed: '[大表情]', skip: 'scene_unknown' },
    { route: 'named', addressed: '[表情：我住院了]', skip: 'scene_unknown' },
    { route: 'follow', addressed: '[图片][表情：笑]', skip: 'scene_unknown' },
    { route: 'named', addressed: '[表情：开玩笑]我住院了', skip: 'serious_hit' },
    { route: 'named', addressed: '[表情：笑]普通正文' },
  ],
  cursor: ['morning', 'warm', 'poke'].flatMap(route => [false, true].flatMap(fail => [
    { route, pair: route + Number(fail), background: normal, inject: true, fail, reply: '好耶' },
    { route: 'warm', pair: route + Number(fail), background: normal, skip: 'serious_hit', comfort: true },
  ])),
  continuation: [
    { route: 'named', same: true, reply: '好耶。你几点到？' },
    { route: 'follow', same: true, text: '六点', reply: '收到。', skip: 'tone_none' },
    { route: 'follow', same: true, text: '哦不对，七点', reply: '时间改好了。', skip: 'tone_none' },
    { route: 'quote', same: true, text: '还有人在吗', index: 1 },
  ],
  scheduled: [
    { route: 'morning', image: true, skip: 'scene_unknown' },
    { route: 'morning', background: serious, nickname: '开玩笑', skip: 'serious_hit' },
    { route: 'warm', background: serious, nickname: '开玩笑', skip: 'serious_hit', comfort: true },
    { route: 'morning', background: normal, late: serious },
    { route: 'morning', background: serious, late: normal, skip: 'serious_hit' },
    { route: 'morning', skip: 'scene_unknown' },
    { route: 'morning', private: true, skip: 'scene_unknown' },
    { route: 'warm', background: normal, late: serious },
    { route: 'warm', background: serious, late: normal, skip: 'serious_hit', comfort: true },
    { route: 'warm' }, { route: 'warm', reply: '明天见！', skip: 'tone_none' },
  ],
  life: [
    { route: 'travel' }, { route: 'travel', text: serious, skip: 'serious_hit' },
    { route: 'eat' }, { route: 'arrive' }, { route: 'life' },
    { route: 'life', text: '', skip: 'scene_unknown' },
    { route: 'life', text: '[表情：开玩笑]', skip: 'scene_unknown' },
    { route: 'life', text: '[图片][图片]', skip: 'scene_unknown' },
    { route: 'life', text: '[表情：开玩笑]我住院了[图片]', skip: 'serious_hit' },
    { route: 'life', text: serious, skip: 'serious_hit' },
    { route: 'open' }, { route: 'open', text: serious, skip: 'serious_hit' },
    { route: 'close', truncated: true }, { route: 'close', text: '', skip: 'scene_unknown' },
    { route: 'close', text: serious, skip: 'serious_hit' },
    { route: 'heal', reply: '笑死😂(^_^)', expected: ['笑死'], skip: 'none' },
    { route: 'close', silent: true }, { route: 'heal', skip: 'none' },
    { route: 'arrive', text: '', skip: 'scene_unknown' },
    { route: 'eat', text: serious, skip: 'serious_hit' },
  ],
  ledger: [
    { route: 'life', same: true, fail: true }, { route: 'life', same: true },
    { route: 'life', same: true, index: 1 },
  ],
  off: [{ route: 'life', skip: 'library_off' }, { route: 'warm', skip: 'library_off' }],
  bad: [{ route: 'close', skip: 'library_unavailable' }],
  guardOff: [{ route: 'warm', background: serious, skip: 'serious_hit' }],
  mood: [{ route: 'life', skip: 'kaomoji_present' }],
};

function isolate(dir, name) {
  for (const key of Object.keys(process.env)) if (/^(QQ_|QQBOT_|DSH_)/.test(key)) delete process.env[key];
  const envFile = path.join(dir, 'bots', 'fixture', '.env');
  fs.mkdirSync(path.dirname(envFile), { recursive: true });
  fs.writeFileSync(envFile, '');
  fs.writeFileSync(path.join(dir, 'AGENTS.md'), '合成测试助手');
  if (name === 'bad') fs.writeFileSync(path.join(dir, 'emoji-library.json'), '{');
  Object.assign(process.env, {
    QQBOT_ENV_FILE: envFile, QQ_APP_ID: 'fixture', QQ_CLIENT_SECRET: 'fixture',
    QQBOT_ENGINE: 'own', QQBOT_LLM_KEY: 'fixture', QQBOT_LLM_BASEURL: 'https://invalid.test/v1',
    QQBOT_WORKSPACE: dir, QQBOT_LOCK_FILE: path.join(dir, 'bot.lock'),
    QQBOT_STATE_DB: path.join(dir, 'state.db'), QQBOT_MEMORY_DB: path.join(dir, 'memory.db'),
    QQBOT_LOG_FILE: path.join(dir, 'bridge.log'), QQBOT_LEGACY_STATE_FILE: '',
    QQBOT_ACCESS_MODE: 'open', QQBOT_STATS: 'false', QQBOT_GROWTH: 'false',
    QQBOT_SELFCARE: 'false', QQBOT_WARMUP: 'false', QQBOT_ANNOUNCE: 'false',
    QQBOT_ANNOUNCE_TRIGGER: 'manual', QQBOT_PANEL: 'false', QQBOT_MEMORY: 'false',
    QQBOT_MOOD: name === 'mood' ? 'true' : 'false', QQBOT_MOOD_KAOMOJI_CHANCE: '1',
    QQBOT_SERIOUS_GUARD: name === 'guardOff' ? '0' : '1',
    QQBOT_REPLY_JITTER_MS: '0', QQBOT_KEYWORD_JITTER_MS: 'off', QQBOT_GROUP_MODE: 'auto',
    QQBOT_GROUP_KEYWORDS: '测试助手', QQBOT_GROUP_DEBOUNCE_MS: '50', QQBOT_GROUP_GAP_MS: '0',
    QQBOT_GROUP_MIN_MESSAGES: '1', QQBOT_GROUP_COOLDOWN_MS: '1', QQBOT_GROUP_ENGAGED_COOLDOWN_MS: '1',
    QQBOT_POKE_REPLY_CHANCE: '1', QQBOT_FACE_REPLY_CHANCE: '1',
    QQBOT_SPOKEN_MAX_DELAY_MS: '0', QQBOT_SPOKEN_EMOJI_CHANCE: '1',
    QQBOT_SPOKEN_EMOJI_LIBRARY: name === 'off' ? '0' : '1',
    QQBOT_SPOKEN_MAX_CHARS: '60', QQBOT_STYLE_PACK: 'legacy-online',
  });
  for (const method of ['readFileSync', 'readdirSync']) {
    const original = fs[method];
    fs[method] = function (target, ...args) {
      if (typeof target !== 'number') {
        const relative = path.relative(ROOT, target instanceof URL ? fileURLToPath(target) : String(target)).replaceAll('\\', '/');
        if (/^content\/(?:local|packs|worlds)(?:\/|$)/i.test(relative)) {
          throw Object.assign(new Error('isolated'), { code: 'ENOENT' });
        }
      }
      return original.call(this, target, ...args);
    };
  }
  syncBuiltinESMExports();
}

// 仅插入测试观察点，不替换选择、组装、结算或发送函数。
function expose() {
  registerHooks({ load(url, context, next) {
    const result = next(url, context);
    // 私有内容禁读。事件表与 mood 抽样结果由合成夹具提供。
    if (url.endsWith('/src/story-content.js')) return { ...result, source: String(result.source)
      .replace('export function storyPackFor(roleId) {', 'export function storyPackFor(roleId) { return globalThis.fixturePack;') };
    if (url.endsWith('/src/mood.js') && globalThis.fixtureMood) return { ...result, source: String(result.source)
      .replace('export function decideMood(', 'function originalMood(') +
      '\nexport function decideMood(...args) { return {...originalMood(...args), kaomoji: globalThis.fixtureMood}; }' };
    if (!url.endsWith('/src/index.js')) return result;
    let source = String(result.source);
    const insert = (at, code) => {
      if (source.split(at).length !== 2) throw new Error('missing hook');
      source = source.replace(at, code + '\n' + at);
    };
    insert("  gateway.on('message', (message) => {", [
      'globalThis.active = { groupContext, semaphore, stateStore, writeCondition,',
      '  sendSelfCareTravel, sendSelfCare, closeStoryBySelf, sendMorning, warmUpGroup, handleMessage, maybeGroupReply,',
      '  WORLD_HER_KEY, SILENT_TOKEN, lastInteractionAt, socialState };',
    ].join('\n'));
    insert('    if (!config.policy.growth.enabled) return null;', 'globalThis.turnFixture.history.push(turn.replyText);');
    insert('    moodState.set(conversationKey, decision.state);', 'globalThis.turnFixture.face = decision.kaomoji;');
    return { ...result, source };
  } });
}

async function child(name, dir) {
  isolate(dir, name);
  const checks = [];
  const check = (key, ok) => checks.push({ key, ok: Boolean(ok) });
  const branches = [{ id: 'done', line: '收好风筝', weight: 1, effect: { mood: 1 } }];
  const event = { id: 'kite', setup: normal, weight: 1, branches };
  globalThis.fixturePack = { id: 'fixture', events: [event] };
  globalThis.fixtureMood = name === 'mood' ? '(￣ω￣;)' : null;
  expose();
  Math.random = () => 0;
  let current, unexpected = 0, errors = 0, sequence = 0;
  process.on('unhandledRejection', () => { errors++; });
  globalThis.WebSocket = class { constructor() { unexpected++; throw new Error('offline'); } };
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target === 'https://invalid.test/v1/chat/completions') {
      const prompt = JSON.stringify(JSON.parse(options.body).messages.at(-1));
      current.requests.push(prompt);
      return { ok: true, status: 200, json: async () => ({
        choices: [{ message: { content: current.reply }, finish_reason: current.truncated ? 'length' : 'stop' }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      }) };
    }
    const match = /^https:\/\/api\.bot\.qq\.com\/v2\/(users|groups)\/([^/]+)\/messages$/.exec(target);
    if (match && options.method === 'POST') {
      const payload = JSON.parse(options.body);
      if (current.inject && !current.sent.length) {
        globalThis.active.groupContext.record(current.id, { sender: '乙', content: serious, messageId: 'late' });
      }
      const code = current.fallback && !payload.msg_id ? 40034105
        : current.fail && /\p{RGI_Emoji}/v.test(payload.content) ? 40034006 : 0;
      current.sent.push({ ...payload, kind: match[1], target: match[2], code });
      return { ok: !code, status: code ? 400 : 200, json: async () => code ? { code } : { id: 'out-' + ++sequence } };
    }
    if (target.startsWith('https://api.bot.qq.com/') && (options.method ?? 'GET') === 'GET') {
      return { ok: true, status: 200, json: async () => ({}) };
    }
    unexpected++;
    throw new Error('offline');
  };
  const { log } = await import('../src/log.js');
  let loadedLine = '';
  let failedLine = '';
  const statusLines = [];
  log.error = () => { errors++; };
  log.warn = (line) => {
    if (String(line).startsWith('[emoji库] 未生效') && String(line).includes('error=')) failedLine = String(line);
  };
  log.info = (line) => {
    if (String(line).startsWith('[emoji库] 已加载')) loadedLine = String(line);
    if (String(line).startsWith('[emoji] entry=')) statusLines.push(String(line));
  };
  log.debug = (line) => {
    if (line.startsWith('[emoji] reason=')) current.reasons.push(line.slice('[emoji] reason='.length));
  };
  const { TokenManager, QqGateway, normalizeDispatch } = await import('../src/qq.js');
  TokenManager.prototype.get = async () => 'fixture';
  QqGateway.prototype.stop = () => {};
  QqGateway.prototype.start = function () {
    setImmediate(() => this.emit('ready', { user: { username: '测试助手' } }));
  };
  const { main } = await import('../src/index.js');
  await main();
  const a = globalThis.active;
  // T06：启动加载行带 revision/eligible/static；坏库失败行只给固定码。
  check('loaded-fields', name === 'bad'
    ? failedLine.includes('error=bad_json revision=0 eligible=0 static=0')
    : loadedLine.includes('source=default revision=0 条目=479 启用=78 eligible=27 static=30'));
  for (const fn of ['setMorning', 'applyStoryResult', 'clearPendingEvent', 'openPendingEvent', 'applyIntake', 'recordOutbound']) {
    const original = a.stateStore[fn].bind(a.stateStore);
    a.stateStore[fn] = (...args) => {
      const result = original(...args);
      current.events.push(fn);
      if (fn === 'recordOutbound') current.recorded.push(args[0].text);
      return result;
    };
  }
  const { EMOJI_LIBRARY_DEFAULT_FILE, EMOJI_TEST_FILE, parseEmojiTest, buildEffectiveLibrary } = await import('../src/emoji-library.js');
  const std = parseEmojiTest(fs.readFileSync(path.join(ROOT, EMOJI_TEST_FILE), 'utf8'));
  const defaultLibrary = JSON.parse(fs.readFileSync(path.join(ROOT, EMOJI_LIBRARY_DEFAULT_FILE), 'utf8'));
  const snapshot = buildEffectiveLibrary({ defaultLibrary, std }).value;
  const choices = snapshot.entries.filter((e) => e.sendable && e.affect === 'joy' && e.usages.some((u) =>
    u.requiresTopic === false && u.purpose !== 'topic-bound'
    && u.forbidden.every((s) => ['grief', 'serious-comfort'].includes(s)))).map((e) => e.glyph);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const add = (id, content) => a.groupContext.record(id, { sender: current.nickname ?? '甲', content, messageId: 'seed' });
  const spoke = a.socialState.noteSpoke.bind(a.socialState);
  a.socialState.noteSpoke = (...args) => { current.events.push('spoke'); return spoke(...args); };
  const acquire = a.semaphore.acquire.bind(a.semaphore);
  a.semaphore.acquire = async () => {
    if (current.late) {
      a.groupContext.clear(current.id);
      add(current.id, current.late);
    }
    await acquire();
  };
  check('pool', choices.length === 9);
  const parsePairs = (text) => Object.fromEntries(String(text).split(' ').map((pair) => {
    const at = pair.indexOf('=');
    return at > 0 ? [pair.slice(0, at), pair.slice(at + 1)] : [pair, ''];
  }));
  for (const [i, spec] of cases[name].entries()) {
    const { route, text = normal, background, skip, silent, truncated, fallback, fail } = spec;
    const id = spec.pair ?? (spec.same ? 'common' : 'fixture-' + i);
    const scene = spec.private || ['travel', 'eat', 'life', 'heal', 'arrive', 'open', 'close'].includes(route) ? 'c2c' : 'group';
    const target = { scene, id, key: scene + ':' + id };
    const messageId = 'trigger-' + i;
    const reply = silent ? a.SILENT_TOKEN : name === 'mood' ? '好耶' + globalThis.fixtureMood : spec.reply ?? joy;
    current = globalThis.turnFixture = { ...spec, id, reply, requests: [], sent: [], history: [], recorded: [], events: [], reasons: [] };
    const { requests, sent, history, recorded, events, reasons } = current;
    const statusBefore = statusLines.length;
    const verify = (key, ok) => check(route + '-' + i + '-' + key, ok);
    if (spec.sticker) {
      const msg = normalizeDispatch('GROUP_MESSAGE_CREATE', {
        group_openid: id, author: { member_openid: 'fixture' }, id: messageId, content: '<faceType=3,faceId="489">',
        attachments: [{ content_type: 'image/png', url: 'https://example.invalid/sticker.png' }],
      });
      verify('normalized', msg.content === '[大表情]' && !msg.isFace && msg.images.length === 1);
      a.groupContext.record(id, { sender: '甲', content: msg.content, hasImage: true });
    }
    if (spec.image) a.groupContext.record(id, { sender: '甲', content: '', hasImage: true });
    if (spec.gestures) {
      for (const content of ['[戳一戳]', '[表情]']) a.groupContext.record(id, { sender: '甲', content, gesture: true });
    }
    if (background && route !== 'ambient') add(id, background);
    const now = Date.now();
    const activity = { id: 'walk', place: 'fishing', line: text, story: route === 'open' };
    if (spec.addressed) {
      const message = { scene, targetId: id, senderId: 'speaker', senderName: '甲', messageId, timestamp: now,
        content: spec.addressed, images: [], isMention: false, mentions: [], replyToMessageId: null };
      a.groupContext.record(id, { sender: '甲', content: spec.addressed, messageId });
      await a.maybeGroupReply(id, { addressed: true, named: route === 'named', message });
    } else if (route === 'morning') await a.sendMorning(target, '2026-01-01');
    else if (route === 'warm') await a.warmUpGroup(id);
    else if (route === 'travel') {
      a.stateStore.setMeta(a.WORLD_HER_KEY, '');
      await a.sendSelfCareTravel(target, { activity }, now);
    }
    else if (route === 'close') {
      await a.closeStoryBySelf({ scene, targetId: id, key: target.key, setup: text, branches, eventId: event.id }, now);
    } else if (['eat', 'arrive', 'life', 'open', 'heal'].includes(route)) {
      if (route === 'heal') a.writeCondition({ id: 'test', name: '轻微不适', endsAt: now + 60000 });
      if (route === 'open') event.setup = text;
      await a.sendSelfCare(target, {
        action: route === 'open' ? 'life' : route, activity: route === 'open' ? { ...activity, line: normal } : activity,
        arrival: { placeName: '湖畔', line: text }, eatery: { place: '湖畔', food: '饭团', line: text, kcal: 200 },
        clinic: { name: '诊所' }, doctor: { name: '值班员' },
      }, now);
    } else {
      const content = route === 'named' ? '测试助手 ' + text : route === 'ambient' ? background
        : route === 'poke' ? '[戳一戳]' : route === 'face' ? '[表情]' : text;
      await a.handleMessage({
        scene, targetId: id, senderId: 'speaker', senderName: spec.nickname ?? '甲', messageId, timestamp: now, content, images: [],
        isMention: false, isPoke: route === 'poke', isFace: route === 'face', mentions: [],
        replyToMessageId: route === 'quote' ? 'out-2' : null,
      });
      const deadline = Date.now() + 3000;
      while (!['poke', 'face'].includes(route) && !history.length && Date.now() < deadline) await sleep(15);
    }
    if (spec.inject) {
      const entries = a.groupContext.recent(id);
      const stats = a.groupContext.stats(id);
      const expectedSize = fail ? (route === 'poke' ? 3 : 2) : 1;
      verify('late', entries.length === expectedSize && entries.at(-1)?.content === serious);
      verify('pending', stats.buffered === expectedSize && stats.pending === expectedSize);
    }
    const expected = spec.expected ?? (silent ? [] : reply === joy ? ['好耶', '明天见！'] :
      reply === '好耶。你几点到？' ? ['好耶', '你几点到？'] : [reply.replace(/。$/u, '')]);
    if (!skip && !silent) expected[expected.length - 1] += choices[spec.index ?? 0];
    if (truncated) expected.push('（回复达到输出长度上限，已被截断）');
    const rows = sent.filter((row) => row.code !== 40034105);
    const success = rows.filter((row) => !row.code);
    verify('request', requests.length === 1 && requests[0].length > 0
      && (name !== 'continuation' || requests[0].includes('对方正在和你对话')));
    verify('context', !spec.late || (requests[0]?.includes(background) && !requests[0]?.includes(spec.late)));
    verify('comfort', !spec.comfort || requests[0]?.includes('严肃话题'));
    verify('payload', rows.length === expected.length && rows.every((row, j) => row.content === expected[j]));
    verify('wire', rows.every((row, j) => row.kind === (scene === 'group' ? 'groups' : 'users') && row.target === id
      && row.msg_type === 0 && (fallback ? row.msg_id === messageId && row.msg_seq === j + 1
        : row.msg_id === undefined && row.msg_seq === undefined)));
    verify('delivery', sent.length === expected.length + Number(!!fallback)
      && success.length === expected.length - Number(!!fail)
      && success.length === recorded.length && success.every((row, j) => row.content === recorded[j]));
    verify('reason', silent || skip === 'none' || ['mode_not_chat', 'format_preserved'].includes(skip)
      ? !reasons.length : reasons.length === 1 && reasons[0] === (skip ?? 'emoji_selected'));
    if (name === 'reflex') {
      verify('spoke', events.filter(e => e === 'spoke').length === Number(success.length > 0));
      verify('cooldown', a.lastInteractionAt.has(id) === (success.length > 0));
    }
    verify('history', silent || success.length === 0 ? !history.length : history.length === 1 && history[0] === reply);
    const counted = (method) => events.filter((s) => s === method).length;
    verify('side-effects', counted('applyStoryResult') === Number(['close', 'heal'].includes(route))
      && counted('clearPendingEvent') === Number(route === 'close')
      && counted('openPendingEvent') === Number(route === 'open') && counted('applyIntake') === Number(route === 'eat')
      && counted('setMorning') === Number(route === 'morning')
      && (route !== 'morning' || events[0] === 'setMorning'));
    verify('quota', !silent && expected.length ? rows.length > 0 && rows.flatMap((row) => row.content.match(/\p{RGI_Emoji}/gv) ?? []).length === Number(!skip)
      && (name !== 'mood' || current.face === globalThis.fixtureMood) : !rows.length);
    // T06：每轮普通聊天恰好一行安全状态行；入口按 route 固定映射（quote 归 follow；close 归 story）。
    const turnStatuses = statusLines.slice(statusBefore);
    const expectedEntry = route === 'named' ? 'named' : route === 'ambient' ? 'ambient'
      : route === 'poke' ? 'poke' : route === 'face' ? 'face'
        : route === 'follow' || route === 'quote' ? 'follow'
          : route === 'morning' ? 'morning' : route === 'warm' ? 'warmup'
            : route === 'close' ? 'story' : 'selfcare';
    if (silent) {
      verify('status-none', turnStatuses.length === 0);
    } else {
      verify('status-one', turnStatuses.length === 1);
      const line = turnStatuses[0] ?? '';
      const fields = parsePairs(line.replace(/^\[emoji\] /u, ''));
      verify('status-shape', /^\[emoji\] entry=[a-z_]+ result=[a-z]+ reason=[a-z_]+ count=[01] source=[a-z_]+$/u.test(line)
        && !/[^\x20-\x7E]/u.test(line) && !/@|https?:|data:/i.test(line));
      verify('status-entry', fields.entry === expectedEntry);
      const expectedReason = skip === 'none' ? 'policy_none' : skip ?? 'emoji_selected';
      verify('status-outcome', fail
        ? fields.result === 'failed' && fields.reason === 'send_failed' && fields.count === '0' && fields.source === 'auto'
        : skip === 'kaomoji_present'
          ? fields.result === 'delivered' && fields.reason === 'kaomoji_present' && fields.count === '1' && fields.source === 'kaomoji'
        : skip
          ? fields.result === 'skipped' && fields.reason === expectedReason && fields.count === '0' && fields.source === 'none'
          : fields.result === 'delivered' && fields.reason === expectedReason && fields.count === '1'
            && fields.source === (name === 'mood' ? 'kaomoji' : 'auto'));
    }
  }
  check('transport', unexpected === 0 && errors === 0);
  fs.writeFileSync(path.join(dir, 'checks.json'), JSON.stringify(checks));
  process.exit(checks.every((item) => item.ok) ? 0 : 1);
}

if (process.argv[2] === '--child') {
  try { await child(process.argv[3], process.argv[4]); }
  catch { process.exit(1); }
} else if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  const names = process.argv[2] === '--case' ? [process.argv[3]] : Object.keys(cases);
  if (!names.every((name) => Object.hasOwn(cases, name))) process.exit(2);
  const root = path.join(ROOT, 'data/index/emoji-finish/T07H');
  fs.mkdirSync(root, { recursive: true });
  let failed = 0, total = 0;
  for (const name of names) {
    const dir = fs.mkdtempSync(path.join(root, 'active-' + name + '-'));
    const result = spawnSync(process.execPath, [SELF, '--child', name, dir], {
      timeout: 60000, stdio: 'ignore', env: { ...process.env, TEMP: dir, TMP: dir, TMPDIR: dir },
    });
    let checks;
    try { checks = JSON.parse(fs.readFileSync(path.join(dir, 'checks.json'), 'utf8')); } catch {}
    if (!Array.isArray(checks) || checks.length !== 3 + cases[name].reduce((n, spec) => n + 10 + Number(!!spec.sticker) + (spec.inject ? 2 : 0) + (name === 'reflex' ? 2 : 0) + (spec.silent ? 1 : 4), 0)
      || !checks.every((c) => /^[a-z0-9-]+$/.test(c.key) && typeof c.ok === 'boolean')
      || new Set(checks.map((row) => row.key)).size !== checks.length) checks = [{ key: 'invalid-report', ok: false }];
    const bad = checks.filter((c) => !c.ok);
    if (!bad.length && (result.status !== 0 || result.signal || result.error)) {
      const error = { key: 'child-exit', ok: false };
      checks.push(error);
      bad.push(error);
    }
    total += checks.length;
    failed += bad.length;
    console.log((bad.length ? 'FAIL ' : 'PASS ') + name + ' ' + (checks.length - bad.length) + '/' + checks.length);
    for (const c of bad) console.log('  FAIL ' + c.key);
  }
  console.log(names.length + ' cases, ' + (total - failed) + '/' + total + ' checks, ' + failed + ' failed');
  process.exitCode = failed ? 1 : 0;
}
