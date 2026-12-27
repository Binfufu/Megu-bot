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
 * 本模块把判据换成**按证据选**:当前附件 → 明确引用 → 连续拆发/讨论 → 可靠实发续接。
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
  discussion: '讨论中其他群友发的图',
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

// 只认完整的指图认人短问。裸“谁”、询问物主或夹带另一个问题都没有足够的指向性。
const IMAGE_IDENTITY_RE = /^(?:这(?:个(?:人)?|人|位|张图?)?|(?:这张)?图[里中](?:的人)?)\s*(?:是\s*)?(?:谁|哪位|什么角色|啥角色)[啊呀呢吗]?[?？。!！]*$/u;

// A visibility question is weak on its own. Only use it with the structural
// evidence below. Explicit non-picture objects and topic changes override it.
const OTHER_TOPIC = /网络|网速|信号|连接|屏幕|共享|投屏|消息|信息|聊天记录|发言|弹幕|直播|摄像头|视频|网页|链接|换个?话题|先不聊|不用看|不说这个/u;
const IMAGE_OBJECT = /这张图|那张图|这幅|图[里中上]|图片|照片|画面|相片|截图|这图|那图/u;
// An explicit picture object plus an interrogative is a question about the
// picture even when none of the listed verbs appears ("这张照片里有人吗").
// The same object in a plain statement ("这张照片拍得不错") is not a question.
const IMAGE_INTERROGATIVE = /[?？]|(?:吗|么|呢|嘛)[。！!~～]*$|谁|什么|啥|哪|怎么|怎样|为什么|为啥|几|多少|是否|有没有|是不是|能不能|可不可以|能否/u;
const VISIBILITY_ACTION = /^(?:请问[，, ]*)?(?:你|您|妳)?(?:那边)?(?:现在|这里|这边|还|能不能|能否|可不可以|可以|能|有没(?:有)?|到底)*(?:看(?:得|不)?(?:到|见|清楚?|出来|明白|懂)|(?:辨认|分辨)(?:得|不)?出(?:来)?)/u;
// A location + a written object works both as the object of a question and
// as a separate fragment. Arbitrary tails (e.g. a message or a meeting) do not.
const TEXT_REGION = /^(?:[上下][面方]|[左右][边侧]|[左右][上下]角|中间|图[中里上])(?:[写印刻标]着?)?的?(?:[这那第]?[一二三四五六七八九十几两\d]*[行段排个列])?(?:[大小]?字[迹样体]?|文字|数字|标题|标注)$/u;
const READ_CONTENT = /^[写印刻标](?:了|着|的)?(?:是|有)?(?:什么|啥|哪几个字)[呀啊呢吗?？。!！]*$/u;
const SHORT_POINTER = /^(?:(?:刚才|刚刚|上面|前面)的?)?[这那][个张]呢[?？。!！]*$/u;
function visibilityQuestion(text) {
  const action = VISIBILITY_ACTION.exec(text);
  if (!action) return false;
  const object = text.slice(action[0].length).replace(/(?:没有|[了吗嘛么呢没呀啊不?？。!！\s])+$/u, '').trim();
  return !object || TEXT_REGION.test(object);
}
const VISUAL_FEATURE = /背景|画面|构图|前景|光线|亮度|曝光|色调|颜色|像素|清晰度|对比度|左[边侧]|右[边侧]|[左右][上下]角|图[中里上]/u;
const VISUAL_DETAIL = /亮|暗|黑|白|红|蓝|绿|灰|黄|光|过曝|模糊|糊了|清晰|偏色|虚化|阴影|反光|看不清|行字|写[着的了]|有(?:一|个|只)/u;
function visualComment(text) {
  return !OTHER_TOPIC.test(text) && VISUAL_FEATURE.test(text) && VISUAL_DETAIL.test(text);
}

// Fragments arrive newest first from the backwards walk. An omitted object
// ("写的是什么") needs the same person's picture request followed by a location.
function readingContext(comments, speakerId) {
  let picture = false;
  let detail = false;
  for (let i = comments.length - 1; i >= 0; i--) {
    const s = comments[i];
    if (s.senderId !== speakerId || s.replyToId) return false;
    const text = s.text.trim();
    if (IMAGE_OBJECT.test(text) && /看|读|辨认|识别/u.test(text)) picture = true;
    else if (picture && TEXT_REGION.test(text)) detail = true;
    else if (!visualComment(text)) return false;
  }
  return detail;
}

