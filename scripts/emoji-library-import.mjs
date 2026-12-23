#!/usr/bin/env node
/**
 * **Emoji 真库种子导入器**(2026-12-10)。
 *
 * 把主人指定的**表达用聚合榜**(CSV:rank / emoji / count / codepoints / variants)
 * 变成随仓发布的默认库 `content/emoji/emoji-library.default.json`。
 *
 * ## 硬规矩
 *
 * 1. **种子只从参数给**:CSV 路径必须显式传 `--csv`,本文件**不写任何私有路径**;
 *    不重扫聊天语料、不用含 @昵称 的字面榜、不用全量榜补数。
 * 2. **落盘文件不含私有信息**:只写规范字形、码位、官方英文名、搜索词、原榜相对顺序、
 *    启停与通用用法标签。**精确频次、语料出处/路径、群名、昵称、成员 ID、样本一律不写**;
 *    逐行对账明细只进 `--report`(**不随仓**)。
 * 3. **规范判据只有一处**:全部走 `src/emoji-library.js` 的 `parseEmojiTest` / `normalizeEmoji`,
 *    本文件不自己判断"像不像 emoji"。
 * 4. **在库里 ≠ 允许自动使用**:只有进了下方 `CURATION` 表的条目才 `enabled:true`;
 *    未标注的长尾保留在库里可查,默认不自动发送。`🟨`/`🦌` 这类没有确定用法的符号
 *    **不因为排位高就硬编含义**。
 * 5. **稳定 ID 由规范码位派生**(`emoji-1f62d` / `emoji-1f590-1f3fb`),与排名、名称、启停无关;
 *    落盘后以文件为准,加载端**不重算** ID。
 *
 * 用法:
 *   node scripts/emoji-library-import.mjs --csv <种子.csv> [--std <emoji-test.txt>]
 *        [--out <默认库.json>] [--report <私有对账.json>]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EMOJI_LIBRARY_DEFAULT_FILE,
  EMOJI_LIBRARY_SCHEMA_VERSION,
  EMOJI_TEST_FILE,
  EMOJI_UNICODE_VERSION,
  affectForEmojiInfo,
  codepointsOf,
  displayCodepoints,
  normalizeEmoji,
  parseEmojiTest,
  validateLibraryDocument,
} from '../src/emoji-library.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * 首版启用集(人工标注,共 78 条)。
 *
 * 判据:**只有"情绪脸"里含义不依赖上下文、且不指向他人的**才允许自动使用。
 * 刻意不启用:手部/肢体(含义强依赖语境)、爱心/情感符号、物件/动物/旗帜/食物、
 * 纯符号(旧池的教训:抽到就"像在随机发表情")、以及 `face-costume` 那一组(不是语气)。
 * `😡`/`😠`/`😤` 只作**玩笑式抗议**候选,禁用场景写死,不许对人发火。
 */
