# Emoji 真库（默认库 + 官方规范数据）

本目录是**表情真库**的两份固定输入：

| 文件 | 是什么 |
|---|---|
| `emoji-library.default.json` | 默认库：稳定 ID、规范发送字形、码位、官方英文名、搜索词、原榜相对顺序、启停状态、通用用法标签 |
| `emoji-test-17.0.txt` | Unicode Emoji 17.0 官方 `emoji-test.txt` **原文**，只作规范校验数据，**不执行** |

## 第三方标准数据的出处与许可

`emoji-test-17.0.txt` 是 Unicode, Inc. 发布的公开数据文件，原样随仓附带，
文件头自带的版权与许可声明保持不变：

> © 2025 Unicode®, Inc.
> Unicode and the Unicode Logo are registered trademarks of Unicode, Inc. in the U.S. and other countries.
> For terms of use and license, see https://www.unicode.org/terms_of_use.html

它对应 UTS #51（Unicode Emoji）17.0 版；字素簇切分按 UAX #29，用 Node 内置
`Intl.Segmenter` 实现。本目录不引入任何 npm 依赖，也不连线上服务。

## 默认库里有什么、**故意没有什么**

有：规范字形与码位、稳定 ID、官方英文名、搜索词、相对顺序、启停状态、通用用法标签
（表达用途 / 是否要求明确话题 / 禁用场景）。

**没有**：精确频次、语料出处与路径、群名、昵称、成员 ID、样本、统计报告。
条目与相对顺序取自主人指定的聚合榜种子，种子只在导入那一步使用，**不随仓**。

## `affect` 字段（2026-12-11）

条目可带一个可选的 `affect`，取值限定封闭词表 `joy / sadness / anger / surprise / tired / tease`
或 `null`；**缺省 `null` = 永远不自动选**。它只回答「这枚表情对应哪种语气」，不回答
「这一轮该不该发」—— 后者由运行时闸门（口径 / 概率 / 正文 / 去重）决定。

初值由官方 `emoji-test.txt` 的 group/subgroup **机械**派生，再对少数歧义条目按**官方英文名**
做一张显式覆盖表（`src/emoji-library.js` 的 `affectForEmojiInfo`）；导入器与默认库走的是同一份函数，
所以默认库的 `affect` 可以逐条复算。**不因排名给 `🛫`/`🟨`/`🦌` 这类没有确定用法的条目赋 affect。**

`affect` 可选 ⇒ 旧覆盖文档仍能加载，**不升 `schemaVersion`**。

### 覆盖补丁里的 `affect`（T06 / G6 已批准）

覆盖补丁 `overrides.<默认条目id>` 除 `enabled / name / aliases / usages / rank` 外，**也可以写 `affect`**：

| 补丁写法 | 含义 |
|---|---|
| 不写 `affect` 字段 | **继承**默认库该条目的 `affect`（旧覆盖文档原样可用） |
| `"affect": null` | 显式**停用自动选**（该条仍留在库里可查，但 `affect=null` 永远不进入自动候选；模型自写该枚按未获准入处理，展示层移除） |
| `"affect": "joy"` 等六类之一 | 覆盖默认条目的语气（仅覆盖层；**不改默认库 JSON**） |
| 其它任意值（空串、大小写不符、未知词、非字符串） | **整份拒**：`bad_entry`（`validate`/`load`/`save` 都不会半应用） |

- 身份字段 `id/glyph/codepoints` 仍**不许**覆盖（`unknown_field`）。
- 合并进默认条目后，整库仍走与默认库同一套 `validateEntry` 重校与全局 ID/别名/字形唯一性检查
  （合成后整库校验；不是"补丁直接生效"）。
- 保存（`save`）时 `overrides` 原样写回盘上，`affect` 补丁随之持久化；重新加载后仍在。
- 覆盖只影响生效库快照；默认库与 `affectForEmojiInfo` 的机械口径不变。

**回滚旧代码注意（顺序不能反）**：旧版代码不认识 `overrides` 里的 `affect`，会按未知字段
`unknown_field` **拒载整份覆盖**（冷启动生效库为 `null`、装饰整轮关闭；`save` 也拒写）。
回滚旧代码前按以下顺序操作。

1. 移除所有 `overrides[*].affect` 字段。原先用 `affect:null` 停用自动选择的条目，同时设置 `enabled:false`。
   删除 `usages` 会恢复继承，启用条目的 `usages:[]` 会导致校验失败。
