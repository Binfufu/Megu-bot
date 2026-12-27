/**
 * **群聊锚点第一版闸门**(2026-12-09)。
 *
 * 两层判据,缺一不可:
 *  ① **纯逻辑单测**(`src/group-anchor.js`):判定顺序、截止序号、幂等、代际、来源标签形状;
 *  ② **端到端探针**(`scripts/probe-group-anchor.mjs`):真实 `main()` → 选择器 → 真 own/LLM 请求
 *     序列化,逐张断言图指纹与图旁标签。**只测纯函数 / grep 源码 / 手写期望请求都不算通过。**
 *
 * 探针只用原创合成文本与合成图(`group-anchor-fixture.mjs`),不读真实聊天/日志/图片。
 */
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  ANCHOR_SOURCE_LABEL, createGroupAnchor, hasContinuationRef, imageQuestion, renderImageLabel,
} from '../src/group-anchor.js';
import { TURN_CASES } from './probe-group-anchor.mjs';
import { GroupContext } from '../src/group-context.js';
import { fetchImageBlock } from '../src/images.js';

const SCOPE = 'bot::group::g-unit';

function msg(over = {}) {
  return {
    scene: 'group', targetId: 'g-unit', messageId: 'm1', senderId: 'u-a', senderName: '甲',
    content: '', images: [], isMention: false, replyToMessageId: null, mentions: [], ...over,
  };
}

function image(name) {
  return { url: `https://isolated-qq-cdn.invalid/${name}.png`, mimeType: 'image/png', filename: `${name}.png`, size: 64 };
}

const cases = [];
const test = (name, fn) => cases.push([name, fn]);

test('拆分认人：只取紧邻、同人、同群的一张有效图，竞争时不猜', () => {
  const run = (content, { prev = {}, scope = SCOPE, gap = 1, delay = 0, retire = false,
    competition = false, ask = {}, answered = false } = {}) => {
    let time = 100;
    const anchor = createGroupAnchor({ now: () => time, sameExchangeWindowMs: 50 });
    if (competition) anchor.note(scope, msg({ messageId: 'other', images: [image('B')] }), 1);
    anchor.note(scope, msg({ messageId: 'photo', images: [image('A')], ...prev }), 2);
    if (retire) anchor.retire(scope, 'u-a');
    if (answered) anchor.markAnswered(scope, 'photo');
    if (gap > 1) anchor.note(scope, msg({ messageId: 'else', senderId: 'b', content: '换个话题' }), 3);
    const trigger = msg({ content, isMention: true, ...ask });
    anchor.note(SCOPE, trigger, 2 + gap);
    time += delay;
    return anchor.select({ scope: SCOPE, trigger, anchorSeq: 2 + gap });
  };
  for (const line of ['这是谁', '这谁啊？', '这位是谁', '图里是谁', '这个人是谁呀', '这是什么角色', '这张图里的人是谁？']) {
    const out = run(line);
    assert.equal(out.evidence, 'same_exchange', line);
    assert.deepEqual(out.selectedMedia.map(m => [m.messageId, m.sourceKind]), [['photo', 'same']]);
  }
  for (const line of ['谁', '这是谁的', '这是谁发的', '这是谁，明天什么时候出发？', '你是谁']) {
    assert.equal(run(line).selectedMedia.length, 0, line);
  }
  for (const options of [{ prev: { senderId: 'b' } }, { prev: { mentionsOthers: true } },
    { prev: { replyToMessageId: 'redirect' } }, { prev: { images: [image('B'), image('A')] } },
    { competition: true }, { delay: 51 }, { delay: -1 }, { gap: 2, answered: true }, { retire: true },
    { ask: { isMention: false } }, { scope: 'another' }, { ask: { replyToMessageId: 'missing' } }]) {
    assert.equal(run('这个人是谁', options).selectedMedia.length, 0, JSON.stringify(options));
  }
  assert.equal(run('这是谁', { competition: true }).disposition, 'clarify');
  assert.equal(run('这是谁', { ask: { images: [image('B')] } }).selectedMedia[0].sourceKind, 'own');
});

test('空叫与拆句共用原快照，拒绝跨实例、重复、非正文和冻结后成员', () => {
  const anchor = createGroupAnchor();
  const ctx = new GroupContext({});
  const other = 'another::group::g-unit';
  const speaker = { senderId: 'u-b', senderName: '乙' };
  const trigger = msg({ ...speaker, messageId: 'ask', isMention: true });
  const note = (id, content, seq, extra = {}, scope = SCOPE) =>
    anchor.note(scope, msg({ ...speaker, messageId: id, content, ...extra }), seq);
  anchor.note(SCOPE, msg({ messageId: 'pic', images: [image('A')] }), 1);
  anchor.note(other, msg({ messageId: 'pic', images: [image('B')] }), 1);
  note('comment', '背景怎么这么暗', 2);
  const turn = ctx.begin('g-unit', 'u-b', true, 'ask', anchor.note(SCOPE, trigger, 3));
  turn.timer = true;
  const ask = msg({ ...speaker, content: '这是谁', messageId: 'who' });
  assert.equal(ctx.route(ask, [], null), 'follow');
  ctx.merge(turn, ask, anchor.note(other, ask, 4));
  ctx.merge(turn, ask, note('who', '这是谁', 4, { mentionsOthers: true }, 'elsewhere'));
  assert.equal(turn.members.length, 1);
  const current = anchor.note(SCOPE, ask, 4);
  ctx.merge(turn, ask, current);
  ctx.merge(turn, ask, current);
  const request = ctx.freeze(turn, trigger);
  assert.equal(request.content, '这是谁');
  assert.equal(request.messageId, 'ask');
  assert.equal(turn.anchorSeq, 3);
  assert.ok(Object.isFrozen(turn.members));
  const late = note('late', '你看得见吗', 5);
  ctx.merge(turn, msg({ ...speaker, messageId: 'late' }), late);
  assert.deepEqual(turn.members.map(s => s.id), ['ask', 'who']);
  const selected = anchor.select({ scope: SCOPE, trigger, members: turn.members, anchorSeq: turn.anchorSeq });
  assert.equal(selected.speakerId, 'u-b');
  assert.equal(selected.selectedMedia[0].image.filename, 'A.png');
  assert.equal(selected.selectedMedia[0].sourceKind, 'discussion');
  assert.equal(anchor.select({ scope: other, trigger, members: turn.members, anchorSeq: 3 }).selectedMedia.length, 0);
  const follow = msg({ ...speaker, messageId: late.id, content: late.text });
  const next = () => anchor.select({ scope: SCOPE, trigger: follow, anchorSeq: 5 });
  assert.equal(next().selectedMedia.length, 0);
  anchor.markDelivered(SCOPE, selected, { sources: ['discussion'] }, turn.members);
  assert.equal(next().selectedMedia[0].sourceKind, 'discussion');
  const owner = msg({ messageId: 'owner', content: '这个呢' });
  anchor.note(SCOPE, owner, 6);
  assert.equal(anchor.select({ scope: SCOPE, trigger: owner, anchorSeq: 6 }).selectedMedia.length, 0);
  turn.finish();
});

test('认人后的图片续接须有可靠身份和实发，不把两个空身份当成同一人', () => {
  for (const senderId of ['u-a', null, '', '  ']) {
    const anchor = createGroupAnchor();
    const upload = msg({ senderId, messageId: 'pic', images: [image('A')] });
    const ask = msg({ senderId, messageId: 'who', content: '这是谁', isMention: true });
    const trigger = msg({ senderId, messageId: 'again', content: '这个呢', isMention: true });
    anchor.note(SCOPE, upload, 1);
    anchor.note(SCOPE, ask, 2);
    anchor.note(SCOPE, trigger, 3);
    const pick = () => anchor.select({ scope: SCOPE, trigger, anchorSeq: 3 }).selectedMedia;
    assert.equal(pick().length, 0);
    anchor.markAnswered(SCOPE, 'pic', 'who');
    assert.equal(pick().length, senderId === 'u-a' ? 1 : 0);
    const simple = createGroupAnchor();
    simple.note(SCOPE, upload, 1);
    simple.markAnswered(SCOPE, 'pic');
    simple.note(SCOPE, trigger, 2);
    assert.equal(simple.select({ scope: SCOPE, trigger, anchorSeq: 2 }).selectedMedia.length, senderId === 'u-a' ? 1 : 0);
  }
});

test('钟点自纠：仅原答人可在原窗口内替换已答时间', () => {
  const scenario = (ack = '收到', answer = '六点') => {
    const ctx = new GroupContext({ windowMs: 100 });
    const start = Date.now() - 30;
    ctx.invite('g-unit', 'u-a', '你几点到？', start + 1);
    assert.equal(ctx.route(msg({ content: answer }), [], null, start + 2), 'follow');
    const turn = ctx.begin('g-unit', 'u-a', true, 'm1');
    if (ack) {
      ctx.delivered(turn, null, 'u-a', ack);
      turn.finish();
    }
    const route = (content, senderId = 'u-a', now = 40) =>
      ctx.route(msg({ content, senderId, messageId: 'm2' }), [], null, start + now);
    return { ctx, turn, route };
  };
  for (const line of ['哦不对，七点', '不对，是七点', '说错了，八点', '改到七点', '改到19:05']) {
    assert.equal(scenario().route(line), 'follow', line);
    assert.equal(scenario(null).route(line), 'follow', line);
  }
  for (const line of ['对了，七点', '今天风好大', '哦不对，他说的是七点', '哦不对，25点', '改到六点', '改到七点开会']) {
    assert.notEqual(scenario().route(line), 'follow', line);
  }
  assert.notEqual(scenario().route('哦不对，七点', 'u-b'), 'follow');
  assert.notEqual(scenario().route('哦不对，七点', 'u-a', 101), 'follow');
  assert.notEqual(scenario('再选个颜色？').route('改到七点'), 'follow');
  assert.notEqual(scenario('收到', '不知道').route('改到七点'), 'follow');
  const failed = scenario(null);
  failed.turn.finish();
  assert.notEqual(failed.route('改到七点'), 'follow');
  assert.equal(failed.route('七点'), 'follow');
  const stopped = scenario(null);
  stopped.ctx.leave('g-unit', 'u-a');
  stopped.ctx.delivered(stopped.turn, null, 'u-a', '收到');
  assert.notEqual(stopped.route('哦不对，七点'), 'follow');
});

test('收尾重开：本人紧接确认后明确提问，不能跨人、跨群、过期或复用', () => {
  function closed(end = '行', prompt = '方案定好了') {
    const ctx = new GroupContext({ windowMs: 100 });
    ctx.invite('g-unit', 'u-a', prompt, 1);
    const route = (content, over = {}, now = 10) => ctx.route(msg({ content, ...over }), [], null, now);
    assert.equal(route(end, {}, 5), 'close');
    ctx.leave('g-unit', 'u-a', { closingText: end, now: 5 });
    return route;
  }
  const request = '对了你帮我查下快递到哪了';
  for (const line of [request, '对了A方案的预算是多少']) {
    const route = closed('嗯嗯');
    assert.equal(route(line), 'follow', line);
    assert.notEqual(route(line), 'follow');
  }
  for (const line of ['今天风好大', '我觉得还行', '对了 今天风好大', '对了，大家几点到？',
    '对了帮我查一下', '对了你帮我查的快递到了', '对了帮我查包裹的人来了',
    '对了他说预算是多少', '对了，我想知道', '对了你帮我查过了', '我先去忙']) {
    const route = closed();
    assert.notEqual(route(line), 'follow', line);
    assert.notEqual(route(request), 'follow');
  }
  assert.notEqual(closed()(request, { senderId: 'u-b' }), 'follow');
  assert.notEqual(closed()(request, { targetId: 'elsewhere' }), 'follow');
  assert.notEqual(closed()(request, {}, 101), 'follow');
  assert.notEqual(closed('我先去忙')(request), 'follow');
  assert.notEqual(closed('不用回了')(request), 'follow');
  assert.notEqual(closed('行', '还要看图吗？')(request), 'follow');
  assert.equal(closed()(request, { replyToMessageId: 'foreign' }), 'other');
});

test('城市问句：限有宾语的直接询问，短答不跨人或覆盖选择题', () => {
  const route = (prompt, content, senderId = 'u-a') => {
    const ctx = new GroupContext();
    ctx.invite('g-unit', 'u-a', prompt, 1);
    return ctx.route(msg({ content, senderId }), [], null, 2);
  };
  for (const q of ['在哪个城市呀？', '你住在哪座城市？', '哪座城市？']) {
    assert.equal(route(q, '杭州'), 'follow');
    assert.notEqual(route(q, '杭州', 'u-b'), 'follow');
    for (const line of ['今天风好大', '他说杭州', '下雨了', '校队报名', '操场施工', '吃饭', '我在看书', '加班', '午睡', '打球']) {
      assert.notEqual(route(q, line), 'follow', line);
    }
  }
  for (const q of ['选哪个？', '你定哪家餐厅？', '在哪个城市呀', '他说你在哪个城市？', '哪天有空？']) {
    assert.notEqual(route(q, '杭州'), 'follow', q);
  }
  assert.equal(route('蓝色还是绿色，你选哪个？', '蓝色'), 'follow');
});

test('开学手续：只继承同一人相邻的办事语境，报名短答不能泛化成公告', () => {
  function route(previous, prompt, content = '校队报名', who = 'u-a', at = 2) {
    const ctx = new GroupContext({ windowMs: 100 });
    if (previous) ctx.invite('g-unit', who, previous, 1);
    ctx.invite('g-unit', 'u-a', prompt, at);
    return ctx.route(msg({ content }), [], null, at + 1);
  }
  const prep = '开学要办的事有好几项，你已经领了教材';
  const ask = '你还缺什么？';
  assert.equal(route(prep, ask), 'follow');
  assert.equal(route(null, '开学大家还缺什么手续没办？'), 'follow');
  for (const prompt of ['你还缺什么食材？', '你手头还缺什么？', '作业你还缺什么没交？']) {
    assert.notEqual(route(prep, prompt), 'follow');
  }
  assert.notEqual(route('开学天气好', ask), 'follow');
  assert.notEqual(route(prep, ask, '校队招募'), 'follow');
  assert.notEqual(route(prep, ask, '校队报名', 'u-b'), 'follow');
  assert.notEqual(route(prep, ask, '校队报名', 'u-a', 101), 'follow');
});

test('纯告别结束本人的对话或引用，不认领旁人的引用', () => {
  for (const content of ['我先去忙', '我先去忙了', '先去忙', '先去忙了', '我先去忙。', '先去忙啦～', '我先去忙，拜拜']) {
    const ctx = new GroupContext();
    const route = replyToMessageId => ctx.route(msg({ content, replyToMessageId }), [], 'out', 2);
    assert.equal(route('out'), 'close', content);
    assert.equal(route('someone-else'), 'other', content);
    assert.equal(route(null), 'quiet', content);
    ctx.invite('g-unit', 'u-a', '你选哪种颜色？', 1);
    assert.equal(route(null), 'close', content);
  }
});

test('带请求、疑问、纠正或转述不算告别，短答仍能引用', () => {
  for (const content of [
    '我先去忙，晚点你再提醒我', '我先去忙了，不过预算多少？', '我先去忙吗？',
    '不是忙，是去开会', '他说我先去忙', '我先去忙，拜拜，记得发清单',
    '去爬山', '南站临时关闭', '校队报名', '操场施工',
  ]) {
    const ctx = new GroupContext();
    assert.equal(ctx.closing(content), false, content);
    assert.equal(ctx.route(msg({ content, replyToMessageId: 'out' }), [], 'out', 2), 'quote', content);
    ctx.invite('g-unit', 'u-a', '你选哪种颜色？', 1);
    assert.notEqual(ctx.route(msg({ content }), [], 'out', 2), 'close', content);
  }
});

test('旧提问被确认后，重新追问、改口和他人补答仍可引用原回执', () => {
  const ctx = new GroupContext();
  ctx.invite('g-unit', 'u-a', '开场是几点？', 1);
  assert.equal(ctx.route(msg({ content: '四点' }), [], 'ask', 2), 'follow');
  ctx.invite('g-unit', 'u-a', '好', 3);
  for (const [senderId, content] of [['u-a', '四点那场还办吗？'], ['u-a', '刚说错了，五点'], ['u-b', '我这边是四点']]) {
    assert.equal(ctx.route(msg({ senderId, content, replyToMessageId: 'ask' }), [], 'ask', 4), 'quote');
  }
});

test('问答边界、退场和操作反馈', () => {
  const ctx = new GroupContext();
  for (const [prompt, positive, negative] of [
    ['你明天有空吗？', ['有啊', '没有，改天吧'], ['方便', '图书馆下午开放']],
    ['你报名了吗？', ['报了报了', '报名了'], ['跑了跑了', '有啊']],
    ['周末方便去吗？', ['方便', '不方便'], ['有空', '明天有通知']],
    ['计划可行不可行？', ['👌'], ['篮球赛明天开始']],
    ['今天怎么没去？', ['临时加班，走不开了'], ['刚才散会，大家回家吧', '老师通知，明天停课']],
    ['你觉得效果咋样？', ['挺好，值得再来'], ['小王，集合了']],
    ['你最近有什么打算？', ['想先把驾照考了'], ['车站临时关闭']],
    ['今天来了多少人？', ['十二个'], ['十二个小时']],
    ['先重启设备试试。', ['重启了还是连不上', '重启了，可以了'], ['开学了还是忙', '搬家了，可以了']],
    ['你想吃什么？', ['番茄面'], ['校队报名', '体育馆临时关闭']],
    ['准备参加什么活动？', ['校队报名'], ['体育馆临时关闭']],
    ['为什么没赶上车？', ['车站临时关闭'], ['大家明天开会']],
    ['你后来怎么处理的？', ['改签了'], ['刚才下雨了']],
    ['我打算开车去郊区，从哪里走？', ['西站临时关闭'], ['社团报名']],
    ['你那边路况怎样？', ['西站临时关闭'], ['体育部报名']],
    ['柜子挪进卧室从哪里走合适？', [], ['西站临时关闭']],
    ['这周排了两场训练，你还缺什么？', ['社团报名'], ['西站临时关闭']],
    ['准备晚餐还缺什么食材？', [], ['社团报名']],
    ['为什么喜欢这个导演？', [], ['体育馆今天闭馆']],
    ['你怎么处理的？', ['换了'], ['下雨了', '开会了']],
    ['今天有时间吗？', ['有'], ['有，小王你先去', '有，明天停水']],
    ['喝红茶还是乌龙？', ['红茶。', '乌龙吧', '后者'], ['红茶店涨价', '小齐你喝红茶吗？']],
    ['要原味、抹茶还是巧克力？', ['抹茶就好。'], ['食堂临时封闭']],
    ['你想吃什么？', ['番茄面', '不知道'], ['东门临时封闭', '老王你到了吗？', '各位还来吗？']],
    ['什么时候回来？', ['周五晚上', '明早六点半', '18:40'], ['周三停水', '27:88']],
    ['要多少箱？', ['五箱', '不知道'], ['五分钟后集合', '五盒', '六台']],
    ['怎么提示的？', ['磁盘不可用'], ['东站关闭', '体育馆闭馆']],
    ['需要什么？', ['防水帆布'], ['校车晚点', '小陆，今晚你还去吗？']],
    ['先检查插头。', ['重启以后还是老样子', '刚换完线，现在连灯都不亮了'], ['现在开始上课']],
  ]) {
    for (const content of [...positive, ...negative]) {
      ctx.invite('g-unit', 'u-a', prompt, 1);
      assert.equal(ctx.route(msg({ content }), undefined, null, 2) === 'follow', positive.includes(content), content);
    }
  }
  for (const text of ['我去试试。', '已经弄好了。', '先不聊这个', '搞定了，谢谢']) assert.ok(ctx.closing(text));
  assert.ok(!ctx.closing('谢谢，不过还有个问题。'));
});

