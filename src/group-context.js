/**
 * Per-group message buffer and self-reply policy.
 *
 * The point of this module is to decouple "reading the group" from "calling the
 * model". Buffering a message costs nothing; only a reply does. So every group
 * message is recorded locally, and a model call happens only when someone @s the
 * bot, or when the self-reply policy below decides the group is worth one.
 *
 * Kept free of timers and I/O so the policy is directly testable.
 */

/** How a group buffer entry is rendered into the prompt. */
export function renderEntry(entry) {
  const name = entry.sender || '某人';
  const body = entry.content || (entry.hasImage ? '[图片]' : '[附件]');
  return `  ${name}：${body}`;
}

// qq.cleanInboundText 归一化后会保留的带标签/不带标签占位符（含连续组合与附件兜底）。
// 它们只是客户端形态说明，不能提供任何安全依据；真实正文及标签外的文字仍保留。
const SAFETY_PLACEHOLDER = /\[(?:图片|附件|大表情|表情|戳一戳)(?:[：:][^\]\r\n]*)?\]/gu;

/** 去掉 QQ 规范化后的占位符，只留下可作安全/口径依据的真实文字。 */
export function stripSafetyPlaceholders(content) {
  return typeof content === 'string' ? content.replace(SAFETY_PLACEHOLDER, '').trim() : '';
}

/**
 * Second-person markers that mean a message is talking *to* someone.
 *
 * Lexical hint only. A group-wide window cannot identify the addressee.
 */
export const DEFAULT_ADDRESS_MARKERS = ['你', '妳', '您', '汝'];

/** Whether a message appears to be addressed to the bot. */
export function looksAddressedToBot(text, markers = DEFAULT_ADDRESS_MARKERS) {
  if (typeof text !== 'string' || text === '') return false;
  return markers.some((marker) => typeof marker === 'string' && marker !== '' && text.includes(marker));
}

