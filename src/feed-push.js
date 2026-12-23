import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import { isAbsolute } from 'node:path';

// 盯梢新消息 → QQ 私聊推送的纯逻辑层。零依赖、只读：
// 本模块不写 feed.db、不发网络、不读配置、不启动定时器；HTTP/发送器/接线在调用方。
// 输入权威是 SQLite feed.db（表结构见 src/feed.js）。summary 是来源正文提取（≤2400 字），
// 不是模型摘要；OpenRouter 的 summary 里嵌着 API 原始 pricing JSON，排版前会剥掉。
// 2026-12-22 主人拍板：取消价格变动情报，只推 `type === 'new'`；`updated` 一律不推。

const INBOX_COLUMNS = 'id, sourceId, sourceName, key, type, title, url, summary, publishedAt, detectedAt';
const BODY_LIMIT = 120;
const LABEL_NEWS = '【异界新闻】';
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/gu;
const CONTROL_RUN = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/gu;

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 从 start（text[start] === '{'）起用字符串/转义感知的括号扫描找配对的 '}'；失败 → -1。 */
function objectEnd(text, start) {
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === '{') depth++;
    else if (char === '}') {
      depth--;
      if (depth === 0) return i + 1;
    }
  }
  return -1;
}

/**
 * 只读盯梢库读取器。打开方式固定为 new DatabaseSync(dbPath, { readOnly: true })。
 * dbPath 空/非绝对/文件不存在/不是 feed 库（无 feed_inbox 表）/打开失败 → 整个 reader
 * 进入 disabled：latestDetectedAt()→null、pending()→[]，close() 安全，且只 log 一次
 * （不刷屏）。所有查询错误吞掉返回兜底值，绝不抛给调用方。
 * 读不到最新数据时调用方应保持 cursor 不动，下一轮重试，而不是当成「没有新消息」推进。
 */
export function createFeedPushReader({ dbPath, log = () => {} } = {}) {
  let db = null;
  let disabled = false;
  let noted = false;
  const note = message => {
    if (noted) return;
    noted = true;
    if (typeof log !== 'function') return;
    try { log(message); } catch { /* 日志通道自身失败不能影响推送 */ }
  };
  const closeQuietly = () => {
    const current = db;
    db = null;
    if (current) { try { current.close(); } catch { /* 已关闭/句柄损坏都不抛 */ } }
  };
  const disable = message => {
    if (!disabled) {
      disabled = true;
      note(message);
    }
    closeQuietly();
  };
  const guarded = (run, fallback) => {
    if (disabled || !db) return fallback;
    try { return run(db); } catch (error) {
      // 查询失败不永久关闭（可能是瞬时锁/文件被换），只记一次，下一轮再试。
      note(`feed-push reader query failed: ${error?.code ?? error?.message ?? String(error)}`);
      return fallback;
    }
  };
  const usable = typeof dbPath === 'string' && dbPath.trim() !== '' && isAbsolute(dbPath) && existsSync(dbPath);
  if (!usable) {
    disable('feed-push reader disabled: dbPath 缺失、不是绝对路径或文件不存在');
  } else {
    try {
      db = new DatabaseSync(dbPath, { readOnly: true });
      const table = db.prepare("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='feed_inbox'").get();
      if (!table) disable('feed-push reader disabled: 不是盯梢库（缺少 feed_inbox 表）');
    } catch (error) {
      disable(`feed-push reader disabled: 打开只读库失败（${error?.code ?? error?.message ?? String(error)}）`);
    }
  }
  return {
    latestDetectedAt() {
      return guarded(database => {
        const row = database.prepare('SELECT MAX(detectedAt) AS latest FROM feed_inbox').get();
        return row && typeof row.latest === 'number' ? row.latest : null;
      }, null);
    },
    pending(options = {}) {
      if (disabled || !db) return [];
      const { cursor = 0, limit = 20 } = options ?? {};
      if (!Number.isSafeInteger(cursor) || cursor < 0) throw new TypeError('cursor must be a non-negative safe integer');
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) throw new TypeError('limit must be a safe integer between 1 and 200');
      return guarded(database => database.prepare(
        `SELECT ${INBOX_COLUMNS} FROM feed_inbox WHERE detectedAt > ? ORDER BY detectedAt ASC, id ASC LIMIT ?`,
      ).all(cursor, limit).map(row => ({ ...row })), []);
    },
    close() { closeQuietly(); },
  };
}

/**
 * 从一批 inbox 行里挑出可推送项，保持 rows 顺序。
 * 2026-12-22 起只推 `type === 'new'` 的新条目；`updated`（包括历史 OpenRouter 价格变动）
 * 一律不推、也不消费附件。返回 `{ row, reason: 'new' }`，保持 rows 顺序。
 */
export function selectPushable(rows) {
  if (!Array.isArray(rows)) throw new TypeError('rows must be an array');
  const selected = [];
  for (const row of rows) {
    if (!isRecord(row)) continue;
    if (row.type === 'new') selected.push({ row, reason: 'new' });
  }
  return selected;
}

/** 控制字符压成一个空格（换行由排版层自己加入），再折叠空白。 */
function oneLine(value) {
  return String(value ?? '').replace(CONTROL_RUN, ' ').replace(/\s+/gu, ' ').trim();
}

