-- =====================================================================
-- 023：上線前修正
--   1. 查詢頁（search_requests）帶出材質證明需求與測試報告，卡片顯示方式和「我的申請」一致；
--      關鍵字也搜得到材質證明需求、測試報告名稱（含同時有產品的申請）。
--   2. 019 先建的兩筆「整個資料夾」測試報告，在已經匯入報告資料庫後停用（避免沒有日期卻一直排在最前面）。
--
-- 執行方式：在 Supabase SQL Editor 執行一次（022 之後）。
-- =====================================================================

create or replace function public.search_requests(
  p_q             text     default null,   -- 關鍵字：單號、品號／名稱、申請人名字（部分符合即可）
  p_status        text     default null,   -- 空白＝全部；「進行中」＝三個簽核／發放中的狀態；其他＝該狀態
  p_department_id smallint default null,
  p_limit         integer  default 30,
  p_offset        integer  default 0
)
returns jsonb
language sql stable security invoker set search_path = ''
as $$
  with args as (
    select
      -- % 與 _ 當一般文字，不當萬用字元
      nullif(replace(replace(replace(btrim(coalesce(p_q, '')), '\', '\\'), '%', '\%'), '_', '\_'), '') as q,
      nullif(btrim(coalesce(p_status, '')), '') as st,
      greatest(1, least(coalesce(p_limit, 30), 100)) as lim,
      greatest(0, coalesce(p_offset, 0)) as off
  ), base as (
    select r.*, a.display_name as applicant_name, d.name as dept_name, cp.display_name as claimed_name
    from public.requests r
    join public.profiles a on a.id = r.applicant_id
    left join public.departments d on d.id = r.department_id
    left join public.profiles cp on cp.id = r.claimed_by
    cross join args
    where (args.st is null
           or (args.st = '進行中' and r.status in ('申請主管簽核中', '核發主管簽核中', '待文管發放'))
           or r.status = args.st)
      and (p_department_id is null or r.department_id = p_department_id)
      and (args.q is null
           or r.doc_no ilike '%' || args.q || '%'
           or r.items ilike '%' || args.q || '%'
           or exists (select 1 from public.request_items ri where ri.request_id = r.id and ri.note ilike '%' || args.q || '%')
           or r.material_note ilike '%' || args.q || '%'
           or r.test_report_other ilike '%' || args.q || '%'
           or exists (select 1 from public.request_test_reports tr where tr.request_id = r.id
                      and (tr.name ilike '%' || args.q || '%' or tr.category ilike '%' || args.q || '%' or tr.source ilike '%' || args.q || '%'))
           or a.display_name ilike '%' || args.q || '%')
  ), page as (
    select b.* from base b, args order by b.created_at desc, b.doc_no desc limit (select lim from args) offset (select off from args)
  )
  select jsonb_build_object(
    'total', (select count(*) from base),
    'rows', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'doc_no', p.doc_no, 'created_at', p.created_at, 'status', p.status, 'is_external', p.is_external,
        'department_id', p.department_id, 'department_other', p.department_other,
        'data_types', p.data_types, 'items', p.items, 'purpose', p.purpose, 'purpose_other', p.purpose_other,
        'formats', p.formats, 'format_other', p.format_other, 'need_date', p.need_date, 'external_note', p.external_note,
        'stage1_result', p.stage1_result, 'stage1_reason', p.stage1_reason,
        'stage2_result', p.stage2_result, 'stage2_reason', p.stage2_reason,
        'delivery_method', p.delivery_method, 'delivery_method_other', p.delivery_method_other,
        'delivery_note', p.delivery_note, 'delivered_at', p.delivered_at,
        'department', jsonb_build_object('name', p.dept_name),
        'applicant', jsonb_build_object('display_name', p.applicant_name),
        'claimed_at', p.claimed_at,
        'claimed_by_profile', case when p.claimed_by is null then null else jsonb_build_object('display_name', p.claimed_name) end,
        'request_items', (select jsonb_agg(jsonb_build_object('seq', ri.seq, 'code', ri.code, 'name', ri.name, 'note', ri.note,
                                                              'from_master', ri.from_master) order by ri.seq)
                          from public.request_items ri where ri.request_id = p.id),
        'material_note', p.material_note, 'test_report_other', p.test_report_other,
        'request_test_reports', (select jsonb_agg(jsonb_build_object('report_id', tr.report_id, 'category', tr.category, 'name', tr.name,
                                                                     'source', tr.source, 'test_date', tr.test_date) order by tr.category, tr.name)
                                 from public.request_test_reports tr where tr.request_id = p.id)
      ) order by p.created_at desc, p.doc_no desc)
      from page p), '[]'::jsonb)
  )
$$;

update public.test_reports set active = false, updated_at = now()
where source_key is null and test_date is null and active
  and name in ('圓盤系統施工架 48.6', '圓盤系統支撐架 48、60.2')
  and exists (select 1 from public.test_reports where source_key is not null);