const CURATION = new Map(Object.entries({
  // face-concerned
  '1F62D': { label: '夸张的哭/崩溃（玩梗）', aliases: ['夸张的哭', '哭崩'], forbidden: ['grief', 'serious-comfort'] },
  '1F631': { label: '惊吓/震惊', aliases: ['惊吓'], forbidden: ['grief'] },
  '1F626': { label: '糟了/惊讶', aliases: ['糟了'], forbidden: ['grief'] },
  '1F628': { label: '害怕/紧张', aliases: ['害怕'], forbidden: ['grief'] },
  '1F62B': { label: '累瘫/疲惫', aliases: ['累瘫'], forbidden: ['grief'] },
  '1F630': { label: '紧张冒汗', aliases: ['紧张冒汗'], forbidden: ['grief'] },
  '1F623': { label: '忍耐/难受', aliases: ['忍耐'], forbidden: ['grief'] },
  '1F97A': { label: '委屈/恳求', aliases: ['委屈'], forbidden: ['grief'] },
  '1F616': { label: '为难/纠结', aliases: ['纠结'], forbidden: ['grief'] },
  '1F61E': { label: '失望', aliases: ['失望'], forbidden: ['grief'] },
  '1F633': { label: '脸红/尴尬', aliases: ['脸红'], forbidden: [] },
  '1FAE4': { label: '撇嘴/勉强', aliases: ['撇嘴'], forbidden: [] },
  '1F629': { label: '心累', aliases: ['心累'], forbidden: ['grief'] },
  '1F979': { label: '忍哭/感动', aliases: ['忍哭'], forbidden: ['grief'] },
  '1F622': { label: '难过流泪', aliases: ['难过流泪'], forbidden: ['grief', 'serious-comfort'] },
  '1F62F': { label: '屏息/惊讶', aliases: ['屏息'], forbidden: [] },
  '2639 FE0F': { label: '不满/皱眉', aliases: ['皱眉'], forbidden: ['grief'] },
  '1F613': { label: '尴尬汗/无奈', aliases: ['尴尬汗'], forbidden: [] },
  '1F61F': { label: '担心', aliases: ['担心'], forbidden: ['grief'] },
  '1F625': { label: '松口气又难过', aliases: ['松口气'], forbidden: ['grief'] },
  '1F627': { label: '痛苦/焦虑', aliases: ['痛苦'], forbidden: ['grief'] },
  // face-smiling
  '1F607': { label: '装乖/无辜', aliases: ['装乖'], forbidden: [] },
  '1F602': { label: '笑出泪', aliases: ['笑出泪'], forbidden: [] },
  '1F604': { label: '开心', aliases: ['开心'], forbidden: [] },
  '1F923': { label: '笑到打滚', aliases: ['笑到打滚'], forbidden: [] },
  '1F601': { label: '咧嘴笑', aliases: ['咧嘴笑'], forbidden: [] },
  '1F605': { label: '擦汗笑/尴尬', aliases: ['擦汗笑'], forbidden: [] },
  '1F60A': { label: '微笑', aliases: ['微笑'], forbidden: [] },
  '1F606': { label: '眯眼笑', aliases: ['眯眼笑'], forbidden: [] },
  '1F603': { label: '大笑', aliases: ['大笑'], forbidden: [] },
  '1F643': { label: '反讽/无语', aliases: ['反讽'], forbidden: [] },
  '1F642': { label: '浅笑（易读成敷衍）', aliases: ['浅笑'], forbidden: ['mocking-person'] },
  '1F609': { label: '眨眼/俏皮', aliases: ['眨眼'], forbidden: [] },
  // face-unwell
  '1F975': { label: '热/上火', aliases: ['热'], forbidden: [] },
  '1F976': { label: '冷/冻', aliases: ['冷'], forbidden: [] },
  '1F922': { label: '反胃/嫌弃', aliases: ['反胃'], forbidden: [] },
  '1F92E': { label: '吐了/嫌弃', aliases: ['吐了'], forbidden: [] },
  '1F912': { label: '发烧/不舒服', aliases: ['发烧'], forbidden: ['serious-comfort'] },
  '1F635': { label: '晕/懵', aliases: ['晕'], forbidden: [] },
  '1F974': { label: '晕乎/微醺', aliases: ['晕乎'], forbidden: [] },
  '1F915': { label: '受伤', aliases: ['受伤'], forbidden: ['serious-comfort'] },
  '1F92F': { label: '脑袋炸了/震惊', aliases: ['脑袋炸了'], forbidden: [] },
  '1F927': { label: '打喷嚏/感冒', aliases: ['打喷嚏'], forbidden: [] },
  // face-neutral-skeptical
  '1F60F': { label: '坏笑/得意', aliases: ['坏笑'], forbidden: ['mocking-person'] },
  '1F642 200D 2194 FE0F': { label: '摇头/不是', aliases: ['摇头'], forbidden: [] },
  '1F644': { label: '翻白眼/无语', aliases: ['翻白眼'], forbidden: ['mocking-person'] },
  '1F610': { label: '冷场/面无表情', aliases: ['冷场'], forbidden: [] },
  '1F612': { label: '不爽/无语', aliases: ['不爽'], forbidden: ['mocking-person'] },
  '1F928': { label: '挑眉/怀疑', aliases: ['挑眉'], forbidden: [] },
  '1F611': { label: '面无表情', aliases: ['无表情'], forbidden: [] },
  '1F636': { label: '无话可说', aliases: ['无话可说'], forbidden: [] },
  '1F910': { label: '闭嘴/保密', aliases: ['闭嘴'], forbidden: [] },
  // face-negative(只留玩笑式抗议那三条)
  '1F621': { label: '玩笑式抗议/气鼓鼓（不对人发火）', aliases: ['气鼓鼓'], forbidden: ['conflict', 'anger-at-person', 'grief'] },
  '1F620': { label: '生气（玩梗）', aliases: ['生气'], forbidden: ['conflict', 'anger-at-person', 'grief'] },
  '1F624': { label: '哼/不服气', aliases: ['哼'], forbidden: ['conflict', 'anger-at-person'] },
  // face-affection(只留不指向具体人的三条)
  '1F929': { label: '星星眼/兴奋', aliases: ['星星眼'], forbidden: [] },
  '263A FE0F': { label: '温和微笑', aliases: ['温和微笑'], forbidden: [] },
  '1F972': { label: '笑中带泪/苦笑', aliases: ['笑中带泪'], forbidden: ['grief'] },
  // face-tongue
  '1F92A': { label: '搞怪/发疯', aliases: ['搞怪'], forbidden: [] },
  '1F60B': { label: '好吃/满足', aliases: ['好吃'], forbidden: [] },
  '1F61C': { label: '眨眼吐舌', aliases: ['眨眼吐舌'], forbidden: [] },
  '1F61D': { label: '眯眼吐舌', aliases: ['眯眼吐舌'], forbidden: [] },
  '1F61B': { label: '吐舌', aliases: ['吐舌'], forbidden: [] },
  // face-hand
  '1F914': { label: '思考/琢磨', aliases: ['思考'], forbidden: [] },
  '1F917': { label: '抱抱/欢迎', aliases: ['抱抱'], forbidden: [] },
  '1FAE1': { label: '收到/敬礼', aliases: ['收到'], forbidden: [] },
  '1F92D': { label: '偷笑/捂嘴', aliases: ['偷笑'], forbidden: [] },
  '1FAE3': { label: '偷看/不敢看', aliases: ['偷看'], forbidden: [] },
  // face-sleepy
  '1F924': { label: '馋/流口水', aliases: ['馋'], forbidden: [] },
  '1F634': { label: '困了/睡了', aliases: ['困了'], forbidden: [] },
  '1F62A': { label: '犯困', aliases: ['犯困'], forbidden: [] },
  '1F60C': { label: '安心/松口气', aliases: ['安心'], forbidden: [] },
  '1F614': { label: '沉思/低落', aliases: ['低落'], forbidden: ['grief'] },
  // face-glasses
  '1F60E': { label: '墨镜/酷', aliases: ['墨镜'], forbidden: [] },
  '1F913': { label: '学霸/书呆', aliases: ['学霸'], forbidden: [] },
  '1F9D0': { label: '细看/审查', aliases: ['细看'], forbidden: [] },
  // face-hat
  '1F973': { label: '庆祝/开派对', aliases: ['庆祝'], forbidden: [] },
  '1F920': { label: '牛仔/得意', aliases: ['牛仔'], forbidden: [] },
}));

