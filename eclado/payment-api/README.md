# ECLADO Payment API（永豐豐收款 / QPay 代理）

部署於 **Vultr**（`pay.ecladotaiwan.com`，主機 IP `202.182.120.159`），用 PM2 常駐。
這是唯一持有豐收款金鑰、唯一對豐收款 API 溝通的服務（正式環境只有它的固定 IP 在白名單內）。

## 職責

- `POST /api/sinopac/create-payment` — 呼叫豐收款 `OrderCreate` 建立付款（信用卡/ATM/Apple…）。
  信用卡預設 `AutoBilling=Y`（自動請款）；BackendURL 一律強制指向本服務。
- `GET|POST /return` — 信用卡(含行動支付)付款結果的同步回拋。用 PayToken 向豐收款
  `OrderPayQuery` 確認後，標記訂單已付款，再導回前台 `/payment-result`。返回網址只帶
  訂單編號、非權威的結果提示，以及綁定該訂單的 10 分鐘短效結果憑證，不會把
  PayToken 暴露給瀏覽器；前端即使換分頁，也能用短效憑證輪詢權威狀態。
- `POST /api/sinopac/notify` — 各付款方式的非同步通知（BackendURL）。確認後標記已付款。
- `POST /api/sinopac/query-payment` — `OrderQuery` 查詢。
- `POST /api/sinopac/retry-payment` — 信用卡／行動支付失敗後保留原網站訂單，建立新的
  永豐付款嘗試與短效結果憑證；ATM 不使用此流程。
- `POST /api/orders/payment-instructions` — 驗證會員身分與訂單所有權後，恢復原付款資訊。
- `POST /api/orders/member-payment-summaries` — 只回傳登入會員本人訂單的最小付款摘要，供會員訂單顯示付款狀態與判斷是否可重新付款，
  供會員訂單列表安全顯示「重新付款」入口。
- `POST /api/orders/guest-lookup` — 以短查詢碼與結帳手機查詢訪客訂單，成功後簽發短效憑證。
- `POST /api/orders/guest-details` — 以短效訪客憑證更新該筆訂單、付款與物流狀態；不再次傳送手機號碼。
- `POST /api/orders/expire-overdue` — 清理逾期未付款訂單；必須帶正確的 `X-Cleanup-Key`。
- `POST /api/orders/retry-payment-notifications` — 重送已付款但 LINE／Email 尚未成功的通知；
  必須帶正確的 `X-Cleanup-Key`，建議由 cron 每小時呼叫。

確認付款成功後，會轉發 `{OrderNo, Status:'S'}` 給 Vercel 端
（`ecladotaiwan.com/api/sinopac/notify`）負責標記 paid + 寄送 LINE／Email，
本服務再補寫一次 paid 作為保險。詳見整體架構說明。

正式啟用通知重試前，必須先在 Supabase SQL Editor 執行
`supabase-payment-notification-reliability.sql`。它會新增通知送達狀態、原子 claim／complete
RPC 與重試索引；既有已付款訂單會標記為歷史已處理，避免部署時大量重寄舊通知。

訂單讀取與狀態更新一律使用 Vultr 端的 `SUPABASE_SERVICE_ROLE_KEY`；
瀏覽器公開的 anon key 不具備訂單存取權，也不應提供給本服務作為後端權限。
建立或查詢付款時必須帶上權威訂單 RPC 回傳的一次性 `paymentToken`。

`ORDER_CLEANUP_KEY` 是必填環境變數。未設定時服務會拒絕啟動，清理端點也不會執行。
`PAYMENT_NOTIFY_SECRET` 同樣為必填，Vultr 轉發付款完成通知時會以
`X-ECLADO-Payment-Secret` header 傳給 Vercel；Vercel 只接受密鑰完全一致的請求。
`GUEST_LOOKUP_SECRET` 也是必填且應使用另一組獨立隨機值；訪客手機只在伺服器端比對，
不會寫入瀏覽器。訪客付款單建立成功後，Payment API 會以 `PAYMENT_NOTIFY_SECRET`
呼叫 Vercel 的訂單信 API，寄出短查詢碼與查詢連結。
逾期判斷以 Supabase 訂單的 `payment_due_at` 為唯一依據；新訂單預設為建立後 48 小時。
建立永豐 ATM 付款單時，`ExpireDate`／`ExpireTime` 同樣由 `payment_due_at` 轉換，不接受前端自訂期限。
資料庫只保存 token hash，且會原子鎖定建單流程，避免同一訂單重複建立付款單。
`order_payment_instructions.payment_state` 會另外保存最後一次查詢到的付款狀態；
信用卡／行動支付尚未成功時維持 `unpaid`，不會誤標成「轉帳待確認」。
每次重新付款會寫入 `order_payment_attempts`，並使用獨立的永豐訂單號；即使舊付款頁
較晚回傳，也能追溯到原網站訂單，且舊失敗通知不會覆蓋目前的付款嘗試。

