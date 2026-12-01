/**
 * 「搜本/下本」的**服务层**（2026-11-12；1.210.3 加编号精确解析与单元本清单）。
 *
 * 形态（主人 2026-11-12 拍板 + 当晚现场修正）：
 *
 *   · 搜本 <关键词>  → 边车搜索：
 *       - 恰好 1 本（站点 total=1、没显式写数量、且这本只有 1 个单元）→ 下载 + 整本 PDF 发群；
 *       - 多本 → 回**文字清单**（序号 + JM 编号 + 作品标题）；
 *       - 0 本 → 固定话术。
 *   · 搜本 <纯数字编号> → **不走站内关键词搜索**，先按编号精确解析（`/resolve`）：
 *       - 解析成作品、只有 1 个单元 → 下载发 PDF；
 *       - 解析成作品、有多个单元本 → 回**单元清单**问下载哪一条（不整本下载）；
 *       - 解析成单元（章节）→ 回所属作品的单元清单，并标出「你要的是第 N 个」；
 *       - 查不到 → 固定话术（不拿搜索兜底）。
 *   · 搜本 作者:/原作:/IP:/角色:/标签:/标题: → **结构化在线检索**：选一个上游模式取
 *     一页候选，再取文字详情（`details=1`，不取封面/拼图）复核其余条件（AND）；只回
 *     “本次检查范围内”的文字清单，**不自动下载**。原作/角色目前只能作为主要条件信任上游。
 *   · 下本 <编号> → 同上精确解析；解析成单元就直接只下该单元；解析成多单元作品就先列清单。
 *   · 下本 <序号> → 取本群**最近一次清单**：有单元清单先按单元清单，否则按上次搜索结果。
 *   · 下本 <编号 编号> / <序号 序号> → 逐一处理（最多 5 个）；任一目标要先选单元或失败就当场收口。
 *   · 多单元作品默认**先清单、后下载**，不无提示自动整本。
 *   · 整本打包 / 打包1 3 5 7 → 显式选择本群最近单元清单全部/部分，逐单元下载后只发一个合并 PDF。
 *   · 排序:热门 / 页码:N / 下一页 / 上一页（2026-11-25）→ 排序透传边车 order（旧边车无 sort
 *     能力时明确报旧版）；翻页沿用本群最近搜索快照，序号全局连续，自动下载只在第 1 页。
 *
 * 为什么 1.210.3 要改（2026-11-12 现场）：
 *   1.210.2 把「纯数字」当关键词丢给站内搜索，JM 对某些编号会回一个**无关作品**（搜 1205081
 *   出来 1195659），单命中又直接整本下载 → 39MB 错本、还超过 120s 超时。编号必须走精确解析，
 *   不能拿搜索兜底；一个作品有多个单元本时必须让用户显式选，不能自动整本打包。
 *
 * 分工（与搬图子系统同构）：
 *   · `src\jm-command.js` 纯解析群消息；
 *   · `scripts\jm-fetch-one.mjs` 子进程里调**本机 JM 边车服务**（网络只在它里面发生）；
 *   · **本文件**串起来：群白名单 → 按群串行 → 冷却 → spawn 抓取器 → 上传/发送。
 *
 * 刻意的边界：
 *   ① 默认关闭、群白名单 fail closed（空名单 = 谁都不给，一次都不 spawn）；
 *   ② 冷却只拦搜本、只记成功；下本是用户看完清单后的下一步，不拦；
 *   ③ 失败只从固定句库挑话（含 PDF 没拿到/没发出去）；上传发送失败不假装成功；
 *   ④ 依赖全部可注入（deps），单测用假 runFetch / 假上传，不碰网络、不碰真 QQ、不写真 data/。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
// 通用目录收藏（2026-11-17）：数据层/命令层/服务层全部与 JM 解耦，
// 这里只做"父组件 JM 的子功能"接线：群白名单、按群队列、回复序号继续复用本文件。
import { CatalogStore, normalizeCatalogText } from './catalog-store.js';
import { DEFAULT_CATALOG_LINES, handleCatalogCommand } from './catalog-service.js';
import { createJmCatalogProvider } from './jm-catalog.js';
import { JM_FIELD_LABELS, suggestJmSyntax } from './jm-command.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FETCH_SCRIPT = path.join(ROOT_DIR, 'scripts', 'jm-fetch-one.mjs');

/** 目录库按 (文件, 实例) 缓存句柄；同一进程里多个群共享同一个库（不同实例用 library 行隔离）。 */
const CATALOG_STORES = new Map();

/**
 * 当前实例的库作用域：用 appId 的哈希（不把凭据/完整 appId 写进数据库），
 * 同实例所有获准群共享；换实例 → 另一个 library 行，不会自动串收藏。
 */
function catalogOwnerId(config) {
  const instance = String(config?.qq?.appId ?? 'local');
  return createHash('sha256').update(instance).digest('hex').slice(0, 16);
}

function catalogStoreFor(config, log) {
  const dbPath = String(config?.catalog?.dbPath ?? '').trim();
  if (!dbPath) throw new Error('没有配置 QQBOT_CATALOG_DB（目录收藏库路径）');
  const ownerId = catalogOwnerId(config);
  const key = `${dbPath}\u0000${ownerId}`;
  let store = CATALOG_STORES.get(key);
  if (!store) {
    store = new CatalogStore(dbPath, {
      library: { kind: 'instance', ownerId },
      log,
    });
    CATALOG_STORES.set(key, store);
  }
  return store;
}

/** 一条入站消息的**被动回复上限**（msg_seq 1..5）。与搬图同一口径，见 `src\meitu-service.js`。 */
const PASSIVE_SEQ_MAX = 5;

/** 默认的搜索数量上限与冷却（配置缺省时的兜底；真实值来自 `config.jm`）。 */
const DEFAULT_MAX = 5;
const DEFAULT_COOLDOWN_MS = 30_000;
const DEFAULT_TIMEOUT_MS = 120_000;
/**
 * 单次 HTTP 请求的默认上限（2026-11-20，【暂定】45s）。
 * 旧实现把抓取器里每个请求硬编码成 15s，比边车自己的 JM 超时（默认 30s）还短；
 * 于是"边车慢一点但本来能成"的搜索一律被 Node 侧先判成 timeout。现在可由
 * `QQBOT_JM_REQUEST_TIMEOUT_MS` 配置，并经 `--request-timeout` 传给抓取器。
 */
const DEFAULT_REQUEST_TIMEOUT_MS = 45_000;
/** 搜索超过这么久还没回来就先回一句"在搜了"（【暂定】6s；Nielsen 10s 反馈线之内）。 */
const JM_WORKING_ACK_MS = 6_000;

/**
 * 默认排序（2026-11-25 主人拍板【暂定】：默认热门）。
 * 显式「排序:最新」仍可换回最新；QQ 指令热更改默认排序以后再做（主人明确说麻烦、先不做）。
 * 只在这里改默认值；调用方缺省一律走它，别在别处另写一份。
 */
const DEFAULT_SEARCH_SORT = 'mv';

/** 请求排序归一：显式 最新/热门 优先，缺省按当前默认（热门）。 */
function resolveSearchSort(parsedSearch) {
  if (parsedSearch?.sort === 'mv') return 'mv';
  if (parsedSearch?.sort === 'mr') return 'mr';
  return DEFAULT_SEARCH_SORT;
}

/** QQ 群文件（file_type=4）硬限 200MB；边车自己的 PDF 目标体积更小，这里只做最后一道闸。 */
const JM_PDF_HARD_MAX = 200 * 1024 * 1024;

/** 多本清单里标题最多保留多少字（再长会撑爆消息，也不方便看）。 */
const SEARCH_LIST_TITLE_CHARS = 60;

/** 单元清单一次最多列多少条；旧下本序号只到 9，打包序号不受此限制。 */
const UNIT_LIST_LIMIT = 15;
const UNIT_LIST_TITLE_CHARS = 20;

/** 纯数字关键词 = 编号（作品 id 或单元 id），走精确解析而不是站内搜索。 */
const NUMERIC_ID_RE = /^\d{1,12}$/u;

const QQ_LIST_MODERATION_CODE = 40034006;
// 两级清单（完整 + 编号）都被平台拦下时才发这一句；绝不重发被拒原文。
// 1.214.2：措辞更新为「编号也没发出去」，并引导直接用编号下本或稍后重搜。
export const LIST_BLOCKED_NOTICE = '清单和编号都没发出去。可以直接发「下本 <编号>」，或稍后再搜一次。';

/** L2 唯一结果直下的安全回执：只带编号，绝不带标题（标题正是被拦的内容）。 */
export function buildBlockedDirectAck(id) {
  return `清单被拦，直接下这本：JM${String(id ?? '').trim()}`;
}

/**
 * 固定回话的默认句库。**失败路径只从这里挑句子**（不调模型、不临时编）：
 * 句子里不提内部路径/API，只说用户能采取的动作。
 */
