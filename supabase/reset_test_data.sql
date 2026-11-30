-- =====================================================================
-- 清除測試資料（正式上線前執行一次；不是資料庫更新，平常不要執行）
--
-- 會清掉：所有申請單、逐筆品項、簽核紀錄、LINE 通知紀錄、登入碼、畫面錯誤紀錄、單號流水號
--         （下一張單號會從 001 重新開始）
-- 會保留：帳號與角色、部門與部門主管、產品主檔
--
-- 執行方式：在 Supabase SQL Editor 貼上全部內容執行。
--   - 整份在同一個交易裡，任何一步失敗就全部不算，不會清一半。
--   - 執行前建議先到 Database → Backups 確認有最近的備份。
--   - 清掉的資料無法復原。
-- =====================================================================

begin;

delete from public.notifications;
delete from public.request_events;
delete from public.request_items;
delete from public.requests;
delete from public.doc_counters;
delete from public.login_codes;
delete from public.login_code_failures;
delete from public.client_errors;

commit;

-- 清除後的筆數（申請相關應該都是 0；帳號、部門、產品保留）
select '申請單' as 項目, count(*) as 筆數 from public.requests
union all select '逐筆品項', count(*) from public.request_items
union all select '簽核紀錄', count(*) from public.request_events
union all select 'LINE 通知紀錄', count(*) from public.notifications
union all select '登入碼', count(*) from public.login_codes
union all select '畫面錯誤紀錄', count(*) from public.client_errors
union all select '帳號（保留）', count(*) from public.profiles
union all select '部門（保留）', count(*) from public.departments
union all select '產品主檔（保留）', count(*) from public.products;
