# 待部署項目

## 購物金入帳通知

1. 在購物金帳本、購物金效期與課程報名 migrations 之後套用 `supabase-shopping-credit-notifications.sql`。從套用後的新發放開始排入通知。
2. 部署更新後的前台及既有 reward worker 的 `scripts/reward-worker-host.cjs`、`api/reward-notification-worker.js` 和 `api/_reward-notification-delivery.js`，再於 worker 開啟 `SHOPPING_CREDIT_NOTIFICATIONS_ENABLED=true`。沿用原有 LINE、Resend 憑證和 dispatch timer。
3. 在測試環境核對後台發放、課後回饋及合併出貨退款。LINE 成功受理後即完成通知。未綁定或 LINE 首次明確拒絕時走 Email。送達狀態未確認時沿用同一發送識別重試，避免重複通知。

## 專業會員免運門檻調整為 NT$10,000

在同一次發布中，先執行 `supabase-professional-free-shipping-threshold.sql`，接著部署對應的前端。重建環境時，將此 migration 排在既有計價、合併出貨、後台代建單與訂單明細的 migrations 之後。

驗證美容師、師資和經銷商折扣後商品小計 NT$9,999 時運費為 NT$120，滿 NT$10,000 時免運。合併出貨批次在後續訂單狀態變動時依新門檻判斷是否退回首單運費。Migration 本身只修改規則，既有訂單及購物金紀錄保留原值。

## 專業資格年度續約與季度結算通知

目前狀態：正式資料庫 SQL 已由管理者執行；程式、前端與 API 待部署。

部署順序：

1. 確認 private Storage bucket `professional-renewal-evidence` 已建立，且不是 public bucket。
2. 部署前端、後台與 `/api/professional-quarterly-notices` 排程。
3. 以師資／經銷帳號驗證會員專區的續約與獎狀上傳；以管理員驗證結算與審核。

部署後驗證：

1. 只有 10/1–12/31 可送出下一年度續約，且同年度不可重複送出或撤回。
2. A 條件依有效天數比例計算；年度路徑仍要求每個有效季度不得零進貨。
3. 品牌專班獎狀圖片只能透過短效 signed URL 查看，待審核數量僅作暫估。
4. 採計期滿後由管理員逐人結算，已申請者結算後進入待審核，未申請者由管理員另行判定。
5. 核准／拒絕後 LINE 優先、Email 備援；通知失敗不回滾審核結果。
6. 季度通知於季初建立不可變快照，失敗會重試，重複排程不會重複建立同一版本。
7. 採購通知由排程依採計段寄送。續約結果在管理員核准或拒絕後寄送，兩者各自觸發。

Migration：`supabase-professional-renewals.sql`

### 品牌專班獎狀登錄

先在既有續約 SQL 後套用 `supabase-professional-renewals-award-entry.sql`，再部署新版前台與後台。以師資或經銷會員確認能送出無編號、結業日期跨到下一年的獎狀，並核對資料依結業日期的年份歸檔。過往年度的補件仍需開放窗口。

### 2026/10/01 起續約採計期間

2026/12/30 已套用正式資料庫。增量 SQL 為 `supabase-professional-renewal-periods.sql`，須接在逐人結算、續約送出修正、獎狀登錄及經銷合約 migrations 之後。

