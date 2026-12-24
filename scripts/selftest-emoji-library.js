/**
 * **Emoji 真库闸门**(2026-12-10)。
 *
 * 判据全部走**真实加载入口**:仓内默认库 + 官方 `emoji-test.txt` → `src/emoji-library.js`
 * 校验 → `src/emoji-library-store.js` 读盘/合成。只测"JSON 能解析"不算通过。
 *
 * 覆盖:全榜导入守恒、规范化与待审核隔离、拒绝伪造/孤立组件/多字素/控制标记、
 * 重复 ID 与别名、覆写按实例隔离、空覆盖不回填、坏配置不污染旧版本、旧修订拒写、
 * 编辑后重新加载生效值确实变了、公开文件无私有字段、原子替换不留半份。
 *
 * 不读任何私有语料:种子 CSV 只在导入那一步用过,本套件**只读仓内文件**。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fork, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  EMOJI_LIBRARY_DEFAULT_FILE,
  EMOJI_TEST_FILE,
  EMOJI_UNICODE_VERSION,
  buildEffectiveLibrary,
  normalizeEmoji,
  parseEmojiTest,
  validateLibraryDocument,
  validateOverrideDocument,
} from '../src/emoji-library.js';
import { EMOJI_LIBRARY_FILE, createEmojiLibraryStore } from '../src/emoji-library-store.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_FILE = path.join(ROOT, EMOJI_LIBRARY_DEFAULT_FILE);
const STD_FILE = path.join(ROOT, EMOJI_TEST_FILE);

const std = parseEmojiTest(fs.readFileSync(STD_FILE, 'utf8'));
const rawDefault = fs.readFileSync(DEFAULT_FILE, 'utf8');
const defaultDoc = JSON.parse(rawDefault);
const checkedDefault = validateLibraryDocument(defaultDoc, std);
assert.ok(checkedDefault.ok, `默认库必须能过校验：${checkedDefault.error ?? ''}`);
const defaultLibrary = checkedDefault.value;
const defaultIds = new Set(defaultLibrary.entries.map((one) => one.id));

const silent = { warn() {}, info() {}, error() {} };
const cases = [];
const test = (name, fn) => cases.push([name, fn]);

/** 只删本套件自己建的临时目录(路径断言在 os.tmpdir() 内且带本套件前缀)。 */
function tempRoot(label) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), `emoji-lib-${label}-`));
  return base;
}

function dropTemp(base) {
  const tmp = path.resolve(os.tmpdir());
  const target = path.resolve(base);
  assert.ok(target.startsWith(tmp + path.sep), `只允许删自己建的临时目录：${target}`);
  assert.ok(path.basename(target).startsWith('emoji-lib-'), `目录名必须带本套件前缀：${target}`);
  fs.rmSync(target, { recursive: true, force: true });
}

function storeAt(root, bot, extra = {}) {
  return createEmojiLibraryStore({
    file: path.join(root, 'data', bot, EMOJI_LIBRARY_FILE),
    rootDir: ROOT,
    log: silent,
    ...extra,
  });
}

const emptyDoc = (extra = {}) => ({
  schemaVersion: 1,
  inheritDefault: true,
  overrides: {},
  removed: [],
  added: [],
  order: [],
  ...extra,
});

test('emoji库：官方数据是固定版本 Unicode 17.0，且解析出足量 fully-qualified 条目', () => {
  assert.equal(std.unicodeVersion, EMOJI_UNICODE_VERSION);
  assert.ok(std.fullyQualified.size > 3000, `fully-qualified 只有 ${std.fullyQualified.size} 条`);
  assert.ok(std.components.size > 0, 'component 必须解析出来，否则孤立组件判不掉');
});

test('emoji库：全榜导入守恒：479 条、rank 1..479 不重不漏、审核状态 452/25/2', () => {
  assert.equal(defaultLibrary.entries.length, 479);
  const ranks = defaultLibrary.entries.map((one) => one.rank).sort((a, b) => a - b);
  assert.deepEqual(ranks, Array.from({ length: 479 }, (_, i) => i + 1));
  const byReview = (state) => defaultLibrary.entries.filter((one) => one.review === state).length;
  assert.equal(byReview('canonical'), 452);
  assert.equal(byReview('normalized'), 25);
  assert.equal(byReview('needs-review'), 2);
  assert.equal(byReview('canonical') + byReview('normalized') + byReview('needs-review'), 479);
});

test('emoji库：生效库计数：可发送 477、启用 78，且启用项必有规范字形与用法', () => {
  const built = buildEffectiveLibrary({ defaultLibrary, override: null, std });
  assert.ok(built.ok, built.error);
  const snapshot = built.value;
  assert.equal(snapshot.source, 'default');
  assert.equal(snapshot.counts.total, 479);
  assert.equal(snapshot.counts.sendable, 477);
  assert.equal(snapshot.counts.enabled, 78);
  assert.equal(snapshot.counts.pending, 2);
  const enabled = snapshot.entries.filter((one) => one.sendable);
  assert.equal(enabled.length, 78);
  for (const entry of enabled) {
    assert.ok(entry.glyph !== null, `${entry.id} 启用却没有规范字形`);
    assert.ok(entry.usages.length >= 1, `${entry.id} 启用却没有用法`);
    assert.notEqual(entry.review, 'needs-review', `${entry.id} 待审核却被启用`);
  }
});

test('emoji库：未标注长尾默认不启用：🟨 / 🦌 在库里查得到，但不可发', () => {
  const built = buildEffectiveLibrary({ defaultLibrary, override: null, std }).value;
  for (const id of ['emoji-1f7e8', 'emoji-1f98c']) {
    const entry = built.entries.find((one) => one.id === id);
    assert.ok(entry, `${id} 必须在库里`);
    assert.equal(entry.sendable, false, `${id} 不得自动发送`);
    assert.equal(entry.enabled, false);
    assert.equal(entry.usages.length, 0, `${id} 没有确定用法就不许编一个`);
  }
});

test('emoji库：🛫 标注「仅明确话题时使用」但本轮不启用（不因排位高给含义）', () => {
  const entry = defaultLibrary.entries.find((one) => one.id === 'emoji-1f6eb');
  assert.ok(entry, 'airplane departure 必须在库里');
  assert.equal(entry.rank, 3);
  assert.equal(entry.enabled, false);
  assert.equal(entry.usages.length, 1);
  assert.equal(entry.usages[0].purpose, 'topic-bound');
  assert.equal(entry.usages[0].requiresTopic, true);
  assert.ok(entry.usages[0].topicHint !== '', '要求话题就必须写得出提示');
});

test('emoji库：规范化：🖐🏻️ 的多余 VS16 无歧义修正为 U+1F590 U+1F3FB，且落在库里', () => {
  const checked = normalizeEmoji('\u{1F590}\u{1F3FB}\uFE0F', std);
  assert.ok(checked.ok, checked.error);
  assert.equal(checked.review, 'normalized');
  assert.equal(checked.codepoints, '1F590 1F3FB');
  const entry = defaultLibrary.entries.find((one) => one.id === 'emoji-1f590-1f3fb');
  assert.ok(entry, '修正后的条目必须在库里');
  assert.equal(entry.review, 'normalized');
  assert.equal(entry.codepoints, 'U+1F590 U+1F3FB');
  assert.equal(entry.glyph, '\u{1F590}\u{1F3FB}');
});

test('emoji库：待审核隔离：两条 needs-review 无规范字形、不可发、有原因', () => {
  const pending = defaultLibrary.entries.filter((one) => one.review === 'needs-review');
  assert.deepEqual(pending.map((one) => one.id).sort(), ['emoji-1f336-fe0e', 'emoji-1f9b1']);
  for (const entry of pending) {
    assert.equal(entry.glyph, null, `${entry.id} 待审核不该有可发送字形`);
    assert.equal(entry.enabled, false);
    assert.ok(typeof entry.reason === 'string' && entry.reason !== '', `${entry.id} 必须写原因`);
  }
  const built = buildEffectiveLibrary({ defaultLibrary, override: null, std }).value;
  for (const entry of built.entries.filter((one) => one.review === 'needs-review')) {
    assert.equal(entry.sendable, false);
  }
});

test('emoji库：拒绝伪造：孤立组件 / 多字素 / 假 ZWJ / 文本呈现 / 控制标记 / 空串 / 非字符串', () => {
  assert.equal(normalizeEmoji('\u{1F3FB}', std).error, 'component');
  assert.equal(normalizeEmoji('\u{1F9B1}', std).error, 'component');
  assert.equal(normalizeEmoji('\u{1F62D}\u{1F621}', std).error, 'multi_grapheme');
  assert.equal(normalizeEmoji('\u{1F600}\u200D\u{1F600}', std).error, 'not_emoji');
  assert.equal(normalizeEmoji('\u{1F336}\uFE0E', std).error, 'not_emoji');
  assert.equal(normalizeEmoji('\u{1F62D}\u200B', std).error, 'control_mark');
  assert.equal(normalizeEmoji('\u{1F62D}\uFEFF', std).error, 'control_mark');
  assert.equal(normalizeEmoji('', std).error, 'bad_glyph');
  assert.equal(normalizeEmoji(null, std).error, 'bad_glyph');
  assert.equal(normalizeEmoji(42, std).error, 'bad_glyph');
});

test('emoji库：条目校验：非规范字形、重复 ID、重复别名、启用却无用、词表外禁用场景都拒', () => {
  const base = defaultLibrary.entries[0];
  const clone = (patch) => ({ ...base, ...patch });
  const docOf = (entries) => ({ schemaVersion: 1, unicodeVersion: EMOJI_UNICODE_VERSION, entries });

  const notCanonical = validateLibraryDocument(docOf([clone({ glyph: '\u{1F441}' })]), std);
  assert.equal(notCanonical.ok, false);
  assert.equal(notCanonical.error, 'glyph_not_canonical');

  const dupId = validateLibraryDocument(docOf([
    clone({}),
    clone({ glyph: '\u{1F621}', codepoints: 'U+1F621', name: 'enraged face', aliases: ['enraged face'] }),
  ]), std);
  assert.equal(dupId.ok, false);
  assert.equal(dupId.error, 'duplicate_id');

  const dupAlias = validateLibraryDocument(docOf([
    clone({}),
    clone({ id: 'emoji-1f621', glyph: '\u{1F621}', codepoints: 'U+1F621', name: 'enraged face', aliases: ['enraged face', '夸张的哭'] }),
  ]), std);
  assert.equal(dupAlias.ok, false);
  assert.equal(dupAlias.error, 'duplicate_alias');

  const enabledNoUsage = validateLibraryDocument(docOf([clone({ enabled: true, usages: [] })]), std);
  assert.equal(enabledNoUsage.ok, false);
  assert.equal(enabledNoUsage.error, 'bad_entry');

  const badScene = validateLibraryDocument(docOf([clone({
    usages: [{ purpose: 'tone', label: 'x', requiresTopic: false, topicHint: '', forbidden: ['随便编一个'] }],
  })]), std);
  assert.equal(badScene.ok, false);
  assert.equal(badScene.error, 'bad_entry');

  const topicNoHint = validateLibraryDocument(docOf([clone({
    usages: [{ purpose: 'topic-bound', label: 'x', requiresTopic: true, topicHint: '', forbidden: [] }],
  })]), std);
  assert.equal(topicNoHint.ok, false);
  assert.equal(topicNoHint.error, 'bad_entry');
});

