-- =====================================================================
-- 016：文管休假模式
--   文管休假時不收「待發放」的 LINE 通知（省通知則數，也不打擾休假的人）。
--   - away_until：休假到哪一天（含當天）；空白＝沒有休假；'infinity'＝直到自己關掉。
--   - 到期自動恢復（以台灣日期判斷，不需要排程）。
--   - 所有文管都在休假時，照常通知全部文管，避免沒人知道有單要發。
--   - 休假中打開系統仍看得到「文管發放」清單，也能處理。
--   - 文管自己可以開關；系統管理員可以替文管開關。
--
-- 執行方式：在 Supabase SQL Editor 執行一次（015 之後）。
-- =====================================================================

alter table public.profiles add column away_until date;
grant select (away_until) on public.profiles to authenticated;

-- 現在是否在休假中
create function public._is_away(p_until date)
returns boolean language sql stable set search_path = ''
as $$ select p_until is not null and p_until >= (now() at time zone 'Asia/Taipei')::date $$;

-- 通知文管：略過休假中的文管；全部都在休假時照常通知全部
create or replace function public._notify_dcc(p_request_id uuid)
returns void language sql security definer set search_path = ''
as $$
  insert into public.notifications (request_id, recipient_id, kind)
  select p_request_id, p.id, '待發放'
  from public.profiles p
  where p.active and p.is_dcc
    and (not public._is_away(p.away_until)
         or not exists (select 1 from public.profiles q
                        where q.active and q.is_dcc and not public._is_away(q.away_until)))
$$;

-- 開關休假：p_until 空白＝結束休假；'infinity'＝直到關掉；其他日期不能早於今天
create function public.set_away(p_until date, p_user_id uuid default null)
returns date
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_target uuid := coalesce(p_user_id, auth.uid());
  v_me public.profiles;
  v_t public.profiles;
begin
  select * into v_me from public.profiles where id = auth.uid();
  if v_me.id is null or not v_me.active then
    raise exception '請先登入並開通帳號' using errcode = '42501';
  end if;
  if v_target <> v_me.id and not v_me.is_admin then
    raise exception '只能設定自己的休假' using errcode = '42501';
  end if;
  select * into v_t from public.profiles where id = v_target;
  if v_t.id is null then
    raise exception '找不到這個帳號' using errcode = 'P0002';
  end if;
  if not v_t.is_dcc then
    raise exception '休假模式只給文管使用' using errcode = 'P0001';
  end if;
  if p_until is not null and p_until <> 'infinity'::date and p_until < (now() at time zone 'Asia/Taipei')::date then
    raise exception '休假結束日不能早於今天' using errcode = 'P0001';
  end if;
  update public.profiles set away_until = p_until where id = v_target;
  return p_until;
end;
$$;

revoke all on function public._is_away(date) from public, anon;
grant execute on function public._is_away(date) to authenticated, service_role;
revoke all on function public.set_away(date, uuid) from public, anon;
grant execute on function public.set_away(date, uuid) to authenticated;
