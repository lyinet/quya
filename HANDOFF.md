# S4 积分系统 · 复核交接

## 1. 当前总目标与验收标准

按 `docs/roadmap-v1.md` 的 S4 实现积分账户和流水、管理员充值、预扣、实扣与退回、幂等重试以及两个登录用户查询接口，通过幂等与余额一致性单测、PostgreSQL 迁移和项目检查构建。**2026-12-28 UTC 复核通过**，本轮发现的两处问题已修复并回归验证。

## 2. 已完成改动清单

本轮复核变更如下。

- `server/migrations/0004_credit_freeze_target.sql` 追加生成列 `held_amount`，重建 `credit_ledger_freeze_target` 和 `credit_ledger_freeze_fk`。S3 允许任意正冻结增量，原外键能把普通调整流水当作预扣。新外键要求同账户、同金额且确为可用转冻结的等额 `freeze` 流水，保留原有历史数据和单次结算约束。
- `server/src/credits.rs` 的 `Operation::matches` 核对冻结时两个增量，`Posting::prepare` 使用 `held_amount` 判断能否结算，避免畸形历史流水被认作成功重试或被解冻。`Posting::apply` 先检查可用余额，修复全部积分已冻结且达到上限时再次预扣误报 `Overflow` 的问题，新增边界单测。
- `server/src/integration/mod.rs` 抽出独立测试 schema 的创建和清理逻辑 `with_schema`。`server/src/integration/credits.rs` 增加 S3 真实升级回归、外键拒绝错误引用、撤销管理员权限后新请求和同键重试均拒绝、HTTP 与 OpenAPI 不暴露内部字段等断言。复用 `assert_refund_rejected` 验证数据库约束名。
- `server/src/integration/repository.rs` 的 `repository_credit_accounts_are_unique_and_ledger_is_scoped` 通过真实管理员调用充值后校验余额，仅在验证唯一约束时直接尝试插入重复流水。
- `docs/development.md` 补充权限撤销、历史预扣判定和 0003 升级前的只读检查。`HANDOFF.md` 记录复核结果。

前一轮 S4 改动已核对并保留。

- `server/migrations/0003_credits.sql` 增加管理员标识、账户总额上限、流水审计字段、原冻结引用、释放金额、操作检查和唯一结算约束。未改写 0001 至 0003。
- `server/Cargo.toml`、`Cargo.lock` 加入直接依赖 thiserror。`server/src/lib.rs` 导出 credits，`server/src/repository.rs` 在库内共享 Workspace 的数据库池和身份，按登录用户查询余额和流水。`server/src/credits.rs` 的 `admin_top_up`、`freeze`、`settle`、`refund` 通过 `post_credit` 锁定账户，在同一事务校验权限、幂等参数并写入账户与流水。
- `server/src/domain.rs` 定义公开的账户与流水字段，`server/src/catalog.rs` 注册 `GET /api/credits/balance`、`GET /api/credits/ledger` 和 OpenAPI。`server/src/integration/catalog.rs` 共享请求断言，积分测试在 `server/src/integration/mod.rs` 注册。`README.md`、`docs/development.md` 说明接口、示例和验证步骤。未发现积分路径使用占位逻辑或固定响应。

## 3. 已运行验证与真实结果

追加复核仅针对冻结余额不足的退款。`server/src/credits.rs` 的 `Posting::apply` 先检查转出余额，修复可用余额已达上限时退款误报溢出。`server/src/integration/credits.rs` 新增 PostgreSQL 用例，确认返回 `InconsistentBalance` 且账户、时间戳及流水不变。追加修改后 `QUYA_RUN_DB_TESTS=1 cargo test --workspace --locked credits` 通过 4 项单测和 8 项专项测试，0 失败，`git diff --check` 通过。以下全量结果为追加修改之前的记录。

环境为 Rust/Cargo 1.101.0、PostgreSQL 14.25、Node.js 22.24.0、npm 10.9.9。按开发指南使用项目内缓存，数据库明确指向本机 quya_dev，所有 Rust 测试均设置 `QUYA_RUN_DB_TESTS=1` 强制执行数据库用例。以下为本轮实测摘要。

1. 原实现 `cargo test --workspace --locked credits` 通过 3 项单测、6 项专项测试。用 psql 事务复现普通历史流水被退款引用，返回 `refund | 10 | -10 | historical_adjustment`，已回滚。加入两个回归用例、修改实现之前，`cargo test --workspace --locked --no-fail-fast credits` 退出 101，失败摘要如下。

