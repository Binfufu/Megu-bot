import { defineParam } from './params.js';
import { PACK_PARAM_SPECS } from './pack-params.js';
import { normalizeBaseUrl, normalizeModel, normalizeApiKey } from './model-slots.js';
import { DEFAULT_C2C_DEBOUNCE_MS, DEFAULT_REPLY_JITTER_RANGE } from './burst.js';
import { DEFAULT_STRAND_GAP_MS } from './social.js';
import { DEFAULT_MEAL_WINDOWS } from './warmup.js';
import { LOCAL_MOOD_BODY_CONTENT } from './local-mood-body-content.js';

export const CONFIG_DEFAULTS = Object.freeze({
  apiBase: 'https://api.bot.qq.com', intents: 1 << 25, profile: 'qqbot', command: 'dsh',
  provider: 'deepseek-official', model: 'deepseek-flash', replyTimeoutMs: 240_000,
  maxChars: 1500, maxConcurrency: 2, logLevel: 'info',
});

/** Undefined defaults below are intentionally derived by the existing config builder.
 * Inputs, not resolved defaults, feed raw(): inserting defaults there would break
 * DREAM/legacy fallbacks. Paths are deployment-only, resolved relative to rootDir.
 * Explicit params/packParams are runtime policy only; credentials/paths require env.
 */
// Legitimate environment owned by other modules/tools, not typo fixtures.
// QQBOT_WORLD belongs to the optional world-pack loader (active world selection),
// not to the config catalogue: it never becomes a config field.
export const CONFIG_KNOWN_ENV = Object.freeze([
  'QQBOT_HOME', 'QQBOT_QQBOT_HOME', 'QQBOT_PYTHON', 'QQBOT_EMBED_PORT',
  'QQBOT_EMBED_CHECK_MS', 'QQBOT_REPAIR_TOOLS', 'QQBOT_APP_ID', 'QQBOT_SELFTEST_SKIP',
  'QQBOT_RELAY', 'QQBOT_RELAY_CONFIRM', 'QQBOT_RELAY_DENY', 'QQBOT_RELAY_EXPECT_NAMES',
  'QQBOT_RELAY_FROM', 'QQBOT_RELAY_TO', 'QQBOT_RELAY_VERIFY_NAMES', 'QQBOT_WORLD',
  // 守护进程注入给子进程的内部旗标（`src/supervisor.js` 的 spawn env），由 `bots/*/run.cmd`
  // 读:定义了就不在窗口末尾 `pause`。它是**进程间旗标，不是用户参数**，所以不进参数目录；
  // 但必须列在这里 —— 否则每次启动都报一句 PARAM_UNKNOWN_ENV 的幽灵告警（2026-10-30 实测：
  // 两只 bot 的 .env 一个未知键都没有，告警却每轮都在，根因就是漏登记这一条）。
  'QQBOT_NO_PAUSE',
  // 2026-12-22 已退休：OpenRouter 价格变动情报取消，阈值不再读取。旧 .env 可能仍带它，
  // 留在已知名单里避免每次启动报 PARAM_UNKNOWN_ENV；可从 .env 删除。
  'QQBOT_FEED_QQ_PRICE_PCT',
]);

/**
 * **守护进程注入给子进程的环境键** —— 唯一来源。
 *
 * `src/supervisor.js` 用 `buildSupervisorChildEnv()` 拼 spawn env，判据只核对这一个列表，
 * 于是"代码真注入的键"与"参数层认可的键"不可能各写一份而悄悄漂移（2026-10-30 的幽灵告警
 * 就是漏了这里的一条：`QQBOT_NO_PAUSE` 每轮都被判成未知环境项）。
 */
export const SUPERVISOR_CHILD_ENV_KEYS = Object.freeze(['QQBOT_ENV_FILE', 'QQBOT_HOME', 'QQBOT_NO_PAUSE']);

/**
 * 拼守护给子进程的环境：继承父进程的，再覆盖以下三项。
 * @param {Record<string, string|undefined>} baseEnv 通常是 `process.env`
 * @param {{envFile?: string, dshHome?: string|null}} options
 */
