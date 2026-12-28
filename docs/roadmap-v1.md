# Quya V1.0 开发路线与切片清单

> 对应 `docs/product-vision.md` 的「九、我建议的开发优先级 → V1.0：建立差异化体验」。
> 原则：每个切片可独立验收；每片采用「开发会话 → 复核会话」两段式；每轮约 60 轮提前收尾并写 `HANDOFF.md`；同一时间只跑一个会话。

| 切片 | 名称 | 一句话目标 |
| --- | --- | --- |
| S1 | 工程骨架与开发基线 | monorepo 起步：Rust/Axum 后端 + React/Vite 前端 + 部署拓扑 + CI |
| S2 | 用户与账户系统 | 注册 / 登录 / 当前用户 / JWT 刷新，前端登录页与路由保护 |
| S3 | 核心数据模型与迁移 | 项目、歌曲、版本、歌词、基因、灵感、积分、任务、渠道等核心表与仓储层 |
| S4 | 积分系统 | 积分账户、流水、预扣 / 结算 / 退回、余额与流水查询 |
| S5 | 渠道与模型能力管理 | 中转站配置后台：渠道 CRUD、能力声明、密钥加密脱敏、路由选择器 |
| S6 | 模拟供应商与异步任务队列 | Provider 抽象 + Mock 供应商 + 任务状态机 + SSE 进度 |
| S7 | 灵感收集箱 | 灵感 CRUD、类型与标签、搜索，前端灵感空间页面 |
| S8 | 半句 · AI 音乐制作人 | 对话式需求理解 → 三个创作方向方案（结构化校验） |
| S9 | AI 歌词工作台 | 结构化歌词、锁定句 / 禁用词、字数 / 韵脚 / 重复词基础分析 |
| S10 | 音乐生成任务链路 | 提交生成 → 渠道选择 → 任务 → 产物入库 → 生成歌曲版本，积分联动 |
| S11 | 音乐版本树 | 版本分支、回滚、对比元数据，前端版本树视图 |
| S12 | 音乐基因系统基础版 | 音乐基因 JSONB 档案、收藏、套用、融合、模板分享 |
| S13 | 副歌实验室基础版 | 副歌多方向候选、片段试听与收藏、选中片段继续创作 |
| S14 | Quya Studio 工作台骨架 | 三栏专业布局 + 三模式切换 + 全局波形播放器（前端） |
| S15 | 基础音频工具箱 | FFmpeg 封装：裁剪 / 合并 / 转码 / 淡入淡出 / 响度 / BPM |
| S16 | 集成验收与文档 | compose 一键拓扑、e2e 冒烟、架构与开发文档、CHANGELOG |

## 各切片详情与验收标准

### S1 工程骨架与开发基线
- **目标**：`server/`（Rust + Axum：`/api/health`、配置加载、tracing、OpenAPI 骨架、单元测试）；`web/`（React + TypeScript + Vite + Tailwind：品牌落地页展示「曲芽音乐 · Quya」「半句」「Quya Studio」「让每一个灵感，生长成音乐。」并请求 `/api/health`）；`docker-compose.yml`（PostgreSQL + server + web 目标拓扑）；`.env.example`；`Makefile`（dev/test/lint）；`.github/workflows/ci.yml`；`docs/development.md`；更新 README 仓库状态。
- **说明**：云主机无 Docker 守护进程（只写 compose 文件），本地直接跑 cargo / npm / 本机 PostgreSQL。
- **验收**：`cargo check` 与 `cargo test` 通过（server）；`npm run build` 通过（web）；health 单测通过；CI yaml 合法；开发文档步骤可复现。

### S2 用户与账户系统
- **目标**：`users` 迁移；`POST /api/auth/register`、`POST /api/auth/login`、`GET /api/auth/me`、`POST /api/auth/refresh`；Argon2 密码哈希；JWT（access + refresh）；统一错误响应；前端注册 / 登录页、token 存储、受保护路由与「我的」占位页。
- **验收**：集成测试覆盖 注册 → 登录 → me → 刷新；`cargo test`、`npm run build` 通过。

### S3 核心数据模型与迁移
- **目标**：迁移 `projects`、`songs`、`song_versions`、`lyrics`、`music_genes`、`inspirations`、`credit_accounts`、`credit_ledger`、`generation_jobs`、`channels`、`channel_capabilities`（JSONB 用于基因 / 参数）；Rust domain models + repository + projects / songs / versions 最小 REST。
- **验收**：迁移可在本地 PostgreSQL 执行；repository 测试；`cargo test` 通过。

### S4 积分系统
- **目标**：账户、流水；管理员充值、预扣（冻结）、结算（实扣 / 退回）、幂等键；`GET /api/credits/balance`、`GET /api/credits/ledger` 与内部服务函数。
- **验收**：幂等与余额一致性单测；迁移可跑。

