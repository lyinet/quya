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