export function buildSupervisorChildEnv(baseEnv = {}, { envFile, dshHome = null } = {}) {
  const env = { ...baseEnv };
  if (envFile) env.QQBOT_ENV_FILE = envFile;
  // 隔离（2026-10-08）：显式把机器人私有 home 传下去。launch.js 自己还会再同步一次
  // （它会读 .env），这里是双保险 —— 万一 launch 那步没生效，也不会又写回共享根。
  if (dshHome) env.QQBOT_HOME = dshHome;
  // 失败时干净退出，别在无人值守的窗口里停在"按任意键"（`bots/*/run.cmd` 读它）。
  env.QQBOT_NO_PAUSE = '1';
  return env;
}

export const CONFIG_DERIVED_DEFAULTS = Object.freeze({
  QQBOT_OWN_INPUT_TOKEN_LIMIT: 'null: no input token limit',
  QQBOT_SEARCH_BASEURL: 'empty: assembly may later use bot slot',
  QQBOT_MEMORY_EMBEDDING_URL: 'empty: embedding endpoint disabled',
  QQBOT_PANEL_PUBLIC_URL: 'empty: no public address announced',
  QQBOT_ENV_FILE: 'resolveEnvFile(rootDir): legacy .env, then bots/megumin/.env',
  QQBOT_PARAMS_FILE: 'disabled unless explicitly selected through environment',
  QQBOT_WORKSPACE: 'defaultWorkspaceFor(rootDir)',
  QQBOT_BODY_THEME: 'QQBOT_MOOD_THEME',
  QQBOT_LLM_BASEURL: 'QQBOT_LLM_DREAM_BASEURL, then https://api.deepseek.com/v1',
  QQBOT_LLM_KEY: 'QQBOT_LLM_DREAM_KEY, then empty',
  QQBOT_LLM_MODEL: 'QQBOT_LLM_DREAM_MODEL, then deepseek-chat',
  QQBOT_LLM_REASONING_EFFORT: 'QQBOT_LLM_DREAM_REASONING_EFFORT, then absent',
  QQBOT_LLM_MAX_TOKENS: 'QQBOT_LLM_DREAM_MAX_TOKENS, then absent',
  QQBOT_LOCK_FILE: 'rootDir/.qqbot.lock',
  QQBOT_LEGACY_STATE_FILE: 'rootDir/.qqbot-state.json; explicit empty disables import',
  QQBOT_MEITU_DB: 'sibling meitu.db of explicit QQBOT_STATE_DB, otherwise rootDir/data/meitu.db',
  QQBOT_CATALOG_DB: 'sibling catalog.db of explicit QQBOT_STATE_DB, otherwise rootDir/data/catalog.db',
  QQBOT_MEMORY_DB: 'rootDir/data/<QQBOT_MOOD_THEME>/memory.db (not STATE_DB sibling)',
  QQBOT_STATE_DB: 'rootDir/.qqbot.db',
  QQBOT_SELFCARE_C2C: 'QQBOT_MORNING_C2C, then empty',
  QQBOT_IDS: 'QQBOT_ALLOWLIST only when ACCESS_MODE and IDS are unset, otherwise empty',
});

