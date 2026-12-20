# fsrs｜僅供另行選定的 Supabase 環境
必須先由操作人私下指定並核對目標專案與帳戶；用 Supabase connector execute_sql，禁止改權限、使用管理密鑰、改連本機或跨環境重試。
2. 有合資格使用者時，以 GitHub connector 解析 main 的 commit SHA，固定同一 SHA 取得 repository 正式擬合程式 scripts/fit_fsrs.py、每月排程文件及依賴規格（查看 https://github.com/jeff082chen/daily-vocab/tree/main/schedule、scripts，raw.githubusercontent.com/jeff082chen/daily-vocab/main/scripts/fit_fsrs.py，必要時用可用的 GitHub/執行環境工具下載）。僅在私有可信執行環境處理資料。
