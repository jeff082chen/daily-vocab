# 每日英文單字本

每天由排程加入 5 個以新聞為情境的進階單字，並以間隔重複安排複習。

- 網頁：GitHub Pages 靜態頁面（`index.html`）
- 資料：Supabase（`words`、`days`、`clinics` 資料表），以 Row Level Security 限制只有擁有者帳號能讀取與評分
- 頁面中的 Supabase publishable key 是設計上可公開的金鑰，資料存取由 RLS 控制

## 排程任務

每天 06:51（台北時間）由 Claude 的排程任務「每日英文單字學習（Supabase）」執行：選 5 個新單字、寫入 Supabase、週日製作頑固字特訓教材，並推播通知。

完整指示存於 [`schedule/prompt.md`](schedule/prompt.md)。這個檔案是排程設定的副本，修改排程時兩邊要一起更新。