test('弱提示作用域：只对已送达的问题/请求生效，新话题不借因果尾句续接', () => {
  const floor = (prompt, content, sender = 'u-a') => {
    const ctx = new GroupContext();
    ctx.invite('g-unit', sender, prompt, 1);
    return ctx.route(msg({ content, senderId: sender }), undefined, null, 2) === 'follow';
  };
  // 目的地问句 + 场馆关闭是合理答案；问路问句下同一句不借场馆通知蒙混。
  assert.equal(floor('周末在学校的打算去哪吃饭？', '食堂周末不开了'), true);
  assert.equal(floor('今晚去哪自习好？', '图书馆今晚闭馆'), true);
  assert.equal(floor('这套沙发从客厅挪到阳台，从哪里走不挡路？', '南站临时关闭'), false);
  // 邀请式是非问：去不了/没空算答复。
  assert.equal(floor('周末出来玩不？', '栓Q了真去不了'), true);
  // 为什么 + 单句原因。
  assert.equal(floor('你今天为什么没来？', '堵车了'), true);
  // 陈述/确认句后，同一人的“因果尾句”不是答复。
  assert.equal(floor('这个真不好选', '今天下雨了，但是我没带伞'), false);
  assert.equal(floor('好吧', '窗外雨停了，但是风更大了'), false);
  // 请求/动作反馈仍要保留。
  assert.equal(floor('先看看接线。', '照着做了一遍，声音反而更大了'), true);
  assert.equal(floor('记得保存。', '导出之后还是一片空白'), true);
  assert.equal(floor('嗯，知道了', '我试了一个新办法，还是不行'), true);
  // 偏好问句不借无关陈述/场馆信息。
  assert.equal(floor('你喜欢猫还是狗？', '图书馆今晚闭馆'), false);
  assert.equal(floor('今晚番茄炒蛋，你还缺什么食材？', '校队报名'), false);
});

test('弱提示消费、退场与插入后回题', () => {
  const consumed = new GroupContext();
  consumed.invite('g-unit', 'u-a', '你吃了吗？', 1);
  assert.equal(consumed.route(msg({ content: '吃了' }), undefined, null, 2), 'follow');
  assert.notEqual(consumed.route(msg({ content: '吃了' }), undefined, null, 3), 'follow');

  const departed = new GroupContext();
  departed.invite('g-unit', 'u-a', '你明天有空吗？', 1);
  departed.leave('g-unit', 'u-a');
  assert.notEqual(departed.route(msg({ content: '有' }), undefined, null, 2), 'follow');

  const interleaved = new GroupContext();
  interleaved.invite('g-unit', 'u-a', '你明天有空吗？', 1);
  interleaved.invite('g-unit', 'u-b', '我先看看。', 2);
  assert.equal(interleaved.route(msg({ content: '有' }), undefined, null, 3), 'follow');

  const repeated = new GroupContext();
  repeated.invite('g-unit', 'u-a', '先重启路由器。', 1);
  assert.equal(repeated.route(msg({ content: '重启了，可以了' }), undefined, null, 2), 'follow');
  assert.notEqual(repeated.route(msg({ content: '重启了，可以了' }), undefined, null, 3), 'follow');
});

test('返修:拒绝只在邀请语境,原因/场馆/操作反馈各有边界', () => {
  const floor = (prompt, content, sender = 'u-a') => {
    const ctx = new GroupContext();
    ctx.invite('g-unit', sender, prompt, 1);
    return ctx.route(msg({ content, senderId: sender }), undefined, null, 2) === 'follow';
  };
  // 普通是非问不再借“去不了/没空”获得资格；原因句不能只看句尾“了”。
  assert.equal(floor('你喜欢这个配色吗？', '没空'), false);
  assert.equal(floor('设备已经断电了吗？', '去不了'), false);
  assert.equal(floor('你为什么喜欢这部电影？', '校车到站了'), false);
  assert.equal(floor('为什么选蓝色？', '明天放假了'), false);
  // 场馆状态不能对所有“去哪”放行：车站关闭不是晚饭地点。
  assert.equal(floor('你去哪吃晚饭？', '南站临时关闭'), false);
  // 邀请、原因、未列举动作的操作反馈仍要接。
  assert.equal(floor('周末要一起去郊游吗？', '去不了'), true);
  assert.equal(floor('你为什么没赶上？', '堵车了'), true);
  assert.equal(floor('请把电源拔掉再插回去', '拔了，但是灯还不亮'), true);
  assert.equal(floor('把红线拔下来再插回去', '拔了，但是灯还不亮'), true);
  assert.equal(floor('你周末有时间吗？', '有啊'), true);
  // 公共通知/天气句不得冒充操作报告（“开学”不撞“开”）。
  assert.equal(floor('我知道了', '学校开学了，但是天气还热'), false);
  assert.equal(floor('先重启电脑', '今天降温了，但是我没带外套'), false);
  // 既有正例保持。
  assert.equal(floor('周末在学校的打算去哪吃饭？', '食堂周末不开了'), true);
  assert.equal(floor('今晚去哪自习好？', '图书馆今晚闭馆'), true);
  assert.equal(floor('你喜欢猫还是狗？', '图书馆今晚闭馆'), false);
  assert.equal(floor('这套沙发从客厅挪到阳台，从哪里走不挡路？', '南站临时关闭'), false);
});

test('返修:只有受话人那一轮消费依据,重复报告去重而进展/纠正放行', () => {
  const direct = new GroupContext();
  direct.invite('g-unit', 'u-a', '你明天有空吗？', 1);
  assert.equal(direct.route(msg({ content: '有啊' }), undefined, null, 2), 'follow');
  assert.notEqual(direct.route(msg({ content: '有啊' }), undefined, null, 3), 'follow');

  // 第三人自己的直连轮还在生成（未送达）时，不得清掉原受话人的问题依据。
  const live = new GroupContext();
  live.invite('g-unit', 'u-a', '你明天有空吗？', 1);
  const third = live.begin('g-unit', 'u-b', true);
  live.route(msg({ content: '再说详细点', senderId: 'u-b' }), undefined, null, 2);
  assert.equal(live.route(msg({ content: '有啊' }), undefined, null, 3), 'follow');
  third.finish();

  const expired = new GroupContext();
  expired.invite('g-unit', 'u-a', '你明天有空吗？', 1);
  assert.notEqual(expired.route(msg({ content: '有啊' }), undefined, null, 1 + expired.windowMs), 'follow');

  const gone = new GroupContext();
  gone.invite('g-unit', 'u-a', '你明天有空吗？', 1);
  gone.leave('g-unit', 'u-a');
  assert.notEqual(gone.route(msg({ content: '有啊' }), undefined, null, 2), 'follow');

  const quoted = new GroupContext();
  quoted.invite('g-unit', 'u-a', '你明天有空吗？', 1);
  assert.equal(quoted.route(msg({ content: '有啊', replyToMessageId: 'out-1' }), undefined, 'out-1', 2), 'quote');

  // 乙已经被答过（送达），甲再回来答自己的旧问题仍成立。
  const delivered = new GroupContext();
  delivered.invite('g-unit', 'u-a', '你明天有空吗？', 1);
  delivered.invite('g-unit', 'u-b', '好，我记下了。', 2);
  assert.equal(delivered.route(msg({ content: '有啊' }), undefined, null, 3), 'follow');

  const reports = new GroupContext();
  reports.invite('g-unit', 'u-a', '先重启一下', 1);
  assert.equal(reports.route(msg({ content: '重启了，但是还是不行' }), undefined, null, 2), 'follow');
  assert.notEqual(reports.route(msg({ content: '重启了，但是还是不行' }), undefined, null, 3), 'follow');
  assert.equal(reports.route(msg({ content: '现在能连了' }), undefined, null, 4), 'follow');

  const correction = new GroupContext();
  correction.invite('g-unit', 'u-a', '先重启一下', 1);
  assert.equal(correction.route(msg({ content: '重启了，但是还是不行' }), undefined, null, 2), 'follow');
  assert.equal(correction.route(msg({ content: '刚才说错了，是电源没插' }), undefined, null, 3), 'follow');
});

test('分段问题只消费已送达片段，旧题按人过期、取消、消费', () => {
  const ctx = new GroupContext();
  const turn = ctx.begin('g-unit', 'u-a');
  const ask = () => ctx.route(msg({ content: '松木' }));
  ctx.delivered(turn, null, 'u-a', '雕刻松木');
  assert.notEqual(ask(), 'follow');
  ctx.delivered(turn, null, 'u-a', '还是榉木？');
  turn.finish();
  ctx.invite('g-unit', 'b', '选冷水还是热水？');
  assert.equal(ask(), 'follow');
  assert.notEqual(ask(), 'follow');
  ctx.invite('g-unit', 'u-a', '松木还是榉木？', 1);
  ctx.invite('g-unit', 'b', '晴还是雨？', 2);
  assert.notEqual(ctx.route(msg({ content: '松木' }), undefined, null, 1 + ctx.windowMs), 'follow');
  ctx.leave('g-unit', 'u-a');
  assert.notEqual(ctx.route(msg({ content: '松木' }), undefined, null, 3), 'follow');
});

test('R3:弱续接入口在途重复只放行一次;失败/取消/新指令后同句可再用', () => {
  // 首次生成在途：不同入站 ID 的同一句报告只进一次模型。
  const variant = (prompt, text) => {
    const ctx = new GroupContext();
    ctx.invite('g-unit', 'u-a', prompt, 1);
    const live = ctx.begin('g-unit', 'u-a', true);
    const first = ctx.route(msg({ content: text }), undefined, null, 2);
    const dup = ctx.route(msg({ content: text }), undefined, null, 3);
    live.finish();
    return [first, dup];
  };
  for (const [prompt, text] of [
    ['先重启一下', '我试了，但是还是不行'],
    ['先重启一下', '我已经试过了'],
    ['把线接好', '还是不行'],
    ['重启了，但是还是不行', '重启了，但是还是不行'],
  ]) {
    const [first, dup] = variant(prompt, text);
    assert.equal(first, 'follow', text);
    assert.notEqual(dup, 'follow', text);
  }
  // 在途时合法：不同进展与纠正、不同人、明确新请求。
  const progress = new GroupContext();
  progress.invite('g-unit', 'u-a', '先重启一下', 1);
  const liveProgress = progress.begin('g-unit', 'u-a', true);
  assert.equal(progress.route(msg({ content: '我试了，但是还是不行' }), undefined, null, 2), 'follow');
  assert.equal(progress.route(msg({ content: '现在能连了' }), undefined, null, 3), 'follow');
  liveProgress.finish();
  const correction = new GroupContext();
  correction.invite('g-unit', 'u-a', '先重启一下', 1);
  const liveFix = correction.begin('g-unit', 'u-a', true);
  assert.equal(correction.route(msg({ content: '我试了，但是还是不行' }), undefined, null, 2), 'follow');
  assert.equal(correction.route(msg({ content: '刚才说错了，是电源没插' }), undefined, null, 3), 'follow');
  liveFix.finish();
  const other = new GroupContext();
  other.invite('g-unit', 'u-a', '先重启一下', 1);
  const liveOther = other.begin('g-unit', 'u-a', true);
  other.route(msg({ content: '我试了，但是还是不行' }), undefined, null, 2);
  assert.notEqual(other.route(msg({ content: '我试了，但是还是不行', senderId: 'u-b' }), undefined, null, 3), 'follow');
  liveOther.finish();
  // 超时/失败（无送达）后，同一句是合法重试。
  const retry = new GroupContext();
  retry.invite('g-unit', 'u-a', '先重启一下', 1);
  const timedOut = retry.begin('g-unit', 'u-a', true);
  assert.equal(retry.route(msg({ content: '我试了，但是还是不行' }), undefined, null, 2), 'follow');
  timedOut.finish();
  assert.equal(retry.route(msg({ content: '我试了，但是还是不行' }), undefined, null, 3), 'follow');
  // 取消后 floor 消失；新指令送达后同一句重新可用。
  const cancelled = { ctx: new GroupContext() };
  cancelled.ctx.invite('g-unit', 'u-a', '先重启一下', 1);
  const liveCancel = cancelled.ctx.begin('g-unit', 'u-a', true);
  cancelled.ctx.route(msg({ content: '我试了，但是还是不行' }), undefined, null, 2);
  cancelled.ctx.leave('g-unit', 'u-a');
  liveCancel.finish();
  assert.notEqual(cancelled.ctx.route(msg({ content: '我试了，但是还是不行' }), undefined, null, 3), 'follow');
  const refreshed = new GroupContext();
  refreshed.invite('g-unit', 'u-a', '先重启一下', 1);
  const liveRefresh = refreshed.begin('g-unit', 'u-a', true);
  refreshed.route(msg({ content: '我试了，但是还是不行' }), undefined, null, 2);
  liveRefresh.finish();
  refreshed.invite('g-unit', 'u-a', '那你再试一次。', 3);
  assert.equal(refreshed.route(msg({ content: '我试了，但是还是不行' }), undefined, null, 4), 'follow');
});

test('R3:progress 必须绑定动作结果,可能/能力等碰撞不接,真实状态变化要接', () => {
  const progress = (text) => {
    const ctx = new GroupContext();
    ctx.invite('g-unit', 'u-a', '先重启电脑', 1);
    assert.equal(ctx.route(msg({ content: '重启了，但是还是不行' }), undefined, null, 2), 'follow');
    return ctx.route(msg({ content: text }), undefined, null, 3) === 'follow';
  };
  for (const text of ['现在能连了', '已经能正常用了', '连上了', '可以连上了', '恢复正常了', '功能正常了']) {
    assert.equal(progress(text), true, text);
  }
  for (const text of ['明天可能下雨', '可能下雨了', '她能力很强', '明天可能降温了', '现在不能用了']) {
    assert.equal(progress(text), false, text);
  }
  const asked = new GroupContext();
  asked.invite('g-unit', 'u-a', '先重启电脑', 1);
  assert.equal(asked.route(msg({ content: '重启了，但是还是不行' }), undefined, null, 2), 'follow');
  // 否定结果不是进展（问句本身仍算追问，这里用陈述反例）。
  assert.notEqual(asked.route(msg({ content: '现在不能用了' }), undefined, null, 3), 'follow');
});

test('R3:未答题依据只被真实回答/相关操作消费,无关追问不消耗', () => {
  const follow = new GroupContext();
  follow.invite('g-unit', 'u-a', '你明天有空吗？', 1);
  assert.equal(follow.route(msg({ content: '再说详细点' }), undefined, null, 2), 'follow');
  assert.equal(follow.route(msg({ content: '有啊' }), undefined, null, 3), 'follow');
  assert.notEqual(follow.route(msg({ content: '有啊' }), undefined, null, 4), 'follow');
  // 第三人自己的直连追问仍不消耗原受话人的依据。
  const third = new GroupContext();
  third.invite('g-unit', 'u-a', '你明天有空吗？', 1);
  const liveThird = third.begin('g-unit', 'u-b', true);
  third.route(msg({ content: '再说详细点', senderId: 'u-b' }), undefined, null, 2);
  assert.equal(third.route(msg({ content: '有啊' }), undefined, null, 3), 'follow');
  liveThird.finish();
  // 不同人不能作答；过期不接；送达替换后原题槽仍在。
  const other = new GroupContext();
  other.invite('g-unit', 'u-a', '你明天有空吗？', 1);
  assert.notEqual(other.route(msg({ content: '有啊', senderId: 'u-b' }), undefined, null, 2), 'follow');
  const expired = new GroupContext();
  expired.invite('g-unit', 'u-a', '你明天有空吗？', 1);
  assert.notEqual(expired.route(msg({ content: '有啊' }), undefined, null, 1 + expired.windowMs), 'follow');
  const replaced = new GroupContext();
  replaced.invite('g-unit', 'u-a', '你明天有空吗？', 1);
  replaced.invite('g-unit', 'u-b', '好，我记下了。', 2);
  assert.equal(replaced.route(msg({ content: '有啊' }), undefined, null, 3), 'follow');
});

test('R3:原因短答按问句类型判定,时间/天气不排除真实原因;邀请不吃约等于/活动', () => {
  const floor = (prompt, content, sender = 'u-a') => {
    const ctx = new GroupContext();
    ctx.invite('g-unit', sender, prompt, 1);
    return ctx.route(msg({ content, senderId: sender }), undefined, null, 2) === 'follow';
  };
  // 缺席/延误问句：带时间前缀的事件、天气、调课都是真实原因。
  assert.equal(floor('你为什么没来上课？', '今天发烧了'), true);
  assert.equal(floor('为什么没去晨跑？', '下雨了'), true);
  assert.equal(floor('为什么晚点了？', '今天堵车了'), true);
  assert.equal(floor('你为什么没来？', '学校临时调课了'), true);
  assert.equal(floor('你为什么请假？', '感冒了'), true);
  // 偏好/选择问句：无关事件不是原因。
  assert.equal(floor('为什么喜欢这首歌？', '快递送来了'), false);
  assert.equal(floor('为什么选蓝色？', '明天放假了'), false);
  // 邀请判定按邀约动作，不看单字“约”“活动”。
  assert.equal(floor('这个数字是约等于三吗？', '去不了'), false);
  assert.equal(floor('你觉得这项活动的标志好看吗？', '没空'), false);
  assert.equal(floor('周末要一起去郊游吗？', '去不了'), true);
  assert.equal(floor('明天一起去看电影吗？', '我有事去不了'), true);
  // 既有反例保持：指令后天气陈述不是操作报告。
  assert.equal(floor('先重启电脑', '今天降温了，但是我没带外套'), false);
});

test('R4:未答题、操作反馈与在途去重分离', () => {
  const route = (ctx, content, sender = 'u-a', now = 2, group = 'g-unit') => ctx.route(
    msg({ content, senderId: sender, targetId: group }), undefined, null, now);
  // 普通回答/一般追问不产生操作依据：晚饭做好了、新店开业成功了不是进展。
  const answered = new GroupContext();
  answered.invite('g-unit', 'u-a', '你明天有空吗？', 1);
  assert.equal(route(answered, '有啊'), 'follow');
  assert.notEqual(route(answered, '晚饭做好了', 'u-a', 3), 'follow');
  const followed = new GroupContext();
  followed.invite('g-unit', 'u-a', '你明天有空吗？', 1);
  assert.equal(route(followed, '再说详细点'), 'follow');
  assert.notEqual(route(followed, '新店开业成功了', 'u-a', 3), 'follow');
  // 没有操作依据时，具体进展句也不进展。
  const noBasis = new GroupContext();
  noBasis.invite('g-unit', 'u-a', '你明天有空吗？', 1);
  assert.equal(route(noBasis, '有啊'), 'follow');
  assert.notEqual(route(noBasis, '现在能连了', 'u-a', 3), 'follow');
  // 就算机器人要求过操作，也不能只看“好了/成功了”判进展。
  const told = new GroupContext();
  told.invite('g-unit', 'u-a', '先重启一下', 1);
  assert.equal(route(told, '重启了，但是还是不行'), 'follow');
  assert.notEqual(route(told, '晚饭做好了', 'u-a', 3), 'follow');
  assert.notEqual(route(told, '新店开业成功了', 'u-a', 4), 'follow');
  // 已有操作和成功反馈后，新失败状态要接；重复同一句只接一次。
  const failed = new GroupContext();
  failed.invite('g-unit', 'u-a', '先重启一下', 1);
  assert.equal(route(failed, '重启了，现在能连了'), 'follow');
  assert.equal(route(failed, '又不能用了', 'u-a', 3), 'follow');
  assert.notEqual(route(failed, '又不能用了', 'u-a', 4), 'follow');
  // 没有成功反馈（只有操作失败），同一否定句仍沉默。
  const still = new GroupContext();
  still.invite('g-unit', 'u-a', '先重启一下', 1);
  assert.equal(route(still, '重启了，但是还是不行'), 'follow');
  assert.notEqual(route(still, '现在不能用了', 'u-a', 3), 'follow');
  // 成功反馈跨过一次已送达的确认也成立；新的问句重新起话题。
  const ack = new GroupContext();
  ack.invite('g-unit', 'u-a', '先重启一下', 1);
  const liveAck = ack.begin('g-unit', 'u-a', true);
  assert.equal(route(ack, '重启了，可以了'), 'follow');
  ack.delivered(liveAck, null, 'u-a', '太好了。');
  liveAck.finish();
  assert.equal(route(ack, '又不能用了', 'u-a', 3), 'follow');
  const reasked = new GroupContext();
  reasked.invite('g-unit', 'u-a', '先重启一下', 1);
  const liveAsked = reasked.begin('g-unit', 'u-a', true);
  assert.equal(route(reasked, '重启了，可以了'), 'follow');
  reasked.delivered(liveAsked, null, 'u-a', '你明天有空吗？');
  liveAsked.finish();
  assert.notEqual(route(reasked, '又不能用了', 'u-a', 3), 'follow');

  // 在途报告 A → 一般追问 B → 再次 A：A 不再进模型；无关 finish 不删 A 的守卫。
  const interleaved = new GroupContext();
  interleaved.invite('g-unit', 'u-a', '先重启一下', 1);
  const ta = interleaved.begin('g-unit', 'u-a', true);
  assert.equal(route(interleaved, '我试了，但是还是不行'), 'follow');
  assert.equal(route(interleaved, '再说详细点', 'u-a', 3), 'follow');
  assert.notEqual(route(interleaved, '我试了，但是还是不行', 'u-a', 4), 'follow');
  const tb = interleaved.begin('g-unit', 'u-a', true);
  tb.finish();
  assert.notEqual(route(interleaved, '我试了，但是还是不行', 'u-a', 5), 'follow');
  ta.finish();
  assert.equal(route(interleaved, '我试了，但是还是不行', 'u-a', 6), 'follow');
  // B 自己的另一份报告 finish 也不能清掉 A 的在途守卫。
  const twoReports = new GroupContext();
  twoReports.invite('g-unit', 'u-a', '先重启一下', 1);
  const ta2 = twoReports.begin('g-unit', 'u-a', true);
  assert.equal(route(twoReports, '我试了，但是还是不行'), 'follow');
  const tb2 = twoReports.begin('g-unit', 'u-a', true);
  assert.equal(route(twoReports, '现在能连了', 'u-a', 3), 'follow');
  tb2.finish();
  assert.notEqual(route(twoReports, '我试了，但是还是不行', 'u-a', 4), 'follow');
  ta2.finish();
  assert.equal(route(twoReports, '我试了，但是还是不行', 'u-a', 5), 'follow');
  // 第三人同句、另一个群同句都不吃别人的去重。
  const other = new GroupContext();
  other.invite('g-unit', 'u-a', '先重启一下', 1);
  other.begin('g-unit', 'u-a', true);
  route(other, '我试了，但是还是不行');
  assert.equal(route(other, '我试了，但是还是不行', 'u-b', 3), 'ambient');
  other.invite('g-other', 'u-a', '先重启一下', 1);
  assert.equal(route(other, '我试了，但是还是不行', 'u-a', 2, 'g-other'), 'follow');
  // 操作依据跨过已送达的确认，进展仍接。
  const afterAck = new GroupContext();
  afterAck.invite('g-unit', 'u-a', '先重启一下', 1);
  const liveAfterAck = afterAck.begin('g-unit', 'u-a', true);
  assert.equal(route(afterAck, '重启了，但是还是不行'), 'follow');
  afterAck.delivered(liveAfterAck, null, 'u-a', '好，知道了。');
  liveAfterAck.finish();
  assert.equal(route(afterAck, '现在能连了', 'u-a', 3), 'follow');
  // 新指令送达后同一句重新可用。
  const refreshed = new GroupContext();
  refreshed.invite('g-unit', 'u-a', '先重启一下', 1);
  refreshed.begin('g-unit', 'u-a', true);
  route(refreshed, '我试了，但是还是不行');
  refreshed.invite('g-unit', 'u-a', '那你再试一次。', 3);
  assert.equal(route(refreshed, '我试了，但是还是不行', 'u-a', 4), 'follow');
});

