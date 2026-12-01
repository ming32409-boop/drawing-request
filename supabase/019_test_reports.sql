-- =====================================================================
-- 019：測試報告
--   申請資料別勾「測試報告」時，從測試報告清單選要哪幾份（依施工架／支撐架分組），
--   清單沒有的可以寫在「其他」。只勾測試報告時不用填產品明細。
--   - test_reports：測試報告清單（系統管理員維護）。網路磁碟路徑只有文管與系統管理員看得到。
--   - request_test_reports：每張申請選了哪些報告（名稱留存，清單之後改名也不影響舊單）。
--   - requests.test_report_other：清單沒有的報告說明。
--   - submit_request_items 多兩個參數 p_test_reports、p_test_report_other。
--   只申請測試報告時，品項文字存成「測試報告/報告名稱」，通知、匯出、查詢都看得到要哪份報告。
--
-- 執行方式：在 Supabase SQL Editor 執行一次（018 之後）。
-- =====================================================================

create table public.test_reports (
  id          smallint generated always as identity primary key,
  category    text not null constraint test_reports_category_check check (char_length(btrim(category)) between 1 and 20),
  name        text not null constraint test_reports_name_check check (char_length(btrim(name)) between 1 and 100),
  source      text constraint test_reports_source_check check (source is null or char_length(source) <= 50),
  path        text constraint test_reports_path_check check (path is null or char_length(path) <= 500),
  active      boolean not null default true,
  sort_order  smallint not null default 0,
  updated_at  timestamptz not null default now()
);
comment on table public.test_reports is '測試報告清單；path 是網路磁碟位置，只給文管與系統管理員';

insert into public.test_reports (category, name, source, path, sort_order) values
  ('施工架', '圓盤系統施工架 48.6', '成功大學',
   '\\Sucoot-rs1619\管理部-新\開發部\材質及測試資料\測試資料(工、力、委外)\成功大學\圓盤系統施工架48.6', 10),
  ('支撐架', '圓盤系統支撐架 48、60.2', '成功大學',
   '\\Sucoot-rs1619\管理部-新\開發部\材質及測試資料\測試資料(工、力、委外)\成功大學\圓盤系統支撐架48 60.2', 20);

alter table public.test_reports enable row level security;
revoke all on public.test_reports from public, anon, authenticated;
-- 已開通的同仁看得到清單（不含路徑）
grant select (id, category, name, source, active, sort_order) on public.test_reports to authenticated;
create policy test_reports_select on public.test_reports
  for select to authenticated using (public.me_is_active());

create table public.request_test_reports (
  request_id  uuid not null references public.requests (id) on delete cascade,
  report_id   smallint not null references public.test_reports (id),
  category    text not null,
  name        text not null,
  source      text,
  primary key (request_id, report_id)
);
alter table public.request_test_reports enable row level security;
revoke all on public.request_test_reports from public, anon, authenticated;
grant select on public.request_test_reports to authenticated;
create policy request_test_reports_select on public.request_test_reports
  for select to authenticated using (public.me_can_view(request_id));

alter table public.requests add column test_report_other text
  constraint requests_test_report_other_check check (test_report_other is null or char_length(test_report_other) between 1 and 200);
grant select (test_report_other) on public.requests to authenticated;

-- 文管與系統管理員：測試報告的網路磁碟路徑
create function public.test_report_paths()
returns table (id smallint, path text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.profiles p where p.id = auth.uid() and p.active and (p.is_dcc or p.is_admin)) then
    raise exception '只有文管與系統管理員看得到檔案位置' using errcode = '42501';
  end if;
  return query select t.id, t.path from public.test_reports t;
end;
$$;

-- 系統管理員：新增或修改測試報告（p_id 空白＝新增）
create function public.admin_save_test_report(
  p_id smallint, p_category text, p_name text, p_source text, p_path text, p_active boolean default true)
returns smallint
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_id smallint;
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and active and is_admin) then
    raise exception '只有系統管理員可以修改測試報告清單' using errcode = '42501';
  end if;
  if coalesce(btrim(p_category), '') = '' or coalesce(btrim(p_name), '') = '' then
    raise exception '請填寫分類與報告名稱' using errcode = '22023';
  end if;
  if p_id is null then
    insert into public.test_reports (category, name, source, path, active, sort_order)
    values (btrim(p_category), btrim(p_name), nullif(btrim(p_source), ''), nullif(btrim(p_path), ''), coalesce(p_active, true),
            coalesce((select max(sort_order) from public.test_reports), 0) + 10)
    returning id into v_id;
  else
    update public.test_reports
       set category = btrim(p_category), name = btrim(p_name), source = nullif(btrim(p_source), ''),
           path = nullif(btrim(p_path), ''), active = coalesce(p_active, true), updated_at = now()
     where id = p_id
    returning id into v_id;
    if v_id is null then raise exception '找不到這份測試報告' using errcode = 'P0002'; end if;
  end if;
  return v_id;
