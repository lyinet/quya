# Quya · 曲芽音乐

English · [简体中文](README.md) · [繁體中文佇列說明](docs/development.md#s29)

Quya is an open-source music studio. Collect an idea, develop it into a song with the producer assistant, save a draft and generate a preview. Compare versions by ear, review lyric changes and select a release. [The project overview](README.md) lists the features and their development milestones.

## Start locally

Use stable Rust, Node.js 22.13 or later, GNU Make and PostgreSQL 14. Follow the [local setup guide](docs/development.md#1-本地启动) for database and service configuration. From the repository root, run `npm --prefix web ci` and `make dev`, then open [Quya](http://127.0.0.1:5173). The [simulation path](docs/development.md#s10b) supports previewing without a provider key.

## Personal generation queue

The queue and history controls default to English. You can also select Simplified or Traditional Chinese.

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

Apply `0015_generation_queue.sql` → `0016_generation_queue_priority.sql` → [`0017_generation_queue_pause.sql`](server/migrations/0017_generation_queue_pause.sql). Update the API and all workers together before deploying the Web app. See [S29](docs/development.md#s29) for the authenticated API, conflict handling and PostgreSQL checks.

[Offline checks / 离线回归 / 離線回歸](docs/development.md#s26-checks) · Web

```sh
NODE_PATH="$PWD/target/s16/node_modules" node --experimental-strip-types --test --test-isolation=none --test-concurrency=1 --test-reporter=spec web/tests/generations.test.mjs web/tests/queueDispatch.test.mjs web/tests/ui/generations.test.mjs
```

## Contributing and license

See [Contributing](CONTRIBUTING.md), the [Code of Conduct](CODE_OF_CONDUCT.md) and the [security reporting guide](SECURITY.md). Quya is distributed under the [Apache License 2.0](LICENSE).