test('R4:无送达失败只释放本轮依据,可重试且不复活旧轮', () => {
  const route = (ctx, content, sender = 'u-a', now = 2) => ctx.route(
    msg({ content, senderId: sender }), undefined, null, now);
  // 反馈类被消费的 cue 在无送达结束后恢复：同一句可以重试。
  const feedback = new GroupContext();
  feedback.invite('g-unit', 'u-a', '先重启一下', 1);
  const liveFeedback = feedback.begin('g-unit', 'u-a', true);
  assert.equal(route(feedback, '重启了，可以了'), 'follow');
  liveFeedback.finish();
  assert.equal(route(feedback, '重启了，可以了', 'u-a', 3), 'follow');
  // 回答类被消费的问题在无送达结束后恢复。
  const answer = new GroupContext();
  answer.invite('g-unit', 'u-a', '你明天有空吗？', 1);
  const liveAnswer = answer.begin('g-unit', 'u-a', true);
  assert.equal(route(answer, '有啊'), 'follow');
  liveAnswer.finish();
  assert.equal(route(answer, '有啊', 'u-a', 3), 'follow');
  // 已经送达的轮次不恢复（部分送达也算送达），不自动重放。
  const delivered = new GroupContext();
  delivered.invite('g-unit', 'u-a', '先重启一下', 1);
  const liveDelivered = delivered.begin('g-unit', 'u-a', true);
  assert.equal(route(delivered, '重启了，可以了'), 'follow');
  delivered.delivered(liveDelivered, null, 'u-a', '第一段。');
  liveDelivered.finish();
  assert.notEqual(route(delivered, '重启了，可以了', 'u-a', 4), 'follow');
  // 主动取消后仍沉默。
  const cancelled = new GroupContext();
  cancelled.invite('g-unit', 'u-a', '先重启一下', 1);
  const liveCancel = cancelled.begin('g-unit', 'u-a', true);
  route(cancelled, '重启了，可以了');
  cancelled.leave('g-unit', 'u-a');
  liveCancel.finish();
  assert.notEqual(route(cancelled, '重启了，可以了', 'u-a', 3), 'follow');
  // 已被新指令替换的旧轮：旧 finish 不复活旧依据。
  const replaced = new GroupContext();
  replaced.invite('g-unit', 'u-a', '先重启一下', 1);
  const liveOld = replaced.begin('g-unit', 'u-a', true);
  assert.equal(route(replaced, '重启了，可以了'), 'follow');
  replaced.invite('g-unit', 'u-a', '好，我记下了。', 3);
  liveOld.finish();
  assert.notEqual(route(replaced, '重启了，可以了', 'u-a', 4), 'follow');
  // finish 幂等：旧回调重复结束不会二次恢复。
  const twice = new GroupContext();
  twice.invite('g-unit', 'u-a', '先重启一下', 1);
  const liveTwice = twice.begin('g-unit', 'u-a', true);
  route(twice, '重启了，可以了');
  liveTwice.finish();
  liveTwice.finish();
  assert.equal(route(twice, '重启了，可以了', 'u-a', 3), 'follow');
});

test('R5:失败只撤销本次实际改动,跨人与相反结束顺序不互相覆盖', () => {
  const route = (ctx, content, sender, id, now) => ctx.route(
    msg({ content, senderId: sender, messageId: id }), undefined, null, now);
  // 甲回答旧题、乙回答当前题；甲发送失败只恢复甲自己的旧题槽，不得复活乙的当前问题。
  const cross = new GroupContext();
  cross.invite('g-unit', 'u-a', '要多少台？', 1);
  cross.invite('g-unit', 'u-b', '明天有空吗？', 2);
  assert.equal(route(cross, '五台', 'u-a', 'm3', 3), 'follow');
  const ta = cross.begin('g-unit', 'u-a', true, 'm3');
  assert.equal(route(cross, '有啊', 'u-b', 'm4', 4), 'follow');
  const tb = cross.begin('g-unit', 'u-b', true, 'm4');
  ta.finish();
  assert.equal(route(cross, '有啊', 'u-b', 'm5', 5), 'ambient');
  assert.equal(route(cross, '五台', 'u-a', 'm6', 6), 'follow');
  tb.finish();
  // 同一发言人两轮相反结束顺序：无论谁先结束，另一次的字段不被写回覆盖。
  for (const order of ['newest-first', 'oldest-first']) {
    const ctx = new GroupContext();
    ctx.invite('g-unit', 'u-a', '先重启一下', 1);
    assert.equal(route(ctx, '我试了，但是还是不行', 'u-a', 'm2', 2), 'follow');
    const first = ctx.begin('g-unit', 'u-a', true, 'm2');
    assert.equal(route(ctx, '现在能连了', 'u-a', 'm3', 3), 'follow');
    const second = ctx.begin('g-unit', 'u-a', true, 'm3');
    if (order === 'newest-first') { second.finish(); first.finish(); } else { first.finish(); second.finish(); }
    assert.equal(route(ctx, '我试了，但是还是不行', 'u-a', 'm4', 4), 'follow', order);
  }
  // 无关的 finish 不写回。
  const unrelated = new GroupContext();
  unrelated.invite('g-unit', 'u-a', '你明天有空吗？', 1);
  const otherTurn = unrelated.begin('g-unit', 'u-b', true, 'm2');
  otherTurn.finish();
  assert.equal(route(unrelated, '有啊', 'u-a', 'm3', 3), 'follow');
  // 无修改轮（一般追问）结束后不写回。
  const plain = new GroupContext();
  plain.invite('g-unit', 'u-a', '你明天有空吗？', 1);
  assert.equal(route(plain, '再说详细点', 'u-a', 'm2', 2), 'follow');
  const plainTurn = plain.begin('g-unit', 'u-a', true, 'm2');
  plainTurn.finish();
  assert.equal(route(plain, '有啊', 'u-a', 'm3', 3), 'follow');
  // 过期窗口后旧题槽不再生效。
  const expired = new GroupContext();
  expired.invite('g-unit', 'u-a', '要多少台？', 1);
  assert.equal(route(expired, '五台', 'u-a', 'm2', 2), 'follow');
  const expiredTurn = expired.begin('g-unit', 'u-a', true, 'm2');
  expiredTurn.finish();
  assert.notEqual(route(expired, '五台', 'u-a', 'm3', 1 + expired.windowMs), 'follow');
  // 主动取消甲的轮次不得把乙已消费的问题带回来。
  const cancelled = new GroupContext();
  cancelled.invite('g-unit', 'u-a', '要多少台？', 1);
  cancelled.invite('g-unit', 'u-b', '明天有空吗？', 2);
  assert.equal(route(cancelled, '五台', 'u-a', 'm3', 3), 'follow');
  cancelled.begin('g-unit', 'u-a', true, 'm3');
  assert.equal(route(cancelled, '有啊', 'u-b', 'm4', 4), 'follow');
  cancelled.begin('g-unit', 'u-b', true, 'm4');
  cancelled.leave('g-unit', 'u-a');
  assert.equal(route(cancelled, '有啊', 'u-b', 'm5', 5), 'ambient');
});

test('R5:合并到等待轮的消息守卫随该轮结束释放,新ID可重试', () => {
  const route = (ctx, content, id, now = 2) => ctx.route(
    msg({ content, messageId: id }), undefined, null, now);
  const merged = new GroupContext();
  merged.invite('g-unit', 'u-a', '先重启一下', 1);
  assert.equal(route(merged, '再说详细点', 'm2'), 'follow');
  const waiting = merged.begin('g-unit', 'u-a', true, 'm2');
  assert.equal(route(merged, '我试了，但是还是不行', 'm3', 3), 'follow');
  assert.equal(merged.merge(waiting, { messageId: 'm3' }), true);
  assert.notEqual(route(merged, '我试了，但是还是不行', 'm4', 4), 'follow');
  waiting.finish();
  assert.equal(route(merged, '我试了，但是还是不行', 'm5', 5), 'follow');
  // 没有被任何轮接纳的孤儿守卫，不会被未来轮次认领，也会被后续消息清掉。
  const orphan = new GroupContext();
  orphan.invite('g-unit', 'u-a', '先重启一下', 1);
  assert.equal(route(orphan, '我试了，但是还是不行', 'm2'), 'follow');
  const later = orphan.begin('g-unit', 'u-a', true, 'm9');
  assert.equal(orphan.merge(later, { messageId: 'm9' }), false);
  assert.equal(route(orphan, '我试了，但是还是不行', 'm3', 3), 'follow');
  later.finish();
  // 合并轮送达后旧守卫不残留；部分送达不恢复。
  for (const partial of [false, true]) {
    const delivered = new GroupContext();
    delivered.invite('g-unit', 'u-a', '先重启一下', 1);
    assert.equal(route(delivered, '再说详细点', 'm2'), 'follow');
    const turn = delivered.begin('g-unit', 'u-a', true, 'm2');
    assert.equal(route(delivered, '我试了，但是还是不行', 'm3', 3), 'follow');
    assert.equal(delivered.merge(turn, { messageId: 'm3' }), true);
    delivered.delivered(turn, null, 'u-a', partial ? '第一段。' : '收到。');
    turn.finish();
    assert.equal(route(delivered, '我试了，但是还是不行', 'm4', 4), 'follow');
  }
  // 取消后仍沉默。
  const cancelled = new GroupContext();
  cancelled.invite('g-unit', 'u-a', '先重启一下', 1);
  route(cancelled, '再说详细点', 'm2');
  const turn = cancelled.begin('g-unit', 'u-a', true, 'm2');
  route(cancelled, '我试了，但是还是不行', 'm3', 3);
  cancelled.merge(turn, { messageId: 'm3' });
  cancelled.leave('g-unit', 'u-a');
  turn.finish();
  assert.notEqual(route(cancelled, '我试了，但是还是不行', 'm4', 4), 'follow');
});

test('R5:操作与成功依据按人按期,不跨新指令/无关陈述延长/过期', () => {
  const route = (ctx, content, sender, id, now) => ctx.route(
    msg({ content, senderId: sender, messageId: id }), undefined, null, now);
  // 同人切换任务（新指令的不同动作）清掉旧成功反馈。
  const switched = new GroupContext();
  switched.invite('g-unit', 'u-a', '先重启一下', 1);
  assert.equal(route(switched, '重启了，现在能连了', 'u-a', 'm2', 2), 'follow');
  switched.invite('g-unit', 'u-a', '请清理一下键盘', 3);
  assert.notEqual(route(switched, '又不能用了', 'u-a', 'm3', 4), 'follow');
  // 相同任务的简短确认保留成功依据。
  const ack = new GroupContext();
  ack.invite('g-unit', 'u-a', '先重启一下', 1);
  assert.equal(route(ack, '重启了，可以了', 'u-a', 'm2', 2), 'follow');
  // “收到”是裸确认（不构成新任务），不得清掉相同任务的成功反馈。
  ack.invite('g-unit', 'u-a', '收到', 3);
  assert.equal(route(ack, '又不能用了', 'u-a', 'm3', 4), 'follow');
  // 新问句重置。
  const question = new GroupContext();
  question.invite('g-unit', 'u-a', '先重启一下', 1);
  assert.equal(route(question, '重启了，可以了', 'u-a', 'm2', 2), 'follow');
  question.invite('g-unit', 'u-a', '你明天有空吗？', 3);
  assert.notEqual(route(question, '又不能用了', 'u-a', 'm3', 4), 'follow');
  // 无关陈述不延长成功窗口：窗口内仍接，过窗口即沉默。
  const within = new GroupContext();
  within.invite('g-unit', 'u-a', '先重启一下', 1);
  assert.equal(route(within, '重启了，可以了', 'u-a', 'm2', 2), 'follow');
  within.invite('g-unit', 'u-a', '知道了', 3);
  assert.equal(route(within, '又不能用了', 'u-a', 'm3', 2 + within.windowMs - 1), 'follow');
  const expired = new GroupContext();
  expired.invite('g-unit', 'u-a', '先重启一下', 1);
  assert.equal(route(expired, '重启了，可以了', 'u-a', 'm2', 2), 'follow');
  expired.invite('g-unit', 'u-a', '知道了', 3);
  assert.notEqual(route(expired, '又不能用了', 'u-a', 'm3', 2 + expired.windowMs), 'follow');
  // 操作依据同样按原窗口过期，不被无关陈述延长。
  const opExpired = new GroupContext();
  opExpired.invite('g-unit', 'u-a', '先重启一下', 1);
  opExpired.invite('g-unit', 'u-a', '知道了', 1 + opExpired.windowMs);
  assert.notEqual(route(opExpired, '现在能连了', 'u-a', 'm3', 1 + opExpired.windowMs + 1), 'follow');
  // 跨人：甲的成功依据不能给乙用。
  const cross = new GroupContext();
  cross.invite('g-unit', 'u-a', '先重启一下', 1);
  assert.equal(route(cross, '重启了，可以了', 'u-a', 'm2', 2), 'follow');
  cross.invite('g-unit', 'u-b', '好，知道了', 3);
  assert.notEqual(route(cross, '又不能用了', 'u-b', 'm3', 4), 'follow');
  // 更早失败轮的恢复不得覆盖之后新写入的字段（只恢复仍在当前值的那份改动）。
  const ordered = new GroupContext();
  ordered.invite('g-unit', 'u-a', '先重启一下', 1);
  assert.equal(route(ordered, '重启了，现在能连了', 'u-a', 'm2', 2), 'follow');
  const t1 = ordered.begin('g-unit', 'u-a', true, 'm2');
  assert.equal(route(ordered, '又不能用了', 'u-a', 'm3', 3), 'follow');
  const t2 = ordered.begin('g-unit', 'u-a', true, 'm3');
  assert.equal(route(ordered, '现在能连了', 'u-a', 'm4', 4), 'follow');
  const t3 = ordered.begin('g-unit', 'u-a', true, 'm4');
  t2.finish();
  assert.equal(route(ordered, '又不能用了', 'u-a', 'm5', 5), 'follow');
  t1.finish();
  t3.finish();
});

test('R6:同字段零送达回滚不依赖结束顺序', () => {
  const route = (ctx, content, sender, id, now) => ctx.route(
    msg({ content, senderId: sender, messageId: id }), undefined, null, now);
  // 两轮成功反馈都零送达：先结束哪一轮都不能恢复已失效的中间值。
  for (const order of ['old-first', 'new-first']) {
    const ctx = new GroupContext();
    ctx.invite('g-unit', 'u-a', '先重启一下', 1);
    assert.equal(route(ctx, '重启了，现在能连了', 'u-a', 'm1', 2), 'follow');
    const first = ctx.begin('g-unit', 'u-a', true, 'm1');
    assert.equal(route(ctx, '现在可以用了', 'u-a', 'm2', 3), 'follow');
    const second = ctx.begin('g-unit', 'u-a', true, 'm2');
    if (order === 'old-first') { first.finish(); second.finish(); } else { second.finish(); first.finish(); }
    assert.equal(route(ctx, '又不能用了', 'u-a', 'm3', 4), 'ambient', order);
  }
  // 三轮的所有结束排列都回到“两轮之前”的前态。
  for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
    const ctx = new GroupContext();
    ctx.invite('g-unit', 'u-a', '先重启一下', 1);
    const turns = ['重启了，现在能连了', '现在可以用了', '功能恢复正常了'].map((text, i) => {
      assert.equal(route(ctx, text, 'u-a', 'm' + i, i + 2), 'follow');
      return ctx.begin('g-unit', 'u-a', true, 'm' + i);
    });
    for (const i of order) turns[i].finish();
    assert.equal(route(ctx, '又不能用了', 'u-a', 'm9', 6), 'ambient', order.join(''));
  }
  // 已有有效成功前态：两轮零送达后恢复它，失败状态继续接。
  const prior = new GroupContext();
  prior.invite('g-unit', 'u-a', '先重启一下', 1);
  assert.equal(route(prior, '重启了，可以了', 'u-a', 's0', 2), 'follow');
  const confirmed = prior.begin('g-unit', 'u-a', true, 's0');
  prior.delivered(confirmed, null, 'u-a', '收到。');
  confirmed.finish();
  assert.equal(route(prior, '重启了，现在能连了', 'u-a', 's1', 3), 'follow');
  const p1 = prior.begin('g-unit', 'u-a', true, 's1');
  assert.equal(route(prior, '现在可以用了', 'u-a', 's2', 4), 'follow');
  const p2 = prior.begin('g-unit', 'u-a', true, 's2');
  p1.finish(); p2.finish();
  assert.equal(route(prior, '又不能用了', 'u-a', 'f', 5), 'follow');
  // 已有但已过期的前态：恢复出来也不再生效。
  const stale = new GroupContext();
  stale.invite('g-unit', 'u-a', '先重启一下', 1);
  assert.equal(route(stale, '重启了，可以了', 'u-a', 's0', 2), 'follow');
  const old = stale.begin('g-unit', 'u-a', true, 's0');
  stale.delivered(old, null, 'u-a', '收到。');
  old.finish();
  assert.equal(route(stale, '重启了，现在能连了', 'u-a', 's1', 3), 'follow');
  const q1 = stale.begin('g-unit', 'u-a', true, 's1');
  assert.equal(route(stale, '现在可以用了', 'u-a', 's2', 4), 'follow');
  const q2 = stale.begin('g-unit', 'u-a', true, 's2');
  q1.finish(); q2.finish();
  assert.equal(route(stale, '又不能用了', 'u-a', 'f', 2 + stale.windowMs), 'ambient');
  // 部分送达：已确认写入不被更早的零送达轮回滚。
  const partial = new GroupContext();
  partial.invite('g-unit', 'u-a', '先重启一下', 1);
  assert.equal(route(partial, '重启了，现在能连了', 'u-a', 's1', 2), 'follow');
  const r1 = partial.begin('g-unit', 'u-a', true, 's1');
  assert.equal(route(partial, '现在可以用了', 'u-a', 's2', 3), 'follow');
  const r2 = partial.begin('g-unit', 'u-a', true, 's2');
  partial.delivered(r2, null, 'u-a', '第一段。');
  r2.finish();
  r1.finish();
  assert.equal(route(partial, '又不能用了', 'u-a', 'f', 4), 'follow');
  // 取消不复活；合并到同一轮的两次成功也回到前态。
  const cancelled = new GroupContext();
  cancelled.invite('g-unit', 'u-a', '先重启一下', 1);
  assert.equal(route(cancelled, '重启了，现在能连了', 'u-a', 's1', 2), 'follow');
  const ct = cancelled.begin('g-unit', 'u-a', true, 's1');
  cancelled.leave('g-unit', 'u-a');
  ct.finish();
  assert.equal(route(cancelled, '又不能用了', 'u-a', 'f', 3), 'ambient');
  const merged = new GroupContext();
  merged.invite('g-unit', 'u-a', '先重启一下', 1);
  assert.equal(route(merged, '再说详细点', 'u-a', 'd0', 2), 'follow');
  const waiting = merged.begin('g-unit', 'u-a', true, 'd0');
  assert.equal(route(merged, '重启了，现在能连了', 'u-a', 's1', 3), 'follow');
  assert.equal(merged.merge(waiting, { messageId: 's1' }), true);
  assert.equal(route(merged, '现在可以用了', 'u-a', 's2', 4), 'follow');
  assert.equal(merged.merge(waiting, { messageId: 's2' }), true);
  waiting.finish();
  assert.equal(route(merged, '又不能用了', 'u-a', 'f', 5), 'ambient');
  // 不同人各自的前态互不影响；新任务替换后旧 token 不复活。
  const people = new GroupContext();
  people.invite('g-unit', 'u-a', '先重启一下', 1);
  assert.equal(route(people, '重启了，现在能连了', 'u-a', 'a1', 3), 'follow');
  const ta = people.begin('g-unit', 'u-a', true, 'a1');
  people.invite('g-unit', 'u-b', '先重启一下', 2);
  assert.equal(route(people, '重启了，现在能连了', 'u-b', 'b1', 4), 'follow');
  const tb = people.begin('g-unit', 'u-b', true, 'b1');
  ta.finish();
  assert.equal(route(people, '又不能用了', 'u-b', 'bf', 5), 'follow');
  tb.finish();
  const switched = new GroupContext();
  switched.invite('g-unit', 'u-a', '先重启一下', 1);
  assert.equal(route(switched, '重启了，现在能连了', 'u-a', 's1', 2), 'follow');
  const st = switched.begin('g-unit', 'u-a', true, 's1');
  switched.invite('g-unit', 'u-a', '请安装一下驱动', 3);
  st.finish();
  assert.equal(route(switched, '又不能用了', 'u-a', 'f', 4), 'ambient');
});

