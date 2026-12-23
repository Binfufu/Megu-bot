/**
 * **群聊锚点观测层**(2026-12-10,拟 1.215.1)—— 只造**原因码与计数**,不含任何正文。
 *
 * ## 为什么单独一个模块
 *
 * 现场(2026-12-10 晚):有人发了新图片并 @ 问「这是什么」,她回的是**上两轮那批图片**的内容。
 * 现在没有任何结构化观测能回答"到底是哪一环掉了":锚点没选新图?选了但下载失败被静默丢弃?
 * 图片带上了但模型在讲历史?还是平台把图和 @ 拆成了两条事件?
 *
 * 本模块只负责把这一轮的**判定事实**变成一串 `metric_point` 点(`{ key, value }`),
 * 纯函数、零依赖、不读环境、不碰网络、不落库 —— 写不写、怎么写由调用方(`src/index.js`)决定。
 *
 * ## 隐私红线(由 `scripts/selftest-group-metrics.js` 的闸门钉住)
 *
 * 点的 key 只能是**白名单里的原因码**,value 只能是**有限数字**。
 * 不许出现聊天正文、昵称、openid、消息 id、URL、图片内容 —— 所以这里连"输入里有没有正文"
 * 都不关心:调用方只传枚举与计数,构造器**只**产出白名单 key。
 *
 * ## 一轮 = 一次调用
 *
 * `buildAnchorMetricPoints` 一次返回**整批**点;调用方一次 `recordMetrics(points)` 写进去
 * (`recordMetricPoints` 用同一个 `now` 写整批),于是事后按 `ts` 分组就能还原这一轮,
 * 不需要消息 id。
 */

/** 入口(四条群聊入口,四选一)。 */
export const ANCHOR_ENTRIES = Object.freeze(['at', 'named', 'second_person', 'self']);

/** 证据码(与 `src/group-anchor.js` 的 `ANCHOR_EVIDENCE` 同一套取值)。 */
export const ANCHOR_EVIDENCES = Object.freeze([
  'own_attachment', 'exact_quote', 'same_exchange', 'standalone', 'ambiguous', 'missing', 'skip',
]);

/** 处置(与 `src/group-anchor.js` 的 `ANCHOR_DISPOSITIONS` 同一套取值)。 */
export const ANCHOR_DISPOSITION_VALUES = Object.freeze(['answer', 'clarify', 'unavailable', 'skip']);

/** 图的来源(与 `src/group-anchor.js` 的 `sourceKind` 同一套取值)。 */
export const ANCHOR_SOURCE_KINDS = Object.freeze(['own', 'quote', 'same']);

/** 计数桶。 */
export const COUNT_BUCKETS = Object.freeze(['0', '1', '2', '3', '4plus']);
/** 同人续接候选组数桶。 */
export const GROUP_BUCKETS = Object.freeze(['0', '1', '2', '3plus']);
/** 年龄桶(选中图年龄 / 同人前图间隔共用)。 */
export const AGE_BUCKETS = Object.freeze(['≤30s', '≤60s', '≤120s', '≤180s', '≤600s', '>600s', 'unknown']);
/** 序号差桶。 */
export const SEQ_GAP_BUCKETS = Object.freeze(['1', '2', '3', '4plus', 'unknown']);
/** 引用字段四态。 */
export const QUOTE_STATES = Object.freeze(['present', 'in_snapshot', 'known_outbound', 'missing']);

/** 全量 key 白名单 —— **不许自行加 key**;多一个少一个都要在回执里说。 */
export const ANCHOR_METRIC_KEYS = Object.freeze([
  'anchor.turn',
  ...ANCHOR_ENTRIES.map((entry) => `anchor.entry.${entry}`),
  ...ANCHOR_EVIDENCES.map((evidence) => `anchor.evidence.${evidence}`),
  ...ANCHOR_DISPOSITION_VALUES.map((disposition) => `anchor.disposition.${disposition}`),
  ...COUNT_BUCKETS.map((bucket) => `anchor.cand.${bucket}`),
  ...COUNT_BUCKETS.map((bucket) => `anchor.attached.${bucket}`),
  'anchor.cand_gt0_attached0',
  'anchor.drop.truncated',
  'anchor.drop.fetch_failed',
  ...ANCHOR_SOURCE_KINDS.map((kind) => `anchor.source.${kind}`),
  ...COUNT_BUCKETS.map((bucket) => `anchor.trigger_attach.${bucket}`),
  'anchor.trigger_seq_missing',
  ...AGE_BUCKETS.map((bucket) => `anchor.selected_oldest.${bucket}`),
  ...SEQ_GAP_BUCKETS.map((bucket) => `anchor.selected_gap.${bucket}`),
  ...AGE_BUCKETS.map((bucket) => `anchor.prior_image_delta.${bucket}`),
  ...QUOTE_STATES.map((state) => `anchor.quote.${state}`),
  ...GROUP_BUCKETS.map((bucket) => `anchor.same_groups.${bucket}`),
]);

