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

`affect` 可选 ⇒ 旧覆盖文档仍能加载，**不升 `schemaVersion`**；覆盖补丁（`overrides`）不许改 `affect`。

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
| **文件存在但内容非法**（坏 JSON / JSON `null` / 形状或字段不对） | **不生效**（生效库为 `null`，装饰关闭），只给错误码 | **保留上一份有效快照**，报该错误码 | **拒写**：读不出基线修订，绝不当成修订 0 覆盖 |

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