test('emoji库：覆盖校验：只许改运营字段，身份字段与未知 ID 一律拒', () => {
  const ok = validateOverrideDocument(emptyDoc({ revision: 1 }), std, { knownIds: defaultIds });
  assert.ok(ok.ok, ok.error);

  const badField = validateOverrideDocument(
    emptyDoc({ revision: 1, overrides: { 'emoji-1f62d': { glyph: '\u{1F621}' } } }),
    std, { knownIds: defaultIds },
  );
  assert.equal(badField.ok, false);
  // 2026-12-10 收紧：不允许覆盖的字段从笼统的 bad_shape 改成明确的 unknown_field。
  assert.equal(badField.error, 'unknown_field');

  const unknown = validateOverrideDocument(
    emptyDoc({ revision: 1, overrides: { 'emoji-1f600': { enabled: false } } }),
    std, { knownIds: defaultIds },
  );
  assert.equal(unknown.ok, false);
  assert.equal(unknown.error, 'unknown_id');

  const addedClash = validateOverrideDocument(
    emptyDoc({
      revision: 1,
      added: [{
        id: 'emoji-1f62d', glyph: '\u{1F62D}', codepoints: 'U+1F62D', name: 'loudly crying face',
        aliases: ['loudly crying face'], rank: null, enabled: false, review: 'canonical', reason: null, usages: [],
      }],
    }),
    std, { knownIds: defaultIds },
  );
  assert.equal(addedClash.ok, false);
  assert.equal(addedClash.error, 'duplicate_id');
});

test('emoji库：覆写按 bot 实例隔离：两个实例各写各的，互不影响', async () => {
  const root = tempRoot('isolate');
  try {
    const a = storeAt(root, 'megumin');
    const b = storeAt(root, 'aris');
    assert.ok(a.load().ok);
    assert.ok(b.load().ok);
    assert.equal(a.effective().counts.enabled, 78);
    assert.equal(b.effective().counts.enabled, 78);

    const saved = await a.save(emptyDoc({ overrides: { 'emoji-1f62d': { enabled: false } } }), { expectedRevision: 0 });
    assert.ok(saved.ok, saved.error);

    const aAgain = storeAt(root, 'megumin');
    const bAgain = storeAt(root, 'aris');
    assert.ok(aAgain.load().ok);
    assert.ok(bAgain.load().ok);
    assert.equal(aAgain.effective().counts.enabled, 77, '写过的实例应当少一条');
    assert.equal(bAgain.effective().counts.enabled, 78, '另一个实例必须一字不变');
    assert.equal(bAgain.effective().source, 'default');
    assert.equal(aAgain.effective().source, 'default+override');
  } finally {
    dropTemp(root);
  }
});

test('emoji库：空覆盖不回填：显式清空后生效库为空，重新加载仍是空', async () => {
  const root = tempRoot('empty');
  try {
    const store = storeAt(root, 'megumin');
    assert.ok(store.load().ok);
    const saved = await store.save(
      emptyDoc({ inheritDefault: false }),
      { expectedRevision: 0 },
    );
    assert.ok(saved.ok, saved.error);
    assert.equal(store.effective().counts.total, 0);
    assert.equal(store.effective().source, 'override-only');

    const again = storeAt(root, 'megumin');
    assert.ok(again.load().ok, '文件存在且合法，必须加载成功');
    assert.equal(again.effective().counts.total, 0, '显式清空不得被当成缺配置回填默认库');

    // 另一只 bot 没有覆盖文件 ⇒ 仍然用默认库（只有"没有文件"才等于默认）。
    const other = storeAt(root, 'aris');
    assert.ok(other.load().ok);
    assert.equal(other.effective().counts.total, 479);
  } finally {
    dropTemp(root);
  }
});

test('emoji库：把默认条目全部移除同样得到空库，且不回填', async () => {
  const root = tempRoot('removeall');
  try {
    const store = storeAt(root, 'megumin');
    assert.ok(store.load().ok);
    const saved = await store.save(
      emptyDoc({ removed: [...defaultIds] }),
      { expectedRevision: 0 },
    );
    assert.ok(saved.ok, saved.error);
    const again = storeAt(root, 'megumin');
    assert.ok(again.load().ok);
    assert.equal(again.effective().counts.total, 0);
    assert.equal(again.effective().counts.enabled, 0);
  } finally {
    dropTemp(root);
  }
});

test('emoji库：坏配置不污染旧版本：热更新失败保留上一份有效快照', async () => {
  const root = tempRoot('badreload');
  try {
    const store = storeAt(root, 'megumin');
    assert.ok(store.load().ok);
    const saved = await store.save(emptyDoc({ overrides: { 'emoji-1f62d': { enabled: false } } }), { expectedRevision: 0 });
    assert.ok(saved.ok, saved.error);
    const before = store.effective();
    assert.equal(before.counts.enabled, 77);

    const file = path.join(root, 'data', 'megumin', EMOJI_LIBRARY_FILE);
    fs.writeFileSync(file, '{ 这不是 JSON', 'utf8');
    const result = store.reload();
    assert.equal(result.ok, false);
    assert.equal(result.error, 'bad_json');
    assert.equal(result.kept, true);
    assert.equal(store.effective().counts.enabled, 77, '上一份有效版本必须原样保留');
    assert.equal(store.info().problem, 'bad_json');
  } finally {
    dropTemp(root);
  }
});

test('emoji库：冷启动遇到坏文件：不生效（装饰关闭），不偷偷退回默认库', () => {
  const root = tempRoot('coldbad');
  try {
    const dir = path.join(root, 'data', 'megumin');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, EMOJI_LIBRARY_FILE), JSON.stringify({ schemaVersion: 1 }), 'utf8');
    const store = storeAt(root, 'megumin');
    const loaded = store.load();
    assert.equal(loaded.ok, false);
    assert.equal(store.effective(), null, '没有有效版本就不许给出任何生效库');
    assert.equal(store.info().source, 'none');
    assert.notEqual(store.info().problem, '');
  } finally {
    dropTemp(root);
  }
});

test('emoji库：旧修订拒写：基线修订对不上就拒写，盘上文件一个字节不动', async () => {
  const root = tempRoot('stale');
  try {
    const store = storeAt(root, 'megumin');
    assert.ok(store.load().ok);
    const first = await store.save(emptyDoc({ overrides: { 'emoji-1f62d': { enabled: false } } }), { expectedRevision: 0 });
    assert.ok(first.ok, first.error);
    const file = path.join(root, 'data', 'megumin', EMOJI_LIBRARY_FILE);
    const bytesBefore = fs.readFileSync(file);

    const stale = await store.save(emptyDoc({ overrides: { 'emoji-1f621': { enabled: false } } }), { expectedRevision: 0 });
    assert.equal(stale.ok, false);
    assert.equal(stale.error, 'stale_revision');
    assert.equal(stale.written, false, '拒写必须明说"没写"');
    assert.deepEqual(fs.readFileSync(file), bytesBefore, '拒写时盘上文件不许变');

    const fresh = await store.save(emptyDoc({ overrides: { 'emoji-1f621': { enabled: false } } }), { expectedRevision: 1 });
    assert.ok(fresh.ok, fresh.error);
    assert.equal(fresh.revision, 2);
  } finally {
    dropTemp(root);
  }
});

test('emoji库：编辑后重新加载，生效值确实变了（走真实加载入口，不是只看 JSON 能解析）', async () => {
  const root = tempRoot('reload');
  try {
    const writer = storeAt(root, 'megumin');
    assert.ok(writer.load().ok);
    assert.equal(writer.effective().entries.find((one) => one.id === 'emoji-1f62d').sendable, true);

    const saved = await writer.save(emptyDoc({
      overrides: {
        'emoji-1f62d': { enabled: false },
        'emoji-1f621': { name: 'enraged face（改过名）' },
      },
      order: ['emoji-1f92a'],
    }), { expectedRevision: 0 });
    assert.ok(saved.ok, saved.error);

    // 另起一个**全新的** store 从盘上加载 —— 这才是"运营改完，进程重新加载"的真实形状。
    const reader = storeAt(root, 'megumin');
    assert.ok(reader.load().ok);
    const snapshot = reader.effective();
    const crying = snapshot.entries.find((one) => one.id === 'emoji-1f62d');
    const angry = snapshot.entries.find((one) => one.id === 'emoji-1f621');
    assert.equal(crying.sendable, false, '停用必须真的生效');
    assert.equal(angry.name, 'enraged face（改过名）');
    assert.equal(angry.id, 'emoji-1f621', '改名不许换 ID');
    assert.equal(snapshot.entries[0].id, 'emoji-1f92a', '偏好顺序必须真的生效');
    assert.equal(snapshot.entries[0].preference, 1);
    assert.equal(snapshot.counts.enabled, 77);
    assert.equal(snapshot.revision, 1);
    assert.equal(reader.info().runtimeWired, false, '这个离线 store 不是运行中的 bot 那一份，不许冒称已接线');
  } finally {
    dropTemp(root);
  }
});

