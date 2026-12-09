# 架構

需求見 [requirements.md](requirements.md)。這份文件說明系統目前的實作方式，以及幾個關鍵設計為什麼這樣做。

## 元件

| 元件 | 位置 | 職責 |
| --- | --- | --- |
| 網頁 | `index.html`、`js/*.js`（GitHub Pages，無 build） | 登入、複習與評分、閱讀每日教材、單字庫 |
| 資料庫 | Supabase Postgres，`supabase/migrations/` | 教材目錄、每人的評分紀錄與排程狀態、FSRS 計算、權限 |
| 排程任務 | Claude 排程「每日英文單字學習（Supabase）」，指示在 `schedule/prompt.md` | 每天 06:51 選字、寫教材、週日製作頑固字特訓、通知 Jeffrey |

## 資料模型（D1：共享教材、個人進度）

- `words`：單字教材。`owner` 為 null 是共用字，有值是個人加入的字（第二階段啟用）。`slug` 是可讀的識別字。
- `days`：每日課程（5 個新字的 uuid、短文、主軸新聞、weak 舊字）。
- `review_log`：每位使用者的事件紀錄，只新增、不修改。事件種類有 `grade`（1 不記得、2 模糊、3 記得，`hinted` 表示看過例句）、`known`、`relearn`、`archive`、`unarchive`、`clinic`。主鍵 `id` 由用戶端產生，重送不會重複。
- `user_cards`：每位使用者每個字的排程狀態快取（stability、difficulty、due、lapses、是否暫停等），以及該字的特訓教材 `clinic`。
- `user_settings`：目標保持率、每日新字上限、複習量門檻 `review_limit`、個人 FSRS 參數（第四階段）。
- `intake_days`：使用者對某一天的手動選擇（多學幾個、今天跳過）。
- `word_requests`：使用者自己加入的字。狀態為 `pending`（等排程補教材）、`needs_confirmation`（無法辨識，附建議拼法）或 `done`（已連到 `words` 的某個字）。
- `word_feedback`：使用者對字的「太簡單／太冷僻」回饋，每人每字一筆。
- `private.source_policy`：來源網域的允許清單與封鎖清單。
- `my_cards` view：使用者自己的卡片，加上當下的可提取率、是否已掌握，以及三個評分按鈕各自會排到哪一天（`preview`）。

`legacy_*` 是 v1 的舊表，遷移後保留 14 天以便回滾，之後刪除。

## 排程狀態由事件重播計算

`user_cards` 不由前端寫入。`review_log` 每新增或刪除一筆，trigger 就呼叫 `private.recompute_card`，依 `(reviewed_at, seq)` 順序重播這張卡的全部事件，算出 FSRS 狀態。因此：

- 多個裝置（或之後的離線補送）的事件不論以什麼順序到達，結果都相同，不會互相覆蓋（N2）。
- 復原就是刪除那筆事件後重播（R5）。
- 評分紀錄完整保留，重播時同時寫回當下的經過天數、可提取率與評分後的狀態，供校準與擬合參數使用（R4、R36、R37）。
- 改變目標保持率或參數時，重播該使用者全部卡片即可（`user_settings` 的 trigger）。

代價是每次評分要重播該卡的全部事件；一張卡一年最多幾十筆事件，成本可以忽略。

## FSRS

`private.fsrs_*` 是 FSRS-6（21 個預設參數、不使用短期學習步驟、不加隨機擾動）的 PL/pgSQL 實作，對照 ts-fsrs 6.0.1 產生的 300 組隨機評分序列驗證（`tests/fixtures/fsrs_vectors.json`，用 `npm run vectors` 重新產生）。選擇 FSRS-6 而非 FSRS-7 的理由見需求文件 D2。

專案規則：

- 以台北時間的日期計算經過天數；同一天的重複評分經過天數為 0。
- 看過例句後的「記得」一律記為「模糊」（R2，資料庫與前端都會轉換）。
- 頑固字：自上次特訓後「不記得」累計 4 次，就暫停複習（R18）。特訓事件會解除暫停，隔天重新複習。
- 已掌握：stability ≥ 21 天（R7）。「這個字我本來就會」把 stability 提到至少 60 天。

## 用戶端 API

網頁只透過下列方式存取資料，權限由 RLS 決定（R32、R34）：

