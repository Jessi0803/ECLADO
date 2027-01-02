# 專業課程正式環境 SQL 順序

以下順序已在隔離的 PGlite 資料庫完整執行。正式執行前，確認既有後台權限、會員角色與購物金帳本已安裝。先核對正式環境現有的表和函式再執行，部分檔案包含非冪等的建表、欄位或函式定義。

1. `supabase-courses-foundation.sql`：課程、會議、圖片儲存及公開與後台查詢。
2. `supabase-course-listing-details.sql`：新增授課講師和課程概述，更新公開查詢與儲存函式。
3. `supabase-course-description-images.sql`：擴充公開課程介紹圖片的讀取規則。
4. `supabase-course-registration.sql`：訂單、參加者、付款嘗試及人工案件。
5. `supabase-course-payments.sql`：付款方式、付款連結及銀行入帳確認。
6. `supabase-course-income.sql`：人工退款登記與課程收入摘要。
7. `supabase-course-notifications.sql`：課程通知佇列與後台統計。
8. `supabase-course-shopping-credit.sql`：課後購物金發放與重複發放防護。

Preview 付款測試須使用隔離的付款服務、測試 Supabase 和永豐測試設定。前台使用 `VITE_PAYMENT_MODE=mock` 及明確的 `VITE_PAYMENT_API_URL`，付款服務設定自己的 `PAYMENT_PUBLIC_URL`，並以 `COURSE_STOREFRONT_ORIGIN` 指向 Preview 網址，以便跨來源請求和付款後返回。

正式上線時，課程付款模組須隨付款服務部署，並驗證課程建立、返回及銀行回呼路由。通知與購物金跟隨現有 reward dispatch timer。部署更新後的 worker 並安裝第 7、8 份 SQL，再按需啟用 `COURSE_NOTIFICATIONS_ENABLED` 與 `COURSE_SHOPPING_CREDIT_ENABLED`，並確認送信和 LINE 設定。

課後手動通知須先更新既有通知 worker 的 `_course-notice.js`、`_course-notice-content.mjs`、`_reward-notification-delivery.js` 與 `_email-template.js`，再套用 `supabase-course-after-class-notifications.sql`。此 SQL 須接在 `supabase-course-payment-reminders.sql` 之後，支援舊版四參數的通知請求。最後發布後台，核對預覽、自訂標題、付款狀態分組、權限及發送紀錄。手動選取未付款報名時，預覽和通知會移除這批訊息中的 Zoom 連結。

課後通知圖片功能先發布更新後的通知 worker（包含 `scripts/reward-worker-host.cjs`），再套用 `supabase-course-after-class-notice-images.sql`，最後發布後台。私有儲存空間供 worker 讀取。Email 將圖片嵌入信件內文，LINE 使用有效期 30 天的簽名網址載入圖片。正式驗收請用指定測試收件者確認兩個管道的圖文呈現。

課程管理列表的人數統計須先套用 `supabase-course-admin-enrollment-counts.sql`，再發布後台。此 SQL 接在 `supabase-course-notifications.sql` 與 `supabase-course-enrollment-retention.sql` 之後。

經銷商課程報名與專屬邀請須先套用 `supabase-course-distributor-registration.sql`，再發布前端。此 SQL 接在 `supabase-course-participant-full-name.sql`、`supabase-course-invitation-records.sql` 及 `supabase-course-coupon-enrollment.sql` 之後。經銷商本人可免費報名，也可手填多人名單並付款。學生綁定及免費權益限師資使用。課程結束後，已付款且報名有效的代報名額依實付金額向付款的師資或經銷商發放購物金。

報名名單的付款方式須先套用 `supabase-course-admin-roster-paid-method.sql`，再發布後台。此 SQL 接在 `supabase-course-guest-payment-drafts.sql` 及 `supabase-course-distributor-registration.sql` 之後。
