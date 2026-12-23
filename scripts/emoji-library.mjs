#!/usr/bin/env node
/**
 * **Emoji 真库的离线命令行**(2026-12-10)。
 *
 * 面板以后只调 `src/emoji-library-store.js` 这份服务;本脚本是它的**离线入口** ——
 * 校验、查看生效库/版本、保存、显式加载。不做面板、不开 HTTP 写路由、不建 watcher、
 * 不在生产进程里试写。
 *
 * ## 用法(仓库根目录)
 *
 *     node scripts/emoji-library.mjs validate [--root <仓库根>] [--data-root <覆盖落点>] [--bot <id>] [--json]
 *     node scripts/emoji-library.mjs load     --bot <id> [--root <仓库根>] [--data-root <覆盖落点>] [--json]
 *     node scripts/emoji-library.mjs show     --bot <id> [--enabled-only] [--id <条目id>] [--limit <n>] [--json]
 *     node scripts/emoji-library.mjs save     --bot <id> --patch <完整覆盖.json> --expected-revision <n> [--json]
 *
 * `--root` = 库文件所在仓根(默认脚本上一级);`--data-root` = 覆盖文件落点(默认同 `--root`),
 * 覆盖文件固定在 `<data-root>/data/<bot>/emoji-library.json`。
 *
 * ## 退出码
 *
 *   0 成功
 *   2 用法错误(未知命令/缺 --bot/bot 名非法/缺 --patch 等)
 *   3 库或覆盖配置不合法(错误码在输出里);**盘上文件未被改动**
 *   4 修订号过期(`stale_revision`)—— 盘上文件一个字节都没动
 *   5 **已写入盘上文件，但未加载/未确认**(`write_readback_failed`)—— 盘上已是新内容,须重新 load
 *   6 **写入繁忙**(`write_busy`)—— 另一个进程持有该实例的独占锁;**未写盘**,稍后重试或按说明人工清锁
 *   1 其它(读写盘失败等)
 *
 * ## 一条硬规矩
 *
 * `save` 成功只代表**本地文件已保存**。本命令是**离线入口**,不接管运行中的 bot ——
 * 运行中的 bot 只在**启动时加载一次**库,改完库要**重启 bot** 才生效(本版没有热加载)。
 * 本命令自己这份 store 的 `runtimeWired` 如实是 `false`;不许把"文件已保存"冒称"bot 已加载"。
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createEmojiLibraryStore, EMOJI_LIBRARY_FILE } from '../src/emoji-library-store.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BOT_ID = /^[a-z0-9][a-z0-9_-]*$/u;
const COMMANDS = new Set(['validate', 'load', 'show', 'save']);
const VALUE_FLAGS = new Set(['--root', '--data-root', '--bot', '--patch', '--expected-revision', '--id', '--limit']);
const BOOLEAN_FLAGS = new Set(['--json', '--enabled-only', '--help', '-h']);

const EXIT = Object.freeze({ ok: 0, other: 1, usage: 2, invalid: 3, stale: 4, writtenNotLoaded: 5, busy: 6 });

function parseArgs(argv) {
  const out = { flags: new Set() };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (BOOLEAN_FLAGS.has(token)) { out.flags.add(token); continue; }
    if (VALUE_FLAGS.has(token)) {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) throw new UsageError(`${token} 缺值`);
      out[token.slice(2)] = value;
      i += 1;
      continue;
    }
    throw new UsageError(`未知参数：${token}`);
  }
  return out;
}

class UsageError extends Error {}

function storeFor(root, dataRoot, bot) {
  const file = path.join(dataRoot, 'data', bot, EMOJI_LIBRARY_FILE);
  return createEmojiLibraryStore({ file, rootDir: root, log: { warn() {}, info() {}, error() {} } });
}

function emit(args, payload, lines) {
  if (args.flags.has('--json')) {
    process.stdout.write(`${JSON.stringify(payload)}\n`);
  } else {
    for (const line of lines) process.stdout.write(`${line}\n`);
  }
}

function summaryOf(store) {
  const info = store.info();
  const snapshot = store.effective();
  return {
    ok: info.problem === '' && snapshot !== null,
    problem: info.problem,
    source: info.source,
    loadedRevision: info.loadedRevision,
    unicodeVersion: info.unicodeVersion,
    counts: info.counts,
    file: info.file,
    runtimeWired: info.runtimeWired,
  };
}

/**
 * 把 `save()` 的结果翻译成给人看的几行。
 *
 * 抽成纯函数是为了让"CLI 到底怎么措辞"可判据 —— 措辞错了比返回码错了更难发现。
 */
