# 架構

需求見 [requirements.md](requirements.md)。這份文件說明系統目前的實作方式，以及幾個關鍵設計為什麼這樣做。

## 元件

| 元件 | 位置 | 職責 |
| --- | --- | --- |
| 網頁 | `index.html`、`base.css`、`desk.css`、`companions.css`、`theme.js`、`assets/`、`js/*.js`、`sw.js`、`manifest.webmanifest`（原始碼為靜態檔，私有部署須建置同源版本，可安裝的 PWA；目前由本機 Caddy 提供，舊 GitHub Pages 已停用，Actions 只跑測試，見 README「部署」） | 登入、複習與評分、閱讀每日教材、單字庫、設定、離線使用 |
| 資料庫 | Supabase 架構的 Postgres（目前為本機 Docker 自架的 PostgreSQL 17＋GoTrue＋PostgREST），`supabase/migrations/` | 教材目錄、每人的評分紀錄與排程狀態、FSRS 計算、權限 |
| 參數擬合 | Hermes webmaster 每月排程「Daily Vocab · FSRS 每月擬合」，指示在 `schedule/optimizer.md`，程式在 `scripts/fit_fsrs.py` | 每月 1 日用官方 optimizer 擬合個人參數（R36） |
| 排程任務 | Hermes webmaster 排程「Daily Vocab · 每日英文教材」，指示在 `schedule/chatgpt-daily.md`，教材規格見 `schedule/prompt.md` | 每天 06:51 依新字日或複習日模式製作教材、補齊使用者加的字、製作頑固字特訓、通知 Jeffrey |
| AI 研究摘要（獨立子系統） | `research.html`、`research-history.html`、`research/*`；資料在 `ai_research` schema；Hermes webmaster 排程「Daily Vocab · AI 研究摘要（每五日）」，指示在 `schedule/ai-research.md` | 每天 06:57 檢查，距上期涵蓋截止日滿 5 天或尚無存檔才整理 AI 研究與應用動態並存檔；網頁供授權帳號唯讀閱讀（見最後一節） |

## 資料模型（D1：共享教材、個人進度）

- `words`：單字教材。`owner` 為 null 是共用字，有值是個人加入的字（第二階段啟用）。`slug` 是可讀的識別字。
- `days`：每日課程（5 個新字的 uuid、短文、主軸新聞、weak 舊字）。
- `review_log`：每位使用者的事件紀錄，只新增、不修改。事件種類有 `grade`（1 不記得、2 模糊、3 記得，`hinted` 表示看過例句）、`known`、`relearn`、`archive`、`unarchive`、`clinic`。主鍵 `id` 由用戶端產生，重送不會重複。
- `user_cards`：每位使用者每個字的排程狀態快取（stability、difficulty、due、lapses、是否暫停等），以及該字的特訓教材 `clinic`。
- `user_settings`：目標保持率、當日教材新字上限、複習量門檻 `review_limit`、個人 FSRS 參數（第四階段）。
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
- `start_todays_words()` 依三類額度補足當日新卡，回傳當日開始的 `my_cards`。另呼叫 `today_plan()` 取得計畫摘要。
- `set_intake(p_extra, p_skip)`：今天多學幾個或跳過新字（R11），回傳新的計畫。
- `add_word(p_input, p_sentence, p_url, p_note)`：加入生字。已存在的字立即連結，依自訂名額排入（R15），否則等排程補教材。
- `word_requests` 可直接讀取；未完成的可修改（修改後回到 `pending`）或刪除（R17）。
- `word_feedback` 可直接新增、刪除自己的回饋（R38）。
- `record_event(p_id, p_word, p_kind, p_grade, p_hinted, p_at)`：新增一筆事件並回傳更新後的卡片。拒絕超過現在 5 分鐘以上的時間。
- `undo_event(p_id)`：刪除自己的一筆事件並回傳更新後的卡片。
- `user_settings` 只能讀取；寫入一律透過 `save_settings(p_retention, p_daily_new_max, p_review_limit)`（null 表示不變）。保留率限定 0.80–0.95；FSRS 參數只由第四階段的 optimizer 寫入，使用者無法直接修改。
- 匯出（R31）：頁面把已載入的資料加上分頁讀取的 `review_log`（每頁 1000 筆，API 的單次上限）組成一個 JSON 檔下載。

