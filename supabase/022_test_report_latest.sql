-- =====================================================================
-- 022：測試報告「最新」改成逐個尺寸判斷
--   一份報告常同時測好幾個尺寸（例如 1.8×1.5＋1.8×1.2）。原本整組尺寸一樣才比新舊，
--   組合報告就算兩個尺寸都有更新的報告，仍會標「最新」。
--   改成：同架體、試驗種類、管徑、材質、樣式之下，報告裡的每個尺寸如果都有更新的報告測過，
--   就是舊版（標年份）；只要還有一個尺寸是目前最新的，就標「最新」。
--   沒有尺寸的報告照舊：規格完全相同才比新舊。手動建立（沒有試驗日期）的報告都算最新。
--
-- 執行方式：在 Supabase SQL Editor 執行一次（021 之後）。只更新判斷用的函式，不改資料。
-- =====================================================================

create or replace function public._test_report_latest()
returns table (id smallint, is_latest boolean)
language sql stable security definer set search_path = ''
as $$
  select t.id,
         case
           when t.test_date is null then true
           when cardinality(t.sizes) = 0 then
             t.spec_key is null or not exists (
               select 1 from public.test_reports o
               where o.active and o.id <> t.id and o.test_date > t.test_date and o.spec_key = t.spec_key)
           else exists (
             select 1 from unnest(t.sizes) s
             where not exists (
               select 1 from public.test_reports o
               where o.active and o.id <> t.id and o.test_date > t.test_date
                 and o.category = t.category and o.kind = t.kind
                 and o.dia is not distinct from t.dia
                 and o.material is not distinct from t.material
                 and o.variants <@ t.variants and t.variants <@ o.variants
                 and s = any(o.sizes)))
         end
  from public.test_reports t
$$;
revoke all on function public._test_report_latest() from public, anon, authenticated;