test('R6:过期任务信号不延长,活跃信号保留,在途完成不复活', () => {
  const route = (ctx, content, sender, id, now) => ctx.route(
    msg({ content, senderId: sender, messageId: id }), undefined, null, now);
  // 其他群的活动只做回收：仍在窗口内的信号保留。
  const active = new GroupContext();
  active.invite('g-unit', 'u-a', '先重启一下', 1);
  assert.equal(route(active, '重启了，现在能连了', 'u-a', 's1', 2), 'follow');
  active.record('g-other', { sender: 'z', content: '路过' }, 1 + active.windowMs - 1);
  assert.equal(route(active, '又不能用了', 'u-a', 'f', 1 + active.windowMs - 1), 'follow');
  // 超过原窗口后，旧成功依据不再生效（即使之后又有新送达/无关注释）。
  const expired = new GroupContext();
  expired.invite('g-unit', 'u-a', '先重启一下', 1);
  assert.equal(route(expired, '重启了，可以了', 'u-a', 's1', 2), 'follow');
  // 同任务的再次要求会续命任务（操作依据），但不续命旧的“成功反馈”。
  expired.invite('g-unit', 'u-a', '先重启一下', 2 + expired.windowMs);
  assert.equal(route(expired, '又不能用了', 'u-a', 'f', 2 + expired.windowMs), 'ambient');
  // 在途轮在信号被回收后才零送达结束，不得把过期记录复活。
  const inFlight = new GroupContext();
  inFlight.invite('g-unit', 'u-a', '先重启一下', 1);
  assert.equal(route(inFlight, '重启了，现在能连了', 'u-a', 's1', 2), 'follow');
  const turn = inFlight.begin('g-unit', 'u-a', true, 's1');
  inFlight.record('g-other', { sender: 'z', content: '路过' }, 2 + inFlight.windowMs + 1);
  turn.finish();
  inFlight.invite('g-unit', 'u-a', '收到', 2 + inFlight.windowMs + 1);
  assert.equal(route(inFlight, '又不能用了', 'u-a', 'f', 2 + inFlight.windowMs + 1), 'ambient');
});

test('R7:容量满额不淘汰在途 claim(去重与零送达撤销保留)', () => {
  const route = (ctx, id, content, now) => ctx.route(
    msg({ content, senderId: 'u-a', messageId: id }), undefined, null, now);
  for (const cap of [2, 15, 24]) {
    for (const excess of [false, true]) {
      const n = cap + (excess ? 1 : 0);
      const ctx = new GroupContext({ maxEntries: cap });
      ctx.invite('g-unit', 'u-a', '先重启一下', 1);
      const turns = [];
      for (let i = 0; i < n; i += 1) {
        const text = i ? '再说详细点' + i : '重启了，现在能连了';
        assert.equal(route(ctx, 'm' + i, text, 2 + i), 'follow', `cap=${cap} n=${n} i=${i}`);
        turns.push(ctx.begin('g-unit', 'u-a', true, 'm' + i));
      }
      // 满额/超额时，在途首句的同句重发仍必须查得到 claim。
      assert.notEqual(route(ctx, 'mdup', '重启了，现在能连了', 2 + n), 'follow', `cap=${cap} n=${n} dup`);
      for (const turn of turns) turn.finish();
      // 全部零送达后，成功信号必须被撤销（不能因 claim 被裁掉而残留）。
      assert.equal(route(ctx, 'mfail', '又不能用了', 3 + n), 'ambient', `cap=${cap} n=${n} fail`);
      // 结束后没有遗留守卫：同一句可以作为新一轮报告再次进入。
      assert.equal(route(ctx, 'mretry', '重启了，现在能连了', 4 + n), 'follow', `cap=${cap} n=${n} retry`);
    }
  }
});

test('R7:超额在途乱序结束/部分送达/取消/新任务复用', () => {
  const route = (ctx, id, content, now) => ctx.route(
    msg({ content, senderId: 'u-a', messageId: id }), undefined, null, now);
  const build = (cap) => {
    const ctx = new GroupContext({ maxEntries: cap });
    ctx.invite('g-unit', 'u-a', '先重启一下', 1);
    const turns = [];
    for (let i = 0; i <= cap; i += 1) {
      const text = i ? '再说详细点' + i : '重启了，现在能连了';
      assert.equal(route(ctx, 'm' + i, text, 2 + i), 'follow');
      turns.push(ctx.begin('g-unit', 'u-a', true, 'm' + i));
    }
    return { ctx, turns };
  };
  // 乱序结束（后进先结束）仍回到两轮之前的前态。
  {
    const { ctx, turns } = build(2);
    for (const turn of [...turns].reverse()) turn.finish();
    assert.equal(route(ctx, 'f', '又不能用了', 9), 'ambient');
  }
  // 部分送达：已确认的成功信号不被其他零送达轮撤销。
  {
    const { ctx, turns } = build(2);
    ctx.delivered(turns[0], null, 'u-a', '收到。');
    for (const turn of turns) turn.finish();
    assert.equal(route(ctx, 'f', '又不能用了', 9), 'follow');
  }
  // 取消：不复活。
  {
    const { ctx, turns } = build(2);
    ctx.leave('g-unit', 'u-a');
    for (const turn of turns) turn.finish();
    assert.equal(route(ctx, 'f', '又不能用了', 9), 'ambient');
  }
  // 结束后同句可在新任务下复用（旧 claim 不残留）。
  {
    const { ctx, turns } = build(2);
    for (const turn of turns) turn.finish();
    ctx.invite('g-unit', 'u-a', '先重启一下', 9);
    assert.equal(route(ctx, 'x', '重启了，现在能连了', 10), 'follow');
  }
});

test('R8:合并轮无职责追问不留记录,有职责报告仍绑定/去重/撤销', () => {
  const route = (ctx, id, content, now) => ctx.route(
    msg({ content, senderId: 'u-a', messageId: id }), undefined, null, now);
  const ctx = new GroupContext({ maxEntries: 2 });
  ctx.invite('g-unit', 'u-a', '先重启一下', 1);
  // 首条有效状态报告：有去重与撤销责任，begin 必须能绑到它。
  assert.equal(route(ctx, 'm0', '重启了，现在能连了', 2), 'follow');
  const turn = ctx.begin('g-unit', 'u-a', true, 'm0');
  assert.equal(turn.claims.length, 1);
  assert.ok(turn.claims[0].state && turn.claims[0].undo);
  // 同一等待轮合并的普通追问：仍被接纳（follow），但没有可绑记录、不留正文/空记录。
  for (let i = 1; i <= 5; i += 1) {
    assert.equal(route(ctx, 'p' + i, '再说详细点' + i, 2 + i), 'follow');
    assert.equal(ctx.merge(turn, msg({ messageId: 'p' + i, senderId: 'u-a' })), false);
  }
  assert.equal(turn.claims.length, 1);
  assert.equal(turn.claims.filter(c => !c.undo && !c.state && c.text).length, 0);
  // 已绑定状态报告的在途同句仍去重；普通追问没有被记成守卫。
  assert.equal(route(ctx, 'dup', '重启了，现在能连了', 9), 'quiet');
  // 零送达结束：本轮责任记录一次移除，撤销恢复 -> 失败句不续接。
  turn.finish();
  assert.equal(turn.claims.length, 0);
  assert.equal(route(ctx, 'f', '又不能用了', 10), 'ambient');
  // 结束后同句可作为新一轮报告再次进入，无遗留守卫。
  assert.equal(route(ctx, 'retry', '重启了，现在能连了', 11), 'follow');
  // 只有撤销责任的回答记录：保留撤销槽，不保留正文副本。
  const answered = new GroupContext();
  answered.invite('g-unit', 'u-a', '要多少台？', 1);
  assert.equal(route(answered, 'ans', '五台', 2), 'follow');
  const at = answered.begin('g-unit', 'u-a', true, 'ans');
  assert.equal(at.claims.length, 1);
  assert.ok(at.claims[0].undo && !at.claims[0].state);
  assert.equal(at.claims[0].text, '');
  at.finish();
  assert.equal(route(answered, 'ans2', '五台', 3), 'follow');
});

test('R8:集中释放只移除本轮记录,其他轮记录与守卫保留', () => {
  const route = (ctx, id, content, now) => ctx.route(
    msg({ content, senderId: 'u-a', messageId: id }), undefined, null, now);
  const ctx = new GroupContext({ maxEntries: 2 });
  ctx.invite('g-unit', 'u-a', '先重启一下', 1);
  // 两轮各带一条责任报告，记录落在同一 floor 上。
  assert.equal(route(ctx, 'a0', '重启了，现在能连了', 2), 'follow');
  const a = ctx.begin('g-unit', 'u-a', true, 'a0');
  assert.equal(route(ctx, 'b0', '现在可以用了', 3), 'follow');
  const b = ctx.begin('g-unit', 'u-a', true, 'b0');
  assert.equal(a.claims.length, 1);
  assert.equal(b.claims.length, 1);
  assert.equal(route(ctx, 'bdup', '现在可以用了', 4), 'quiet');
  // 只结束 A：A 的记录消失（同句可再用），B 的记录与去重守卫仍在。
  a.finish();
  assert.equal(a.claims.length, 0);
  assert.equal(route(ctx, 'adup', '重启了，现在能连了', 5), 'follow');
  assert.equal(route(ctx, 'bdup2', '现在可以用了', 6), 'quiet');
  assert.equal(b.claims.length, 1);
  // 结束 B：清零，无遗留。
  b.finish();
  assert.equal(b.claims.length, 0);
  assert.equal(route(ctx, 'bdup3', '现在可以用了', 7), 'follow');
});

test('R8:合并轮压力后记录清零:普通追问不复写正文,不同状态记录完整保留', () => {
  // 16/128/512 条普通追问：只保留首条状态责任记录，不逐条留正文。
  for (const n of [16, 128, 512]) {
    const plain = new GroupContext({ maxEntries: 15 });
    plain.invite('g-unit', 'u-a', '先重启一下', 1);
    let turn;
    for (let i = 0; i < n; i += 1) {
      const content = i ? '再说详细点' + i : '重启了，现在能连了';
      assert.equal(plain.route(msg({ content, senderId: 'u-a', messageId: 'p' + i }), undefined, null, 2 + i), 'follow');
      if (i === 0) turn = plain.begin('g-unit', 'u-a', true, 'p0');
      else assert.equal(plain.merge(turn, msg({ messageId: 'p' + i, senderId: 'u-a' })), false);
    }
    assert.equal(turn.claims.length, 1);
    assert.equal(turn.claims.filter(c => !c.undo && !c.state && c.text).length, 0);
    const floor = turn.claims[0].floor;
    turn.finish();
    assert.equal(floor.claims.length + turn.claims.length, 0);
    // 混合：隔一条一条不同有效状态报告，每条责任记录都必须完整保留，结束清零。
    const mixed = new GroupContext({ maxEntries: 15 });
    mixed.invite('g-unit', 'u-a', '先重启一下', 1);
    let mTurn;
    let states = 0;
    for (let i = 0; i < n; i += 1) {
      const isState = i > 0 && i % 2 === 1;
      const content = i === 0 ? '重启了，现在能连了' : isState ? `我试了第${i}次，但是还是不行` : '再说详细点' + i;
      assert.equal(mixed.route(msg({ content, senderId: 'u-a', messageId: 'x' + i }), undefined, null, 2 + i), 'follow');
      if (i === 0) mTurn = mixed.begin('g-unit', 'u-a', true, 'x0');
      else assert.equal(mixed.merge(mTurn, msg({ messageId: 'x' + i, senderId: 'u-a' })), isState);
      if (isState) states += 1;
    }
    assert.equal(mTurn.claims.length, 1 + states);
    assert.equal(mTurn.claims.filter(c => !c.undo && !c.state && c.text).length, 0);
    const mFloor = mTurn.claims[0].floor;
    mTurn.finish();
    assert.equal(mFloor.claims.length + mTurn.claims.length, 0);
  }
});

test('22B:已送达末问的可用时间/邀请答复短答形状与边界', () => {
  const ask = (prompt, asker = 'u-a', ctx = new GroupContext(), at = 1) => {
    ctx.invite('g-unit', asker, prompt, at);
    return ctx;
  };
  const routeOf = (ctx, content, sender = 'u-a', now = 2) =>
    ctx.route(msg({ content, senderId: sender }), undefined, null, now);

  // —— 可用时间形状：末问确实问过本人、仍有效，且答复说明了有没有空 ——
  for (const content of ['周三之后都有空', '周六下午都行', '明晚有空', '有空']) {
    assert.equal(routeOf(ask('你下周有空吗？'), content), 'follow', content);
  }
  // 未用于实现的自然改写：措辞不同、形状相同
  for (const content of ['这周末没空', '周日下午都可以', '今晚没时间', '礼拜六有空']) {
    assert.equal(routeOf(ask('你下周有空吗？'), content), 'follow', content);
  }
  // 同末句换前问：不是可用性问句，同一句不得借到资格
  for (const prompt of ['你工作几年了？', '你报名了吗？']) {
    assert.equal(routeOf(ask(prompt), '周三之后都有空'), 'ambient', prompt);
  }
  // 同问换人：问的是甲，乙答不算
  assert.equal(routeOf(ask('你下周有空吗？', 'u-a'), '周三之后都有空', 'u-b'), 'ambient');
  // 同问换无关公告 / 场馆通知
  for (const content of ['通知：周三下午停课', '周三停水', '图书馆下午开放']) {
    assert.equal(routeOf(ask('你下周有空吗？'), content), 'ambient', content);
  }
  // 只报时间不表态、没有时间范围的主语、带补充分句：都不是可用性答复
  for (const content of ['下周', '周三之后', '图书馆有空', '有空，但周三不行', '有空的话我看看', '方便']) {
    assert.equal(routeOf(ask('你下周有空吗？'), content), 'ambient', content);
  }
  // 插话后回题：别人说过话，本人回到原问仍算答复（按人待答槽）
  const interleaved = ask('你下周有空吗？');
  interleaved.invite('g-unit', 'u-b', '我先看看。', 2);
  assert.equal(routeOf(interleaved, '周三之后都有空', 'u-a', 3), 'follow');
  // 过期与退场
  const expired = ask('你下周有空吗？');
  assert.equal(routeOf(expired, '周三之后都有空', 'u-a', 1 + expired.windowMs + 1), 'ambient');
  const departed = ask('你下周有空吗？');
  departed.leave('g-unit', 'u-a');
  assert.equal(routeOf(departed, '周三之后都有空', 'u-a', 2), 'ambient');

  // —— 明确邀请答复：只有真邀约（提出一起做某事）才吃明确接受 ——
  for (const content of ['要！', '要', '去', '来', '走', '成']) {
    assert.equal(routeOf(ask('一起去打球？'), content), 'follow', content);
  }
  // 未用于实现的自然改写
  for (const content of ['算我一个', '带上我', '必须去', '没问题']) {
    assert.equal(routeOf(ask('周末要不要一起去看电影？'), content), 'follow', content);
  }
  // 同末句换前问：话题问句/普通是非问不得吃同一句
  for (const prompt of ['你吃饭了吗？', '你工作几年了？', '你报名了吗？']) {
    assert.equal(routeOf(ask(prompt), '要！'), 'ambient', prompt);
  }
  // 同问换人
  assert.equal(routeOf(ask('一起去打球？', 'u-a'), '要！', 'u-b'), 'ambient');
  // 同问换无关公告
  for (const content of ['通知：球场今天封闭', '球场今天封闭']) {
    assert.equal(routeOf(ask('一起去打球？'), content), 'ambient', content);
  }
  // 带补充分句不是明确接受；收尾闸已经收走的词不在这条路上
  for (const content of ['要，不过得晚点', '好啊', '行', '嗯']) {
    assert.notEqual(routeOf(ask('一起去打球？'), content), 'follow', content);
  }
  // 插话后回题 / 过期 / 退场
  const offerInterleaved = ask('一起去打球？');
  offerInterleaved.invite('g-unit', 'u-b', '我先看看。', 2);
  assert.equal(routeOf(offerInterleaved, '要！', 'u-a', 3), 'follow');
  const offerExpired = ask('一起去打球？');
  assert.equal(routeOf(offerExpired, '要！', 'u-a', 1 + offerExpired.windowMs + 1), 'ambient');
  const offerDeparted = ask('一起去打球？');
  offerDeparted.leave('g-unit', 'u-a');
  assert.equal(routeOf(offerDeparted, '要！', 'u-a', 2), 'ambient');

  // —— 既有边界不许被这条新规则放宽 ——
  assert.equal(routeOf(ask('你喜欢这个配色吗？'), '没空'), 'ambient');
  assert.equal(routeOf(ask('周末方便去吗？'), '有空'), 'ambient');
  assert.equal(routeOf(ask('这个数字是约等于三吗？'), '要！'), 'ambient');
  assert.equal(routeOf(ask('你觉得这项活动的标志好看吗？'), '要！'), 'ambient');
  // 既有正例保持
  assert.equal(routeOf(ask('周末要一起去郊游吗？'), '去不了'), 'follow');
  assert.equal(routeOf(ask('明天一起去看电影吗？'), '我有事去不了'), 'follow');
  assert.equal(routeOf(ask('你周末有时间吗？'), '有啊'), 'follow');
});