### S5 渠道与模型能力管理
- **目标**：`channels` / `channel_models` CRUD、启停、优先级权重、能力声明（text / music / image / video 及 continue / inpaint / persona 等）；API Key 应用层加密存储（密钥来自环境变量），接口脱敏返回；健康检查；按能力 + 优先级的路由选择器；管理 API。
- **验收**：单测覆盖 加解密脱敏、能力路由排序、CRUD。

### S6 模拟供应商与异步任务队列
- **目标**：`LlmProvider` / `MusicProvider` / `ImageProvider` trait + `MockProvider`（确定性输出音频 / 歌词）；`generation_jobs` 状态机 queued → running → succeeded / failed、重试、成本记录；tokio worker 轮询；SSE `/api/jobs/{id}/events`。
- **验收**：状态机与 worker 单测；SSE 冒烟测试。

### S7 灵感收集箱
- **目标**：inspirations CRUD、类型（text / voice / photo / story 等）、标签、搜索；前端列表 / 新建 / 详情页；AI 分类与情绪识别留接口（mock）。
- **验收**：API 测试 + 前端 build。

### S8 半句 · AI 音乐制作人
- **目标**：`POST /api/producers/chat`（会话持久化）、`POST /api/producers/{id}/directions` 生成三个方向（标题 / 曲风 / 情绪 / 乐器 / 演唱 / 视角），经 `LlmProvider`（mock）返回并做 JSON Schema 校验；提示词模板；前端对话与方案卡片。
- **验收**：mock LLM 下三方案接口与 schema 校验单测通过。

### S9 AI 歌词工作台
- **目标**：`lyrics` 段落结构（verse / chorus / bridge …）CRUD、锁定句 / 禁用词；中文基础分析：字数、韵脚（拼音韵母近似）、重复词检测；API + 前端歌词编辑器。
- **验收**：分析函数单测；API 测试；前端 build。

### S10 音乐生成任务链路
- **目标**：`POST /api/generations` → 选渠道 → 创建 job → 调 `MusicProvider`（mock）→ 产物入库（本地 `data/artifacts`，存储接口可换 S3）→ 成功创建 `song_version`；失败重试；积分预扣 / 结算联动。
- **验收**：端到端测试（mock provider）从提交到版本生成成功。

### S11 音乐版本树
- **目标**：`song_versions` 树（`parent_version_id`）、分支、回滚、对比元数据（参数 / 歌词 / 模型 / 成本 / 满意度差异）；API；前端版本树视图（React Flow 或列表树）。
- **验收**：分支 / 回滚单测；API 测试；前端 build。

### S12 音乐基因系统基础版
- **目标**：`music_genes` JSONB（曲风 / 情绪 / BPM / 调性 / 人声 / 乐器 / 节奏 / 空间感 / 年代感 / 能量变化 / 歌词风格 / 结构）；收藏、套用生成新歌、融合两套基因、模板分享；「期望基因 vs 实际基因」字段预留。
- **验收**：融合 / 继承单测；API 测试。

### S13 副歌实验室基础版
- **目标**：副歌多方向候选（歌词方向 + 试听片段，mock 生成）、片段收藏、选中片段继续创作（调用 S10 链路）；API + 简单页面。
- **验收**：API 测试；前端 build。

### S14 Quya Studio 工作台骨架（前端）
- **目标**：三栏布局（左侧项目 / 版本列表，中间歌词与结构，右侧半句与参数，底部全局播放器 + wavesurfer 波形）；轻松 / 专业 / 工作室三模式切换；TanStack Router 路由。
- **验收**：`npm run build` 通过；关键组件可运行。

### S15 基础音频工具箱
- **目标**：FFmpeg 封装：裁剪、合并、转码、淡入淡出、响度标准化（loudnorm）、时长 / BPM（ffprobe）；服务接口 `/api/tools/*` 或 CLI；用正弦波样例做单测。
- **验收**：单测通过；ffmpeg 存在时 e2e 通过。

### S16 集成验收与文档
- **目标**：完整 compose（postgres + server + web）、一键启动说明；e2e 冒烟脚本；README / 开发文档 / 架构文档更新；CHANGELOG。
- **验收**：全量 `cargo test`、web build、冒烟脚本通过；文档完整。

## 开发约定（所有切片通用）
- 云主机工作目录：`/home/user/dev/quya`；PostgreSQL 与 Node、Rust 均在云主机本地可用。
- 每轮结束必须更新 `HANDOFF.md`（5 节），并汇报：改了哪些文件、跑了什么命令、真实结果、还剩什么。
- 绝不把真实 API Key / Token / 密码写入代码、日志、测试、提交或 `HANDOFF.md`。