- 同一資料庫連線先用 `SET app.professional_renewal_hold_member_id = '<核對後的會員 UUID>'` 帶入 CY 亞婷的會員 ID，再執行增量 SQL。範例中的 UUID 應於目標環境核對，SQL 會檢查該會員仍是師資，且現行資格紀錄為 2026/09/22 起、沒有結束日。交易會登記個別採計期 2025/12/27–2026/12/28（含）及人工保留，正式資格歷程與身分維持原值。以 12/27 往後每三個月切段，末段為 2026/09/27–2026/12/28，最後兩天的採購併入第四段，門檻維持 NT$30,000。人工保留期間暫停 CY 亞婷第四段自動採購通知。排程會略過該段的新通知、待寄與重試紀錄。指向其他會員或遇到舊制已結算案件時，需先核對衝突再切換。
- 2027 續約批次的標準採計期為 2026/10/01–2027/09/30（含）。沿用已送出申請的 ID、送件時間與狀態。新制申請窗口為該採計期最後三個月，期滿後由管理員逐人處理。
- 原申請師資的師資／經銷資格歷程及日期保留原紀錄，採計期仍為 2026/10/01–2027/09/30（含），依週期內實際有效資格天數計算。其餘已核對實際在 10/01 生效、但登記較晚的 7 位師資，已於 2026/12/30 更正為 2026/10/01，並留存各筆起日異動的稽核紀錄。
- 獎狀依結業日落入續約期間，已核准學員依既有規則去重。補件依個別續約期間開放。前台、會員後台、續約進度共用同一套採購日期段。通知沿用每日排程和版本控制，依各段結束日生成，並列出實際日期與續約期間。
- 線下補登沿用自然季的歸屬與編輯流程。YC 的 NT$100,000 保留在 2026 Q3 歷史補登，新週期的採計金額排除該筆。
- 本機可用 `PGLITE_MODULE=<PGlite index.cjs>` 執行 `node --test tests/integration/professional-renewal-periods-db.test.cjs`。確認日期與補件、會員身分及經銷折扣延續後，同批發布前後台與通知 API。

## 師資／經銷季度改為自然季

目前狀態：正式資料庫 SQL 已由管理者執行；程式碼待部署。

部署順序：

1. 已執行 `supabase-professional-sales-calendar-quarters.sql`。
2. 確認既有線下補登已映射到自然季。
3. 再部署前端程式。

Migration 保留舊版補登 RPC，因此先執行 SQL 不會讓當下正式前端失效；新版前端會改用
`save_professional_sales_adjustment_v2`。

部署後驗證：

1. 9 月生效資格顯示為 `2026 Q3（部分季度）`，期間結束於 9/30。
2. 10 月生效資格顯示為 `2026 Q4（部分季度）`，期間從實際資格日起算。
3. 線上訂單依 `paid_at` 自動歸入自然季，且不計資格生效日前訂單。
4. 後台線下補登可新增、編輯與清空，會員前台同步顯示合計。
5. 修改資格起始日不會讓既有補登失去對應季度。

Migration：`supabase-professional-sales-calendar-quarters.sql`

## 專業會員追加訂單／合併出貨

目前狀態：正式資料庫 SQL 已由管理者執行；程式碼待部署。

注意：SQL 已替換正式計價函式並啟用訂單 trigger，正式站目前是新資料庫邏輯搭配舊前端，請盡快部署同一批程式碼。

部署後驗證：

1. 驗證一般會員結帳不受影響。
2. 驗證專業會員首單付款後取得追加資格。
3. 驗證追加單未重複收運費、低於 NT$5,000 仍可成立。
4. 驗證群組累計滿 NT$15,000 時首單運費只退回一次。
5. 驗證進入備貨後群組鎖定，但鎖定前已建立的未付款追加單仍可付款。
6. 驗證後台群組資訊與取消後人工審查警示。

Migration：`supabase-professional-shipping-groups.sql`

上線後補的兩支修正（皆已於正式資料庫執行，重建環境時要接在主 migration 之後）：

1. `supabase-professional-shipping-groups-role-fix.sql`：`get_my_appendable_shipping_group`
   內的變數名稱與保留字 `current_role` 相撞，導致身分檢查永遠不成立、一律回傳 null。
2. `supabase-professional-shipping-groups-legacy-quote-fix.sql`：底層
   `quote_order_pricing_internal_20260916` 仍有舊的專業會員最低金額檢查，會在 v2
   判斷追加單資格前就擋下建單。改為會員有可追加批次時豁免。

## 歷史訂單補登

目前狀態：程式與 migration 已完成；正式資料庫 SQL 已由管理者執行。

部署後驗證：

1. 使用有 `orders.write` 權限的後台帳號，從會員詳情補登一筆歷史訂單。
2. 驗證該筆訂單顯示於會員訂單紀錄與後台訂單列表。
3. 驗證不改變現有庫存、會員累計消費、營業額及熱門商品。

Migration：`supabase-historical-orders.sql`
