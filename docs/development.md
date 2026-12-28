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

最后一条返回 OpenAPI 3.1 文档，含健康检查和项目、歌曲、版本接口。健康检查本身只验证 API 进程可以响应。

页面加载时发起一次检查，收到成功响应且 `status` 为 `ok`、`service` 为 `quya-server`、`version` 为非空字符串才显示「服务在线」。请求超过 5 秒或返回异常时显示「连接失败」。可在分开启动的两个终端中停掉后端并刷新页面，确认出现失败提示，再启动后端并点击「重试」确认恢复。

## 2. 配置

默认无需配置文件。需要修改时，若根目录尚无 `.env`，执行 `cp .env.example .env`。不要将本机配置或凭据提交到仓库。进程环境变量优先于文件配置。

| 变量 | 本地默认值 | 用途 |
| --- | --- | --- |
| `QUYA_BIND_ADDR` | `127.0.0.1:3000` | 后端监听的 IP 与端口（1 至 65535）。Vite 默认根据该地址转发 `/api`，无法跟随端口 0 随机分配的地址 |
| `QUYA_DATABASE_URL` | `postgres://quya@127.0.0.1:5432/quya_dev` | 后端数据库，支持通过 `PGPASSWORD` 单独传入密码 |
| `QUYA_JWT_SECRET` | 仅限开发的占位值 | 设置至少 32 字节的独立随机值，勿在共享环境使用默认值 |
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
- `make test` 执行 Cargo 检查、后端单元测试、前端健康响应测试和生产构建。前端测试使用 Node.js 内置测试运行器，构建包含 TypeScript 严格类型检查。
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