test('emoji库：本地新增条目：可加进库并参与生效，但必须过规范校验', async () => {
  const root = tempRoot('add');
  try {
    const store = storeAt(root, 'megumin');
    assert.ok(store.load().ok);
    assert.equal(defaultIds.has('emoji-1f44f'), false, '夹具前提：鼓掌不在默认库里');
    const saved = await store.save(emptyDoc({
      added: [{
        id: 'emoji-1f44f',
        glyph: '\u{1F44F}',
        codepoints: 'U+1F44F',
        name: 'clapping hands',
        aliases: ['clapping hands', '鼓掌'],
        rank: null,
        enabled: true,
        review: 'canonical',
        reason: null,
        usages: [{ purpose: 'tone', label: '鼓掌/叫好', requiresTopic: false, topicHint: '', forbidden: [] }],
      }],
    }), { expectedRevision: 0 });
    assert.ok(saved.ok, saved.error);
    const again = storeAt(root, 'megumin');
    assert.ok(again.load().ok);
    const entry = again.effective().entries.find((one) => one.id === 'emoji-1f44f');
    assert.ok(entry, '新增条目必须在生效库里');
    assert.equal(entry.source, 'local');
    assert.equal(entry.sendable, true);
    assert.equal(again.effective().counts.total, 480);

    const bad = await store.save(emptyDoc({
      added: [{
        id: 'emoji-1f600-200d-1f600',
        glyph: '\u{1F600}\u200D\u{1F600}',
        codepoints: null,
        name: 'fake zwj',
        aliases: ['fake zwj'],
        rank: null,
        enabled: false,
        review: 'canonical',
        reason: null,
        usages: [],
      }],
    }), { expectedRevision: 1 });
    assert.equal(bad.ok, false, '伪造 ZWJ 序列不许进库');
    assert.equal(bad.error, 'not_emoji');
    assert.equal(bad.written, false, '没写就必须明说没写');
  } finally {
    dropTemp(root);
  }
});

test('emoji库：原子替换：保存后不留 .tmp 残留，且留有上一份 .bak', async () => {
  const root = tempRoot('atomic');
  try {
    const store = storeAt(root, 'megumin');
    assert.ok(store.load().ok);
    const first = await store.save(emptyDoc(), { expectedRevision: 0 });
    assert.ok(first.ok, first.error);
    const second = await store.save(emptyDoc({ overrides: { 'emoji-1f62d': { enabled: false } } }), { expectedRevision: 1 });
    assert.ok(second.ok, second.error);
    const dir = path.join(root, 'data', 'megumin');
    const names = fs.readdirSync(dir);
    assert.ok(names.includes(EMOJI_LIBRARY_FILE));
    assert.ok(names.includes(`${EMOJI_LIBRARY_FILE}.bak`), '第二次保存必须留上一份备份');
    assert.equal(names.filter((one) => one.includes('.tmp-')).length, 0, '不许留半份临时文件');
  } finally {
    dropTemp(root);
  }
});

test('emoji库：公开候选树不靠私有 CSV 也能加载默认库，且公开文件无私有字段', () => {
  // 上面所有用例都只读仓内两个文件；这里再把"文件里不许出现什么"钉死。
  const forbidden = ['"count"', '"variants"', '微信', '工作仓库', 'c100', 'D:\\\\', '昵称', '群名', '成员'];
  for (const needle of forbidden) {
    assert.equal(rawDefault.includes(needle), false, `默认库不许出现 ${needle}`);
  }
  const allowedKeys = new Set(['id', 'glyph', 'codepoints', 'name', 'aliases', 'rank', 'enabled', 'review', 'reason', 'usages', 'affect']);
  const allowedUsageKeys = new Set(['purpose', 'label', 'requiresTopic', 'topicHint', 'forbidden']);
  for (const entry of defaultDoc.entries) {
    for (const key of Object.keys(entry)) {
      assert.ok(allowedKeys.has(key), `条目出现未登记字段 ${key}`);
    }
    for (const usage of entry.usages) {
      for (const key of Object.keys(usage)) {
        assert.ok(allowedUsageKeys.has(key), `用法出现未登记字段 ${key}`);
      }
    }
  }
  assert.deepEqual(Object.keys(defaultDoc).sort(), ['entries', 'schemaVersion', 'unicodeVersion']);
});

test('emoji库：稳定 ID：改排序、改名、改启停都不换 ID；偏好顺序与原榜顺序分开记', () => {
  const built = buildEffectiveLibrary({ defaultLibrary, override: null, std }).value;
  const first = built.entries[0];
  assert.equal(first.id, 'emoji-1f62d');
  assert.equal(first.rank, 1);
  assert.equal(first.preference, 1);
  const ids = built.entries.map((one) => one.id);
  assert.equal(new Set(ids).size, ids.length, 'ID 必须唯一');
  for (const id of ids) assert.match(id, /^emoji-[0-9a-f]{4,6}(?:-[0-9a-f]{4,6})*$/u);
});

// ───────────────────────── 补强负例（2026-12-10 第二轮） ─────────────────────────

test('emoji库：缺文件与删除覆盖的冷/热加载语义', async () => {
  const root = tempRoot('missing');
  try {
    // 从来没有过覆盖文件：冷加载 = 默认库。
    const cold = storeAt(root, 'megumin');
    const coldLoaded = cold.load();
    assert.ok(coldLoaded.ok, coldLoaded.error);
    assert.equal(cold.effective().source, 'default');
    assert.equal(cold.effective().counts.total, 479);

    // 写一份再删掉：热加载保留上一份有效版本并报 file_missing；冷启动没有上一份 ⇒ 回默认库。
    const writer = storeAt(root, 'megumin');
    assert.ok(writer.load().ok);
    const saved = await writer.save(emptyDoc({ overrides: { 'emoji-1f62d': { enabled: false } } }), { expectedRevision: 0 });
    assert.ok(saved.ok, saved.error);
    assert.equal(writer.effective().counts.enabled, 77);

    fs.rmSync(path.join(root, 'data', 'megumin', EMOJI_LIBRARY_FILE));
    const hot = writer.reload();
    assert.equal(hot.ok, false);
    assert.equal(hot.error, 'file_missing');
    assert.equal(hot.kept, true);
    assert.equal(writer.effective().counts.enabled, 77, '删除覆盖后热加载必须保留上一份有效版本');

    const coldAgain = storeAt(root, 'megumin');
    assert.ok(coldAgain.load().ok);
    assert.equal(coldAgain.effective().source, 'default');
  } finally {
    dropTemp(root);
  }
});

test('emoji库：现存文件写成 JSON null —— 冷加载必须拒绝（它不是"缺文件"）', () => {
  const root = tempRoot('nullcold');
  try {
    const dir = path.join(root, 'data', 'megumin');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, EMOJI_LIBRARY_FILE), 'null\n', 'utf8');
    const store = storeAt(root, 'megumin');
    const loaded = store.load();
    assert.equal(loaded.ok, false, '现存但内容为 null 的文件必须按非法内容拒绝');
    assert.equal(store.effective(), null, '没有有效版本就不许给出任何生效库');
    assert.notEqual(store.info().problem, 'file_missing', '文件是在的，不许报成缺失');
  } finally {
    dropTemp(root);
  }
});

test('emoji库：现存 JSON null —— 热加载保留上一份有效快照并报非法内容', async () => {
  const root = tempRoot('nullhot');
  try {
    const store = storeAt(root, 'megumin');
    assert.ok(store.load().ok);
    const saved = await store.save(emptyDoc({ overrides: { 'emoji-1f62d': { enabled: false } } }), { expectedRevision: 0 });
    assert.ok(saved.ok, saved.error);
    assert.equal(store.effective().counts.enabled, 77);

    fs.writeFileSync(path.join(root, 'data', 'megumin', EMOJI_LIBRARY_FILE), 'null\n', 'utf8');
    const hot = store.reload();
    assert.equal(hot.ok, false);
    assert.equal(hot.kept, true, '上一份有效版本必须保留');
    assert.notEqual(hot.error, 'file_missing', '文件是在的，不许报成缺失');
    assert.equal(store.effective().counts.enabled, 77);
  } finally {
    dropTemp(root);
  }
});

test('emoji库：JSON null 文件不能被普通 save 当成修订 0 直接覆盖', async () => {
  const root = tempRoot('nullsave');
  try {
    const dir = path.join(root, 'data', 'megumin');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, EMOJI_LIBRARY_FILE);
    fs.writeFileSync(file, 'null\n', 'utf8');
    const before = fs.readFileSync(file);

    const store = storeAt(root, 'megumin');
    const saved = await store.save(emptyDoc(), { expectedRevision: 0 });
    assert.equal(saved.ok, false, '读不出基线修订就不许写');
    assert.equal(saved.written, false);
    assert.deepEqual(fs.readFileSync(file), before, '拒写时盘上文件一个字节都不许动');
  } finally {
    dropTemp(root);
  }
});

test('emoji库：两个写入者拿同一旧修订 —— 只允许一个成功，另一个拒写，文件与胜者一致', async () => {
  const root = tempRoot('concurrent');
  try {
    const file = path.join(root, 'data', 'megumin', EMOJI_LIBRARY_FILE);
    let release = null;
    const gate = new Promise((resolve) => { release = resolve; });
    let renameCalls = 0;
    const fsp = {
      rename: async (from, to) => {
        renameCalls += 1;
        await gate;                       // 卡在提交前：检查与校验已完成，文件还没换
        return fs.promises.rename(from, to);
      },
    };
    const writerA = storeAt(root, 'megumin', { fsp });
    const writerB = storeAt(root, 'megumin', { fsp });   // 另一个写入者对象，同一个实例文件
    assert.ok(writerA.load().ok);

    const docA = emptyDoc({ overrides: { 'emoji-1f62d': { enabled: false } } });
    const docB = emptyDoc({ overrides: { 'emoji-1f621': { enabled: false } } });
    const pendingA = writerA.save(docA, { expectedRevision: 0 });
    for (let i = 0; i < 200 && renameCalls === 0; i += 1) {
      await new Promise((resolve) => { setImmediate(resolve); });
    }
    assert.equal(renameCalls, 1, '写入者 A 必须真的停在提交前');
    assert.equal(fs.existsSync(file), false, 'A 尚未提交时盘上不该有覆盖文件');

    let settledB = false;
    const pendingB = writerB.save(docB, { expectedRevision: 0 }).then((result) => {
      settledB = true;
      return result;
    });
    for (let i = 0; i < 20; i += 1) {
      await new Promise((resolve) => { setImmediate(resolve); });
    }
    assert.equal(settledB, false, 'B 必须排在 A 后面，不能插队');
    assert.equal(renameCalls, 1, 'B 不得抢在 A 前面提交');
    assert.equal(fs.existsSync(file), false, 'B 不得抢在 A 前面落盘');

    release();
    const [a, b] = await Promise.all([pendingA, pendingB]);
    assert.equal([a, b].filter((one) => one.ok).length, 1, '只允许一个写入者成功');
    const loser = a.ok ? b : a;
    assert.equal(loser.ok, false);
    assert.equal(loser.error, 'stale_revision');
    assert.equal(loser.written, false);
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(onDisk.revision, 1);
    const winnerDoc = a.ok ? docA : docB;
    assert.deepEqual(
      Object.keys(onDisk.overrides).sort(),
      Object.keys(winnerDoc.overrides).sort(),
      '最终文件必须与胜者一致',
    );
  } finally {
    dropTemp(root);
  }
});