end;
$$;

-- 送出申請：加上測試報告
drop function public.submit_request_items(smallint, text, text[], jsonb, text, text, text[], text, date, text);

create function public.submit_request_items(
  p_department_id      smallint,
  p_department_other   text,
  p_data_types         text[],
  p_item_list          jsonb,
  p_purpose            text,
  p_purpose_other      text,
  p_formats            text[],
  p_format_other       text,
  p_need_date          date,
  p_external_note      text,
  p_test_reports       smallint[] default null,
  p_test_report_other  text default null
) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_n       integer;
  v_i       integer := 0;
  v_x       jsonb;
  v_code    text;
  v_name    text;
  v_note    text;
  v_codes   text[] := '{}';
  v_names   text[] := '{}';
  v_notes   text[] := '{}';
  v_dup     integer;
  v_doc     text;
  v_id      uuid;
  v_has_tr  boolean := '測試報告' = any(coalesce(p_data_types, '{}'));
  v_other_types boolean := exists (select 1 from unnest(coalesce(p_data_types, '{}')) t where t <> '測試報告');
  v_reports smallint[] := (select array_agg(distinct x) from unnest(coalesce(p_test_reports, '{}')) x);
  v_tr_other text := nullif(btrim(coalesce(p_test_report_other, '')), '');
  v_items   text;
begin
  if jsonb_typeof(coalesce(p_item_list, '[]'::jsonb)) is distinct from 'array' then
    raise exception '產品明細格式不正確' using errcode = '22023';
  end if;
  v_n := jsonb_array_length(coalesce(p_item_list, '[]'::jsonb));
  -- 有圖面、材質證明、樣品時要填產品；只申請測試報告時產品可以不填
  if v_n = 0 and (v_other_types or not v_has_tr) then
    raise exception '請至少填寫 1 筆產品' using errcode = '22023';
  end if;
  if v_n > 10 then
    raise exception '每張申請最多 10 筆產品' using errcode = '22023';
  end if;

  if v_has_tr then
    if coalesce(cardinality(v_reports), 0) = 0 and v_tr_other is null then
      raise exception '請選擇要哪一份測試報告（清單沒有的請寫在「其他」）' using errcode = '22023';
    end if;
    if char_length(v_tr_other) > 200 then
      raise exception '其他測試報告說明最多 200 字' using errcode = '22023';
    end if;
    if exists (select 1 from unnest(coalesce(v_reports, '{}')) x
               where not exists (select 1 from public.test_reports t where t.id = x and t.active)) then
      raise exception '選擇的測試報告不存在或已停用，請重新整理後再選' using errcode = '22023';
    end if;
  elsif coalesce(cardinality(v_reports), 0) > 0 or v_tr_other is not null then
    raise exception '有選測試報告時，申請資料別請勾「測試報告」' using errcode = '22023';
  end if;

  for v_x in select value from jsonb_array_elements(coalesce(p_item_list, '[]'::jsonb)) loop
    v_i := v_i + 1;
    v_code := btrim(coalesce(v_x->>'code', ''));
    v_name := btrim(coalesce(v_x->>'name', ''));
    v_note := nullif(btrim(coalesce(v_x->>'note', '')), '');
    if v_code = '' then raise exception '第 % 筆缺少產品編碼', v_i using errcode = '22023'; end if;
    if char_length(v_code) > 40 then raise exception '第 % 筆產品編碼最多 40 字', v_i using errcode = '22023'; end if;
    if v_name = '' then raise exception '第 % 筆缺少品名／規格', v_i using errcode = '22023'; end if;
    if char_length(v_name) > 100 then raise exception '第 % 筆品名／規格最多 100 字', v_i using errcode = '22023'; end if;
    if char_length(v_note) > 200 then raise exception '第 % 筆產品備註最多 200 字', v_i using errcode = '22023'; end if;
    if v_code ~ '[[:cntrl:]]' or v_name ~ '[[:cntrl:]]' or v_note ~ '[[:cntrl:]]' then
      raise exception '第 % 筆不能有換行', v_i using errcode = '22023';
    end if;
    v_dup := array_position(v_codes, v_code);   -- 區分大小寫
    if v_dup is not null then
      raise exception '第 % 筆與第 % 筆的產品編碼重複（%）', v_i, v_dup, v_code using errcode = '22023';
    end if;
    v_codes := v_codes || v_code;
    v_names := v_names || v_name;
    v_notes := v_notes || v_note;
  end loop;

  -- 品項文字（通知、匯出、關鍵字查詢使用）：有產品時是「品號/名稱」；只申請測試報告時是「測試報告/報告名稱」
  if v_n > 0 then
    v_items := (select string_agg(v_codes[k] || '/' || v_names[k], E'\n' order by k) from generate_subscripts(v_codes, 1) k);
  else
    v_items := concat_ws(E'\n',
      (select string_agg('測試報告/' || coalesce(t.source || ' ', '') || t.name, E'\n' order by t.sort_order, t.id)
         from public.test_reports t where t.id = any(v_reports)),
      case when v_tr_other is not null then '測試報告/' || replace(v_tr_other, '/', '／') end);
  end if;

  v_doc := public.submit_request(p_department_id, p_department_other, p_data_types, v_items,
    p_purpose, p_purpose_other, p_formats, p_format_other, p_need_date, p_external_note);
  select id into v_id from public.requests where doc_no = v_doc;
  insert into public.request_items (request_id, seq, code, name, note, from_master)
  select v_id, k, v_codes[k], v_names[k], v_notes[k],
         exists (select 1 from public.products p where p.code = v_codes[k] and p.active)
  from generate_subscripts(v_codes, 1) k;
  if v_has_tr then
    insert into public.request_test_reports (request_id, report_id, category, name, source)
    select v_id, t.id, t.category, t.name, t.source from public.test_reports t where t.id = any(v_reports);
    update public.requests set test_report_other = v_tr_other where id = v_id;
  end if;
  return v_doc;