## 付款狀態判定（豐收款 PayStatus，規格書 §10.2）

`isPaidLike` 認定為「已付款」：`1C300`(已授權未請款)、`1C400`(請款完成)、
`1A400`(ATM付款完成)、`1M400`(行動支付付款完成) 等（樣式 `1[A-Z](300|400)`）。
注意 `1C200`=待付款、`1C250`=逾期，**不算**已付款。

## 本機開發 / 測試

```bash
cd payment-api
npm install
cp .env.example .env   # 填入實際金鑰（不提交）
npm start              # 本機啟動
npm test               # 跑單元測試（node --test）
```

正式豐收款整合測試不再自行偽造金額或訂單。先由網站建立兩張全新、可拋棄的權威訂單，
再分別設定 `PAYMENT_INTEGRATION_ATM_ORDER_NO`／`PAYMENT_INTEGRATION_ATM_TOKEN` 與
`PAYMENT_INTEGRATION_CARD_ORDER_NO`／`PAYMENT_INTEGRATION_CARD_TOKEN`，最後以
`RUN_PAYMENT_INTEGRATION=1` 執行整合測試。每組 token 只能用於原本那張訂單。

## 商城付款核對與例外續付

商城相關 SQL 依序套用 `supabase-storefront-payment-recovery.sql`、`supabase-storefront-payment-settlement.sql`、`supabase-storefront-payment-followup.sql`、`supabase-storefront-payment-exception.sql`。測試環境須使用隔離的資料庫、永豐測試商戶和郵件接收端點。

網站排程 `/api/review-storefront-payments` 每五分鐘呼叫付款服務。網站端設定 `STOREFRONT_REVIEW_PAYMENT_ORIGIN`、`ORDER_CLEANUP_KEY` 及 `CRON_SECRET`，付款服務使用相同 `ORDER_CLEANUP_KEY`，並設定 `STOREFRONT_ORIGIN` 和 `STOREFRONT_REVIEW_EMAIL_URL`。排程省略付款服務網址時不會發送請求。顧客提出核對後，確認原付款單已終止且原訂單仍在付款期限內時，會排入續付通知。銀行回查採退避並最多追蹤三天，超過時限保留原付款單供人工核對。

`STOREFRONT_EXCEPTION_RETRY_METHODS` 是逐方式開啟例外續付的設定，接受 `card,apple,google,atm`。啟用前先驗證該商戶及付款方式的退款能力。信用卡與行動支付可由財務在豐收款後台申請，ATM 透過已開通的豐收款退款 API 辦理。ECLADO 在訂單詳情標示已確認的重複付款，並讓財務在多收款項所屬訂單登記退款單號及結果。原本用於履約的收款與多收款項各自保留銀行紀錄供對帳。排程核對銀行退款單號與金額後，在訂單詳情更新退款結果。ATM 的 `2A260` 顯示為退款失敗、返還中，仍繼續查詢。ATM 若收到整筆交易的 `2A260` 或 `2A290` 且缺少可配對的退款明細，訂單詳情提示財務查核，並保留已登記的退款狀態。該後台表單本身不發動銀行退款。

## 正式發布

依使用者2026-10-19決策，付款API沿用主機管理，不使用GitHub Actions部署。依 [主機更新與回復紀錄](HOST-DEPLOYMENT.md) 先備份、驗證候選，再更新配套程式與模組並重啟原PM2應用。現有 `.env` 與依賴須獨立保留，不能只複製server.js而漏掉其require模組。GitHub發布工具為未採用提案，不是正式部署前置條件。
