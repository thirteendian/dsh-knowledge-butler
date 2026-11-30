# 全局笔记 plan v4 复核（第三轮）

复核：`docs/PLAN-GLOBAL-NOTES-2026-11-30.md`（v4，845 行）对照 `plan-review-global-round2.md` 的 2 个 P0 + 17 条 P1 与真实代码。
只读复核，不改 plan/代码。

## 结论

**可进 M1。** 无剩余 P0：

- P0-A 已闭合到可实施程度：§7.2 A0 探测 `runtime.json`+`InstanceLock`（`server/butlerd.py:36/139-160`，runtime.json 含 pid，`index.js:51-53` 与 `mcp_server.py:11-12` 确认 `KB_RUNTIME_DIR` 默认 `~/.dsh/knowledge-butler`）、升级协议写死、Phase E7 二次快照。
- P0-B 已闭合：`repair` 必须 `--from`、只删 imported+sha 匹配、residue 拒绝移目录、verify 三态、T14b/T27。
- 其余 round2 P1：reset 的 Phase C 分支（§7.2 C0/§7.1）、imported 映射（§7.2 A3/E2）、restore 去重叠（§7.1）、全部写入口锁（§7.4）、NotesIndex 懒建（§4.1/§4.2）、status 三键（§6.1）、M1 shim（§11 M1）、split_state 写入点（§7.2 F3）、collection_id 校验（§7.2 B3）、remove_collection 锁序（§9.4）、性能与估算（§10.3/§11）均已改到；reset 的移目录仍有一处矛盾（P1-1）。

以下 8 条 P1 建议在开 M1 **前**写进计划条文（不阻塞 M0，M1 内可修，但 P1-1/2/3 涉及语义，先定省返工）。

## P1（实施中必须修）

