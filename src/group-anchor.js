/**
 * **群聊锚点选择器**(第一版,2026-12-09)—— 群聊「接对话 + 带对图」共用的一份选择器。
 *
 * ## 为什么需要它
 *
 * 旧实现(`src/image-carry.js` 的 `sources()`)判据只有两条:**指代词命中 → 窗内全带**,
 * **否则 → 紧邻 2 条以内**。于是:
 *
 * · 本句完整、无图、无引用,也会把窗内别人的图一起带上(错带);
 * · 明确引用 A 时走的是"指代路径",等待期间才到的 F 会被一起带上(错带);
 * · 引用只认"她自己发出去的图"(`mediaLinksByOutbound`),真人那条被引用的消息根本查不到(漏带);
 * · A 的对话窗口会替 B 授权(错带)。
 *
 * 本模块把判据换成**按证据选**:当前附件 → 明确引用 → 有限同人续接 → 无可证关联。
 * **没有证据就不带图**(宁可这轮没看到图,也不按错图答),并且**四条入口共用这一份规则**
 * (@ 答话 / 群内文字点名 / 二人称追问 / 无人点名自发),不许各写一套。
 *
 * ## 边界(都有测试/探针钉住)
 *
 * 1. **纯逻辑、无 I/O**:不碰网络、不碰模型、不落库;只读入站快照。
 * 2. **显示昵称不是身份**:判断"同一个人"只认 `senderId`。
 * 3. **截止序号(`anchorSeq`)**:候选只能读 `seq <= anchorSeq` 的快照 ——
 *    入口锁一次,计时器/信号量/工具期间到达的消息**不得改变它**。
 * 4. **可靠实发账**:续接只认"可靠成功出站 + 对应入站身份";发失败或模型选择跳过**不算**。
 *    记的是**真正被答复的消息**(触发那条 + 锚点那条 + 这一轮选中的图消息),不只触发消息。
 * 5. **重复事件幂等**(按 `messageId`),附件索引在原消息内稳定。
 * 6. `/重置` 作废本模块的全部索引、锚与代际(`clear(scope)`),旧排队不能复活。
 * 7. **同人续接有时间界限**(`sameExchangeWindowMs`,默认复用已签的 `IMAGE_CARRY_MS`):
 *    序号距离近不等于"刚发" —— 3 小时前的图不该被现在的「这个呢」带回来。
 * 8. **自发焦点只认可接话的真人消息**:命令/搜索命令/在叫别人/戳表情仍留快照(引用查找照常),
 *    但不许成为"她接的是哪一句"。
 * 9. **引用她自己发出去的消息**(`knownOutboundIds` 命中)= 对象存在,按 `exact_quote` 对待,
 *    绝不同时说"没收到/不可用"。
 *
 * 不做:全群聚类、给每句话跑模型、发明词频权重、移植模型/训练、新增依赖/向量服务/数据库。
 */

import { IMAGE_CARRY_MS } from './image-carry.js';

/** 原因码(按仓内风格,落测试用)。 */
export const ANCHOR_EVIDENCE = Object.freeze([
  'own_attachment', 'exact_quote', 'same_exchange', 'standalone', 'ambiguous', 'missing', 'skip',
]);

/** 图旁标签里的来源措辞(**逐字**,探针按这个断言)。 */
export const ANCHOR_SOURCE_LABEL = Object.freeze({
  own: '本条消息自带',
  quote: '对方引用的那条消息',
  same: '同一个人刚发的那条',
});

/** 处置:正常回答 / 目标不清或不可用 / 自发跳过。 */
export const ANCHOR_DISPOSITIONS = Object.freeze(['answer', 'clarify', 'unavailable', 'skip']);

/** 图旁标签形状(逐字):`（图 i/n · 来源：<来源>）`。标签里不许出现 id/路径/链接/base64。 */
export function renderImageLabel(index, total, source) {
  return `（图 ${index}/${total} · 来源：${source}）`;
}

/**
 * 「这一句确实依赖前文」的续接标记。
 *
 * ⚠️ 刻意**不收**裸的指代词表(那张/图片/照片…):「昨天那张海报不用了,会议改到几楼了?」
 * 含「那张」却与本轮无关 —— 旧实现正是栽在这里。续接的**真闸**是"同一说话人 + 可信实发",
 * 这里只负责在**已经接上话**的前提下判断"这句是不是在接着说"。
 */
