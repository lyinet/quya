# S8 半句 · AI 音乐制作人（三方向方案）复核交接

## 1. 当前总目标与验收标准

按 `docs/roadmap-v1.md` 的 S8，登录用户能与半句连续对话，保存并恢复会话，经本地 `LlmProvider` 生成恰好三套含标题、曲风、情绪、乐器、演唱、视角的方案，服务端用 JSON Schema 校验后保存，前端按接口内容展示卡片。以 Mock 三方案接口、Schema 单测和仓库检查构建通过为验收标准。

**2026-12-29 UTC 复核通过。** 接手时本文件仍是 S4 复核记录，实际 S8 代码位于工作区，含未跟踪的新文件。本次按 S8 路线图与开发指南核对，未改动积分逻辑。

## 2. 已完成改动清单

本轮修复与补测如下。

- `server/src/producers/mock.rs` 的 `last_mention`、`preference`、`response` 按用户发言和同一条消息内的出现次序识别主题、曲风、情绪、人声和乐器。后续可改题，简单否定会取消对应偏好，默认编曲也会避开被排除的选项。对话根据已有信息追问，改题时概括故事和选定元素，过长的摘录显示省略号。
- `server/src/producers.rs` 的 `validate_directions` 对每张卡内的乐器名称去首尾空白后判重，保留 Schema 和原始 JSON 重复键检查。补测改题、同句修正、取消旧偏好、忽略助手建议和空白变体重复乐器。
- `server/src/integration/producers.rs` 新增 `producer_api_pages_by_last_update_and_keeps_full_sessions_usable`，验证最近更新排序、Unicode 摘要、分页、满 32 轮可生成和第 33 轮拒绝。扩展 `BrokenProvider`，验证结构完整但乐器为空、空白回复、上游超时都不会覆盖已有消息和方案。原并发失效测试保留。
- `web/src/App.tsx` 的 `Header` 允许导航组整体换行，缩小窄屏间距，防止「半句」拆成两行。375px 下实测该按钮高度从 42px 恢复至 21px。
- `docs/development.md` 更新第 3、10 节的测试说明、Mock 边界、乐器判重和浏览器复测示例。`HANDOFF.md` 写入本次复核结论。

已核对并保留的上一轮实现如下。

- `server/Cargo.toml`、`Cargo.lock` 引入 `jsonschema`。`server/migrations/0007_producer_sessions.sql` 创建用户关联的会话表、消息对及三方案数量约束和最近更新索引。`server/src/lib.rs` 导出模块。
- `server/src/producers.rs` 的 `Workspace::producer_chat`、`producer_directions`、`producer_session`、`producer_sessions` 读写 PostgreSQL，按用户隔离。调用模型时不占用数据库连接，落库前按消息数检测并发续聊。成功续聊清除旧卡片。
- `server/src/producers/chat.txt`、`server/src/producers/directions.txt`、`server/src/producers/directions.schema.json` 提供提示词及 Draft 2020-12 契约，方案提示词和校验器共用同一份 Schema。`server/src/providers.rs` 的 `MockProvider::generate_text` 按模板分发到 `server/src/producers/mock.rs`，普通 S6 提示词仍走原逻辑。
- `server/src/catalog.rs`、`server/src/catalog/producers.rs` 注册两个 POST、列表及详情 GET、鉴权、错误映射和 OpenAPI。`server/src/integration/mod.rs` 注册 `server/src/integration/producers.rs`。
- `web/src/App.tsx` 接入登录保护和导航。`web/src/WorkspaceApi.tsx`、`web/src/InspirationSpace.tsx`、`web/src/inspirations.css` 复用工作区请求与加载逻辑。`web/src/ProducerSpace.tsx`、`web/src/producers.ts`、`web/src/producers.css`、`web/tests/producers.test.mjs` 覆盖对话、历史、卡片、复制、路由和输入检查。卡片来自 POST 或恢复会话的 GET 响应，示例按钮只填入草稿。`README.md` 指向开发指南。

## 3. 已运行验证与真实结果

Rust/Cargo 1.101.0、Node.js 22.24.0、npm 10.9.9、PostgreSQL 14.25、Chromium 146。以下为实测输出摘要。所有数据库测试都设置了 `QUYA_RUN_DB_TESTS=1`。构建缓存使用开发指南第 3 节前的项目内目录。

### 初始失败与定位

