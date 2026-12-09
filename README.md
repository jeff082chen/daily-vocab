# 每日英文單字本

每天由排程加入 5 個以新聞為情境的進階單字，並以間隔重複安排複習。

- 網頁：GitHub Pages 靜態頁面（`index.html` 與 `js/` 中的 ES modules，不需要 build），可安裝成 PWA，離線時也能複習，評分在連線後同步
- 資料：Supabase。單字教材所有人共用，評分紀錄與複習進度每人獨立，由 Row Level Security 隔離；複習排程以 FSRS-6 在資料庫內計算
- 帳號採邀請制，頁面中的 Supabase publishable key 是設計上可公開的金鑰
- 需求：[`docs/requirements.md`](docs/requirements.md)；架構：[`docs/architecture.md`](docs/architecture.md)

## 開發與測試

```
npm install          # 只用於測試（ts-fsrs 參考實作）
npm test             # 前端邏輯單元測試
npm run test:db      # 資料庫測試，需要本機 Postgres 與 superuser（PGHOST、PGUSER 等環境變數）
pip install -r scripts/requirements-fsrs.txt && python -m unittest discover tests/py   # 參數擬合程式
```

資料庫變更一律新增 `supabase/migrations/` 下的 migration 檔，並補上 `tests/db/` 的測試。

## 排程任務

每天 06:51（台北時間）由 Claude 的排程任務「每日英文單字學習（Supabase）」執行：選 5 個新單字、透過資料庫函式寫入 Supabase、補齊使用者自己加的字、製作頑固字特訓教材，並推播通知。

完整指示存於 [`schedule/prompt.md`](schedule/prompt.md)，這是唯一的正式版本：修改時先改 repo，合併後再同步到排程設定。

每月 1 日 03:17（台北時間）另有排程「每月 FSRS 個人參數擬合」，為評分紀錄達 400 筆的使用者擬合個人參數，指示在 [`schedule/optimizer.md`](schedule/optimizer.md)。