```text
assertion failed: matches!(posting.apply(&account(0, i64::MAX)), Err(InsufficientBalance))
called `Result::unwrap_err()` on an `Ok` value: PgQueryResult { rows_affected: 1 }
```

2. 修复后 `QUYA_RUN_DB_TESTS=1 cargo test --workspace --locked credits` 退出 0。S3 升级测试先应用 0001 和 0002，写入 3 条旧流水，再执行后续迁移，核对原始记录、错误引用被拒和合法退回。覆盖同键与异参、跨用户、实扣与退款、溢出、写失败回滚、分页、鉴权与 OpenAPI。额外执行 `cargo test --workspace --locked --quiet concurrent_top_ups_freezes_and_finalizations_are_serialized` 5 次，均为 `1 passed; 0 failed`。12 次同键充值入账一次，100 分并发预扣 12 次各 40 分仅两次成功，12 个不同键竞争结算同一冻结仅一次成功。

```text
test result: ok. 4 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s
test result: ok. 7 passed; 0 failed; 0 ignored; 0 measured; 15 filtered out; finished in 1.70s
```

3. 本次连接时 public 为空，初查显示 `relation "public._sqlx_migrations" does not exist`。`cargo build --locked` 成功，使用进程内临时配置和 Python 标准库在回环地址启动 `target/debug/quya-server` 两次，SQLx 自动迁移成功。实测注册传入管理员字段仍为普通用户，空账户可查。关停并清理测试用户后，users、credit_accounts、credit_ledger、测试 schema 计数均为 0。另用 `psql -Xw -v ON_ERROR_STOP=1` 在临时 schema 从 0003 已有充值 100、冻结 30、实扣 18 三条记录升级至 0004，返回 `rows=3, available=82, frozen=0, held=30, released=30, fk_valid=t`，事务已回滚。本机 `invalid_freeze_links` 为 0。

```text
1|users|t
2|core|t
3|credits|t
4|credit freeze target|t
OpenAPI 3.1.0 9 paths
register 201 admin=false | GET balance 200 (0,0) ledger 200 [] | anonymous 401 refresh 401 POST 405 | limit=101 400
restart: same balance, timestamp, ledger and 4 migrations
```

4. `make lint`、`QUYA_RUN_DB_TESTS=1 make test` 均退出 0，包含锁定依赖的工作区检查和测试、Rust 格式检查、严格 Clippy、ESLint、前端测试、TypeScript 与 Vite 构建。以下为 make test 摘要。

```text
test result: ok. 4 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s
test result: ok. 22 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 5.08s
# pass 3
# fail 0
# skipped 0
✓ 19 modules transformed.
✓ built in 683ms
```

5. 逐项复跑 `(cd server && cargo check && cargo test)` 通过 4 + 22 项，文档测试 0 项。`cargo fmt --all --check`、`cargo clippy --workspace --all-targets --locked -- -D warnings` 和 `(cd web && npm run lint && npm test && npm run build)` 均退出 0，前端测试 3 项通过，`✓ built in 598ms`。`git diff --check` 及 4 个未跟踪源文件行尾空白检查通过。

## 4. 未完成事项与下一步第一条指令

1. S4 本地验收无未解决的失败。调度方先执行 `git status --short -uall` 核对变更，特别注意未跟踪的 `server/migrations/0003_credits.sql`、`server/migrations/0004_credit_freeze_target.sql`、`server/src/credits.rs`、`server/src/integration/credits.rs` 均需纳入提交。
2. 由调度方提交、推送并核对远端 CI。本轮未执行 commit、push 或 Docker。后续切片待新指令，生成任务与积分联动属于 S10。

## 5. 关键约束与已排雷结论

- 仅操作当前项目及指定开发库。未改 Web 源码、LICENSE、NOTICE。凭据只在本机进程内使用，不写入仓库或日志。当前 public 已应用 0004，新环境以实际 SQLx 记录为准，不能重写已应用的迁移。
- 0003 的操作检查保留 `NOT VALID` 以兼容 S3 历史行，对新写入仍强制执行。0004 的冻结外键已验证。其他已运行 0003 的库若存在指向异常历史行的结算，应先按开发指南第 6 节核对账目，避免升级失败，不自动改写历史。
- 账户可用加冻结总额上限为 i64 最大值。零实扣等同退回，成功时释放整笔预扣。幂等键按入账账户唯一，重试按操作和参数匹配，失败不占用键。管理员由数据库维护人员授权，HTTP 只查当前用户，写入限内部服务。