export function describeSaveResult(result) {
  if (result.ok) {
    return [
      '已保存。',
      '运行中的 bot：只在启动时加载一次库 —— 改完库要重启 bot 才生效（本版没有热加载）。本命令是离线入口，不接管运行中的 bot。',
    ];
  }
  if (result.written === true) {
    // 盘上已经是新内容:措辞绝不能让人以为"盘上没改"。
    return [
      `已写入盘上文件，但未加载/未确认：${result.error}${result.detail ? `（${result.detail}）` : ''}`,
      '盘上文件已是新内容 —— 请重新 load 核对，别当成没写进去。',
      '运行中的 bot：只在启动时加载一次库 —— 改完库要重启 bot 才生效（本版没有热加载）。本命令是离线入口，不接管运行中的 bot。',
    ];
  }
  return [
    `未保存：${result.error}${result.detail ? `（${result.detail}）` : ''}`,
    '盘上文件未被改动。',
  ];
}

async function main() {
  const argv = process.argv.slice(2);
  const command = argv[0];
  if (command === undefined || command === '--help' || command === '-h') {
    process.stdout.write('用法见文件头；命令：validate / load / show / save\n');
    return EXIT.usage;
  }
  if (!COMMANDS.has(command)) {
    process.stderr.write(`未知命令：${command}\n`);
    return EXIT.usage;
  }
  let args;
  try {
    args = parseArgs(argv.slice(1));
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    return EXIT.usage;
  }
  const root = path.resolve(args.root ?? ROOT);
  // 覆盖文件落点可与库文件分开(`--data-root`),这样验证/演示不会往仓库的 data/ 里写东西。
  const dataRoot = path.resolve(args['data-root'] ?? root);
  const bot = args.bot;
  if (bot !== undefined && !BOT_ID.test(bot)) {
    process.stderr.write('bot 名非法（只允许小写字母/数字/下划线/连字符，且以字母数字开头）\n');
    return EXIT.usage;
  }
  if (command !== 'validate' && bot === undefined) {
    process.stderr.write('该命令必须给 --bot（覆盖按 bot 实例隔离）\n');
    return EXIT.usage;
  }

  // `validate` 不给 --bot 时只校验默认库 —— 公开候选树就是这么验的。
  const store = bot === undefined
    ? createEmojiLibraryStore({
      file: path.join(dataRoot, 'data', '__no_instance__', EMOJI_LIBRARY_FILE),
      rootDir: root,
      log: { warn() {}, info() {}, error() {} },
    })
    : storeFor(root, dataRoot, bot);

  if (command === 'validate' || command === 'load') {
    const loaded = store.load();
    const summary = summaryOf(store);
    const lines = [
      `默认库：${path.relative(root, store.info().defaultLibraryFile)}`,
      `官方数据：Unicode ${summary.unicodeVersion ?? '?'}`,
      `生效来源：${summary.source}`,
      `修订号：${summary.loadedRevision}`,
      summary.counts
        ? `条目 ${summary.counts.total} / 可发送 ${summary.counts.sendable} / 启用 ${summary.counts.enabled} / 待审核 ${summary.counts.pending} / 已修正 ${summary.counts.normalized}`
        : '条目：（未生效）',
      summary.problem === '' ? '问题码：无' : `问题码：${summary.problem}`,
    ];
    if (bot !== undefined) lines.push(`覆盖文件：${path.relative(root, summary.file)}`);
    lines.push('运行中的 bot：只在启动时加载一次库；本命令是离线入口，不接管运行中的 bot（改库后需重启才生效，本版无热加载）');
    emit(args, { command, ...summary, loaded: loaded.ok }, lines);
    if (!loaded.ok) return EXIT.invalid;
    return EXIT.ok;
  }

  if (command === 'show') {
    const loaded = store.load();
    const snapshot = store.effective();
    if (!loaded.ok || snapshot === null) {
      emit(args, { command, ...summaryOf(store), entries: [] }, [`未生效：${store.info().problem}`]);
      return EXIT.invalid;
    }
    let entries = snapshot.entries;
    if (args.flags.has('--enabled-only')) entries = entries.filter((one) => one.sendable);
    if (args.id !== undefined) entries = entries.filter((one) => one.id === args.id);
    const limit = args.limit === undefined ? 20 : Number.parseInt(args.limit, 10);
    if (!Number.isInteger(limit) || limit < 1) {
      process.stderr.write('--limit 必须是正整数\n');
      return EXIT.usage;
    }
    const shown = entries.slice(0, limit);
    const lines = [
      `来源=${snapshot.source} 修订=${snapshot.revision} 条目=${snapshot.counts.total} 启用=${snapshot.counts.enabled}`,
      ...shown.map((one) => [
        `#${String(one.preference).padStart(3)}`,
        one.glyph ?? '（无规范字形）',
        one.id,
        one.sendable ? '可发' : '不可发',
        one.review,
        one.usages.map((usage) => usage.label).join(' / ') || '（未标注用法）',
      ].join('  ')),
      `（显示 ${shown.length}/${entries.length} 条）`,
    ];
    emit(args, { command, ...summaryOf(store), entries: shown }, lines);
    return EXIT.ok;
  }

  // save
  if (args.patch === undefined) {
    process.stderr.write('save 必须给 --patch <完整覆盖.json>\n');
    return EXIT.usage;
  }
  if (args['expected-revision'] === undefined) {
    process.stderr.write('save 必须给 --expected-revision <盘上当前修订号；没有覆盖文件时为 0>\n');
    return EXIT.usage;
  }
  const expectedRevision = Number.parseInt(args['expected-revision'], 10);
  if (!Number.isInteger(expectedRevision) || expectedRevision < 0) {
    process.stderr.write('--expected-revision 必须是非负整数\n');
    return EXIT.usage;
  }
  let document;
  try {
    document = JSON.parse(fs.readFileSync(path.resolve(args.patch), 'utf8'));
  } catch {
    emit(args, { command, ok: false, error: 'bad_json' }, ['覆盖文件读不出来或不是 JSON（bad_json）']);
    return EXIT.invalid;
  }
  const saved = await store.save(document, { expectedRevision });
  if (!saved.ok) {
    emit(args, { command, ...saved, runtimeWired: store.info().runtimeWired }, describeSaveResult(saved));
    if (saved.error === 'stale_revision') return EXIT.stale;
    if (saved.error === 'write_busy') return EXIT.busy;
    return saved.written === true ? EXIT.writtenNotLoaded : EXIT.invalid;
  }
  const summary = summaryOf(store);
  emit(args, { command, ...saved, ...summary }, [
    `已保存到 ${path.relative(root, summary.file)}（修订号 ${saved.revision}）`,
    `生效来源：${summary.source}；条目 ${summary.counts.total} / 启用 ${summary.counts.enabled}`,
    ...describeSaveResult(saved).slice(1),
  ]);
  return EXIT.ok;
}

const SELF_FILE = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(SELF_FILE)) {
  process.exitCode = await main();
}
