-- =====================================================================
-- 021：測試報告資料庫（像產品明細一樣搜尋、依架體／管徑／尺寸／材質篩選）
--   - 系統管理員在「管理設定 → 產品主檔 → 測試報告」上傳電腦匯出的 PDF 清單（PowerShell），
--     網頁從資料夾與檔名整理出：試驗日期、架體、管徑、尺寸（長×寬）、高度、材質、樣式、
--     中文／英文／發票章各個檔案，再呼叫 admin_import_test_reports 匯入。PDF 留在本機，系統只存資料與相對路徑。
--   - 同規格（spec_key 相同）以最新一份為主；舊的仍搜得到，畫面標示年份。
--   - 檔案位置＝報告資料夾（app_settings.test_report_base）＋相對路徑，只有文管與系統管理員看得到。
--   - 申請時選的報告會留下試驗日期（request_test_reports.test_date）。
--
-- 執行方式：在 Supabase SQL Editor 執行一次（020 之後）。
-- =====================================================================

alter table public.test_reports
  add column kind       text not null default '架體試驗',
  add column dia        numeric(5, 1),
  add column sizes      text[] not null default '{}',
  add column height     numeric(5, 2),
  add column material   text,
  add column variants   text[] not null default '{}',
  add column part       smallint,
  add column test_date  date,
  add column files      jsonb not null default '[]'::jsonb,
  add column spec_key   text,
  add column source_key text,
  add column note       text;
create unique index test_reports_source_key_idx on public.test_reports (source_key) where source_key is not null;
create index test_reports_spec_idx on public.test_reports (spec_key, test_date desc);
-- 已開通的同仁看得到的欄位（不含 path、files）
grant select (kind, dia, sizes, height, material, variants, part, test_date, spec_key, note) on public.test_reports to authenticated;

-- 系統設定（目前只有測試報告資料夾）；只有函式能讀寫
create table public.app_settings (
  key        text primary key,
  value      text,
  updated_at timestamptz not null default now()
);
alter table public.app_settings enable row level security;
revoke all on public.app_settings from public, anon, authenticated;

-- 申請時選的報告：留下試驗日期
alter table public.request_test_reports add column test_date date;
create function public._request_test_report_fill()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  select t.test_date into new.test_date from public.test_reports t where t.id = new.report_id;
  return new;
end;
$$;
create trigger request_test_reports_fill before insert on public.request_test_reports
  for each row execute function public._request_test_report_fill();

-- 每份報告是不是同規格裡最新的（沒有 spec_key 的手動資料都算最新）
create function public._test_report_latest()
returns table (id smallint, is_latest boolean)
language sql stable security definer set search_path = ''
as $$
  select t.id,
         t.spec_key is null or t.test_date is null or not exists (
           select 1 from public.test_reports o
           where o.active and o.spec_key = t.spec_key and o.id <> t.id and o.test_date > t.test_date)
  from public.test_reports t
$$;
revoke all on function public._test_report_latest() from public, anon, authenticated;

-- 搜尋測試報告：關鍵字（以空白分開，每個字都要出現；尺寸 1.5x1.8、1.8×1.5 都可以）＋篩選
create function public.search_test_reports(
  p_q text default null, p_category text default null, p_dia numeric default null,
  p_size text default null, p_material text default null, p_limit int default 30)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_words text[];
