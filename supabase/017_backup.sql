-- =====================================================================
-- 017：每天自動備份到 Google 雲端硬碟（由 Google Apps Script 呼叫）
--   - 系統管理員在「管理設定 → 系統」產生「備份碼」，貼到 Apps Script 的指令碼屬性。
--   - Apps Script 每天呼叫 backup_export(備份碼)，取得全部資料存到雲端硬碟。
--     這個呼叫也讓系統每天都有活動，免費方案不會因為 7 天沒人用而被暫停。
--   - 備份碼只存雜湊；重新產生後舊的立刻失效。每天最多匯出 24 次。
--   - 備份碼只能「讀取備份」，不能修改任何資料。
--
-- 執行方式：在 Supabase SQL Editor 執行一次（016 之後）。
-- =====================================================================

create table public.backup_settings (
  id              boolean primary key default true check (id),   -- 只有一列
  token_hash      text,
  token_set_at    timestamptz,
  token_set_by    uuid references public.profiles (id) on delete set null,
  last_backup_at  timestamptz,
  day             date,
  day_count       int not null default 0
);
insert into public.backup_settings default values;
alter table public.backup_settings enable row level security;
revoke all on public.backup_settings from public, anon, authenticated;

-- 產生新的備份碼（只顯示這一次）
create function public.create_backup_token()
returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_token text;
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and active and is_admin) then
    raise exception '只有系統管理員可以產生備份碼' using errcode = '42501';
  end if;
  v_token := 'bk_' || replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  update public.backup_settings
     set token_hash = encode(sha256(convert_to(v_token, 'UTF8')), 'hex'), token_set_at = now(), token_set_by = auth.uid()
   where id;
  return v_token;
end;
$$;

-- 備份狀態（管理設定顯示用）
create function public.backup_status()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and active and is_admin) then
    raise exception '只有系統管理員可以查看備份狀態' using errcode = '42501';
  end if;
  return (select jsonb_build_object('configured', token_hash is not null, 'token_set_at', token_set_at, 'last_backup_at', last_backup_at)
          from public.backup_settings where id);
end;
$$;

-- 匯出全部資料（Apps Script 用備份碼呼叫）
create function public.backup_export(p_token text)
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
    'format', 1,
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

revoke all on function public.create_backup_token() from public, anon;
grant execute on function public.create_backup_token() to authenticated;
revoke all on function public.backup_status() from public, anon;
grant execute on function public.backup_status() to authenticated;
revoke all on function public.backup_export(text) from public;
grant execute on function public.backup_export(text) to anon, authenticated;
