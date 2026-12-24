/**
 * **Emoji 真库 · 纯逻辑层**(2026-12-10)。
 *
 * ## 为什么单独一层
 *
 * 库要同时服务三处:公开候选树(不能依赖本机私有 CSV)、运营的本地覆盖(按 bot 实例隔离)、
 * 以后的面板(只调同一份服务)。三处共用**一份**规范判据,所以解析官方数据、判规范形、
 * 校验文档、合成生效库全部放在这里,**零 I/O、零依赖**(只用 Node 内置能力)。
 *
 * ## 规范依据(固定版本,不引 npm、不连线上服务)
 *
 * · UTS #51 / Unicode Emoji 17.0 官方 `emoji-test.txt`(随仓附带,见 `content/emoji/`)——
 *   **唯一**的"哪些字形是合法 emoji、哪个是 fully-qualified"判据;
 * · UAX #29 字素簇——用 `Intl.Segmenter` 切,**一条条目只能是 1 个字素簇**;
 * · CLDR 中文展示名本轮**未取**(GitHub 不可达,CLDR 只以整包 zip 发布)——
 *   `name` 用官方英文名,中文只出现在人工标注的用途标签里。
 *
 * ## 硬规矩
 *
 * 1. **不伪造**:库里没有的序列一律不是 emoji。ZWJ 序列、旗帜、键帽、肤色变体都只能在
 *    官方表里命中才算数;命中不到就是 `not_emoji`,不许"看起来像"就放行。
 * 2. **只做无歧义修正**:原字形不在官方表里时,**仅**在"去掉多余 VS16 后恰好命中唯一一条
 *    fully-qualified 序列"时才修正(例:`🖐🏻️`→`🖐🏻`);命中多条 = `ambiguous`,命中不到 = 不改。
 * 3. **孤立组件不是 emoji**:肤色/发色这类 `component` 单独出现一律拒(`component`)。
 * 4. **控制标记一律拒**:C0/C1、ZWSP/ZWNJ、LRM/RLM、行/段分隔符、BOM —— 挂在合法 emoji 后面也不许。
 * 5. **稳定 ID 是存出来的,不是算出来的**:ID 只校验形状与唯一性,**不要求**与字形对应 ——
 *    以后改规范形、改名、改启停、改顺序都不许换 ID。
 * 6. **在库里 ≠ 允许自动使用**:`enabled` 只是"运营想不想自动用";真正可发送还要
 *    有规范字形、至少一个用法、且不是待审核。合成时如实算出来,不许回填默认。
 */

export const EMOJI_LIBRARY_SCHEMA_VERSION = 1;
/** 随仓附带的官方数据版本(与 `content/emoji/emoji-test-17.0.txt` 的 `# Version:` 一致)。 */
export const EMOJI_UNICODE_VERSION = '17.0';
export const EMOJI_LIBRARY_DEFAULT_FILE = 'content/emoji/emoji-library.default.json';
export const EMOJI_TEST_FILE = 'content/emoji/emoji-test-17.0.txt';

/** 条目审核状态:`canonical`=原形即规范;`normalized`=做过无歧义修正;`needs-review`=待人工确认。 */
export const REVIEW_STATES = Object.freeze(['canonical', 'normalized', 'needs-review']);

/** 用法用途。`topic-bound` = 只有本轮话题明确对上才允许(不绑定任何尚不存在的话题分类 ID)。 */
export const USAGE_PURPOSES = Object.freeze(['tone', 'reaction', 'topic-bound', 'emphasis']);

/**
 * **语气词表**(2026-12-11):条目级 `affect` 的封闭取值。
 *
 * `affect` 只回答"这枚表情对应哪种语气",**不**回答"这一轮该不该发"——
 * 后者由运行时闸门(口径/概率/正文/去重)决定。缺省 `null` = 永远不自动选。
 */
export const AFFECTS = Object.freeze(['joy', 'sadness', 'anger', 'surprise', 'tired', 'tease']);

/**
 * **机械初值**:官方 `emoji-test.txt` 的 subgroup → affect。
 *
 * 只收"子组名本身就是一种语气"的那几个;`face-concerned` 这种混杂子组**不给初值**,
 * 交下面那张按官方英文名的显式覆盖表(哭的归 sadness、震惊的归 surprise、累的归 tired)。
 * 其余一律 `null` —— 不因排名、不因"看起来像"给任何条目编含义。
 */