end;
$$;

revoke all on function public.submit_request_items(smallint, text, text[], jsonb, text, text, text[], text, date, text, smallint[], text) from public, anon;
grant execute on function public.submit_request_items(smallint, text, text[], jsonb, text, text, text[], text, date, text, smallint[], text) to authenticated, service_role;
revoke all on function public.test_report_paths() from public, anon;
grant execute on function public.test_report_paths() to authenticated;
revoke all on function public.admin_save_test_report(smallint, text, text, text, text, boolean) from public, anon;
grant execute on function public.admin_save_test_report(smallint, text, text, text, text, boolean) to authenticated;

-- ---------------------------------------------------------------------
-- 看板匯出與備份：多一欄「測試報告」；備份多附測試報告清單與每張申請選的報告
-- ---------------------------------------------------------------------
drop function public.export_requests(date, date);
drop function public._export_rows(date, date);

create function public._export_rows(p_from date default null, p_to date default null)
returns table (
  doc_no text, created_at timestamptz, applicant text, department text, data_types text, items text, test_reports text,
  purpose text, is_external boolean, formats text, need_date date, external_note text, status text,
  stage1_result text, stage1_by text, stage1_at timestamptz, stage1_reason text,
  stage2_result text, stage2_by text, stage2_at timestamptz, stage2_reason text,
  delivery_method text, delivery_note text, delivered_by text, delivered_at timestamptz
)
language sql stable security definer set search_path = ''
as $$
  select r.doc_no, r.created_at, a.display_name,
         coalesce(d.name, '') || coalesce('（' || r.department_other || '）', ''),
         array_to_string(r.data_types, '、'),
         case when exists (select 1 from public.request_items i where i.request_id = r.id)
                or (r.test_report_other is null and not exists (select 1 from public.request_test_reports t where t.request_id = r.id))
              then r.items else '' end,
         nullif(concat_ws('、',
           (select string_agg(t.category || '：' || coalesce(t.source || ' ', '') || t.name, '、' order by t.category, t.name)
              from public.request_test_reports t where t.request_id = r.id),
           case when r.test_report_other is not null then '其他：' || r.test_report_other end), ''),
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

