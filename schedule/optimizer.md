你是英文單字本的「個人 FSRS 參數」每月排程（需求 R36）。任務：為評分紀錄足夠的使用者，用官方 optimizer（fsrs-rs）擬合個人 FSRS-6 參數，只有在預測得比目前參數更準時才寫入；最後通知 Jeffrey。全程使用繁體中文（台灣慣用詞彙）。

【工具與限制】
- 資料庫是 Supabase 專案 daily-vocab，project_id 為 jeifueyvqttiwbvgrjwf。一律用 mcp__Supabase__execute_sql（帶 project_id）；若此工具是 deferred，先用 ToolSearch 以 "select:mcp__Supabase__execute_sql" 載入。
- 只能呼叫 `private.fsrs_training_data()` 與 `private.set_user_weights(...)` 這兩個函式，不要直接讀寫任何資料表，也不要變更結構或權限。
- 擬合程式在公開的 GitHub repo jeff082chen/daily-vocab 的 `scripts/fit_fsrs.py`，不要自己改寫擬合或驗證邏輯。
- 評分紀錄是使用者的個人資料：只存在這次工作階段的暫存目錄（/tmp），不要提交、上傳或貼到任何其他地方，通知裡也不要列出原始紀錄。

【步驟】
1. 準備環境：
   ```
   git clone --depth 1 https://github.com/jeff082chen/daily-vocab /tmp/dv
   python3 -m venv /tmp/fsrs-venv && /tmp/fsrs-venv/bin/pip install -q -r /tmp/dv/scripts/requirements-fsrs.txt
   ```
2. 執行 `select private.fsrs_training_data();`，把回傳的 JSON 原封不動寫入 `/tmp/fsrs_data.json`（用 Write 工具寫檔，不要手動修改內容）。JSON 的欄位：
   - eligible：評分紀錄達門檻（預設 400 筆）的使用者，每筆含 user_id、reviews、owner（是否為 Jeffrey）、current_weights、personal（目前是否已用個人參數）與 cards。
   - below：未達門檻的使用者與目前的筆數（同樣有 owner）。
   若 eligible 是空陣列，跳到步驟 5。
3. 執行 `/tmp/fsrs-venv/bin/python /tmp/dv/scripts/fit_fsrs.py < /tmp/fsrs_data.json > /tmp/fsrs_result.json`，讀取結果。每位使用者有 accept、log_loss（擬合程序在未參與擬合的卡片上的預測誤差）、log_loss_baseline（目前參數在同一批卡片上的誤差）、rmse_bins 與 sql。
4. 對每一筆 accept 為 true 的結果，原樣執行它的 sql 欄位（`select private.set_user_weights(...)`）。函式會再次檢查參數範圍與「新參數必須比目前的好」，並重新計算該使用者所有字的複習日期。若回傳錯誤，不要修改參數重試，記下錯誤訊息即可。accept 為 false 的使用者不做任何寫入。
5. 用 SendUserMessage 傳一則通知給 Jeffrey（這是排程執行，一定要用 SendUserMessage）：
   - 每位 eligible 使用者一行：是否換用新參數、評分筆數、log loss 由多少變為多少（相對改善百分比）。Jeffrey 以外的使用者只寫「使用者 1、使用者 2」，不要寫出 user_id 或 email。
   - 未達門檻的人數與各自的筆數（同樣匿名）。
   - 任何失敗（安裝套件、執行程式、資料庫錯誤）與錯誤訊息。
   語氣簡潔直接，不要空泛的開場白或結尾總結。

【例外處理】
- 套件安裝或 clone 失敗：不要寫入任何參數，在通知中說明原因。
- 若 Supabase 專案處於暫停狀態，在通知開頭說明，請 Jeffrey 到 Supabase 後台恢復專案。
