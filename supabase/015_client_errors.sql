-- =====================================================================
-- 015：自動記錄畫面上發生的錯誤（測試期很多人遇到錯誤不會回報）
--   - 網頁遇到錯誤（伺服器拒絕、連線失敗、程式錯誤）時呼叫 log_client_error 記一筆。
--   - 只記：時間、帳號、版本、頁面／分頁、錯誤訊息、裝置（瀏覽器識別字串）。不記表單內容。
--   - 還沒登入也能記（登入失敗正是要知道的），但有次數上限，避免被灌爆：
--     每個帳號每小時 30 筆、未登入全體每小時 60 筆、全部每小時 300 筆；超過就不記。
--   - 只保留 90 天；只有系統管理員能查看（admin_client_errors）。
--
-- 執行方式：在 Supabase SQL Editor 執行一次（014 之後）。
-- =====================================================================

create table public.client_errors (
  id          bigint generated always as identity primary key,
  created_at  timestamptz not null default now(),
  user_id     uuid references public.profiles (id) on delete set null,
  version     text,
  page        text,
  view        text,
  message     text not null,
  detail      text,
  user_agent  text
);
create index client_errors_created_idx on public.client_errors (created_at desc);

alter table public.client_errors enable row level security;
revoke all on public.client_errors from public, anon, authenticated;

create function public.log_client_error(
  p_message text, p_detail text default null, p_version text default null,
  p_page text default null, p_view text default null, p_user_agent text default null)
returns boolean
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_uid uuid := auth.uid();
begin
  if coalesce(btrim(p_message), '') = '' then return false; end if;
  if v_uid is not null and not exists (select 1 from public.profiles where id = v_uid) then v_uid := null; end if;

  if (select count(*) from public.client_errors where created_at > now() - interval '1 hour') >= 300 then return false; end if;
  if v_uid is null then
    if (select count(*) from public.client_errors where user_id is null and created_at > now() - interval '1 hour') >= 60 then return false; end if;
  elsif (select count(*) from public.client_errors where user_id = v_uid and created_at > now() - interval '1 hour') >= 30 then
    return false;
  end if;

  insert into public.client_errors (user_id, version, page, view, message, detail, user_agent)
  values (v_uid, left(p_version, 20), left(p_page, 60), left(p_view, 60), left(p_message, 300), left(p_detail, 2000), left(p_user_agent, 300));

  delete from public.client_errors where created_at < now() - interval '90 days';
  return true;
end;
$$;

-- 系統管理員查看最近的錯誤（新的在前）
create function public.admin_client_errors(p_limit int default 100)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and active and is_admin) then
    raise exception '只有系統管理員可以查看錯誤紀錄' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'week', (select count(*) from public.client_errors where created_at > now() - interval '7 days'),
    'rows', coalesce((
      select jsonb_agg(to_jsonb(x) order by x.created_at desc) from (
        select e.id, e.created_at, e.version, e.page, e.view, e.message, e.detail, e.user_agent, p.display_name
        from public.client_errors e left join public.profiles p on p.id = e.user_id
        order by e.created_at desc
        limit least(greatest(coalesce(p_limit, 100), 1), 500)
      ) x), '[]'::jsonb));
end;
$$;

revoke all on function public.log_client_error(text, text, text, text, text, text) from public;
grant execute on function public.log_client_error(text, text, text, text, text, text) to anon, authenticated;
revoke all on function public.admin_client_errors(int) from public, anon;
grant execute on function public.admin_client_errors(int) to authenticated;