// Use ICU word boundaries, not a list of verbs to strip from the first alternative.
const words = new Intl.Segmenter('zh', { granularity: 'word' });
const tokens = text => [...words.segment(text)].filter(w => w.isWordLike).map(w => w.segment);
const bare = text => text.replace(/[。！!~～\s]+$/u, '').replace(/(?:就好|吧|呀|啊)$/u, '');
const announcement = /^(?:群公告|转发|通知)|(?:通知|停[课业电水]|涨价|封闭|检修|取消|暴雨|自言自语)/u;
// Public chatter/announcements are not a report about the operation the bot asked
// for, even when they share the "…了，但是…" shape ("今天降温了，但是…").
const chatter = /^(?:今天|明天|今晚|昨天|昨晚|外面|学校|公司|群里|大家|听说)|(?:通知|停[课业电水]|涨价|封闭|检修|取消|暴雨|放假|开学|到站|到货|降温|升温|下雨|下雪|天气|气温)/u;
// An invitation is the only place a bare refusal ("去不了"/"没空") is an answer;
// ordinary polar questions must not borrow that authority. Invitation words must
// carry intent: a bare "约" fires on "约等于" and a bare "活动" fires on an
// opinion about an event's logo ("活动的标志好看吗"), which are not invitations.
const INVITE = /(?:要不要|想不想|去不去|来不来|一起|出来|郊游|聚会|聚餐|参加|报名|打球|看电影|吃饭|爬山|出门|约(?:你|我|个|一下|好|一起|在|去|出来|着|定|见面|会|饭|球|跑|玩|吗|吧))/u;
// An offer is a live proposal to do something together. The broader `invite` cue
// also fires on topic words ("你吃饭了吗") and on "打印机出来的纸"; object
// combinations ("混在一起"/"放在一起"), third-party companions ("你和他一起去吗"),
// past companions ("你昨天和谁一起吃饭") and completed/narrative facts ("你们昨天
// 一起去了吗"/"你们一起去的那个地方好玩吗") are not offers. A bare "一起" is not
// enough: the joint marker must be a proposal to the addressee, and third-person
// pronouns are judged as word tokens (so "弹吉他" is not "他").
const OFFER_ASK = /(?:要不要|想不想|去不去|来不来)/u;
const OFFER_PAST = /(?:昨天|昨晚|前天|前晚|前几天|前两天|去年|上个月|上周|上星期|上礼拜|上次|上回|刚才|刚刚|之前|以前|那天|那时|当时|已经|早已|曾经)/u;
const OFFER_WH = /(?:谁|(?<![点些])什么|哪|怎么(?!样)|几(?:时|点|岁|年|个|天|次|号|月)|多少)/u;
const OFFER_DONE = /(?:了|过(?:[^去来年节]|$)|的(?:吗|呢|吧|啊|呀)?$|的(?:事|事情|活动|情况|经过|过程|时候|消息|新闻|照片|视频|内容|话题|问题|那|这|哪))/u;
// Copula/habitual "一起" states a fact ("小明和小红是一起上学吗", "你们平时一起
// 吃饭吗"), not a proposal for now.
const OFFER_FACT = /(?:是|平时|经常|常常|每天|天天|总是|一直|向来|从来)[^，,]{0,3}一起/u;
const OFFER_PLAN = /(?:出来(?:一下|玩|吃|喝|走|逛|看|散|聊|坐|转|聚|活动|运动|打|约|晒|吹|透|拍|吧|吗|不|呀|啊|嘛|呢|$)|约(?:你|我|个|一下|好|一起|在|去|出来|着|定|见面|会|饭|球|跑|玩|吗|吧))/u;
const THIRD_PERSON = new Set(['他', '她', '它', '他们', '她们', '它们']);
// A single-character token before 一起 is a verb/complement in "放一起"/"混一起"
// rather than a joint adverbial; only function/modal words may lead it.
const JOINT_LEAD = /[要想要能会可都也就再还先来去快不多好不别请咱我你吗吧呢啊呀哦嗯啦让叫给和跟与同]/u;
// A shared-activity proposal needs a person who shares the action: an inclusive
// participant (我/我们/咱们/咱/大家, or a pair like 你和我), optionally combined
// with time ("明晚七点") and proposal words ("要不要/有空/能"). The whole prefix
// before 一起 parses into those components, so a possessive ("我的文件…",
// "我买的两张票…") or a nominal object subject ("这两个文件…") leaves text no
// component can consume and is rejected by structure, not by banning "的" or
// listing nouns.
const JOINT_ACTOR = /^(?:我们|咱们|大家|我|咱|你|您)(?:(?:和|跟|与|同)(?:我们|咱们|大家|我|咱|你|您))?/u;
const JOINT_FRAME = /^(?:有没有兴趣|下课|下班|放学|有空|有时间|愿意|要不要|想不想|去不去|来不来|可不可以|能不能|你|您|要|可以|能|都|也|再|还|就|先|快)/u;
// An agency offer ("要不要我帮你办理") accepts "要/可以" but not join words
// ("带上我/算我一个"), which answer a shared-activity offer.
const OFFER_AGENCY = /我(?:来)?帮(?:你|您)/u;
function jointPrefix(prefix) {
  let rest = prefix.replace(/[^\p{L}\p{N}:：]+/gu, '');
  let time = false;
  while (rest) {
    const actor = JOINT_ACTOR.exec(rest);
    if (actor) { rest = rest.slice(actor[0].length); time = false; continue; }
    const atom = timeAtom(rest);
    if (atom) { rest = atom.rest; time = true; continue; }
    const frame = JOINT_FRAME.exec(rest);
    if (frame) { rest = rest.slice(frame[0].length); time = false; continue; }
    return null;
  }
  return { time };
}
function isOffer(stem) {
  if (OFFER_PAST.test(stem) || OFFER_WH.test(stem) || OFFER_DONE.test(stem) || OFFER_FACT.test(stem)) return false;
  const segs = [...words.segment(stem)].filter(w => w.isWordLike);
  const ts = segs.map(w => w.segment);
  if (ts.some(t => THIRD_PERSON.has(t)) || ts.includes('在一起')) return false;
  if (/你(?:和|跟|与|同)(?!我|我们|咱|咱们|大家)[^，,]{1,4}一起去?/u.test(stem)) return false;
  const jointAt = ts.findIndex(t => t === '一起' || t === '一起去');
  if (jointAt >= 0) {
    if (jointAt > 0) {
      // Slice the raw text so HH:MM keeps its colon; tokens alone drop it.
      const parsed = jointPrefix(stem.slice(0, segs[jointAt].index));
      if (!parsed) return false;
      if (ts[jointAt] === '一起') {
        const prev = ts[jointAt - 1];
        // A time atom may end in a single character (七点/两点半); it is not the
        // object-combination verb/complement excluded by JOINT_LEAD (放一起/混一起).
        if (prev.length === 1 && !JOINT_LEAD.test(prev) && !parsed.time) return false;
      }
    }
    return true;
  }
  if (OFFER_ASK.test(stem) && !/(?:要不要|想不想|去不去|来不来)\s*(?:把|将)/u.test(stem)) return true;
  return OFFER_PLAN.test(stem);
}
// 22C: a delivered restriction question ("你有忌口吗", "有什么忌口", "你不能吃辣吗",
// "你对什么过敏") asks the addressee about a dietary/allergy constraint, and a
// restriction short answer states the respondent's own constraint ("不吃香菜",
// "不能吃辣", "对海鲜过敏", "没有忌口"). Question frames are anchored to the
// addressee or omit the subject; the allergy frame keeps a third-person subject
// before 对 out of the allergen slot, and a colon lead is kept so reported,
// quoted or announced questions are not promoted. Answers are self-anchored
// intake/allergy clauses with a concrete non-deictic object; contact verbs
// (碰/沾) are excluded because generic negation + an arbitrary object cannot
// separate a personal restriction from warnings or unrelated contact. No dish,
// proper-name or example lists.
const RESTRICT_ANNOUNCE = /^(?:群公告|转发|通知|公告)[：:，,\s]/u;
const RESTRICT_LEAD = /(?:说|听说|据说|告诉|转告|转述|引用|群公告|公告|通知|转发)$/u;
const RESTRICT_DIRECT_ASK = /^(?:请问|我(?:也|还|再|想|要|顺便)?问(?:问)?|顺便问|再问|借问)$/u;
function isRestrictionLead(lead) {
  if (!lead) return false;
  if (RESTRICT_DIRECT_ASK.test(lead)) return false;
  return RESTRICT_LEAD.test(lead) || /问$/u.test(lead);
}
const RESTRICT_HAVE = /^(?:你|您)?(?:平时|一般|平常)?(?:有没有|没有|有)(?:什么|啥|哪些|点)?(?:忌口|忌嘴|忌食|不吃的|不能吃的|不能喝的|忌口的|过敏的?)(?:东西|食物)?(?:吗|么|呢|没有|没)?$/u;
const RESTRICT_INTAKE = /^(?:你|您)?(?:平时|一般|平常)?(?:不能吃|不太能吃|吃不了|吃不得|不能喝|不太能喝|喝不了|不吃|不喝|能吃|可以吃|能喝|可以喝)(?:什么|啥|哪些|[^，,吗呢么了过\s]{1,8})(?:吗|么|呢)?$/u;
const RESTRICT_ANOT = /^(?:你|您)?(?:平时|一般|平常)?(?:吃|喝)不(?:吃|喝)(?:什么|啥|哪些|[^，,吗呢么了过\s]{1,8})$/u;
const RESTRICT_VERB = /^(?:你|您)?(?:平时|一般|平常)?(?:忌口|忌嘴|忌食)(?:什么|啥|哪些|[^，,吗呢么了过\s]{1,8})?(?:吗|么|呢)?$/u;
const RESTRICT_ALLERGY_OBJ = /^(?:什么|啥|哪些|[^，,吗呢么了过\s]{1,8})$/u;
const RESTRICT_OTHER_SUBJECT = /^(?:他|她|它|我|咱|大家|各位|人们|别人|人家|你们|您们|你俩|您俩|朋友|室友|同学|同事|老师|家人|父母|妈妈|爸爸|哥|姐|弟|妹|男|女|对象|老婆|老公|孩子|宝宝)/u;
const RESTRICT_NAME_SUBJECT = /^(?:小|老|阿)[\p{Script=Han}]|[\p{Script=Han}]+(?:长|老师|同学|先生|女士|医生|阿姨|叔叔)/u;
function isRestrictionAllergy(clause, evidence) {
  const m = /^(.*)过敏(?:吗|么|呢)?$/u.exec(clause);
  if (!m) return false;
  const rest = m[1].replace(/^(?:(?:你|您)(?!们|俩))?(?:平时|一般|平常)?/u, '');
  if (rest.includes('对')) {
    // Anything before 对 is the subject: only the addressee (already stripped) or
    // an omitted subject is allowed. A third-person subject never becomes the object.
    if (rest.indexOf('对') > 0) return false;
    return RESTRICT_ALLERGY_OBJ.test(rest.slice(1)) && evidence;
  }
  if (rest && (RESTRICT_OTHER_SUBJECT.test(rest) || RESTRICT_NAME_SUBJECT.test(rest) || tokens(rest).some(t => THIRD_PERSON.has(t)))) return false;
  if (rest && !RESTRICT_ALLERGY_OBJ.test(rest)) return false;
  return evidence;
}
function isRestrictionQuestion(stem, queried = false, prefix = '') {
  const text = String(stem ?? '');
  const before = String(prefix ?? '').trim();
  if (!text || /[“”"‘’「」『』]|@/u.test(text + before)) return false;
  const parts = text.split(/[，,]/u);
  const clause0 = parts.at(-1).trim();
  const commaLead = parts.slice(0, -1).join('，').trim();
  if (isRestrictionLead(before) || isRestrictionLead(commaLead)) return false;
  const clause = clause0.replace(/^(?:那|那么|所以|对了|另外|顺便|还有|请问|嗯|哦|好)[，,]?/u, '');
  if (!clause) return false;
  const tail = /(?:吗|么|呢)$/u.test(clause);
  const wh = /(?:什么|啥|哪些)/u.test(clause);
  const anotHave = /^(?:你|您)?(?:平时|一般|平常)?有没有/u.test(clause);
  if (RESTRICT_HAVE.test(clause)) return queried || tail || wh || anotHave || /(?:没有|没)$/u.test(clause);
  if (RESTRICT_VERB.test(clause)) return queried || tail || wh;
  if (RESTRICT_ANOT.test(clause)) return true;
  if (isRestrictionAllergy(clause, queried || tail || wh)) return true;
  if (RESTRICT_INTAKE.test(clause)) return queried || tail || wh;
  return false;
}
const RESTRICT_OBJ = '([^，,。！？!?；;：:、\\s“”"‘’「」『』了过吗呢么]{1,8})';
const RESTRICT_NEG = new RegExp(`^(?:不太能吃|不能吃|吃不了|吃不得|不能喝|不太能喝|喝不了|从不吃|从来不吃|都不吃|不太吃|不吃|不喝)${RESTRICT_OBJ}(?:[了的])?$`, 'u');
const RESTRICT_AVOID = new RegExp(`^(?:忌口?)[：:]?${RESTRICT_OBJ}$`, 'u');
const RESTRICT_ALLERGY_ANS = new RegExp(`^对${RESTRICT_OBJ}过敏(?:的)?$`, 'u');
const RESTRICT_NONE = [
  /^(?:没|没有|没什么|没啥|没任何|没有啥|无|不)(?:什么|啥)?忌口(?:的)?(?:东西|食物)?$/u,
  /^(?:没|没有|没什么|没啥|无)(?:什么|啥)?(?:不吃|不能吃|过敏)的(?:东西|食物)?$/u,
  /^(?:什么|啥)(?:都|也)?(?:能|可以)?吃(?:的)?$/u,
  /^(?:都|全都)(?:能|可以)?吃(?:的)?$/u,
  /^不挑食$/u,
];
const RESTRICT_DEGREE_ONLY = /^[太很更最多点少]+$/u;
const RESTRICT_DEICTIC = /^(?:[你您我他她它])?(?:这|那|哪)/u;
function restrictionAnswer(body) {
  const text = String(body ?? '').trim();
  if (!text || text.length > 24) return false;
  if (/[“”"‘’「」『』@]|[,，。！？!?；;]/u.test(text)) return false;
  const rest = text.replace(/^(?:我|本人|自己)/u, '');
  let core = rest;
  let prev;
  do {
    prev = core;
    core = core.replace(/^(?:平时|一般|平常|其实|真的|确实|基本|完全|一向|向来|从来|都|也|还|就|一点|压根|根本)+/u, '');
  } while (core !== prev && core);
  if (!core || core === '忌口' || core === '忌') return false;
  const neg = RESTRICT_NEG.exec(core);
  if (neg && !RESTRICT_DEGREE_ONLY.test(neg[1]) && !RESTRICT_DEICTIC.test(neg[1])) return true;
  if (RESTRICT_AVOID.test(core)) return true;
  if (RESTRICT_ALLERGY_ANS.test(core)) return true;
  return RESTRICT_NONE.some((re) => re.test(core) || re.test(rest));
}
// Verbs that can start an instruction. Kept broader than the old closed list so
// "把电源拔掉再插回去" reports are understood; strong compounds are used where a
// single character would collide with public chatter ("开学" is not "开").
const ACTION_VERB = /(?:看|试|查|调|敲|接|换|清|连|按|点|弄|改|修|开|关|拔|插|拆|拧|拍|擦|洗|倒|放|拿|取|搜|存|传|发|收|测|确认|重启|重置|刷新|安装|更新|切换|打开|关闭|开启|检查|保存|登录|连接|断开|提交|下载|上传|报名|清理|调整)/u;
const ACTION_START = new RegExp('^' + ACTION_VERB.source);
function isInstruction(stem) {
  // "你先…"/"请再…" are still one instruction; strip the lead-in words first.
  const rest = String(stem ?? '').replace(/^(?:(?:先|请|试着|再|帮我|你)[\s，,]*)+/u, '');
  if (!rest) return false;
  // "把/将 + object + verb" puts the verb after the object.
  if (/^(?:把|将)/u.test(rest)) return ACTION_VERB.test(rest);
  return ACTION_START.test(rest);
}

// Only the active speaker can use these weaker cues. Never carry them into
// another speaker's turn, where a short acknowledgement is ambiguous.
function replyCues(stem, question, restriction = question && isRestrictionQuestion(stem)) {
  const polar = question && /(?:吗|没|不|对吧|能否|是否|有没有|能不能|行不行|好不好|可不可以|可行不可行)$/u.test(stem);
  const offer = question && isOffer(stem);
  return {
    polar,
    availability: polar && /有(?:没有)?(?:空|时间|课|机会|安排)/u.test(stem),
    imperative: /^(?:先|请|试着)?按/u.test(stem),
    actions: stem.match(/(?:重启|重置|刷新|安装|更新|切换|打开|关闭|检查|保存|登录|连接|提交|报名|下载|上传)/gu) ?? [],
    completion: polar ? stem.match(/([\p{Script=Han}])了(?:吗|没)$/u)?.[1] : null,
    placeEcho: question && tokens(stem).find(w => w.length > 1 && /[门馆场园站区]$/u.test(w)),
    predicate: polar ? stem.split(/[，,]/u).at(-1).match(/方便|需要|愿意|喜欢|可以|确定|同意|合适/u)?.[0] : null,
    travel: question && /路况|交通|开车|乘车|坐车|赶车|赶上车|坐高铁|坐地铁|坐公交|坐火车|换乘/u.test(stem),
    reason: question && /为什么|为啥|怎么没|怎么不/u.test(stem),
    // A "why…" question takes a short cause, but a preference/choice question
    // does not: an unrelated event is not a reason for liking or choosing.
    preference: question && /喜欢|偏爱|选(?:择|了|哪)|挑(?:选|了|哪)/u.test(stem),
    // Absence/delay questions can be caused by weather, traffic or a schedule
    // change; those must not be filtered just because they carry a time prefix.
    absence: question && /没(?:来|去|上|到|赶|参加|能)|请假|迟到|晚点|缺席|旷|缺课/u.test(stem),
    opinion: question && /怎么样|怎样|咋样|如何评价/u.test(stem),
    plan: question && /打算|计划/u.test(stem),
    outcome: question && /怎么.+[了的]$/u.test(stem),
    activity: question && /活动|参加|报名|选课|课程|比赛|社团|训练|自习|日程|行程/u.test(stem),
    // An instruction names an operation the bot asked for. Only then is a bare
    // "…了，但是…" a report about that operation rather than a new topic.
    instruct: !question && isInstruction(stem),
    // Refusal is only an answer inside an invitation context.
    invite: question && INVITE.test(stem),
    // An explicit acceptance needs a real offer, not a topic question.
    offer,
    joint: offer && !OFFER_AGENCY.test(stem),
    // 22C: only a delivered restriction question accepts a restriction short answer.
    restriction,
    // A destination question ("去哪…") makes a venue state a direct answer.
    where: question && /去哪|去哪个|到哪(?:儿|里)?/u.test(stem),
  };
}

// An availability question is answered by saying whether one is free, optionally
// scoped by a time ("周三之后都有空"). The whole scope before the mark must read as
// one time range (optionally preceded by the speaker), not merely contain a stray
// time character: "这手机不行" / "天花板没问题" / "今天网络不行" are about other
// objects, and a bare time fragment ("下周") only repeats the question's own time.
const AVAILABILITY_MARK = /(?:有空儿?|没空儿?|有时间|没时间|得空|都可以|都行|可以|不行|没问题|没事)$/u;
const SELF_ONLY = /^(?:我(?:们|这边)?|咱们?)?$/u;
// Existing time recognisers were evaluated before extending this: `morning.js`
// parseMorningTime only accepts config-style HH:MM (no Chinese numerals, periods or
// suffixes), and the open==='time' answer regex in `answers()` is a loose character
// class that admits invalid times ("25点") and arbitrary strings. Only its validated
// 24-hour HH:MM shape is reused; the availability scope uses this whole-segment
// parser with real range checks.
const TIME_POINT = /^(?:今天|明天|后天|昨天|前天|今晚|明晚|昨晚|今早|明早|每晚|每天|天天|随时|哪天|(?:这|那)[几两]天|每(?:周|星期|礼拜)[一二三四五六日天末]?|(?:这|下|上|本)(?:周|星期|礼拜)[一二三四五六日天末]?|(?:周|星期|礼拜)[一二三四五六日天末])/u;
const TIME_PART = /^(?:上午|下午|中午|晚上|早上|凌晨|夜里|夜间|晚间|白天|傍晚)/u;
const CLOCK_COLON = /^(\d{1,2})[:：](\d{2})(?!\d)/u;
const CLOCK_POINT = /^(\d{1,2}|[零〇一二三四五六七八九十两]{1,4})点(?:(半|一刻|三刻)(?:钟)?|(\d{1,2}|[零〇一二三四五六七八九十两]{1,4})分?|(整|钟))?/u;
const CN_DIGIT = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
function countValue(text) {
  if (/^\d+$/u.test(text)) return Number(text);
  if (!/^[零〇一二三四五六七八九十两]+$/u.test(text)) return NaN;
  if (text.includes('十')) {
    const parts = text.split('十');
    if (parts.length !== 2) return NaN;
    const [tens, ones] = parts;
    const t = tens === '' ? 1 : CN_DIGIT[tens];
    const o = ones === '' ? 0 : CN_DIGIT[ones];
    return t === undefined || o === undefined ? NaN : t * 10 + o;
  }
  if (text.length === 1) return CN_DIGIT[text] ?? NaN;
  if (text.length === 2 && (text[0] === '零' || text[0] === '〇')) return CN_DIGIT[text[1]] ?? NaN;
  return NaN;
}
function clockPartOk(hour, period) {
  if (!period) return true;
  if (period === '上午' || period === '早上') return hour <= 12;
  if (period === '凌晨') return hour <= 6 || hour === 12;
  if (period === '中午') return (hour >= 11 && hour <= 13) || hour === 1 || hour === 2;
  if (period === '下午') return hour >= 1 && hour <= 18;
  if (period === '傍晚') return (hour >= 5 && hour <= 7) || (hour >= 17 && hour <= 19);
  if (period === '白天') return hour >= 6 && hour <= 18;
  return hour <= 12 || (hour >= 17 && hour <= 23);
}
function clockAt(text, period) {
  const colon = CLOCK_COLON.exec(text);
  if (colon) {
    const hour = Number(colon[1]);
    const minute = Number(colon[2]);
    if (hour > 23 || minute > 59 || !clockPartOk(hour, period)) return { invalid: true };
    return { length: colon[0].length, hour, minute };
  }
  const m = CLOCK_POINT.exec(text);
  if (!m) return null;
  const hour = countValue(m[1]);
  let minute = 0;
  if (m[2]) minute = m[2] === '半' ? 30 : m[2] === '一刻' ? 15 : 45;
  else if (m[3] !== undefined) minute = countValue(m[3]);
  if (!Number.isFinite(hour) || hour < 0 || hour > 23 || !Number.isFinite(minute) || minute < 0 || minute > 59 || !clockPartOk(hour, period)) {
    return { invalid: true };
  }
  return { length: m[0].length, hour, minute };
}
// A correction needs a complete, valid clock, not a date or a sentence
// containing a clock. Keep only the value during the original question window.
function clockValue(text) {
  const period = TIME_PART.exec(text)?.[0] ?? '';
  const clock = clockAt(text.slice(period.length), period);
  if (!clock || clock.invalid || period.length + clock.length !== text.length) return null;
  return period + ':' + (clock.hour * 60 + clock.minute);
}

function timeAtom(text) {
  let rest = text, length = 0, seen = false;
  const date = TIME_POINT.exec(rest);
  if (date) { rest = rest.slice(date[0].length); length += date[0].length; seen = true; }
  const part = TIME_PART.exec(rest);
  let period = '';
  if (part) { period = part[0]; rest = rest.slice(part[0].length); length += part[0].length; seen = true; }
  if (rest) {
    const clock = clockAt(rest, period);
    if (clock?.invalid) return null;
    if (clock) { rest = rest.slice(clock.length); length += clock.length; seen = true; }
  }
  return seen ? { length, rest } : null;
}
function isTimeRange(scope) {
  let rest = scope;
  const self = /^(?:我(?:们|这边)?|咱们?)/u.exec(rest);
  if (self) rest = rest.slice(self[0].length);
  rest = rest.replace(/^(?:从|大概|大约|约|差不多)/u, '');
  if (!rest) return false;
  const first = timeAtom(rest);
  if (!first) return false;
  rest = first.rest;
  const sep = /^(?:到|至|-|~|—|－)/u.exec(rest);
  if (sep) {
    rest = rest.slice(sep[0].length);
    const second = timeAtom(rest);
    if (!second) return false;
    rest = second.rest;
  }
  const dur = /^[零〇一二三四五六七八九十两\d]+天/u.exec(rest);
  if (dur) {
    const n = countValue(dur[0].slice(0, -1));
    if (!Number.isFinite(n) || n <= 0) return false;
    rest = rest.slice(dur[0].length);
  }
  const suffix = /^(?:之后|以后|之前|以前|以内|之内|之间|往后|前后|左右|起|内|后|前)/u.exec(rest);
  if (suffix) rest = rest.slice(suffix[0].length);
  rest = rest.replace(/^[都也]$/u, '');
  return rest === '';
}
function availabilityAnswer(text) {
  const mark = AVAILABILITY_MARK.exec(text);
  if (!mark) return false;
  const scope = text.slice(0, mark.index);
  return SELF_ONLY.test(scope) || isTimeRange(scope);
}
// An explicit acceptance of an offer. Words the closing gate already claims
// ("好"/"行"/"嗯") are deliberately absent: they never reach this branch.
const ACCEPTANCE = /^(?:要|去|来|走|成|可以|没问题|当然|必须|必须去)$/u;
const JOIN_ACCEPTANCE = /^(?:算我一个|带上我|一起)$/u;

function matchesCue(cue, body) {
  if (!cue || !body || announcement.test(body) || /[?？@]|^(?:他|她|刚才|你)/u.test(body)) return false;
  const [first, tail, extra] = body.split(/[，,]/u);
  if (!first || extra !== undefined || (tail && /你|他|她/u.test(tail))) return false;
  const action = cue.actions.find(word => first.startsWith(word));
  if (action &&
      (/^(?:了|完了?)(?:还是|仍然|依旧|却).+/u.test(first.slice(action.length)) ||
       (/^(?:了|完了?)$/u.test(first.slice(action.length)) && /^(?:可以了|好了|没用|没反应|成功了|失败了)$/u.test(tail ?? '')))) return true;
  if (cue.polar) {
    if (cue.availability && /^(?:有|没有|没|木有|没空|没时间)$/u.test(first)
      && (!tail || /^(?:改天|不过|但是|明天周|今天周)/u.test(tail))) return true;
    if (cue.availability && !tail && availabilityAnswer(first)) return true;
    if (cue.predicate && [cue.predicate, '不' + cue.predicate, cue.predicate + '的'].includes(first)) return true;
    if (cue.completion && [cue.completion + '了', (cue.completion + '了').repeat(2)].includes(first)) return true;
    if (cue.actions.some(word => first === word + '了' || first === (word[0] + '了').repeat(2))) return true;
    if (body === '👌') return true;
  }
  // Declining an invitation: "去不了", "没空" answer an invitation, not an
  // arbitrary yes/no question ("设备断电了吗？→ 去不了" is not an answer).
  // Invitations are not always syntactically polar ("要不要一起去…"), so this
  // must not sit inside the polar block.
  if (cue.invite && (/^(?:真|实在|恐怕|可能|大概)?[^，,]{0,8}(?:去|来|到|参加|出门|出去|一起)不(?:了|成)$/u.test(first)
    || /^(?:没空|没时间|有事|加班|走不开|去不了|来不了|不去了|不行|算了|太远)$/u.test(first))) return true;
  if (cue.offer && !tail && (ACCEPTANCE.test(first) || (cue.joint && JOIN_ACCEPTANCE.test(first)))) return true;
  if (cue.plan && /^(?:我)?(?:想|准备|打算|计划)先?.+/u.test(first)) return true;
  if (cue.outcome && /^(?:改|换|修|退|撤|补|删|重|转|交|取消|解决|处理)[\p{Script=Han}]*了$/u.test(body)) return true;
  if (cue.reason && tail && /(?:了|不了|不开|不成)$/u.test(tail)) return true;
  // A one-clause cause is a natural answer to "why…", e.g. "堵车了". A trailing
  // "了" alone is not enough: public announcements ("校车到站了", "明天放假了")
  // share the same shape. But a time prefix or the weather itself must not
  // exclude a genuine cause ("今天发烧了", "下雨了") — the question decides: an
  // absence/delay question takes any event shape; a preference question takes no
  // unrelated event shape at all.
  if (cue.reason && !tail && /^[^，,]{1,12}(?:了|不了|不成)$/u.test(first)) {
    if (cue.preference) return false;
    return !chatter.test(first) || !!cue.absence;
  }
  return cue.opinion && /^(?:挺|很|太|蛮|特别|真|不错|一般|绝了|绝绝子)/u.test(first);
}

function answers(slot, text, cue) {
  const body = bare(text);
  if (!slot?.question || !body || announcement.test(body)) return false;
  if (/^(?:不知道|不确定)$/u.test(body)) return true;
  // A typed question takes precedence over generic counts and positions.
  if (slot.open === 'number') {
    const amount = /^(?:零下|约)?[零一二三四五六七八九十百千万两\d]+(?:\.\d+)?(.*)$/u.exec(body);
    return !!amount && (!amount[1] || slot.unit === amount[1] || (slot.unit === '人' && amount[1] === '个'));
  }
  if (slot.open === 'time') {
    return /^(?:[01]?\d|2[0-3])[:：][0-5]\d(?:左右|以前|以后)?$/u.test(body)
      || /^(?:大概|约)?(?:今|明|后|下)?(?:周|星期|礼拜)?[零一二三四五六七八九十日天两\d年月号早晚上中午下点分半夜时]+(?:左右|以后|之前|到)?$/u.test(body);
  }
  if (/^(?:第?[一二三四五六七八九十两\d]+(?:个|种|号|台|次|点|分钟|小时|天)?|左边|右边|前者|后者|是的?|没有|可以|都行|不知道|不确定|我选.+)$/u.test(body)) return true;
  if (cue?.restriction && restrictionAnswer(body)) return true;
  if (slot.choices.length > 1) {
    const reply = tokens(body);
    return slot.choices.some((option, i) => {
      if (body === option || option.endsWith(body) && (body.length > 1 || tokens(option).includes(body))) return true;
      // Ellipsis with a qualifier must identify one alternative uniquely.
      return tokens(option).some(word => word.length > 1 && reply.includes(word)
        && !slot.choices.some((other, j) => i !== j && other.includes(word))
        && (body.startsWith(word) && /^(?:自己|上午|下午|晚上|早上)$/u.test(word)
          || body.endsWith(word) && option.startsWith(body[0])));
    });
  }
  if (matchesCue(cue, body)) return true;
  // A lone word could just as well be an activity. Require a place suffix
  // or a name ICU still treats as a single word with the city suffix.
  if (cue?.city && !chatter.test(body) && /^[\p{Script=Han}]{2,5}$/u.test(body)) {
    const name = body.replace(/市$/u, '');
    return name.length >= 2 && (tokens(name + '市').length === 1
      || (/[州市]$/u.test(body) && tokens(name).length === 1));
  }
  if (!slot.open) return false;
  if (/[，,：:。！？!?]|^(?:刚才|原来|结果|他|她|你|小.+你|老.+你)/u.test(body)) return false;
  // A short subject + public event can look just like a noun answer.
  if (/[门馆场园站区堂](?:临时|今天|今晚|周末|已|将|暂停|恢复)?(?:开放|关闭|[开闭关][门馆场园站区]?|(?:不|没)开了?)$/u.test(body)) {
    // Transit status answers a route question, not every "去哪…" (a closed
    // station is not where you eat dinner).
    const transit = /站|机场|码头|高速|地铁|路口|收费站/u.test(body);
    return !!(cue?.travel || (cue?.where && !transit) || (cue?.placeEcho && body.includes(cue.placeEcho)));
  }
  if (/^(?!我|想|去|准备|打算).+(?:报名|招募|征集|招新)$/u.test(body)) {
    return !!cue?.activity || (!!cue?.enrollment && !chatter.test(body) && /^[\p{Script=Han}]{2,6}报名$/u.test(body));
  }
  if (/^[\p{Script=Han}]+(?:集合|招新|晚点|维修|放假|开赛|停运)$/u.test(body)) return false;
  // Prefer an adjacent phrase over a new, self-contained assertion.
  return !/^(?:明早|明天|今晚|今天|现在|各位|大家)|[了着过]$|(?:要|在)(?:去|开会)|(?:开门|关门|上课|打球|开会|下雨)$/u.test(body)
    || /^不.+了$/u.test(body);
}

// Require a change of state or an operation with its outcome, not a time word alone.
function reportsResult(text) {
  const [action, ...parts] = bare(text).split(/[，,]/u);
  const result = parts.join('');
  return (/[了完]|(?:以后|之后|过|能.+进去)$/u.test(action)
      && /^(?:现在|但是|但|比|好像|.*反而|.*还是)/u.test(result)
      && (OPERATION_WORDS.test(action) || !chatter.test(action)))
    || /(?:以后|之后)还是|^(?:照[做办]|按.+操作)后.+(?:不|没|依旧|仍然)|^它.*(?:又|恢复)|^原来是.+没|^我这边.+不一样|^还有.+没说|^(?:刚才)?说错了|^刚想起来[，,]/u.test(text);
}

// A result report can also continue on its own when the first clause names an
// operation that was actually carried out ("照着做了一遍，…"). Weather, arrival
// or other chatter must not borrow the same tail shape.
// Single-character verbs like 开/关/接/查 are deliberately excluded: "学校开学了"
// must not read as an operation report ("开学" collides with "开").
const OPERATION_WORDS = /(?:试|做|弄|换|改|拔|插|拆|拧|拍|擦|洗|倒|放|拿|取|重启|刷新|重置|安装|清理|保存|登录|提交|下载|上传|报名|检查|操作|处理|解决|连接|切换|打开|关闭|开启|更新|调整|启动|确认|断开)/u;
// Multi-character operation words used to tell whether a new instruction starts a
// different task. Single-character verbs are dropped: "收到" is an acknowledgement,
// not a new task, and a bare "拔" is too ambiguous to compare.
const OP_WORD_SCAN = new RegExp(OPERATION_WORDS.source, 'gu');
const operationWords = (text) => [...new Set(String(text).match(OP_WORD_SCAN) ?? [])].filter(w => w.length > 1);
function reportsOperation(text) {
  const [first] = bare(text).split(/[，,]/u);
  return !!first && OPERATION_WORDS.test(first);
}

// A progress report must tie a capability to the operation the bot asked about:
// a capability verb (能/可以) followed by a result, or a direct result word.
// "明天可能下雨" contains 能 but only as part of 可能, and "能力" is not a
// capability result — neither is progress.
const CAPABLE = /(?<![可才])能(?:够)?(?:正常|重新|再)?(?:连|连接|上|进|用|打开|启动|登录|识别|恢复|运行|收|发|下|看|玩|说话|听见|加载|访问|操作|继续)/u;
const CAN = /可以(?:正常|重新|再)?(?:连|连接|上|进|用|打开|启动|登录|识别|恢复|运行|访问|操作|说话)/u;
const RESULT_TAIL = /(?:了|上了|进去|正常|好了|成功|可用|能用)/u;
// A concrete state result, not a bare completion word: "好了/成功了" alone is not
// progress evidence for the operation the bot asked about ("晚饭做好了" /
// "新店开业成功了" must stay quiet). Operation-specific results keep their noun.
const DIRECT_RESULT = /(?:连上|连接成功|恢复(?:正常)?|正常了|弄好了|修好了|启动了|识别了|进去了|打开了|能用了|可以用了)/u;
function isProgressReport(text) {
  const body = String(text ?? '');
  if (!body || /[?？]|能不能|可不可以|是否|能否/u.test(body)) return false;
  // Negated outcomes are failures, not progress ("不能用了", "还是连不上").
  if (/(?:不能|不可|未能|没能|无法|用不了|连不上|打不开|进不去)/u.test(body)) return false;
  return DIRECT_RESULT.test(body) || ((CAPABLE.test(body) || CAN.test(body)) && RESULT_TAIL.test(body));
}

// A success acknowledgement ("重启了，可以了") is not a progress sentence, but it
// is the feedback that makes a *later* failure a new state rather than noise.
const SUCCESS_FEEDBACK = /(?:可以了|好了|行了|成功了|正常了?|恢复了?|能用了|能连了|连上了|弄好了|搞定了|修好了)/u;
function isSuccessFeedback(text) {
  const body = String(text ?? '');
  if (!body || /[?？]/u.test(body)) return false;
  // Any negation (or "还是") means this is still a failed state, not success.
  if (/(?:不能|不可|没用|没反应|不行|失败|连不上|打不开|坏了|还是)/u.test(body)) return false;
  return SUCCESS_FEEDBACK.test(body);
}

// After an explicit operation and a delivered success feedback, the same owner
// reporting the failure again is a *new* state ("又不能用了", "现在连不上了").
// A bare negative without that history stays silent — not every negative is let
// through.
const FAILURE_STATE = /(?:不能用了?|用不了了?|连不上|打不开|进不去|没反应|不行|不亮了|坏了|故障|失效|断了|掉了)/u;
function isFailureState(text) {
  const body = bare(String(text ?? ''));
  if (!body || /[?？]/u.test(body) || announcement.test(body)) return false;
  return FAILURE_STATE.test(body);
}

function startsNewRequest(text) {
  const body = /^对了[，,\s]*(.+?)[？?。！!]*$/u.exec(text)?.[1];
  if (!body || /[，,：:。！？!?]|大家|各位|你们|他说|她说|说过|问过/u.test(body)) return false;
  const request = /^(?:你|您)?(?:能否|能不能|可以)?帮我(?:查|找|看|算|确认|核对|提醒)(.*)$/u.exec(body);
  if (request) {
    const object = request[1].replace(/^(?:一下|下)/u, '').trim();
    return object.length >= 2 && !/^(?:过|了|的)|的人/u.test(object)
      && (!object.endsWith('了') || /哪|多少|怎么|什么/u.test(object));
  }
  return /^(?!.*(?:说|问|告诉|他们|她们))[\p{Script=Han}A-Za-z0-9]+(?:是多少|要多少|多少钱|是几点|什么时候开始)$/u.test(body);
}

export class GroupContext {
  #floor = new Map();
  // Only live work is retained. A stop belongs to its sender, a reset to the group.
  #turns = new Set();
  // Operation/success evidence belongs to one person's task thread, not to the
  // group floor: another speaker's own thread must not be overwritten by a failed
  // turn, and an unrelated delivered statement must neither borrow it nor extend
  // its lifetime. Stored per group then per speaker so leaving one person never
  // scans every other group. Entries carry a reclamation deadline (last write +
  // the existing window) and are swept through #signalQueue.
  #signals = new Map();
  // Insertion-ordered reclamation queue of {groupId, speaker, entry}; moved to the
  // end on every write. Deadlines are monotonic per write, so expired entries are
  // always at the front — reclaiming costs O(expired), not O(all groups).
  #signalQueue = new Map();
  #seq = 0;

  begin(groupId, speaker, direct = true, messageId = undefined, snapshot = null) {
    const state = this.#state.get(groupId);
    if (state) delete state.closed;
    const turn = {
      groupId, speaker: String(speaker ?? ''), direct, cancelled: false, seq: ++this.#seq,
      // Real entry points pass the inbound message id; only a claim created for
      // that same message may be bound to this turn. Legacy/unit calls without an
      // id keep the previous "next admitted claim" behaviour.
      admitted: messageId !== undefined ? String(messageId) : null,
      // Only references to immutable inbound snapshots, in route admission order.
      // Claims are independent: ordinary follow-ups have no undo/dedupe token.
      anchorSeq: snapshot?.seq ?? null,
      members: snapshot ? [snapshot] : [],
      claims: [],
      finish: () => {
        if (turn.finished) return;
        turn.finished = true;
        turn.resume?.();
        this.#turns.delete(turn);
        // A delivered line confirms its writes: they are committed and can never be
        // rolled back by a later failure of the same turn. A turn that ended without
        // any delivery releases only its own writes (see #release), deferred by
        // field when a newer write is still on top.
        if (turn.delivered) this.#commit(turn);
        else this.#release(turn);
      },
    };
    this.#turns.add(turn);
    // A follow-up message routes before its own generation starts, so the claim it
    // created is handed to the turn that will actually run it: exact message id for
    // the real entry, otherwise the oldest unbound claim of that speaker.
    const claims = this.#floor.get(groupId)?.claims ?? [];
    const claim = turn.admitted !== null
      ? claims.find(c => !c.turn && c.messageId === turn.admitted)
      : claims.find(c => !c.turn && c.messageId === undefined && c.speaker === turn.speaker);
    if (claim) this.#bind(turn, claim);
    return turn;
  }

  #bind(turn, claim) {
    claim.turn = turn;
    turn.claims.push(claim);
  }

  // A message folded into a turn that is already waiting (slow keyword jitter:
  // same speaker, no new begin) is accepted by *that* turn, so its guard belongs
  // there. Explicit instead of guessing "the last live turn of the same speaker".
  // A plain follow-up carries neither a dedupe nor an undo responsibility, so it
  // has no record to bind (#claim keeps none) and this returns false. That is a
  // normal "nothing to guard", not a rejected merge: route() already admitted the
  // message. The return value only reports whether a guard was bound.
  merge(turn, message, snapshot = null) {
    if (!turn || !message?.messageId || turn.finished || turn.frozen) return false;
    const id = String(message.messageId);
    if (snapshot) {
      const trigger = turn.members[0];
      if (!trigger || !turn.speaker.trim() || turn.groupId !== message.targetId
        || snapshot.scope !== trigger.scope || snapshot.senderId !== turn.speaker
        || snapshot.id !== id || snapshot.kind !== 'human' || snapshot.replyToId
        || snapshot.attachmentRefs.length || snapshot.seq <= turn.members.at(-1).seq) return false;
      turn.members.push(snapshot);
    }
    const claims = this.#floor.get(turn.groupId)?.claims ?? [];
    let kept = 0;
    for (const claim of claims) {
      if (claim.turn || claim.messageId !== id || claim.speaker !== turn.speaker) continue;
      this.#bind(turn, claim);
      kept += 1;
    }
    return kept > 0;
  }

  // Close admission before any I/O. Preserve the trigger and its passive reply ID.
  freeze(turn, message) {
    if (!turn || !message) return message;
    turn.frozen = true;
    Object.freeze(turn.members);
    if (turn.members.length < 2) return message;
    const content = turn.members.map(s => s.text).filter(s => s.trim()).join('\n');
    return { ...message, content };
  }

  // A record exists only when admission carries a responsibility: `state` (the
  // exact state text must be de-duplicated while the question generation is in
  // flight) or `undo` (question cue, pending answer slot, success basis must be
  // restored if the turn never delivers a line). An ordinary follow-up ("再说详细
  // 点") has neither, so it leaves no record — no body copy and no empty claim. The
  // message is still admitted by route() and folded into the waiting turn (merge
  // binds no record; members keeps the inbound snapshot). Claims live
  // only for one delivered-question generation.
  //
  // Ownership at any moment:
  //  - bound claim: owned by exactly one live turn (state dedupe / zero-delivery
  //    rollback responsibility); released by that turn's finish (#release) or
  //    confirmed on delivery (#commit);
  //  - unbound claim: owned by the floor generation only, accepted but not yet
  //    handed to a turn (route→begin/merge is same-tick in the real entry); pruned
  //    at route admission (stale message id) or trimmed here;
  //  - merged claim: a responsibility record bound to the waiting turn by merge();
  //  - finished record: no owner — its turn removed it on release/commit.
  // Capacity trimming therefore only ever drops *unbound* claims, and only those
  // stay under the existing maxEntries bound. A bound claim is live responsibility:
  // trimming it would silently lose the duplicate guard and leave a zero-delivery
  // turn unable to undo its write. There is no separate bound cap and no second
  // history; the bound records are bounded by the messages a live turn actually
  // merged, one record per message at most and only when it carried a
  // responsibility — not by the number of live turns.
  #claim(groupId, floor, speaker, text, undo, state, messageId) {
    if (!undo && !state) return null;
    const claim = {
      // The body is kept only for the in-flight dedupe; an undo-only record needs
      // no copy of the message text.
      speaker, text: state ? text : '', floor, undo, state, turn: null,
      messageId: messageId === undefined ? undefined : String(messageId),
    };
    floor.claims = floor.claims ?? [];
    floor.claims.push(claim);
    // Only a legacy (no-message-id) turn may be bound here: it was created by a
    // test/old caller before its message routed, so there is no real acceptance to
    // wait for. Real turns are bound by begin()/merge() with the exact message id.
    const live = [...this.#turns].findLast(t => t.groupId === groupId && t.speaker === speaker
      && t.admitted === null && !t.delivered && !t.cancelled);
    if (live) {
      this.#bind(live, claim);
    }
    // Drop any stale reference to a claim whose turn already ended; it is not
    // capacity pressure, just a dead record (normally impossible, kept defensive).
    for (const stale of [...floor.claims]) {
      if (!stale.turn?.finished) continue;
      floor.claims = floor.claims.filter(c => c !== stale);
      stale.turn.claims = stale.turn.claims.filter(c => c !== stale);
    }
    // Trim only unbound claims, oldest first, to the existing context capacity.
    // Never trim a bound (in-flight) claim: that is the root-cause fix.
    const unbound = floor.claims.filter(c => !c.turn);
    while (unbound.length > this.maxEntries) {
      const dropped = unbound.shift();
      floor.claims = floor.claims.filter(c => c !== dropped);
    }
  }

  // Only the same delivered-question generation, the same speaker and the exact
  // same state text are duplicates: a general follow-up in between does not erase
  // the guard ("再说详细点" is not a report), nor does another speaker's claim.
  #duplicate(floor, speaker, text) {
    if (!floor || !text) return false;
    return (floor.claims ?? []).some(c => c.state && c.speaker === speaker && c.text === text);
  }

  // Drop a per-field write token. If a newer write of the same field is still on
  // top, the release is deferred (the token stays in the chain and unwinds when it
  // becomes top again). Reverting cascades through already-released lower tokens,
  // so undoing writes in a different order than they were made still ends at the
  // value that preceded *all* of them — never at a stale intermediate write.
  #releaseToken(token) {
    token.released = true;
    const target = token.target;
    const chains = target.chains;
    if (!chains || chains[token.field] !== token) return;
    let current = token;
    while (current && current.released && !current.committed) {
      target[current.field] = current.prev;
      const lower = current.prevToken;
      if (lower) chains[current.field] = lower;
      else delete chains[current.field];
      current = lower;
    }
    // A confirmed write is a floor: stop there and drop its (now useless) history.
    if (current?.committed) {
      current.prevToken = null;
      current.prev = undefined;
      chains[current.field] = current;
    }
    if (Object.keys(chains).length === 0) delete target.chains;
  }

  // Confirmed writes (a line was actually delivered) must never be rolled back by a
  // later failure of the same turn. Marking the token committed also lets the chain
  // below it be pruned.
  #commit(turn) {
    for (const claim of turn.claims ?? []) {
      for (const token of claim.undo?.changes ?? []) {
        token.committed = true;
        token.released = false;
        token.prevToken = null;
        token.prev = undefined;
      }
    }
    turn.claims = [];
  }

  // Out-of-band write that is not part of any turn's undo tokens (e.g. a new
  // instruction clearing success in invite). Clearing the field's chain makes the
  // write final: older pending tokens can no longer resurrect a stale value.
  #overwrite(target, field, value) {
    target[field] = value;
    if (target.chains?.[field]) {
      delete target.chains[field];
      if (Object.keys(target.chains).length === 0) delete target.chains;
    }
  }

  // Restore only when this generation is still the live floor: a timeout/old
  // callback must not revive a cancelled, replaced or partially delivered turn.
  #release(turn) {
    const claims = turn.claims ?? [];
    // Drop this turn's records once per touched floor, in a single pass. A waiting
    // turn may legitimately hold many responsibility records (distinct state
    // reports / undo tokens merged into one turn); filtering the whole array again
    // for every record would make a central release quadratic. One pass per floor
    // also keeps every other turn's records intact — release never trims by turn.
    if (claims.length > 0) {
      const owned = new Set(claims);
      const floors = new Set();
      for (const claim of claims) {
        const floor = claim.floor ?? claim.undo?.floor;
        if (floor) floors.add(floor);
      }
      for (const floor of floors) {
        if (!floor.claims) continue;
        floor.claims = floor.claims.filter(c => !owned.has(c));
      }
    }
    turn.claims = [];
    if (turn.cancelled) return;
    for (const claim of claims) {
      const undo = claim.undo;
      if (!undo) continue;
      const holdsFloor = this.#floor.get(turn.groupId) === undo.floor;
      for (const token of undo.changes ?? []) {
        // Signal entries live outside the floor generation and must still unwind
        // when only the floor was replaced by a delivered line; floor fields are
        // only reverted while that same generation is still live.
        if (token.target !== undo.floor || holdsFloor) this.#releaseToken(token);
      }
      if (holdsFloor && undo.pendingSlot && !undo.floor.pending.has(undo.pendingSlot.key)) {
        undo.floor.pending.set(undo.pendingSlot.key, undo.pendingSlot.slot);
      }
    }
  }

  // --- per-speaker task signals (operation basis / success feedback) -----------

  #signalKey(groupId, speaker) {
    return `${groupId}\u0000${speaker}`;
  }

  // Read without extending lifetime; expired fields are ignored and an entry with
  // no live field is reclaimed immediately (same existing window, no new timeout).
  #signal(groupId, speaker, now) {
    const group = this.#signals.get(groupId);
    const entry = group?.get(speaker);
    if (!entry) return { entry: null, operation: null, success: null };
    const operation = entry.operation && entry.operation.until > now ? entry.operation : null;
    const success = entry.success && entry.success.until > now ? entry.success : null;
    if (!operation && !success) {
      this.#dropSignal(groupId, speaker, entry);
      return { entry: null, operation: null, success: null };
    }
    return { entry, operation, success };
  }

  #signalEntry(groupId, speaker) {
    let group = this.#signals.get(groupId);
    if (!group) {
      group = new Map();
      this.#signals.set(groupId, group);
    }
    let entry = group.get(speaker);
    if (!entry) {
      entry = { operation: null, success: null, until: 0 };
      group.set(speaker, entry);
    }
    return entry;
  }

  // Reclamation deadline = last write + the existing window; every write moves the
  // key to the tail of the queue. No unrelated read or statement ever touches it.
  #touchSignal(groupId, speaker, entry, now) {
    entry.until = now + this.windowMs;
    const key = this.#signalKey(groupId, speaker);
    this.#signalQueue.delete(key);
    this.#signalQueue.set(key, { groupId, speaker, entry });
  }

  #dropSignal(groupId, speaker, entry) {
    const group = this.#signals.get(groupId);
    if (!group || group.get(speaker) !== entry) return;
    group.delete(speaker);
    if (group.size === 0) this.#signals.delete(groupId);
    const key = this.#signalKey(groupId, speaker);
    const queued = this.#signalQueue.get(key);
    if (queued?.entry === entry) this.#signalQueue.delete(key);
  }

  // Amortized sweep: entries are queued by their last-write deadline, so only the
  // expired prefix is visited. Triggered from group message handling (route/record)
  // across all groups, which also reclaims silent users and idle groups; a totally
  // idle bot holds at most one window of entries and starts no timer.
  #sweepSignals(now) {
    while (this.#signalQueue.size > 0) {
      const [key, queued] = this.#signalQueue.entries().next().value;
      if (queued.entry.until > now) break;
      this.#signalQueue.delete(key);
      const group = this.#signals.get(queued.groupId);
      if (group?.get(queued.speaker) === queued.entry) {
        group.delete(queued.speaker);
        if (group.size === 0) this.#signals.delete(queued.groupId);
      }
    }
  }

  waiting(groupId, speaker = null) {
    return [...this.#turns].findLast(t => t.groupId === groupId && t.timer && !t.frozen
      && (speaker === null || t.speaker === String(speaker)));
  }

  // A new independent target ends admission to the prior pending turn.
  bound(turn) {
    turn.frozen = true;
  }

  // Set insertion order is admission order, independent of network completion.
  delivered(turn, cursor, speaker, chunk) {
    if (turn.cancelled || turn.superseded) return;
    if (!turn.delivered) {
      for (const prior of this.#turns) {
        if (prior === turn) break;
        if (prior.groupId === turn.groupId) prior.superseded = true;
      }
      this.noteReply(turn.groupId, Date.now(), cursor, turn.members);
      turn.delivered = true;
    }
    turn.spoken = (turn.spoken ?? '') + chunk;
    const prior = this.#floor.get(turn.groupId);
    const answered = prior?.clockAnswer;
    this.invite(turn.groupId, speaker, turn.spoken);
    // Only the answering turn's own acknowledgement can carry the value
    // beyond delivery. A cancelled, failed or superseded turn cannot do so.
    if (answered && prior.speaker === String(speaker) && answered.until > Date.now()
        && turn.claims.some(c => c.floor === prior && c.undo?.changes?.some(t => t.field === 'clockAnswer'))
        && /^(?:好的?|嗯+|行|知道了|明白了?|收到|记下了)[。！!，,\s]*$/u.test(turn.spoken)) {
      this.#floor.get(turn.groupId).clockAnswer = answered;
    }
  }

  stopTimers() {
    for (const turn of this.#turns) if (turn.timer) this.leave(turn.groupId);
  }

  // Retain answer cues from delivered text, never a second transcript.
  invite(groupId, speaker, reply, now = Date.now()) {
    const last = String(reply ?? '').trim().replace(/[。！!]+$/u, '').split(/[。！!\n]/u).at(-1);
    const questionMark = reply === true || /[?？][”’」』）)]*$/u.test(last);
    // Split clauses on ?/colon, but keep a colon inside a clock time (HH:MM) and
    // keep the lead before a colon so reported/announced questions cannot lose it.
    const clauses = last.replace(/[?？][”’」』）)]*$/u, '').split(/[?？]|(?<!\d)[：:]|[：:](?!\d)/u);
    const stem = clauses.at(-1);
    const lead = clauses.slice(0, -1).join('：');
    // A restriction question may omit the question mark ("你有忌口吗"); only
    // those explicit frames become questions — other "…吗" lines do not.
    const restriction = !RESTRICT_ANNOUNCE.test(last) && isRestrictionQuestion(stem, questionMark, lead);
    const question = questionMark || restriction;
    const choices = question && stem.includes('还是')
      ? stem.replace(/[，,]\s*还是/gu, '还是').split(/[、]|还是/u).map(s => s.trim()).filter(Boolean)
      : [];
    const open = !question || choices.length > 1 ? null : /什么时候|几时|几点/u.test(stem) ? 'time'
      : /多少/u.test(stem) ? 'number' : /什么|哪里|哪儿|去哪|怎样|如何|怎么/u.test(stem) ? 'phrase' : null;
    const id = String(speaker ?? '');
    const prior = this.#floor.get(groupId);
    const pending = prior?.pending ?? new Map();
    if (prior?.speaker && prior.question) pending.set(prior.speaker, prior.slot);
    for (const [key, slot] of pending) if (key === id || slot.until <= now) pending.delete(key);
    while (pending.size && pending.size > this.maxEntries) pending.delete(pending.keys().next().value);
    const until = now + this.windowMs;
    const unit = open === 'number' ? tokens(stem.split('多少').at(-1))[0] : undefined;
    const cue = replyCues(stem, question, restriction);
    cue.city = questionMark && !lead && /^(?:(?:你|您)?(?:现在|目前)?(?:住|居住)?在)?哪(?:个|座)城市[呀啊呢]?$/u.test(stem);
    // Carry one bit from the immediately preceding school checklist. It
    // cannot turn an unrelated object question into an activity prompt.
    cue.schoolChecklist = !question && /(?:开学|入学|新学期)(?:要办的事|要办的手续|手续清单)/u.test(stem);
    cue.enrollment = questionMark && !lead && (
      /^(?:@全体\s*)?(?:开学|入学|新学期)(?:大家|你们?|各位)?还缺什么手续(?:没办)?$/u.test(stem)
      || (prior?.speaker === id && prior.until > now && prior.cue?.schoolChecklist && /^你?还缺什么[呢呀啊]?$/u.test(stem))
    );
    // Unanswered question vs operation feedback are separate: `slot` is what a
    // short answer may consume; the per-speaker signal holds whether the bot
    // actually asked that person for an operation (the only progress basis) and
    // the latest success feedback. A new question starts a new task; a new
    // instruction starts a new attempt; a plain statement only acknowledges and
    // neither refreshes nor clears the thread (so expiry stays the old window).
    const asked = !!(cue.instruct || cue.actions.length > 0 || cue.imperative || cue.travel);
    if (question) {
      const existing = this.#signals.get(groupId)?.get(id);
      if (existing) this.#dropSignal(groupId, id, existing);
    } else if (asked && operationWords(stem).length > 0) {
      // A named operation verb is a real instruction. It starts a new attempt; if
      // it names a different action than the tracked task, the old success feedback
      // no longer describes this attempt and is dropped.
      const entry = this.#signalEntry(groupId, id);
      const priorActions = entry.operation?.actions ?? [];
      const actions = operationWords(stem);
      const switched = priorActions.length > 0 && !actions.some(a => priorActions.includes(a));
      entry.operation = { asked: true, actions, until };
      if (switched) this.#overwrite(entry, 'success', null);
      this.#touchSignal(groupId, id, entry, now);
    }
    // Other delivered lines (plain statement, bare acknowledgement like "收到",
    // instruction without a listed operation verb) neither refresh nor clear the
    // thread: the existing window is the only lifetime, and intent ambiguity is
    // left as-is rather than guessed from keywords.
    this.#floor.set(groupId, {
      speaker: id, question, cue, slot: { question, choices, open, unit, until, cue }, until, pending,
      claims: [],
    });
  }

  leave(groupId, speaker = null, { preserveQuestion = false, closingText, now = Date.now() } = {}) {
    const state = this.#state.get(groupId);
    if (state) delete state.closed;
    for (const turn of this.#turns) {
      if (turn.groupId !== groupId || (speaker !== null && turn.speaker !== String(speaker))) continue;
      turn.cancelled = true;
      if (turn.timer) clearTimeout(turn.timer);
      turn.finish();
    }
    // Drop only this group's (or this person's) signals: a per-person exit must not
    // walk every other group's table.
    const groupSignals = this.#signals.get(groupId);
    if (groupSignals) {
      if (speaker === null) {
        for (const [who, entry] of [...groupSignals]) this.#dropSignal(groupId, who, entry);
      } else {
        const entry = groupSignals.get(String(speaker));
        if (entry) this.#dropSignal(groupId, String(speaker), entry);
      }
    }
    const floor = this.#floor.get(groupId);
    if (speaker !== null && floor) {
      const key = String(speaker);
      // Keep an already-parked live slot in place on repeated hand-offs: same slot
      // object and deadline, unchanged Map order, no eviction of other speakers.
      const parked = floor.pending.get(key);
      const keepParked = preserveQuestion && floor.speaker !== key && parked && parked.until > now;
      if (!keepParked) floor.pending.delete(key);
      // Park only a still-live unanswered question of the departing owner into the
      // existing per-speaker pending map: slot.until is unchanged, and clearing floor
      // ownership keeps unanchored follow-ups from attaching while a matching short
      // answer can still resume through route()'s existing `earlier` branch.
      if (preserveQuestion && floor.speaker === key && floor.question && floor.slot?.question
          && floor.slot.until > now) {
        floor.pending.set(key, floor.slot);
        while (floor.pending.size > this.maxEntries) floor.pending.delete(floor.pending.keys().next().value);
      }
      if (floor.speaker !== key) return;
      // An acknowledgement ends this exchange. Only the very next request
      // can refer back to its owner, and never past the original deadline.
      if (key && !floor.question && !floor.slot.question && now < floor.until
          && /^(?:嗯+|好[的吧]?|行|收到|知道了|明白了?)[。！!~～\s]*$/u.test(String(closingText ?? '').trim())) {
        const entry = state ?? { lastReplyAt: null, pending: 0 };
        entry.closed = { speaker: key, until: floor.until };
        this.#state.set(groupId, entry);
      }
      if (floor.pending.size) {
        floor.speaker = '';
        floor.question = false;
        this.#windowUntil.delete(groupId);
        return;
      }
    }
    this.#floor.delete(groupId);
    this.#windowUntil.delete(groupId);
  }

  closing(text) {
    if (/^(?:已经)?(?:搞定|解决|处理完)了[，, ]*(?:谢谢)?[。！!]*$/u.test(String(text ?? '').trim())) return true;
    return /^(?:好的?|好吧|行了?|嗯+|哦+|知道了|明白了?|我?去试试|我?自己研究一下|已经(?:弄)?好了|先不聊这个|算了[，, ]*(?:换个话题|不用了)|收到|懂了|谢谢你?|多谢|晚安|拜拜|再见|算了|没事了|先这样|我?先去忙|(?:先|就)?聊到这[里儿]?|不用(?:再)?回(?:复)?了?|别(?:再)?(?:说|回|接话)了?)(?:[呀啊啦哦吧呢了~～！!。，,\s]|谢谢|拜拜)*$/u.test(String(text ?? '').trim());
  }

  route(message, markers, outboundId, now = Date.now()) {
    // Any handled group message reclaims expired task signals across all groups;
    // this is the only sweep trigger (route/record), so no timer or debug endpoint
    // is added. Cost is O(number actually expired) because entries are queued by
    // their last-write deadline.
    this.#sweepSignals(now);
    const floor = this.#floor.get(message.targetId);
    const active = floor && now < floor.until;
    const sender = String(message.senderId ?? '');
    const owner = active && floor.speaker && floor.speaker === sender;
    const pending = [...this.#turns].filter(t => message.senderId && t.groupId === message.targetId
      && t.speaker === sender);
    const previous = floor?.pending.get(sender);
    const earlier = previous && now < previous.until;
    const same = owner || earlier || pending.length > 0;
    const state = this.#state.get(message.targetId);
    const closed = state?.closed;
    if (closed) delete state.closed;
    const text = String(message.content ?? '').trim();
    const ref = message.replyToMessageId;
    const quoted = !!ref && !!outboundId && String(ref) === String(outboundId);
    if (ref && !quoted) return 'other';
    if (this.closing(text)) return same || quoted ? 'close' : 'quiet';
    if (quoted) return 'quote';
    const messageId = message.messageId === undefined ? undefined : String(message.messageId);
    // An unbound claim created for a different inbound id was never accepted by any
    // turn (a gate returned early); it must not shadow a later message of the same
    // speaker. Bounded by the existing claim cap, not a global text history.
    if (floor) {
      floor.claims = (floor.claims ?? []).filter(c => !(c.state && !c.turn
        && c.speaker === sender && c.messageId !== undefined && c.messageId !== messageId));
    }
    // In-flight dedupe: within one delivered-question generation, the same owner
    // repeating the same *state* input only enters the model once. The record binds
    // to the turn that runs it, so a general follow-up ("再说详细点") neither
    // replaces it nor lets the repeat through, and another speaker is never matched.
    if (this.#duplicate(floor, sender, text)) return 'quiet';
    const personal = looksAddressedToBot(text, markers);
    if (/(?:你|妳|您)(?:们|俩)|大家|各位|大伙/u.test(text)) return same ? 'close' : 'quiet';
    // A vocative before the pronoun is stronger evidence than the open floor.
    if (/^(?:(?:小|老|阿)[\p{Script=Han}]+|[\p{Script=Han}]+(?:长|老师|同学))(?:[，,、 ]+[^。！？，,]*)?你/u.test(text)) return same ? 'close' : 'quiet';
    // An in-flight ambient guess grants no authority. It can still be stopped.
    const directed = owner || pending.some(t => t.direct);
    if (closed && closed.speaker === sender && now < closed.until && startsNewRequest(text)) return 'follow';
    if (earlier && previous.open !== 'phrase' && answers(previous, text, previous.cue)) {
      // Answering an earlier delivered question spends that person's slot; a failed
      // delivery restores it in #release so the same answer can be retried. Only
      // this person's own slot is touched — never the current floor question.
      const undo = {
        floor, speaker: sender,
        pendingSlot: { key: sender, slot: previous },
      };
      floor.pending.delete(sender);
      this.#claim(message.targetId, floor, sender, text, undo, false, messageId);
      return 'follow';
    }
    const signal = this.#signal(message.targetId, sender, now);
    // Record only the concrete fields this admission actually changes, as per-field
    // write tokens: a failed turn reverts its own write only when it is still on
    // top, and defers otherwise so out-of-order finishes still unwind to the value
    // that preceded all of them.
    let undo = null;
    const change = (target, field, next) => {
      const prev = target[field];
      if (prev === next) return;
      target.chains ??= {};
      const token = {
        target, field, prev, prevToken: target.chains[field] ?? null,
        released: false, committed: false,
      };
      target.chains[field] = token;
      target[field] = next;
      (undo ??= { floor, speaker: sender, changes: [] }).changes.push(token);
    };
    const answer = owner && floor.question && answers(floor.slot, text, floor.cue);
    if (answer) change(floor, 'question', false);
    if (answer && floor.slot.open === 'time') {
      const value = clockValue(bare(text));
      if (value !== null) change(floor, 'clockAnswer', { value, until: floor.until });
    }
    const previousClock = owner && floor.clockAnswer;
    if (!answer && previousClock && now < previousClock.until
        && (!floor.slot.question || pending.some(t => t.claims.some(c => c.floor === floor)))) {
      const replacement = /^(?:哦?不对|(?:刚才)?说错了|改到)[，,\s]*是?(.+)$/u.exec(bare(text));
      const value = replacement && clockValue(replacement[1]);
      if (value !== null && value !== previousClock.value) {
        change(floor, 'clockAnswer', null);
        this.#claim(message.targetId, floor, sender, text, undo, true, messageId);
        return 'follow';
      }
    }
    const feedback = owner && !floor.slot.question && (matchesCue(floor.cue, bare(text))
      || (floor.cue?.imperative && /^按(?:了|完)(?:没反应|无效|没用|不行)/u.test(text)));
    // A correction or a progress update needs a prior state report from the same
    // person; a general follow-up is not a report and does not create that basis.
    const hadReport = !!floor?.claims?.some(c => c.state && c.speaker === sender);
    // A result report only continues the floor when the bot actually asked for an
    // operation (or a direct turn is in flight), not merely because anyone
    // followed up. A statement like "这个真不好选" must not turn
    // "今天下雨了，但是我没带伞" into a reply.
    const reportable = pending.some(t => t.direct)
      || !!signal.operation
      || !!(floor?.cue && (floor.cue.instruct || floor.cue.actions.length > 0 || floor.cue.imperative || floor.cue.travel));
    const report = (reportable && reportsResult(text))
      || (reportsOperation(text) && reportsResult(text));
    // Progress needs a real operation basis (the bot asked for one) and a concrete
    // state result — "晚饭做好了"/"新店开业成功了" are not operation progress.
    const progress = owner && !report && !!signal.operation && isProgressReport(text);
    // A correction ("刚才说错了，是…") is new information, not a duplicate.
    const correction = hadReport && !report && !progress
      && /^(?:刚才|刚刚)?(?:说错|记错|弄错|搞错)/u.test(text);
    // After an explicit operation and a success acknowledgement, a new failure is
    // a legitimate state update; without that history the same sentence stays quiet
    // (not every negative sentence is let through).
    const failure = owner && !report && !progress && !correction
      && !!signal.success && isFailureState(text);
    const response = feedback || report || progress || correction || failure
      || /[，,](?:顺便|再)?帮我/u.test(text) || /^(?:我(?:刚刚?|已经|又|还没)?(?:试|换过|照做|检查过|测过)|还是(?:不|没)|具体一?点|换一?种|补充[，,]|谢谢[，,].*问题)/u.test(text);
    // While an empty @ waits for its follow-up, the same speaker's routed text
    // completes that summons. The selector still decides whether it points at a
    // picture; keeping this structural avoids importing a private anchor module
    // into the public group-context subset.
    const completesSummons = pending.some(t => t.timer && !t.frozen && t.members[0]?.isMention
      && !t.members[0].text.trim());
    if (directed && text && (answer || response || completesSummons || /[?？]$|(?:吗|呢|么)[。！!~～]*$|^(?:那|所以|然后|为什么|怎么|为啥|继续|再说|展开|详细|不对|不是|我觉得|我是说|换个)|(?:说说|解释一下|举个例子|展开讲)/u.test(text)
      || (personal && /^(?:你|妳|您|汝)(?:看|说|能|可以|觉得|会|在|想|帮|给|知道|刚才)/u.test(text)))) {
      // Only the floor owner can consume the floor's cue, and only an actual
      // answer or a related operation does. A plain follow-up ("再说详细点") or a
      // third person's direct turn must not spend an unanswered question's cue.
      if (owner) {
        if (answer || feedback || report || progress || correction || failure) change(floor, 'cue', null);
        if (progress || ((report || feedback) && isSuccessFeedback(text))) {
          // The success signal carries only its lifetime: the feedback wording is
          // not needed for any decision and must not be retained.
          const entry = this.#signalEntry(message.targetId, sender);
          change(entry, 'success', { until: now + this.windowMs });
          this.#touchSignal(message.targetId, sender, entry, now);
        } else if (failure) {
          if (signal.entry) {
            change(signal.entry, 'success', null);
            this.#touchSignal(message.targetId, sender, signal.entry, now);
          }
        }
        // State-like text is deduped while in flight; answers/feedback/operations
        // carry the evidence to restore if the attempt never delivers anything.
        // An ordinary follow-up has neither: #claim keeps no record for it (the
        // message itself was already admitted and folded into the waiting turn).
        const state = !!(feedback || report || progress || correction || failure)
          || reportsOperation(text) || reportsResult(text) || isFailureState(text);
        this.#claim(message.targetId, floor, sender, text, undo, state, messageId);
      }
      return 'follow';
    }
    if (personal || (active && !same && /[?？]$|[吗呢]$/u.test(text))) return 'quiet';
    // Preserve plain side comments as background during keyword jitter. They
    // cannot become current text or authorize an image through merge().
    const waiting = this.waiting(message.targetId, sender);
    const entry = this.cursor(message.targetId);
    if (waiting && !waiting.members[0]?.isMention && sender && messageId && !message.images?.length
      && !text.startsWith('/') && entry?.messageId === messageId) entry.backgroundFor = waiting.seq;
    return 'ambient';
  }

  #buffers = new Map();
  #state = new Map();
  #windowUntil = new Map();

  /**
   * @param {object} config
   * @param {number} config.maxEntries      how many recent messages to keep
   * @param {number} config.maxAgeMs        drop entries older than this
   * @param {number} config.cooldownMs      gap between *unsolicited* replies
   * @param {number} config.engagedCooldownMs gap while the bot is being talked to
   * @param {number} config.minMessages     new messages required before speaking unprompted
   * @param {number} config.windowMs        how long a conversation stays "open"
   */
  constructor({
    maxEntries = 15,
    maxAgeMs = 10 * 60_000,
    cooldownMs = 120_000,
    engagedCooldownMs = 15_000,
    minMessages = 2,
    windowMs = 90_000,
  } = {}) {
    this.maxEntries = maxEntries;
    this.maxAgeMs = maxAgeMs;
    this.cooldownMs = cooldownMs;
    this.engagedCooldownMs = engagedCooldownMs;
    this.minMessages = minMessages;
    this.windowMs = windowMs;
  }

  /** Append an observed message. Never triggers a model call. */
  record(groupId, { sender, content, hasImage, messageId, gesture = false }, now = Date.now()) {
    this.#sweepSignals(now);
    const entries = this.#buffers.get(groupId) ?? [];
    entries.push({ sender, content, hasImage, ...(gesture ? { gesture: true } : {}), at: now, ...(messageId ? { messageId } : {}) });
    this.#buffers.set(groupId, entries);
    this.#prune(groupId, now);

    const state = this.#state.get(groupId) ?? { lastReplyAt: null, pending: 0 };
    state.pending += 1;
    this.#state.set(groupId, state);
  }

  /** Recent messages, oldest first, excluding anything past the age limit. */
  recent(groupId, now = Date.now()) {
    this.#prune(groupId, now);
    return [...(this.#buffers.get(groupId) ?? [])];
  }

  #sceneEntries(groupId, now, excludeId, cursor, turn) {
    const all = this.recent(groupId, now);
    const end = cursor === undefined ? all.length : all.indexOf(cursor) + 1;
    return all.filter((e, i) => (i < end || (turn && e.backgroundFor === turn.seq))
      && (!excludeId || e.messageId !== excludeId));
  }

  /** 同 render 的游标、排除与有效期。只读原始正文，不把昵称、手势或占位符当安全依据。 */
  safetyText(groupId, now = Date.now(), excludeId = null, cursor = undefined, currentContent = '', turn = null) {
    const background = this.#sceneEntries(groupId, now, excludeId, cursor, turn).filter(e => !e.gesture);
    // qq.cleanInboundText 会保留带标签的大表情，也可能与附件占位或真实正文相邻。
    // 当前请求和背景用同一规则，不能让标签中的「开玩笑」冲掉正文里的严重信号。
    return [currentContent, ...background.map(e => e.content)]
      .map(stripSafetyPlaceholders)
      .filter(Boolean).join('\n');
  }

  /** Render the buffer as a prompt block, or '' when there is nothing to say. */
  render(groupId, now = Date.now(), excludeId = null, cursor = undefined, turn = null) {
    const entries = this.#sceneEntries(groupId, now, excludeId, cursor, turn);
    if (entries.length === 0) return '';
    return ['最近群里的消息（供你参考，不必逐条回应）：', ...entries.map(renderEntry)].join('\n');
  }

  /**
   * Whether a reply is allowed right now.
   *
   * @param {object} [options]
   * @param {boolean} [options.skipMinMessages] the message is aimed at the bot,
   *   so chatter volume is irrelevant.
   * @param {number} [options.cooldownMs] gap to enforce; callers pass the short
   *   engaged gap whenever a conversation is underway.
   */
  shouldSelfReply(groupId, now = Date.now(), { skipMinMessages = false, cooldownMs } = {}) {
    const state = this.#state.get(groupId);
    if (!state) return false;
    if (!skipMinMessages && state.pending < this.minMessages) return false;
    // `null` means the bot has never spoken here, so no cooldown applies. A
    // numeric sentinel would be ambiguous with a genuine timestamp of 0.
    const last = state.lastAttemptAt ?? state.lastReplyAt;
    if (last === null) return true;
    return now - last >= (cooldownMs ?? this.cooldownMs);
  }

  /**
   * Record that the bot just spoke, resetting the gates and opening the
   * conversation window. Every reply refreshes it, so an ongoing exchange keeps
   * itself open and lapses `windowMs` after the last thing the bot said.
   */
  noteAttempt(groupId, now = Date.now()) {
    const state = this.#state.get(groupId);
    if (state) Object.assign(state, { lastAttemptAt: now, pending: 0 });
  }

  // Only consume entries visible to this turn. An evicted cursor or an
  // already consumed cursor cannot authorize deleting newer arrivals.
  cursor(groupId) {
    return this.#buffers.get(groupId)?.at(-1) ?? null;
  }

  noteReply(groupId, now = Date.now(), cursor = undefined, members = []) {
    let pending = 0;
    if (cursor !== undefined) {
      const entries = this.#buffers.get(groupId) ?? [];
      const consumed = new Set(members.map(s => s.id));
      const rest = entries.slice(entries.indexOf(cursor) + 1).filter(e => !consumed.has(e.messageId));
      this.#buffers.set(groupId, rest);
      pending = rest.length;
    }
    this.#state.set(groupId, { lastReplyAt: now, pending });
    this.#windowUntil.set(groupId, now + this.windowMs);
  }

  /** Whether the bot spoke recently enough that a follow-up is likely aimed at it. */
  isWindowOpen(groupId, now = Date.now()) {
    const until = this.#windowUntil.get(groupId);
    return until !== undefined && now < until;
  }

  /**
   * Drop the buffered messages for a group.
   *
   * Called once a reply has folded them into that session's history: keeping
   * them would re-send the same context on every later turn.
   */
  clear(groupId) {
    this.#buffers.delete(groupId);
  }

  /** Diagnostics for the log line. */
  stats(groupId) {
    const state = this.#state.get(groupId);
    return {
      buffered: (this.#buffers.get(groupId) ?? []).length,
      pending: state?.pending ?? 0,
      lastReplyAt: state?.lastReplyAt ?? null,
    };
  }

  /**
   * Every group the bot has heard from.
   *
   * Cold-warmer scheduling needs this: a group it has never seen is one it is
   * not in, so there is nothing to warm.
   */
  knownGroups() {
    return [...new Set([...this.#buffers.keys(), ...this.#state.keys()])];
  }

  /** Timestamp of the newest observed message, or null if none is buffered. */
  lastActivityAt(groupId) {
    const entries = this.#buffers.get(groupId);
    return entries && entries.length > 0 ? entries[entries.length - 1].at : null;
  }

  #prune(groupId, now) {
    const entries = this.#buffers.get(groupId);
    if (!entries) return;
    const fresh = entries.filter((e) => now - e.at <= this.maxAgeMs);
    this.#buffers.set(groupId, fresh.slice(-this.maxEntries));
  }
}

/** Sentinel the model returns when it would rather stay quiet. */
export const SILENT_TOKEN = '[跳过]';

/**
 * Find the first configured keyword present in a message.
 *
 * A direct reference to the character ("当前角色", "技能") is a much stronger
 * signal of intent than raw chatter volume, so it is allowed to skip the
 * message-count gate that a quiet group would otherwise never clear.
 *
 * @returns {string|null} the matched keyword, for logging, or null.
 */
export function matchesKeywords(text, keywords) {
  if (typeof text !== 'string' || text === '') return null;
  if (!Array.isArray(keywords) || keywords.length === 0) return null;
  const haystack = text.toLowerCase();
  for (const keyword of keywords) {
    if (typeof keyword !== 'string' || keyword === '') continue;
    if (haystack.includes(keyword.toLowerCase())) return keyword;
  }
  return null;
}

/**
 * Whether a reply should be suppressed because the model chose silence.
 *
 * Only ever applied to self-initiated replies: an explicit @ always deserves an
 * answer, even a short one.
 */
export function isSilentReply(text) {
  return typeof text === 'string' && text.trim().replace(/[。.!！]/g, '') === SILENT_TOKEN;
}