test('22B-R1:可用时间范围与邀请接受收窄(整段时间/本人空档,真邀请非回顾)', () => {
  const ask = (prompt, asker = 'u-a', ctx = new GroupContext(), at = 1) => {
    ctx.invite('g-unit', asker, prompt, at);
    return ctx;
  };
  const routeOf = (ctx, content, sender = 'u-a', now = 2) =>
    ctx.route(msg({ content, senderId: sender }), undefined, null, now);

  // —— 可用时间：整个 scope 必须读作一个时间范围（可带本人前缀）或本人空档 ——
  // 22B 三项改善保持
  for (const content of ['周三之后都有空', '周日下午都可以', '礼拜六有空']) {
    assert.equal(routeOf(ask('你下周有空吗？'), content), 'follow', content);
  }
  // 未用于实现的自然改写（先固定判据，再改实现）
  for (const content of ['周一到周五都可以', '明天下午有空', '每天都有空', '我周三没空', '这两天都可以', '随时都可以', '周末两天都有空', '周三后有空']) {
    assert.equal(routeOf(ask('你下周有空吗？'), content), 'follow', content);
  }
  // 成对反例：不同实体 / 地点 / 设备 / 第三人 / 时间前缀接无关主语
  for (const content of [
    '隔壁店明天有空',                                              // 别的实体
    '图书馆下午有空', '体育馆明天没空', '食堂周末有空',              // 地点
    '这手机不行', '天花板没问题', '电脑明天不行', '这台机器下午没问题', // 设备/物件
    '明天他没空', '周日下午他们都可以', '老师明天没空',              // 第三人
    '今天网络不行', '明天服务器没问题', '周三之后网络不行',          // 时间前缀 + 无关主语
  ]) {
    assert.equal(routeOf(ask('你下周有空吗？'), content), 'ambient', content);
  }
  // 成对正例：同一时间前缀接本人空档/时间表态
  for (const content of ['我明天没空', '明天没空', '下午有空', '我都可以', '我们周末没空']) {
    assert.equal(routeOf(ask('你下周有空吗？'), content), 'follow', content);
  }
  // 只报时间不表态 / 带补充分句 / 碎词
  for (const content of ['下周', '周三之后', '有空，但周三不行', '有空的话我看看', '方便']) {
    assert.equal(routeOf(ask('你下周有空吗？'), content), 'ambient', content);
  }
  // 过期 / 退场
  const expiredA = ask('你下周有空吗？');
  assert.equal(routeOf(expiredA, '我周日下午都可以', 'u-a', 1 + expiredA.windowMs + 1), 'ambient');
  const departedA = ask('你下周有空吗？');
  departedA.leave('g-unit', 'u-a');
  assert.equal(routeOf(departedA, '我周日下午都可以', 'u-a', 2), 'ambient');

  // —— OFFER：真邀请才吃肯定短答；追问过去同行者/既成事实/叙述性话题都不吃 ——
  for (const [prompt, content] of [
    ['一起去打球？', '要！'],
    ['周末一起去看电影吗？', '算我一个'],
    ['明天想不想一起打球？', '没问题'],
    ['周末一起？', '要！'],
    ['明晚一起吃饭吗？', '带上我'],
  ]) {
    assert.equal(routeOf(ask(prompt), content), 'follow', prompt + ' / ' + content);
  }
  // 同一句肯定短答在邀请与非邀请中的不同结果
  for (const prompt of ['你昨天和谁一起吃饭？', '你们昨天一起去了吗？', '你们已经一起去了吗？', '你们一起吃过饭吗？', '你们一起去的？', '你们一起去的那个地方好玩吗？', '你和他一起去吗？']) {
    for (const content of ['要！', '算我一个', '带上我']) {
      assert.equal(routeOf(ask(prompt), content), 'ambient', prompt + ' / ' + content);
    }
  }
  // G091 拆句：第一行无问号未记成问句，第二行真邀约仍让肯定短答接住
  const split = new GroupContext();
  split.invite('g-unit', 'u-a', '你要不要', 1);
  split.invite('g-unit', 'u-a', '一起去打球？', 2);
  assert.equal(routeOf(split, '要！', 'u-a', 3), 'follow');
  // 既有拒绝式与边界保持
  assert.equal(routeOf(ask('周末要一起去郊游吗？'), '去不了'), 'follow');
  assert.equal(routeOf(ask('明天一起去看电影吗？'), '我有事去不了'), 'follow');
  for (const prompt of ['你吃饭了吗？', '你工作几年了？', '你报名了吗？', '这个数字是约等于三吗？', '你觉得这项活动的标志好看吗？']) {
    assert.equal(routeOf(ask(prompt), '要！'), 'ambient', prompt);
  }
  // 同问换人 / 插话后回题 / 过期 / 退场
  assert.equal(routeOf(ask('周末一起去看电影吗？', 'u-a'), '算我一个', 'u-b'), 'ambient');
  const offerInterleaved = ask('周末一起去看电影吗？');
  offerInterleaved.invite('g-unit', 'u-b', '我先看看。', 2);
  assert.equal(routeOf(offerInterleaved, '算我一个', 'u-a', 3), 'follow');
  const offerExpired = ask('周末一起去看电影吗？');
  assert.equal(routeOf(offerExpired, '算我一个', 'u-a', 1 + offerExpired.windowMs + 1), 'ambient');
  const offerDeparted = ask('周末一起去看电影吗？');
  offerDeparted.leave('g-unit', 'u-a');
  assert.equal(routeOf(offerDeparted, '算我一个', 'u-a', 2), 'ambient');
});

test('22B-R2:邀请需积极提议证据与时间范围含钟点/时段/星期及限定', () => {
  const ask = (prompt, asker = 'u-a', ctx = new GroupContext(), at = 1) => {
    ctx.invite('g-unit', asker, prompt, at);
    return ctx;
  };
  const routeOf = (ctx, content, sender = 'u-a', now = 2) =>
    ctx.route(msg({ content, senderId: sender }), undefined, null, now);

  // —— 时间范围：保留整段匹配，验证星期/时段/具体钟点/前后限定组合 ——
  // 既有 22B/R1 正例保持
  for (const content of [
    '周三之后都有空', '周日下午都可以', '礼拜六有空', '周三后有空',
    '我周日下午都可以', '周一到周五都可以', '每天都有空', '周末两天都有空',
    '随时都可以', '明天下午有空', '下午有空', '明晚有空', '我都可以',
  ]) {
    assert.equal(routeOf(ask('你下周有空吗？'), content), 'follow', content);
  }
  // 具体钟点 / 时段 / 星期 / 前后限定（含未用于实现的自然改写）
  for (const content of [
    '周三下午三点有空', '周五晚上八点以后有空',
    '周六上午九点半有空', '明天早上7:30以后有空', '周四下午3点半有空',
    '周五晚上20:30以后有空', '周三下午三点半左右都可以',
    '周六下午3点到5点有空', '下周三下午2点半到4点都可以',
    '周日晚上八点半到十点都可以', '大约周三下午三点以后有空',
    '我周三下午三点都行', '周四上午十点之前没空',
    '明天下午两点到四点之间都可以', '每周三下午三点以后有空',
    '这周六晚上七点半有空', '明天中午十二点半有空',
    '周五下午三点半以后都可以', '明天晚上九点半到十一点有空',
    '周三下午三点到五点都可以', '下午三点半有空', '3点半以后有空',
  ]) {
    assert.equal(routeOf(ask('你下周有空吗？'), content), 'follow', content);
  }
  // 无效时刻 / 带时间的物品评价 / 第三人空档 / 时间前缀接无关主语：全部不接
  for (const content of [
    '25点有空', '下午25点有空', '25:30有空', '3:75有空', '三点七十有空',
    '三点六十分有空', '上午13点有空', '凌晨十三点有空', '下午0点有空',
    '周三下午二十五点半有空', '周五晚上20:75以后有空',
    '周三下午三点的电影票没问题', '早上八点的闹钟可以', '下午三点这台机器没问题',
    '周三下午三点的课可以', '明天下午两点的图书馆有空', '周五晚上八点的活动没问题',
    '周三下午三点他没空', '周五晚上八点以后他们都可以', '他周三下午三点有空',
    '周三下午三点老师有空', '明天下午三点他们也都可以',
    '周五晚上八点网络不行', '周三下午三点以后游戏不行', '今天上午十点服务器没问题',
    '周三下午三点', '周五晚上八点以后', '明天早上7点半', '周三下午三点到五点',
  ]) {
    assert.equal(routeOf(ask('你下周有空吗？'), content), 'ambient', content);
  }
  // 过期 / 退场
  const expiredClock = ask('你下周有空吗？');
  assert.equal(routeOf(expiredClock, '周三下午三点有空', 'u-a', 1 + expiredClock.windowMs + 1), 'ambient');
  const departedClock = ask('你下周有空吗？');
  departedClock.leave('g-unit', 'u-a');
  assert.equal(routeOf(departedClock, '周五晚上八点以后有空', 'u-a', 2), 'ambient');

  // —— 邀请：积极提议证据（不是“一起”出现即算） ——
  for (const [prompt, content] of [
    ['周末要不要一起去爬山？', '要！'],
    ['周末要不要一起去弹吉他？', '算我一个'],
    ['一起去打球？', '要！'],
    ['周末一起去看电影吗？', '算我一个'],
    ['明天想不想一起打球？', '没问题'],
    ['周末一起？', '要！'],
    ['明晚一起吃饭吗？', '带上我'],
    // 未用于实现的自然改写
    ['今晚要不要一起吃个饭？', '要！'],
    ['周末想不想一起逛街？', '没问题'],
    ['明天去不去看展？', '算我一个'],
    ['下课一起去打球吗？', '带上我'],
    ['周末有没有兴趣一起去看展？', '要！'],
    ['要不要来我家吃饭？', '要！'],
    ['周末一起去打篮球怎么样？', '要！'],
    ['周五晚上一起去吃火锅？', '要！'],
    ['要不要一起打游戏？', '要！'],
    ['周末出来玩吗？', '要！'],
    ['周末约个饭？', '算我一个'],
    ['今天下课一起走吗？', '要！'],
    ['晚上要不要一起喝杯奶茶？', '没问题'],
    ['明天一起去弹钢琴吗？', '要！'],
  ]) {
    assert.equal(routeOf(ask(prompt), content), 'follow', prompt + ' / ' + content);
  }
  // 物品组合 / 第三人同行 / 回顾事实 / 习惯性事实 / 带问句的物件操作：一律不接
  for (const prompt of [
    '红色和蓝色混在一起会变成紫色吗？',
    '这两个文件放在一起安全吗？',
    '小明和小红是一起上学吗？',
    '把这两种颜料混在一起会变色吗？',
    '把这两段代码放在一起会冲突吗？',
    '把这两个文件放一起安全吗？',
    '这两种材料混一起会有毒吗？',
    '小明和小红一起上学吗？',
    '他俩一起去打球吗？',
    '他们一起去打球吗？',
    '她跟我们一起去吗？',
    '你和小明一起去吗？',
    '你和朋友一起去吗？',
    '你们平时一起吃饭吗？',
    '你们总是在一起玩吗？',
    '上次我们一起去的那个地方好玩吗？',
    '你们昨晚一起看电影了吗？',
    '要不要把这两个文件放在一起？',
    '这两种颜色要不要混在一起？',
    // R1 既有回顾问句保持
    '你昨天和谁一起吃饭？', '你们昨天一起去了吗？', '你们已经一起去了吗？',
    '你们一起吃过饭吗？', '你们一起去的？', '你们一起去的那个地方好玩吗？',
    '你和他一起去吗？',
  ]) {
    for (const content of ['要！', '算我一个', '带上我']) {
      assert.equal(routeOf(ask(prompt), content), 'ambient', prompt + ' / ' + content);
    }
  }
  // G091 拆句仍有效
  const split = new GroupContext();
  split.invite('g-unit', 'u-a', '你要不要', 1);
  split.invite('g-unit', 'u-a', '一起去打球？', 2);
  assert.equal(routeOf(split, '要！', 'u-a', 3), 'follow');
  // 原拒绝分支保留
  for (const [prompt, content] of [
    ['周末要一起去郊游吗？', '去不了'],
    ['明天一起去看电影吗？', '我有事去不了'],
    ['周末要不要一起去弹吉他？', '没空'],
    ['周末要不要一起去爬山？', '去不了'],
  ]) {
    assert.equal(routeOf(ask(prompt), content), 'follow', prompt + ' / ' + content);
  }
  // 既有边界保持
  for (const prompt of ['你吃饭了吗？', '你工作几年了？', '你报名了吗？', '这个数字是约等于三吗？', '你觉得这项活动的标志好看吗？']) {
    assert.equal(routeOf(ask(prompt), '要！'), 'ambient', prompt);
  }
  // 同问换人 / 插话后回题 / 过期 / 退场
  assert.equal(routeOf(ask('周末要不要一起去弹吉他？', 'u-a'), '要！', 'u-b'), 'ambient');
  assert.equal(routeOf(ask('你下周有空吗？', 'u-a'), '周三下午三点有空', 'u-b'), 'ambient');
  const offerInterleaved = ask('周末要不要一起去弹吉他？');
  offerInterleaved.invite('g-unit', 'u-b', '我先看看。', 2);
  assert.equal(routeOf(offerInterleaved, '算我一个', 'u-a', 3), 'follow');
  const offerExpired = ask('周末要不要一起去弹吉他？');
  assert.equal(routeOf(offerExpired, '要！', 'u-a', 1 + offerExpired.windowMs + 1), 'ambient');
  const offerDeparted = ask('周末要不要一起去弹吉他？');
  offerDeparted.leave('g-unit', 'u-a');
  assert.equal(routeOf(offerDeparted, '要！', 'u-a', 2), 'ambient');
});

test('22B-R3:共同参与提议与合并操作区分(及重复十计数修复)', () => {
  const ask = (prompt, asker = 'u-a', ctx = new GroupContext(), at = 1) => {
    ctx.invite('g-unit', asker, prompt, at);
    return ctx;
  };
  const routeOf = (ctx, content, sender = 'u-a', now = 2) =>
    ctx.route(msg({ content, senderId: sender }), undefined, null, now);

  // —— 共同参与提议：含“我/咱/大家”的包含式主语，或只剩时间/场合/引导框架的省略主语 ——
  // 指定对照正例（“我们可以一起去看展吗”对比“这两个文件可以一起删除吗”）
  for (const [prompt, content] of [
    ['我们可以一起去看展吗？', '要！'],
    ['我们可以一起去看展吗？', '带上我'],
    ['我们可以一起去看展吗？', '算我一个'],
    // 未用于实现的自然改写
    ['咱们可以一起去吃火锅吗？', '算我一个'],
    ['咱们可以一起去吃火锅吗？', '要！'],
    ['周末有空一起吃饭吗？', '要！'],
    ['明天能一起去吗？', '带上我'],
    // 明确代办提议：接“要/可以”
    ['要不要我帮你办理？', '要！'],
    ['要不要我帮你带份饭？', '可以'],
  ]) {
    assert.equal(routeOf(ask(prompt), content), 'follow', prompt + ' / ' + content);
  }
  // 既有正例保持：弹吉他 / 简短邀请 / 邀请改写
  for (const [prompt, content] of [
    ['周末要不要一起去弹吉他？', '要！'],
    ['周末要不要一起去弹吉他？', '算我一个'],
    ['一起去打球？', '要！'],
    ['周末一起？', '要！'],
    ['周末一起去看电影吗？', '算我一个'],
    ['今晚要不要一起吃个饭？', '没问题'],
  ]) {
    assert.equal(routeOf(ask(prompt), content), 'follow', prompt + ' / ' + content);
  }

  // —— 多件物品合并处理的能力问句：不是人际邀约，裸接受语一律不接 ——
  // 指定对照反例：这两个文件可以一起删除吗 / 两张票能一起退吗（无代办前置）
  // 未用于实现的自然改写：同类“名词主语 + 能/可以 + 一起 + 动作”结构
  for (const prompt of [
    '这两个文件可以一起删除吗？',
    '两张票能一起退吗？',
    '这两份材料能一起寄吗？',
    '这两个订单可以一起付款吗？',
    '这两张票你可以一起退吗？',
    '这两个表格能一起提交吗？',
    '能否合并办理？',
    '能合并办理吗？',
    // 既有物件组合/衣物合并反例保持
    '深色和浅色衣服能一起洗吗？',
    '这两个文件放在一起安全吗？',
    '红色和蓝色混在一起会变成紫色吗？',
  ]) {
    for (const content of ['要！', '带上我', '算我一个']) {
      assert.equal(routeOf(ask(prompt), content), 'ambient', prompt + ' / ' + content);
    }
  }
  // 代办提议不吃表示“加入活动”的参与语（回答意图不同）
  for (const prompt of ['要不要我帮你办理？', '要不要我帮你带份饭？']) {
    for (const content of ['算我一个', '带上我']) {
      assert.equal(routeOf(ask(prompt), content), 'ambient', prompt + ' / ' + content);
    }
  }
  // 同问换人 / 过期 / 退场：共同参与提议同样只认本人且仍有效
  assert.equal(routeOf(ask('我们可以一起去看展吗？', 'u-a'), '带上我', 'u-b'), 'ambient');
  const expiredJoin = ask('我们可以一起去看展吗？');
  assert.equal(routeOf(expiredJoin, '带上我', 'u-a', 1 + expiredJoin.windowMs + 1), 'ambient');
  const departedJoin = ask('我们可以一起去看展吗？');
  departedJoin.leave('g-unit', 'u-a');
  assert.equal(routeOf(departedJoin, '带上我', 'u-a', 2), 'ambient');

  // —— 原拒绝分支保留 ——
  for (const [prompt, content] of [
    ['周末要一起去郊游吗？', '去不了'],
    ['明天一起去看电影吗？', '我有事去不了'],
    ['周末要不要一起去弹吉他？', '没空'],
  ]) {
    assert.equal(routeOf(ask(prompt), content), 'follow', prompt + ' / ' + content);
  }
  // G091 拆句仍有效
  const split = new GroupContext();
  split.invite('g-unit', 'u-a', '你要不要', 1);
  split.invite('g-unit', 'u-a', '一起去打球？', 2);
  assert.equal(routeOf(split, '要！', 'u-a', 3), 'follow');
  // G092 时间短答仍有效
  assert.equal(routeOf(ask('你下周有空吗？'), '周三之后都有空'), 'follow');

  // —— 重复“十”计数：只允许单个“十”连接符；合法十点/二十点仍接 ——
  for (const content of ['周六十点有空', '周六上午十点有空', '周六二十点有空', '周六二十二点有空']) {
    assert.equal(routeOf(ask('你下周有空吗？'), content), 'follow', content);
  }
  for (const content of [
    '周六十十点有空', '周六二十十点有空', '周六十二十点有空',
    '周六上午十十点有空', '周六十 十点有空', '周六十十点以后有空',
  ]) {
    assert.equal(routeOf(ask('你下周有空吗？'), content), 'ambient', content);
  }
});