2. 运行 `validate` 并确认覆盖加载成功。
3. 再回滚代码并重启。

反向升级（旧覆盖 → 新代码）无此问题：没有 `affect` 字段的旧覆盖继续继承默认值。

## 两条容易搞错的规矩

1. **在库里 ≠ 允许自动使用。** 未标注用法的长尾条目保留在库里可查，但默认不启用；
   待审核条目没有规范字形，永远不可发送。真正能不能自动发由合成生效库时如实算出
   （有规范字形 + 运营启用 + 至少一个用法 + 不是待审核）。
2. **稳定 ID 是存出来的，不是算出来的。** ID 与排名、名称、启停状态无关；
   加载端只校验形状与唯一性，**不重算** ID。改规范形、改名、改顺序都不换 ID。

## 覆盖文件的三种状态（冷/热加载语义）

覆盖文件 `data/<bot>/emoji-library.json` 只有三种状态，**不许混**：

| 盘上状态 | 冷启动 `load()` | 热更新 `reload()` | `save()` |
|---|---|---|---|
| **没有文件** | 用默认库（`source=default`） | 保留上一份有效快照，报 `file_missing` | 基线修订按 `0` |
| **文件合法**（含显式清空） | 按它合成 | 按它合成 | 基线修订按盘上的 `revision` |
| **文件存在但内容非法**（坏 JSON / JSON `null` / 形状或字段不对） | **不生效**（生效库为 `null`，装饰关闭），只给错误码 | **保留上一份有效快照**，报该错误码 | **拒写**且盘上文件一个字节不动：读不出合法修订号 → `revision_invalid`；修订号可读但其余字段非法 → 该文档的校验错误码（`bad_shape`/`unknown_field`/`bad_entry`/`unknown_id` 等），绝不当成合法基线覆盖、也绝不当成修订 0 覆盖 |

现存文件写成 `null` 属于第三行 —— 它**不是**「没有文件」。

> **运行态怎么加载（本版）**：运行中的 bot 只在**启动时 `load()` 一次**，**没有 watcher、不自动 `reload()`** ——
> 改完库要**重启 bot** 才生效（本版**无热加载**）。表里的 `reload()` 是 store 的 API，离线入口与判据用它，
> 运行中的 bot 不靠它。`runtimeWired` 只说明「这份 store 是不是运行中 bot 的那一份」，**不是**热加载开关。

## 保存结果怎么说

`save()` 的结果必须能分清三件事：`written`（写没写成）、`loaded`（加载没加载成）、`error`（错误码）。

- `written:false` ⇒ 盘上文件**一个字节都没动**（拒写、校验不过、提交失败都属这类）。
- `written:true, loaded:false` ⇒ **已写入盘上文件，但未加载/未确认**（`write_readback_failed`，CLI 退出码 5）。
  这时盘上已经是新内容，必须重新 `load` 核对 —— CLI 不会把它说成「盘上没改」。
- `runtimeWired` 由**构造方显式声明**：运行中 bot 那一份传 `true`（`src/index.js` 就是这么建的），
  离线入口（CLI）默认 `false`。它只回答「这份 store 是不是运行中 bot 的那一份」，
  **离线回读不等于运行中的 bot 已加载**。

同一实例文件的多个写入者排同一条链（按文件路径，跨 store 对象也串行）：
「检查盘上修订 → 校验 → 写盘 → 回读」整段都在链里。

**替换前先完整校验盘上旧覆盖（T06 修复）**：`save` 在把旧文件当覆盖基线之前，会对盘上旧文档
跑与 `load` 相同的整份 `validateOverrideDocument`（含 `knownIds` 与补丁字段/affect 校验）。
「修订号看似合法、其它字段已损坏」的旧覆盖属于三态契约里的**第三态（非法）**，
不得被普通保存当成合法基线"洗白"：`save` 返回固定错误码、`written:false`，盘上文件不变。
人工恢复：先备份并按需删除/修正 `data/<bot>/emoji-library.json`（或从 `.bak` 恢复），再 `validate`。

**`.bak` 是 best-effort**：原子替换前会尝试把旧文件复制成 `<覆盖文件>.bak`，失败被吞掉
（首次保存没有旧文件是正常情形）。因此**不能**把"每次保存都留有可用 `.bak`"当保证；
需要备份时请在保存前自行复制。

**跨进程还要一把独占锁**：进程内那条链管不了别的进程。锁文件 `<覆盖文件>.lock` 用
`wx`（O_CREAT|O_EXCL）创建，**覆盖「读盘修订 → 校验 → 原子替换 → 回读确认」整段**。

