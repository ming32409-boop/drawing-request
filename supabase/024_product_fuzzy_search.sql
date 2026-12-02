-- =====================================================================
-- 024：搜尋產品改成模糊搜尋
--   原本每個關鍵字都要「原封不動」出現在品號、品名、規格裡，
--   少打一個「-」、多一個空白、全形半形不同就找不到。改成：
--   1. 比對前先把關鍵字與產品資料「正規化」：不分大小寫、全形轉半形、
--      拿掉空白與標點（- _ / . ( ) 等）、× * 都當成 x、Ø ⌀ Φ 都當成 φ。
--      例如 dw001 找得到 DW-001，槽鋼2000 找得到「槽鋼 2000」，20*40 找得到「20x40」。
--   2. 完全對不到時，才用「相近」比對容錯：關鍵字（4 個字以上、不是純數字）只差一個字
--      （打錯、漏打、多打一個字，或相鄰兩個字順序顛倒）就算相近。
--      例如 FA-176462 找得到 FA-176426、平面調整坐 找得到「平面調整座」、固訂座 找得到「固定座」。
--      只要有任何一筆完全符合，就只列完全符合的（相近的不混進來）。
--   3. 排序：品號完全相同 → 品號相同（忽略大小寫與符號）→ 品號開頭相同 → 品號包含
--      → 其他。相近的結果標 fuzzy: true，畫面上標「相近」。
--   4. 正規化後的文字存在 product_search_keys（產品新增、修改時自動更新），
--      搜尋時不用每次重算，產品上萬筆也很快。這張表只給搜尋函式用，不開放直接讀取，
--      也不會出現在備份檔裡（還原產品主檔時會自動重建）。
--   回傳格式不變（code, name, spec, category），多一個 fuzzy。只找啟用中的產品。
--
-- 執行方式：在 Supabase SQL Editor 執行一次（023 之後）。不改產品資料。
-- =====================================================================

-- 搜尋用的正規化：不分大小寫、全形轉半形、去掉空白與標點（translate 第二段多出來的字元會被刪掉）
create or replace function public._norm_search(p text)
returns text
language sql immutable parallel safe set search_path = ''
as $$
  select translate(lower(coalesce(p, '')),
    '０１２３４５６７８９ａｂｃｄｅｆｇｈｉｊｋｌｍｎｏｐｑｒｓｔｕｖｗｘｙｚＡＢＣＤＥＦＧＨＩＪＫＬＭＮＯＰＱＲＳＴＵＶＷＸＹＺ×＊*Øø⌀Φ'
      || E' \t\r\n　!"#$%&''()+,-./:;<=>?@[\\]^_`{|}~（）【】「」『』〔〕，、。．：；－＿／＼～！？＃＆＋＝＠｜',
    '0123456789abcdefghijklmnopqrstuvwxyzabcdefghijklmnopqrstuvwxyzxxxφφφφ')
$$;
revoke all on function public._norm_search(text) from public, anon;
grant execute on function public._norm_search(text) to authenticated, service_role;

-- 每個產品正規化後的搜尋文字
create table if not exists public.product_search_keys (
  code  text primary key references public.products (code) on update cascade on delete cascade,
  ncode text not null,   -- 品號
  hay   text not null    -- 品號＋品名＋規格
);
comment on table public.product_search_keys is '搜尋產品用的正規化文字（由觸發程序維護，只給 search_products 使用）';
alter table public.product_search_keys enable row level security;
revoke all on public.product_search_keys from anon, authenticated;
grant all on public.product_search_keys to service_role;

create or replace function public._product_search_key()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.product_search_keys (code, ncode, hay)
  values (new.code, public._norm_search(new.code),
          public._norm_search(new.code || ' ' || new.name || ' ' || coalesce(new.spec, '')))
  on conflict (code) do update set ncode = excluded.ncode, hay = excluded.hay;
  return null;
end;
$$;
revoke all on function public._product_search_key() from public, anon, authenticated;

