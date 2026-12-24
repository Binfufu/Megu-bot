/**
 * **Emoji 真库 · 本地覆盖存取层**(2026-12-10)。
 *
 * ## 它管什么
 *
 * 一个 bot 实例一份覆盖文件(默认 `data/<bot>/emoji-library.json`),与默认库
 * (`content/emoji/emoji-library.default.json`)、官方数据(`content/emoji/emoji-test-17.0.txt`)
 * 合成**生效库**。生产代码升级只会换默认库,**不会**覆盖运营在覆盖文件里的修改。
 *
 * ## 硬规矩
 *
 * 1. **整份校验后才替换**:读盘 → 校验整份覆盖 → 合成生效库,任何一步失败**整份不应用**,
 *    绝不"跳过坏项、应用好项"。
 * 2. **三态分清**:**没有文件** = 用默认库;**文件合法** = 按它合成(显式清空就是空库);
 *    **文件存在但内容非法**(坏 JSON / JSON `null` / 形状不对)= 非法内容 ——
 *    冷启动不生效、热更新保留上一份有效快照、`save` 读不出基线修订就**拒写**。
 *    现存文件写成 `null` **不是**"没有文件",不许当成修订 0 覆盖掉。
 * 3. **坏文件不污染旧版本**:热更新 `reload()` 失败时保留上一份**有效**快照;
 *    冷启动 `load()` 没有上一份可保留 ⇒ **不生效**(生效库为 `null`,装饰关闭)并给出错误码 ——
 *    不偷偷退回默认库,更没有任何"旧随机池"可退。
 * 4. **写入带基线修订**:`save()` 必须带 `expectedRevision`,与盘上不一致就拒写(`stale_revision`),
 *    避免旧编辑盖掉新配置;盘上文件读不出来时同样拒写。
 * 5. **同一实例的多个写入者真正串行**:"检查盘上修订 → 校验 → 写入"整段排进**按文件路径**
 *    的同一条链(与 `src/engine.js` 的会话串行同一写法),跨 store 对象也串行。
 *    **不是**"rename 前再读一次"那种假并发保护。
 * 5b. **跨进程还要一把独占锁**:进程内那条链管不了别的进程。锁文件 `<覆盖文件>.lock` 用
 *    `wx`(O_CREAT|O_EXCL)创建,**覆盖"读盘修订 → 校验 → 原子替换 → 回读确认"整段**;
 *    抢不到就立即报 `write_busy` 且**不写盘**。正常返回、抛错、回读失败都放掉自己那把锁,
 *    进程退出(正常或未捕获异常)也会清掉自己持有的锁;
 *    **信号硬杀留下的锁不自动抢**(不按时间、不按 pid 猜),报 `write_busy` 并给出人工恢复说明。
 *    仓内 `src/lock.js` 是 bridge 进程级锁且会自动接管残锁,与本层要求相反,故不直接复用。
 *    **独占创建一成功就纳入所有权管理**:锁元数据写失败时关句柄、清掉本次创建的锁,返回结构化
 *    `write_failed`(`written:false`/`loaded:false`)且**不改覆盖文件**;清理本身也失败时**如实**
 *    说明锁仍留在盘上并给人工恢复方式,绝不假装已释放。
 * 6. **原子替换**:`.tmp` → 备份 `.bak` → `rename`,中断不会留下"看起来完整"的半份。
 * 7. **写入结果必须说清三件事**:写没写成(`written`)、加载没加载成(`loaded`)、错误码。
 *    "已写入但回读失败"与"写入失败、原文件未改"是**两种**结果,不许混为一谈。
 * 8. **只报错误码**:不把文件内容、条目正文写进日志或错误消息;
 *    唯一例外是 `write_busy` 的恢复说明里带上**锁文件路径** —— 人工恢复必须知道删哪个文件。
 *
 * 零依赖:只用 Node 内置模块。`fs`/`fsp` 可注入(判据用来造确定性时序与读失败)。
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  EMOJI_LIBRARY_DEFAULT_FILE,
  EMOJI_LIBRARY_ERRORS,
  EMOJI_TEST_FILE,
  buildEffectiveLibrary,
  parseEmojiTest,
  validateLibraryDocument,
  validateOverrideDocument,
} from './emoji-library.js';
import { libraryEligibleCounts } from './spoken-emoji.js';

/** 覆盖文件名(与 `data/<bot>/model-slots.json` 同一层约定)。 */
export const EMOJI_LIBRARY_FILE = 'emoji-library.json';
/** 覆盖文件对应的独占锁后缀;一把锁只管一个实例文件,所以不同 bot 实例天然互不阻塞。 */
export const EMOJI_LIBRARY_LOCK_SUFFIX = '.lock';