/**
 * 从 summary 提取「可读正文」：
 *  - OpenRouter：去掉 pricing=<JSON> 段、去掉 `币种…不统一换算。` 释义句与
 *    `OpenRouter API 原始` 包裹语，剩下的是描述；模型的 summary 形如
 *    `<名>; OpenRouter API 原始 pricing={…}; 币种 USD…。 <描述>`。
 *  - 其它源：用 summary，去掉开头重复的标题（GLM 的 summary 是 `标题 正文`）。
 * 返回单行、无控制字符；空串表示没有可读正文。
 */
function readableBody(row) {
  const title = oneLine(row.title);
  let body = typeof row.summary === 'string' ? row.summary : '';
  if (row.sourceId === 'openrouter') {
    const marker = body.indexOf('pricing=');
    if (marker >= 0) {
      const brace = body.indexOf('{', marker + 'pricing='.length);
      if (brace >= 0) {
        const end = objectEnd(body, brace);
        if (end > 0) body = `${body.slice(0, marker)} ${body.slice(end)}`;
      }
    }
    const currency = body.indexOf('币种');
    if (currency >= 0) {
      const end = body.indexOf('不统一换算。', currency);
      if (end >= 0) body = `${body.slice(0, currency)} ${body.slice(end + '不统一换算。'.length)}`;
    }
    body = body.replace(/OpenRouter\s*API\s*原始/gu, ' ');
  }
  body = oneLine(body);
  if (title && body.startsWith(title)) body = body.slice(title.length);
  return body.replace(/^[\s;；,，·:：、|/-]+/u, '').trim();
}

/** 截到 max 个字符（含省略号）；max≤0 返回空串。 */
function clip(value, max) {
  if (max <= 0) return '';
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

/**
 * 单条推送文本。调用方负责分条发送；本函数纯排版、无随机、无时间，同一输入输出恒定。
 * 形状：第 1 行 `【异界新闻】<来源> · <标题>`，有可读正文时第 2 行是 ≤120 字正文，
 * 最后一行永远是 url（绝不截 url）。2026-12-22 起不再有价格变体（只推新条目）。
 * 总长 ≤ maxChars：先截正文再截标题，截断补 `…`；字段里的控制字符/换行/制表统一清掉。
 * 极端情况下 maxChars 小于「固定开销（标签+来源名+url）」，URL 完整与上限无法同时满足，
 * 此时返回最小可用形状（上限破例），调用方应给足 maxChars（默认 300 够用）。
 */
export function formatFeedPush(item, { maxChars = 300 } = {}) {
  if (!isRecord(item)) throw new TypeError('item required');
  if (!Number.isSafeInteger(maxChars) || maxChars < 1) throw new TypeError('maxChars must be a positive safe integer');
  const row = isRecord(item.row) ? item.row : item;
  const name = oneLine(row.sourceName) || '未知来源';
  const title = oneLine(row.title);
  const url = String(row.url ?? '').replace(CONTROL, '');
  const headerFor = text => text
    ? `${LABEL_NEWS}${name} · ${text}`
    : `${LABEL_NEWS}${name}`;
  const page = (text, body) => {
    const lines = [headerFor(text)];
    if (body) lines.push(body);
    lines.push(url);
    return lines.join('\n');
  };
  const rawBody = readableBody(row);
  let titleText = title;
  let bodyText = clip(rawBody, BODY_LIMIT);
  let text = page(titleText, bodyText);
  if (text.length > maxChars) {
    // 先截正文：在保留完整标题的前提下，算出正文还能占多少字。
    const withoutBody = page(titleText, '');
    const bodyRoom = maxChars - withoutBody.length - 1; // 正文行还占一个换行
    bodyText = bodyRoom > 0 ? clip(rawBody, Math.min(BODY_LIMIT, bodyRoom)) : '';
    text = page(titleText, bodyText);
  }
  if (text.length > maxChars) {
    // 再截标题：正文已经让到最小（可能为空），把剩余空间给标题。
    const withoutTitle = page('', bodyText);
    const titleRoom = maxChars - withoutTitle.length - ' · '.length;
    titleText = titleRoom > 0 ? clip(title, Math.min(title.length, titleRoom)) : '';
    text = page(titleText, bodyText);
  }
  return text;
}

/**
 * 从「最新优先」的会话键里发现主人的私聊目标。
 * 只认 `qqbot-c2c-<openid>`（可带 `-g<代数>` 后缀，如 qqbot-c2c-ABC-g3），
 * 群键（qqbot-group-*）忽略；按入参顺序取第一个；空串/非字符串忽略；
 * 给了 selfId 时排除它（防止把机器人自己当推送对象）。没有 → null。
 * 不修改入参，不联网、不读记忆库（调用方负责提供会话键快照）。
 */
export function discoverC2cTarget(conversationKeys, { selfId = null } = {}) {
  if (!Array.isArray(conversationKeys)) return null;
  const pattern = /^qqbot-c2c-(.+?)(?:-g\d+)?$/u;
  for (const key of conversationKeys) {
    if (typeof key !== 'string') continue;
    const matched = pattern.exec(key);
    if (!matched) continue;
    const openid = matched[1];
    if (!openid) continue;
    if (typeof selfId === 'string' && openid === selfId) continue;
    return openid;
  }
  return null;
}
