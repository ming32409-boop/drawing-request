-- =====================================================================
-- 014：系統管理員刪除帳號
--   只能刪除「沒有任何申請或簽核紀錄」的帳號（例如誤登入、測試用、不認識的人）。
--   有紀錄的帳號不能刪（過去的申請、簽核、發放都要對得到人），請改用「停用」。
--   不能刪除自己、不能刪除部門主管（先在「部門與主管」換人）。
--   刪除後對方如果再用 LINE 登入，會重新出現在「待啟用帳號」。
--
-- 執行方式：在 Supabase SQL Editor 執行一次（013 之後）。
-- =====================================================================

create function public.admin_delete_user(p_user_id uuid)
returns text
language plpgsql volatile security definer set search_path = ''
as $$
declare
  v_name text;
  v_depts text;
  v_history bigint;
begin
  if not exists (select 1 from public.profiles where id = auth.uid() and active and is_admin) then
    raise exception '只有系統管理員可以刪除帳號' using errcode = '42501';
  end if;
  select display_name into v_name from public.profiles where id = p_user_id;
  if v_name is null then
    raise exception '找不到這個帳號（可能已經刪除）' using errcode = 'P0002';
  end if;
  if p_user_id = auth.uid() then
    raise exception '不能刪除自己的帳號' using errcode = 'P0001';
  end if;

  select string_agg(name, '、' order by sort_order, id) into v_depts
  from public.departments where manager_id = p_user_id;
  if v_depts is not null then
    raise exception '% 是 % 的部門主管，請先在「部門與主管」換人再刪除', v_name, v_depts using errcode = 'P0001';
  end if;

  select (select count(*) from public.requests
           where p_user_id in (applicant_id, stage1_by, stage2_by, delivered_by)
              or claimed_by = p_user_id)
       + (select count(*) from public.request_events where actor_id = p_user_id)
    into v_history;
  if v_history > 0 then
    raise exception '% 已有申請或簽核紀錄，不能刪除（紀錄要對得到人）。要讓他不能再使用，請關閉「啟用帳號」', v_name using errcode = 'P0001';
  end if;

  -- 發給他的通知紀錄（只是發送紀錄）；登入碼、以他為對象的通知會跟著帳號刪除
  delete from public.notifications where recipient_id = p_user_id;
  delete from auth.users where id = p_user_id;   -- profiles 會一起刪除
  return v_name;
end;
$$;

revoke all on function public.admin_delete_user(uuid) from public, anon;
grant execute on function public.admin_delete_user(uuid) to authenticated;
