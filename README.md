# 每日英文單字本

部署主機：[開啟單字本](http://127.0.0.1:8081/daily-vocab/) · [直接閱讀](http://127.0.0.1:8081/daily-vocab/#reading) · [搜尋單字](http://127.0.0.1:8081/daily-vocab/#words)

手機、平板請先連上 Tailscale，再用私人 HTTPS 網址。`127.0.0.1` 只指向目前裝置。

每天由排程加入 5 個以新聞為情境的進階單字，並以間隔重複安排複習。

![今日學習首頁，使用示範教材與模擬進度](docs/preview.webp)

上圖使用示範教材與模擬進度。另可預覽[夜間首頁](docs/night.webp)與[閱讀查字](docs/reading.webp)。

- 網頁：靜態頁面（`index.html` 與 `js/` 中的 ES modules，不需要 build），可安裝成 PWA，離線時也能複習，評分在連線後同步
- 資料：Supabase 架構（PostgreSQL＋Auth＋PostgREST）。單字教材所有人共用，評分紀錄與複習進度每人獨立，由 Row Level Security 隔離；複習排程以 FSRS-6 在資料庫內計算
- 帳號採邀請制，頁面中的 Supabase publishable key 是設計上可公開的金鑰
- 需求：[`docs/requirements.md`](docs/requirements.md)；架構：[`docs/architecture.md`](docs/architecture.md)
- 另有獨立的「AI 研究摘要」頁面（[`research.html`](research.html)、[`research-history.html`](research-history.html)），只開放給授權帳號閱讀，見下方說明

## 部署

| 部署 | 狀態 | 內容 |
| --- | --- | --- |
| 本機（Mac） | **目前正式使用**，2026-12-19 起 | Docker Compose 執行 Caddy、GoTrue、PostgREST、PostgreSQL 17，網站只綁 `127.0.0.1:8081`；手機與平板經 Tailscale 私人 HTTPS 連線。排程由 Hermes webmaster 執行 |
| GitHub Pages | **已停用**（2026-12-21 確認） | `test.yml` 只跑測試；不發布網站。停用 Pages 不會刪除舊 Supabase 資料庫 |

- 兩套資料庫是各自獨立的副本，不會同步。不要兩邊同時寫入；排程只能連本機。
- 排程的版本化指示與手動部署：[`automation/README.md`](automation/README.md)。
- 本機網站的建置、加密備份與換機重建，兩站共用 Fit Log repo 的 [`automation/recovery/`](https://github.com/jeff082chen/fit-log/tree/main/automation/recovery)：`rebuild.sh` 產生本機版網站（改寫 `js/config.js` 的連線位址），`restore-db.sh` 還原資料庫，說明在 [README](https://github.com/jeff082chen/fit-log/blob/main/automation/recovery/README.md)。
- Docker Compose、Caddy 設定、`.env`、LaunchAgent 等私人設定**不在 repo 裡**，只存在 Mac 的私有目錄與每日加密備份中；只有 GitHub 無法重建本機部署。

## 學習與同步

| 頁面 | 操作 |
| --- | --- |
| 今日 | 先複習到期字，或切換專注模式。翻面後，評分鍵會顯示預估間隔。看過例句提示後最高評為「模糊」。 |
| 今日新字 | 點字開啟字卡，用箭頭或左右滑動換卡。「調整」可查看減量原因、跳過或多學。預設當日教材 5 字、自訂最多 2 字、另補舊教材最多 1 字，各自計算。只列今天實際開始學且未封存的字。複習量超過門檻的日子是「複習日」：排程不產生新字，短文改用掌握度較低的舊字；做完複習也不會補回新字。 |
| 每日閱讀 | 可回顧最近 30 期、切換標記與純文字、朗讀、調整字級或展開中譯。平板與桌面可在側欄查字，窄螢幕會從下方顯示釋義。 |
| 句意練習 | 每個標記字一題。點字後，題目像查字一樣從側欄或手機底部出現：讀原句，從三個中文說法中選出它在句中的意思。選項順序每次隨機，作答後顯示解說與字卡連結。練習不計分，切換教材或重整後重置。 |
| 單字庫 | 「全部」包含待學字，可用常見詞形搜尋，例如用 misgivings 找到 misgiving。可隱藏釋義，點一列揭曉。先搜尋、篩選及排序，再每 50 筆顯示一頁。「加生字」可從各主頁開啟。 |
| 設定 | 調整學習量與保留率、檢視校準、匯出資料。外觀可選晨曦、月夜或跟隨系統。 |

鍵盤可用 `F` 進出專注模式、`Space` 翻面、`H` 看提示、`S` 朗讀、`1` 到 `3` 評分、`Z` 復原。`/` 直接搜尋，`←` 與 `→` 切換詳解字卡，`Esc` 關閉彈窗或離開專注模式。

當天教材尚未發布時，網站會先排自訂字與補學字。教材發布後重新連線載入，即可補齊當日教材。複習量超過門檻時，先暫停兩類額外名額，同時依負荷減少當日教材，達門檻兩倍時全部暫停。手動「多學」可額外增加名額。設定中的教材上限設為 0 會關閉所有自動新字。

短文保留所有句意題。「標記」和「句意」模式會在尚未排入個人學習的字旁顯示「待學」。點字可看釋義，句意題也能在作答前開啟待學字卡。查看字卡不會改變學習進度。

首頁的七日圖只計算明天起已排定的複習，未來評分和新加入的字會改變數量。共用教材尚未更新時，閱讀頁會標示最近一期的日期。

評分須先存入 IndexedDB。裝置拒絕寫入時會提示並留在原卡。待同步事件會在恢復連線、重新開啟或連線期間定時重試。完成同步後才能匯出或登出。不要在尚有未同步紀錄時清除網站資料。

## 學習夥伴

首頁、登入頁、AI 研究摘要與歷史紀錄跟著最新一份單字教材切換場景。每日閱讀則使用所選教材的主題。從「設定 → 學習夥伴 → 七人編輯部」進入，可切換人物、六種動作和日夜場景。預覽不會改變教材、學習進度或全站外觀。

登入前可看到最新主題名稱與場景，無須登入即可查詢的資料只有主題代碼。教材內容與個人資料仍需登入。AI 研究頁依單字本的陪伴偏好顯示同一位角色，摘要頁專注閱讀，歷史頁思考。選「完整互動」可開啟預寫的研究閱讀提示。

[登入畫面](docs/login.webp) · [AI 研究摘要（示範內容）](docs/research.webp) · [日夜場景與招牌動作](docs/editors.webp) · [全員表情與動作對照](docs/expressions.webp)

| 主題 | 角色 | 場景 | 招牌動作 |
| --- | --- | --- | --- |
| 國際財經 | 理央 Rio | 曼哈頓辦公室 | 展示走勢 |
| 科技產業 | 凜 Rin | 雲端工作室 | 戴上耳機 |
| 台灣新聞 | 晴 Haru | 台北山徑 | 捕捉瞬間 |
| 心理與社會 | 小春 Koharu | 學院圖書館 | 遞出一杯茶 |
| 音樂 | 詩音 Shion | 音樂廳 | 引導合唱 |
| 影視與漫畫 | 杏 Anzu | 放映工作室 | 完稿展示 |
| 台灣評論 | 文乃 Fumino | 大稻埕咖啡館 | 咖啡與觀點 |

手機上，捲過今日學習、每日閱讀或 AI 研究頁的主題圖後，角色會留在頂端的小橫幅。預設為「安靜陪伴」，點角色或小橫幅可看招牌動作。「輕度互動」多一句提示，「完整互動」可點開預寫問答。「關閉」保留風景，專注模式隱藏整個橫幅。偏好只保存在目前的瀏覽器。

複習時選「不記得」會看到沮喪表情，「模糊」是思考，「記得」是開心。上一張的反應約保留兩秒，可直接繼續操作。頑固字特訓答錯或答對時，表情會留在該題解答旁。閱讀的句意練習答對是開心，答錯是沮喪，全部做完會再開心一次。

## 開發與測試

```
npm install          # 只用於測試（ts-fsrs 參考實作）
npm test             # 前端邏輯單元測試
npm run test:db      # 資料庫測試，需要本機 Postgres 與 superuser（PGHOST、PGUSER 等環境變數）
pip install -r scripts/requirements-fsrs.txt && python -m unittest discover tests/py   # 參數擬合程式
```

若要重跑瀏覽器操作測試，安裝 `playwright` 及 Chromium 後執行 `python tests/browser/study.py`。可用環境變數 `CHROMIUM` 指定已安裝的瀏覽器路徑。測試使用合成資料，阻擋外連，不需要正式帳號。

資料庫變更一律新增 `supabase/migrations/` 下的 migration 檔，並補上 `tests/db/` 的測試。migration 的檔名版本與正式資料庫的 migration 紀錄一致；新環境依檔名順序套用全部 migration 即可重建結構。`supabase/data/` 是一次性的資料匯入（不是 migration），需要時在 migration 之後執行。

## 排程任務

以 [automation/jobs.json](automation/jobs.json) 為準，修改與手動套用見 [操作說明](automation/README.md)。

每天 06:51（台北時間）由 Hermes webmaster 的排程任務「Daily Vocab · 每日英文教材」執行：依資料庫判定的課程模式製作教材。新字日選 5 個新字；複習日只用舊字撰寫短文與理解題，不新增單字。兩種模式都會補齊使用者加的字、製作頑固字特訓教材，並透過 Hermes Inbox 通知。

教材規格見 [`schedule/prompt.md`](schedule/prompt.md)；Hermes webmaster 每日排程的業務指示存於 [`schedule/chatgpt-daily.md`](schedule/chatgpt-daily.md)，選字先比對既有詞與來源，試寫通過後正式發布，再獨立回讀當日課程。新字日核對五張共用字卡；複習日確認沒有新字，且複習字與送出的教材一致。執行結束不代表發布成功。後續修改應同步維護 repo 與實際排程設定。

每月 1 日 04:00（台北時間）另有排程「Daily Vocab · FSRS 每月擬合」，為有效訓練樣本達 400 筆的使用者擬合個人參數，指示在 [`schedule/optimizer.md`](schedule/optimizer.md)。

研究動態和應用各精選最多 15 項，前沿產品與模型發布另列完整清單，不設項數上限。資料來源包括官方公告、更新日誌和模型卡，區分預覽、正式上市與開放權重。每期重查上期截止日並去重，漏跑時往前補到上次存檔。

Hermes webmaster 的排程「Daily Vocab · AI 研究摘要（每三日）」每天 06:57 檢查上期涵蓋截止日（`window_end`），滿 3 天或尚無存檔才產生新摘要。指示在 [`schedule/ai-research.md`](schedule/ai-research.md)，同樣以 repo 為正式版本，合併後再手動套用到 Hermes webmaster 的排程設定。三個排程各自獨立：彼此不呼叫，單字與擬合共用學習資料，研究摘要獨立存放，其中一個失敗不影響其他兩個。

| 排程 | 平台與時間（台北） | 指示 | 寫入 |
| --- | --- | --- | --- |
| Daily Vocab · 每日英文教材 | Hermes webmaster，每天 06:51 | `schedule/chatgpt-daily.md`（教材規格：`schedule/prompt.md`） | `private.publish_day` 等單字函式 |
| Daily Vocab · FSRS 每月擬合 | Hermes webmaster，每月 1 日 04:00 | `schedule/optimizer.md` | `private.set_user_weights` |
| Daily Vocab · AI 研究摘要（每三日） | Hermes webmaster，每天 06:57 檢查，滿 3 天才生成 | `schedule/ai-research.md` | `research_save.py` → `ai_research.save_issue` |

## AI 研究摘要

- **頁面**：[最新摘要](research.html) 顯示最近一期的完整摘要（今天有新的一期就顯示今天的，否則標明是最近一期），也可用 `research.html?date=YYYY-MM-DD` 開啟某一期；[歷史紀錄](research-history.html) 依日期列出各期，並可搜尋標題、來源、主題標籤與重點，依「研究動態／應用層面／前沿產品與模型發布」篩選，每頁 50 筆。單字本導覽列的「AI 研究」連結只對授權帳號顯示。長文依標題建立本期目錄，窄螢幕預設收合。
- **登入與權限**：沿用單字本的帳號與登入狀態（同一個 Supabase session）。預設只有通知對象的帳號（`private.app_config.notify_user`）在讀者名單 `ai_research.readers` 中；其他受邀帳號與匿名訪客讀不到任何研究資料。研究內容只能透過四個唯讀 RPC 讀取。另有公開的 `latest_lesson_topic()` 供全站選取場景。研究頁不提供登出，登出請回到單字本的設定頁，以保留「還有未同步紀錄時不能登出」的保護。
- **新增讀者**：需要資料庫管理員執行 `insert into ai_research.readers (user_id) values ('<auth.users 的 id>');`，移除則 `delete`。本機部署在 Mac 終端機用 `docker exec -it webmaster-vocabdb-1 psql -U postgres -d postgres` 進入後執行；雲端舊站則在 Supabase SQL editor。這是刻意不做成網頁功能的權限操作。
- **離線**：頁面與程式由 service worker 快取，但研究內容不存在裝置上（不寫入 IndexedDB），離線時頁面會說明需要連線。
- **歷史資料**：2026-11-30、12-01、12-07 三期（34 項）由原 Claude 排程的「AI 摘要存檔」匯入（`supabase/data/ai_research_claude_archive.sql`）。舊存檔只保存各項目的重點，沒有完整全文，因此這三期的內容是依項目欄位排版，並在開頭註明。
- 資料庫結構、權限設計與維護注意事項見 [`docs/architecture.md`](docs/architecture.md#ai-研究摘要獨立子系統)。

### 私人網站手動發布

在 Mac 執行 `cd ~/.local/share/webmaster`；`bash stage/build.sh check` 僅建置與驗證，`bash stage/build.sh publish` 驗證後切換，`bash stage/build.sh status` 查看回滾槽。失敗處理及還原見 Fit Log `automation/recovery/README.md`。不隨 Git 推送自動發布。