- 抢不到锁 ⇒ 立即报 `write_busy`（CLI 退出码 6），**不写盘**；`written:false`。
- 锁按文件一把，所以**不同 bot 实例互不阻塞**。
- 正常返回、抛错、回读失败都会放掉自己那把锁；进程退出（正常或未捕获异常）也会清掉自己持有的锁。
- **崩溃或信号硬杀留下的锁不会被自动接管**（不按时间、不按 pid 猜）：报 `write_busy`，
  错误里带锁文件路径与人工恢复说明 —— 确认没有写入进程在跑之后，删掉那个锁文件再重试。

## 本地怎么改

覆盖按 bot 实例隔离，默认落在 `data/<bot>/emoji-library.json`，生产代码升级不会覆盖它。
离线入口（不做面板、不开 HTTP 写路由、不建 watcher）：

```
node scripts/emoji-library.mjs validate [--bot <id>]
node scripts/emoji-library.mjs load     --bot <id>
node scripts/emoji-library.mjs show     --bot <id> [--enabled-only] [--id <条目id>] [--limit <n>]
node scripts/emoji-library.mjs save     --bot <id> --patch <完整覆盖.json> --expected-revision <n>
```

输出与 JSON 字段口径（T06 起）：

- `validate`/`load`：报默认库路径、Unicode 版本、**生效来源 `source`**、**修订号 `revision`**
  （JSON 同时保留 `loadedRevision`）、条目数、**有规范字形 `counts.sendable`**、**启用 `counts.enabled`**、
  待审核/已修正、**可自动候选 `eligible` 与静态上限 `staticEligible`**、问题码、锁/热加载提示。
  `--json` 顶层同时给出 `revision`、`eligible`、`staticEligible`、`counts`、`runtimeWired`。
- `show`：头行给 `来源/修订/条目/启用/eligible/static`；每条列出规范字形、ID、`可发/不可发`、
  `启用/停用`、`affect=<六类|none>`、审核状态与用法标签。`--enabled-only` 仍按"可发"
  （有字形+启用+有用法+非待审）过滤。
- `save`：成功报新 `revision`、`source`、条目/启用数、`eligible/static` 与"需重启才生效"；
  失败时 `written:false` 表示盘上未被改动；`written:true, loaded:false`（退出码 5）表示已落盘但回读失败。
- 退出码：0 成功 / 2 用法错 / 3 库或覆盖不合法（含旧覆盖非法、affect 非法）/ 4 修订过期
  `stale_revision` / 5 已写入未加载 / 6 写锁忙 `write_busy` / 1 其它。

**可自动候选数口径（别把 477/78 叫候选）**：

| 口径 | 默认库 | 含义 |
|---|---:|---|
| `counts.sendable` | 477 | **有规范字形**的条数（不等于可自动发） |
| `counts.enabled` | 78 | **启用**条数（其中有 48 条 `affect=null`，永远不自动选） |
| `eligible` | 27 | **普通轮**默认证据（`grief`/`serious-comfort` clear，其余三项 unknown）下的静态候选数 |
| `staticEligible` | 30 | 五项禁用场景全 `clear` 的静态上限（日志里记作 `static=`） |

静态候选 = `sendable === true && affect` 属于六类 `&&` 至少一个非话题用途（`purpose!=='topic-bound'`、
`requiresTopic===false`）的禁用场景在给定证据下全部 `clear`。默认库 3 枚 `anger` 候选因
`conflict`/`anger-at-person`/`mocking-person` 无可靠信号（unknown）被挡，所以普通轮 27、全 clear 30、
全 unknown 17。**这些只是静态候选数**：不掷骰、不看本轮语气/概率/recent/整轮否决，不能拿来判断"这轮会不会发"。

`save` 成功只代表**本地文件已保存**。本命令是**离线入口**，不接管运行中的 bot ——
运行中的 bot 只在**启动时加载一次**库，改完库要**重启 bot** 才生效（本版**无热加载**）。
CLI 自己这份 store 的 `runtimeWired` 如实是 `false`。

覆盖文档形状：

```json
{
  "schemaVersion": 1,
  "inheritDefault": true,
  "overrides": { "emoji-1f62d": { "enabled": false } },
  "removed": [],
  "added": [],
  "order": ["emoji-1f92a"]
}
```

`inheritDefault:false` 且没有 `added` ⇒ 生效库就是空的，**不会**被当成"缺配置"回填默认库。

