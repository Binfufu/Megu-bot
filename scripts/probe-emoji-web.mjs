#!/usr/bin/env node
/**
 * T05 网页聊天真链路 E2E：真实 main() + 真实 runWebChatTurn + 真实适配器 +
 * 真实 createWebChat.say/history + 真实状态库；假模型/假 QQ，仅用于合成回复。
 *
 * 验证：网页走真库/展示层；保存成功才确认 Emoji 记账；保存失败/忙/超时/空展示
 * 不记且释放 pending；回放行=最终展示；reply/segments 同源；未绑定按玩家隔离、
 * 已验证绑定共享 QQ 私聊会话键与 recent（QQ 私聊实际受共享 recent 影响）。
 * 不联网、不读真实聊天/日志/角色卡/世界书；只用合成夹具。
 */
import fs from 'node:fs';
import vm from 'node:vm';
import net from 'node:net';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SELF = fileURLToPath(import.meta.url);
const ROOT = path.resolve(path.dirname(SELF), '..');
const MODEL_URL = 'https://invalid.test/v1/chat/completions';
const FACE = '(￣ω￣;)';
const SCENARIOS = {
  'unbound-save-success': 'result no-delivery-field reply reasons recent pending-empty history history-shape keys one-request memory-raw status',
  'unbound-save-failure': 'result recent history warn status',
  'busy-first': 'result ledger history reasons status',
  'busy-second': 'result no-model no-ledger history status',
  timeout: 'result history ledger no-qq status',
  'segments-kaomoji': 'result no-delivery-field reply reasons recent pending-empty history reply-equals-join status',
  'segments-written': 'result no-delivery-field reply reasons recent pending-empty history reply-equals-join memory-raw status',
  'empty-after-removal': 'result history ledger reasons memory-raw status',
  'unbound-isolation': 'result ledger status',
  'bound-share': 'result history ledger memory-raw status',
  'bound-qq-shared-recent': 'payload reason ledger status',
  'nonce-pending': 'waiting reject replay requests ledger quota history status',
  'long-note': 'result no-delivery-field reply reasons recent pending-empty history status',
  'structural-chat': 'result no-delivery-field reply reasons recent pending-empty history status',
  'quoted-face': 'result no-delivery-field reply reasons recent pending-empty history status',
  'o1-task': 'result no-delivery-field reply reasons recent pending-empty history memory-raw status',
  'o1-knowledge': 'result no-delivery-field reply reasons recent pending-empty history memory-raw fidelity status',
  'dropped-target': 'result no-delivery-field reply reasons recent pending-empty history status',
};

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

async function isolate(dir) {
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
    QQBOT_ACCESS_MODE: 'open', QQBOT_STATS: 'false', QQBOT_GROWTH: 'false',
    QQBOT_SELFCARE: 'false', QQBOT_WARMUP: 'false', QQBOT_ANNOUNCE: 'false',
    QQBOT_ANNOUNCE_TRIGGER: 'manual', QQBOT_MEMORY: 'true',
    QQBOT_MEMORY_SUMMARY: 'false', QQBOT_MEMORY_EMBEDDING: 'false',
    QQBOT_MEMORY_CONSOLIDATE_MINUTES: '0', QQBOT_MEMORY_ARCHIVE_MINUTES: '9999',
    QQBOT_MOOD: 'true', QQBOT_MOOD_KAOMOJI_CHANCE: '0', QQBOT_SERIOUS_GUARD: '1',
    QQBOT_REPLY_JITTER_MS: '0', QQBOT_REPLY_TIMEOUT_MS: '700',
    QQBOT_C2C_DEBOUNCE_MS: '0', QQBOT_STYLE_PACK: 'legacy-online',
    QQBOT_SPOKEN_MAX_DELAY_MS: '0', QQBOT_SPOKEN_EMOJI_CHANCE: '1', QQBOT_SPOKEN_MAX_CHARS: '60',
    QQBOT_PANEL: 'true', QQBOT_PANEL_HOST: '127.0.0.1', QQBOT_PANEL_PORT: String(await freePort()),
    QQBOT_PANEL_TOKEN: 'probe-web-token',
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
        'globalThis.active = { semaphore, handleMessage, stateStore, emojiLedger, conversationKeyFor, sessionIdFor, identityLinks, config, configKeys: Object.keys(config), panelCfg: config.policy?.panel };',
      ].join('\n'));
      const chatAnchor = '        chat: createWebChat({';
      if (source.split(chatAnchor).length !== 2) throw new Error('missing chat hook');
      source = source.replace(chatAnchor, '        chat: globalThis.__webChat = createWebChat({');
      const recordAnchor = '  function recordTurn(kind, turn = {}) {';
      if (source.split(recordAnchor).length !== 2) throw new Error('missing recordTurn hook');
      source = source.replace(recordAnchor, recordAnchor + '\n    globalThis.onRecordTurn?.(kind, turn);');
      return { ...result, source };
    },
  });
}