/** Existing complex parsers are injected from config.js: one rule, no circular import. */
export function createConfigParamDefinitions(parsers) {
  const defs = [];
  const add = (id, type, fallback, options = {}) => {
    const parse = options.parse;
    const numericParse = parse && ['number', 'int'].includes(type) ? (value) => {
      if (!['string', 'number'].includes(typeof value)) throw new Error('numeric input required');
      return parse(value);
    } : parse;
    defs.push(defineParam({
      id, type, default: fallback, env: id,
      scope: /^(?:QQBOT_ACCOUNTS|QQBOT_PANEL)(?:_|$)/.test(id) ? 'deployment' : 'runtime',
      ...options, ...(parse ? { parse: numericParse } : {}), ...PACK_PARAM_SPECS[id],
    }));
  };
  const unitMax = (id) => {
    const multiplier = /_SECONDS$/.test(id) ? 1000
      : /_MINUTES$/.test(id) && id !== 'QQBOT_GROUP_CONTEXT_MINUTES' ? 60_000
        : /_HOURS$/.test(id) && id !== 'QQBOT_WARMUP_MEAL_HOURS' ? 3_600_000
          : /_DAYS$/.test(id) ? 86_400_000 : 1;
    return Math.floor(Number.MAX_SAFE_INTEGER / multiplier);
  };
  const positive = (id, fallback, options) => add(id, 'int', fallback, { min: 1, max: unitMax(id), ...options });
  const nonnegative = (id, fallback, options) => add(id, 'int', fallback, { min: 0, max: unitMax(id), ...options });
  const boolean = (id, fallback) => add(id, 'boolean', fallback);
  const ratio = (id, fallback) => add(id, 'number', fallback, { min: 0, max: 1, parse: Number });
  const text = (id, fallback, options) => add(id, 'string', fallback, options);
  const deployment = (id, type, fallback, options) => add(id, type, fallback, { scope: 'deployment', ...options });
  const complex = (id, fallback, parse, options) => {
    const enumValues = parsers.enums[id];
    const type = enumValues ? 'enum'
      : ['QQBOT_KEYWORD_JITTER_MS', 'QQBOT_REPLY_JITTER_MS', 'QQBOT_WARMUP_SLEEP', 'QQBOT_MORNING'].includes(id) ? 'object'
        : Array.isArray(fallback) || id === 'QQBOT_IDS' ? 'array'
          : id === 'QQBOT_MEITU_PER_GROUP' ? 'boolean' : 'string';
    add(id, type, fallback, { parse: (value) => {
      if (typeof value !== 'string'
        && !(Array.isArray(fallback) && Array.isArray(value))
        && !(typeof fallback === 'boolean' && typeof value === 'boolean')) throw new Error('invalid input type');
      return parse(value);
    }, ...(enumValues ? { values: enumValues } : {}), ...options });
  };
  const DEFAULTS = CONFIG_DEFAULTS;
  // Numeric defaults are in their original env units (minutes/days/seconds where named).
  nonnegative('QQBOT_C2C_DEBOUNCE_MS', DEFAULT_C2C_DEBOUNCE_MS, { max: 30_000 });
  boolean('QQBOT_DSH_OPTIONAL', false);
  positive('QQBOT_DSH_MAX_TOKENS', undefined);
  positive('QQBOT_INTENTS', DEFAULTS.intents);
  boolean('QQBOT_SANDBOX', false);
  boolean('QQBOT_MEITU', false);
  positive('QQBOT_MEITU_MAX', 5);
  nonnegative('QQBOT_MEITU_COOLDOWN_MS', 30_000);
  positive('QQBOT_MEITU_MAX_BYTES', 10_485_760);
  positive('QQBOT_MEITU_TIMEOUT_MS', 90_000);
  boolean('QQBOT_GALLERY', true);
  // JM 搜本/下本（2026-11-12）：默认关闭；白名单空 = 全拒（fail closed）。
  // 边车地址与临时落盘根目录是部署项，其余是 runtime 旋钮。
  // QQBOT_JM_MAX_BYTES 兼容保留（Node 侧已不发结果图）。
  boolean('QQBOT_JM', false);
  positive('QQBOT_JM_MAX', 5);
  nonnegative('QQBOT_JM_COOLDOWN_MS', 30_000);
  positive('QQBOT_JM_MAX_BYTES', 10_485_760);
  positive('QQBOT_JM_TIMEOUT_MS', 120_000);
  // 2026-11-20：单次请求上限（旧实现硬编码 15s，比边车 JM 超时 30s 还短）。
  positive('QQBOT_JM_REQUEST_TIMEOUT_MS', 45_000);
  // 通用目录收藏（2026-11-17）：独立库、每页条数；父开关沿用 QQBOT_JM。
  positive('QQBOT_CATALOG_PAGE_SIZE', 8, { max: 50 }); // 【暂定】8；清单一页最多 50
  boolean('QQBOT_PROMPT_CONTEXT', true);
  positive('QQBOT_MAX_IMAGES', 3);
  positive('QQBOT_GROUP_CONTEXT', 15);
  positive('QQBOT_GROUP_CONTEXT_MINUTES', 10);
  positive('QQBOT_GROUP_DEBOUNCE_MS', 6000);
  positive('QQBOT_GROUP_COOLDOWN_MS', 120_000);
  positive('QQBOT_GROUP_ENGAGED_COOLDOWN_MS', 15_000);
  positive('QQBOT_GROUP_MIN_MESSAGES', 2);
  positive('QQBOT_GROUP_WINDOW_MS', 90_000);
  boolean('QQBOT_GROUP_IGNORE_BOTS', true);
  nonnegative('QQBOT_GROUP_GAP_MS', DEFAULT_STRAND_GAP_MS);
  positive('QQBOT_GROUP_GAP_MAX_WAIT_MS', 300_000);
  nonnegative('QQBOT_RECHECK_MINUTES', 10);
  boolean('QQBOT_WARMUP', false);
  positive('QQBOT_WARMUP_INTERVAL_MS', 3_600_000);
  positive('QQBOT_WARMUP_SLOT_MS', 7_200_000, { min: 300_000, max: 43_200_000 });
  ratio('QQBOT_WARMUP_CHANCE', 0.5);
  ratio('QQBOT_WARMUP_MIN_CHANCE', 0.1);
  positive('QQBOT_WARMUP_ENGAGE_WINDOW_MS', 600_000);
  nonnegative('QQBOT_WARMUP_GAP_MS', 1_800_000);
  positive('QQBOT_WARMUP_QUIET_MS', 300_000);
  positive('QQBOT_WARMUP_TICK_MS', 30_000);
  positive('QQBOT_MORNING_GRACE_MS', 3_600_000);
  boolean('QQBOT_SELFCARE', false);
  positive('QQBOT_SELFCARE_QUIET_MS', 40 * 60_000);
  positive('QQBOT_SELFCARE_HUNGRY', 25);
  positive('QQBOT_SELFCARE_GAP_MS', 45 * 60_000);
  positive('QQBOT_SELFCARE_LIFE_EVERY_MS', 3 * 60 * 60_000);
  ratio('QQBOT_SELFCARE_LIFE_CHANCE', 0.5);
  boolean('QQBOT_ANNOUNCE', false);
  // 盯梢 → 网站「异界新闻」/ QQ 私聊推送（2026-11-10）：
  // 库路径为空 = 两处都不启用（默认行为不变）；QQ 推送还要显式开 QQBOT_FEED_QQ。
  // 2026-12-22：价格变动情报取消，QQ 推送只推 new 新条目；原 PRICE_PCT 参数已退休。
  // ⚠️ 这 7 项都是 runtime / 非敏感 —— `content/local/instance.json` 可按实例覆盖
  //    （生产不需要改 .env，部署通道也只写 C 区 content/**）。
  boolean('QQBOT_FEED_NEWS', true);
  text('QQBOT_FEED_DB', '');
  positive('QQBOT_FEED_NEWS_LIMIT', 20, { max: 50 });
  boolean('QQBOT_FEED_QQ', false);
  text('QQBOT_FEED_QQ_C2C', '');
  positive('QQBOT_FEED_QQ_INTERVAL_MS', 60_000, { min: 5_000, max: 3_600_000 });
  positive('QQBOT_FEED_QQ_MAX_PER_TICK', 3, { max: 20 });
  boolean('QQBOT_STATS', true);
  boolean('QQBOT_STAT_DELTA_LINE', true);
  boolean('QQBOT_STATS_MONEY', true);
  boolean('QQBOT_STATS_ILLNESS', true);
  boolean('QQBOT_SERIOUS_GUARD', true);
  boolean('QQBOT_TOOLS', false);
  boolean('QQBOT_TOOLS_MODEL_FN', false);
  nonnegative('QQBOT_TOOLS_MAX_ROUNDS', 3);
  // 非 @ 的群消息也允许触发「搜本/搜图」的确定性指令（2026-11-24 主人拍板：普通用户
  // 不会每次都 @；只服务这两个组件，不扩到其它命令）。默认关 = 旧行为。
  boolean('QQBOT_SEARCH_ANY_MESSAGE', false);
  nonnegative('QQBOT_SEARCH_TIMEOUT_SECONDS', 20);
  nonnegative('QQBOT_SEARCH_DAILY_LIMIT_CNY', 1);
  boolean('QQBOT_NARRATION', false);
  nonnegative('QQBOT_NARRATION_COOLDOWN_SECONDS', 20);
  nonnegative('QQBOT_NARRATION_TIMEOUT_SECONDS', 45);
  boolean('QQBOT_EXPLOSION', false);
  nonnegative('QQBOT_EXPLOSION_COOLDOWN_SECONDS', 90);
  nonnegative('QQBOT_EXPLOSION_DELAY_MS', 1000);
  nonnegative('QQBOT_EXPLOSION_BEATS_MAX', 4);
  boolean('QQBOT_SPOKEN_SPLIT', true);
  nonnegative('QQBOT_SPOKEN_MAX_CHARS', 60);
  nonnegative('QQBOT_SPOKEN_BASE_DELAY_MS', 500);
  nonnegative('QQBOT_SPOKEN_PER_CHAR_MS', 40);
  nonnegative('QQBOT_SPOKEN_MIN_DELAY_MS', 400);
  nonnegative('QQBOT_SPOKEN_MAX_DELAY_MS', 4000);
  ratio('QQBOT_SPOKEN_EMOJI_CHANCE', 0.12);
  // 「按回复内容选表情」(2026-12-11):迁移入口的真库装饰总开关。默认开;
  // 显式关掉 = 迁移入口**只发纯文字**,不回退旧 40 池随机抽。
  boolean('QQBOT_SPOKEN_EMOJI_LIBRARY', true);
  boolean('QQBOT_MEMORY', true);
  positive('QQBOT_MEMORY_BUDGET', 1400);
  positive('QQBOT_MEMORY_RECENT', 10);
  boolean('QQBOT_MEMORY_LONGTERM', true);
  positive('QQBOT_MEMORY_LONGTERM_BUDGET', 300);
  positive('QQBOT_MEMORY_LONGTERM_LIMIT', 3);
  nonnegative('QQBOT_MEMORY_ARCHIVE_MINUTES', 15);
  nonnegative('QQBOT_MEMORY_CONSOLIDATE_MINUTES', 360);
  positive('QQBOT_MEMORY_NOTE_TTL_DAYS', 3);
  positive('QQBOT_MEMORY_CONSOLIDATE_WINDOW_DAYS', 3);
  boolean('QQBOT_MEMORY_LATEST_ONLY', true);
  // 健康事实生命周期(C 刀 A):短期自述的有效期与"我没事"提示的有效期。
  // 默认值是【暂定】档(72h / 48h),0 = 分别回滚到旧读行为 / 不写提示。
  nonnegative('QQBOT_MEMORY_HEALTH_WINDOW_HOURS', 72);
  nonnegative('QQBOT_MEMORY_HEALTH_DENIAL_HOURS', 48);
  // 旧派生内容(常驻块/洞察)读闸:默认停用旧口径,1 = 审计/回滚时放回注入。
  boolean('QQBOT_MEMORY_LEGACY_DERIVED', false);
  boolean('QQBOT_MEMORY_ENTITY', true);
  ratio('QQBOT_MEMORY_ENTITY_BOOST', 0.3);
  boolean('QQBOT_MEMORY_BLOCKS', true);
  nonnegative('QQBOT_MEMORY_BLOCKS_CHARS', 200);
  nonnegative('QQBOT_MEMORY_BLOCKS_HOURS', 20);
  nonnegative('QQBOT_MEMORY_BLOCKS_TIMEOUT_SECONDS', 45);
  boolean('QQBOT_MEMORY_INSIGHTS', true);
  nonnegative('QQBOT_MEMORY_INSIGHTS_EVERY_HOURS', 20);
  nonnegative('QQBOT_MEMORY_INSIGHTS_INPUT_NOTES', 30);
  nonnegative('QQBOT_MEMORY_INSIGHTS_MAX_PER_RUN', 3);
  nonnegative('QQBOT_MEMORY_INSIGHTS_CHARS', 120);
  nonnegative('QQBOT_MEMORY_INSIGHTS_TIMEOUT_SECONDS', 45);
  boolean('QQBOT_MEMORY_SUMMARY', true);
  positive('QQBOT_MEMORY_SUMMARY_CHARS', 400);
  positive('QQBOT_MEMORY_SUMMARY_BUDGET', 480);
  nonnegative('QQBOT_MEMORY_SUMMARY_TIMEOUT_SECONDS', 45);
  nonnegative('QQBOT_MEMORY_SUMMARY_MIN_INTERVAL_MINUTES', 180);
  positive('QQBOT_MEMORY_SUMMARY_SESSION_CALLS', 20);
  boolean('QQBOT_MEMORY_EMBEDDING', false);
  nonnegative('QQBOT_MEMORY_EMBEDDING_TIMEOUT_MS', 800);
  boolean('QQBOT_MEMORY_EMBED_BACKFILL', true);
  positive('QQBOT_MEMORY_EMBED_BACKFILL_LIMIT', 64);
  boolean('QQBOT_MEMORY_FTS', true);
  positive('QQBOT_MEMORY_FTS_LIMIT', 50);
  boolean('QQBOT_MEMORY_KB', false);
  nonnegative('QQBOT_MEMORY_KB_BUDGET_CHARS', 600);
  nonnegative('QQBOT_MEMORY_KB_MAX_CHUNKS', 2);
  // 实例级"百科说明"授权(F2):只关 kb 事实块尾部那一段措辞;knowledge 授权由每轮
  // decision 决定 —— 关掉它不装傻、不禁常识/角色 KB 事实,显式 task 也不会因此变 chat。
  boolean('QQBOT_MEMORY_KB_ENCY', true);
  positive('QQBOT_MEMORY_NOTE_LIMIT', 1);
  positive('QQBOT_MEMORY_RECENCY_WEIGHT_X10', 5);
  nonnegative('QQBOT_KAOMOJI_BREAK_WIDTH', 32);
  boolean('QQBOT_POKE', true);
  ratio('QQBOT_POKE_REPLY_CHANCE', 0.35);
  boolean('QQBOT_FACE', true);
  ratio('QQBOT_FACE_REPLY_CHANCE', 0.15);
  nonnegative('QQBOT_INTERACTION_COOLDOWN_MS', 180_000);
  boolean('QQBOT_MOOD', true);
  positive('QQBOT_MOOD_TTL_MS', 600_000);
  ratio('QQBOT_MOOD_KAOMOJI_CHANCE', 0.3);
  boolean('QQBOT_MOOD_HARD_TRUNCATE', true);
  boolean('QQBOT_ECONOMY', true);
  boolean('QQBOT_ECONOMY_TASKS', true);
  boolean('QQBOT_ECONOMY_EVENTS', true);
  boolean('QQBOT_GROWTH', true);
  boolean('QQBOT_GROWTH_CONCEPTS', true);
  boolean('QQBOT_PANEL', false);
  positive('QQBOT_PANEL_PORT', 8799);
  positive('QQBOT_PANEL_CODE_LENGTH', 6);
  positive('QQBOT_PANEL_REFRESH_MS', 5000);
  boolean('QQBOT_ACCOUNTS', true);
  boolean('QQBOT_ACCOUNTS_OPEN', false);
  boolean('QQBOT_ACCOUNTS_REQUIRE_FOR_ACTIONS', false);
  positive('QQBOT_REPLY_TIMEOUT_MS', DEFAULTS.replyTimeoutMs);
  positive('QQBOT_MAX_CHARS', DEFAULTS.maxChars);
  positive('QQBOT_MAX_CONCURRENCY', DEFAULTS.maxConcurrency);
  // Remaining non-helper inputs, including old aliases and deliberately special switches.
  deployment('QQ_APP_ID', 'string', '', { sensitive: true });
  deployment('QQ_CLIENT_SECRET', 'string', '', { sensitive: true });
  deployment('QQ_API_BASE', 'url', DEFAULTS.apiBase);
  deployment('QQBOT_ENV_FILE', 'path', undefined);
  deployment('QQBOT_PARAMS_FILE', 'path', undefined);
  deployment('QQBOT_WORKSPACE', 'path', undefined);
  for (const [id, fallback] of Object.entries({
    QQBOT_LOCK_FILE: undefined, QQBOT_LEGACY_STATE_FILE: undefined,
    QQBOT_STATE_DB: undefined, QQBOT_MEMORY_DB: undefined, QQBOT_REPORT_STATS_DB: undefined,
    QQBOT_MEITU_DB: undefined, QQBOT_CATALOG_DB: undefined, QQBOT_LOG_FILE: undefined,
    QQBOT_MEITU_ROOT: 'data/meitu-images', QQBOT_MEITU_ALIAS: 'data/meitu-alias.json',
    QQBOT_MEITU_LINES: 'data/meitu-lines.json', QQBOT_MEITU_THUMBS: 'data/meitu',
    QQBOT_JM_ROOT: 'data/demo/jm-images',
  })) deployment(id, 'path', fallback, id === 'QQBOT_LEGACY_STATE_FILE' ? { emptyAsUnset: false } : {});
  text('QQBOT_DSH_PROFILE', DEFAULTS.profile, { validate: (value) => { parsers.profile(value); return true; } });
  text('QQBOT_DSH_COMMAND', DEFAULTS.command);
  text('QQBOT_DSH_PROVIDER', DEFAULTS.provider);
  text('QQBOT_DSH_MODEL', DEFAULTS.model);
  text('QQBOT_DSH_REASONING_EFFORT', undefined);
  complex('QQBOT_ENGINE', 'own', parsers.engine);
  positive('QQBOT_OWN_INPUT_TOKEN_LIMIT', undefined, { parse: parsers.inputTokenLimit });
  for (const id of ['QQBOT_LLM_KEY', 'QQBOT_LLM_DREAM_KEY', 'QQBOT_SEARCH_KEY', 'QQBOT_PANEL_TOKEN', 'QQBOT_PANEL_CODE']) {
    deployment(id, 'string', id === 'QQBOT_LLM_KEY' ? undefined : '', {
      sensitive: true,
      ...(id.startsWith('QQBOT_LLM_') ? { validate: (value) => normalizeApiKey(value).ok } : {}),
    });
  }
  // Validation only: retain original raw strings in inputs and the legacy output.
  // The model-slot normalizers remain the single rules for endpoint/model/key.
  deployment('QQBOT_LLM_BASEURL', 'url', undefined, { validate: (value) => normalizeBaseUrl(value).ok });
  deployment('QQBOT_LLM_DREAM_BASEURL', 'url', 'https://api.deepseek.com/v1', { validate: (value) => normalizeBaseUrl(value).ok });
  deployment('QQBOT_SEARCH_BASEURL', 'url', undefined);
  deployment('QQBOT_MEMORY_EMBEDDING_URL', 'url', undefined);
  deployment('QQBOT_PANEL_PUBLIC_URL', 'url', undefined);
  deployment('QQBOT_LLM_MODEL', 'string', undefined, { validate: (value) => normalizeModel(value).ok });
  deployment('QQBOT_LLM_DREAM_MODEL', 'string', 'deepseek-chat', { validate: (value) => normalizeModel(value).ok });
  text('QQBOT_MEMORY_EMBEDDING_MODEL', '');
  for (const id of ['QQBOT_LLM_REASONING_EFFORT', 'QQBOT_LLM_DREAM_REASONING_EFFORT']) complex(id, undefined, parsers.reasoningEffort);
  for (const id of ['QQBOT_LLM_MAX_TOKENS', 'QQBOT_LLM_DREAM_MAX_TOKENS']) positive(id, undefined, { parse: Number, validate: parsers.maxTokens });
  complex('QQBOT_ACCESS_MODE', 'allowlist', parsers.accessMode, { scope: 'deployment' });
  complex('QQBOT_MOOD_THEME', 'megumin', parsers.moodTheme);
  complex('QQBOT_BODY_THEME', undefined, parsers.bodyTheme);
  // 实例级**媒介表现**参数(S1 风格包接线):只选风格包 id,功能/授权/工具/预算都不在这里。
  // 合法值来自 `content/styles/*` 目录发现(见 config.js 的 enums);未知 id 在参数层
  // 就 fail closed(PARAM_VALUE),不落进任何内容包/world 包的数据白名单。
  complex('QQBOT_STYLE_PACK', 'legacy-online', parsers.stylePack);
  complex('QQBOT_WARMUP_MODE', 'random', parsers.warmupMode);
  complex('QQBOT_ANNOUNCE_MODE', 'character', parsers.announceMode);
  complex('QQBOT_ANNOUNCE_TARGETS', 'c2c', parsers.announceTargets);
  complex('QQBOT_ANNOUNCE_TRIGGER', 'confirm', parsers.announceTrigger);
  complex('QQBOT_GROWTH_ANNOUNCE', 'both', parsers.growthAnnounce);
  complex('QQBOT_MEITU_SOURCE', 'auto', parsers.meituSource);
  // JM 边车地址：默认 8790（本机 8765 常被占用；边车部署可改端口）。
  deployment('QQBOT_JM_API', 'url', 'http://127.0.0.1:8790');
  complex('QQBOT_GROUP_MODE', 'mention', parsers.groupMode);
  // Not a boolean env: only literal '0' disables it, even 'false' is on.
  complex('QQBOT_MEITU_PER_GROUP', true, (value) => String(value) !== '0');
  complex('QQBOT_SELFCARE_LIFE_TO', 'group', (value) => String(value).trim().toLowerCase() === 'c2c' ? 'c2c' : 'group');
  complex('QQBOT_KEYWORD_JITTER_MS', 'off', parsers.keywordJitter);
  complex('QQBOT_REPLY_JITTER_MS', `${DEFAULT_REPLY_JITTER_RANGE.minMs}-${DEFAULT_REPLY_JITTER_RANGE.maxMs}`, parsers.replyJitter);
  complex('QQBOT_WARMUP_SLEEP', null, parsers.sleep, { nullable: true });
  complex('QQBOT_WARMUP_MEAL_HOURS', DEFAULT_MEAL_WINDOWS, parsers.mealWindows);
  complex('QQBOT_MORNING', null, parsers.morning, { nullable: true });
  complex('QQBOT_GROUP_KEYWORDS', LOCAL_MOOD_BODY_CONTENT?.config.groupKeywords ?? ['示例助手', 'demo'], parsers.keywords);
  const csv = (value) => {
    if (Array.isArray(value)) {
      if (value.some((entry) => typeof entry !== 'string')) throw new Error('string list required');
      return value.join(',').split(',').map((entry) => entry.trim()).filter(Boolean);
    }
    return value.split(',').map((entry) => entry.trim()).filter(Boolean);
  };
  for (const id of ['QQBOT_ALLOWLIST', 'QQBOT_IDS', 'QQBOT_SELF_GROUP_IDS', 'QQBOT_MEITU_GROUPS',
    'QQBOT_JM_GROUPS',
    'QQBOT_GROUP_IGNORE_IDS', 'QQBOT_ADMIN_IDS', 'QQBOT_TOOLS_ALLOW', 'QQBOT_TOOLS_ALLOW_MUTATING',
    'QQBOT_WEBFETCH_ALLOW', 'QQBOT_SEARCH_ANY_IGNORE_NAMES',
    'QQBOT_STRIP_NAME_LABELS', 'QQBOT_PANEL_ALLOWED_HOSTS', 'QQBOT_ACCOUNTS_STAFF']) {
    complex(id, id === 'QQBOT_IDS' ? undefined : [], csv, {
      scope: ['QQBOT_ALLOWLIST', 'QQBOT_IDS', 'QQBOT_SELF_GROUP_IDS', 'QQBOT_ADMIN_IDS', 'QQBOT_PANEL_ALLOWED_HOSTS', 'QQBOT_ACCOUNTS_STAFF'].includes(id) ? 'deployment' : 'runtime',
    });
  }
  complex('QQBOT_GROUP_ADDRESS_MARKERS', ['你', '妳', '您', '汝'], csv);
  deployment('QQBOT_MEITU_PROXY', 'string', '');
  deployment('QQBOT_PANEL_HOST', 'string', '127.0.0.1');
  for (const id of ['QQBOT_MORNING_C2C', 'QQBOT_ANNOUNCE_C2C', 'QQBOT_GROWTH_C2C', 'QQBOT_SELFCARE_GROUP']) deployment(id, 'string', '');
  deployment('QQBOT_SELFCARE_C2C', 'string', undefined);
  text('QQBOT_REPORT_TARGET_NAME', LOCAL_MOOD_BODY_CONTENT?.config.reportTargetName ?? '示例助手');
  text('QQBOT_REPORT_TARGET_THEME', 'megumin');
  text('QQBOT_LOG_LEVEL', DEFAULTS.logLevel);
  nonnegative('QQBOT_STYLE_NUDGES', 1);
  add('QQBOT_SEARCH_PER_CALL_CNY', 'number', 0.0054, { parse: Number, validate: (value) => value > 0 });
  add('QQBOT_INTERACTION_WINDOW_MULTIPLIER', 'number', 2, { parse: (value) => {
    const parsed = Number(value);
    if (!Number.isFinite(parsed)) throw new Error('invalid multiplier');
    return parsed || 2;
  } });
  return Object.freeze(defs);
}