export const DEFAULT_JM_LINES = Object.freeze({
  /** 群不在白名单（含空名单）。 */
  groupDisabled: ['这个群没开 JM 搜本。'],
  /** 格式提示：解析失败但确实像在写这条指令。 */
  format: ['格式：搜本 <关键词/编号>；搜本 作者:xxx / 原作:xxx / 角色:xxx / 标签:xxx / 标题:xxx [页码:2]；也可以「搜原神的本子」「来个莉音的本」；下本 <编号或序号>（可一次多个，空格/逗号隔开，最多 5 个）；整本打包；打包1 3 5 7。'],
  /** 2026-11-20：近失提示的短句（不再甩一整面格式墙；给一个能照抄的例子）。 */
  formatShort: ['格式没对上。直接照抄：搜本 关键词；搜本 标签:齁；搜 X 的本子；下本 <编号>。'],
  /** 同群前一条还在处理，本条在排队（2026-11-20：不再无声排队）。 */
  queued: ['前面还有一单在处理，这条在排队了，稍等…'],
  /** 搜索超过几秒还没回来（2026-11-20：先给个响应，别让人以为死了）。 */
  working: ['在搜了，稍等…'],
  /** 一次选太多：明确说上限，不静默截断。 */
  tooMany: ['一次最多下 5 本：用空格或逗号隔开，分批发也行。'],
  /** 明确不支持的条件（例如 年份:2024），不要只说“格式不对”。 */
  unsupportedCondition: ['这个条件不支持。'],
  /** 搜本后是一组编号，不代用户下载。 */
  useDownload: ['要下多个编号，请用「下本 <编号1> <编号2>」，每次最多 5 个。'],
  /** 页码写错。 */
  pageFormat: ['页码要是 1..9999 的整数。'],
  /** 排序写错（2026-11-25：只收 最新/热门；默认热门）。 */
  sortFormat: ['排序只支持 最新/热门（默认热门），写法：搜本 关键词 排序:最新。'],
  /** 边车未声明 sort 能力：旧边车会忽略 order 静默按最新回，不能冒充排序成功。 */
  sortUnsupported: ['JM 边车还是旧版，暂时不能按热门排序；先让管理员升级边车。'],
  /** 边车未声明 paging 能力（契约 v5 window）：旧边车把逻辑页当上游页，第 2 页会跳到
   *  第 81 条起；不能静默翻错页，必须明确报旧版。 */
  pagingUnsupported: ['JM 边车还是旧版，暂时不能翻页；先让管理员升级边车。'],
  /** 翻页但没有可翻的清单。 */
  noSearchPage: ['先搜本，再用「下一页/上一页」翻页。'],
  /** 已经在第一页还发上一页。 */
  firstPage: ['已经是第一页了。'],
  /** 已经在最后一页还发下一页。 */
  lastPage: ['已经是最后一页了。'],
  /** 打包只能针对本群最近展示的单元清单，不能借用别群或搜索结果。 */
  noUnits: ['先搜本或下本查看单元清单，再发「整本打包」或「打包1 3 5 7」。'],
  packInvalid: ['打包序号不对：请只填当前单元清单内的正整数序号，用空格分隔。'],
  /** 边车未声明 units 能力：旧边车会把 ?units= 静默当整本，不能冒险下载。 */
  packUnsupported: ['JM 边车还是旧版，暂时不能合并打包；先让管理员升级边车。'],
  /** 边车未声明 details 能力：旧边车 images=0 会把作者/标签置空，不能假装筛选成功。 */
  detailsUnsupported: ['JM 边车还是旧版，暂时不能按作者/原作/角色/标签/标题检索；先让管理员升级边车。'],
  /** 搜本冷却中（只拦搜本；下本不吃冷却）。 */
  cooldown: ['刚搜过，等一会再搜。'],
  /** 边车连不上 / 回 4xx/5xx。 */
  serviceDown: ['JM 服务没启动，先启动 JM 边车服务。'],
  /** 整体超时。 */
  timeout: ['JM 服务响应太慢，稍后再试。'],
  /** 搜到 0 本。 */
  noResult: ['没搜到符合条件的本子。'],
  /** 搜索失败（坏 JSON / 边车报错 / 下载失败）。 */
  searchFailed: ['搜本没成功，稍后再试。'],
  /** 下载任务失败。 */
  downloadFailed: ['下载没完成，稍后再试或换一本。'],
  /** 序号之前没有可用的搜索结果。 */
  noSearch: ['先搜本，再用「下本 序号」；也可以直接发「下本 <编号>」。'],
  /** 序号越界。 */
  ordinalMissing: ['这个序号不对：先看清单，或直接发「下本 <编号>」。'],
  /** 编号在 JM 里解析不出来（不存在/不是作品或单元编号）。 */
  noSuchId: ['没有这个编号：JM 里找不到这本。'],
  /** PDF 没拿到 / 上传或发送失败（含平台内容审核拦下）。 */
  pdfFailed: ['文件没发出去，稍后再试。'],
  /** PDF 超过平台上限。 */
  pdfTooLarge: ['整本文件太大，发不了。'],
  /** 兜底异常。 */
  internal: ['JM 处理出错了，稍后再试。'],
});

/** 没注入 log 时的静默实现（单测可以完全不传）。 */
const SILENT_LOG = { info() {}, warn() {}, debug() {}, error() {} };

/**
 * 像指令但解析失败时的**短提示**（2026-11-20）。
 *
 * 旧实现无论写成什么样都回同一面一百多字的格式墙；现在先看是不是"只差一个字段键"
 * （`作都:甲`、`tga:齁`），能给出能照抄的一句就只回那一句，否则回短格式提示。
 *
 * @param {string} text 消息正文
 * @returns {string}
 */
export function buildJmFormatHint(text) {
  return buildJmNearMissHint(text) ?? DEFAULT_JM_LINES.formatShort[0];
}

function buildJmNearMissHint(text) {
  const suggestion = suggestJmSyntax(text);
  if (suggestion?.kind !== 'field' || !suggestion.alias) return null;
  const label = JM_FIELD_LABELS[suggestion.field] ?? '这个条件';
  const value = suggestion.value || '关键词';
  if (suggestion.field === 'page') return `页码写成「页码:${/^\d+$/u.test(value) ? value : '2'}」就行（1..9999）。`;
  if (suggestion.field === 'sort') return '排序写成「排序:热门」就行（最新/热门）。';
  return `想按${label}搜？发「搜本 ${suggestion.alias}:${value}」。只写「搜本 ${value}」是按关键词搜。`;
}

/** 指令解析失败的回话；近失只给写法提示，不自动执行。 */
export function buildJmParseFailureReply(text, reason) {
  if (reason === 'unsupported') return buildJmNearMissHint(text) ?? DEFAULT_JM_LINES.unsupportedCondition[0];
  if (reason === 'page') return DEFAULT_JM_LINES.pageFormat[0];
  if (reason === 'sort') return DEFAULT_JM_LINES.sortFormat[0];
  if (reason === 'tooMany') return DEFAULT_JM_LINES.tooMany[0];
  if (reason === 'useDownload') return DEFAULT_JM_LINES.useDownload[0];
  return buildJmFormatHint(text);
}

/** 每个群一条串行队列（同一个人连发两条时，后一条等前一条结束）+ 最近一次清单/搜索结果。 */
const GROUP_QUEUES = new Map();

function queueStateFor(groupId) {
  let state = GROUP_QUEUES.get(groupId);
  if (!state) {
    state = {
      tail: Promise.resolve(),
      /** 已入队但还没跑完的条数（2026-11-20：>0 时后一条先回"排队中"）。 */
      pending: 0,
      /** 上次**成功搜本**的时间（冷却口径；null = 还没成功过）。 */
      lastSearchAt: null,
      /** 最近一次成功的**多本搜索结果**（rank 顺序）：`[{rank, id, title}]`。 */
      lastResults: [],
      /** 最近一次展示给用户的**单元清单**：`{kind:'units', albumId, albumTitle, units:[{index, unitId, title}]}`。 */
      lastChoices: null,
      /**
       * 最近一次可翻页的搜索快照（2026-11-25）：
       * `{kind:'keyword'|'structured', parsed, page, total, pageSize}`。
       * 「下一页/上一页」只认本群这份快照；单元清单/收藏清单不可翻页（置 null）。
       */
      lastSearch: null,
    };
    GROUP_QUEUES.set(groupId, state);
  }
  return state;
}

/**
 * 群白名单判定。**空名单 = 谁都不给（fail closed）**，这是默认且不变的口径。
 *
 * 显式「全部群」只有一种写法：名单里含 `*`。
 *
 * ⚠️ 2026-11-24 导出：装配层给模型发工具前要先判"这个群开没开搜本"，判定必须
 * 与命令入口共用这一份（不许在 index.js 再抄一张名单语义）。
 */
export function allowGroup(groups, groupId) {
  if (groups instanceof Set) return groups.has('*') || groups.has(groupId);
  if (Array.isArray(groups)) return groups.includes('*') || groups.includes(groupId);
  return false;
}

/** 从子进程 stdout 里取**最后一条能解析的** JSON（日志在 stderr，理论上只有一条）。 */
function lastJsonLine(stdout) {
  const lines = String(stdout ?? '').split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      const parsed = JSON.parse(lines[i]);
      if (parsed && typeof parsed === 'object') return parsed;
    } catch {
      // 不是 JSON 就继续往前找。
    }
  }
  return null;
}

/**
 * 默认 `runFetch`：spawn `scripts\jm-fetch-one.mjs`，收 stdout/stderr，硬超时。
 * 形状与 `src\meitu-service.js` 的 `spawnMeituFetch` 保持一致（父进程只认 stdout 最后一行 JSON）。
 */
export function spawnJmFetch({ args, env, timeoutMs = DEFAULT_TIMEOUT_MS, cwd = ROOT_DIR }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(process.execPath, args, {
        cwd,
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      resolve({ code: -1, stdout: '', stderr: `spawn 失败:${err?.message ?? err}`, timedOut: false });
      return;
    }

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let timer = null;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    };
    timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch { /* 已经退出 */ }
    }, timeoutMs);

    child.stdout?.on('data', (chunk) => {
      stdout += chunk;
      // 抓取器只输出一行 JSON；真出意外时别把内存吃光。
      if (stdout.length > 2_000_000) stdout = stdout.slice(-1_000_000);
    });
    child.stderr?.on('data', (chunk) => {
      stderr = `${stderr}${chunk}`.slice(-8000);
    });
    child.on('error', (err) => {
      stderr = `${stderr}\n${err?.message ?? err}`;
      finish(-1);
    });
    child.on('close', (code) => finish(code));
  });
}

/** 截断动态标题（QQ 文本要短；标题本身可能很长）。 */
function shortTitle(title, max = 20) {
  const text = String(title ?? '').replace(/\s+/gu, ' ').trim();
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : text;
}

/**
 * 多本搜索结果 → 群里的文字清单：序号 + JM 编号 + 作品标题。
 *
 * 2026-11-25：序号**全局连续**（第 2 页从 6 开始，pageSize=5 时）；page>1 时头部标页码；
 * 还有更多页时尾部给翻页提示。序号超过 9 用「下本 序号N」或编号选（裸两位数字仍是编号）。
 *
 * @param {Array<{id:string|number, title?:string}>} results
 * @param {{total?: number, page?: number, pageSize?: number}} [extra]
 *   total = 站点总命中数；page/pageSize 用于全局序号与页码标注（缺省 = 第 1 页、无翻页）。
 * @returns {string}
 */