// Only the routed follow-up path (no @, keyword or quote) can complete an
// earlier summons. Walk back to the speaker's last message, never past it.
// Other people's plain posts can intervene, but cannot supply evidence.
function precedingSummons(bySeq, focus) {
  if (focus.isMention || focus.named || !focus.senderId.trim()) return null;
  for (let seq = focus.seq - 1; ; seq--) {
    const s = bySeq.get(seq);
    if (!s || s.kind !== 'human' || !s.senderId.trim() || s.replyToId || s.named) return null;
    if (s.senderId === focus.senderId) {
      return s.isMention && !s.text.trim() && !s.attachmentRefs.length ? s : null;
    }
    if (s.isMention) return null;
  }
}

export function imageQuestion(text) {
  return !OTHER_TOPIC.test(text) && (IMAGE_IDENTITY_RE.test(text)
    || /^这(?:个|张图?)?是(?:什么|啥)[?？。!！]*$/u.test(text)
    || visibilityQuestion(text)
    || (IMAGE_OBJECT.test(text) && (IMAGE_INTERROGATIVE.test(text)
      || /看|辨认|颜色|写|清楚|描述|分析/u.test(text)))
    || (visualComment(text) && /怎么|为什么|[吗么呢?？]/u.test(text)));
}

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
const UNCERTAIN_IMAGE =
  '（无法确定要看哪张图，这一轮没有附图。请对方指明是哪张或重发，不要猜图片内容。）';

