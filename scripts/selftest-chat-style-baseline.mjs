/** P0: run existing focused offline regressions plus fixed legacy golden.
 * Not the private full-suite runner and not model/persona semantic evaluation.
 *
 * ⚠️ 2026-10-30 有意兼容例外（主人拍板「取消机械句前口头禅」）：`buildMoodNote` 不再写
 *    「语气词用「X」」，因此**旧 golden 的 `mood-note` 用例必然不同**。旧 golden 原件
 *    （`fixtures/chat-style-legacy-v1.json`）**一个字节不改**，
 *    也不重录；这里逐案对拍，只接受显式登记并钉住新输出的差异，并要求：
 *      · 差异集合**恰好等于**登记项（多一个差异就红，不能悄悄扩大）；
 *      · 该案的新输出 = 旧预期**只删掉那一句语气词要求**（其他字符逐字相同）；
 *      · 绕过生产 planner 的内存反证仍必须被判据抓住。
 *    新语义的正向基线见 `fixtures/chat-style-natural-v1.json` 的 `legacyCompat`。
 *
 * ⚠️ 2026-12-24 T06 旧 40 池退役（主人 G2）：默认策略改为保守 `none`，不再随机插泡。
 *    旧 golden 的 `seeded-emoji-sequence`（原为 4 次带旧池 Emoji 的随机序列）因此有意不同；
 *    旧 golden 原件仍一个字节不改，该差异由 `REGISTERED_LEGACY_DIFFS` 登记并钉死新输出
 *    （4 次普通分条 `["收到","待会儿见"]`），其余案例逐字不变。
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { registerTurnPolicyTests } from './selftest-turn-policy.js';
import { registerDirectResponseTests } from './selftest-direct-response.js';
import { checkPlannerMutation, checkRegisteredDiffs, snapshot } from './chat-style-legacy-golden.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GOLDEN_FILE = path.join(ROOT, 'scripts/fixtures/chat-style-legacy-v1.json');
// 已登记的有意差异表（含标点收窄/去机械化既有登记项 + T06 旧池退役新增项）唯一维护在
// `chat-style-legacy-golden.mjs` 的 `REGISTERED_LEGACY_DIFFS`；本文件只钉"差异集合恰好等于登记项"
// 与逐字新输出，旧 golden 原件不重录。

export async function runBaseline() {
  const cases = [];
  const test = (name, run) => cases.push([name, run]);
  registerTurnPolicyTests({ test, assert });
  registerDirectResponseTests({ test, assert });
  test('legacy golden: 只允许已登记的去机械化差异，其余逐字不变', () => {
    const expected = JSON.parse(fs.readFileSync(GOLDEN_FILE, 'utf8'));
    checkRegisteredDiffs(snapshot(), expected);
  });
  test('legacy golden: 绕过生产 planner 的内存反证仍必须红', () => {
    const expected = JSON.parse(fs.readFileSync(GOLDEN_FILE, 'utf8'));
    checkPlannerMutation(snapshot({ mutate: true }), expected);
    // 若负对照直接比旧原件，连未变异的输出也会误报为已拦截。
    assert.throws(() => checkPlannerMutation(snapshot(), expected), { code: 'ERR_ASSERTION' });
  });
  const results = [];
  for (const [name, run] of cases) {
    try { await run(); results.push({ name, ok: true }); }
    catch (error) { results.push({ name, ok: false, error: String(error?.message ?? 'error') }); }
  }
  return { scope: 'focused-baseline-not-full-suite', passed: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok).length, results };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await runBaseline();
  const args = process.argv.slice(2);
  if (args.length) {
    assert.equal(args[0], '--out'); assert.equal(args.length, 2);
    fs.writeFileSync(path.resolve(args[1]), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
  }
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.failed ? 1 : 0;
}