create function public.export_requests(p_from date default null, p_to date default null)
returns table (
  doc_no text, created_at timestamptz, applicant text, department text, data_types text, items text, test_reports text,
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
revoke all on function public.export_requests(date, date) from public, anon;
grant execute on function public.export_requests(date, date) to authenticated, service_role;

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
    'format', 3,
    'export', coalesce((select jsonb_agg(to_jsonb(x) order by x.created_at desc) from public._export_rows() x), '[]'::jsonb),
    'tables', jsonb_build_object(
      'departments',    coalesce((select jsonb_agg(to_jsonb(d) order by d.sort_order, d.id) from public.departments d), '[]'::jsonb),
      'profiles',       coalesce((select jsonb_agg(jsonb_build_object(
                          'id', p.id, 'line_user_id', p.line_user_id, 'display_name', p.display_name,
                          'is_admin', p.is_admin, 'is_issuer', p.is_issuer, 'is_dcc', p.is_dcc, 'active', p.active,
                          'away_until', p.away_until, 'created_at', p.created_at) order by p.created_at) from public.profiles p), '[]'::jsonb),
      'requests',       coalesce((select jsonb_agg(to_jsonb(r) order by r.created_at) from public.requests r), '[]'::jsonb),
      'request_items',  coalesce((select jsonb_agg(to_jsonb(i) order by i.request_id, i.seq) from public.request_items i), '[]'::jsonb),
      'request_test_reports', coalesce((select jsonb_agg(to_jsonb(t) order by t.request_id, t.report_id) from public.request_test_reports t), '[]'::jsonb),
      'request_events', coalesce((select jsonb_agg(to_jsonb(e) order by e.id) from public.request_events e), '[]'::jsonb),
      'products',       coalesce((select jsonb_agg(to_jsonb(x) order by x.code) from public.products x), '[]'::jsonb),
      'test_reports',   coalesce((select jsonb_agg(to_jsonb(t) order by t.sort_order, t.id) from public.test_reports t), '[]'::jsonb)
    ));
end;
$$;


