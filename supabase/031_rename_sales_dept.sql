-- 031：申請表「所屬部門」的「業務部」改名為「業務處」
-- 只改名稱：部門 id、部門主管、排序、啟用狀態都不變。
-- 申請單用 department_id 連到部門，所以過去的申請也會一起顯示為「業務處」。
-- 可以重複執行：已經改過、沒有「業務部」、或已經另外建了「業務處」時，不做任何事。
update public.departments
   set name = '業務處'
 where name = '業務部'
   and not exists (select 1 from public.departments where name = '業務處');