const KEY_SET = new Set(ANCHOR_METRIC_KEYS);

/**
 * 闸门:一批点必须**全部**命中 key 白名单、value 必须是有限数字。
 * 抛错即失败 —— 不许静默产出脏点(隐私红线靠它兜底:key 里不可能混进正文/id/URL)。
 *
 * @param {Array<{key: string, value: number}>} points
 * @returns {Array<{key: string, value: number}>} 原样返回(方便链式使用)
 */
export function assertAnchorMetricPoints(points) {
  if (!Array.isArray(points)) throw new TypeError('anchor 指标点必须是数组');
  for (const point of points) {
    if (!point || typeof point !== 'object') throw new TypeError('anchor 指标点必须是对象');
    if (!KEY_SET.has(point.key)) throw new TypeError(`anchor 指标 key 不在白名单内: ${String(point.key)}`);
    if (typeof point.value !== 'number' || !Number.isFinite(point.value)) {
      throw new TypeError(`anchor 指标 value 必须是有限数字: ${String(point.key)}=${String(point.value)}`);
    }
  }
  return points;
}

/**
 * 计数分桶:`0→'0' 1→'1' 2→'2' 3→'3' ≥4→'4plus'`。
 * 非有限数 / 负数一律**抛错**(脏点比没有更坏)。
 */
export function bucketCount(n) {
  const value = Number(n);
  if (!Number.isFinite(value) || value < 0) throw new TypeError(`bucketCount 需要非负有限数: ${n}`);
  const whole = Math.floor(value);
  if (whole <= 0) return '0';
  if (whole === 1) return '1';
  if (whole === 2) return '2';
  if (whole === 3) return '3';
  return '4plus';
}

/** 同人续接候选组数分桶:`0/1/2/≥3`。 */
export function bucketGroups(n) {
  const value = Number(n);
  if (!Number.isFinite(value) || value < 0) throw new TypeError(`bucketGroups 需要非负有限数: ${n}`);
  const whole = Math.floor(value);
  if (whole <= 0) return '0';
  if (whole === 1) return '1';
  if (whole === 2) return '2';
  return '3plus';
}

/** 年龄分桶:≤30s / ≤60s / ≤120s / ≤180s / ≤600s / `>600s`;非有限数 → `unknown`。 */
export function bucketAgeMs(ms) {
  const value = Number(ms);
  if (ms === null || ms === undefined || !Number.isFinite(value) || value < 0) return 'unknown';
  if (value <= 30_000) return '≤30s';
  if (value <= 60_000) return '≤60s';
  if (value <= 120_000) return '≤120s';
  if (value <= 180_000) return '≤180s';
  if (value <= 600_000) return '≤600s';
  return '>600s';
}

/** 序号差分桶:`1/2/3/≥4→'4plus'`;非有限数 → `unknown`。 */
export function bucketSeqGap(n) {
  const value = Number(n);
  if (n === null || n === undefined || !Number.isFinite(value)) return 'unknown';
  const whole = Math.floor(value);
  if (whole <= 1) return '1';
  if (whole === 2) return '2';
  if (whole === 3) return '3';
  return '4plus';
}

function requireEnum(name, value, allowed) {
  if (!allowed.includes(value)) throw new TypeError(`anchor 指标输入 ${name} 不在枚举内: ${String(value)}`);
  return value;
}

function countOf(list) {
  const counts = new Map();
  for (const kind of list) counts.set(kind, (counts.get(kind) ?? 0) + 1);
  return counts;
}

/**
 * 把这一轮的判定事实变成一整批指标点。
 *
 * 输入**全部由调用方算好**(纯函数不读环境、不读快照、不读时钟):
 *
 * @param {object} input
 * @param {'at'|'named'|'second_person'|'self'} input.entry 哪条入口
 * @param {string} input.evidence 锚点证据码
 * @param {string} input.disposition 锚点处置
 * @param {number} input.candidateCount `anchor.selectedMedia.length`
 * @param {number} input.attachedCount **最终**进请求的图数(含追加的引用图)
 * @param {Array<'own'|'quote'|'same'>} [input.sourceKinds] 每张最终图的来源
 * @param {number} [input.triggerAttachmentCount] 触发那条自带几张(无触发 = 0)
 * @param {boolean} [input.triggerSeqMissing] 触发那条的截止序号没锁住
 * @param {number|null} [input.selectedOldestAgeMs] 最老选中图的年龄(没有 → null)
 * @param {number|null} [input.selectedOldestSeqGap] 触发序号 − 最老选中图序号(没有 → null)
 * @param {number} [input.sameExchangeGroups] ③-c 走到时的候选组数(没走到 = 0)
 * @param {number|null} [input.priorImageDeltaMs] 同人此前最近一条带图消息的间隔(没有 → null)
 * @param {{present?: boolean, inSnapshot?: boolean, knownOutbound?: boolean, missing?: boolean}} [input.quote]
 * @param {number} [input.droppedFetchFailed] 下载失败丢了几张
 * @param {number} [input.truncated] 超上限丢了几张
 * @returns {Array<{key: string, value: number}>}
 */
