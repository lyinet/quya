# 曲芽音乐 · Quya

[English](README.en.md) · 简体中文 · [繁體中文佇列說明](docs/development.md#s30)

> **让每一个灵感，生长成音乐。**

曲芽音乐（**Quya**）是一个开源的 **AI 原生音乐创作工作室**（AI Music Studio）。
我们不做"输入提示词 → 生成 → 下载"的接口中转壳，而是围绕一个想法，陪你走完
**灵感 → 创作 → 打磨 → 表达** 的完整创作过程。

| | |
| --- | --- |
| 产品名称 | 曲芽音乐 |
| 英文品牌 | **Quya** |
| AI 助手 | **半句** |
| 专业工作室 | **Quya Studio** |
| 宣传语 | **让每一个灵感，生长成音乐。** |

## 产品理念

> 让每一个人都能拥有自己的音乐制作团队，从一个想法开始，完成一首真正属于自己的作品。

用户不需要懂提示词、乐理、编曲、混音，也不需要知道背后调用的是哪个模型；
有经验的创作者，则可以在 Quya Studio 里拿到足够深入的控制能力。

## 核心差异化

单纯堆叠"AI 写词 / 生成 / 翻唱 / 换声 / 封面 / MV / 多模型"很难形成竞争力。曲芽把重心放在五件事上：

1. **AI 音乐制作人（半句）** —— 解决"不知道该怎么创作"：表达想法 → 理解需求 → 给出创作方向 → 制作 → 试听 → 按意见修改。
2. **副歌实验室 Hook Lab** —— 先找到值得听的那十几秒，再决定是否完成整首歌。
3. **音乐版本树** —— 每次修改都保留版本、改了什么、参数与试听，像 Git 一样管理创作，但用户无需理解 Git。
4. **音乐基因系统** —— 曲风、情绪、BPM、调性、人声、乐器、空间感……可编辑、可继承、可收藏的"音乐档案"。
5. **虚拟音乐人与概念专辑** —— 从一首歌走向一张专辑、一个角色、一个持续生长的世界。

另外，「**双视角音乐**」与「**用音乐回复**」作为值得验证的传播玩法。

## 产品结构（规划）

- **创作首页**：多种创作入口，而不是一个巨大的提示词输入框
- **AI 创作工作台（Quya Studio）**：轻松模式 / 专业模式 / 工作室模式
- **灵感空间**：灵感收集箱、哼唱与录音、灵感关联
- **我的项目**：草稿、创作中、待修改、已完成、历史版本、素材
- **我的音乐空间**：歌曲、专辑、虚拟音乐人、音乐基因、收藏、试听室
- **音乐工具箱**：人声伴奏分离、BPM/调性检测、LRC、封面与歌词视频等
- **探索与互动**：创作挑战、音乐接龙、用音乐回复、试听与反馈
- **商业化与管理后台**：会员、积分、渠道与模型能力管理、任务监控

完整的产品思考与功能清单见 [docs/product-vision.md](docs/product-vision.md)。

## 技术路线（拟定）

- **后端**：Rust · Axum · Tokio · SQLx · Reqwest · Tower · Utoipa · OpenAPI · SSE / WebSocket
- **前端**：React · TypeScript · Vite · Tailwind CSS · shadcn/ui · Zustand · TanStack Query/Router · wavesurfer.js · Tiptap
- **音频**：FFmpeg · Symphonia · Rubato · RustFFT · ONNX Runtime（必要时独立的 Python 分析服务）
- **数据**：PostgreSQL（JSONB / pgvector）· 任务队列 · S3 兼容对象存储 · CDN
- **多端**：Web / Tauri 2 桌面端 / Tauri 2 移动端
- **部署**：Docker · Docker Compose · Caddy · GitHub Actions · Prometheus / Grafana / Sentry

前期采用模块化单体架构，不从一开始就拆微服务。

## 仓库状态

**S8 · [半句 AI 音乐制作人](docs/development.md#10-s8-半句-ai-音乐制作人)** 已实现。登录后打开「半句」，讲述创作想法，再点击「生成三个方向」。每张卡片展示标题、曲风、情绪、乐器、演唱和视角，可复制整套方案。对话与当前方案保存在 PostgreSQL，支持恢复和续聊。当前使用本地 Mock LLM，方案通过 JSON Schema 校验后才会保存。

**S7 · [灵感收集箱](docs/development.md#9-s7-灵感收集箱)** 已实现。登录后在「灵感箱」新建、浏览、编辑或删除自己的灵感，按正文、标签和类型组合搜索。支持文字、语音、照片、故事等九种类型。音视频和图片暂存为描述、转写或链接，分类和情绪分析使用本地 Mock。

**S6 · [模拟供应商与异步任务队列](docs/development.md#8-s6-模拟供应商与异步任务队列)** 已实现。服务启动后自动轮询 PostgreSQL 队列，使用 Mock 生成可重复的歌词、WAV 测试音和图片，记录尝试次数和模拟成本。登录用户可通过 `GET /api/jobs/{id}/events` 订阅自己任务的进度和断线续读。内部队列保留原有行为。

**S10a · [Mock preview / 模拟试听](docs/development.md#s10a)** — Open a saved draft and select **Generate preview**. Each successful job creates one child version with a one-second test tone. The mock reserves 5 credits, charges on success and refunds on final failure. / 打开已保存的歌词草稿，点击「生成试听」。每次生成成功都会创建一个带一秒测试音的子版本。预扣 5 积分，成功结算，最终失败全退。

**S10b · [Music provider adapter / 音乐供应商适配层](docs/development.md#s10b)** — The preview panel shows **Simulated provider**. A missing provider key selects the local mock and the job records the reason. Even configured channels run locally in this slice. Retries check the previous attempt by job ID before submitting again. / 试听面板标明「模拟供应商」。未配置供应商密钥时回退到本地模拟并记录原因。本阶段已配置的渠道也只在本地运行。自动重试先按任务 ID 查询上次结果，再决定是否重新提交。

**S11a · [Version tree and favorites / 版本树与收藏](docs/development.md#s11a)** — Open a saved draft and scroll to **Version tree**. Follow each branch, use the heart to save versions, filter by **Favorites** or set two versions as **A** and **B** to see creation time, status and simulation or live mode. Favorites stay with your account. / 打开已保存的草稿，在下方「版本树」查看父子分支，点击爱心收藏或取消收藏，用「已收藏」筛选。将两个不同版本分别设为 A、B，查看创建时间、状态和模拟或真实模式。收藏随账号保存。

**S12 · [Gene inheritance and chorus reuse / 基因继承与副歌复用](docs/development.md#s12)** — Choose **Reuse** in a saved draft’s **Version tree**. Inherit genre, mood, instruments, vocals and perspective, copy one exact chorus from any version of the same song, or do both. Select **Start new draft** and save to the same song or a new one. You can rewrite the chorus after the first save. The original stays unchanged. Reopen the draft to see both versions and the original section and revision under **Draft sources**.

在已保存草稿的「版本树」点击「复用」。可继承曲风、情绪、乐器、演唱和视角，也可从同曲任一版本复制一段副歌原文，两者可同时使用。点击「新建草稿」，另存到原曲或新歌。首次保存后即可改写副歌，原版本保持不变。重开草稿后，「草稿来源」仍显示所选的两个版本及副歌的原始段落序号和修订号。

**S13 · [Gene fusion / 基因融合](docs/development.md#s13)** — In a saved draft’s **Version tree**, choose **Set as A** and **Set as B** on different versions, then **Fuse genes**. Pick either version or merge each field. The preview deduplicates instruments and captures both version IDs, version numbers and choices. `fusion.fields` must contain exactly five keys of its own (`genre`, `mood`, `instruments`, `vocals`, `perspective`). Missing, extra or inherited keys are rejected.

With V1 open, set V3 as A and V2 as B. **Start fused draft** opens a new direction with blank lyrics. Write a section and save to the same song. V3 becomes the parent and V2 is the second source. **Back to base draft** before saving and **Open base draft** after saving both take you to V1. Reopen **Draft sources** to see both versions and **Field sources**. **Generate preview** uses the **Simulated provider** without a provider key.

在已保存草稿的「版本树」将两个不同版本分别设为 A 和 B，再点「基因融合」。每项可选一个来源或合并。预览会对乐器去重，并记录两个来源的 ID、版本号和当次选择。`fusion.fields` 必须且只能包含五个自身键，即曲风（`genre`）、情绪（`mood`）、乐器（`instruments`）、演唱（`vocals`）和视角（`perspective`），缺失、多余或继承来的键都会被拒绝。

在 V1 中将 V3 设为 A、V2 设为 B，点击「用融合方向新建草稿」会打开歌词为空的新草稿。写入歌词并保存到同曲后，V3 为父节点，V2 为第二来源。保存前的「返回基础草稿」和保存后的「打开基础草稿」都回到 V1。重开后可在「草稿来源」查看两个版本及「各字段来源」。未配置供应商密钥时仍可用模拟供应商生成试听。

**S14 · [Fusion draft preview loop / 融合草稿生成试听闭环](docs/development.md#s14)** — A saved fusion draft shows both immutable source versions beside **Music preview**. Generate it through the existing provider adapter. When a key or route is missing, the **Simulated provider** explains why in the selected queue language. Success charges 5 credits once and adds one child below the fusion draft while keeping `reuse.genes`, `reuse.fusion.source` and all five choices. A final failure refunds the hold, creates no child and enables **Retry generation**. / 保存后的融合草稿会在「音乐试听」旁显示两个不可变来源版本。生成沿用现有供应商适配层。缺少密钥或渠道时，「模拟供应商」会按所选队列语言说明原因。成功只结算 5 积分，在融合草稿下新增一个子版本，并保留 `reuse.genes`、`reuse.fusion.source` 和五项选择。最终失败会退回预扣积分，不创建子版本，并可点击「重试生成」。

**S15 · [A/B version comparison / 版本 A/B 对比试听](docs/development.md#s15)** — In **Version tree**, choose **Set as A** and **Set as B** on two different versions in either order. Compare version numbers, sources and parents. Genre, mood, instruments, vocals and perspective each show **Same** or **Different**. **Play A** and **Play B** switch between saved previews at no extra cost. Versions without audio still show their fields. **Clear comparison** stops playback and returns to the tree. English is the default.

在「版本树」把两个不同版本分别「设为 A」「设为 B」，可先选任一侧。并排查看版本号、来源和父节点，曲风、情绪、乐器、演唱、视角逐项标明「相同」或「不同」。点击「试听 A」或「试听 B」切换已保存的音频，不额外扣积分。没有音频的版本也能对比字段。「清除对比」会停止播放并恢复普通版本树。默认英文，可切换简体中文。

**S16 · [Version ratings and favorites / 版本评分与收藏](docs/development.md#s16)** — In a saved draft’s **Version tree**, choose 1–5 stars or **Clear rating**. Use the heart to add or remove a favorite independently. Both choices are saved to your account. Filter by **All**, **Favorites** or **Rating ≥ 4** and sort by highest or lowest rating. A/B shows both ratings and favorite states even when a filter hides a version. English is the default.

打开已保存草稿的「版本树」，点击 1–5 星评分或「清除评分」，用爱心单独收藏或取消收藏。两项设置均随账号保存。可筛选「全部」「已收藏」「评分 ≥ 4」，并按评分从高到低或从低到高排序。即使筛选隐藏了某个版本，A/B 仍同步显示双方的评分和收藏状态。默认英文，可切换简体中文。

**S17 · [A/B blind listening / A/B 盲听选优](docs/development.md#s17)** — Set two versions with saved previews as A and B, then open **Blind listening**. Each round shuffles the clips and hides the version numbers, ratings, favorites and sources. Play both at no extra cost, then choose **I prefer this one** to reveal both versions. Revealing the pair records one round in [blind results](docs/development.md#s18). Use **Add to favorites** or **Give 5 stars** to save your preference for the winner. **Exit blind listening** or **Esc** stops playback and restores the same pair, filter and sort order. English is the default.

选择两个已保存试听音频的版本，分别设为 A 和 B，点击「盲听选优」。每轮随机排列两个片段，隐藏版本号、评分、收藏和来源。试听不另扣积分。两段都试听过后，点击「更喜欢这个」揭晓双方身份。揭晓时会记一场[盲听战绩](docs/development.md#s18)。只有点击「收藏」或「给 5 星」才会为胜者保存对应设置。点击「退出盲听」或按 **Esc** 停止播放，恢复原有的 A/B 选择、筛选和排序。默认英文，可切换简体中文。

**S18 · [Blind listening results / 盲听战绩记录](docs/development.md#s18)** — Revealing a pair saves the winner, loser and time to your account once per round, even if you retry. Exiting before a pick saves no result. Ratings and favorites stay unchanged. The tree and A/B comparison show **Blind wins / rounds** for each version across its entire history. **Recent blind results** shows your latest 20 rounds across songs, newest first. **Clear my blind results** asks for confirmation before deleting your full history for all songs.

揭晓后，本账号会保存胜负版本和时间。未选就退出不计战绩，同一轮只记一次，评分和收藏保持不变。版本树和 A/B 对比显示每个版本累计的「盲听胜场 / 总场次」。「最近盲听战绩」按时间从新到旧列出本账号所有歌曲最近 20 场。点击「清空我的盲听战绩」并确认，会删除本账号所有歌曲的全部战绩。

If a save returns incomplete scores, the previous counts stay visible. **Retry saving result** uses the same round ID and remains available if clearing fails.

保存未返回完整的双方统计时，界面保留原战绩。点击「重试保存战绩」会沿用原轮次 ID。清空失败后仍可重试保存。

**S19 · [Blind win rate and recommended winner / 盲听胜率排序与推荐胜者](docs/development.md#s19)** — The version tree opens in **Tree order**. Choose **Sort by** → **Blind win rate** to rank versions by wins divided by rounds, highest first. Unplayed versions come last. **Recommended winner** marks the highest rate among versions of this song with at least 3 rounds, in any sort order. Ties favor the lower version number.

版本树默认按「版本树顺序」显示。选择「排序」→「盲听胜率」，可按胜场数除以总场次从高到低排列，未参赛版本排在最后。所有排序方式下，同曲至少参加 3 场盲听且胜率最高的版本都会标为「推荐胜者」。胜率相同时，版本号较小者优先。

**S20 · [Choose a song’s release / 选择歌曲正式版](docs/development.md#s20)** — In **Version tree**, click **Set as release** beside the **Recommended winner** or on any version. The **Release** badge moves to your choice. Use **Clear release** to leave the song without a release. This choice is private to your account and survives changes to blind results.

在「版本树」中，点击「推荐胜者」旁或任意版本上的「设为正式版」，「正式版」徽标会移到所选版本。点击「取消正式版」可让这首歌暂不指定正式版。选择仅对本账号可见，盲听战绩变化不会更改它。

**S21 · [Export a release sheet / 导出正式版发布单](docs/development.md#s21)** — In **Version tree**, set a release, then choose **Download Markdown** or **Copy Markdown** beside **Release sheet**. The sheet includes the song title, release badge and version number, saved lyrics, available musical genes, rating and blind win rate. It uses the selected version even when a filter hides it. Both actions stay disabled until you choose a release.

在「版本树」中设定正式版后，点击「发布单」旁的「下载 Markdown」或「复制 Markdown」。发布单包含歌名、正式版标记和版本号、已保存的歌词，以及可用的音乐基因、评分与盲听胜率。即使筛选隐藏了正式版，导出的仍是该版本。未指定正式版时，两个按钮均禁用。

**S22 · [Compare two versions’ lyrics / 两版歌词对比](docs/development.md#s22)** — In **Version tree**, choose **Set as A** and **Set as B** on any two versions of the same song. **Lyric diff** shows saved lines added to B (`+`), removed from A (`−`) or unchanged (`=`). An edit shows the old line followed by the new one. Identical lyrics show **No differences**. The read-only panel defaults to English and also supports Simplified and Traditional Chinese. If the server returns invalid lyric data, choose **Retry lyric diff** to reload the same pair.

在「版本树」中，任选同一首歌的两个版本，分别点击「设为 A」「设为 B」。「歌词对比」逐行显示 B 新增（`+`）、从 A 删除（`−`）和未变（`=`）的已保存歌词。修改行先显示旧行，再显示新行。歌词相同时明确提示「无差异」。对比只读，面板默认英文，也可切换简体或繁体中文。如果服务器返回的歌词数据格式有误，点击「重试歌词对比」即可重新读取这两个版本。

**S23 · [Version search and tags / 版本搜索与标签](docs/development.md#s23)** — In **Version tree**, type a tag and press Enter or **Add tag**. Click × to remove it. Tags are saved to your account. If the save is unconfirmed, choose **Retry tag change** to send the same list again or **Reload versions** to check what was saved. Tag editing resumes after either succeeds. **Search versions** matches a version name, a number such as `V12`, or part of a saved lyric. Select multiple tags to require all of them alongside the keyword and any favorites or rating filter. **Clear filters** restores the full list and keeps your sort order and A/B pair. Search and tag controls support English (default), Simplified Chinese and Traditional Chinese.

在「版本树」中输入标签，按回车或点击「添加标签」，点 × 可删除。标签会保存到服务端的个人版本目录。若无法确认是否保存，可点「重试标签修改」重发原列表，或点「重新加载版本」核对已保存的标签。任一操作成功后即可继续编辑标签。「搜索版本」可匹配版本名、版本号（如 `V12`）或已保存的歌词片段。多选标签时，版本须包含所有选中标签，还可叠加关键词和收藏或评分筛选。「清除筛选」一键恢复完整列表，保留排序和 A/B 选择。搜索与标签区域默认英文，可切换简体或繁体中文。

**S24 · [Generation history and parameter replay / 生成历史与参数复刻](docs/development.md#s24)** — The existing provider adapter keeps using the built-in offline simulation when credentials are absent. Open a saved draft to see the song’s generation history, status, simulation marker and captured parameters. Choose **Replay parameters** on a completed item to enqueue a new task from that server-side snapshot. / 无供应商凭据时，现有供应商适配层继续使用内置离线模拟。打开已保存草稿即可查看本歌曲的生成历史、状态、模拟来源标记和已保存参数。对已完成的任务点击「按参数复刻」，即可根据服务端快照重新排队生成。

**S25 · [Generation queue / 生成队列管理](docs/development.md#s25)** — Open a saved draft. **Music preview** and **Generation history** show the queue position and estimated wait for each queued job. Choose **Cancel queued job** before generation starts to get your 5 credits back. A cancelled job stays in history and creates no version. Choose **Retry generation** on a failed row to use its saved parameters and lyrics again. A new job reserves 5 credits. Queue controls default to English and also support Simplified and Traditional Chinese.

打开已保存的草稿，在「音乐试听」和「生成历史」查看排队位置和预计等待时间。开始生成前点击「取消排队」，即可退回 5 积分，保留历史且不创建版本。点击失败记录的「重试生成」，可用原参数和歌词重新排队。新任务预扣 5 积分。队列操作默认英文，也可切换简体和繁体中文。

開啟已儲存的草稿，在「音樂試聽」和「生成歷史」查看排隊位置和預計等待時間。開始生成前點選「取消排隊」，即可退回 5 積分，保留歷史且不建立版本。點選失敗紀錄的「重試生成」，可用原參數和歌詞重新排隊。新任務預扣 5 積分。

**S26 · [Generation queue priority / 生成队列优先级 / 生成佇列優先順序](docs/development.md#s26)** — In **Generation history**, choose **Move up**, **Move down** or **Move to top** on your own queued preview. Position and estimated wait reflect the shared queue. If the queue changes, the list refreshes. Check the new position before trying again. A job that has already left the queue cannot move.

在「生成历史」对本人排队中的试听任务点击「上移」「下移」或「置顶」。排位和预计等待时间按共享队列更新。队列版本冲突时列表会刷新，请确认新位置后再试。已离队的任务无法调整。

在「生成歷史」對本人排隊中的試聽任務點選「上移」「下移」或「置頂」。排位和預計等待時間會依共享佇列更新。佇列版本衝突時列表會重新整理，請確認新位置後再試。已離開佇列的任務無法調整。

Apply `0015_generation_queue.sql` → `0016_generation_queue_priority.sql` → [`0017_generation_queue_pause.sql`](server/migrations/0017_generation_queue_pause.sql) → [`0018_generation_queue_resume.sql`](server/migrations/0018_generation_queue_resume.sql) before starting the updated API and workers. / 启动新版 API 和所有 worker 前依次应用这四项迁移。 / 啟動新版 API 和所有 worker 前請依序套用這四項遷移。

| HTTP 409 | English | 简体中文 | 繁體中文 |
| --- | --- | --- | --- |
| `generation_queue_conflict` | Check the refreshed position before retrying. | 刷新后确认位置再试。 | 重新整理後確認位置再試。 |
| `generation_not_reorderable` | The job has left the queue. | 任务已离队，无法调整。 | 任務已離開佇列，無法調整。 |

**S27 · [Cancel all my queued jobs / 批量取消排队任务 / 批次取消排隊任務](docs/development.md#s27)** — Open a saved draft and check the count above **Generation history**. **Cancel all my queued jobs** immediately cancels your queued previews **across all songs**, including delayed retries. It shows the number cancelled and the total credits returned. Running and finished jobs, other accounts and legacy jobs without a hold stay unchanged. A queue conflict refreshes the count without resubmitting. A refund failure rolls back the entire batch.

打开已保存的草稿，在「生成历史」上方核对数量。点击「取消我的全部排队任务」立即取消本人**所有歌曲**的排队试听任务，包含等待自动重试的任务，并显示取消数量和实退积分总额。运行中、已结束、他人及无冻结记录的旧任务不受影响。队列冲突时刷新数量，不自动重发。任一退款失败则整批回滚。

開啟已儲存的草稿，在「生成歷史」上方核對數量。點選「取消我的全部排隊任務」立即取消本人**所有歌曲**的排隊試聽任務，包含等待自動重試的任務，並顯示取消數量和實退積分總額。執行中、已結束、他人及無凍結紀錄的舊任務不受影響。佇列衝突時重新整理數量，不會自動重送。任一退款失敗則整批回復原狀。

While the batch is pending, **Retry generation** stays disabled on failed previews. You can retry them manually once the request finishes. As soon as the server confirms cancellation, queued previews from the submitted snapshot show **Cancelled**. Their queue positions and controls disappear even if history fails to refresh. Use **Retry history** to check older records.

批量取消期间，生成失败的试听仍显示「重试生成」，按钮暂时禁用，请求结束后可手动重试。收到确认回执后，与提交快照版本一致的排队试听立即显示「已取消」，不再显示排队位置和队列操作。若历史刷新失败，可点击「重试读取历史」核对较旧记录。

批次取消期間，生成失敗的試聽仍顯示「重試生成」，按鈕暫時停用，請求結束後可手動重試。收到確認回執後，與送出時快照版本相符的排隊試聽立即顯示「已取消」，不再顯示排隊位置和佇列操作。若歷史重新整理失敗，可點選「重試讀取歷史」核對較舊紀錄。

S27 adds no migration. See [S30](docs/development.md#s30) for the current upgrade order. / S27 无新增迁移。当前升级顺序见 S30。 / S27 無新增遷移。目前升級順序見 S30。

**S28 · [Retry all my failed jobs / 批量重试失败任务 / 批次重試失敗任務](docs/development.md#s28)**

Open any saved draft. Above **Generation history**, check the count across **all your songs**, then choose **Retry all my failed jobs**. Each new preview reserves 5 credits. The latest failed attempt for each draft revision uses its saved parameters, even if you have unsaved edits. Older attempts and revisions with a replacement are skipped. The summary shows jobs queued, skipped and unable to queue. A new job can still fail later and receive its own refund. The preview stays on the original job if it is missing from refreshed history or the retry ID was already in use. If the queue changes, refresh and review the count before trying again.

打开任一已保存草稿，在「生成历史」上方核对本人**所有歌曲**的数量，点击「重试我的全部失败任务」。每个新试听冻结 5 积分。按草稿修订重试最新失败项，使用原参数，不采用未保存的修改。较旧或已有后续任务的失败记录会跳过。结果分别显示已入队、跳过和入队失败的数量。新任务后续生成失败时单独退款。若刷新后的历史中找不到原失败任务，或重试任务沿用已有 ID，页面不会切换试听。队列变化时，请刷新并核对数量后再试。

開啟任一已儲存的草稿，在「生成歷史」上方核對本人**所有歌曲**的數量，點選「重試我的全部失敗任務」。每個新試聽凍結 5 積分。依草稿修訂重試最新失敗項，使用原參數，不採用未儲存的修改。較舊或已有後續任務的失敗紀錄會略過。結果分別顯示已排隊、略過和排隊失敗的數量。新任務後續生成失敗時單獨退款。若重新整理後的歷史中找不到原失敗任務，或重試任務沿用已有 ID，頁面不會切換試聽。佇列變更時，請重新整理並核對數量後再試。

If history is unavailable, **Retry history** only reloads records. Batch retry becomes available after a successful read, including an empty history. After a conflict or lost reply, review the refreshed queue before trying again.

历史不可用时，「重试读取历史」只重新读取记录。成功读取后，即使当前歌曲历史为空，也可批量重试其他歌曲的失败项。发生冲突或回执丢失时，请核对刷新后的队列再操作。

歷史無法讀取時，「重試讀取歷史」只重新讀取紀錄。成功讀取後，即使目前歌曲歷史為空，也可批次重試其他歌曲的失敗項。發生衝突或回執遺失時，請先核對重新整理後的佇列再操作。

**S29 · [Pause and resume my queue / 个人生成队列暂停与恢复 / 個人生成佇列暫停與恢復](docs/development.md#s29)**

Open any saved draft and choose **Pause my queue** above **Generation history**, even if the queue is empty. The setting persists across sessions and covers all your songs. Running jobs continue. New previews and manual retries still enter the queue with a 5-credit hold each. Automatic retries keep the existing hold. You can change their priority or cancel them. Positions stay visible while wait estimates are hidden. **Resume my queue** restores dispatch in priority order as jobs become ready. Other accounts keep working throughout.

打开任一已保存草稿，在「生成历史」上方点击「暂停我的队列」，空队列也能暂停。设置按账号保存，重新登录后仍对本人所有歌曲生效。运行中的任务继续，新试听和手动重试仍各冻结 5 积分并入队。自动重试沿用原冻结。暂停时可调序、取消，显示排位，隐藏预计等待时间。点击「恢复我的队列」后，已到可用时间的任务按优先级调度。其他账号照常运行。

開啟任一已儲存的草稿，在「生成歷史」上方點選「暫停我的佇列」，空佇列也能暫停。設定依帳號儲存，重新登入後仍套用至本人的所有歌曲。執行中的任務繼續，新試聽和手動重試仍各凍結 5 積分並排隊。自動重試沿用原凍結。暫停時可調整順序、取消，顯示排位，隱藏預計等待時間。點選「恢復我的佇列」後，已到可用時間的任務依優先順序排程。其他帳號照常執行。

**S30 · [Schedule a queue resume / 个人生成队列定时恢复 / 個人生成佇列定時恢復](docs/development.md#s30)**

Choose **Manually** (default), **In 1 hour** or **Choose date and time**, then select **Pause my queue**. The date and time use your device’s time zone. While paused, use **Set resume time** to add or replace a timer. Choose **Manually** and **Remove timer and stay paused** to clear it, or **Resume my queue** to start dispatch now. Closing the page is safe. On its first poll at or after the deadline, the worker restores dispatch in priority order. While paused, confirmed positions stay visible and wait estimates stay hidden.

选择「手动恢复」（默认）、「1 小时后」或「指定日期和时间」，再点击「暂停我的队列」。日期和时间使用设备本地时区。暂停期间可用「设置恢复时间」新增或修改定时。选择「手动恢复」并点击「取消定时并保持暂停」可清除定时，也可点击「恢复我的队列」立即恢复。关闭网页后定时仍生效。worker 到点后首次轮询即恢复按优先级调度。暂停期间保留已确认的排位，隐藏估时。

選擇「手動恢復」（預設）、「1 小時後」或「指定日期和時間」，再點選「暫停我的佇列」。日期和時間使用裝置本機時區。暫停期間可用「設定恢復時間」新增或修改定時。選擇「手動恢復」並點選「取消定時並保持暫停」可清除定時，也可點選「恢復我的佇列」立即恢復。關閉網頁後定時仍生效。worker 到點後首次輪詢即恢復依優先順序排程。暫停期間保留已確認的排位，隱藏估時。

After a move or automatic resume, **Waiting for an updated queue position…** means the job’s position is still unconfirmed. Move controls become available once the position refreshes. The page never resends a move automatically.

调序或自动恢复后，「正在等待排队位置更新…」表示该任务的排位尚未确认。排位更新后才能再次调序，网页不会自动重发调序请求。

調整順序或自動恢復後，「正在等待排隊位置更新…」表示該任務的排位尚未確認。排位更新後才能再次調整順序，網頁不會自動重送調整請求。

**S38 · [Delete a profile copy / 删除档位副本 / 刪除檔位副本](docs/development.md#s38)**

In **Music preview**, select a copy you own and click **Delete copy**. Check the name, then choose **Confirm deletion** or **Cancel**. Deletion permanently removes the copy from the list and picker. If it was still selected, the picker returns to the matching built-in profile. Any later selection takes priority. Submitted jobs, history, retries and replays keep the original profile and name. If the result is unclear, click **Reload copies** to check the list without repeating the deletion.

在「音乐试听」中选中当前账户的副本，点击「删除副本」。核对名称后点击「确认删除」或「取消」。删除后无法恢复，副本会从列表和选择器中消失。若删除时仍选中该副本，选择器会回退到对应的内置档位。若已切换档位，则保留新选择。已提交任务、历史、重试和复刻保留原档位和名称。若结果不明确，点击「重新加载副本」只会读取列表，不会再次删除。

在「音樂試聽」中選取目前帳號的副本，按「刪除副本」。核對名稱後按「確認刪除」或「取消」。刪除後無法復原，副本會從清單和選擇器中消失。若刪除時仍選取該副本，選擇器會回到對應的內建檔位。若已切換檔位，則保留新選擇。已提交的任務、歷史紀錄、重試和復刻保留原檔位和名稱。若結果不明確，按「重新載入副本」只會讀取清單，不會再次刪除。

**S37 · [Rename a profile copy / 重命名档位副本 / 重新命名檔位副本](docs/development.md#s37)**

In **Music preview**, select a copy from your account and click **Rename copy**. Built-in profiles have fixed names. Enter a name and click **Save name** or press Enter. Press Esc to cancel. After trimming leading and trailing whitespace, the name must fit on one line and contain 1–40 Unicode code points. Names are case-sensitive and must be unique across all tiers in your account. The new name applies to future previews. Submitted tasks, history, retries and replays keep the original label. Renaming costs no credits and leaves simulated processing time unchanged. If you miss the confirmation, click **Reload copies** to check the result without submitting again.

在「音乐试听」中选中当前账户的副本，点击「重命名副本」。内置档位名称固定。输入名称后点击「保存名称」或按回车，按 Esc 可取消。去除首尾空白后，名称须为单行，长度为 1～40 个 Unicode 码点。名称区分大小写，同一账户下不同档位的副本也不能重名。新名称用于今后提交的试听。已提交的任务、历史记录、重试和复刻保留原名称。改名不消耗积分，也不改变模拟处理耗时。未收到确认时，点击「重新加载副本」即可查看结果，无需再次提交。

在「音樂試聽」中選取目前帳號的副本，按「重新命名副本」。內建檔位名稱固定。輸入名稱後按「儲存名稱」或 Enter，按 Esc 可取消。去除首尾空白後，名稱須為單行，長度為 1～40 個 Unicode 碼點。名稱區分大小寫，同一帳號下不同檔位的副本也不能同名。新名稱用於日後送出的試聽。已送出的任務、歷史紀錄、重試和復刻保留原名稱。改名不消耗積分，也不影響模擬處理時間。未收到確認時，按「重新載入副本」即可查看結果，無須再次送出。

**S36 · [Duplicate a provider profile / 复制供应商配置 / 複製供應商設定](docs/development.md#s36)**

In **Music preview**, select a profile and click **Duplicate profile**. The new copy is saved to your account and selected for the next preview. Copying **Fast** gives **Fast (copy)**, then **Fast (copy 2)**, even when you copy the first copy. Each copy keeps the same simulated processing time. No keys are copied or required. On a shared browser, each account remembers its own selection. If the confirmation is lost, you can still change profiles and click **Reload copies**. This checks what was saved without creating another copy or changing your selection.

在「音乐试听」中选中一个档位，点击「复制配置」。副本会保存到当前账户并自动选中，供下次试听使用。复制「快速」会得到「快速（副本）」，再复制原档位或该副本都会得到「快速（副本 2）」。副本保留原模拟处理耗时，无需密钥，也不会复制密钥。共用浏览器时，各账户分别记住上次的选择。如果未收到确认，改选档位后仍可点击「重新加载副本」查看保存结果。此操作不会创建新副本或改变当前选择。

在「音樂試聽」中選取一個檔位，按「複製設定」。副本會儲存至目前帳號並自動選取，供下次試聽使用。複製「快速」會得到「快速（副本）」，再次複製原檔位或該副本都會得到「快速（副本 2）」。副本保留原模擬處理耗時，無需金鑰，也不會複製金鑰。共用瀏覽器時，各帳號會分別記住上次的選擇。如果未收到確認，改選檔位後仍可按「重新載入副本」查看儲存結果。此操作不會建立新副本或變更目前的選擇。

**S35 · [Provider profiles for simulated generation / 模拟生成供应商档位 / 模擬生成供應商檔位](docs/development.md#s35)**

In **Music preview**, choose **Fast**, **Balanced** (default) or **High quality** before generating. Simulated processing takes 0.5, 1 or 2 seconds respectively. Each preview still produces a one-second test tone for 5 credits. Your browser remembers the choice. The queue and history show each job’s original profile, including after a retry or replay. If the provider status check returns 503, you can still generate with your chosen profile.

在「音乐试听」中，生成前可选「快速」「均衡」（默认）或「高质量」，模拟处理分别耗时 0.5、1 或 2 秒。每次试听仍为一秒测试音，成功扣 5 积分。浏览器会记住选择。队列和历史显示各任务提交时的档位，重试或复刻也沿用原档位。供应商状态检查返回 503 时，仍可按所选档位生成。

在「音樂試聽」中，生成前可選「快速」「均衡」（預設）或「高品質」，模擬處理分別耗時 0.5、1 或 2 秒。每次試聽仍為一秒測試音，成功扣 5 點積分。瀏覽器會記住選擇。佇列和歷史顯示各任務送出時的檔位，重試或復刻也沿用原檔位。供應商狀態檢查回傳 503 時，仍可依所選檔位生成。

**S34 · [Refresh provider status / 手动刷新供应商状态 / 手動重新整理供應商狀態](docs/development.md#s34)**

In **Music preview → Providers**, choose **Refresh status** to check again. The button is disabled during a check. **Last checked** shows the local time of the last successful check. If the service returns 503, a warning appears and the previous badges and time stay visible. You can still choose **Generate preview**.

在「音乐试听 → 供应商」中点击「刷新状态」。检查期间按钮会禁用。「上次检查」显示最近一次成功检查的本地时间。若服务返回 503，面板会提示刷新失败并保留原有徽标和时间，仍可点击「生成试听」。

在「音樂試聽 → 供應商」中點選「重新整理狀態」。檢查期間按鈕會停用。「上次檢查」顯示最近一次成功檢查的本機時間。若服務回傳 503，面板會提示重新整理失敗並保留原有徽章和時間，仍可點選「生成試聽」。

**S33 · [Provider status / 供应商状态 / 供應商狀態](docs/development.md#s33)**

The **Providers** badges in **Music preview** show that the simulated provider is available. The live provider is not configured and is disabled. If the status check fails, you can still choose **Generate preview** on a saved draft.

「音乐试听」的「供应商」徽标显示模拟供应商可用，真实供应商未配置且未启用。即使状态查询失败，仍可在已保存的草稿上点击「生成试听」。

「音樂試聽」的「供應商」徽章顯示模擬供應商可用，真實供應商未設定且未啟用。即使狀態查詢失敗，仍可在已儲存的草稿上點選「生成試聽」。

**S32 · [Simulated provider / 模拟供应商 / 模擬供應商](docs/development.md#s32)**

The **Simulated provider** runs locally without a provider key. Save the draft, then choose **Generate preview**. The job joins your queue, moves from **Queued** to **Generating** and saves a child version in the version list. The preview is a one-second test tone. It costs 5 credits. A paused queue waits for dispatch to resume. If playback fails, **Reload audio** fetches the saved preview again at no extra cost.

**模拟供应商**在本地运行，无需供应商密钥。保存草稿后点击「生成试听」，任务进入现有队列，从「排队中」进入「生成中」。完成后，版本列表会显示新的子版本，可试听一秒测试音，扣除 5 积分。队列暂停时，任务会等到恢复调度后再开始。如播放失败，点击「重新加载音频」可再次读取已保存的试听，不会重复扣费。

**模擬供應商**在本機執行，無需供應商金鑰。儲存草稿後點選「生成試聽」，任務進入現有佇列，從「排隊中」進入「生成中」。完成後，版本清單會顯示新的子版本，可試聽一秒測試音，扣除 5 點積分。佇列暫停時，任務會等到恢復調度後再開始。如播放失敗，點選「重新載入音訊」可再次讀取已儲存的試聽，不會重複扣費。

To test recovery, choose **Simulate one failure** on a saved revision with no prior job. The failed job returns the 5 reserved credits and creates no version. Choose **Retry generation** for this job or **Retry all my failed jobs** for eligible failures across all songs. Each retry reserves 5 credits and runs normally.

要验证失败恢复，在尚未提交过任务的已保存修订上点击「模拟失败一次」。任务失败后退回冻结的 5 积分，不创建版本。点击「重试生成」单独重试，或点击「重试我的全部失败任务」批量重试账号下所有歌曲中符合条件的失败任务。每次重试重新冻结 5 积分，按正常流程生成。

要驗證失敗恢復，在尚未提交過任務的已儲存修訂上點選「模擬失敗一次」。任務失敗後退回凍結的 5 點積分，不建立版本。點選「重試生成」單獨重試，或點選「重試我的全部失敗任務」批次重試帳號下所有歌曲中符合條件的失敗任務。每次重試重新凍結 5 點積分，按正常流程生成。

**S31 · [Queue overview and resume countdown / 队列概览与恢复倒计时 / 佇列概覽與恢復倒數計時](docs/development.md#s31)**

The queue overview shows how many jobs are waiting across all your songs and whether dispatch is paused. An empty queue is marked explicitly. Only a scheduled pause shows the local resume time and a countdown. In the final minute you’ll see **Less than 1 minute left**. At the deadline the page checks the queue automatically. It stays marked as paused until the server confirms resumption. If a refresh fails, **Last confirmed** identifies the saved status and count.

队列概览显示本账号所有歌曲的排队任务数和暂停状态，空队列会明确提示。仅定时暂停时显示本地恢复时刻和倒计时，最后一分钟显示「剩余不足 1 分钟」。到点后网页自动刷新，服务端确认恢复前仍显示暂停。刷新失败时，「上次确认」标出保留的状态和任务数。

佇列概覽顯示本帳號所有歌曲的排隊任務數和暫停狀態，空佇列會明確提示。僅定時暫停時顯示本機恢復時刻和倒數計時，最後一分鐘顯示「剩餘不足 1 分鐘」。到點後網頁自動重新整理，伺服器確認恢復前仍顯示暫停。重新整理失敗時，「上次確認」標出保留的狀態和任務數。

The countdown includes time spent downloading the queue response. The page checks the account at the deadline even if song history is still loading. **In 1 hour** uses the same clock as the countdown, so changing the device clock won’t shift the scheduled time.

下载队列响应所用的时间也计入倒计时。即使歌曲历史仍在加载，网页也会在到点时检查账号队列。「1 小时后」和倒计时使用同一时钟，调整设备时间不会改变预定的恢复时刻。

下載佇列回應所用的時間也計入倒數計時。即使歌曲歷史仍在載入，網頁也會在到點時檢查帳號佇列。「1 小時後」和倒數計時使用同一時鐘，調整裝置時間不會改變預定的恢復時刻。

[Offline checks / 离线回归 / 離線回歸](docs/development.md#s26-checks) · Web

```sh
NODE_PATH="$PWD/target/s16/node_modules" node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 --test-reporter=spec web/tests/generations.test.mjs web/tests/queueDispatch.test.mjs web/tests/ui/generations.test.mjs
```

管理员可通过 [S5 渠道与模型能力管理](docs/development.md#7-s5-渠道与模型能力管理) 配置渠道和模型、检查上游健康状态、按能力预览路由。保存上游凭据前需配置独立的 `QUYA_CHANNEL_ENCRYPTION_KEY`。

后端还提供账户认证、项目与歌曲版本管理、[积分余额和流水查询](docs/development.md#6-s4-积分系统)。管理员充值、冻结、结算和退回通过内部服务调用。后续创作界面与生成链路见 [V1 路线图](docs/roadmap-v1.md)。

准备 Rust stable、Node.js 22（≥ 22.13）、GNU Make 和 PostgreSQL 14，按[开发指南](docs/development.md) 配置本地数据库连接与 JWT 签名密钥后，在仓库根目录运行：

```bash
npm --prefix web ci
make dev
```

打开 [曲芽音乐](http://127.0.0.1:5173)，可直接访问 [健康检查](http://127.0.0.1:3000/api/health) 和 [OpenAPI JSON](http://127.0.0.1:3000/api/openapi.json)。服务启动时自动执行 SQLx 迁移，无需 Docker。运行 `make lint` 和 `QUYA_RUN_DB_TESTS=1 make test` 验证工程与数据库仓储。

## 参与贡献

欢迎任何形式的参与：问题反馈、方案讨论、文档完善与代码贡献。
请先阅读 [CONTRIBUTING.md](CONTRIBUTING.md) 与 [行为准则](CODE_OF_CONDUCT.md)；安全问题请按 [SECURITY.md](SECURITY.md) 私密报告。

## 开源协议

本项目基于 [Apache License 2.0](LICENSE) 开源。

> 「曲芽音乐」「Quya」「Quya Studio」「半句」等名称与标识的商标权归项目所有者所有，Apache-2.0 不授予商标使用许可。