export function buildSearchListText(results, { total = 0, page = 1, pageSize = 0 } = {}) {
  const list = Array.isArray(results) ? results : [];
  const size = Number.isSafeInteger(pageSize) && pageSize > 0 ? pageSize : list.length;
  const startRank = (Math.max(1, page) - 1) * size + 1;
  const lines = buildSearchListRows(list, startRank);
  const siteTotal = Number(total);
  const hasTotal = Number.isFinite(siteTotal) && siteTotal > list.length;
  // 清单头写明可以一次多个（2026-11-17 现场：用户自然就会回「下本1 2」，提示要跟上）。
  const pageNote = page > 1 ? `，第${page}页` : '';
  const head = hasTotal
    ? `搜到${list.length}本（共${siteTotal}本${pageNote}），回复 下本 <编号或序号> 打包整本 PDF（可一次多个，空格隔开）：`
    : `搜到${list.length}本${page > 1 ? `（第${page}页）` : ''}，回复 下本 <编号或序号> 打包整本 PDF（可一次多个，空格隔开）：`;
  // 尾部提示按「当前页之后还有没有」判，不在末页继续提示下一页（审查 P2 修）。
  const tail = [];
  if (Number.isFinite(siteTotal) && siteTotal > page * size) tail.push('回复 下一页 翻页。');
  if (page > 1) tail.push('回复 上一页 返回上一页。');
  if (Number.isFinite(siteTotal) && siteTotal > 9) tail.push('序号超过 9 用 下本 序号N 或 下本 <编号>。');
  return [head, ...lines, ...tail].join('\n');
}

/**
 * 编号清单（L1 降级，1.214.2）：完整清单被平台内容审核（40034006）拦下时改发这份。
 * **只有序号 + JM 编号**，绝不带标题/作者/标签/搜索关键词；表头说明「标题被平台拦」。
 * 序号与翻页提示和完整清单同口径（全局连续、末页不提示下一页），送达后照样能按序号下本/翻页。
 */
export function buildSearchListNumbersText(results, { total = 0, page = 1, pageSize = 0 } = {}) {
  const list = Array.isArray(results) ? results : [];
  const size = Number.isSafeInteger(pageSize) && pageSize > 0 ? pageSize : list.length;
  const startRank = (Math.max(1, page) - 1) * size + 1;
  const lines = list.map((item, index) => `${startRank + index}. JM${String(item?.id ?? '').trim()}`);
  const siteTotal = Number(total);
  const hasTotal = Number.isFinite(siteTotal) && siteTotal > list.length;
  const pageNote = page > 1 ? `，第${page}页` : '';
  const count = hasTotal ? siteTotal : list.length;
  const head = `共${count}本${pageNote}，标题被平台拦、先只发编号，回复 下本 <编号或序号>（可一次多个，空格隔开）：`;
  const tail = [];
  if (Number.isFinite(siteTotal) && siteTotal > page * size) tail.push('回复 下一页 翻页。');
  if (page > 1) tail.push('回复 上一页 返回上一页。');
  if (Number.isFinite(siteTotal) && siteTotal > 9) tail.push('序号超过 9 用 下本 序号N 或 下本 <编号>。');
  return [head, ...lines, ...tail].join('\n');
}

/** 结构化检索条件的中文摘要（只用于回执，不参与匹配）。 */
export function buildStructuredConditionText(conditions = {}) {
  const labels = { creator: '作者', original: '原作/IP', character: '角色', tag: '标签', title: '标题' };
  const parts = [];
  for (const [field, values] of Object.entries(conditions)) {
    for (const value of Array.isArray(values) ? values : []) {
      parts.push(`${labels[field] ?? field}:${value}`);
    }
  }
  return parts.join('、');
}

/**
 * 结构化检索清单：只给文字清单，**绝不自动下载**。
 * 明确写“本次检查范围内”，不把一页候选的过滤结果冒充全站总数。
 */
export function buildStructuredSearchListText({
  results = [], page = 1, scanned = 0, matched = 0, conditions = {}, unknownDetails = 0, sort = null,
} = {}) {
  const list = Array.isArray(results) ? results : [];
  const conditionText = buildStructuredConditionText(conditions);
  const sortNote = sort === 'mr' ? '，按最新排序' : sort === 'mv' ? '，按热门排序' : '';
  const scope = `扫描 ${scanned} 本、第 ${page} 页${sortNote}${unknownDetails > 0 ? `，其中 ${unknownDetails} 本缺文字详情` : ''}`;
  const head = conditionText
    ? `本次检查范围内找到 ${matched} 本（条件：${conditionText}；${scope}）。回复 下本 <编号或序号> 或 收藏 <编号>：`
    : `本次检查范围内找到 ${matched} 本（${scope}）。回复 下本 <编号或序号> 或 收藏 <编号>：`;
  const tail = matched > list.length
    ? [`本次只列前 ${list.length} 本；可加 页码:${page + 1} 继续。`]
    : [];
  return [head, ...buildSearchListRows(list), ...tail].join('\n');
}

/**
 * 结构化检索的编号清单（L1 降级，1.214.2）：不含条件值/作者/标签/标题，
 * 只保留「本次检查范围内」的口径、序号 + JM 编号与可执行提示。
 */
export function buildStructuredSearchNumbersText({ results = [], page = 1, matched = 0 } = {}) {
  const list = Array.isArray(results) ? results : [];
  const head = `本次检查范围内找到 ${matched} 本（第 ${page} 页），标题被平台拦、先只发编号。回复 下本 <编号或序号> 或 收藏 <编号>：`;
  const lines = list.map((item, index) => `${index + 1}. JM${String(item?.id ?? '').trim()}`);
  const tail = matched > list.length
    ? [`本次只列前 ${list.length} 本；可加 页码:${page + 1} 继续。`]
    : [];
  return [head, ...lines, ...tail].join('\n');
}

/** 作者与标签只用于复核，不拼进清单行。startRank 起算全局序号（缺省从 1 起）。 */
function buildSearchListRows(list, startRank = 1) {
  return list.map((item, index) => {
    const id = String(item?.id ?? '').trim();
    const title = shortTitle(item?.title, SEARCH_LIST_TITLE_CHARS);
    return `${startRank + index}. JM${id}${title ? ` ${title}` : ''}`;
  });
}

/** 结构化检索 0 命中：本次检查范围结论，不说“全站没有”。 */
export function buildStructuredSearchEmptyText({ scanned = 0, conditions = {}, unknownDetails = 0 } = {}) {
  const conditionText = buildStructuredConditionText(conditions);
  const scope = `扫描 ${scanned} 本${unknownDetails > 0 ? `，其中 ${unknownDetails} 本缺文字详情` : ''}`;
  return `本次检查范围内没找到符合条件的作品（${conditionText ? `条件：${conditionText}；` : ''}${scope}）。`;
}

/**
 * 多单元本清单：序号 + 单元编号(JM<unit_id>) + 单元标题；标明「你要的是第几个」。
 *
 * @param {{albumId:string, albumTitle?:string, units:Array<{index:number,unitId:string,title:string}>,
 *          matchedUnitId?:string|null}} input
 * @returns {string}
 */
export function buildUnitListText({ albumId, albumTitle = '', units, matchedUnitId = null }) {
  const list = Array.isArray(units) ? units : [];
  const shown = list.slice(0, UNIT_LIST_LIMIT);
  const albumName = shortTitle(albumTitle, 30);
  const head = `JM${albumId}${albumName ? `《${albumName}》` : ''}有 ${list.length} 个单元本：`;
  const lines = shown.map((unit, index) => {
    const id = String(unit?.unitId ?? '').trim();
    const title = shortTitle(unit?.title, UNIT_LIST_TITLE_CHARS);
    return `${index + 1}. JM${id}${title ? ` ${title}` : ''}`;
  });
  const matchedIndex = matchedUnitId
    ? list.findIndex((unit) => String(unit?.unitId ?? '') === String(matchedUnitId))
    : -1;
  const matched = matchedIndex >= 0 ? [`你要的是第 ${matchedIndex + 1} 个单元。`] : [];
  const more = list.length > shown.length
    ? [`…还有 ${list.length - shown.length} 个，发单元编号选择`]
    : [];
  const ordinalMax = Math.min(9, list.length);
  const tail = `回复 下本 <序号1-${ordinalMax}> 或 下本 <单元编号>`;
  return [head, ...matched, ...lines, ...more, tail,
    '整本打包（#全部单元）',
    '打包1 3 5 7（#选择单元打包）',
  ].join('\n');
}

/**
 * 单元清单的编号清单（L1 降级，1.214.2）：不含作品名/单元标题，只留 JM 编号与序号。
 * 「你要的是第 N 个」只带序号数字，可保留；打包/下本提示与完整清单同口径。
 */
export function buildUnitListNumbersText({ albumId, units, matchedUnitId = null }) {
  const list = Array.isArray(units) ? units : [];
  const shown = list.slice(0, UNIT_LIST_LIMIT);
  const head = `JM${String(albumId ?? '').trim()}有 ${list.length} 个单元本，标题被平台拦、先只发编号：`;
  const lines = shown.map((unit, index) => `${index + 1}. JM${String(unit?.unitId ?? '').trim()}`);
  const matchedIndex = matchedUnitId
    ? list.findIndex((unit) => String(unit?.unitId ?? '') === String(matchedUnitId))
    : -1;
  const matched = matchedIndex >= 0 ? [`你要的是第 ${matchedIndex + 1} 个单元。`] : [];
  const more = list.length > shown.length
    ? [`…还有 ${list.length - shown.length} 个，发单元编号选择`]
    : [];
  const ordinalMax = Math.min(9, list.length);
  const tail = `回复 下本 <序号1-${ordinalMax}> 或 下本 <单元编号>`;
  return [head, ...matched, ...lines, ...more, tail,
    '整本打包（#全部单元）',
    '打包1 3 5 7（#选择单元打包）',
  ].join('\n');
}