test('22B-R4:邀请前缀整段识别参与人/时间/提议(成对交叉:主体·归属·时间·钟点·HH:MM·答复型)', () => {
  const ask = (prompt, asker = 'u-a', ctx = new GroupContext(), at = 1) => {
    ctx.invite('g-unit', asker, prompt, at);
    return ctx;
  };
  const routeOf = (ctx, content, sender = 'u-a', now = 2) =>
    ctx.route(msg({ content, senderId: sender }), undefined, null, now);
  const offerPrompts = (prompt) => {
    for (const content of ['要！', '可以', '没问题', '算我一个', '带上我', '一起']) {
      assert.equal(routeOf(ask(prompt), content), 'follow', prompt + ' / ' + content);
    }
  };
  // “可以”是通用短答（非邀请专用），拒绝对照只用邀请专用接受语。
  const rejectPrompts = (prompt) => {
    for (const content of ['要！', '没问题', '算我一个', '带上我', '一起']) {
      assert.equal(routeOf(ask(prompt), content), 'ambient', prompt + ' / ' + content);
    }
  };

  // —— 1. 参与主体 vs 物品归属：人参与动作才接；所有格/定语修饰物品不接 ——
  // 指定对照：mine / mytickets 必须零请求零发送。
  rejectPrompts('我的两个文件能一起删除吗？');
  rejectPrompts('我买的两张票能一起退吗？');
  // 未用于实现的自然改写（同类所有格/定语结构）。
  for (const prompt of [
    '咱们的两张票能一起退吗？',
    '大家的文件能一起删除吗？',
    '我们的快递能一起寄吗？',
    '我买的明晚七点的票能一起退吗？',
  ]) rejectPrompts(prompt);
  // 人参与动作（含“我/咱/大家”）与“你和我”包含式共同参与仍接。
  for (const prompt of [
    '我们可以一起去看展吗？',
    '咱们可以一起去吃火锅吗？',
    '我们周六一起去看展吗？',
    '我明天有空一起吃饭吗？',
    '大家明天一起去看展吗？',
    '你和我一起去看展吗？',
  ]) offerPrompts(prompt);
  // 同一“我和…”结构：含受话人是共同参与，只有第三人则不是对受话人的邀约。
  rejectPrompts('我和小明一起去看展吗？');

  // —— 2. 时间有无与位置（参与人/时间/提议成分整段组合，顺序不限） ——
  for (const prompt of [
    '明天我们一起去喝咖啡吗？',       // 时间在人物前
    '我们明天一起去看展吗？',         // 时间在人物后
    '我们周六有空一起吃饭吗？',       // 时间在人物与提议之间
    '要不要明晚七点一起去看展？',     // 时间在提议后
    '周末一起去看电影吗？',           // 只有时间（省略人物）
    '明天下午三点一起去看展吗？',     // 省略人物+时段+钟点
    '大家周五晚上八点一起吃饭吗？',   // 人物+星期+时段+钟点
  ]) offerPrompts(prompt);
  for (const prompt of [
    '明晚25点一起去看展吗？',
    '明晚25:00一起去看展吗？',
    '上午13点一起去看展吗？',
    '下午25:30一起去看展吗？',
    '上午13:00一起去看展吗？',
    '周六25:61一起去看展吗？',
  ]) rejectPrompts(prompt);

  // —— 3. 中文钟点与 HH:MM：合法时刻接；时间末尾单字不按“放/混一起”排除 ——
  for (const prompt of [
    '明晚七点一起去看展吗？',         // 指定对照 hour
    '明晚七点半一起去看展吗？',
    '周六下午两点半一起去看展吗？',
    '明晚七点一起？',                 // “一起”紧接时间末尾
    '晚上八点一起吃饭吗？',
    '周六下午两点半一起？',
  ]) offerPrompts(prompt);
  for (const prompt of [
    '明晚19:30一起去看展吗？',
    '明天早上7:30一起去看展吗？',
    '周六下午3:30一起打球吗？',
    '今天20:00一起去看电影吗？',
    '下午3:30一起去看展吗？',
    '提醒：明晚七点一起去看展吗？',   // 冒号分句后仍保留完整时间
  ]) offerPrompts(prompt);

  // —— 4. 裸接受与加入型答复的意图区分（代办 vs 共同参与） ——
  for (const content of ['要！', '没问题', '可以']) {
    assert.equal(routeOf(ask('要不要我帮你办理？'), content), 'follow', 'agency / ' + content);
  }
  for (const content of ['算我一个', '带上我', '一起']) {
    assert.equal(routeOf(ask('要不要我帮你办理？'), content), 'ambient', 'agency / ' + content);
  }
  for (const content of ['要！', '没问题', '算我一个', '带上我', '一起']) {
    assert.equal(routeOf(ask('明晚七点一起去看展吗？'), content), 'follow', 'joint-time / ' + content);
  }
  // 省略人物的时间邀请仍保留邀请拒绝分支。
  assert.equal(routeOf(ask('明晚七点一起去看展吗？'), '去不了'), 'follow');
});

test('22C:限制条件提问与本人短答(成对正反:无问号/标点/转述/公告/他人/换前问/换人/插话/过期/退场/无关否定)', () => {
  const ask = (prompt, asker = 'u-a', ctx = new GroupContext(), at = 1) => {
    ctx.invite('g-unit', asker, prompt, at);
    return ctx;
  };
  const routeOf = (ctx, content, sender = 'u-a', now = 2) =>
    ctx.route(msg({ content, senderId: sender }), undefined, null, now);

  // —— 1. 无问号省略（问句识别贡献） vs 陈述/其它“吗”句不升级 ——
  for (const [prompt, content] of [
    ['好，那我帮你查下附近面馆，你有忌口吗', '不吃香菜'], // G085 原句（无问号）
    ['你有忌口吗', '没有'],                               // 只靠问句识别：通用短答
    ['你有忌口吗', '不知道'],
    ['有什么忌口吗', '不吃香菜'],
    ['你有什么忌口', '不吃香菜'],                         // 无问号 wh 省略
    ['你不能吃辣吗', '不吃辣'],
    ['你吃不了辣吗', '吃不了辣'],
    ['你对海鲜过敏吗', '对海鲜过敏'],
    ['你对什么过敏', '对花生过敏'],
    ['你能吃辣吗', '吃不了辣'],
    ['你吃不吃辣', '不吃辣'],
    ['有忌口吗', '不吃香菜'],
    ['有没有忌口', '没有忌口'],
    ['你没有忌口吗', '没有'],
    ['那你有忌口吗', '不吃香菜'],
    ['好！那我帮你查下附近面馆，你有忌口吗', '不吃香菜'], // 感叹号分句后的末句
  ]) assert.equal(routeOf(ask(prompt), content), 'follow', '无问号正例 ' + prompt + ' / ' + content);
  for (const [prompt, content] of [
    ['你有忌口', '不吃香菜'],          // 陈述句不升级
    ['你不能吃辣', '不吃辣'],
    ['你有忌口的东西', '不吃香菜'],
    ['你过敏', '对海鲜过敏'],
    ['你对海鲜过敏', '对海鲜过敏'],
    ['你吃辣吗？', '不吃辣'],          // 显式限制条件之外不扩（偏好问句）
    ['你吃饭了吗', '没有'],            // 其它“吗”句不升级为待答问题
    ['记得，需要我帮你报名吗', '没有'],
    ['你明天有空吗', '有空'],
    ['你吃了吗', '没有'],
  ]) assert.equal(routeOf(ask(prompt), content), 'ambient', '不升级 ' + prompt + ' / ' + content);

  // —— 2. 带标点 ——
  for (const [prompt, content] of [
    ['你有忌口吗？', '不吃香菜！'],
    ['你有忌口吗？', '不吃香菜。'],
    ['你有忌口吗？', '不吃香菜～'],
    ['你有什么忌口吗？', '不吃香菜'],
    ['你有忌口吗？', '忌口：香菜'],
    ['你对海鲜过敏吗？', '我对海鲜过敏'],
    ['你有忌口吗？', '没有忌口'],
    ['你有忌口吗？', '不挑食'],
    ['你有什么不吃的吗？', '不能吃辣'],
    ['你忌口吗？', '不吃香菜'],
    ['你对什么过敏？', '对花生过敏'],
    ['你不能吃什么？', '不能吃海鲜'],
    ['你吃不吃香菜', '不吃香菜'],
    ['你有没有忌口？', '不吃香菜'],
    ['你过敏吗？', '对海鲜过敏'],
  ]) assert.equal(routeOf(ask(prompt), content), 'follow', '标点正例 ' + prompt + ' / ' + content);
  // 成对反例：无对象否定/单字/多分句/无关否定不接（以“吗”结尾的反问走既有追问续接闸，不在此）
  for (const content of ['不吃', '不能吃', '吃不了', '不喝', '忌口', '过敏', '面', '不吃香菜，谢谢', '并不是不吃', '不喜欢', '不好吃', '今天不吃']) {
    assert.equal(routeOf(ask('你有忌口吗？'), content), 'ambient', '不成答案 ' + content);
  }

  // —— 3. 引用转述（问句侧 + 回答侧） ——
  for (const [prompt, content] of [
    ['小明说你有忌口吗？', '不吃香菜'],
    ['刚才小明说，你有忌口吗？', '不吃香菜'],
    ['老板问你有忌口吗', '不吃香菜'],
    ['刚才老板问，你有忌口吗？', '不吃香菜'],
    ['「你有忌口吗？」', '不吃香菜'],
    ['转发：你有忌口吗？', '不吃香菜'],
    ['你有忌口吗？', '他说不吃香菜'],
    ['你有忌口吗？', '她说她不吃辣'],
    ['你有忌口吗？', '他说「不吃香菜」'],
    ['你有忌口吗？', '听说他不吃香菜'],
  ]) assert.equal(routeOf(ask(prompt), content), 'ambient', '引用转述 ' + prompt + ' / ' + content);

  // —— 4. 公告 ——
  for (const [prompt, content] of [
    ['你有忌口吗？', '通知：食堂明天起停供香菜'],
    ['你有忌口吗？', '群公告：明天停水'],
    ['你有忌口吗？', '转发：明天停课'],
    ['群公告：你有忌口吗', '不吃香菜'],
    ['通知：明天停电，你有忌口吗', '不吃香菜'],
  ]) assert.equal(routeOf(ask(prompt), content), 'ambient', '公告 ' + prompt + ' / ' + content);

  // —— 5. 他人偏好（问句侧 + 回答侧） ——
  for (const [prompt, content] of [
    ['你有忌口吗？', '他不吃香菜'],
    ['你有忌口吗？', '她不吃辣'],
    ['你有忌口吗？', '我朋友不吃香菜'],
    ['你有忌口吗？', '我室友不能吃海鲜'],
    ['你有忌口吗？', '我妈妈对海鲜过敏'],
    ['你有忌口吗？', '我朋友没有忌口'],
    ['你有忌口吗？', '小明不吃香菜'],
    ['他有忌口吗？', '不吃香菜'],
    ['你朋友有忌口吗？', '不吃香菜'],
    ['你们有忌口吗？', '不吃香菜'],
    ['大家有忌口吗', '不吃香菜'],
  ]) assert.equal(routeOf(ask(prompt), content), 'ambient', '他人偏好 ' + prompt + ' / ' + content);

  // —— 6. 同句换前问：同一限制短答，前问不是限制条件提问就不接 ——
  for (const prompt of [
    '你晚饭吃啥？', '你吃饭了吗？', '你报名了吗？', '设备已经断电了吗？',
    '周末要一起去郊游吗？', '你明天有空吗？', '你工作几年了？', '你喜欢这个配色吗？',
    '这两个文件可以一起删除吗？', '你昨天和谁一起吃饭？',
  ]) assert.equal(routeOf(ask(prompt), '不吃香菜'), 'ambient', '同句换前问 ' + prompt);
  assert.equal(routeOf(ask('你晚饭吃啥？'), '不吃香菜'), 'ambient');
  // 成对正例：前问是限制条件提问时同一句接住。
  for (const prompt of ['你有忌口吗', '你有忌口吗？', '你有什么忌口吗？', '你有没有忌口', '你对什么过敏？', '你不能吃什么？']) {
    assert.equal(routeOf(ask(prompt), '不吃香菜'), 'follow', '同句正例 ' + prompt);
  }

  // —— 7. 换人 ——
  assert.equal(routeOf(ask('你有忌口吗？', 'u-a'), '不吃香菜', 'u-b'), 'ambient');
  assert.equal(routeOf(ask('你有忌口吗', 'u-a'), '不吃香菜', 'u-b'), 'ambient');
  assert.equal(routeOf(ask('你有忌口吗？', 'u-b'), '不吃香菜', 'u-a'), 'ambient');
  assert.equal(routeOf(ask('你有忌口吗？', 'u-a'), '没有', 'u-b'), 'ambient');

  // —— 8. 插话：插话不吃本人短答；插话后本人回题仍接（含按人待答槽） ——
  { const ctx = ask('你有忌口吗？'); assert.equal(routeOf(ctx, '我先看看。', 'u-b'), 'ambient'); assert.equal(routeOf(ctx, '不吃香菜', 'u-a', 3), 'follow'); }
  { const ctx = ask('你有忌口吗？'); assert.equal(routeOf(ctx, '不吃香菜', 'u-b'), 'ambient'); assert.equal(routeOf(ctx, '不吃香菜', 'u-a', 3), 'follow'); }
  { const ctx = ask('你有忌口吗'); assert.equal(routeOf(ctx, '我先看看。', 'u-b'), 'ambient'); assert.equal(routeOf(ctx, '不吃香菜', 'u-a', 3), 'follow'); }
  { const ctx = ask('你有忌口吗？', 'u-a', new GroupContext(), 1); ctx.invite('g-unit', 'u-b', '你下周有空吗？', 2); assert.equal(routeOf(ctx, '不吃香菜', 'u-a', 3), 'follow'); }

  // —— 9. 过期 ——
  { const ctx = ask('你有忌口吗？'); assert.equal(routeOf(ctx, '不吃香菜', 'u-a', 1 + ctx.windowMs + 1), 'ambient'); }
  { const ctx = ask('你有忌口吗'); assert.equal(routeOf(ctx, '不吃香菜', 'u-a', 1 + ctx.windowMs + 1), 'ambient'); }
  // 按人待答槽过期：问的是 u-a，另一个问题给 u-b 后槽位保留，过期后不再接。
  { const ctx = new GroupContext({ windowMs: 1000 }); ask('你有忌口吗？', 'u-a', ctx, 1); ctx.invite('g-unit', 'u-b', '你下周有空吗？', 2);
    assert.equal(routeOf(ctx, '不吃香菜', 'u-a', 3), 'follow');
    assert.equal(routeOf(ask('你有忌口吗？', 'u-a', new GroupContext({ windowMs: 1000 }), 1), '不吃香菜', 'u-a', 1002), 'ambient'); }
  { const ctx2 = new GroupContext({ windowMs: 1000 }); ask('你有忌口吗？', 'u-a', ctx2, 1); ctx2.invite('g-unit', 'u-b', '你下周有空吗？', 2);
    assert.equal(routeOf(ctx2, '不吃香菜', 'u-a', 1002), 'ambient'); }

  // —— 10. 退场 ——
  { const ctx = ask('你有忌口吗？'); assert.equal(routeOf(ctx, '先这样'), 'close'); ctx.leave('g-unit', 'u-a'); assert.equal(routeOf(ctx, '不吃香菜', 'u-a', 3), 'ambient'); }
  { const ctx = ask('你有忌口吗'); ctx.leave('g-unit', 'u-a'); assert.equal(routeOf(ctx, '不吃香菜'), 'ambient'); }
  { const ctx = ask('你有忌口吗？'); ctx.leave('g-unit'); assert.equal(routeOf(ctx, '不吃香菜'), 'ambient'); }

  // —— 11. 无关否定 ——
  for (const content of ['没带伞', '今天没有下雨', '没空', '没有零钱', '不去了', '没看到', '没停车位', '不饿', '没胃口']) {
    assert.equal(routeOf(ask('你有忌口吗？'), content), 'ambient', '无关否定 ' + content);
    assert.equal(routeOf(ask('你有忌口吗'), content), 'ambient', '无关否定(无问号) ' + content);
  }
});

test('22C-R1:限制条件主体/转述/答案匹配(成对正反:本人第三人/冒号转述公告/饮食过敏接触/习语)', () => {
  const ask = (prompt, asker = 'u-a', ctx = new GroupContext(), at = 1) => {
    ctx.invite('g-unit', asker, prompt, at);
    return ctx;
  };
  const routeOf = (ctx, content, sender = 'u-a', now = 2) =>
    ctx.route(msg({ content, senderId: sender }), undefined, null, now);

  // —— 1. 问的是本人还是第三人：同一回答换问句主体；同一问句换回答主体；省略主语保留 ——
  for (const prompt of ['你有忌口吗', '你有忌口吗？', '你对海鲜过敏吗', '你对什么过敏？']) {
    assert.equal(routeOf(ask(prompt), '不吃香菜'), 'follow', '本人问句接本人短答 ' + prompt);
  }
  for (const prompt of [
    '他对海鲜过敏吗', '他对海鲜过敏吗？', '小王对花粉过敏吗', '小王对花粉过敏吗？',
    '他对什么过敏', '他过敏吗', '他过敏吗？', '我朋友对海鲜过敏吗', '我朋友过敏吗',
    '你朋友过敏吗', '你妈妈对海鲜过敏吗', '你们过敏吗', '你俩过敏吗', '您们过敏吗',
    '小王海鲜过敏吗', '小王过敏吗',
    '她对海鲜过敏吗', '他们过敏吗',
  ]) assert.equal(routeOf(ask(prompt), '不吃香菜'), 'ambient', '第三人问句不接 ' + prompt);
  for (const [prompt, ok, bad] of [
    ['你有忌口吗？', '我不吃香菜', '他不吃香菜'],
    ['你有忌口吗？', '我不吃香菜', '我朋友不吃香菜'],
    ['你有忌口吗？', '我不吃香菜', '她说她不吃辣'],
    ['你对海鲜过敏吗？', '我对海鲜过敏', '他对海鲜过敏'],
    ['你对海鲜过敏吗？', '我对海鲜过敏', '我妈妈对海鲜过敏'],
    ['你对海鲜过敏吗？', '我对海鲜过敏', '我朋友对海鲜过敏'],
  ]) {
    assert.equal(routeOf(ask(prompt), ok), 'follow', '同问本人回答接 ' + prompt + ' / ' + ok);
    assert.equal(routeOf(ask(prompt), bad), 'ambient', '同问他人回答不接 ' + prompt + ' / ' + bad);
  }
  for (const [prompt, content] of [
    ['对海鲜过敏吗', '对海鲜过敏'],
    ['对什么过敏', '对花生过敏'],
    ['过敏吗', '对花生过敏'],
    ['过敏吗？', '对花生过敏'],
    ['海鲜过敏吗', '对海鲜过敏'],
    ['你海鲜过敏吗', '对海鲜过敏'],
    ['你平时对海鲜过敏吗？', '对海鲜过敏'],
    ['不能吃辣吗', '不吃辣'],
    ['吃不吃辣', '不吃辣'],
  ]) assert.equal(routeOf(ask(prompt), content), 'follow', '省略主语自然问句 ' + prompt + ' / ' + content);

  // —— 2. 冒号截断前保留转述/公告证据：成对验证 ——
  for (const prompt of [
    '你有忌口吗',
    '是这样的：你有忌口吗',
    '补充一下：你有忌口吗',
    '我帮你查了下菜单：你有忌口吗',
    '请问：你有忌口吗',
    '我想问：你有忌口吗',
    '补充一下，你有忌口吗',
    '提醒：明天12:30，你有忌口吗',
    '明天12:30：你有忌口吗',
    '明晚19:30，你有忌口吗',
  ]) assert.equal(routeOf(ask(prompt), '不吃香菜'), 'follow', '直接问句/前置解释 ' + prompt);
  for (const prompt of [
    '小王问：你有忌口吗',
    '小王问：你有忌口吗？',
    '小明说：你有忌口吗？',
    '他说：你有忌口吗',
    '老板问：你有忌口吗',
    '刚才小明说，你有忌口吗？',
    '小王说：明天12:30，你有忌口吗',
    '转述：你有忌口吗',
    '引用：你有忌口吗',
  ]) assert.equal(routeOf(ask(prompt), '不吃香菜'), 'ambient', '转述问句不接 ' + prompt);
  for (const prompt of [
    '群公告：你有忌口吗',
    '转发：你有忌口吗？',
    '通知：明天停电，你有忌口吗',
    '刚刚群公告：你有忌口吗',
    '转发通知：你有忌口吗',
  ]) assert.equal(routeOf(ask(prompt), '不吃香菜'), 'ambient', '公告问句不接 ' + prompt);
  assert.equal(routeOf(ask('明天12:30：你有忌口吗'), '不吃香菜'), 'follow');
  assert.equal(routeOf(ask('提醒：明天12:30，你有忌口吗'), '不吃香菜'), 'follow');

  // —— 3. 饮食忌口 / 过敏 / 接触限制：通用否定加任意宾语不证明相关 ——
  for (const [prompt, content] of [
    ['你有忌口吗', '不吃香菜'],
    ['你有忌口吗？', '我不吃香菜'],
    ['你有忌口吗？', '不吃辣'],
    ['你有忌口吗？', '不能吃海鲜'],
    ['你不能吃什么？', '不能吃海鲜'],
    ['你平时不能吃什么', '不喝咖啡'],
    ['你忌口吗？', '没有忌口'],
    ['你有忌口吗？', '忌口：香菜'],
    ['你对海鲜过敏吗', '对海鲜过敏'],
    ['你对什么过敏？', '对花粉过敏'],
    ['你过敏吗？', '对海鲜过敏'],
    ['你有什么忌口吗？', '不吃香菜'],
  ]) assert.equal(routeOf(ask(prompt), content), 'follow', '饮食/过敏本人短答 ' + prompt + ' / ' + content);
  for (const content of ['我不碰电脑', '不能碰高压线', '不碰海鲜', '不能沾水', '不沾酒']) {
    assert.equal(routeOf(ask('你有忌口吗'), content), 'ambient', '接触限制不接 ' + content);
  }
  for (const content of ['我不吃这套', '我不吃这一套', '我不吃他那套', '我不吃那一套', '不能吃太多', '不吃这个']) {
    assert.equal(routeOf(ask('你有忌口吗？'), content), 'ambient', '习语/指代/程度不接 ' + content);
  }
  for (const content of ['他不吃香菜', '我朋友不吃香菜', '我室友不能吃海鲜', '我妈妈对海鲜过敏', '我朋友没有忌口', '小明不吃香菜']) {
    assert.equal(routeOf(ask('你有忌口吗？'), content), 'ambient', '他人回答不接 ' + content);
  }
});

