# Quya · 曲芽音乐

English · [简体中文](README.md) · [繁體中文佇列說明](docs/development.md#s30)

Quya is an open-source music studio. Collect an idea, develop it into a song with the producer assistant, save a draft and generate a preview. Compare versions by ear, review lyric changes and select a release. [The project overview](README.md) lists the features and their development milestones.

## Start locally

Use stable Rust, Node.js 22.13 or later, GNU Make and PostgreSQL 14. Follow the [local setup guide](docs/development.md#1-本地启动) for database and service configuration. From the repository root, run `npm --prefix web ci` and `make dev`, then open [Quya](http://127.0.0.1:5173). The [simulation path](docs/development.md#s10b) supports previewing without a provider key.

## Personal generation queue

The queue and history controls default to English. You can also select Simplified or Traditional Chinese.

**S30 · [Schedule a queue resume / 个人生成队列定时恢复 / 個人生成佇列定時恢復](docs/development.md#s30)**

Choose **Manually** (default), **In 1 hour** or **Choose date and time**, then select **Pause my queue**. The date and time use your device’s time zone. While paused, use **Set resume time** to add or replace a timer. Choose **Manually** and **Remove timer and stay paused** to clear it, or **Resume my queue** to start dispatch now. Closing the page is safe. On its first poll at or after the deadline, the worker restores dispatch in priority order. While paused, confirmed positions stay visible and wait estimates stay hidden.

选择「手动恢复」（默认）、「1 小时后」或「指定日期和时间」，再点击「暂停我的队列」。日期和时间使用设备本地时区。暂停期间可用「设置恢复时间」新增或修改定时。选择「手动恢复」并点击「取消定时并保持暂停」可清除定时，也可点击「恢复我的队列」立即恢复。关闭网页后定时仍生效。worker 到点后首次轮询即恢复按优先级调度。暂停期间保留已确认的排位，隐藏估时。

選擇「手動恢復」（預設）、「1 小時後」或「指定日期和時間」，再點選「暫停我的佇列」。日期和時間使用裝置本機時區。暫停期間可用「設定恢復時間」新增或修改定時。選擇「手動恢復」並點選「取消定時並保持暫停」可清除定時，也可點選「恢復我的佇列」立即恢復。關閉網頁後定時仍生效。worker 到點後首次輪詢即恢復依優先順序排程。暫停期間保留已確認的排位，隱藏估時。

After a move or automatic resume, **Waiting for an updated queue position…** means the job’s position is still unconfirmed. Move controls become available once the position refreshes. The page never resends a move automatically.

调序或自动恢复后，「正在等待排队位置更新…」表示该任务的排位尚未确认。排位更新后才能再次调序，网页不会自动重发调序请求。

調整順序或自動恢復後，「正在等待排隊位置更新…」表示該任務的排位尚未確認。排位更新後才能再次調整順序，網頁不會自動重送調整請求。

**S29 · [Pause and resume my queue / 个人生成队列暂停与恢复 / 個人生成佇列暫停與恢復](docs/development.md#s29)**

Open any saved draft and choose **Pause my queue** above **Generation history**, even if the queue is empty. The setting persists across sessions and covers all your songs. Running jobs continue. New previews and manual retries still enter the queue with a 5-credit hold each. Automatic retries keep the existing hold. You can change their priority or cancel them. Positions stay visible while wait estimates are hidden. **Resume my queue** restores dispatch in priority order as jobs become ready. Other accounts keep working throughout.

打开任一已保存草稿，在「生成历史」上方点击「暂停我的队列」，空队列也能暂停。设置按账号保存，重新登录后仍对本人所有歌曲生效。运行中的任务继续，新试听和手动重试仍各冻结 5 积分并入队。自动重试沿用原冻结。暂停时可调序、取消，显示排位，隐藏预计等待时间。点击「恢复我的队列」后，已到可用时间的任务按优先级调度。其他账号照常运行。

開啟任一已儲存的草稿，在「生成歷史」上方點選「暫停我的佇列」，空佇列也能暫停。設定依帳號儲存，重新登入後仍套用至本人的所有歌曲。執行中的任務繼續，新試聽和手動重試仍各凍結 5 積分並排隊。自動重試沿用原凍結。暫停時可調整順序、取消，顯示排位，隱藏預計等待時間。點選「恢復我的佇列」後，已到可用時間的任務依優先順序排程。其他帳號照常執行。

- [History and replay](docs/development.md#s24) use the parameters saved with the original revision.
- [Priority](docs/development.md#s26) supports **Move up**, **Move down** and **Move to top**. Moving a job preserves its retry delay.
- [Cancel all my queued jobs](docs/development.md#s27) covers all your songs. The receipt reports the total refund. Running jobs continue.
- [Retry all my failed jobs](docs/development.md#s28) retries the latest eligible failure per draft revision and reports queued, skipped and unsuccessful attempts.

If history is unavailable, **Retry history** only reloads records. Batch retry becomes available after a successful read, including an empty history. After a conflict or lost reply, review the refreshed queue before trying again.

历史不可用时，「重试读取历史」只重新读取记录。成功读取后，即使当前歌曲历史为空，也可批量重试其他歌曲的失败项。发生冲突或回执丢失时，请核对刷新后的队列再操作。

歷史無法讀取時，「重試讀取歷史」只重新讀取紀錄。成功讀取後，即使目前歌曲歷史為空，也可批次重試其他歌曲的失敗項。發生衝突或回執遺失時，請先核對重新整理後的佇列再操作。

## Upgrade and verify

Apply `0015_generation_queue.sql` → `0016_generation_queue_priority.sql` → [`0017_generation_queue_pause.sql`](server/migrations/0017_generation_queue_pause.sql) → [`0018_generation_queue_resume.sql`](server/migrations/0018_generation_queue_resume.sql). Update the API and all workers together before deploying the Web app. See [S30](docs/development.md#s30) for the authenticated API, conflict handling and PostgreSQL checks.

[Offline checks / 离线回归 / 離線回歸](docs/development.md#s26-checks) · Web

```sh
NODE_PATH="$PWD/target/s16/node_modules" node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 --test-reporter=spec web/tests/generations.test.mjs web/tests/queueDispatch.test.mjs web/tests/ui/generations.test.mjs
```

## Contributing and license

See [Contributing](CONTRIBUTING.md), the [Code of Conduct](CODE_OF_CONDUCT.md) and the [security reporting guide](SECURITY.md). Quya is distributed under the [Apache License 2.0](LICENSE).
