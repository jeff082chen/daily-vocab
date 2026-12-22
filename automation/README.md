# 版本化指示與手動部署

本目錄沒有 watcher、定時同步、git hook 或自動套用。`jobs.json` 是 Asia/Taipei 觸發時間、模型、交付、腳本與檔案組合的正本。Job key：daily, research, fsrs。在 repo 根目錄執行：

```sh
python3 automation/check.py                        # 不連線，檢查規格與組合
python3 automation/render.py daily local             # 只輸出本機完整指示
python3 automation/render.py daily supabase          # 替代環境，只預覽，不執行
python3 automation/verify_live.py                  # 此 Mac 唯讀比對部署與排程，列出 ID
```

- `rules` 描述目的、資料契約、驗收；`adapters/postgres` 共用 PostgreSQL 操作；`local-postgres` 選本機角色，`supabase` 選雲端連接器。只選一個，失敗不切換。除非已停掉原寫入器並核對目標帳戶，不要啟用另一環境。
- `runner.md` 是本機 AI 排程共同限制。個人識別碼、密鑰、備份、營運輸出不得入庫。角色 SQL 只供新環境安裝參考；更新指示不要重新套用角色。
- 修改後先看 Git 差異、執行測試及渲染預覽。手動備份對應 Job 的原 prompt 與腳本到 repo 外的私人目錄。關閉中的任務不應自行重新啟用。
- 只改 AI 指示時，從 `verify_live.py` 找到對應 ID，於 Hermes 編輯原任務，將 prompt **整段替換**為 render 輸出。也可手動執行以下命令（已核對 ID 後再填入，不建立新任務）：

```sh
id='填入對應任務ID'
text=$(python3 automation/render.py daily local) && test -n "$text" && hermes -p webmaster cron edit "$id" --prompt "$text"
python3 automation/verify_live.py
```

時間、模型及投遞變更要另外在 Hermes 同一任務手動修改；不要直接改 jobs.json 執行庫。`MATCH` 表示部署與正本相同，不等於業務任務已跑成功。若失敗，從先前版本重新 render、回填 prompt，並還原有變動的腳本。不要覆蓋整份排程狀態或資料庫。

## Daily Vocab 特例

- `daily` 保留舊檔名 `schedule/chatgpt-daily.md` 以維持連結。模板與 `schedule/prompt.md` 一起渲染；不要再附遠端 main 或自訂 SQL。
- `research` 的本機轉接層只透過 `automation/adapters/local-postgres/research_save.py` 存取資料庫（在 repo 工作目錄執行，不需另外複製）。Inbox 通知中的網頁連結預設為 `http://127.0.0.1:8081/daily-vocab/`；要改成手機可開的私人網址，在 Mac 上寫入 `~/.local/share/webmaster/research-site.txt`（一行網址，不入庫）。
- `daily` 使用 Opus 5.5 medium，`fsrs` 使用 Sonnet 5.5 medium，手動同步時需依 jobs.json 個別設定 `--model`、`--provider`、`--reasoning-effort`。`research` 使用 GPT-6.3-astra High（Codex OAuth），手動同步時另執行 `hermes -p webmaster cron edit "$id" --model gpt-6.3-astra --provider openai-codex --reasoning-effort high`（`$id` 必須是 research 的 ID）。每日檢查上次成功的 window_end，滿三日才喚醒；`adapters/local-postgres/research-due.sh` 另行手動複製至 `~/.hermes/profiles/webmaster/scripts/`。指示也二次檢查日期。
- `fsrs` 必須先確認正式程式、測試及依賴與本地 HEAD 一致。`~/.local/share/webmaster/envs/fsrs/bin/python -B -m unittest discover tests/py`。`node --test tests/js/*.test.*` 測前端邏輯。 由 Fit Log `automation/recovery/setup-envs.sh` 建置固定版本環境，不依賴 uv 快取。
