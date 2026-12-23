/**
 * **「按回复内容选表情」纯逻辑层**(2026-12-11)。
 *
 * ## 这一版做什么、不做什么
 *
 * 做:候选来自 Emoji 真库的**生效快照**;先判本轮回复的语气(封闭词表),再从语气相同的
 * 候选里挑一枚,**贴在最后一条分句末尾**(不新增消息、不占额外被动槽)。
 *
 * 不做(刻意):不接话题机制、不做话题快照/并行话题/换题判断、不调模型、不做二次分类。
 * `topic-bound` 用法本轮一律**不是**候选 —— 话题闸等话题机制上线后再叠加。
 *
 * ## 硬规矩
 *
 * 1. **判不准就不发**:零命中、命中两个不同 affect、正文里有代码/链接/引用、正文自带
 *    emoji 或颜文字、库没加载、候选为空 —— 一律 `null`。**绝不回退旧 40 池随机抽**。
 * 2. **概率只减不发现**:概率闸在语气与候选都成立之后才掷骰,只负责"少发"。
 * 3. **零 I/O、零依赖**:只用 Node 内置能力;唯一状态是按会话键隔离的"最近用过"环。
 * 4. **模型自己写进正文的 emoji 本轮不动**(不剥、不拦)—— 那是已知边界,不是"已受控"。
 */

import { AFFECTS } from './emoji-library.js';
import { containsKaomoji } from './style.js';

/**
 * **语气词表**【暂定】(2026-12-11,后续按真实观感调)。
 *
 * 只收**通用网络语气词**,不掺角色台词、不掺群内梗。
 * **只收 ≥2 字的词**:中文没有词边界,单字 `includes` 必误命中 —— 实测 `乐观→tease`、
 * `困难→tired`、`积累/累积→tired`、`香港→joy`、`典型→tease`、`爽约→joy`、`音乐→tease`,
 * 那是"与内容无关的表情",所以单字词一律删掉,需要的语气改写成多字(`好困`/`真香`/`太典了`…)。
 *
 * ⚠️ 已知后果:`离谱` 同时在 anger 与 surprise 两组 ⇒ 单独一句"离谱"会被判成歧义而不发。
 *    这是"宁可少发"的直接结果,不是 bug;要改就先改词表(数字/词表归主人定)。
 */
export const TONE_WORDS = Object.freeze({
  joy: Object.freeze(['哈哈', '笑死', '笑出声', '好耶', '太强', '牛逼', '真香', '好爽']),
  sadness: Object.freeze(['呜呜', '哭了', '破防', '心疼', '可怜', '难过']),
  anger: Object.freeze(['气死', '无语', '服了', '离谱', '恼火']),
  surprise: Object.freeze(['什么鬼', '居然', '竟然', '惊了', '离谱']),
  tired: Object.freeze(['好困', '困了', '好累', '累死', '摆烂', '躺平', '麻了']),
  tease: Object.freeze(['绷不住', '太典了', '典中典']),
});

