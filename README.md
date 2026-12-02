# 每日英文單字本

每天由排程加入 5 個以新聞為情境的進階單字，並以間隔重複安排複習。

- 網頁：GitHub Pages 靜態頁面（`index.html`）
- 資料：Supabase（`words`、`days`、`clinics` 資料表），以 Row Level Security 限制只有擁有者帳號能讀取與評分
- 頁面中的 Supabase publishable key 是設計上可公開的金鑰，資料存取由 RLS 控制