const CONTINUATION_RE = /它|它们|这个|那个|这张|那张|这几张|那几张|这图|那图|刚才|刚刚|上面|旁边|前面|上一|之前|继续|还有呢|然后呢|那呢|再说/u;

/** 一段文字是否在接着前文说(非字符串/空串一律 false,不猜)。 */
export function hasContinuationRef(text) {
  if (typeof text !== 'string' || text === '') return false;
  return CONTINUATION_RE.test(text);
}

/** 同人续接最多往回看几条消息(序号距离)。暂定值。 */
export const SAME_EXCHANGE_MAX_DISTANCE = 8;

/** 能当**自发焦点**的快照种类:只有真正的真人普通消息可以。 */
const FOCUSABLE_KINDS = new Set(['human']);

/**
 * 锚点处置要如实说给模型听的事实(措辞**不含**真实 id / 路径 / 链接 / base64)。
 * 探针断言 `/不可用|没收到|看不到/` —— 引用对象不可用时必须命中。
 */
export const ANCHOR_UNAVAILABLE_FACT =
  '（这一轮要看的那个引用对象没收到、现在不可用：不要用别的图片顶替，也不要猜内容；请对方重发或直接说要看哪张。）';
export const ANCHOR_CLARIFY_FACT =
  '（这一轮不止一组图片都可能是对方说的那张：这一轮不带图，先问清是哪一组，或请对方重发。）';

/**
 * @param {{maxSnapshots?: number, sameExchangeDistance?: number,
 *          sameExchangeWindowMs?: number, now?: () => number}} [options]
 *   `sameExchangeWindowMs` = 同人续接的时间界限,默认复用**已签**的补图窗 `IMAGE_CARRY_MS`
 *   (3 分钟),不新增未标定常量;`now` 可注入时钟,测试才造得出"3 小时前"的快照。
 * @returns {{note: Function, markAnswered: Function, clear: Function, select: Function, snapshots: Function}}
 */