- 初始 `127.0.0.1:5432` 无监听，`psql: command not found`。首次 `QUYA_RUN_DB_TESTS=1 cargo test --workspace --locked producer` 退出 101，库 3 项通过，服务端 1 项通过、3 项失败，报错 `数据库集成测试无法连接数据库`。改用项目内已有的 PostgreSQL 14.25 二进制，在本轮新建的临时数据目录初始化独立实例，监听回环地址端口 55438，库名为 `quya_dev`，显式配置测试连接。原专项随即通过 3 + 4 项。
- 修复前浏览器从故乡改成「毕业季、爵士、不要女声，换成男声和钢琴」后，三张卡仍为故乡主题且全是女声。`cargo test --workspace --locked --lib producer` 新增回归后退出 101，`2 passed; 2 failed`。两处报错摘要如下。

```text
assertion `left == right` failed
  left: "回不去的夏天"
 right: "合照背面"
assertion failed: validate_directions(&padded.to_string()).is_err()
```

### 修复后

以下命令均退出 0。S8 专项和全量命令在最后一次对话摘要调整后重新运行。

| 命令 | 实测结果 |
| --- | --- |
| `QUYA_RUN_DB_TESTS=1 cargo test --workspace --locked producer` | 库 5 项、服务端 5 项通过，0 失败、0 忽略。覆盖 Schema、Mock、鉴权与用户隔离、两条 POST、历史恢复、错误返回与并发写入保护 |
| `make lint` | `cargo fmt --all --check`、`cargo clippy --workspace --all-targets --locked -- -D warnings` 和 ESLint 零警告检查均通过 |
| `cargo build --locked` | `Finished`，得到用于浏览器复测的服务端二进制 |
| `QUYA_RUN_DB_TESTS=1 make test` | 工作区 check 和 test、前端测试、TypeScript 和 Vite 构建全部通过，输出节选见下方 |
| `git diff --check` | 无输出。另检查 13 个未跟踪新文件，均有末尾换行、无行尾空白 |

```text
test result: ok. 20 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.05s
test result: ok. 53 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 41.24s
test result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s
# tests 12
# pass 12
# fail 0
# skipped 0
✓ 26 modules transformed.
✓ built in 790ms
```

在最后一次摘要调整前还按开发指南逐项运行了 `(cd server && cargo check && cargo test)`，20 + 53 项通过，文档测试 0 项。`cargo fmt --all --check` 和 `cargo clippy --workspace --all-targets --locked -- -D warnings` 分别通过。`(cd web && npm run lint && npm test && npm run build)` 通过 12 项，`✓ built in 593ms`。

浏览器通过本轮临时 Playwright 脚本驱动 Chromium，连接真实 `target/debug/quya-server`、Vite preview 和独立 PostgreSQL。未拦截 API，只有模型采用 S8 的 Mock。按开发指南第 10 节可手动复验。

- 从未登录的 `/producers` 跳转注册后返回原页。首轮发送、生成、三张卡六字段逐一与响应比对、复制六行文本、重启后端并刷新恢复均通过。320、368、375、390、640、768、850、1366px 的页面横向溢出均为 0。
- 2001 个字符禁用发送，Ctrl+Enter 续聊后旧卡片清空。修正后返回《合照背面》《最后一班校车》《空了的操场》，三张均含爵士、轻快、钢琴和男声。重新打开历史还原 4 条消息和 3 张卡。新会话与旧记录独立，无意外 HTTP 错误或页面异常。
- SQL 实查 `migrations_ok=7, latest_version=7, test_schemas=0, ledger_rows=0, jobs=0`。临时实例已停止并清理，未触碰既有开发库。

## 4. 未完成事项与下一步第一条指令

1. S8 本地验收无未解决的失败。调度方先执行 `git status --short -uall`，按第 2 节核对变更。特别注意 13 个未跟踪文件，需包含 0007 迁移、制作人模块、模板、Schema、前端组件和测试。仅查看 `git diff` 会漏掉这些文件。
2. 提交、推送与远端 CI 由调度方处理。本轮未 commit、push 或运行 Docker。未在默认 5432 实例上执行迁移，实际部署按正常 SQLx 启动流程应用 0007。

## 5. 关键约束与已排雷结论

- 仅在项目内操作，未使用真实模型服务，不把凭据、令牌或用户信息写入交接文件。未改历史迁移、LICENSE 或 NOTICE。
- 本机 5432 不可用时，单独运行未强制数据库模式的 `cargo test` 可能跳过数据库校验。复跑应先准备可用的 PostgreSQL 14，按指南配置连接并启用 `QUYA_RUN_DB_TESTS=1`。本轮实例和浏览器测试数据仅作临时验证。
- S8 明确使用确定性关键词 Mock。它支持有限主题、词表和简单否定，复杂语义、复合偏好不保证识别。每个会话仅保存当前方案，续聊成功即失效。未接入外部 LLM、音频生成、积分扣费或后续切片。
