# research｜僅供另行選定的 Supabase 環境
必須先由操作人私下指定並核對目標專案與帳戶；用 Supabase connector execute_sql，禁止改權限、使用管理密鑰、改連本機或跨環境重試。
agent=chatgpt-3d。普通排程禁止升級。手動升級限定：例外僅限使用者明確要求把既有兩類的當期報告升級為三類並重跑：沿用原 window_start/end、保留所有舊項內容、分類、連結與原 note（可重排 rank），重查整段期間，若有新發布則另建 agent 為 chatgpt-3d-upgrade 的 run，合併後呼叫同一 save_report。
