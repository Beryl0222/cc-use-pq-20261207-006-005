# 历史短剧台词与史料核对台

短剧编辑从本地字幕中整理任职、到访和器物使用的线索。戏剧情景保留原字幕并标为演绎。历史说明引用可定位的史料，争议和未核对片段保留在编辑台账。

## 安装与验收

项目使用 Node.js 22 和锁定的 TypeScript 开发依赖。编译后的工具可离线运行。已准备依赖时执行：

```sh
npm test
npm run acceptance
npm start -- --help
```

`npm run acceptance` 用完全虚构的年号、人物和史料运行实际命令，检查文献引文、两个核对岗位和暂扣判定。输入样例由 `tests/fixture.ts` 定义，完整文件往返见 `tests/acceptance.ts`。

## 编辑流程

```sh
npm start -- import work.json --out desk.json
npm start -- dispatch desk.json research-plan.json --out research-sheet.json
npm start -- receive desk.json research-sheet.json research-answer.json --out first-reviewed.json
npm start -- dispatch first-reviewed.json advisor-plan.json --out advisor-sheet.json
npm start -- receive first-reviewed.json advisor-sheet.json advisor-answer.json --out fully-reviewed.json
npm start -- publish fully-reviewed.json publication-plan.json --out history-notes.json
```

作品含场景、字幕、人物实体、纪年、文献和文献引证。场景内字幕以毫秒定位，时间不能重叠。正文坐标为 JavaScript UTF-16 半开区间，引文必须逐字匹配。`tests/fixture.ts` 中的格式可作为输入范本。

核对计划以 `kind` 指定 `researcher` 或 `advisor`，另填唯一 `ticket`。回单填相同的 `ticket` 和核对单的 `fingerprint`，填写 `reviewer` 和 `answers`。每条回答含 `assertion`、`disposition` 和 `note`。两级审阅由不同人员作出，复核单仅列初核已通过的关系。

## 播出版科普提示

播出版计划沿用播出片段的 `slots`，另加 `notes`；每条提示选定一段剧中字幕的关键用词，并引用一条已核对通过的历史说明断言：

```json
{"id":"release-a","title":"横屏初版",
 "slots":[{"id":"whole","scene":"run","from":100,"through":3200,"start":0}],
 "notes":[{"id":"rod-tip","claim":"<断言编号>","scene":"run","cue":"later",
   "term":{"start":7,"end":10,"quote":"青纹筹"}}]}
```

`tips` 按原话所指的人物、动作、对象和纪年确认提示范围；改写为“未到访”等否定或换到别的字幕时该提示标为 `invalid`，不会沿用旧说明。片段边界可以切进字幕：关键词仍完整播放时提示照常可用，跨过关键词的那一次标为 `incomplete`，其余提示不受影响。同一句台词在一版里出现多次时，`occurrences` 按播放顺序列出每次的 `order`、`slot`、播放起止与 `source` 原场景起止。历史说明被 `hold` 后，引用它的提示全部转为 `withheld`，剧中表演字幕仍可单独发布。

暂扣与解除通过 `hold` 命令登记，`{"id":"suspend-a","claim":"<断言编号>","reviewer":"archivist","disposition":"hold","note":"理由"}`；解除时换新的 `id` 并使用 `disposition: "release"`。`hold-queue` 可按说明或场景查看仍被暂扣的条目。

`tips-history` 接收 `{"editions":[{"desk":台账,"plan":计划}, ...]}`，逐项列出旧版与各新版之间提示的 `moved`、`incomplete`、`withheld`、`citation-changed` 等变化。

发布计划示例为 `{"release":"first","mode":"companion","scene":"annotation"}`。单独发布戏剧字幕可使用 `mode: "drama"`。输出路径若已有不同内容，命令会退出并保留原文件。可去掉 `--out` 在终端查看 JSON。退出码 2 表示输入或状态校验未通过。

## 编辑回查

| 命令 | 用途 |
| --- | --- |
| queue、scene、brief | 查当前核对事项、原句和同年出处 |
| library、docket、timeline、concordance | 定位文献片段并查明被哪些字幕引用 |
| compare、align、source-delta、impact | 对读字幕和史料版本，定位可能受影响的关系 |
| reader、subtitles、broadcast、cast-diff | 生成观众说明、字幕及比对播出版时间 |
| tips、tips-diff、tips-history | 为横竖屏播出版放置提示，并逐项对照提示的移动、不完整与暂扣 |
| register、release-history | 登记历史说明发布摘要并按版本对照 |
| measure、gate、regression | 按已检查的人工标注范围核对提取效果 |
| reconcile | 合并两份已核对的同一台账并报告回单冲突 |
| hold、hold-queue | 登记历史说明的暂扣与解除，并查看受影响的提示 |

词语识别适用于本项目已登记的关系、纪年和别名。面对缺少证据或暂时无法解析的关系，编辑可查看疑点和原文，再决定如何补充材料。