-- ---------------------------------------------------------------------
-- 看板：只申請測試報告的單沒有產品，不要把「測試報告」當成品號統計
-- （以下兩個函式與 011、012 相同，只多一個條件：排除有選測試報告且沒有逐筆品項的申請）
-- ---------------------------------------------------------------------
create or replace function public.dashboard_data(p_from date default null, p_to date default null)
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
    select r.*,
           (r.created_at at time zone 'Asia/Taipei')::date as day,
           d.name as department_name
    from public.requests r
    left join public.departments d on d.id = r.department_id
    where (p_from is null or (r.created_at at time zone 'Asia/Taipei')::date >= p_from)
      and (p_to   is null or (r.created_at at time zone 'Asia/Taipei')::date <= p_to)
  ),
  -- 每月：起訖月份間每個月都列出（沒有申請的月份為 0）
  months as (
    select generate_series(
             date_trunc('month', coalesce(p_from, (select min(day) from base), current_date)),
             date_trunc('month', coalesce(least(p_to, current_date), current_date)),
             interval '1 month')::date as m
  ),
  monthly as (
    select to_char(mo.m, 'YYYY-MM') as month,
           count(b.id) as total,
           count(b.id) filter (where b.status = '已發放結案') as issued,
           count(b.id) filter (where b.status = '已駁回') as rejected,
           count(b.id) filter (where b.status = '已撤回') as withdrawn,
           count(b.id) filter (where b.status in ('申請主管簽核中', '核發主管簽核中', '待文管發放')) as open
    from months mo
    left join base b on date_trunc('month', b.day) = mo.m
    group by mo.m
    order by mo.m
  ),
  -- 各關處理時間（小時）
  durations as (
    select 'stage1' as stage,
           extract(epoch from (stage1_at - created_at)) / 3600 as h
    from base where stage1_result in ('已核准', '已駁回') and stage1_at is not null
    union all
    select 'stage2', extract(epoch from (stage2_at - coalesce(stage1_at, created_at))) / 3600
    from base where stage2_result in ('已核准', '已駁回') and stage2_at is not null
    union all
    select 'issue', extract(epoch from (delivered_at - stage2_at)) / 3600
    from base where delivered_at is not null and stage2_at is not null
    union all
    select 'total', extract(epoch from (delivered_at - created_at)) / 3600
    from base where delivered_at is not null
  ),
  speed as (
    select stage,
           count(*) as n,
           round(avg(h)::numeric, 1) as avg_hours,
           round((percentile_cont(0.5) within group (order by h))::numeric, 1) as median_hours,
           round(max(h)::numeric, 1) as max_hours
    from durations group by stage
  ),
  -- 目前卡在各關的件數與等待時間（不受日期篩選影響：看的是「現在」）
  pending as (
    select stage, count(*) as n,
           round(max(h)::numeric, 1) as oldest_hours,
           round(avg(h)::numeric, 1) as avg_hours
    from (
      select 'stage1' as stage, extract(epoch from (now() - created_at)) / 3600 as h
      from public.requests where status = '申請主管簽核中'
      union all
      select 'stage2', extract(epoch from (now() - coalesce(stage1_at, created_at))) / 3600
      from public.requests where status = '核發主管簽核中'
      union all
      select 'issue', extract(epoch from (now() - stage2_at)) / 3600
      from public.requests where status = '待文管發放'
    ) x group by stage
  ),
  -- 品號：用逐筆品項（品號可含「/」、區分大小寫）；沒有逐筆資料的舊申請，才用「品號/名稱」文字取斜線前的品號
  item_lines as (
    select b.id, b.day, ri.code as part, ri.name
    from base b join public.request_items ri on ri.request_id = b.id
    union all
    select b.id, b.day,
           upper(btrim(split_part(line, '/', 1))) as part,
           btrim(substr(line, length(split_part(line, '/', 1)) + 2)) as name
    from base b, unnest(string_to_array(b.items, E'\n')) as line
    where btrim(line) <> '' and not exists (select 1 from public.request_items ri where ri.request_id = b.id)
      and not exists (select 1 from public.requests rq where rq.id = b.id and (rq.test_report_other is not null
                      or exists (select 1 from public.request_test_reports trr where trr.request_id = rq.id)))
  ),
  top_items as (
    select part,
           count(distinct id) as n,
           max(day) as last_day,
           (array_agg(nullif(name, '') order by day desc) filter (where nullif(name, '') is not null))[1] as name
    from item_lines where part <> ''
    group by part
    order by count(distinct id) desc, max(day) desc, part
    limit 20
  )
  select jsonb_build_object(
    'range', jsonb_build_object('from', p_from, 'to', p_to),
    'kpi', (
      select jsonb_build_object(
        'total', count(*),
        'in_review', count(*) filter (where status in ('申請主管簽核中', '核發主管簽核中')),
        'to_issue', count(*) filter (where status = '待文管發放'),
        'issued', count(*) filter (where status = '已發放結案'),
        'rejected', count(*) filter (where status = '已駁回'),
        'withdrawn', count(*) filter (where status = '已撤回'),
        'external', count(*) filter (where is_external),
        -- 已有結果的申請（核准到待發放以後，或被駁回）
        'decided', count(*) filter (where status in ('待文管發放', '已發放結案', '已駁回')),
        'rejected_stage1', count(*) filter (where stage1_result = '已駁回'),
        'rejected_stage2', count(*) filter (where stage2_result = '已駁回')
      ) from base),
    'monthly', coalesce((select jsonb_agg(to_jsonb(monthly)) from monthly), '[]'::jsonb),
    'speed', coalesce((select jsonb_object_agg(stage, to_jsonb(speed) - 'stage') from speed), '{}'::jsonb),
    'pending', coalesce((select jsonb_object_agg(stage, to_jsonb(pending) - 'stage') from pending), '{}'::jsonb),
    'by_department', coalesce((
      select jsonb_agg(jsonb_build_object('label', label, 'n', n) order by n desc, label)
      from (select coalesce(department_name, '（未知）') as label, count(*) as n from base group by 1) t), '[]'::jsonb),
    'by_data_type', coalesce((
      select jsonb_agg(jsonb_build_object('label', label, 'n', n) order by n desc, label)
      from (select unnest(data_types) as label, count(*) as n from base group by 1) t), '[]'::jsonb),
    'by_purpose', coalesce((
      select jsonb_agg(jsonb_build_object('label', label, 'n', n, 'external', ext) order by n desc, label)
      from (select purpose as label, count(*) as n, bool_or(is_external) as ext from base group by 1) t), '[]'::jsonb),
    'external_targets', coalesce((
      select jsonb_agg(jsonb_build_object('label', label, 'n', n) order by n desc, label)
      from (select btrim(external_note) as label, count(*) as n from base
            where is_external and nullif(btrim(external_note), '') is not null
            group by 1 order by 2 desc, 1 limit 10) t), '[]'::jsonb),
    'top_items', coalesce((
      select jsonb_agg(jsonb_build_object('part', part, 'name', name, 'n', n, 'last_day', last_day)
                       order by n desc, last_day desc, part)
      from top_items), '[]'::jsonb),
    'reject_reasons', coalesce((
      select jsonb_agg(jsonb_build_object('label', label, 'n', n) order by n desc, label)
      from (select btrim(coalesce(stage2_reason, stage1_reason)) as label, count(*) as n from base
            where status = '已駁回' group by 1 order by 2 desc, 1 limit 10) t), '[]'::jsonb)
  ) into v_result;

  return v_result;
end;
$$;

create or replace function public.dashboard_categories(p_from date default null, p_to date default null)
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
      and not exists (select 1 from public.requests rq where rq.id = b.id and (rq.test_report_other is not null
                      or exists (select 1 from public.request_test_reports trr where trr.request_id = rq.id)))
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