begin
  if not public.me_is_active() then
    raise exception '請先登入並開通帳號' using errcode = '42501';
  end if;
  v_words := array(select w from unnest(regexp_split_to_array(lower(btrim(
               translate(coalesce(p_q, ''), 'X×＊*ｘ', 'xxxxx'))), '\s+')) w where w <> '');
  return coalesce((
    select jsonb_agg(to_jsonb(x) order by x.is_latest desc, x.test_date desc nulls last, x.name)
    from (
      select t.id, t.category, t.kind, t.name, t.source, t.dia, t.sizes, t.height, t.material, t.variants, t.part,
             t.test_date, extract(year from t.test_date)::int as year, l.is_latest
      from public.test_reports t
      join public._test_report_latest() l on l.id = t.id
      where t.active
        and (p_category is null or t.category = p_category)
        and (p_dia is null or t.dia = p_dia)
        and (p_size is null or p_size = any(t.sizes))
        and (p_material is null or t.material = p_material)
        and not exists (
          select 1 from unnest(v_words) w
          where position(w in lower(concat_ws(' ', t.name, t.category, t.kind, t.source, t.material, t.dia::text,
                  array_to_string(t.variants, ' '), extract(year from t.test_date)::text, to_char(t.test_date, 'YYYY.MM.DD'),
                  array_to_string(t.sizes, ' '),
                  replace(array_to_string(t.sizes, ' '), '×', 'x'),
                  (select string_agg(split_part(s, '×', 2) || 'x' || split_part(s, '×', 1), ' ') from unnest(t.sizes) s)))) = 0)
      order by l.is_latest desc, t.test_date desc nulls last, t.name
      limit least(greatest(coalesce(p_limit, 30), 1), 100)
    ) x), '[]'::jsonb);
end;
$$;

-- 篩選選項（只列出啟用中的報告有的值）
create function public.test_report_filters()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.me_is_active() then
    raise exception '請先登入並開通帳號' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'categories', coalesce((select jsonb_agg(c order by c) from (select distinct category c from public.test_reports where active) a), '[]'::jsonb),
    'dias',       coalesce((select jsonb_agg(d order by d) from (select distinct dia d from public.test_reports where active and dia is not null) a), '[]'::jsonb),
    'sizes',      coalesce((select jsonb_agg(s order by split_part(s, '×', 1)::numeric desc, split_part(s, '×', 2)::numeric desc)
                            from (select distinct s from public.test_reports, unnest(sizes) s where active) a), '[]'::jsonb),
    'materials',  coalesce((select jsonb_agg(m order by m) from (select distinct material m from public.test_reports where active and material is not null) a), '[]'::jsonb),
    'total',      (select count(*) from public.test_reports where active));
end;
$$;

-- 文管與系統管理員：檔案位置（報告資料夾＋相對路徑）
drop function public.test_report_paths();
create function public.test_report_paths()
returns table (id smallint, path text, files jsonb)
language plpgsql stable security definer set search_path = ''
as $$
declare
  v_base text := (select rtrim(value, '\/') from public.app_settings where key = 'test_report_base');
