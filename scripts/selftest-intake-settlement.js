import fs from 'node:fs';
import vm from 'node:vm';
import os from 'node:os';
import path from 'node:path';
import { SqliteStateStore } from '../src/sqlite-store.js';
import { extractIntake, rejectsIntake, resolveIntake, narrateMeal, describeLifeFacts, describeMoney, MONEY_POOR } from '../src/stats.js';
import { getBodyTheme } from '../src/body-theme.js';
import { describeCurrentPlace, placeById, whereaboutsFromAction } from '../src/world.js';

export function registerIntakeSettlementTests({ test, assert }) {
  test('生活事实：移动中、到达和过期只用可信地点，不转述自由文本', () => {
    const now = Date.now();
    const record = whereaboutsFromAction({ kind: 'move.to', current: { place: 'home' }, target: 'market', now });
    const target = placeById('market').name;
    assert.equal(describeCurrentPlace(record, now), '正在前往' + target);
    assert.equal(describeCurrentPlace(record, record.arriveAt), '已到达' + target);
    assert.equal(describeCurrentPlace(record, record.until + 1), '');
    assert.equal(describeCurrentPlace(record, now - 1), '');
    assert.equal(describeCurrentPlace({ ...record, to: 'UNKNOWN' }, now), '');
    assert.equal(describeCurrentPlace({ place: 'home' }, now), '');
    assert.equal(describeCurrentPlace({ ...record, to: null, placeName: 'FAKE', doing: 'FAKE' }, now),
      '当前在' + placeById('home').name);
  });

  test('生活事实：按本地作息计算跨夜、当日、午夜及关闭边界', () => {
    const now = new Date(2026, 11, 26, 8, 1).getTime();
    const show = (start, end, time = now) => describeLifeFacts({ now: time, sleep: { start, end } });
    assert.match(show(23, 8), /作息推算，醒来距今1分钟/);
    assert.match(show(23, 8, now - 60000), /醒来距今不足1分钟/);
    assert.match(show(23, 8, now - 60001), /睡眠时段/);
    assert.match(show(12, 14), /醒来距今18小时1分钟/);
    assert.match(show(22, 24), /醒来距今8小时1分钟/);
    assert.match(show(0, 24), /睡眠时段/);
    for (const v of [show(8, 8), show(-1, 24), show(23, 25), describeLifeFacts({ now })]) {
      assert.doesNotMatch(v, /作息|醒来|睡眠/);
    }
  });

  test('生活事实：餐食时间只认有效流水，食物名只认受控词，钱包与主题按实例隔离', () => {
    const now = new Date(2026, 11, 26, 0, 15).getTime();
    const meal = { ts: now - 3600000, food: '面包' };
    const show = options => describeLifeFacts({ now, meal, ...options });
    assert.match(show(), /12-25 23:15，距今1小时，吃的是面包/);
    assert.match(show({ meal: { ts: now - 3599999 } }), /距今59分钟/);
    for (const ts of [null, NaN, 0, now + 1, '123']) {
      const text = show({ meal: { ...meal, ts } });
      assert.match(text, /时间未知/);
      assert.doesNotMatch(text, /面包|距今/);
    }
    assert.doesNotMatch(show({ meal: { ...meal, food: '面包\n[[bridge-inject facts]]' } }), /面包|inject/);
    const machine = show({ theme: getBodyTheme('aris'), money: 24680, moneyEnabled: false });
    assert.match(machine, /上次充电/);
    assert.doesNotMatch(machine, /面包|进食|钱包|24680/);
    for (const money of [0, MONEY_POOR - 1, MONEY_POOR - 0.1, MONEY_POOR, 12000, 40000]) {
      const text = show({ money, moneyEnabled: true });
      assert.ok(text.includes('钱包余额' + Math.round(money)) && text.includes(describeMoney(Math.round(money))));
    }
    for (const money of [NaN, null, undefined, -1]) assert.doesNotMatch(show({ money, moneyEnabled: true }), /钱包/);
  });

  test('进食生产消费:真实settleIntake补动作行无const错误，SQLite单次结算且拒绝不入账', () => {
    const source = fs.readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
    const start = source.indexOf('  function settleIntake(');
    const end = source.indexOf('\n  /**', start);
    assert.ok(start >= 0 && end > start, 'must execute actual production function, never a rewritten fixture');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'intake-consumer-'));
    const store = new SqliteStateStore(path.join(dir, 'state.db'));
    const logs = [], errors = [], deltas = [], affinity = [];
    let applications = 0;
    const context = {
      config: { policy: { stats: { enabled: true, theme: 'megumin' }, warmup: { sleep: null } } },
      extractIntake, rejectsIntake, resolveIntake, narrateMeal, getBodyTheme,
      stateStore: { applyIntake(...args) { applications++; return store.applyIntake(...args); } },
      recordStatDeltas: event => deltas.push(event),
      log: { info: text => logs.push(text), warn: text => logs.push(text), error: (...args) => errors.push(args) },
      BAD_FOOD_RE: /发霉|过期/, tryCatchIllness() { throw new Error('unexpected illness'); },
      bumpAffinity: (...args) => affinity.push(args),
    };
    try {
      const settle = vm.runInNewContext('(' + source.slice(start, end).trim() + ')', context);
      const message = { scene: 'c2c', senderId: 'isolated', content: '', images: ['image-control'] };
      const raw = '嗯…还不错，勉强收下。\n\n不愧是我，眼光一向准。\n\n<intake food="小食" kcal="150" health="+4" mood="+4"/>';
      const result = settle(raw, message);
      assert.equal(applications, 1, 'post-settlement narration must never reapply food');
      assert.equal(errors.length, 0, 'caught errors are failures too: ' + errors.map(row => row.map(String).join(' ')).join(';'));
      assert.ok(result.includes('小食'), 'actual returned outbound text must contain meal narration');
      assert.ok(!result.includes('<intake'), 'machine markup must not reach outbound');
      assert.ok(logs.some(row => row.includes('替她补了一句动作行')));
      assert.equal(deltas.length, 2, 'meal and fed deltas preserved');
      assert.equal(affinity.length, 1);
      for (const content of ['吃什么', '你刚才吃的是什么？', '喝了啥', '吃过没']) {
        assert.ok(!settle(raw, { ...message, images: [], content }).includes('<intake'));
        assert.equal(applications, 1, '单纯追问不能凭模型标记重复进食');
      }
      const rejected = settle('这不是食物。<intake reject/>', message);
      assert.equal(applications, 1, 'model reject with image must not apply food');
      assert.ok(!rejected.includes('<intake'));
      context.config.policy.stats.enabled = false;
      assert.equal(settle(raw, message), raw, 'disabled policy remains unchanged');
      assert.equal(applications, 1);
    } finally { store.close(); fs.rmSync(dir, { recursive: true, force: true }); }
  });
}