## 新字攝取（R10、R11）

台北日期為準。產製教材的排程在新字日寫入五個共用新字，複習日不寫新字（見下方「新字日與複習日」）。分配個人字卡發生在網站載入資料時。見 [分配規則測試](../tests/db/split_intake.test.sql)。

| 類別 | 正常負荷下的自動額度 | 選取順序 |
|---|---|---|
| 當日教材 | `daily_new_max`，最多 5 | 當天 `days.new_words` 的陣列順序 |
| 自訂 | 2 | 個人字或已完成加字請求連到的共用字，依加入日期由舊到新 |
| 補學 | 1 | 其餘先前加入的共用字，最舊優先 |

同字只算一次，當日教材優先於自訂，自訂優先於補學。共用字遇到同 slug 個人字時沿用個人字。未用額度不跨類流用。教材發布前可先排自訂與補學，發布後仍能補足教材。教材上限設為 0 會關閉三類自動額度。舊設定高於 5 時以 5 計。

負荷由 `private.review_load` 計算，取今天到期字數（含今天已複習的字）和未來七天平均每日到期字數（不含今天已複習的字）的較大值。複習不會改變負荷，所以做完複習後重整不會補回被減掉的新字；封存或調整門檻等真正的負荷變化才會。超過門檻（預設 30）即停止自訂與補學，當日教材額度降為 `max(0, floor(cap × (2 − load/limit)))`。手動多學可超出各類額度，先補今日教材，再選自訂和舊教材，每日合計最多 30 個。跳過時移除當日尚未操作的字，保留已有事件的字。

`private.intake_selection` 在各類內先計入已開始的字，再選出缺額，避免重整重複入列。`review_day` 表示今天的共用教材沒有新字。寫入時以每位使用者的交易鎖序列化，降額不撤回既有卡片。`private.intake_plan` 移除內部 ID，保留既有欄位並新增 `lesson`、`custom`、`backlog` 三類實際開始數。`auto` 為當日教材額度，`target` 為可自動排入的總數加手動名額，`started` 為已開始總數。

## 新字日與複習日（R10、R22）

`private.lesson_plan(today)` 以 `private.app_config.notify_user`（Jeffrey）的負荷與 `review_limit` 判斷：負荷超過門檻且候選舊字至少 3 個時為 `review`，否則為 `new`。`review_words` 是 Jeffrey 的共用字卡中，未封存、未暫停、未達已掌握、且前 7 天教材沒用過的字，依目前記得的機率由低到高取 8 個；個人字不進共用教材。`scheduler_context().lesson` 帶出這份結果，`publish_day` 依 `payload.mode`（預設 `new`）驗證並拒絕與 `lesson_plan` 不符的模式：複習日 `words` 必須為空，`weak` 為 6–8 個（候選少於 6 個時全部）Jeffrey 仍在複習的共用舊字。複習日的 `days.new_words` 為空陣列，網頁以此顯示「複習日」與「本期複習字」。教材是共用的，複習日當天所有使用者都沒有當日教材新字，自訂與補學仍依各自的負荷。見 [複習日測試](../tests/db/review_day.test.sql)。

## 自行加字（R13–R17）

網頁呼叫 `add_word` 建立 `word_requests`。排程在 `scheduler_context().requests` 看到所有使用者未處理的字，逐一呼叫 `private.fulfill_request`：寫成該使用者的個人字（`words.owner` = 使用者）、連到既有的共用字，或標為需要確認。完成後依自訂名額排入學習。

## 來源規範（R25）

`publish_day` 與 `fulfill_request` 會檢查每個來源網址：封鎖清單上的網域直接拒絕；不在允許清單上的網域允許寫入，但會回傳 `unlisted_domains` 讓排程在通知中列出。`private.source_compliance(since)` 統計各類來源的數量，用來檢查排程遵守規範的程度。清單維護在 `private.source_policy`。

## 排程任務的資料庫介面（R24）

排程透過 Supabase MCP 執行 SQL，因此擁有管理員權限；「只能透過函式寫入」是 prompt 層的約定，函式負責驗證內容。函式放在不對外公開的 `private` schema：