test('emoji库：写后回读失败 —— 必须区分「写入失败，原文件未改」与「已写入但未加载」', async () => {
  const root = tempRoot('readback');
  try {
    const file = path.join(root, 'data', 'megumin', EMOJI_LIBRARY_FILE);
    const store = storeAt(root, 'megumin');
    assert.ok(store.load().ok);
    const first = await store.save(emptyDoc(), { expectedRevision: 0 });
    assert.ok(first.ok, first.error);
    const bytesBefore = fs.readFileSync(file);

    // ① 提交失败：原文件一个字节都不许动。
    const failing = storeAt(root, 'megumin', { fsp: { rename: async () => { throw new Error('boom'); } } });
    const failed = await failing.save(emptyDoc({ overrides: { 'emoji-1f62d': { enabled: false } } }), { expectedRevision: 1 });
    assert.equal(failed.ok, false);
    assert.equal(failed.error, 'write_failed');
    assert.equal(failed.written, false, '写入失败必须明说没写');
    assert.equal(failed.loaded, false);
    assert.deepEqual(fs.readFileSync(file), bytesBefore);

    // ② 提交成功但回读失败：盘上已是新内容，结果必须说"已写入、未加载"。
    let afterCommit = false;
    const readOnce = storeAt(root, 'megumin', {
      fsp: {
        rename: async (from, to) => {
          const done = await fs.promises.rename(from, to);
          afterCommit = true;               // 只让**回读**那一次读失败
          return done;
        },
      },
      fs: {
        ...fs,
        readFileSync: (target, ...rest) => {
          if (afterCommit && String(target).endsWith(EMOJI_LIBRARY_FILE)) {
            throw Object.assign(new Error('read boom'), { code: 'EIO' });
          }
          return fs.readFileSync(target, ...rest);
        },
      },
    });
    const written = await readOnce.save(emptyDoc({ overrides: { 'emoji-1f621': { enabled: false } } }), { expectedRevision: 1 });
    assert.equal(written.ok, false);
    assert.equal(written.error, 'write_readback_failed');
    assert.equal(written.written, true, '已写入就必须明说写了');
    assert.equal(written.loaded, false, '没加载成功就必须明说没加载');
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(onDisk.revision, 2, '盘上确实已经是新修订');
    assert.ok(onDisk.overrides['emoji-1f621'], '盘上内容必须是这次写入的那份');
  } finally {
    dropTemp(root);
  }
});

test('emoji库：未知字段一律拒（文档 / 条目 / 用法 / 覆盖文档 / 覆盖补丁）', () => {
  const base = defaultLibrary.entries[0];
  const docOf = (entries, extra = {}) => ({ schemaVersion: 1, unicodeVersion: EMOJI_UNICODE_VERSION, entries, ...extra });

  const docUnknown = validateLibraryDocument(docOf([{ ...base }], { 备注: 'x' }), std);
  assert.equal(docUnknown.ok, false);
  assert.equal(docUnknown.error, 'unknown_field');

  const entryUnknown = validateLibraryDocument(docOf([{ ...base, 备注: 'x' }]), std);
  assert.equal(entryUnknown.ok, false);
  assert.equal(entryUnknown.error, 'unknown_field');

  const usageUnknown = validateLibraryDocument(docOf([{
    ...base,
    usages: [{ purpose: 'tone', label: 'x', requiresTopic: false, topicHint: '', forbidden: [], 备注: 'y' }],
  }]), std);
  assert.equal(usageUnknown.ok, false);
  assert.equal(usageUnknown.error, 'unknown_field');

  const overrideUnknown = validateOverrideDocument(emptyDoc({ revision: 1, 备注: 'x' }), std, { knownIds: defaultIds });
  assert.equal(overrideUnknown.ok, false);
  assert.equal(overrideUnknown.error, 'unknown_field');

  const patchUnknown = validateOverrideDocument(
    emptyDoc({ revision: 1, overrides: { 'emoji-1f62d': { enabled: false, 备注: 'x' } } }),
    std, { knownIds: defaultIds },
  );
  assert.equal(patchUnknown.ok, false);
  assert.equal(patchUnknown.error, 'unknown_field');
});

test('emoji库：排序 ID 无效或未知必须拒（不得静默跳过）', () => {
  const unknown = validateOverrideDocument(emptyDoc({ revision: 1, order: ['emoji-1f600'] }), std, { knownIds: defaultIds });
  const unknownBuilt = unknown.ok ? buildEffectiveLibrary({ defaultLibrary, override: unknown.value, std }) : unknown;
  assert.equal(unknownBuilt.ok, false, '未知排序 ID 必须有明确结果');
  assert.equal(unknownBuilt.error, 'unknown_id');

  // 指向已被移除的条目同样算未知。
  const removed = validateOverrideDocument(
    emptyDoc({ revision: 1, removed: ['emoji-1f62d'], order: ['emoji-1f62d'] }),
    std, { knownIds: defaultIds },
  );
  const removedBuilt = removed.ok ? buildEffectiveLibrary({ defaultLibrary, override: removed.value, std }) : removed;
  assert.equal(removedBuilt.ok, false);
  assert.equal(removedBuilt.error, 'unknown_id');

  // 合法排序继续通过。
  const fine = validateOverrideDocument(emptyDoc({ revision: 1, order: ['emoji-1f92a'] }), std, { knownIds: defaultIds });
  assert.ok(fine.ok, fine.error);
  const fineBuilt = buildEffectiveLibrary({ defaultLibrary, override: fine.value, std });
  assert.ok(fineBuilt.ok, fineBuilt.error);
  assert.equal(fineBuilt.value.entries[0].id, 'emoji-1f92a');
});

test('emoji库：不同 ID 的重复规范字形必须拒；同一字形多种用法放同一条目', () => {
  const base = defaultLibrary.entries[0];
  const docOf = (entries) => ({ schemaVersion: 1, unicodeVersion: EMOJI_UNICODE_VERSION, entries });

  const dup = validateLibraryDocument(docOf([
    { ...base },
    { ...base, id: 'emoji-abcdef', rank: 480, aliases: ['loudly crying face 副本'] },
  ]), std);
  assert.equal(dup.ok, false, '同一个规范字形不许占两个 ID');
  assert.equal(dup.error, 'duplicate_glyph');

  const added = validateOverrideDocument(
    emptyDoc({ revision: 1, added: [{ ...base, id: 'emoji-abcdef', rank: null, aliases: ['副本'] }] }),
    std, { knownIds: defaultIds },
  );
  const addedBuilt = added.ok ? buildEffectiveLibrary({ defaultLibrary, override: added.value, std }) : added;
  assert.equal(addedBuilt.ok, false, '新增条目与默认库同字形也要拒');
  assert.equal(addedBuilt.error, 'duplicate_glyph');

  // 正例：同一条目里放两种用法是允许的（不靠重复 ID 项模拟）。
  const twoUsages = validateLibraryDocument(docOf([{
    ...base,
    usages: [
      { purpose: 'tone', label: '夸张的哭', requiresTopic: false, topicHint: '', forbidden: [] },
      { purpose: 'reaction', label: '笑哭', requiresTopic: false, topicHint: '', forbidden: [] },
    ],
  }]), std);
  assert.ok(twoUsages.ok, twoUsages.error);
  assert.equal(twoUsages.value.entries[0].usages.length, 2);
});

test('emoji库：修订号必须是安全整数，自增不得溢出', async () => {
  for (const bad of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 2, '1', null]) {
    const checked = validateOverrideDocument(emptyDoc({ revision: bad }), std, { knownIds: defaultIds });
    assert.equal(checked.ok, false, `revision=${String(bad)} 必须拒`);
    assert.equal(checked.error, 'revision_invalid');
  }
  const root = tempRoot('overflow');
  try {
    const dir = path.join(root, 'data', 'megumin');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, EMOJI_LIBRARY_FILE);
    fs.writeFileSync(file, JSON.stringify({ ...emptyDoc(), revision: Number.MAX_SAFE_INTEGER }), 'utf8');
    const store = storeAt(root, 'megumin');
    const saved = await store.save(emptyDoc(), { expectedRevision: Number.MAX_SAFE_INTEGER });
    assert.equal(saved.ok, false);
    assert.equal(saved.error, 'revision_overflow');
    assert.equal(saved.written, false);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).revision, Number.MAX_SAFE_INTEGER);
  } finally {
    dropTemp(root);
  }
});

test('emoji库：关闭继承时不得吞掉不适用的覆盖操作；合法清空继续通过', () => {
  const withOverrides = validateOverrideDocument(
    emptyDoc({ revision: 1, inheritDefault: false, overrides: { 'emoji-1f62d': { enabled: false } } }),
    std, { knownIds: defaultIds },
  );
  assert.equal(withOverrides.ok, false, '关闭继承后 overrides 不适用，必须明说');
  assert.equal(withOverrides.error, 'override_not_applicable');

  const withRemoved = validateOverrideDocument(
    emptyDoc({ revision: 1, inheritDefault: false, removed: ['emoji-1f62d'] }),
    std, { knownIds: defaultIds },
  );
  assert.equal(withRemoved.ok, false);
  assert.equal(withRemoved.error, 'override_not_applicable');

  const clear = validateOverrideDocument(emptyDoc({ revision: 1, inheritDefault: false }), std, { knownIds: defaultIds });
  assert.ok(clear.ok, clear.error);
});