export function createGroupAnchor({
  maxSnapshots = 40,
  sameExchangeDistance = SAME_EXCHANGE_MAX_DISTANCE,
  sameExchangeWindowMs = IMAGE_CARRY_MS,
  now = Date.now,
} = {}) {
  /** scope → { generation, snapshots }。scope 至少隔离 bot 实例 + 会话。 */
  const byScope = new Map();
  /** scope → Set(已可靠答复的入站 messageId)。 */
  const answeredByScope = new Map();
  // Closed images remain quotable but cannot silently resume an old conversation.
  const retired = new WeakSet();
  function retire(scope, speaker) {
    for (const snap of byScope.get(scope)?.snapshots ?? []) {
      if (snap.senderId === String(speaker) && snap.attachmentRefs.length) retired.add(snap);
    }
  }

  function stateOf(scope) {
    let state = byScope.get(scope);
    if (!state) {
      state = { generation: 1, snapshots: [] };
      byScope.set(scope, state);
    }
    return state;
  }

  /** 快照种类:手势/在叫别人由消息本身决定;命令/搜索命令由调用方给(路由判据只在一处)。 */
  function kindOf(message, kind) {
    if (message.isPoke === true || message.isFace === true) return 'gesture';
    if (message.mentionsOthers === true || message.mentionsForeignBot === true) return 'other-mention';
    return typeof kind === 'string' && kind !== '' ? kind : 'human';
  }

  /**
   * 记一条入站快照(有界、进程内)。**按 `messageId` 幂等**;重复事件不重复加入。
   *
   * @param {string} scope `${instance}::${scene}::${targetId}`
   * @param {object} message 入站消息
   * @param {number|null} seq 入站序号(`conversationImageCarry.seqOf` 给的;没有就 null)
   * @param {{kind?: string, named?: boolean}} [options]
   *   `kind` = 命令/搜索命令这类**不可接话**的消息;`named` = 这条点了她的名(关键词)。
   */
  function note(scope, message, seq = null, { kind = 'human', named = false } = {}) {
    if (!scope || !message || typeof message !== 'object') return null;
    const id = message.messageId === undefined || message.messageId === null ? '' : String(message.messageId);
    if (id === '') return null;
    const state = stateOf(scope);
    const known = state.snapshots.find((snap) => snap.id === id);
    if (known) return known;
    const images = Array.isArray(message.images) ? message.images : [];
    const snapshot = Object.freeze({
      scope: String(scope),
      id,
      seq: Number.isFinite(seq) ? seq : null,
      receivedAt: now(),
      senderId: message.senderId === undefined || message.senderId === null ? '' : String(message.senderId),
      senderName: typeof message.senderName === 'string' ? message.senderName : '',
      replyToId: message.replyToMessageId === undefined || message.replyToMessageId === null
        ? null : String(message.replyToMessageId),
      mentions: Object.freeze(Array.isArray(message.mentions)
        ? message.mentions.map((entry) => Object.freeze({
          id: entry?.id === undefined || entry?.id === null ? '' : String(entry.id),
          username: typeof entry?.username === 'string' && entry.username !== '' ? entry.username : null,
          bot: entry?.bot === true,
        }))
        : []),
      text: typeof message.content === 'string' ? message.content : '',
      // 附件索引在原消息内稳定;只存索引需要的信息(不新增存储表)。
      attachmentRefs: Object.freeze(images.map((image, index) => Object.freeze({ index, image }))),
      isMention: message.isMention === true,
      named: named === true,
      kind: kindOf(message, kind),
    });
    state.snapshots.push(snapshot);
    if (state.snapshots.length > maxSnapshots) {
      state.snapshots.splice(0, state.snapshots.length - maxSnapshots);
      // 可靠实发账跟着快照淘汰剪一次,免得长期运行无界增长(被淘汰的 id 不可能再被选中)。
      const alive = new Set(state.snapshots.map((snap) => snap.id));
      const answered = answeredByScope.get(scope);
      if (answered) for (const one of [...answered]) if (!alive.has(one)) answered.delete(one);
    }
    return snapshot;
  }

  /**
   * 记一笔"这条入站消息已经被**可靠成功出站**答复过"(续接只认这个账)。
   *
   * 收多个 id:触发那条、锚点那条、**以及这一轮真正被答复的图消息**都要记 ——
   * 只记触发消息的话,「图 → 文字问 → 回答」之后那张图永远不算被答复过。
   * 空值/undefined 一律忽略(不猜)。
   */
  function markAnswered(scope, ...messageIds) {
    if (!scope) return;
    let set = answeredByScope.get(scope);
    for (const messageId of messageIds) {
      if (messageId === undefined || messageId === null) continue;
      const id = String(messageId);
      if (id === '') continue;
      if (!set) {
        set = new Set();
        answeredByScope.set(scope, set);
      }
      set.add(id);
    }
  }

  /** `/重置`:作废该会话全部索引、锚与代际(旧排队不能复活)。 */
  function clear(scope) {
    if (!scope) return;
    byScope.delete(scope);
    answeredByScope.delete(scope);
  }

  /** 该会话当前可见的快照(调试/测试用)。 */
  function snapshots(scope) {
    return [...(byScope.get(scope)?.snapshots ?? [])];
  }

  /**
   * ⚠️ 1.215.1(群聊锚点观测层)只**新增**三个只读诊断字段,既有字段与判定分支逐字不变:
   *   · `selectedAgeMs` —— 选中图里最老一条距 `now()` 的毫秒;无选中 → `null`;
   *   · `selectedSeqGap` —— `focus.seq − 最老选中快照.seq`;无选中/缺 seq → `null`;
   *   · `sameExchangeGroups` —— ③-c 走到时的候选组数;没走到 → `0`。
   * 观测层只读这三个数,不改任何行为。
   */
  function result({
    anchorId = null, speakerId = '', evidence, selectedMedia = [], disposition = 'answer', diag = null,
  }) {
    return Object.freeze({
      anchorId,
      speakerId,
      evidence,
      selectedMedia: Object.freeze(selectedMedia.map((item) => Object.freeze({ ...item }))),
      disposition,
      selectedAgeMs: diag?.selectedAgeMs ?? null,
      selectedSeqGap: diag?.selectedSeqGap ?? null,
      sameExchangeGroups: diag?.sameExchangeGroups ?? 0,
    });
  }

  function mediaOf(snapshot, sourceKind) {
    return snapshot.attachmentRefs.map((ref) => ({
      messageId: snapshot.id,
      attachmentIndex: ref.index,
      sourceKind,
      image: ref.image,
    }));
  }

  /**
   * 选这一轮该带什么。
   *
   * 判定顺序(**落测试用**):① 过滤会话/代际/截止序号 → ② 被叫还是自发 →
   * ③ 当前附件 → 明确引用 → 有限同人续接 → 无可证关联。
   *
   * @param {object} params
   * @param {string} params.scope
   * @param {object|null} params.trigger 触发消息(自发轮可空 —— 取最新真人消息当焦点)
   * @param {number|null} params.anchorSeq 截止序号(**入口锁死**,之后到达的消息不得改变它)
   * @param {'addressed'|'self'} [params.mode='addressed']
   * @param {Iterable<string>} [params.knownOutboundIds] **她自己发出去**的消息 id
   *   (出站图绑定 / 最近一条出站)。命中它 = 被引用的对象是存在的,不许报"没收到/不可用"。
   */
  function select({ scope, trigger = null, anchorSeq = null, mode = 'addressed', knownOutboundIds = null } = {}) {
    const state = byScope.get(scope);
    const answered = answeredByScope.get(scope) ?? new Set();
    const cutoff = Number.isFinite(anchorSeq) ? anchorSeq : null;
    const knownOutbound = knownOutboundIds instanceof Set
      ? knownOutboundIds
      : new Set(knownOutboundIds ?? []);
    // ① 会话/代际/截止序号:超期的一律看不见(缺记录与过期宁可降级)。
    const visible = (state?.snapshots ?? []).filter((snap) => cutoff === null || (snap.seq !== null && snap.seq <= cutoff));

    const triggerId = trigger?.messageId === undefined || trigger?.messageId === null
      ? null : String(trigger.messageId);
    let focus = triggerId === null ? null : visible.find((snap) => snap.id === triggerId) ?? null;
    if (!focus && trigger && triggerId !== null) {
      // 快照没记上(重复事件/超界)也按触发消息本身判当前附件。
      focus = {
        id: triggerId,
        seq: cutoff,
        senderId: trigger.senderId === undefined || trigger.senderId === null ? '' : String(trigger.senderId),
        senderName: typeof trigger.senderName === 'string' ? trigger.senderName : '',
        replyToId: trigger.replyToMessageId === undefined || trigger.replyToMessageId === null
          ? null : String(trigger.replyToMessageId),
        text: typeof trigger.content === 'string' ? trigger.content : '',
        attachmentRefs: Object.freeze((Array.isArray(trigger.images) ? trigger.images : [])
          .map((image, index) => Object.freeze({ index, image }))),
        isMention: trigger.isMention === true,
        named: false,
        kind: 'human',
      };
    }
    // ② 自发:取最新**可接话的真人**消息为焦点 —— 命令/搜索命令/在叫别人/戳表情
    //    仍留在快照里(引用查找照常查得到),但不许成为"她接的是哪一句"。
    if (mode === 'self' && !focus) {
      const eligible = visible.filter((snap) => FOCUSABLE_KINDS.has(snap.kind));
      focus = eligible.length > 0 ? eligible[eligible.length - 1] : null;
    }
    if (!focus) {
      return result({ evidence: 'skip', disposition: 'skip' });
    }
    const speakerId = focus.senderId;
    const base = { anchorId: focus.id, speakerId };

    // 1.215.1 观测层:③-c 走到时把候选组数记下来(没走到 = 0);诊断字段只读,不改判定。
    let sameExchangeGroups = 0;
    /**
     * 只读诊断:选中图里**最老**那条的年龄与序号差。
     * 快照查不到(例如触发那条没进快照)→ 一律 `null`,由观测层记成 `unknown`。
     */
    const diagFor = (media) => {
      if (!Array.isArray(media) || media.length === 0) {
        return { selectedAgeMs: null, selectedSeqGap: null, sameExchangeGroups };
      }
      const ids = [...new Set(media.map((item) => item?.messageId).filter((id) => id !== undefined && id !== null))];
      let oldest = null;
      for (const id of ids) {
        const snap = visible.find((one) => one.id === String(id)) ?? null;
        if (!snap || !Number.isFinite(snap.receivedAt)) continue;
        if (oldest === null || snap.receivedAt < oldest.receivedAt) oldest = snap;
      }
      const focusSeq = Number.isFinite(focus?.seq) ? focus.seq : null;
      return {
        selectedAgeMs: oldest ? now() - oldest.receivedAt : null,
        selectedSeqGap: oldest && focusSeq !== null && oldest.seq !== null ? focusSeq - oldest.seq : null,
        sameExchangeGroups,
      };
    };
    const done = (opts) => result({ ...opts, diag: diagFor(opts.selectedMedia ?? []) });

    // ③-a 当前附件:本条自带图就是这一轮的图,不再从别处补。
    if (focus.attachmentRefs.length > 0) {
      return done({ ...base, evidence: 'own_attachment', selectedMedia: mediaOf(focus, 'own') });
    }

    // ③-b 明确引用:只认**被引用那条入站消息**;真人那条也查得到(旧实现只查出站绑定)。
    if (focus.replyToId !== null) {
      const quoted = visible.find((snap) => snap.id === focus.replyToId) ?? null;
      if (!quoted) {
        // 被引用的是**她自己发出去的那条**(出站图绑定/最近一条出站):对象是存在的,
        // 按 exact_quote 对待 —— 绝不许同时说"没收到/不可用"。像素由调用方按出站绑定追加。
        if (knownOutbound.has(focus.replyToId)) {
          return done({ ...base, evidence: 'exact_quote' });
        }
        // 真·入站对象缺失/失效:保留事实「引用对象未收到/已不可用」,独立问题仍回答;不用别的图兜底。
        return done({ ...base, evidence: 'missing', disposition: 'unavailable' });
      }
      if (quoted.attachmentRefs.length > 0) {
        return done({ ...base, evidence: 'exact_quote', selectedMedia: mediaOf(quoted, 'quote') });
      }
      // 被引用的那条没有图:不是"不可用",按无可证关联处理(不许拿别的图凑数)。
      return done({ ...base, evidence: 'standalone' });
    }

    // ③-c 有限同人续接:无引用时**只有当前句确实依赖前文**才尝试。
    //    被叫路与**纯自发路同一套条件**(自发不因"没人 @ 她"就自动失去续接资格):
    //    同 senderId · 只认可靠实发 · 候选唯一 · 未被该人新的 @/点名打断 · 在时间窗内。
    // A split @ and its adjacent upload form one request. Never search past
    // an intervening message, or promote a bystander's / redirected image.
    if (mode === 'addressed' && focus.isMention && speakerId && focus.seq !== null
      && /^这(?:个|张图?)?是(?:什么|啥)[?？。!！]*$/u.test(focus.text.trim())) {
      const previous = visible.find(s => s.seq === focus.seq - 1);
      if (previous?.attachmentRefs.length && !retired.has(previous) && focus.receivedAt - previous.receivedAt <= sameExchangeWindowMs) {
        if (previous.senderId !== speakerId || previous.kind !== 'human' || previous.replyToId
          || previous.attachmentRefs.length !== 1) {
          return done({ ...base, evidence: 'ambiguous', disposition: 'clarify' });
        }
        const before = visible.find(s => s.seq === previous.seq - 1);
        if (before?.attachmentRefs.length && !retired.has(before) && !answered.has(before.id)
          && focus.receivedAt - before.receivedAt <= sameExchangeWindowMs) {
          return done({ ...base, evidence: 'ambiguous', disposition: 'clarify' });
        }
        sameExchangeGroups = 1;
        return done({ ...base, evidence: 'same_exchange', selectedMedia: mediaOf(previous, 'same') });
      }
    }
    if (hasContinuationRef(focus.text)) {
      const nowMs = now();
      const own = visible.filter((snap) => snap.senderId === speakerId
        && snap.id !== focus.id
        && snap.seq !== null && focus.seq !== null
        && snap.seq < focus.seq
        && focus.seq - snap.seq <= sameExchangeDistance
        && Number.isFinite(snap.receivedAt)
        && nowMs - snap.receivedAt <= sameExchangeWindowMs);
      const groups = own.filter((snap) => !retired.has(snap) && snap.attachmentRefs.length > 0);
      // 1.215.1 观测层:③-c 走到了,候选组数如实记下(只读,不改下面任何判定)。
      sameExchangeGroups = groups.length;
      if (groups.length > 0) {
        // 该人已开启独立新话题(中间又点了一次名,**且那句不是接着说这张图**)→ 停,不带旧图。
        const restarted = own.some((snap) => (snap.isMention === true || snap.named === true)
          && snap.seq > groups[0].seq
          && !hasContinuationRef(snap.text));
        if (restarted) return done({ ...base, evidence: 'standalone' });
        // 多组独立候选都合理 → 不许两张都带,让对方说清是哪一组。
        if (groups.length > 1) {
          return done({ ...base, evidence: 'ambiguous', disposition: 'clarify' });
        }
        // 可靠实发账:她没真答过那条,就不算"同串续接"。
        if (!answered.has(groups[0].id)) return done({ ...base, evidence: 'standalone' });
        return done({
          ...base,
          evidence: 'same_exchange',
          selectedMedia: mediaOf(groups[0], 'same'),
        });
      }
    }

    // ③-d 无可证关联:不带任何图。
    return done({ ...base, evidence: 'standalone' });
  }

  return { note, markAnswered, retire, clear, select, snapshots };
}
