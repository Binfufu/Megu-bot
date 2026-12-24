/**
 * 普通聊天每轮至多一枚装饰。运行时用 decideTurnDecoration（完整正文）或
 * admitWrittenEmoji（展示层已识别的单枚 Emoji），二选一，拒绝后不补抽。
 * 只决定准入，不改正文、不判断保护区、不记账。固定仪式和功能文案由入口排除。
 * reason 只返回固定状态码，禁止用正文、身份或条目字段拼接。
 */

import { AFFECTS, FORBIDDEN_SCENES } from './emoji-library.js';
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
// 与 style.js 的 KAOMOJI_RUN 同步。只定位括号，特征字符仍由 containsKaomoji 判定。
const KAOMOJI_RUN = /[（(][^（(）)\n]{1,20}[）)]/g;

/** "最近用过"环的长度(与旧池的防连发同款)。 */
export const RECENT_LIBRARY_EMOJI = 3;

/**
 * 状态行白名单。占用装饰额度的结果在前；其余为放弃/展示层处理原因。
 *
 * T06 起 `[emoji] ... reason=` 行的 `reason` 只允许取本表：前面是准入/展示层原因码，
 * 末尾 7 个是状态行新增的规划旁路/交付失败码（`policy_none`、`spoken_disabled`、
 * `auto_disabled`、`passive_full`、`send_failed`、`cancelled`、`save_failed`）。
 */
export const DECORATION_REASONS = Object.freeze([
  'emoji_selected', 'kaomoji_present', 'written_emoji_admitted',
  'decision_missing', 'mode_not_chat', 'emoji_not_allowed', 'format_preserved',
  'serious_hit', 'mood_gate_closed', 'style_disabled',
  'library_off', 'library_unavailable', 'body_blocked', 'body_has_decoration',
  'tone_none', 'tone_ambiguous', 'affect_mismatch', 'candidate_empty',
  'topic_required', 'scene_hit', 'scene_unknown', 'recent', 'chance_missed', 'length_limit',
  'written_emoji_rejected', 'written_kaomoji_removed', 'written_nonfinal_removed', 'written_multi_removed',
  'policy_none', 'spoken_disabled', 'auto_disabled', 'passive_full',
  'send_failed', 'cancelled', 'save_failed',
]);

/**
 * **普通聊天装饰状态行**的固定枚举（T06）。每轮恰好一行 `[emoji] ...`，
 * 只允许下面这些固定枚举、固定原因码和 0/1 计数；禁止把动态 label / 事件 ID /
 * 会话键 / 正文 / 异常原文拼进来。
 *
 * entry → `planSpokenLines()` 调用点的固定映射（见 README「安全状态行」）：
 *   at=群 @ / 主答话；direct=私聊直答；burst=连发合并；named=群内点名唤醒；
 *   follow=群内续接/被叫；ambient=群内纯自发；poke=戳一戳反应；face=纯表情反应；
 *   warmup=暖群；morning=早安；selfcare=她自己出门/过日子；story=事件钩子收尾；
 *   web=网页聊天；reaction=互动反应保留位；other=未知调用方兜底（正常不出现）。
 */
export const DECORATION_ENTRIES = Object.freeze([
  'at', 'direct', 'burst', 'named', 'follow', 'ambient', 'poke', 'face',
  'reaction', 'warmup', 'morning', 'selfcare', 'story', 'web', 'other',
]);
/** 状态行 result：delivered=装饰已实际送达；failed=规划已保留但目标条未送达/未保存；skipped=本轮不带装饰。 */
export const DECORATION_RESULTS = Object.freeze(['delivered', 'failed', 'skipped']);
/** 状态行 source：delivered/failed 时为本轮保留的装饰来源；skipped 时为 none。 */
export const DECORATION_SOURCES = Object.freeze(['auto', 'written', 'kaomoji', 'none']);

/**
 * 把一枚「规划已保留」的装饰来源映射成状态行 source（`mood` 颜文字 → `kaomoji`）。
 * 非枚举值一律落到 `none`（绝不回显原值）。
 * @param {{kind?: string, source?: string}|null} plannedEmoji
 * @returns {'auto'|'written'|'kaomoji'|'none'}
 */
export function decorationStatusSource(plannedEmoji) {
  if (plannedEmoji?.kind === 'kaomoji') return 'kaomoji';
  // 生产里 plannedEmoji 一定带 kind（emoji/kaomoji）；缺省 kind 只兼容旧直调/VM 测试。
  if (plannedEmoji?.kind !== undefined && plannedEmoji?.kind !== 'emoji') return 'none';
  if (plannedEmoji?.source === 'written') return 'written';
  if (plannedEmoji?.source === 'auto') return 'auto';
  return 'none';
}

/**
 * 生成一行**只含固定枚举/安全码/0-1 数字**的装饰状态行；任一字段不在白名单内
 * 返回 `null`（宁可不打，也不回显任何动态值）。
 *
 * 输出形状（字段顺序固定）：
 * `[emoji] entry=<entry> result=<result> reason=<reason> count=<0|1> source=<source>`
 *
 * @param {{entry?: string, result?: string, reason?: string, count?: number, source?: string}} fields
 * @returns {string|null}
 */
export function formatDecorationStatus(fields) {
  if (!fields || typeof fields !== 'object') return null;
  const { entry, result, reason, count, source } = fields;
  if (!DECORATION_ENTRIES.includes(entry)) return null;
  if (!DECORATION_RESULTS.includes(result)) return null;
  if (!DECORATION_REASONS.includes(reason)) return null;
  if (count !== 0 && count !== 1) return null;
  if (!DECORATION_SOURCES.includes(source)) return null;
  // 只拼接已白名单校验的固定枚举与 0/1 字面量；不拼接字段原值之外任何内容。
  return `[emoji] entry=${entry} result=${result} reason=${reason} count=${count} source=${source}`;
}