/** 本层自己产生的错误码同样必须登记过 —— 对外只有一张词表。 */
function coded(error, detail) {
  if (!EMOJI_LIBRARY_ERRORS.includes(error)) throw new Error(`未登记的错误码：${error}`);
  return detail === undefined ? { ok: false, error } : { ok: false, error, detail };
}

/**
 * 本进程当前持有的锁(锁路径 → 用来删它的 fs)。
 *
 * 只用来保证"只删自己持有的锁"与"进程退出时清干净自己持有的锁"。
 */
const heldLocks = new Map();
let exitHookInstalled = false;

function installExitHook() {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  // 正常退出、未捕获异常退出都会走到这里。**信号硬杀走不到** —— 那属于"崩溃遗留锁",
  // 由 write_busy 的错误说明引导人工恢复,本层绝不按时间自动抢锁。
  process.on('exit', () => {
    for (const [lockPath, impl] of [...heldLocks]) {
      try { impl.rmSync(lockPath, { force: true }); } catch { /* 尽力而为 */ }
    }
    heldLocks.clear();
  });
}

/**
 * 取覆盖文件的独占锁。`wx` = O_CREAT|O_EXCL:创建即独占,两个进程同时抢只有一方成功。
 *
 * 仓内 `src/lock.js` 是 bridge **进程级**锁(语义是"同一只 bot 不许两个 bridge"),
 * 而且它会**自动接管残锁** —— 与本层"崩溃遗留锁必须人工恢复、绝不自动抢"的要求相反,
 * 所以不直接复用,改用同一覆盖文件对应的独占锁文件。
 */
function acquireLock(fsImpl, file) {
  const lockPath = `${file}${EMOJI_LIBRARY_LOCK_SUFFIX}`;
  let handle;
  try {
    // 首次保存时目录可能还不存在(原子写那步才建目录),锁要先能落地。
    fsImpl.mkdirSync(path.dirname(file), { recursive: true });
    handle = fsImpl.openSync(lockPath, 'wx', 0o600);
  } catch (err) {
    if (err?.code === 'EEXIST') {
      let owner = null;
      try { owner = JSON.parse(fsImpl.readFileSync(lockPath, 'utf8')); } catch { /* 锁文件读不出来也照实报 */ }
      return coded('write_busy',
        `另一个写入者持有这把锁（pid=${owner?.pid ?? '未知'}，起于 ${owner?.startedAt ?? '未知'}）。`
        + `锁文件：${lockPath}。`
        + '崩溃或硬杀会留下锁：确认没有写入进程在跑之后，人工删除这个锁文件再重试；'
        + '本层不会按时间自动抢锁。');
    }
    return coded('write_failed', `锁文件创建失败（${err?.code ?? 'unknown'}）`);
  }
  // 独占创建成功 ⇒ **立刻**纳入所有权管理:后面任何一步失败都必须能清掉自己这把锁,
  // 否则会留下一把没人认领的残锁,把下一次保存挡在 write_busy 上。
  installExitHook();
  heldLocks.set(lockPath, fsImpl);
  try {
    fsImpl.writeFileSync(handle, `${JSON.stringify({
      pid: process.pid,
      startedAt: new Date().toISOString(),
      file: path.basename(file),
    })}\n`, 'utf8');
  } catch (err) {
    try { fsImpl.closeSync(handle); } catch { /* 关不上也不改变"锁已建"的事实 */ }
    // 元数据写失败:覆盖文件一个字节都不许动,只清本次创建的锁。
    try {
      fsImpl.rmSync(lockPath, { force: true });
      heldLocks.delete(lockPath);
      return coded('write_failed', `锁元数据写入失败（${err?.code ?? 'unknown'}），本次创建的锁已清理`);
    } catch (cleanupErr) {
      // 清理也失败 ⇒ 锁确实还留着:**如实说**,不许假装已释放。
      // 留在 heldLocks 里,进程退出时还会再试着清一次。
      return coded('write_failed',
        `锁元数据写入失败（${err?.code ?? 'unknown'}），且清理本次创建的锁也失败（${cleanupErr?.code ?? 'unknown'}）：`
        + `锁文件仍留在 ${lockPath}。确认没有写入进程在跑之后，人工删除该锁文件再重试；`
        + '本层不会自动抢锁。');
    }
  }
  try { fsImpl.closeSync(handle); } catch { /* 关不上不影响独占语义 */ }
  return { ok: true, lockPath };
}