test('拒绝标为 PNG 的非图片响应', async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response('not a PNG');
    await assert.rejects(fetchImageBlock(image('A')), /PNG/);
  } finally {
    globalThis.fetch = original;
  }
});

test('标签形状逐字:（图 i/n · 来源：<来源>），跨人讨论与同人拆发分开', () => {
  assert.equal(renderImageLabel(1, 2, ANCHOR_SOURCE_LABEL.own), '（图 1/2 · 来源：本条消息自带）');
  assert.equal(renderImageLabel(2, 2, ANCHOR_SOURCE_LABEL.quote), '（图 2/2 · 来源：对方引用的那条消息）');
  assert.equal(renderImageLabel(1, 1, ANCHOR_SOURCE_LABEL.same), '（图 1/1 · 来源：同一个人刚发的那条）');
  assert.deepEqual(Object.values(ANCHOR_SOURCE_LABEL).sort(),
    ['同一个人刚发的那条', '对方引用的那条消息', '本条消息自带', '讨论中其他群友发的图'].sort());
});

test('本条自带图 → own_attachment,且不再从别处补', () => {
  const anchor = createGroupAnchor();
  anchor.note(SCOPE, msg({ messageId: 'm0', senderId: 'u-b', content: '看这个', images: [image('B')] }), 1);
  anchor.note(SCOPE, msg({ messageId: 'm1', content: '这两张哪个好？', images: [image('A1'), image('A2')], isMention: true }), 2);
  const out = anchor.select({ scope: SCOPE, trigger: msg({ messageId: 'm1', content: '这两张哪个好？', images: [image('A1'), image('A2')] }), anchorSeq: 2 });
  assert.equal(out.evidence, 'own_attachment');
  assert.deepEqual(out.selectedMedia.map((m) => m.attachmentIndex), [0, 1]);
  assert.ok(out.selectedMedia.every((m) => m.sourceKind === 'own'));
});

test('本句完整、无图、无引用 → standalone(窗内别人的图一张都不带)', () => {
  const anchor = createGroupAnchor();
  anchor.note(SCOPE, msg({ messageId: 'm0', senderId: 'u-b', content: '看这个', images: [image('B')] }), 1);
  const trigger = msg({ messageId: 'm1', senderId: 'u-c', content: '会议改到几楼了？', isMention: true });
  anchor.note(SCOPE, trigger, 2);
  const out = anchor.select({ scope: SCOPE, trigger, anchorSeq: 2 });
  assert.equal(out.evidence, 'standalone');
  assert.equal(out.selectedMedia.length, 0);
});

test('含「那张」也不单独触发补图(旧指代路径的老毛病)', () => {
  const anchor = createGroupAnchor();
  anchor.note(SCOPE, msg({ messageId: 'm0', senderId: 'u-b', content: '看这个', images: [image('B')] }), 1);
  const trigger = msg({ messageId: 'm1', senderId: 'u-c', content: '昨天那张海报不用了，会议改到几楼了？', isMention: true });
  anchor.note(SCOPE, trigger, 2);
  assert.equal(anchor.select({ scope: SCOPE, trigger, anchorSeq: 2 }).selectedMedia.length, 0);
});

test('明确引用 → exact_quote;真人那条被引用的消息也查得到', () => {
  const anchor = createGroupAnchor();
  anchor.note(SCOPE, msg({ messageId: 'm0', senderId: 'u-a', content: '看这个', images: [image('A')] }), 1);
  const trigger = msg({ messageId: 'm1', senderId: 'u-c', content: '这张图里是什么颜色？', replyToMessageId: 'm0', isMention: true });
  anchor.note(SCOPE, trigger, 2);
  const out = anchor.select({ scope: SCOPE, trigger, anchorSeq: 2 });
  assert.equal(out.evidence, 'exact_quote');
  assert.deepEqual(out.selectedMedia.map((m) => m.messageId), ['m0']);
  assert.equal(out.selectedMedia[0].sourceKind, 'quote');
});

test('截止序号:等待期间才到的消息选不进来', () => {
  const anchor = createGroupAnchor();
  anchor.note(SCOPE, msg({ messageId: 'm0', senderId: 'u-a', content: '看这个', images: [image('A')] }), 1);
  const trigger = msg({ messageId: 'm1', senderId: 'u-c', content: '这张图里是什么？', replyToMessageId: 'm0', isMention: true });
  anchor.note(SCOPE, trigger, 2);
  anchor.note(SCOPE, msg({ messageId: 'm2', senderId: 'u-d', content: '我也发一张', images: [image('F')] }), 3);
  // 入口锁的是触发那条自己的序号(2),F 的序号 3 在截止之后。
  const out = anchor.select({ scope: SCOPE, trigger, anchorSeq: 2 });
  assert.deepEqual(out.selectedMedia.map((m) => m.messageId), ['m0']);
});

test('引用未命中 → missing + unavailable(不许拿别的图兜底)', () => {
  const anchor = createGroupAnchor();
  anchor.note(SCOPE, msg({ messageId: 'm0', senderId: 'u-a', content: '看这个', images: [image('A')] }), 1);
  const trigger = msg({ messageId: 'm1', senderId: 'u-c', content: '这张图里写了什么？', replyToMessageId: 'm-absent', isMention: true });
  anchor.note(SCOPE, trigger, 2);
  const out = anchor.select({ scope: SCOPE, trigger, anchorSeq: 2 });
  assert.equal(out.evidence, 'missing');
  assert.equal(out.disposition, 'unavailable');
  assert.equal(out.selectedMedia.length, 0);
});

test('同人续接:必须"该人刚收到成功答复"才成立', () => {
  const anchor = createGroupAnchor();
  anchor.note(SCOPE, msg({ messageId: 'm0', content: '这张图是什么？', images: [image('A')], isMention: true }), 1);
  const trigger = msg({ messageId: 'm1', content: '你觉得它旁边那个呢？' });
  anchor.note(SCOPE, trigger, 2);
  const before = anchor.select({ scope: SCOPE, trigger, anchorSeq: 2 });
  assert.equal(before.evidence, 'standalone', '没记可靠实发 ⇒ 不算同串');
  anchor.markAnswered(SCOPE, 'm0');
  const after = anchor.select({ scope: SCOPE, trigger, anchorSeq: 2 });
  assert.equal(after.evidence, 'same_exchange');
  assert.equal(after.selectedMedia[0].sourceKind, 'same');
});

test('同一人已切主题 → 不把旧图拉回来', () => {
  const anchor = createGroupAnchor();
  anchor.note(SCOPE, msg({ messageId: 'm0', content: '这张图是什么？', images: [image('A')], isMention: true }), 1);
  anchor.markAnswered(SCOPE, 'm0');
  const trigger = msg({ messageId: 'm1', content: '明天几点开会？', isMention: true });
  anchor.note(SCOPE, trigger, 2);
  assert.equal(anchor.select({ scope: SCOPE, trigger, anchorSeq: 2 }).selectedMedia.length, 0);
});

test('同人多组独立候选 → ambiguous(不许两张都带)', () => {
  const anchor = createGroupAnchor();
  anchor.note(SCOPE, msg({ messageId: 'm0', content: '这张图是什么？', images: [image('A')], isMention: true }), 1);
  anchor.markAnswered(SCOPE, 'm0');
  anchor.note(SCOPE, msg({ messageId: 'm1', content: '还有这个', images: [image('B')] }), 2);
  const trigger = msg({ messageId: 'm2', content: '你觉得刚才那个呢？' });
  anchor.note(SCOPE, trigger, 3);
  const out = anchor.select({ scope: SCOPE, trigger, anchorSeq: 3 });
  assert.equal(out.evidence, 'ambiguous');
  assert.equal(out.disposition, 'clarify');
  assert.equal(out.selectedMedia.length, 0);
});

test('A 的对话窗口不替 B 授权:别人插话追问不带 A 的图', () => {
  const anchor = createGroupAnchor();
  anchor.note(SCOPE, msg({ messageId: 'm0', content: '这张图是什么？', images: [image('A')], isMention: true }), 1);
  anchor.markAnswered(SCOPE, 'm0');
  const trigger = msg({ messageId: 'm1', senderId: 'u-b', senderName: '乙', content: '你觉得呢？' });
  anchor.note(SCOPE, trigger, 2);
  assert.equal(anchor.select({ scope: SCOPE, trigger, anchorSeq: 2 }).selectedMedia.length, 0);
});

test('显示昵称不是身份:同昵称不同 senderId 不合并', () => {
  const anchor = createGroupAnchor();
  anchor.note(SCOPE, msg({ messageId: 'm0', senderId: 'u-a', senderName: '甲', content: '这张图是什么？', images: [image('A')], isMention: true }), 1);
  anchor.markAnswered(SCOPE, 'm0');
  const trigger = msg({ messageId: 'm1', senderId: 'u-x', senderName: '甲', content: '你觉得它旁边那个呢？' });
  anchor.note(SCOPE, trigger, 2);
  assert.equal(anchor.select({ scope: SCOPE, trigger, anchorSeq: 2 }).selectedMedia.length, 0);
});

test('重复事件幂等:同 messageId 不重复加入;附件索引稳定', () => {
  const anchor = createGroupAnchor();
  const one = msg({ messageId: 'm0', images: [image('A1'), image('A2')] });
  anchor.note(SCOPE, one, 1);
  anchor.note(SCOPE, one, 1);
  assert.equal(anchor.snapshots(SCOPE).length, 1);
  assert.deepEqual(anchor.snapshots(SCOPE)[0].attachmentRefs.map((r) => r.index), [0, 1]);
});

test('/重置 作废索引与锚:clear 后旧关系不复活', () => {
  const anchor = createGroupAnchor();
  anchor.note(SCOPE, msg({ messageId: 'm0', content: '这张图是什么？', images: [image('A')], isMention: true }), 1);
  anchor.markAnswered(SCOPE, 'm0');
  anchor.clear(SCOPE);
  const trigger = msg({ messageId: 'm1', content: '你觉得它旁边那个呢？' });
  anchor.note(SCOPE, trigger, 1);
  assert.equal(anchor.select({ scope: SCOPE, trigger, anchorSeq: 1 }).selectedMedia.length, 0);
});

test('续接标记:裸指代词表不够,「那张」不单独成立', () => {
  assert.equal(hasContinuationRef('你觉得它旁边那个呢？'), true);
  assert.equal(hasContinuationRef('你觉得刚才那个呢？'), true);
  assert.equal(hasContinuationRef('明天几点开会？'), false);
  assert.equal(hasContinuationRef('会议改到几楼了？'), false);
  assert.equal(hasContinuationRef(''), false);
  assert.equal(hasContinuationRef(null), false);
});

test('纯自发焦点也能同人续接(无 @/无「你」):同 senderId + 可靠实发 + 唯一候选', () => {
  const anchor = createGroupAnchor();
  anchor.note(SCOPE, msg({ messageId: 'm0', content: '看这个', images: [image('A')] }), 1);
  anchor.markAnswered(SCOPE, 'm0');
  anchor.note(SCOPE, msg({ messageId: 'm1', content: '这个呢' }), 2);
  const out = anchor.select({ scope: SCOPE, trigger: null, anchorSeq: 2, mode: 'self' });
  assert.equal(out.evidence, 'same_exchange');
  assert.deepEqual(out.selectedMedia.map((m) => m.messageId), ['m0']);
  assert.equal(out.selectedMedia[0].sourceKind, 'same');
});

test('纯自发续接仍要可靠实发:她没真答过那张图就不带', () => {
  const anchor = createGroupAnchor();
  anchor.note(SCOPE, msg({ messageId: 'm0', content: '看这个', images: [image('A')] }), 1);
  anchor.note(SCOPE, msg({ messageId: 'm1', content: '这个呢' }), 2);
  const out = anchor.select({ scope: SCOPE, trigger: null, anchorSeq: 2, mode: 'self' });
  assert.equal(out.evidence, 'standalone');
  assert.equal(out.selectedMedia.length, 0);
});

test('纯自发续接:多组独立候选仍 ambiguous(不许两张都带)', () => {
  const anchor = createGroupAnchor();
  anchor.note(SCOPE, msg({ messageId: 'm0', content: '看这个', images: [image('A')] }), 1);
  anchor.markAnswered(SCOPE, 'm0');
  anchor.note(SCOPE, msg({ messageId: 'm1', content: '还有这个', images: [image('B')] }), 2);
  anchor.markAnswered(SCOPE, 'm1');
  anchor.note(SCOPE, msg({ messageId: 'm2', content: '这个呢' }), 3);
  const out = anchor.select({ scope: SCOPE, trigger: null, anchorSeq: 3, mode: 'self' });
  assert.equal(out.evidence, 'ambiguous');
  assert.equal(out.disposition, 'clarify');
  assert.equal(out.selectedMedia.length, 0);
});

test('同人续接:该人后来 @ 开了新话题(那句不是接着说这张图)→ 不带旧图', () => {
  const anchor = createGroupAnchor();
  anchor.note(SCOPE, msg({ messageId: 'm0', content: '看这个', images: [image('A')] }), 1);
  anchor.markAnswered(SCOPE, 'm0');
  anchor.note(SCOPE, msg({ messageId: 'm1', content: '明天几点开会？', isMention: true }), 2);
  anchor.note(SCOPE, msg({ messageId: 'm2', content: '这个呢' }), 3);
  const out = anchor.select({ scope: SCOPE, trigger: null, anchorSeq: 3, mode: 'self' });
  assert.equal(out.evidence, 'standalone');
  assert.equal(out.selectedMedia.length, 0);
});

test('同人续接:该人后来 @ 但那句就是接着说这张图 → 不算打断,照旧带', () => {
  const anchor = createGroupAnchor();
  anchor.note(SCOPE, msg({ messageId: 'm0', content: '看这个', images: [image('A')] }), 1);
  anchor.markAnswered(SCOPE, 'm0');
  anchor.note(SCOPE, msg({ messageId: 'm1', content: '这张是什么', isMention: true }), 2);
  anchor.note(SCOPE, msg({ messageId: 'm2', content: '这个呢' }), 3);
  const out = anchor.select({ scope: SCOPE, trigger: null, anchorSeq: 3, mode: 'self' });
  assert.equal(out.evidence, 'same_exchange');
  assert.deepEqual(out.selectedMedia.map((m) => m.messageId), ['m0']);
});

test('时间窗:3 小时前同一人的图 + 现在「这个呢」→ 零图(时钟可注入)', () => {
  const base = 1_700_000_000_000;
  let clock = base;
  const anchor = createGroupAnchor({ now: () => clock });
  anchor.note(SCOPE, msg({ messageId: 'm0', content: '看这个', images: [image('A')] }), 1);
  anchor.markAnswered(SCOPE, 'm0');
  clock = base + 3 * 60 * 60 * 1000;
  anchor.note(SCOPE, msg({ messageId: 'm1', content: '这个呢' }), 2);
  const out = anchor.select({ scope: SCOPE, trigger: null, anchorSeq: 2, mode: 'self' });
  assert.equal(out.evidence, 'standalone');
  assert.equal(out.selectedMedia.length, 0);
});

test('时间窗:窗口内(1 分钟后)同一人的图照旧带', () => {
  const base = 1_700_000_000_000;
  let clock = base;
  const anchor = createGroupAnchor({ now: () => clock });
  anchor.note(SCOPE, msg({ messageId: 'm0', content: '看这个', images: [image('A')] }), 1);
  anchor.markAnswered(SCOPE, 'm0');
  clock = base + 60_000;
  anchor.note(SCOPE, msg({ messageId: 'm1', content: '这个呢' }), 2);
  const out = anchor.select({ scope: SCOPE, trigger: null, anchorSeq: 2, mode: 'self' });
  assert.equal(out.evidence, 'same_exchange');
  assert.deepEqual(out.selectedMedia.map((m) => m.messageId), ['m0']);
});

test('自发焦点不选搜索命令/在叫别人的消息/戳表情;没有合格焦点就 skip', () => {
  const anchor = createGroupAnchor();
  anchor.note(SCOPE, msg({ messageId: 'm0', content: '搜本 关键词' }), 1, { kind: 'search-command' });
  anchor.note(SCOPE, msg({ messageId: 'm1', content: '在叫你呢', mentionsOthers: true }), 2);
  anchor.note(SCOPE, msg({ messageId: 'm2', content: '', isPoke: true }), 3);
  const none = anchor.select({ scope: SCOPE, trigger: null, anchorSeq: 3, mode: 'self' });
  assert.equal(none.evidence, 'skip');
  assert.equal(none.disposition, 'skip');
  anchor.note(SCOPE, msg({ messageId: 'm3', content: '今天天气不错' }), 4);
  const out = anchor.select({ scope: SCOPE, trigger: null, anchorSeq: 4, mode: 'self' });
  assert.equal(out.anchorId, 'm3');
});

test('自发焦点:最新一条是戳/表情时,往前找真正的真人消息', () => {
  const anchor = createGroupAnchor();
  anchor.note(SCOPE, msg({ messageId: 'm0', content: '今天天气不错' }), 1);
  anchor.note(SCOPE, msg({ messageId: 'm1', content: '', isPoke: true }), 2);
  const out = anchor.select({ scope: SCOPE, trigger: null, anchorSeq: 2, mode: 'self' });
  assert.equal(out.anchorId, 'm0');
});

test('引用她出站的那条(knownOutboundIds 命中)→ exact_quote,不报不可用', () => {
  const anchor = createGroupAnchor();
  const trigger = msg({ messageId: 'm1', content: '刚才那条说的什么？', replyToMessageId: 'out-1', isMention: true });
  anchor.note(SCOPE, trigger, 1);
  const out = anchor.select({ scope: SCOPE, trigger, anchorSeq: 1, knownOutboundIds: ['out-1'] });
  assert.equal(out.evidence, 'exact_quote');
  assert.equal(out.disposition, 'answer');
  assert.equal(out.selectedMedia.length, 0);
});

test('引用未命中且不是她的出站 → 仍 missing/unavailable', () => {
  const anchor = createGroupAnchor();
  const trigger = msg({ messageId: 'm1', content: '这张图里写了什么？', replyToMessageId: 'm-absent', isMention: true });
  anchor.note(SCOPE, trigger, 1);
  const out = anchor.select({ scope: SCOPE, trigger, anchorSeq: 1, knownOutboundIds: [] });
  assert.equal(out.evidence, 'missing');
  assert.equal(out.disposition, 'unavailable');
});

test('markAnswered 收多个 id;空值/未定义不记', () => {
  const anchor = createGroupAnchor();
  anchor.note(SCOPE, msg({ messageId: 'm0', content: '看这个', images: [image('A')] }), 1);
  anchor.note(SCOPE, msg({ messageId: 'm1', content: '这个呢' }), 2);
  anchor.markAnswered(SCOPE, null, undefined, '', 'm0');
  assert.equal(anchor.select({ scope: SCOPE, trigger: null, anchorSeq: 2, mode: 'self' }).evidence, 'same_exchange');
});

