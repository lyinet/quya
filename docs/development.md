# 曲芽音乐开发指南

## 1. 本地启动

在仓库根目录执行以下命令。需要 Linux、Bash 4.3+、GNU Make、Rust stable（支持 Edition 2024）、Node.js 22.13+ 和 npm。首次安装需要访问 crates.io 和 npm registry。

启动前先准备 PostgreSQL 14。默认使用本机 5432 端口的 `quya_dev` 库、`quya` 角色，角色需有建表权限。自定义连接时设置 `QUYA_DATABASE_URL`。需要密码时可在本机终端安全输入，避免写入命令历史。以下命令使用 Bash，每次执行会生成新的开发签名密钥，切换密钥后需重新登录。

```bash
read -rsp "PostgreSQL password " PGPASSWORD && echo
export PGPASSWORD
export QUYA_JWT_SECRET="$(openssl rand -hex 32)"
psql -X -h 127.0.0.1 -U quya -d quya_dev -c 'SELECT 1'
```

执行 `cargo run --locked` 或 `make dev` 时，服务先连接数据库，按顺序执行 `server/migrations/` 下尚未应用的 SQLx 迁移，成功后才监听 HTTP。迁移已嵌入可执行文件，添加迁移后需重新构建。不要手工向同一个库重复导入 SQL 文件或修改已应用的迁移。

```bash
rustc --version
cargo --version
node --version
npm --version
rustup component add rustfmt clippy
npm --prefix web ci
make dev
```

`make dev` 先编译后端，再同时启动 Axum 与 Vite。首次编译可能需要几分钟。浏览器打开 <http://127.0.0.1:5173>，页面应显示「曲芽音乐 · Quya」「让每一个灵感，生长成音乐。」「半句」「Quya Studio」和「服务在线」。按 Ctrl+C 停止两个进程。Vite 支持热更新，修改 Rust 代码或根目录配置后需重启。

前后端也可分别在两个终端运行。保持后端工作目录为仓库根目录，以便加载根目录的 `.env`。

```bash
# 终端 A
cargo run --locked

# 终端 B
npm --prefix web run dev
```

另开终端在本机验证直连、前端代理和接口文档。

```bash
curl -fsS http://127.0.0.1:3000/api/health
curl -fsS http://127.0.0.1:5173/api/health
curl -fsS http://127.0.0.1:3000/api/openapi.json
```

前两条均应返回 HTTP 200 和以下 JSON。版本号随服务版本变化。

```json
{"status":"ok","service":"quya-server","version":"0.1.0"}
```

最后一条返回 OpenAPI 3.1 文档，含健康检查、项目、歌曲、版本、积分查询和渠道管理接口。`/api/health` 只验证 API 进程可以响应。检查渠道上游的方法见第 7 节。

页面加载时发起一次检查，收到成功响应且 `status` 为 `ok`、`service` 为 `quya-server`、`version` 为非空字符串才显示「服务在线」。请求超过 5 秒或返回异常时显示「连接失败」。可在分开启动的两个终端中停掉后端并刷新页面，确认出现失败提示，再启动后端并点击「重试」确认恢复。

## 2. 配置

默认无需配置文件。需要修改时，若根目录尚无 `.env`，执行 `cp .env.example .env`。不要将本机配置或凭据提交到仓库。进程环境变量优先于文件配置。

| 变量 | 本地默认值 | 用途 |
| --- | --- | --- |
| `QUYA_BIND_ADDR` | `127.0.0.1:3000` | 后端监听的 IP 与端口（1 至 65535）。Vite 默认根据该地址转发 `/api`，无法跟随端口 0 随机分配的地址 |
| `QUYA_DATABASE_URL` | `postgres://quya@127.0.0.1:5432/quya_dev` | 后端数据库，支持通过 `PGPASSWORD` 单独传入密码 |
| `QUYA_JWT_SECRET` | 仅限开发的占位值 | 设置至少 32 字节的独立随机值，勿在共享环境使用默认值 |
| `QUYA_CHANNEL_ENCRYPTION_KEY` | 空 | 后端加密渠道凭据用的 32 字节随机值，按 64 个十六进制字符传入。所有实例和重启后的进程必须使用相同值 |
| `QUYA_CHANNEL_ALLOW_LOOPBACK` | `0` | 设为 `1` 可对本机回环 IP 上的测试服务做健康检查。Compose 中回环指向 server 容器本身 |
| `RUST_LOG` | `info,tower_http=debug` | tracing 日志级别。设置为 `info` 可减少请求日志 |
| `QUYA_API_TARGET` | 自动跟随监听地址 | 仅供 Vite 开发及预览代理使用，覆盖时填写完整 HTTP 地址 |
| `POSTGRES_DB`、`POSTGRES_USER`、`POSTGRES_PASSWORD` | 见 `.env.example` | 仅供本地 Compose 初始化 PostgreSQL，前端无需数据库凭据 |

遇到 `Address already in use` 时，可用 `QUYA_BIND_ADDR=127.0.0.1:3100 make dev` 临时更换 API 端口。前端固定使用 5173，若已占用，在单独启动前端时追加 `-- --port 5174`。浏览器始终请求同源的 `/api/health`。部署静态产物时也需要配置反向代理，将 `/api` 原路径转发至后端。

如果受限环境不允许写入默认工具缓存，可在上述安装及验证操作前为当前终端设置项目内缓存。以下目录均被 Git 忽略。

```bash
mkdir -p tmp
export CARGO_HOME="$PWD/tmp/cargo"
export NPM_CONFIG_CACHE="$PWD/tmp/npm"
```

如需在项目内独立安装 Rust 工具链，可在同一终端另执行 `export RUSTUP_HOME="$PWD/tmp/rustup"`，然后运行 `rustup toolchain install stable --profile minimal --component rustfmt,clippy --no-self-update`。

## 3. 检查与构建

根目录的 Cargo 工作区统一管理 `Cargo.lock` 和 `target/`。前端使用 npm 和 `web/package-lock.json`。切换分支或锁文件变化后，重新运行 `npm --prefix web ci`。

```bash
make lint
QUYA_RUN_DB_TESTS=1 make test
```

- `make lint` 依次检查 rustfmt、Clippy（警告视为错误）和 ESLint。
- `make test` 执行 Cargo 检查、后端单元与集成测试、前端健康响应、灵感箱和半句测试、生产构建。前端测试使用 Node.js 内置测试运行器，构建包含 TypeScript 严格类型检查。
- GitHub Actions 在 push 和 pull request 时启动临时 PostgreSQL 14，强制运行数据库测试并静态检查 Compose 配置。

仅验证后端可执行 `QUYA_RUN_DB_TESTS=1 cargo test --workspace --locked`。数据库测试从进程变量读取 `QUYA_TEST_DATABASE_URL`，其次为 `QUYA_DATABASE_URL` 和本地默认地址，测试不会加载根目录配置文件。每个测试创建独立的临时 schema，执行全部迁移，结束时删除该 schema。测试角色需有数据库的 CREATE 权限。若未设置 `QUYA_RUN_DB_TESTS` 和 `QUYA_TEST_DATABASE_URL`，连接失败时会跳过数据库用例，普通测试结果不代表数据库已验证。

也可以逐项验证。后端测试直接向 Axum 路由发送请求，无需先启动服务。

```bash
(cd server && cargo check && cargo test)
cargo fmt --all --check
cargo clippy --workspace --all-targets --locked -- -D warnings
(cd web && npm run lint && npm test && npm run build)
```

构建产物位于 `web/dist/`。保持 API 运行，执行 `npm --prefix web run preview` 后访问 <http://127.0.0.1:4173>，确认生产构建也能通过代理显示服务状态。

## 4. 本地容器拓扑

`docker-compose.yml` 描述开发环境。使用 Docker Compose v2 时，先准备根目录 `.env`，或通过下面的示例文件仅检查配置。命令不会启动容器或打印展开后的变量。

```bash
docker compose --env-file .env.example config --quiet
```

| 服务 | 主机地址 | 容器内连接 |
| --- | --- | --- |
| web | `127.0.0.1:5173` | Vite 转发到 `http://server:3000` |
| server | `127.0.0.1:3000` | 监听 `0.0.0.0:3000`，等待 PostgreSQL 健康后启动 |
| postgres | `127.0.0.1:5433` | 容器网络中使用 `postgres:5432`，数据保存在命名卷中 |

Compose 将数据库映射到 5433，避免与本机 PostgreSQL 14 的 5432 冲突。容器内端口固定，运行前需停掉占用相同端口的本地服务。S1 仅定义拓扑，容器端到端联调安排在后续切片。

## 5. S3 创作数据接口

先通过 `POST /api/auth/register` 注册或通过 `POST /api/auth/login` 登录。以下请求使用响应中的 `access_token`，放入 HTTP 请求头 `Authorization: Bearer <access_token>`。写入请求使用 `Content-Type: application/json`。路径中的 ID 为 UUID，依次从上一级创建结果的 `id` 取得。

| 集合路径 | POST 请求体示例 | 单条 GET |
| --- | --- | --- |
| `/api/projects` | `{"name":"第一张专辑","description":"草稿"}` | `/api/projects/{project_id}` |
| `/api/projects/{project_id}/songs` | `{"title":"清晨"}` | `/api/songs/{song_id}` |
| `/api/songs/{song_id}/versions` | `{"change_summary":"初版","params":{"bpm":90},"genes":{"mood":["平静"]}}` | `/api/versions/{version_id}` |

- POST 返回 201 和创建的对象，GET 单条返回 200 和对象。集合 GET 返回数组，接受 `limit`（默认 50，范围 1 到 100）和 `offset`（默认 0）。项目、歌曲按创建时间倒序，版本按编号升序。
- 项目名称、歌曲标题去除首尾空白后需有 1 到 120 个字符。项目描述和修改说明可省略，最长 2000 字符。版本允许空对象 `{}`，`params` 和 `genes` 默认为空对象。可通过 `parent_version_id` 指定同一首歌的已有版本。每首歌的版本从 1 开始编号，多个分支共享编号序列。
- 认证失败返回 401，资源不存在、属于其他用户或父版本属于其他歌曲均返回 404。无效字段和分页参数返回 400，错误结构为 `{"error":{"code":"invalid_request","message":"请求体无效"}}`。
- S3 的版本只追加。歌词、基因档案、灵感、积分、任务和渠道已具备表结构和仓储，业务写入流程与 HTTP 接口按后续切片逐步开放。

## 6. S4 积分系统

积分以整数记账。`balance` 是当前可用积分，`frozen` 是正在等待结算的积分。两者相加为账户剩余积分，总额不能超过 64 位有符号整数上限。新用户首次查询余额时自动创建零余额账户，尚无流水时列表返回 `[]`。

### 登录后查询

沿用第 5 节的认证方式。两个 GET 只查询登录用户，未登录或使用刷新凭据时返回 401。

| 路径 | HTTP 200 响应 |
| --- | --- |
| `/api/credits/balance` | 对象，含 `user_id`、`balance`、`frozen`、`updated_at` |
| `/api/credits/ledger?limit=50&offset=0` | 按记账时间倒序的数组，含 `id`、`user_id`、`kind`、`balance_delta`、`frozen_delta`、`freeze_id`、`created_at` |

时间为 RFC 3339。流水分页沿用第 5 节的范围与默认值，无效参数返回 400。结算与退回的 `freeze_id` 指向预扣流水，其余为 `null`。每笔流水的两个增量分别加到可用和冻结余额上。内部幂等键和管理员 ID 不对外返回。

### 服务端记账

`quya_server::repository::Workspace` 的用户 ID 来自可信身份。迁移 `0003_credits.sql` 为用户增加 `is_admin`，默认为假。管理员资格由数据库维护人员授予，注册不能授予该权限。S4 只开放两个查询接口，写入方法在 `server/src/credits.rs` 中，成功均返回 `CreditLedgerEntry`。

| 调用 | 流水类型 | 可用变动 | 冻结变动 |
| --- | --- | ---: | ---: |
| 管理员调用 `admin_top_up(recipient, amount, key)` | `top_up` | +充值额 | 0 |
| 账户本人调用 `freeze(amount, key)` | `freeze` | −预扣额 | +预扣额 |
| 本人调用 `settle(freeze_id, cost, key)`，实扣大于 0 | `settle` | 预扣额 − 实扣额 | −预扣额 |
| 本人调用 `refund(freeze_id, key)` 或按 0 结算 | `refund` | +预扣额 | −预扣额 |

充值、冻结金额必须为正。保存 `freeze` 返回的流水 `id`，结算时传入该值。实扣范围为 0 到该笔预扣额，结算一次性解冻整笔。例如，充值 100 后冻结 30，余额为 70 可用、30 冻结。实扣 18 会返还 12，余额变为 82 可用、0 冻结。

每个入账账户共享一个幂等键空间。键为 1 到 128 字节，不能有首尾空白或控制字符。为不同步骤分配不同的稳定键，如 `job:<id>:freeze` 和 `job:<id>:finish`。重试时使用原键和原参数，服务返回原流水。充值重试仍会检查当前管理员权限，权限已撤销时返回 `NotAdmin`。相同键改动操作、充值人、金额或冻结引用会返回 `IdempotencyConflict`。换键重复结算返回 `AlreadySettled`。余额不足、越权、越额或写入失败时整个事务回滚，失败不占用键。

在第 1 节的数据库环境下运行 `QUYA_RUN_DB_TESTS=1 cargo test --workspace --locked credits` 可验证余额守恒、并发重试、事务回滚、迁移约束及 HTTP 合约。

已有 S3 数据库按启动流程自动升级，历史流水保留原值，不推断缺失的管理员身份。`0004_credit_freeze_target.sql` 限定可结算的预扣流水必须为 `freeze`，且可用积分减少额等于冻结积分增加额。其他历史变动仍可查询，不能作为预扣重试成功的凭据或用于结算。升级前若已在 0003 下将结算或退回关联到了不符合上述条件的旧流水，需先核对这些关联，避免新外键校验失败。

仅在已应用 0003 的库中用以下只读查询检查，结果应为 0。结果非零时先核对原始账目，不要自动改写历史流水。

```sql
SELECT count(*) AS invalid_freeze_links
FROM credit_ledger AS s
JOIN credit_ledger AS f ON f.id = s.freeze_id
WHERE f.kind <> 'freeze' OR f.frozen_delta <= 0
   OR f.balance_delta::numeric + f.frozen_delta <> 0;
```

## 7. S5 渠道与模型能力管理

### 配置和授权

渠道是全局配置。在启动服务前设置独立的加密主密钥，与 JWT 签名密钥分开保管。仅在一次性测试库中可用下列命令生成临时值，命令不会输出密钥。持久库应从安全存储向后端注入固定值并单独备份。更换主密钥不会自动重加密已有记录。

```bash
export QUYA_CHANNEL_ENCRYPTION_KEY="$(openssl rand -hex 32)"
```

主密钥留空时可读脱敏配置、管理无凭据渠道、清除旧凭据。写入凭据或探测需要解密的渠道时，缺少主密钥或解密失败返回 503。非空主密钥格式无效、回环开关不为 0 或 1 时，服务拒绝启动。

先注册或登录，使用 access JWT 作 Bearer 认证。由数据库维护人员核对账户 UUID 后在 psql 中授权。每个管理请求重新查询 `users.is_admin`，改为 `false` 后下一次请求即被拒绝。匿名或使用 refresh JWT 返回 401，普通用户返回 403。

```sql
\prompt '管理员账户 UUID ' admin_id
UPDATE users SET is_admin = true WHERE id = :'admin_id'::uuid;
```

### 管理 API

以下路径相对于 `/api/admin/channels`。列表支持 `limit`（1 至 100，默认 50）和 `offset`（默认 0）。新建成功返回 201，删除返回 204，查询、更新、探测与路由成功返回 200。

| 路径 | 方法 | 操作 |
| --- | --- | --- |
| 基础路径 | GET、POST | 渠道列表、新建渠道 |
| `/{channel_id}` | GET、PATCH、DELETE | 查询、更新、删除渠道 |
| `/{channel_id}/models` | GET、POST | 模型列表、新建模型 |
| `/{channel_id}/models/{model_id}` | GET、PATCH、DELETE | 查询、更新、删除当前渠道的模型 |
| `/{channel_id}/health` | POST | 无需请求体，检查上游并保存结果 |
| `/route` | POST | 预览一个满足条件的模型，不创建任务、不扣积分 |

1. 新建渠道可传 `{"name":"演示渠道","base_url":"https://example.test/v1","priority":10,"weight":3}`。示例域名仅演示格式，探测时换成实际服务地址。渠道默认停用。基础地址使用 HTTPS，禁止用户名、密码、查询参数和片段。不要把凭据放在地址、名称或模型名中。
2. 向渠道的 `/models` 提交 `{"model":"music-v1","capabilities":["music","continue","persona"]}`。模型默认启用。能力不可重复，至少包含 `text`、`music`、`image`、`video` 之一，还可声明 `continue`、`inpaint`、`persona`、`reference_audio`、`cover`、`stems`、`lyrics`、`instrumental`。PATCH 提供能力列表时整体替换，未改动的能力保留原 ID 和参数。
3. 渠道需要认证时，通过受保护的连接在新建或 PATCH 的 JSON 中传入只写字段 `api_key`。仅接受 1 至 4096 个可见 ASCII 字符，不接受掩码。应用使用 AES-256-GCM、随机 nonce 和绑定渠道 ID 与地址的附加数据加密。响应中 `api_key_masked` 为 `********` 或 `null`。省略密钥保留原值，清除用 `{"clear_api_key":true}`。已保存凭据时修改地址必须同时重设或清除凭据。
4. 调用健康检查并确认 `health_status` 为 `healthy`，再对渠道 PATCH `{"enabled":true}`。向 `/route` 提交 `{"capabilities":["music","continue"]}`，检查返回的 `channel_id`、`model_id` 和 `model`。也可只查询扩展能力。无匹配项返回 404，空列表、重复或未知能力返回 400。

渠道名全局唯一，模型名在渠道内唯一。重复名称或删除仍有任务引用的渠道返回 409。删除渠道会级联删除模型及其能力，删除模型也会清除对应能力。

### 健康状态与路由

- 探测使用 `GET {base_url}/models`，有凭据时带 Bearer 认证。5 秒内返回 2xx 即健康。超时、网络失败、地址被阻止和其他状态均记为 `unhealthy`。调用方应查看响应中的 `health_status` 与 `checked_at`，不会收到上游响应体。探测期间配置变更返回 409，旧结果不会覆盖新配置。
- 探测禁用代理和重定向，检查并固定 DNS 解析结果。默认禁止回环及私网。仅在本机测试时可启用回环开关，使用如 `http://127.0.0.1:9000/v1` 的 IP 地址。地址或凭据变更会将健康状态重置为 `unknown`。
- 路由只考虑已启用渠道中的已启用模型，排除 `unhealthy`，允许尚未探测的 `unknown`。预览本身不联网、不解密。一个模型须同时满足所有请求能力。渠道优先级、模型优先级依次从高到低比较，默认均为 0。仅在最高的相同优先级组合内先按渠道权重抽取渠道，再按模型权重抽取模型。权重均为正整数，默认 1。
- `0005_channels.sql` 按旧渠道和模型名回填模型，保留已有能力及参数。旧地址不符合新规则时接口返回空地址并排除其路由，通过 PATCH 更正。旧模型缺少服务类型时也不参与路由，补齐能力后恢复。若旧地址曾含凭据，请在上游轮换并通过只写字段重新配置。

在第 1 节的数据库环境中运行 `QUYA_RUN_DB_TESTS=1 cargo test --workspace --locked channels`。测试使用独立的 PostgreSQL schema 和本机临时 HTTP 服务，无需真实供应商凭据。

## 8. S6 模拟供应商与异步任务队列

### 本地验收

使用第 1 节的数据库连接，在仓库根目录运行以下命令。第二条命令强制使用 PostgreSQL，每个测试独立建表并清理，覆盖升级、并发认领、重试、过期回收和 SSE 冒烟。无需外部供应商或额外 worker 进程。

```bash
cargo test --workspace --locked --lib providers
QUYA_RUN_DB_TESTS=1 cargo test --workspace --locked jobs
```

### 入队和结果

服务执行迁移并绑定端口后，启动一个 Tokio worker。S6 只使用本地 `MockProvider`。服务内部通过已认证身份构造的 `Workspace` 入队和读取结果，例如以下片段中的 `repo`。

```rust
let params = serde_json::json!({"prompt": "清晨的小路"});
let job = repo.create_job(None, "lyrics", &params).await?;
// 保存 job.id，订阅进度。收到 succeeded 后从同一用户的仓储读取结果。
let completed = repo.job(job.id).await?;
```

可用第一个参数关联当前用户的歌曲。参数必须为 JSON 对象，可省略 `prompt`，提供时须为字符串。worker 只读取 `prompt`，显式传入 `null` 或其他非字符串值会以 `invalid_input` 失败。历史任务的其他字段即使含有超出 Rust JSON 解析范围的数值，也不会阻塞后续任务。相同输入的 Mock 结果可重复。模拟成本由供应商返回，仅成功时累加到任务的 `cost_credits`。公开草稿试听走下文 S10a 的预扣与结算链路。

| kind | trait | 成功时的 result 字段 | 模拟成本 |
| --- | --- | --- | ---: |
| lyrics | LlmProvider | `lyrics`，含主歌和副歌 | 1 |
| text、llm | LlmProvider | `text`，当前同样给出示例歌词 | 1 |
| music | MusicProvider | `content_type` 为 `audio/wav`，`data_base64` 为 1 秒 8 kHz 单声道 16 位 PCM WAV 测试音 | 5 |
| image | ImageProvider | `content_type` 为 `image/svg+xml`，`data_base64` 为 SVG | 2 |

### 状态、重试和进程中断

- 空闲时每 250 毫秒检查一次。按 `available_at`、创建时间和 ID 认领到期任务。短事务用 `FOR UPDATE SKIP LOCKED` 跳过其他 worker 锁定的任务。`queued → running` 时增加一次 `attempts`，提交事务后才调用供应商。
- 单次调用限时 30 秒。成功进入 `succeeded`，无效参数或未知类型直接进入 `failed`。暂时不可用、超时或租约过期会回到 `queued`，依次等待 1 秒、2 秒，最多尝试 3 次，耗尽后进入 `failed`。两种终态都停止调度。
- `available_at` 在排队时表示下次可运行时间，在运行时表示 60 秒租约的截止时间。写回时先按状态和尝试次数锁定任务，再用数据库时钟校验租约。即使在等待行锁期间过期，也会丢弃结果且不计费。进程意外中断后其他 worker 可回收过期任务。S10b 试听适配器以任务 ID 作为幂等标识，后续有外部副作用的供应商必须支持按该标识去重和查单。
- 迁移 `0006_job_queue.sql` 为已有任务各保留一条当前快照。历史排队任务可立即认领，历史运行中任务按过期处理。旧数据中已达到尝试上限的排队任务直接标记失败。迁移后的每次状态变化都在同一事务中追加进度记录，删除任务会级联清理事件。

### GET /api/jobs/{id}/events

使用与项目接口相同的 Bearer 访问令牌。浏览器可用支持自定义请求头的 `fetch` 读取响应流。不要将令牌放入 URL。未登录或使用刷新令牌返回 401，其他用户的任务和不存在的任务均返回 404，无效 UUID 返回 400。

成功返回 `200 text/event-stream`。首次连接从本任务的第 1 条事件开始，随后按序推送变化，终态后关闭。每帧的 `event` 为 `job`，`id` 是任务内递增的序号。示例为首次认领时的进度。

```text
event: job
id: 2
data: {"job_id":"00000000-0000-4000-8000-000000000001","sequence":2,"status":"running","attempts":1,"cost_credits":0,"error_code":null,"updated_at":"2026-12-28T12:00:00Z"}

```

客户端保存最后处理完成的序号，断线时通过请求头 `Last-Event-ID` 续读其后的事件。已读到终态时返回 204，负数、非整数或超出当前序号返回 400。进度流不包含提示词、产物、用户信息或上游原始错误。失败和重试时的 `error_code` 为固定代码，下一次认领时清空。

## 9. S7 灵感收集箱

登录后从顶部「灵感箱」或「我的」进入 `/inspirations`。新建页为 `/inspirations/new`，详情页为 `/inspirations/{id}`。使用 S3 的 `inspirations` 表，服务端从访问令牌获取所有者。未登录或使用刷新令牌返回 401，访问其他用户或不存在的记录均返回 404，参数无效返回 400。

| 请求 | 行为 |
| --- | --- |
| `POST /api/inspirations` | 按下方示例创建，返回 201 和完整记录 |
| `GET /api/inspirations` | 返回当前用户的记录数组，按创建时间、ID 降序排列 |
| `GET /api/inspirations/{id}` | 返回单条记录，含创建和修改时间 |
| `PATCH /api/inspirations/{id}` | 至少提交一个字段，未提供的字段保持不变。拒绝显式 null，`{"tags":[]}` 清空标签 |
| `DELETE /api/inspirations/{id}` | 删除成功返回 204，响应体为空 |
| `POST /api/inspirations/{id}/analyze` | 无需请求体。按类型、正文与标签模拟分类和情绪识别，不修改原记录、不扣积分 |

```json
{"kind":"story","content":"失眠的夜，听着雨","tags":["雨","夏夜"]}
```

- `kind` 为 `text`、`voice`、`photo`、`story`、`humming`、`ambient`、`video`、`dream` 或 `diary`。媒体类记录保存描述、转写文本或链接。当前无文件上传、自动转写或外部模型调用。示例记录的分析结果为 `{"category":"叙事片段","emotion":"忧伤","mock":true}`。
- `content` 去除首尾空白后为 1 到 10000 个 Unicode 字符。可省略 `tags`，传入时最多 12 项，每项去除首尾空白后为 1 到 32 个字符，不能含中英文逗号或控制字符。服务端按首次出现顺序去重。网页可用中英文逗号分隔标签。
- 列表的 `q` 最多 200 个字符，在正文和各个标签内分别进行不区分大小写的字面匹配，`%` 与 `_` 没有通配符含义。`kind` 筛选类型，`tag` 完整匹配单个标签并区分大小写。条件可组合。分页参数 `limit` 为 1 到 100，默认 50，`offset` 默认 0。网页每页展示 12 条，多取 1 条判断是否还有下一页。
- **Inbox paging / 灵感箱翻页** — Next and Previous keep the text and exact tag you are editing. Results use the last applied filters until you submit the search or change the type, which starts on page one. / 上一页和下一页会保留未提交的搜索词与精确标签。列表仍使用已生效的条件，提交搜索或切换类型后从第一页显示新结果。

按第 1 节配置数据库后，在根目录验证。

```bash
QUYA_RUN_DB_TESTS=1 cargo test --workspace --locked inspiration
(cd web && npm test && npm run build)
```

浏览器复核可从未登录状态打开新建页，登录或注册后保存上述示例。刷新详情，查看模拟分析，修改类型和正文，再点击标签回到列表，组合关键词和类型筛选。删除后重新加载列表，确认记录已消失。

## 10. S8 半句 AI 音乐制作人

登录后从顶部「半句」或「我的」进入 `/producers`。选择「故乡」示例或直接输入故事，发送后进入 `/producers/{id}`。可补充情绪、人声和乐器要求，也可直接点击「生成三个方向」。每张卡片支持复制。重新打开详情页会恢复聊天记录和当前方案，首页下方可翻阅历史对话。

所有接口使用登录用户的访问令牌，服务端从令牌确定所有者。未登录或传刷新令牌返回 401，不存在和无权访问的会话均返回 404。以下请求成功均返回 200。

| 请求 | 用途 |
| --- | --- |
| `POST /api/producers/chat` | 首次只传 `message`，续聊再传 `session_id`。每次写入一对用户消息和半句回复，成功后清空旧方案 |
| `POST /api/producers/{id}/directions` | 路径使用会话 UUID，无需请求体。基于完整历史生成并保存三套方案，重复请求替换当前方案 |
| `GET /api/producers/{id}` | 返回会话详情，与两个 POST 返回相同结构 |
| `GET /api/producers` | 返回按最近更新时间倒序的摘要数组，每项含 `session_id` 与首条消息前 40 个字符 `topic`。支持 `limit`（1–100，默认 50）与 `offset`（默认 0） |

第一次发送的请求体示例

```json
{"message":"想写一首回到故乡的歌"}
```

会话详情示例

```json
{
  "session_id": "d74fb758-73a4-496c-92eb-ec921dbefc22",
  "messages": [
    {"role":"user","content":"想写一首回到故乡的歌"},
    {"role":"assistant","content":"我想把「想写一首回到故乡的歌」留作这首歌的核心。你想让听众听完觉得温暖，还是有一点遗憾？"}
  ],
  "directions": null
}
```

续聊时使用实际返回的会话 ID，例如 `{"session_id":"d74fb758-73a4-496c-92eb-ec921dbefc22","message":"想要女声和钢琴，轻快一点"}`。生成成功后，`directions` 变为恰好三项的数组，每项含 `title`、`genre`、`mood`、`instruments`、`vocals`、`perspective`。乐器为 1–8 个不重复的字符串，其他字段为非空字符串。

- `0007_producer_sessions.sql` 保存每个用户的会话。单条消息去首尾空白后限 1–2000 个 Unicode 字符，禁止空字符。为限制完整历史的大小，每个会话最多 32 轮，满后仍可生成方案。无效输入返回 400。
- [对话模板](../server/src/producers/chat.txt) 和 [方案模板](../server/src/producers/directions.txt) 后附 JSON 序列化的对话，方案提示词内嵌与校验器相同的 [JSON Schema](../server/src/producers/directions.schema.json)。模型输出先按 Draft 2020-12 校验，再检查重复键、去除首尾空白后的重复标题和单张卡内的重复乐器。上游不可用或输出无效时返回 502，不写入失败结果。生成过程中其他请求已续聊时返回 409，刷新后再试。
- 本地 `MockProvider` 通过 `LlmProvider::generate_text` 模拟回复，只从用户发言中匹配主题、曲风、情绪、乐器和演唱关键词。每类以最近一次明确选择为准，可识别「不要女声，换成男声」等简单修正。支持的词表见 [mock.rs](../server/src/producers/mock.rs)，复杂语义和未收录的词可能无法识别。同一段对话产生相同方向，不调用外部服务、不扣积分、不创建音频任务。

浏览器复核时先用「故乡」生成方案，再发送「改写毕业季的合照，想要爵士，不要女声，换成男声和钢琴，轻快一点」。确认原卡片清空，再次生成后应看到毕业主题，三张卡均包含爵士、男声、钢琴和轻快。刷新或通过「新对话与历史」重新打开，核对四条消息与三张卡片，并试用复制按钮。

按第 1 节配置本机数据库后，在仓库根目录运行以下验证。

```bash
QUYA_RUN_DB_TESTS=1 cargo test --workspace --locked producer
make lint
QUYA_RUN_DB_TESTS=1 make test
```

<a id="s10a"></a>
### S10a · Mock preview / 模拟试听

Open a saved lyric draft with at least 5 available credits and click **Generate preview**. Save any edits first. The worker simulates a music provider locally with a one-second WAV test tone. No provider credentials or network requests are needed. Registration grants no credits. Use the existing administrator top-up service in an isolated development database. The integration tests provision synthetic accounts.

用至少有 5 个可用积分的账号打开歌词草稿，保存修改后点击「生成试听」。后台在本地模拟供应商，产物是一秒 WAV 测试音，无需供应商凭据或外部请求。注册不赠送积分。隔离开发库可用现有管理员充值服务，集成测试自行创建虚拟账号并充值。

1. Authenticated `POST /api/generations` accepts `draft_id` (UUID) and `revision` (positive integer). It returns HTTP 202 with a job ID, or 402 for insufficient credits and 409 for stale revisions. The server selects an eligible music channel for routing metadata or uses the built-in mock when none is available. Both paths run Mock. The server snapshots the direction and lyrics, reserves 5 credits and queues the job in one transaction.
   登录后提交草稿 ID 和正整数修订号，202 返回任务 ID。余额不足返回 402，修订过期返回 409。按音乐能力选择渠道并记录路由，无可用渠道时使用内置模拟路由。两种情况都调用本地 Mock。保存方向与歌词快照、预扣和入队在同一事务内完成。
2. Follow `GET /api/jobs/{id}/events` and read `GET /api/generations/{id}` on completion. Reopening a draft returns the current revision’s `generation_id`. Identical submissions return the same job. To retry after a final failure include `retry_of` with that failed job ID. A new saved revision can start a new job.
   订阅任务进度，终态后查详情。重开草稿可取得当前修订的任务 ID。重复提交返回原任务，最终失败后显式附上该失败任务 ID 才会再次预扣。新修订可发起新任务。
3. The worker writes each attempt to `data/artifacts` relative to the server working directory. Use persistent shared storage if processes run separately. Only the winning attempt is accessible through authenticated `GET /api/generations/{id}/audio`. The terminal event, child version, lyric snapshot and settlement commit together. Transient errors retry up to three total attempts. Terminal failure releases the hold. Legacy jobs without a hold retain their original JSON results.
   每次尝试分别写入服务工作目录下的产物目录。多进程部署需共享持久目录。音频接口只向本人开放已成功提交的尝试。终态事件、子版本、歌词快照及结算一同提交。暂时错误最多尝试三次，最终失败全退。无预扣的旧队列保持原 JSON 结果格式。

<a id="s10b"></a>

### S10b · Music provider adapter / 音乐供应商适配层

**Simulated provider** is visible before submission. The router checks capabilities, stored health status and endpoint syntax. For the selected channel it asks the masked view only whether a key exists. It never loads or decrypts key material. The server snapshots the mode and reason with the draft. Both submission and detail return `mock` and nullable `mock_reason`. Older jobs keep the generic label. No setting enables live traffic in this slice.

提交前即可看到「模拟供应商」。沿用渠道能力、已记录的健康状态和地址格式校验，选中渠道后只向脱敏视图查询是否已配置密钥，不读取或解密密钥。模式和原因随草稿快照保存，提交及详情均返回 `mock` 和可空的 `mock_reason`。历史任务沿用通用模拟标记。本阶段没有启用真实请求的开关。

| Reason / 原因 | Local behavior / 本地行为 |
| --- | --- |
| `no_route` | No eligible channel, use the built-in mock. / 无可用渠道，使用内置模拟。 |
| `invalid_config` | Blank model, control characters or more than 120 characters, discard the invalid model. / 模型名为空白、含控制字符或超过 120 字符时舍弃无效配置。 |
| `missing_key` | Keep the route for audit and use the mock. / 缺少密钥，保留选路信息并回退模拟。 |
| `offline` | Key present, live transport disabled. / 已配置密钥，真实调用仍禁用。 |

`preview_request` maps the job UUID to a stable idempotency key and passes revision, effective model and a prompt containing only the six direction fields and ordered lyric sections. `MusicAdapter` accepts a canonical 16-bit mono or stereo PCM WAV and 1–5 credits. The queue alone stores the winning attempt and settles the hold. Unbilled jobs keep their S6 interface.

`preview_request` 用任务 UUID 作为稳定幂等标识，传递修订号、实际模型和仅含六项方案字段与有序歌词段落的提示词。`MusicAdapter` 接受标准头的 16 位单声道或双声道 PCM WAV，费用须为 1 至 5 积分。仅队列负责保存成功尝试并结算预扣。无预扣任务保留 S6 接口。

| Response / 响应 | Safe code / 安全错误码 | Automatic retry / 自动重试 |
| --- | --- | --- |
| 401, 403 | `provider_auth` | No / 否 |
| 429 | `provider_rate_limited` | Yes / 是 |
| 408, 504 or 30 s deadline / 30 秒超时 | `provider_timeout` | Yes / 是 |
| Other 5xx or unavailable / 其他 5xx 或服务故障 | `provider_unavailable` | Yes / 是 |
| Queued or running / 排队或处理中 | `provider_pending` | Check status / 复查状态 |
| Other 4xx, invalid input or output / 其他 4xx、输入或结果无效 | `invalid_input`, `invalid_output` | No / 否 |

`MusicAdapter::reconcile` is an internal read-only interface over `MusicProvider::lookup_music`. Before each automatic retry, look up the same job ID. Reuse a completed result, keep waiting on a pending job or return the classified error. Only confirmed absence allows resubmission. Stateless Mock reports absence. The existing queue waits 1 s then 2 s with three attempts total, including pending observations. Final failure refunds the hold. An explicit user retry creates a new job ID. A stateful implementation must deduplicate by ID and handle late completion before any live rollout.

`MusicAdapter::reconcile` 是基于 `MusicProvider::lookup_music` 的内部只读对账接口。每次自动重试先按原任务 ID 查单，已完成就复用结果，处理中继续等待，失败则返回分类错误。只有明确查无记录才允许重发。无状态模拟供应商返回查无记录。队列沿用 1 秒、2 秒退避，共尝试最多三次，包含等待中的查单。最终失败退回预扣。用户显式重试会创建新任务 ID。真实接入前，有状态供应商还需按 ID 去重并处理迟到结果。

The preview also translates the worker's own codes `unsupported_kind`, `lease_expired`, `attempts_exhausted`, `artifact_unavailable` and `cost_overflow`. The cross-language regression test reads the Rust sources from this checkout. It checks each fallback and error in both dictionaries and in its own display field, including `invalid_input`. Unknown codes stay hidden.

试听面板也翻译上述五个队列自身的错误码。跨语言回归测试直接读取本项目 Rust 源码，逐一核对回退原因和错误码在两套词典中的键及对应显示位置，包含 `invalid_input`。未知码不展示。

Offline checks from the project root, with locked dependencies available / 在项目根目录使用已缓存的锁定依赖串行离线验证

```sh
cargo test --offline --locked --lib -j 1 providers -- --test-threads=1
cargo test --offline --locked --lib -j 1 jobs::tests::preview_errors -- --test-threads=1
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 web/tests/generations.test.mjs
```

Without Cargo dependencies, run the isolated transport contract tests only / Cargo 缓存不足时可单独测试适配契约，不覆盖完整服务

```sh
mkdir -p target
rustc --edition 2024 --test server/src/providers/contract.rs -o target/provider-contract
target/provider-contract --test-threads=1
```

<a id="s11a"></a>

### S11a · Version tree and favorites / 版本树与收藏

Open a saved draft. **Version tree** shows all roots of that song, with child branches in version order. The current draft is marked. A successful preview adds a child automatically. A failed attempt creates no version. Use the heart to add or remove a favorite, then try **Favorites**. The stars set a [rating](#s16). Set two versions as **A** and **B** to see local creation time, status and mode side by side. Differing values are shaded. Select a version again to deselect it or clear both. Filtering preserves the selection. English is the default. The tree toolbar switches its core labels and version metadata among English, Simplified Chinese and Traditional Chinese. The switch changes local time formatting without rereading the confirmed tree or clearing filters.

打开已保存的草稿。「版本树」按版本号展示同一歌曲的多个根及各自的子分支，并标明当前草稿。成功试听会自动加入子版本，失败不产生版本。点击爱心收藏或取消收藏，可用「已收藏」筛选。星标用于[评分](#s16)。将两个不同版本分别设为 A、B，并排查看本地创建时间、状态和模式，差异行有底色。再次点击已选版本取消选择，也可清空两个选择。筛选会保留对比项。默认英文，切换简体中文保留对比和未保存的歌词。

- Apply migration `0010_version_favorites.sql` with the existing SQLx migrations. Each song has one owner. Existing and new versions start with `favorite=false`. / 随现有 SQLx 迁移应用 `0010_version_favorites.sql`。每首歌只有一个所有者，新旧版本默认均未收藏。
- `GET /api/songs/{song_id}/version-tree?limit=100&offset=0` returns metadata only, ordered by `version_number`. The client reads consecutive pages before grouping by `parent_version_id`. Selecting both sides starts the separate [S15](#s15) reads. / 鉴权后按版本号升序返回元数据。前端顺序读完分页后按父版本 ID 分组。选齐两侧后另行发起 [S15](#s15) 读取。
- `status` and `mock` come from the linked job. Drafts and manual versions have nulls for both and display **Not generated**. Older previews default to simulation. Only an explicit non-mock provider on the job shows **Live**. S10b still runs locally. / 状态和模式来自关联任务。草稿与手动版本的这两个字段均为空，显示「未生成」。旧试听默认模拟，仅任务明确记录非模拟供应商时显示「真实」。S10b 仍只在本地运行。
- `PUT /api/versions/{version_id}/favorite` accepts only `{"favorite":true}` or `{"favorite":false}`. Repeated writes return 204. Both routes require authentication (401) and return 404 for missing or inaccessible resources. Favorites do not change lyrics, revision numbers, jobs or credits. / 用布尔值幂等设置收藏或取消，重复写入返回 204。两接口均需鉴权（401），不存在或无权访问均为 404。收藏不影响歌词、修订号、任务或积分。

Run the offline web tests from the repository root. Rust integration tests in `server/src/integration/{catalog,generations}.rs` require a separate disposable PostgreSQL database for database assertions. / 在项目根目录串行运行前端离线测试。上述 Rust 集成测试中的数据库断言需使用独立临时 PostgreSQL 库。

```sh
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 web/tests/*.test.mjs
cargo check --workspace --offline --locked -j 1
cargo test --workspace --offline --locked -j 1 --no-run
```

<a id="s12"></a>

### S12 · Gene inheritance and chorus reuse / 基因继承与副歌复用

1. Save any edits in the open draft. In **Version tree**, select **Reuse** on a draft, a completed preview or a manual version. English is the default. Switching to Simplified Chinese keeps the selection. / 先保存当前修改。在「版本树」对草稿、成功试听或手动版本点击「复用」。默认英文，切换简体中文保留选择。
2. **Inherit genes** copies the available genre, mood, instruments, vocals and perspective. Missing fields and the direction title come from the open draft. Select **Chorus version** and **Chorus** to preview one section. For a chorus alone, turn inheritance off. For genes alone, choose **No chorus** and write a verse before saving. / 「继承基因」带入可用的曲风、情绪、乐器、演唱和视角，缺少的字段与方向标题沿用打开的草稿。选择「副歌来源版本」和「副歌」预览单个段落。仅需副歌时可关闭继承。仅需基因时选「不复用副歌」，填写空白主歌后再保存。
3. **Start new draft** opens a separate editor in the same project and song by default. The destination can change. Move the copied chorus or add new sections. Save once before editing or removing that chorus. The source stays unchanged. Reopen the draft and use **Draft sources** to see the references and return to the base draft. / 「新建草稿」打开独立编辑器，默认沿用原项目和歌曲，可另选保存位置。可移动副歌或添加段落，首次保存后即可改写或移除副歌。原版本保持不变。重开后在「草稿来源」查看引用并返回基础草稿。

#### API and persistence / 接口与持久化

- Authenticated `GET /api/versions/{version_id}/reuse` returns `source` (version ID and number), `genes`, lyric `revision`, `choruses` and an optional [S15](#s15) `audio_url`. Each chorus carries its original zero-based `section_index` and exact `text`. The UI counts sections from one. Only `kind: "chorus"` qualifies. With no lyrics, the revision is null and the list is empty. The tree still loads metadata only. / 鉴权后返回版本引用、基因、歌词修订号、可复用副歌和 [S15](#s15) 可选的 `audio_url`。仅取真正的副歌，保留在全篇中的原始下标（从 0 起，界面从 1 起）、空白和换行。无歌词时修订号为空、列表为空。版本树仍只加载元数据。
- Fields come from `song_versions.genes`, then legacy `params.direction`, then top-level `params`. A manual `style` or `styles` can supply `genre`. Unknown and invalid fields are ignored. New drafts and successful previews save all five musical fields to the existing JSONB column. No migration, job or charge is required for reuse. / 依次读取版本基因、旧方向快照和参数顶层。手动版本的风格字段可补充曲风，忽略未知或无效字段。新草稿与成功试听将五项音乐字段写入现有 JSONB 列。复用无需迁移，不创建任务或扣费。
- On initial `PUT /api/drafts/{new_uuid}` send `revision: 0`, the destination, the open draft’s `session_id`, the merged `direction` and `start.reuse`. Supply at least one of `genes` and `chorus`, using null for an unused choice. The fragment below combines genes from V2 and section 5 of V3. Include that exact chorus in `sections`. / 首次保存用新草稿 ID，修订为 0。在原有目标、会话与合并方向之外，增加下列 `start.reuse`。基因与副歌至少选一项，未选项传空值。示例取 V2 的基因和 V3 的第 5 段，提交段落必须含该副歌原文。

```json
{
  "base_draft_id": "00000000-0000-4000-8000-000000000001",
  "genes": { "version_id": "00000000-0000-4000-8000-000000000002", "version_number": 2 },
  "chorus": {
    "source": { "version_id": "00000000-0000-4000-8000-000000000003", "version_number": 3 },
    "revision": 4,
    "section_index": 4
  }
}
```

- The server checks ownership of the base draft, each source and the destination. Both sources must belong to the base song. The base supplies the session and the server recomputes the merged direction. / 服务端核对基础草稿、各来源与保存目标的归属。两个来源必须属于基础歌曲，会话取自基础草稿，合并后的方向由服务端重新计算。
- Missing authentication returns 401. Missing or inaccessible resources return 404. Invalid references, choosing a chorus from a version without lyrics, and changing even the whitespace of the selected chorus return 400. A stale positive lyric revision, a changed direction or a conflicting retry returns 409. If the source changed, keep any new writing and reselect the section. / 未登录返回 401，资源不存在或无权访问返回 404。无效引用、从无歌词版本选择副歌或改动副歌原文（包括空白）返回 400。有效修订号过期、方向变化或重试冲突返回 409。来源更新后，请保留新写的内容并重新选择段落。
- The same-song parent is the gene version, or the chorus version for chorus-only reuse. Another destination song gets a root. Validated references persist in `params.reuse` and draft detail `reuse`. Retry with the same UUID and identical body. Later edits send just the revision and sections. They retain the original attribution even after rewriting the chorus. / 同曲以基因版本为父节点，仅用副歌时以副歌版本为父节点。另存到其他歌曲时创建根版本。来源持久化到版本参数并随草稿详情返回。首次重试复用相同 UUID 与请求体。后续仅传修订和段落，改写后仍保留最初来源。

#### Synthetic regression checks / 虚拟数据回归

Run from the repository root with cached dependencies. The web tests cover independent drafts, exact section selection and bilingual source labels after reopening. The Rust unit tests check field fallback and distinguish invalid chorus references from stale revisions. / 在项目根目录使用本地缓存依赖串行执行。前端覆盖草稿独立性、指定副歌原文和重开后的双语来源。Rust 单测检查字段回退，区分无效副歌引用与修订冲突。

```sh
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 web/tests/reuse.test.mjs
cargo test --offline --locked -j 1 --lib drafts::reuse::tests -- --test-threads=1
```

For the HTTP and persistence checks, point `QUYA_TEST_DATABASE_URL` at a disposable local PostgreSQL database. Each test gets a temporary schema. These checks include cross-account and cross-song rejection, retry after a source edit, reopening both references, and preview snapshots. / HTTP 与持久化回归需将 `QUYA_TEST_DATABASE_URL` 指向本地独立测试库，每项测试使用临时模式。覆盖拒绝跨账号和跨曲来源、来源编辑后重试、重开保留双来源及试听快照。

```sh
QUYA_RUN_DB_TESTS=1 cargo test --offline --locked -j 1 --bin quya-server integration::drafts -- --test-threads=1
QUYA_RUN_DB_TESTS=1 cargo test --offline --locked -j 1 --bin quya-server integration::generations::submit_route_recover_snapshot_settle_replay_and_listen_once -- --test-threads=1
```

<a id="s13"></a>

### S13 · Gene fusion / 基因融合

1. Save any edits. In **Version tree**, set two distinct versions of this song as **A** and **B**. Click **Fuse genes** under the comparison to use the same two S12 snapshots. English is the default. Changing language keeps the selections. / 先保存修改。在「版本树」把同曲的两个不同版本分别设为 A 和 B，再点对比表下方的「基因融合」，复用对比时读取的两份 S12 快照。默认英文，切换简体中文会保留选择。
2. Choose a version or **Merge** for each row. **Fusion preview** updates as you choose. With two complete versions, genre and vocals start on A, mood and perspective on B, and instruments start merged. / 每行选一个版本或「合并」，「融合预览」会随选择更新。两个版本字段齐全时，曲风和演唱默认取 A，情绪和视角取 B，乐器默认合并。
3. **Start fused draft** opens a separate draft with the original direction title, a fresh ID and an empty verse. Write lyrics and select **Save draft**. Saving to the same song makes A the parent, even if you selected B first. Saving to another song creates a root. **Draft sources** shows both version numbers. Expand **Field sources** for the individual choices, even after editing and reopening. / 点击「用融合方向新建草稿」，保留方向标题，生成独立 ID 和空白主歌，写入歌词后点「保存草稿」。同曲始终以 A 为父节点，另存到其他歌曲时创建根版本。改写并重开后，「草稿来源」仍显示两个版本号，展开「各字段来源」可查每项选择。
4. Fusion itself costs no credits and creates no job. **Generate preview** on the saved draft follows [S10a](#s10a) and [S10b](#s10b). A route without a key records `missing_key`. With no route the reason is `no_route`. Both use the local mock. Success costs 5 credits and adds a child with the fused snapshot and a one-second test tone. / 融合本身不扣积分，也不提交任务。保存后点击「生成试听」，沿用 S10a 和 S10b。渠道无密钥记录 `missing_key`，无可用渠道记录 `no_route`，均使用本地模拟供应商。成功后结算 5 积分，在融合草稿下新增一个保存融合快照和一秒测试音的子版本。

**Base draft and sources / 基础草稿与来源** — If you open V1 and set V3 as A and V2 as B, V1 remains the base (`base_draft_id`). V3 is the first source (`genes`) and the parent when saving to the same song. V2 is the second source (`fusion.source`). **Back to base draft** before the first save and **Open base draft** under **Draft sources** after saving both return to V1. S12 inheritance and chorus reuse keep **Back to source draft** and **Open source draft**.

在 V1 中将 V3 设为 A、V2 设为 B，V1 仍是基础草稿（`base_draft_id`）。V3 是第一来源（`genes`），保存到同曲时为父节点。V2 是第二来源（`fusion.source`）。首次保存前点「返回基础草稿」，保存后在「草稿来源」点「打开基础草稿」，都回到 V1。S12 继承和副歌复用仍显示「返回来源草稿」和「打开来源草稿」。

#### Field rules / 字段规则

- `fusion.fields` must contain exactly five own, enumerable keys (`genre`, `mood`, `instruments`, `vocals`, `perspective`). The preview rejects missing, inherited or extra keys such as `title`. Rust requires all five fields and rejects unknown keys. / `fusion.fields` 必须且只能包含曲风（`genre`）、情绪（`mood`）、乐器（`instruments`）、演唱（`vocals`）和视角（`perspective`）这五个自身可枚举键。预览拒绝缺失、继承来的键和 `title` 等多余键。Rust 端五项均必填，拒绝未知键。
- Each preview captures both source IDs and version numbers along with the five choices used to compute the direction. Later changes to the inputs leave that preview and its draft creation request intact. / 每次预览都会记录两个来源的 ID、版本号和计算方向时使用的五项选择。之后改选不会改变已生成的预览或用它创建草稿时的请求。
- Each source must have at least one usable musical field. The default choices include both versions, even for partial snapshots. A single available value is used as-is. When both versions lack the field, only `base` is available and uses the open draft’s value. The open draft also supplies the trusted session and direction title. / 每个来源都要有可用的音乐字段。字段不全时，默认选择也会用到两个版本。某项只有一方有值时沿用其原值。双方都缺此项时只能选 `base`，沿用基础草稿的值。会话和方向标题也取自基础草稿。
- Text merges trim both values, keep identical text once and join different text in selection order with ` / `. The limit is 200 Unicode code points per field. / 合并文本时先去掉两端空白，相同文本只保留一次，不同文本按选择顺序用 ` / ` 连接。每项上限为 200 个 Unicode 码点。
- Instruments form an ordered union. Trim each name and ignore ASCII case when matching, keeping the first spelling. For example, `[" Piano ", "笛子"]` and `["piano", "bass"]` yield `["Piano", "笛子", "bass"]`. If a merge exceeds 8 instruments or the text limit, choose a single source for that field. Nothing is silently truncated. / 乐器按顺序取并集，去掉名称两端空白，匹配时忽略英文字母大小写，保留首次出现的拼写。上例中钢琴只出现一次。乐器超过 8 件或文本超限时，请为该字段改选单个来源，系统不会截断。

#### Save and reopen / 保存与重开

Read each source with authenticated `GET /api/versions/{version_id}/reuse`. Use the [S12](#s12) initial `PUT /api/drafts/{new_uuid}` with `revision: 0`, the previewed `start.direction`, session, destination and user-written sections. The following **start.reuse** fragment uses V3 first and V2 second. S12 inheritance and chorus reuse continue to omit `fusion`. / 鉴权后逐个读取来源。沿用 S12 首次保存请求，传修订 0、预览方向、会话、目标和新写的歌词段落。以下为先选 V3、再选 V2 的 **start.reuse** 片段。原 S12 继承与副歌复用请求继续省略 `fusion`。

```json
{
  "base_draft_id": "00000000-0000-4000-8000-000000000001",
  "genes": { "version_id": "00000000-0000-4000-8000-000000000003", "version_number": 3 },
  "chorus": null,
  "fusion": {
    "source": { "version_id": "00000000-0000-4000-8000-000000000002", "version_number": 2 },
    "fields": {
      "genre": "first",
      "mood": "second",
      "instruments": "merge",
      "vocals": "merge",
      "perspective": "second"
    }
  }
}
```

The server checks the base draft, both version IDs and numbers, ownership, song and session, then recomputes every field. It stores the choices in `song_versions.params.reuse` and the musical result in `genes`. No migration is needed. Retry creation with the same ID and body. For later edits send only the revision and sections. `GET /api/drafts/{id}` returns the original `reuse` without fetching either source again. / 服务端核对基础草稿、两个版本的 ID 和版本号、归属、歌曲和会话，重新计算每项字段。选择记录保存在 `song_versions.params.reuse`，融合结果写入 `genes`，无需迁移。首次重试使用相同 ID 和请求体，后续修改只传修订和段落。重开草稿从详情中的 `reuse` 恢复来源，无需重新请求两个版本。

- **400** for invalid choices, duplicate sources, sources outside the base song, mixing fusion with a chorus reference or exceeding the limits. **401** for no authentication. **404** for inaccessible resources. **409** for a mismatched direction or conflicting retry. / 无效选择、来源重复、来源与基础草稿不同曲、融合同时携带副歌引用或合并超限返回 **400**。未登录返回 **401**，资源不可访问返回 **404**，方向不一致或重试冲突返回 **409**。

#### Offline regression checks / 离线回归

Use locally cached dependencies. The two HTTP tests need a disposable local PostgreSQL database configured through `QUYA_TEST_DATABASE_URL`. They check ownership, rollback, parentage, retry, reopening and a keyless mock preview through the worker. / 使用本地已缓存依赖。最后两条 HTTP 集成测试需用 `QUYA_TEST_DATABASE_URL` 指向独立的本地临时 PostgreSQL 库，覆盖归属、回滚、父子关系、重试、重开及无密钥模拟任务与试听。

```sh
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 web/tests/*.test.mjs
cargo test --offline --locked -j 1 --lib drafts::reuse::fusion::tests -- --test-threads=1
QUYA_RUN_DB_TESTS=1 cargo test --offline --locked -j 1 --bin quya-server integration::drafts::reuse::fusion_validates_two_owned_versions_and_preserves_the_exact_choices -- --test-threads=1
QUYA_RUN_DB_TESTS=1 cargo test --offline --locked -j 1 --bin quya-server integration::generations::fused_draft_previews_without_a_key -- --test-threads=1
```

<a id="s14"></a>

### S14 · Fusion draft preview loop / 融合草稿生成试听闭环

S14 closes the path from a saved S13 fusion draft to a playable preview. Open the saved fusion draft and use **Music preview**. The panel identifies the draft as a fusion and shows the first source from `reuse.genes` together with the second source from `reuse.fusion.source`. English remains the default, and switching to Simplified Chinese updates this label and the existing provider messages. / S14 打通保存后的 S13 融合草稿到可播放试听的路径。打开已保存的融合草稿，在「音乐试听」中发起生成。面板会标明融合草稿，并显示 `reuse.genes` 的第一来源和 `reuse.fusion.source` 的第二来源。默认英文，切换简体中文后该标签和已有供应商提示同步更新。

The request uses the saved draft ID and revision. The existing adapter checks only whether a route and key are present. A route without a key records `missing_key`, while no eligible route records `no_route`. Both cases use the local mock and keep the same one-second WAV behavior. The reason is stored on the job and is translated by the web panel in both languages. / 请求使用已保存的草稿 ID 和修订号。现有适配层只检查渠道和 key 是否存在。渠道无 key 时记录 `missing_key`，没有可用渠道时记录 `no_route`。两种情况都使用本地模拟，并保持一秒 WAV 行为。回退原因写入任务，由 Web 面板提供英简双语文案。

On success the existing 5-credit hold settles once. The worker creates one child version with the fusion draft version as `parent_version_id`, copies the ordered lyric snapshot, and preserves the complete `reuse` object in the child `params`. This keeps `genes.version_id`, `fusion.source.version_id`, both version numbers and all five field choices traceable from the generated version. The version tree therefore shows the generated preview directly below the fusion draft. / 成功时沿用现有 5 积分预扣并只结算一次。worker 创建一个子版本，把融合草稿版本写入 `parent_version_id`，复制有序歌词快照，并在子版本 `params` 中保留完整 `reuse` 对象。这样可从生成版本追溯 `genes.version_id`、`fusion.source.version_id`、两个版本号和五项字段选择。版本树会把生成试听直接显示在融合草稿下方。

If all attempts fail, the hold is refunded and no version is inserted. The failed job remains available for an explicit request with `retry_of`. A retry creates a new hold and can create one child only after its own successful completion. Duplicate submissions for the same revision or retry ID remain idempotent. / 如果所有尝试都失败，预扣积分会退回，不会插入版本。失败任务可通过带 `retry_of` 的显式请求重试。重试会创建新的预扣，只有本次成功完成后才会创建一个子版本。同一修订或同一重试 ID 的重复请求仍保持幂等。

#### S14 offline regression / S14 离线回归

The synthetic integration cases cover a keyless route, no route, the simulation reason, one successful settlement, final refund, explicit retry, the parent edge, one version-tree child and both stored source references. The web case covers the default English fusion label, the Chinese label and the normal generation payload. No provider key value is read and no network request is made. / 合成数据集成用例覆盖无 key 渠道、无渠道、模拟原因、一次成功结算、最终退款、显式重试、父节点边、唯一版本树子节点及两份来源引用。Web 用例覆盖默认英文融合标签、中文标签和普通生成请求体。不读取供应商 key 值，也不发起网络请求。

```sh
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 web/tests/generations.test.mjs web/tests/fusion.test.mjs
QUYA_RUN_DB_TESTS=1 cargo test --offline --locked -j 1 --bin quya-server integration::generations::fused_draft_previews_without_a_key -- --test-threads=1
QUYA_RUN_DB_TESTS=1 cargo test --offline --locked -j 1 --bin quya-server integration::generations::fused_draft_no_route_failure_refunds_and_retries_without_a_child -- --test-threads=1
```

<a id="s15"></a>

### S15 · A/B version comparison / 版本 A/B 对比试听

1. Open a saved draft. In **Version tree**, use **Set as A** and **Set as B** on any two different versions of the song. Either side can be first. Select the same side again to unset it or use that side on a third version to replace it. A version cannot occupy both sides. English is the default. Changing language or filtering favorites preserves the pair. / 打开已保存的草稿，在「版本树」把同曲的两个不同版本分别「设为 A」「设为 B」。可先选任一侧，再点已选按钮取消该侧，也可在第三个版本上直接替换一侧。同一版本不能自比。默认英文，切换简体中文或筛选「已收藏」都会保留选择。
2. Compare the version numbers, source types, parent numbers or roots, creation times, statuses and modes. Each of the five fields shows **Same** or **Different**. Text is compared exactly. Instruments must match in order and value. Two missing values are the same. One missing value differs from a present value. Missing fields show **Not set** and never borrow from the open draft. / 并排查看版本号、来源类型、父版本号或根版本、创建时间、状态和模式。曲风、情绪、乐器、演唱、视角逐项标注「相同」或「不同」。文本精确匹配，乐器按顺序逐项比较。两侧都缺失算相同，只有一侧缺失算不同。缺失项显示「未设置」，不借用当前草稿的值。
3. Click **Play A** or **Play B** to start that preview from the beginning. A side without audio shows **No preview**. If loading fails, retry that side. **Clear comparison** stops playback and restores the ordinary tree without changing the draft or favorites. / 点击「试听 A」或「试听 B」从头播放对应版本。没有音频的一侧显示「暂无试听音频」，加载失败可单独重试。「清除对比」停止播放并恢复普通版本树，草稿和收藏保持原状。

The tree still loads metadata only. Once both sides are selected, the client reads the two authenticated `GET /api/versions/{version_id}/reuse` snapshots in A/B order. The musical gene table and fusion editor share them. Version metadata stays visible while either snapshot loads or needs a retry. A maps to `genes`, B to `fusion.source`. The server derives the optional `audio_url` from the linked generation job when the version has saved audio. Manual parameters cannot supply it. / 版本树仍只读取元数据。两侧选齐后按 A、B 顺序鉴权读取两份版本复用快照，音乐基因表和融合编辑器共用。任一侧加载中或需要重试时，版本元数据仍可查看。A 对应 `genes`，B 对应 `fusion.source`。版本有已保存音频时，服务端从关联生成任务构造可选的 `audio_url`，手动参数不能提供此地址。

The comparison uses the same authenticated `GET /api/generations/{id}/audio` as **Music preview**. It loads each available clip once for the pair and switches one player between local blob URLs. Replacing or clearing the pair aborts pending reads and releases the URLs. Playback creates no job, version, credit hold or charge. / 对比和「音乐试听」使用同一鉴权音频接口。选齐后为各有音频的版本读取一次音频，以同一播放器切换本地 Blob 地址。替换或清除选择会取消未完成的读取并释放地址。回放不建任务或版本，不预扣或结算积分。

#### S15 offline regression / S15 离线回归

From the repository root, run the synthetic tests serially. They cover selection in either order, replacement, self-comparison rejection, parent labels, missing and ordered fields, playback switching, replay, cancellation and clearing. / 在仓库根目录串行执行合成回归，覆盖先选任一侧、替换、拒绝自比、父节点标签、缺项和乐器顺序、切换试听、重播、取消及清除。

```sh
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 web/tests/comparison.test.mjs web/tests/versions.test.mjs web/tests/fusion.test.mjs web/tests/generations.test.mjs
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 web/tests/*.test.mjs
```

With cached Cargo dependencies and an isolated disposable PostgreSQL database, the generation integration test also checks the returned audio path, owner access and unchanged ledger after playback. / Cargo 依赖已缓存且有独立临时 PostgreSQL 库时，可额外验证音频路径、所属用户访问权限与回放前后账本不变。

```sh
QUYA_RUN_DB_TESTS=1 cargo test --offline --locked -j 1 --bin quya-server integration::generations::submit_route_recover_snapshot_settle_replay_and_listen_once -- --test-threads=1
```

<a id="s16"></a>

### S16 · Version ratings and favorites / 版本评分与收藏

1. Open **Version tree** in a saved draft. Choose a star from 1 to 5, choose another to change the score, or select **Clear rating** to return to **Unrated**. Use the heart to add or remove a favorite independently. Reopen the draft to check both values. / 打开已保存草稿的「版本树」。点第 1–5 颗星设置评分，点另一颗星改分，点「清除评分」恢复「未评分」。用爱心单独收藏或取消收藏，重新打开草稿可核对两项设置。
2. Choose **All**, **Favorites** or **Rating ≥ 4**. **Sort by** defaults to **Tree order**. **Highest rating** and **Lowest rating** rank the whole filtered list across branches. Ties use ascending version numbers. Unrated versions appear last in both directions. Return to **All** and **Tree order** to see branch lines. / 选择「全部」「已收藏」或「评分 ≥ 4」。「排序」默认为「版本树顺序」。按「评分从高到低」或「评分从低到高」对筛选结果跨分支排序，同分按版本号升序，未评分始终排在最后。选回「全部」和「版本树顺序」可恢复分支连线。
3. Select two versions for [A/B comparison](#s15). **Rating** and **Favorite** reflect saved changes on either side, even if a version leaves the filtered list. Parent labels and both selections come from the full tree. English is the default. Switching to Simplified Chinese preserves the filter, order and selection. / 选择两个版本进行 [A/B 对比](#s15)。「评分」与「收藏状态」随双方保存结果同步更新，即使某一侧退出筛选列表也仍然可见。父版本和双方选择均从完整版本树解析。默认英文，切换简体中文保留筛选、排序与选择。

#### Storage and API / 存储与接口

- The existing `0002_core.sql` column `song_versions.satisfaction` holds a nullable 1–5 integer. `0010_version_favorites.sql` provides `favorite`, initially false. No additional migration is needed. Full version responses keep the name `satisfaction`. The paginated [version tree](#s11a) returns it as `rating` alongside `favorite`. The client filters and sorts after loading all pages. / 复用已有迁移中的 `satisfaction`（1–5 整数，可为空）和 `favorite`（默认未收藏），无需新迁移。完整版本接口仍返回 `satisfaction`，[版本树](#s11a)分页接口将其命名为 `rating`，同时返回 `favorite`。客户端读完所有页后筛选和排序。
- `PUT /api/versions/{version_id}/rating` accepts only the required field `rating`. Send `{"rating":4}` to set four stars or `{"rating":null}` to clear. `PUT /api/versions/{version_id}/favorite` takes `{"favorite":true}` or `{"favorite":false}`. Each write updates only its own field and returns 204 even on retry. / 评分请求必须且只能带 `rating` 字段，传整数设置星数，传显式 `null` 清除。收藏接口只接受布尔值。两者独立写入，成功及重复写入均返回 204。
- Both routes require authentication. Invalid bodies return 400, missing authentication returns 401, and missing or inaccessible versions return 404. Neither operation edits lyrics, increments the draft revision, starts jobs or charges credits. If the first read fails, choose **Reload versions**. A failed refresh keeps the last confirmed list for that song and account, including ratings and favorites. Retry a failed write or reload the tree successfully to clear its error. / 两个接口均需鉴权。无效请求体返回 400，未登录返回 401，版本不存在或无权访问均返回 404。评分与收藏不修改歌词或草稿修订号，不创建任务或扣积分。首次读取失败可点击「重新加载版本」。刷新失败时保留当前账号、当前歌曲上次确认的完整列表及评分和收藏。写入失败可重试，成功重载版本树也会清除过期的写入错误。

#### S16 offline regression / S16 离线回归

From the repository root, use synthetic data to check setting, changing and clearing scores, favorite toggles, request failures, paging, filters, ordering and bilingual A/B metadata. / 在仓库根目录串行运行合成数据回归，验证设分、改分、清除、收藏切换、请求失败、分页、筛选、排序与双语对比信息。

```sh
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 web/tests/versions.test.mjs web/tests/comparison.test.mjs
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 web/tests/*.test.mjs
```

With cached Rust dependencies, check the OpenAPI contract. Run the second command only with a disposable PostgreSQL database to check validation, account isolation and independent writes. / 本地 Rust 依赖齐备后可检查 OpenAPI 契约。第二条命令仅在独立临时 PostgreSQL 库中执行，用于检查参数校验、账号隔离和两项独立写入。

```sh
cargo test --offline --locked -j 1 --bin quya-server integration::catalog::openapi_declares_catalog_security_and_payloads -- --test-threads=1
QUYA_RUN_DB_TESTS=1 cargo test --offline --locked -j 1 --bin quya-server integration::catalog::catalog_create_read_list_validate_and_isolate_users -- --test-threads=1
```

<a id="s17"></a>

### S17 · A/B blind listening / A/B 盲听选优

1. In [A/B comparison](#s15), select two versions with saved audio. **Blind listening** becomes available when both clips have loaded. Use **Reload audio** for a failed download or **Retry** for a failed snapshot. / 在 [A/B 对比](#s15)中选择两个已保存试听音频的版本。两段音频加载成功即可进入「盲听选优」。音频下载失败可「重新加载音频」，快照读取失败可「重试」。
2. Each entry randomly assigns the previews to **Clip 1** and **Clip 2**. The modal hides the draft and the tree, including version labels, scores, favorites, source details and musical genes. **I prefer this one** unlocks once both clips have started playing in either order. A blocked play request does not count. If decoding fails, **Reload audio** retries just that clip and keeps the same order. / 每次进入时随机分配「片段 1」和「片段 2」。弹窗遮住草稿和版本树，隐藏版本标识、评分、收藏、来源与音乐基因。可按任意顺序试听，两段都实际开始播放后才能点「更喜欢这个」。被浏览器拦截的播放请求不计入试听。解码失败时可「重新加载音频」，只重试该片段，保持本轮顺序。
3. Choosing a clip reveals both mappings and marks **Your pick**. A reveal records one [blind result](#s18) and leaves stars and favorites unchanged. **Add to favorites** and **Give 5 stars** use the existing [S16 endpoints](#s16) for the winner only. Already saved actions are disabled. Failed writes can be retried. / 选中片段后揭晓双方对应的 A/B 身份和版本号，并标注「你的选择」。揭晓记录一场[盲听战绩](#s18)，不会更改评分或收藏。可使用「收藏」和「给 5 星」，只对胜者调用已有的 [S16 接口](#s16)。已收藏或已评五星的操作会禁用，写入失败可重试。
4. Choose **Exit blind listening** or press **Esc** at any time to stop playback and restore the same pair, filter and sort order. If you exit while saving, the tree and A/B table update when the server confirms the change. Switching songs or accounts ends the round and cancels pending requests for the previous tree. / 随时点击「退出盲听」或按 **Esc** 停止播放，恢复原有的 A/B 选择、筛选和排序。保存中退出，版本树和对比表会在服务端确认后同步更新。切歌或切换账号会结束本轮，并取消原版本树中尚未完成的请求。

The mapping lives in the dialog for one round. A background refresh keeps it stable as long as both versions remain available. The two modes share the same authenticated audio blobs and use one comparison player at a time. Listening creates no jobs or charges. English is the default. / 随机顺序仅在本轮弹窗中有效。只要两个版本仍在，后台刷新就会保留本轮顺序。两种模式共用鉴权读取的音频，同一时间只使用一个对比播放器。试听不创建任务或扣积分。默认英文，可切换简体中文。

#### S17 offline regression / S17 离线回归

With Web dependencies available locally, run the full suite or just the React interaction tests from the repository root. Both commands run serially. The interaction tests use an in-memory document, simulated media events and synthetic API responses. They exercise both permutations, anonymous labels, playback failures, reveal, winner-only ratings and favorites, refresh recovery, exit and account changes. / 本地已有 Web 依赖时，在仓库根目录串行运行全套测试或单独运行 React 交互测试。交互测试使用内存 DOM、模拟媒体事件和合成接口响应，覆盖两种排列、匿名标签、播放失败、揭晓、仅为胜者评分和收藏、刷新恢复、退出和切换账号。

```sh
npm --prefix web test
node --test --test-concurrency=1 --test-isolation=none web/tests/ui/*.test.mjs
```

For a browser check, use two synthetic previews. Confirm the backdrop hides the draft, keyboard focus stays inside the dialog, the two clips never overlap, and exiting stops playback. Verify the revealed winner against the original A/B table in both languages. / 浏览器验收时使用两段合成试听，检查背景遮住草稿、键盘焦点留在弹窗内、切换片段不叠播、退出时停止播放。在两种语言下核对揭晓的胜者与原 A/B 表格。

<a id="s18"></a>

### S18 · Blind listening results / 盲听战绩记录

1. Play both previews in [blind listening](#s17). **I prefer this one** reveals the pair and saves the winning version, losing version and time to your account once. Exiting or pressing **Esc** before choosing saves nothing. Each new round gets a fresh ID, even for the same pair. [Ratings and favorites](#s16) require their own buttons. / 在[盲听选优](#s17)中试听两个片段，点击「更喜欢这个」揭晓双方，保存本账号的胜负版本和时间。未选就退出或按 **Esc** 不记录。同一轮只记一次，再次进入即使比较同一对版本也算新一轮。[评分和收藏](#s16)仍需单独点击。
2. Check **Blind wins / rounds** in the tree and A/B comparison. A first win shows **1 / 1** and a first loss **0 / 1**. Unplayed versions show **0 / 0**. Filters preserve the full counts. If the save fails, **Retry saving result** reuses the round ID in the dialog or in the tree after exit. / 查看版本树和 A/B 对比中的「盲听胜场 / 总场次」。首胜显示 **1 / 1**，首负 **0 / 1**，未参赛 **0 / 0**。筛选不改变累计次数。保存失败可在弹窗内或退出后在版本树中点击「重试保存战绩」，沿用原轮次 ID。
3. **Recent blind results** shows the newest 20 rounds across songs, with the song title, winner, loser and local time. **Clear my blind results** → **Delete all my results** permanently removes every round in this account, including older entries. Cancel to keep them. Versions, stars, hearts and other accounts are unaffected. English is the default. / 「最近盲听战绩」跨歌曲按时间倒序展示最近 20 场，列出歌名、胜负版本与本地时间。「清空我的盲听战绩」→「确认清空全部战绩」永久清空当前账号所有战绩，包括列表之外的旧记录。点击「取消」可保留。版本、评分、收藏和其他账号不受影响。默认英文，可切换简体中文。

#### Storage and authenticated API / 存储与鉴权接口

- Apply [0011_blind_results.sql](../server/migrations/0011_blind_results.sql) with the existing SQLx migrations. The session supplies the owner and PostgreSQL supplies the timestamp. Composite foreign keys keep both versions in the owner's song. / 随现有 SQLx 迁移应用此脚本。账号来自会话，时间由数据库生成，复合外键保证两个版本属于该账号的同一首歌。
- `PUT /api/blind-results/{round_id}` takes only `winner_id` and `loser_id` as UUIDs for two different saved previews. The first outcome for this account and round wins. Repeating it returns 200 with both versions’ current `version_id`, `blind_wins` and `blind_total`. Invalid input returns 400. Unavailable pairs and mismatched replays return 404. / 每轮用一个 UUID，仅提交胜负双方已保存试听的版本 UUID。每账号每轮首次结果生效，同结果重试返回 200 和双方当前统计。参数无效返回 400，版本不可用、跨账号、跨歌曲或同轮改选返回 404。
- `GET /api/songs/{song_id}/version-tree` includes the same counts across all rounds. `GET /api/blind-results` returns the latest 20 by `played_at` and round ID, descending. `DELETE /api/blind-results` clears the signed-in account’s full history and returns 204, including when already empty. / 版本树返回全量累计战绩。最近列表按时间与轮次 ID 降序取 20 条。清空只作用于登录账号的全部战绩，空列表重复清空也返回 204。

The browser uses `crypto.randomUUID()` when available and otherwise builds a UUID v4 with `crypto.getRandomValues()`. A save needs exactly one valid score for each side, in either order. An empty or invalid response leaves confirmed scores intact and offers a retry. A failed clear shows its own error and keeps the pending round. Only a successful clear resets the counts and discards that retry. / 浏览器优先使用 `crypto.randomUUID()`，缺少时通过 `crypto.getRandomValues()` 生成 UUID v4。保存响应必须恰好包含胜负双方各一条有效统计，顺序不限。响应为空或无效时保留已确认的战绩并提示重试。清空失败会单独报错，保留原轮重试入口，清空成功后才归零并移除该入口。

#### S18 offline regression / S18 离线回归

With local dependencies, run each command separately from the project root. The React tests use synthetic accounts, media and API responses to exercise double clicks, lost replies, early exit, reloads, isolation and clearing. The last command requires a disposable PostgreSQL test database. / 本地已有依赖时，在项目根目录逐条串行执行。React 回归使用合成账号、媒体和接口响应，覆盖连点、响应丢失、未选退出、刷新、隔离和清空。最后一条仅在隔离的临时 PostgreSQL 测试库中执行。

```sh
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 web/tests/versions.test.mjs web/tests/ui/versions.test.mjs
cargo test --offline --locked -j 1 --bin quya-server integration::catalog::openapi_declares_catalog_security_and_payloads -- --test-threads=1
QUYA_RUN_DB_TESTS=1 cargo test --offline --locked -j 1 --bin quya-server integration::catalog::blind_results_are_idempotent_and_private -- --test-threads=1
```

<a id="s19"></a>

### S19 · Blind win rate and recommended winner / 盲听胜率排序与推荐胜者

1. **Tree order** remains the default. In **Version tree**, choose **Sort by** → **Blind win rate**. The tree uses your [S18](#s18) totals for each version across all rounds. It shows a percentage for played versions and sorts by the unrounded ratio `blind_wins / blind_total`, highest first. Even **0 / 3** ranks ahead of **0 / 0**. / 「版本树顺序」仍是默认选项。打开「版本树」，选择「排序」→「盲听胜率」。使用本账号每个版本的 [S18](#s18) 全量累计战绩计算胜率。参赛版本显示百分比，排序按未舍入的胜场数除以总场次从高到低排列。即使是 **0 / 3** 也排在未参赛的 **0 / 0** 之前。
2. **Recommended winner** marks one version in any sort order. Only versions with at least 3 rounds in this song qualify. The highest qualifying win rate wins. Both ranking and recommendation break ties by ascending version number. If no version qualifies, no badge appears. / 在所有排序方式下，「推荐胜者」只标记一个版本。先从同曲中选出至少参赛 3 场的版本，再取其中胜率最高者。排序和推荐遇到相同胜率时均优先选择较小的版本号。没有达标版本时不显示标记。
3. Filters can hide the winner without promoting a replacement. Sorting preserves the A/B pair, ratings and favorites. Confirmed saves update the ranking immediately. Clearing results removes percentages and the recommendation. / 筛选可隐藏胜者，不会把推荐转给其他版本。排序保留 A/B 选择、评分与收藏。保存战绩成功后立即更新排名。清空成功后移除百分比与推荐标记。

#### S19 offline regression / S19 离线回归

Run the synthetic version tests from the project root with local Web dependencies. For example, **1 / 1** sorts ahead of **2 / 3**, but only **2 / 3** qualifies for the badge. The suite also covers ties, missing counts, filters, language switching and clearing. / 使用本地 Web 依赖，在项目根目录运行合成版本测试。例如 **1 / 1** 排在 **2 / 3** 之前，其中只有 **2 / 3** 达到推荐门槛。用例还覆盖同率、缺失统计、筛选、语言切换和清空。

```sh
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 web/tests/versions.test.mjs web/tests/ui/versions.test.mjs
```

<a id="s20"></a>

### S20 · Choose a song’s release / 选择歌曲正式版

1. In **Version tree**, click **Set as release** beside the [S19](#s19) **Recommended winner**. Every other version has the same action, even without a preview or blind results. The **Release** badge marks your private choice. It does not publish audio. / 在「版本树」中，点击 [S19](#s19)「推荐胜者」旁的「设为正式版」。其他版本也有相同操作，无需试听音频或盲听战绩。「正式版」徽标表示本账号的选择，不会公开音频。
2. Selecting another version moves the badge, even if a filter hides the old choice. **Clear release** removes it. The tree shows only confirmed changes. If a reply is lost, repeat the action or use **Reload versions**. / 改选其他版本会移走旧徽标，即使旧版本被筛选隐藏也一样。点击「取消正式版」即可移除徽标。版本树只显示已确认的更改。若响应丢失，可重复操作或点击「重新加载版本」。
3. A change in recommendation or clearing blind history leaves the release intact. Selecting a release keeps the A/B pair, favorites, ratings and draft unchanged. / 推荐胜者变化或清空盲听战绩不会改变正式版。选择正式版会保留 A/B 对比、收藏、评分和草稿。
4. If a switch between page requests produces two release badges, the tree rejects the conflicting data. Use **Reload versions** to fetch a fresh list. / 如果分页读取期间切换正式版导致两页各有一个正式版，版本树会拒绝这批冲突数据。点击「重新加载版本」可重新获取列表。

#### API and storage / 接口与存储

- Send an authenticated `PUT /api/versions/{version_id}/release` with exactly `{"release":true}` to select or `{"release":false}` to clear that version. Both return `204`, including retries. Clearing an older version keeps the newer choice. / 登录后调用 `PUT /api/versions/{version_id}/release`，请求体只传 `{"release":true}` 设定，或 `{"release":false}` 取消指定版本。成功及重复请求均返回 `204`。取消旧版本不会清除新选择。
- Invalid IDs or bodies return `400`, missing authentication returns `401`, and missing or inaccessible versions return `404`. The version tree, list and detail include the boolean `is_release`. / ID 或请求体无效返回 `400`，未认证返回 `401`，版本不存在或属于其他账号均返回 `404`。版本树、版本列表和详情均含布尔字段 `is_release`。
- Migration `0012_version_release.sql` defaults all versions to false. A partial unique index allows at most one release per song. The server locks the owned song and switches versions in one transaction. / 迁移 `0012_version_release.sql` 将所有版本默认为非正式版。部分唯一索引保证每首歌至多一个正式版。服务端锁定本账号的歌曲，在同一事务中完成切换。

#### S20 offline regression / S20 离线回归

With dependencies cached, run from the project root. Before the last command, point `QUYA_TEST_DATABASE_URL` at a disposable, isolated PostgreSQL 14 database. `QUYA_RUN_DB_TESTS=1` makes a connection failure fail the test. / 依赖已缓存时，在项目根目录运行下列命令。执行最后一条前，需将 `QUYA_TEST_DATABASE_URL` 指向隔离、可丢弃的 PostgreSQL 14 测试库。`QUYA_RUN_DB_TESTS=1` 确保连接失败时测试报错。

```sh
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 web/tests/*.test.mjs web/tests/ui/*.test.mjs
cargo test --offline --locked -j 1 --bin quya-server integration::catalog::openapi_declares_catalog_security_and_payloads -- --test-threads=1
QUYA_RUN_DB_TESTS=1 cargo test --offline --locked -j 1 --bin quya-server integration::catalog::release_is_unique_per_song_idempotent_and_private -- --test-threads=1
```

Use synthetic versions to verify promotion, manual switching, repeated writes, stale clears, account and song isolation, and retention of the last confirmed choice on failure. / 使用合成版本验证推荐胜者设定、手动切换、重复写入、取消旧选择、账号及歌曲隔离，并确认保存失败时仍显示原选择。

<a id="s21"></a>

### S21 · Export a release sheet / 导出正式版发布单

1. In **Version tree**, use [Set as release](#s20). Check the version next to **Release sheet**, then choose **Download Markdown** for `quya-release-vN.md` or **Copy Markdown** for the same text. If the browser blocks copying, use the download. Clearing the release disables both actions. / 在「版本树」中点击[设为正式版](#s20)。核对「发布单」旁的版本号，点击「下载 Markdown」保存为 `quya-release-vN.md`，或点击「复制 Markdown」复制相同内容。浏览器禁止复制时可改用下载。取消正式版后两项操作均禁用。
2. The sheet uses the saved lyrics of the selected release, including a generated preview’s own snapshot. Filters, recommendations and unsaved draft edits do not change it. If the selection has changed elsewhere, choose **Reload versions** and retry. / 发布单使用正式版已保存的歌词。若正式版是生成的试听版本，则使用生成时的歌词快照。筛选、推荐和未保存的草稿编辑均不改变发布单。若在别处切换了正式版，请点击「重新加载版本」再试。
3. Labels follow the interface language, English by default. The song title, **Release** marker and version number identify the sheet. Available musical fields appear in a list. Missing lyrics, ratings and results have separate messages. A version with zero wins in three rounds shows `0% (0 / 3)`. / 标签跟随界面语言，默认英文。发布单以歌名、「正式版」标记和版本号标明来源，列出已有的音乐字段。缺少歌词、评分或战绩时分别提示。三场零胜显示为 `0% (0 / 3)`。

#### S21 data and formatting / S21 数据与格式

- Authenticated `GET /api/songs/{song_id}/release-sheet` returns JSON for the signed-in owner’s current release. Invalid IDs return `400`, missing authentication returns `401`, and an inaccessible song, missing song or absent release returns `404`. There is no new migration. / 鉴权接口 `GET /api/songs/{song_id}/release-sheet` 以 JSON 返回当前账号该曲正式版数据。ID 无效返回 `400`，未认证返回 `401`，歌曲无权访问、歌曲不存在或未设正式版均返回 `404`。无需新增迁移。
- Version detail lacks full lyrics and reuse exposes only choruses. One query reads `song_title`, `version_id`, `version_number`, `is_release`, ordered `sections`, musical `genes` with direction fallback, `rating`, `blind_wins` and `blind_total`. Raw parameters, audio links and account data stay out of the response. / 版本详情没有完整歌词，复用接口只提供副歌。一次查询读取歌名、版本 ID 与编号、正式版标记、原序歌词段落、音乐基因（可从方向补全）、评分及盲听胜场与总场次。响应不含原始参数、音频链接或账号信息。
- The client checks the release ID and number against the full tree before formatting UTF-8 Markdown. It escapes the title and musical fields and uses code fences longer than any run of backticks in each lyric section to preserve line breaks and literal text. / 前端根据完整版本树核对正式版 ID 和编号，再生成 UTF-8 Markdown。歌名及音乐字段会转义。歌词分段使用比段内最长连续反引号更长的代码围栏，保留原文与换行。

#### S21 offline regression / S21 离线回归

Run serially from the project root with cached dependencies. The last command requires `QUYA_TEST_DATABASE_URL` pointing to a disposable, isolated PostgreSQL 14 database. / 依赖已缓存时，在项目根目录依次运行。最后一条要求 `QUYA_TEST_DATABASE_URL` 指向隔离、可丢弃的 PostgreSQL 14 测试库。

```sh
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 --test-name-pattern=S21 web/tests/ui/versions.test.mjs
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 web/tests/*.test.mjs web/tests/ui/*.test.mjs
cargo test --offline --locked -j 1 --bin quya-server integration::catalog::openapi_declares_catalog_security_and_payloads -- --test-threads=1
QUYA_RUN_DB_TESTS=1 cargo test --offline --locked -j 1 --bin quya-server integration::catalog::release_sheet_uses_only_the_owned_release_snapshot -- --test-threads=1
```

Synthetic tests cover missing fields, escaping, clipboard and download parity, stale reads, account boundaries and release changes. / 合成回归覆盖字段缺失、转义、复制与下载一致性、过期响应、账号隔离及正式版切换。

<a id="s22"></a>

### S22 · Lyric diff / 两版歌词对比

1. In **Version tree**, set any two versions of one song as **A** and **B**. The comparison reads their saved lyrics, including a generated preview’s own snapshot. Neither audio nor a release is required. / 在「版本树」中，任选同曲两个版本设为 A、B。对比读取各版本已保存的歌词，生成的试听版本使用自己的快照。无需音频或正式版。
2. Read from A to B. The first two columns show original line numbers. Each row is added (`+`), removed (`−`) or unchanged (`=`). An edit appears as a deletion followed by an addition. **No differences** also appears when both versions are empty. If only one is empty, the other’s lines are all additions or deletions. / 从 A 对比到 B。前两列是各自的原行号，逐行标为新增（`+`）、删除（`−`）或未变（`=`）。改写先显示删除行，再显示新增行。两边都为空时也提示「无差异」。只有一边为空时，另一边全部显示为新增或删除。
3. The panel follows the site language by default (English on first use). Choose **English**, **简体中文** or **繁體中文** inside the panel to change its labels. The lyric text stays intact. Saving a selected draft refreshes the comparison. Use **Reload versions** for changes made elsewhere. / 面板默认跟随站点语言，首次使用为英文。可在面板中切换英文、简体中文或繁体中文，歌词原文保持不变。保存正在对比的草稿会刷新歌词，其他地方的修改可通过「重新加载版本」读取。

#### S22 data and access / S22 数据与权限

- Authenticated `GET /api/versions/{version_id}/lyrics-diff/{other_id}` reads both versions of one owned song in a single query. Invalid UUIDs return `400`, missing authentication returns `401`, and missing, inaccessible or cross-song pairs return `404`. / 接口沿用登录鉴权，一次只读查询校验两版属于本账号同一首歌。UUID 无效返回 `400`，未登录返回 `401`，任一版本不存在、无权访问或跨歌曲均返回 `404`。
- The response contains `a` and `b`, each an ordered array of section texts, or `[]` for missing lyrics. Annotations, forbidden words and generation parameters stay on the server. / 响应中的 `a`、`b` 分别是按原顺序排列的段落正文数组，无歌词时为 `[]`。批注、禁用词和生成参数留在服务端。
- Before rendering, the panel checks that both fields are arrays of strings. Even with HTTP `200`, a missing field, `null` or a non-string entry triggers the localized error and **Retry lyric diff**. Double-clicking retry sends one request. A valid response restores the comparison for the selected pair. / 渲染前，面板校验两个字段均为字符串数组。即使 HTTP 状态为 `200`，字段缺失、值为 `null` 或数组含非字符串元素时，面板也会按当前语言提示失败并提供「重试歌词对比」。双击重试只发一次请求，收到有效响应后恢复所选两版的对比。
- Each section starts on a new line. CRLF, CR and LF are equivalent. Blank lines and spaces count. The browser aligns exact matches and renders text with wrapping. Unsaved edits and section labels are excluded. / 每段从新行开始，CRLF、CR 和 LF 等价。空行与空格参与对比。浏览器逐行精确匹配，以可折行的纯文本展示。未保存修改和段落标签不参与对比。

#### S22 offline regression / S22 离线回归

Run serially with cached dependencies. The last command requires an isolated, disposable PostgreSQL test database. / 在已缓存依赖的环境中串行运行，最后一条仅适用于隔离的临时 PostgreSQL 测试库。

```sh
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 --test-name-pattern=S22 web/tests/lyricDiff.test.mjs web/tests/ui/versions.test.mjs
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 web/tests/*.test.mjs web/tests/ui/*.test.mjs
cargo test --offline --locked -j 1 --bin quya-server integration::catalog::openapi_declares_catalog_security_and_payloads -- --test-threads=1
QUYA_RUN_DB_TESTS=1 cargo test --offline --locked -j 1 --bin quya-server integration::catalog::lyric_pair_is_read_only_and_scoped_to_one_owned_song -- --test-threads=1
```

<a id="s23"></a>

### S23 · Version search and tags / 版本搜索与标签

1. Open a saved draft. In **Version tree**, type a label in **New tag**, then press Enter or **Add tag**. Click × to remove a tag. Reopen the draft or choose **Reload versions** to check the saved changes. / 打开已保存的草稿，在「版本树」每个版本的「新标签」中输入自定义文字，按回车或点击「添加标签」。点标签上的 × 可删除，重新打开草稿或「重新加载版本」即可核对保存结果。
2. **Search versions** matches a literal substring of the version name (`change_summary`, the direction title for drafts), its label such as `V12`, or any saved lyric section. Matching ignores case. A preview uses its own snapshot. Editor changes become searchable after saving. / 「搜索版本」按字面子串匹配版本名（`change_summary`，草稿取创作方向标题）、版本号（如 `V12`）或任一已保存歌词段落，不区分大小写。试听版使用自己的快照，编辑中的歌词保存后参与搜索。
3. Select `demo` and `night`, enter `moon`, then choose **Favorites**. Only favorites with both tags and a matching keyword appear. **Clear filters** restores all versions in the current sort order and keeps the A/B pair and release. / 多个标签取交集。例如选中 `demo` 和 `night`，输入 `moon`，再点「已收藏」，列表只显示同时含这两个标签且命中关键词的收藏版本。「清除筛选」按当前排序恢复全部版本，保留 A/B 选择和正式版。
4. Search and tag controls initially follow the site language (English by default). Choose **English**, **简体中文** or **繁體中文** in **Search and tag language** to switch labels, empty states and errors without repeating the search. / 搜索与标签区域初始跟随站点语言，首次使用为英文。可在「搜索与标签语言」中切换英文、简体中文或繁体中文，控件、空态和错误提示随之更新，无需重新查询。

#### S23 catalog API / S23 目录接口

- SQLx migration `0013_version_tags.sql` adds `song_versions.tags TEXT[]`, initially empty for existing and new versions. Version detail, list and tree return `tags`. The tree also returns `change_summary` and keeps lyrics out of its pages. / 迁移为新旧版本添加默认空的标签数组。版本详情、列表和树均返回 `tags`，版本树还返回 `change_summary`，分页响应不含歌词正文。
- `PUT /api/versions/{version_id}/tags` with `{"tags":["demo","夜"]}` replaces the full list and returns `204`. Send `{"tags":[]}` to clear it. Retries are idempotent and the last successful replacement wins. The inspiration inbox rules apply. Send up to 12 entries of 1–32 characters each. Values are trimmed and deduplicated in first-seen order, case-sensitive. Commas (`,` or `，`) and control characters are invalid. / 接口幂等替换整组标签，成功返回 `204`。传空数组可清空，并发修改以最后成功写入的整组为准。沿用灵感库规则，每次最多 12 项，每项去除首尾空白后为 1–32 个字符，区分大小写，按首次出现顺序去重，不能含中英文逗号或控制字符。
- Tag edges follow JavaScript `trim()`. This removes U+FEFF at either end. U+0085 remains an invalid control character. When loading older trees, the browser strips edge U+FEFF, skips labels that become empty and keeps the first of any resulting duplicates. Interior U+FEFF is preserved. Reading leaves stored data unchanged. / 标签按 JavaScript `trim()` 规则去除首尾空白，包括 U+FEFF。U+0085 属于无效控制字符。浏览器读取旧版本树时去除首尾 U+FEFF，跳过变空的标签，合并后重复的标签保留首次出现的项。内部 U+FEFF 保留，读取不改写数据库。
- Read-only `POST /api/songs/{song_id}/version-search` takes `{"query":"moon"}` in the body to keep lyric fragments out of URLs. A trimmed query must contain 1–200 characters and no NUL. The response is a JSON array of matching version IDs in version order, or `[]`. Lyric matching uses only string values of `lyrics.sections[].text`. Annotations, parameters and forbidden words are excluded. / 只读搜索将关键词放在请求体中，避免歌词片段进入网址。去除首尾空白后须有 1–200 个字符且不含空字符。按版本号升序返回命中 ID 数组，无结果返回 `[]`。歌词只匹配段落中的字符串正文，不查批注、参数和禁用词。
- Both routes require authentication. Invalid requests return `400`, missing authentication returns `401`, and missing or inaccessible resources return `404`. The browser waits 200 ms after typing, discards stale results and intersects matching IDs with the full tree and local filters. **Retry search** retries a failed read. If the tag response is lost, the tree keeps the last confirmed labels visible and pauses tag edits. **Retry tag change** resends the same version ID and list even if filters hide that row. **Reload versions** reads the saved state. A failed reload keeps edits paused until a read or retry succeeds. / 两个接口均需鉴权。请求无效返回 `400`，未登录返回 `401`，资源不存在或无权访问返回 `404`。输入停顿 200 毫秒后发起查询，浏览器丢弃过期结果，再用命中 ID 与完整版本树及本地筛选条件取交集。读取失败可「重试搜索」，若标签写入响应丢失，界面仍显示上次确认的标签，暂停标签编辑。即使筛选隐藏了该版本，「重试标签修改」也只会重发原版本的原列表。「重新加载版本」读取已保存状态。读取失败仍保持暂停，直至重试或读取成功。

#### S23 offline regression / S23 离线回归

Run serially with cached dependencies. Only run the final command against an isolated disposable PostgreSQL test database. / 使用已缓存的依赖串行执行，最后一条仅适用于隔离的临时 PostgreSQL 测试库。

```sh
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 --test-name-pattern=S23 web/tests/versions.test.mjs web/tests/ui/versions.test.mjs
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 web/tests/*.test.mjs web/tests/ui/*.test.mjs
cargo test --offline --locked -j 1 --bin quya-server integration::catalog::openapi_declares_catalog_security_and_payloads -- --test-threads=1
QUYA_RUN_DB_TESTS=1 cargo test --offline --locked -j 1 --bin quya-server integration::catalog::version_search_and_tags_are_private_and_use_saved_text -- --test-threads=1
```

<a id="s24"></a>

### S24 · Generation history and parameter replay / 生成历史与参数复刻

The existing S10a/S10b path already runs the built-in mock provider, queues saved lyric revisions, streams queued and running progress, retries failed attempts and adds a child version after success. S24 adds a usable history around that loop. Open a saved draft and scroll to **Generation history**. Each item shows its revision, terminal or active status, simulation marker, creation time and a JSON view of the captured musical parameters. / 现有 S10a/S10b 链路已经使用内置模拟供应商，为已保存歌词修订排队，推送排队与生成中进度，重试失败尝试，并在成功后加入子版本。S24 在此闭环外增加可用的历史入口。打开已保存草稿并查看「生成历史」，每项显示修订号、当前或终态、模拟来源、创建时间和已捕获音乐参数的 JSON 视图。

#### S24 API and replay rules / S24 接口与复刻规则

- `GET /api/songs/{song_id}/generations` returns the signed-in owner’s generation history in newest-first order. The response includes status, revision, attempts, cost, source marker, linked version and a parameter snapshot. Lyric sections stay out of the browser history response. / `GET /api/songs/{song_id}/generations` 按时间倒序返回当前账号该歌曲的生成历史，包含状态、修订号、尝试次数、费用、来源标记、关联版本和参数快照。歌词段落保留在服务端，不进入浏览器历史响应。
- `POST /api/generations/{id}/replay` reads the owned job’s server-side snapshot and returns `202` with a new queued task. The original task remains unchanged. The active-task index keeps one queued or running task per draft revision, so repeated clicks reuse the active task while a completed task can be replayed after it leaves the queue. / `POST /api/generations/{id}/replay` 读取当前账号任务的服务端快照，以 `202` 返回新的排队任务，原任务保持不变。活跃任务索引保证每个草稿修订同时只有一个排队或生成中任务，重复点击会复用活跃任务，已完成任务离开队列后可以再次复刻。
- Replay retains the captured direction and lyric snapshot. The server re-evaluates the local route, keeps provider traffic offline, reserves 5 credits and applies the existing settlement or refund behavior. A missing or inaccessible job returns `404`, insufficient credits returns `402`, and the history route never crosses account ownership. / 复刻保留历史方向和歌词快照。服务端重新计算本地路由，继续保持离线供应商行为，预扣 5 积分并沿用现有结算或退回规则。任务不存在或无权访问返回 `404`，积分不足返回 `402`，历史接口始终按账号隔离。
- Migration `0014_generation_replays.sql` changes the partial uniqueness rule from all non-failed tasks to queued and running tasks. Completed and failed rows remain available for history and replay. / 迁移 `0014_generation_replays.sql` 将部分唯一约束从全部非失败任务调整为仅排队中和生成中的任务。已完成和失败记录会保留，用于历史查看和参数复刻。

#### S24 offline regression / S24 离线回归

Run the focused and full Web suites serially. The Rust OpenAPI and integration checks require cached locked dependencies and a disposable PostgreSQL database. If the offline Cargo dependency cache is incomplete, record its first raw error and stop the Cargo attempt. / 聚焦与全量 Web 测试均按串行运行。Rust OpenAPI 和集成检查需要已缓存的锁定依赖及可丢弃的 PostgreSQL 测试库。离线 Cargo 缓存不完整时记录首次原始错误并停止 Cargo 尝试。

```sh
NODE_PATH="$PWD/target/s16/node_modules" node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 --test-reporter=spec web/tests/generations.test.mjs
NODE_PATH="$PWD/target/s16/node_modules" node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 --test-reporter=spec web/tests/*.test.mjs web/tests/ui/*.test.mjs
rustfmt --edition 2024 --config skip_children=true --check server/src/catalog.rs server/src/catalog/generations.rs server/src/generations.rs server/src/integration/generations.rs
```

<a id="s25"></a>

### S25 · Generation queue / 生成队列管理

Open a saved draft. **Music preview** tracks the selected job. **Generation history** lists this song’s jobs across drafts and revisions. The language selector switches queue controls between English (default), Simplified Chinese and Traditional Chinese. Both areas show the position and estimated wait while a job is queued. A job waiting for an automatic retry can also be cancelled. A running job can be cancelled from its history row while the provider call is in progress.

打开已保存的草稿。「音乐试听」跟踪当前任务，「生成历史」列出本歌曲各草稿和修订的任务。语言选择器可切换英文（默认）、简体中文和繁体中文。两处都会显示排队位置和预计等待时间，等待自动重试的任务也可取消。

| Action / 操作 | Result / 结果 |
| --- | --- |
| **Cancel queued or running job** / **取消排队或生成中任务** / **取消排隊或生成中的任務** | Returns the 5 held credits, preserves the cancelled row and creates no version. A running provider call is discarded if its result arrives after cancellation. / 退回冻结的 5 积分，历史保留「已取消」，不创建版本。生成中的供应商结果若在取消后返回也会丢弃。 |
| **Retry generation** / **重试生成** | On a failed row, retry its saved parameters and lyrics even if the draft has changed. Unsubmitted edits are excluded. The original failure stays visible. / 对失败记录使用原任务的参数和歌词重试，不带入草稿后续改动，保留原失败记录。 |
| **Generate again** / **重新生成** | Explicitly resubmit a cancelled preview. **Replay parameters** also remains available on completed and cancelled rows. Each new job reserves 5 credits and adds its own child version only on success. / 显式重新提交已取消的试听。已完成和已取消的记录仍可「按参数复刻」。新任务各预扣 5 积分，仅在成功时添加独立子版本。 |

在「生成歷史」查看排隊位置和預計等待時間。點選「取消排隊或生成中的任務」可退回 5 積分並保留已取消的紀錄，生成中的供應商結果若在取消後返回也會丟棄。點選失敗紀錄的「重試生成」可使用當時的參數和歌詞。已取消的試聽可點選「重新生成」。新任務預扣 5 積分，成功才會新增子版本。

#### API and ordering / 接口与排队规则

- Apply `0015_generation_queue.sql` before [S26](#s26). It adds the terminal state `cancelled` and the `generation_queue_positions` view. The existing progress trigger records cancellation for `GET /api/jobs/{id}/events`. / 先应用 0015，再应用 [S26](#s26) 迁移。0015 新增终态 `cancelled` 和排位视图，沿用原进度触发器向事件流写入取消事件。
- Generation detail, song history and submission responses include `queue_position` and `estimated_wait_seconds`. Both are null outside `queued`. Before 0016, positions start at 1 in `(available_at, created_at, id)` order. [S26](#s26) preserves that initial order and adds priority. Only the owner’s rows are returned. / 详情、歌曲历史和提交响应均带排位和预计等待秒数，非排队状态下两者均为空。0016 之前按可用时间、创建时间和 ID 从 1 编号。[S26](#s26) 保留初始顺序并引入优先级。接口只返回本人任务。
- Under [S29](#s29), paused jobs keep their rank with no estimate. Allow one second for dispatch and one per unpaused queued job ahead or running job. If retry backoff is longer, its remaining delay rounded up to seconds wins. Actual wait times vary with worker availability. The browser refreshes the song every two seconds while work is active and listens to the selected job’s events. / [S29](#s29) 暂停任务保留排位且不估时。估算按调度起步 1 秒、每个排在前面的未暂停任务和每个运行中任务各加 1 秒计算，与向上取整的剩余重试延迟取较大值。仅作本地模拟参考。存在活跃任务时，页面每两秒刷新该歌曲的历史，同时监听当前任务事件。
- Authenticated `POST /api/generations/{id}/cancel` takes no body. The worker and cancellation lock the same row. A successful queued or running cancellation returns `200` with the job and commits the status, event and zero-cost refund together. Repeating it returns the same job without another refund. Failed or completed jobs return `409 generation_not_queued`. A missing, unowned or legacy job without a hold returns `404`. / 取消接口需登录，无请求体。与 worker 锁定同一行，排队中或生成中的状态、事件和全额退款在同一事务中提交。成功和重复取消均返回 `200`，仅退款一次。失败或已完成返回 `409`，不存在、非本人或未冻结积分的旧任务返回 `404`。
- A history retry uses `POST /api/generations/{id}/replay` with no body. The server reads its snapshot and reuses an active job for the same draft revision. The current draft can explicitly resubmit its latest failed or cancelled job with `retry_of` on `POST /api/generations`. Both paths return `202` or `402` for insufficient credits. / 历史重试复用无请求体的复刻接口，读取服务端快照，同一草稿修订有活跃任务时复用它。当前草稿可在提交时用 `retry_of` 指定最新失败或取消的任务。两种方式均返回 `202`，积分不足返回 `402`。

#### Offline checks / 离线检查

Run from the repository root with local dependencies. The Web tests use synthetic data, in-memory streams and a simulated clock. Run database assertions only against a disposable local test database. / 在仓库根目录使用本地依赖串行执行。前端使用合成数据、内存事件流和模拟时钟。数据库断言仅在本地临时测试库中运行。

```sh
NODE_PATH="$PWD/target/s16/node_modules" node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 --test-reporter=spec web/tests/generations.test.mjs web/tests/queueDispatch.test.mjs web/tests/ui/generations.test.mjs
NODE_PATH="$PWD/target/s16/node_modules" node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 --test-reporter=spec web/tests/*.test.mjs web/tests/ui/*.test.mjs
cargo test --offline --locked -j 1 --bin quya-server integration::generations::generation_endpoints_document_access_and_media -- --test-threads=1
QUYA_RUN_DB_TESTS=1 cargo test --offline --locked -j 1 --bin quya-server integration::generations::queue_order_cancel_refund_and_resubmit -- --test-threads=1
```

<a id="s26"></a>

### S26 · Generation queue priority / 生成队列优先级 / 生成佇列優先順序

In **Generation history**, only your queued previews have priority controls. English is the default. The list defaults to [newest first](#s46) and displays the shared queue position and estimated wait on each row. Moving a job keeps its credit hold, parameters and revision.

「生成历史」仅为本人排队中的试听任务显示优先级按钮，默认英文。历史默认按[最新优先](#s46)排列，每行显示共享队列中的位置和预计等待时间。移动不改变冻结积分、参数或草稿修订。

「生成歷史」僅為本人排隊中的試聽任務顯示優先順序按鈕，預設英文。歷史預設依[最新優先](#s46)排列，每列顯示共享佇列中的位置和預計等待時間。移動不會改變凍結積分、參數或草稿修訂。

| `action` | English | 简体中文 | 繁體中文 |
| --- | --- | --- | --- |
| `up` | Move up | 上移 | 上移 |
| `down` | Move down | 下移 | 下移 |
| `top` | Move to top | 置顶 | 置頂 |

#### Migration and dispatch / 迁移与调度 / 遷移與排程

S26 requires `server/migrations/0015_generation_queue.sql` then `server/migrations/0016_generation_queue_priority.sql`. Current deployments also require [S30](#s30). Migration 0016 seeds `generation_queue_state.version` at 0, assigns existing queued jobs their S25 ranks and gives other rows priority 0. New jobs and automatic retries join the tail. The view and worker order queued jobs by `(queue_priority, available_at, created_at, id)`. A move never shortens retry backoff. The worker skips jobs that are not ready, and the remaining delay sets a lower bound on the estimate.

S26 按 0015 → 0016 迁移，当前版本还需应用 [S30](#s30)。队列版本从 0 开始，已有排队任务按 S25 顺序赋值，其余记录的优先级为 0。新任务和自动重试排到队尾。排位视图和 worker 都先按持久化优先级，再按可用时间、创建时间和 ID 排序。置顶不缩短重试延迟，worker 会跳过尚未到期的任务，估时至少包含剩余延迟。

S26 依 0015 → 0016 遷移，目前版本還需套用 [S30](#s30)。佇列版本從 0 開始，既有排隊任務沿用 S25 順序，其餘紀錄的優先順序值為 0。新任務和自動重試排在隊尾。排位檢視表和 worker 依優先順序、可用時間、建立時間和 ID 排序。置頂不會縮短重試延遲，worker 會略過尚未到期的任務，估時至少包含剩餘延遲。

<a id="s26-checks"></a>

#### API conflicts and offline checks / 冲突处理与离线回归 / 衝突處理與離線回歸

Send an authenticated `POST /api/generations/{id}/priority` with the latest `queue_version` from submission, detail or song history. / 登录后使用提交响应、任务详情或歌曲历史中的最新队列版本。 / 登入後使用提交回應、任務詳情或歌曲歷史中的最新佇列版本。

```json
{"action":"up","queue_version":7}
```

- `200` returns the updated job with `queue_position`, `estimated_wait_seconds` and `queue_version`. Up and down swap adjacent positions. Top moves ahead of the first job. Enqueue, claim, cancellation, requeue, a new failed preview, a priority change or a pause state change advances the shared version. At a boundary the move does nothing and preserves the version. / 成功返回新排位、估时和队列版本。上移和下移交换相邻位置，置顶移到队首。入队、领取、取消、重新排队、新增失败试听、实际调序及切换暂停状态均递增共享版本，到达边界时保持不变。 / 成功回傳新排位、估時和佇列版本。上移和下移交換相鄰位置，置頂移到隊首。排隊、領取、取消、重新排隊、新增失敗試聽、實際調整順序及切換暫停狀態皆會增加共用版本，到達邊界時維持不變。
- `400 invalid_request` covers missing or invalid actions and versions. `401` requires sign-in. `404` covers missing jobs, another owner's jobs and legacy jobs without a credit hold. / 动作或非负整数版本缺失、无效返回 400，未登录返回 401，不存在、非本人或无冻结记录的旧任务返回 404。 / 動作或非負整數版本缺漏、無效回傳 400，未登入回傳 401，不存在、非本人或無凍結紀錄的舊任務回傳 404。
- `409 generation_not_reorderable` takes precedence for a running, succeeded, failed or cancelled job, even with an old version. Refresh and remove its controls. / 运行中、成功、失败和已取消的任务优先返回此错误，即使版本过期。刷新后隐藏调整按钮。 / 執行中、成功、失敗及已取消的任務優先回傳此錯誤，即使版本過期。重新整理後隱藏調整按鈕。
- `409 generation_queue_conflict` means a queued job's version is stale. The Web app refreshes the list and leaves the next move to the user. / 仍在排队但版本已过期时返回此错误。页面刷新列表，用户确认位置后再操作，不自动重发。 / 仍在排隊但版本已過期時回傳此錯誤。頁面重新整理列表，使用者確認位置後再操作，不會自動重送。

Run serially from the repository root with local dependencies. The strict check uses the existing S25 configuration linked to `web/src`. The final command requires a disposable local PostgreSQL test database. / 在项目根目录使用本地依赖串行运行。严格检查沿用指向 `web/src` 的 S25 配置。最后一条命令仅用于本地临时 PostgreSQL 测试库。 / 在專案根目錄使用本機相依套件依序執行。嚴格檢查沿用指向 `web/src` 的 S25 設定。最後一條指令僅用於本機臨時 PostgreSQL 測試庫。

```sh
NODE_PATH="$PWD/target/s16/node_modules" node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 --test-reporter=spec web/tests/generations.test.mjs web/tests/queueDispatch.test.mjs web/tests/ui/generations.test.mjs
NODE_PATH="$PWD/target/s16/node_modules" node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 --test-reporter=spec web/tests/*.test.mjs web/tests/ui/*.test.mjs
node target/s25-check-tCIMw8/node_modules/typescript/bin/tsc --noEmit -p target/s25-check-tCIMw8/tsconfig.json
rustfmt --edition 2024 --config skip_children=true --check server/src/catalog.rs server/src/catalog/generations.rs server/src/generations.rs server/src/jobs.rs server/src/repository.rs server/src/integration/catalog.rs server/src/integration/generations.rs
git diff --check
cargo test --offline --locked -j 1 --bin quya-server integration::generations::generation_endpoints_document_access_and_media -- --test-threads=1
QUYA_RUN_DB_TESTS=1 cargo test --offline --locked -j 1 --bin quya-server integration::generations:: -- --test-threads=1
```

<a id="s27"></a>

### S27 · Cancel all my queued jobs / 批量取消排队任务 / 批次取消排隊任務

Open a saved draft. Above **Generation history**, review the number queued across all your songs, even when this song has no history. **Cancel all my queued jobs** takes effect in one click. The result shows the number cancelled and credits actually refunded. English is the default. Use the history language selector for Simplified or Traditional Chinese. If the count is zero or unavailable, use **Refresh queue**.

打开已保存的草稿，在「生成历史」上方查看本人所有歌曲的排队总数，即使本歌曲没有历史记录也能操作。点击「取消我的全部排队任务」立即生效，结果显示取消数量与实退积分。默认英文，可在历史语言选择器切换简体或繁体。数量为零或读取失败时可点击「刷新队列」。

開啟已儲存的草稿，在「生成歷史」上方查看本人所有歌曲的排隊總數，即使本歌曲沒有歷史紀錄也能操作。點選「取消我的全部排隊任務」立即生效，結果顯示取消數量與實退積分。預設英文，可在歷史語言選單切換簡體或繁體。數量為零或讀取失敗時可點選「重新整理佇列」。

During a batch request, a failed preview keeps the **Retry generation** label. The button is disabled until the request finishes. Only an explicit retry shows **Retrying…**.

批量请求期间，失败试听保留「重试生成」按钮文字，按钮暂时禁用。请求结束后可手动重试，只有实际发起重试时才显示「正在重试…」。

批次請求期間，失敗試聽保留「重試生成」按鈕文字，按鈕暫時停用。請求結束後可手動重試，只有實際發起重試時才顯示「正在重試…」。

| Authenticated API / 登录接口 / 登入介面 | Request / 请求 / 請求 | Example response / 响应示例 / 回應範例 |
| --- | --- | --- |
| `GET /api/generations/queue` | No body / 无请求体 / 無請求本文 | `{"paused":false,"queued_count":2,"failed_count":0,"retryable_count":0,"queue_version":7}` |
| `POST /api/generations/queue/cancel-all` | `{"queue_version":7}` | `{"cancelled_count":2,"refunded_credits":10,"queue_version":8}` |

The receipt gives the total refund for the batch. Individual previews show **Cancelled** without assigning a refund amount to each job. In this example, once the receipt passes validation, the app immediately marks queued previews and history rows at the **submitted version 7** as cancelled, clears their position, wait and queue controls, and stops tracking the cancelled preview. Version 8 is the result of the cancellation. A preview at version 6 may already be running and keeps its progress stream. If the history refresh fails, use **Retry history** to check older records without repeating the cancellation.

回执只提供整批实退总额，单项试听显示「已取消」，不推算每项退款。以上例为准，回执校验通过后，页面立即将**提交版本 7** 的排队试听和历史行标为已取消，清除排队位置、预计等待时间和队列操作，并停止跟踪已取消试听的进度。版本 8 是取消后的版本。版本 6 的旧试听可能已经运行，仍保留进度连接。若历史刷新失败，点击「重试读取历史」核对较旧记录，不会重复提交取消请求。

回執只提供整批實退總額，單項試聽顯示「已取消」，不推算每項退款。以上例為準，回執驗證通過後，頁面立即將**送出時版本 7** 的排隊試聽和歷史列標為已取消，清除排隊位置、預計等待時間和佇列操作，並停止追蹤已取消試聽的進度。版本 8 是取消後的版本。版本 6 的舊試聽可能已經執行，仍保留進度連線。若歷史重新整理失敗，點選「重試讀取歷史」核對較舊紀錄，不會重複送出取消請求。

The session supplies the owner. Only a nonnegative integer version is accepted. Unknown fields, including owner or job IDs, return `400`. Under the S26 lock, the server checks the shared version before selecting the owner's queued previews with a hold, including retries in backoff. Running, succeeded, failed, already cancelled and legacy jobs without holds stay unchanged. Each cancellation uses the S25 status event and zero-cost settlement. The total comes from the ledger. A failed settlement rolls back the batch. A nonempty batch increments the version once. At the current version an empty batch returns two zeros and keeps the version.

服务端从会话确定本人。仅接受非负整数版本，附带用户或任务 ID 等额外字段返回 `400`。取得 S26 共享锁后先核对版本，再选取本人已冻结积分的排队试听任务，含等待自动重试的任务。运行中、成功、失败、已取消及无冻结的旧任务保持不变。逐项沿用 S25 状态事件与零成本结算，按流水求和。任一结算失败则整批回滚。非空批次只推进一次版本，版本匹配的空批次返回零项、零积分，版本不变。

伺服器從工作階段確認本人。僅接受非負整數版本，附帶使用者或任務 ID 等額外欄位會回傳 `400`。取得 S26 共用鎖後先核對版本，再選取本人已凍結積分的排隊試聽任務，含等待自動重試的任務。執行中、成功、失敗、已取消及無凍結的舊任務維持不變。逐項沿用 S25 狀態事件與零成本結算，依明細加總。任一結算失敗則整批回復原狀。非空批次只推進一次版本，版本相符的空批次回傳零項、零積分，版本不變。

**409 `generation_queue_conflict`** — Even a change by another account can invalidate the snapshot. No jobs are cancelled by that request. The app refreshes both views without resending. Review the new count before trying again. If a reply is lost, also check your credit history.

其他账号的操作也可能令版本过期。冲突请求不取消任何任务，页面刷新数量和歌曲历史，不自动重发。再次操作前请核对新数量。若响应丢失，请同时核对积分流水。

其他帳號的操作也可能令版本過期。衝突請求不會取消任何任務，頁面會重新整理數量和歌曲歷史，不會自動重送。再次操作前請核對新數量。若回應遺失，請一併核對積分明細。

**Upgrade and checks / 升级与验证 / 升級與驗證** — S27 adds no migration. Follow [S30](#s30) for the latest upgrade order. The [serial offline checks](#s26-checks) include S27. The PostgreSQL test `cancel_all_is_account_scoped_versioned_and_atomic` requires a disposable local database.

S27 无新增迁移。当前升级顺序见 [S30](#s30)。沿用 S26 离线串行命令，含 S27 测试。数据库用例仅在隔离的本地临时 PostgreSQL 库执行。

S27 無新增遷移。目前升級順序見 [S30](#s30)。沿用 S26 離線循序指令，含 S27 測試。資料庫測試僅在隔離的本機臨時 PostgreSQL 資料庫執行。

<a id="s28"></a>

### S28 · Retry all my failed jobs / 批量重试失败任务 / 批次重試失敗任務

Open a saved draft and look above **Generation history**. **Retry all my failed jobs** covers all songs owned by the signed-in account, including when this song has no history. The default language is English. The queue and history selector also offers Simplified and Traditional Chinese. The button appears when at least one failure is eligible. Check the count first. Each accepted retry immediately reserves 5 available credits.

打开已保存草稿，查看「生成历史」上方。即使当前歌曲没有记录，「重试我的全部失败任务」也覆盖登录账号的所有歌曲。默认英文，队列与历史语言可选简体、繁体。至少有一项可重试时显示按钮。请先核对数量，每个成功入队的新任务立即冻结 5 个可用积分。

開啟已儲存的草稿，查看「生成歷史」上方。即使目前歌曲沒有紀錄，「重試我的全部失敗任務」也涵蓋登入帳號的所有歌曲。預設英文，佇列與歷史語言可選簡體、繁體。至少有一項可重試時顯示按鈕。請先核對數量，每個成功排隊的新任務立即凍結 5 個可用積分。

| Authenticated API / 登录接口 / 登入介面 | Request / 请求 / 請求 | Example response / 响应示例 / 回應範例 |
| --- | --- | --- |
| `GET /api/generations/queue` | No body / 无请求体 / 無請求本文 | `{"paused":false,"queued_count":0,"failed_count":3,"retryable_count":2,"queue_version":12}` |
| `POST /api/generations/queue/retry-failed` | `{"queue_version":12}` | `{"retried_count":1,"skipped_count":1,"failed_count":1,"queue_version":13,"retries":{"00000000-0000-4000-8000-000000000001":"00000000-0000-4000-8000-000000000002"}}` |

- **Selection**. GET counts failed previews with a hold. Only the latest failure per draft revision can be retried. A newer attempt of any status or an active attempt skips that failure. Other accounts, legacy jobs without a hold and all nonfailed jobs stay untouched. Historical attempts keep their status. Each new job uses the saved lyrics and parameters for that revision, including older revisions.
- **筛选**。GET 统计有冻结记录的失败试听。每个草稿修订仅重试最新失败项。已有更新尝试或活跃任务时跳过。其他账号、无冻结的旧任务和非失败任务保持不变。历史记录保留原状态，旧修订也使用当时保存的歌词和参数。
- **篩選**。GET 統計有凍結紀錄的失敗試聽。每個草稿修訂僅重試最新失敗項。已有更新嘗試或執行中、排隊中的任務時略過。其他帳號、無凍結的舊任務和非失敗任務維持原狀。歷史紀錄保留原狀態，舊修訂也使用當時儲存的歌詞和參數。

- **Results**. Eligible attempts run oldest first, breaking ties by job ID. The server checks the original refund and creates a fresh hold and job within a savepoint. Missing refunds, insufficient funds and individual insert errors count as failures and leave no new charge for that item. POST reports newly queued, skipped and failed counts. They sum to the GET failure count. New jobs settle or refund separately. The `retries` mapping links original and new IDs. The app rejects replacement IDs already present before submission. Before switching previews or updating the version tree for a retry, it checks that refreshed song history contains both the failed original and the replacement for the same revision.
- **结果**。按创建时间从早到晚处理，同一时间按任务 ID 排序。先核对原退款，再在各自的保存点内冻结积分、创建新任务。未退款、余额不足或单项插入错误均计入失败，该项不新增扣费。POST 的已入队、跳过和入队失败之和等于 GET 的失败总数。新任务独立结算或退款。`retries` 将原任务 ID 映射到新任务 ID。若新 ID 在提交前已存在，页面会拒绝该回执。只有刷新后的本曲历史同时包含原失败任务和同一修订的对应新任务，页面才会据此切换试听或更新版本树。
- **結果**。依建立時間由早到晚處理，同一時間依任務 ID 排序。先核對原退款，再於各自的儲存點內凍結積分、建立新任務。未退款、餘額不足或單項寫入錯誤均計入失敗，該項不新增扣費。POST 的已排隊、略過和排隊失敗之和等於 GET 的失敗總數。新任務獨立結算或退款。`retries` 將原任務 ID 對應至新任務 ID。若新 ID 在提交前已存在，頁面會拒絕該回執。只有重新整理後的本曲歷史同時包含失敗的原任務和同一修訂的對應新任務，頁面才會據此切換試聽或更新版本樹。

- **Version and recovery**. Send only a nonnegative integer `queue_version`. Extra fields return 400. The queue lock protects the version check before any write. A new failure also changes the shared version. A mismatch returns 409 `generation_queue_conflict` without writes. Any successful enqueue advances the version once per batch. Zero successes leave it unchanged. The UI refreshes history and totals without automatically resending. For missing or invalid receipts check the queue and credit history. Use **Retry history** if a read fails.
- **版本与恢复**。仅提交非负整数 `queue_version`，多余字段返回 400。持有队列锁后先核对版本再写入，新增失败试听也会推进共享版本。版本失配返回 409，零写入。至少一项入队时整批仅推进一次版本，零成功则不变。页面刷新历史和数量，不自动重发。回执丢失或无效时请核对队列与积分流水。读取失败时点击「重试读取历史」。
- **版本與恢復**。僅送出非負整數 `queue_version`，多餘欄位回傳 400。持有佇列鎖後先核對版本再寫入，新增失敗試聽也會推進共用版本。版本不符回傳 409，零寫入。至少一項排隊時整批僅推進一次版本，零成功則不變。頁面重新整理歷史和數量，不自動重送。回執遺失或無效時請核對佇列與積分明細。讀取失敗時點選「重試讀取歷史」。

S28 adds no migration. See [S30](#s30) before upgrading. Run the [serial offline checks](#s26-checks). Use a disposable local PostgreSQL database for `retry_failed_is_scoped_versioned_and_isolates_each_hold`.

S28 无新增迁移。当前升级顺序见 [S30](#s30)。沿用 S26 离线串行检查，数据库用例仅在本地隔离临时 PostgreSQL 库执行。

S28 無新增遷移。目前升級順序見 [S30](#s30)。沿用 S26 離線循序檢查，資料庫案例僅在本機隔離臨時 PostgreSQL 資料庫執行。

A failed history read or duplicate job ID disables batch retry. **Retry history** performs a read only. An empty, successfully loaded song still allows retries across songs. During a retry the UI stops polling before the POST, keeps the preview event stream open and validates the receipt against the original IDs. It requires both the failed source and its fresh replacement in the refreshed local history before switching previews.

历史读取失败或任务 ID 重复时禁用批量重试。「重试读取历史」只读，成功读到空历史仍可跨歌曲重试。提交前停止轮询，保留试听事件流，以提交前的 ID 集合核对回执。刷新本曲历史确认原失败项及对应的新任务后才切换试听。

歷史讀取失敗或任務 ID 重複時停用批次重試。「重試讀取歷史」只會讀取紀錄，成功讀到空歷史仍可跨歌曲重試。送出前停止輪詢，保留試聽事件串流，以送出前的 ID 集合核對回執。重新整理本曲歷史並確認原失敗項及對應的新任務後才切換試聽。

<a id="s29"></a>

### S29 · Personal queue pause and resume / 个人生成队列暂停与恢复 / 個人生成佇列暫停與恢復

Open any saved draft and choose **Pause my queue** above **Generation history**, even if the queue is empty. The setting persists across sessions and covers all your songs. Running jobs continue. New previews and manual retries still enter the queue with a 5-credit hold each. Automatic retries keep the existing hold. You can change their priority or cancel them. Positions stay visible while wait estimates are hidden. **Resume my queue** restores dispatch in priority order as jobs become ready. Other accounts keep working throughout.

打开任一已保存草稿，在「生成历史」上方点击「暂停我的队列」，空队列也能暂停。设置按账号保存，重新登录后仍对本人所有歌曲生效。运行中的任务继续，新试听和手动重试仍各冻结 5 积分并入队。自动重试沿用原冻结。暂停时可调序、取消，显示排位，隐藏预计等待时间。点击「恢复我的队列」后，已到可用时间的任务按优先级调度。其他账号照常运行。

開啟任一已儲存的草稿，在「生成歷史」上方點選「暫停我的佇列」，空佇列也能暫停。設定依帳號儲存，重新登入後仍套用至本人的所有歌曲。執行中的任務繼續，新試聽和手動重試仍各凍結 5 積分並排隊。自動重試沿用原凍結。暫停時可調整順序、取消，顯示排位，隱藏預計等待時間。點選「恢復我的佇列」後，已到可用時間的任務依優先順序排程。其他帳號照常執行。

#### API and concurrency / 接口与并发 / 介面與並行控制

| Authenticated API / 登录接口 / 登入介面 | Request / 请求 / 請求 | HTTP 200 |
| --- | --- | --- |
| `GET /api/generations/queue` | No body / 无请求体 / 無請求本文 | `{"paused":false,"queued_count":2,"failed_count":1,"retryable_count":1,"queue_version":12}` |
| `POST /api/generations/queue/pause` | `{"paused":true,"queue_version":12}` | `{"paused":true,"queued_count":2,"failed_count":1,"retryable_count":1,"queue_version":13}` |
| `POST /api/generations/queue/pause` | `{"paused":false,"queue_version":13}` | `{"paused":false,"queued_count":2,"failed_count":1,"retryable_count":1,"queue_version":14}` |

The session identifies the account. Missing authentication returns 401. The S29 request contains a boolean `paused` and a nonnegative integer `queue_version`. [S30](#s30) adds an optional `resume_at`. Invalid or extra fields return 400. The worker and all queue changes take the same lock. A stale version returns 409 `generation_queue_conflict` without writing, even when the requested state already holds. At the current version, repeating a state preserves the version. Each actual switch advances the shared version once. The three counts, job events, attempts, priorities and credit holds stay unchanged.

账号取自会话，未登录返回 401。S29 请求包含布尔值 `paused` 和非负整数 `queue_version`。[S30](#s30) 新增可选字段 `resume_at`。字段错误或多余返回 400。领取与队列变更共用同一把锁。版本过期，即使目标状态相同也返回 409 `generation_queue_conflict`，不写入。版本正确时，重复设置同一状态不增版本，实际切换只推进一次共享版本。三个计数、任务事件、尝试次数、优先级与积分冻结均不变。

帳號取自工作階段，未登入回傳 401。S29 請求包含布林值 `paused` 和非負整數 `queue_version`。[S30](#s30) 新增選填欄位 `resume_at`。欄位錯誤或多餘回傳 400。領取與佇列變更共用同一把鎖。版本過期時，即使目標狀態相同也回傳 409 `generation_queue_conflict`，不寫入。版本正確時，重複設定相同狀態不增加版本，實際切換只推進一次共用版本。三項計數、任務事件、嘗試次數、優先順序與積分凍結均不變。

The UI hides the switch on older servers that omit `paused`. A switch receipt must confirm the requested state, unchanged counts and the next version. Only queued rows matching the submitted version inherit it. Older reads cannot roll back a confirmed switch or restore an outdated priority version. A conflict, invalid receipt or lost response triggers a fresh read of both views. Review the result before clicking again. No POST is replayed automatically.

旧服务未返回 `paused` 时隐藏开关。回执需确认目标状态、三个计数不变、版本加一，仅更新与提交版本相符的排队行。过期读取不会覆盖已确认的开关状态或调序版本。冲突、回执异常或响应丢失时重新读取歌曲历史与账号队列，不自动重发，请核对后再操作。

舊服務未回傳 `paused` 時隱藏開關。回執須確認目標狀態、三項計數不變、版本加一，僅更新與送出版本相符的排隊紀錄。過期讀取不會覆蓋已確認的開關狀態或調整順序所用的版本。衝突、回執異常或回應遺失時重新讀取歌曲歷史與帳號佇列，不自動重送，請核對後再操作。

#### Deployment and dispatch / 部署与调度 / 部署與排程

Apply `0015` → `0016` → [`0017_generation_queue_pause.sql`](../server/migrations/0017_generation_queue_pause.sql). Upgrade the API and **all** workers before the Web app. An old worker ignores pauses. A row in `generation_queue_pauses` pauses that account. Existing accounts start active. Paused jobs keep their shared `queue_position` and have null `estimated_wait_seconds`. They add no wait for other accounts. Running jobs still count. The worker recovers expired leases even while paused. Requeued attempts wait for resume and their original backoff. Ready jobs follow `(queue_priority, available_at, created_at, id)`.

按 0015 → 0016 → 0017 迁移，先更新 API 与**全部** worker，再更新网页。旧 worker 会忽略暂停。账号在 `generation_queue_pauses` 有记录即暂停，已有账号默认开启调度。暂停任务保留共享排位，预计等待秒数为空，不增加其他账号的等待估算。运行中任务仍计入估算，过期租约照常回收。重新入队的任务须等恢复且退避期届满。就绪任务按优先级、可用时间、创建时间和 ID 调度。

依 0015 → 0016 → 0017 遷移，先更新 API 與**所有** worker，再更新網頁。舊 worker 會忽略暫停。帳號在 `generation_queue_pauses` 有紀錄即暫停，既有帳號預設啟用排程。暫停任務保留共用排位，預計等待秒數為空，不增加其他帳號的等待估算。執行中任務仍計入估算，過期租約照常回收。重新排隊的任務須等恢復且退避期屆滿。就緒任務依優先順序、可用時間、建立時間和 ID 排程。

#### Verification / 验证 / 驗證

Run the [serial checks](#s26-checks) with cached dependencies. `web/tests/queueDispatch.test.mjs` exercises the view, account counts and worker selection on synthetic rows in SQLite memory with a fixed clock. PostgreSQL locking, migrations and HTTP behavior require a disposable local PostgreSQL database. The Rust cases named `queue_pause_*` also cover lease recovery, keyless simulation, batch retry, priority and settlement.

用本地缓存依赖运行[串行检查](#s26-checks)。离线测试用内存 SQLite 和固定时钟对合成记录验证排位视图、账号计数和领取条件。PostgreSQL 锁、迁移及 HTTP 行为须在本地隔离临时 PostgreSQL 库验证。Rust 的 `queue_pause_*` 用例还覆盖租约回收、无密钥模拟、批量重试、优先级和结算。

使用本機快取相依套件執行[循序檢查](#s26-checks)。離線測試以記憶體 SQLite 和固定時鐘對合成紀錄驗證排位檢視表、帳號計數和領取條件。PostgreSQL 鎖、遷移與 HTTP 行為須在本機隔離臨時 PostgreSQL 資料庫驗證。Rust 的 `queue_pause_*` 案例亦涵蓋租約回收、無金鑰模擬、批次重試、優先順序與結算。

<a id="s30"></a>

### S30 · Schedule a queue resume / 个人生成队列定时恢复 / 個人生成佇列定時恢復

Choose **Manually** (default), **In 1 hour** or **Choose date and time**, then select **Pause my queue**. The date and time use your device’s time zone. While paused, use **Set resume time** to add or replace a timer. Choose **Manually** and **Remove timer and stay paused** to clear it, or **Resume my queue** to start dispatch now. Closing the page is safe. On its first poll at or after the deadline, the worker restores dispatch in priority order. While paused, confirmed positions stay visible and wait estimates stay hidden.

选择「手动恢复」（默认）、「1 小时后」或「指定日期和时间」，再点击「暂停我的队列」。日期和时间使用设备本地时区。暂停期间可用「设置恢复时间」新增或修改定时。选择「手动恢复」并点击「取消定时并保持暂停」可清除定时，也可点击「恢复我的队列」立即恢复。关闭网页后定时仍生效。worker 到点后首次轮询即恢复按优先级调度。暂停期间保留已确认的排位，隐藏估时。

選擇「手動恢復」（預設）、「1 小時後」或「指定日期和時間」，再點選「暫停我的佇列」。日期和時間使用裝置本機時區。暫停期間可用「設定恢復時間」新增或修改定時。選擇「手動恢復」並點選「取消定時並保持暫停」可清除定時，也可點選「恢復我的佇列」立即恢復。關閉網頁後定時仍生效。worker 到點後首次輪詢即恢復依優先順序排程。暫停期間保留已確認的排位，隱藏估時。

After a move or automatic resume, **Waiting for an updated queue position…** means the job’s position is still unconfirmed. Move controls become available once the position refreshes. The page never resends a move automatically.

调序或自动恢复后，「正在等待排队位置更新…」表示该任务的排位尚未确认。排位更新后才能再次调序，网页不会自动重发调序请求。

調整順序或自動恢復後，「正在等待排隊位置更新…」表示該任務的排位尚未確認。排位更新後才能再次調整順序，網頁不會自動重送調整請求。

#### API and versions / 接口与版本 / 介面與版本

The authenticated [S29 endpoints](#s29) now return `resume_at` in both queue snapshots and pause receipts. A timestamp is a UTC instant. Null means no timer. Song history and job detail keep their existing fields. The following examples assume unchanged counts and no other changes to the shared version.

[S29 登录接口](#s29) 的队列快照和暂停回执均返回 `resume_at`，时间戳为 UTC 时刻，空值表示没有定时。歌曲历史和任务详情字段不变。下例假设计数不变，共享版本无其他变更。

[S29 登入介面](#s29) 的佇列快照和暫停回執均回傳 `resume_at`，時間戳記為 UTC 時刻，空值表示沒有定時。歌曲歷史和任務詳情欄位不變。下例假設計數不變，共用版本無其他變更。

| API | Request / 请求 / 請求 | HTTP 200 |
| --- | --- | --- |
| `GET /api/generations/queue` | No body / 无请求体 / 無請求本文 | `{"paused":false,"resume_at":null,"queued_count":2,"failed_count":1,"retryable_count":1,"queue_version":12}` |
| `POST /api/generations/queue/pause` | `{"paused":true,"resume_at":"2030-01-01T21:30:00+08:00","queue_version":12}` | `{"paused":true,"resume_at":"2030-01-01T13:30:00Z","queued_count":2,"failed_count":1,"retryable_count":1,"queue_version":13}` |
| `POST /api/generations/queue/pause` | `{"paused":true,"queue_version":13}` | `{"paused":true,"resume_at":null,"queued_count":2,"failed_count":1,"retryable_count":1,"queue_version":14}` |
| `POST /api/generations/queue/pause` | `{"paused":false,"queue_version":14}` | `{"paused":false,"resume_at":null,"queued_count":2,"failed_count":1,"retryable_count":1,"queue_version":15}` |

- With `paused:true`, send a future RFC 3339 instant with a time zone, or omit `resume_at` or send null for a manual pause. `paused:false` removes the pause and timer together. A malformed or past time or a timestamp on resume returns 400. The database clock after lock acquisition determines whether the instant is still in the future. A stale version returns 409 `generation_queue_conflict`. An actual change to either state or time increments the version once. Repeating the same state and time at the current version is a no-op.
- `paused:true` 时可传带时区的 RFC 3339 未来时刻，省略 `resume_at` 或传 null 表示手动暂停。`paused:false` 同时解除暂停与定时。时间格式错误、时间已到或恢复时携带时间戳返回 400。是否仍在未来以加锁后的数据库时钟为准。旧版本返回 409 `generation_queue_conflict`。状态或时间实际改变时版本加一，用当前版本重复相同设置不增版本。
- `paused:true` 時可傳含時區的 RFC 3339 未來時刻，省略 `resume_at` 或傳 null 表示手動暫停。`paused:false` 同時解除暫停與定時。時間格式錯誤、時間已到或恢復時帶有時間戳記會回傳 400。是否仍在未來以取得鎖定後的資料庫時鐘為準。舊版本回傳 409 `generation_queue_conflict`。狀態或時間實際變更時版本加一，以目前版本重複相同設定不增加版本。

The Web app computes one hour from the click and converts custom local times to UTC. It rejects skipped local times and uses the earlier instant for a repeated time when clocks change. The confirmation shows the local time zone. It hides scheduling on S29 servers. A receipt must match the requested state, deadline, version and all three counts. Older snapshots and conflicting states or deadlines at the same version cannot override a confirmed change. A conflict or unconfirmed write triggers a reread without replaying the POST. If a read fails, the switch keeps its last confirmed state and batch actions wait for fresh counts. An empty timed queue also refreshes at the deadline. Only a newer server snapshot confirms automatic resume.

网页从点击时刻起算一小时，将自选本地时间转换为 UTC。遇到时钟调整，跳过的时刻不可选，重复时刻取较早的一次。确认时显示本地时区。连接 S29 服务时隐藏定时选项。回执须匹配目标状态、恢复时间、版本及三个计数。旧快照、同版本但状态或时间矛盾的响应不能覆盖已确认的更改。冲突或写入未确认时重新读取，不重发 POST。读取失败时保留已确认的开关状态，重新获取计数后才允许批量操作。空队列有定时也会到点刷新，仅凭较新服务端快照确认自动恢复。

網頁從點選時刻起算一小時，將自選本機時間轉換為 UTC。遇到時鐘調整，略過的時刻無法選用，重複時刻採較早的一次。確認時顯示本機時區。連線至 S29 服務時隱藏定時選項。回執須符合目標狀態、恢復時間、版本與三項計數。舊快照、同版本但狀態或時間矛盾的回應不能覆蓋已確認的變更。衝突或寫入未確認時重新讀取，不重送 POST。讀取失敗時保留已確認的開關狀態，重新取得計數後才允許批次操作。空佇列有定時也會到點重新整理，僅依較新伺服器快照確認自動恢復。

A move receipt confirms only the returned job’s position. An account snapshot can confirm automatic resume without confirming any positions. The preview and history hide older positions and wait estimates. Move controls require a positive position at the highest known queue version. The click handler checks the version again before sending the request. If history fails after bulk cancellation, **Last confirmed** identifies the previous preview position and cannot authorize a move.

调序回执只确认目标任务的排位。账号快照可以确认自动恢复，无法确认排位。试听和历史都会隐藏旧排位和估时。任务在已知最高队列版本上有有效的正整数排位时才允许调序，点击时还会再次校验版本。批量取消后若历史读取失败，试听区用「上次确认」标注旧排位，该排位不能用于调序。

調整順序的回執只確認目標任務的排位。帳號快照可以確認自動恢復，無法確認排位。試聽和歷史都會隱藏舊排位和估時。任務在已知最高佇列版本上有有效的正整數排位時才允許調整順序，點選時還會再次核對版本。批次取消後若歷史讀取失敗，試聽區會以「上次確認」標示舊排位，該排位無法用於調整順序。

#### Deployment and verification / 部署与验证 / 部署與驗證

Apply `0015` → `0016` → `0017` → [`0018_generation_queue_resume.sql`](../server/migrations/0018_generation_queue_resume.sql), then update the API and all workers before the Web app. Existing pauses remain manual. S29 workers cannot expire timers. At the start of each claim transaction the worker takes the queue lock, removes only currently due rows and increments the shared version once if any expired, even on idle polls. Claiming a job advances it separately. A replacement deadline or manual pause cannot be cleared by the old deadline. The S29 position view and account state change together at commit. Existing lease recovery, backoff and credit rules still apply.

按 0015 → 0016 → 0017 → 0018 迁移，先升级 API 和全部 worker，再升级网页。已有暂停保持手动模式。S29 worker 不会处理到期定时。worker 每次领取先取得队列锁，仅删除当前已到期的记录。有到期记录时共享版本统一加一，空闲轮询也会提交，实际领取另增一次。旧定时不能解除后来设置的定时或手动暂停。S29 排位视图和账号状态在提交时同步变化。租约回收、退避与积分规则不变。

依 0015 → 0016 → 0017 → 0018 遷移，先升級 API 和所有 worker，再升級網頁。既有暫停保留手動模式。S29 worker 不會處理到期定時。worker 每次領取先取得佇列鎖，僅刪除目前已到期的紀錄。有到期紀錄時共用版本統一加一，閒置輪詢也會提交，實際領取另增一次。舊定時不能解除後來設定的定時或手動暫停。S29 排位檢視表和帳號狀態在提交時同步變更。租約回收、退避與積分規則不變。

Run the [serial offline checks](#s26-checks) for the synthetic SQL, receipt and React tests. The PostgreSQL case `queue_pause_schedules_replace_cancel_and_expire_under_the_claim_lock` needs a disposable local database. It advances deadlines in SQL without waiting in real time.

运行[离线串行检查](#s26-checks)验证合成 SQL、回执及 React 行为。上述 PostgreSQL 用例仅在隔离的本地临时测试库运行，通过 SQL 调整到期时间，无需实际等待。

執行[離線循序檢查](#s26-checks)驗證合成 SQL、回執與 React 行為。上述 PostgreSQL 案例僅在隔離的本機臨時測試庫執行，透過 SQL 調整到期時間，無須實際等待。

<a id="s31"></a>

### S31 · Queue overview and resume countdown / 队列概览与恢复倒计时 / 佇列概覽與恢復倒數計時

The queue overview shows how many jobs are waiting across all your songs and whether dispatch is paused. An empty queue is marked explicitly. Only a scheduled pause shows the local resume time and a countdown. In the final minute you’ll see **Less than 1 minute left**. At the deadline the page checks the queue automatically. It stays marked as paused until the server confirms resumption. If a refresh fails, **Last confirmed** identifies the saved status and count.

队列概览显示本账号所有歌曲的排队任务数和暂停状态，空队列会明确提示。仅定时暂停时显示本地恢复时刻和倒计时，最后一分钟显示「剩余不足 1 分钟」。到点后网页自动刷新，服务端确认恢复前仍显示暂停。刷新失败时，「上次确认」标出保留的状态和任务数。

佇列概覽顯示本帳號所有歌曲的排隊任務數和暫停狀態，空佇列會明確提示。僅定時暫停時顯示本機恢復時刻和倒數計時，最後一分鐘顯示「剩餘不足 1 分鐘」。到點後網頁自動重新整理，伺服器確認恢復前仍顯示暫停。重新整理失敗時，「上次確認」標出保留的狀態和任務數。

The countdown includes time spent downloading the queue response. The page checks the account at the deadline even if song history is still loading. **In 1 hour** uses the same clock as the countdown, so changing the device clock won’t shift the scheduled time.

下载队列响应所用的时间也计入倒计时。即使歌曲历史仍在加载，网页也会在到点时检查账号队列。「1 小时后」和倒计时使用同一时钟，调整设备时间不会改变预定的恢复时刻。

下載佇列回應所用的時間也計入倒數計時。即使歌曲歷史仍在載入，網頁也會在到點時檢查帳號佇列。「1 小時後」和倒數計時使用同一時鐘，調整裝置時間不會改變預定的恢復時刻。

S31 uses the S30 response without a migration. The panel takes `queued_count`, `paused` and `resume_at` from the account snapshot, even when this song has no history. The default is English. The queue language selector also offers Simplified and Traditional Chinese. The displayed time uses the device time zone. A manual pause has no countdown.

S31 沿用 S30 响应，无新增迁移。面板从账号快照读取 `queued_count`、`paused` 和 `resume_at`，当前歌曲没有历史时也能显示。默认英文，可切换简体或繁体中文。恢复时刻采用设备本地时区，手动暂停无倒计时。

S31 沿用 S30 回應，無新增遷移。面板從帳號快照讀取 `queued_count`、`paused` 和 `resume_at`，目前歌曲沒有歷史時也能顯示。預設英文，可切換簡體或繁體中文。恢復時刻採用裝置本機時區，手動暫停無倒數計時。

The panel pairs the HTTP `Date` with `performance.now()` when headers arrive. It applies the offset only after validating the body and queue version. This clock also validates custom local times. Without a valid sample, the panel uses elapsed time since its initial device clock reading. Subsequent samples may advance the clock after sleep without extending an unchanged timer.

响应头到达时，面板同时记录 HTTP `Date` 和 `performance.now()`，正文和队列版本通过校验后才应用时差。自定义本地时间也按该时钟校验。缺少有效样本时，面板按初始设备时间加上单调时钟经过的时间计算。后续样本可补偿休眠，不会延长未改变的定时。

回應標頭到達時，面板同時記錄 HTTP `Date` 和 `performance.now()`，本文和佇列版本通過驗證後才套用時差。自訂本機時間也依此時鐘驗證。缺少有效樣本時，面板依初始裝置時間加上單調時鐘經過的時間計算。後續樣本可補償休眠，不會延長未改變的定時。

At expiry, on visibility or on focus, the panel cancels pending reads and reloads both views. Normally song history sets the minimum queue version first. At expiry, the account GET runs immediately. If dispatch is still paused past the deadline, the panel rechecks the account every two seconds even for an empty queue. These checks share one pending history GET. After ten seconds the panel cancels that GET, ignores late results and offers **Retry history**. All version checks still apply. The page never sends a pause or move automatically.

到点、标签页重新可见或窗口重新获得焦点时，面板中止在途读取并刷新两处视图。通常先用歌曲历史确定队列版本下限，到点时立即发起账号 GET。若到点后仍暂停，即使队列为空也每两秒回读账号。回读期间共用一个在途的历史 GET。历史读取超过 10 秒会被中止，迟到结果会被忽略，用户可选择「重试读取历史」。原有版本校验仍然生效，网页不会自动发送暂停或调序请求。

到點、分頁重新可見或視窗重新取得焦點時，面板中止進行中的讀取並重新整理兩處檢視。通常先用歌曲歷史確定佇列版本下限，到點時立即發起帳號 GET。若到點後仍暫停，即使佇列為空也每兩秒重新讀取帳號。期間共用一個進行中的歷史 GET。歷史讀取超過 10 秒會被中止，遲到的結果會被忽略，使用者可選擇「重試讀取歷史」。原有版本驗證仍然生效，網頁不會自動送出暫停或調整順序的請求。

Run the [serial offline checks](#s26-checks) with synthetic snapshots and simulated clocks. The countdown cases also run under `TZ=America/New_York` and `TZ=Asia/Shanghai`.

使用合成快照和模拟时钟运行[离线串行检查](#s26-checks)，并分别在纽约和上海时区验证倒计时。

使用合成快照和模擬時鐘執行[離線循序檢查](#s26-checks)，並分別在紐約和上海時區驗證倒數計時。

<a id="s32"></a>

### S32 · Simulated provider / 模拟供应商 / 模擬供應商

The **Simulated provider** runs locally without a provider key. Save the draft, then choose **Generate preview**. The job joins your queue, moves from **Queued** to **Generating** and saves a child version in the version list. The preview is a one-second test tone. It costs 5 credits. A paused queue waits for dispatch to resume. If playback fails, **Reload audio** fetches the saved preview again at no extra cost.

**模拟供应商**在本地运行，无需供应商密钥。保存草稿后点击「生成试听」，任务进入现有队列，从「排队中」进入「生成中」。完成后，版本列表会显示新的子版本，可试听一秒测试音，扣除 5 积分。队列暂停时，任务会等到恢复调度后再开始。如播放失败，点击「重新加载音频」可再次读取已保存的试听，不会重复扣费。

**模擬供應商**在本機執行，無需供應商金鑰。儲存草稿後點選「生成試聽」，任務進入現有佇列，從「排隊中」進入「生成中」。完成後，版本清單會顯示新的子版本，可試聽一秒測試音，扣除 5 點積分。佇列暫停時，任務會等到恢復調度後再開始。如播放失敗，點選「重新載入音訊」可再次讀取已儲存的試聽，不會重複扣費。

To test manual recovery, choose **Simulate one failure** on a saved revision with no prior job. The failed job returns the 5 reserved credits and creates no version. Choose **Retry generation** for this job or **Retry all my failed jobs** for eligible failures across all songs. Each manual retry creates a new job and reserves 5 credits. [Automatic retries](#s96) share the original hold.

要验证失败恢复，在尚未提交过任务的已保存修订上点击「模拟失败一次」。任务失败后退回冻结的 5 积分，不创建版本。点击「重试生成」单独重试，或点击「重试我的全部失败任务」批量重试账号下所有歌曲中符合条件的失败任务。每次手动重试会新建任务并重新冻结 5 积分。[自动重试](#s96)共用原预留。

要驗證失敗恢復，在尚未提交過任務的已儲存修訂上點選「模擬失敗一次」。任務失敗後退回凍結的 5 點積分，不建立版本。點選「重試生成」單獨重試，或點選「重試我的全部失敗任務」批次重試帳號下所有歌曲中符合條件的失敗任務。每次手動重試會建立新任務並重新凍結 5 點積分。[自動重試](#s96)共用原預留。

The local server and its database run the existing worker. Previews use local simulated providers even with a configured channel. English is the default. The queue language menu also offers Simplified and Traditional Chinese. To see each stage, pause your queue before submitting and then resume it. After the claim commits, the interactive worker waits outside the queue lock for the [selected profile](#s35) duration. The UI follows job events and song history. Only a committed success with a version number triggers a version list refresh. Changing the queue language or resume time leaves the draft unchanged. If history confirms success before a running receipt arrives at the same queue version, the panel keeps the saved result.

本地服务端通过现有数据库队列和 worker 执行任务。即使配置了渠道，试听也只使用本地模拟供应商。界面默认英文，队列语言菜单可切换简体和繁体中文。可先暂停队列，提交后再恢复，以观察各阶段。交互服务的 worker 提交领取事务后在队列锁外按[所选档位](#s35)等待。界面根据任务事件和歌曲历史显示进度，只有已提交且带版本号的成功结果才触发版本列表刷新。 切换队列语言或设置恢复时间不会修改草稿。若历史已确认成功，同一队列版本下迟到的「生成中」回执不会覆盖已保存的结果。

本機伺服器透過現有資料庫佇列和 worker 執行任務。即使設定了渠道，試聽也只使用本機模擬供應商。介面預設英文，佇列語言選單可切換簡體和繁體中文。可先暫停佇列，提交後再恢復，以觀察各階段。互動服務的 worker 提交領取交易後在佇列鎖外按[所選檔位](#s35)等待。介面根據任務事件和歌曲歷史顯示進度，只有已提交且帶版本號的成功結果才觸發版本清單重新整理。 切換佇列語言或設定恢復時間不會修改草稿。若歷史已確認成功，同一佇列版本下遲到的「生成中」回執不會覆蓋已儲存的結果。

`POST /api/generations` accepts the optional boolean `simulate_failure` on a first submission. Its default is false. The worker reports `simulated_failure` through the normal failure and refund transaction. Retries and replays drop the flag. `POST /api/generations/queue/retry-failed` uses the confirmed `queue_version`. The panel follows a replacement only after history confirms the receipt’s job IDs and revision. Terminal details must match the event’s job, status and attempt, the current revision and the latest known queue version or a newer one. If a submit or replay receipt arrives late, the panel reads that job once without repeating the POST. Active previews keep polling even when the waiting count is zero. S32 itself added no migration. The current worker requires [0031](#s96).

首次调用 `POST /api/generations` 可传入布尔值 `simulate_failure`，默认为假。worker 通过原有失败与退款事务记录 `simulated_failure`，重试和复刻均移除该标记。`POST /api/generations/queue/retry-failed` 使用已确认的 `queue_version`。歌曲历史核对回执中的新旧任务 ID 和修订号后，面板才跟踪新任务。终态详情必须与事件的任务、状态、尝试次数及当前修订一致，且队列版本不得低于已知最新版本。若提交或复刻回执迟到，面板只补读一次该任务，不重复提交。即使排队数为零，仍在生成的试听也会继续轮询。S32 本身没有新增迁移。当前 worker 需要迁移 [0031](#s96)。

首次呼叫 `POST /api/generations` 可傳入布林值 `simulate_failure`，預設為假。worker 透過原有失敗與退款交易記錄 `simulated_failure`，重試和復刻均移除該標記。`POST /api/generations/queue/retry-failed` 使用已確認的 `queue_version`。歌曲歷史核對回執中的新舊任務 ID 和修訂號後，面板才追蹤新任務。終態詳情必須與事件的任務、狀態、嘗試次數及目前修訂一致，且佇列版本不得低於已知最新版本。若提交或復刻回執遲到，面板只補讀一次該任務，不重複提交。即使排隊數為零，仍在生成的試聽也會繼續輪詢。S32 本身沒有新增遷移。目前的 worker 需要遷移 [0031](#s96)。

<a id="s33"></a>

### S33 · Provider status / 供应商状态 / 供應商狀態

The **Providers** badges in **Music preview** show that the simulated provider is available. The live provider is not configured and is disabled. If the status check fails, you can still choose **Generate preview** on a saved draft.

「音乐试听」的「供应商」徽标显示模拟供应商可用，真实供应商未配置且未启用。即使状态查询失败，仍可在已保存的草稿上点击「生成试听」。

「音樂試聽」的「供應商」徽章顯示模擬供應商可用，真實供應商未設定且未啟用。即使狀態查詢失敗，仍可在已儲存的草稿上點選「生成試聽」。

`GET /api/providers/status` is public and read-only. It returns a static registry without inspecting credentials, environment settings, channels or the database. It does not probe external providers.

`GET /api/providers/status` 是公开只读接口。它返回静态注册信息，不读取凭据、环境配置、渠道或数据库，也不探测外部供应商。

`GET /api/providers/status` 是公開唯讀介面。它回傳靜態註冊資訊，不讀取憑證、環境設定、渠道或資料庫，也不探測外部供應商。

```json
{
  "revision": 1,
  "providers": [
    { "id": "mock", "status": "available", "enabled": true },
    { "id": "live", "status": "unconfigured", "enabled": false }
  ]
}
```

The panel ignores superseded requests and older revisions. A failed request or invalid response shows a localized warning and keeps the last valid badges or their local defaults. The check sends no credentials and cannot refresh the session or change generation routing.

面板忽略已被替换的请求和旧修订。请求失败或响应无效时，显示本地化提示，保留上次有效徽标或本地默认值。查询不发送凭据，不刷新会话，也不改变生成路由。

面板忽略已被取代的請求和舊修訂。請求失敗或回應無效時，顯示在地化提示，保留上次有效徽章或本機預設值。查詢不傳送憑證，不更新工作階段，也不改變生成路由。

<a id="s34"></a>

### S34 · Refresh provider status / 手动刷新供应商状态 / 手動重新整理供應商狀態

In **Music preview → Providers**, choose **Refresh status** to check again. The button is disabled during a check. **Last checked** shows the local time of the last successful check. If the service returns 503, a warning appears and the previous badges and time stay visible. You can still choose **Generate preview**.

在「音乐试听 → 供应商」中点击「刷新状态」。检查期间按钮会禁用。「上次检查」显示最近一次成功检查的本地时间。若服务返回 503，面板会提示刷新失败并保留原有徽标和时间，仍可点击「生成试听」。

在「音樂試聽 → 供應商」中點選「重新整理狀態」。檢查期間按鈕會停用。「上次檢查」顯示最近一次成功檢查的本機時間。若服務回傳 503，面板會提示重新整理失敗並保留原有徽章和時間，仍可點選「生成試聽」。

The initial check and manual refresh use the same public `GET /api/providers/status`. Before the first success, a failed check leaves the local badges and shows **No successful checks yet**. A valid response with the same or a newer revision updates the time when it arrives and clears the warning. An older revision or a superseded request cannot overwrite the result. Switching languages reformats the time without sending another request.

首次检查和手动刷新共用公开接口 `GET /api/providers/status`。首次成功前，检查失败时保留本地徽标并显示「暂无成功记录」。相同或更高修订的有效响应会按收到的时间更新显示并清除提示。旧修订或已被取代的请求不能覆盖结果。切换语言只会重新格式化时间，不会重新发起请求。

首次檢查和手動重新整理共用公開介面 `GET /api/providers/status`。首次成功前，檢查失敗時保留本機徽章並顯示「尚無成功紀錄」。相同或較新修訂的有效回應會依收到的時間更新顯示並清除提示。舊修訂或已被取代的請求無法覆蓋結果。切換語言只會重新格式化時間，不會重新發出請求。

<a id="s35"></a>

### S35 · Provider profiles for simulated generation / 模拟生成供应商档位 / 模擬生成供應商檔位

In **Music preview**, choose **Fast**, **Balanced** (initial fallback) or **High quality** before generating. Simulated processing takes 0.5, 1 or 2 seconds respectively. Each preview still produces a one-second test tone for 5 credits. Your browser remembers the choice. The queue and history show each job’s original profile, including after a retry or replay. If the provider status check returns 503, you can still generate with your chosen profile.

在「音乐试听」中，生成前可选「快速」「均衡」（初始选择）或「高质量」，模拟处理分别耗时 0.5、1 或 2 秒。每次试听仍为一秒测试音，成功扣 5 积分。浏览器会记住选择。队列和历史显示各任务提交时的档位，重试或复刻也沿用原档位。供应商状态检查返回 503 时，仍可按所选档位生成。

在「音樂試聽」中，生成前可選「快速」「均衡」（初始選擇）或「高品質」，模擬處理分別耗時 0.5、1 或 2 秒。每次試聽仍為一秒測試音，成功扣 5 點積分。瀏覽器會記住選擇。佇列和歷史顯示各任務送出時的檔位，重試或復刻也沿用原檔位。供應商狀態檢查回傳 503 時，仍可依所選檔位生成。

The Web client stores each account’s choice under `quya.providerProfile:<user_id>` in local storage. Only built-in tiers carry over from the old `quya.providerProfile` key. For a new job, `POST /api/generations` accepts `provider_profile` with values `fast`, `balanced` or `high_quality`. If both profile fields are omitted, new jobs use the [account default](#s40) or `balanced`. Older jobs with no profile still use `balanced`. An unknown value in a request is rejected. The server records the choice in the job’s `params` and returns it on the receipt, job detail and song history. A duplicate submission returns the existing job. The original profile also applies to `retry_of`, batch retries and parameter replay.

网页按账号将选择保存在本地存储的 `quya.providerProfile:<user_id>`，只从旧键 `quya.providerProfile` 沿用内置档位。新任务通过 `POST /api/generations` 提交 `provider_profile`，可选 `fast`、`balanced` 或 `high_quality`。新任务省略档位和副本编号时使用[账号默认档位](#s40)，没有设置时使用 `balanced`。旧任务缺少档位时仍用 `balanced`。请求传入未知值会被拒绝。服务端将选择写入任务的 `params`，并在回执、详情和歌曲生成历史中返回档位。重复提交返回已有任务。显式重试（`retry_of`）、批量重试和按参数复刻都沿用原档位。

網頁依帳號將選擇儲存在本機儲存空間的 `quya.providerProfile:<user_id>`，僅從舊鍵 `quya.providerProfile` 沿用內建檔位。新任務透過 `POST /api/generations` 送出 `provider_profile`，可選 `fast`、`balanced` 或 `high_quality`。新任務省略檔位和副本編號時使用[帳號預設檔位](#s40)，未設定時使用 `balanced`。舊任務缺少檔位時仍用 `balanced`。請求傳入未知值會被拒絕。伺服器將選擇寫入任務的 `params`，並在回執、詳細資料和歌曲生成歷史中回傳檔位。重複送出會傳回既有任務。個別重試（`retry_of`）、批次重試和按參數復刻都沿用原檔位。

Only the interactive mock worker’s delay changes. The wait estimate still refers to queue dispatch. No provider key is needed. The progress stages, one-shot failure, cancellation and refund rules stay the same. If submission itself fails, the panel retains the selection for a manual retry.

档位只影响交互式模拟 worker 的处理延时。预计等待时间仍指排队到调度的时间。无需供应商密钥。进度阶段、单次模拟失败、取消和退款规则不变。若提交本身失败，面板会保留选择，方便手动重提。

檔位只影響互動式模擬 worker 的處理延遲。預計等候時間仍指排隊到排程執行的時間。無需供應商金鑰。進度階段、單次模擬失敗、取消和退款規則維持不變。若送出失敗，面板會保留選擇，方便手動重送。

<a id="s36"></a>

### S36 · Duplicate a provider profile / 复制供应商配置 / 複製供應商設定

In **Music preview**, select a profile and click **Duplicate profile**. The new copy is saved to your account and selected for the next preview. Copying **Fast** gives **Fast (copy)**, then **Fast (copy 2)**, even when you copy the first copy. Each copy keeps the same simulated processing time. No keys are copied or required. On a shared browser, each account remembers its own selection. If the confirmation is lost, you can still change profiles and click **Reload copies**. This checks what was saved without creating another copy or changing your selection.

在「音乐试听」中选中一个档位，点击「复制配置」。副本会保存到当前账户并自动选中，供下次试听使用。复制「快速」会得到「快速（副本）」，再复制原档位或该副本都会得到「快速（副本 2）」。副本保留原模拟处理耗时，无需密钥，也不会复制密钥。共用浏览器时，各账户分别记住上次的选择。如果未收到确认，改选档位后仍可点击「重新加载副本」查看保存结果。此操作不会创建新副本或改变当前选择。

在「音樂試聽」中選取一個檔位，按「複製設定」。副本會儲存至目前帳號並自動選取，供下次試聽使用。複製「快速」會得到「快速（副本）」，再次複製原檔位或該副本都會得到「快速（副本 2）」。副本保留原模擬處理耗時，無需金鑰，也不會複製金鑰。共用瀏覽器時，各帳號會分別記住上次的選擇。如果未收到確認，改選檔位後仍可按「重新載入副本」查看儲存結果。此操作不會建立新副本或變更目前的選擇。

Both endpoints require workspace authentication. `GET /api/provider-profiles/copies` lists the current account’s copies. `POST /api/provider-profiles/duplicate` accepts only `provider_profile` and an optional positive `provider_profile_copy` identifying an existing copy. The server returns 201 with the tier, new number and English name. Unknown fields return 400. A missing source in the current account returns 404.

两个接口均需工作区身份验证。`GET /api/provider-profiles/copies` 列出当前账户的副本。`POST /api/provider-profiles/duplicate` 仅接受档位 `provider_profile` 和可选的正整数 `provider_profile_copy`，后者用于指定已有副本。创建成功返回 201、档位、新编号和英文名称。未知字段返回 400，当前账户下找不到来源副本时返回 404。

兩個介面均需工作區身分驗證。`GET /api/provider-profiles/copies` 列出目前帳號的副本。`POST /api/provider-profiles/duplicate` 僅接受檔位 `provider_profile` 和選填的正整數 `provider_profile_copy`，後者用於指定現有副本。建立成功回傳 201、檔位、新編號和英文名稱。未知欄位回傳 400，目前帳號下找不到來源副本時回傳 404。

Migration `0019_provider_profile_copies.sql` stores only the account, tier and number. The server allocates numbers per account and tier under a row lock. The browser localizes names and confirms saved copies against the account list. If loading fails, use **Reload copies** or generate with a built-in profile. Copying costs no credits. Jobs retain the original tier and copy number in history, retries and replays.

迁移 `0019_provider_profile_copies.sql` 仅存储账户、档位和编号。服务端在行锁保护下按账户和档位分配编号。浏览器按界面语言显示名称，并通过账户列表确认上次选择的副本。加载失败时，可点击「重新加载副本」或使用内置档位生成。复制不消耗积分，历史、重试与复刻保留原任务的档位和副本编号。

遷移 `0019_provider_profile_copies.sql` 僅儲存帳號、檔位和編號。伺服器在資料列鎖定期間按帳號和檔位分配編號。瀏覽器依介面語言顯示名稱，並透過帳號清單確認上次選取的副本。載入失敗時，可按「重新載入副本」或使用內建檔位生成。複製不消耗積分，歷史、重試與復刻保留原任務的檔位和副本編號。

The browser stores selections by account. Only built-in profiles carry over from the old shared preference. The browser submits a saved copy number only after the current account’s list confirms it. **Reload copies** sends a GET and never repeats the POST. A selection you make while a request is pending takes priority. The preview defaults to English (`en`) and supports Simplified Chinese (`zh`) and Traditional Chinese (`zh-TW`, also recognized as `zh-Hant`).

浏览器按账户保存选择，只从旧版共享偏好中沿用内置档位。仅在当前账户的列表确认后，浏览器才提交本地保存的副本编号。「重新加载副本」只发送 GET，不会重发 POST。请求期间手动改选的档位优先。试听界面默认使用英文（`en`），支持简体中文（`zh`）和繁体中文（`zh-TW`，兼容 `zh-Hant`）。

瀏覽器依帳號儲存選擇，僅從舊版共用偏好沿用內建檔位。只有在目前帳號的清單確認後，瀏覽器才會送出本機儲存的副本編號。「重新載入副本」只傳送 GET，不會重送 POST。請求期間手動改選的檔位優先。試聽介面預設使用英文（`en`），支援簡體中文（`zh`）和繁體中文（`zh-TW`，相容於 `zh-Hant`）。

<a id="s37"></a>

### S37 · Rename a profile copy / 重命名档位副本 / 重新命名檔位副本

In **Music preview**, select a copy from your account and click **Rename copy**. Built-in profiles have fixed names. Enter a name and click **Save name** or press Enter. Press Esc to cancel. After trimming leading and trailing whitespace, the name must fit on one line and contain 1–40 Unicode code points. Names are case-sensitive and must be unique across all tiers in your account. The new name applies to future previews. Submitted tasks, history, retries and replays keep the original label. Renaming costs no credits and leaves simulated processing time unchanged. If you miss the confirmation, click **Reload copies** to check the result without submitting again.

在「音乐试听」中选中当前账户的副本，点击「重命名副本」。内置档位名称固定。输入名称后点击「保存名称」或按回车，按 Esc 可取消。去除首尾空白后，名称须为单行，长度为 1～40 个 Unicode 码点。名称区分大小写，同一账户下不同档位的副本也不能重名。新名称用于今后提交的试听。已提交的任务、历史记录、重试和复刻保留原名称。改名不消耗积分，也不改变模拟处理耗时。未收到确认时，点击「重新加载副本」即可查看结果，无需再次提交。

在「音樂試聽」中選取目前帳號的副本，按「重新命名副本」。內建檔位名稱固定。輸入名稱後按「儲存名稱」或 Enter，按 Esc 可取消。去除首尾空白後，名稱須為單行，長度為 1～40 個 Unicode 碼點。名稱區分大小寫，同一帳號下不同檔位的副本也不能同名。新名稱用於日後送出的試聽。已送出的任務、歷史紀錄、重試和復刻保留原名稱。改名不消耗積分，也不影響模擬處理時間。未收到確認時，按「重新載入副本」即可查看結果，無須再次送出。

English (`en`) is the default. Simplified Chinese (`zh`) and Traditional Chinese (`zh-TW`, also `zh-Hant`) localize the controls and automatic labels. A custom name stays as entered in every language. Built-in names and automatic copy labels in all three languages are reserved.

界面默认英文（`en`），也支持简体中文（`zh`）和繁体中文（`zh-TW`，兼容 `zh-Hant`）。切换语言时，按钮和自动名称随之切换，自定义名称保持原文。三种语言的内置档位名和自动副本名均为保留名称。

介面預設英文（`en`），也支援簡體中文（`zh`）和繁體中文（`zh-TW`，相容於 `zh-Hant`）。切換語言時，按鈕和自動名稱隨之切換，自訂名稱保留原文。三種語言的內建檔位名稱和自動副本名稱均為保留名稱。

`POST /api/provider-profiles/rename` uses the signed-in account. Send only the tier, positive copy number and new name. The example below returns 200 with the trimmed name. Repeating the same rename is safe.

`POST /api/provider-profiles/rename` 从登录会话确定账户。请求仅包含档位、正整数副本编号和新名称。下例返回 200 和去除首尾空白后的名称。可为同一副本重复保存同名。

`POST /api/provider-profiles/rename` 由登入工作階段決定帳號。請求僅包含檔位、正整數副本編號和新名稱。下例回傳 200 和去除首尾空白後的名稱。可為同一副本重複儲存相同名稱。

```http
POST /api/provider-profiles/rename
Content-Type: application/json

{"provider_profile":"fast","provider_profile_copy":1,"name":"  Night 🎧  "}
```

```json
{"provider_profile":"fast","provider_profile_copy":1,"name":"Night 🎧","renamed":true}
```

| HTTP | English | 简体中文 | 繁體中文 |
| --- | --- | --- | --- |
| 400 | Invalid fields, number or name | 字段、编号或名称无效 | 欄位、編號或名稱無效 |
| 401 | Sign-in required | 需要登录 | 需要登入 |
| 404 | Copy absent from this account | 当前账户下无此副本 | 目前帳號下無此副本 |
| 409 `profile_name_taken` | Duplicate or reserved name | 名称重复或为保留名称 | 名稱重複或為保留名稱 |

Migration `0020_provider_profile_names.sql` adds nullable `custom_name` and a unique index on `(user_id, custom_name)`. Older copies keep their numbered labels. `GET /api/provider-profiles/copies` includes `renamed: true` only for custom names. Clients send only the tier and number to identify a copy when duplicating or generating. A new copy gets the next automatic label. The server saves the current custom name as `provider_profile_name` when submitting a new preview. Older jobs without this field keep their automatic labels.

迁移 `0020_provider_profile_names.sql` 新增可空的 `custom_name` 和 `(user_id, custom_name)` 唯一索引。旧副本保留自动编号。`GET /api/provider-profiles/copies` 仅为自定义名称返回 `renamed: true`。复制和生成时，客户端仅用档位和编号标识副本。新副本按顺序自动命名。服务端提交新试听时将当前自定义名称写入 `provider_profile_name`，没有此字段的旧任务仍显示自动名称。

遷移 `0020_provider_profile_names.sql` 新增可為空值的 `custom_name` 和 `(user_id, custom_name)` 唯一索引。舊副本保留自動編號。`GET /api/provider-profiles/copies` 僅為自訂名稱回傳 `renamed: true`。複製和生成時，用戶端僅用檔位和編號識別副本。新副本依序自動命名。伺服器提交新試聽時將目前的自訂名稱寫入 `provider_profile_name`，沒有此欄位的舊任務仍顯示自動名稱。

If a rename goes unconfirmed, **Reload copies** stays available even after you rename another copy. Each click sends one GET and never repeats the POST. A failed or invalid response leaves the last confirmed names visible. A successful reload preserves your current selection if that copy still exists.

如果未收到改名确认，即使随后成功重命名了另一个副本，仍可点击「重新加载副本」。每次点击只发一次 GET，不重发 POST。请求失败或列表无效时，界面保留上次确认的名称。重新加载成功后，只要当前选中的副本仍在，就会保留选择。

如果未收到重新命名的確認，即使之後成功重新命名了另一個副本，仍可按「重新載入副本」。每次只送出一次 GET，不重送 POST。請求失敗或清單無效時，介面保留上次確認的名稱。重新載入成功後，只要目前選取的副本仍在，就會保留選擇。

<a id="s38"></a>

### S38 · Delete a profile copy / 删除档位副本 / 刪除檔位副本

In **Music preview**, select a copy you own and click **Delete copy**. Check the name, then choose **Confirm deletion** or **Cancel**. Deletion permanently removes the copy from the list and picker. If it was still selected, the picker returns to the matching built-in profile. Any later selection takes priority. Submitted jobs, history, retries and replays keep the original profile and name. If the result is unclear, click **Reload copies** to check the list without repeating the deletion.

在「音乐试听」中选中当前账户的副本，点击「删除副本」。核对名称后点击「确认删除」或「取消」。删除后无法恢复，副本会从列表和选择器中消失。若删除时仍选中该副本，选择器会回退到对应的内置档位。若已切换档位，则保留新选择。已提交任务、历史、重试和复刻保留原档位和名称。若结果不明确，点击「重新加载副本」只会读取列表，不会再次删除。

在「音樂試聽」中選取目前帳號的副本，按「刪除副本」。核對名稱後按「確認刪除」或「取消」。刪除後無法復原，副本會從清單和選擇器中消失。若刪除時仍選取該副本，選擇器會回到對應的內建檔位。若已切換檔位，則保留新選擇。已提交的任務、歷史紀錄、重試和復刻保留原檔位和名稱。若結果不明確，按「重新載入副本」只會讀取清單，不會再次刪除。

English (`en`) is the default. Simplified Chinese (`zh`) and Traditional Chinese (`zh-TW`, also `zh-Hant`) translate the controls and automatic names. Custom names stay as entered. Selecting another profile closes the confirmation. A response that arrives later preserves the new selection.

界面默认英文（`en`），支持简体中文（`zh`）和繁体中文（`zh-TW`，兼容 `zh-Hant`）。控件和自动名称随语言切换，自定义名称保留原文。切换档位会关闭确认提示。若已发送删除请求，随后收到的回执会保留新选择。

介面預設英文（`en`），支援簡體中文（`zh`）和繁體中文（`zh-TW`，相容於 `zh-Hant`）。控制項和自動名稱會隨語言切換，自訂名稱保留原文。切換檔位會關閉確認提示。若已送出刪除請求，之後收到的回覆會保留新選擇。

`POST /api/provider-profiles/delete` uses the signed-in account. Send only the tier and a positive integer copy number. Built-in profiles have no copy number. A 200 response confirms the exact reference and `deleted: true`.

`POST /api/provider-profiles/delete` 从登录会话确定账户。请求仅包含档位和正整数副本编号。内置档位没有副本编号。200 回执须包含相同档位、编号和 `deleted: true`。

`POST /api/provider-profiles/delete` 由登入工作階段決定帳號。請求僅包含檔位和正整數副本編號。內建檔位沒有副本編號。200 回覆須包含相同檔位、編號和 `deleted: true`。

```http
POST /api/provider-profiles/delete
Content-Type: application/json

{"provider_profile":"fast","provider_profile_copy":1}
```

```json
{"provider_profile":"fast","provider_profile_copy":1,"deleted":true}
```

| HTTP | English | 简体中文 | 繁體中文 |
| --- | --- | --- | --- |
| 400 `invalid_request` | Invalid tier, missing or invalid number, or extra fields | 档位无效、编号缺失或无效、包含额外字段 | 檔位無效、編號缺少或無效、包含額外欄位 |
| 401 `unauthorized` | Sign-in required | 需要登录 | 需要登入 |
| 404 `profile_copy_not_found` | Missing, already deleted or outside this account | 副本不存在、已删除或不属于本账户 | 副本不存在、已刪除或不屬於此帳號 |

Only a 404 with `profile_copy_not_found` identifies a missing copy. A generic 404 or a 202 leaves the result unconfirmed. Only a complete 200 list can reconcile the selection. A 206 response cannot establish that a copy is absent. Switching accounts dismisses any pending confirmation. Automatic fallback preserves a newer preference saved in another tab.

仅当 404 带有 `profile_copy_not_found` 时，界面才提示副本不存在。普通 404 或 202 表示结果未确认。重新加载时，只有完整的 200 列表能确认当前选择，不能根据 206 部分响应判定副本已删除。切换账户会关闭原确认框。自动回退不会覆盖其他标签页刚保存的新选择。

僅當 404 帶有 `profile_copy_not_found` 時，介面才提示副本不存在。一般 404 或 202 表示結果尚未確認。重新載入時，只有完整的 200 清單能確認目前選擇，不能根據 206 部分回覆判定副本已刪除。切換帳號會關閉原確認框。自動切換至內建檔位時，會保留其他分頁剛儲存的新選擇。

While deletion is pending or unconfirmed, you can use another profile for new previews. Retries and replays stay available. If the response is lost or mismatched, each **Reload copies** click sends one `GET /api/provider-profiles`. An invalid list leaves the last confirmed choices in place. The client never resends the deletion, even after session renewal. If the copy still exists, deleting it requires a new confirmation.

删除结果未确认前，可选择其他档位生成新试听，重试和复刻仍可使用。回执丢失或不匹配时，每次点击「重新加载副本」只发送一次 `GET /api/provider-profiles`。列表无效时保留上次确认的选项。即使登录会话已刷新，客户端也不会自动重发删除请求。若副本仍在，须重新确认才能删除。

刪除結果尚未確認時，可選擇其他檔位產生新試聽，重試和復刻仍可使用。回覆遺失或不符時，每次按「重新載入副本」只送出一次 `GET /api/provider-profiles`。清單無效時保留上次確認的選項。即使登入工作階段已更新，用戶端也不會自動重送刪除請求。若副本仍在，須重新確認才能刪除。

Migration `0021_provider_profile_counters.sql` initializes the last number for each account and tier from existing copies. Deleting a row frees its name and permanently retires its number. New submissions check the live copy. Existing jobs read the tier, number and name from their saved parameters.

迁移 `0021_provider_profile_counters.sql` 用现有副本的最大编号初始化各账户、各档位的计数器。删除记录后名称可复用，编号不再分配。新提交须核实副本仍存在。既有任务从已保存的参数读取档位、编号和名称。

遷移 `0021_provider_profile_counters.sql` 用現有副本的最大編號初始化各帳號、各檔位的計數器。刪除紀錄後名稱可重用，編號不再分配。新提交須確認副本仍存在。既有任務從已儲存的參數讀取檔位、編號和名稱。

<a id="s40"></a>

### S40 · Default provider profile / 默认供应商档位 / 預設供應商檔位

In **Music preview**, select a built-in profile or one of your copies and choose **Set as default**. A **Default** badge marks the only default for your account. Setting another profile as default moves the badge. New previews start with your default selected. You can still choose a different profile for the current preview. Deleting the default copy clears the default and selects its built-in tier. Without a default, the browser restores your previous choice or starts with **Balanced**.

在「音乐试听」中选中内置档位或自己的副本，点击「设为默认档位」。列表用「默认」标记当前账号唯一的默认项。改设其他档位会移走旧标记。打开新试听时优先选中默认档位，你仍可为本次试听手动改选。删除默认副本会清空默认设置，当前选择回到对应内置档位。没有默认时，网页沿用浏览器记住的选择，首次使用选中「均衡」。

在「音樂試聽」中選取內建檔位或自己的副本，按「設為預設檔位」。每個帳號只會有一個「預設」標記。新試聽會優先選取預設檔位，仍可手動改選。刪除預設副本會清除設定，並選取對應的內建檔位。未設定時，網頁會沿用瀏覽器記住的選擇，首次使用選取「均衡」。

Both endpoints use the signed-in account. `GET /api/provider-profiles` returns `copies` and an optional `default_profile` in one snapshot. The older `GET /api/provider-profiles/copies` still returns an array. Send only the tier and, for a copy, its positive number. Setting the same default twice is safe.

两个接口都使用登录账号。`GET /api/provider-profiles` 一次返回副本列表 `copies` 和可选的 `default_profile`。原有 `GET /api/provider-profiles/copies` 仍返回数组。设置默认时只提交档位，选用副本时加上正整数编号。重复设置同一档位结果不变。

兩個介面都使用登入帳號。`GET /api/provider-profiles` 一次回傳副本清單 `copies` 和選填的 `default_profile`。原有 `GET /api/provider-profiles/copies` 仍回傳陣列。設定預設時只送出檔位，選用副本時加上正整數編號。重複設定同一檔位結果不變。

```http
POST /api/provider-profiles/default
Content-Type: application/json

{"provider_profile":"fast","provider_profile_copy":1}
```

| HTTP | English | 简体中文 | 繁體中文 |
| --- | --- | --- | --- |
| 200 | Saved tier and optional copy number | 已保存的档位和可选的副本编号 | 已儲存的檔位和選填的副本編號 |
| 400 `invalid_request` | Invalid tier, number or extra field | 档位、编号无效或有多余字段 | 檔位、編號無效或有多餘欄位 |
| 401 `unauthorized` | Sign-in required | 需要登录 | 需要登入 |
| 404 `profile_copy_not_found` | Copy unavailable in this account | 当前账号下找不到该副本 | 目前帳號下找不到該副本 |

Migration `0022_provider_profile_defaults.sql` starts existing accounts without a default. Renaming a copy preserves its reference. Duplicating it leaves the original default in place. New previews snapshot the selected name. Changing or deleting the default leaves submitted jobs, retries and replays intact.

迁移 `0022_provider_profile_defaults.sql` 不为旧账号指定默认项。重命名保留默认引用，复制也不会转移默认标记。新试听在提交时保存所选档位名称。改设或删除默认项不影响已提交任务、重试和复刻。

遷移 `0022_provider_profile_defaults.sql` 不為舊帳號指定預設項目。重新命名保留預設參照，複製也不會轉移預設標記。新試聽在送出時儲存所選檔位名稱。變更或刪除預設項目不影響已送出的任務、重試和復刻。

<a id="s41"></a>

### S41 · Generation history filters / 生成历史筛选 / 生成歷史篩選

**Generation history** opens with **All** selected. Each status shows a count for your current song, including zero. Select a status to see matching jobs in the [selected order](#s46). Jobs waiting in a paused queue still count as **Queued**. Choosing **All** removes the status filter and keeps the [search](#s45), [date range](#s51) and [provider and model filters](#s48).

「生成历史」默认选中「全部」。每种状态都显示你在这首歌中的任务数，包括零。选择状态后，符合条件的任务按[所选顺序](#s46)显示。队列暂停时，等待中的任务仍计入「排队中」。选择「全部」会解除状态筛选并保留[搜索词](#s45)、[日期范围](#s51)和[供应商、模型筛选](#s48)。

「生成歷史」預設選取「全部」。每種狀態都會顯示你在這首歌中的任務數，包含零。選取狀態後，符合條件的任務會依[所選順序](#s46)顯示。佇列暫停時，等待中的任務仍計入「排隊中」。選取「全部」會解除狀態篩選並保留[搜尋詞](#s45)、[日期範圍](#s51)和[供應商、模型篩選](#s48)。

The browser uses the signed-in account’s `GET /api/songs/{song_id}/generations` response and applies live progress to the matching job before counting and filtering. Only a complete HTTP 200 response can replace the list. A job waiting to retry returns to **Generating** when a new attempt starts. Switching filters sends no request. Bulk cancellation and retry still cover eligible jobs across all your songs.

浏览器使用当前账号的 `GET /api/songs/{song_id}/generations` 响应，先按任务 ID 合并实时进度，再计数和筛选。只有完整的 HTTP 200 响应才能替换列表。等待重试的任务在下一次尝试开始后才重新计入「生成中」。切换筛选条件不发请求。批量取消和重试仍覆盖当前账号所有歌曲中符合条件的任务。

瀏覽器使用目前帳號的 `GET /api/songs/{song_id}/generations` 回應，先依任務 ID 合併即時進度，再計數及篩選。只有完整的 HTTP 200 回應才能取代清單。等待重試的任務在下一次嘗試開始後才重新計入「生成中」。切換篩選條件不會傳送請求。批次取消和重試仍涵蓋目前帳號所有歌曲中符合條件的任務。

<a id="s42"></a>

### S42 · Search provider profile copies / 搜索供应商档位副本 / 搜尋供應商檔位副本

In **Music preview**, enter part of a name in **Search copies by name**. Search ignores letter case and surrounding whitespace. It matches the displayed name, including automatic names in the current language. **Matching copies** shows matches out of all your copies. The picker distinguishes an empty account from a search with no results. Choose **Clear search** to see all copies in the current sort order.

在「音乐试听」的「按名称搜索副本」中输入部分名称。搜索忽略大小写和首尾空白，按显示名称匹配，包括当前语言下的自动名称。「匹配副本」显示匹配数和副本总数。账号还没有副本时，页面会提示「还没有保存的副本」。已有副本但搜索无结果时，页面会提示「没有匹配的副本」。点击「清空搜索」可按当前排序显示全部副本。

在「音樂試聽」的「依名稱搜尋副本」中輸入部分名稱。搜尋會忽略大小寫和前後空白，依顯示名稱比對，包含目前語言的自動名稱。「符合的副本」顯示符合的數量和副本總數。帳號尚無副本時，畫面會提示「尚未儲存任何副本」。已有副本但搜尋無結果時，畫面會提示「沒有符合的副本」。按「清除搜尋」可依目前排序顯示所有副本。

The browser filters the signed-in account’s `GET /api/provider-profiles` response locally. Switching accounts clears the search. Built-in profiles stay available and never count toward the total. If your default or selected copy doesn’t match, it appears separately under **Outside search results** and is excluded from the match count. Searching sends no requests and leaves the default badge and the profile for your next preview unchanged.

浏览器在本地筛选当前账号的 `GET /api/provider-profiles` 响应，切换账号会清空搜索。内置档位始终可用，不计入总数。默认标记和手动选择保持不变。默认或选中的副本未匹配时会单独显示，不计入匹配数。搜索不发送请求，也不会改变下次试听提交的档位。

瀏覽器在本機篩選目前帳號的 `GET /api/provider-profiles` 回應，切換帳號時會清除搜尋。內建檔位隨時可用，不計入總數。預設標記和手動選擇維持不變。若預設或選取的副本不符合條件，會另外顯示，不計入符合的數量。搜尋不會傳送請求，也不會變更下次試聽使用的檔位。

Counts appear after the first valid HTTP 200 list. If a reload fails, results and counts use the last confirmed list. You can still edit or clear your search, even when you have zero copies. Duplicating a profile requires a valid HTTP 201 response to update the count. Renaming requires a valid HTTP 200 response. After an uncertain result, **Reload copies** reads the list without repeating the change.

首次收到有效的 HTTP 200 列表后才显示计数。重新加载失败时，搜索结果和计数沿用上次确认的列表。即使副本数为零，也能继续搜索和清空关键词。复制档位需收到有效的 HTTP 201 响应，重命名需收到有效的 HTTP 200 响应，才会更新计数。操作结果未确认时，点击「重新加载副本」只会读取列表，不会重复提交。

首次收到有效的 HTTP 200 清單後才顯示計數。重新載入失敗時，搜尋結果和計數沿用上次確認的清單。即使副本數為零，仍可繼續搜尋和清除關鍵字。複製檔位須收到有效的 HTTP 201 回應，重新命名須收到有效的 HTTP 200 回應，才會更新計數。操作結果未確認時，按「重新載入副本」只會讀取清單，不會重複送出。

<a id="s43"></a>

### S43 · Filter profile copies by status / 按状态筛选档位副本 / 依狀態篩選檔位副本

**Filter copies by status** starts on **All**. **Default only** shows the account’s default copy. **Selected only** shows the copy chosen for the next preview. The counts reflect the current name search. If the same copy is both default and selected, each status counts it once and the list shows it once. A built-in default or selection contributes zero copies. **Matching copies** compares the combined result with the full account total.

「按状态筛选副本」初始选中「全部」。「仅默认」显示账号的默认副本，「仅当前已选」显示下次试听选用的副本。各项计数随名称搜索更新。同一个副本既是默认又被选中时，两种状态各计一次，列表只显示一项。默认或已选档位是内置项时，对应的副本数为零。「匹配副本」显示同时满足两项条件的数量和账号副本总数。

「依狀態篩選副本」初始選取「全部」。「僅預設」顯示帳號的預設副本，「僅目前所選」顯示下次試聽選用的副本。各項計數隨名稱搜尋更新。同一個副本既是預設又被選取時，兩種狀態各計一次，清單只顯示一項。預設或所選檔位是內建項目時，對應的副本數為零。「符合的副本」顯示同時符合兩項條件的數量和帳號副本總數。

Zero-count filters stay available. If copies exist but none match, choose **All** to keep the search text or **Clear filters** to show every copy in the current sort order. With **All** active, use **Clear search**. **Outside filtered results** keeps the default and selected copies accessible without counting them as matches. Filtering is local and leaves the submitted profile unchanged. Switching accounts resets both conditions.

计数为零时仍可选择该状态。已有副本但没有匹配项时，选择「全部」保留关键词，或点击「清空筛选」按当前排序显示所有副本。已选「全部」时，使用「清空搜索」。「筛选结果外保留的副本」单列未匹配的默认或已选副本，不计入匹配数。筛选在本地完成，不改变提交档位。切换账号会重置两项条件。

計數為零時仍可選取該狀態。已有副本但沒有符合項目時，選取「全部」保留關鍵字，或按「清除篩選」依目前排序顯示所有副本。已選「全部」時，使用「清除搜尋」。「篩選結果外保留的副本」另外列出未符合條件的預設或所選副本，不計入符合數量。篩選在本機完成，不改變送出的檔位。切換帳號會重設兩項條件。

<a id="s44"></a>

### S44 · Sort provider profile copies / 供应商档位副本排序 / 供應商檔位副本排序

**Sort copies** starts in **Original order**, the order of the last confirmed list. **Name A–Z** compares displayed names in the current language, ignoring case and comparing numbers by value. Ties keep their original order. **Default and selected first** puts the default copy first and the selected copy next. If they coincide, the copy appears once. All other copies keep their original order.

「副本排序」初始为「原顺序」，即最近确认的列表顺序。「名称 A–Z」按当前语言的显示名称排序，忽略大小写，数字按数值比较，相同的项保持原顺序。「默认与已选优先」先列出默认副本，再列出已选副本。两者相同时只显示一次，其余副本保持原顺序。

「副本排序」初始為「原順序」，即最近確認的清單順序。「名稱 A–Z」依目前語言的顯示名稱排序，忽略大小寫，數字依數值比較，相同的項目維持原順序。「預設與所選優先」先列出預設副本，再列出所選副本。兩者相同時只顯示一次，其餘副本維持原順序。

The picker sorts matches and copies outside the results separately. You can switch orders even with no saved copies or no matches. Sorting sends no requests and leaves the counts, built-in profiles, default badge, selection, and submitted profile unchanged. Clearing a search or filters keeps the sort order. Switching accounts resets it.

匹配结果与结果外保留的副本分别排序。账号还没有副本或没有匹配项时也能切换排序。排序不发送请求，不改变计数、内置档位、默认标记、当前选择或提交档位。清空搜索或筛选会保留排序，切换账号会重置排序。

符合條件的副本與結果外保留的副本分別排序。帳號尚無副本或沒有符合項目時也能切換排序。排序不會傳送請求，也不會變更計數、內建檔位、預設標記、目前選擇或送出的檔位。清除搜尋或篩選會保留排序，切換帳號會重設排序。

<a id="s45"></a>

### S45 · Search generation history / 生成历史搜索 / 生成歷史搜尋

In **Generation history**, type part of a title or music prompt. The browser trims surrounding spaces and compares literal text without regard to case. It searches the saved musical direction (title, genre, mood, instruments, vocals and perspective) and any explicit title or prompt text. Each job appears once and shows its first matching field. Lyrics and provider metadata are excluded.

在「生成历史」输入标题或音乐提示词的一部分。浏览器忽略首尾空白和大小写，按字面匹配子串。搜索范围包括保存的音乐方向（标题、曲风、情绪、乐器、演唱和视角）以及单独保存的标题或提示词。每个任务只显示一次，并展示首个命中的字段内容。歌词和供应商元数据不参与搜索。

在「生成歷史」輸入標題或音樂提示詞的一部分。瀏覽器忽略首尾空白和大小寫，依字面比對子字串。搜尋範圍包含儲存的音樂方向（標題、曲風、情緒、樂器、演唱和視角）以及單獨儲存的標題或提示詞。每個任務只顯示一次，並顯示首個符合的欄位內容。歌詞和供應商中繼資料不列入搜尋。

Each status counts jobs matching the search, [date range](#s51) and [provider and model filters](#s48). **Matching jobs** shows the visible count and this song’s total for the current account. Messages distinguish an empty history, no keyword matches and matches in other statuses only. **Clear history search** keeps the other filters. Switching languages preserves all choices. Switching accounts resets them. Search runs locally on the latest confirmed history and live progress. It sends no requests and leaves simulation, polling and bulk actions unchanged.

各状态统计符合关键词、[日期范围](#s51)和[供应商、模型筛选](#s48)的任务。「匹配任务」显示可见数与当前账号在这首歌中的任务总数。历史为空、关键词无匹配、仅其他状态有匹配时分别提示。「清空历史搜索」保留其他筛选条件，切换语言保留所有条件，切换账号重置所有条件。搜索在本地使用最近确认的历史和实时进度，不发送请求，不影响模拟生成、轮询或批量操作。

各狀態統計符合搜尋詞、[日期範圍](#s51)和[供應商、模型篩選](#s48)的任務。「符合的任務」顯示可見數與目前帳號在這首歌中的任務總數。歷史為空、搜尋詞沒有符合項目、僅其他狀態有符合項目時分別提示。「清除歷史搜尋」保留其他篩選條件，切換語言保留所有條件，切換帳號重設所有條件。搜尋在本機使用最近確認的歷史和即時進度，不會傳送請求，也不會影響模擬生成、輪詢或批次操作。

<a id="s46"></a>

### S46 · Sort generation history / 生成历史排序 / 生成歷史排序

In **Sort history**, **Newest first** keeps the server’s order by default. **Oldest first** uses creation time. **Title A–Z** compares titles in the current language, ignores case and puts “Track 2” before “Track 10”. The browser uses the first nonblank text title from `params.title` or `params.direction.title`. Untitled jobs appear last in title order. Ties keep their server order.

「历史排序」默认选中「最新优先」，沿用服务端顺序。「最早优先」按创建时间升序排列。「标题 A–Z」按当前语言比较标题，忽略大小写，「曲目 2」排在「曲目 10」前。浏览器依次从 `params.title` 和 `params.direction.title` 取第一个非空白文本标题。按标题排序时，无标题的任务排在末尾。时间或标题相同时保留服务端顺序。

「歷史排序」預設選取「最新優先」，沿用伺服器順序。「最早優先」依建立時間遞增排列。「標題 A–Z」依目前語言比較標題，忽略大小寫，「曲目 2」排在「曲目 10」前。瀏覽器依序從 `params.title` 和 `params.direction.title` 取第一個非空白文字標題。依標題排序時，沒有標題的任務排在最後。時間或標題相同時保留伺服器順序。

Sorting applies only to jobs visible after [status filtering](#s41), [search](#s45), [date filtering](#s51) and [provider and model filtering](#s48). Counts, empty and no-match messages, queue positions and bulk actions stay the same. Changes to filters, language and live progress keep the selected sort. Switching accounts restores **Newest first**. The browser sorts locally without extra requests or changes to polling or no-key simulation.

排序只影响[状态筛选](#s41)、[搜索](#s45)、[日期筛选](#s51)和[供应商、模型筛选](#s48)后可见的任务。各项计数、历史为空或无匹配时的提示、队列位置和批量操作范围均不变。更改筛选、清空搜索、切换语言或更新进度时保留排序。切换账号后恢复「最新优先」。排序在浏览器本地完成，不增加请求，也不影响轮询或无密钥模拟生成。

排序只影響[狀態篩選](#s41)、[搜尋](#s45)、[日期篩選](#s51)和[供應商、模型篩選](#s48)後可見的任務。各項計數、歷史為空或沒有符合項目時的提示、佇列位置和批次操作範圍均不變。變更篩選、清除搜尋、切換語言或更新進度時保留排序。切換帳號後恢復「最新優先」。排序在瀏覽器本機完成，不會增加請求，也不影響輪詢或無金鑰模擬生成。

<a id="s47"></a>

### S47 · Copy visible generation history as JSON / 将可见生成历史复制为 JSON / 將可見生成歷史複製為 JSON

In **Generation history**, choose a [status](#s41), enter a [search term](#s45), filter by [date](#s51), [provider or model](#s48) or change the [sort order](#s46). **Copy JSON** copies only the rows visible when you click, in the order shown. The browser reports the count after the write succeeds. An empty history or a search or filter with no matches leaves the clipboard unchanged. If copying fails, check clipboard permissions and try again.

在「生成历史」中选择[状态](#s41)、输入[搜索词](#s45)、按[日期](#s51)、[供应商或模型](#s48)筛选或调整[排序](#s46)。「复制 JSON」只按点击时的显示顺序复制可见记录，写入成功后显示复制条数。历史为空、搜索或筛选无匹配时会提示，剪贴板内容保持不变。复制失败时，请检查剪贴板权限后重试。

在「生成歷史」中選擇[狀態](#s41)、輸入[搜尋詞](#s45)、依[日期](#s51)、[供應商或模型](#s48)篩選或調整[排序](#s46)。「複製 JSON」只依點選當下的顯示順序複製可見紀錄，寫入成功後顯示複製筆數。歷史為空、搜尋或篩選沒有符合項目時會顯示提示，剪貼簿內容維持不變。複製失敗時，請檢查剪貼簿權限後重試。

| JSON field / 字段 / 欄位 | English | 简体中文 | 繁體中文 |
| --- | --- | --- | --- |
| `title` | Same title as title sorting, or `""` if missing | 沿用标题排序取值，缺失时为 `""` | 沿用標題排序取值，缺少時為 `""` |
| `status` | Current status code, including live progress | 当前状态码，包含实时进度更新 | 目前狀態碼，包含即時進度更新 |
| `provider` | `params.provider`, or `mock` for simulations without a key or provider | 取 `params.provider`，模拟任务无密钥或缺少供应商时用 `mock` | 取 `params.provider`，模擬任務無金鑰或缺少供應商時用 `mock` |
| `model` | `params.route_model`, then `params.model` | 依次取 `params.route_model`、`params.model` | 依序取 `params.route_model`、`params.model` |
| `created_at` | Original timestamp with its offset and precision | 保留原始时间戳的时区偏移和精度 | 保留原始時間戳記的時區偏移和精度 |

The JSON array omits unavailable provider and model fields, prompts and lyrics. Copying runs locally without submitting jobs or contacting a provider. Changing accounts or the visible results clears feedback from the previous view.

JSON 数组省略不可用的供应商和模型字段，也不包含提示词或歌词。复制在本地完成，不会提交任务或请求供应商。切换账号或改变可见结果后，旧视图的复制提示会清除。

JSON 陣列省略無法取得的供應商和模型欄位，也不包含提示詞或歌詞。複製在本機完成，不會送出任務或連線到供應商。切換帳號或變更可見結果後，舊畫面的複製提示會清除。

<a id="s48"></a>

### S48 · Filter generation history by provider and model / 按供应商和模型筛选生成历史 / 依供應商和模型篩選生成歷史

**Provider** and **Model** use the current account’s confirmed history for this song. They share the [JSON field rules](#s47). The browser trims values, ignores blank or non-text fields and matches names exactly. Simulations without a key appear under `mock`. Jobs missing a value still count toward **All providers** or **All models**.

「供应商」和「模型」取自当前账号在这首歌中已确认的历史记录，沿用[复制 JSON 的字段规则](#s47)。浏览器去除首尾空白，忽略空值和非文本字段，按名称精确匹配。无密钥模拟任务归入 `mock`。缺少某项值的任务仍计入对应的「全部供应商」或「全部模型」。

「供應商」和「模型」取自目前帳號在這首歌中已確認的歷史紀錄，沿用[複製 JSON 的欄位規則](#s47)。瀏覽器移除首尾空白，忽略空值和非文字欄位，依名稱精確比對。無金鑰模擬任務歸入 `mock`。缺少某項值的任務仍計入對應的「全部供應商」或「全部模型」。

Each count keeps the search and all other filters, including the [date range](#s51). For example, choose **Failed** and `mock` to see how many failed simulations used each model. Counts follow live progress. A selected value stays visible at zero. Choose **All providers** or **All models** to clear just that filter. **Clear history filters** clears the search, status, date range, provider and model while keeping the sort order. Switching languages preserves these choices. Switching accounts resets them. Filtering runs locally and leaves polling and bulk actions unchanged.

每项计数都考虑搜索词和其余筛选条件，包括[日期范围](#s51)。例如，选择「失败」和 `mock` 可查看各模型的模拟失败任务数。计数随进度更新，已选值即使变为零条也会保留。选择「全部供应商」或「全部模型」可单独解除该项筛选。「清除历史筛选」会清空搜索并重置状态、日期范围、供应商和模型，保留排序。切换语言保留选择，切换账号全部重置。筛选在本地完成，不影响轮询和批量操作。

每項計數都會考慮搜尋詞和其餘篩選條件，包括[日期範圍](#s51)。例如，選取「失敗」和 `mock` 可查看各模型的模擬失敗任務數。計數隨進度更新，已選值即使變為零筆也會保留。選取「全部供應商」或「全部模型」可單獨解除該項篩選。「清除歷史篩選」會清空搜尋並重設狀態、日期範圍、供應商和模型，保留排序。切換語言保留選擇，切換帳號全部重設。篩選在本機完成，不影響輪詢和批次操作。

<a id="s49"></a>

### S49 · Copy visible generation history as Markdown / 将可见生成历史复制为 Markdown / 將可見生成歷史複製為 Markdown

**Copy Markdown** uses the same visible projection as [Copy JSON](#s47). It copies only rows that match the current status, search, [date](#s51), provider and model filters, in the current sort order. Each top-level Markdown list item contains `title`, `status`, `provider` when available, `model` when available, and the original `created_at` timestamp. `status` comes from the live row displayed at click time. Prompts, lyrics and other captured parameters are excluded.

「复制 Markdown」沿用[复制 JSON](#s47)的可见字段投影，只复制当前状态、搜索、[日期](#s51)、供应商和模型筛选及排序后的记录。每条 Markdown 顶层清单包含 `title`、`status`、可用时的 `provider` 和 `model`，以及原始 `created_at` 时间戳。`status` 取点击时页面显示的实时行状态，不包含提示词、歌词或其他已捕获参数。

「複製 Markdown」沿用[複製 JSON](#s47)的可見欄位投影，只複製目前狀態、搜尋、[日期](#s51)、供應商和模型篩選及排序後的紀錄。每筆 Markdown 頂層清單包含 `title`、`status`、可用時的 `provider` 和 `model`，以及原始 `created_at` 時間戳記。`status` 取點選當下頁面顯示的即時列狀態，不包含提示詞、歌詞或其他已擷取參數。

Values escape Markdown punctuation and encode line breaks as the two characters `\\n`, so user text cannot create headings, links, nested rows or additional list items. Unavailable provider and model fields follow JSON omission rules. Empty history and zero matches show a localized no-content message and do not call the clipboard. Copying is local and never submits a job. Repeated clicks are serialized, and a late success or failure is discarded when the visible rows or account changes.

值会转义 Markdown 标点，并把换行编码为两个字符 `\\n`，因此用户文本不会创建标题、链接、嵌套行或额外清单项。不可用的供应商和模型字段沿用 JSON 的省略规则。历史为空或零匹配时显示本地化的无内容提示，不调用剪贴板。复制在本地完成，不会提交任务。重复点击会串行处理，切换可见记录或账号后，迟到的成功或失败会丢弃。

值會轉義 Markdown 標點，並把換行編碼為兩個字元 `\\n`，因此使用者文字不會建立標題、連結、巢狀列或額外清單項目。無法取得的供應商和模型欄位沿用 JSON 的省略規則。歷史為空或零符合時顯示本地化的無內容提示，不會呼叫剪貼簿。複製在本機完成，不會提交任務。重複點選會串行處理，切換可見紀錄或帳號後，遲到的成功或失敗會丟棄。

<a id="s50"></a>

### S50 · Copy visible generation history as TSV / 将可见生成历史复制为 TSV / 將可見生成歷史複製為 TSV

**Copy TSV** copies the same jobs as [Copy JSON](#s47) and [Copy Markdown](#s49). Status, search, [date](#s51), provider and model filters all apply. The five tab-separated headers are `title`, `status`, `provider`, `model` and `created_at`, in that order. Each visible job follows on its own line in [display order](#s46). The status is the live value at click time, such as `running`. The original timestamp keeps its precision and time zone offset. Prompts, lyrics and other parameters stay out of the clipboard.

「复制 TSV」与[复制 JSON](#s47) 和[复制 Markdown](#s49) 使用同一批可见任务，同时应用状态、关键词、[日期](#s51)、供应商和模型筛选。首行表头依次为 `title`、`status`、`provider`、`model` 和 `created_at`，用制表符分隔。之后按[显示顺序](#s46)每条任务占一行。状态取点击时的实时值，如 `running`。原始创建时间保留精度和时区偏移。提示词、歌词及其他参数不会写入剪贴板。

「複製 TSV」與[複製 JSON](#s47) 和[複製 Markdown](#s49) 使用同一批可見任務，同時套用狀態、關鍵字、[日期](#s51)、供應商和模型篩選。首列表頭依序為 `title`、`status`、`provider`、`model` 和 `created_at`，以定位字元分隔。之後依[顯示順序](#s46)每筆任務占一列。狀態採用點選當下的即時值，例如 `running`。原始建立時間保留精度和時區偏移。提示詞、歌詞及其他參數不會寫入剪貼簿。

Missing values leave cells blank. Each embedded tab or line break (CRLF, CR or LF) becomes one space. An empty history or zero matches shows “Nothing to copy. Clipboard unchanged.” and skips the entire write, including the header. The success count excludes the header. Repeated clicks during a write have no effect. Changing filters, sort order, exported values or accounts clears feedback and discards late success or failure messages.

缺失值留空。字段内每个制表符或换行（CRLF、CR 或 LF）替换为一个空格。历史为空或没有匹配项时，页面提示「没有可复制的记录，剪贴板未更改。」此时连表头也不会写入。成功条数不含表头。写入期间重复点击无效。筛选条件、排序、导出值或账号变化后，旧反馈会清除，迟到的成功或失败消息不会显示。

缺少的值留空。欄位內每個定位字元或換行（CRLF、CR 或 LF）替換為一個空格。歷史為空或沒有符合的任務時，頁面提示「沒有可複製的紀錄，剪貼簿未變更。」此時連表頭也不會寫入。成功筆數不含表頭。寫入期間重複點選無效。篩選條件、排序、匯出值或帳號變更後，會清除舊提示，遲到的成功或失敗訊息不會顯示。

<a id="s51"></a>

### S51 · Filter generation history by creation date / 按创建时间筛选生成历史 / 依建立時間篩選生成歷史

**Creation date (local time)** uses the browser’s calendar. Both recent ranges include today. For example, on March 10, **Last 7 days** starts at local midnight on March 4. The dates update at midnight even when the queue is idle. Daylight saving changes do not shift the boundaries.

「创建时间（本地日期）」按浏览器所在时区的自然日筛选。近 7 天和近 30 天都包含今天。例如，3 月 10 日查看「近 7 天」时，起点是本地时间 3 月 4 日零点。即使队列空闲，页面也会在午夜更新日期范围。夏令时切换不改变日期边界。

「建立時間（本機日期）」依瀏覽器所在時區的日曆日期篩選。近 7 天和近 30 天都包含今天。例如，3 月 10 日查看「近 7 天」時，起點是本機時間 3 月 4 日零時。即使佇列閒置，頁面也會在午夜更新日期範圍。日光節約時間切換不會改變日期邊界。

| English | 简体中文 | 繁體中文 |
| --- | --- | --- |
| **All dates** (default) removes only the date filter. | 「全部日期」（默认）只解除日期限制。 | 「全部日期」（預設）只解除日期限制。 |
| **Today** covers today up to, but excluding, tomorrow’s midnight. | 「今天」从今天零点起，到明天零点前。 | 「今天」從今天零時起，到明天零時前。 |
| **Last 7 days** includes today and the preceding 6 days. | 「近 7 天」包含今天及之前 6 天。 | 「近 7 天」包含今天及之前 6 天。 |
| **Last 30 days** includes today and the preceding 29 days. | 「近 30 天」包含今天及之前 29 天。 | 「近 30 天」包含今天及之前 29 天。 |
| **Older** covers jobs before the start of the last 30 days. | 「更早」只含近 30 天起点之前的任务。 | 「更早」只含近 30 天起點之前的任務。 |

Each count shows how many jobs you would see by changing just that choice. For example, search for a title and select **Failed** and **Today** to see how many failures each provider had today. Date ranges overlap. If nothing matches, choose **All dates** or **Clear history filters**. Clearing all filters clears the search and keeps the sort order. Switching languages preserves the choices. Switching accounts resets them.

每项数字表示只切换该项后可见的任务数。例如，搜索标题并选择「失败」和「今天」，即可看到每家供应商今天匹配的失败任务数。各日期范围有重叠。没有匹配任务时，可选「全部日期」或点击「清除历史筛选」。后者同时清空搜索并保留排序。切换语言保留选择，切换账号重置选择。

每項數字表示只切換該項後可見的任務數。例如，搜尋標題並選取「失敗」和「今天」，即可看到每家供應商今天符合條件的失敗任務數。各日期範圍有重疊。沒有符合的任務時，可選取「全部日期」或點選「清除歷史篩選」。後者同時清除搜尋並保留排序。切換語言保留選擇，切換帳號重設選擇。

The browser converts each RFC 3339 `created_at` to local time. Future dates appear only under **All dates**. An invalid timestamp triggers the history load error and leaves the last confirmed list intact. Filtering sends no requests and leaves polling and bulk actions unchanged. [JSON](#s47), [Markdown lists](#s49), [Markdown tables](#s54), [TSV](#s50) and [CSV](#s52) copy the visible jobs in [display order](#s46), with the live status and original timestamp. With no visible jobs, the clipboard stays unchanged.

浏览器将 RFC 3339 格式的 `created_at` 换算为本地时间。未来日期只在「全部日期」中显示。时间无效时，页面提示历史加载失败，保留上次确认的列表。筛选不发请求，不影响轮询和批量操作。[JSON](#s47)、[Markdown 清单](#s49)、[Markdown 表格](#s54)、[TSV](#s50) 和 [CSV](#s52) 均按[显示顺序](#s46)复制可见任务，保留实时状态和原始时间戳。没有可见任务时，剪贴板保持不变。

瀏覽器將 RFC 3339 格式的 `created_at` 換算為本機時間。未來日期只會出現在「全部日期」。時間無效時，頁面會提示歷史載入失敗，保留上次確認的清單。篩選不傳送請求，不影響輪詢和批次操作。[JSON](#s47)、[Markdown 清單](#s49)、[Markdown 表格](#s54)、[TSV](#s50) 和 [CSV](#s52) 均依[顯示順序](#s46)複製可見任務，保留即時狀態和原始時間戳記。沒有可見任務時，剪貼簿維持不變。

<a id="s52"></a>

### S52 · Copy visible generation history as CSV / 将可见生成历史复制为 CSV / 將可見生成歷史複製為 CSV

**Copy CSV** uses the same five fields as [JSON](#s47), [Markdown](#s49) and [TSV](#s50). It copies only jobs matching the search, status, provider, model and [creation date](#s51), in [display order](#s46). Each record includes the live status at click time and the original timestamp with its precision and offset. Missing values leave empty cells. Prompts and lyrics stay out of the copy.

「复制 CSV」与 [JSON](#s47)、[Markdown](#s49) 和 [TSV](#s50) 共用五个字段。它按[显示顺序](#s46)复制符合搜索、状态、供应商、模型和[创建日期](#s51)条件的任务。状态取点击时的实时值，原始时间戳保留精度和时区偏移。缺失值留空，提示词和歌词不会复制。

「複製 CSV」與 [JSON](#s47)、[Markdown](#s49) 和 [TSV](#s50) 共用五個欄位。它依[顯示順序](#s46)複製符合搜尋、狀態、供應商、模型和[建立日期](#s51)條件的任務。狀態採用點選當下的即時值，原始時間戳記保留精度和時區偏移。缺少的值留空，提示詞和歌詞不會複製。

```csv
title,status,provider,model,created_at
"星,月 ""Live""",running,mock,'@mix,2026-12-31T20:00:00.123456+02:00
```

Records use CRLF separators. A leading `=`, `+`, `-` or `@` gets an apostrophe (`'`) before CSV escaping to guard against spreadsheet formulas. Fields containing a comma, double quote, CR or LF are enclosed in double quotes. Embedded quotes are doubled and line breaks are preserved. The success count excludes the header. The results message distinguishes an empty history from no matches. In both cases, the browser skips the entire clipboard write, including the header.

记录之间用 CRLF 分隔。为防止表格软件将值当作公式，先给以 `=`、`+`、`-` 或 `@` 开头的值加上前导单引号（`'`），再按 CSV 规则转义。含逗号、双引号、CR 或 LF 的字段用双引号包裹，内部双引号写两次，保留原有换行。成功条数不含表头。结果区分别提示历史为空和没有匹配任务，两种情况下都不会写入剪贴板，连表头也不会复制。

紀錄之間用 CRLF 分隔。為避免試算表將值當成公式，先在以 `=`、`+`、`-` 或 `@` 開頭的值前加上單引號（`'`），再依 CSV 規則轉義。含逗號、雙引號、CR 或 LF 的欄位用雙引號包住，內部雙引號寫兩次，保留原有換行。成功筆數不含表頭。結果區分別提示歷史為空和沒有符合的任務，兩種情況下都不會寫入剪貼簿，連表頭也不會複製。

<a id="s53"></a>

### S53 · Download visible generation history as CSV / 下载可见生成历史为 CSV 文件 / 下載可見生成歷史為 CSV 檔案

Select **Download CSV** beside **Copy CSV** to save `quya-generation-history.csv`. The file contains only jobs matching the current search, status, provider, model and [creation date](#s51), in [display order](#s46). It uses the live status at click time and the original timestamp. The browser adds a UTF-8 byte order mark (BOM) for Excel before the exact [S52 CSV](#s52) text, including its header, CRLF separators, quoting and formula protection. The clipboard stays unchanged.

点击「复制 CSV」旁的「下载 CSV」，将符合当前搜索、状态、供应商、模型和[创建日期](#s51)条件的可见任务按[显示顺序](#s46)保存为 `quya-generation-history.csv`。文件保留点击时的实时状态和原始时间戳。为方便 Excel 识别编码，浏览器在 [S52 的 CSV 文本](#s52)前加上 UTF-8 字节顺序标记（BOM）。表头、CRLF 分隔符、转义和公式前缀防护保持一致。下载不会改写剪贴板。

點選「複製 CSV」旁的「下載 CSV」，將符合目前搜尋、狀態、供應商、模型和[建立日期](#s51)條件的可見任務依[顯示順序](#s46)儲存為 `quya-generation-history.csv`。檔案保留點選當下的即時狀態和原始時間戳記。為方便 Excel 辨識編碼，瀏覽器會在 [S52 的 CSV 文字](#s52)前加上 UTF-8 位元組順序標記（BOM）。標頭、CRLF 分隔符號、跳脫處理和公式前綴防護均相同。下載不會變更剪貼簿。

**CSV download started** shows the job count, excluding the header. A job with line breaks still counts once. Check the browser’s downloads for completion. If the download fails to start, check browser permissions and try again. An empty history and no matching jobs have separate messages. In either case, no file is created.

「已开始下载 CSV」显示任务条数，不含表头，字段内有换行的任务也只计一条。可在浏览器的下载列表中查看保存结果。若无法开始下载，请检查浏览器权限后重试。历史为空和没有符合条件的任务时，页面会分别提示，均不生成文件。

「已開始下載 CSV」顯示任務筆數，不含標頭，欄位內有換行的任務也只計一筆。可在瀏覽器的下載清單中查看儲存結果。若無法開始下載，請檢查瀏覽器權限後重試。歷史為空和沒有符合條件的任務時，頁面會分別提示，均不產生檔案。

<a id="s54"></a>

### S54 · Copy visible generation history as a Markdown table / 复制可见生成历史为 Markdown 表格 / 複製可見生成歷史為 Markdown 表格

Select **Copy Markdown table** beside [**Copy Markdown**](#s49) to copy the jobs matching the search, status, provider, model and [creation date](#s51) at click time. Rows follow the [display order](#s46). The five columns match [CSV](#s52) and [TSV](#s50), including the live status and original timestamp with its precision and offset. Missing values leave blank cells. Prompts and lyrics stay out of the table.

点击[「复制 Markdown」](#s49)旁的「复制 Markdown 表格」，按[显示顺序](#s46)复制点击时符合搜索、状态、供应商、模型和[创建日期](#s51)条件的任务。五列与 [CSV](#s52) 和 [TSV](#s50) 一致，保留实时状态和原始时间戳的精度及时区偏移。缺失值留空，提示词和歌词不会复制。

點選[「複製 Markdown」](#s49)旁的「複製 Markdown 表格」，依[顯示順序](#s46)複製點選當下符合搜尋、狀態、供應商、模型和[建立日期](#s51)條件的任務。五個欄位與 [CSV](#s52) 和 [TSV](#s50) 一致，保留即時狀態和原始時間戳記的精度與時區偏移。缺少的值留空，提示詞和歌詞不會複製。

```markdown
| title | status | provider | model | created_at |
| --- | --- | --- | --- | --- |
| 星\|月 Live | running | mock | '@mix | 2026-12-31T20:00:00.123456+02:00 |
```

Each tab or line break (CRLF, CR or LF) becomes one space. A leading `=`, `+`, `-` or `@` gets an apostrophe, as in CSV. Backslashes and pipes become `\\` and `\|`. HTML tags, character references and inline Markdown are escaped so text such as `</td><td>` stays in one cell. Each job occupies one line. The copied count excludes the header and separator. An empty history and no matches have separate messages. Neither writes to the clipboard, even for the header. If copying fails, check clipboard access and try again.

每个制表符或换行（CRLF、CR 或 LF）替换为一个空格。与 CSV 一样，以 `=`、`+`、`-` 或 `@` 开头的值会加上前导单引号。反斜杠和竖线分别转义为 `\\` 和 `\|`。HTML 标签、字符引用和行内 Markdown 标记也会转义，确保 `</td><td>` 这样的文本留在同一单元格内。每条任务占一行，复制条数不含表头和分隔行。历史为空和筛选后无匹配时分别提示，均不写入剪贴板，连表头也不会复制。若复制失败，请检查剪贴板权限后重试。

每個定位字元或換行（CRLF、CR 或 LF）替換為一個空格。與 CSV 一樣，以 `=`、`+`、`-` 或 `@` 開頭的值會加上前導單引號。反斜線和豎線分別跳脫為 `\\` 和 `\|`。HTML 標籤、字元參照和行內 Markdown 標記也會跳脫，確保 `</td><td>` 這類文字留在同一儲存格內。每筆任務占一列，複製筆數不含標頭和分隔列。歷史為空和篩選後沒有符合的任務時分別提示，均不寫入剪貼簿，連標頭也不會複製。若複製失敗，請檢查剪貼簿權限後重試。

<a id="s55"></a>

### S55 · Download visible generation history as a Markdown table file / 下载可见生成历史为 Markdown 表格文件 / 下載可見生成歷史為 Markdown 表格檔案

Select **Download Markdown table** beside **Copy Markdown table** to save the visible jobs matching the search, status, provider, model and [creation date](#s51) at click time. Rows follow the [display order](#s46). The file is named `quya-generation-history.md`, and its text is exactly the [S54 Markdown table](#s54), character for character. It has the same five columns, live status, original timestamp, blank-cell behavior, escaping and formula-prefix protection. It does not add a BOM or a trailing line break, and it never writes to the clipboard.

点击「复制 Markdown 表格」旁的「下载 Markdown 表格」，将点击时符合搜索、状态、供应商、模型和[创建日期](#s51)条件的可见任务按[显示顺序](#s46)保存为 `quya-generation-history.md`。文件文本与 [S54 Markdown 表格](#s54) 逐字一致，使用相同的五列、实时状态、原始时间戳、缺失值留空、转义和公式前缀防护。不添加 BOM 或末尾换行，也不会写入剪贴板。

點選「複製 Markdown 表格」旁的「下載 Markdown 表格」，將點選當下符合搜尋、狀態、供應商、模型和[建立時間](#s51)條件的可見任務依[顯示順序](#s46)儲存為 `quya-generation-history.md`。檔案文字與 [S54 Markdown 表格](#s54) 逐字一致，使用相同的五個欄位、即時狀態、原始時間戳記、缺少的值留空、跳脫處理和公式前綴防護。不加入 BOM 或結尾換行，也不會寫入剪貼簿。

**Markdown table download started** shows the job count, excluding the header and separator. If starting the download fails, check browser permissions and try again. An empty history and no matching jobs have separate messages. Neither case creates a file or changes the clipboard.

「已开始下载 Markdown 表格」显示任务条数，不含表头和分隔行。若无法开始下载，请检查浏览器权限后重试。历史为空和没有符合条件的任务时分别提示，均不生成文件，也不改写剪贴板。

「已開始下載 Markdown 表格」顯示任務筆數，不含標頭和分隔列。若無法開始下載，請檢查瀏覽器權限後重試。歷史為空和沒有符合條件的任務時分別提示，均不產生檔案，也不變更剪貼簿。

<a id="s56"></a>

### S56 · Download visible generation history as TSV / 下载可见生成历史为 TSV 文件 / 下載可見生成歷史為 TSV 檔案

Select **Download TSV** to save the visible jobs as `quya-generation-history.tsv`. The current search, status, provider, model and [creation date](#s51) filters apply. Jobs follow the [display order](#s46), with their live status at click time and original timestamps. The file contains exactly the UTF-8 bytes of [Copy TSV](#s50), with no BOM or trailing newline. Downloading leaves the clipboard unchanged.

点击「下载 TSV」，将符合当前搜索、状态、供应商、模型和[创建日期](#s51)条件的可见任务按[显示顺序](#s46)保存为 `quya-generation-history.tsv`。保留点击时的实时状态和原始时间戳。文件内容与[复制 TSV](#s50) 的 UTF-8 字节完全一致，不加 BOM 或末尾换行。下载不会写入剪贴板。

點選「下載 TSV」，將符合目前搜尋、狀態、供應商、模型和[建立日期](#s51)條件的可見任務依[顯示順序](#s46)儲存為 `quya-generation-history.tsv`。保留點選當下的即時狀態和原始時間戳記。檔案內容與[複製 TSV](#s50) 的 UTF-8 位元組完全一致，不加 BOM 或結尾換行。下載不會寫入剪貼簿。

The header lists `title`, `status`, `provider`, `model` and `created_at`. Tabs separate fields and LF separates rows. Missing values stay blank. Each tab or line break (CRLF, CR or LF) within a field becomes one space. Both TSV actions preserve leading `=`, `+`, `-` and `@` characters without adding an apostrophe.

表头依次为 `title`、`status`、`provider`、`model` 和 `created_at`。列间用制表符分隔，行间用 LF 分隔。缺失值留空。字段内的每个制表符或换行（CRLF、CR 或 LF）替换为一个空格。两种 TSV 操作都原样保留开头的 `=`、`+`、`-` 和 `@`，不加单引号。

標頭依序為 `title`、`status`、`provider`、`model` 和 `created_at`。欄位間以定位字元分隔，列間以 LF 分隔。缺少的值留空。欄位內的每個定位字元或換行（CRLF、CR 或 LF）替換為一個空格。兩種 TSV 操作都原樣保留開頭的 `=`、`+`、`-` 和 `@`，不加單引號。

**TSV download started** shows the number of jobs, excluding the header. An empty history shows “No history to download.” A filter with no matches shows “No matching jobs to download.” Neither starts a download. If the download fails to start, check browser permissions and try again.

「已开始下载 TSV」显示任务条数，不含表头。历史为空时，页面提示「没有可下载的生成历史。」筛选后无匹配时，页面提示「没有符合条件的任务可下载。」两种情况均不发起下载。若无法开始下载，请检查浏览器权限后重试。

「已開始下載 TSV」顯示任務筆數，不含標頭。歷史為空時，頁面提示「沒有可下載的生成歷史。」篩選後沒有符合條件的任務時，頁面提示「沒有符合條件的任務可下載。」兩種情況均不啟動下載。若無法開始下載，請檢查瀏覽器權限後重試。

<a id="s57"></a>

### S57 · Download visible generation history as JSON / 下载可见生成历史为 JSON 文件 / 下載可見生成歷史為 JSON 檔案

Select **Download JSON** to save the visible jobs as `quya-generation-history.json` without writing to the clipboard. The current search, status, provider, model and [creation date](#s51) filters apply. The array follows the [display order](#s46) at click time.

点击「下载 JSON」，将符合当前搜索、状态、供应商、模型和[创建日期](#s51)条件的可见任务保存为 `quya-generation-history.json`。数组沿用点击时的[显示顺序](#s46)，下载不会改写剪贴板。

點選「下載 JSON」，將符合目前搜尋、狀態、供應商、模型和[建立日期](#s51)條件的可見任務儲存為 `quya-generation-history.json`。陣列沿用點選當下的[顯示順序](#s46)，下載不會寫入剪貼簿。

The UTF-8 file matches [Copy JSON](#s47) byte for byte, with two-space indentation, no BOM and no trailing newline. Each job includes `title`, live `status`, `provider` and `model` when available, and the original `created_at` timestamp. Prompts and lyrics stay out of the file, even when a prompt matches the search.

UTF-8 文件内容与[复制 JSON](#s47) 逐字一致，采用两个空格缩进，无 BOM 或末尾换行。每条任务包含 `title`、实时 `status`、可用时的 `provider` 和 `model`，以及原始时间戳 `created_at`。即使搜索命中提示词，也不会导出提示词或歌词。

UTF-8 檔案內容與[複製 JSON](#s47) 的位元組完全一致，採用兩個空格縮排，無 BOM 或結尾換行。每筆任務包含 `title`、即時 `status`、可用時的 `provider` 和 `model`，以及原始時間戳記 `created_at`。即使搜尋符合提示詞，也不會匯出提示詞或歌詞。

**JSON download started** shows the number of jobs in the array. An empty history shows “No history to download.” A filter with no matches shows “No matching jobs to download.” Neither starts a download. If the download fails to start, check browser permissions and try again.

「已开始下载 JSON」显示数组中的任务条数。历史为空时提示「没有可下载的生成历史。」筛选后无匹配时提示「没有符合条件的任务可下载。」两种情况均不发起下载。若无法开始下载，请检查浏览器权限后重试。

「已開始下載 JSON」顯示陣列中的任務筆數。歷史為空時提示「沒有可下載的生成歷史。」篩選後沒有符合條件的任務時提示「沒有符合條件的任務可下載。」兩種情況均不啟動下載。若無法開始下載，請檢查瀏覽器權限後重試。

<a id="s58"></a>

### S58 · Download visible generation history as a Markdown list file / 下载可见生成历史为 Markdown 列表文件 / 下載可見生成歷史為 Markdown 清單檔案

Select **Download Markdown** to save the visible jobs as `quya-generation-history-list.md`. The current search, status, provider, model and [creation date](#s51) filters apply at click time, and jobs follow the [display order](#s46). The download uses the same live status, original timestamp and omitted fields as [Copy Markdown](#s49).

点击「下载 Markdown」，将点击时符合当前搜索、状态、供应商、模型和[创建日期](#s51)条件的可见任务按[显示顺序](#s46)保存为 `quya-generation-history-list.md`。下载沿用[复制 Markdown](#s49)的实时状态、原始时间戳和字段省略规则。

點選「下載 Markdown」，將點選當下符合目前搜尋、狀態、供應商、模型和[建立日期](#s51)條件的可見任務依[顯示順序](#s46)儲存為 `quya-generation-history-list.md`。下載沿用[複製 Markdown](#s49)的即時狀態、原始時間戳記和欄位省略規則。

The UTF-8 file is byte-for-byte identical to [Copy Markdown](#s49). It has no BOM or trailing newline. Titles, providers and models use the same Markdown escaping, and line breaks remain the literal `\\n`. Prompts and lyrics stay out of the file. Downloading never writes to the clipboard, including when a prompt matches the search.

UTF-8 文件内容与[复制 Markdown](#s49)逐字节一致，不添加 BOM 或末尾换行。标题、供应商和模型使用相同的 Markdown 转义，换行保留为文字 `\\n`。文件不包含提示词或歌词，即使搜索命中提示词也一样。下载不会写入剪贴板。

UTF-8 檔案內容與[複製 Markdown](#s49)逐位元組一致，不加入 BOM 或結尾換行。標題、供應商和模型使用相同的 Markdown 跳脫處理，換行保留為文字 `\\n`。檔案不包含提示詞或歌詞，即使搜尋符合提示詞也一樣。下載不會寫入剪貼簿。

**Markdown download started** shows the number of jobs. An empty history shows “No history to download.” A filter with no matches shows “No matching jobs to download.” Neither starts a file or changes the clipboard. If the download fails to start, check browser permissions and try again.

「已开始下载 Markdown」显示任务条数。历史为空时提示「没有可下载的生成历史。」筛选后无匹配时提示「没有符合条件的任务可下载。」两种情况均不生成文件，也不会改写剪贴板。若无法开始下载，请检查浏览器权限后重试。

「已開始下載 Markdown」顯示任務筆數。歷史為空時提示「沒有可下載的生成歷史。」篩選後沒有符合條件的任務時提示「沒有符合條件的任務可下載。」兩種情況均不產生檔案，也不會變更剪貼簿。若無法開始下載，請檢查瀏覽器權限後重試。

<a id="s59"></a>

### S59 · Copy visible generation history as a plain text list / 复制可见生成历史为纯文本列表 / 複製可見生成歷史為純文字清單

Select **Copy plain text** to copy one line per visible job in [display order](#s46). The search, status, provider, model and [creation date](#s51) filters apply at click time. The list uses the same fields as [Copy JSON](#s47), including the live status and original timestamp. Prompts and lyrics stay out of the list even when a prompt matches the search.

点击「复制纯文本」，按[显示顺序](#s46)复制点击时符合搜索、状态、供应商、模型和[创建日期](#s51)条件的任务，每条一行。列表沿用[复制 JSON](#s47) 的字段，保留实时状态和原始时间戳。即使搜索命中提示词，也不会复制提示词或歌词。

點選「複製純文字」，依[顯示順序](#s46)複製點選當下符合搜尋、狀態、供應商、模型和[建立日期](#s51)條件的任務，每筆一行。清單沿用[複製 JSON](#s47) 的欄位，保留即時狀態和原始時間戳記。即使搜尋符合提示詞，也不會複製提示詞或歌詞。

```text
title: A [Moon] · status: running · provider: alpha · model: Slate · created_at: 2027-01-01T12:00:00.000006+02:00
title: — · status: failed · provider: — · model: — · created_at: 2026-12-31T20:00:00Z
```

All languages use the five labels above. Missing values appear as `—`. Tabs and line breaks become spaces. Punctuation stays literal. A single LF separates jobs, with no header or trailing newline.

三种语言均使用上例的五个字段名。缺失值显示为 `—`，制表符和换行替换为空格，标点原样保留。任务之间用一个 LF 分隔，无表头，末尾不加换行。

三種語言均使用上例的五個欄位名稱。缺少的值顯示為 `—`，定位字元和換行替換為空格，標點原樣保留。任務之間以一個 LF 分隔，沒有表頭，結尾不加換行。

**Plain text copied** shows the job count. An empty history shows “No history to copy. Clipboard unchanged.” Filters with no matches show “No matching jobs to copy. Clipboard unchanged.” Both skip the clipboard write. If copying fails, check clipboard access and try again.

「已复制纯文本」显示任务条数。历史为空时提示「没有可复制的生成历史，剪贴板未更改。」筛选后无匹配时提示「没有符合条件的任务可复制，剪贴板未更改。」两种情况均不写入剪贴板。复制失败时，请检查剪贴板权限后重试。

「已複製純文字」顯示任務筆數。歷史為空時提示「沒有可複製的生成歷史，剪貼簿未變更。」篩選後沒有符合條件的任務時提示「沒有符合條件的任務可複製，剪貼簿未變更。」兩種情況均不寫入剪貼簿。複製失敗時，請檢查剪貼簿權限後重試。

<a id="s60"></a>

### S60 · Download visible generation history as a plain text list file / 下载可见生成历史为纯文本列表文件 / 下載可見生成歷史為純文字清單檔案

Select **Download plain text** to save `quya-generation-history.txt` without changing the clipboard. The file contains the jobs matching the search, status, provider, model and creation date when you click, in [display order](#s46). Its UTF-8 bytes match [**Copy plain text**](#s59) for the same view. Each job takes one line, with a single LF between jobs and no BOM, header or trailing newline.

点击「下载纯文本」保存 `quya-generation-history.txt`，剪贴板内容不变。文件按[显示顺序](#s46)列出点击时符合搜索、状态、供应商、模型和创建日期条件的任务。UTF-8 文件与同一视图下[「复制纯文本」](#s59)的内容逐字节一致。每条任务一行，任务之间用一个 LF 分隔，无 BOM、表头或末尾换行。

點選「下載純文字」儲存 `quya-generation-history.txt`，剪貼簿內容不變。檔案依[顯示順序](#s46)列出點選當下符合搜尋、狀態、供應商、模型和建立日期條件的任務。UTF-8 檔案與相同畫面下[「複製純文字」](#s59)的內容逐位元組一致。每筆任務一行，以一個 LF 分隔，沒有 BOM、表頭或結尾換行。

**Plain text download started** shows the number of jobs. An empty history shows “No history to download.” Filters with no matches show “No matching jobs to download.” Neither creates a file. If the download fails to start, check browser permissions and try again.

「已开始下载纯文本」显示任务条数。历史为空时提示「没有可下载的生成历史。」筛选后无匹配时提示「没有符合条件的任务可下载。」两种情况均不生成文件。若无法开始下载，请检查浏览器权限后重试。

「已開始下載純文字」顯示任務筆數。歷史為空時提示「沒有可下載的生成歷史。」篩選後沒有符合條件的任務時提示「沒有符合條件的任務可下載。」兩種情況均不產生檔案。若無法開始下載，請檢查瀏覽器權限後重試。

<a id="s61"></a>

### S61 · Copy visible generation history as an HTML table / 复制可见生成历史为 HTML 表格文本 / 複製可見生成歷史為 HTML 表格文字

Select **Copy HTML table** to copy the table source as plain text. The search, status, provider, model and creation date filters apply at click time. Each visible job gets one row in [display order](#s46). The five columns preserve the live status and original timestamp. Missing values leave blank cells. Prompts and lyrics stay out of the table, even when a prompt matches the search.

点击「复制 HTML 表格」，将表格源码以纯文本形式复制到剪贴板。点击时符合搜索、状态、供应商、模型和创建日期条件的任务按[显示顺序](#s46)排列，每条一行。五列中保留实时状态和原始时间戳，缺失值留空。即使搜索命中提示词，表格也不包含提示词或歌词。

點選「複製 HTML 表格」，將表格原始碼以純文字形式複製到剪貼簿。點選當下符合搜尋、狀態、供應商、模型和建立日期條件的任務依[顯示順序](#s46)排列，每筆一列。五個欄位保留即時狀態與原始時間戳記，缺少的值留空。即使搜尋符合提示詞，表格也不包含提示詞或歌詞。

```html
<table>
<thead><tr><th>title</th><th>status</th><th>provider</th><th>model</th><th>created_at</th></tr></thead>
<tbody>
<tr><td>Sun &amp; Moon</td><td>running</td><td>mock</td><td></td><td>2027-01-01T12:00:00.000006+02:00</td></tr>
</tbody>
</table>
```

As in the [Markdown table](#s54), tabs and line breaks (CRLF, CR or LF) become spaces, and values starting with `=`, `+`, `-` or `@` get a leading apostrophe. The copy escapes `&`, `<`, `>`, double quotes and apostrophes as `&amp;`, `&lt;`, `&gt;`, `&quot;` and `&#39;`. Text such as `</td><td>` stays in one cell.

与 [Markdown 表格](#s54) 一样，制表符和换行（CRLF、CR 或 LF）替换为空格，以 `=`、`+`、`-` 或 `@` 开头的值加上前导单引号。`&`、`<`、`>`、双引号和单引号分别转义为 `&amp;`、`&lt;`、`&gt;`、`&quot;` 和 `&#39;`。`</td><td>` 这样的文本会留在同一单元格内。

與 [Markdown 表格](#s54) 相同，定位字元和換行（CRLF、CR 或 LF）替換為空格，以 `=`、`+`、`-` 或 `@` 開頭的值加上前導單引號。`&`、`<`、`>`、雙引號和單引號分別跳脫為 `&amp;`、`&lt;`、`&gt;`、`&quot;` 和 `&#39;`。`</td><td>` 這類文字會留在同一儲存格內。

**HTML table copied** counts only job rows. An empty history shows “No history to copy. Clipboard unchanged.” Filters with no matches show “No matching jobs to copy. Clipboard unchanged.” Neither copies even a header. If copying fails, check clipboard access and try again.

「已复制 HTML 表格」只统计任务行，不含表头。历史为空时提示「没有可复制的生成历史，剪贴板未更改。」筛选后无匹配时提示「没有符合条件的任务可复制，剪贴板未更改。」两种情况均不写入剪贴板，连表头也不会复制。若复制失败，请检查剪贴板权限后重试。

「已複製 HTML 表格」只計算任務筆數，不含表頭。歷史為空時提示「沒有可複製的生成歷史，剪貼簿未變更。」篩選後沒有符合條件的任務時提示「沒有符合條件的任務可複製，剪貼簿未變更。」兩種情況均不寫入剪貼簿，連表頭也不會複製。若複製失敗，請檢查剪貼簿權限後重試。

<a id="s62"></a>

### S62 · Download visible generation history as an HTML table file / 下载可见生成历史为 HTML 表格文件 / 下載可見生成歷史為 HTML 表格檔案

Select **Download HTML table** to save `quya-generation-history.html` without changing the clipboard. The file contains the jobs matching the search, status, provider, model and creation date when you click, in [display order](#s46). For the same view, its UTF-8 bytes match [**Copy HTML table**](#s61) exactly. The file starts with `<table>` and ends with `</table>`, with no BOM, document wrapper or trailing newline.

点击「下载 HTML 表格」保存 `quya-generation-history.html`，剪贴板内容不变。文件按[显示顺序](#s46)列出点击时符合搜索、状态、供应商、模型和创建日期条件的任务。UTF-8 文件与同一视图下[「复制 HTML 表格」](#s61)的内容逐字节一致。文件以 `<table>` 开头，以 `</table>` 结尾，无 BOM、外层文档标签或末尾换行。

點選「下載 HTML 表格」儲存 `quya-generation-history.html`，剪貼簿內容不變。檔案依[顯示順序](#s46)列出點選當下符合搜尋、狀態、供應商、模型和建立日期條件的任務。UTF-8 檔案與相同畫面下[「複製 HTML 表格」](#s61)的內容逐位元組一致。檔案以 `<table>` 開頭，以 `</table>` 結尾，沒有 BOM、外層文件標籤或結尾換行。

**HTML table download started** counts each visible job once, even when two rows have identical values. The header is excluded. An empty history shows “No history to download.” Filters with no matches show “No matching jobs to download.” Neither creates a file. If the download fails to start, check browser permissions and try again.

「已开始下载 HTML 表格」按可见任务计数，内容相同的两行算两条，不含表头。历史为空时提示「没有可下载的生成历史。」筛选后无匹配时提示「没有符合条件的任务可下载。」两种情况均不生成文件。若无法开始下载，请检查浏览器权限后重试。

「已開始下載 HTML 表格」依可見任務計算筆數，內容相同的兩列算兩筆，不含表頭。歷史為空時提示「沒有可下載的生成歷史。」篩選後沒有符合條件的任務時提示「沒有符合條件的任務可下載。」兩種情況均不產生檔案。若無法開始下載，請檢查瀏覽器權限後重試。

<a id="s63"></a>

### S63 · Copy visible generation history as compact JSON / 复制可见生成历史为紧凑 JSON / 複製可見生成歷史為精簡 JSON

Select **Copy compact JSON** to paste the visible jobs into a single-line input. The current search, status, provider, model and creation date filters apply. The array follows the [display order](#s46) at click time. It has the same fields and values as [**Download JSON**](#s57). Only formatting whitespace is removed. Spaces inside strings are preserved and line breaks in values are escaped. [**Copy JSON**](#s47) and the file still use two-space indentation.

要粘贴到单行输入框，点击「复制紧凑 JSON」。数组按点击时的[显示顺序](#s46)列出符合搜索、状态、供应商、模型和创建日期条件的可见任务。字段和值与[「下载 JSON」](#s57)一致，只去掉排版空白，字符串内的空格保留，换行会转义。[「复制 JSON」](#s47)和下载文件仍使用两个空格缩进。

要貼到單行輸入欄位，點選「複製精簡 JSON」。陣列依點選當下的[顯示順序](#s46)列出符合搜尋、狀態、供應商、模型和建立日期條件的可見任務。欄位和值與[「下載 JSON」](#s57)相同，只移除排版空白，保留字串內的空格，並將換行字元跳脫。[「複製 JSON」](#s47)和下載檔案仍使用兩個空格縮排。

The [HTML example](#s61) leaves the model cell blank. The same job in JSON omits `model`. Unavailable providers are also omitted. Prompts and lyrics stay out of both formats.

[HTML 示例](#s61)中的模型单元格为空。同一条任务在 JSON 中省略 `model`，缺少供应商时也省略 `provider`。两种格式均不包含提示词或歌词。

[HTML 範例](#s61)中的模型儲存格留空。同一筆任務在 JSON 中省略 `model`，缺少供應商時也省略 `provider`。兩種格式均不包含提示詞或歌詞。

```json
[{"title":"Sun & Moon","status":"running","provider":"mock","created_at":"2027-01-01T12:00:00.000006+02:00"}]
```

**Compact JSON copied** shows the number of jobs after the clipboard write succeeds, including jobs with identical values. An empty history shows “No history to copy. Clipboard unchanged.” Filters with no matches show “No matching jobs to copy. Clipboard unchanged.” Both leave the clipboard untouched. If copying fails, check clipboard access and try again.

「已复制紧凑 JSON」在写入成功后显示任务条数，内容相同的任务分别计数。历史为空时提示「没有可复制的生成历史，剪贴板未更改。」筛选后无匹配时提示「没有符合条件的任务可复制，剪贴板未更改。」两种情况均不写入剪贴板。若复制失败，请检查剪贴板权限后重试。

「已複製精簡 JSON」在寫入成功後顯示任務筆數，內容相同的任務分別計數。歷史為空時提示「沒有可複製的生成歷史，剪貼簿未變更。」篩選後沒有符合條件的任務時提示「沒有符合條件的任務可複製，剪貼簿未變更。」兩種情況均不寫入剪貼簿。若複製失敗，請檢查剪貼簿權限後重試。


<a id="s64"></a>

### S64 · Download visible generation history as compact JSON / 下载可见生成历史为紧凑 JSON 文件 / 下載可見生成歷史為精簡 JSON 檔案

Select **Download compact JSON** to save the visible jobs as `quya-generation-history-compact.json`. The current search, status, provider, model and creation date filters apply at click time, and jobs follow the [display order](#s46). The UTF-8 bytes exactly match **Copy compact JSON** for the same visible snapshot. The file uses `historyJSON` with zero indentation, has no BOM and has no trailing newline. The download never writes to the clipboard.

点击「下载紧凑 JSON」，将点击时符合搜索、状态、供应商、模型和创建日期条件的可见任务按[显示顺序](#s46)保存为 `quya-generation-history-compact.json`。同一可见快照的 UTF-8 字节与「复制紧凑 JSON」完全一致。文件使用零缩进的 `historyJSON`，不加 BOM 或末尾换行，下载不会改写剪贴板。

點選「下載精簡 JSON」，將點選當下符合搜尋、狀態、供應商、模型和建立日期條件的可見任務依[顯示順序](#s46)儲存為 `quya-generation-history-compact.json`。相同可見快照的 UTF-8 位元組與「複製精簡 JSON」完全一致。檔案使用零縮排的 `historyJSON`，沒有 BOM 或結尾換行，下載不會寫入剪貼簿。

**Compact JSON download started** shows the number of visible jobs. An empty history shows “No history to download.” Filters with no matches show “No matching jobs to download.” Neither starts a download. If the download fails to start, check browser permissions and try again.

「已开始下载紧凑 JSON」显示可见任务条数。历史为空时提示「没有可下载的生成历史。」筛选后无匹配时提示「没有符合条件的任务可下载。」两种情况均不发起下载。若无法开始下载，请检查浏览器权限后重试。

「已開始下載精簡 JSON」顯示可見任務筆數。歷史為空時提示「沒有可下載的生成歷史。」篩選後沒有符合條件的任務時提示「沒有符合條件的任務可下載。」兩種情況均不啟動下載。若無法開始下載，請檢查瀏覽器權限後重試。

<a id="s65"></a>

### S65 · Copy visible generation history as CSV rows without a header / 复制可见生成历史为无表头 CSV 行 / 複製可見生成歷史為無標頭 CSV 列

Select **Copy CSV rows without header** to copy the visible CSV data rows in [display order](#s46), without the `title,status,provider,model,created_at` header. The search, status, provider, model and creation date filters apply at click time. It reuses the [CSV](#s52) field order, quoting, line-break preservation and formula-prefix protection. Each visible job is one counted row, including when a field contains a line break. The operation never writes a header, prompt or lyrics.

点击「复制无表头 CSV 行」，按点击时的[显示顺序](#s46)复制可见任务的 CSV 数据行，不包含 `title,status,provider,model,created_at` 表头。搜索、状态、供应商、模型和创建日期筛选均适用。它复用[CSV](#s52)的字段顺序、转义、换行保留和公式前缀防护。每条可见任务计一行，即使字段包含换行也只计一条。操作不会写入表头、提示词或歌词。

點選「複製無標頭 CSV 行」，依點選當下的[顯示順序](#s46)複製可見任務的 CSV 資料列，不包含 `title,status,provider,model,created_at` 標頭。搜尋、狀態、供應商、模型和建立日期篩選均適用。它沿用[CSV](#s52)的欄位順序、跳脫、換行保留和公式前綴防護。每筆可見任務計為一列，即使欄位包含換行也只計一筆。操作不會寫入標頭、提示詞或歌詞。

**CSV rows copied** shows the number of visible jobs after the clipboard write succeeds. An empty history shows “No history to copy. Clipboard unchanged.” Filters with no matches show “No matching jobs to copy. Clipboard unchanged.” Both leave the clipboard untouched. If copying fails, check clipboard access and try again.

「已复制 CSV 行」在写入成功后显示可见任务条数。历史为空时提示「没有可复制的生成历史，剪贴板未更改。」筛选后无匹配时提示「没有符合条件的任务可复制，剪贴板未更改。」两种情况均不写入剪贴板。若复制失败，请检查剪贴板权限后重试。

「已複製 CSV 行」在寫入成功後顯示可見任務筆數。歷史為空時提示「沒有可複製的生成歷史，剪貼簿未變更。」篩選後無匹配時提示「沒有符合條件的任務可複製，剪貼簿未變更。」兩種情況均不寫入剪貼簿。若複製失敗，請檢查剪貼簿權限後重試。


<a id="s66"></a>

### S66 · Traditional Chinese version tree interface / 版本树繁体中文界面 / 版本樹繁體中文介面

The existing **Version tree** defaults to English and now exposes **English**, **简体中文** and **繁體中文** in its toolbar. The selected language covers the tree title, filters, sorting, statuses, provider mode, ratings, release actions and version metadata. Traditional Chinese uses the `zh-Hant` local time format. Switching language is local to the tree, preserves the confirmed rows and current filter, and does not issue another version-tree request. Existing search and tag controls keep their own language selector.

现有「版本树」默认英文，工具栏现在提供「English」「简体中文」和「繁體中文」。所选语言会同步版本树标题、筛选、排序、状态、供应商模式、评分、正式版操作和版本元数据。繁体中文使用 `zh-Hant` 本地时间格式。切换语言只作用于当前版本树，会保留已确认的版本行和当前筛选，不会再次请求版本树。现有搜索与标签控件继续使用自己的语言选择器。

現有「版本樹」預設英文，工具列現在提供「English」「简体中文」和「繁體中文」。所選語言會同步版本樹標題、篩選、排序、狀態、供應商模式、評分、正式版操作和版本中繼資料。繁體中文使用 `zh-Hant` 本機時間格式。切換語言只作用於目前版本樹，會保留已確認的版本列和目前篩選，不會再次請求版本樹。現有搜尋與標籤控制項繼續使用自己的語言選擇器。

<a id="s68"></a>

### S68 · Project templates and cloning / 项目模板与克隆 / 專案範本與複製

The draft library’s Projects panel lists the current account’s projects and templates with immutable content snapshots. **Save as template** captures the project description, songs, version numbers, parent links, lyrics, parameters, genes, tags, favorite and release flags, and ratings. **Clone project** and **Create project from template** create new project, song, and version IDs while preserving that tree. They never copy `generation_jobs`, `generation_job_events`, frozen credits, or credit ledger rows. The four authenticated API paths are `GET /api/project-templates`, `POST /api/projects/{project_id}/template`, `POST /api/projects/{project_id}/clone`, and `POST /api/project-templates/{template_id}/projects`.

草稿库的「项目」面板列出当前账号的项目和模板。模板的内容快照保持不变。「存为模板」会保存项目描述、歌曲、版本号、父子关系、歌词、参数、基因、标签、收藏、正式版标记和评分。「克隆项目」与「从模板新建项目」会重新生成项目、歌曲和版本 ID，同时保留版本树。它们不会复制 `generation_jobs`、`generation_job_events`、冻结积分或积分流水。四个登录 API 路径分别是 `GET /api/project-templates`、`POST /api/projects/{project_id}/template`、`POST /api/projects/{project_id}/clone` 和 `POST /api/project-templates/{template_id}/projects`。

草稿庫的「專案」面板列出目前帳號的專案和範本。範本的內容快照維持不變。「儲存為範本」會保存專案描述、歌曲、版本號、父子關係、歌詞、參數、基因、標籤、收藏、正式版標記和評分。「複製專案」與「從範本建立專案」會重新產生專案、歌曲和版本 ID，同時保留版本樹。它們不會複製 `generation_jobs`、`generation_job_events`、凍結積分或積分明細。四個登入 API 路徑分別是 `GET /api/project-templates`、`POST /api/projects/{project_id}/template`、`POST /api/project-templates/{template_id}/projects` 和 `POST /api/projects/{project_id}/clone`。

The panel has separate empty states for no projects and no templates. A failed operation keeps the current list visible. On a name conflict, edit the name and retry. Its language selector has complete English, Simplified Chinese, and Traditional Chinese keys.

「项目」面板分别处理没有项目和没有模板的空态。操作失败时保留当前列表。重名时修改名称后重试。面板语言选择器包含完整的英文、简体中文和繁体中文键。

「專案」面板分別處理沒有專案和沒有範本的空態。操作失敗時保留目前清單。重名時修改名稱後重試。面板語言選擇器包含完整的英文、簡體中文和繁體中文鍵。

<a id="s69"></a>

### S69 · Queue pause and reorder regression / 队列暂停与排序回归 / 佇列暫停與排序回歸

Queue pause is account-wide. A running job continues, while every newly submitted job for the paused account is inserted as `queued`, keeps its reserved credits and confirmed queue position, and is excluded from worker claims until resume. Queued rows can move up, down, or to the top through version-checked operations. A stale queue version returns a clear conflict and the UI asks the user to refresh. The synthetic dispatch test verifies a new row stays queued with no ETA during the pause and is selected after resume. The three-language UI test covers the pause, queued-paused status, resume, position, and reorder controls.

队列暂停按账号生效。运行中的任务会继续执行，暂停账号新提交的任务会保持 `queued`，保留预扣积分和已确认排位，并在恢复前排除在 worker 领取范围之外。排队任务可以通过带版本校验的操作上移、下移或置顶。队列版本过期时返回明确冲突，界面要求刷新。合成调度测试验证新任务在暂停期间保持排队且没有预计等待时间，恢复后才会被选中。三语 UI 测试覆盖暂停、排队中已暂停状态、恢复、位置和排序控件。

佇列暫停按帳號生效。執行中的任務會繼續處理，暫停帳號新提交的任務會保持 `queued`，保留預扣積分和已確認排位，並在恢復前排除於 worker 領取範圍之外。排隊任務可以透過帶版本驗證的操作上移、下移或置頂。佇列版本過期時返回明確衝突，介面要求重新整理。合成調度測試驗證新任務在暫停期間保持排隊且沒有預計等待時間，恢復後才會被選取。三語 UI 測試涵蓋暫停、排隊中已暫停狀態、恢復、位置和排序控制項。

<a id="s70"></a>

### S70 · Template management / 模板管理 / 範本管理

In **Projects → Project templates**, choose **Preview template**, **Rename template** or **Delete template**. Review the name before **Confirm deletion**. Use authenticated `GET`, `PATCH` with `{"name":"New name"}`, and `DELETE` at `/api/project-templates/{template_id}`. The preview returns counts and ordered section types per song and version. Saving and renaming share an account lock. Duplicate names return 409, and missing or inaccessible templates return 404. Confirming deletion removes only the snapshot.

在草稿库「项目 → 项目模板」中选择「预览模板」查看歌曲数、版本数和段落顺序。选择「重命名模板」修改名称，或选择「删除模板」后核对名称并点击「确认删除」。保存和重命名共用账号锁，同名返回 409，不存在或无权访问均返回 404。确认删除仅移除模板快照。

在草稿庫「專案 → 專案範本」中選擇「預覽範本」查看歌曲數、版本數和段落順序。選擇「重新命名範本」修改名稱，或選擇「刪除範本」後核對名稱並點選「確認刪除」。儲存和重新命名共用帳號鎖，同名回傳 409，不存在或無權存取均回傳 404。確認刪除只會移除範本快照。

<a id="s71"></a>

### S71 · Batch version actions / 版本树批量操作 / 版本樹批次操作

In a saved draft’s version tree, use **Select**, then **Favorite selected**, **Unfavorite selected** or **Preview deletion**. **Delete listed leaves** also removes associated lyrics and blind results. Parents and drafts referenced by jobs are kept. POST `/api/songs/{song_id}/versions/batch` accepts 1–100 distinct `version_ids` and an `action` of `favorite`, `unfavorite`, `preview_delete` or `delete`. The UI submits only confirmed leaves. The server checks all children before deleting any selected node. Replies preserve input order. Inaccessible IDs return `unavailable`.

在已保存草稿的版本树点击「选择」，每批选择 1 至 100 个版本，使用「批量收藏」「批量取消收藏」或「预览删除清单」。点击「确认删除清单中的叶子版本」后重新检查整棵树，删除版本也会删除关联歌词和盲听战绩。父版本和被生成任务引用的草稿均保留，按请求顺序逐项反馈。

在已儲存草稿的版本樹點選「選取」，每批選取 1 至 100 個版本，使用「批次加入收藏」「批次取消收藏」或「預覽刪除清單」。點選「確認刪除清單中的葉節點版本」後重新檢查整棵樹，刪除版本也會刪除關聯歌詞和盲聽戰績。父版本和被生成任務引用的草稿均保留，依請求順序逐項回報。

<a id="s72"></a>

### S72 · Project statistics / 项目统计 / 專案統計

Open **Project statistics** in the draft library’s **Projects** list or choose **Project details → View statistics**. Use **Refresh statistics** for a new snapshot. English is the default. The project language selector changes both entries and the panel. The version tree has its own language buttons.

在草稿库「项目」列表中点击「项目统计」，或选择「项目详情 → 查看统计」。点击「刷新统计」重新读取。默认英文，使用「项目语言」切换两个入口和面板的语言。版本树可单独切换语言。

在草稿庫「專案」清單中點選「專案統計」，或選擇「專案詳情 → 查看統計」。點選「重新整理統計」重新載入。預設英文，使用「專案語言」切換兩個入口和面板的語言。版本樹可單獨切換語言。

Authenticated `GET /api/projects/{project_id}/stats` counts songs, saved versions and jobs in the selected project. Each queued, running, succeeded, failed or cancelled job counts once, even after deleting its output version. A retry with a new job ID counts separately. Successful settlements contribute the amount held minus the amount returned. Successful older jobs without a hold use their recorded cost. Full refunds and unused amounts from partial settlements count as returned credits. Pending holds and top-ups are excluded. An empty project shows zero counts and a prompt to save a draft. Missing and inaccessible projects both return 404.

统计仅覆盖当前账号所选项目的歌曲、已保存版本和生成任务，任务按排队中、运行中、已成功、已失败、已取消分列。删除输出版本不会删除任务，新任务编号的重试单独计数。消耗按成功结算的预扣减退回差额计算，无预扣的旧成功任务按记录成本计算。全额退款和部分结算退回的差额都计入退还，未结算预扣和充值不计入。空项目显示零值并提示保存草稿，不存在或无权访问均返回 404。

統計只涵蓋目前帳號所選專案的歌曲、已儲存版本和生成任務，任務依排隊中、執行中、已成功、已失敗、已取消分列。刪除輸出版本不會刪除任務，新任務編號的重試單獨計數。消耗按成功結算的預扣減去退回差額計算，無預扣的舊成功任務按記錄成本計算。全額退款和部分結算退回的差額都計入退還，未結算預扣和儲值不列入。空專案顯示零值並提示儲存草稿，不存在或無權存取均回傳 404。

`last_activity_at` uses the latest project, song, version, lyric, job, settlement or blind round timestamp. Migration `0024_project_version_activity.sql` tracks version metadata changes and deletions. Empty projects use the project timestamp.

最近活动取项目、歌曲、版本、歌词、任务、结算和盲听记录的最新时间。迁移 0024 记录版本元数据变更和删除时间，空项目使用项目时间。

最近活動取專案、歌曲、版本、歌詞、任務、結算和盲聽記錄的最新時間。遷移 0024 記錄版本中繼資料變更和刪除時間，空專案使用專案時間。

<a id="s75"></a>

### S75 · Queue priority / 队列优先级 / 佇列優先順序

Open a saved draft → **Queue priority**. **Queue and history language** defaults to English. The position is shared across accounts. A gap between two of your rows can represent other jobs. **Raise priority** and **Lower priority** swap adjacent previews within the signed-in account across songs. The list shows an empty state when there are none. The authenticated `GET /api/generations/queue` returns ordered `items` and counts at one `queue_version`. Send that version and `action` (`raise` or `lower`) to `POST /api/generations/{id}/priority`. The existing queue lock serializes moves with worker claims, pause and cancellation. Other accounts’ targets return 404. A stale version or a job that left the queue returns 409. Refresh both views before trying again. History still supports `up`, `down` and `top` in shared order.

打开已保存草稿 →「队列优先级」。「队列与生成历史语言」默认英文。位置按共享队列计算，本人的两项任务之间可能有其他任务。点击「提升优先级」或「降低优先级」，仅交换本账号跨歌曲相邻的两个试听任务。无任务时显示空态。队列接口同一快照返回有序列表、数量和版本。调序带上版本号，与领取、暂停和取消共用队列锁。其他账号的任务返回 404，过期版本或任务已离队返回 409，刷新队列与历史后再试。历史中的上移、下移和置顶仍按共享顺序操作。

開啟已儲存草稿 →「佇列優先順序」。「佇列與生成歷史語言」預設英文。位置依共用佇列計算，本人的兩項任務之間可能有其他任務。點選「提高優先順序」或「降低優先順序」，只交換本帳號跨歌曲相鄰的兩項試聽任務。沒有任務時顯示空白提示。佇列介面以同一份快照回傳有序清單、數量和版本。調序帶上版本號，與領取、暫停和取消共用佇列鎖。其他帳號的任務回傳 404，過期版本或任務已離開佇列回傳 409，重新整理佇列與歷史後再試。歷史中的上移、下移和置頂仍依共用順序操作。

Apply [0025](../server/migrations/0025_generation_queue_wait.sql) after 0024. The view averages the last 20 valid running-to-success intervals for individual preview attempts across the service, defaulting to one second without samples. Wait in seconds is the larger of remaining retry delay and one second plus the mean multiplied by running and unpaused jobs ahead, rounded up. Paused previews keep their shared position with a null wait. Exercise the SQL on synthetic data in `web/tests/queueDispatch.test.mjs`.

在 0024 后应用 0025。取全服务最近最多 20 次成功试听同一次尝试从运行到成功的有效时长均值，无样本按一秒。均值乘以运行中和前方未暂停的任务总数，向上取整后加一秒，与剩余重试延迟取较大值。暂停保留共享位置，等待时间为空。使用上述合成 SQL 测试验证。

在 0024 後套用 0025。取全服務最近最多 20 次成功試聽同一次嘗試從執行到成功的有效時長平均值，沒有樣本時採一秒。平均值乘以執行中和前方未暫停的任務總數，無條件進位後加一秒，與剩餘重試延遲取較大值。暫停保留共用位置，等待時間為空。使用上述合成 SQL 測試驗證。

<a id="s76"></a>

### S76 · Compare versions / 版本对比 / 版本比較

Open a saved draft → **Version tree → Compare versions**. Use **Choose version A** and **Choose version B** in the complete song tree, or reuse **Set as A** and **Set as B**. **Version tree language** defaults to English. Empty and single-version trees explain what is missing. Authenticated `GET /api/versions/{version_id}/compare/{other_id}` reads both saved snapshots in order. A repeated ID returns 400, different owned songs return 409 and missing or inaccessible versions return 404 without content. The view aligns saved lyric lines, highlights changed parameter paths, and shows each version’s model, credits spent and creation time. The parameter list excludes source references and embedded lyrics. Switching the pair cancels the old request. Choose **Close version comparison** to return to playback and restoration.

打开已保存草稿 →「版本树 → 版本对比」，用「选择版本 A」和「选择版本 B」从完整版本树选择，或沿用「设为 A」「设为 B」的选择。「版本树语言」默认英文。无版本或只有一版时显示提示。接口按顺序读取两份已保存快照。重复版本返回 400，本人跨歌曲返回 409，缺失或越权返回 404 且不返回内容。并排对齐歌词并高亮逐行增删，标记生成参数差异，显示模型、消耗积分和创建时间。参数不含来源引用和内嵌歌词。改选中止旧请求，点击「关闭版本对比」后可继续试听或恢复歌词。

開啟已儲存草稿 →「版本樹 → 版本比較」，用「選擇版本 A」和「選擇版本 B」從完整版本樹選擇，或沿用「設為 A」「設為 B」的選擇。「版本樹語言」預設英文。沒有版本或只有一版時顯示提示。介面依序讀取兩份已儲存快照。重複版本回傳 400，本人跨歌曲回傳 409，缺少版本或未授權回傳 404 且不回傳內容。並排對齊歌詞並標示逐行增刪與生成參數差異，顯示模型、消耗點數和建立時間。參數不含來源參照和內嵌歌詞。改選中止舊請求，點選「關閉版本比較」後可繼續試聽或還原歌詞。

While batch deletion is pending, A and B remain editable. The comparison reducer checks confirmed deletions against the latest selection. Deleting V34 preserves a new V12/V56 pair and clears a current V12/V34 pair.

等待批量删除结果时可改选 A、B。收到回执后按最新选择核对实际删除的版本。删除 V34 会保留新选的 V12/V56，清空仍包含 V34 的 V12/V34。

等待批次刪除結果時可改選 A、B。收到回應後按最新選擇核對實際刪除的版本。刪除 V34 會保留新選的 V12/V56，清除仍包含 V34 的 V12/V34。

<a id="s77"></a>

### S77 · Project trash / 项目回收站 / 專案資源回收筒

In the draft library, choose **Projects → Move to trash → Confirm move to trash**. Open **Project trash** to see deletion times. Choose **Restore project** or **Delete permanently → Confirm permanent deletion**. Check the project name before confirming. Permanent deletion cannot be undone. Use **Refresh projects** after a conflict or lost response. The empty list and all actions follow **Project language**, which defaults to English.

在草稿库选择「项目 → 移入回收站 → 确认移入回收站」。打开「项目回收站」查看删除时间，选择「恢复项目」或「彻底删除 → 确认彻底删除」。确认前核对项目名，彻底删除不可撤销。冲突或响应丢失时点击「刷新项目」。空态和所有操作跟随「项目语言」，默认英文。

在草稿庫選擇「專案 → 移到資源回收筒 → 確認移到資源回收筒」。開啟「專案資源回收筒」查看刪除時間，選擇「還原專案」或「永久刪除 → 確認永久刪除」。確認前核對專案名稱，永久刪除無法復原。發生衝突或回應遺失時點選「重新整理專案」。空白提示及所有操作跟隨「專案語言」，預設英文。

Apply [0026](../server/migrations/0026_project_trash.sql) after 0025 and deploy the API and worker together. Authenticated `DELETE /api/projects/{project_id}` sets `deleted_at`. Read `GET /api/projects/trash?limit=21&offset=0` in descending deletion order. Send the exact timestamp in `deleted_at` to `POST /api/projects/{project_id}/restore` or `DELETE /api/projects/{project_id}/purge`. Purge also requires `confirm: true`. Successful writes return 204. Missing or foreign projects return 404. Stale actions and running jobs return 409. Finish or cancel running jobs first.

在 0025 后应用 0026，同步升级 API 和 worker。删除写入删除时间，回收站按删除时间倒序分页。恢复与彻底删除原样回传时间，保留微秒，彻底删除另需明确确认。成功返回 204，缺失或越权返回 404，过期操作或仍有运行中的任务返回 409。请先等待任务完成或取消。

在 0025 後套用 0026，同步升級 API 和 worker。刪除寫入刪除時間，資源回收筒按刪除時間反向分頁。還原與永久刪除原樣回傳時間，保留微秒，永久刪除另需明確確認。成功回傳 204，缺少專案或未授權回傳 404，過期操作或仍有執行中的任務回傳 409。請先等待任務完成或取消。

The queue lock serializes changes with dispatch and advances the queue version. Trashed songs disappear from drafts, version reads, project statistics, job history, estimates and bulk actions. Queued jobs keep their priorities and holds. Restoration respects the account pause. Purge refunds pending holds and cascades through songs, versions, lyrics, jobs, events, song genes and blind results. The worker removes audio from a durable cleanup list after commit. Account ledger entries, templates and independent copies remain.

操作与调度共用队列锁，队列版本随之更新。回收站中的歌曲不参与草稿、版本、项目统计、任务历史、估时及批量操作。排队任务保留顺序和预扣，恢复后遵守账号暂停设置。彻底删除时退回待处理预扣，级联清理歌曲、版本、歌词、任务、事件、歌曲基因和盲听记录。事务提交后由 worker 根据持久清单删除音频。账号流水、模板和独立副本保留。

操作與排程共用佇列鎖，佇列版本隨之更新。資源回收筒中的歌曲不列入草稿、版本、專案統計、任務歷史、估時及批次操作。排隊任務保留順序和預扣，還原後遵守帳號暫停設定。永久刪除時退回待處理預扣，連帶清理歌曲、版本、歌詞、任務、事件、歌曲基因和盲聽紀錄。交易提交後由 worker 根據持久清單刪除音訊。帳號明細、範本和獨立副本保留。

<a id="s80"></a>

### S80 · Version milestones / 版本里程碑 / 版本里程碑

- **Version tree** → **Add tag** → **Match all selected tags**. Choose **Mark milestone**. **Pinned milestones** links to the visible nodes in the current order. Use **Milestones** to narrow the tree and **Remove milestone** to unpin one version.
- **版本树** → **添加标签** → **匹配全部所选标签**。点击**标记里程碑**，从**置顶里程碑**跳到筛选结果中的节点。可选**只看里程碑**或逐个**取消里程碑**。
- **版本樹** → **新增標籤** → **符合所有已選標籤**。點選**標記里程碑**，從**置頂里程碑**跳到篩選結果中的節點。可選**只看里程碑**或逐一**取消里程碑**。

Migration `0027_version_milestones.sql` defaults existing rows to false. Authenticated `PUT /api/versions/{version_id}/milestone` accepts only `{"milestone":true}` or `{"milestone":false}`. It returns 204 for repeated choices and 404 for missing, trashed or foreign versions. Clones and new templates preserve the flag. Older templates default to false. The change never touches releases, tags, credits or parent links.

<a id="s81"></a>

### S81 · Selected jobs / 所选任务批量处理 / 所選任務批次處理

- **Generation history → Select job**. For failures choose **Preview selected retries → Confirm selected retries**. For queued or running jobs choose **Preview selected cancellations → Confirm selected cancellations**. Check the individual results, including hidden rows, then choose **Clear job selection**.
- **生成历史 → 选择任务**。失败项用**预览所选重试 → 确认重试所选任务**。排队中和生成中用**预览所选取消 → 确认取消所选任务**。核对逐项回执，包括筛选隐藏的项，再点**清空任务选择**。
- **生成歷史 → 選取任務**。失敗項目用**預覽所選重試 → 確認重試所選任務**。排隊中和生成中用**預覽所選取消 → 確認取消所選任務**。核對逐項回執，包含篩選隱藏的項目，再點**清空任務選取**。

Authenticated `POST /api/songs/{song_id}/generations/batch` takes `action` (retry or cancel), `queue_version` and 1–50 unique `job_ids`. Omit `confirmed_credits` for a read-only preview. Confirm by echoing the per-item amounts in order. Zero cannot authorize a write. Each latest, fully refunded failure can reserve 5 credits from the available balance in selection order. Cancellation returns the actual open hold. Rows outside the active song and account are unavailable. The server locks and rechecks each job and uses savepoints. A stale queue returns 409. Review a new preview after conflicts or uncertain receipts. If any job has insufficient credits, use **Preview selected retries** again after a top-up. This preserves selection order and requires confirmation of the new amounts.

重试仅限已全额退款的最新失败任务，按选择顺序每项冻结 5 积分。取消退回实际冻结额。仅限本人当前歌曲，预览不记账，金额为零的项不会执行。冲突或无法确认回执时请重新预览。若有任务积分不足，补充积分后可再次点击**预览所选重试**，保留选择顺序，核对新金额后再确认。

重試僅限已全額退款的最新失敗任務，依選取順序每項凍結 5 積分。取消退回實際凍結額。僅限本人目前歌曲，預覽不記帳，金額為零的項目不會執行。衝突或無法確認回執時請重新預覽。若有任務積分不足，補充積分後可再次點選**預覽所選重試**，保留選取順序，核對新金額後再確認。

<a id="s82"></a>

### S82 · Project export / 项目整包导出 / 專案整包匯出

- **Projects → Export project → View manifest → Download verified archive**. Use **Prepare a new archive** to include later changes. An empty project exports its details and four empty lists.
- **项目 → 导出项目 → 查看清单 → 下载已校验的项目包**。修改后可**重新打包**。空项目保留项目信息及四个空列表。
- **專案 → 匯出專案 → 檢視清單 → 下載已校驗的專案封存檔**。變更後可**重新封裝**。空專案保留專案資訊與四個空清單。

Authenticated `GET /api/projects/{project_id}/export` returns a private, uncached POSIX TAR snapshot from a read-only repeatable-read transaction. A missing, foreign or trashed project returns 404. Apply migration 0027 before deploying. `project.json` contains project metadata. Arrays in `songs.json`, `versions.json`, `lyrics.json` and `generations.json` link by IDs. `manifest.json` identifies the project and format version and records each document’s path, row count, byte length and SHA-256 digest. The browser verifies the layout, digests, counts and references before enabling download. Use HTTPS or localhost for Web Crypto. These checks detect corruption. They do not authenticate the publisher of a modified archive.

仅导出本人未移入回收站的项目。浏览器通过 HTTPS 或 localhost 校验全部文件的字节数、记录数、SHA-256 和关联关系。校验失败会阻止下载。导出不消耗积分，不含音频、供应商原始响应和账务流水。

僅匯出本人未移至資源回收筒的專案。瀏覽器透過 HTTPS 或 localhost 校驗所有檔案的位元組數、記錄數、SHA-256 與關聯。校驗失敗會阻止下載。匯出不消耗積分，不含音訊、供應商原始回應與帳務明細。

<a id="s86"></a>
### S86 · Preview stages / 试听生成步骤 / 試聽產生步驟

Save a new revision and choose **Generate preview**. The local provider produces a one-second WAV without a key. Choose **Cancel this preview** while it runs, or use **Simulate one failure** on a fresh revision and then **Retry generation**. Final failure and cancellation return the 5 reserved credits. The retry uses the saved inputs and charges once on success. In **Generation history**, **Show progress events** reads a finished job's attempts without submitting work. **Reload events** repeats only that read.

保存新修订后点击「生成试听」，本地供应商无需密钥即可生成一秒 WAV。运行中可点击「取消本次试听」，也可在未提交过的修订上点击「模拟失败一次」，然后「重试生成」。最终失败和取消退回冻结的 5 积分，手动重试清除故障标记，成功后只扣一次。「生成历史」中点击已结束任务的「查看进度事件」可逐次回看。「重新加载事件」只重读进度。

儲存新修訂後點選「生成試聽」，本機供應商無需金鑰即可產生一秒 WAV。執行中可點選「取消本次試聽」，也可在未提交過的修訂上點選「模擬失敗一次」，然後「重試生成」。最終失敗和取消會退回凍結的 5 點積分，手動重試清除故障標記，成功後只扣一次。「生成歷史」中點選已結束任務的「查看進度事件」可逐次回看。「重新載入事件」只重新讀取進度。

Apply migration `0028_preview_stages.sql` before starting the updated worker. Authenticated `GET /api/jobs/{id}/events` replays the caller's active-project job in sequence order. Each `running` attempt may include `stage` values `preparing`, `rendering` and `saving`. Older events omit this field. A failed snapshot can end at preparation. The worker checks ownership, attempt and lease at each checkpoint. Only a committed terminal result confirms a saved version. Wait estimates use the original claim time.

先应用迁移 `0028_preview_stages.sql`。进度流仅返回本人未移入回收站的项目任务。旧事件不含阶段，校验失败可止于准备步骤。每一步都核对归属、尝试次数和租约。保存版本以提交后的终态为准，等待估算从领取任务开始计算。

先套用遷移 `0028_preview_stages.sql`。進度串流僅回傳本人未移至資源回收筒的專案任務。舊事件不含階段，驗證失敗可止於準備步驟。每一步都核對歸屬、嘗試次數和租約。儲存版本以提交後的終態為準，等待估算從領取任務開始計算。

<a id="s87"></a>
### S87 · Credit ledger / 积分账本 / 積分帳本

Sign in and choose **Credits** to open **Credit ledger** (`/credits`). Select a **Project**, enter a **Job ID**, or use both and choose **Apply filters**. **Filter by this job** shows related postings. **Refresh ledger**, **Try again**, and page changes preserve pending edits. Only applied filters affect the results. **Clear filters** returns to all entries. **Account reconciliation** always compares both available and frozen credits with the complete ledger.

登录后点击「积分」打开「积分账本」（`/credits`）。选择「项目」、输入「任务 ID」或组合使用，点击「应用筛选」。点击「只看此任务」查看关联流水。「刷新账本」、「重试」和翻页保留尚未应用的输入，结果仍按已应用的条件查询。「清除筛选」恢复所有记录。「账户对账」始终用全部流水核对可用和冻结中的积分。

登入後點選「積分」開啟「積分帳本」（`/credits`）。選擇「專案」、輸入「任務 ID」或合併使用，點選「套用篩選」。點選「只看此任務」查看關聯流水。「重新整理帳本」、「重試」和換頁會保留尚未套用的輸入，結果仍依已套用的條件查詢。「清除篩選」恢復所有紀錄。「帳戶對帳」一律使用全部流水核對可用及凍結中的積分。

Authenticated `GET /api/credits/audit` uses one read-only snapshot. The optional `project_id` and `job_id` restrict the matching totals and entries. Only the entries use `limit` and `offset`. Amounts are decimal strings. A 20-credit freeze followed by a 12-credit charge releases 8 credits. Retained postings lose project and job labels while their project is in the trash or after permanent deletion.

只读快照中，筛选合计覆盖全部匹配记录，只有明细分页。金额以十进制字符串传输。冻结 20 积分后实际扣款 12，会退回 8。项目移入回收站或永久删除后，保留流水并隐藏项目及任务关联。

唯讀快照中的篩選合計涵蓋全部符合條件的紀錄，只有明細分頁。金額以十進位字串傳輸。凍結 20 點積分後實際扣款 12 點，會退回 8 點。專案移至資源回收筒或永久刪除後，保留流水並隱藏專案及任務關聯。

<a id="s90"></a>

### S90 · Project credit budget / 项目积分预算 / 專案積分預算

In **Projects**, choose **Budget & usage** to open **Project credit budget**. Enter a non-negative whole number in **Budget credits** and choose **Save budget**. Migration `0029_project_budgets.sql` sets a default of 100 credits for existing and new projects. The **Budget ledger** lists up to 100 recent reservations, charges and refunds. Projects without entries still show their cap.

在「项目」中点击「预算与用量」，打开「项目积分预算」。在「预算积分」中填写非负整数，点击「保存预算」。迁移 `0029_project_budgets.sql` 为已有和新建项目设置 100 积分的默认上限。「预算账本」显示最近 100 条冻结、扣款和退回流水。没有流水的项目仍显示上限。

在「專案」中點選「預算與用量」，開啟「專案積分預算」。在「預算積分」中填寫非負整數，點選「儲存預算」。遷移 `0029_project_budgets.sql` 為既有與新建專案設定 100 點積分的預設上限。「預算帳本」顯示最近 100 筆凍結、扣款與退回明細。沒有明細的專案仍會顯示上限。

Authenticated `GET` and `PUT /api/projects/{project_id}/budget` are scoped to the current account. Send `budget_credits` to change the cap. A value below the sum of **Used** and **Reserved** returns HTTP 409 (`project_budget_conflict`). The form keeps the edited value. Before reserving credits for a preview, the server locks the project row and checks whether used credits plus active reservations plus 5 exceeds the cap. Equality passes. An excess returns HTTP 402 (`project_budget_exceeded`) before the reservation or job is written. The account balance is checked separately.

`GET` 和 `PUT /api/projects/{project_id}/budget` 需要登录，仅限当前账号。提交 `budget_credits` 修改上限。低于「已用」与「已预留」之和时返回 HTTP 409（`project_budget_conflict`），表单保留输入。试听预扣前，服务端锁定项目行，检查已用积分、在途预留和本次 5 积分的总和。恰好达到上限可以通过。超出上限则在写入预扣或任务前返回 HTTP 402（`project_budget_exceeded`）。账号余额另行检查。

`GET` 和 `PUT /api/projects/{project_id}/budget` 需要登入，僅限目前帳號。提交 `budget_credits` 修改上限。低於「已用」與「已預留」之和時回傳 HTTP 409（`project_budget_conflict`），表單保留輸入。試聽預扣前，伺服器鎖定專案資料列，檢查已用積分、進行中的預留及本次 5 點積分的總和。剛好達到上限可以通過。超出上限則在寫入預扣或任務前回傳 HTTP 402（`project_budget_exceeded`）。帳號餘額另行檢查。

<a id="s91"></a>

### S91 · Project Take A/B / 项目试听 A/B / 專案試聽 A/B

In **Projects**, choose **Take A/B** to open **Project Take A/B**. Select two distinct saved takes with audio from the same project. They can belong to different songs. Choose **Start blind comparison** and switch between **Take A** and **Take B** in the shared player. After playback has started for both, select **Choose this winner** on the preferred take. The cards reveal the song titles and version numbers, mark the winner and refresh **Take comparison history**. An incomplete start response leaves the selections in place for another attempt.

在「项目」中点击「试听 A/B」，打开「项目试听 A/B」。从同一项目中选择两个不同的已保存音频版本，可以来自不同歌曲。点击「开始盲选对比」，在同一个播放器中切换「试听 A」和「试听 B」。两版都开始播放过后，点击喜欢的版本上的「选为胜者」。卡片会显示歌名和版本号、标记胜者，并刷新「试听对比历史」。如果启动响应不完整，页面会保留选择，方便再次开始。

在「專案」中點選「試聽 A/B」，開啟「專案試聽 A/B」。從同一專案選擇兩個不同的已儲存音訊版本，可以來自不同歌曲。點選「開始盲選比較」，在同一個播放器中切換「試聽 A」與「試聽 B」。兩版都開始播放過後，在喜歡的版本上點選「選為勝者」。卡片會顯示歌名與版本號、標記勝者，並重新整理「試聽比較歷史」。若啟動回應不完整，頁面會保留選擇，方便再次開始。

Migration `0030_project_take_comparisons.sql` stores rounds per project. The following routes require a session and share the base path `/api/projects/{project_id}/take-comparison`.

迁移 `0030_project_take_comparisons.sql` 按项目保存轮次。以下接口需要登录，共用路径前缀 `/api/projects/{project_id}/take-comparison`。

遷移 `0030_project_take_comparisons.sql` 依專案儲存輪次。以下介面需要登入，共用路徑前綴 `/api/projects/{project_id}/take-comparison`。

| Request / 请求 / 請求 | English | 简体中文 | 繁體中文 |
| --- | --- | --- | --- |
| `GET /takes` | List up to 200 saved versions linked to audio and a generation job. | 最多列出 200 个关联音频与生成任务的已保存版本。 | 最多列出 200 個關聯音訊與生成任務的已儲存版本。 |
| `POST` | Send distinct `a_id` and `b_id` values to start a round in the selected order. | 提交不同的 `a_id` 和 `b_id`，按选择顺序开始一轮。 | 提交不同的 `a_id` 與 `b_id`，依選擇順序開始一輪。 |
| `PUT /{round_id}` | Send either version ID as `winner_id`. Repeating the same vote is idempotent. Changing the winner returns HTTP 409. | 以其中一个版本 ID 作为 `winner_id`。重复投给同一版本结果不变，改投返回 HTTP 409。 | 以其中一個版本 ID 作為 `winner_id`。重複投給同一版本結果不變，改投回傳 HTTP 409。 |
| `GET /history` | Return the latest 20 completed rounds by play time. | 按播放时间返回最近 20 个已完成轮次。 | 依播放時間回傳最近 20 個已完成輪次。 |

<a id="s92"></a>

### S92 · Provider health and model catalog / 供应商连接健康检查与模型目录 / 供應商連線健康檢查與模型目錄

Sign in and choose **Settings** to open **Provider settings** at `/settings/providers`. The page checks the **Simulated provider** on entry. **Connection**, **Latency** and **Last checked** describe that attempt. Choose **Check again** to refresh. The **Model catalog** lists each model ID and capability. Use the page language selector to switch between English, Simplified Chinese and Traditional Chinese without repeating the check.

登录后点击「设置」，打开「供应商设置」（`/settings/providers`）。页面会自动检查「模拟供应商」，显示当次的「连接状态」「延迟」和「最近检查时间」。点击「重新检查」刷新结果。「模型目录」列出模型 ID 和用途。页面语言可切换为英文、简体中文或繁体中文，切换时不会重复检查。

登入後點選「設定」，開啟「供應商設定」（`/settings/providers`）。頁面會自動檢查「模擬供應商」，顯示當次的「連線狀態」「延遲」與「最近檢查時間」。點選「重新檢查」更新結果。「模型目錄」列出模型 ID 與用途。頁面語言可切換為英文、簡體中文或繁體中文，切換時不會重複檢查。

| Model ID / 模型 ID | English | 简体中文 | 繁體中文 |
| --- | --- | --- | --- |
| `mock-music` | Music preview | 音乐试听 | 音樂試聽 |
| `mock-text` | Text generation | 文本生成 | 文字生成 |
| `mock-image` | Image generation | 图像生成 | 影像生成 |

The page sends a public, credential-free `GET /api/providers/health` with caching disabled. Each request checks the local mock without contacting a live provider, creating a job or spending credits. The server returns `provider`, `status`, `retryable`, `latency_ms`, `checked_at` (UTC) and `models`. Latency measures the server's local check. The page shows the timestamp in local time. Music preview continues to use the static registry at `GET /api/providers/status`.

页面调用公开只读接口 `GET /api/providers/health`，不携带凭据，也不缓存结果。每次请求只检查本地模拟供应商，不访问真实供应商、不创建任务、不扣积分。响应包含 `provider`、`status`、`retryable`、`latency_ms`、`checked_at`（UTC）和 `models`。延迟为服务端本地检查耗时，时间按用户本地时区显示。音乐试听仍通过 `GET /api/providers/status` 读取静态登记信息。

頁面呼叫公開唯讀介面 `GET /api/providers/health`，不攜帶憑證，也不快取結果。每次請求只檢查本機模擬供應商，不存取真實供應商、不建立任務、不扣積分。回應包含 `provider`、`status`、`retryable`、`latency_ms`、`checked_at`（UTC）與 `models`。延遲為伺服器本機檢查耗時，時間依使用者的本地時區顯示。音樂試聽仍透過 `GET /api/providers/status` 讀取靜態登錄資訊。

The server allows 3 seconds for the probe. The page aborts a request after 8 seconds and ignores late replies. A failed check clears the previous catalog. For a transient failure, timeout or unreadable response, choose **Retry check**. If the server reports a non-retryable failure, review the configuration before choosing **Check again**. A successful check with an empty list displays **No models are available.**

服务端检查限时 3 秒。页面等待 8 秒后会中止请求并忽略迟到的响应。检查失败时清除旧目录。临时故障、超时或无法读取响应时，点击「重试检查」。若服务端标记故障不可重试，请先核对配置，再点击「重新检查」。连接成功但列表为空时，页面显示「暂无可用模型。」

伺服器檢查限時 3 秒。頁面等待 8 秒後會中止請求並忽略遲到的回應。檢查失敗時清除舊目錄。暫時性故障、逾時或無法讀取回應時，點選「重試檢查」。若伺服器標記故障無法重試，請先核對設定，再點選「重新檢查」。連線成功但清單為空時，頁面顯示「暫無可用模型。」

For a one-off API check, append one of the query strings below to `/api/providers/health`. The settings page always sends the plain request. Each valid simulation returns HTTP 200 and an empty `models` array. Unknown or repeated parameters return HTTP 400.

通过接口验证单次模拟时，在 `/api/providers/health` 后追加下表中的一个查询串。设置页始终请求无参数地址。有效模拟均返回 HTTP 200 和空的 `models` 数组。未知或重复参数返回 HTTP 400。

透過介面驗證單次模擬時，在 `/api/providers/health` 後加上下表中的一個查詢字串。設定頁一律請求無參數網址。有效模擬均回傳 HTTP 200 與空的 `models` 陣列。未知或重複參數回傳 HTTP 400。

| Query / 查询 / 查詢 | `status` | `retryable` |
| --- | --- | --- |
| `?simulate=failure` | `failed` | `true` |
| `?simulate=timeout` | `timeout` | `true` |
| `?simulate=empty` | `connected` | `false` |

<a id="s95"></a>

### S95 · Rhyme & rhythm / 韵脚与节奏 / 韻腳與節奏

In a new or reopened draft, choose **Rhyme & rhythm → Analyze lyrics** below **Add section**. The editor sends the text currently on screen, including unsaved changes. Editing, adding, moving or deleting a section clears the report and aborts an outstanding request. **Analysis language** switches between English (default), Simplified Chinese and Traditional Chinese without another request.

新建或重开草稿，在「添加段落」下方选择「韵脚与节奏 → 分析歌词」。编辑器提交当前文本，包括未保存的修改。编辑、增删或移动段落会清除报告并中止在途请求。「分析语言」默认英文，可切换简体中文和繁体中文，无需重新请求。

新建或重新開啟草稿，選擇「韻腳與節奏 → 分析歌詞」。編輯器送出目前文字，包括尚未儲存的修改。編輯、新增、刪除或移動段落會清除報告並中止進行中的請求。「分析語言」預設英文，可切換簡體中文和繁體中文，無需重新請求。

Authenticated `POST /api/drafts/analyze` accepts an ordered array of section texts. A request may contain 1–32 sections, up to 4,000 Unicode code points per section and 1–512 lines containing letters or numbers. Empty sections, blank lines and punctuation-only lines retain their positions. Invalid input returns 400. A successful response uses `Cache-Control: no-store`. Analysis never saves a version, creates a job or reserves credits.

登录后向 `POST /api/drafts/analyze` 提交按顺序排列的段落文本数组。允许 1–32 段，每段最多 4000 个 Unicode 码点，含字母、汉字或数字的有效行共 1–512 行。空段、空行和纯标点行保留原位置。无效输入返回 400，成功响应禁止缓存。分析不保存版本、不创建任务、不预留积分。

登入後向 `POST /api/drafts/analyze` 提交依序排列的段落文字陣列。允許 1–32 段，每段最多 4000 個 Unicode 碼點，含字母、漢字或數字的有效行共 1–512 行。空段、空行和純標點行保留原位置。無效輸入回傳 400，成功回應禁止快取。分析不儲存版本、不建立任務、不預留積分。

```json
{"sections":["方格微光！\n\n紙船過江。", "", "Orbit LIGHT...\nCopper night!"]}
```

| Field / 字段 / 欄位 | English | 简体中文 | 繁體中文 |
| --- | --- | --- | --- |
| `section`, `line` | One-based source positions. The second result above is 1.3. | 原段号和行号从 1 开始，上例第二条为 1.3。 | 原段號與行號從 1 開始，上例第二筆為 1.3。 |
| `characters`, `syllables` | Count letters and digits. Estimate one syllable per Han character or digit and use vowel groups for English. | 字数不含空白和标点。汉字和数字逐字估算音节，英文按元音组合估算。 | 字數不含空白和標點。漢字與數字逐字估算音節，英文按母音組合估算。 |
| `ending`, `rhyme`, `group` | Highlight matching endings by number and color. 光 and 江 share `ang`. LIGHT and night share `ight`. | 同韵结尾按组号着色。光与江同属 `ang`，LIGHT 与 night 同属 `ight`。 | 同韻結尾依組號著色。光與江同屬 `ang`，LIGHT 與 night 同屬 `ight`。 |
| `typical_syllables`, `regularity` | Median rounded up. Average the smaller of each count and the median divided by the larger, then round to a percentage. One line returns `null` for regularity. | 中位数向上取整。逐行用音节数和中位数中的较小值除以较大值，取平均后四舍五入为百分比。仅一行时整齐度为 `null`。 | 中位數向上取整。逐行用音節數和中位數中的較小值除以較大值，取平均後四捨五入為百分比。僅一行時整齊度為 `null`。 |
| `suggestions` | Zero-based `line_index` and optional `reference_index` point into the returned `lines` array. | `line_index` 和可空的 `reference_index` 指向结果数组 `lines`，从 0 开始。 | `line_index` 和可為空的 `reference_index` 指向結果陣列 `lines`，從 0 開始。 |

The server groups Mandarin and English separately. It uses an embedded table of single-character Mandarin readings and English spelling heuristics. Polyphonic characters, irregular pronunciations and sung timing can differ. Exact normalized repeats take priority. A near repeat allows one insertion, deletion or substitution in words or characters when the shorter sequence has at least four units. Length advice requires a difference of at least two syllables and 25% of the median. Unpaired endings with a known rhyme can also prompt suggestions.

普通话和英文分开成组。服务端使用内嵌单字读音表和英文拼写规则，多音字、不规则发音及实际演唱节奏可能有差异。优先识别归一化后完全相同的行。按词或字符比较时，较短序列至少有 4 个单位，且只差一次增、删或替换，就视为近重复。偏离中位数至少 2 个音节且达到中位数的 25% 时提示调整长短。已识别但未成组的韵脚也可能触发建议。

普通話和英文分開成組。伺服器使用內嵌單字讀音表和英文拼寫規則，多音字、不規則發音及實際演唱節奏可能有差異。優先辨識正規化後完全相同的行。按詞或字元比較時，較短序列至少有 4 個單位，且只差一次新增、刪除或替換，就視為近重複。偏離中位數至少 2 個音節且達到中位數的 25% 時提示調整長短。已辨識但未成組的韻腳也可能觸發建議。

<a id="s96"></a>

### S96 · Automatic retries and failover / 自动重试与故障转移 / 自動重試與故障轉移

Apply [0031_preview_recovery.sql](../server/migrations/0031_preview_recovery.sql) after 0030 for the API and workers. Save a revision with no previous job. Expand **Music preview → Test automatic recovery**. Each button submits a simulated job. Choose a fresh revision for each scenario. **Queue and history language** controls the recovery messages and defaults to English.

API 和 worker 需要在 0030 后应用迁移 0031。保存一份尚未提交过任务的修订，展开「音乐试听 → 测试自动恢复」。每个按钮都会提交一个模拟任务，测试不同场景时分别使用新修订。恢复提示跟随「队列与生成历史语言」，默认英文。

API 和 worker 需要在 0030 後套用遷移 0031。儲存一份尚未提交過任務的修訂，展開「音樂試聽 → 測試自動復原」。每個按鈕都會提交一個模擬任務，測試不同情境時分別使用新修訂。復原提示跟隨「佇列與生成歷史語言」，預設英文。

| English | 简体中文 | 繁體中文 | `POST /api/generations` | Expected sequence / 预期顺序 / 預期順序 |
| --- | --- | --- | --- | --- |
| Simulate a retry | 模拟自动重试 | 模擬自動重試 | `"simulate_recovery":"retry_once"` | A pending → A succeeds / A 等待后原路成功 / A 等待後原路成功 |
| Simulate failover | 模拟供应商故障转移 | 模擬供應商故障轉移 | `"simulate_recovery":"failover"` | A unavailable → B rate limited → C succeeds / A 不可用 → B 限流 → C 成功 / A 無法使用 → B 限流 → C 成功 |
| Simulate repeated outages | 模拟连续故障 | 模擬連續故障 | `"simulate_recovery":"exhaust"` | A unavailable → B rate limited → C times out / C 超时后失败 / C 逾時後失敗 |
| Simulate one failure (separate button) | 模拟失败一次（独立按钮） | 模擬失敗一次（獨立按鈕） | `"simulate_failure":true` or `"simulate_recovery":"reject"` | A stops immediately / A 直接失败 / A 直接失敗 |

Add one field from the table to the authenticated submission with `draft_id` and `revision`. Omit both simulation fields for normal generation. Combining `simulate_failure: true` with `simulate_recovery` on a first submission is invalid. Manual retries and replays clear both flags. The public [provider health check](#s92) runs separately.

登录后在包含 `draft_id` 和 `revision` 的提交中增加表内一个字段。正常生成省略两个模拟字段。首次提交时不可同时启用 `simulate_failure: true` 和 `simulate_recovery`。手动重试和复刻会清除两种标记。[供应商健康检查](#s92)独立运行。

登入後在含有 `draft_id` 和 `revision` 的提交中增加表內一個欄位。正常產生時省略兩個模擬欄位。首次提交時不可同時啟用 `simulate_failure: true` 和 `simulate_recovery`。手動重試和複刻會清除兩種標記。[供應商健康檢查](#s92)獨立執行。

| Rule / 规则 / 規則 | English | 简体中文 | 繁體中文 |
| --- | --- | --- | --- |
| `provider_unavailable`, `provider_rate_limited`, `provider_timeout` | Local simulations switch from Mock A to Mock B to Mock C while attempts remain. | 还有尝试次数时，本地模拟供应商按 A → B → C 切换。 | 還有嘗試次數時，本機模擬供應商按 A → B → C 切換。 |
| `provider_pending`, `lease_expired`, `artifact_unavailable` | Retry on the same route. Pending checks count toward the limit. | 在原供应商重试，等待中的查单也计入上限。 | 在原供應商重試，等待中的查單也計入上限。 |
| `provider_auth`, `invalid_input`, `invalid_output`, `simulated_failure` | Stop immediately. Unsupported jobs and cost overflow also stop. | 立即停止。不支持的任务类型或费用溢出也会停止。 | 立即停止。不支援的任務類型或費用溢位也會停止。 |
| Backoff / 退避 | At most 3 attempts including the first. Retry at the queue tail after 1 s, then 2 s. Pauses and other jobs can increase the wait. | 首次在内最多 3 次。重试排到队尾，依次退避 1 秒、2 秒，暂停或排队可能延长等待。 | 含首次最多 3 次。重試排到佇列尾端，依序退避 1 秒、2 秒，暫停或排隊可能延長等待。 |
| Credits / 积分 / 積分 | All attempts keep one job ID and one 5-credit hold. Success settles once and creates one child version. Final failure or cancellation releases the hold. A manual retry creates a new job with a new hold. | 同一任务共用一笔 5 积分预留。成功结算一次并创建一个子版本，最终失败或取消退回预留。手动重试新建任务并重新预留。 | 同一任務共用一筆 5 點積分預留。成功結算一次並建立一個子版本，最終失敗或取消退回預留。手動重試建立新任務並重新預留。 |

During a run, the preview shows the current attempt, route and scheduled delay. After completion, choose **Generation history → Show progress events**. Authenticated `GET /api/jobs/{id}/events` reads the owner's audit trail in sequence order. The worker writes `recovery` to the status event in the same transaction as the transition. Job details and song history expose the latest decision. Older events and intermediate stage events may omit it.

运行中查看当前尝试、供应商和退避时间。结束后选择「生成历史 → 查看进度事件」。登录后通过 `GET /api/jobs/{id}/events` 按顺序读取本人任务的审计记录。worker 在状态变更的同一事务中把 `recovery` 写入状态事件。任务详情和歌曲历史展示最近一次决策，旧事件和中间步骤事件可以不含此字段。

執行中查看目前嘗試、供應商和退避時間。結束後選擇「生成歷史 → 查看進度事件」。登入後透過 `GET /api/jobs/{id}/events` 依序讀取本人任務的稽核紀錄。worker 在狀態變更的同一筆交易中把 `recovery` 寫入狀態事件。任務詳情和歌曲歷史顯示最近一次決策，舊事件和中間步驟事件可以不含此欄位。

```json
{
  "status": "queued",
  "attempts": 1,
  "error_code": "provider_unavailable",
  "recovery": {
    "provider": "mock_a",
    "next_provider": "mock_b",
    "retryable": true,
    "backoff_seconds": 1,
    "max_attempts": 3
  }
}
```

This event excerpt shows a scheduled switch. `retryable` classifies the error. When the limit is reached, a transient error still has `retryable: true`, but `status` is `failed`, `next_provider` is `null` and `backoff_seconds` is zero.

上面的事件片段表示已安排转移。`retryable` 表示错误分类。达到次数上限后，临时错误仍标为 `true`，此时状态为 `failed`，`next_provider` 为 `null`，退避秒数为 0。

上方事件片段表示已安排轉移。`retryable` 表示錯誤分類。達到次數上限後，暫時性錯誤仍標為 `true`，此時狀態為 `failed`，`next_provider` 為 `null`，退避秒數為 0。

<a id="s100"></a>

### S100 · Lyric structure / 歌词结构 / 歌詞結構

**English** · In a new or saved draft, use **Add section**, **Duplicate** and ↑/↓. Preview **Verse & chorus**, **Pop with bridge** or **AABA** before **Apply template**. The editor matches sections of each type in order. A missing chorus copies the last nonempty chorus when available. Other gaps start blank. Existing blanks stay blank and extra sections retain their order at the end. Copies are independent. A reused source chorus stays locked until the first save.

**简体中文** · 新建或打开草稿，用「添加段落」「复制」和 ↑/↓ 编辑。在「套用模板」前预览「主歌与副歌」「流行曲（含桥段）」或「AABA 曲式」。编辑器按类型依次匹配段落。缺少副歌时，若前面有非空副歌，就复制最近的一段。其他缺项留空，原有空段保持空白，多出的段落按原顺序放在末尾。副本可独立编辑。复用的来源副歌在首次保存前保持锁定。

**繁體中文** · 新建或開啟草稿，用「新增段落」「複製」和 ↑/↓ 編輯。在「套用範本」前預覽「主歌與副歌」「流行曲（含橋段）」或「AABA 曲式」。編輯器按類型依序配對段落。缺少副歌時，若前面有非空副歌，就複製最近的一段。其他缺項留空，原有空段保持空白，多出的段落按原順序放在末尾。副本可獨立編輯。沿用的來源副歌在首次儲存前保持鎖定。

| Action / 操作 | English | 简体中文 | 繁體中文 |
| --- | --- | --- | --- |
| `planStructure` | Previewing leaves the draft unchanged. Applying more than 32 sections is blocked. | 预览不改草稿。超过 32 段不能套用。 | 預覽不改草稿。超過 32 段不能套用。 |
| `POST /api/drafts/analyze` | Analyze unsaved lyrics. Select a number such as 3.2 to edit line 2 of section 3. Changes cancel pending analysis. | 可分析未保存的歌词。点 3.2 编辑第 3 段第 2 行。修改会中止正在进行的分析。 | 可分析未儲存的歌詞。點選 3.2 編輯第 3 段第 2 行。修改會中止進行中的分析。 |
| `PUT /api/drafts/{id}` | Fix starred sections before saving. Each needs 1–4,000 characters and some nonblank text. The first save sends `start` and revision 0. Later saves send the current revision and ordered sections. | 保存前修正带星号的段落。每段 1–4000 个字符，不能全为空白。首次提交含 `start` 和修订号 0，后续提交当前修订号与有序段落。 | 儲存前修正帶星號的段落。每段 1–4000 個字元，不能全為空白。首次送出含 `start` 和修訂號 0，後續送出目前修訂號與有序段落。 |

<a id="s101"></a>

### S101 · Release package / 发布包 / 發布包

**English** · In **Projects → Release package**, review one version per song. The marked release takes priority, then the latest successful music preview. If neither exists, the newest version is shown for diagnosis. For a local test, save a synthetic draft and generate a successful mock preview for each song. Choose those versions and use **Fill blank prompts** or enter up to 2,000 characters per cover prompt. Resolve every checklist item before **Prepare release package → Download release package**.

**简体中文** · 在「项目 → 发布包」逐曲核对版本。优先选正式版，其次选最近成功的音乐试听，两者都没有时显示最新版本及缺项。本地测试可为每首歌保存合成草稿，生成成功的模拟试听并选用。点「补齐空白提示词」或逐曲填写不超过 2000 个字符的封面提示词。解决所有缺项后点「准备发布包 → 下载发布包」。

**繁體中文** · 在「專案 → 發布包」逐曲核對版本。優先選正式版，其次選最近成功的音樂試聽，兩者都沒有時顯示最新版本及缺項。本機測試可為每首歌儲存合成草稿，生成成功的模擬試聽並選用。點「補齊空白提示詞」或逐曲填寫不超過 2000 個字元的封面提示詞。解決所有缺項後點「準備發布包 → 下載發布包」。

The browser checks the [S82 snapshot](#s82) from `GET /api/projects/{project_id}/export` before building `quya-release-{project_id}.tar`. Web Crypto requires HTTPS or localhost. The selected output must have its own lyrics and a successful music job with matching source, revision, provider, model, profile and attempt data. Later draft edits never replace those lyrics.

浏览器先校验 [S82 项目快照](#s82)，再生成发布包。Web Crypto 需要 HTTPS 或 localhost。所选版本必须有自己的歌词快照及成功的音乐任务，来源关联须匹配，修订号、供应商、模型、档位和尝试次数须完整。不会用后来编辑的草稿替代歌词。

瀏覽器先核對 [S82 專案快照](#s82)，再生成發布包。Web Crypto 需要 HTTPS 或 localhost。所選版本必須有自己的歌詞快照及成功的音樂任務，來源關聯須相符，修訂號、供應商、模型、檔位和嘗試次數須完整。後續編輯的草稿不會取代歌詞。

| TAR | English | 简体中文 | 繁體中文 |
| --- | --- | --- | --- |
| `versions.json` | Selected versions, parents and job IDs | 所选版本、父版本和任务编号 | 所選版本、父版本和任務編號 |
| `lyrics.json` | Output revision and ordered lyric sections | 输出版本的修订号和有序歌词段落 | 輸出版本的修訂號和有序歌詞段落 |
| `generations.json` | Matching jobs and generation metadata | 对应任务及生成元数据 | 對應任務及生成中繼資料 |
| `cover-prompts.json` | One prompt per song and selected version | 每首歌及所选版本对应的提示词 | 每首歌及所選版本對應的提示詞 |
| `manifest.json` | `quya-release` v1, project, tracks, record counts, UTF-8 byte lengths and SHA-256 hashes | 项目、曲目及四份文件的记录数、UTF-8 字节数和 SHA-256 校验值 | 專案、曲目及四份檔案的記錄數、UTF-8 位元組數和 SHA-256 校驗值 |
| `SHA256SUMS` | Checksums of all five JSON files, including the manifest | 含清单在内的五份 JSON 校验值 | 含清單在內的五份 JSON 校驗值 |

**English** · The browser rechecks the TAR before download. Changing a version or prompt invalidates the prepared file. Closing or refreshing clears local edits. The package excludes audio, images and account settings. Export costs no credits. After extraction, run `sha256sum -c SHA256SUMS` in the extracted directory.

**简体中文** · 浏览器在下载前复核 TAR。改选版本或修改提示词会使已准备的包失效，关闭或刷新会清空本地编辑。包内不含音频、图片或账号设置，导出不扣积分。解包后在解包目录执行 `sha256sum -c SHA256SUMS`。

**繁體中文** · 瀏覽器在下載前複核 TAR。改選版本或修改提示詞會使已準備的發布包失效，關閉或重新整理會清空本機編輯。封裝檔不含音訊、圖片或帳號設定，匯出不扣積分。解壓縮後在解壓縮目錄執行 `sha256sum -c SHA256SUMS`。

**Targeted synthetic tests / 定向合成测试 / 定向合成測試**

~~~sh
cd web
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 --test-reporter=spec tests/lyricStructure.test.mjs tests/ui/lyricStructure.test.mjs tests/ui/lyricAnalysis.test.mjs tests/projectExport.test.mjs tests/ui/projectExport.test.mjs tests/ui/releasePackage.test.mjs
~~~

<a id="s105"></a>

### S105 · Version discussion / 版本批注与讨论 / 版本批註與討論

**English** · Open **Version tree → Discussion** on a saved version. Choose **Whole version** or a line from the saved lyrics. The server keeps the quoted line and its lyric revision. Only unresolved threads count toward the version and project totals. A reply leaves the status unchanged. Deleting the first message removes its replies. The version tree, project list and lyric editor default to English and have independent language controls.

**简体中文** · 从「版本树 → 批注与讨论」选择「整个版本」或已保存的歌词行。服务端保留当时的歌词原文和修订号。版本和项目只统计未解决主帖，回复不改变状态。删除主帖会一并删除回复。版本树、项目列表和歌词编辑器默认英文，可分别切换语言。

**繁體中文** · 從「版本樹 → 批註與討論」選擇「整個版本」或已儲存的歌詞行。伺服器保留當時的歌詞原文和修訂號。版本與專案只計算未解決的主題，回覆不改變狀態。刪除主題會一併刪除回覆。版本樹、專案清單和歌詞編輯器預設英文，可分別切換語言。

| Interface / 接口 / 介面 | English | 简体中文 | 繁體中文 |
| --- | --- | --- | --- |
| `0032_version_discussions.sql` | Apply after 0031. Trash preserves discussions. Permanent deletion cascades. Clones and exports omit private notes. | 在 0031 后应用。移入回收站保留讨论，永久删除时级联清理。克隆和导出不复制私有批注。 | 在 0031 後套用。移入資源回收筒保留討論，永久刪除時一併清除。複製和匯出不含私人批註。 |
| `GET /api/versions/{version_id}/discussion` | Read the owner’s active version. The discussion revision is separate from the lyric revision. | 读取本人未移入回收站的版本。讨论修订号与歌词修订号独立。 | 讀取本人未移入資源回收筒的版本。討論修訂號與歌詞修訂號各自獨立。 |
| `POST /api/versions/{version_id}/discussion` | Submit the last discussion revision and one change. On 409, copy pending text and reload. Limit each message to 2,000 characters and each version to 500 messages including replies. | 每次发送上次读取的讨论修订号及一项更改。遇到 409 先复制输入，再重新加载。每条最多 2000 字符，每版含回复最多 500 条。 | 每次傳送上次讀取的討論修訂號及一項變更。遇到 409 先複製輸入，再重新載入。每則最多 2000 個字元，每版含回覆最多 500 則。 |
| `unresolved_count` | Check the project list, version list and tree after resolving or reopening. | 解决或重开后核对项目列表、版本列表及版本树。 | 解決或重新開啟後核對專案清單、版本清單及版本樹。 |

**Synthetic request / 合成请求 / 合成請求** · First post on line 3 of section 2 / 第 2 段第 3 行的首条批注 / 第 2 段第 3 行的首則批註

~~~json
{"revision":0,"change":{"kind":"add","body":"Check the pause","line":{"lyric_revision":7,"section":2,"line":3}}}
~~~

<a id="s106"></a>

### S106 · Rhyme suggestions / 同韵词推荐 / 同韻詞推薦

**English** · Select a word or leave the cursor on a line, then choose **Find rhymes**. For example, a line ending in 光 uses the Mandarin family `ang`. Choose 霜 for the same rhyme or 山 for a near rhyme. The local dictionary gives part-of-speech hints. Mandarin uses the default reading of each character and English uses spelling estimates. A word may have no local match.

**简体中文** · 选中一个词或将光标放在歌词行，点「找同韵词」。例如行尾「光」属于 `ang` 组，可选同韵「霜」或近韵「山」。本地词库标注词性。普通话按单字默认读音，英文按拼写估算，部分词可能没有匹配项。

**繁體中文** · 選取詞語或將游標放在歌詞行，點「找同韻詞」。例如行尾「光」屬於 `ang` 組，可選同韻「霜」或近韻「山」。本機詞庫標示詞性。普通話按單字預設讀音，英文依拼字估算，部分詞可能沒有符合的候選詞。

| Code / 代码 / 程式碼 | English | 简体中文 | 繁體中文 |
| --- | --- | --- | --- |
| `web/scripts/build_lyric_finals.py` | After updating the [S95](#s95) table, run this script with Python 3 to regenerate `web/src/lyricFinals.ts`. Edit words and near families in `web/src/rhymeWords.ts`. | 更新 S95 韵母表后用 Python 3 运行此脚本，重建本地索引。在词库文件中维护候选词与近韵组。 | 更新 S95 韻母表後以 Python 3 執行此指令碼，重建本機索引。在詞庫檔案中維護候選詞與近韻組。 |
| `rhymeTarget` / `replaceRhyme` | Map textarea offsets back to the original text. Preserve line separators, punctuation and other sections. Locked sections and replacements over 4,000 characters are disabled. | 将选区位置映射回原文，保留换行、标点和其他段落。锁定段落或替换后超过 4000 字符时禁用替换。 | 將選取位置對應回原文，保留換行、標點和其他段落。鎖定段落或替換後超過 4000 個字元時停用替換。 |
| `PUT /api/drafts/{id}` | Lookup stays in the browser. On a complete saved draft, choosing a word submits all pending edits with the current revision. Use **Save draft** for new or incomplete drafts after filling required fields. | 查词在浏览器内完成。已保存且各段有效时，选词会把所有待保存修改和当前修订号一起提交。新建或未完成的草稿补全后点「保存草稿」。 | 查詞在瀏覽器內完成。已儲存且各段有效時，選詞會將所有待儲存變更與目前修訂號一併送出。新建或未完成的草稿補齊後點「儲存草稿」。 |

**Targeted synthetic checks / 定向合成验证 / 定向合成驗證**

~~~sh
cargo test --locked --offline -j 1 -p quya-server --lib --bin quya-server -- version_discussion::tests discussion_requires_a_session openapi_declares_catalog_security_and_payloads --test-threads=1
cd web
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 --test-reporter=spec --test-name-pattern='discussion|^generated version|^a pending line|^local Mandarin|^all local words|^line endings|^a selection|^English ranges|^invalid ranges' tests/projectTrashSql.test.mjs tests/ui/versionDiscussion.test.mjs tests/ui/rhymeWords.test.mjs
~~~

<a id="s110"></a>

### S110 · Chord progressions / 和弦进行 / 和弦進行

**English** · Each section accepts up to 64 chord symbols. Use uppercase A–G, an optional sharp or flat, a supported quality and an optional slash bass. Raising uses sharps and lowering uses flats. For example, raising `Bbmaj7/D` gives `Bmaj7/D#`. Chord quality stays intact. Moving or copying a section includes its progression.

**简体中文** · 每段最多 64 个和弦。根音用大写 A–G，可加升降号、支持的和弦类型和斜线低音。上移用升号，下移用降号。例如 `Bbmaj7/D` 升半音后为 `Bmaj7/D#`，和弦性质不变。移动或复制段落时会带上和弦。

**繁體中文** · 每段最多 64 個和弦。根音用大寫 A–G，可加升降號、支援的和弦類型和斜線低音。上移用升號，下移用降號。例如 `Bbmaj7/D` 升半音後為 `Bmaj7/D#`，和弦性質不變。移動或複製段落時會帶上和弦。

| Draft API / 草稿接口 / 草稿介面 | English | 简体中文 | 繁體中文 |
| --- | --- | --- | --- |
| `PUT /api/drafts/{id}` | Send ordered `sections[].chords` with the current revision. Chord-only edits advance the revision. An identical retry keeps it. | 按顺序提交和弦与当前修订号。只改和弦也会增加修订号，重试相同内容不增加。 | 依序送出和弦與目前修訂號。只改和弦也會增加修訂號，重試相同內容不增加。 |
| `GET /api/drafts/{id}` | Missing chords mean an empty list. Saving an empty list clears the progression. | 未返回和弦字段代表空列表，保存空列表可清除和弦。 | 未傳回和弦欄位代表空清單，儲存空清單可清除和弦。 |
| `400` / `409` | Correct invalid symbols or reload a conflicting revision after copying your edits. | 修正非法和弦。修订冲突时先复制修改，再重新加载。 | 修正無效和弦。修訂衝突時先複製修改，再重新載入。 |

<a id="s111"></a>

### S111 · Read-only sharing / 只读分享 / 唯讀分享

**English** · Apply migration `0033_share_links.sql` after 0032. Each grant stores the SHA-256 digest of a random 32-byte secret. A project link covers existing and future versions. A version link follows saves to that version alone. Remove personal details from titles and lyrics before sharing. The public page defaults to English and offers both Chinese scripts.

**简体中文** · 在 0032 后应用迁移 `0033_share_links.sql`。每条授权只保存 32 字节随机令牌的 SHA-256 摘要。项目链接覆盖当前和未来版本，版本链接只跟随该版本的保存内容。分享前请移除标题和歌词中不想公开的个人信息。公开页默认英文，可切换简繁中文。

**繁體中文** · 在 0032 後套用遷移 `0033_share_links.sql`。每筆授權只儲存 32 位元組隨機權杖的 SHA-256 摘要。專案連結涵蓋目前及未來的版本，版本連結只跟隨該版本的儲存內容。分享前請移除標題和歌詞中不想公開的個人資訊。公開頁預設英文，可切換簡繁中文。

| Interface / 接口 / 介面 | English | 简体中文 | 繁體中文 |
| --- | --- | --- | --- |
| `POST /api/shares/{scope}/{id}` | Owner only. Choose `project` or `version`. Set `expires_in_seconds` from 1 to 2,592,000. The UI defaults to one day. Copy the link on creation. | 仅所有者可创建。范围为项目或版本，有效期 1 秒至 30 天。界面默认 1 天，创建时复制链接。 | 僅擁有者可建立。範圍為專案或版本，有效期 1 秒至 30 天。介面預設 1 天，建立時複製連結。 |
| `GET /api/shares/{scope}/{id}` | Owner only. Active IDs and dates only. | 仅所有者可查，只返回有效链接的编号和时间。 | 僅擁有者可查，只傳回有效連結的編號與時間。 |
| `DELETE /api/shares/{id}` | The owner revokes one grant. Trashing the project revokes all its links permanently. | 所有者可撤销单条授权。项目移入回收站时永久撤销全部相关链接。 | 擁有者可撤銷單筆授權。專案移入資源回收筒時永久撤銷全部相關連結。 |
| `/share` → `GET /api/shared` | Read the URL fragment and send it in `X-Quya-Share` without account credentials. Return titles, version and release information, revision, lyrics, chords and remaining lifetime. Never log the header. | 从网址片段读取令牌，用独立请求头发送，不带账号凭据。只返回标题、版本与发布信息、修订号、歌词、和弦及剩余时间。请勿记录该请求头。 | 從網址片段讀取權杖，以獨立請求標頭傳送，不帶帳號憑證。只傳回標題、版本與發行資訊、修訂號、歌詞、和弦及剩餘時間。請勿記錄該標頭。 |
| `HEAD /api/shared` | Expiry and revocation block new reads immediately. Open pages check every five seconds and clear at expiry. Recipients may retain copies they already made. | 过期或撤销后立即拒绝新请求。已打开的页面每 5 秒检查一次，到期清空。接收者已经复制的内容无法收回。 | 到期或撤銷後立即拒絕新請求。已開啟的頁面每 5 秒檢查一次，到期清空。接收者已複製的內容無法收回。 |

**Targeted synthetic checks / 定向合成验证 / 定向合成驗證**

~~~sh
cargo test --locked --offline -j 1 -p quya-server --lib --bin quya-server -- drafts::chords::tests shares::tests share_management_requires_auth draft_routes_require_auth_and_expose_structured_sections --test-threads=1
cd web
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 --test-reporter=spec --test-name-pattern='chord|share|public app|owner can revoke|deleted version' tests/chords.test.mjs tests/ui/lyricStructure.test.mjs tests/shareLinksSql.test.mjs tests/ui/shareLinks.test.mjs
~~~

<a id="s115"></a>

### S115 · Melody piano roll / 旋律钢琴卷帘 / 旋律鋼琴捲簾

**English** · After migration 0033 apply `0034_draft_melody.sql`, then `0035_draft_alignment.sql`. Existing drafts start with an empty melody and no alignment. The piano roll displays beats starting at 1. Storage starts at tick 0 with four ticks per beat. For example, `start=0` and `end=4` occupy the first beat. The next note may start at tick 4.

**简体中文** · 在迁移 0033 之后依次应用 `0034_draft_melody.sql` 和 `0035_draft_alignment.sql`。旧草稿默认为空旋律、无对齐。卷帘从第 1 拍显示，存储从第 0 格计数，每拍四格。例如 `start=0`、`end=4` 占第一拍，下一个音符可从第 4 格开始。

**繁體中文** · 在遷移 0033 之後依序套用 `0034_draft_melody.sql` 和 `0035_draft_alignment.sql`。舊草稿預設為空旋律、無對齊。捲簾從第 1 拍顯示，儲存從第 0 格計數，每拍四格。例如 `start=0`、`end=4` 佔第一拍，下一個音符可從第 4 格開始。

| Field or action / 字段或操作 / 欄位或操作 | English | 简体中文 | 繁體中文 |
| --- | --- | --- | --- |
| `melody` | Up to 512 notes in time order across the draft. Omit to keep the track or send `[]` to clear it. | 整份草稿按时间排列，最多 512 个音符。省略保留，传 `[]` 清空。 | 整份草稿依時間排列，最多 512 個音符。省略保留，傳入 `[]` 清空。 |
| `pitch`, `start`, `end` | Integers only. MIDI pitch 0–127 and `0 ≤ start < end ≤ 4096`. The end is exclusive. Overlaps are invalid even across pitches. | 均为整数。MIDI 音高 0–127，`0 ≤ start < end ≤ 4096`。不含终点，不同音高也不能重叠。 | 均為整數。MIDI 音高 0–127，`0 ≤ start < end ≤ 4096`。不含終點，不同音高也不能重疊。 |
| ← → ↑ ↓ | Focus a note to move it. Shift with ← or → adjusts its start. Alt with ← or → adjusts its end. Delete removes it. | 聚焦音符后用方向键移动。Shift 加左右键改起点，Alt 加左右键改终点，Delete 删除。 | 聚焦音符後用方向鍵移動。Shift 加左右鍵改起點，Alt 加左右鍵改終點，Delete 刪除。 |
| Quantize / 量化 | Round both edges to whole beats, keeping at least one beat per note. A collision cancels the operation. Transposing beyond the pitch limits also leaves the entire track unchanged. | 起止取整拍，每个音符至少一拍。量化导致重叠或移调越界时整轨保持原样。 | 起訖取整拍，每個音符至少一拍。量化導致重疊或移調越界時整軌保持原樣。 |

<a id="s116"></a>

### S116 · Bar and syllable alignment / 小节与音节对齐 / 小節與音節對齊

**English** · Choose 2/4, 3/4, 4/4 or 6/8 and 1–4 bars per line. Each bar has 2, 3, 4 or 6 syllable slots respectively. In 6/8 a slot is one eighth note. The target is slots per bar × bars per line. Each Han character and each digit counts as one. English counts use spelling estimates. Blank and punctuation-only lines keep their source positions and contribute no rows. A ↳ marks a word continuing into another bar.

**简体中文** · 可选 2/4、3/4、4/4 或 6/8 拍，每行 1–4 小节。每小节分别有 2、3、4、6 个音节位，6/8 每位对应一个八分音符。目标为每小节位数乘以每行小节数。每个汉字和每位数字各算一个音节，英文按拼写估算。空行和纯标点行跳过，后续行号不变。↳ 表示单词延续到下一小节。

**繁體中文** · 可選 2/4、3/4、4/4 或 6/8 拍，每行 1–4 小節。每小節分別有 2、3、4、6 個音節位，6/8 每位對應一個八分音符。目標為每小節位數乘以每行小節數。每個漢字和每位數字各算一個音節，英文依拼寫估算。空行與純標點行略過，後續行號不變。↳ 表示單字延續到下一小節。

| Draft API / 草稿接口 / 草稿介面 | English | 简体中文 | 繁體中文 |
| --- | --- | --- | --- |
| `PUT /api/drafts/{id}` | Send `revision`, `sections` and optional `melody` and `alignment`. Creation uses revision 0 and `start`. A change to either feature advances the revision. An identical retry keeps it. | 传修订号和段落，可带旋律与对齐设置。首存传修订号 0 和 `start`。单改旋律或对齐也增加修订号，相同内容重试不增加。 | 傳入修訂號與段落，可帶旋律及對齊設定。首次儲存傳修訂號 0 和 `start`。單改旋律或對齊也增加修訂號，相同內容重試不增加。 |
| `alignment` | Send only `meter` and `bars_per_line`. Omission retains the settings. The server recomputes results from the submitted lyrics. Send `null` to remove alignment. | 只传 `meter` 和 `bars_per_line`，省略对齐字段则沿用设置。服务端根据本次歌词重算结果，传 `null` 移除对齐。 | 只傳 `meter` 和 `bars_per_line`，省略對齊欄位則沿用設定。伺服器依本次歌詞重算結果，傳入 `null` 移除對齊。 |
| `GET /api/drafts/{id}` | Returns the melody and either null or an alignment with `settings` and `lines`. Each row has one-based `section` and `line`, `syllables`, occupancy in `bars`, `delta` and `flagged`. | 返回旋律和对齐结果。未启用时对齐为 null，否则含设置和逐行统计。段落与行号从 1 开始。每行记录音节数、各小节占用、偏差和标记。 | 傳回旋律與對齊結果。未啟用時對齊為 null，否則含設定與逐行統計。段落與行號從 1 開始。每行記錄音節數、各小節佔用、偏差與標記。 |
| `delta = syllables − target` | Flag an absolute difference ≥ 2. With one 4/4 bar, six syllables give `bars=[4,2]` and `delta=+2`. Suggestions select surplus words or put the cursor after the last word on short lines. | 绝对偏差 ≥ 2 时标记。目标为一个 4/4 小节时，六个音节得到 `bars=[4,2]`、`delta=+2`。建议只选中超出位置的词，或将光标放在短行末词之后。 | 絕對偏差 ≥ 2 時標記。目標為一個 4/4 小節時，六個音節得到 `bars=[4,2]`、`delta=+2`。建議只選取超出位置的詞，或將游標放在短行末詞之後。 |
| `400` / `409` | Correct invalid notes or settings. For a revision conflict, keep a copy of local edits before reopening. | 修正无效音符或设置。发生修订冲突时，先保留本地修改再重开。 | 修正無效音符或設定。發生修訂衝突時，先保留本機變更再重新開啟。 |

**Targeted synthetic checks / 定向合成验证 / 定向合成驗證**

~~~sh
cargo test --locked --offline -j 1 -p quya-server --lib --bin quya-server -- drafts::melody::tests drafts::alignment::tests invalid_melody_is_rejected draft_routes_require_auth_and_expose_structured_sections --test-threads=1
cd web
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 --test-reporter=spec tests/draftTrackCopy.test.mjs tests/melody.test.mjs tests/alignment.test.mjs tests/draftTracksSql.test.mjs tests/ui/pianoRoll.test.mjs tests/ui/alignment.test.mjs
~~~

<a id="s120"></a>

### S120 · Chord & melody fit / 和弦与旋律适配 / 和弦與旋律適配

**English** · `chordFit` reads unsaved sections and piano roll notes locally. Flatten the chord lists in section order, one chord per bar. The alignment meter defaults to 4/4. Bars per line only affects syllables. A bar spans 8, 12, 16 or 12 ticks in 2/4, 3/4, 4/4 or 6/8 respectively. An off-grid attack falls between multiples of four ticks, or two ticks in 6/8.

**简体中文** · `chordFit` 在本地读取当前段落和卷帘音符，包含未保存的修改。按段落顺序串联和弦，每个和弦一小节。沿用对齐拍号，默认 4/4。每行小节数只影响音节对齐。2/4、3/4、4/4、6/8 每小节分别占 8、12、16、12 格。起音不在 4 格的整数倍时标记偏拍，6/8 改为每 2 格检查。

**繁體中文** · `chordFit` 在本機讀取目前段落和捲簾音符，包含未儲存的修改。按段落順序串聯和弦，每個和弦一小節。沿用對齊拍號，預設 4/4。每行小節數只影響音節對齊。2/4、3/4、4/4、6/8 每小節分別佔 8、12、16、12 格。起音不在 4 格的整數倍時標示偏拍，6/8 改為每 2 格檢查。

| Rule / 规则 / 規則 | English | 简体中文 | 繁體中文 |
| --- | --- | --- | --- |
| `chordTones` | Compare pitch classes including the slash bass. Count only overlap with a known chord. Rest bars and missing chords contribute zero. | 按音级检查，含斜线低音。只计算与已知和弦重叠的部分。休止或缺和弦不计分。 | 依音級檢查，含斜線低音。只計算與已知和弦重疊的部分。休止或缺和弦不計分。 |
| `sameHarmony` | Compare root, intervals and bass. Equivalent spellings such as C and Cmaj keep the original labels and add no held-note flag. | 比较根音、音程和低音。C 与 Cmaj 等价，保留原写法，不额外标记跨和弦延音。 | 比較根音、音程和低音。C 與 Cmaj 等價，保留原寫法，不額外標示跨和弦延音。 |
| `4/4 · C → D · G4 [12, 20)` | Split at tick 16. The first four ticks fit C. The last four clash with D and get one held-note flag. | 第 16 格切分。前四格符合 C，后四格与 D 冲突，标记一次跨和弦延音。 | 第 16 格切分。前四格符合 C，後四格與 D 衝突，標記一次跨和弦延音。 |
| `clashTicks` | Try major and minor triads per bar and all 11 nonzero pitch shifts across the progression. Offer only a strict reduction in non-chord ticks. | 每小节试大、小三和弦，全曲试 11 种非零移调。仅当和弦外音总格数减少时提供建议。 | 每小節試大、小三和弦，全曲試 11 種非零移調。僅當和弦外音總格數減少時提供建議。 |
| `inverseChords` | Undo restores only the affected chord lists while their references still match. Later lyric edits survive. Switching snapshots resets the stack. | 撤销只恢复引用未变的相关和弦列表，保留后续歌词修改。切换快照会清空撤销栈。 | 復原只還原參照未變的相關和弦清單，保留後續歌詞修改。切換快照會清空復原堆疊。 |

<a id="s121"></a>

### S121 · Draft branches and comparison / 草稿分支与对比 / 草稿分支與比較

**English** · Apply `0036_draft_history.sql` after 0035. Migration seeds one snapshot per existing draft from its last saved content. Earlier overwritten edits cannot be recovered. R identifies a snapshot in this draft. V identifies a song version. Saves and history changes share a per-draft lock and transaction. An identical PUT retry adds no snapshot.

**简体中文** · 在 0035 后应用 `0036_draft_history.sql`。迁移以每份旧草稿最后保存的内容建立一份快照，无法恢复此前已覆盖的修改。R 表示草稿快照，V 表示歌曲版本。保存与历史操作共用草稿锁，各自在事务内完成。内容相同的 PUT 重试不会新增快照。

**繁體中文** · 在 0035 後套用 `0036_draft_history.sql`。遷移以每份舊草稿最後儲存的內容建立一份快照，無法還原先前已覆寫的修改。R 代表草稿快照，V 代表歌曲版本。儲存與歷史操作共用草稿鎖，各自在交易內完成。內容相同的 PUT 重試不會新增快照。

| API / 接口 / 介面 | English | 简体中文 | 繁體中文 |
| --- | --- | --- | --- |
| `GET /api/drafts/{id}/history` | Owner only. Nodes are ordered by revision. Each has a nullable `parent_revision` and a `fork` flag. Merges also include `merge_revision`. | 仅所有者可读。按修订号排序，节点含可空父修订号和分叉标记。合并节点另含 `merge_revision`。 | 限擁有者讀取。按修訂號排序，節點含可為空值的父修訂號和分支標記。合併節點另含 `merge_revision`。 |
| `GET /api/drafts/{id}/history/{revision}` | Fetch one immutable snapshot. Compare section types and lines, ordered chords, note pitch and tick ranges, meter and per-line alignment statistics. | 读取不可变快照。比较段落类型及逐行歌词、和弦顺序、音高与起止格位、拍号和逐行对齐统计。 | 讀取不可變快照。比較段落類型與逐行歌詞、和弦順序、音高和起訖格位、拍號及逐行對齊統計。 |
| `POST /api/drafts/{id}/history` | Save edits first. Send `action`, latest write `revision` and snapshot `source`. Use `fork` for a child, `switch` for an existing snapshot or [`merge`](#s125) for a new snapshot with two sources. | 先保存修改。提交操作、最新写入修订号与来源快照编号。分叉创建子版本，切换选中已有快照，[合并](#s125)从两个来源创建新快照。 | 先儲存修改。送出操作、最新寫入修訂號與來源快照編號。建立分支會產生子版本，切換會選取已有快照，[合併](#s125)從兩個來源建立新快照。 |
| `revision` / `head_revision` | Switching R2 to R1 advances the write revision to 3 and selects head 1. A changed save produces R4 under R1. For a stale write (409), reopen before retrying. | 从 R2 切回 R1 后，写入修订号为 3，当前快照为 1。保存修改会在 R1 下生成 R4。遇到 409 修订冲突时，重新打开再试。 | 從 R2 切回 R1 後，寫入修訂號為 3，目前快照為 1。儲存修改會在 R1 下產生 R4。遇到 409 修訂衝突時，重新開啟再試。 |

**Synthetic checks from the repository root / 从根目录运行合成验证 / 從根目錄執行合成驗證**

~~~sh
cargo test --locked --offline -j 1 -p quya-server --lib --bin quya-server -- drafts::chords::tests drafts::history::tests draft_history_rejects_invalid_sources draft_routes_require_auth_and_expose_structured_sections --test-threads=1
cd web
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 --test-reporter=spec tests/draftTrackCopy.test.mjs tests/chords.test.mjs tests/ui/chordFit.test.mjs tests/draftTracksSql.test.mjs tests/ui/draftHistory.test.mjs
~~~

<a id="s125"></a>

### S125 · Merge draft sections / 草稿按段落合并 / 草稿按段落合併

**English** · Apply `0037_draft_merge.sql` after 0036. In **Draft branches**, select two snapshots of the same draft and choose **Merge sections**. The editor pairs sections by position, including repeated verses. A change in type, text or chord order, or a missing section, requires a choice. Pick the empty side to omit the section. **Review merge** shows original and final positions. Only **Confirm merge** sends the request.

**简体中文** · 在 0036 后应用 `0037_draft_merge.sql`。在「草稿分支」选择同一草稿的两个快照，点「按段落合并」。重复的主歌也按位置配对。类型、正文、和弦顺序不同或缺段时，必须选择一侧。选空白侧即略过该段。「预览合并结果」同时显示原段号和新段号。只有点「确认合并」才发送写请求。

**繁體中文** · 在 0036 後套用 `0037_draft_merge.sql`。在「草稿分支」選擇同一草稿的兩個快照，點「按段落合併」。重複的主歌也依位置配對。類型、內文、和弦順序不同或缺段時，必須選擇一側。選空白側即略過該段。「預覽合併結果」同時顯示原段號和新段號。只有點「確認合併」才送出寫入請求。

`POST /api/drafts/{id}/history` · R2 + R3 → R4

~~~json
{
  "action": "merge", "revision": 3, "source": 2,
  "merge": {
    "right": 3, "choices": ["left", "right", "left", "right"],
    "tracks": "left", "confirmed": true
  }
}
~~~

**English** · R2 has three sections and R3 has four. Send one entry in `choices` per position of the longer snapshot, up to 32. The example takes sections 1 and 3 from R2 and sections 2 and 4 from R3. `tracks` picks the whole melody and alignment settings together. The server recalculates alignment on the selected lyrics. Under the draft lock it writes R4 with `parent_revision` 2 and `merge_revision` 3 and makes R4 current. Neither source changes. Use the latest write `revision`, which can differ from the current snapshot number.

**简体中文** · R2 有三段，R3 有四段。`choices` 按较长一版的段数逐段填写，最多 32 项。示例从 R2 取第 1、3 段，从 R3 取第 2、4 段。`tracks` 一起选定整曲旋律和对齐设置。服务端按所选歌词重算对齐，在草稿锁内写入 R4 并设为当前版，`parent_revision` 为 2，`merge_revision` 为 3。两份来源不变。`revision` 使用最新写入修订号，可能与当前快照号不同。

**繁體中文** · R2 有三段，R3 有四段。`choices` 依較長版本的段數逐段填寫，最多 32 項。範例從 R2 取第 1、3 段，從 R3 取第 2、4 段。`tracks` 一併選定整首旋律與對齊設定。伺服器依所選歌詞重算對齊，在草稿鎖內寫入 R4 並設為目前版本，`parent_revision` 為 2，`merge_revision` 為 3。兩個來源不變。`revision` 使用最新寫入修訂號，可能與目前快照編號不同。

| HTTP | English | 简体中文 | 繁體中文 |
| --- | --- | --- | --- |
| 400 | Check that the sources differ, all choices are present and `confirmed` is true. | 检查来源是否不同、逐段选择是否齐全及确认标记是否为真。 | 檢查來源是否不同、逐段選擇是否齊全及確認標記是否為真。 |
| 404 | Check that both snapshot numbers exist in this accessible draft. A switch can leave a gap. | 检查两个编号是否属于有权访问的同一草稿，切换会产生编号空缺。 | 檢查兩個編號是否屬於有權存取的同一草稿，切換會產生編號空缺。 |
| 409 | Reopen the draft and review the choices against the latest revision. | 重新打开草稿，按最新修订重新核对选择。 | 重新開啟草稿，依最新修訂重新核對選擇。 |

<a id="s126"></a>

### S126 · Seeded melody variations / 种子旋律变体 / 種子旋律變體

**English** · Open **Melody variations** beside the piano roll. `melodyVariant` uses the current notes, meter, mode and a decimal seed from 0 to 4294967295. The same inputs give the same result. **Next seed** wraps to 0 after the maximum. Distinct seeds can select the same valid change. A mode with no eligible notes offers no application.

**简体中文** · 在钢琴卷帘旁打开「旋律变体」。`melodyVariant` 接收当前音符、拍号、模式和 0 到 4294967295 的十进制整数种子。相同输入给出相同结果。「下一个种子」超过上限后回到 0。不同种子也可能选中同一变化。没有符合条件的音符时无法应用该模式。

**繁體中文** · 在鋼琴捲簾旁開啟「旋律變體」。`melodyVariant` 接收目前音符、拍號、模式及 0 到 4294967295 的十進位整數種子。相同輸入會得到相同結果。「下一個種子」超過上限後回到 0。不同種子也可能選中相同變化。沒有符合條件的音符時無法套用該模式。

| Mode / 模式 | English | 简体中文 | 繁體中文 |
| --- | --- | --- | --- |
| `rhythm` | **Rhythm shift** moves an attack and the preceding release together by one or two ticks. If no boundary can move, slide a note only within its original bars. A note filling [0, 12) in 3/4 or 6/8 has no room. Changing the meter stops the rhythm preview. | 「节奏位移」将起音和前一个音的结束位置一起移动一到两格。无可移动边界时，单音仅在原占用小节内移动。3/4 或 6/8 下占满 [0, 12) 的单音没有移动空间。切换拍号会停止节奏预览。 | 「節奏位移」將起音與前一個音的結束位置一起移動一到兩格。無可移動邊界時，單音僅在原佔用小節內移動。3/4 或 6/8 下佔滿 [0, 12) 的單音沒有移動空間。切換拍號會停止節奏預覽。 |
| `mirror` | **Pitch inversion** reverses each interval around a seeded axis near the middle of the range. Timing stays fixed. | 「音高倒影」在音域中部附近按种子选轴，反转音程方向，保留时间。 | 「音高倒影」在音域中部附近依種子選軸，反轉音程方向，保留時間。 |
| `ornament` | **Add grace notes** takes the first tick of a note lasting at least three ticks and shifts it by one or two semitones. | 「添加装饰音」取至少三格长的音符的第一格，升降一到两个半音。 | 「加入裝飾音」取至少三格長的音符的第一格，升降一到兩個半音。 |
| `simplify` | **Remove grace notes** joins a one-tick approach to the next note when they touch, differ by one or two semitones and the next note lasts at least two ticks. | 「精简装饰音」将一格短音并入紧随其后的音符，要求两音相距一到两个半音，后音至少两格。 | 「精簡裝飾音」將一格短音併入緊接的下一音，要求兩音相距一到兩個半音，後音至少兩格。 |

**English** · The monophonic track allows 512 notes, MIDI 0–127 and tick ranges within [0, 4096). **Play variation** uses local Web Audio at 120 BPM, four ticks per beat. Both previews start at the earlier first onset. **Apply variation** updates only the melody. **Undo variation** restores one previous track while keeping later lyric and chord edits. Save to persist the notes. Manual note edits, switching snapshots or reopening clear the undo history.

**简体中文** · 单声部轨道最多 512 个音符，MIDI 0–127，格位区间为 [0, 4096)。「试听变体」使用本地 Web Audio，每分钟 120 拍，每拍四格。两次试听都从两轨中较早的首次起音开始。「应用变体」只更新旋律。「撤销变体」每次恢复一版音轨，保留后来修改的歌词和和弦。保存草稿可保留音符。手改音符、切换快照或重开草稿会清空撤销记录。

**繁體中文** · 單聲部音軌最多 512 個音符，MIDI 0–127，格位區間為 [0, 4096)。「試聽變體」使用本機 Web Audio，每分鐘 120 拍，每拍四格。兩次試聽都從兩軌中較早的首次起音開始。「套用變體」只更新旋律。「復原變體」每次還原一版音軌，保留後來修改的歌詞與和弦。儲存草稿可保留音符。手動修改音符、切換快照或重新開啟草稿會清空復原記錄。

**Targeted checks from the repository root / 从根目录运行定向验证 / 從根目錄執行定向驗證**

~~~sh
cargo test --locked --offline -j 1 -p quya-server --lib --bin quya-server -- drafts::history::merge::tests draft_history_rejects_invalid_sources draft_routes_require_auth_and_expose_structured_sections --test-threads=1
cd web
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 --test-reporter=spec --test-name-pattern='^(draft merge|melody varia|melody preview|rhythm fallback|draft track controls|the README links)' tests/draftTrackCopy.test.mjs tests/draftTracksSql.test.mjs tests/ui/draftHistory.test.mjs tests/ui/melodyVariants.test.mjs
~~~

<a id="s130"></a>

### S130 · Section energy / 段落能量编排 / 段落能量編排

**English** · In **Section energy**, the line tracks **Energy level** (1–5) and the bars show **Instrument density**. Section type supplies the initial values. `energyCurve` compares adjacent sections to suggest a transition. **Apply arrangement** copies the current plan and cue into generation settings. **Undo arrangement** restores just those settings by section, keeping later edits. **Save draft** preserves the plan and applied settings independently. Reopening clears the undo stack.

**简体中文** · 在「段落能量编排」中，折线显示「能量等级」（1–5），柱形显示「乐器密度」。初值取决于段落类型。`energyCurve` 比较相邻段落并给出衔接建议。「应用编排建议」把计划和提示写入生成参数。「撤销编排」按段落恢复参数，保留后续编辑。「保存草稿」分别保留计划与已应用参数。重开后撤销记录清空。

**繁體中文** · 在「段落能量編排」中，折線顯示「能量等級」（1–5），長條顯示「樂器密度」。初值取決於段落類型。`energyCurve` 比較相鄰段落並給出銜接建議。「套用編排建議」把計畫和提示寫入產生參數。「復原編排」依段落還原參數，保留後續編輯。「儲存草稿」分別保留計畫與已套用參數。重開後復原記錄清空。

**English** · Each section in `PUT /api/drafts/{id}` accepts optional `energy_plan` and `arrangement` objects. Both use the existing JSONB section snapshots. Only applied values enter `params.arrangement` in section order. A missing entry gets `null` when other sections have settings. If none do, the job omits the field.

**简体中文** · `PUT /api/drafts/{id}` 的段落可包含 `energy_plan` 和 `arrangement`，沿用原有 JSONB 段落快照。只有已应用的值按段落顺序进入 `params.arrangement`，未应用的段落用 `null` 占位。全曲均未应用时省略该字段。

**繁體中文** · `PUT /api/drafts/{id}` 的段落可包含 `energy_plan` 和 `arrangement`，沿用原有 JSONB 段落快照。只有已套用的值依段落順序寫入 `params.arrangement`，未套用的段落以 `null` 保留位置。全曲皆未套用時省略該欄位。

~~~json
{"revision":7,"sections":[{"kind":"verse","text":"Sample","energy_plan":{"level":4,"density":"dense"},"arrangement":{"level":2,"density":"sparse","cue":"space"}}]}
~~~

<a id="s131"></a>

### S131 · Chord variations / 和弦进行变体 / 和弦進行變體

**English** · In **Chord variations**, `chordVariant` uses the same ordered sections, mode, major key and integer seed (0–4294967295) to reproduce a result. Each group of up to four bars per section changes one chord and keeps the slash bass. **Common-tone substitution** shares at least two tones. **Borrow from parallel minor** uses triads from the selected major key’s parallel natural minor.

**简体中文** · 在「和弦进行变体」中，`chordVariant` 用相同的有序段落、模式、大调和整数种子（0–4294967295）复现结果。每段按四小节分组，末组可不足四小节，每组改一处并保留斜线低音。「共同音替换」至少保留两个共同音。「同主音小调借用」从所选大调的同主音自然小调取三和弦。

**繁體中文** · 在「和弦進行變體」中，`chordVariant` 用相同的有序段落、模式、大調和整數種子（0–4294967295）重現結果。每段按四小節分組，末組可不足四小節，每組改一處並保留斜線低音。「共同音替換」至少保留兩個共同音。「同主音小調借用」從所選大調的同主音自然小調取三和弦。

**English** · **Melody fit** uses `chordFit` to measure the percentage of accompanied melody time on chord tones. No overlap means no score. Local Web Audio plays one chord per bar at 120 BPM. Changing the meter, sections or melody stops playback and invalidates the preview. **Apply chord variation** updates only chords. **Undo chord variation** preserves later lyrics, melody and energy edits. Undo before editing an affected chord list. Saving keeps the chords. Reopening clears the undo stack.

**简体中文** · 「旋律贴合度」用 `chordFit` 计算有伴奏的旋律时长中和弦内音的占比，无重叠时不评分。本地 Web Audio 以每分钟 120 拍播放，每小节一个和弦。改变拍号、段落或旋律会停止试听并使预览失效。「应用和弦变体」只改和弦。「撤销和弦变体」保留后续歌词、旋律和能量编辑。请在手动修改相关和弦列表前撤销。保存后保留和弦，重开后清空撤销记录。

**繁體中文** · 「旋律貼合度」用 `chordFit` 計算有伴奏的旋律時長中和弦內音的占比，無重疊時不評分。本機 Web Audio 以每分鐘 120 拍播放，每小節一個和弦。改變拍號、段落或旋律會停止試聽並使預覽失效。「套用和弦變體」只改和弦。「復原和弦變體」保留後續歌詞、旋律和能量編輯。請在手動修改相關和弦清單前復原。儲存後保留和弦，重開後清空復原記錄。

**Targeted checks from web / 在 web 目录定向验证 / 在 web 目錄定向驗證**

~~~sh
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 --test-reporter=spec --test-name-pattern='^(section energy|chord variants|chord variations|chord playback)' tests/ui/sectionEnergy.test.mjs tests/ui/chordVariants.test.mjs tests/ui/draftHistory.test.mjs tests/draftTracksSql.test.mjs tests/draftTrackCopy.test.mjs
~~~

<a id="s135"></a>

### S135 · Generation task center / 生成任务中心 / 生成任務中心

**English** · In **Generation task center**, **Generate preview** submits a saved revision. **Save and generate** waits for the save receipt. **Simulate one failure** tests **Retry generation** without a provider key. The local worker writes progress to `generation_job_events`. Migration `0038_generation_tasks.sql` exposes the current attempt’s `progress_percent` in detail and history. Cancellation and failure release the hold. A retry starts a new task.

**简体中文** · 「生成任务中心」的「生成试听」提交已保存的修订。「保存并生成」先核对保存回执。无需供应商密钥，可用「模拟失败一次」验证「重试生成」。本地工作进程将进度写入 `generation_job_events`。迁移 `0038_generation_tasks.sql` 让详情与历史返回当前尝试的 `progress_percent`。取消和失败会释放预留积分，重试会新建任务。

**繁體中文** · 「生成任務中心」的「生成試聽」提交已儲存的修訂。「儲存並生成」先核對儲存回執。無需供應商金鑰，可用「模擬失敗一次」驗證「重試生成」。本機工作程序將進度寫入 `generation_job_events`。遷移 `0038_generation_tasks.sql` 讓詳情與歷史回傳目前嘗試的 `progress_percent`。取消和失敗會釋放預留積分，重試會建立新任務。

| State / 状态 / 狀態 | Checkpoint / 阶段 / 階段 | % |
| --- | --- | ---: |
| queued | Waiting / 排队 / 排隊 | 0 |
| running | Claimed / 已领取 / 已領取 | 10 |
| running | preparing / 准备 / 準備 | 25 |
| running | rendering / 渲染 / 算繪 | 60 |
| running | saving / 保存 / 儲存 | 90 |
| succeeded | Completed / 已完成 / 已完成 | 100 |
| failed, cancelled | Failed or cancelled / 失败或取消 / 失敗或取消 | 0 |

**English** · **Attach result** and **Undo attachment** send `POST /api/generations/{id}/attachment` with `draft_id`, `snapshot_revision`, `version_id` and the desired `attached` boolean. A snapshot can hold one result. Repeating a request is safe. A competing result returns 409. Undo keeps the version and audio. Tasks without a surviving snapshot remain visible.

**简体中文** · 「挂载结果」和「撤销挂载」调用 `POST /api/generations/{id}/attachment`，传入 `draft_id`、`snapshot_revision`、`version_id` 和目标布尔值 `attached`。每个快照可挂载一个结果。相同请求可重复发送，其他结果占用时返回 409。撤销保留版本和音频。来源快照已不存在的任务仍可查看。

**繁體中文** · 「掛載結果」與「復原掛載」呼叫 `POST /api/generations/{id}/attachment`，傳入 `draft_id`、`snapshot_revision`、`version_id` 和目標布林值 `attached`。每個快照可掛載一個結果。相同請求可重複傳送，其他結果佔用時回傳 409。復原保留版本與音訊。來源快照已不存在的任務仍可查看。

<a id="s136"></a>

### S136 · Lyric–melody alignment clinic / 歌词旋律对齐诊所 / 歌詞旋律對齊診所

**English** · **Lyric–melody alignment clinic** uses `lyricTokens` and `alignmentClinic`. Each sung line gets one bar of 4/4 by default. Blank and punctuation-only lines take no time. Count each attack once and split sounding time across lines. One quarter note is four ticks. With equal counts, check the first content word of each phrase and uppercase English words against beats 1 and 3 in 4/4, slots 1 and 4 in 6/8, or the downbeat in 2/4 and 3/4. Stress and syllable counts are estimates. Holds are flagged from eight ticks, or six in 6/8.

**简体中文** · 「歌词旋律对齐诊所」使用 `lyricTokens` 和 `alignmentClinic`，默认每个有效行占一个 4/4 小节。空行和纯标点行不占时间。起音只计一次，延音按行分摊。四分音符占四格。数量匹配时检查短语首个实词和全大写英文词，强拍为 4/4 的第 1、3 拍，6/8 的第 1、4 格，2/4 和 3/4 的第 1 拍。重音和音节数为估算值。持续八格起标记长音，6/8 为六格。

**繁體中文** · 「歌詞旋律對齊診所」使用 `lyricTokens` 和 `alignmentClinic`，預設每個有效行佔一個 4/4 小節。空行和純標點行不佔時間。起音只計一次，延音按行分攤。四分音符佔四格。數量匹配時檢查短語首個實詞與全大寫英文詞，強拍為 4/4 的第 1、3 拍，6/8 的第 1、4 格，2/4 和 3/4 的第 1 拍。重音和音節數為估計值。持續八格起標記長音，6/8 為六格。

**English** · **Split note**, **Merge notes**, **Move stress** and **Shorten hold** open **Fix preview**. **Apply fix** updates the melody. **Undo fix** uses `applyClinicFix` to reverse only the affected notes, preserving later lyrics and chords. A conflicting note edit blocks undo. Saving keeps the melody. Reopening resets undo history.

**简体中文** · 「拆分音符」「合并音符」「移动重音」「缩短长音」打开「修复预览」。「应用修复」更新旋律。「撤销修复」通过 `applyClinicFix` 仅还原受影响的音符，保留后续歌词和和弦编辑。后续音符改动冲突时暂停撤销。保存保留旋律，重开后撤销栈重置。

**繁體中文** · 「拆分音符」「合併音符」「移動重音」「縮短長音」開啟「修復預覽」。「套用修復」更新旋律。「復原修復」透過 `applyClinicFix` 僅還原受影響的音符，保留後續歌詞和和弦編輯。後續音符改動衝突時暫停復原。儲存保留旋律，重新開啟後復原記錄重設。

**Targeted checks from web / 在 web 目录定向验证 / 在 web 目錄定向驗證**

~~~sh
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 --test-reporter=spec --test-name-pattern='^(generation task|alignment clinic|clinic rules)' tests/draftTrackCopy.test.mjs tests/generationTasksSql.test.mjs tests/ui/generationTasks.test.mjs tests/ui/clinicRules.test.mjs tests/ui/alignmentClinic.test.mjs
~~~

<a id="s140"></a>

### S140 · Provider failover drill / 供应商故障切换演练台 / 供應商故障切換演練台

**English** · Sign in and open **Settings → Provider failover drill** at `/settings/providers`. Choose **Run health checks** to see **Latency** and **Last checked**. **Simulate timeout** and **Simulate HTTP 503** inject a failure on Mock A. Check **Failure reason** and confirm **Active provider** is Mock B. Use **Refresh drill** to read **Recent preview tasks** and **Drill history** without changing the route. Rechecking preserves the fault. **Undo switch** probes both routes again and restores Mock A.

**简体中文** · 登录后打开「设置 → 供应商故障切换演练台」，路径为 `/settings/providers`。点「运行健康检查」，查看「延迟」和「最近检查时间」。点「模拟超时」或「模拟 HTTP 503」让 Mock A 故障。核对「失败原因」，确认「当前供应商」为 Mock B。点「刷新演练」读取「最近的试听任务」与「演练记录」。再次检查仍保留故障，点「撤销切换」重新检查两路并恢复 Mock A。

**繁體中文** · 登入後開啟「設定 → 供應商故障切換演練台」，路徑為 `/settings/providers`。點選「執行健康檢查」，查看「延遲」和「最近檢查時間」。點選「模擬逾時」或「模擬 HTTP 503」讓 Mock A 故障。核對「失敗原因」，確認「目前供應商」為 Mock B。點選「重新整理演練」讀取「最近的試聽任務」與「演練記錄」。再次檢查仍保留故障，點選「復原切換」重新檢查兩路並恢復 Mock A。

**English** · Apply `0039_provider_drills.sql` before running the API and worker. Authenticated `GET /api/providers/drill` returns the account's last 20 records and up to 8 ordinary previews, active tasks first. `POST /api/providers/drill` accepts `check`, `timeout`, `http503` or `undo` as the action. Send the last observed revision for changes. Refresh after HTTP 409. Local probes cost no credits and contact no external provider. The worker reads the route before the first dispatch, retaining the same job, snapshot and credit hold. Already dispatched work, retries and explicit recovery scenarios keep their routes. Undo leaves the output provider in history.

**简体中文** · 启动 API 和工作进程前应用 `0039_provider_drills.sql`。登录后，`GET /api/providers/drill` 返回当前账户最近 20 条记录和最多 8 个普通试听任务，活动任务优先。`POST /api/providers/drill` 的 action 可为 `check`、`timeout`、`http503` 或 `undo`。切换和撤销需带上次读取的 revision，遇到 HTTP 409 先刷新。探测在本地运行，不联系外部供应商，不消耗积分。工作进程在首次派发前读取路线，保留任务、快照与预留积分。已派发任务、重试及单独的自动恢复测试保持原路线，撤销不会改写历史输出。

**繁體中文** · 啟動 API 和工作程序前套用 `0039_provider_drills.sql`。登入後，`GET /api/providers/drill` 傳回目前帳號最近 20 筆記錄和最多 8 個普通試聽任務，進行中的任務優先。`POST /api/providers/drill` 的 action 可為 `check`、`timeout`、`http503` 或 `undo`。切換和復原須附上次讀取的 revision，遇到 HTTP 409 先重新整理。檢查在本機執行，不聯絡外部供應商，不消耗點數。工作程序在首次派發前讀取路線，保留任務、快照與預留點數。已派發任務、重試及獨立的自動復原測試保留原路線，復原不會改寫歷史輸出。

<a id="s141"></a>

### S141 · Backup & restore drill / 备份与恢复演练 / 備份與還原演練

**English** · Open **Projects → Backup & restore drill → Create snapshot**. After **Integrity verified**, review **View manifest** and choose **Download snapshot**. To rehearse from disk, use **Open a saved snapshot** for the same project. **Verify integrity** repeats the checks. **Run restore drill** checks the file again, remaps references and reads the restored rows back. **Restore drill passed** shows the entry count and **Isolated namespace**. Choose **Inspect restored version** to check lyrics, melody note count, draft branches and generated output. **Undo restore** or closing the panel removes the temporary copy.

**简体中文** · 打开「项目 → 备份与恢复演练 → 创建快照」。看到「完整性校验通过」后，点「查看清单」核对内容，再点「下载快照」。在同一项目用「打开已保存的快照」选择本地文件。「校验完整性」可重复检查。「运行恢复演练」会再次校验文件、重建引用并逐条回读。「恢复演练成功」显示条目数和「隔离命名空间」。用「查看恢复的版本」核对歌词、旋律音符数、草稿分支和生成结果。点「撤销恢复」或关闭面板可清除临时副本。

**繁體中文** · 開啟「專案 → 備份與還原演練 → 建立快照」。看到「完整性驗證通過」後，點選「檢視清單」核對內容，再點選「下載快照」。在同一專案用「開啟已儲存的快照」選擇本機檔案。「驗證完整性」可重複檢查。「執行還原演練」會再次驗證檔案、重建參照並逐筆回讀。「還原演練成功」顯示筆數和「隔離命名空間」。用「檢視還原的版本」核對歌詞、旋律音符數、草稿分支和生成結果。點選「撤銷還原」或關閉面板可清除暫存副本。

**English** · Authenticated `GET /api/projects/{project_id}/backup` reads an active project in a single read-only, repeatable-read transaction. The `quya-backup` v1 TAR holds six JSON documents covering project details and budget, songs, versions, lyrics, generation references and draft history. History includes melody, alignment, merges and attachments. A checkout can make `source_revision` differ from `source_snapshot_revision`. The latter points to the actual retained snapshot. Audio, account data and credit transactions are excluded.

**简体中文** · 登录后，`GET /api/projects/{project_id}/backup` 在同一个只读可重复读事务中获取未移入回收站的项目。`quya-backup` v1 TAR 的六份 JSON 分别保存项目资料和预算、歌曲、版本、歌词、生成任务引用及草稿历史。历史包含旋律、对齐、合并和挂载。切回旧快照后，写入修订号 `source_revision` 可能与实际快照 `source_snapshot_revision` 不同。备份不含音频、账户数据和积分流水。

**繁體中文** · 登入後，`GET /api/projects/{project_id}/backup` 在同一個唯讀可重複讀取交易中取得未移入資源回收筒的專案。`quya-backup` v1 TAR 的六份 JSON 分別儲存專案資料和預算、歌曲、版本、歌詞、生成任務參照及草稿歷史。歷史包含旋律、對齊、合併與掛載。切回舊快照後，寫入修訂號 `source_revision` 可能與實際快照 `source_snapshot_revision` 不同。備份不含音訊、帳號資料和點數明細。

**English** · On HTTPS or localhost, `readBackup` checks the TAR structure, `SHA256SUMS` for `manifest.json`, each file's SHA-256, sizes, counts and links. **Snapshot damaged or incomplete** and **Incompatible backup version** indicate different failures. Either failure or a project mismatch stops the import before allocation. `restoreBackup` builds six browser memory tables per drill. Draft and attachment counts describe subsets of those rows. No file is uploaded, no live records change, and queued jobs remain inert.

**简体中文** · 通过 HTTPS 或 localhost 访问。 `readBackup` 检查 TAR 结构，用 `SHA256SUMS` 核对 `manifest.json`，再核对各文件的 SHA-256、大小、记录数和引用。「快照损坏或不完整」「备份版本不兼容」或项目不匹配时，在分配命名空间前停止，不写入数据。`restoreBackup` 在浏览器内存建立六张表。草稿和挂载数已包含在对应记录中。文件不上传，在线项目不变，排队任务不会执行。

**繁體中文** · 透過 HTTPS 或 localhost 存取。`readBackup` 檢查 TAR 結構，用 `SHA256SUMS` 核對 `manifest.json`，再核對各檔案的 SHA-256、大小、記錄數與參照。「快照損壞或不完整」「備份版本不相容」或專案不符時，在分配命名空間前停止，不寫入資料。`restoreBackup` 在瀏覽器記憶體建立六張表。草稿與掛載數已包含在對應記錄中。檔案不上傳，線上專案不變，排隊任務不會執行。

**Targeted checks / 定向验证 / 定向驗證**

~~~sh
cargo test --locked --offline -j 1 -p quya-server --lib --bin quya-server -- provider_drill project_backup_ project_export_ --test-threads=1
cd web
node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 --test-reporter=spec --test-name-pattern='^(provider drill|project backup|backup integrity|project export and backup)' tests/ui/providerSettings.test.mjs tests/providerDrillSql.test.mjs tests/projectExport.test.mjs tests/ui/backupIntegrity.test.mjs tests/ui/projectExport.test.mjs
~~~

<a id="s145"></a>

### S145 · Blind provider comparison / 供应商盲评对比台 / 供應商盲評對比台

**English** · In a saved draft choose **Open comparison → Generate pair**. Listen to **Option 1** and **Option 2**. Choose **Vote for option 1**, **Vote for option 2** or **Tie**. The result shows Mock A and Mock B, **Wins**, **Losses**, **Ties**, **Samples** and **Win rate**. Each provider gets one sample per vote. A tie adds no wins. One win and one tie give a 50% win rate. **Undo vote** subtracts this round and restores the same anonymous pair. **Next round** or a new saved revision closes the undo window.

**简体中文** · 在已保存草稿点「打开盲评 → 生成两份方案」，试听「方案甲」和「方案乙」。选「投给方案甲」「投给方案乙」或「平局」后，查看 Mock A 和 Mock B 的胜场、负场、平局数、样本数与胜率。每票给双方各计一个样本，平局不计胜场。一胜一平的胜率为 50%。「撤销投票」扣回本轮统计，恢复原匿名音频。「下一轮」或保存新修订后无法撤销上一票。

**繁體中文** · 在已儲存草稿點選「開啟盲評 → 產生兩份方案」，試聽「方案甲」和「方案乙」。選「投給方案甲」「投給方案乙」或「平手」後，查看 Mock A 和 Mock B 的勝場、敗場、平手次數、樣本數和勝率。每票給雙方各計一個樣本，平手不計勝場。一勝一平的勝率為 50%。「撤銷投票」扣回本輪統計，復原原本的匿名音訊。「下一輪」或儲存新修訂後無法撤銷上一票。

**English** · Apply `0040_provider_comparisons.sql`. Authenticated `GET /api/drafts/{id}/provider-comparison` resumes the current revision. POST to the same path with `revision`, `version` and `action` (`start`, `first`, `second`, `tie` or `undo`). Both local adapters receive one MusicRequest. The server varies pitch and shuffles playback order independently. The unvoted pair carries two base64 WAV files and no provider mapping. The transaction retains only the latest pair per draft and totals votes across the account. Purging a draft removes its contribution. On HTTP 409 use **Refresh comparison** or reopen the draft.

**简体中文** · 应用 `0040_provider_comparisons.sql`。登录后用 `GET /api/drafts/{id}/provider-comparison` 读取当前修订，同路径 POST 提交草稿修订、盲评版本和操作。两路本地模拟器共用一份生成请求，音高变化与播放顺序独立随机。未投票时只提供匿名 WAV，不返回来源映射。每份草稿保留最近一对音频，战绩按账户汇总。永久删除草稿会移除对应战绩。遇到 HTTP 409，点「刷新盲评」或重开草稿。

**繁體中文** · 套用 `0040_provider_comparisons.sql`。登入後以 `GET /api/drafts/{id}/provider-comparison` 讀取目前修訂，同路徑 POST 提交草稿修訂、盲評版本和操作。兩路本機模擬器共用一份產生請求，音高變化與播放順序獨立隨機。投票前只提供匿名 WAV，來源對應保留在伺服器。每份草稿保留最近一對音訊，戰績按帳號彙總。永久刪除草稿會移除對應戰績。遇到 HTTP 409，點選「重新整理盲評」或重新開啟草稿。

<a id="s146"></a>

### S146 · Section comments / 段落批注 / 段落批註

**English** · In a saved draft, open **Section comments** beside a verse or chorus. Enter a **New section comment** and choose **Add comment**. Use **Reply → Post reply**, then **Resolve** or **Reopen**. Filter with **All**, **Unresolved** or **Resolved**. The badge counts threads, including resolved ones. Replies share the thread status. **Refresh comments** retrieves the saved conversation.

**简体中文** · 在已保存草稿的主歌或副歌旁打开「段落批注」。输入「新段落批注」，点「添加批注」。用「回复 → 发送回复」跟进，再点「标记已解决」或「重开」。可按「全部」「未解决」「已解决」筛选。徽标统计全部主帖，含已解决主帖。回复沿用主帖状态。点「刷新批注」可读取已保存的讨论。

**繁體中文** · 在已儲存草稿的主歌或副歌旁開啟「段落批註」。輸入「新段落批註」，點選「新增批註」。用「回覆 → 送出回覆」跟進，再點選「標記為已解決」或「重新開啟」。可依「全部」「未解決」「已解決」篩選。徽章統計全部主題，包含已解決主題。回覆沿用主題狀態。「重新整理批註」可讀取已儲存的討論。

**English** · Apply `0041_draft_section_reviews.sql`. Authenticated `GET /api/drafts/{id}/section-review` returns the draft revision, review version and private threads. POST to the same path with `revision`, `version` and `change`. Use `add` with a one-based section and body, `reply` with a thread ID and body, or `resolve` with a thread ID and a boolean. Set `resolved` to false to reopen. The server quotes the saved section. A stale write returns 409. Each message allows 1–2,000 characters and each draft allows 500 messages including replies.

**简体中文** · 应用 `0041_draft_section_reviews.sql`。登录后用 `GET /api/drafts/{id}/section-review` 获取草稿修订、评审版本和私有讨论。同路径 POST 提交 `revision`、`version`、`change`。新增传从 1 开始的段号和正文，回复传主帖 ID 和正文，解决或重开传主帖 ID 和布尔值。服务器从已保存段落提取原文。版本过期返回 409。每条 1 至 2000 字符，每份草稿最多 500 条，含回复。

**繁體中文** · 套用 `0041_draft_section_reviews.sql`。登入後以 `GET /api/drafts/{id}/section-review` 取得草稿修訂、評審版本與私人討論。同路徑 POST 提交 `revision`、`version`、`change`。新增時提供從 1 開始的段號和正文，回覆時提供主題 ID 和正文，解決或重新開啟時提供主題 ID 和布林值。伺服器從已儲存段落取得原文。版本過期傳回 409。每則 1 至 2000 個字元，每份草稿最多 500 則，包含回覆。

**English** · For structural changes, PUT the draft with `section_origins` in new display order. For example, `[2, null]` moves the former second section to the top, adds a fresh section and detaches the former first section. Copies also use null. Detached threads have `section: null` and remain under **Removed sections** with the original quote, revision and replies. Matching words never reattach them. Purging the draft cascades to the review.

**简体中文** · 调整结构时，草稿 PUT 请求按新顺序传 `section_origins`。例如 `[2, null]` 把原第二段移到开头，再新增一段，原第一段的批注移至「已移除段落」。复制段落也用 null。已移除批注保留原文、修订和回复，日后出现同文段落也不会重新挂接。永久删除草稿会级联清理批注。

**繁體中文** · 調整結構時，草稿 PUT 請求依新順序傳入 `section_origins`。例如 `[2, null]` 將原第二段移到開頭，再新增一段，原第一段的批註移至「已移除段落」。複製段落也用 null。已移除批註保留原文、修訂和回覆，日後出現相同文字也不會重新掛接。永久刪除草稿會一併清除批註。

**Targeted checks / 定向验证 / 定向驗證**

~~~sh
TMPDIR="$PWD/target" QUYA_WRITE_COMPARISON_FIXTURE=1 QUYA_WRITE_REVIEW_FIXTURE=1 cargo test --locked --offline -j 1 -p quya-server --lib --bin quya-server -- provider_comparison section_review --test-threads=1
cd web
QUYA_USE_COMPARISON_FIXTURE=1 QUYA_USE_REVIEW_FIXTURE=1 node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 --test-reporter=spec --test-name-pattern='^(provider comparison|section review|draft SQL|lyric structure previews|chord editor rejects)' tests/providerComparisonSql.test.mjs tests/ui/providerComparison.test.mjs tests/ui/sectionReview.test.mjs tests/draftTracksSql.test.mjs tests/ui/lyricStructure.test.mjs
~~~
