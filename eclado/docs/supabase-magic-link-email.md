# 會員啟用信

適用於 TEST Supabase Authentication → Email → Templates → Magic Link。

主旨：ECLADO｜會員啟用信

內容：同目錄 `supabase-magic-link-email.html` 全文。

TEST 的 Magic Link 與 Confirm sign up 都使用此中文品牌內容（尚未驗證的新帳號透過 OTP 會走 Confirm sign up）；Reset password 保留原設定。
此模板共用於該專案的啟用／免密碼登入信；使用 ConfirmationURL 原值，保留伺服器產生的驗證憑證及課程返回路徑，不自行拼接 token。

2026-12-08 文案調整：前台與信件對客人統一稱為「會員啟用信」，信件按鈕為「開啟會員帳戶」。新會員設定密碼、既有會員直接登入及 LINE 返回流程維持不變。依使用者授權，正式專案 `ilvdvlkdpntwmaijncaz` 的 Confirm sign up 與 Magic Link 已更新此版 HTML 及主旨，兩份皆重新載入並核對保存內容與本機範本一致，保留兩處 `ConfirmationURL`。TEST 託管模板未變更。單純推送程式不會更新託管模板。

目前 Email 邀請報名建立無密碼帳號；付款後，新會員點擊一次性登入信前往設定密碼頁，成功後保留驗證後的登入工作階段並返回原課程，不再登出。僅新建立的邀請帳號由伺服器寫入 app_metadata.course_invitation_signup；只有這類帳號且尚無密碼／LINE 綁定才進入設定頁，包含已點過啟用信但中途離開的情況。既有會員及 LINE 帳號維持直接返回課程，不強迫重設密碼。需搭配 supabase-course-activation-password.sql。

2026-12-07 已在正式 Supabase 套用五份邀請報名 SQL，並更新 Confirm sign up 與 Magic Link 的中文主旨及品牌內容；重新載入後已核對保存結果。單純推送程式不會更新託管模板。

TEST 已新增允許返回 `http://localhost:3000/reset-password**`，保留原本 LINE 及課程登入回跳設定。正式發布時僅允許正式站相同的密碼設定路徑，需另外核對。

頁面沿用 ResetPasswordPage 的登入視覺、輸入框與顯示密碼圖示。僅含有效 course_activation UUID 的首次設定流程在成功後保留登入並返回課程；一般忘記密碼維持更新後重新登入。背景刷新不改變同會員的頁面 key；帳號切換會清空首次設定表單。

補強：舊啟用信若仍回到 /login?course_activation，前台透過 get_my_course_password_setup 查詢本人伺服器狀態；新邀請帳號尚無密碼時先進入設定頁，已設定或 LINE 帳號直接回課程。無法查詢時保留錯誤提示，不直接略過。

## 正式發布配置

- 沿用既有付款主機更新方式，不啟用歷史提案的 GitHub `payment-production` 部署流程。付款 API 仍位於 `/opt/eclado-payment-api`，保留原銀行與 Supabase 金鑰。
- 補送排程使用獨立的 `/opt/eclado-course-activation/runtime`，只安裝 `course-activation-worker.cjs` 與 `course-invitations.cjs`。服務帳號為 `eclado-course-activation`，獨立設定檔為 `/etc/eclado-course-activation/worker.env`（root 與服務群組可讀，0640），不含銀行金鑰。
- SQL 順序為 `supabase-course-participant-full-name.sql`、`supabase-course-invitations.sql`、`supabase-course-invitation-records.sql`、`supabase-course-activation-password.sql`、`supabase-course-activation-retries.sql`。正式套用時以單一交易執行，並確認 RLS 開啟、客戶端無資料表及伺服器建單函式的直接權限。
- 安裝後先以服務身分執行 `check`（不連線），網站版本就緒後才啟用 timer。既有 reward dispatch／reconcile 排程維持原設定。

## 補送與發布準備（本機／TEST 開發時點紀錄）

- 原四份 SQL 之後再套用 `supabase-course-activation-retries.sql`。新版服務依賴 `complete_course_activation_attempt`，需先套 SQL，再更新付款服務，不能只推前台。
- 發布包與白名單已加入 `course-invitations.cjs`、`course-activation-worker.cjs`。驗證包含缺檔攔截、健康檢查失敗回復及真正解壓後啟動；未上傳遠端。
- `ops/course-activation-worker` 的 service／timer／env 是待核准安裝範本。需另建同名服務帳號、設定只讀程式權限與獨立環境檔（0640），核對 project ref、Supabase URL／伺服器金鑰與前台 origin。先執行 `node course-activation-worker.cjs check`，核准後才啟用 timer。
- `COURSE_ACTIVATION_WORKER_ENABLED` 預設 false；check 不連線。worker 不載入付款主機 `.env` 或銀行金鑰，每輪最多 5 封，timer 每 60 秒執行。Mac 本機以相同 runner 驗證，沒有安裝 Linux systemd。
- 已付款且未寄出的 waiting／pending 可補送；未付款、已寄出不寄。429／明確限流拒絕最多總共 5 次，間隔 1／5／15／60 分鐘。永久拒絕或設定錯誤停止；5xx、網路逾時、過期 lease 為 unknown，不自動重寄。
- 終止 failed 經人工審查後，可由受信任伺服器呼叫 `requeue_failed_course_activation(order_id, reason)`；reason 限 configuration_fixed／recipient_corrected／retry_limit_reviewed。保留先前次數、結果及原因。sent、unknown、sending、未付款及尚在自動重試的工作不能重排；沒有新增公開重寄按鈕。
- unknown 必須先向寄信服務核實，不可直接重設。寄出後、補記錄前中斷也會進入 unknown；不宣稱能保證外部寄信恰好一次。
- TEST 使用獨立可清除佇列與模擬 SMTP，驗證補送、等待間隔、併發防重、上限、人工重排、永久拒絕、未知結果及舊 lease；不寄給既有會員，測試訂單與佇列於結束後清除。