function releaseLock(fsImpl, lockPath) {
  // 只删自己持有的:没在登记表里的一律不碰(可能是别的进程刚建的)。
  if (!heldLocks.has(lockPath)) return;
  heldLocks.delete(lockPath);
  try { fsImpl.rmSync(lockPath, { force: true }); } catch { /* 释放失败不掩盖主结果 */ }
}

/**
 * 按文件路径排的写入链(模块级,跨 store 实例共享)。
 *
 * 与 `src/engine.js` 的"同会话串行"同一写法:排队等上一轮落定,错误不让链断。
 * 关键在于**整段**临界区(检查修订 → 校验 → 写盘 → 回读)都在链里 ——
 * 只在 rename 前多读一次盘不叫并发保护。
 */
const writeChains = new Map();

function enqueueWrite(file, task) {
  const key = path.resolve(file);
  const prev = writeChains.get(key) ?? Promise.resolve();
  const next = prev.then(task, task);
  const tail = next.catch(() => {});
  writeChains.set(key, tail);
  // 链尾落定后清掉登记(只有确认后面没人接才清)—— 免得按路径的表无界增长。
  tail.then(() => {
    if (writeChains.get(key) === tail) writeChains.delete(key);
  });
  return next;
}

/**
 * 读一份 JSON。**"没有文件"与"文件里写着 null"必须分开**:
 * 前者是 `exists:false`,后者是 `exists:true` + `value:null`(由校验层判非法)。
 */
function readJson(fsImpl, file) {
  let text;
  try {
    text = fsImpl.readFileSync(file, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return { ok: true, exists: false, value: null };
    return coded('read_failed');
  }
  try {
    return { ok: true, exists: true, value: JSON.parse(text) };
  } catch {
    return coded('bad_json');
  }
}

async function atomicWriteJson(fsImpl, fspImpl, file, value) {
  fsImpl.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
  const body = `${JSON.stringify(value, null, 2)}\n`;
  fsImpl.writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 });
  try { fsImpl.chmodSync(tmp, 0o600); } catch { /* Windows: chmod 只影响只读位,忽略 */ }
  try {
    fsImpl.copyFileSync(file, `${file}.bak`);
  } catch { /* 第一次保存没有旧文件,正常 */ }
  try {
    await fspImpl.rename(tmp, file);
  } catch (err) {
    // 失败不留半份:残留的 .tmp 会让"盘上有文件"变成"盘上有两份",必须清掉。
    try { fsImpl.rmSync(tmp, { force: true }); } catch { /* 清不掉也不掩盖原始错误 */ }
    throw err;
  }
  try { fsImpl.chmodSync(file, 0o600); } catch { /* 同上 */ }
}

/**
 * @param {{file: string, rootDir?: string, defaultLibraryFile?: string, emojiTestFile?: string,
 *          log?: Console, fs?: object, fsp?: object, runtimeWired?: boolean}} options
 *   `file` = 该实例的覆盖文件绝对路径(**必填**,调用方按 bot 实例拼)。
 *   `fs`/`fsp` = 可注入的文件系统(判据用;生产不传)。
 *   `runtimeWired` = **这个 store 是不是运行中 bot 的那一份**(默认 `false` = 离线入口)。
 *     运行态建库必须显式传 `true`,`info()` 才不会把"已接线"说成"未接线"。
 *     ⚠️ 它**不代表热加载**:运行中的 bot 只在**启动时** `load()` 一次,改库后需重启才生效。
 */