test('emoji库：CLI 不得把「已写入但未加载」说成盘上没改，也不得把离线回读说成 bot 已加载', async () => {
  const cli = await import('./emoji-library.mjs');
  assert.equal(typeof cli.describeSaveResult, 'function', 'CLI 必须导出可判据的结果描述');
  const writtenNotLoaded = cli.describeSaveResult({
    ok: false, error: 'write_readback_failed', written: true, loaded: false,
  }).join('\n');
  assert.match(writtenNotLoaded, /已写入/);
  assert.doesNotMatch(writtenNotLoaded, /盘上文件未被改动/, '已写入就不许说盘上没改');
  // 2026-12-11：bot 已经真的接线（启动时加载一次）——"bot 不会因此加载新库"与事实相反。
  assert.doesNotMatch(writtenNotLoaded, /不会因此加载新库/, 'bot 启动时确实会加载，这句与事实相反');
  assert.match(writtenNotLoaded, /启动时加载一次|重启/, '必须说清：改库后需重启才生效（本版无热加载）');

  const saved = cli.describeSaveResult({ ok: true, written: true, loaded: true }).join('\n');
  assert.doesNotMatch(saved, /不会因此加载新库/);
  assert.match(saved, /启动时加载一次|重启/);

  const writeFailed = cli.describeSaveResult({ ok: false, error: 'write_failed', written: false, loaded: false }).join('\n');
  assert.match(writeFailed, /盘上文件未被改动/);
});

test('emoji库：runtimeWired 由构造选项决定（默认 false；运行态建库必须显式传 true）', () => {
  const root = tempRoot('wired');
  try {
    const offline = storeAt(root, 'megumin');
    assert.equal(offline.info().runtimeWired, false, '默认必须是 false（离线入口不冒充运行态）');
    const runtime = createEmojiLibraryStore({
      file: path.join(root, 'data', 'aris', EMOJI_LIBRARY_FILE),
      rootDir: ROOT,
      log: silent,
      runtimeWired: true,
    });
    assert.equal(runtime.info().runtimeWired, true, '显式传 true 必须如实反映');
  } finally {
    dropTemp(root);
  }
});

test('emoji库：README 说清「启动时加载一次 / 改库需重启 / 本版无热加载」，不留与事实相反的旧说法', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'content', 'emoji', 'README.md'), 'utf8');
  assert.doesNotMatch(readme, /本轮没有接运行时/, '运行时已经接线了');
  assert.doesNotMatch(readme, /不会因此加载新库/, '与事实相反');
  assert.match(readme, /启动时加载一次/);
  assert.match(readme, /重启/);
  assert.match(readme, /无热加载|没有热加载/);
});

test('emoji库：CLI 真跑 —— 保存后回读生效，且措辞不说反话', async () => {
  const root = tempRoot('cli');
  try {
    const patch = path.join(root, 'patch.json');
    fs.writeFileSync(patch, JSON.stringify(emptyDoc({ overrides: { 'emoji-1f62d': { enabled: false } } })), 'utf8');
    const run = spawnSync(process.execPath, [
      path.join(ROOT, 'scripts', 'emoji-library.mjs'), 'save',
      '--root', ROOT, '--data-root', root, '--bot', 'megumin',
      '--patch', patch, '--expected-revision', '0', '--json',
    ], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stdout + run.stderr);
    const out = JSON.parse(run.stdout.trim());
    assert.equal(out.ok, true);
    assert.equal(out.saved, true);
    assert.equal(out.loaded, true);
    // CLI 自己这个 store 不是运行中的 bot ⇒ 仍是 false（不许冒称"我这次保存已被 bot 加载"）。
    assert.equal(out.runtimeWired, false, '离线回读不许冒称运行中的 bot 已加载');
    assert.equal(out.counts.enabled, 77);

    // 给人看的那几行:不许出现与事实相反的句子,必须说清"改库需重启"。
    const human = spawnSync(process.execPath, [
      path.join(ROOT, 'scripts', 'emoji-library.mjs'), 'load',
      '--root', ROOT, '--data-root', root, '--bot', 'megumin',
    ], { encoding: 'utf8' });
    assert.equal(human.status, 0, human.stdout + human.stderr);
    assert.doesNotMatch(human.stdout, /不会因此加载新库/, 'bot 启动时确实会加载');
    assert.match(human.stdout, /启动时加载一次|重启/);
  } finally {
    dropTemp(root);
  }
});

// ───────────────────── 跨进程互斥（2026-12-10 第三轮） ─────────────────────

/**
 * 子进程源码(写到临时目录再 fork,**不新增仓内文件**)。
 *
 * `pause-before-commit` 模式把写入者**确定性**地卡在原子替换之前,并通过 IPC 发
 * `paused`、等父进程发 `release` —— 全程没有 sleep,不靠运气。
 */
const WRITER_CHILD = `
import { pathToFileURL } from 'node:url';
const [storePath, rootDir, file, mode, patchJson, expectedRevision] = process.argv.slice(2);
const { createEmojiLibraryStore } = await import(pathToFileURL(storePath).href);
const options = { file, rootDir, log: { warn() {}, info() {}, error() {} } };
if (mode === 'pause-before-commit') {
  options.fsp = {
    rename: async (from, to) => {
      process.send({ type: 'paused' });
      await new Promise((resolve) => {
        process.once('message', (msg) => { if (msg && msg.type === 'release') resolve(); });
      });
      const { rename } = await import('node:fs/promises');
      return rename(from, to);
    },
  };
}
const store = createEmojiLibraryStore(options);
let result;
try {
  result = await store.save(JSON.parse(patchJson), { expectedRevision: Number(expectedRevision) });
} catch (err) {
  result = { ok: false, error: 'child_threw', detail: String(err && err.message), written: false, loaded: false };
}
process.send({ type: 'done', result }, () => process.exit(0));
`;

function spawnWriter(childScript, args) {
  const child = fork(childScript, args, { stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  child.stdout.on('data', () => {});
  child.stderr.on('data', () => {});
  return child;
}

function waitForMessage(child, type, timeoutMs = 20_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`等待子进程消息 ${type} 超时（${timeoutMs}ms）`));
    }, timeoutMs);
    const onMessage = (msg) => {
      if (msg && msg.type === type) { cleanup(); resolve(msg); }
    };
    const onExit = (code) => {
      cleanup();
      reject(new Error(`子进程在收到 ${type} 之前退出（code=${code}）`));
    };
    function cleanup() {
      clearTimeout(timer);
      child.off('message', onMessage);
      child.off('exit', onExit);
    }
    child.on('message', onMessage);
    child.on('exit', onExit);
  });
}

function writerChildScript(root) {
  const script = path.join(root, 'writer-child.mjs');
  fs.writeFileSync(script, WRITER_CHILD, 'utf8');
  return script;
}

const STORE_PATH = path.join(ROOT, 'src', 'emoji-library-store.js');

test('emoji库：两个进程拿同一旧修订 —— 只容许一个成功，另一个 write_busy 且不写盘', async () => {
  const root = tempRoot('two-proc');
  let childA = null;
  try {
    const file = path.join(root, 'data', 'megumin', EMOJI_LIBRARY_FILE);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const script = writerChildScript(root);
    const docA = emptyDoc({ overrides: { 'emoji-1f62d': { enabled: false } } });
    const docB = emptyDoc({ overrides: { 'emoji-1f621': { enabled: false } } });

    childA = spawnWriter(script, [STORE_PATH, ROOT, file, 'pause-before-commit', JSON.stringify(docA), '0']);
    await waitForMessage(childA, 'paused');
    assert.equal(fs.existsSync(file), false, 'A 停在提交前,盘上不该有覆盖文件');

    const childB = spawnWriter(script, [STORE_PATH, ROOT, file, 'plain', JSON.stringify(docB), '0']);
    const doneB = await waitForMessage(childB, 'done');
    const resultB = doneB.result;
    assert.equal(fs.existsSync(file), false, 'B 不得落盘(此刻 A 还没提交)');

    childA.send({ type: 'release' });
    const doneA = await waitForMessage(childA, 'done');
    const resultA = doneA.result;

    const successes = [resultA, resultB].filter((one) => one.ok);
    assert.equal(successes.length, 1, `只容许一个写入者成功（实测 A=${resultA.error ?? 'ok'} / B=${resultB.error ?? 'ok'}）`);
    const loser = resultA.ok ? resultB : resultA;
    assert.equal(loser.ok, false);
    assert.equal(loser.error, 'write_busy', '立即拒绝策略必须报明确的 write_busy');
    assert.equal(loser.written, false, '被拒的写入者不许写盘');
    assert.equal(loser.loaded, false);

    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(onDisk.revision, 1);
    const winnerDoc = resultA.ok ? docA : docB;
    assert.deepEqual(Object.keys(onDisk.overrides).sort(), Object.keys(winnerDoc.overrides).sort(), '最终文件必须与胜者一致');
    const names = fs.readdirSync(path.dirname(file));
    assert.equal(names.filter((one) => one.includes('.tmp-')).length, 0, '不许留半份临时文件');
    assert.equal(names.filter((one) => one.endsWith('.lock')).length, 0, '锁必须已释放');
  } finally {
    if (childA && childA.exitCode === null) childA.kill();
    dropTemp(root);
  }
});

test('emoji库：不同 bot 实例的写入互不阻塞（两个进程各写各的）', async () => {
  const root = tempRoot('two-instances');
  let childA = null;
  try {
    const fileA = path.join(root, 'data', 'megumin', EMOJI_LIBRARY_FILE);
    const fileB = path.join(root, 'data', 'aris', EMOJI_LIBRARY_FILE);
    fs.mkdirSync(path.dirname(fileA), { recursive: true });
    fs.mkdirSync(path.dirname(fileB), { recursive: true });
    const script = writerChildScript(root);

    childA = spawnWriter(script, [
      STORE_PATH, ROOT, fileA, 'pause-before-commit',
      JSON.stringify(emptyDoc({ overrides: { 'emoji-1f62d': { enabled: false } } })), '0',
    ]);
    await waitForMessage(childA, 'paused');

    const childB = spawnWriter(script, [
      STORE_PATH, ROOT, fileB, 'plain',
      JSON.stringify(emptyDoc({ overrides: { 'emoji-1f621': { enabled: false } } })), '0',
    ]);
    const doneB = await waitForMessage(childB, 'done');
    assert.equal(doneB.result.ok, true, `另一只 bot 不该被阻塞（${doneB.result.error ?? ''}）`);
    assert.equal(JSON.parse(fs.readFileSync(fileB, 'utf8')).revision, 1);

    childA.send({ type: 'release' });
    const doneA = await waitForMessage(childA, 'done');
    assert.equal(doneA.result.ok, true, doneA.result.error);
    assert.equal(JSON.parse(fs.readFileSync(fileA, 'utf8')).revision, 1);
  } finally {
    if (childA && childA.exitCode === null) childA.kill();
    dropTemp(root);
  }
});