const AFFECT_BY_SUBGROUP = Object.freeze({
  'face-smiling': 'joy',
  'face-negative': 'anger',
  'face-sleepy': 'tired',
  'face-tongue': 'tease',
});

/**
 * **显式覆盖表**(按官方英文名,少数歧义条目)。
 *
 * 判据只有一条:该条目上一轮人工标注的通用用法标签与机械初值**不一致**时纠正;
 * 纠正成 `null` = 明确不自动选(宁可少发)。表里没有的名字一律走机械初值。
 */
const AFFECT_BY_NAME = Object.freeze({
  // face-concerned:哭的归 sadness
  'loudly crying face': 'sadness',
  'crying face': 'sadness',
  'face holding back tears': 'sadness',
  'sad but relieved face': 'sadness',
  'disappointed face': 'sadness',
  'pleading face': 'sadness',
  // face-concerned / face-unwell:震惊的归 surprise
  'face screaming in fear': 'surprise',
  'exploding head': 'surprise',
  'hushed face': 'surprise',
  'frowning face with open mouth': 'surprise',
  // face-concerned:累的归 tired
  'tired face': 'tired',
  'weary face': 'tired',
  // 机械初值会误判的:明确不自动选
  'grinning face with sweat': null,   // 擦汗笑/尴尬
  'upside-down face': null,           // 反讽/无语
  'slightly smiling face': null,       // 浅笑(易读成敷衍)
  'drooling face': null,              // 馋
  'relieved face': null,              // 安心/松口气
  'pensive face': null,               // 沉思/低落
  'face savoring food': null,         // 好吃/满足
});

/**
 * 官方条目信息 → affect。**纯函数**,零 I/O。
 *
 * @param {{name?: string, subgroup?: string}|null} info `parseEmojiTest()` 给的官方条目
 * @returns {string|null} 封闭词表里的一个值,或 `null`(不自动选)
 */
export function affectForEmojiInfo(info) {
  if (!info || typeof info.name !== 'string') return null;
  if (Object.hasOwn(AFFECT_BY_NAME, info.name)) return AFFECT_BY_NAME[info.name];
  return AFFECT_BY_SUBGROUP[info.subgroup] ?? null;
}

/**
 * 禁用场景词表(条目级,**叠加**在运行时的严肃/任务闸之上,不是替代)。
 * 词表固定,防止运营随手写进自由文本导致判据不可比对。
 */
export const FORBIDDEN_SCENES = Object.freeze([
  'grief',            // 丧亲 / 重病 / 灾难
  'serious-comfort',  // 严肃安慰
  'conflict',         // 严肃争执
  'anger-at-person',  // 对人发火
  'mocking-person',   // 嘲讽 / 羞辱他人
]);

/** 错误码:启动/热更新/保存都只报这些码,不带文件内容、不带路径。 */
export const EMOJI_LIBRARY_ERRORS = Object.freeze([
  'default_invalid', 'bad_json', 'read_failed', 'bad_shape', 'unknown_schema', 'bad_entry',
  'duplicate_id', 'duplicate_alias', 'duplicate_glyph', 'bad_glyph', 'glyph_not_canonical',
  'not_emoji', 'component', 'multi_grapheme', 'control_mark', 'ambiguous', 'unknown_id',
  'unknown_field', 'revision_invalid', 'revision_overflow', 'override_not_applicable',
  'stale_revision', 'file_missing', 'write_failed', 'write_readback_failed', 'write_busy',
]);

/** 各层允许出现的字段名。**未知字段一律拒** —— 悄悄吞掉运营写错的字段,等于把错配置当成对的。 */
const ENTRY_KEYS = new Set(['id', 'glyph', 'codepoints', 'name', 'aliases', 'rank', 'enabled', 'review', 'reason', 'usages', 'affect']);
const USAGE_KEYS = new Set(['purpose', 'label', 'requiresTopic', 'topicHint', 'forbidden']);
const LIBRARY_KEYS = new Set(['schemaVersion', 'unicodeVersion', 'entries']);
const OVERRIDE_KEYS = new Set(['schemaVersion', 'revision', 'inheritDefault', 'overrides', 'removed', 'added', 'order']);
// T06（G6 已批准）：覆盖补丁新增 `affect` —— 缺省继承默认条目的 affect；显式 `null` =
// 停用自动选；非空只许六类。身份字段（id/glyph/codepoints）仍不许覆盖。
const PATCH_KEYS = new Set(['enabled', 'name', 'aliases', 'usages', 'rank', 'affect']);

function unknownKeyOf(value, allowed) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) return key;
  }
  return null;
}

