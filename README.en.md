# Quya · 曲芽音乐

English is the default UI language. [简体中文](README.md) · [繁體中文佇列說明](docs/development.md#s30)

> **Turn every idea into music.**

Quya is an open-source AI music studio for developing a song from an early idea to a reviewable release. The current repository provides a Web client, a Rust service, PostgreSQL-backed creative records, a local simulation path, and an account-scoped generation queue.

## Create with Quya

The current workflow follows the way a song develops.

### 1. Capture an idea

The **Inspiration inbox** stores text, voice, humming, photo, video, ambient, story, diary, and dream entries. You can create, edit, delete, search, and combine filters for your own entries. Local mock analysis adds a category and emotion label. Media is represented by a description, transcription, or link in this slice. See [S7 · Inspiration inbox](docs/development.md#9-s7-灵感收集箱).

### 2. Shape the idea with Banju

**Banju** is Quya’s AI music producer. Start a conversation with a story, scene, lyric line, or other idea. Banju keeps the conversation and can produce three structured directions with a title, genre, mood, instruments, vocals, and perspective. Choose a direction to open an editable lyric draft, then save it to a project and song. Conversations and saved drafts are account-scoped. The current producer uses a local mock LLM. See [S8 · Banju](docs/development.md#10-s8-半句-ai-音乐制作人).

### 3. Edit a lyric draft

Open **Melody · Piano roll**. Click an empty cell to place a note or use **Add note** to append one. Drag the center up or down for pitch and sideways for timing. Drag either edge to change the start or end. Select a note and choose **Delete note** to remove it. **Quantize to beats** rounds both edges to whole beats. The melody ±1 semitone buttons transpose the entire track. Notes can touch but cannot overlap. [S115 · Piano roll](docs/development.md#s115)

Choose **Add bar & syllable alignment**, then set **Time signature** and **Bars per line**. The default is one bar of 4/4. A line with six syllables fills four slots and spills two into a second bar. A difference of two or more syllables in either direction gets a **Check fit** flag. Select a suggestion to place the cursor or highlight a range for editing. You decide what to change. [S116 · Bar and syllable alignment](docs/development.md#s116)

Choose **Save draft** to keep the melody and alignment with your lyrics. Reopen the draft and expand the piano roll to continue. The lyric editor defaults to English and also offers Simplified and Traditional Chinese.

Under **Chord progression**, choose **Add a common chord** or enter a symbol such as `F#m7` or `Bb/D` and press Enter. Use ← and → to reorder chords and × to remove one. **Transpose all sections** moves every root and slash bass by one semitone. Choose **Save draft** to keep the changes with this revision. Reopen the draft to continue. [S110 · Chord progressions](docs/development.md#s110)

Open **Chord & melody fit** below the piano roll. Each chord takes one bar in section order, using the alignment meter or 4/4 by default. **Non-chord tone** marks a pitch outside the chord. **Rhythm · off grid** marks an attack between grid points. **Rhythm · held over change** marks a note that continues into a new chord it clashes with. Passing tones and syncopation can be intentional. [S120 · Reading the flags](docs/development.md#s120)

Choose **Replace** for one bar or **Transpose all chords** for the progression. Suggestions appear only when they shorten the total time spent on non-chord tones. Lyrics, melody and timing stay intact. Use **Undo suggestion** to step back before manually editing the affected chord list. **Save draft** keeps the changes. Switching versions or reopening clears the undo history. [S120 · Suggestions](docs/development.md#s120)

Save any edits, then open **Draft branches** below the editor. Each R number identifies a saved draft snapshot. **Fork from** creates a new branch from the chosen snapshot and makes the copy current. **Set as current** opens an existing snapshot. Your next changed save becomes its child, and all earlier snapshots remain available. Draft history starts with the last saved state when an older draft is upgraded. [S121 · Branches](docs/development.md#s121)

With at least two snapshots, choose **First version** and **Second version**, then **Compare drafts**. The **Lyrics**, **Chords**, **Melody** and **Alignment** tables show changes from A to B. A dash means an item is absent on that side. Neither version needs to be current. Use **Draft history language** to change the language independently of the lyric editor. [S121 · Comparison](docs/development.md#s121)

**Merge two branches.** Save pending edits. In **Draft branches**, select two different snapshots and choose **Merge sections**. Sections line up by position. For each **Conflict**, choose **Left** or **Right** to take the section type, lyrics and chords together. Choosing an empty side skips that section. Under **Melody and alignment**, choose one source for the entire track and meter. [S125 · Resolve differences](docs/development.md#s125)

Choose **Review merge** to check the new order and any omissions. **Edit choices** takes you back. **Cancel merge** exits without saving. **Confirm merge** creates a new current snapshot, recalculates alignment when enabled and keeps both source snapshots available. [S125 · Confirm the merge](docs/development.md#s125)

**Try a melody variation.** Add notes in the piano roll, then open **Melody variations**. Under **Variation type**, choose **Rhythm shift**, **Pitch inversion**, **Add grace notes** or **Remove grace notes**. Enter a **Seed** from 0 to 4294967295 and choose **Generate variation**. The same notes, meter, type and seed reproduce the result. Changing the meter stops a rhythm preview. **Next seed** tries another seed. [S126 · Generate a variation](docs/development.md#s126)

Compare **Play current melody** and **Play variation** locally at 120 BPM. **Stop preview** ends playback. **Apply variation** changes only the melody. **Undo variation** steps back one application at a time, keeping later lyric and chord edits. Save the draft to keep the notes. Manual piano roll edits, switching snapshots and reopening clear the variation undo history. [S126 · Listen and undo](docs/development.md#s126)

**Plan the arrangement.** In **Lyrics → Section energy**, set **Energy level** (1–5) and **Instrument density** (Sparse, Medium or Dense) for each section. The **Energy curve** shows energy as a line and density as bars. Review the suggestions, then choose **Apply arrangement** to update generation settings. **Undo arrangement** restores those settings while keeping later edits. **Save draft** keeps both the curve and the last applied settings when you reopen. [S130 · Section energy](docs/development.md#s130)

**Try a different progression.** Add chords, open **Chord variations** and choose **Common-tone substitution** or **Borrow from parallel minor**. For borrowing, select the **Major key**. Enter a **Chord seed** such as 42 and choose **Generate chord variation**. Compare **Melody fit**, then use **Play original progression** and **Play chord variation** to listen locally. **Apply chord variation** changes only chords. **Undo chord variation** steps back without losing later lyrics or melody edits. Save the draft to keep the chords. [S131 · Chord variations](docs/development.md#s131)

**Generate a preview.** In a saved draft, open **Generation task center** and choose **Generate preview**. With unsaved edits, use **Save and generate**. The local simulation needs no provider key and reserves 5 credits for a one-second test tone. Follow progress, use **Cancel queued job** or **Cancel this preview**, or choose **Retry generation** after a failure. **Attach result** links the output to its source snapshot. **Undo attachment** keeps the audio and generated version. The task list survives reopening. [Queue and attachments](docs/development.md#s135)

**Compare two providers.** In a saved lyric draft, choose **Blind provider comparison → Open comparison → Generate pair**. Play **Option 1** and **Option 2** side by side. Both are local test tones generated from the same saved revision at no credit cost. Vote for either option or choose **Tie** to reveal the providers and account totals. **Undo vote** removes the sample and keeps both recordings in place. Use it before **Next round** or saving a new revision. [S145 · Voting and win rates](docs/development.md#s145)

**Check the vocal line.** Open **Lyric–melody alignment clinic** in **Lyrics**. Select a section to compare **Syllables**, **Note onsets** and **Sounding time**. Stress and syllables are estimates. Choose **Split note**, **Merge notes**, **Move stress** or **Shorten hold** to open **Fix preview**. Review the timing, then choose **Apply fix**. **Undo fix** steps back without losing later lyric or chord edits. Save to keep the melody. [Timing and repairs](docs/development.md#s136)

Use **Add section**, **Duplicate** and ↑/↓ to arrange verses, choruses and bridges. Under **Structure template**, preview **Verse & chorus**, **Pop with bridge** or **AABA**, then choose **Apply template**. Extra sections stay at the end. Select a starred section to fix it. After analysis, select a line number to edit the original line. **Save draft** records the revision. [S100 · Lyric structure](docs/development.md#s100)

Select a word anywhere in a lyric section, or place the cursor on a line to use its ending. Choose **Find rhymes** below the text. The local dictionary groups **Same rhyme** and **Near rhyme** suggestions and labels each word’s part of speech. Choosing a word in a complete, saved draft **saves all pending changes** in the new revision, including melody and alignment edits. For a new or incomplete draft, finish the sections and choose **Save draft**. [S106 · Rhyme suggestions](docs/development.md#s106)

Open a new or saved draft. Below **Add section**, choose **Rhyme & rhythm → Analyze lyrics** to check the current text, including unsaved edits. Each row shows its section and line, character count and estimated syllables. Matching endings share a color and group number. Suggestions point to repeated or similar lines, unusually long or short lines and unmatched endings. Editing or reordering sections clears the report. Analysis does not save a version or spend credits. [S95 · Lyric analysis](docs/development.md#s95)

The lyric editor saves structured sections and keeps the selected direction with the draft. A saved draft can be reopened, revised, and linked to a new or existing project and song. The version reuse tools can inherit the five musical fields from an earlier version, copy an exact chorus, or fuse fields from two versions. The original draft remains unchanged and the saved source references can be reopened later. See [S12 · Reuse](docs/development.md#s12) and [S13 · Fusion](docs/development.md#s13).

The **Projects** panel in the draft library lists the account’s projects and project templates. You can save an existing project as a template, clone a project directly, or create a new project from a template. Both copy paths retain songs, lyrics, version numbers, and parent-child version links while assigning new project, song, and version IDs. They exclude generation jobs, job events, frozen credits, and credit ledger entries. Empty project and template lists have separate messages. If a template name is taken, choose another name in the same form. The panel defaults to English and can switch to Simplified Chinese or Traditional Chinese. See [S68 · Project templates and cloning](docs/development.md#s68).

Choose **Preview template** under **Project templates** to see song and version counts and the ordered lyric sections of each version. Choose **Rename template** and **Save name** to change a name. Saving and renaming check for duplicates within your account after trimming and ignoring case. Choose **Delete template**, review the name, then choose **Confirm deletion**. The source project and existing copies stay intact. See [S70 · Template management](docs/development.md#s70).

Choose **Project statistics** on a row in **Projects**, or open **Project details** and choose **View statistics**. The panel shows song and version counts, generation jobs by status, credits spent and returned, and the time of the last activity. Pending holds are excluded. Cancelled jobs add only to returned credits. Empty projects show zero counts and a prompt to save a draft. See [S72 · Project statistics](docs/development.md#s72).

In **Projects**, choose **Budget & usage** to open **Project credit budget**. Enter a non-negative whole number in **Budget credits** and choose **Save budget**. The default is 100 credits. The **Budget ledger** shows the latest 100 entries. You can set the cap as low as **Used** plus **Reserved**. A new preview needs 5 credits of headroom. Exactly 5 is enough for the budget check. If the cap is too low, the request stops before a reservation or job is created. [S90 · Project credit budget](docs/development.md#s90)

In the draft library, choose **Projects → Export project**. Check the counts and open **View manifest** for file sizes and SHA-256 hashes. Choose **Download verified archive** to save the TAR snapshot, or **Prepare a new archive** after editing. It includes project details, songs, versions, lyrics and generation records, including empty lists. Audio and credit ledger entries are excluded. Exporting costs no credits. See [S82 · Project export](docs/development.md#s82).

**Rehearse a restore.** Choose **Projects → Backup & restore drill → Create snapshot**. After **Integrity verified**, choose **Download snapshot**. To test the saved TAR, use **Open a saved snapshot** in the same project. Choose **Verify integrity** to repeat the SHA-256 and reference checks, then **Run restore drill**. **Restore drill passed** shows the count and **Isolated namespace**. Use **Inspect restored version** to check a draft or generated result. **Undo restore** or closing the panel clears the temporary browser copy. The live project stays unchanged. Backups include draft history and generation references, excluding audio and credit transactions. [S141 · Backup & restore drill](docs/development.md#s141)

For a release, open **Projects → Release package**. Check one version per song. The editor prefers the marked release, then the latest successful preview. Choose a successful preview with saved lyrics and complete generation details, including for mock projects. Enter each **Cover prompt** or choose **Fill blank prompts**. When all songs are ready, choose **Prepare release package → Download release package**. The TAR includes versions, lyrics, generation metadata, prompts, a manifest and SHA-256 checksums. Closing or refreshing the panel clears your edits. [S101 · Release package](docs/development.md#s101)

In the draft library, choose **Projects → Move to trash → Confirm move to trash**. Wait for running jobs to finish or cancel them first. Trashed projects disappear from the draft list, queue and statistics. Their queued jobs keep their credit reservations. Use **Project language** to switch languages. Open **Project trash** to check the deletion time and choose **Restore project** to bring everything back. **Delete permanently → Confirm permanent deletion** removes the project and its contents irreversibly and refunds pending reservations. See [S77 · Project trash](docs/development.md#s77).

### 4. Generate a local preview

To try recovery, save a revision that has no job yet. In **Music preview**, expand **Test automatic recovery** and choose **Simulate a retry**, **Simulate failover** or **Simulate repeated outages**. The worker makes up to three attempts with 1 s and 2 s backoffs. Failover goes from Mock A to Mock B to Mock C. All attempts share one 5-credit hold. **Simulate one failure** stops immediately for a manual retry. In **Generation history**, choose **Show progress events** on a finished job to check the provider, delay and outcome. [S96 · Automatic retries and failover](docs/development.md#s96)

Save a draft and choose **Generate preview**. The current end-to-end path uses the built-in **Simulated provider** and creates a one-second test tone. A job reserves 5 credits, enters the PostgreSQL queue, reports queued and generating progress, then settles the charge on success. A final failure or cancellation refunds the reservation. A successful job creates a child version with the submitted lyrics, musical direction, provider profile, and simulation marker. Audio can be reloaded without another charge.

The generation history keeps status, timestamps, simulation state, and captured parameters. Completed jobs can replay those parameters. A first submission can exercise the simulated failure path, then retry individually or in a batch. See [S10a · Preview loop](docs/development.md#s10a), [S10b · Provider adapter](docs/development.md#s10b), [S24 · History and replay](docs/development.md#s24), and [S32 · Simulated provider](docs/development.md#s32).

**Generation history** opens with **All** selected. Choose **Queued**, **Generating**, **Completed**, **Failed**, or **Cancelled** to filter the list. Counts update as jobs progress and stay visible at zero. Filtering leaves jobs and the scope of bulk actions unchanged. See [S41 · Generation history filters](docs/development.md#s41).

In a saved draft’s **Generation history**, use **Select job** on up to 50 jobs for this song. Choose **Preview selected retries → Confirm selected retries** for failed jobs or **Preview selected cancellations → Confirm selected cancellations** for queued and running jobs. Review all selected IDs, including hidden rows. Each eligible retry reserves 5 credits in selection order. Cancellation returns the actual hold. Read the per-job results and use **Clear job selection** to start over. A queue conflict requires a fresh preview. If any job has insufficient credits, top up and choose **Preview selected retries** again. Your selection stays in order. Review the new amounts before confirming. See [S81 · Selected jobs](docs/development.md#s81).

Type part of a title or music prompt to search your history for this song. Search ignores case. **Matching jobs** shows how many jobs meet all conditions and the total for this song. Separate messages distinguish an empty history from no matches. **Clear history search** keeps the other filters. See [S45 · Search generation history](docs/development.md#s45).

Use **Provider** and **Model** to narrow this song’s history. Simulations without a key appear under `mock`. Each status, date range, provider and model shows how many jobs you would see with the other filters and search still applied. **Clear history filters** resets the search and all four filters while keeping the sort order. Switching accounts resets the filters, search and sort order. See [S48 · Provider and model filters](docs/development.md#s48).

Under **Creation date (local time)**, choose **All dates** (default), **Today**, **Last 7 days**, **Last 30 days** or **Older**. Both recent ranges include today. **Older** covers jobs created before the last 30 calendar days. If nothing matches, choose **All dates** to remove just the date filter. JSON, both Markdown formats, TSV and CSV copy only the visible jobs, and every download uses that same set. See [S51 · Filter generation history by creation date](docs/development.md#s51).

Under **Sort history**, choose **Newest first** (default), **Oldest first**, or **Title A–Z**. Sorting changes only the order of visible jobs. Counts and queue positions stay the same. Clearing the search keeps your sort choice. Switching accounts restores **Newest first**. See [S46 · Sort generation history](docs/development.md#s46).

Select **Copy JSON** beside **Matching jobs** to copy the visible jobs in their current order. The JSON array includes each job’s title, status, original creation time, and provider and model when available. The search, status, date, provider and model filters all apply. If the history is empty or nothing matches, a message appears and the clipboard stays unchanged. See [S47 · Copy visible generation history as JSON](docs/development.md#s47).

Select **Download JSON** to save the same filtered jobs in display order as `quya-generation-history.json`. The UTF-8 file matches **Copy JSON** byte for byte. The clipboard stays unchanged. **JSON download started** shows the number of jobs in the array. Empty history and filters with no matches show different messages and skip the download. See [S57 · Download visible generation history as JSON](docs/development.md#s57).

For a single-line input, select **Copy compact JSON**. It copies the visible jobs in display order using the same array and fields as **Download JSON**. It removes formatting whitespace and preserves spaces inside strings. **Compact JSON copied** shows the job count. An empty history and filters with no matches show different messages and leave the clipboard unchanged. See [S63 · Copy visible generation history as compact JSON](docs/development.md#s63).

Select **Download compact JSON** to save the visible jobs in display order as `quya-generation-history-compact.json`. For the same view, its UTF-8 bytes exactly match **Copy compact JSON**. The file is a compact JSON array with no BOM or trailing newline. **Compact JSON download started** shows the job count. Empty history and filters with no matches show different messages and skip the download. See [S64 · Download visible generation history as compact JSON](docs/development.md#s64).

Select **Copy plain text** to copy one job per line in display order. Search, status, provider, model and creation date filters all apply. Each line shows the title, live status, provider, model and original creation time. Missing values appear as `—`. **Plain text copied** shows the job count. Empty history and filters with no matches show different messages and leave the clipboard unchanged. See [S59 · Copy visible generation history as a plain text list](docs/development.md#s59).

Select **Download plain text** to save the visible jobs in display order as `quya-generation-history.txt`. For the same view, the UTF-8 file matches **Copy plain text** byte for byte, with no BOM. Downloading leaves the clipboard unchanged. **Plain text download started** shows the job count. An empty history and filters with no matches show different messages and skip the download. See [S60 · Download visible generation history as a plain text list file](docs/development.md#s60).

Select **Copy Markdown** to copy the same visible jobs as a Markdown list. It uses the same fields as JSON and takes the live status at the moment you click. Markdown punctuation in titles, providers, and models is escaped, and line breaks are written as the literal `\\n` so values cannot change the list structure. An empty history or no matches leaves the clipboard unchanged. See [S49 · Copy visible generation history as Markdown](docs/development.md#s49).

Select **Download Markdown** to save the same visible jobs as `quya-generation-history-list.md`. Its UTF-8 bytes match **Copy Markdown** exactly, including the current filters, display order, live status, timestamp precision, field omission and escaping. The download never writes to the clipboard. **Markdown download started** shows the job count. Empty history and no matches show separate messages and skip the download. See [S58 · Download visible generation history as a Markdown list file](docs/development.md#s58).

Select **Copy Markdown table** to copy the jobs matching the current search, status, provider, model and creation date in display order. The columns match CSV and TSV (`title`, `status`, `provider`, `model`, `created_at`). Each job takes one row, with its live status and original timestamp. Missing values stay blank. The copy escapes pipes, backslashes, HTML tags and inline Markdown so they appear as text within a cell. Tabs and line breaks become spaces. Values starting with `=`, `+`, `-` or `@` get a leading apostrophe. The copied count excludes the header and separator. An empty history and no matches have distinct messages. Both leave the clipboard unchanged. See [S54 · Copy visible generation history as a Markdown table](docs/development.md#s54).

Select **Download Markdown table** to save the same filtered jobs in display order as `quya-generation-history.md`. Its text is byte-for-byte the **Copy Markdown table** text, including the five columns, live status, original timestamp, blank cells, escaping and formula protection. **Markdown table download started** shows the job count, excluding the header and separator. An empty history and no matches have distinct messages, and neither starts a download. Downloading leaves the clipboard unchanged. See [S55 · Download visible generation history as a Markdown table file](docs/development.md#s55).

Select **Copy HTML table** to copy the HTML source for the visible jobs in display order. The five columns match the Markdown table. Missing values leave blank cells. The copy escapes `&`, `<`, `>`, double quotes and apostrophes in cells. **HTML table copied** counts only job rows, excluding the header. An empty history and filters with no matches show different messages and leave the clipboard unchanged. See [S61 · Copy visible generation history as an HTML table](docs/development.md#s61).

Select **Download HTML table** to save the visible jobs in display order as `quya-generation-history.html`. The UTF-8 file matches **Copy HTML table** byte for byte for the same view. Downloading leaves the clipboard unchanged. **HTML table download started** counts only job rows, excluding the header. An empty history and filters with no matches show different messages and create no file. See [S62 · Download visible generation history as an HTML table file](docs/development.md#s62).

To paste generation history into a spreadsheet, select **Copy TSV**. A header row precedes the visible jobs in the current filter and sort order. Each row contains the title, live status, provider, model and original creation time. Missing values leave cells blank. Tabs and line breaks inside cells become spaces. An empty history or no matches leaves the clipboard unchanged. See [S50 · Copy visible generation history as TSV](docs/development.md#s50).

Select **Download TSV** to save the jobs matching the current search, status, provider, model and creation date in display order as `quya-generation-history.tsv`. The UTF-8 file matches **Copy TSV** byte for byte, including all five columns and the handling of tabs and line breaks. Both preserve leading `=`, `+`, `-` and `@` characters without adding an apostrophe. **TSV download started** counts jobs only. An empty history and a search or filter with no matches show different messages and skip the download. The clipboard stays unchanged. See [S56 · Download visible generation history as TSV](docs/development.md#s56).

Select **Copy CSV** to copy the jobs that match the current search, status, provider, model and creation date, in the order shown. The header is `title,status,provider,model,created_at`. Missing values leave cells blank. The copied count excludes the header. CSV quoting preserves commas, double quotes and line breaks within cells. Values starting with `=`, `+`, `-` or `@` get a leading apostrophe (`'`) to guard against spreadsheet formulas. An empty history and a search or filter with no matches show different messages. Neither writes to the clipboard. See [S52 · Copy visible generation history as CSV](docs/development.md#s52).

Select **Copy CSV rows without header** to copy the data rows for the same visible jobs in display order, without `title,status,provider,model,created_at`. It uses the same CSV quoting and formula protection as **Copy CSV**. **CSV rows copied** shows the job count. Empty history and filters with no matches show different messages and leave the clipboard unchanged. See [S65 · Copy visible generation history as CSV rows without a header](docs/development.md#s65).

Select **Download CSV** to save the filtered jobs in display order as `quya-generation-history.csv`. The file uses the **Copy CSV** header, escaping and formula protection, with a UTF-8 byte order mark (BOM) so Excel recognizes the encoding. **CSV download started** shows the job count, excluding the header. A job with line breaks still counts once. If the download fails to start, check browser permissions and try again. An empty history and no matches have separate messages. Neither starts a download. Downloading leaves the clipboard unchanged. See [S53 · Download visible generation history as CSV](docs/development.md#s53).

### 5. Compare, refine, and choose a release

Choose **Share project** in Projects for all saved versions, including future additions, or **Share version** in the version tree for one version. Both links reflect later saves. Pick a lifetime, choose **Create read-only link**, then **Copy link** before closing the panel. Anyone with the link can read the saved lyrics, chords and version information without signing in. To stop access, reopen the same panel and choose **Revoke**. [S111 · Read-only sharing](docs/development.md#s111)

**Review a section.** In a saved draft, open **Section comments** beside a verse or chorus. Choose **Add comment**, then **Reply → Post reply**. Use **Resolve** or **Reopen** to change the thread status. Filter by **Unresolved** or **Resolved**. Badges count threads once, regardless of replies. **Removed sections** keeps the original quote and replies when a section is deleted and saved. [S146 · Section review](docs/development.md#s146)

In a saved draft, open **Version tree → Discussion** on a draft or generated version. Under **Comment on**, choose **Whole version** or a saved lyric line. Add a comment, reply, edit or delete a message. Deleting a thread removes its replies. **Resolve** and **Reopen** update the open thread count shown on versions and in **Projects**. A line comment keeps its original text and lyric revision even after a rewrite. [S105 · Version discussion](docs/development.md#s105)

In a saved draft, open **Version tree**. Use **Add tag** on a version and select tags under **Match all selected tags**. Choose **Mark milestone** on any number of versions. **Pinned milestones** links to matching versions in the tree. Use **Milestones** to show only those versions or **Remove milestone** to unpin one. This leaves tags, favorites, releases and credits unchanged. See [S80 · Version milestones](docs/development.md#s80).

Open a saved draft and choose **Version tree → Compare versions**. Use **Choose version A** and **Choose version B** to pick distinct versions of the same song, or keep your existing A/B pair. Use **Version tree language** to switch languages. Review line additions and removals, changed generation parameters, credits spent and creation times side by side. See [S76 · Compare versions](docs/development.md#s76).

In **Projects**, choose **Take A/B** to open **Project Take A/B**. Select two different saved takes with audio from the same project, even across songs, then choose **Start blind comparison**. Switch between Take A and Take B in the shared player. Once both have started playing, click **Choose this winner** on the preferred take. **Take comparison history** shows the latest 20 completed rounds. If the start response is incomplete, your selections stay in place so you can start again. [S91 · Project Take A/B](docs/development.md#s91)

You can change A or B while a batch deletion is pending. When the result arrives, the comparison clears only if a currently selected version was deleted.

The **Version tree** keeps parent and child versions for a song. It supports the following review workflow.

- Set two versions as A and B and compare their musical fields and saved previews.
- Rate versions from one to five stars, favorite them independently, filter, and sort.
- Compare saved lyric lines with added, removed, changed, and unchanged rows.
- Search version names, version numbers, lyrics, and tags. Multiple tags can be required together.
- Enter blind listening, reveal a preferred version, and save the round to the account history.
- View blind wins, rounds, win-rate sorting, recent results, and a recommended winner after enough rounds.
- Mark one version as the song’s private release and export its lyrics and available metadata as Markdown.

The version tree defaults to English and can switch its core labels and version metadata to Simplified Chinese or Traditional Chinese from the tree toolbar. Switching language updates the interface and local time format without rereading the version tree or clearing its current filter. See [S66 · Traditional Chinese version tree interface](docs/development.md#s66).

Open a saved draft and use **Select** on up to 100 version tree nodes. Choose **Favorite selected** or **Unfavorite selected**. Selections persist across filters. Choose **Preview deletion** to check version numbers and current draft and release markers. **Delete listed leaves** removes only confirmed versions that are still leaves, along with their lyrics and associated blind results. Parents and drafts referenced by generation history are kept. Each selection gets its own result. See [S71 · Batch version actions](docs/development.md#s71).

Preview playback, comparison, ratings, favorites, blind results, tags, and release selection stay within the account and song ownership rules. See [S11a · Version tree](docs/development.md#s11a), [S15 · A/B comparison](docs/development.md#s15), [S16 · Ratings](docs/development.md#s16), [S17–S19 · Blind listening](docs/development.md#s17), [S20–S21 · Release](docs/development.md#s20), [S22 · Lyric diff](docs/development.md#s22), and [S23 · Search and tags](docs/development.md#s23).

### 6. Manage the personal generation queue

Open a saved draft and find **Queue priority** above the generation history. Switch languages with **Queue and history language**. It lists your queued previews across songs in shared queue order. **Raise priority** and **Lower priority** swap places with your previous or next preview. Each row shows its position and an estimated wait based on recent successful previews. Pausing hides the wait and keeps the order editable. See [S75 · Queue priority](docs/development.md#s75).

The queue is shared by the service and scoped by account controls. From a saved draft, you can see queue position, estimated wait, and job history. The current queue supports the following actions.

- Move your queued job up, down, or to the top while preserving retry delay.
- Cancel one queued or running job and refund its reservation.
- Cancel all your queued jobs across songs with one receipt.
- Retry one failed job or retry the latest eligible failures across your songs in a batch.
- Pause or resume dispatch for your account. Running jobs continue, while queued jobs retain their confirmed position and hide wait estimates during a pause.
- A submission during a pause still reserves the preview credits and enters `queued`, but the worker does not execute it until the queue resumes. The current order is then honored.
- Schedule a manual, one-hour, or device-local date and time resume. A countdown and last confirmed state remain visible while the browser waits for the server to confirm the change.

Queue requests use server versions and receipts to handle stale tabs and lost responses. The page does not resend an uncertain reorder or deletion automatically. An expired version clearly reports that the queue changed and asks for a refresh. See [S25–S28 · Queue controls](docs/development.md#s25), [S29 · Pause and resume](docs/development.md#s29), [S30 · Scheduled resume](docs/development.md#s30), [S31 · Queue overview](docs/development.md#s31), and [S69 · Queue pause and reorder regression](docs/development.md#s69).

## Provider status and simulation profiles

After signing in, choose **Settings** to open **Provider settings** at `/settings/providers`. The page checks the **Simulated provider** locally without a key or credit charge. Review **Connection**, **Latency**, **Last checked**, and the **Model catalog** for music, text and image generation. Choose **Check again** for a fresh result or **Retry check** after a transient failure or timeout. A successful check can return an empty catalog. [S92 · Provider health and model catalog](docs/development.md#s92)

**Provider failover drill.** In **Settings → Provider failover drill**, choose **Run health checks**. Check **Latency** and **Last checked** for Mock A and Mock B. Choose **Simulate timeout** or **Simulate HTTP 503**. **Failure reason** explains why **Active provider** changes to Mock B. Choose **Refresh drill** to follow the same task in **Recent preview tasks** and review **Drill history**. **Undo switch** restores Mock A. Ordinary previews keep their task IDs and reserved credits. A preview already dispatched finishes on its original provider. These local checks need no provider key and cost no credits. [S140 · Provider failover drill](docs/development.md#s140)

On a saved revision with no prior job, choose **Generate preview** or **Simulate one failure**. The local provider needs no key. Follow preparation, tone generation and WAV storage, or choose **Cancel this preview** while it runs. Final failure or cancellation returns the 5 reserved credits. **Retry generation** starts a new job with a fresh hold and clears the simulated fault. In **Generation history**, choose **Show progress events** on a finished job to review each attempt without spending credits. [Preview stages](docs/development.md#s86)

The **Providers** panel in Music preview shows the registered simulation and live-provider states. It can be refreshed manually and keeps the last successful check time. The public status endpoint returns a static capability registry. It does not read credentials, inspect the database, or probe an external service.

The simulation picker offers **Fast**, **Balanced**, and **High quality**. They change the simulated processing delay to 0.5, 1, and 2 seconds. A successful preview produces a one-second test tone and costs 5 credits in total. Each account can duplicate a profile, rename its own copy with a unique one-line name of 1–40 Unicode code points, and delete a copy after confirmation. Built-in profiles cannot be deleted. Submitted jobs, history, retries, and replays retain the profile snapshot and name from submission. See [S33–S34 · Provider status](docs/development.md#s33), [S35 · Profiles](docs/development.md#s35), [S36 · Duplicate](docs/development.md#s36), [S37 · Rename](docs/development.md#s37), and [S38 · Delete](docs/development.md#s38).

In **Music preview**, select a built-in profile or one of your copies and choose **Set as default**. A **Default** badge marks the only default for your account. Setting another profile as default moves the badge. New previews start with your default selected. You can still choose a different profile for the current preview. Deleting the default copy clears the default and selects its built-in tier. Without a default, the browser restores your previous choice or starts with **Balanced**. See [S40 · Default profile](docs/development.md#s40).

In **Search copies by name**, type part of a displayed name. Search ignores case and surrounding whitespace. Under **Filter copies by status**, choose **All** (the default), **Default only**, or **Selected only**. Each count includes only copies matching the name search, even when the count is zero. **Matching copies** shows how many copies meet both conditions out of all copies in your account.

Built-in profiles stay available and never count as copies. A default or selected copy outside the results appears separately and keeps its badge or selection. Filtering leaves the profile submitted for your next preview unchanged. If a reload fails, results and counts use the last confirmed list.

The picker distinguishes an empty account from a filter with no matches. Choose **All** to keep the search text and remove the status restriction. **Clear filters** resets both conditions. With **All** selected, the button reads **Clear search**. Both keep your chosen sort order. See [S42 · Search profile copies](docs/development.md#s42) and [S43 · Filter profile copies by status](docs/development.md#s43).

**Sort copies** starts in **Original order**. **Name A–Z** uses the displayed names in the current language, ignores case, and puts “Take 2” before “Take 10”. **Default and selected first** puts the default copy first, then the selected copy if different. Other copies keep their original order.

Sorting applies separately to matches and copies outside the results. It leaves counts, built-in profiles, the default badge, your selection, and the profile sent for the next preview unchanged. Switching accounts restores **Original order**. See [S44 · Sort profile copies](docs/development.md#s44).

## Credits, channels, and models

After signing in, choose **Credits** to open **Credit ledger** (`/credits`). Select a **Project** or enter a **Job ID**, then choose **Apply filters**. Use **Filter by this job** on a linked entry to follow a freeze through a charge or refund. **Refresh ledger**, **Try again**, and page changes keep your edits and use the last applied filters until you choose **Apply filters**. **Clear filters** restores the full ledger. **Account reconciliation** compares available and frozen credits across the whole account. [Ledger guide](docs/development.md#s87)

Each account exposes a credit balance and ledger. Preview generation uses a five-credit reservation with settlement or refund, and the queue keeps those accounting outcomes with the job history. The service also contains administrator-only channel and model management APIs. An administrator can create, update, enable, disable, and delete channels, store channel credentials encrypted with `QUYA_CHANNEL_ENCRYPTION_KEY`, manage model names, capabilities, priority, and weight, check an upstream model-list health endpoint, and preview route selection. See [S4 · Credits](docs/development.md#6-s4-积分系统) and [S5 · Channels and model capabilities](docs/development.md#7-s5-渠道与模型能力管理).

These channel records describe the routing foundation. Current music preview jobs still execute through the local `MockProvider`, even when a channel has been configured. The live provider is shown as unconfigured and disabled in the status panel, so this repository does not claim live music generation, hosted inference, or a download service.

## Run from source

The local development path requires the following tools.

- Rust stable with Edition 2024 support
- Node.js 22.13 or later and npm
- GNU Make
- PostgreSQL 14 with a database and role that can run migrations

From the repository root, configure a local PostgreSQL connection and a development `QUYA_JWT_SECRET`, then run:

```bash
npm --prefix web ci
make dev
```

Open <http://127.0.0.1:5173>. `make dev` builds the Rust service, starts the API and Vite, and the service applies pending SQLx migrations from `server/migrations/` before listening. The API listens on `127.0.0.1:3000` by default. `QUYA_DATABASE_URL` and `QUYA_BIND_ADDR` can override the local defaults. The detailed [local setup guide](docs/development.md#1-本地启动) covers configuration, Docker Compose, database checks, and separate API/Web startup.

Useful source checks are `make lint` and `QUYA_RUN_DB_TESTS=1 make test`. The database checks require a disposable local PostgreSQL database. The repository does not publish a hosted instance or prebuilt download in this README.

## Repository map

- `server/` contains the Rust, Axum, SQLx, authentication, migrations, worker, credit, provider, and administrator API code.
- `web/` contains the React, TypeScript, and Vite client.
- `docs/development.md` contains the API contracts, migration notes, setup details, and serial verification commands.
- `docs/product-vision.md` contains product direction. Planned ideas in that document are separate from the implemented workflow described here.

## Status and scope

The working tree includes **S64 · Download visible generation history as compact JSON**, **S65 · Copy visible generation history as CSV rows without a header**, **S66 · Traditional Chinese version tree interface**, **S67 · Cancel running generation jobs**, **S68 · Project templates and cloning**, **S69 · Queue pause and reorder regression**, **S70 · Template management**, **S71 · Batch version actions**, **S72 · Project statistics**, **S75 · Queue priority**, **S76 · Compare versions**, **S77 · Project trash**, **S80 · Version milestones**, **S81 · Selected jobs**, **S82 · Project export**, **S90 · Project credit budget**, **S91 · Project Take A/B**, **S92 · Provider health and model catalog**, **S95 · Lyric analysis**, and **S96 · Automatic retries and failover**. Features cover account setup, core catalog data, credits, channel and model administration, mock generation, inspiration capture, Banju, lyric drafts, project templates, version review, generation history, queue controls, provider status, and simulation profile management.

This is a source repository for a personal open-source project. There is no claim here that the planned multi-device studio, external provider generation, production audio pipeline, hosted storage, or other product-vision items are available in the current slice.

## Contributing and license

See [CONTRIBUTING.md](CONTRIBUTING.md), the [Code of Conduct](CODE_OF_CONDUCT.md), and [SECURITY.md](SECURITY.md). Quya is distributed under the [Apache License 2.0](LICENSE).