/**
 * 只标注用法、**不启用**的条目:用来说明"仅明确话题时使用"这种形状已经支持,
 * 但是否启用由主人决定(话题机制尚不存在,本轮不擅自启用)。
 * 含义取自 emoji 本身,**不是**从群语料里读出来的群内梗。
 */
const TOPIC_BOUND = new Map(Object.entries({
  '1F6EB': {
    label: '出发/起飞',
    topicHint: '出发、起飞、赶行程',
    reason: '用法标注为「仅明确话题时使用」；是否启用由主人决定，本轮不启用',
  },
}));

/** 待审核条目的说明(没有规范字形,永远不可发送)。 */
const PENDING_NOTES = new Map([
  ['1F336 FE0E', {
    name: 'hot pepper (text-presentation variant)',
    reason: '原形为 U+1F336 U+FE0E（文本呈现选择符），不在官方 emoji 表内；保留榜项，禁止自动发送',
  }],
  ['1F9B1', {
    name: 'curly hair (emoji component)',
    reason: 'U+1F9B1 在官方表中是 component（发色组件），单独出现不是 emoji；保留榜项，禁止自动发送',
  }],
]);

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--csv') out.csv = argv[++i];
    else if (key === '--std') out.std = argv[++i];
    else if (key === '--out') out.out = argv[++i];
    else if (key === '--report') out.report = argv[++i];
    else if (key === '--help' || key === '-h') out.help = true;
    else throw new Error(`未知参数：${key}`);
  }
  return out;
}