覆盖文档的硬规矩（违反了就是拒写，不是"尽量应用"）：

- **未知字段一律拒**（`unknown_field`）：文档、条目、用法、覆盖补丁里出现未登记字段都不许被悄悄吞掉。
- **不同 ID 的重复规范字形拒**（`duplicate_glyph`）：同一个字形要多种用法，就写进**同一条目的 `usages`**，
  不许用重复 ID 项模拟。
- **`order` 里的 ID 必须在生效库里**（`unknown_id`）：指向不存在或已移除的条目同样拒，不许静默跳过。
- **`revision` 必须是 ≥1 的安全整数**（`revision_invalid`），自增超出安全整数范围拒写（`revision_overflow`）。
- **`inheritDefault:false` 时 `overrides`/`removed` 不适用**（`override_not_applicable`）：不许悄悄吞掉。
- **`overrides.<id>.affect` 三态**：缺省继承 / `null` 停用自动选 / 非空仅六类；其它值 `bad_entry` 整份拒。

完整覆盖文档示例（带 affect 补丁；`revision` 由 `save` 自增，补丁文件里可不写）：

```json
{
  "schemaVersion": 1,
  "inheritDefault": true,
  "overrides": {
    "emoji-1f62d": { "enabled": false },
    "emoji-1f604": { "affect": "tease" },
    "emoji-1f621": { "affect": null }
  },
  "removed": [],
  "added": [],
  "order": []
}
```

## 安全状态日志（T06，供生产只读观察；只取状态行）

运行时不抓聊天正文、不抓日志尾部；下面两类固定前缀行是唯一允许用于运营统计的输出。

### 启动加载行（`[emoji库]`，info）

成功：

```text
[emoji库] 已加载：source=default revision=0 条目=479 启用=78 eligible=27 static=30
```

- 保留既有 `source/条目/启用` 字段；新增 `revision`（本次加载的覆盖修订号，无覆盖文件=0）、
  `eligible`（普通轮静态候选数，默认库 27）、`static`（全 clear 静态上限，默认库 30）。
- 覆盖生效示例：`source=default+override revision=3 条目=479 启用=77 eligible=26 static=29`。
- 失败只给固定码，不带文件内容/路径：

```text
[emoji库] 未生效：error=bad_json revision=0 eligible=0 static=0 —— 装饰表情整轮关闭（不回退旧随机池）
```

（`error` 取 `EMOJI_LIBRARY_ERRORS` 固定词表：`bad_json`、`bad_shape`、`unknown_field`、`bad_entry`、
`revision_invalid`、`unknown_id`、`default_invalid` 等。）运行中的 bot 只在启动时 `load()` 一次，
无 watcher / 无自动 reload；两个不同修订/来源的实例靠启动行的 `source`+`revision`+`eligible` 区分。

### 每轮装饰结果行（`[emoji]`，info；每轮恰好一行）

```text
[emoji] entry=<entry> result=<delivered|failed|skipped> reason=<reason> count=<0|1> source=<auto|written|kaomoji|none>
```

**真实格式示例（合成数据/状态，不含任何真实正文）**：

```text
[emoji] entry=at result=delivered reason=emoji_selected count=1 source=auto
[emoji] entry=at result=delivered reason=written_emoji_admitted count=1 source=written
[emoji] entry=follow result=delivered reason=kaomoji_present count=1 source=kaomoji
[emoji] entry=at result=skipped reason=tone_none count=0 source=none
[emoji] entry=ambient result=skipped reason=scene_unknown count=0 source=none
[emoji] entry=at result=skipped reason=written_emoji_rejected count=0 source=none
[emoji] entry=at result=failed reason=send_failed count=0 source=auto
[emoji] entry=at result=failed reason=cancelled count=0 source=written
[emoji] entry=web result=delivered reason=written_emoji_admitted count=1 source=written
[emoji] entry=web result=failed reason=save_failed count=0 source=auto
[emoji] entry=web result=skipped reason=style_disabled count=0 source=none
[emoji] entry=selfcare result=skipped reason=policy_none count=0 source=none
```

字段口径：