drop trigger if exists products_search_key on public.products;
create trigger products_search_key
  after insert or update of code, name, spec on public.products
  for each row execute function public._product_search_key();

-- 現有產品補上搜尋文字
insert into public.product_search_keys (code, ncode, hay)
select p.code, public._norm_search(p.code), public._norm_search(p.code || ' ' || p.name || ' ' || coalesce(p.spec, ''))
from public.products p
on conflict (code) do update set ncode = excluded.ncode, hay = excluded.hay;

-- 搜尋產品（已啟用的同仁）
create or replace function public.search_products(p_q text, p_limit integer default 8)
returns jsonb
language sql stable security definer set search_path = '' set jit = off
as $$
  with args as (
    select btrim(coalesce(p_q, '')) as q, greatest(1, least(coalesce(p_limit, 8), 20)) as lim
  ), toks as (
    -- 每個關鍵字：正規化後的文字，以及「只差一個字」的比對樣式（LIKE，_ 代表任一個字；
    -- 正規化後已經沒有 % _ \ 這些符號，不用跳脫）
    select x.n as tok, t.ord,
           case when char_length(x.n) >= 4 and x.n !~ '^[0-9]+$'
                then array(select distinct '%' || v || '%' from (
                       select left(x.n, i - 1) || '_' || substr(x.n, i + 1) as v          -- 打錯一個字
                       from generate_series(1, char_length(x.n)) as i
                       union all
                       select left(x.n, i) || '_' || substr(x.n, i + 1)                    -- 漏打一個字
                       from generate_series(1, char_length(x.n) - 1) as i
                       union all
                       select left(x.n, i - 1) || substr(x.n, i + 1)                       -- 多打一個字
                       from generate_series(2, char_length(x.n) - 1) as i
                       union all
                       select left(x.n, i - 1) || substr(x.n, i + 1, 1) || substr(x.n, i, 1) || substr(x.n, i + 2)
                       from generate_series(1, char_length(x.n) - 1) as i                   -- 相鄰兩字顛倒
                     ) z)
                else '{}'::text[] end as pats
    from regexp_split_to_table((select q from args), '\s+') with ordinality as t(raw, ord),
         lateral (select public._norm_search(t.raw) as n) x
    where x.n <> ''
  ), whole as (
    select string_agg(tok, '' order by ord) as nq from toks
  ), scored as (
    select k.code, k.ncode, min(s.sc) as low, sum(s.sc) as av
    from public.product_search_keys k
    join public.products p on p.code = k.code and p.active
    cross join toks
    cross join lateral (
      select case when strpos(k.hay, toks.tok) > 0 then 1
                  when cardinality(toks.pats) > 0 and k.hay like any (toks.pats) then 0.5
                  else 0 end as sc) s
    where public.me_is_active()
    group by k.code, k.ncode
    having min(s.sc) > 0
  ), best as (
    -- 有完全符合的就只列完全符合的
    select s.* from scored s
    where s.low = 1 or not exists (select 1 from scored x where x.low = 1)
  ), hits as (
    select p.code, p.name, p.spec, p.category_name, s.av, s.low,
           case when p.code = (select q from args) then 0
                when s.ncode = (select nq from whole) then 1
                when starts_with(s.ncode, (select nq from whole)) then 2
                when strpos(s.ncode, (select nq from whole)) > 0 then 3
                else 4 end as rank
    from best s
    join public.products p on p.code = s.code
    order by rank, s.av desc, p.code
    limit (select lim from args)
  )
  select coalesce(jsonb_agg(jsonb_build_object('code', code, 'name', name, 'spec', spec, 'category', category_name,
                                               'fuzzy', low < 1)
                            order by rank, av desc, code), '[]'::jsonb)
  from hits
$$;
revoke all on function public.search_products(text, integer) from public, anon;
grant execute on function public.search_products(text, integer) to authenticated, service_role;