/** 下载前的进度回执（带标题与编号；让「编号解析到别的作品」在下载前就暴露）。 */
export function buildDownloadAck(title, id) {
  const name = shortTitle(title, 20);
  const tag = id ? `（JM${id}）` : '';
  return name ? `《${name}》${tag}正在下载打包…` : `${tag || 'JM'}正在下载打包…`;
}

/**
 * 处理一条「搜本/下本」。**不抛**：任何意外都以固定回话收场并记日志。
 *
 * deps 可覆盖：
 *   config / log / runFetch / uploadFile / sendMedia / now / rng / lines
 *   （`reply(text, {startSeq, active, onPassiveSent})` 发送文本；`sendChunked` 逐个报告成功的
 *    被动 msg_seq，返回 `{sent}`；旧注入也可返回已发条数，发送失败须抛出原 QQ 错误。）
 *
 * @param {{message: object, parsed: object, deps?: object}} input
 * @returns {Promise<{ok: boolean, reason?: string, sent?: number, action?: string}>}
 */
export async function handleJmCommand({ message, parsed, deps = {} }) {
  const config = deps.config ?? {};
  const log = deps.log ?? SILENT_LOG;
  const jm = config.jm ?? {};
  const lines = { ...DEFAULT_JM_LINES, ...(deps.lines && typeof deps.lines === 'object' ? deps.lines : {}) };
  const now = typeof deps.now === 'function' ? deps.now : Date.now;
  const rng = typeof deps.rng === 'function' ? deps.rng : Math.random;
  /** 从句库挑一句（同 key 的变体随机；单测断言"回话 ∈ 该 key 的成员"）。 */
  const pickLine = (key) => {
    const variants = Array.isArray(lines[key]) && lines[key].length > 0 ? lines[key] : DEFAULT_JM_LINES[key];
    return variants[Math.min(variants.length - 1, Math.floor(rng() * variants.length))];
  };

  const rawReply = typeof deps.reply === 'function'
    ? deps.reply
    : async () => { log.warn('JM：没有注入 reply，回话未发出'); };
  /** 被动槽位记账：文本/文件回话接着彼此的 msg_seq 往下数（与搬图同一口径）。 */
  const passiveId = message?.messageId ?? null;
  let seq = 0;
  // 回执、结果、兜底都走同一条发送链，读取/更新 seq 不会并发。
  let replyChain = Promise.resolve();
  const enqueueReply = (send) => {
    replyChain = replyChain.then(send);
    return replyChain;
  };
  const sendReply = async (text) => {
    const startSeq = seq;
    const active = passiveId !== null && startSeq >= PASSIVE_SEQ_MAX;
    const onPassiveSent = (msgSeq) => {
      if (!active && passiveId !== null && Number.isSafeInteger(msgSeq) && msgSeq <= PASSIVE_SEQ_MAX) {
        seq = Math.max(seq, msgSeq);
      }
    };
    try {
      // sendChunked 按成功分片回调；即使后续分片抛错，也保留已用掉的槽位。
      // 既有注入也可用纯数字代表已用槽位，不要求逐片回调。
      const result = await rawReply(text, { startSeq, active, onPassiveSent });
      const sent = typeof result === 'number' ? result : result?.sent;
      if (!Number.isSafeInteger(sent) || sent <= 0) {
        log.error('JM：回话未确认送达');
        return { ok: false };
      }
      if (typeof result === 'number' && seq === startSeq) {
        onPassiveSent(Math.min(PASSIVE_SEQ_MAX, startSeq + sent));
      }
      return { ok: true };
    } catch (err) {
      const code = err?.code;
      const moderationRejected = code === QQ_LIST_MODERATION_CODE || code === String(QQ_LIST_MODERATION_CODE);
      // 不记录正文或可能回显正文的错误详情。
      const safeCode = typeof code === 'number' || (typeof code === 'string' && /^\d{1,10}$/u.test(code));
      log.error(`JM：回话没发出去${safeCode ? `（code=${code}）` : ''}`);
      return { ok: false, moderationRejected };
    }
  };
  const reply = (text) => enqueueReply(() => sendReply(text));
  /**
   * 清单发送阶梯（1.214.2）：完整清单 →（仅遇 40034006）编号清单，只重试一次。
   * 返回 'full'（完整送达）/ 'numbers'（编号送达）/ 'blocked'（两级都被审核拦）/
   * 'failed'（非审核类发送失败，保持现状不兜底）。固定话术与直下由 showList/调用点接。
   * 日志只记条数与阶段，绝不写标题/关键词/条件值。
   */
  const replyList = (text, numbersText = null, numbersCount = 0) => enqueueReply(async () => {
    const result = await sendReply(text);
    if (result.ok) return 'full';
    if (!result.moderationRejected) return 'failed';
    if (!numbersText) return 'blocked';
    log.info(`JM：清单被拦→改发编号(${numbersCount}条)`);
    const numbers = await sendReply(numbersText);
    if (numbers.ok) return 'numbers';
    if (numbers.moderationRejected) {
      log.info('JM：编号清单也被拦');
      return 'blocked';
    }
    return 'failed';
  });

  const uploadFile = typeof deps.uploadFile === 'function' ? deps.uploadFile : null;
  const sendMedia = typeof deps.sendMedia === 'function' ? deps.sendMedia : null;
  const runFetch = typeof deps.runFetch === 'function' ? deps.runFetch : spawnJmFetch;

  if (!message || message.scene !== 'group') {
    log.warn('JM：不是群消息，忽略');
    return { ok: false, reason: 'not_group' };
  }
  const groupId = String(message.targetId ?? '');
  if (!groupId) {
    log.warn('JM：群消息没有 targetId，忽略');
    return { ok: false, reason: 'no_target' };
  }

  // ① 群白名单（fail closed：空名单 / 不在名单 → 都不发，且**一次都不 spawn**）。
  if (!allowGroup(jm.groups, groupId)) {
    log.warn(`JM：群 ${groupId.slice(0, 8)}… 没开这个指令（QQBOT_JM_GROUPS）`);
    await reply(pickLine('groupDisabled'));
    return { ok: false, reason: 'group_disabled' };
  }

  if (!parsed?.ok) {
    log.warn('JM：服务层收到没解析成功的命令（不应发生）');
    return { ok: false, reason: 'parse' };
  }

  const apiBase = String(jm.api ?? '').trim().replace(/\/+$/u, '') || 'http://127.0.0.1:8790';
  const timeoutMs = Number.isFinite(Number(jm.timeoutMs)) && Number(jm.timeoutMs) > 0
    ? Number(jm.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const maxCount = Number.isFinite(Number(jm.max)) && Number(jm.max) > 0
    ? Math.floor(Number(jm.max)) : DEFAULT_MAX;

  const state = queueStateFor(groupId);
  const requestTimeoutMs = Number.isFinite(Number(jm.requestTimeoutMs)) && Number(jm.requestTimeoutMs) > 0
    ? Math.floor(Number(jm.requestTimeoutMs)) : DEFAULT_REQUEST_TIMEOUT_MS;
  const workingAckMs = Number.isFinite(Number(deps.workingAckMs)) && Number(deps.workingAckMs) >= 0
    ? Math.floor(Number(deps.workingAckMs)) : JM_WORKING_ACK_MS;

  /**
   * spawn 一次抓取器并解析最后一行 JSON。
   * `slowAck: true` 时，超过 `workingAckMs` 还没回来就先回一句"在搜了"（只给搜索用；
   * 下载本来就会先发下载回执，不需要再加一条）。回话走上面那条串行链，不会抢 msg_seq。
   */
  const callFetch = async (args, { slowAck = false } = {}) => {
    let ackTimer = null;
    let inFlight = true;
    if (slowAck) {
      ackTimer = setTimeout(() => {
        ackTimer = null;
        if (inFlight) void reply(pickLine('working'));
      }, workingAckMs);
      ackTimer.unref?.();
    }
    try {
      const env = { ...process.env };
      const fetched = await runFetch({
        // 2026-11-20：每个请求的上限跟 `QQBOT_JM_REQUEST_TIMEOUT_MS` 走（旧实现硬编码 15s，
        // 边车自己的 JM 超时默认 30s，Node 会先把本来能成的搜索判成 timeout）。
        args: [FETCH_SCRIPT, ...args, '--request-timeout', String(requestTimeoutMs)],
        env,
        // 子进程硬超时比 CLI 自己的预算多给 15s：让 CLI 有机会把超时写成 JSON 再退出。
        timeoutMs: timeoutMs + 15_000,
        cwd: ROOT_DIR,
      });
      if (fetched?.timedOut) log.warn('JM：抓取器超时被杀');
      if (fetched?.stderr) {
        const tail = String(fetched.stderr).trim().split(/\r?\n/u).slice(-3).join(' / ');
        if (tail) log.debug(`JM抓取日志：${tail}`);
      }
      return { fetched, payload: lastJsonLine(fetched?.stdout) };
    } finally {
      inFlight = false;
      if (ackTimer) {
        clearTimeout(ackTimer);
        ackTimer = null;
      }
    }
  };

  // 2026-11-20：同群还有一单没跑完 → 先回一句"排队中"（旧实现让后一条无声等着，
  // 用户看到的就是"发了指令没反应"）。排队提示也走串行回话链，不会抢 msg_seq。
  if (state.pending > 0) await reply(pickLine('queued'));
  state.pending += 1;

  const job = state.tail.then(async () => {
    const jobStartedAt = Number(now());
    // 目录收藏是 JM 搬本的子功能（2026-11-17）：走同一道群白名单与按群队列，
    // 但**不建临时目录、不下载、不读文件**；收藏/取消收藏只碰独立收藏库。
    if (parsed.action === 'favorite' || parsed.action === 'unfavorite' || parsed.action === 'list') {
      try {
        const provided = deps.catalog && typeof deps.catalog === 'object' ? deps.catalog : null;
        const store = provided?.store ?? deps.catalogStore ?? catalogStoreFor(config, log);
        const provider = provided?.provider ?? createJmCatalogProvider({
          resolve: async (id) => {
            const { payload } = await callFetch([
              '--op', 'resolve',
              '--id', String(id),
              '--api', apiBase,
              '--timeout', String(timeoutMs),
            ]);
            return payload;
          },
          search: async ({ text, pageSize: wanted }) => {
            const { payload } = await callFetch([
              '--op', 'search',
              '--q', String(text ?? ''),
              '--limit', String(Math.max(1, Math.min(5, Number(wanted) || 5))),
              '--api', apiBase,
              '--images', '0',
              '--timeout', String(timeoutMs),
            ]);
            return payload;
          },
          log,
          now,
        });
        return await handleCatalogCommand({
          message,
          parsed,
          deps: {
            store,
            provider,
            reply,
            log,
            now,
            pageSize: config.catalog?.pageSize,
          },
        });
      } catch (err) {
        log.error('收藏：初始化/处理失败', err);
        await reply(DEFAULT_CATALOG_LINES.internal);
        return { ok: false, reason: 'internal', action: parsed.action };
      }
    }

    /** 本次命令一个临时目录（整本/单元 PDF 都只活这一次）；无论成败都清掉。 */
    let tempDir = '';
    try {
      try {
        const root = String(jm.root ?? '').trim();
        if (!root) throw new Error('没有配置 QQBOT_JM_ROOT，无法落临时文件');
        fs.mkdirSync(path.resolve(root), { recursive: true });
        tempDir = fs.mkdtempSync(path.join(path.resolve(root), 'jm-'));
      } catch (err) {
        log.error(`JM：建临时目录失败：${err?.message ?? err}`);
        await reply(pickLine('internal'));
        return { ok: false, reason: 'no_root', action: parsed.action };
      }

      /** 抓取失败 → 按 reason 挑固定话术（边车不可用/超时/子进程输出坏了/其它）。 */
      const replyFetchFailure = async (payload, fetched, { download = false } = {}) => {
        // 没有可读 JSON 时区分两种现场：子进程根本没输出（多半没起来/被杀）vs 输出坏了。
        const fallbackReason = fetched?.timedOut
          ? 'timeout'
          : (String(fetched?.stdout ?? '').trim() ? 'bad_payload' : 'service_down');
        const reason = String(payload?.reason ?? fallbackReason);
        const detail = payload?.detail ?? (fetched?.code ? `抓取器退出码 ${fetched.code}` : '没有可读的抓取结果');
        const elapsedMs = Math.max(0, Number(now()) - jobStartedAt);
        log.warn(`JM：${download ? '下载' : '搜索'}失败（${reason}，耗时 ${elapsedMs}ms）：${detail}`);
        if (reason === 'not_found') await reply(pickLine('noSuchId'));
        else if (reason === 'timeout') await reply(pickLine('timeout'));
        else if (reason === 'service_down') await reply(pickLine('serviceDown'));
        // http_error = 边车是活的、回了 4xx/5xx（多半是 JM 上游失败/超时），
        // 不能再说成"服务没启动"；下载与搜索各回各的失败话术（2026-11-20）。
        else if (download) await reply(pickLine('downloadFailed'));
        else await reply(pickLine('searchFailed'));
        return { ok: false, reason, action: download ? 'download' : 'search' };
      };

      /** 按编号精确解析（作品或单元）；**绝不**走站内搜索。 */
      const resolveNumber = async (number) => callFetch([
        '--op', 'resolve',
        '--id', String(number),
        '--api', apiBase,
        '--timeout', String(timeoutMs),
      ]);

      /**
       * 展示清单并登记选择状态（1.214.2 阶梯）：
       * · 完整或编号清单送达 → 登记 lastResults/lastChoices/lastSearch；
       *   **只有完整清单送达才刷新搜本冷却**（编号送达不记 lastSearchAt，用户换词重搜不被挡）。
       * · 两级都被审核拦（'blocked'）→ 先给调用点一次 L2 直下机会（onBlocked）；
       *   直下没接住才发固定话术、清状态、回 list_blocked。
       * · 非审核类发送失败（'failed'）→ 保持现状：清状态、回 list_send_failed，不发话术不直下。
       */
      const showList = async (text, {
        results = [], choices = null, search = null, startedAt, reason = 'ok', action = 'search', sent = 0,
        numbersText = null, numbersCount = 0, onBlocked = null,
      }) => {
        const outcome = await replyList(text, numbersText, numbersCount);
        if (outcome === 'full' || outcome === 'numbers') {
          state.lastResults = results;
          state.lastChoices = choices;
          state.lastSearch = search;
          if (outcome === 'full' && startedAt !== undefined) state.lastSearchAt = startedAt;
          return { ok: true, reason, sent, action };
        }
        if (outcome === 'blocked') {
          if (typeof onBlocked === 'function') {
            const fallback = await onBlocked();
            if (fallback) return fallback;
          }
          await reply(LIST_BLOCKED_NOTICE);
          state.lastResults = [];
          state.lastChoices = null;
          state.lastSearch = null;
          return { ok: false, reason: 'list_blocked', sent, action };
        }
        state.lastResults = [];
        state.lastChoices = null;
        state.lastSearch = null;
        return { ok: false, reason: 'list_send_failed', sent, action };
      };

      /**
       * 新搜索（非翻页）失败/0 命中时清掉旧清单与翻页快照：否则「下一页」会拿上一次
       * 搜索的快照重搜，用户看到的和以为的不是同一份（复审 P1 修）。
       */
      const clearSearchState = () => {
        state.lastResults = [];
        state.lastChoices = null;
        state.lastSearch = null;
      };

      /** 单元清单归一（序号/编号/标题）；编号清单与直下共用同一份。 */
      const normalizeUnitList = (units) => (Array.isArray(units) ? units : [])
        .map((unit, index) => ({
          index: Number(unit?.index) || index + 1,
          unitId: String(unit?.unitId ?? ''),
          title: String(unit?.title ?? ''),
        }))
        .filter((unit) => unit.unitId !== '');

      /** 展示单元清单（后续「下本 <序号/单元编号>」用）；被拦走编号清单，按单元编号搜的可直下。 */
      const showUnitList = async ({ albumId, albumTitle = '', units, matchedUnitId = null, startedAt, action = 'search', sent = 0 }) => {
        const list = normalizeUnitList(units);
        const targetAlbum = String(albumId ?? '');
        return showList(buildUnitListText({ albumId, albumTitle, units: list, matchedUnitId }), {
          choices: { kind: 'units', albumId: targetAlbum, albumTitle: String(albumTitle ?? ''), units: list },
          startedAt, reason: 'choose_unit', action, sent,
          numbersText: buildUnitListNumbersText({ albumId: targetAlbum, units: list, matchedUnitId }),
          numbersCount: Math.min(list.length, UNIT_LIST_LIMIT),
          // L2：仅当用户按单元编号搜（matchedUnitId 非空）才直下该单元；否则放弃交固定话术。
          onBlocked: matchedUnitId ? async () => {
            const unitKey = String(matchedUnitId);
            await reply(buildBlockedDirectAck(unitKey));
            const dl = await sendAlbumPdf(targetAlbum, { unitId: unitKey, titleHint: '', idForName: unitKey });
            if (dl.ok !== true) return { ok: false, reason: dl.reason ?? 'download_failed', action };
            if (startedAt !== undefined) state.lastSearchAt = startedAt;
            clearSearchState();
            return { ok: true, reason: 'ok', sent: sent + 1, action };
          } : null,
        });
      };

      /**
       * 下载一本（或其中一个单元）→ 边车生成/缓存 PDF → 上传成 QQ 群文件 → 发文件。
       * 返回 {ok:true, title, bytes} 或 {ok:false, reason}（失败时固定话术已经回过）。
       */
      const sendAlbumPdf = async (albumId, { unitId = null, unitIds = null, titleHint = '', idForName = '' } = {}) => {
        if (!uploadFile || !sendMedia) {
          log.error('JM：uploadFile/sendMedia 没有注入（src/index.js 应传入 api 的出口）');
          await reply(pickLine('internal'));
          return { ok: false, reason: 'no_sender' };
        }
        // 选集严格逐单元复用既有 download API；全部成功后才请求一次合并 PDF。
        // 不能先取 PDF 再补下载，也不能某单元失败后发残缺选集。
        let title = String(titleHint ?? '');
        let unitKey = String(unitId ?? '').trim();
        for (const selectedId of unitIds ?? [unitId]) {
          const downloadArgs = [
            '--op', 'download',
            '--id', String(albumId),
            '--api', apiBase,
            '--timeout', String(timeoutMs),
          ];
          if (selectedId) downloadArgs.push('--unit', String(selectedId));
          const download = await callFetch(downloadArgs);
          if (!download.payload || download.payload.ok !== true) {
            return await replyFetchFailure(download.payload, download.fetched, { download: true });
          }
          if (!unitIds) {
            title = String(download.payload.title ?? titleHint ?? '');
            unitKey = String(download.payload.unit ?? unitId ?? '').trim();
          }
        }

        const pdfArgs = [
          '--op', 'pdf',
          '--id', String(albumId),
          '--api', apiBase,
          '--out-dir', tempDir,
          '--timeout', String(timeoutMs),
        ];
        if (unitIds) pdfArgs.push('--units', unitIds.join(','));
        else if (unitId) pdfArgs.push('--unit', String(unitId));
        const pdf = await callFetch(pdfArgs);
        if (!pdf.payload || pdf.payload.ok !== true) {
          log.warn(`JM：PDF 没拿到（id=${albumId}${unitId ? ` unit=${unitId}` : ''}）：${pdf.payload?.reason ?? 'unknown'} ${pdf.payload?.detail ?? ''}`);
          await reply(pickLine('pdfFailed'));
          return { ok: false, reason: 'pdf_failed' };
        }
        const pdfPath = String(pdf.payload.path ?? '');
        let buffer;
        try {
          const stat = await fs.promises.stat(pdfPath);
          if (stat.size > JM_PDF_HARD_MAX) {
            log.warn(`JM：PDF ${stat.size} 字节超过平台上限 ${JM_PDF_HARD_MAX}`);
            await reply(pickLine('pdfTooLarge'));
            return { ok: false, reason: 'pdf_too_large' };
          }
          buffer = await fs.promises.readFile(pdfPath);
        } catch (err) {
          log.warn(`JM：读 PDF 失败（${pdfPath}）：${err?.message ?? err}`);
          await reply(pickLine('pdfFailed'));
          return { ok: false, reason: 'pdf_read_failed' };
        }

        // 选集使用独立命名空间：即使只选一单元或显式全选，也不撞单元/旧整本文件。
        const fileKey = unitIds
          ? `${albumId}-pack-${createHash('sha256').update(unitIds.join(',')).digest('hex').slice(0, 16)}`
          : unitKey || String(idForName || albumId);
        try {
          const fileInfo = await uploadFile({
            scene: 'group',
            openid: groupId,
            // 通用文件名：不带作品标题（平台审出站内容，标题不必进文件名）。
            fileName: `JM${fileKey}.pdf`,
            buffer,
            fileType: 4,
          });
          seq += 1;
          const usePassive = passiveId !== null && seq <= PASSIVE_SEQ_MAX;
          await sendMedia(usePassive
            ? { scene: 'group', openid: groupId, fileInfo, msgId: passiveId, msgSeq: seq }
            : { scene: 'group', openid: groupId, fileInfo });
          log.info(`JM：已发${unitIds ? '选集' : unitKey ? '单元' : '整本'} PDF（JM${fileKey}.pdf，${Math.round(buffer.length / 1024)}KB）`);
        } catch (err) {
          // 含平台内容审核（40034006）与按天容量上限（40093002）等 —— 都收口成固定话术。
          log.warn(`JM：PDF 没发出去（id=${albumId}${unitId ? ` unit=${unitId}` : ''}）：${err?.message ?? err}`);
          await reply(pickLine('pdfFailed'));
          return { ok: false, reason: 'pdf_send_failed' };
        }

        // 成功时不补任何说明：结果就是文件本身；只有失败才回固定话术。
        return { ok: true, title, bytes: buffer.length };
      };

      /**
       * L2 唯一结果直下（1.214.2）：仅在完整清单与编号清单都被审核拦、且要展示的结果行
       * 恰好 1 条时由调用点触发。解析编号 → 单单元作品直接下整本 PDF；多单元作品改发
       * 编号单元清单（仍走 showList 的登记/话术），仍被拦才放弃。回执用安全句（只编号无标题）。
       * 返回 null = 没接住（解析失败等），交回 showList 发固定话术。结果多于 1 条绝不进这里。
       */
      const fallbackDirectDownload = async ({ id, startedAt, action = 'search', sent = 0 }) => {
        const resolved = await resolveNumber(id);
        if (!resolved.payload || resolved.payload.ok !== true) return null;
        const album = resolved.payload.album && typeof resolved.payload.album === 'object' ? resolved.payload.album : {};
        const units = Array.isArray(album.units) ? album.units : [];
        const targetId = String(album.id || id);
        if (units.length > 1) {
          const list = normalizeUnitList(units);
          // 编号单元清单是不同且更短的文本：直接作为本次主清单发，不再试带标题的完整单元清单。
          return await showList(buildUnitListNumbersText({ albumId: targetId, units: list, matchedUnitId: null }), {
            choices: { kind: 'units', albumId: targetId, albumTitle: String(album.title ?? ''), units: list },
            reason: 'choose_unit', action, sent,
          });
        }
        await reply(buildBlockedDirectAck(targetId));
        const dl = await sendAlbumPdf(targetId, { unitId: null, titleHint: '', idForName: targetId });
        if (dl.ok !== true) return { ok: false, reason: dl.reason ?? 'download_failed', action };
        if (startedAt !== undefined) state.lastSearchAt = startedAt;
        clearSearchState();
        return { ok: true, reason: 'ok', sent: sent + 1, action };
      };

      /**
       * 结构化在线检索：作者/原作(IP)/角色/标签/标题 + 页码。
       *
       * 上游一次只能选一个主要模式，所以：
       *   ① 选一个条件作为 `mode` 查一页候选；
       *   ② 用 `details=1`（只取文字详情，不取图）核对其余可核对条件；
       *   ③ 只回有限候选清单，**绝不自动下载**，并明确“本次检查范围内”。
       *
       * 原作/角色详情当前边车不提供，只能作为主要条件信任上游模式；若两者同时出现，
       * 解析器已明确拒绝，不静默丢一个。
       */
      const runStructuredSearch = async (parsedSearch, startedAt, { viaPage = false } = {}) => {
        const conditions = parsedSearch.conditions && typeof parsedSearch.conditions === 'object'
          ? parsedSearch.conditions
          : {};
        const primaryField = ['original', 'character', 'creator', 'tag', 'title']
          .find((field) => Array.isArray(conditions[field]) && conditions[field].length > 0);
        if (!primaryField) {
          await reply(pickLine('format'));
          return { ok: false, reason: 'format', action: 'search' };
        }
        if ((conditions.original?.length ?? 0) > 0 && (conditions.character?.length ?? 0) > 0) {
          await reply(pickLine('format'));
          return { ok: false, reason: 'unsupported', action: 'search' };
        }
        if ((conditions.original?.length ?? 0) > 1 || (conditions.character?.length ?? 0) > 1) {
          await reply(pickLine('format'));
          return { ok: false, reason: 'unsupported', action: 'search' };
        }

        // 旧边车 images=0 会把 authors/tags 置空；没有 details 能力时不能假装筛选成功。
        const health = await callFetch([
          '--op', 'health',
          '--api', apiBase,
          '--timeout', String(timeoutMs),
        ]);
        if (!health.payload || health.payload.ok !== true) {
          if (!viaPage) clearSearchState();
          return await replyFetchFailure(health.payload, health.fetched);
        }
        const capabilities = Array.isArray(health.payload.capabilities) ? health.payload.capabilities : [];
        if (!capabilities.includes('details')) {
          log.warn(`JM：边车不支持文字详情（capabilities=${JSON.stringify(capabilities)}），拒绝结构化检索`);
          await reply(pickLine('detailsUnsupported'));
          return { ok: false, reason: 'details_unsupported', action: 'search' };
        }
        // 排序（2026-11-25 默认热门；显式「排序:最新」换回最新）：
        // · 显式要热门 + 旧边车没有 sort 能力 → 明确报旧版，不拿最新冒充热门；
        // · 缺省热门 + 旧边车没有 sort 能力 → 退回边车缺省（最新），不传 order、不冒充。
        if (parsedSearch.sort === 'mv' && !capabilities.includes('sort')) {
          log.warn(`JM：边车不支持排序（capabilities=${JSON.stringify(capabilities)}），拒绝热门排序`);
          await reply(pickLine('sortUnsupported'));
          return { ok: false, reason: 'sort_unsupported', action: 'search' };
        }
        const sort = capabilities.includes('sort') ? resolveSearchSort(parsedSearch) : null;

        const mode = {
          original: 'work',
          character: 'actor',
          creator: 'author',
          tag: 'tag',
          title: 'site',
        }[primaryField];
        const primaryValue = String(conditions[primaryField][0] ?? '').trim();
        if (!primaryValue) {
          await reply(pickLine('format'));
          return { ok: false, reason: 'format', action: 'search' };
        }
        const page = Number.isSafeInteger(Number(parsedSearch.page)) && Number(parsedSearch.page) > 0
          ? Number(parsedSearch.page) : 1;
        // 结构化最多取 10 个候选（边车上限）；展示仍受 QQBOT_JM_MAX 限制。
        const fetchLimit = 10;
        const searchArgs = [
          '--op', 'search',
          '--q', primaryValue,
          '--limit', String(fetchLimit),
          '--mode', mode,
          '--page', String(page),
          '--details', '1',
          '--images', '0',
          '--api', apiBase,
          '--timeout', String(timeoutMs),
        ];
        if (sort) searchArgs.push('--order', sort);
        const { fetched, payload } = await callFetch(searchArgs, { slowAck: true });
        if (!payload || payload.ok !== true) {
          if (!viaPage) clearSearchState();
          return await replyFetchFailure(payload, fetched);
        }

        let results = Array.isArray(payload.results)
          ? payload.results.filter((item) => item && String(item.id ?? '').trim() !== '')
          : [];
        // 与普通搜索同口径：total=0 却混进结果，多半是 0 结果页推荐位，按 0 本收口。
        const siteTotal = Number(payload.total);
        if (Number.isFinite(siteTotal) && siteTotal === 0 && results.length > 0) {
          log.warn(`JM：结构化检索 total=0 但有 ${results.length} 条结果，按 0 本处理（疑似推荐位冒充）`);
          results = [];
        }
        const scanned = results.length;
        const matched = [];
        let unknownDetails = 0;

        for (const item of results) {
          let ok = true;
          let detailMissing = false;
          for (const field of ['creator', 'tag', 'title']) {
            const values = Array.isArray(conditions[field]) ? conditions[field] : [];
            if (values.length === 0) continue;
            if (field === 'title') {
              const titleNorm = normalizeCatalogText(item.title);
              if (!values.every((value) => titleNorm.includes(normalizeCatalogText(value)))) {
                ok = false;
                break;
              }
              continue;
            }
            if (item.detailOk !== true) {
              detailMissing = true;
              ok = false;
              break;
            }
            const names = field === 'creator' ? item.authors : item.tags;
            const normalized = new Set((Array.isArray(names) ? names : [])
              .map((name) => normalizeCatalogText(name))
              .filter(Boolean));
            if (!values.every((value) => normalized.has(normalizeCatalogText(value)))) {
              ok = false;
              break;
            }
          }
          if (detailMissing) unknownDetails += 1;
          if (ok) matched.push(item);
        }

        if (matched.length === 0) {
          state.lastResults = [];
          state.lastChoices = null;
          // 翻页翻到空页时保留快照并推进页码，让用户还能「上一页」回去；新搜索 0 命中才清。
          if (!viaPage) state.lastSearch = null;
          else if (state.lastSearch) {
            state.lastSearch = { ...state.lastSearch, page, parsed: { ...state.lastSearch.parsed, page } };
          }
          log.info(`JM：结构化检索 0 命中（mode=${mode} page=${page} 扫描=${scanned} 缺详情=${unknownDetails}）`);
          await reply(buildStructuredSearchEmptyText({ scanned, conditions, unknownDetails }));
          return { ok: false, reason: 'no_result', action: 'search' };
        }

        const shown = matched.slice(0, Math.max(1, Math.min(maxCount, 10)));
        return showList(buildStructuredSearchListText({
          results: shown,
          page,
          scanned,
          matched: matched.length,
          conditions,
          unknownDetails,
          sort,
        }), {
          results: shown.map((item, index) => ({ rank: index + 1, id: String(item.id), title: String(item.title ?? '') })),
          search: { kind: 'structured', parsed: { ...parsedSearch, page }, page, total: Number(payload.total) || 0, pageSize: shown.length },
          startedAt,
          numbersText: buildStructuredSearchNumbersText({ results: shown, page, matched: matched.length }),
          numbersCount: shown.length,
          onBlocked: shown.length === 1
            ? () => fallbackDirectDownload({ id: shown[0].id, startedAt, action: 'search' })
            : null,
        });
      };

      /**
       * 关键词搜索（2026-11-25 抽成函数：新搜索与「下一页/上一页」重搜共用一份实现）。
       * viaPage=true = 翻页重搜：不吃冷却（startedAt 不传）、唯一命中也不自动下载。
       */
      const runKeywordSearch = async (parsedSearch, startedAt, { viaPage = false } = {}) => {
        const keyword = String(parsedSearch.keyword ?? '').trim();
        const page = Number.isSafeInteger(Number(parsedSearch.page)) && Number(parsedSearch.page) > 0
          ? Number(parsedSearch.page) : 1;
        // 排序（2026-11-25 默认热门；显式「排序:最新」换回最新）。
        // 能力闸只在**显式要热门**或翻页时核：缺 sort 能力时显式热门明确报旧版；
        // 缺省热门在旧边车退回缺省（最新），不传 order、不冒充。
        let sort = resolveSearchSort(parsedSearch);
        const needHealth = parsedSearch.sort === 'mv' || page > 1;
        if (needHealth) {
          const health = await callFetch([
            '--op', 'health', '--api', apiBase, '--timeout', String(timeoutMs),
          ]);
          if (!health.payload || health.payload.ok !== true) {
            if (!viaPage) clearSearchState();
            return await replyFetchFailure(health.payload, health.fetched);
          }
          const caps = Array.isArray(health.payload.capabilities) ? health.payload.capabilities : [];
          if (parsedSearch.sort === 'mv' && !caps.includes('sort')) {
            log.warn(`JM：边车不支持排序（capabilities=${JSON.stringify(caps)}），拒绝热门排序`);
            await reply(pickLine('sortUnsupported'));
            return { ok: false, reason: 'sort_unsupported', action: 'search' };
          }
          if (page > 1 && !caps.includes('paging')) {
            log.warn(`JM：边车不支持逻辑翻页（capabilities=${JSON.stringify(caps)}），拒绝翻页`);
            await reply(pickLine('pagingUnsupported'));
            return { ok: false, reason: 'paging_unsupported', action: 'search' };
          }
          if (!caps.includes('sort')) sort = null;
        }
        const count = Math.min(Number.isSafeInteger(parsedSearch.count) && parsedSearch.count > 0 ? parsedSearch.count : maxCount, maxCount);
        const searchArgs = [
          '--op', 'search',
          '--q', keyword,
          '--limit', String(count),
          '--page', String(page),
          '--api', apiBase,
          '--images', '0',
          '--timeout', String(timeoutMs),
        ];
        // 第 2 页起用逻辑翻页窗口（契约 v5）：每页 count 条，由边车映射到上游分页。
        if (page > 1) searchArgs.push('--window', '1');
        if (sort) searchArgs.push('--order', sort);
        const { fetched, payload } = await callFetch(searchArgs, { slowAck: true });
        if (!payload || payload.ok !== true) {
          if (!viaPage) clearSearchState();
          return await replyFetchFailure(payload, fetched);
        }

        const results = Array.isArray(payload.results)
          ? payload.results.filter((item) => item && String(item.id ?? '').trim() !== '')
          : [];
        const siteTotal = Number.isFinite(Number(payload.total)) ? Number(payload.total) : 0;
        // total=0 却有结果：多半是边车把「0 结果页」的推荐位当成了结果（1.210.2 现场同类），按 0 本收口。
        if (results.length === 0 || siteTotal === 0) {
          if (results.length > 0) {
            log.warn(`JM：搜索 total=0 但有 ${results.length} 条结果，按 0 本处理（疑似推荐位冒充）`);
          }
          state.lastResults = [];
          state.lastChoices = null;
          // 翻页翻到空页（站点总数变了）保留快照并推进页码，让用户还能「上一页」回去。
          if (!viaPage) state.lastSearch = null;
          else if (state.lastSearch) {
            state.lastSearch = { ...state.lastSearch, page, parsed: { ...state.lastSearch.parsed, page } };
          }
          log.info('JM：搜索成功但 0 本');
          await reply(pickLine('noResult'));
          return { ok: false, reason: 'no_result', action: 'search' };
        }

        // 模糊搜本（「搜原神的本子」「来个莉音的本」）是新入口：只给清单，
        // 不沿用普通搜索“唯一命中自动下载”的旧行为，避免用户还没选就发文件。
        // 2026-11-24 审查 P1-2：模型工具 `jm_search` 也承诺“只给清单”，用 `listOnly:true`
        // 走同一个闸 —— 否则唯一命中会在模型只想要候选时直接发 PDF。
        // 2026-11-25 主人拍板：自动下载**只在第 1 页**启用；翻页重搜一律只给清单。
        const autoSingle = results.length === 1 && siteTotal === 1
          && !parsedSearch.countGiven && parsedSearch.fuzzy !== true && parsedSearch.listOnly !== true
          && page === 1 && !viaPage;
        if (autoSingle) {
          const hit = results[0];
          // 单本也要先解析单元：多单元作品不能整本下。
          const resolved = await resolveNumber(hit.id);
          if (!resolved.payload || resolved.payload.ok !== true) {
            return await replyFetchFailure(resolved.payload, resolved.fetched);
          }
          const album = resolved.payload.album && typeof resolved.payload.album === 'object' ? resolved.payload.album : {};
          const units = Array.isArray(album.units) ? album.units : [];
          if (units.length > 1) {
            return await showUnitList({
              albumId: album.id || hit.id,
              albumTitle: album.title || hit.title || '',
              units,
              matchedUnitId: null,
              startedAt,
            });
          }
          const title = String(album.title || hit.title || '');
          const targetId = String(album.id || hit.id);
          await reply(buildDownloadAck(title, targetId));
          const sent = await sendAlbumPdf(targetId, { unitId: null, titleHint: title, idForName: targetId });
          if (sent.ok !== true) return { ok: false, reason: sent.reason ?? 'download_failed', action: 'search' };
          state.lastSearchAt = startedAt;
          // 这次新搜索没有展示清单（直接发了文件）：旧清单快照不再代表「最近一次搜索」。
          clearSearchState();
          return { ok: true, reason: 'ok', sent: 1, action: 'search' };
        }

        // ⑤ 多本（或「单本但不是唯一命中」）→ 只回文字清单，送达后记住选择状态。
        // 序号全局连续：第 2 页从 pageSize+1 起（主人 2026-11-25 拍板）。
        return showList(buildSearchListText(results, { total: siteTotal, page, pageSize: count }), {
          results: results.map((item, index) => ({
            rank: (page - 1) * count + index + 1,
            id: String(item.id),
            title: String(item.title ?? ''),
          })),
          search: { kind: 'keyword', parsed: { ...parsedSearch, page }, page, total: siteTotal, pageSize: count },
          startedAt,
          numbersText: buildSearchListNumbersText(results, { total: siteTotal, page, pageSize: count }),
          numbersCount: results.length,
          // L2 硬边界：要展示的结果行恰好 1 条才直下；多于 1 条绝不自动下载。
          onBlocked: results.length === 1
            ? () => fallbackDirectDownload({ id: results[0].id, startedAt, action: 'search' })
            : null,
        });
      };

      // —— 翻页（2026-11-25，独立词「下一页/上一页」）：只认本群最近一次搜索快照 ——
      // 【暂定】翻页不吃搜本冷却（与「下本不吃冷却」同口径）；成功也不刷新冷却时间。
      if (parsed.action === 'page') {
        const snap = state.lastSearch;
        if (!snap || !snap.parsed) {
          await reply(pickLine('noSearchPage'));
          return { ok: false, reason: 'no_search', action: 'page' };
        }
        const delta = parsed.delta === -1 ? -1 : 1;
        const newPage = (Number(snap.page) || 1) + delta;
        if (newPage < 1) {
          await reply(pickLine('firstPage'));
          return { ok: false, reason: 'first_page', action: 'page' };
        }
        if (snap.kind === 'keyword') {
          const size = Number(snap.pageSize) > 0 ? Number(snap.pageSize) : 1;
          const lastPage = Math.max(1, Math.ceil((Number(snap.total) || 0) / size));
          if (newPage > lastPage) {
            await reply(pickLine('lastPage'));
            return { ok: false, reason: 'last_page', action: 'page' };
          }
          return await runKeywordSearch({ ...snap.parsed, page: newPage }, undefined, { viaPage: true });
        }
        // 结构化检索没有可靠的「末页」（total 是上游模式总数，逐页复核命中数不定）：
        // 向前翻到空页回既有「本次检查范围内 0 命中」话术，快照保留可「上一页」回去。
        return await runStructuredSearch({ ...snap.parsed, page: newPage }, undefined, { viaPage: true });
      }

      if (parsed.action === 'search') {
        // ② 冷却只在**搜本**上拦、只在**成功**时记（见文件头 ②）。
        const cooldownMs = Number.isFinite(Number(jm.cooldownMs)) ? Math.max(0, Number(jm.cooldownMs)) : DEFAULT_COOLDOWN_MS;
        const startedAt = Number(now());
        if (state.lastSearchAt !== null && startedAt - state.lastSearchAt < cooldownMs) {
          const wait = Math.ceil((cooldownMs - (startedAt - state.lastSearchAt)) / 1000);
          log.info(`JM：群 ${groupId.slice(0, 8)}… 冷却中（还要 ${wait}s）`);
          await reply(pickLine('cooldown'));
          return { ok: false, reason: 'cooldown' };
        }

        if (parsed.mode === 'structured') {
          return await runStructuredSearch(parsed, startedAt);
        }

        const keyword = String(parsed.keyword ?? '').trim();
        // ③ 纯数字 = 编号：精确解析，不走站内关键词搜索（1.210.2 的错本就出在这）。
        // 模糊入口（「搜123的本子」）不适用：它承诺只给清单，不能按编号直接下载。
        if (parsed.fuzzy !== true && NUMERIC_ID_RE.test(keyword)) {
          const { fetched, payload } = await resolveNumber(keyword);
          if (!payload || payload.ok !== true) {
            clearSearchState();
            return await replyFetchFailure(payload, fetched);
          }
          const album = payload.album && typeof payload.album === 'object' ? payload.album : {};
          const units = Array.isArray(album.units) ? album.units : [];
          const matched = payload.matchedUnit && typeof payload.matchedUnit === 'object' ? payload.matchedUnit : null;
          if (units.length > 1) {
            return await showUnitList({
              albumId: album.id || keyword,
              albumTitle: album.title || '',
              units,
              matchedUnitId: matched?.unitId ?? null,
              startedAt,
            });
          }
          const title = String(matched?.title || album.title || '');
          const downloadUnit = matched?.unitId ? String(matched.unitId) : null;
          const targetId = String(album.id || keyword);
          await reply(buildDownloadAck(title, downloadUnit || targetId));
          const sent = await sendAlbumPdf(targetId, {
            unitId: downloadUnit,
            titleHint: title,
            idForName: downloadUnit || targetId,
          });
          if (sent.ok !== true) return { ok: false, reason: sent.reason ?? 'download_failed', action: 'search' };
          state.lastSearchAt = startedAt;
          return { ok: true, reason: 'ok', sent: 1, action: 'search' };
        }

        // ④ 关键词搜索（含排序/页码）：不再要图（--images 0），也不发拼图/封面。
        return await runKeywordSearch(parsed, startedAt);
      }

      if (parsed.action === 'pack') {
        const choice = state.lastChoices;
        if (!choice || choice.kind !== 'units' || !choice.units.length) {
          await reply(pickLine('noUnits'));
          return { ok: false, reason: 'no_units', action: 'pack' };
        }
        // 全量校验必须发生在进度回执和任何下载前；不容许只校验到第一个合法项就开下。
        const ranks = parsed.ordinals;
        const valid = typeof parsed.all === 'boolean' && Array.isArray(ranks)
          && (parsed.all ? ranks.length === 0 : ranks.length > 0)
          && Array.from(ranks).every((rank) => Number.isSafeInteger(rank) && rank >= 1 && rank <= choice.units.length);
        if (!valid) {
          await reply(pickLine('packInvalid'));
          return { ok: false, reason: 'ordinal_missing', action: 'pack' };
        }
        const wanted = new Set(ranks);
        // 按清单顺序选，不按用户输入顺序；按 ID 去重，不推断/补选生肉熟肉。
        const unitIds = [...new Set(choice.units
          .filter((_, index) => parsed.all || wanted.has(index + 1))
          .map((unit) => String(unit.unitId ?? '')))];
        const albumId = String(choice.albumId ?? '');
        if (!/^[1-9]\d{0,11}$/u.test(albumId)
          || unitIds.length === 0 || unitIds.some((id) => !/^[1-9]\d{0,11}$/u.test(id))) {
          await reply(pickLine('packInvalid'));
          return { ok: false, reason: 'invalid_units', action: 'pack' };
        }
        // 边车能力闸（2026-11-13 部署时加）：旧边车不认 ?units=，会静默回整本/404，
        // 必须先在读任何单元、发任何进度前拒绝，绝不把"所选生肉"变成整本混排。
        const health = await callFetch(['--op', 'health', '--api', apiBase, '--timeout', String(timeoutMs)]);
        const caps = Array.isArray(health.payload?.capabilities) ? health.payload.capabilities : [];
        if (!health.payload || health.payload.ok !== true || !caps.includes('units')) {
          log.warn(`JM：边车不支持 units 合并（capabilities=${JSON.stringify(caps)}），拒绝打包`);
          await reply(pickLine('packUnsupported'));
          return { ok: false, reason: 'pack_unsupported', action: 'pack' };
        }
        await reply(buildDownloadAck(`${choice.albumTitle || '所选单元'}（${unitIds.length}个单元）`, albumId));
        const sent = await sendAlbumPdf(albumId, { unitIds, titleHint: choice.albumTitle });
        if (!sent.ok) return { ok: false, reason: sent.reason ?? 'download_failed', action: 'pack' };
        return { ok: true, reason: 'ok', sent: 1, action: 'pack' };
      }

      // —— 下本（2026-11-17：可一次选多个，空白/逗号/顿号分隔）——
      // 逐个「解析 → 回执 → 下载打包 → 发文件」；任何一个卡住（编号不存在、要多单元先选）
      // 就当场收口并停下，不假装后面的也下了。
      const targets = Array.isArray(parsed.targets) ? parsed.targets : [];
      if (targets.length === 0) {
        log.error('JM：下本没有解析出目标');
        await reply(pickLine('internal'));
        return { ok: false, reason: 'no_target', action: 'download' };
      }
      let sentCount = 0;
      for (const [index, target] of targets.entries()) {
        let albumId = '';
        let unitId = null;
        let titleHint = '';
        let ackId = '';
        if (target?.kind === 'id') {
          const directId = String(target.target ?? '').trim();
          const { fetched, payload } = await resolveNumber(directId);
          if (!payload || payload.ok !== true) return await replyFetchFailure(payload, fetched, { download: true });
          const album = payload.album && typeof payload.album === 'object' ? payload.album : {};
          const units = Array.isArray(album.units) ? album.units : [];
          const matched = payload.matchedUnit && typeof payload.matchedUnit === 'object' ? payload.matchedUnit : null;
          if (payload.kind === 'photo' && matched?.unitId) {
            // 给的本身就是单元编号：只下这一单元，不需要再问。
            albumId = String(album.id || '');
            unitId = String(matched.unitId);
            titleHint = String(matched.title || album.title || '');
            ackId = unitId;
          } else if (units.length > 1) {
            if (targets.length > 1) log.info(`JM：下本多选第 ${index + 1} 个要多单元先选，后续目标不再处理`);
            return await showUnitList({
              albumId: album.id || directId,
              albumTitle: album.title || '',
              units,
              matchedUnitId: null,
              action: 'download',
              sent: sentCount,
            });
          } else {
            albumId = String(album.id || directId);
            unitId = null;
            titleHint = String(album.title || '');
            ackId = albumId;
          }
        } else if (target?.kind === 'ordinal') {
          const ordinal = Number(target.ordinal);
          const choice = state.lastChoices;
          if (choice && choice.kind === 'units') {
            const unit = Number.isSafeInteger(ordinal) ? choice.units[ordinal - 1] : null;
            if (!unit) {
              log.info(`JM：下本序号 ${ordinal} 不在最近一次单元清单里`);
              await reply(pickLine('ordinalMissing'));
              return { ok: false, reason: 'ordinal_missing', action: 'download' };
            }
            albumId = String(choice.albumId || '');
            unitId = String(unit.unitId);
            titleHint = String(unit.title || choice.albumTitle || '');
            ackId = unitId;
          } else {
            // 2026-11-25：序号全局连续（第 2 页从 6 起），按 rank 找而不是按数组下标。
            const entry = Number.isSafeInteger(ordinal)
              ? state.lastResults.find((item) => Number(item?.rank) === ordinal) ?? null
              : null;
            if (!entry) {
              log.info(`JM：下本序号 ${ordinal} 没有对应的搜索结果`);
              await reply(state.lastResults.length === 0 ? pickLine('noSearch') : pickLine('ordinalMissing'));
              return { ok: false, reason: 'ordinal_missing', action: 'download' };
            }
            // 清单里的编号可能是多单元作品：先解析，多单元就先列清单再让用户选。
            const { fetched, payload } = await resolveNumber(entry.id);
            if (!payload || payload.ok !== true) return await replyFetchFailure(payload, fetched, { download: true });
            const album = payload.album && typeof payload.album === 'object' ? payload.album : {};
            const units = Array.isArray(album.units) ? album.units : [];
            if (units.length > 1) {
              if (targets.length > 1) log.info(`JM：下本多选第 ${index + 1} 个要多单元先选，后续目标不再处理`);
              return await showUnitList({
                albumId: album.id || entry.id,
                albumTitle: album.title || entry.title || '',
                units,
                matchedUnitId: null,
                action: 'download',
                sent: sentCount,
              });
            }
            albumId = String(album.id || entry.id);
            unitId = null;
            titleHint = String(album.title || entry.title || '');
            ackId = albumId;
          }
        } else {
          log.error('JM：下本目标形状不对');
          await reply(pickLine('internal'));
          return { ok: false, reason: 'bad_target', action: 'download' };
        }

        if (!albumId) {
          log.error('JM：下本没有解析出作品编号');
          await reply(pickLine('internal'));
          return { ok: false, reason: 'no_album', action: 'download' };
        }

        await reply(buildDownloadAck(titleHint, ackId));
        const sent = await sendAlbumPdf(albumId, {
          unitId,
          titleHint,
          idForName: unitId || albumId,
        });
        if (sent.ok !== true) return { ok: false, reason: sent.reason ?? 'download_failed', action: 'download' };
        sentCount += 1;
      }
      return { ok: true, reason: 'ok', sent: sentCount, action: 'download' };
    } catch (err) {
      log.error('JM：处理失败', err);
      await reply(pickLine('internal'));
      return { ok: false, reason: 'internal', action: parsed?.action };
    } finally {
      if (tempDir) {
        try {
          fs.rmSync(tempDir, { recursive: true, force: true });
        } catch (err) {
          log.warn(`JM：临时目录没删掉（${tempDir}）：${err?.message ?? err}`);
        }
      }
    }
  });

  // 队列尾巴只用来衔接，失败不能把后一条堵死；pending 无论成败都要减回去。
  state.tail = job.then(
    () => { state.pending = Math.max(0, state.pending - 1); },
    () => { state.pending = Math.max(0, state.pending - 1); },
  );
  return job;
}