- `private.scheduler_context()`：今天的日期、新字日或複習日（`lesson`）、已存在的 slug、近期主題與網址、Jeffrey 較弱的字、所有使用者的頑固字（含評分歷史與上次特訓教材）、Jeffrey 的統計。
- `private.publish_day(payload, dry_run)`：在一個交易中驗證並寫入當天課程（新字日 5 個新字，複習日沒有新字）；`dry_run => true` 只驗證不寫入。
- `private.fulfill_request(payload)`：補齊一個自行加入的字。
- `private.save_clinic(payload)`：驗證並寫入一份特訓教材，同時記錄 `clinic` 事件。頑固字在判定後的下一次排程（隔天早上）就會處理（R19）。

## 換日（R8）

前端以 `Intl.DateTimeFormat` 取得台北日期。每分鐘與每次回到頁面時檢查日期是否改變，改變就重建佇列並重新載入。所有寫入的日期由資料庫依事件時間計算，不信任前端的日期。

## 帳號（R33、R35）

註冊採邀請制：在 Supabase 後台關閉公開註冊，由 Jeffrey 以「Invite user」寄出邀請。網頁只有登入。註冊與外洩密碼防護均為後台設定，未納入 migration。2026-12-17 由 Supabase Advisor 確認外洩密碼防護未開啟。[官方文件](https://supabase.com/docs/guides/auth/password-security#password-strength-and-leaked-password-protection) 標明需 Pro 以上方案，因此維持 N6 免費方案時，R35 尚未達成。

## 前端導覽與顯示

單字庫的「全部」合併未封存字卡與去重後的待學字。「待補教材」和「已封存」有各自的篩選器。英文搜尋沿用 `js/lemma.js` 的規則詞形與片語首字變化，保留原本的中英文子字串搜尋。未涵蓋全部不規則變化。閱讀標記和句意題依有無個人字卡提示待學，檢視字卡不會建立評分事件。

`js/app.js` 使用 `#today`、`#reading`、`#words`、`#settings` 切換畫面。`js/edition.js` 負責日期格式、圖示、排序、個人今日新字清單與已排定的七日複習量。新字取個人卡片 `introduced_on` 等於台北今天且未封存的項目，與教材重疊的字沿用當期順序。七日圖以 `due` 按日分組，排除暫停與封存。兩者皆為顯示用途，不介入 FSRS 或攝取量計算。

`base.css`、`theme.js`、`companions.css` 與 `js/scenery.js` 共用於單字本和研究頁。`desk.css` 只用於單字本。`vocab:theme` 與 `vocab:font` 是裝置層級的顯示偏好，不含帳號或學習內容。專注模式、短文練習與遮義狀態留在記憶體，切換帳號時清除。

### 學習夥伴與公開場景（R41、R42）

`js/companions.js` 只使用 `js/edition.js` 對應的七個主題鍵選取本機插畫與導讀。首頁取最新一期，閱讀頁取選定的一期。未知主題回到預設畫面。`vocab:companion` 記錄裝置偏好（`off`、預設 `quiet`、`light`、`full`），`vocab:greeted` 只記上次招呼的台北日期。角色問答是靜態文字，無遠端推論、評分或資料庫寫入。

登入頁、AI 研究摘要和歷史紀錄透過 `public.latest_lesson_topic()` 取得最新教材主題。無參數的 SQL 函式以 `SECURITY INVOKER` 執行，使用在定義時綁定的 `private.latest_lesson_scene` 檢視表。檢視表依日期倒序只取第一列，僅輸出七個許可代碼之一，沒有教材或代碼不符時回傳 null。`anon` 和 `authenticated` 可執行函式。匿名角色不取得 `private` 的 USAGE 或 `days` 的讀取權。見 [migration](../supabase/migrations/20261217152226_public_lesson_scene.sql) 與 [權限測試](../tests/db/lesson_scene.test.sql)。

`vocab:scene` 只留最新的有效主題代碼。回到分頁時若距上次檢查至少一分鐘，或連線恢復時會重新查詢。未取得結果時優先沿用裝置上的主題，沒有紀錄時預設為學院圖書館。瀏覽舊教材、預覽角色或開啟舊研究報告不改動全站主題。研究頁讀取內容與場景各自進行，角色只在授權讀者看到內容時顯示。場景、陪伴偏好及日夜模式皆支援跨分頁更新。

每個主題在 `assets/editors/` 下有兩個 WebP。`<topic>-scene.webp` 上下排列日夜背景。`<topic>.webp` 依序放打招呼、專注、思考、開心、招牌動作、沮喪。`companions.css` 依原始畫布座標和個別輪廓裁切，換圖時也要檢查分界、髮尾、手與道具。

在寬度 840 px 以下，`js/scenery.js` 的 `setupMini` 透過 IntersectionObserver 偵測主題圖捲出的位置。頂端小橫幅沿用同一張插畫、動作與點擊行為。捲動定位預留小橫幅和裝置安全區的高度。特訓的答題表情嵌在解答旁，作答只更新該題，保持單字詳解展開。

評分事件成功存入裝置後，`companions.react` 讓上一張的表情優先顯示兩秒，包含最後一張。背景同步重繪不會重設倒數。再次翻卡、使用提示、復原、換頁或切換帳號會中止反應。角色不寫入學習事件。

| 觸發 | 角色反應 |
| --- | --- |
| 當天首次進入有角色的首頁 | 打招呼 |
| 日常複習與閱讀 | 專注 |
| 例句提示、句意練習中 | 思考 |
| 不記得、模糊、記得 | 沮喪、思考、開心 |
| 頑固字特訓、句意練習答錯或答對 | 沮喪、開心 |
| 完成一輪複習、答完最後一題句意 | 開心 |
| 查字、點角色或開啟主題導讀 | 招牌動作 |
| 在七人編輯部選取沮喪 | 顯示角色的小插曲，與評分無關 |

## 離線與同步（N2）

- **App shell**：`sw.js` 在安裝時快取頁面、所有 `js/` 模組、樣式、主題程式、預設日夜插畫、圖示與固定版本的 supabase-js。除學習夥伴圖片外，站內檔案採 network-first（三秒內沒回應就用快取），所以部署後一連線就會拿到新版；CDN 與字型採 cache-first。Supabase API 不經過 service worker。新增 `js/` 檔案時要同步加進 `sw.js` 的 `SHELL`，`tests/js/sw.test.js` 會檢查。
- **學習夥伴圖片** 隨選載入，使用版本化的 cache-first。第一次啟用 service worker 時，若目前已顯示主題，補存該期的場景與啟用中的角色。關閉角色只抓場景，主動預覽才會載入其他編輯。離線時未快取的插畫可能缺席。更新圖片須一起更新 `sw.js` 的 `VERSION`。
- **讀取與顯示**：`js/api.js` 依唯一鍵排序，按實際回傳數繼續取下一頁（每頁請求 500 筆），比對 exact count 與唯一鍵，拒絕截斷的資料。每日教材只取最近 30 期。單字庫在完整篩選後分頁。切換帳號會重設畫面及表單，過期載入結果不再套用。
- **資料副本**：每次成功載入後，把整份資料存在 IndexedDB（`js/store.js`，鍵為 `snap:<user id>`）。下次開啟時先顯示副本再向伺服器更新；讀取失敗時繼續使用副本，頁首會標示「離線中」與副本的時間。
- **事件佇列**（`js/outbox.js`）：評分、本來就會、封存等事件先寫入 IndexedDB 的佇列（`outbox:<user id>`），畫面立即依事件更新（`applyEvent`，下次複習日取自伺服器先算好的 `preview`），再依序送出 `record_event`。網路或登入問題時保留並稍後重送；伺服器明確拒絕（SQLSTATE 22、23 類及 P0001）則略過並提示。事件 id 在用戶端產生、伺服器 `on conflict do nothing`，重送不會重複計算；伺服器依 `reviewed_at` 重播，多裝置的事件交錯時結果與時間順序一致。
- **復原**：事件還在佇列時直接移除；已同步的事件要連線才能用 `undo_event` 刪除。
- **裝置一致性**：事件增加與移除使用 IndexedDB 單一讀寫交易，避免兩個分頁以舊副本相互覆蓋。支援 Web Locks 時，同一事件的傳送與撤回會跨分頁互斥，送出前會重新核對事件仍在佇列中。事件寫入失敗時保留原卡，伺服器確認後更新副本內的卡片。頁面存活時每分鐘檢查是否有待重送的事件。封存、復原及重新載入會重新核對到期清單。
- **登入狀態**：離線且 access token 過期時，supabase-js 回報沒有 session；若這台裝置有上次使用者的副本，就以離線模式開啟並繼續記錄，恢復連線後重新取得 session 再同步。佇列還有資料時不能登出；登出會刪除這台裝置的副本，不主動刪除其他分頁可能剛建立的事件。
- 需要伺服器運算的操作（加字、回饋、調整新字數量、設定、匯出）在離線時會提示需要連線。

## 閱讀與朗讀（R39、R40）

- 標記模式中可點選目標字與使用者有卡片的字，側欄或手機底部顯示釋義、目前狀態與記得的機率（`my_cards.retrievability`）。比對在 `js/lemma.js`：每個字產生常見規則變化（-s、-es、-ed、-ing、-er、-est 與 y→ies、重複子音、字尾 e 等），片語只變化第一個字；不規則變化（took、went）不會比對到。
- 句意模式（R43）的題目存在 `days.comprehension`，每個目標字一題：`{slug, sentence, stem, answer, distractors[2], why}`。`private.check_comprehension` 要求 sentence 逐字出現在 passage_en、stem 含空格、三個選項互不相同，且新字與 weak 字各恰好一題。`publish_day` 可選擇性帶入題目，`private.save_comprehension(date, items, replace)` 用於補題或改題；歷史題目由 `supabase/data/comprehension_backfill.sql` 補上，句子由資料庫從原文切出，不改文章。
- 前端 `js/comprehension.js` 濾掉不完整的題目，依字在文中首次出現的順序排題，答案位置在每次作答時以 `Math.random` 洗牌，不由模型決定。點文中任一個同字標記都開同一題；題目沿用查字的面板（桌面在側欄、窄螢幕為底部面板），可用 1–3 作答、Esc 關閉。作答紀錄只留在記憶體，切換教材、重新整理或「再練一次」即清除，不觸發 `record_event`。
- 朗讀使用瀏覽器的 `speechSynthesis`，優先選本機的 en-US 聲音（`js/speech.js`）。裝置沒有語音合成，或聲音清單載入後沒有英文聲音時，按鈕不顯示。字卡標題、例句、整篇短文都有朗讀按鈕，複習時可按 S。

## 個人參數與校準（R36、R37）

- **訓練資料**：`private.fsrs_training_data(min_reviews = 400)` 依使用者輸出每張卡的評分序列 `[評分, 距上次評分的天數]`。評分 1、2、3 對應 FSRS 的 Again、Hard、Good（本 app 沒有 Easy；看過提示的「記得」已存成 Hard）。有「本來就會」事件的卡片不納入，因為該事件直接設定長期記憶狀態，前後的評分不符合模型。訓練項目數 = 每張卡第一次之後的評分數。
- **擬合**（`scripts/fit_fsrs.py`，套件版本固定在 `scripts/requirements-fsrs.txt`）：用 fsrs-rs 的 `compute_parameters`。是否換用由 5-fold（依卡片切分）交叉驗證決定：每一折以其他卡片擬合，再把擬合結果與目前參數放在同一批未參與擬合的評分上比較 log loss。每折必須有有效樣本且指標有限，僅在寫入精度（六位小數）下平均 log loss 嚴格較低才採用；採用的參數以全部資料重新擬合。依卡片切分避免同卡跨折。既有個人參數可能見過部分歷史，不能當成完全獨立的前瞻測試。腳本輸出的 SQL 以原權重與台北當月擬合時間作條件，零列代表跳過。
- **寫入**：`private.set_user_weights(uid, w, meta)` 檢查 21 個參數都在 FSRS-6 的範圍內（同 ts-fsrs 的 `FSRS6ParameterBounds`），並要求 `meta.log_loss < meta.log_loss_baseline`；`w = null` 回到預設參數。寫入後 `user_settings` 的 trigger 會重播該使用者全部卡片。擬合紀錄存在 `user_settings.weights_meta`，設定頁顯示目前用哪一組參數。
- **PL/pgSQL 實作的正確性**：`tests/fixtures/fsrs_vectors.json` 除了預設參數，也有一組非預設參數（含不同 decay）的 300 條序列，確認個人參數下的計算仍與 ts-fsrs 一致。
- **校準**（`my_calibration()`）：把有預測值的評分（隔天以上的複習）依當時預測的可提取率分成 7 組，回傳每組次數、平均預測與實際記得的比例（評為模糊或記得）。預測值由重播寫回 `review_log`，所以永遠是以目前使用的參數計算。樣本少於 20 的組在頁面上以灰色標示。

## 測試

- `npm test`：前端純邏輯（日期、佇列、單字庫篩選、HTML 跳脫、事件佇列與離線套用、詞形比對、學習夥伴主題與動作、service worker 快取清單），以及研究頁的 Markdown 渲染安全性、連結過濾、分頁與模組隔離。
- `npm run test:db`（`scripts/test-db.sh`）：建立暫時資料庫，依序套用 Supabase stub、v1 基準 schema、v1 測試資料與後續 migration，然後執行 `tests/db/*.test.sql`：FSRS 向量比對、遷移結果、重播與復原、RLS 隔離、排程函式、第二階段的新字攝取與複習日（`review_day.test.sql`）、自行加字、回饋與來源規範，第三階段的設定權限，第四階段的訓練資料、個人參數寫入與校準，句意題的驗證與補題（`comprehension.test.sql`），以及 AI 研究摘要的存檔函式、讀者權限與 RPC（`research.test.sql`）和歷史資料匯入（`research_import.test.sql`）。需要 Postgres 與 superuser（`PGHOST`、`PGUSER` 等環境變數）。
- `python -m unittest discover tests/py`：以模擬的評分紀錄驗證擬合程式（需先安裝 `scripts/requirements-fsrs.txt`）。
- GitHub Actions（`.github/workflows/test.yml`）在每個 PR 與推送到 main 時執行以上三組測試。
- `tests/browser/study.py` 使用 Playwright、合成教材與模擬 API，在 320、390、820、1280 px 下測試學習、遮義、句意練習、字卡、學習夥伴預覽與模式、匿名主題、研究陪讀與跨分頁偏好、專注模式、切換帳號與研究頁，另測雙分頁離線評分、復原與重連。375 × 667 觸控測試涵蓋長字卡、連續評分、最後一張的反應、特訓答錯、句意練習的表情、查字與研究導讀。此測試排除 service worker，尚未納入 CI。
- 瀏覽器流程（離線重新整理、恢復連線後同步、設定、匯出、短文點字、朗讀）以 Playwright 搭配模擬的 Supabase 手動驗證，尚未納入 CI。
- AI 研究摘要的瀏覽器流程（登入、空資料、完整摘要、歷史搜尋與分頁、惡意內容、權限隔離、離線、跨分頁登出）同樣以 Playwright 手動驗證：模擬的 Supabase API 把每個請求轉成本機測試資料庫上以 `authenticated`／`anon` 角色執行的 SQL，所以權限與 RLS 是真實的；尚未納入 CI。

## AI 研究摘要（獨立子系統）

研究頁與單字本共用同一個網站來源、資料庫、帳號、service worker 及主題外觀。研究資料與學習流程各自獨立。

| | 單字本 | AI 研究摘要 |
| --- | --- | --- |
| 頁面與程式 | `index.html`、`js/*` | `research.html`、`research-history.html`、`research/app.js`（進入點）、`model.js`（純函式）、`render.js`（DOM）、`cover.js`（主題與陪讀）、`style.css` |
| 資料 | `public` 與 `private` schema | `ai_research` schema |
| 排程 | Hermes webmaster（每日選字、每月擬合） | Hermes webmaster（每天 06:57 檢查，滿 5 天才生成），指示 `schedule/ai-research.md` |
| 離線 | IndexedDB 副本與事件佇列 | 不在裝置上保存內容，離線時提示需要連線 |

研究頁跨目錄只載入 `js/config.js`（公開連線設定）和 `js/scenery.js`（主題識別、插畫及顯示偏好）。研究頁不啟動 `js/app.js`，也不呼叫學習 RPC、IndexedDB、事件佇列或快捷鍵。單字本導覽列的「AI 研究」連結預設隱藏。每次成功載入單字資料後呼叫 `research_access()`，結果為 true 才顯示；這個呼叫失敗時直接忽略，不影響載入與同步。

### 資料庫

- `ai_research.items`：每個研究項目一筆，以 `canonical_url`、無版本號的 `arxiv_id`、小寫 `doi` 三個唯一鍵去重；`first_covered` 為第一次收錄的日期。
- `ai_research.reports`：每期一筆（主鍵 `report_date`），保存涵蓋期間、網頁顯示的 Markdown、每個來源一筆的 JSON payload，以及 2026-12-22 起的結構化正本 `content`（之前的期數為 null，照原 Markdown 顯示）。
- `ai_research.report_items`：某一期收錄了哪些項目，含當期排名、分類（`research`／`applied`／`release`）、當期重點與「新進展」理由 `update_reason`。同一項目有實質新進展時可在後續期數再次收錄。
- `ai_research.runs`：每次排程執行的紀錄（started／saved／failed）。只有管理員可讀。
- `ai_research.readers`：可以閱讀研究摘要的帳號（allowlist）。
- `ai_research.save_issue(run_id, date, start, end, content)`：2026-12-22 起排程唯一的寫入方式（`20261222060000_research_structured_issue.sql`）。排程只填內容，不決定版面：`issue_problems` 一次列出所有結構問題（分類順序、應用的 tier 與 A1–C2 方向、發布的廠商與狀態、https 來源、未涵蓋方向的說明、廠商查核），`render_issue` 由內容產生唯一版面的 Markdown（主題覆蓋檢核表依各項 coverage 產生），再把每個來源展開成 payload，交給 `save_report` 去重與寫入，最後存下 `content`。每項的 `summary` 成為 report_items 的重點，所以歷史紀錄卡片顯示的是該項的結論或摘要。以相同內容重送回傳 `already_saved`。測試見 `tests/db/research_issue.test.sql`。
- `ai_research.save_report(run_id, date, start, end, markdown, items)`：舊的寫入方式，現在由 `save_issue` 內部呼叫。在一個交易中驗證排名連續、依研究、應用、發布排序、前兩類各最多 15 項、發布不限項數、項目未曾收錄（除非附 `update_reason`），然後寫入 reports、items、report_items 並把 run 標為 saved。同一天以相同內容重送會回傳 `already_saved`，內容不同則拒絕，所以排程在不確定是否寫入成功時可以安全重試。

新增的 `20261219042728_research_release_category.sql` 支援發布分類。只有明確指定的手動升級（`chatgpt-3d-upgrade`）可將舊兩類報告補成三類，須保持日期範圍、舊條目（排名除外）與原文重點。已含發布分類時不能再升級。測試見 `tests/db/research_releases.test.sql`。

`20261219043852_research_editorial_limit_15.sql` 將研究與應用各自的上限調整為 15 個編號。同一編號可引用多篇來源。邊界測試見 `tests/db/research_editorial_limit.test.sql`。

migration：`20261210114745_create_ai_research_digest.sql`（結構與存檔函式）、`20261210141641_ai_research_browser_read_only.sql`（讀者名單、RLS 與唯讀 RPC）。兩者與正式資料庫的 migration 紀錄逐字相同。

### 權限設計

- 本機排程以專用角色 `research_editor` 執行，且只透過 `automation/adapters/local-postgres/research_save.py`（start、history、check、save、notice、fail、render）存取資料庫；存檔後 Inbox 只收到工具印出的簡短通知與網頁連結，全文只在網頁。網頁連結取自 `$DAILY_VOCAB_SITE` 或 `~/.local/share/webmaster/research-site.txt`，不入庫。遷移前的雲端排程透過 Supabase 連接器以管理員身分執行 SQL。`save_report` 對 `anon`、`authenticated`、`service_role` 都沒有執行權限。「只透過 `save_report` 寫入、只動 `ai_research`」是 prompt 層的約定，與單字排程相同。
- 瀏覽器（`authenticated`）對 `ai_research` 只有 schema `USAGE` 與 items、reports、report_items、readers 的 `SELECT`，沒有任何寫入權限，也讀不到 runs。四張表都啟用 RLS：讀者名單只能看到自己那一筆；其他三張表只有在讀者名單中的帳號才能讀。
- 研究內容只透過 `public` 中的四個唯讀 RPC 取得：`research_access()`、`research_report(p_date)`、`research_report_dates(p_offset)`、`research_archive(p_offset, p_query, p_category)`。它們都是 `SECURITY INVOKER`，所以權限完全由上述 grant 與 RLS 決定；不在讀者名單的帳號呼叫時只會得到 false、null 或空陣列。`anon` 對這四個函式與 `ai_research` schema 都沒有權限。`ai_research` 不需要加入 Data API 的 exposed schemas。歷史紀錄的 `research_archive` 以「某期的某個編號」為一張卡，合併的多個來源放在同一張卡的 `sources` 中。
- 日期晚於今天（台北時間）的期數不會出現在最新摘要與日期列表中。歷史 RPC 每次最多回傳 51 筆（顯示 50 筆，多的一筆用來判斷是否還有下一頁），搜尋字串只取前 200 字並以 `strpos` 做不分大小寫的字面比對，`%`、`_` 不是萬用字元。
- 新增或移除讀者只能由管理員直接修改 `ai_research.readers`。

### 不可信內容的渲染

本期目錄取自已渲染標題的純文字，使用本頁產生的章節序號，隨摘要一起清除。摘要內容由排程從網頁整理而來，視為不可信資料。`render.js` 只用 `createElement` 與文字節點建立 DOM，不解析 HTML，因此內容中的 `<script>`、`<img onerror>` 等都只會顯示為文字。支援的 Markdown 子集：標題、段落、項目與編號清單、引言、程式碼區塊、分隔線、簡單表格、粗體、斜體、行內程式碼、`[文字](https://…)` 與裸露的 https 網址。連結只接受不含帳密的 `https:` 網址，其他（`javascript:`、`data:`、`http:`）一律顯示為文字，外部連結加上 `rel="noopener noreferrer"`。`tests/js/research.test.js` 以沒有 HTML 解析器的假 DOM 驗證這些規則。

有結構化內容（`content`）的期數不走 Markdown：`renderIssue` 把研究、應用、發布與來源限制各做成可收合的區塊，每區的項目是一列可左右滑動的字卡（scroll-snap，加上前後按鈕與方向鍵，列高跟著目前這張卡），原文連結收在每張卡的「原文（n）」裡，點了才展開；主題覆蓋檢核與廠商查核也預設收起。歷史紀錄卡片的多個來源同樣收在「原文」裡。沒有 `content` 的舊期數照原 Markdown 顯示。

### 登入狀態

研究頁建立自己的 supabase-js client，與單字本共用瀏覽器中同一份 session，所以在任一頁登入或登出都會反映到另一頁。換帳號、登出或權限變更時，頁面清空內容並以版本號丟棄過期的回應；回到分頁時（每分鐘最多一次）重新確認 `research_access()`，權限被撤銷就清空畫面，仍有權限則保留已載入的分頁與搜尋結果。離線且 session 過期時顯示離線說明，而不是要求輸入密碼。

### 維護注意事項

- 修改摘要 prompt：先改 `schedule/ai-research.md`，合併後手動套用到 Hermes webmaster 的排程設定。issue 的欄位須與 `issue_problems` 一致。
- 變更 `ai_research` 結構或 RPC：新增 migration 並補 `tests/db/research.test.sql`，不要修改已套用的 migration。新增 RPC 時記得 `revoke ... from public, anon, authenticated, service_role` 再只 grant 給 `authenticated`，因為 Supabase 預設會把 `public` schema 中新函式的執行權給所有角色。
- 新增 `research/` 檔案時要加進 `sw.js` 的 `SHELL`（`tests/js/research.test.js` 會檢查），並更新 `VERSION`。
- `supabase/data/ai_research_claude_archive.sql` 是已在正式環境執行過的一次性匯入，重跑時會略過已存在的日期。
