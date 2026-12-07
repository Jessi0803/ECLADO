# 本機 LINE 邀請報名驗證

目前未部署。所有會員、課程、訂單僅使用 TEST `qqlgqasbmbicnmvnlqbr`，付款使用永豐 Sandbox。

## 必要設定

預設使用獨立的 LINE Login 測試 Channel，TEST／Preview 不會自動沿用正式 Channel。測試 Channel 可維持 Developing，測試者需有 Admin 或 Tester 權限。

2026-12-07 依使用者明確授權，共用正式 LINE Channel `2010106039`，保留正式回呼，另增下列測試回呼。只有同時設定 `LINE_TEST_USE_PRODUCTION_CHANNEL=true`、固定 TEST Supabase、localhost 前台及指定測試 HTTPS origin，才允許此本機測試例外。正式資料庫及正式金流仍禁止連接。

在不納入 Git 的 `.env.line-test.local` 設定 `LINE_LOGIN_CHANNEL_ID`、`LINE_LOGIN_CHANNEL_SECRET`。Secret 不可放入 `VITE_` 變數或聊天內容。

- LINE Callback URL：`https://cornmeal-disagree-pluck.ngrok-free.dev/api/line-callback`
- TEST Supabase Redirect URL：`http://localhost:3000/line-callback`
- 最後返回的前台：`http://localhost:3000`

本機 `scripts/local-line-login.cjs` 只監聽 loopback 4296，僅處理 LINE 登入／回呼。隔離 HTTPS bridge 僅轉送這兩條路徑與既有 Sandbox 付款回呼，不對外開放一般前台、會員查詢或付款建立 API。

完成憑證與回呼設定並啟動服務後，才將 `.env.test.local` 中的 `VITE_LINE_LOGIN_ENABLED` 設為 `true`，並將 `VITE_LINE_LOGIN_URL` 設為上述 HTTPS 網域的 `/api/line-login`，重啟本機前台。

## 必須實測

1. 從 localhost 邀請連結按 LINE 登入，保留原邀請碼。
2. 經 LINE 真實授權，回到 localhost 同一邀請頁。
3. 新使用者確認上課姓名；既有 LINE 帳號或相符且由 LINE 驗證的信箱沿用原帳號，保留會員角色與師生綁定。
4. 學生自行報名，訂單 payer 必須是該登入會員，邀請來源保留原師資／內部人員。
5. Sandbox 確認付款後，會員能看到同一筆報名，不能重複建立。

自動測試會模擬 LINE／銀行，不能代替實際授權與銀行確認。未取得真實測試 Channel、完成授權與付款前，不可宣稱已完成端到端驗證。

## 2026-12-07 真實驗收結果

- 真實 LINE 授權成功，自動返回原邀請碼與課程。
- 本次 LINE 帳號首次於 TEST 建立 consumer 會員；登出後再次真實登入，沿用同一 UID、保留角色，會員筆數不增加。
- 唯一課程訂單 `11e7e812-d29e-440a-b9a5-7c315fa01385`：NT$1,200，Sandbox 虛擬帳號收款確認為 paid，報名為 active。
- 再登入顯示已報名，可開啟同一筆原報名；邀請來源保留原師資。
- 正式回呼網址保留，TEST 已加入 localhost LINE 返回路徑。沒有部署、修改正式資料庫或正式金流。