function parseCsvLine(line) {
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i += 1; } else quoted = false;
      } else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

function idOf(codepoints) {
  return `emoji-${codepoints.toLowerCase().split(' ').join('-')}`;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.csv) {
    console.log('用法: node scripts/emoji-library-import.mjs --csv <种子.csv> [--std <emoji-test.txt>] [--out <默认库.json>] [--report <私有对账.json>]');
    return 2;
  }
  const stdFile = args.std ?? path.join(ROOT, EMOJI_TEST_FILE);
  const outFile = args.out ?? path.join(ROOT, EMOJI_LIBRARY_DEFAULT_FILE);
  const std = parseEmojiTest(fs.readFileSync(stdFile, 'utf8'));
  if (std.unicodeVersion !== EMOJI_UNICODE_VERSION) {
    throw new Error(`官方数据版本不符：${std.unicodeVersion} ≠ ${EMOJI_UNICODE_VERSION}`);
  }

  const csv = fs.readFileSync(args.csv, 'utf8').replace(/^\uFEFF/u, '');
  const lines = csv.split(/\r?\n/u).filter((one) => one !== '');
  const header = parseCsvLine(lines[0]);
  if (header.join(',') !== 'rank,emoji,count,codepoints,variants') {
    throw new Error(`种子表头不符：${header.join(',')}`);
  }

  const entries = [];
  const report = {
    rows: 0,
    seedCountSum: 0,
    canonical: 0,
    normalized: [],
    pending: [],
    ambiguous: [],
    enabled: 0,
    aliasCollisions: [],
    csvCodepointsMismatch: [],
    pendingWithoutNote: [],
  };
  const usedIds = new Set();
  const aliasOwner = new Map();

  for (const line of lines.slice(1)) {
    const [rankText, display, countText, csvCodepoints] = parseCsvLine(line);
    const rank = Number.parseInt(rankText, 10);
    if (!Number.isInteger(rank) || rank < 1) throw new Error(`rank 非法：${rankText}`);
    report.rows += 1;
    report.seedCountSum += Number.parseInt(countText, 10) || 0;
    const rawCodepoints = codepointsOf(display);
    if (csvCodepoints.replace(/U\+/gu, '').split(' ').join(' ') !== rawCodepoints) {
      report.csvCodepointsMismatch.push({ rank, csvCodepoints, actual: displayCodepoints(rawCodepoints) });
    }

    const checked = normalizeEmoji(display, std);
    if (!checked.ok) {
      if (checked.error === 'ambiguous') report.ambiguous.push({ rank, error: checked.error });
      const note = PENDING_NOTES.get(rawCodepoints);
      if (!note) {
        report.pendingWithoutNote.push({ rank, error: checked.error, codepoints: displayCodepoints(rawCodepoints) });
        continue;
      }
      report.pending.push({ rank, error: checked.error, codepoints: displayCodepoints(rawCodepoints) });
      const id = idOf(rawCodepoints);
      if (usedIds.has(id)) throw new Error(`ID 撞号：${id}`);
      usedIds.add(id);
      for (const alias of [note.name]) {
        const key = alias.normalize('NFC').toLowerCase();
        if (aliasOwner.has(key)) report.aliasCollisions.push({ alias, a: aliasOwner.get(key), b: id });
        aliasOwner.set(key, id);
      }
      entries.push({
        id,
        glyph: null,
        codepoints: null,
        name: note.name,
        aliases: [note.name],
        rank,
        enabled: false,
        review: 'needs-review',
        reason: note.reason,
        affect: null,
        usages: [],
      });
      continue;
    }

    const canonical = checked.codepoints;
    const id = idOf(canonical);
    if (usedIds.has(id)) throw new Error(`ID 撞号：${id}`);
    usedIds.add(id);
    if (checked.review === 'normalized') {
      report.normalized.push({
        rank,
        from: displayCodepoints(rawCodepoints),
        to: displayCodepoints(canonical),
      });
    } else {
      report.canonical += 1;
    }

    const curated = CURATION.get(canonical);
    const topicBound = TOPIC_BOUND.get(canonical);
    const aliases = [checked.info.name];
    const usages = [];
    let enabled = false;
    let reason = null;
    if (curated) {
      enabled = true;
      aliases.push(...curated.aliases);
      usages.push({
        purpose: 'tone',
        label: curated.label,
        requiresTopic: false,
        topicHint: '',
        forbidden: [...curated.forbidden],
      });
    } else if (topicBound) {
      // 只标注、不启用:形状先支持,启用权留给主人。
      aliases.push(topicBound.label);
      usages.push({
        purpose: 'topic-bound',
        label: topicBound.label,
        requiresTopic: true,
        topicHint: topicBound.topicHint,
        forbidden: [],
      });
      reason = topicBound.reason;
    }
    for (const alias of aliases) {
      const key = alias.normalize('NFC').toLowerCase();
      if (aliasOwner.has(key)) report.aliasCollisions.push({ alias, a: aliasOwner.get(key), b: id });
      aliasOwner.set(key, id);
    }
    if (enabled) report.enabled += 1;

    entries.push({
      id,
      glyph: checked.canonical,
      codepoints: displayCodepoints(canonical),
      name: checked.info.name,
      aliases,
      rank,
      enabled,
      review: checked.review,
      reason,
      // **机械初值**:官方 group/subgroup + 按官方英文名的显式覆盖表;不给任何条目手工编含义。
      affect: affectForEmojiInfo(checked.info),
      usages,
    });
  }

  const document = {
    schemaVersion: EMOJI_LIBRARY_SCHEMA_VERSION,
    unicodeVersion: EMOJI_UNICODE_VERSION,
    entries,
  };
  const validated = validateLibraryDocument(document, std);
  if (!validated.ok) {
    throw new Error(`生成的默认库没过校验：${validated.error} ${validated.detail ?? ''}`);
  }
  if (report.aliasCollisions.length > 0) {
    throw new Error(`别名撞号 ${report.aliasCollisions.length} 处，先修标注表`);
  }
  if (report.pendingWithoutNote.length > 0) {
    throw new Error(`有 ${report.pendingWithoutNote.length} 行待审核却没写说明，先补 PENDING_NOTES`);
  }

  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, `${JSON.stringify(document, null, 2)}\n`, 'utf8');

  const counts = {
    rows: report.rows,
    canonical: report.canonical,
    normalized: report.normalized.length,
    pending: report.pending.length,
    ambiguous: report.ambiguous.length,
    sendable: entries.filter((one) => one.glyph !== null).length,
    enabled: report.enabled,
  };
  console.log(JSON.stringify({ out: outFile, counts }, null, 2));
  if (args.report) {
    fs.mkdirSync(path.dirname(path.resolve(args.report)), { recursive: true });
    fs.writeFileSync(args.report, `${JSON.stringify({ counts, ...report }, null, 2)}\n`, 'utf8');
    console.log(`私有对账明细已写入：${args.report}（不随仓）`);
  }
  return 0;
}

process.exitCode = main();
