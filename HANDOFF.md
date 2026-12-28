# S1 工程骨架与开发基线 · 复核通过

## 1. 当前总目标与验收标准

按 `docs/roadmap-v1.md` 的 S1 建立可在本机启动的单仓库，要求后端检查与健康单测、前端构建、CI YAML 校验均通过，且能按开发文档复现品牌页与 API 联调。

**2026-12-28 复核结论：S1 通过。** 初测发现两处问题，已修复并复测。未发现用占位实现或静态在线状态代替 S1 功能的情况。半句与 Quya Studio 在本切片仅做产品展示。

## 2. 已完成改动清单

本轮修复和补测涉及以下文件。

- `server/src/config.rs` 的 `Config::parse` 拒绝端口 0。修复前操作系统分配随机端口，Vite 仍指向 0。新增 `rejects_ephemeral_ports_for_the_dev_proxy`，覆盖 IPv4、IPv6 和端口上界。
- `server/src/main.rs` 的 `openapi_describes_health_response` 补查健康模型的 `status`、`service`、`version` 三个必填字符串字段。
- `web/src/ServiceStatus.tsx` 调用新增的 `web/src/health.ts` 中的 `isQuyaHealthy`。修复前只要状态为 ok 就会显示在线，现同时核对服务名和非空版本，允许版本升级及扩展字段。
- 新增 `web/tests/health.test.mjs`，覆盖有效、服务不符、异常状态及缺失或错误字段。`web/package.json` 增加 Node 内置测试命令，`Makefile` 的 `test` 接入前端测试，现有 CI 自动执行。无新增依赖。
- `README.md`、`docs/development.md` 说明页面加载时检查、失败重试、端口范围和逐项验证命令。`HANDOFF.md` 更新为本次复核结果。

已逐项核对上一轮的其余实现。

- `Cargo.toml`、`Cargo.lock`、`server/Cargo.toml` 管理工作区和依赖。`Config::load`、`main`、`run`、`app`、`health`、`ApiDoc` 提供配置加载、tracing、Axum、健康检查及 OpenAPI。
- `web/package-lock.json`、`web/tsconfig.json`、`web/eslint.config.js`、`web/vite.config.ts` 配置前端工具与同源代理。`web/index.html`、`web/public/quya.svg`、`web/src/main.tsx`、`web/src/App.tsx`、`web/src/styles.css` 实现 React 品牌页和 Tailwind 样式。
- `.env.example`、`docker-compose.yml`、`Makefile`、`.github/workflows/ci.yml` 覆盖示例配置、三服务拓扑、开发和验收入口、push 与 pull request 检查。

## 3. 已运行验证与真实结果

本机使用 Rust/Cargo 1.101.0、Node.js 22.24.0、npm 10.9.9。修复前后均执行了检查，以下为通过的结果。

- `npm --prefix web ci` 输出 `added 173 packages in 1m`。核对了前端锁文件与包声明。
- 在 `server/` 执行 `cargo check`、`cargo test`、`cargo clippy --all-targets --locked -- -D warnings`、`cargo build --locked`，均退出 0。初测 3 项通过，修复后输出如下。

```text
test config::tests::parses_bind_address_and_rejects_invalid_config ... ok
test config::tests::rejects_ephemeral_ports_for_the_dev_proxy ... ok
test tests::health_returns_ok_and_version ... ok
test tests::openapi_describes_health_response ... ok
test result: ok. 4 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.07s
```

- 在 `web/` 执行 `npm test`、`npm run build`、`npm run lint`，均退出 0。测试输出 `# pass 3`、`# fail 0`。TypeScript 严格检查通过，Vite 8.4.6 输出 `18 modules transformed`，HTML 0.61 kB、CSS 10.61 kB、JS 223.47 kB。
- 根目录 `make lint`、`make test` 均退出 0，包含 `cargo fmt --all --check`、工作区 Clippy 严格检查、ESLint、Cargo 检查、两端共 7 项测试和生产构建。
- `make dev` 和 `npm --prefix web run preview` 启动成功。用 `curl -fsS` 分别请求 3000、5173、4173 的 `/api/health`，均为 HTTP 200，正文为 `{"status":"ok","service":"quya-server","version":"0.1.0"}`。三处 `/api/openapi.json` 内容一致，OpenAPI 3.1.0 正确引用 Health 模型。POST 健康路径返回 405，未知 API 返回 404。
- Chromium 146 + Playwright 在开发页和生产预览各检查 8 种宽度（320 至 1440 像素），四项品牌文案、布局、卡片、主题切换均通过。503、无效 JSON、异常状态、缺字段和其他服务响应均显示「连接失败」，重试可恢复。后两项修复前误报「服务在线」。
- 分开运行 `cargo run --locked` 与 `npm --prefix web run dev -- --port 5174`，指定 API 3100，代理跟随成功。实际停掉后端再刷新显示失败，重启并点重试恢复在线。另拦截请求不返回，从刷新到失败提示实测 5.44 秒，重试恢复。测试进程已退出，所有测试端口已释放。
- 独立进程验证配置文件、进程变量优先、tracing 路径不含查询参数及 SIGINT。错误文件、无效地址、无效日志过滤器和端口 0 均以状态 1 退出，端口 0 修复前会启动。
- `actionlint .github/workflows/ci.yml` 退出 0。PyYAML 和 jsonschema 对工作流、Compose 校验通过。经 SHA-256 校验的独立 Compose v2.39.4 执行 `tmp/review/docker-compose --env-file .env.example config --quiet` 退出 0，服务为 postgres、server、web。
- `git diff --check` 通过；另对未跟踪文件检查行尾与空白。原有文档保留，`LICENSE` 和 `NOTICE` 未改动。

## 4. 未完成事项与下一步第一条指令

1. S1 本机验收无遗留失败。调度方先执行 `git status --short -uall` 核对清单，包括未跟踪的工程文件与两份新增前端文件，再由调度方提交、推送。
2. 推送后查看 GitHub Actions 托管结果。本机完成静态拓扑校验，未启动 Docker 容器。两项均不阻塞 S1 本地验收。
3. 收到 S2 开发指令后，先读本文件及 `docs/roadmap-v1.md` 的 S2 小节，再开展用户与账户系统。本次未进入 S2。

## 5. 关键约束与已排雷结论

- 仅操作本项目，保密配置不入库。未执行提交或推送。复核脚本、工具与日志位于被忽略的 `tmp/review/`，工程测试和 CI 不依赖该目录。
- 本机按 `docs/development.md` 设置项目内的 `tmp/cargo`、`tmp/rustup`、`tmp/npm` 缓存。先完成 `npm --prefix web ci`，再执行 `make lint` 和 `make test`。
- 在根目录启动后端以加载根目录的可选配置。API 默认 3000，开发页 5173，预览 4173。Compose 数据库使用主机 5433，避免与本机 5432 冲突。
- S1 健康检查只反映 API 响应能力，不依赖数据库和外部服务。页面加载及手动重试时检查，不做定时轮询。
