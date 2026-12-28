# S3 核心数据模型与迁移 · 开发交接

## 1. 当前总目标与验收标准

在 S2 账户系统上新增 11 张核心表，交付 Rust 领域模型、仓储和项目、歌曲、版本的最小 REST，通过本机 PostgreSQL 迁移、真实仓储测试及工作区 Cargo 测试。2026-12-28 本地开发验收通过，待 S3 复核。

## 2. 已完成改动清单

- `server/migrations/0002_core.sql` 新增 projects、songs、song_versions、lyrics、music_genes、inspirations、credit_accounts、credit_ledger、generation_jobs、channels、channel_capabilities。复合外键约束项目和歌曲归属、同歌曲父版本和任务引用。版本编号、流水幂等键、能力声明有唯一约束，参数和基因使用 JSONB。保留 `0001_users.sql` 原样。
- `server/Cargo.toml`、`Cargo.lock` 启用 SQLx JSON 和时间类型、Utoipa UUID 和时间支持。`server/build.rs` 监听迁移目录变化，重建时更新内嵌迁移。
- `server/src/lib.rs` 导出 `domain` 和 `repository`。`server/src/domain.rs` 定义 11 张表的 SQLx FromRow 模型和手动版本输入 NewVersion。对外时间按 RFC 3339 序列化。
- `server/src/repository.rs` 的 Workspace 隔离用户，Channels 读写全局渠道和能力，Page 控制分页。create_version 在事务中先更新并锁定歌曲，再分配版本编号，失败时回滚。credit_account 按需创建零余额账户，credit_ledger 只读。
- `server/src/catalog.rs` 的 routes、Session、CatalogDoc 提供 9 个需登录的操作和 OpenAPI 定义。集合 GET、POST 分别使用 `/api/projects`、`/api/projects/{project_id}/songs`、`/api/songs/{song_id}/versions`，详情 GET 使用 `/api/projects/{project_id}`、`/api/songs/{song_id}`、`/api/versions/{version_id}`。
- `server/src/main.rs` 复用 authenticated_user、ApiError::not_found，接入路由和 OpenAPI，将原有认证集成测试改用隔离数据库及随机测试数据。
- `server/src/integration/mod.rs` 的 with_database 按用例创建临时 schema，跑完整迁移后清理。`server/src/integration/repository.rs` 覆盖 11 张表、并发写入、跨用户访问、数据库约束、重复迁移。`server/src/integration/catalog.rs` 覆盖 HTTP 合约、校验、认证、分页及 OpenAPI。
- `.github/workflows/ci.yml` 为测试引入临时 PostgreSQL 14 服务，仅映射回环地址，并强制执行数据库用例。`README.md`、`docs/development.md` 更新启动条件、验证命令及 REST 示例。`HANDOFF.md` 替换原有 S1 交接内容。

## 3. 已运行验证与真实结果

本机 Rust 1.101.0、PostgreSQL 14.25、Node.js 22.24.0。使用项目内工具缓存及进程注入的本地数据库凭据。以下命令均退出 0。

- `psql -X -h 127.0.0.1 -U quya -d quya_dev` 先在事务中试跑迁移并回滚。随后实际启动编译后的后端，public 从只有版本 1 升级到版本 2。查询 `_sqlx_migrations` 返回 `1|users|t`、`2|core|t`，共 13 张表，含用户和迁移记录。再次启动正常。
- `cargo build --locked --offline`、`make lint` 通过，含 rustfmt、严格 Clippy 和 ESLint。
- `QUYA_RUN_DB_TESTS=1 make test` 通过，含 `cargo check --workspace --locked` 和 `cargo test --workspace --locked`。最后一次实测输出如下。

```text
test result: ok. 13 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 2.48s
# pass 3
# fail 0
✓ 19 modules transformed.
✓ built in 677ms
```

- 真实数据库测试中 12 个并发分支加根版本的编号为 1 至 13。用本地临时脚本 `python3 tmp/s3-smoke.py` 启动真实 HTTP 服务，注册、创建返回 201，输入错误 400，未认证 401，跨用户和跨歌曲父版本 404。16 个并发子版本的编号为 2 至 17；重启、登录、JSONB 持久化和分页复查通过。OpenAPI 3.1.0 含 7 条路径和 10 个操作（含健康检查）。服务已停止，查询确认临时 schema、测试用户、项目和版本均为 0。
- `tmp/bin/actionlint .github/workflows/ci.yml`、PyYAML 工作流检查、`git diff --check` 和新增文件空白检查通过。初次编译的 OpenAPI 空前缀错误已通过统一嵌套到 `/api` 修复，当前无遗留失败。

- S3 补测发现项目 POST 把位置数组当作对象并返回 201（预期 400）。在 `server/src/catalog.rs` 使用 JsonObject 限定顶层对象，`server/src/integration/catalog.rs` 覆盖项目、歌曲、版本三处数组输入。修复后 `QUYA_RUN_DB_TESTS=1 cargo test --workspace --locked --offline` 通过全部 13 项。

- `server/src/integration/repository.rs` 新增版本写入失败回滚和同用户跨歌曲任务关联测试。前者验证参数违反检查约束后时间戳和版本号不变，后者验证错误关联触发外键约束，同歌曲关联可读回。`QUYA_RUN_DB_TESTS=1 cargo test --workspace --locked --offline` 最新为 15 passed，0 failed，0 ignored。

## 4. 未完成事项与下一步第一条指令

1. 下一会话先执行 `git status --short -uall`，阅读本文件和 `docs/roadmap-v1.md` 的 S3 小节，按第 2 节文件清单复核 S3。开发已完成，勿重复建表。
2. 按 `docs/development.md` 准备本机连接和项目内缓存，执行 `QUYA_RUN_DB_TESTS=1 cargo test --workspace --locked` 和 `make lint`。复核时优先检查用户隔离、跨歌曲父版本与并发编号。
3. 调度方负责提交和推送并核对 GitHub Actions。未在本机启动 Docker，未验证托管 CI。收到 S4 指令后再实现积分预扣、结算、退回和幂等业务事务。

## 5. 关键约束与已排雷结论

- 仅操作当前项目。未提交、未推送，未改动 LICENSE、NOTICE、Web 源码和 S2 迁移。临时冒烟脚本和缓存均位于 Git 忽略的 `tmp/`，正式测试不依赖它们。凭据通过进程配置传入，禁止输出或写入仓库。
- 本机开发库已应用 0002，后续结构调整需新增迁移。避免用 psql 向该库重复导入文件。CI 的临时服务配置只用于独立 runner，不适用于共享环境。
- 数据库测试优先使用 QUYA_TEST_DATABASE_URL，然后使用 QUYA_DATABASE_URL 或本机默认地址。测试角色需要在目标库创建 schema 的权限。显式设置 QUYA_RUN_DB_TESTS=1 可确保数据库不可用时报告失败。
- S3 的最小接口提供创建、列表、详情。用户 ID 来自 access 身份。版本只追加，父版本可省略。其他资源仅有基础存储能力，后续业务流程和前端不在本轮范围内。
