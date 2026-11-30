-- =====================================================================
-- 018：自動備份加存「申請概況.xlsx」（和看板「匯出 Excel」一樣的欄位）；LINE 通知帶出需求格式
--   - 把看板匯出的查詢抽成共用的 _export_rows，看板（export_requests）與備份（backup_export）都用它，
--     以後改欄位兩邊會一起變。
--   - backup_export 多回傳 export：全部期間的申請概況（新的在前）。
--
-- 執行方式：在 Supabase SQL Editor 執行一次（017 之後）。
-- =====================================================================

create function public._export_rows(p_from date default null, p_to date default null)
returns table (
  doc_no text, created_at timestamptz, applicant text, department text, data_types text, items text,
  purpose text, is_external boolean, formats text, need_date date, external_note text, status text,
  stage1_result text, stage1_by text, stage1_at timestamptz, stage1_reason text,
  stage2_result text, stage2_by text, stage2_at timestamptz, stage2_reason text,
  delivery_method text, delivery_note text, delivered_by text, delivered_at timestamptz
)
language sql stable security definer set search_path = ''
as $$
  select r.doc_no, r.created_at, a.display_name,
         coalesce(d.name, '') || coalesce('（' || r.department_other || '）', ''),
         array_to_string(r.data_types, '、'), r.items,
         r.purpose || coalesce('（' || r.purpose_other || '）', ''), r.is_external,
         array_to_string(r.formats, '、') || coalesce('（' || r.format_other || '）', ''),
         r.need_date, r.external_note, r.status,
         r.stage1_result, s1.display_name, r.stage1_at, r.stage1_reason,
         r.stage2_result, s2.display_name, r.stage2_at, r.stage2_reason,
         r.delivery_method || coalesce('（' || r.delivery_method_other || '）', ''), r.delivery_note,
         dv.display_name, r.delivered_at
  from public.requests r
  join public.profiles a on a.id = r.applicant_id
  left join public.departments d on d.id = r.department_id
  left join public.profiles s1 on s1.id = r.stage1_by
  left join public.profiles s2 on s2.id = r.stage2_by
  left join public.profiles dv on dv.id = r.delivered_by
  where (p_from is null or (r.created_at at time zone 'Asia/Taipei')::date >= p_from)
    and (p_to   is null or (r.created_at at time zone 'Asia/Taipei')::date <= p_to)
  order by r.created_at desc
$$;
revoke all on function public._export_rows(date, date) from public, anon, authenticated;

-- 看板匯出：權限檢查不變，查詢改用共用的 _export_rows
create or replace function public.export_requests(p_from date default null, p_to date default null)
returns table (
  doc_no text, created_at timestamptz, applicant text, department text, data_types text, items text,
  purpose text, is_external boolean, formats text, need_date date, external_note text, status text,
  stage1_result text, stage1_by text, stage1_at timestamptz, stage1_reason text,
  stage2_result text, stage2_by text, stage2_at timestamptz, stage2_reason text,
  delivery_method text, delivery_note text, delivered_by text, delivered_at timestamptz
)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public._can_view_dashboard() then
    raise exception '沒有權限匯出資料' using errcode = '42501';
  end if;
  return query select * from public._export_rows(p_from, p_to);
end;
$$;

-- 備份：多回傳 export（申請概況）
create or replace function public.backup_export(p_token text)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_s public.backup_settings;
  v_today date := (now() at time zone 'Asia/Taipei')::date;
begin
  select * into v_s from public.backup_settings where id;
  if v_s.token_hash is null or p_token is null
     or encode(sha256(convert_to(p_token, 'UTF8')), 'hex') <> v_s.token_hash then
    raise exception '備份碼錯誤或已失效，請到「管理設定 → 系統」重新產生' using errcode = '28000';
  end if;
  if v_s.day = v_today and v_s.day_count >= 24 then
    raise exception '今天已經備份太多次，明天再試' using errcode = 'P0001';
  end if;
  update public.backup_settings
     set last_backup_at = now(),
         day_count = case when day = v_today then day_count + 1 else 1 end,
         day = v_today
   where id;

  return jsonb_build_object(
    'generated_at', now(),
    'format', 2,
    'export', coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc) from public._export_rows() x), '[]'::jsonb),
    'tables', jsonb_build_object(
      'departments',    coalesce((select jsonb_agg(to_jsonb(d) order by d.sort_order, d.id) from public.departments d), '[]'::jsonb),
      'profiles',       coalesce((select jsonb_agg(jsonb_build_object(
                          'id', p.id, 'line_user_id', p.line_user_id, 'display_name', p.display_name,
                          'is_admin', p.is_admin, 'is_issuer', p.is_issuer, 'is_dcc', p.is_dcc, 'active', p.active,
                          'away_until', p.away_until, 'created_at', p.created_at) order by p.created_at) from public.profiles p), '[]'::jsonb),
      'requests',       coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at) from public.requests r), '[]'::jsonb),
      'request_items',  coalesce((select jsonb_agg(to_jsonb(i) order by i.request_id, i.seq) from public.request_items i), '[]'::jsonb),
      'request_events', coalesce((select jsonb_agg(to_jsonb(e) order by e.id) from public.request_events e), '[]'::jsonb),
      'products',       coalesce((select jsonb_agg(to_jsonb(x) order by x.code) from public.products x), '[]'::jsonb)
    ));
end;
$$;

-- ---------------------------------------------------------------------
-- LINE 通知帶出「需求格式」：含 3D 原始檔時，通知標題會特別標示
-- ---------------------------------------------------------------------
drop function public.claim_notifications(integer);

create function public.claim_notifications(p_limit integer default 20)
returns table (
  id            bigint,
  kind          text,
  line_user_id  text,
  doc_no        text,
  applicant     text,
  department    text,
  data_types    text[],
  items         text,
  purpose       text,
  is_external   boolean,
  stage1_reason text,
  stage2_reason text,
  delivery_method text,
  delivery_note text,
  subject_name  text,
  formats       text[]
)
language sql security definer set search_path = ''
as $$
  with picked as (
    select n.id
    from public.notifications n
    where n.sent_at is null
      and n.attempts < 3
      and (n.last_attempt_at is null or n.last_attempt_at < now() - interval '1 minute')
    order by n.id
    limit greatest(1, least(coalesce(p_limit, 20), 100))
    for update skip locked
  ), claimed as (
    update public.notifications n
    set attempts = n.attempts + 1, last_attempt_at = now()
    from picked
    where n.id = picked.id
    returning n.id, n.kind, n.recipient_id, n.request_id, n.subject_id
  )
  select c.id, c.kind, p.line_user_id, r.doc_no, a.display_name,
         case when r.id is null then null
              else coalesce(d.name, '') || coalesce('（' || r.department_other || '）', '') end,
         r.data_types, r.items, coalesce(r.purpose_other, r.purpose), r.is_external,
         r.stage1_reason, r.stage2_reason,
         coalesce(r.delivery_method_other, r.delivery_method),
         r.delivery_note,
         s.display_name,
         r.formats
  from claimed c
  join public.profiles p on p.id = c.recipient_id
  left join public.requests r on r.id = c.request_id
  left join public.profiles a on a.id = r.applicant_id
  left join public.departments d on d.id = r.department_id
  left join public.profiles s on s.id = c.subject_id
  order by c.id
$$;

revoke all on function public.claim_notifications(integer) from public, anon, authenticated;
grant execute on function public.claim_notifications(integer) to service_role;