test('emoji库：提交失败后锁必须释放，下一次还能保存', async () => {
  const root = tempRoot('lock-release');
  try {
    const file = path.join(root, 'data', 'megumin', EMOJI_LIBRARY_FILE);
    const store = storeAt(root, 'megumin');
    assert.ok(store.load().ok);
    const first = await store.save(emptyDoc(), { expectedRevision: 0 });
    assert.ok(first.ok, first.error);

    const failing = storeAt(root, 'megumin', { fsp: { rename: async () => { throw new Error('boom'); } } });
    const failed = await failing.save(emptyDoc({ overrides: { 'emoji-1f62d': { enabled: false } } }), { expectedRevision: 1 });
    assert.equal(failed.ok, false);
    assert.equal(failed.error, 'write_failed');
    assert.equal(failed.written, false);
    assert.equal(fs.existsSync(`${file}.lock`), false, '提交失败也必须释放自己持有的锁');

    const again = storeAt(root, 'megumin');
    const next = await again.save(emptyDoc({ overrides: { 'emoji-1f621': { enabled: false } } }), { expectedRevision: 1 });
    assert.ok(next.ok, `锁释放后必须还能保存（${next.error ?? ''}）`);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).revision, 2);
  } finally {
    dropTemp(root);
  }
});

test('emoji库：崩溃遗留的锁不得自动抢（哪怕很旧），必须报明确错误与人工恢复说明', async () => {
  const root = tempRoot('stale-lock');
  try {
    const file = path.join(root, 'data', 'megumin', EMOJI_LIBRARY_FILE);
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true });
    // 模拟"进程崩了没来得及清锁":锁文件很旧、pid 也不在了。
    fs.writeFileSync(`${file}.lock`, JSON.stringify({
      pid: 999999, startedAt: '2000-01-01T00:00:00.000Z', file: EMOJI_LIBRARY_FILE,
    }), 'utf8');

    const store = storeAt(root, 'megumin');
    const blocked = await store.save(emptyDoc({ overrides: { 'emoji-1f62d': { enabled: false } } }), { expectedRevision: 0 });
    assert.equal(blocked.ok, false, '遗留锁不许被自动接管');
    assert.equal(blocked.error, 'write_busy');
    assert.equal(blocked.written, false);
    assert.equal(fs.existsSync(file), false, '被锁挡住时不得写盘');
    assert.match(String(blocked.detail ?? ''), /锁/, '错误里必须说清是锁');
    assert.match(String(blocked.detail ?? ''), /删除|人工|确认/, '必须给出人工恢复说明');

    // 人工清锁后恢复正常。
    fs.rmSync(`${file}.lock`, { force: true });
    const recovered = await store.save(emptyDoc({ overrides: { 'emoji-1f62d': { enabled: false } } }), { expectedRevision: 0 });
    assert.ok(recovered.ok, recovered.error);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).revision, 1);
  } finally {
    dropTemp(root);
  }
});

test('emoji库：已落盘但回读失败仍 written:true / loaded:false，且锁已释放', async () => {
  const root = tempRoot('readback-lock');
  try {
    const file = path.join(root, 'data', 'megumin', EMOJI_LIBRARY_FILE);
    const store = storeAt(root, 'megumin');
    assert.ok(store.load().ok);
    assert.ok((await store.save(emptyDoc(), { expectedRevision: 0 })).ok);

    let afterCommit = false;
    const readOnce = storeAt(root, 'megumin', {
      fsp: {
        rename: async (from, to) => {
          const done = await fs.promises.rename(from, to);
          afterCommit = true;
          return done;
        },
      },
      fs: {
        ...fs,
        readFileSync: (target, ...rest) => {
          if (afterCommit && String(target).endsWith(EMOJI_LIBRARY_FILE)) {
            throw Object.assign(new Error('read boom'), { code: 'EIO' });
          }
          return fs.readFileSync(target, ...rest);
        },
      },
    });
    const written = await readOnce.save(emptyDoc({ overrides: { 'emoji-1f621': { enabled: false } } }), { expectedRevision: 1 });
    assert.equal(written.ok, false);
    assert.equal(written.error, 'write_readback_failed');
    assert.equal(written.written, true);
    assert.equal(written.loaded, false);
    assert.equal(readOnce.info().runtimeWired, false, '不许冒称运行中的 bot 已加载');
    assert.equal(fs.existsSync(`${file}.lock`), false, '回读失败也必须释放锁');

    const again = storeAt(root, 'megumin');
    const next = await again.save(emptyDoc({ overrides: { 'emoji-1f62d': { enabled: false } } }), { expectedRevision: 2 });
    assert.ok(next.ok, `锁释放后必须还能保存（${next.error ?? ''}）`);
  } finally {
    dropTemp(root);
  }
});

// ───────────────────── 锁初始化失败收尾（2026-12-10 第四轮） ─────────────────────

/** 只让「往锁句柄里写元数据」这一步失败（ENOSPC），其余 fs 行为不变。 */
function lockMetaFailingFs(extra = {}) {
  return {
    ...fs,
    writeFileSync: (target, ...rest) => {
      if (typeof target === 'number') {
        throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
      }
      return fs.writeFileSync(target, ...rest);
    },
    ...extra,
  };
}

test('emoji库：锁元数据写入失败 —— 不许抛错，返回结构化 write_failed，且清掉本次创建的锁', async () => {
  const root = tempRoot('lock-meta');
  try {
    const file = path.join(root, 'data', 'megumin', EMOJI_LIBRARY_FILE);
    const failing = storeAt(root, 'megumin', { fs: lockMetaFailingFs() });
    let thrown = null;
    let result = null;
    try {
      result = await failing.save(emptyDoc({ overrides: { 'emoji-1f62d': { enabled: false } } }), { expectedRevision: 0 });
    } catch (err) {
      thrown = err;
    }
    assert.equal(thrown, null, `save 不许抛错（实测：${thrown?.message ?? ''}）`);
    assert.equal(result.ok, false);
    assert.equal(result.error, 'write_failed');
    assert.equal(result.written, false);
    assert.equal(result.loaded, false);
    assert.equal(fs.existsSync(file), false, '不得改覆盖文件');
    assert.equal(fs.existsSync(`${file}.lock`), false, '本次创建的锁必须清掉');
  } finally {
    dropTemp(root);
  }
});

test('emoji库：锁元数据写失败后移除故障注入 —— 不用人工删锁，下一次保存就成功', async () => {
  const root = tempRoot('lock-meta-recover');
  try {
    const file = path.join(root, 'data', 'megumin', EMOJI_LIBRARY_FILE);
    const doc = emptyDoc({ overrides: { 'emoji-1f62d': { enabled: false } } });
    const failing = storeAt(root, 'megumin', { fs: lockMetaFailingFs() });
    const failed = await failing.save(doc, { expectedRevision: 0 });
    assert.equal(failed.ok, false);
    assert.equal(failed.error, 'write_failed');

    const normal = storeAt(root, 'megumin');
    const next = await normal.save(doc, { expectedRevision: 0 });
    assert.ok(next.ok, `不该需要人工删锁（${next.error ?? ''}）`);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).revision, 1);
  } finally {
    dropTemp(root);
  }
});

test('emoji库：锁元数据写失败且清理也失败 —— 必须如实说遗留锁与人工恢复，不许假装已释放', async () => {
  const root = tempRoot('lock-meta-cleanup');
  try {
    const file = path.join(root, 'data', 'megumin', EMOJI_LIBRARY_FILE);
    const failing = storeAt(root, 'megumin', {
      fs: lockMetaFailingFs({
        rmSync: (target, ...rest) => {
          if (String(target).endsWith(`${EMOJI_LIBRARY_FILE}.lock`)) {
            throw Object.assign(new Error('resource busy'), { code: 'EBUSY' });
          }
          return fs.rmSync(target, ...rest);
        },
      }),
    });
    let thrown = null;
    let result = null;
    try {
      result = await failing.save(emptyDoc(), { expectedRevision: 0 });
    } catch (err) {
      thrown = err;
    }
    assert.equal(thrown, null, `save 不许抛错（实测：${thrown?.message ?? ''}）`);
    assert.equal(result.ok, false);
    assert.equal(result.error, 'write_failed');
    assert.equal(result.written, false);
    assert.equal(result.loaded, false);
    assert.equal(fs.existsSync(`${file}.lock`), true, '清理失败时锁确实还在');
    assert.match(String(result.detail ?? ''), /锁文件仍留/, '必须如实说锁还留着');
    assert.match(String(result.detail ?? ''), /人工删除/, '必须给人工恢复方式');
  } finally {
    dropTemp(root);
  }
});

test('emoji库：affect 跟着 save 写回并重新加载后仍在（不许悄悄清成 null）', async () => {
  const root = tempRoot('affect-roundtrip');
  try {
    const store = storeAt(root, 'megumin');
    assert.ok(store.load().ok);
    const saved = await store.save(emptyDoc({
      inheritDefault: false,
      added: [{
        id: 'emoji-1f604-0001', glyph: '\u{1F604}', codepoints: 'U+1F604',
        name: 'grinning face with smiling eyes', aliases: ['本地新增笑脸'], rank: null,
        enabled: true, review: 'canonical', reason: null, affect: 'joy',
        usages: [{ purpose: 'tone', label: '开心', requiresTopic: false, topicHint: '', forbidden: [] }],
      }],
    }), { expectedRevision: 0 });
    assert.ok(saved.ok, saved.error);
    // 盘上文件里必须真的写着 affect(不是"内存里有、文件里没有")
    const onDisk = JSON.parse(fs.readFileSync(path.join(root, 'data', 'megumin', EMOJI_LIBRARY_FILE), 'utf8'));
    assert.equal(onDisk.added[0].affect, 'joy', '写盘时 affect 必须跟着走');
    const again = storeAt(root, 'megumin');
    assert.ok(again.load().ok);
    const entry = again.effective().entries.find((one) => one.id === 'emoji-1f604-0001');
    assert.ok(entry, '新增条目必须还在');
    assert.equal(entry.affect, 'joy', '重新加载后 affect 必须仍是 joy');
  } finally {
    dropTemp(root);
  }
});