/**
 * 安全落一行装饰状态行。**永远不抛**：格式化失败或日志函数抛错都只返回 false，
 * 不打断发送/保存。`fields` 不合格时整行丢弃（不回显动态 label、异常消息、字形或条目 ID）。
 *
 * @param {object} fields 见 formatDecorationStatus
 * @param {{info?: Function}|Console|null} [logger]
 * @returns {boolean} 是否真的写出了一行
 */
export function logDecorationStatus(fields, logger) {
  try {
    const line = formatDecorationStatus(fields);
    if (line === null) return false;
    if (!logger || typeof logger.info !== 'function') return false;
    logger.info(line);
    return true;
  } catch {
    return false;
  }
}

/**
 * 本轮回复正文 → 至多一个 affect,或 `null`。
 *
 * 命中 0 个或 ≥2 个**不同** affect ⇒ `null`(歧义不许猜)。
 * @param {string} text 最终回复正文(**分条前**)
 * @returns {string|null}
 */
export function detectAffect(text) {
  const hits = matchingAffects(text);
  return hits.length === 1 ? hits[0] : null;
}

function matchingAffects(text) {
  const source = String(text ?? '');
  return AFFECTS.filter((affect) => TONE_WORDS[affect].some((word) => source.includes(word)));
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
 * 两组互斥的 UTF-16 半开区间，数量取各数组的 length。括号中若嵌了 RGI，
 * 只计内部 Emoji，防止整段被当作一枚获准颜文字。范围不代表可以删除。
 */
export function decorationRanges(text) {
  const source = String(text ?? '');
  const range = (match) => ({ start: match.index, end: match.index + match[0].length });
  const emoji = Array.from(source.matchAll(/\p{RGI_Emoji}/gv), range);
  const kaomoji = [];
  for (const match of source.matchAll(KAOMOJI_RUN)) {
    if (!RGI_EMOJI.test(match[0]) && containsKaomoji(match[0])) kaomoji.push(range(match));
  }
  return { emoji, kaomoji };
}

// 受保护的内容整段交付，不参与口语清理、删除或自动追加。
const PROTECTED_FENCE = /```[^\n]*\n[\s\S]*?\n?```|```[^\n]*```|```[\s\S]*$/g;
const PROTECTED_INLINE_CODE = /`[^`\n]+`/g;
const PROTECTED_URL = /https?:\/\/[^\s"'“”‘’「」『』＂〝〞<>\x60]+/giu;
const QUOTE_BLOCK_HEAD = /^\s*[>＞]/;
const QUOTE_BLOCK_MARKER = /^\s*【(引用|引述|转发|转贴|quote)/i;
const QUOTE_BLOCK_ONLY = /^\s*【(?:引用|引述|转发|转贴|quote)(?:材料|消息|内容|原文)?】\s*$/i;
const QUOTE_BLOCK_END = /^\s*【(引用|引述|转发|转贴|quote)结束】\s*$/i;
const BRACKET_QUOTE_HEAD = /^\s*\[(?:引用|引述|转发|quote)\][:：]?\s?/i;
const VERBATIM_QUOTE_PAIRS = Object.freeze([
  ['“', '”'], ['‘', '’'], ['「', '」'], ['『', '』'], ['"', '"'], ['＂', '＂'], ['〝', '〞'],
]);
// 句尾可带的标点/空白（可为空）；只剩这些字符的行视为“装饰残留”。
const TRAILING_RESIDUE = /^[\s。！？!?；;，,、…~～.]*$/u;

function overlaps(a, b) {
  return a.start < b.end && a.end > b.start;
}

function overlapsAny(range, ranges) {
  return ranges.some((other) => overlaps(range, other));
}

function sameRange(a, b) {
  return a.start === b.start && a.end === b.end;
}

function mergeRanges(ranges) {
  const sorted = ranges
    .filter((range) => range && range.end > range.start)
    .map((range) => ({ ...range }))
    .sort((a, b) => a.start - b.start || a.end - b.end);
  const out = [];
  for (const range of sorted) {
    const last = out[out.length - 1];
    if (last && range.start <= last.end) {
      last.end = Math.max(last.end, range.end);
      if (last.kind !== range.kind && range.kind === 'code') last.kind = 'code';
    } else out.push(range);
  }
  return out;
}

/**
 * 受保护区域（UTF-16 半开区间，按出现顺序合并）。只用于展示层不删/不计数，
 * 不改写原文。围栏代码/行内代码/URL 沿用 splitSpokenLines 的保护形状；引用块沿用
 * turn-policy 的 `>`/`＞`、`【引用…】`、`[引用]` 行首标记；成对引号按可判定形状
 * 保护（未闭合时保守保护到文末）。
 * @param {string} text
 * @returns {{start:number,end:number,kind:string}[]}
 */
export function protectedRanges(text) {
  const source = String(text ?? '');
  const ranges = [];
  const add = (start, end, kind) => {
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) ranges.push({ start, end, kind });
  };
  for (const match of source.matchAll(PROTECTED_FENCE)) add(match.index, match.index + match[0].length, 'code');
  for (const match of source.matchAll(PROTECTED_INLINE_CODE)) add(match.index, match.index + match[0].length, 'code');
  for (const match of source.matchAll(PROTECTED_URL)) add(match.index, match.index + match[0].length, 'url');
  // 行首引用/转发块：与 turn-policy.splitTurnSlots 同形；只认行首，不猜正文中间的 >。
  const lineStarts = [0];
  for (let i = 0; i < source.length; i += 1) if (source[i] === '\n') lineStarts.push(i + 1);
  const lineAt = (index) => {
    let start = 0;
    for (const mark of lineStarts) { if (mark <= index) start = mark; else break; }
    const end = source.indexOf('\n', start);
    return { start, end: end < 0 ? source.length : end, text: source.slice(start, end < 0 ? source.length : end) };
  };
  const lineCount = lineStarts.length;
  for (let i = 0; i < lineCount; i += 1) {
    const line = lineAt(lineStarts[i]);
    if (QUOTE_BLOCK_HEAD.test(line.text) || BRACKET_QUOTE_HEAD.test(line.text)) {
      add(line.start, line.end, 'quote');
      continue;
    }
    if (!QUOTE_BLOCK_MARKER.test(line.text)) continue;
    const opened = QUOTE_BLOCK_MARKER.exec(line.text);
    const kind = opened?.[1]?.toLowerCase() ?? '';
    if (QUOTE_BLOCK_ONLY.test(line.text)) {
      let endLine = i;
      for (let j = i + 1; j < lineCount; j += 1) {
        const endHit = QUOTE_BLOCK_END.exec(lineAt(lineStarts[j]).text);
        if (endHit && endHit[1].toLowerCase() === kind) { endLine = j; break; }
      }
      add(line.start, lineAt(lineStarts[endLine]).end, 'quote');
      i = endLine;
      continue;
    }
    let depth = 0;
    let endLine = i;
    for (let j = i; j < lineCount; j += 1) {
      const value = lineAt(lineStarts[j]).text;
      depth += (value.match(/【/g)?.length ?? 0) - (value.match(/】/g)?.length ?? 0);
      endLine = j;
      if (depth <= 0) break;
    }
    add(line.start, lineAt(lineStarts[endLine]).end, 'quote');
    i = endLine;
  }
  for (const match of source.matchAll(/(?<![a-zA-Z])'[^'\n]+'(?![a-zA-Z])/gu)) {
    add(match.index, match.index + match[0].length, 'verbatim');
  }
  // 成对引号：只保护可判定形状；未闭合引号按保守保护到文末，宁可不删。
  for (const [open, close] of VERBATIM_QUOTE_PAIRS) {
    let from = 0;
    while (from < source.length) {
      const start = source.indexOf(open, from);
      if (start < 0) break;
      const covered = ranges.find(r => r.start <= start && r.end > start);
      if (covered) { from = covered.end; continue; }
      if (open === close) {
        const end = source.indexOf(close, start + 1);
        add(start, end < 0 ? source.length : end + 1, 'verbatim');
        from = end < 0 ? source.length : end + 1;
      } else {
        const end = source.indexOf(close, start + open.length);
        add(start, end < 0 ? source.length : end + close.length, 'verbatim');
        from = end < 0 ? source.length : end + close.length;
      }
    }
  }
  return mergeRanges(ranges);
}

// 功能性/语义符号：告警、状态、勾选、方向、按键、旗帜等。只保护这些固定类别，
// 不把它们算作可选装饰；其余表情面/未入库字形按可选装饰候选处理。
const FUNCTIONAL_EMOJI_BASES = new Set([
  0x26A0, 0x26D4, 0x1F6A8, 0x1F6A7, 0x1F6AB, 0x1F6D1, // 告警/禁止/施工/停
  0x2705, 0x274C, 0x274E, 0x2611, 0x2714, 0x2713, 0x2716, 0x2717, 0x2795, 0x2796, 0x2797, // 勾选/加减
  0x2139, 0x2757, 0x2753, 0x2755, 0x2754, 0x203C, 0x2049, // 信息/感叹/疑问
  0x231A, 0x231B, 0x23E9, 0x23EA, 0x23EB, 0x23EC, 0x23ED, 0x23EE, 0x23EF, 0x23F0,
  0x23F1, 0x23F2, 0x23F3, 0x23F8, 0x23F9, 0x23FA, // 钟表/计时/媒体控制
  0x2B1B, 0x2B1C, 0x2B24, 0x2B55, 0x26AA, 0x26AB, 0x25AA, 0x25AB, 0x25FB, 0x25FC, 0x25FD, 0x25FE,
  0x1F534, 0x1F535, 0x1F536, 0x1F537, 0x1F538, 0x1F539, 0x1F53A, 0x1F53B, 0x1F53C, 0x1F53D,
  0x1F7E0, 0x1F7E1, 0x1F7E2, 0x1F7E3, 0x1F7E4, 0x1F7E5, 0x1F7E6, 0x1F7E7, 0x1F7E8, 0x1F7E9,
  0x1F7EA, 0x1F7EB, // 状态圆点/色块
  0x1F512, 0x1F513, // 锁
]);

function isFunctionalEmoji(glyph) {
  const chars = Array.from(String(glyph ?? ''));
  if (!chars.length) return false;
  if (chars.some((ch) => ch.codePointAt(0) === 0x20E3)) return true; // 键帽数字/符号
  const cps = chars.map((ch) => ch.codePointAt(0));
  if (cps.length >= 2 && cps.every((cp) => cp >= 0x1F1E6 && cp <= 0x1F1FF)) return true; // 旗帜
  const base = cps.find((cp) => cp !== 0xFE0F && cp !== 0xFE0E) ?? 0;
  if (base >= 0x2190 && base <= 0x21FF) return true; // 箭头
  if (base === 0x2934 || base === 0x2935 || base === 0x27A1 || (base >= 0x2B05 && base <= 0x2B07)
    || base === 0x2B0C || base === 0x2B0D) return true;
  return FUNCTIONAL_EMOJI_BASES.has(base);
}

// 在原文上标记可选区间。保护区、并列项、句中语义不明的符号均不参与删除。
// 把夹入 Emoji 的脸整体识别，不能先删内部字形，再把新形成的脸当正文。
function classifyDisplay(source) {
  const guarded = protectedRanges(source);
  const all = decorationRanges(source);
  const outside = (r) => !overlapsAny(r, guarded);
  const emoji = all.emoji.filter(outside);
  const faces = all.kaomoji.filter(outside);
  const functional = emoji.filter(r => isFunctionalEmoji(source.slice(r.start, r.end)));
  const protectedContent = [...guarded, ...functional];
  const uncertain = [];
  const mixed = [];
  for (const match of source.matchAll(KAOMOJI_RUN)) {
    const r = { start: match.index, end: match.index + match[0].length };
    if (!outside(r) || faces.some(f => sameRange(f, r))) continue;
    if (!overlapsAny(r, functional) && RGI_EMOJI.test(match[0])
        && containsKaomoji(match[0].replace(/\p{RGI_Emoji}/gv, ''))) mixed.push(r);
    else {
      // 未识别的数值、公式、字母或符号组合原样保留。疑似脸不授权另一枚装饰。
      const core = match[0].slice(1, -1);
      const possibleFace = !/[\p{Script=Han}\p{N}]/u.test(core) && /[^\p{L}\s]/u.test(core);
      if (possibleFace || RGI_EMOJI.test(core) || /[\p{N}a-zA-Zω＞＜≧≦∀Дд＾^]/u.test(core)) {
        uncertain.push({ ...r, possibleFace });
      }
    }
  }
  const decorations = [...faces, ...mixed].map(r => ({ ...r, kind: 'kaomoji' }));
  const candidates = emoji.filter(r => !overlapsAny(r, [...functional, ...mixed, ...uncertain]));
  // 位置不明的正文保留。连续表情面、脸与表情混写仍是明确的装饰串。
  const faceLike = glyph => /[\u{1F600}-\u{1F64F}\u{1F910}-\u{1F92F}\u{1F970}-\u{1F97A}\u{1FAE0}-\u{1FAEF}]/u.test(glyph);
  const expressive = r => faceLike(source.slice(r.start, r.end)) || /^[✨❤💕💖💗💫🎉🔥👍]/u.test(source.slice(r.start, r.end));
  const listed = new Set();
  for (let i = 1; i < candidates.length; i++) {
    const prev = candidates[i - 1], next = candidates[i];
    const between = source.slice(prev.end, next.start);
    // 并列只约束相邻两项。后一句的装饰仍然必须独立判定。
    if (/^\s*[、，,或和与及/]+\s*$/u.test(between)
        || (!expressive(prev) && !expressive(next))
        || (!between.trim() && !expressive(next))) {
      listed.add(prev);
      listed.add(next);
    }
  }
  // 语气依据只认受保护区域之外、且整段正文里唯一 affect 的语气词。
  const hasToneEvidence = (prefix) => {
    let hits = 0;
    for (const affect of AFFECTS) {
      const found = TONE_WORDS[affect].some(word => {
        for (let at = prefix.indexOf(word); at >= 0; at = prefix.indexOf(word, at + 1)) {
          if (!overlapsAny({ start: at, end: at + word.length }, guarded)) return true;
        }
        return false;
      });
      if (found) hits += 1;
    }
    return hits === 1;
  };
  const trailTone = (prefix) => {
    const trimmed = prefix.replace(/[ \t]+$/u, '');
    return AFFECTS.some(affect => TONE_WORDS[affect].some(word => trimmed.endsWith(word)
      && !overlapsAny({ start: trimmed.length - word.length, end: trimmed.length }, guarded)));
  };
  // 行尾（可带句末标点）才是明确的句尾装饰位；句末标点收尾允许无语气词时按 tone_none 拒绝。
  const atLineEnd = (after) => /^[ \t]*[。！？!?；;.…~～]*[ \t]*(?:\n|$)/u.test(after);
  const closesLine = (after) => /^[ \t]*[。！？!?；;.]+[ \t]*(?:\n|$)/u.test(after);
  for (const r of candidates) {
    const after = source.slice(r.end);
    const before = source.slice(0, r.start);
    const prefix = before.replace(/[ \t]+$/u, '');
    // 对象类字形不能凭相邻标点认定为装饰。只接受紧接既有语气词的句尾用法，
    // 另一句里的语气词、代码和引用都不能让正文中的对象变成装饰。
    if (!expressive(r)) {
      const affect = TRAILING_RESIDUE.test(after) && detectAffect(prefix);
      if (!affect || !TONE_WORDS[affect].some(word => prefix.endsWith(word)
          && !overlapsAny({ start: prefix.length - word.length, end: prefix.length }, guarded))) {
        uncertain.push(r);
        continue;
      }
    } else {
      // 表情面/高表现字形同样要看语境：对象图标（我选✨/按钮是🙏/点击👍，…）不因句末或逗号变装饰。
      // 明确装饰语境 = 紧接语气词 / 与相邻表情或颜文字连写 / 句末标点收尾 /
      // 行末且正文已有语气依据。其余疑似装饰保留原文，不进入移除或准入。
      const nearEmoji = all.emoji.some(e => e !== r && (e.end === r.start || e.start === r.end));
      const nearFace = decorations.some(d => d.start >= r.end && !source.slice(r.end, d.start).trim()
        || d.end <= r.start && !source.slice(d.end, r.start).trim());
      const alone = !before.trim() && !after.trim();
      if (!(trailTone(prefix) || nearEmoji || nearFace || alone || closesLine(after)
          || (atLineEnd(after) && hasToneEvidence(prefix)))) {
        uncertain.push(r);
        continue;
      }
    }
    const adjacent = decorations.some(d => d.start >= r.end && !source.slice(r.end, d.start).trim()
      || d.end <= r.start && !source.slice(d.end, r.start).trim())
      || candidates.some(d => d.start === r.end || d.end === r.start);
    const boundary = TRAILING_RESIDUE.test(after) || /^[ \t]*[。！？!?；;，,、…~～.\n]/u.test(after)
      || (candidates.length > 1 && expressive(r) && /^\s/u.test(after));
    if (listed.has(r) || (!adjacent && (!boundary || /[和与或及、/]\s*$/u.test(before)
        || (!before.trim() && !TRAILING_RESIDUE.test(after) && !after.startsWith('\n'))))) {
      uncertain.push(r);
    } else decorations.push({ ...r, kind: 'emoji' });
  }
  return { decorations, protectedContent, uncertain, total: all.emoji.length + all.kaomoji.length };
}

export function displayDecorationRanges(text) {
  const { decorations } = classifyDisplay(String(text ?? ''));
  const ofKind = kind => decorations.filter(r => r.kind === kind).map(({ start, end }) => ({ start, end }));
  return { emoji: ofKind('emoji'), kaomoji: ofKind('kaomoji') };
}

/**
 * T07H：非 chat（task/knowledge/结构交付）保真轮的**仅抑制、不抽取**展示处理。
 *
 * 只删除 `classifyDisplay` 判定为明确可选装饰的区间（自写 Emoji / 颜文字 / 混写），
 * 保护区（代码/行内代码/URL/引用/逐字引述）与 `uncertain`（用途不明对象、疑似脸、
 * 数值/表达式等）原样保留；不自动追加、不裁剪空白、不合并行、不改其余排版。
 * 删除后若拼出新的明确脸（如嵌套混写残形），继续只删新形成的装饰，直至无明确装饰。
 * 无明确装饰时返回原文（逐字相等）；调用方决定如何按原保真规则分组/发送。
 * @param {string} text
 * @returns {{text: string, removed: number}}
 */
export function suppressWrittenDecorations(text) {
  let value = String(text ?? '');
  let removed = 0;
  for (;;) {
    const { decorations } = classifyDisplay(value);
    if (!decorations.length) break;
    const next = replaceRanges(value, decorations, () => '');
    if (next === value) break;
    removed += decorations.length;
    value = next;
  }
  return { text: value, removed };
}

function replaceRanges(source, ranges, replace) {
  let out = '', at = 0;
  for (const r of [...ranges].sort((a, b) => a.start - b.start || b.end - a.end)) {
    if (r.start < at) continue;
    out += source.slice(at, r.start) + replace(r);
    at = r.end;
  }
  return out + source.slice(at);
}

// 去掉内层装饰或合并行后可能形成新的脸。每次只删除完整的、未受保护的脸，严格缩短。
function removeReformedFaces(line) {
  while (containsKaomoji(line)) {
    const faces = displayDecorationRanges(line).kaomoji;
    if (!faces.length) break;
    line = replaceRanges(line, faces, () => '');
  }
  return line;
}

function withoutMark(line, mark) {
  const at = line.indexOf(mark);
  if (at < 0) return line;
  let before = line.slice(0, at);
  const after = line.slice(at + mark.length);
  if (!after || /^[。！？!?；;，,、…~～.]/u.test(after)) before = before.trimEnd();
  return before + after;
}

// 占位符只替换本轮选中的区间。保留等长占位，分条后用占位定位，不按字形搜索。
function layout(source, decorations, keep, split, verbatim) {
  let marker = '\uE001';
  while (source.includes(marker)) marker = String.fromCodePoint(marker.codePointAt(0) + 1);
  const glyph = keep ? source.slice(keep.start, keep.end) : '';
  const mark = marker.repeat(glyph.length || 1);
  const stripped = replaceRanges(source, decorations.map(r => {
    if (r === keep || !/^(?:[。！？!?；;，,、…~～.]|\s*$)/u.test(source.slice(r.end))) return r;
    return { ...r, start: source.slice(0, r.start).replace(/[ \t]+$/u, '').length };
  }), r => r === keep ? mark : '');
  const raw = verbatim ? [stripped] : split(stripped);
  const lines = [];
  for (let line of raw) {
    if (!verbatim) line = line.trim();
    if (!line.trim()) continue;
    if (decorations.length) line = removeReformedFaces(line);
    if (!line.trim()) continue;
    const semantic = withoutMark(line, mark);
    if (TRAILING_RESIDUE.test(semantic)) {
      const prev = lines.at(-1);
      if (prev && !TRAILING_RESIDUE.test(withoutMark(prev, mark)) && (line.includes(mark) || prev.includes(mark))) {
        lines[lines.length - 1] += line;
      } else if (!line.includes(mark) && (line === '。' || !prev || TRAILING_RESIDUE.test(prev))) {
        lines.push(line);
      } else if (!line.includes(mark) && prev) lines[lines.length - 1] += line;
      continue;
    }
    lines.push(line);
  }
  const lineIndex = lines.findIndex(line => line.includes(mark));
  const semanticLines = lines.map(line => withoutMark(line, mark).trimEnd());
  const displayLines = lines.slice();
  let target = null;
  if (lineIndex >= 0) {
    const line = lines[lineIndex];
    const start = line.indexOf(mark);
    displayLines[lineIndex] = line.replace(mark, () => glyph);
    target = { start, end: start + glyph.length, line: displayLines[lineIndex] };
  }
  return { displayLines, semanticLines, lineIndex, target };
}

/** 仅处理角色台词。准入至多一次，返回最终行中唯一装饰的 UTF-16 半开区间。 */
export function planDisplayDecoration(params = {}) {
  const text = String(params.text ?? '');
  const split = params.split ?? (value => value.trim() ? [value] : []);
  const { decorations, protectedContent, uncertain, total } = classifyDisplay(text);
  const verbatim = protectedContent.length > 0 || uncertain.length > 0;
  const { decision, moodDecision, style } = params;
  const face = params.suppress ? null : approvedKaomoji({ decision, moodDecision, style });
  let kept = null;
  if (face) {
    for (let at = text.indexOf(face); at >= 0; at = text.indexOf(face, at + face.length)) {
      const r = { start: at, end: at + face.length, kind: 'kaomoji' };
      if (overlapsAny(r, protectedContent)) continue;
      const covered = decorations.filter(d => overlaps(r, d));
      if (covered.some(d => d.start < r.start || d.end > r.end)) continue;
      for (const d of covered) decorations.splice(decorations.indexOf(d), 1);
      decorations.push(r);
      kept ??= r;
    }
  }
  const counts = {
    writtenEmoji: decorations.filter(r => r.kind === 'emoji').length,
    writtenKaomoji: decorations.filter(r => r.kind === 'kaomoji').length,
    removed: decorations.length, kept: 0, protected: Math.max(0, total - decorations.length),
  };
  const only = decorations.length === 1 ? decorations[0] : null;
  const written = only?.kind === 'emoji' && TRAILING_RESIDUE.test(text.slice(only.end)) ? only : null;
  const base = () => verbatim ? (text.trim() ? [text] : []) : params.lines ?? split(text);
  const noneResult = (reason, rejectReason = null, lines = base()) => ({
    kind: 'none', source: 'none', reason, rejectReason, decoration: null, counts,
    displayLines: lines, semanticLines: lines, lineIndex: -1, target: null, preserveLayout: protectedContent.length > 0,
  });
  const noFace = moodDecision ? { ...moodDecision, kaomoji: null } : moodDecision;
  if (!decorations.length) {
    if (params.suppress || params.auto === false) return noneResult(null);
    if (verbatim) return noneResult('body_blocked');
    const lines = base();
    if (TRAILING_RESIDUE.test(lines.at(-1) ?? '')) return noneResult('body_blocked');
    const auto = decideTurnDecoration({ ...params, text, lines, moodDecision: noFace });
    if (auto.kind !== 'emoji') return noneResult(auto.reason, null, lines);
    const lineIndex = lines.length - 1;
    const start = lines[lineIndex].length;
    const displayLines = lines.slice();
    const line = displayLines[lineIndex] += auto.emoji.glyph;
    return {
      kind: 'emoji', source: 'auto', reason: 'emoji_selected', rejectReason: null,
      decoration: { ...auto.emoji, kind: 'emoji', source: 'auto', modelWritten: false },
      displayLines, semanticLines: lines, lineIndex, target: { start, end: line.length, line }, counts,
    };
  }

  const candidate = kept ?? written;
  const reject = (reason, cause = null) => {
    const plain = layout(text, decorations, null, split, verbatim).displayLines
      .map(line => verbatim ? line : line.trimEnd()).filter(line => !TRAILING_RESIDUE.test(line));
    return noneResult(reason, cause, plain);
  };
  if (!candidate) return reject(decorations.length > 1 ? 'written_multi_removed'
    : only.kind === 'kaomoji' ? 'written_kaomoji_removed' : 'written_nonfinal_removed');
  if (uncertain.some(r => r.possibleFace && !overlaps(r, candidate))) {
    return reject(kept ? 'written_kaomoji_removed' : 'written_emoji_rejected', 'body_has_decoration');
  }
  const result = layout(text, decorations, candidate, split, verbatim);
  const { target, lineIndex, semanticLines, displayLines } = result;
  const rejected = kept ? 'written_kaomoji_removed' : 'written_emoji_rejected';
  if (!target || TRAILING_RESIDUE.test(semanticLines[lineIndex])) return reject(rejected, 'body_blocked');
  if ([params.maxChars, moodDecision?.maxChars, params.platformMaxChars]
    .some(limit => limit > 0 && target.line.length > limit)) return reject(rejected, 'length_limit');
  const glyph = text.slice(candidate.start, candidate.end);
  // 最终展示不能多出第二枚。即使 mood 字面超出通用判据，也须精确覆盖所有可选装饰。
  const visible = displayLines.join('\n');
  const start = displayLines.slice(0, lineIndex).reduce((n, line) => n + line.length + 1, target.start);
  if (classifyDisplay(visible).decorations.some(r => r.start < start || r.end > start + glyph.length)) {
    return reject(rejected, 'body_has_decoration');
  }
  let meta = {};
  if (!kept) {
    if (params.suppress) return reject(rejected, 'emoji_not_allowed');
    const admitted = admitWrittenEmoji({
      ...params, glyph, text: replaceRanges(text, [written], () => ''), lines: semanticLines, moodDecision: noFace,
    });
    if (admitted.kind !== 'emoji') return reject(rejected, admitted.reason);
    meta = admitted.emoji;
  }
  counts.kept = 1;
  counts.removed--;
  const kind = kept ? 'kaomoji' : 'emoji';
  const source = kept ? 'mood' : 'written';
  return {
    ...result, kind, source, reason: kept ? 'kaomoji_present' : 'written_emoji_admitted', rejectReason: null,
    decoration: { ...meta, kind, source, glyph, modelWritten: true }, counts,
  };
}

function seriousState(evidence) {
  if (evidence?.grief === 'hit' || evidence?.['serious-comfort'] === 'hit') return 'hit';
  if (evidence?.grief === 'clear' && evidence?.['serious-comfort'] === 'clear') return 'clear';
  return 'unknown';
}

// 必须有一个完整可用的 usage。仅用调用方给的场景证据，绝不从语气词推测场景。
function usageBlock(usages, evidence) {
  if (!Array.isArray(usages) || !usages.length) return 'candidate_empty';
  let reason = 'topic_required';
  for (const usage of usages) {
    if (usage?.requiresTopic !== false || usage.purpose === 'topic-bound') continue;
    const scenes = Array.isArray(usage.forbidden) ? usage.forbidden : null;
    if (scenes?.every((scene) => evidence?.[scene] === 'clear')) return null;
    if (scenes?.some((scene) => evidence?.[scene] === 'hit')) reason = 'scene_hit';
    else if (reason !== 'scene_hit') reason = 'scene_unknown';
  }
  return reason;
}

function sendable(entry) {
  return entry?.sendable === true && AFFECTS.includes(entry.affect);
}

/**
 * 只统计静态候选，按生效快照顺序。缺证据等同全 unknown，仍可统计无禁令的用途。
 * 此处不考虑整轮否决、语气、概率和 recent，不能用候选数判断本轮能否发。
 */
export function libraryCandidates(snapshot, sceneEvidence) {
  if (!Array.isArray(snapshot?.entries)) return [];
  return snapshot.entries.filter((entry) => sendable(entry) && !usageBlock(entry.usages, sceneEvidence));
}

/**
 * **普通聊天轮**的默认场景证据口径（T01 C5/T06 运营指标用）：两项严肃场景明确安全
 * （`clear`），其余三项没有本轮可靠信号（`unknown`），与 `turn-policy.js` 的默认
 * 决策形状一致。默认库下据此算出的静态候选数 = 27（anger 3 枚因 conflict 等未知被挡）。
 */
export const DEFAULT_TURN_EVIDENCE = Object.freeze({
  grief: 'clear',
  'serious-comfort': 'clear',
  conflict: 'unknown',
  'anger-at-person': 'unknown',
  'mocking-person': 'unknown',
});

/** 五项禁用场景全部 `clear` 的上限口径（默认库下静态候选数 = 30）。 */
export const ALL_CLEAR_EVIDENCE = Object.freeze(Object.fromEntries(
  FORBIDDEN_SCENES.map((scene) => [scene, 'clear']),
));

/**
 * 运营口径的**可自动候选数**（静态、不掷骰、不看语气/概率/recent/整轮否决）：
 *   · `eligible`：普通轮（两项严肃 clear、其余 unknown）下可进入自动候选池的条数；
 *   · `staticEligible`：五项禁用场景全 clear 的静态上限。
 * 两者都只数 `sendable && affect∈六类 && 至少一个非话题用途可用` 的条目；
 * **不是** `counts.sendable`（有字形条数）也**不是** `counts.enabled`（启用条数）。
 * @param {object|null} snapshot 生效快照
 * @returns {{eligible: number, staticEligible: number}}
 */
export function libraryEligibleCounts(snapshot) {
  return {
    eligible: libraryCandidates(snapshot, DEFAULT_TURN_EVIDENCE).length,
    staticEligible: libraryCandidates(snapshot, ALL_CLEAR_EVIDENCE).length,
  };
}

const none = (reason) => ({ kind: 'none', reason });

/** 两类装饰共同的整轮否决。只有两项严肃证据必须明确安全，另三项交给各用途。 */
function turnBlock(params) {
  const { decision, moodDecision, style } = params ?? {};
  if (!decision || !Object.isFrozen(decision)) return 'decision_missing';
  if (decision.mode !== 'chat') return 'mode_not_chat';
  if (decision.outputPolicy?.allowEmoji !== true) return 'emoji_not_allowed';
  if (decision.structural || decision.outputPolicy.preserveFormatting) return 'format_preserved';
  const evidence = decision.sceneEvidence;
  const serious = seriousState(evidence);
  if (serious === 'hit') return 'serious_hit';
  if (serious !== 'clear' || !Object.isFrozen(evidence)
    || !FORBIDDEN_SCENES.every((scene) => ['clear', 'unknown', 'hit'].includes(evidence[scene]))) return 'scene_unknown';
  if (decision.noteGates?.includeMoodLength !== true || moodDecision === undefined) return 'mood_gate_closed';
  if (style?.emoji?.enabled === false) return 'style_disabled';
  return null;
}

// mood 的完整提示是独立依据，可能含括号外的手势，或没有通用检测器认识的特征字符。
// 仅信任本轮 mood 来源，不从待发正文生成提示，也不能借提示夹带 Emoji 或多枚颜文字。
function moodKaomoji(moodDecision) {
  const face = moodDecision?.kaomoji;
  if (typeof face !== 'string' || !face.trim()) return null;
  const { emoji, kaomoji } = decorationRanges(face);
  return emoji.length || kaomoji.length > 1 ? null : face;
}

/** mood 已经按原概率抽取，且经过 applyStyleMoodLength。这里只核对本轮提示，永不追加颜文字。 */
export function approvedKaomoji(params) {
  return turnBlock(params) ? null : moodKaomoji(params.moodDecision);
}

function matchingKaomoji({ text, moodDecision }) {
  const face = moodKaomoji(moodDecision);
  return face && String(text ?? '').includes(face) ? face : null;
}

export function hasApprovedKaomoji(params) {
  return !turnBlock(params) && matchingKaomoji(params) !== null;
}

/**
 * 两条路径共用一次概率检查及同一个同语气池。自写只核指定字形，不再抽取替代品。
 * recent 只在另有新候选时排除旧字形，全部用过时仍允许软复用。
 */
function selectEmoji(params, sceneEvidence, requestedGlyph = null) {
  const { text, lines, snapshot, chance = 0, random = Math.random, recent = [], style, libraryEnabled = true } = params;
  if (!libraryEnabled) return none('library_off');
  if (!Array.isArray(snapshot?.entries)) return none('library_unavailable');
  // 分条前正文和实际各句都检查，避免清理或分条后出现新的引用、已有装饰落在前句。
  if (bodyBlocksEmoji(text) || lines?.some(bodyBlocksEmoji)) return none('body_blocked');
  if (hasEmojiOrKaomoji(text) || lines?.some(hasEmojiOrKaomoji)) return none('body_has_decoration');
  const hits = matchingAffects(text);
  if (!hits.length) return none('tone_none');
  if (hits.length !== 1) return none('tone_ambiguous');
  const [affect] = hits;
  const pool = [];
  let reason = 'candidate_empty';
  for (const entry of snapshot.entries) {
    if (!sendable(entry)) continue;
    const target = requestedGlyph === null || requestedGlyph === entry.glyph;
    if (entry.affect !== affect) {
      if (target && reason === 'candidate_empty') reason = 'affect_mismatch';
      continue;
    }
    const blocked = usageBlock(entry.usages, sceneEvidence);
    if (!blocked) pool.push(entry);
    else if (target) reason = blocked;
  }
  if (!pool.length) return none(reason);
  const fresh = pool.filter((entry) => !recent.includes(entry.glyph));
  const list = fresh.length > 0 ? fresh : pool;
  const written = requestedGlyph === null ? null : pool.find((entry) => entry.glyph === requestedGlyph);
  if (requestedGlyph !== null && !written) return none(reason);
  if (written && !list.includes(written)) return none('recent');
  const limit = Math.min(chance, style?.emoji?.chanceMax ?? 1);
  if (!(limit > 0) || random() >= limit) return none('chance_missed');
  const picked = written ?? list[Math.min(list.length - 1, Math.floor(random() * list.length))];
  return { kind: 'emoji', emoji: { glyph: picked.glyph, id: picked.id, affect }, reason: 'emoji_selected' };
}

/**
 * 旧低层选择器，保留原返回值。无证据只允许无禁令用途，有明确严肃命中则全拒。
 * 未迁移接线和纯测试兼容用，不检查完整决策或交付长度。新入口必须调用下方单轮接口。
 */
export function chooseLibraryEmoji(params) {
  if (seriousState(params.sceneEvidence) === 'hit') return null;
  return selectEmoji(params, params.sceneEvidence).emoji ?? null;
}

function decideDecoration(params, requestedGlyph) {
  const blocked = turnBlock(params);
  if (blocked) return none(blocked);
  const { text, decision, moodDecision, lines = [text], platformMaxChars } = params;
  const kaomoji = matchingKaomoji(params);
  if (kaomoji) return { kind: 'kaomoji', kaomoji, reason: 'kaomoji_present' };
  if (!Array.isArray(lines) || !String(lines.at(-1) ?? '').trim()) return none('body_blocked');
  const result = selectEmoji(params, decision.sceneEvidence, requestedGlyph);
  if (result.kind !== 'emoji') return result;
  // 入口传实际分条上限。两项都有效时，任何一项都不能被另一项放宽。
  const maxChars = Math.min(params.maxChars > 0 ? params.maxChars : Infinity,
    moodDecision?.maxChars > 0 ? moodDecision.maxChars : Infinity);
  if (emojiLineFor(lines, result.emoji.glyph, { maxChars, platformMaxChars }) === null) return none('length_limit');
  return result;
}

/**
 * 自动路径。传分条前的完整正文和实际分句，没分条时默认整条。mood 关闭显式传 null。
 * 获准颜文字优先，重复或混写时展示层只保留第一次获准的颜文字。其余已有装饰
 * 均占掉本轮机会，返回 none。成功只给一枚，调用方用 emojiLineFor 贴末句。
 * @param {{text: string, decision: object, moodDecision: object|null, snapshot: object|null,
 *   libraryEnabled?: boolean, style?: object, chance?: number, random?: () => number,
 *   recent?: string[], lines?: string[], maxChars?: number, platformMaxChars?: number}} params
 */
export function decideTurnDecoration(params) {
  return decideDecoration(params, null);
}

/**
 * 自写路径。展示层确定唯一一枚可选的句尾 Emoji 后，传规范 glyph，
 * text 和 lines 均为暂扣这枚后的正文。保护内容、混写优先级和剥离由展示层处理。
 * 无论结果如何都不再调用自动路径。
 */
export function admitWrittenEmoji(params) {
  if (typeof params?.glyph !== 'string' || !params.glyph) return none('candidate_empty');
  return decideDecoration(params, params.glyph);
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
 * T06 起所有普通聊天入口统一走实例级 `createRecentLibraryEmoji`（`index.js` 的
 * `emojiLedger`）；这里只保留低层按会话的简单环供旧直调/兼容测试使用。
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

/**
 * 每个 main 实例独立持有。已送达环之外，重叠发送临时避开在途字形。
 * reset 删除会话对象即换代，旧闭包不能在新一代写回，失败也不占永久位置。
 */
export function createRecentLibraryEmoji(maxSessions = Infinity) {
  const sessions = new Map();
  const valid = (key) => typeof key === 'string' && key.trim() !== '';
  function recent(key) {
    return sessions.get(key)?.sent.slice() ?? [];
  }
  // 在途只参与本次避重，不改动已送达的三枚记录。
  function recentForSelection(key) {
    const state = sessions.get(key);
    return state ? [...state.pending.values(), ...state.sent] : [];
  }
  function reserve(key, glyph) {
    if (!valid(key) || !glyph) return () => {};
    const state = sessions.get(key) ?? { pending: new Map(), sent: [] };
    sessions.delete(key);
    sessions.set(key, state);
    const token = Symbol();
    state.pending.set(token, glyph);
    return (delivered) => {
      if (sessions.get(key) !== state || !state.pending.delete(token)) return false;
      if (delivered === true) state.sent = [glyph, ...state.sent].slice(0, RECENT_LIBRARY_EMOJI);
      if (!state.sent.length && !state.pending.size) sessions.delete(key);
      // 沿用调用方会话容量。只回收没有在途发送的旧会话。
      if (sessions.size > maxSessions) {
        for (const [old, entry] of sessions) {
          if (!entry.pending.size) sessions.delete(old);
          if (sessions.size <= maxSessions) break;
        }
      }
      return delivered === true;
    };
  }
  return { recent, recentForSelection, reserve, reset: (key) => sessions.delete(key) };
}