export function buildAnchorMetricPoints(input) {
  if (!input || typeof input !== 'object') throw new TypeError('buildAnchorMetricPoints 需要一个输入对象');
  const entry = requireEnum('entry', input.entry, ANCHOR_ENTRIES);
  const evidence = requireEnum('evidence', input.evidence, ANCHOR_EVIDENCES);
  const disposition = requireEnum('disposition', input.disposition, ANCHOR_DISPOSITION_VALUES);

  const candidateCount = Number(input.candidateCount);
  const attachedCount = Number(input.attachedCount);
  if (!Number.isFinite(candidateCount) || candidateCount < 0) {
    throw new TypeError(`anchor 指标输入 candidateCount 非法: ${String(input.candidateCount)}`);
  }
  if (!Number.isFinite(attachedCount) || attachedCount < 0) {
    throw new TypeError(`anchor 指标输入 attachedCount 非法: ${String(input.attachedCount)}`);
  }

  const points = [];
  const push = (key, value) => points.push({ key, value });

  // 分母 + 入口 / 证据 / 处置 / 候选 / 实带 / 同人候选组:每轮恒发。
  push('anchor.turn', 1);
  push(`anchor.entry.${entry}`, 1);
  push(`anchor.evidence.${evidence}`, 1);
  push(`anchor.disposition.${disposition}`, 1);
  push(`anchor.cand.${bucketCount(candidateCount)}`, 1);
  push(`anchor.attached.${bucketCount(attachedCount)}`, 1);
  push(`anchor.same_groups.${bucketGroups(input.sameExchangeGroups ?? 0)}`, 1);

  // 「选了却没带上」的直接信号。
  if (candidateCount > 0 && attachedCount === 0) push('anchor.cand_gt0_attached0', 1);

  const truncated = Number(input.truncated ?? 0);
  if (Number.isFinite(truncated) && truncated > 0) push('anchor.drop.truncated', truncated);
  const droppedFetchFailed = Number(input.droppedFetchFailed ?? 0);
  if (Number.isFinite(droppedFetchFailed) && droppedFetchFailed > 0) push('anchor.drop.fetch_failed', droppedFetchFailed);

  // 每张最终图按来源各记 1。
  for (const kind of Array.isArray(input.sourceKinds) ? input.sourceKinds : []) {
    requireEnum('sourceKinds[]', kind, ANCHOR_SOURCE_KINDS);
  }
  for (const [kind, n] of countOf(Array.isArray(input.sourceKinds) ? input.sourceKinds : [])) {
    push(`anchor.source.${kind}`, n);
  }

  // 触发那条的形状(纯自发没有触发 → 0 张,序号相关点不发)。
  push(`anchor.trigger_attach.${bucketCount(input.triggerAttachmentCount ?? 0)}`, 1);
  if (input.triggerSeqMissing === true) push('anchor.trigger_seq_missing', 1);

  // 选中图的年龄 / 序号差:只有真的选中了图才发。
  // 序号差 0 = 选中的图就在触发那条自己身上(own_attachment),证据码已经如实记了,
  // 这里**不发** gap 点 —— 白名单里没有 0 桶,硬塞进 '1' 或 'unknown' 都会说谎。
  if (candidateCount > 0) {
    push(`anchor.selected_oldest.${bucketAgeMs(input.selectedOldestAgeMs ?? null)}`, 1);
    const gap = input.selectedOldestSeqGap;
    if (gap !== null && gap !== undefined && Number.isFinite(Number(gap)) && Number(gap) >= 1) {
      push(`anchor.selected_gap.${bucketSeqGap(gap)}`, 1);
    }
  }

  // 3 分钟续接窗的标定样本:同人此前发过图才有。
  if (input.priorImageDeltaMs !== null && input.priorImageDeltaMs !== undefined) {
    push(`anchor.prior_image_delta.${bucketAgeMs(input.priorImageDeltaMs)}`, 1);
  }

  // 引用字段:不带引用四个都不发;带引用先发 present,再按"在不在快照/是不是她的出站"发另一个。
  const quote = input.quote ?? null;
  if (quote?.present === true) {
    push('anchor.quote.present', 1);
    if (quote.inSnapshot === true) push('anchor.quote.in_snapshot', 1);
    else if (quote.knownOutbound === true) push('anchor.quote.known_outbound', 1);
    else push('anchor.quote.missing', 1);
  }

  // 闸门:key 必须在白名单里、value 必须是有限数字 —— 抛错即失败,不许静默产出脏点。
  return assertAnchorMetricPoints(points);
}