// ───────────────────── T06：affect 覆盖补丁 / 非法旧覆盖拒写 / eligible 口径 ─────────────────────

const defaultUsable = (one) => one.affect !== null && one.enabled === true && one.glyph !== null
  && one.usages.length > 0 && one.review !== 'needs-review';
const joyDefault = defaultLibrary.entries.find((one) => one.affect === 'joy' && defaultUsable(one));
const sadDefault = defaultLibrary.entries.find((one) => one.affect === 'sadness' && defaultUsable(one));

test('emoji库：覆盖补丁 affect 三态（缺省继承 / 显式 null 停用自动选 / 非空仅六类）——默认库 JSON 一个字节不改', () => {
  assert.ok(joyDefault && sadDefault, '前提：默认库必须有可用的 joy / sadness 条目');
  const rawBefore = fs.readFileSync(DEFAULT_FILE);
  const overrideWith = (patch) => {
    const checked = validateOverrideDocument(
      emptyDoc({ revision: 1, overrides: { [joyDefault.id]: patch } }), std, { knownIds: defaultIds },
    );
    assert.ok(checked.ok, `${JSON.stringify(patch)}: ${checked.error}`);
    const built = buildEffectiveLibrary({ defaultLibrary, override: checked.value, std });
    assert.ok(built.ok, `${JSON.stringify(patch)}: ${built.error}`);
    return built.value.entries.find((one) => one.id === joyDefault.id);
  };
  // ① 缺省继承默认 affect（旧覆盖文档只有 enabled，不含 affect）
  const inherited = overrideWith({ enabled: false });
  assert.equal(inherited.affect, joyDefault.affect, '缺省必须继承默认条目的 affect');
  assert.equal(inherited.enabled, false, '既有补丁字段照常生效');
  // 旧文本里完全没有 affect 字段也照常加载
  const legacyDoc = validateOverrideDocument(
    emptyDoc({ revision: 1, overrides: { [sadDefault.id]: { rank: 3 } } }), std, { knownIds: defaultIds },
  );
  assert.ok(legacyDoc.ok, legacyDoc.error);
  const legacyBuilt = buildEffectiveLibrary({ defaultLibrary, override: legacyDoc.value, std });
  assert.ok(legacyBuilt.ok, legacyBuilt.error);
  assert.equal(legacyBuilt.value.entries.find((one) => one.id === sadDefault.id).affect, sadDefault.affect,
    '旧覆盖文档(无 affect)仍可加载并继承默认');
  // ② 显式 null = 停用自动选（条目仍 sendable/enabled，但不再进入自动候选）
  const disabled = overrideWith({ affect: null });
  assert.equal(disabled.affect, null, '显式 null 必须写成停用自动选');
  assert.equal(disabled.sendable, true, 'affect=null 不动"在库里可发送"的事实，只停自动选');
  // ③ 六类非空值都允许，且只覆盖这一条
  for (const affect of ['joy', 'sadness', 'anger', 'surprise', 'tired', 'tease']) {
    const patched = overrideWith({ affect });
    assert.equal(patched.affect, affect, `affect=${affect} 补丁必须生效`);
    assert.equal(patched.sendable, true);
  }
  const changed = overrideWith({ affect: 'tease' });
  assert.equal(changed.affect, 'tease');
  assert.notEqual(changed.affect, joyDefault.affect, '补丁必须真的改掉默认语气');
  // ④ 非法值整份拒：缺省/空串/大小写不符/未知词/非字符串/数组/undefined（显式键）
  for (const bad of ['', 'JOY', 'happy', ' joy', 1, true, ['joy'], { affect: 'joy' }, undefined]) {
    const rejected = validateOverrideDocument(
      emptyDoc({ revision: 1, overrides: { [joyDefault.id]: { affect: bad } } }), std, { knownIds: defaultIds },
    );
    assert.equal(rejected.ok, false, `非法 affect 补丁必须拒：${JSON.stringify(bad)}`);
    assert.equal(rejected.error, 'bad_entry', `非法 affect 固定错误码 bad_entry：${JSON.stringify(bad)}`);
  }
  // ⑤ 合成后整库重校：绕过补丁层校验直接喂旧形状 Map，合成阶段仍必须拒
  for (const bad of ['happy', 1, ['joy']]) {
    const rawOverride = {
      schemaVersion: 1, revision: 1, inheritDefault: true,
      overrides: new Map([[joyDefault.id, { affect: bad }]]),
      removed: [], added: [], order: [],
    };
    const built = buildEffectiveLibrary({ defaultLibrary, override: rawOverride, std });
    assert.equal(built.ok, false, `合成后整库校验必须拦下 affect=${JSON.stringify(bad)}`);
    assert.equal(built.error, 'bad_entry');
  }
  // 身份字段仍不许覆盖
  for (const field of ['id', 'glyph', 'codepoints']) {
    const rejected = validateOverrideDocument(
      emptyDoc({ revision: 1, overrides: { [joyDefault.id]: { [field]: 'x' } } }), std, { knownIds: defaultIds },
    );
    assert.equal(rejected.ok, false);
    assert.equal(rejected.error, 'unknown_field');
  }
  assert.deepEqual(fs.readFileSync(DEFAULT_FILE), rawBefore, '默认库 JSON 必须一个字节不改');
});

test('emoji库：affect 补丁 save→reload 持久；null 补丁让 eligible/static 候选数真实下降', async () => {
  const root = tempRoot('affect-patch');
  try {
    const store = storeAt(root, 'megumin');
    assert.ok(store.load().ok);
    const before = store.info();
    assert.equal(before.counts.total, 479);
    assert.equal(before.counts.sendable, 477, '有规范字形 477（不是候选数）');
    assert.equal(before.counts.enabled, 78, '启用 78（不是候选数）');
    assert.equal(before.eligible, 27, '普通轮静态候选数=27');
    assert.equal(before.staticEligible, 30, '全 clear 静态上限=30');

    // ① 改语气：joy → tease，save 写回盘上；新 store reload 仍生效
    const saved1 = await store.save(emptyDoc({ overrides: { [joyDefault.id]: { affect: 'tease' } } }), { expectedRevision: 0 });
    assert.ok(saved1.ok, saved1.error);
    assert.equal(saved1.revision, 1);
    const file = path.join(root, 'data', 'megumin', EMOJI_LIBRARY_FILE);
    const onDisk1 = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(onDisk1.overrides[joyDefault.id].affect, 'tease', '盘上覆盖必须带着 affect 补丁');
    const again1 = storeAt(root, 'megumin');
    assert.ok(again1.load().ok);
    assert.equal(again1.effective().entries.find((one) => one.id === joyDefault.id).affect, 'tease',
      '重新加载后 affect 补丁仍生效');
    assert.equal(again1.info().loadedRevision, 1);
    assert.equal(again1.info().eligible, 27, '只改语气不改变候选总数（joy 少 1、tease 多 1）');

    // ② 显式 null：停用该 joy 条目的自动选 → eligible/static 各降 1，且 save 后仍持久
    const saved2 = await store.save(emptyDoc({ overrides: { [joyDefault.id]: { affect: null } } }), { expectedRevision: 1 });
    assert.ok(saved2.ok, saved2.error);
    assert.equal(saved2.revision, 2);
    const onDisk2 = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.ok(Object.hasOwn(onDisk2.overrides[joyDefault.id], 'affect'), '显式 null 必须真的写进盘上，不能被 JSON 序列化丢掉');
    assert.equal(onDisk2.overrides[joyDefault.id].affect, null);
    const again2 = storeAt(root, 'megumin');
    assert.ok(again2.load().ok);
    const patched = again2.effective().entries.find((one) => one.id === joyDefault.id);
    assert.equal(patched.affect, null, '重新加载后仍是停用自动选');
    assert.equal(patched.enabled, true, '停用自动选不等于 enabled=false');
    assert.equal(again2.info().eligible, 26, 'null 补丁后普通轮候选数 27→26');
    assert.equal(again2.info().staticEligible, 29, 'null 补丁后静态上限 30→29');
    assert.equal(again2.info().counts.enabled, 78, 'counts.enabled 不因 affect=null 改变（仍 78）');

    // ③ 非法的 affect 补丁：save 拒写、盘上不动
    const bytesBefore = fs.readFileSync(file);
    const bad = await store.save(emptyDoc({ overrides: { [joyDefault.id]: { affect: 'happy' } } }), { expectedRevision: 2 });
    assert.equal(bad.ok, false);
    assert.equal(bad.error, 'bad_entry');
    assert.equal(bad.written, false);
    assert.deepEqual(fs.readFileSync(file), bytesBefore, '非法 affect 补丁不得写盘');
  } finally {
    dropTemp(root);
  }
});