- `entry`：固定入口枚举（见下表）；绝不输出动态 `label`、事件 ID、会话键、昵称或群号。
- `result`：
  - `delivered`：本轮最终展示带装饰且已送出（QQ 目标行成功发出；网页 HER 行保存成功）。`count=1`；
    `source=auto`（真库自动选）或 `written`（模型自写获准 Emoji）或 `kaomoji`（mood 获准颜文字）。
  - `failed`：规划已保留装饰（或网页已规划），但装饰所在目标行未送达 / 被取消或作废 / 网页保存失败。
    `count=0`；`source` 仍是原计划来源（`auto`/`written`/`kaomoji`）。
  - `skipped`：本轮最终不带装饰。`count=0`；`source=none`。
- `reason`：**只允许 `DECORATION_REASONS` 里的固定码**（`src/spoken-emoji.js`）。准入/展示层码与
  T05 新增 5 码（`written_emoji_admitted`/`written_emoji_rejected`/`written_kaomoji_removed`/
  `written_nonfinal_removed`/`written_multi_removed`）之外，T06 追加 7 个状态行码：
  `policy_none`（入口不启用真库，如治疗 `emojiPolicy:'none'`，含默认/未知策略归一）、
  `spoken_disabled`（发言规划总开关关）、`auto_disabled`（拆条关闭且未启用自动追加）、
  `passive_full`（工具已占满被动槽，最终文字省略）、`send_failed`/`cancelled`（发送失败/取消或作废）、
  `save_failed`（网页保存失败/未确认）。
  `written_emoji_rejected` 行只给展示层固定结果码；更细的自写被拒原因（`tone_none`/`affect_mismatch` 等，
  `rejectReason`）只留在规划元数据/测试，不进状态行（调试行 `[emoji] reason=` 同样只给展示层固定 reason）。
- `count`：本轮**实际送达**的装饰数，只允许 `0` 或 `1`（单轮额度 ≤1）；`failed`/`skipped` 恒为 0。
- `source`：`delivered`/`failed` 时为本轮保留装饰的来源；`skipped` 恒为 `none`。
- **隐私硬判据**：状态行只由固定枚举、`DECORATION_REASONS` 安全码、0/1 数字拼接，**不包含**正文、
  提示词、昵称、成员 ID、群号、会话键、事件 ID、URL、条目 ID、字形 glyph 或原始异常文本。
  白名单外字段整行丢弃（`formatDecorationStatus` 返回 `null`）；状态行格式化/写日志失败只吞掉，
  **不打断规划、发送或保存**。

固定 `entry` 映射（`src/index.js` 10 个 `planSpokenLines` 调用点）：

| entry | 入口 |
|---|---|
| `at` | 群聊 @ / 主答话（`handleMessage` 群场景） |
| `direct` | 私聊直答（`handleMessage` c2c 场景） |
| `burst` | 连发合并私聊 |
| `named` | 群内被点名（关键词/名字）唤醒 |
| `follow` | 群内续接/被叫后回答（非点名 `addressed`） |
| `ambient` | 群内纯自发开口 |
| `poke` | 戳一戳/大表情互动反应（poke） |
| `face` | 纯表情互动反应（face） |
| `warmup` | 暖群 |
| `morning` | 早安问候 |
| `selfcare` | 她自己出门 / 过日子（含治疗 `policy_none`） |
| `story` | 事件钩子超时收尾 |
| `web` | 网页聊天 |

`reaction`/`other` 为保留枚举值（正常轮不出现；`other` 仅当调用方未给合法 entry 时由白名单兜底，
状态行会整行丢弃而不是回显原值）。

**可计数口径（建议，按 entry/reason 聚合）**：

- 每轮进入 `planSpokenLines` 的普通聊天/仪式/网页轮次恰好一行；模型超时/静默/空回复/忙
  未进入规划的不计（没有装饰结果可记）。
- 规划兑现率 = `count(result=delivered) / count(result∈{delivered,failed})`；
  装饰发送失败率 = `count(result=failed) / count(result∈{delivered,failed})`。
- 普通聊天装饰送达率（宽口径）= `count(result=delivered) / count(所有行且 reason!='passive_full')`；
  如需排除本轮策略上不参与装饰的轮次，再排除 `reason∈{policy_none,spoken_disabled,mode_not_chat,
  format_preserved,emoji_not_allowed}`（报告分母，别把不同口径混用）。
- `passive_full` 轮最终文字未发，只是如实记"本轮未进入装饰"；`skipped` 轮文字本身仍会发出（只是不带装饰）。
- T01 指标里 `affect` 维度可由 `reason∈{emoji_selected,written_emoji_admitted}` 的轮次结合调试行
  `[emoji] reason=`（仅固定码）或覆盖修订统计；状态行本身不含条目 ID/glyph/affect，避免隐私泄漏。