export function imageFacts(anchor, fetched) {
  const facts = [];
  if (anchor.disposition === 'unavailable') facts.push(ANCHOR_UNAVAILABLE_FACT);
  if (anchor.disposition === 'clarify') facts.push(anchor.sameExchangeGroups > 1 ? ANCHOR_CLARIFY_FACT : UNCERTAIN_IMAGE);
  if (fetched.dropped.length) facts.push('（选中的图片有未取得的部分，当前不可用。不要声称看过、猜内容或拿别的图顶替，请对方重发。）');
  if (fetched.sources.includes('discussion')) {
    const display = anchor.selectedMedia[0].senderName.trim();
    const name = /^[\p{L}\p{N} _·-]+$/u.test(display) ? display : '';
    facts.push('（发图人：' + (name || '另一位群友') + '。本轮回答当前提问者，不能说图是提问者发的。）');
  }
  return facts;
}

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
  // A confirmed split turn links its last member to exactly one source. The
  // weak key expires with the existing snapshot; never retain another timeline.
  const deliveredSource = new WeakMap();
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

  // A delivered failure explanation does not establish that the image was
  // answered. The selector always picks attachments from one source message.
  function markDelivered(scope, anchor, fetched, members = []) {
    const ids = [anchor.anchorId, ...members.map(s => s.id)];
    if (anchor.selectedMedia.length && fetched.sources.length !== anchor.selectedMedia.length) {
      markAnswered(scope, ...ids.filter(id => id !== anchor.selectedMedia[0].messageId));
      return;
    }
    const photo = anchor.selectedMedia[0];
    if (photo && anchor.evidence === 'same_exchange') {
      // A confirmed split turn hands its photo to the next pointer turn of the
      // same speaker. A delivered follow-up round has no merged members: its
      // trigger snapshot is the last thing said, so it is what the next
      // "这个呢" stands behind.
      const lastId = members.length ? members.at(-1).id : anchor.anchorId;
      const last = byScope.get(scope)?.snapshots.find(s => s.id === lastId);
      if (last) deliveredSource.set(last, photo.messageId);
    }
    // Answering the commenter must not open a continuation for the uploader.
    markAnswered(scope, ...ids, photo?.sourceKind === 'discussion' ? null : photo?.messageId);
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

  function has(scope, messageId) {
    return messageId != null && byScope.get(scope)?.snapshots.some(s => s.id === String(messageId));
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
      ...(sourceKind === 'discussion' ? { senderName: snapshot.senderName } : {}),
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
  function select({ scope, trigger = null, anchorSeq = null, mode = 'addressed', knownOutboundIds = null, members = [] } = {}) {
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

    // Only routed supplements can contribute text after the cutoff. Never add
    // them to visible, which is the sole lookup space for images and quotes.
    const atTime = now();
    const fresh = s => !!s && s.receivedAt <= atTime && atTime - s.receivedAt <= sameExchangeWindowMs;
    const addressed = mode === 'addressed' && focus.kind === 'human';
    const lines = [focus.text.trim()];
    if (addressed && members[0] === focus && focus.seq === cutoff && speakerId.trim()) {
      let last = focus.seq;
      for (const s of members.slice(1)) {
        if (s.scope !== scope || s.senderId !== speakerId || s.seq <= last || s.kind !== 'human'
          || s.replyToId || s.attachmentRefs.length || !state.snapshots.includes(s)) break;
        lines.push(s.text.trim());
        last = s.seq;
      }
    }
    const question = lines.at(-1);
    const changed = lines.some(line => OTHER_TOPIC.test(line));
    const asksImage = !changed && imageQuestion(question);
    const clarify = () => done({ ...base, evidence: 'ambiguous', disposition: 'clarify' });
    const standalone = () => done({ ...base, evidence: 'standalone' });

    // A reply edge must go backwards in this snapshot. No scanning for a
    // replacement if a link is missing. Self-initiated turns keep direct quotes only.
    const byId = new Map(visible.map(s => [s.id, s]));
    function traceQuote(start) {
      let s = start;
      while (s.replyToId !== null) {
        const parent = byId.get(s.replyToId);
        if (!parent || (s.seq !== null && (parent.seq === null || parent.seq >= s.seq))
          || (s !== start && !fresh(parent))) return null;
        if (parent.attachmentRefs.length || !addressed || !asksImage || !parent.replyToId) return parent;
        if (!fresh(parent) || !parent.senderId.trim() || parent.kind !== 'human'
          || parent.seq === null || OTHER_TOPIC.test(parent.text)) return null;
        s = parent;
      }
      return s;
    }

    // ③-b Explicit user and outbound references take priority over inference.
    if (focus.replyToId !== null) {
      if (!byId.has(focus.replyToId) && knownOutbound.has(focus.replyToId)) {
        return done({ ...base, evidence: 'exact_quote' });
      }
      const quoted = traceQuote(focus);
      if (!quoted) return done({ ...base, evidence: 'missing', disposition: 'unavailable' });
      if (quoted.attachmentRefs.length) {
        return done({ ...base, evidence: 'exact_quote', selectedMedia: mediaOf(quoted, 'quote') });
      }
      return addressed && asksImage ? clarify() : standalone();
    }

    // ③-c Walk the contiguous discussion before the summons. A later routed
    // question can still complete a bare summons that already started generation.
    if (mode === 'addressed' && (!addressed || changed)) return standalone();
    const pointer = SHORT_POINTER.test(question);
    const reading = READ_CONTENT.test(question);
    if (addressed && (asksImage || pointer || reading) && focus.seq !== null) {
      const nearby = visible.filter(s => s.seq !== null && s.seq < focus.seq
        && focus.seq - s.seq <= sameExchangeDistance && fresh(s));
      const bySeq = new Map(nearby.map(s => [s.seq, s]));
      const prior = bySeq.get(focus.seq - 1);
      const confirmed = byId.get(deliveredSource.get(prior));
      if (!reading && confirmed && bySeq.has(confirmed.seq) && !retired.has(confirmed)
        && prior.senderId === speakerId && speakerId.trim()) {
        const source = confirmed.senderId === speakerId ? 'same' : 'discussion';
        sameExchangeGroups = 1;
        return done({ ...base, evidence: 'same_exchange', selectedMedia: mediaOf(confirmed, source) });
      }
      const summons = precedingSummons(bySeq, focus);
      let seq = (summons ?? focus).seq - 1;
      if (pointer) {
        // A bare pointer can expose a conflict but never authorize a new
        // source. Stop counting at a topic break, gap or closed exchange.
        let groups = 0;
        for (let i = seq; ; i--) {
          const s = bySeq.get(i);
          if (!s || s.kind !== 'human' || s.replyToId || retired.has(s)) break;
          if (s.attachmentRefs.length) groups++;
          else if (s.isMention || s.named || !visualComment(s.text)) break;
        }
        if (groups > 1) {
          sameExchangeGroups = groups;
          return clarify();
        }
      }
      if ((asksImage || reading) && (focus.isMention || (focus.named && lines.length > 1) || summons)) {
        if (visibilityQuestion(question) && !nearby.some(s => s.seq <= seq && s.attachmentRefs.length)) return standalone();
        if (!speakerId.trim()) return clarify();
        const comments = [];
        let photo = bySeq.get(seq);
        while (photo && !photo.attachmentRefs.length) {
          if (photo.kind !== 'human' || !photo.senderId.trim() || photo.isMention || photo.named
            || OTHER_TOPIC.test(photo.text)) return reading ? standalone() : clarify();
          comments.push(photo);
          photo = bySeq.get(--seq);
        }

        if (reading && !readingContext(comments, speakerId)) return standalone();

        // A verified reply chain may identify an older image unambiguously.
        const linked = comments.filter(s => s.replyToId);
        if (linked.length) {
          const target = traceQuote(linked[0]);
          if (!target?.attachmentRefs.length || !bySeq.has(target.seq)
            || !linked.some(s => s.senderId === speakerId)
            || linked.some(s => traceQuote(s) !== target)
            || comments.some(s => !s.replyToId && (s.senderId !== speakerId || !visualComment(s.text)))) return clarify();
          photo = target;
        } else {
          if (reading) {
            if (photo?.senderId !== speakerId) return clarify();
          } else if (comments.length) {
            // Without a reply edge the asker must personally participate.
            // A cross-person vague remark still cannot authorize a picture.
            // When the picture is the asker's own, their own vague remark is
            // not a topic change and may point back at it; other people still
            // need a concrete visual detail.
            const ownPhoto = photo?.senderId === speakerId;
            if (!comments.some(s => s.senderId === speakerId)
              || !comments.every(s => (ownPhoto && s.senderId === speakerId) || visualComment(s.text))) return clarify();
          }
          if (photo) {
            // Include competing outstanding uploads, even with a comment in
            // between. A previously answered upload does not compete with a new one.
            const rivals = nearby.filter(s => s.seq < photo.seq && s.attachmentRefs.length
              && !retired.has(s) && !answered.has(s.id));
            sameExchangeGroups = 1 + rivals.length;
            if (rivals.length) return clarify();
          }
        }
        if (!photo || retired.has(photo) || !photo.senderId.trim() || photo.kind !== 'human'
          || photo.replyToId || photo.attachmentRefs.length !== 1) return clarify();
        const cross = photo.senderId !== speakerId;
        if (cross && !comments.length) return clarify();
        sameExchangeGroups = 1;
        return done({ ...base, evidence: 'same_exchange', selectedMedia: mediaOf(photo, cross ? 'discussion' : 'same') });
      }
    }

    // Existing reliable-delivery continuation, including self-initiated replies.
    if (speakerId.trim() && hasContinuationRef(question)) {
      const nowMs = now();
      const own = visible.filter((snap) => snap.senderId === speakerId
        && snap.id !== focus.id
        && snap.seq !== null && focus.seq !== null
        && snap.seq < focus.seq
        && focus.seq - snap.seq <= sameExchangeDistance
        && Number.isFinite(snap.receivedAt)
        && snap.receivedAt <= nowMs && nowMs - snap.receivedAt <= sameExchangeWindowMs);
      const groups = own.filter((snap) => !retired.has(snap) && snap.attachmentRefs.length > 0);
      // 1.215.1 观测层:③-c 走到了,候选组数如实记下(只读,不改下面任何判定)。
      sameExchangeGroups = groups.length;
      if (groups.length > 0) {
        // 该人已开启独立新话题(中间又点了一次名,**且那句不是接着说这张图**)→ 停,不带旧图。
        const restarted = own.some((snap) => (snap.isMention === true || snap.named === true)
          && snap.seq > groups[0].seq
          && !hasContinuationRef(snap.text)
          && !(snap.isMention && !snap.replyToId && answered.has(snap.id)
            && snap.seq === groups[0].seq + 1 && IMAGE_IDENTITY_RE.test(snap.text.trim())));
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

  return { note, markAnswered, markDelivered, retire, clear, select, snapshots, has };
}