test('emoji库：盘上旧覆盖修订号合法但其它字段损坏 —— save 不得洗白，拒写回固定错误码且文件不动', async () => {
  const caseList = [
    ['旧 overrides 形状坏', { schemaVersion: 1, revision: 2, inheritDefault: true, overrides: [], removed: [], added: [], order: [] }, 'bad_shape'],
    ['旧文档未知字段', { schemaVersion: 1, revision: 2, inheritDefault: true, overrides: {}, removed: [], added: [], order: [], 备注: 'x' }, 'unknown_field'],
    ['旧补丁 affect 非法', { schemaVersion: 1, revision: 2, inheritDefault: true, overrides: { 'emoji-1f62d': { affect: 'happy' } }, removed: [], added: [], order: [] }, 'bad_entry'],
    ['旧补丁 enabled 非法(合并重校才抓到)', { schemaVersion: 1, revision: 2, inheritDefault: true, overrides: { 'emoji-1f62d': { enabled: 'no' } }, removed: [], added: [], order: [] }, 'bad_entry'],
    ['旧 removed 指向未知 ID', { schemaVersion: 1, revision: 2, inheritDefault: true, overrides: {}, removed: ['emoji-ffffff'], added: [], order: [] }, 'unknown_id'],
  ];
  for (const [label, broken, expectedCode] of caseList) {
    const root = tempRoot('corrupt-old');
    try {
      const dir = path.join(root, 'data', 'megumin');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, EMOJI_LIBRARY_FILE);
      fs.writeFileSync(file, `${JSON.stringify(broken, null, 2)}\n`, 'utf8');
      const before = fs.readFileSync(file);
      const store = storeAt(root, 'megumin');
      const cold = store.load();
      assert.equal(cold.ok, false, `${label}: 冷加载必须拒`);
      const saved = await store.save(emptyDoc(), { expectedRevision: 2 });
      assert.equal(saved.ok, false, `${label}: 非法旧覆盖不得被覆盖成合法基线`);
      assert.equal(saved.error, expectedCode, `${label}: 固定错误码`);
      assert.equal(saved.written, false, `${label}: 不得写盘`);
      assert.equal(saved.loaded, false);
      assert.deepEqual(fs.readFileSync(file), before, `${label}: 盘上文件一个字节都不许动`);
      assert.equal(fs.existsSync(`${file}.bak`), false, `${label}: 未进入替换阶段，不该产生 .bak`);
      assert.equal(fs.existsSync(`${file}.lock`), false, `${label}: 拒写后锁必须释放`);
      assert.equal(store.effective(), null, `${label}: 冷加载失败不产生生效快照`);
    } finally {
      dropTemp(root);
    }
  }
  // 修订号本身不可读（含 null / 缺 revision）仍报 revision_invalid
  for (const [label, text] of [['null', 'null\n'], ['缺 revision', JSON.stringify({ schemaVersion: 1, inheritDefault: true, overrides: {}, removed: [], added: [], order: [] })], ['坏 JSON', '{']]) {
    const root = tempRoot('corrupt-rev');
    try {
      const dir = path.join(root, 'data', 'megumin');
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, EMOJI_LIBRARY_FILE);
      fs.writeFileSync(file, text, 'utf8');
      const before = fs.readFileSync(file);
      const saved = await storeAt(root, 'megumin').save(emptyDoc(), { expectedRevision: 0 });
      assert.equal(saved.ok, false, label);
      assert.equal(saved.error, label === '坏 JSON' ? 'bad_json' : 'revision_invalid', `${label}: 固定错误码`);
      assert.equal(saved.written, false, label);
      assert.deepEqual(fs.readFileSync(file), before, `${label}: 文件不动`);
    } finally {
      dropTemp(root);
    }
  }
  // 对照：同一流程在旧覆盖合法时正常可保存
  const root = tempRoot('valid-old');
  try {
    const store = storeAt(root, 'megumin');
    assert.ok((await store.save(emptyDoc({ overrides: { 'emoji-1f62d': { enabled: false } } }), { expectedRevision: 0 })).ok);
    const saved = await store.save(emptyDoc(), { expectedRevision: 1 });
    assert.ok(saved.ok, saved.error);
    assert.equal(saved.revision, 2);
  } finally {
    dropTemp(root);
  }
});

test('emoji库：.bak 是 best-effort —— 旧文件备份失败不阻断保存，但绝不冒称已有备份', async () => {
  const root = tempRoot('bak-best-effort');
  try {
    const dir = path.join(root, 'data', 'megumin');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, EMOJI_LIBRARY_FILE);
    // 先正常保存一份 rev1
    const first = storeAt(root, 'megumin');
    assert.ok((await first.save(emptyDoc({ overrides: { 'emoji-1f62d': { enabled: false } } }), { expectedRevision: 0 })).ok);
    fs.rmSync(`${file}.bak`, { force: true });
    // 第二次保存时注入备份失败：只吞掉备份错误，保存本身必须成功
    const fsImpl = {
      ...fs,
      copyFileSync: () => { throw Object.assign(new Error('fixture'), { code: 'EACCES' }); },
    };
    const second = storeAt(root, 'megumin', { fs: fsImpl });
    const saved = await second.save(emptyDoc(), { expectedRevision: 1 });
    assert.ok(saved.ok, saved.error);
    assert.equal(saved.revision, 2);
    assert.equal(saved.written, true);
    assert.equal(saved.loaded, true);
    assert.equal(fs.existsSync(`${file}.bak`), false, '备份失败时没有 .bak，但保存照样完成');
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).revision, 2, '新内容确实已落盘');
  } finally {
    dropTemp(root);
  }
});

test('emoji库：CLI 输出 revision/启用/eligible/static/affect 口径，且不把启用数或有字形数叫候选', () => {
  const root = tempRoot('cli-metrics');
  try {
    const cli = path.join(ROOT, 'scripts', 'emoji-library.mjs');
    // ① validate 默认库（不给 --bot）
    const validateJson = spawnSync(process.execPath, [cli, 'validate', '--root', ROOT, '--json'], { encoding: 'utf8' });
    assert.equal(validateJson.status, 0, validateJson.stderr);
    const vj = JSON.parse(validateJson.stdout.trim());
    assert.equal(vj.revision, 0);
    assert.equal(vj.loadedRevision, 0);
    assert.equal(vj.eligible, 27);
    assert.equal(vj.staticEligible, 30);
    assert.equal(vj.counts.sendable, 477);
    assert.equal(vj.counts.enabled, 78);
    const validateHuman = spawnSync(process.execPath, [cli, 'validate', '--root', ROOT], { encoding: 'utf8' });
    assert.equal(validateHuman.status, 0, validateHuman.stderr);
    assert.match(validateHuman.stdout, /修订号：0/);
    assert.match(validateHuman.stdout, /有规范字形 477/);
    assert.match(validateHuman.stdout, /启用 78/);
    assert.match(validateHuman.stdout, /eligible=27/);
    assert.match(validateHuman.stdout, /static=30/);
    assert.doesNotMatch(validateHuman.stdout, /可发送 477|候选 477|候选 78|候选数 78/,
      '477/78 不得被叫作候选数');
    assert.match(validateHuman.stdout, /affect/);
    assert.match(validateHuman.stdout, /回滚旧代码前.*移除.*affect.*enabled:false.*validate.*再回滚/);
    // ② save 带 affect 补丁 → 人工输出与 JSON 都报修订/候选口径
    const patch = path.join(root, 'patch.json');
    fs.writeFileSync(patch, JSON.stringify(emptyDoc({ overrides: { [joyDefault.id]: { affect: null } } })), 'utf8');
    const saved = spawnSync(process.execPath, [
      cli, 'save', '--root', ROOT, '--data-root', root, '--bot', 'megumin',
      '--patch', patch, '--expected-revision', '0',
    ], { encoding: 'utf8' });
    assert.equal(saved.status, 0, saved.stdout + saved.stderr);
    assert.match(saved.stdout, /修订号 1/);
    assert.match(saved.stdout, /修订=1/);
    assert.match(saved.stdout, /eligible=26/);
    assert.match(saved.stdout, /static=29/);
    assert.match(saved.stdout, /回滚旧代码前.*移除.*affect.*enabled:false.*validate.*再回滚/);
    assert.match(saved.stdout, /重启/);
    // ③ show：头行含修订/启用/eligible/static；条目行含 affect= 与 启用/停用
    const show = spawnSync(process.execPath, [
      cli, 'show', '--root', ROOT, '--data-root', root, '--bot', 'megumin', '--id', joyDefault.id,
    ], { encoding: 'utf8' });
    assert.equal(show.status, 0, show.stdout + show.stderr);
    assert.match(show.stdout, /修订=1/);
    assert.match(show.stdout, /启用=78/);
    assert.match(show.stdout, /eligible=26/);
    assert.match(show.stdout, /static=29/);
    assert.match(show.stdout, /affect=none/);
    assert.match(show.stdout, /启用/);
    // ④ load 人工输出同样给候选口径
    const load = spawnSync(process.execPath, [
      cli, 'load', '--root', ROOT, '--data-root', root, '--bot', 'megumin',
    ], { encoding: 'utf8' });
    assert.equal(load.status, 0, load.stdout + load.stderr);
    assert.match(load.stdout, /修订号：1/);
    assert.match(load.stdout, /eligible=26/);
    assert.match(load.stdout, /static=29/);
    // ⑤ 非法 affect 补丁：save 以 exit 3 拒写、不回显动态内容
    const badPatch = path.join(root, 'bad-patch.json');
    fs.writeFileSync(badPatch, JSON.stringify(emptyDoc({ overrides: { [joyDefault.id]: { affect: 'SENTINEL-BAD-AFFECT' } } })), 'utf8');
    const bad = spawnSync(process.execPath, [
      cli, 'save', '--root', ROOT, '--data-root', root, '--bot', 'megumin',
      '--patch', badPatch, '--expected-revision', '1', '--json',
    ], { encoding: 'utf8' });
    assert.equal(bad.status, 3, bad.stdout + bad.stderr);
    const bj = JSON.parse(bad.stdout.trim());
    assert.equal(bj.ok, false);
    assert.equal(bj.error, 'bad_entry');
    assert.equal(bj.written, false);
    assert.doesNotMatch(bad.stdout, /SENTINEL-BAD-AFFECT/, '错误输出不得回显补丁里的非法动态值');
  } finally {
    dropTemp(root);
  }
});

test('emoji库：README 写清 eligible 口径、affect 补丁/回滚顺序、非法旧覆盖拒写、.bak best-effort 与安全状态行', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'content', 'emoji', 'README.md'), 'utf8');
  for (const needle of ['eligible', 'staticEligible', '27', '30', '477', '78', '覆盖补丁里的 `affect`', '回滚旧代码前', 'unknown_field', 'best-effort', '修订号可读但其余字段非法', '[emoji库] 已加载：source=default revision=0 条目=479 启用=78 eligible=27 static=30', '[emoji] entry=at result=delivered reason=emoji_selected count=1 source=auto', '隐私硬判据', 'DECORATION_REASONS', 'send_failed', 'save_failed']) {
    assert.ok(readme.includes(needle), `README 缺少口径：${needle}`);
  }
  assert.match(readme, /回滚旧代码前[\s\S]*移除.*affect.*enabled:false[\s\S]*validate[\s\S]*再回滚/);
  assert.match(readme, /删除 .*usages.*恢复继承.*usages:\[\].*校验失败/);
  assert.doesNotMatch(readme, /覆盖补丁（`overrides`）不许改 `affect`/, '旧说法必须删掉');
});

export function registerEmojiLibraryTests(register) {
  const testFn = typeof register === 'function' ? register : register?.test;
  if (typeof testFn !== 'function') throw new TypeError('registerEmojiLibraryTests 需要 test');
  for (const [name, fn] of cases) testFn(name, fn);
}

const SELF_FILE = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SELF_FILE)) {
  let passed = 0;
  for (const [name, fn] of cases) {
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
  console.log(`${passed}/${cases.length} 通过`);
}