begin
  if not exists (select 1 from public.profiles p where p.id = auth.uid() and p.active and (p.is_dcc or p.is_admin)) then
    raise exception '只有文管與系統管理員看得到檔案位置' using errcode = '42501';
  end if;
  return query
  select t.id, t.path,
         coalesce((select jsonb_agg(jsonb_build_object('label', f->>'label',
                     'path', case when v_base is null then f->>'rel_path' else v_base || '\' || (f->>'rel_path') end) order by n)
                   from jsonb_array_elements(t.files) with ordinality as e(f, n)), '[]'::jsonb)
  from public.test_reports t;
end;
$$;

-- 系統管理員：匯入整理好的報告（以 source_key 對應；已有的更新、沒有的新增）
create function public.admin_import_test_reports(p_base text, p_rows jsonb, p_deactivate_missing boolean default false)
returns jsonb
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_added int := 0;
  v_updated int := 0;
  v_off int := 0;
  v_x jsonb;
  v_id smallint;
  v_keys text[] := '{}';
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and active and is_admin) then
    raise exception '只有系統管理員可以匯入測試報告' using errcode = '42501';
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) = 0 then
    raise exception '清單是空的' using errcode = '22023';
  end if;
  if jsonb_array_length(p_rows) > 2000 then
    raise exception '一次最多匯入 2000 份報告' using errcode = '22023';
  end if;
  if coalesce(btrim(p_base), '') <> '' then
    insert into public.app_settings (key, value) values ('test_report_base', btrim(p_base))
    on conflict (key) do update set value = excluded.value, updated_at = now();
  end if;

  for v_x in select value from jsonb_array_elements(p_rows) loop
    if coalesce(v_x->>'source_key', '') = '' or coalesce(btrim(v_x->>'name'), '') = '' or coalesce(btrim(v_x->>'category'), '') = '' then
      raise exception '資料不完整：%', left(v_x::text, 120) using errcode = '22023';
    end if;
    v_keys := v_keys || (v_x->>'source_key');
    update public.test_reports set
      category = left(btrim(v_x->>'category'), 20), name = left(btrim(v_x->>'name'), 100),
      kind = coalesce(nullif(v_x->>'kind', ''), '架體試驗'),
      source = coalesce(nullif(btrim(v_x->>'source'), ''), source),
      dia = (v_x->>'dia')::numeric, sizes = array(select jsonb_array_elements_text(coalesce(v_x->'sizes', '[]'))),
      height = (v_x->>'height')::numeric, material = nullif(v_x->>'material', ''),
      variants = array(select jsonb_array_elements_text(coalesce(v_x->'variants', '[]'))),
      part = (v_x->>'part')::smallint, test_date = (v_x->>'test_date')::date,
      files = coalesce(v_x->'files', '[]'), spec_key = v_x->>'spec_key', note = nullif(v_x->>'restricted', ''),
      active = case when nullif(v_x->>'restricted', '') is not null then false else active end,
      updated_at = now()
    where source_key = v_x->>'source_key'
    returning id into v_id;
    if v_id is null then
      insert into public.test_reports (category, name, kind, source, dia, sizes, height, material, variants, part,
                                       test_date, files, spec_key, source_key, note, active, sort_order)
      values (left(btrim(v_x->>'category'), 20), left(btrim(v_x->>'name'), 100), coalesce(nullif(v_x->>'kind', ''), '架體試驗'),
              nullif(btrim(v_x->>'source'), ''), (v_x->>'dia')::numeric,
              array(select jsonb_array_elements_text(coalesce(v_x->'sizes', '[]'))), (v_x->>'height')::numeric,
              nullif(v_x->>'material', ''), array(select jsonb_array_elements_text(coalesce(v_x->'variants', '[]'))),
              (v_x->>'part')::smallint, (v_x->>'test_date')::date, coalesce(v_x->'files', '[]'), v_x->>'spec_key',
              v_x->>'source_key', nullif(v_x->>'restricted', ''), nullif(v_x->>'restricted', '') is null, 100);
      v_added := v_added + 1;
    else
      v_updated := v_updated + 1;
    end if;
    v_id := null;
  end loop;

  if p_deactivate_missing then
    with off as (
      update public.test_reports set active = false, updated_at = now()
      where active and source_key is not null and not (source_key = any(v_keys))
      returning 1)
    select count(*) into v_off from off;
  end if;
  return jsonb_build_object('added', v_added, 'updated', v_updated, 'deactivated', v_off);
end;
$$;

-- 系統管理員：目前的報告資料夾
create function public.test_report_base()
returns text
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.profiles p where p.id = auth.uid() and p.active and (p.is_dcc or p.is_admin)) then
    raise exception '只有文管與系統管理員看得到檔案位置' using errcode = '42501';
  end if;
  return (select value from public.app_settings where key = 'test_report_base');
end;
$$;

revoke all on function public.search_test_reports(text, text, numeric, text, text, int) from public, anon;
grant execute on function public.search_test_reports(text, text, numeric, text, text, int) to authenticated;
revoke all on function public.test_report_filters() from public, anon;
grant execute on function public.test_report_filters() to authenticated;
revoke all on function public.test_report_paths() from public, anon;
grant execute on function public.test_report_paths() to authenticated;
revoke all on function public.admin_import_test_reports(text, jsonb, boolean) from public, anon;
grant execute on function public.admin_import_test_reports(text, jsonb, boolean) to authenticated;
revoke all on function public.test_report_base() from public, anon;
grant execute on function public.test_report_base() to authenticated;
revoke all on function public._request_test_report_fill() from public, anon, authenticated;
