-- =====================================================================
-- 012：管理看板「各產品分類調閱次數」
--   期間內每一筆產品用品號對到產品主檔的類別名稱，統計每一類被申請幾筆、出現在幾張申請裡。
--   對不到主檔的品號（手動輸入、主檔沒有）另外計數，不歸到任何一類。
--   舊申請（沒有逐筆資料）依原本「品號/名稱」取第一個斜線前的品號，不分大小寫比對。
--   停用的產品仍算進它的類別（舊申請調閱的就是那個產品）。
--
-- 執行方式：在 Supabase SQL Editor 執行一次（011 之後）。
-- =====================================================================

-- 舊申請不分大小寫比對品號用
create index if not exists products_code_upper_idx on public.products (upper(code));

create function public.dashboard_categories(p_from date default null, p_to date default null)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_result jsonb;
begin
  if not public._can_view_dashboard() then
    raise exception '沒有權限查看管理看板' using errcode = '42501';
  end if;

  with base as (
    select r.id, r.items
    from public.requests r
    where (p_from is null or (r.created_at at time zone 'Asia/Taipei')::date >= p_from)
      and (p_to   is null or (r.created_at at time zone 'Asia/Taipei')::date <= p_to)
  ),
  -- 新申請：逐筆品項，品號完全相同才算對到
  new_lines as (
    select b.id, p.code as hit, coalesce(nullif(btrim(p.category_name), ''), nullif(btrim(p.category), ''), '未分類') as label
    from base b
    join public.request_items ri on ri.request_id = b.id
    left join public.products p on p.code = ri.code
  ),
  -- 舊申請：取斜線前的品號，不分大小寫比對（大小寫完全相同的優先）
  old_lines as (
    select b.id, p.code as hit, coalesce(nullif(btrim(p.category_name), ''), nullif(btrim(p.category), ''), '未分類') as label
    from base b
    cross join lateral unnest(string_to_array(b.items, E'\n')) as line
    cross join lateral (select btrim(split_part(line, '/', 1)) as part) x
    left join lateral (
      select pr.code, pr.category, pr.category_name from public.products pr
      where upper(pr.code) = upper(x.part)
      order by (pr.code = x.part) desc, pr.code
      limit 1
    ) p on true
    where btrim(line) <> ''
      and not exists (select 1 from public.request_items ri where ri.request_id = b.id)
  ),
  lines as (
    select * from new_lines union all select * from old_lines
  )
  select jsonb_build_object(
    'categories', coalesce((
      select jsonb_agg(jsonb_build_object('label', label, 'items', items, 'requests', reqs) order by items desc, reqs desc, label)
      from (select label, count(*) as items, count(distinct id) as reqs from lines where hit is not null group by label) t
    ), '[]'::jsonb),
    'unmatched', (select count(*) from lines where hit is null),
    'total', (select count(*) from lines)
  ) into v_result;
  return v_result;
end;
$$;

revoke all on function public.dashboard_categories(date, date) from public, anon;
grant execute on function public.dashboard_categories(date, date) to authenticated, service_role;