async function child(dir) {
  await isolate(dir);
  globalThis.fixtureMoodHook = true;
  globalThis.fixtureMood = null;
  expose();
  const checks = [];
  const check = (name, ok) => {
    if (!/^[a-z0-9-]+$/.test(name)) throw new Error('bad check name');
    checks.push({ name, ok: Boolean(ok) });
  };
  const warns = [];
  let errors = 0;
  let rejections = 0;
  let unexpected = 0;
  let sequence = 0;
  let current = null;
  let herWriteFails = 0;
  let loadedLine = '';
  process.on('unhandledRejection', () => { rejections += 1; });
  globalThis.WebSocket = class { constructor() { unexpected += 1; throw new Error('offline'); } };
  globalThis.fetch = async (url, options = {}) => {
    const target = String(url);
    if (target === MODEL_URL) {
      const cur = current;
      cur.requests += 1;
      cur.entered?.();
      if (cur.hold) await cur.hold;
      cur.resumed.resolve();
      return {
        ok: true, status: 200,
        json: async () => ({
          choices: [{ message: { content: cur.reply }, finish_reason: cur.truncated ? 'length' : 'stop' }],
          usage: { prompt_tokens: 10, completion_tokens: 5 },
        }),
      };
    }
    const match = /^https:\/\/api\.bot\.qq\.com\/v2\/(users|groups)\/([^/]+)\/messages$/.exec(target);
    if (match && options.method === 'POST') {
      const body = JSON.parse(options.body);
      current.qqSent.push({ ...body, kind: match[1], target: match[2] });
      return { ok: true, status: 200, json: async () => ({ id: 'out-' + (++sequence) }) };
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
  log.warn = (line) => { warns.push(String(line)); };
  log.info = (line) => {
    if (String(line).startsWith('[emoji库] 已加载')) loadedLine = String(line);
    if (String(line).startsWith('[emoji] entry=')) current?.statuses.push(String(line));
  };
  log.debug = (line) => {
    if (line.startsWith('[emoji] reason=') && current) current.reasons.push(line.slice('[emoji] reason='.length));
  };
  const { TokenManager, QqGateway } = await import('../src/qq.js');
  TokenManager.prototype.get = async () => 'fixture';
  QqGateway.prototype.stop = () => {};
  QqGateway.prototype.start = function () {
    setImmediate(() => this.emit('ready', { user: { username: '测试助手' } }));
  };
  const { main } = await import('../src/index.js');
  await main();
  const active = globalThis.active;
  const chat = globalThis.__webChat;
  check('wired', Boolean(chat && active?.stateStore && active?.emojiLedger && active?.identityLinks));
  check('startup-loaded-fields', loadedLine.includes('source=default revision=0 条目=479 启用=78 eligible=27 static=30'));
  if (!chat) {
    throw new Error('web chat service not wired: configKeys=' + JSON.stringify(globalThis.active?.configKeys)
      + ' panel=' + JSON.stringify(globalThis.active?.panelCfg) + ' env=' + process.env.QQBOT_PANEL
      + ' warns=' + warns.join(' | '));
  }
  // 仅本探针的合成保存失败注入：只拦 webchat her 行写入。
  const originalSetMeta = active.stateStore.setMeta.bind(active.stateStore);
  active.stateStore.setMeta = (key, value) => {
    if (herWriteFails > 0 && String(key).startsWith('webchat:') && String(value).includes('"who":"her"')) {
      herWriteFails -= 1;
      throw Object.assign(new Error('合成保存失败 笑死 合成玩家'), { code: 'SQLITE_FULL' });
    }
    return originalSetMeta(key, value);
  };

  function arm({ reply, mood = null, hold = null } = {}) {
    let enteredResolve;
    const entered = new Promise((resolve) => { enteredResolve = resolve; });
    const cur = {
      reply, mood, hold, roll: 0, requests: 0, reasons: [], qqSent: [], recordedTurns: [], statuses: [],
      entered: enteredResolve, enteredPromise: entered, resumed: Promise.withResolvers(),
    };
    current = cur;
    globalThis.fixtureMood = mood;
    return cur;
  }
  globalThis.onRecordTurn = (kind, turn) => {
    if (kind === 'mention' && turn?.scene === 'web' && current) current.recordedTurns.push(String(turn.replyText ?? ''));
  };
  const keys = (playerId) => ({
    web: active.conversationKeyFor({ scene: 'web', targetId: String(playerId) }),
    raw: active.sessionIdFor({ scene: 'web', targetId: String(playerId) }),
  });
  const recent = (key) => active.emojiLedger.recent(key);
  const pending = (key) => active.emojiLedger.recentForSelection(key);
  const herRows = (playerId) => chat.history(playerId).filter((row) => row.who === 'her').map((row) => row.text);
  const verifyStatus = (name, cur, expected) => {
    const got = cur.statuses ?? [];
    check(name + '-status', got.length === expected.length && got.every((line, i) => line === expected[i]));
    if (got.length !== expected.length || !got.every((line, i) => line === expected[i])) {
      warns.push('status-mismatch ' + name + ': ' + JSON.stringify(got));
    }
  };
  function verifySay(name, out, { ok = true, timedOut = false, reply, reasons = [], emojiKey = null, recentExpected, pendingEmpty = true } = {}) {
    const p = name + '-';
    check(p + 'result', out.ok === ok && out.timedOut === timedOut);
    check(p + 'no-delivery-field', !('delivery' in out) && !('delivery' in chat));
    if (reply !== undefined) check(p + 'reply', out.reply === reply);
    if (reasons !== undefined) {
      check(p + 'reasons', current.reasons.length === reasons.length && current.reasons.every((code, i) => code === reasons[i]));
    }
    if (emojiKey !== null && recentExpected !== undefined) {
      const got = recent(emojiKey);
      check(p + 'recent', got.length === recentExpected.length && got.every((glyph, i) => glyph === recentExpected[i]));
    }
    if (pendingEmpty && emojiKey !== null) check(p + 'pending-empty', pending(emojiKey).length === recent(emojiKey).length);
  }

  // 1) 未绑定玩家 7：真实网页轮 → 自写句尾 Emoji 获准；保存成功后确认记账；回放行=最终展示。
  let cur = arm({ reply: '笑死，这也太逗了 😂。' });
  let out = await chat.say({ playerId: '7', name: '合成玩家', text: '在吗' });
  const k7 = keys('7');
  verifySay('unbound-save-success', out, {
    reply: '笑死，这也太逗了 😂', reasons: ['written_emoji_admitted'], emojiKey: k7.web, recentExpected: ['😂'],
  });
  check('unbound-save-success-history', JSON.stringify(chat.history('7').map((row) => `${row.who}:${row.text}`))
    === JSON.stringify(['player:在吗', 'her:笑死，这也太逗了 😂']));
  check('unbound-save-success-history-shape', chat.history('7').every((row) => Object.keys(row).sort().join(',') === 'at,text,who'));
  check('unbound-save-success-keys', k7.web === 'qqbot-web-7' && k7.raw === 'qqbot-web-7');
  check('unbound-save-success-one-request', cur.requests === 1);
  check('unbound-save-success-memory-raw', JSON.stringify(cur.recordedTurns) === JSON.stringify(['笑死，这也太逗了 😂。']));
  verifyStatus('unbound-save-success', cur, ['[emoji] entry=web result=delivered reason=written_emoji_admitted count=1 source=written']);

  // 2) 未绑定玩家 9：合成保存失败（仅拦 her 行）→ 不确认/不记、pending 释放；回执仍 ok（既有行为）；日志不含正文/身份。
  cur = arm({ reply: '笑死😄。' });
  herWriteFails = 1;
  const warnBefore = warns.length;
  out = await chat.say({ playerId: '9', name: '合成玩家', text: '在吗' });
  const k9 = keys('9');
  check('unbound-save-failure-result', out.ok === true && out.timedOut === false && out.reply === '笑死😄');
  check('unbound-save-failure-recent', recent(k9.web).length === 0 && pending(k9.web).length === 0);
  check('unbound-save-failure-history', JSON.stringify(chat.history('9').map((row) => row.who)) === JSON.stringify(['player']));
  const saveWarns = warns.slice(warnBefore).filter((line) => line.includes('网页聊天：窗口没写下去'));
  check('unbound-save-failure-warn', saveWarns.length === 1 && !saveWarns[0].includes('笑死') && !saveWarns[0].includes('合成玩家') && !saveWarns[0].includes('9'));
  verifyStatus('unbound-save-failure', cur, ['[emoji] entry=web result=failed reason=save_failed count=0 source=written']);

  // 3) 并发忙：玩家 10 第一轮在模型等待；第二轮同会话 say 被 runner.isBusy 拒（不 reserve/不记），释放后第一轮保存成功记账一次。
  let releaseHold;
  const held = new Promise((resolve) => { releaseHold = resolve; });
  const firstCur = arm({ reply: '笑死😂。', hold: held });
  const firstPromise = chat.say({ playerId: '10', name: '合成玩家', text: '在吗' });
  await firstCur.enteredPromise;
  const secondCur = arm({ reply: '不该被调用😄。' });
  const secondOut = await chat.say({ playerId: '10', name: '合成玩家', text: '在吗' });
  check('busy-second-result', secondOut.ok === true && secondOut.timedOut === true);
  check('busy-second-no-model', secondCur.requests === 0 && secondCur.qqSent.length === 0);
  const k10 = keys('10');
  check('busy-second-no-ledger', recent(k10.web).length === 0 && pending(k10.web).length === 0);
  check('busy-second-history', JSON.stringify(chat.history('10').map((row) => row.who)) === JSON.stringify(['player', 'player']));
  verifyStatus('busy-second', secondCur, []);
  current = firstCur; // 第二轮 busy 不碰 current；确保第一轮收尾仍归因 firstCur
  releaseHold();
  const firstOut = await firstPromise;
  check('busy-first-result', firstOut.ok === true && firstOut.timedOut === false && firstOut.reply === '笑死😂');
  check('busy-first-ledger', JSON.stringify(recent(k10.web)) === JSON.stringify(['😂']) && pending(k10.web).length === 1);
  check('busy-first-history', JSON.stringify(chat.history('10').map((row) => `${row.who}:${row.text}`))
    === JSON.stringify(['player:在吗', 'player:在吗', 'her:笑死😂']));
  check('busy-first-reasons', firstCur.reasons.length === 1 && firstCur.reasons[0] === 'written_emoji_admitted');
  verifyStatus('busy-first', firstCur, ['[emoji] entry=web result=delivered reason=written_emoji_admitted count=1 source=written']);

  // 4) 超时：玩家 15 模型挂起超过 replyTimeoutMs → timedOut，不保存 her 行、不记账；随后释放挂起避免悬挂。
  let releaseTimeout;
  const timeoutHold = new Promise((resolve) => { releaseTimeout = resolve; });
  cur = arm({ reply: '笑死😂。', hold: timeoutHold });
  out = await chat.say({ playerId: '15', name: '合成玩家', text: '在吗' });
  const k15 = keys('15');
  releaseTimeout();
  await cur.resumed.promise;
  check('timeout-result', out.ok === true && out.timedOut === true);
  check('timeout-history', JSON.stringify(chat.history('15').map((row) => row.who)) === JSON.stringify(['player']));
  check('timeout-ledger', recent(k15.web).length === 0 && pending(k15.web).length === 0);
  check('timeout-no-qq', cur.qqSent.length === 0);
  verifyStatus('timeout', cur, []);

  // 5) 多段 + 获准颜文字：segments/reply/回放一致；语义剥离不写 Emoji 账本。
  cur = arm({ reply: '好耶。你几点到？(￣ω￣;)。', mood: FACE });
  out = await chat.say({ playerId: '12', name: '合成玩家', text: '在吗' });
  const k12 = keys('12');
  verifySay('segments-kaomoji', out, {
    reply: '好耶\n你几点到？(￣ω￣;)', reasons: ['kaomoji_present'], emojiKey: k12.web, recentExpected: [],
  });
  check('segments-kaomoji-history', JSON.stringify(herRows('12')) === JSON.stringify(['好耶', '你几点到？(￣ω￣;)']));
  check('segments-kaomoji-reply-equals-join', out.reply === herRows('12').join('\n'));
  verifyStatus('segments-kaomoji', cur, ['[emoji] entry=web result=delivered reason=kaomoji_present count=1 source=kaomoji']);

  // 6) 多段 + 自写获准 Emoji：回放行/回退一致，保存成功后记账。
  cur = arm({ reply: '好耶。你几点到？😂' });
  out = await chat.say({ playerId: '13', name: '合成玩家', text: '在吗' });
  const k13 = keys('13');
  verifySay('segments-written', out, {
    reply: '好耶\n你几点到？😂', reasons: ['written_emoji_admitted'], emojiKey: k13.web, recentExpected: ['😂'],
  });
  check('segments-written-history', JSON.stringify(herRows('13')) === JSON.stringify(['好耶', '你几点到？😂']));
  check('segments-written-reply-equals-join', out.reply === herRows('13').join('\n'));
  check('segments-written-memory-raw', JSON.stringify(cur.recordedTurns) === JSON.stringify(['好耶。你几点到？😂']));
  verifyStatus('segments-written', cur, ['[emoji] entry=web result=delivered reason=written_emoji_admitted count=1 source=written']);

  // 7) 只有未获准装饰 → 展示为空：不保存 her 行、不回退旧文/原始装饰、不记账。
  cur = arm({ reply: '(・ω・)' });
  out = await chat.say({ playerId: '14', name: '合成玩家', text: '在吗' });
  const k14 = keys('14');
  check('empty-after-removal-result', out.ok === true && out.timedOut === true);
  check('empty-after-removal-history', JSON.stringify(chat.history('14').map((row) => row.who)) === JSON.stringify(['player']));
  check('empty-after-removal-ledger', recent(k14.web).length === 0 && pending(k14.web).length === 0);
  check('empty-after-removal-reasons', cur.reasons.length === 1 && cur.reasons[0] === 'written_kaomoji_removed');
  check('empty-after-removal-memory-raw', JSON.stringify(cur.recordedTurns) === JSON.stringify(['(・ω・)']));
  verifyStatus('empty-after-removal', cur, ['[emoji] entry=web result=skipped reason=written_kaomoji_removed count=0 source=none']);

  // 8) 未绑定隔离：玩家 11 与玩家 7 各自记账，不串台（玩家 11 仍可取 😂）。
  cur = arm({ reply: '笑死😂。' });
  out = await chat.say({ playerId: '11', name: '合成玩家', text: '在吗' });
  const k11 = keys('11');
  check('unbound-isolation-result', out.ok === true && out.reply === '笑死😂');
  check('unbound-isolation-ledger', JSON.stringify(recent(k11.web)) === JSON.stringify(['😂'])
    && JSON.stringify(recent(k7.web)) === JSON.stringify(['😂']) && k11.web !== k7.web);
  verifyStatus('unbound-isolation', cur, ['[emoji] entry=web result=delivered reason=written_emoji_admitted count=1 source=written']);

  // 9) 已验证绑定：网页玩家 8 共用 QQ 私聊会话键；网页轮 recent 落在共享键，未绑定 raw 键不记。
  const issued = active.identityLinks.issue(8);
  const redeemed = issued.ok ? active.identityLinks.redeem({ text: issued.code, openid: 'bound-openid', displayName: '绑定者' }) : { ok: false };
  check('bound-issue-redeem', issued.ok === true && redeemed.ok === true);
  const k8 = keys('8');
  const qqKey = active.conversationKeyFor({ scene: 'c2c', targetId: 'bound-openid' });
  check('bound-key-shared', k8.web === qqKey && k8.web.includes('c2c'));
  cur = arm({ reply: '笑死😄。' });
  out = await chat.say({ playerId: '8', name: '合成玩家', text: '在吗' });
  check('bound-share-result', out.ok === true && out.reply === '笑死😄');
  check('bound-share-history', JSON.stringify(herRows('8')) === JSON.stringify(['笑死😄']));
  check('bound-share-ledger', JSON.stringify(recent(k8.web)) === JSON.stringify(['😄']) && recent(k8.raw).length === 0);
  check('bound-share-memory-raw', JSON.stringify(cur.recordedTurns) === JSON.stringify(['笑死😄。']));
  verifyStatus('bound-share', cur, ['[emoji] entry=web result=delivered reason=written_emoji_admitted count=1 source=written']);

  // 10) QQ 私聊与网页绑定共用同一 recent：😄 已在共享键 recent，QQ 私聊再自写 😄 被 recent 拒绝移除，键内容不变。
  cur = arm({ reply: '笑死😄。' });
  await active.handleMessage({
    scene: 'c2c', targetId: 'bound-openid', senderId: 'bound-openid', senderName: '甲',
    messageId: 'qq-in-bound', timestamp: Date.now(), content: '在吗', images: [],
    isMention: true, isPoke: false, isFace: false, mentions: [], replyToMessageId: null,
  });
  check('bound-qq-shared-recent-payload', cur.qqSent.length === 1 && cur.qqSent[0].content === '笑死');
  check('bound-qq-shared-recent-reason', cur.reasons.length === 1 && cur.reasons[0] === 'written_emoji_rejected');
  check('bound-qq-shared-recent-ledger', JSON.stringify(recent(k8.web)) === JSON.stringify(['😄']));
  verifyStatus('bound-qq-shared-recent', cur, ['[emoji] entry=direct result=skipped reason=written_emoji_rejected count=0 source=none']);

  cur = arm({ reply: '好耶！\n。\n😂' });
  out = await chat.say({ playerId: '21', text: '在吗' });
  verifySay('dropped-target', out, {
    reply: '好耶！', reasons: ['written_emoji_rejected'], emojiKey: keys('21').web, recentExpected: [],
  });
  check('dropped-target-history', JSON.stringify(herRows('21')) === JSON.stringify(['好耶！']));
  verifyStatus('dropped-target', cur, ['[emoji] entry=web result=skipped reason=written_emoji_rejected count=0 source=none']);

  cur = arm({ reply: '笑死😂(・ω・)' });
  out = await chat.say({ playerId: '23', text: '我住院了，今天写日志' });
  verifySay('structural-chat', out, { reply: '笑死', emojiKey: keys('23').web, recentExpected: [] });
  check('structural-chat-history', JSON.stringify(herRows('23')) === JSON.stringify(['笑死']));
  verifyStatus('structural-chat', cur, ['[emoji] entry=web result=skipped reason=format_preserved count=0 source=none']);

  // T07H O1：网页 task/knowledge 保真轮同样只抑制闲聊式装饰；历史/回放=清理后正文，内存原文保留。
  cur = arm({ reply: '笑死😂(・ω・)' });
  out = await chat.say({ playerId: '26', text: '我住院了，帮我查一下术后注意事项' });
  verifySay('o1-task', out, { reply: '笑死', emojiKey: keys('26').web, recentExpected: [] });
  check('o1-task-history', JSON.stringify(herRows('26')) === JSON.stringify(['笑死']));
  check('o1-task-memory-raw', JSON.stringify(cur.recordedTurns) === JSON.stringify(['笑死😂(・ω・)']));
  verifyStatus('o1-task', cur, ['[emoji] entry=web result=skipped reason=mode_not_chat count=0 source=none']);

  const o1Raw = '```js\nconst a = "😂"; // (^_^)\n  const b = 1;  \n```\n说明：笑死😂(・ω・) 我选🍎（0.0）';
  const o1Clean = '```js\nconst a = "😂"; // (^_^)\n  const b = 1;  \n```\n说明：笑死 我选🍎（0.0）';
  cur = arm({ reply: o1Raw });
  out = await chat.say({ playerId: '27', text: '我住院了，为什么会这样？' });
  verifySay('o1-knowledge', out, { reply: o1Clean, emojiKey: keys('27').web, recentExpected: [] });
  check('o1-knowledge-history', JSON.stringify(herRows('27')) === JSON.stringify([o1Clean]));
  check('o1-knowledge-memory-raw', JSON.stringify(cur.recordedTurns) === JSON.stringify([o1Raw]));
  check('o1-knowledge-fidelity', out.reply === o1Clean && herRows('27').join('\n') === o1Clean
    && cur.recordedTurns.length === 1 && cur.recordedTurns[0] === o1Raw);
  verifyStatus('o1-knowledge', cur, ['[emoji] entry=web result=skipped reason=mode_not_chat count=0 source=none']);

  const quote = '> ' + '原'.repeat(13) + '(^_^)\n好耶(^_^)';
  cur = arm({ reply: quote, mood: '(^_^)' });
  out = await chat.say({ playerId: '24', text: '在吗' });
  verifySay('quoted-face', out, { reply: quote, reasons: ['kaomoji_present'], emojiKey: keys('24').web, recentExpected: [] });
  check('quoted-face-history', JSON.stringify(herRows('24')) === JSON.stringify([quote]));
  verifyStatus('quoted-face', cur, ['[emoji] entry=web result=delivered reason=kaomoji_present count=1 source=kaomoji']);

  const long = '字'.repeat(498);
  const note = '（回复达到输出长度上限，已被截断）';
  cur = arm({ reply: long });
  cur.truncated = true;
  const splitEnabled = active.config.policy.spoken.enabled;
  try {
    active.config.policy.spoken.enabled = false;
    out = await chat.say({ playerId: '25', text: '在吗' });
  } finally { active.config.policy.spoken.enabled = splitEnabled; }
  verifySay('long-note', out, { reply: long + '\n' + note, emojiKey: keys('25').web, recentExpected: [] });
  check('long-note-history', JSON.stringify(herRows('25')) === JSON.stringify([long, note]));
  verifyStatus('long-note', cur, ['[emoji] entry=web result=skipped reason=spoken_disabled count=0 source=none']);

  // 真面板 POST 处理切片 + 真实网页适配器。首次 acquire 还没进入 runner，busy 不能代替 nonce 去重。
  const panel = fs.readFileSync(path.join(ROOT, 'src/panel.js'), 'utf8');
  const start = panel.indexOf('        const sayNonce = ');
  const end = panel.indexOf("\n      }\n      if (route === 'action')", start);
  const cache = panel.match(/^  const pendingChat = .*\n  const sayNonces = .*$/m);
  if (start < 0 || end < 0 || !cache) throw new Error('missing panel slice');
  const { createNonceCache } = await import('../src/panel-actions.js');
  const { publicChatRows } = await import('../src/webchat.js');
  let charges = 0, waiting = 0;
  const post = vm.runInNewContext(cache[0] + '\n(async (who, parsed, text) => {\n' + panel.slice(start, end) + '\n})', {
    chat, createNonceCache, publicChatRows, chatSubject: () => 'test', player: {}, res: {}, credits: null,
    sendJson: (_, status, data) => ({ status, data }), quotaCharge: () => { charges++; },
  });
  const firstWaiting = Promise.withResolvers(), more = Promise.withResolvers(), unblock = Promise.withResolvers();
  const acquire = active.semaphore.acquire.bind(active.semaphore);
  active.semaphore.acquire = async () => {
    if (++waiting === 1) firstWaiting.resolve(); else more.resolve();
    await unblock.promise;
    return acquire();
  };
  cur = arm({ reply: '笑死😂！' });
  const send = () => post('22', { nonce: 'same' }, '在吗');
  const first = send();
  await firstWaiting.promise;
  const duplicate = send();
  await Promise.race([more.promise, duplicate]);
  check('nonce-pending-waiting', waiting === 1 && cur.requests === 0);
  unblock.resolve();
  const [done, again] = await Promise.all([first, duplicate]);
  active.semaphore.acquire = acquire;
  check('nonce-pending-reject', done.status === 200 && again.status === 409 && again.data.error === 'in_flight');
  const replay = await send();
  check('nonce-pending-replay', replay.data.replay === true && replay.data.reply === '笑死😂！');
  check('nonce-pending-requests', cur.requests === 1 && cur.recordedTurns.length === 1);
  check('nonce-pending-ledger', JSON.stringify(pending(keys('22').web)) === JSON.stringify(['😂'])
    && JSON.stringify(recent(keys('22').web)) === JSON.stringify(['😂']));
  check('nonce-pending-quota', charges === 1);
  check('nonce-pending-history', JSON.stringify(chat.history('22').map(r => r.text)) === JSON.stringify(['在吗', '笑死😂！']));
  verifyStatus('nonce-pending', cur, ['[emoji] entry=web result=delivered reason=written_emoji_admitted count=1 source=written']);

  check('transport', unexpected === 0 && errors === 0 && rejections === 0);
  fs.writeFileSync(path.join(dir, 'probe.json'), JSON.stringify({ complete: true, checks }));
  process.exit(checks.every((row) => row.ok) ? 0 : 1);
}

if (process.argv[2] === '--child') {
  try { await child(process.argv[3]); } catch (err) {

    process.exit(1);
  }
} else if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  const outDir = path.resolve('data/index/emoji-finish/T07H', 'probe-web-' + Date.now());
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
    console.log('FAIL probe-emoji-web (invalid/incomplete report)');

  } else {
    const names = new Set(checks.map((row) => row.name));
    const required = ['wired', 'startup-loaded-fields', 'transport', 'bound-issue-redeem', 'bound-key-shared'];
    for (const [name, fields] of Object.entries(SCENARIOS)) {
      required.push(...fields.split(' ').map(field => name + '-' + field));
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
    console.log(`${failed ? 'FAIL' : 'PASS'} probe-emoji-web (${checks.length - bad.length}/${checks.length} checks, ${missing.length} missing scenarios)`);
  }
  console.log(`evidence: ${outDir}`);
  process.exitCode = failed ? 1 : 0;
}