| # | 位置 | 问题 | 证据 | 修法 |
|---|---|---|---|---|
| P1-1 | §7.2 B4（470）、E8（511）、T12（685） | reset 分支自相矛盾：B4 说「旧 `notes/` 在 Phase F 移入 trash」，但 Phase F（§7.2 F1-F5）没有该步；E8 的条件「没有未导入 md」在 reset 下恒为假（全部 md 未导入）→ 目录永不移动，T12 必失败 | 470、511、685 行 | E8 改成按「未**成功**导入且非 reset 丢弃」判断；或单独给 reset 分支：Phase F 明确把 `<collection>/notes/` 整体移 trash（reset 是显式丢弃） |
| P1-2 | §7.1 restore（430）、repair（431） | restore 恢复 db_only 后没有把 `(collection, old_id, new_id)` 追加进 manifest 的 `imported`/新增 `restored` 列表；repair 只认 imported → 恢复出的笔记在 collection 里仍留 residue，`verify` 永远 partial | 430-431、446、701 行 | restore 写 `restored: [{collection, old_id, new_id, global_sha256}]`，repair 同时认 imported+restored；T14b/T27 加「restore 后 repair 可清 residue」断言 |
| P1-3 | §7.2 E7（510）、§7.4（541） | 二次快照只比**集合**，不比内容。旧 daemon 在窗口内**编辑**已有笔记（md sha 变、集合不变）时快照通过，E8 把目录移进 trash，全局是编辑前副本 → 新版本静默进 trash（可人工找回，但不是设计内行为） | 510、541 行 | 快照同时比对每个 md 的 sha256 与集合；任一不符即中止。成本 O(7) 文件 |
| P1-4 | §5.2（260-265） | 三处回填规则互相矛盾：交错序列「source 用完后剩余位置用 note 补」vs 选择规则「资料不足时不用笔记补位（宁可少于 k）」vs 边界「source lane 为空：保留全部笔记」；另 `mix=1`（只笔记）与 `k<4 → q_note=0`（不返笔记）谁优先未写 | 260-265、267-270 行 | 写死一张优先级表：mix 显式值 > k<4 > 默认；回填只用 source；source lane 为空时按 `min(q_note, len(note))` 返回并在 debug 标 `source_lane_empty`；T3 覆盖 mix=1+k=3、source 空 |
| P1-5 | §7.2 A0（437）、§7.1（413-419） | `--stop-daemon-first` 只在 A0 出现，未进 §7.1 命令表（`migrate` 参数列表没有它）；且「探测不到」没有兜底：`runtime.json` 缺失、自定义 `--runtime-dir`、或旧 daemon 崩溃残留时，CLI 会当作无 daemon 继续迁移 | 413-419、437 行；`server/butlerd.py:143`（butlerd.lock）、`index.js:51-53` | 命令表加 `--runtime-dir`、`--stop-daemon-first`；探测不到 runtime.json 时**默认按「可能有 daemon」处理**，要求显式 `--stop-daemon-first`；status 输出「daemon 状态：unknown」 |
| P1-6 | §9.1（628）、§7.2 B5（472-476） | stale 判据含死条件：`_create_schema` 每次打开都会写 `built_at`（`db.py:278-279`），所以「meta 缺 built_at」永不成立；`--no-embed` 路径若没显式 `meta.stale=1`，空向量库会显示 `ok` | 628 行；`server/kb/db.py:278-279` | 删除 built_at 判据；改为「`vec` 数 < `chunk` 数 → stale」或 `--no-embed` 显式写 `meta.stale=1`；T7 加「有 chunk 无 vec 必 stale」 |
| P1-7 | §10.1 T23、T14b | 锁测试只覆盖「笔记写 503」，未覆盖新扩展的 upload/reindex/collection 增删被拦（P0-A 残余风险）；也没有「restore 后 repair 清 residue」「二次快照比内容」用例 | 697、687-688 行 | T23 增加 upload+全量 reindex 在 CLI 持锁时 503 且不改 source 计数；T14b 加 restore→repair；T23 加「编辑 md 内容后快照中止」 |
| P1-8 | §7.2 B1（457）、T13（686） | `notes.sqlite` 已存在且 `split_state='ready'` 时，加 `--force` 的语义没写：可能被当作「删除重建」，把只在全局库里的笔记（迁移后新写的）清空；T13 要求第二次 apply 幂等 | 457、686 行 | 写死：ready + 任意参数 = 直接退出 0（no-op）；只有新参数 `--rebuild-global` 才允许删库重建，且必须先 export |

## 事实核查

| 计划引用 | 结论 |
|---|---|
| `store.py:59/101-102`（RLock）、`service.py:1263-1304`（remove_collection）、`search.py:550/559-564`、`httpd.py:720-726`、`db.py:170`（pages NOT NULL） | ✅ 全部准确 |
| `notes.py:99-190`（v4 已由 99-194 改为准确区间） | ✅ 已修 |
| `mcp_server.py:3796/3806` | ⚠️ `tools = ...` 实际在 3795，`len` 断言在 3806；写成 3796/3806 可接受，建议 3795-3810 区间引用 |
| `KB_RUNTIME_DIR` 默认 `~/.dsh/knowledge-butler`、`runtime.json` 含 pid | ✅（`index.js:51-53`、`server/butlerd.py:36/274-285`） |
| `tests/e2e.py:204`、`tests/jobs_quota.py:386-441` | ✅ |
| §7.1 `repair` 文案「只删…的 source note 行」 | ⚠️ 用词：删的是 collection 库里的 note 行（`kind='note'`），不是 source 行；建议改「旧 collection 的 note 行」 |
| `collection.json` 的 `format_version` 在 v1 store 上仍会被写 2（`store.py:531` 用常量） | ⚠️ 无读者、不阻塞；建议 M1 顺手改成跟随 store 版本，避免审计误判 |

## 一句收尾

v4 的迁移安全设计已经可执行：先建并验证全局库 → 升 v2 → 只删 imported → 二次快照后移目录，任何单点崩溃都不产生「笔记只剩唯一副本且不可恢复」。上述 8 条 P1 改完即可按 M1→M4 开工，估算 14.5 人日维持。