test('answeredByScope 随快照淘汰剪枝:被淘汰的 id 不再算「已答复」', () => {
  const anchor = createGroupAnchor({ maxSnapshots: 2 });
  anchor.note(SCOPE, msg({ messageId: 'm0', content: '看这个', images: [image('A')] }), 1);
  anchor.markAnswered(SCOPE, 'm0');
  anchor.note(SCOPE, msg({ messageId: 'm1', content: '闲聊一' }), 2);
  anchor.note(SCOPE, msg({ messageId: 'm2', content: '闲聊二' }), 3);
  assert.deepEqual(anchor.snapshots(SCOPE).map((s) => s.id), ['m1', 'm2']);
  anchor.note(SCOPE, msg({ messageId: 'm0', content: '看这个', images: [image('A')] }), 4);
  const trigger = msg({ messageId: 'm3', content: '这个呢' });
  anchor.note(SCOPE, trigger, 5);
  const out = anchor.select({ scope: SCOPE, trigger, anchorSeq: 5 });
  assert.equal(out.evidence, 'standalone');
  assert.equal(out.selectedMedia.length, 0);
});

test('22D:协议转向保留本人未答题到既有按人待答槽(不跟随普通追问·零送达恢复·原窗口过期·非本人不受影响)', () => {
  const markers = ['你'];
  const m = (senderId, content) => ({ targetId: 'g', senderId, content });

  // 缺省 leave 行为不变：清掉本人当前题槽与待答。
  {
    const gc = new GroupContext({ windowMs: 90000 });
    const t0 = 1_000_000;
    gc.invite('g', 'u-a', '你定哪家餐厅？', t0);
    gc.leave('g', 'u-a');
    assert.notEqual(gc.route(m('u-a', '不知道'), markers, 'o', t0 + 10), 'follow');
  }

  // preserveQuestion：本人转向时旧问句进既有 pending（不新建历史），普通追问 quiet 不跟随且不吞槽。
  {
    const gc = new GroupContext({ windowMs: 90000 });
    const t0 = 1_000_000;
    gc.invite('g', 'u-a', '你定哪家餐厅？', t0);
    gc.leave('g', 'u-a', { preserveQuestion: true, now: t0 });
    assert.equal(gc.route(m('u-a', '你怎么看？'), markers, 'o', t0 + 10), 'quiet', '转向他人后无锚点追问不跟随');
    assert.equal(gc.route(m('u-a', '不知道'), markers, 'o', t0 + 20), 'follow', '本人回原题匹配短答接上');
    const turn = gc.begin('g', 'u-a', true);
    turn.finish();
    assert.equal(gc.route(m('u-a', '不知道'), markers, 'o', t0 + 30), 'follow', '零送达 finish 回滚恢复待答槽');
  }

  // 原窗口过期：pending 槽保留原 slot.until，不刷新 TTL。
  {
    const gc = new GroupContext({ windowMs: 90000 });
    const t0 = 1_000_000;
    gc.invite('g', 'u-a', '你定哪家餐厅？', t0);
    gc.leave('g', 'u-a', { preserveQuestion: true, now: t0 });
    assert.notEqual(gc.route(m('u-a', '不知道'), markers, 'o', t0 + 90_001), 'follow', '超过原窗口后不再接');
  }

  // 旁人（非 floor 受话人）转向：不动当前受话人的原题，也不影响本人保留的槽。
  {
    const gc = new GroupContext({ windowMs: 90000 });
    const t0 = 1_000_000;
    gc.invite('g', 'u-a', '你定哪家餐厅？', t0);
    gc.leave('g', 'u-b', { preserveQuestion: true });
    assert.equal(gc.route(m('u-a', '不知道'), markers, 'o', t0 + 10), 'follow', '旁人让贤不清甲原题');
  }
});

test('22D-R1:连续协议转向保留已停放本人待答(不刷新期限·不改受话人·不挤旁人·不恢复弱追问·消费后不复活)', () => {
  const markers = ['你'];
  const m = (senderId, content, messageId = 'x') => ({ targetId: 'g', senderId, content, messageId });
  const t0 = 1_000_000;
  const parkedA = (windowMs = 90_000, maxEntries = 15) => {
    const gc = new GroupContext({ windowMs, maxEntries });
    gc.invite('g', 'u-a', '你选哪个座位？', t0);
    gc.leave('g', 'u-a', { preserveQuestion: true, now: t0 + 10 });
    return gc;
  };

  // 连续 2、3 次协议保留：本人槽仍在，原 deadline 不刷新。
  for (const extra of [1, 2]) {
    const gc = parkedA();
    for (let k = 1; k <= extra; k += 1) gc.leave('g', 'u-a', { preserveQuestion: true, now: t0 + 10_000 * k });
    assert.equal(gc.route(m('u-a', '第一个'), markers, 'o', t0 + 89_999), 'follow', `连续${extra + 1}次转问后原窗口末刻前仍可答`);
  }
  {
    const gc = parkedA();
    gc.leave('g', 'u-a', { preserveQuestion: true, now: t0 + 30_000 });
    assert.notEqual(gc.route(m('u-a', '第一个'), markers, 'o', t0 + 90_000), 'follow', '第二次转问不得把原 until 刷新');
  }

  // 普通弱追问不跟随也不吞掉已停放槽。
  {
    const gc = parkedA();
    gc.leave('g', 'u-a', { preserveQuestion: true, now: t0 + 20 });
    gc.leave('g', 'u-a', { preserveQuestion: true, now: t0 + 30 });
    assert.notEqual(gc.route(m('u-a', '你怎么看？'), markers, 'o', t0 + 40), 'follow', '连续转问后无锚点追问不跟随');
  }
  {
    const gc = parkedA();
    gc.leave('g', 'u-a', { preserveQuestion: true, now: t0 + 20 });
    gc.route(m('u-a', '你怎么看？'), markers, 'o', t0 + 30);
    assert.equal(gc.route(m('u-a', '第一个'), markers, 'o', t0 + 40), 'follow', '无锚点追问不消费原待答槽');
  }

  // 换受话人：bot 已给乙送达新题后，甲再转问两次不清甲 pending，也不改乙的 floor 受话人/期限。
  {
    const make = () => {
      const gc = parkedA();
      gc.invite('g', 'u-b', '你几点下班？', t0 + 200);
      gc.leave('g', 'u-a', { preserveQuestion: true, now: t0 + 300 });
      gc.leave('g', 'u-a', { preserveQuestion: true, now: t0 + 400 });
      return gc;
    };
    const gcA = make();
    assert.equal(gcA.route(m('u-a', '第一个'), markers, 'o', t0 + 500), 'follow', '乙受新题后甲重复转问仍保留甲待答');
    const gcB = make();
    assert.equal(gcB.route(m('u-b', '18:30'), markers, 'o', t0 + 500), 'follow', '甲重复转问不改乙当前受话人题槽');
    const gcNoSteal = make();
    assert.notEqual(gcNoSteal.route(m('u-b', '第一个'), markers, 'o', t0 + 500), 'follow', '乙不能消费甲停放的槽');
    assert.equal(gcNoSteal.route(m('u-a', '第一个'), markers, 'o', t0 + 510), 'follow', '乙尝试后甲的停放槽仍未被消费');
  }

  // 不挤掉其他人：满容量 pending 中多人并存时，甲重复保留不淘汰 c/b、不移位覆盖。
  {
    const gc = new GroupContext({ windowMs: 90_000, maxEntries: 3 });
    gc.invite('g', 'u-c', '你下周有空吗？', t0);
    gc.invite('g', 'u-b', '你明天有空吗？', t0 + 1);
    gc.invite('g', 'u-a', '你选哪个座位？', t0 + 2);
    gc.leave('g', 'u-a', { preserveQuestion: true, now: t0 + 3 });
    gc.leave('g', 'u-a', { preserveQuestion: true, now: t0 + 4 });
    gc.leave('g', 'u-a', { preserveQuestion: true, now: t0 + 5 });
    assert.equal(gc.route(m('u-c', '有啊'), markers, 'o', t0 + 10), 'follow', '满 pending 下甲重复转问不挤掉丙');
    assert.equal(gc.route(m('u-b', '有啊'), markers, 'o', t0 + 20), 'follow', '满 pending 下甲重复转问不挤掉乙');
    assert.equal(gc.route(m('u-a', '第一个'), markers, 'o', t0 + 30), 'follow', '满 pending 下甲本人槽不丢失');
  }

  // 明确退场、取消与整组清理仍清本人待答；过期后重复 preserve 不复活。
  {
    const gc = parkedA();
    gc.leave('g', 'u-a', { preserveQuestion: true, now: t0 + 20 });
    gc.leave('g', 'u-a');
    assert.notEqual(gc.route(m('u-a', '第一个'), markers, 'o', t0 + 30), 'follow', '明确 leave 非保留清掉已停放槽');
  }
  {
    const gc = parkedA();
    gc.leave('g', 'u-a', { preserveQuestion: true, now: t0 + 20 });
    gc.leave('g');
    assert.notEqual(gc.route(m('u-a', '第一个'), markers, 'o', t0 + 30), 'follow', '整组 leave 清掉全部待答');
  }
  {
    const gc = parkedA(100);
    gc.leave('g', 'u-a', { preserveQuestion: true, now: t0 + 80 });
    gc.leave('g', 'u-a', { preserveQuestion: true, now: t0 + 105 });
    assert.notEqual(gc.route(m('u-a', '第一个'), markers, 'o', t0 + 106), 'follow', '过期槽在后续 preserve leave 不复活');
  }

  // 已消费不复活；零送达 finish 回滚后仍可再次被连续转问保留。
  {
    const gc = parkedA();
    gc.leave('g', 'u-a', { preserveQuestion: true, now: t0 + 20 });
    assert.equal(gc.route(m('u-a', '第一个'), markers, 'o', t0 + 30), 'follow');
    const turn = gc.begin('g', 'u-a', true, 'x');
    turn.finish(); // zero delivery -> #release restores pending slot
    gc.leave('g', 'u-a', { preserveQuestion: true, now: t0 + 40 });
    gc.leave('g', 'u-a', { preserveQuestion: true, now: t0 + 50 });
    assert.equal(gc.route(m('u-a', '第一个'), markers, 'o', t0 + 60), 'follow', '零送达回滚后槽仍可被连续转问保留');
  }
  {
    const gc = parkedA();
    gc.leave('g', 'u-a', { preserveQuestion: true, now: t0 + 20 });
    assert.equal(gc.route(m('u-a', '第一个'), markers, 'o', t0 + 30), 'follow');
    const turn = gc.begin('g', 'u-a', true, 'x');
    gc.delivered(turn, undefined, 'u-a', '收到，座位记下了。');
    turn.finish();
    gc.leave('g', 'u-a', { preserveQuestion: true, now: t0 + 40 });
    assert.notEqual(gc.route(m('u-a', '第一个'), markers, 'o', t0 + 50), 'follow', '已送达消费后的旧槽不被转问复活');
  }

  // 跨群隔离：另一群的转问不影响本群停放槽，本群转问也不动另一群受话人。
  {
    const gc = parkedA();
    gc.invite('g2', 'u-a', '你下周有空吗？', t0 + 5);
    gc.leave('g2', 'u-a', { preserveQuestion: true, now: t0 + 10 });
    gc.leave('g2', 'u-a', { preserveQuestion: true, now: t0 + 20 });
    gc.leave('g', 'u-a', { preserveQuestion: true, now: t0 + 25 });
    assert.equal(gc.route({ targetId: 'g2', senderId: 'u-a', content: '有啊', messageId: 'g2' }, markers, 'o', t0 + 30), 'follow', '跨群转问隔离');
  }
});

test('显式图片对象 + 疑问语气才算看图问题;陈述句与消息对象仍不触发', () => {
  for (const line of ['这张照片里有人吗？', '这张照片里有人吗', '图里有人吗', '这张照片里有多少人？',
    '这张照片里是不是有只猫', '这张照片里有什么？', '画面里为什么这么暗？']) {
    assert.equal(imageQuestion(line), true, line);
  }
  for (const line of ['这张照片拍得不错', '这张照片是昨天拍的', '这张照片里有个孩子', '画面里有点暗',
    '我发的消息你看得见吗？', '这条消息你看得到么？', '这张照片里的消息你看得见吗？']) {
    assert.equal(imageQuestion(line), false, line);
  }
});

test('同人自己的唯一图可带含糊自评;旁人含糊、换题或竞争仍澄清', () => {
  const run = ({ photoSender = 'u-a', before = [] } = {}) => {
    const anchor = createGroupAnchor();
    anchor.note(SCOPE, msg({ senderId: photoSender, messageId: 'pic', images: [image('A')] }), 1);
    let seq = 1;
    for (const [senderId, text] of before) {
      seq += 1;
      anchor.note(SCOPE, msg({ senderId, messageId: 'say' + seq, content: text === '[B]' ? '' : text,
        ...(text === '[B]' ? { images: [image('B')] } : {}) }), seq);
    }
    seq += 1;
    const bare = msg({ messageId: 'bare', isMention: true });
    anchor.note(SCOPE, bare, seq);
    const see = msg({ messageId: 'see', content: '你看得到么' });
    anchor.note(SCOPE, see, seq + 1);
    const byId = new Map(anchor.snapshots(SCOPE).map(s => [s.id, s]));
    return anchor.select({ scope: SCOPE, trigger: bare, members: [byId.get('bare'), byId.get('see')], anchorSeq: seq });
  };
  const own = run({ before: [['u-a', '这个不错']] });
  assert.equal(own.evidence, 'same_exchange');
  assert.deepEqual(own.selectedMedia.map(m => [m.messageId, m.sourceKind]), [['pic', 'same']]);
  assert.equal(run({ before: [['u-b', '这个不错']] }).selectedMedia.length, 0);
  assert.equal(run({ before: [['u-a', '换个话题，明天开会']] }).selectedMedia.length, 0);
  const rivals = run({ before: [['u-a', '这个不错'], ['u-a', '[B]']] });
  assert.equal(rivals.selectedMedia.length, 0);
  assert.equal(rivals.disposition, 'clarify');
});

test('已送达追问轮(无合并成员)也登记已交付图;非参与者不借图', () => {
  const anchor = createGroupAnchor();
  const other = { senderId: 'u-b', senderName: '乙' };
  anchor.note(SCOPE, msg({ messageId: 'pic', images: [image('A')] }), 1);
  anchor.note(SCOPE, msg({ ...other, messageId: 'dark', content: '背景怎么这么暗' }), 2);
  anchor.note(SCOPE, msg({ ...other, messageId: 'bare', isMention: true }), 3);
  const see = msg({ ...other, messageId: 'see', content: '你看得到么' });
  anchor.note(SCOPE, see, 4);
  const delivered = anchor.select({ scope: SCOPE, trigger: see, anchorSeq: 4 });
  assert.equal(delivered.evidence, 'same_exchange');
  assert.equal(delivered.selectedMedia[0].sourceKind, 'discussion');
  anchor.markDelivered(SCOPE, delivered, { sources: ['discussion'] }, []);
  const pointer = msg({ ...other, messageId: 'again', content: '这个呢' });
  anchor.note(SCOPE, pointer, 5);
  const next = anchor.select({ scope: SCOPE, trigger: pointer, anchorSeq: 5 });
  assert.equal(next.evidence, 'same_exchange');
  assert.deepEqual(next.selectedMedia.map(m => [m.messageId, m.sourceKind]), [['pic', 'discussion']]);

  const outsider = createGroupAnchor();
  outsider.note(SCOPE, msg({ messageId: 'pic', images: [image('A')] }), 1);
  outsider.note(SCOPE, msg({ ...other, messageId: 'dark', content: '背景怎么这么暗' }), 2);
  outsider.note(SCOPE, msg({ ...other, messageId: 'bare', isMention: true }), 3);
  const outSee = msg({ ...other, messageId: 'see', content: '你看得到么' });
  outsider.note(SCOPE, outSee, 4);
  const outDelivered = outsider.select({ scope: SCOPE, trigger: outSee, anchorSeq: 4 });
  outsider.markDelivered(SCOPE, outDelivered, { sources: ['discussion'] }, []);
  const outsiderPointer = msg({ senderId: 'u-c', senderName: '丙', messageId: 'other', content: '这个呢' });
  outsider.note(SCOPE, outsiderPointer, 5);
  assert.equal(outsider.select({ scope: SCOPE, trigger: outsiderPointer, anchorSeq: 5 }).selectedMedia.length, 0);
});

/** 端到端:真实入口 → 选择器 → 真 own/LLM 请求序列化(逐张图指纹 + 图旁标签)。 */
const PROBE_CASES = [
  ...TURN_CASES,
  'standalone-no-carry', 'standalone-deictic-word', 'own-attachment', 'exact-quote-late-image',
  'same-exchange-followup', 'other-speaker-no-authorize', 'topic-switch', 'ambiguous-two-groups',
  'missing-download', 'partial-download', 'history-clean',
  'self-followup-no-you', 'image-then-addressed-question', 'named-followup-history-clean',
  'self-history-clean', 'quote-bot-outbound-text', 'quote-bot-outbound-image', 'reset-nonmention',
  'named-quote-bot-outbound-image', 'named-quote-older-outbound-image',
  'concurrent-first-line-followup', 'component-off-command-not-focus',
  // 1.215.1 观测层新增(22 → 24):靶子形状 + 平台拆两条事件的形状。
  'new-image-mention-after-two-rounds', 'image-then-text-mention',
  'dialogue-floor', 'stop-jitter', 'follow-silent',
  // floor 系列已随 TURN_CASES 注册。
];
assert.equal(new Set(PROBE_CASES).size, PROBE_CASES.length, '端到端探针不得重复注册');
const PROBE_ROOT = path.resolve('data/index/emoji-finish/T07H');
const probeTitle = (name) => `端到端探针:${name}`;

async function runProbe(root, name, output) {
  const base = path.resolve(root, name);
  assert.ok(base.startsWith(root + path.sep), `探针目录必须落在 ${root} 内：${base}`);
  fs.mkdirSync(base);
  const child = fork(new URL('./probe-group-anchor.mjs', import.meta.url), ['--child', base, name], {
    silent: true, execArgv: [], timeout: 120_000, killSignal: 'SIGKILL',
    env: { ...process.env, TEMP: base, TMP: base, TMPDIR: base },
  });
  child.stdout.on('data', chunk => output.push([process.stdout, chunk]));
  child.stderr.on('data', chunk => output.push([process.stderr, chunk]));
  const status = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve(signal ?? code));
  });
  const file = path.join(base, 'probe.json');
  assert.ok(fs.existsSync(file), `子进程未写回报告 exit=${status}`);
  const report = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(report.case, name);
  assert.ok(report.checks.length > 0, '子进程没有返回断言');
  const bad = report.checks.filter((row) => !row.ok);
  assert.equal(bad.length, 0, bad.map((row) => `${row.name} — ${row.detail}`).join('\n'));
  assert.equal(status, 0, `探针异常结束 exit=${status}`);
}

// 每次注册独立建池。并发执行子进程，按原 runner 的顺序交付输出和异常。
function startProbes(shouldSkip) {
  fs.mkdirSync(PROBE_ROOT, { recursive: true });
  const root = fs.mkdtempSync(path.join(PROBE_ROOT, 'selftest-group-anchor-'));
  const pending = new Map();
  for (const name of PROBE_CASES) {
    if (!shouldSkip(probeTitle(name))) pending.set(name, Promise.withResolvers());
  }
  const queue = pending.entries();
  async function worker() {
    for (const [name, job] of queue) {
      const output = [];
      try {
        await runProbe(root, name, output);
        job.resolve({ output });
      } catch (error) {
        job.resolve({ output, error });
      }
    }
  }
  // 探针大部分时间等待模拟回执和定时器，单核环境也可重叠这些等待。
  for (let i = 0; i < 8; i++) void worker();
  return pending;
}

export function registerGroupAnchorTests(register) {
  const testFn = typeof register === 'function' ? register : register?.test;
  if (typeof testFn !== 'function') throw new TypeError('registerGroupAnchorTests 需要 test');
  for (const [name, fn] of cases) testFn(name, fn);
  let pending;
  for (const name of PROBE_CASES) {
    testFn(probeTitle(name), async () => {
      pending ??= startProbes(register.shouldSkip ?? (() => false));
      const { output, error } = await pending.get(name).promise;
      for (const [stream, chunk] of output) stream.write(chunk);
      output.length = 0;
      if (error) throw error;
    });
  }
}

const SELF_FILE = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SELF_FILE)) {
  let passed = 0;
  const standalone = [];
  registerGroupAnchorTests((name, fn) => standalone.push([name, fn]));
  for (const [name, fn] of standalone) {
    try {
      await fn();
      passed += 1;
      console.log(`✅ ${name}`);
    } catch (err) {
      console.error(`❌ ${name}`);
      console.error(err);
      process.exitCode = 1;
    }
  }
  console.log(`${passed}/${standalone.length} 通过`);
}