- 讀取：`words`（共用字與自己的字）、`days`、`my_cards`。
- `start_todays_words()`：依今天的新字計畫補足新卡片，冪等，回傳計畫（見下一節）。使用者要求的字（自己加的字、要求過的既有字）優先，其次是最舊的共用字。
- `set_intake(p_extra, p_skip)`：今天多學幾個或跳過新字（R11），回傳新的計畫。
- `add_word(p_input, p_sentence, p_url, p_note)`：加入生字。已存在的字立即連結並優先排入（R15），否則等排程補教材。
- `word_requests` 可直接讀取；未完成的可修改（修改後回到 `pending`）或刪除（R17）。
- `word_feedback` 可直接新增、刪除自己的回饋（R38）。
- `record_event(p_id, p_word, p_kind, p_grade, p_hinted, p_at)`：新增一筆事件並回傳更新後的卡片。拒絕超過現在 5 分鐘以上的時間。
- `undo_event(p_id)`：刪除自己的一筆事件並回傳更新後的卡片。

## 新字攝取（R10、R11）

`private.intake_plan` 決定今天要開始學幾個新字：

- load = max(今天還沒複習的到期字數, 未來 7 天平均每天到期的字數)
- load ≤ 門檻時給滿上限；介於門檻與兩倍門檻之間時線性遞減（`floor(cap × (2 − load/limit))`）；達兩倍門檻時暫停。
- 再加上當天手動多學的數量；當天跳過則為 0，並移除今天尚未動過的新卡片。

每次載入頁面都會重新計算並只增不減，所以早上積壓較多時新字較少，複習完後再打開頁面會補上。預設上限 5、門檻 30，皆可在 `user_settings` 調整。

## 自行加字（R13–R17）

網頁呼叫 `add_word` 建立 `word_requests`。排程在 `scheduler_context().requests` 看到所有使用者未處理的字，逐一呼叫 `private.fulfill_request`：寫成該使用者的個人字（`words.owner` = 使用者）、連到既有的共用字，或標為需要確認。完成後依新字攝取規則優先排入學習。

## 來源規範（R25）

`publish_day` 與 `fulfill_request` 會檢查每個來源網址：封鎖清單上的網域直接拒絕；不在允許清單上的網域允許寫入，但會回傳 `unlisted_domains` 讓排程在通知中列出。`private.source_compliance(since)` 統計各類來源的數量，用來檢查排程遵守規範的程度。清單維護在 `private.source_policy`。

## 排程任務的資料庫介面（R24）

排程透過 Supabase MCP 執行 SQL，因此擁有管理員權限；「只能透過函式寫入」是 prompt 層的約定，函式負責驗證內容。函式放在不對外公開的 `private` schema：

- `private.scheduler_context()`：今天的日期、已存在的 slug、近期主題與網址、Jeffrey 較弱的字、所有使用者的頑固字（含評分歷史與上次特訓教材）、Jeffrey 的統計。
- `private.publish_day(payload, dry_run)`：在一個交易中驗證並寫入 5 個新字與當天課程；`dry_run => true` 只驗證不寫入。
- `private.fulfill_request(payload)`：補齊一個自行加入的字。
- `private.save_clinic(payload)`：驗證並寫入一份特訓教材，同時記錄 `clinic` 事件。頑固字在判定後的下一次排程（隔天早上）就會處理（R19）。

## 換日（R8）

前端以 `Intl.DateTimeFormat` 取得台北日期。每分鐘與每次回到頁面時檢查日期是否改變，改變就重建佇列並重新載入。所有寫入的日期由資料庫依事件時間計算，不信任前端的日期。

## 帳號（R33、R35）

註冊採邀請制：在 Supabase 後台關閉公開註冊，由 Jeffrey 以「Invite user」寄出邀請。網頁只有登入。另需在後台開啟 leaked password protection。這兩項是後台設定，不在 migration 裡。

## 測試

- `npm test`：前端純邏輯（日期、佇列、單字庫篩選、HTML 跳脫）。
- `npm run test:db`（`scripts/test-db.sh`）：建立暫時資料庫，依序套用 Supabase stub、v1 基準 schema、v1 測試資料與後續 migration，然後執行 `tests/db/*.test.sql`：FSRS 向量比對、遷移結果、重播與復原、RLS 隔離、排程函式、第二階段的新字攝取、自行加字、回饋與來源規範。需要 Postgres 與 superuser（`PGHOST`、`PGUSER` 等環境變數）。
- GitHub Actions（`.github/workflows/test.yml`）在每個 PR 執行以上兩組測試。