export function createEmojiLibraryStore(options = {}) {
  const file = String(options.file ?? '').trim();
  if (file === '') throw new Error('createEmojiLibraryStore: file 必填');
  const fsImpl = options.fs ?? fs;
  const fspImpl = options.fsp ?? fsImpl.promises ?? fs.promises;
  const rootDir = options.rootDir ?? path.resolve(path.dirname(file), '..', '..');
  const defaultLibraryFile = options.defaultLibraryFile ?? path.join(rootDir, EMOJI_LIBRARY_DEFAULT_FILE);
  const emojiTestFile = options.emojiTestFile ?? path.join(rootDir, EMOJI_TEST_FILE);
  const log = options.log ?? console;
  const runtimeWired = options.runtimeWired === true;

  let std = null;
  let defaults = null;          // 校验过的默认库
  let defaultsError = '';
  let snapshot = null;          // 生效快照(冻结);null = 装饰关闭
  let problemCode = '';
  let loadedRevision = 0;

  /** 默认库与官方数据:一个进程只读一次(它们是仓内固定文件)。 */
  function ensureDefaults() {
    if (std !== null && defaults !== null) return { ok: true };
    if (defaultsError !== '') return { ok: false, error: defaultsError };
    try {
      std = parseEmojiTest(fsImpl.readFileSync(emojiTestFile, 'utf8'));
    } catch {
      defaultsError = 'default_invalid';
      return coded(defaultsError);
    }
    const read = readJson(fsImpl, defaultLibraryFile);
    if (!read.ok || !read.exists) {
      defaultsError = 'default_invalid';
      return coded(defaultsError);
    }
    // 默认库声明的 Unicode 版本必须与随仓官方数据一致 —— 不一致时字形判据不可信,整份不生效。
    if (read.value?.unicodeVersion !== std.unicodeVersion) {
      defaultsError = 'default_invalid';
      return coded(defaultsError);
    }
    const checked = validateLibraryDocument(read.value, std);
    if (!checked.ok) {
      defaultsError = 'default_invalid';
      return coded(defaultsError);
    }
    defaults = checked.value;
    return { ok: true };
  }

  function knownDefaultIds() {
    return new Set(defaults.entries.map((one) => one.id));
  }

  /** 读盘 + 校验 + 合成;**只返回结果,不改任何状态**。 */
  function resolveFromDisk() {
    const base = ensureDefaults();
    if (!base.ok) return { ok: false, error: base.error };
    const read = readJson(fsImpl, file);
    if (!read.ok) return { ok: false, error: read.error };
    if (!read.exists) {
      const built = buildEffectiveLibrary({ defaultLibrary: defaults, override: null, std });
      if (!built.ok) return built;
      return { ok: true, snapshot: built.value, revision: 0, hasFile: false };
    }
    // 文件在 ⇒ 必须过完整校验;`null`、坏形状、未知字段都在这里被拒(不当作"没有文件")。
    const checked = validateOverrideDocument(read.value, std, { knownIds: knownDefaultIds() });
    if (!checked.ok) return checked;
    const built = buildEffectiveLibrary({ defaultLibrary: defaults, override: checked.value, std });
    if (!built.ok) return built;
    return { ok: true, snapshot: built.value, revision: checked.value.revision, hasFile: true };
  }

  function apply(result) {
    snapshot = result.snapshot;
    loadedRevision = result.revision;
    problemCode = '';
  }

  /**
   * 冷启动:没有上一份有效版本可保留,失败即**不生效**(装饰关闭),只给错误码。
   */
  function load() {
    const result = resolveFromDisk();
    if (!result.ok) {
      snapshot = null;
      loadedRevision = 0;
      problemCode = result.error;
      log.warn?.(`[emoji库] 未生效：${result.error}`);
      return { ok: false, error: result.error };
    }
    apply(result);
    return { ok: true, revision: result.revision, source: result.snapshot.source };
  }

  /**
   * 热更新:失败**保留上一份有效快照**;文件被删也按失败处理(不偷偷回退默认库)。
   * 没有上一份有效快照时,失败等同于冷启动失败。
   */
  function reload() {
    const result = resolveFromDisk();
    if (!result.ok) {
      problemCode = result.error;
      const kept = snapshot !== null;
      log.warn?.(`[emoji库] 热更新未应用：${result.error}${kept ? '（保留上一份有效版本）' : ''}`);
      return { ok: false, error: result.error, kept };
    }
    if (result.hasFile === false && snapshot !== null) {
      problemCode = 'file_missing';
      log.warn?.('[emoji库] 覆盖文件消失：保留上一份有效版本（不自动回退默认库）');
      return { ...coded('file_missing'), kept: true };
    }
    const previousEligible = snapshot === null ? null : libraryEligibleCounts(snapshot);
    const nextEligible = libraryEligibleCounts(result.snapshot);
    const changed = snapshot === null
      || loadedRevision !== result.revision
      || snapshot.source !== result.snapshot.source
      || snapshot.counts.total !== result.snapshot.counts.total
      || snapshot.counts.enabled !== result.snapshot.counts.enabled
      || previousEligible.eligible !== nextEligible.eligible
      || previousEligible.staticEligible !== nextEligible.staticEligible;
    apply(result);
    return { ok: true, changed, revision: result.revision };
  }

  /**
   * 保存一份**完整**覆盖文档(异步;同一实例文件的多个写入者排同一条链)。
   *
   * @param {object} document 完整覆盖文档(revision 由本层覆盖成盘上下一个修订号)
   * @param {{expectedRevision: number}} guard 必须给盘上当前的修订号(没有文件 = 0)
   * @returns {Promise<{ok: boolean, error?: string, detail?: string, written: boolean, loaded: boolean, revision?: number}>}
   */
  function save(document, { expectedRevision } = {}) {
    return enqueueWrite(file, () => saveNow(document, { expectedRevision }));
  }

  async function saveNow(document, { expectedRevision } = {}) {
    const base = ensureDefaults();
    if (!base.ok) return { ...coded(base.error), written: false, loaded: false };
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
      return { ...coded('revision_invalid', 'expectedRevision 必须是非负安全整数'), written: false, loaded: false };
    }
    // **跨进程互斥**:锁覆盖"读盘修订 → 校验 → 原子替换 → 回读确认"整段。
    // 进程内那条链只管本进程,不当跨进程保护用。
    const lock = acquireLock(fsImpl, file);
    if (!lock.ok) return { ...lock, written: false, loaded: false };
    try {
      return await saveLocked(document, expectedRevision);
    } finally {
      // 正常返回、抛错、回读失败 —— 任何路径都要放掉**自己**这把锁。
      releaseLock(fsImpl, lock.lockPath);
    }
  }

  async function saveLocked(document, expectedRevision) {
    const current = readJson(fsImpl, file);
    if (!current.ok) return { ...coded(current.error), written: false, loaded: false };
    const diskRevision = current.exists ? current.value?.revision : 0;
    if (current.exists && (!Number.isSafeInteger(diskRevision) || diskRevision < 1)) {
      // 文件在却读不出合法修订号(含内容为 null)⇒ 基线不可核,拒写;绝不当成修订 0 覆盖。
      return { ...coded('revision_invalid', '盘上覆盖文件的 revision 不可读'), written: false, loaded: false };
    }
    // **旧覆盖必须整份合法才算可覆盖基线**(T06 修复)：修订号看似合法、但其它字段
    // 已损坏的旧文件不是"可以覆盖的旧配置"，而是三态契约里的「文件存在但内容非法」。
    // 替换前完整校验旧文档（含 knownIds 与补丁字段）；不合法就拒写并回固定错误码，
    // 绝不当成合法基线覆盖掉——否则一次普通保存会把坏文件"洗白"成合法覆盖。
    if (current.exists) {
      const oldChecked = validateOverrideDocument(current.value, std, { knownIds: knownDefaultIds() });
      if (!oldChecked.ok) {
        return {
          ...coded(oldChecked.error, '盘上旧覆盖文档非法（修订号可读但整份校验未过），不能作为覆盖基线'),
          written: false, loaded: false,
        };
      }
      // 与 load() 同一口径：合成也要能成功（覆盖补丁字段值/全局唯一性等由合成阶段重校）。
      const oldBuilt = buildEffectiveLibrary({ defaultLibrary: defaults, override: oldChecked.value, std });
      if (!oldBuilt.ok) {
        return {
          ...coded(oldBuilt.error, '盘上旧覆盖文档合成失败（整库重校未过），不能作为覆盖基线'),
          written: false, loaded: false,
        };
      }
    }
    if (diskRevision !== expectedRevision) {
      return { ...coded('stale_revision', `盘上=${diskRevision} 期望=${expectedRevision}`), written: false, loaded: false };
    }
    if (diskRevision >= Number.MAX_SAFE_INTEGER) {
      return { ...coded('revision_overflow', '下一个修订号超出安全整数范围'), written: false, loaded: false };
    }
    const nextRevision = diskRevision + 1;
    const checked = validateOverrideDocument({ ...document, revision: nextRevision }, std, {
      knownIds: knownDefaultIds(),
    });
    if (!checked.ok) return { ...checked, written: false, loaded: false };
    // 先合成一遍:合不出来就不许落盘(整份校验,不是"能写就写")。
    const preview = buildEffectiveLibrary({ defaultLibrary: defaults, override: checked.value, std });
    if (!preview.ok) return { ...preview, written: false, loaded: false };

    const written = {
      schemaVersion: checked.value.schemaVersion,
      revision: nextRevision,
      inheritDefault: checked.value.inheritDefault,
      overrides: Object.fromEntries(checked.value.overrides),
      removed: [...checked.value.removed],
      added: checked.value.added.map((one) => ({
        id: one.id,
        glyph: one.glyph,
        codepoints: one.codepoints,
        name: one.name,
        aliases: [...one.aliases],
        rank: one.rank,
        enabled: one.enabled,
        review: one.review,
        reason: one.reason,
        // `affect` 必须跟着写回去 —— 漏掉它等于把运营新增条目的语气悄悄清成 null。
        affect: one.affect ?? null,
        usages: one.usages.map((usage) => ({
          purpose: usage.purpose,
          label: usage.label,
          requiresTopic: usage.requiresTopic,
          topicHint: usage.topicHint,
          forbidden: [...usage.forbidden],
        })),
      })),
      order: [...checked.value.order],
    };
    try {
      await atomicWriteJson(fsImpl, fspImpl, file, written);
    } catch {
      return { ...coded('write_failed'), written: false, loaded: false };
    }
    // 落盘后**从盘上重新读一遍**才更新内存快照 —— 证明写出去的那份真的能被加载入口吃下。
    const reloaded = reload();
    if (!reloaded.ok) {
      // 盘上已经是新内容:必须说"已写入、未加载",绝不能说成"盘上没改"。
      return {
        ...coded('write_readback_failed', `写盘成功但重新加载失败（${reloaded.error}）`),
        written: true,
        loaded: false,
        revision: nextRevision,
      };
    }
    return { ok: true, revision: nextRevision, saved: true, written: true, loaded: true };
  }

  function effective() {
    return snapshot;
  }

  function defaultLibrary() {
    return defaults;
  }

  function info() {
    const eligible = libraryEligibleCounts(snapshot);
    return Object.freeze({
      file,
      defaultLibraryFile,
      emojiTestFile,
      unicodeVersion: std?.unicodeVersion ?? null,
      source: snapshot?.source ?? 'none',
      loadedRevision,
      counts: snapshot?.counts ?? null,
      // 可自动候选数（静态口径；不是 sendable=477、也不是 enabled=78）：
      // eligible = 普通轮（两项严肃 clear、其余 unknown）；staticEligible = 五场景全 clear。
      eligible: eligible.eligible,
      staticEligible: eligible.staticEligible,
      problem: problemCode,
      // 由**构造方显式声明**这份 store 是不是运行中 bot 的那一份(离线入口默认 false)。
      // 它**不是**热加载开关:运行中的 bot 只在启动时 `load()` 一次,改库后需重启才生效。
      runtimeWired,
    });
  }

  return { load, reload, save, effective, defaultLibrary, info };
}