const ID_RE = /^emoji-[0-9a-f]{4,6}(?:-[0-9a-f]{4,6})*$/u;
const CODEPOINTS_RE = /^U\+[0-9A-F]{4,6}(?: U\+[0-9A-F]{4,6})*$/u;
/** C0/C1 控制符、ZWSP/ZWNJ、LRM/RLM、行/段分隔符、BOM。ZWJ(U+200D)与 VS16(U+FE0F)不在内 —— 它们由官方表裁决。 */
const CONTROL_RE = /[\u0000-\u001F\u007F-\u009F\u200B\u200C\u200E\u200F\u2028\u2029\uFEFF]/u;
const NAME_MAX = 80;
const ALIAS_MAX = 80;
const MAX_ALIASES = 12;
const MAX_USAGES = 4;
const MAX_ENTRIES = 5000;

const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' });

const isPlainObject = (value) => value !== null && typeof value === 'object'
  && !Array.isArray(value)
  && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

/** 字形 → 码位串(`1F62D` / `1F590 1F3FB`)。 */
export function codepointsOf(text) {
  return [...String(text)].map((ch) => ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')).join(' ');
}

/** 码位串 → `U+1F62D U+1F3FB` 展示形。 */
export function displayCodepoints(codepoints) {
  return String(codepoints).split(' ').map((one) => `U+${one}`).join(' ');
}

/** 码位串 → 字形。 */
export function glyphOf(codepoints) {
  return String(codepoints).split(' ').map((one) => String.fromCodePoint(Number.parseInt(one, 16))).join('');
}

const stripVs16 = (codepoints) => codepoints.split(' ').filter((one) => one !== 'FE0F').join(' ');

/**
 * 解析官方 `emoji-test.txt`(**只读数据,不执行任何东西**)。
 *
 * @param {string} text 官方文件全文
 * @returns {{unicodeVersion: string, fullyQualified: Map<string, object>, forms: Map<string, string>,
 *            components: Set<string>, byStripped: Map<string, string[]>}}
 */
export function parseEmojiTest(text) {
  if (typeof text !== 'string' || text.trim() === '') throw new Error('emoji-test 数据为空');
  const fullyQualified = new Map();
  const forms = new Map();
  const components = new Set();
  const byStripped = new Map();
  let group = '';
  let subgroup = '';
  let unicodeVersion = '';
  const lineRe = /^([0-9A-F]{4,6}(?: [0-9A-F]{4,6})*)\s*;\s*([a-z-]+)\s*#\s*(\S+)\s+E(\d+\.\d+)\s+(.+)$/u;
  for (const line of text.split(/\r?\n/u)) {
    if (line.startsWith('# Version:')) { unicodeVersion = line.slice('# Version:'.length).trim(); continue; }
    if (line.startsWith('# group:')) { group = line.slice('# group:'.length).trim(); continue; }
    if (line.startsWith('# subgroup:')) { subgroup = line.slice('# subgroup:'.length).trim(); continue; }
    if (line === '' || line.startsWith('#')) continue;
    const hit = lineRe.exec(line);
    if (hit === null) continue;
    const codepoints = hit[1];
    const status = hit[2];
    forms.set(codepoints, status);
    if (status === 'component') components.add(codepoints);
    if (status !== 'fully-qualified') continue;
    fullyQualified.set(codepoints, Object.freeze({
      codepoints,
      name: hit[5].trim(),
      group,
      subgroup,
      version: hit[4],
    }));
    const key = stripVs16(codepoints);
    const bucket = byStripped.get(key);
    if (bucket) bucket.push(codepoints);
    else byStripped.set(key, [codepoints]);
  }
  if (fullyQualified.size === 0) throw new Error('emoji-test 数据里没有 fully-qualified 条目');
  return { unicodeVersion, fullyQualified, forms, components, byStripped };
}

/**
 * 把一个候选字形判成"可发送的规范形"或"拒绝"。
 *
 * @param {string} raw
 * @param {ReturnType<typeof parseEmojiTest>} std
 * @returns {{ok: true, canonical: string, codepoints: string, review: 'canonical'|'normalized', info: object}
 *          | {ok: false, error: string}}
 */
export function normalizeEmoji(raw, std) {
  if (typeof raw !== 'string') return reject('bad_glyph');
  if (raw === '') return reject('bad_glyph');
  if (CONTROL_RE.test(raw)) return reject('control_mark');
  const clusters = [...segmenter.segment(raw)].map((one) => one.segment);
  if (clusters.length !== 1) return reject('multi_grapheme');
  const codepoints = codepointsOf(raw);
  if (std.components.has(codepoints) || std.forms.get(codepoints) === 'component') {
    return reject('component');
  }
  const direct = std.fullyQualified.get(codepoints);
  if (direct) return { ok: true, canonical: raw, codepoints, review: 'canonical', info: direct };
  const candidates = std.byStripped.get(stripVs16(codepoints)) ?? [];
  if (candidates.length === 1) {
    const canonical = candidates[0];
    return { ok: true, canonical: glyphOf(canonical), codepoints: canonical, review: 'normalized', info: std.fullyQualified.get(canonical) };
  }
  if (candidates.length > 1) return reject('ambiguous');
  return reject('not_emoji');
}

/** 错误码必须登记过 —— 词表就是对外契约,拼错一个码在这里当场炸,不许悄悄漏出去。 */
function reject(error, detail) {
  if (!EMOJI_LIBRARY_ERRORS.includes(error)) throw new Error(`未登记的错误码：${error}`);
  return { ok: false, error, detail: detail ?? '' };
}

/**
 * 校验一条条目。**整条**过不了就整条不过 —— 不做"部分字段生效"。
 *
 * @param {unknown} entry
 * @param {ReturnType<typeof parseEmojiTest>} std
 * @returns {{ok: true, value: object} | {ok: false, error: string, detail?: string}}
 */
export function validateEntry(entry, std) {
  if (!isPlainObject(entry)) return reject('bad_entry', '条目必须是普通对象');
  const stray = unknownKeyOf(entry, ENTRY_KEYS);
  if (stray !== null) return reject('unknown_field', `条目出现未登记字段 ${stray}`);
  const id = entry.id;
  if (typeof id !== 'string' || !ID_RE.test(id)) return reject('bad_entry', 'id 形状非法');
  const review = entry.review;
  if (!REVIEW_STATES.includes(review)) return reject('bad_entry', 'review 不在词表内');

  let glyph = null;
  let codepoints = null;
  let name = entry.name;
  if (entry.glyph !== null && entry.glyph !== undefined) {
    const checked = normalizeEmoji(entry.glyph, std);
    if (!checked.ok) return reject(checked.error, `id=${id}`);
    if (checked.review !== 'canonical') {
      return reject('glyph_not_canonical', `id=${id} 应写成 ${displayCodepoints(checked.codepoints)}`);
    }
    glyph = checked.canonical;
    codepoints = checked.codepoints;
    if (entry.codepoints !== undefined && entry.codepoints !== null) {
      if (typeof entry.codepoints !== 'string' || !CODEPOINTS_RE.test(entry.codepoints)) {
        return reject('bad_entry', `id=${id} codepoints 形状非法`);
      }
      const declared = entry.codepoints.replace(/U\+/gu, '').split(' ').join(' ');
      if (declared !== codepoints) return reject('bad_entry', `id=${id} codepoints 与字形不一致`);
    }    if (typeof name !== 'string' || name.trim() === '' || name.length > NAME_MAX) {
      return reject('bad_entry', `id=${id} name 缺失或超长`);
    }
  } else {
    // 没有规范字形的条目(待审核)必须如实说明原因,且**永远不可发送**。
    if (review !== 'needs-review') return reject('bad_entry', `id=${id} 没有字形却不是待审核`);
    if (typeof entry.reason !== 'string' || entry.reason.trim() === '') {
      return reject('bad_entry', `id=${id} 待审核必须写 reason`);
    }
    if (typeof name !== 'string' || name.trim() === '' || name.length > NAME_MAX) {
      return reject('bad_entry', `id=${id} name 缺失或超长`);
    }
  }

  const aliases = entry.aliases;
  if (!Array.isArray(aliases) || aliases.length === 0 || aliases.length > MAX_ALIASES) {
    return reject('bad_entry', `id=${id} aliases 必须是非空数组`);
  }
  const seenAliases = new Set();
  for (const alias of aliases) {
    // 搜索词允许内部空格(官方英文名就带空格),但不许控制符、不许首尾空白、不许空串。
    if (typeof alias !== 'string' || alias.length > ALIAS_MAX || alias.trim() === ''
      || alias !== alias.trim() || CONTROL_RE.test(alias)) {
      return reject('bad_entry', `id=${id} alias 形状非法`);
    }
    const key = alias.normalize('NFC').toLowerCase();
    if (seenAliases.has(key)) return reject('duplicate_alias', `id=${id} 自身别名重复`);
    seenAliases.add(key);
  }

  let rank = null;
  if (entry.rank !== null && entry.rank !== undefined) {
    if (!Number.isInteger(entry.rank) || entry.rank < 1) return reject('bad_entry', `id=${id} rank 必须是正整数`);
    rank = entry.rank;
  }

  if (typeof entry.enabled !== 'boolean') return reject('bad_entry', `id=${id} enabled 必须是布尔`);

  const usagesIn = entry.usages;
  if (!Array.isArray(usagesIn) || usagesIn.length > MAX_USAGES) {
    return reject('bad_entry', `id=${id} usages 必须是数组`);
  }
  const usages = [];
  for (const usage of usagesIn) {
    if (!isPlainObject(usage)) return reject('bad_entry', `id=${id} usage 必须是对象`);
    const strayUsage = unknownKeyOf(usage, USAGE_KEYS);
    if (strayUsage !== null) return reject('unknown_field', `id=${id} 用法出现未登记字段 ${strayUsage}`);
    if (!USAGE_PURPOSES.includes(usage.purpose)) return reject('bad_entry', `id=${id} usage.purpose 不在词表内`);
    if (typeof usage.label !== 'string' || usage.label.trim() === '' || usage.label.length > NAME_MAX) {
      return reject('bad_entry', `id=${id} usage.label 缺失或超长`);
    }
    if (typeof usage.requiresTopic !== 'boolean') return reject('bad_entry', `id=${id} usage.requiresTopic 必须是布尔`);
    const topicHint = usage.topicHint === null || usage.topicHint === undefined ? '' : usage.topicHint;
    if (typeof topicHint !== 'string' || topicHint.length > NAME_MAX) {
      return reject('bad_entry', `id=${id} usage.topicHint 形状非法`);
    }
    if (usage.requiresTopic && topicHint.trim() === '') {
      return reject('bad_entry', `id=${id} 要求明确话题时必须写 topicHint`);
    }
    if (!usage.requiresTopic && topicHint.trim() !== '') {
      return reject('bad_entry', `id=${id} 不要求话题却写了 topicHint`);
    }
    if (!Array.isArray(usage.forbidden)) return reject('bad_entry', `id=${id} usage.forbidden 必须是数组`);
    const forbidden = [];
    for (const scene of usage.forbidden) {
      if (!FORBIDDEN_SCENES.includes(scene)) return reject('bad_entry', `id=${id} 禁用场景不在词表内`);
      if (forbidden.includes(scene)) return reject('bad_entry', `id=${id} 禁用场景重复`);
      forbidden.push(scene);
    }
    usages.push(Object.freeze({
      purpose: usage.purpose,
      label: usage.label.trim(),
      requiresTopic: usage.requiresTopic,
      topicHint: topicHint.trim(),
      forbidden: Object.freeze(forbidden),
    }));
  }
  if (entry.enabled && usages.length === 0) return reject('bad_entry', `id=${id} 启用却没有任何用法`);

  const reason = entry.reason === null || entry.reason === undefined ? null : entry.reason;
  if (reason !== null && (typeof reason !== 'string' || reason.length > NAME_MAX)) {
    return reject('bad_entry', `id=${id} reason 形状非法`);
  }

  // `affect` 可选:旧条目/旧覆盖文档没有这个字段也必须能加载(不升 schemaVersion);
  // 对条目本身缺省 = 永不自动选(null);对覆盖补丁缺省 = 继承默认条目(见 buildEffectiveLibrary)。
  let affect = null;
  if (entry.affect !== null && entry.affect !== undefined) {
    if (!AFFECTS.includes(entry.affect)) return reject('bad_entry', `id=${id} affect 不在词表内`);
    affect = entry.affect;
  }

  return {
    ok: true,
    value: Object.freeze({
      id,
      glyph,
      // 存**展示形**(`U+1F62D`),这样校验结果再被校验一次仍然成立(重校必须幂等)。
      codepoints: codepoints === null ? null : displayCodepoints(codepoints),
      name: name.trim(),
      aliases: Object.freeze([...aliases]),
      rank,
      enabled: entry.enabled,
      review,
      reason,
      affect,
      usages: Object.freeze(usages),
    }),
  };
}

/**
 * 校验整份库文档。**整份过才过**:任何一条不过,整份不应用(不做半应用)。
 *
 * @param {unknown} doc
 * @param {ReturnType<typeof parseEmojiTest>} std
 * @returns {{ok: true, value: object} | {ok: false, error: string, detail?: string}}
 */
export function validateLibraryDocument(doc, std) {
  if (!isPlainObject(doc)) return reject('bad_shape', '文档必须是普通对象');
  const stray = unknownKeyOf(doc, LIBRARY_KEYS);
  if (stray !== null) return reject('unknown_field', `库文档出现未登记字段 ${stray}`);
  if (doc.schemaVersion !== EMOJI_LIBRARY_SCHEMA_VERSION) {
    return reject('unknown_schema', `schemaVersion=${String(doc.schemaVersion)}`);
  }
  if (typeof doc.unicodeVersion !== 'string' || doc.unicodeVersion === '') {
    return reject('bad_shape', 'unicodeVersion 缺失');
  }
  if (!Array.isArray(doc.entries)) return reject('bad_shape', 'entries 必须是数组');
  if (doc.entries.length > MAX_ENTRIES) return reject('bad_shape', 'entries 超出上限');

  const ids = new Set();
  const aliases = new Map();
  const ranks = new Set();
  const glyphs = new Map();
  const entries = [];
  for (const raw of doc.entries) {
    const checked = validateEntry(raw, std);
    if (!checked.ok) return checked;
    const value = checked.value;
    if (ids.has(value.id)) return reject('duplicate_id', `id=${value.id}`);
    ids.add(value.id);
    for (const alias of value.aliases) {
      const key = alias.normalize('NFC').toLowerCase();
      const owner = aliases.get(key);
      if (owner !== undefined) return reject('duplicate_alias', `${owner} 与 ${value.id} 共用别名`);
      aliases.set(key, value.id);
    }
    if (value.rank !== null) {
      if (ranks.has(value.rank)) return reject('bad_entry', `rank=${value.rank} 重复`);
      ranks.add(value.rank);
    }
    if (value.codepoints !== null) {
      const owner = glyphs.get(value.codepoints);
      if (owner !== undefined) return reject('duplicate_glyph', `${owner} 与 ${value.id} 是同一个规范字形`);
      glyphs.set(value.codepoints, value.id);
    }
    entries.push(value);
  }
  return {
    ok: true,
    value: Object.freeze({
      schemaVersion: EMOJI_LIBRARY_SCHEMA_VERSION,
      unicodeVersion: doc.unicodeVersion,
      entries: Object.freeze(entries),
    }),
  };
}

const emptyOverride = () => Object.freeze({
  schemaVersion: EMOJI_LIBRARY_SCHEMA_VERSION,
  revision: 0,
  inheritDefault: true,
  overrides: Object.freeze(new Map()),
  removed: Object.freeze([]),
  added: Object.freeze([]),
  order: Object.freeze([]),
});

/**
 * 校验本地覆盖文档。覆盖只允许动**运营该动的字段**;`id`/`glyph` 是身份,不许改。
 *
 * @param {unknown} doc
 * @param {ReturnType<typeof parseEmojiTest>} std
 * @param {{knownIds?: Set<string>}} [options] 已知默认 ID —— 用来拒"改一个不存在的条目"
 */
export function validateOverrideDocument(doc, std, { knownIds = null } = {}) {
  if (!isPlainObject(doc)) return reject('bad_shape', '覆盖文档必须是普通对象');
  const stray = unknownKeyOf(doc, OVERRIDE_KEYS);
  if (stray !== null) return reject('unknown_field', `覆盖文档出现未登记字段 ${stray}`);
  if (doc.schemaVersion !== EMOJI_LIBRARY_SCHEMA_VERSION) {
    return reject('unknown_schema', `schemaVersion=${String(doc.schemaVersion)}`);
  }
  // 修订号必须落在**安全整数**内:超出之后 +1 不再精确,拿它当基线比对就是假的。
  if (!Number.isSafeInteger(doc.revision) || doc.revision < 1) {
    return reject('revision_invalid', 'revision 必须是 ≥1 的安全整数');
  }
  if (typeof doc.inheritDefault !== 'boolean') return reject('bad_shape', 'inheritDefault 必须是布尔');
  if (!isPlainObject(doc.overrides)) return reject('bad_shape', 'overrides 必须是对象');
  if (!Array.isArray(doc.removed) || !Array.isArray(doc.added) || !Array.isArray(doc.order)) {
    return reject('bad_shape', 'removed/added/order 必须是数组');
  }
  // 关闭继承 ⇒ overrides/removed **不适用**。必须明说,不许悄悄吞掉(吞掉等于运营以为改了)。
  if (doc.inheritDefault === false
    && (Object.keys(doc.overrides).length > 0 || doc.removed.length > 0)) {
    return reject('override_not_applicable', 'inheritDefault=false 时 overrides/removed 不适用');
  }

  const seenIds = new Set();
  const removed = [];
  for (const id of doc.removed) {
    if (typeof id !== 'string' || !ID_RE.test(id)) return reject('bad_shape', 'removed 里的 id 形状非法');
    if (seenIds.has(id)) return reject('duplicate_id', `removed 重复 id=${id}`);
    seenIds.add(id);
    removed.push(id);
  }

  const overrides = new Map();
  for (const [id, patch] of Object.entries(doc.overrides)) {
    if (!ID_RE.test(id)) return reject('bad_shape', `overrides 的 id 形状非法：${id}`);
    if (seenIds.has(id)) return reject('duplicate_id', `id=${id} 同时出现在 removed 与 overrides`);
    seenIds.add(id);
    if (!isPlainObject(patch)) return reject('bad_shape', `id=${id} 的覆盖必须是对象`);
    const strayPatch = unknownKeyOf(patch, PATCH_KEYS);
    if (strayPatch !== null) return reject('unknown_field', `id=${id} 不允许覆盖字段 ${strayPatch}`);
    // affect 补丁三态：缺省=继承；null=停用自动选；非空只许 AFFECTS 六类。其余一律拒。
    if (Object.hasOwn(patch, 'affect') && patch.affect !== null && !AFFECTS.includes(patch.affect)) {
      return reject('bad_entry', `id=${id} 覆盖补丁 affect 不在词表内`);
    }
    overrides.set(id, patch);
  }

  const added = [];
  const addedIds = new Set();
  for (const raw of doc.added) {
    const checked = validateEntry(raw, std);
    if (!checked.ok) return checked;
    if (seenIds.has(checked.value.id) || addedIds.has(checked.value.id)) {
      return reject('duplicate_id', `id=${checked.value.id}`);
    }
    addedIds.add(checked.value.id);
    added.push(checked.value);
  }

  const order = [];
  const orderSeen = new Set();
  for (const id of doc.order) {
    if (typeof id !== 'string' || !ID_RE.test(id)) return reject('bad_shape', 'order 里的 id 形状非法');
    if (orderSeen.has(id)) return reject('duplicate_id', `order 重复 id=${id}`);
    orderSeen.add(id);
    order.push(id);
  }

  if (knownIds) {
    // 覆盖与移除只许指向**默认库**里真实存在的条目;新增条目不许与默认库撞 ID。
    for (const id of [...removed, ...overrides.keys()]) {
      if (!knownIds.has(id)) return reject('unknown_id', `id=${id} 不在默认库里`);
    }
    for (const entry of added) {
      if (knownIds.has(entry.id)) return reject('duplicate_id', `新增 id=${entry.id} 与默认库撞号`);
    }
  }

  return {
    ok: true,
    value: Object.freeze({
      schemaVersion: EMOJI_LIBRARY_SCHEMA_VERSION,
      revision: doc.revision,
      inheritDefault: doc.inheritDefault,
      overrides: Object.freeze(new Map(overrides)),
      removed: Object.freeze(removed),
      added: Object.freeze(added),
      order: Object.freeze(order),
    }),
  };
}

const countOf = (entries) => Object.freeze({
  total: entries.length,
  sendable: entries.filter((one) => one.glyph !== null).length,
  enabled: entries.filter((one) => one.sendable).length,
  pending: entries.filter((one) => one.review === 'needs-review').length,
  normalized: entries.filter((one) => one.review === 'normalized').length,
});

/**
 * 合成**生效库**:默认库 + 本地覆盖 → 一份冻结快照。
 *
 * 显式清空不回填:`inheritDefault:false` 且没有新增条目 ⇒ 生效库就是空的;
 * 把默认条目全部停用/移除同理。**只有"没有覆盖文件"才等于"用默认库"**。
 *
 * 合并后的每一条都**重新走一遍整条校验**,并再做一次全局 ID/别名唯一性检查 ——
 * 覆盖里的 `aliases`/`usages` 是运营写的,不许绕过默认库那道闸。
 *
 * @param {{defaultLibrary: object, override?: object|null, std: ReturnType<typeof parseEmojiTest>}} params
 * @returns {{ok: true, value: Readonly<object>} | {ok: false, error: string, detail?: string}}
 */
export function buildEffectiveLibrary({ defaultLibrary, override = null, std }) {
  if (!std) return reject('bad_shape', '缺少官方数据解析结果');
  const base = override ?? emptyOverride();
  const byId = new Map();
  const sourceOf = new Map();

  if (base.inheritDefault) {
    for (const entry of defaultLibrary.entries) {
      if (base.removed.includes(entry.id)) continue;
      const patch = base.overrides.get(entry.id);
      if (!patch) {
        byId.set(entry.id, entry);
        sourceOf.set(entry.id, 'default');
        continue;
      }
      byId.set(entry.id, {
        ...entry,
        ...(patch.enabled === undefined ? {} : { enabled: patch.enabled }),
        ...(patch.name === undefined ? {} : { name: patch.name }),
        ...(patch.aliases === undefined ? {} : { aliases: patch.aliases }),
        ...(patch.usages === undefined ? {} : { usages: patch.usages }),
        ...(patch.rank === undefined ? {} : { rank: patch.rank }),
        // affect 缺省继承默认条目；显式 null 覆盖成"停用自动选"；非空六类已在上面校验，
        // 合并后仍会走 validateEntry 整条重校（双保险）。
        ...(patch.affect === undefined ? {} : { affect: patch.affect }),
      });
      sourceOf.set(entry.id, 'override');
    }
  }
  for (const entry of base.added) {
    byId.set(entry.id, entry);
    sourceOf.set(entry.id, 'local');
  }

  // 合并后**整条重校** + 全局唯一性(默认库那道闸对运营覆盖同样成立)。
  const checked = new Map();
  const aliasOwner = new Map();
  const glyphOwner = new Map();
  for (const [id, entry] of byId) {
    const result = validateEntry(entry, std);
    if (!result.ok) return result;
    for (const alias of result.value.aliases) {
      const key = alias.normalize('NFC').toLowerCase();
      const owner = aliasOwner.get(key);
      if (owner !== undefined) return reject('duplicate_alias', `${owner} 与 ${id} 共用别名`);
      aliasOwner.set(key, id);
    }
    if (result.value.codepoints !== null) {
      const owner = glyphOwner.get(result.value.codepoints);
      if (owner !== undefined) return reject('duplicate_glyph', `${owner} 与 ${id} 是同一个规范字形`);
      glyphOwner.set(result.value.codepoints, id);
    }
    checked.set(id, result.value);
  }

  // 偏好顺序:覆盖里列出的先走(按列出顺序),其余保持原榜相对顺序,新增条目排最后。
  // **列了却不在生效库里 = 未知 ID,必须拒** —— 悄悄跳过等于运营的排序意图被吃掉。
  const ranked = [];
  const seen = new Set();
  for (const id of base.order) {
    if (seen.has(id)) continue;
    if (!checked.has(id)) return reject('unknown_id', `排序 ID ${id} 不在生效库里`);
    seen.add(id);
    ranked.push(checked.get(id));
  }
  const rest = [...checked.values()].filter((one) => !seen.has(one.id));
  rest.sort((a, b) => {
    const ra = a.rank === null ? Number.MAX_SAFE_INTEGER : a.rank;
    const rb = b.rank === null ? Number.MAX_SAFE_INTEGER : b.rank;
    if (ra !== rb) return ra - rb;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const ordered = [...ranked, ...rest];

  const entries = ordered.map((entry, index) => Object.freeze({
    id: entry.id,
    glyph: entry.glyph,
    codepoints: entry.codepoints,
    name: entry.name,
    aliases: Object.freeze([...entry.aliases]),
    rank: entry.rank,
    preference: index + 1,
    enabled: entry.enabled,
    review: entry.review,
    reason: entry.reason,
    affect: entry.affect ?? null,
    usages: Object.freeze([...entry.usages]),
    source: sourceOf.get(entry.id),
    // **真正能不能自动发**:有规范字形 + 运营启用 + 至少一个用法 + 不是待审核。
    sendable: entry.glyph !== null && entry.enabled === true
      && entry.usages.length > 0 && entry.review !== 'needs-review',
  }));

  return {
    ok: true,
    value: Object.freeze({
      schemaVersion: EMOJI_LIBRARY_SCHEMA_VERSION,
      unicodeVersion: defaultLibrary.unicodeVersion,
      revision: base.revision,
      inheritDefault: base.inheritDefault,
      source: override === null ? 'default' : (base.inheritDefault ? 'default+override' : 'override-only'),
      entries: Object.freeze(entries),
      counts: countOf(entries),
    }),
  };
}