/** 围栏代码块 / 行内代码 / URL / 引用块 —— 正文或该行里有这些,一律不贴。 */
const BLOCKING_MARKUP = /```|`[^`\n]+`|https?:\/\/|^\s*>/mu;

/** RGI emoji(官方"哪些字形是 emoji"的判据,与真库同一口径)。 */
const RGI_EMOJI = /\p{RGI_Emoji}/v;

/** "最近用过"环的长度(与旧池的防连发同款)。 */
export const RECENT_LIBRARY_EMOJI = 3;

/**
 * 本轮回复正文 → 至多一个 affect,或 `null`。
 *
 * 命中 0 个或 ≥2 个**不同** affect ⇒ `null`(歧义不许猜)。
 * @param {string} text 最终回复正文(**分条前**)
 * @returns {string|null}
 */
export function detectAffect(text) {
  const source = String(text ?? '');
  if (source === '') return null;
  const hits = AFFECTS.filter((affect) => TONE_WORDS[affect].some((word) => source.includes(word)));
  return hits.length === 1 ? hits[0] : null;
}

/** 正文里有代码块 / 行内代码 / URL / 引用块 ⇒ 不贴。 */
export function bodyBlocksEmoji(text) {
  return BLOCKING_MARKUP.test(String(text ?? ''));
}

/** 正文自带 Unicode emoji 或颜文字 ⇒ 不叠加。 */
export function hasEmojiOrKaomoji(text) {
  const source = String(text ?? '');
  return RGI_EMOJI.test(source) || containsKaomoji(source);
}

/**
 * 生效快照 → 本轮候选(按快照里的偏好顺序)。
 *
 * 条件全满足才是候选:`sendable`、`affect` 非空、**至少一个** `requiresTopic === false`
 * 且 `purpose !== 'topic-bound'` 的用法。
 * @param {object|null} snapshot `createEmojiLibraryStore().effective()`
 */
export function libraryCandidates(snapshot) {
  const entries = snapshot?.entries;
  if (!Array.isArray(entries)) return [];
  return entries.filter((entry) => entry?.sendable === true
    && AFFECTS.includes(entry.affect)
    && Array.isArray(entry.usages)
    && entry.usages.some((usage) => usage.requiresTopic === false && usage.purpose !== 'topic-bound'));
}

/**
 * 这一轮贴哪一枚(纯函数;不做任何记账)。
 *
 * @param {{text: string, snapshot: object|null, chance?: number, random?: () => number, recent?: string[]}} params
 * @returns {{glyph: string, id: string, affect: string}|null} `null` = 这轮不贴
 */
export function chooseLibraryEmoji({ text, snapshot = null, chance = 0, random = Math.random, recent = [] }) {
  if (snapshot === null || snapshot === undefined) return null;
  const affect = detectAffect(text);
  if (affect === null) return null;
  if (bodyBlocksEmoji(text) || hasEmojiOrKaomoji(text)) return null;
  const pool = libraryCandidates(snapshot).filter((entry) => entry.affect === affect);
  if (pool.length === 0) return null;
  // 概率闸放最后:它只负责"少发",不负责"发现"。
  if (!(chance > 0) || random() >= chance) return null;
  const fresh = pool.filter((entry) => !recent.includes(entry.glyph));
  const list = fresh.length > 0 ? fresh : pool;
  const picked = list[Math.min(list.length - 1, Math.floor(random() * list.length))];
  return { glyph: picked.glyph, id: picked.id, affect };
}

/**
 * 贴好之后的那一条(纯函数,**不改传入的数组**)。
 *
 * 只有"最后一条不是代码/URL/引用、不自带表情、贴完仍在该行上限内"才返回贴好的整条;
 * 任何一条不满足就返回 `null` —— 放弃这一枚,不是"换个地方硬贴"。
 *
 * @param {string[]} lines `planSpokenLines()` 的分句
 * @param {string} glyph
 * @param {{maxChars?: number, platformMaxChars?: number}} [limits]
 *   `maxChars` = 该行上限(分条用的那个);`platformMaxChars` = 平台单条上限(超了会被切成两条)
 * @returns {string|null}
 */
export function emojiLineFor(lines, glyph, { maxChars = 0, platformMaxChars = 0 } = {}) {
  if (!Array.isArray(lines) || lines.length === 0) return null;
  const last = String(lines[lines.length - 1] ?? '');
  if (last === '' || typeof glyph !== 'string' || glyph === '') return null;
  if (bodyBlocksEmoji(last) || hasEmojiOrKaomoji(last)) return null;
  const next = `${last}${glyph}`;
  if (maxChars > 0 && next.length > maxChars) return null;
  if (platformMaxChars > 0 && next.length > platformMaxChars) return null;
  return next;
}

/**
 * **"最近用过"环**(按会话键隔离;一个进程一只 bot ⇒ 键 = 会话键)。
 *
 * 只服务迁移入口;未迁移入口的旧全局环在 `index.js` 里原样保留。
 */
const recentBySession = new Map();

export function recentLibraryEmoji(sessionKey) {
  return recentBySession.get(String(sessionKey ?? '')) ?? [];
}

/** 含 emoji 那一条**真的发送成功之后**才调;发送失败 / 被跳过 / 被限流都不记。 */
export function rememberLibraryEmoji(sessionKey, glyph) {
  if (typeof glyph !== 'string' || glyph === '') return;
  const key = String(sessionKey ?? '');
  const next = [glyph, ...(recentBySession.get(key) ?? [])].slice(0, RECENT_LIBRARY_EMOJI);
  recentBySession.set(key, next);
}
