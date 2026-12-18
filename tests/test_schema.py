"""資料庫權限與簽核流程測試。
用法：tests/run_db_tests.sh（會建立暫時資料庫，載入 Supabase 模擬環境與 schema.sql 後執行）
參數：python3 test_schema.py <socket 目錄或主機> <port> <資料庫名稱>
"""
import subprocess, sys, uuid
P, PORT, DB = sys.argv[1], sys.argv[2], sys.argv[3]
fails = 0
def run(sql, as_uid=None, role='authenticated'):
    pre = 'begin;\n'
    if role: pre += f"set local role {role};\n"
    if as_uid: pre += f"select set_config('request.jwt.claim.sub', '{as_uid}', true);\n"
    r = subprocess.run(['psql','-h',P,'-p',PORT,'-U','postgres','-d',DB,'-tAq','-v','ON_ERROR_STOP=1','-c',pre+sql.rstrip().rstrip(';')+';\ncommit;'],capture_output=True,text=True)
    return r.returncode, (r.stdout.strip().splitlines() or [''])[-1], r.stderr.strip()
def ok(c, m):
    global fails
    print(('PASS ' if c else 'FAIL ')+m); fails += (not c)
def expect_err(sql, uid, frag, m, role='authenticated'):
    rc, out, err = run(sql, uid, role); ok(rc != 0 and frag in err, m + (f'  [{err[-120:]}]' if not (rc!=0 and frag in err) else ''))
def val(sql, uid=None, role='authenticated'):
    rc, out, err = run(sql, uid, role)
    if rc: print('   ERR', err[-200:])
    return out

U = {k: str(uuid.uuid4()) for k in ['app','app2','qcmgr','devmgr','dcc1','dcc2','admin','off']}
for i,(k,u) in enumerate(U.items()):
    lid = 'U' + uuid.uuid4().hex
    val(f"insert into auth.users values ('{u}'); insert into public.profiles (id,line_user_id,display_name,is_issuer,is_dcc,is_admin,active) values ('{u}','{lid}','示範{k}',{str(k=='devmgr').lower()},{str(k.startswith('dcc')).lower()},{str(k=='admin').lower()},{str(k!='off').lower()});", role=None)
val(f"update departments set manager_id='{U['qcmgr']}' where name='品管課'; update departments set manager_id='{U['devmgr']}' where name='開發部';", role=None)
QC = val("select id from departments where name='品管課'", role=None)
DEV = val("select id from departments where name='開發部'", role=None)
OTHER = val("select id from departments where name='其他'", role=None)
BUY = val("select id from departments where name='採購課'", role=None)

# 031：「業務部」改名為「業務處」（id 不變），重複執行不會出錯也不會再改
SALES = val("select id from departments where name='業務處'", role=None)
ok(val("select string_agg(name, ',' order by sort_order) from departments", role=None) == '開發部,品管課,採購課,業務處,製造部,其他' and SALES != '', '031: 業務部 renamed to 業務處')
rc, _, _ = run(open('../supabase/031_rename_sales_dept.sql').read(), role=None)
ok(rc == 0 and val("select id from departments where name='業務處'", role=None) == SALES and val("select count(*) from departments where name='業務部'", role=None) == '0', '031: running again is a no-op')

def submit(uid, dept, purpose="'設計參考'", formats="array['2D PDF']", extra_other="null", fmt_other="null", dept_other="null", need="null", types="array['圖面']"):
    return f"select submit_request({dept}::smallint, {dept_other}, {types}, 'AB-CD-123456-1/示範固定座', {purpose}, {extra_other}, {formats}, {fmt_other}, {need}, null)"

# 後端（service_role）能讀寫 Edge Function 需要的資料表
ok(val("select count(*) from profiles where line_user_id like 'U%'", role='service_role') == str(len(U)), 'service_role can read profiles')
ok(val(f"update profiles set display_name='示範app' where id='{U['app']}' returning 1", role='service_role') == '1', 'service_role can update profiles')
ok(val("select count(*) >= 0 from notifications", role='service_role') == 't', 'service_role can read notifications')

# anon has nothing
expect_err("select * from requests", None, 'permission denied', 'anon cannot read requests', role='anon')
expect_err(submit(U['app'], QC), None, 'permission denied', 'anon cannot call submit_request', role='anon')
expect_err("select * from departments", None, 'permission denied', 'anon cannot read departments', role='anon')

# direct table writes blocked
expect_err(f"insert into requests (doc_no,applicant_id,department_id,data_types,items,purpose,formats) values ('DOC-20260101-001','{U['app']}',{QC},array['圖面'],'x','設計參考',array['2D PDF'])", U['app'], 'permission denied', 'authenticated cannot insert requests directly')
expect_err("update requests set status='已發放結案'", U['devmgr'], 'permission denied', 'authenticated cannot update requests directly')
expect_err("delete from request_events", U['admin'], 'permission denied', 'events cannot be deleted')
expect_err("select line_user_id from profiles", U['app'], 'permission denied', 'line_user_id hidden from frontend')
expect_err("select * from notifications", U['devmgr'], 'permission denied', 'notifications hidden from frontend')
expect_err("select _notify(gen_random_uuid(), gen_random_uuid(), '已發放')", U['app'], 'permission denied', 'internal _notify not callable')

# validation
expect_err(submit(U['app'], QC, formats="array[]::text[]"), U['app'], '請至少選擇一種需求格式', 'rejects empty formats')
expect_err(submit(U['app'], QC, purpose="'其他'"), U['app'], 'requests_purpose_other_check', 'rejects purpose 其他 without explanation')
expect_err(submit(U['app'], QC, formats="array['其他']"), U['app'], 'requests_format_other_check', 'rejects format 其他 without explanation')
expect_err(submit(U['app'], OTHER), U['app'], '必須填寫說明', 'rejects department 其他 without explanation')
expect_err(submit(U['app'], QC, types="array[]::text[]"), U['app'], '請至少選擇一種申請資料別', 'rejects empty data types')
expect_err(submit(U['app'], QC, types="array['藍圖']"), U['app'], 'requests_data_types_check', 'rejects unknown data type')
expect_err(submit(U['app'], BUY), U['app'], '尚未設定部門主管', 'rejects department without manager')
expect_err(submit(U['app'], QC, need="'2020-01-01'"), U['app'], '不能早於今天', 'rejects past need date')
expect_err(submit(U['off'], QC), U['off'], '停用', 'inactive user cannot submit')
# 006：品號格式
def submit_items(items):
    return f"select submit_request({QC}::smallint, null, array['圖面'], E'{items}', '設計參考', null, array['2D PDF'], null, null, null)"
expect_err(submit_items('AB-1 示範'), U['app'], '第 1 行缺少斜線', 'rejects item line without slash')
expect_err(submit_items('AB-1/示範\\n\\n/示範'), U['app'], '第 3 行斜線前面缺少品號', 'rejects missing part number, counts blank lines')
expect_err(submit_items('AB-1/示範\\nAB-2/  '), U['app'], '第 2 行斜線後面缺少名稱', 'rejects missing name')
expect_err("select check_item_lines('x')", U['app'], 'permission denied', 'check_item_lines not callable from frontend')
ok(val("select check_item_lines(E'AB-1/示範\\n\\nAB-2/示範/含斜線的名稱') is null", role='service_role') == 't', 'valid lines pass (extra slashes in name allowed)')

# happy path
d1 = val(submit(U['app'], QC, purpose="'提供給客戶'"), U['app'])
d2 = val(submit(U['app2'], QC), U['app2'])
ok(d1.startswith('DOC-') and d1.endswith('-001') and d2.endswith('-002'), f'doc numbers {d1} {d2}')
R1 = val(f"select id from requests where doc_no='{d1}'", role=None); R2 = val(f"select id from requests where doc_no='{d2}'", role=None)
ok(val(f"select status||'|'||stage1_result||'|'||stage2_result||'|'||is_external from requests where id='{R1}'", role=None) == '申請主管簽核中|待簽核|待第一關簽核|true', 'initial state + external flag')
ok(val(f"select string_agg(kind,',') from notifications n join profiles p on p.id=n.recipient_id where request_id='{R1}' and p.id='{U['qcmgr']}'", role=None) == '待第一關簽核', 'dept manager notified')

# visibility
ok(val("select count(*) from requests", U['app']) == '1', 'applicant sees only own request')
ok(val("select count(*) from requests", U['qcmgr']) == '2', 'dept manager sees dept requests')
ok(val("select count(*) from requests", U['dcc1']) == '2', 'dcc sees all')
ok(val("select count(*) from requests", U['admin']) == '0', 'admin (non-issuer) sees no requests')
ok(val(f"select count(*) from request_events where request_id='{R2}'", U['app']) == '0', 'cannot see others events')

# stage 1
expect_err(f"select review_request('{R1}', true)", U['devmgr'], '只有該部門主管', 'other manager cannot approve stage1')
expect_err(f"select review_request('{R1}', true)", U['app'], '只有該部門主管', 'applicant cannot approve own')
expect_err(f"select review_request('{R1}', false, '  ')", U['qcmgr'], '必須填寫原因', 'reject requires reason')
ok(val(f"select review_request('{R1}', true)", U['qcmgr']) == '核發主管簽核中', 'stage1 approve')
expect_err(f"select review_request('{R1}', true)", U['qcmgr'], '只有核發主管', 'stage1 manager cannot approve stage2')
expect_err(f"select withdraw_request('{R1}')", U['app'], '不能撤回', 'cannot withdraw after stage1')
expect_err(f"select deliver_request('{R1}', 'LINE')", U['dcc1'], '不能發放', 'cannot deliver before stage2')
ok(val(f"select count(*) from notifications where request_id='{R1}' and kind='待第二關簽核' and recipient_id='{U['devmgr']}'", role=None) == '1', 'issuer notified')
# stage 2
ok(val(f"select review_request('{R1}', true)", U['devmgr']) == '待文管發放', 'stage2 approve')
ok(val(f"select count(*) from notifications where request_id='{R1}' and kind='待發放'", role=None) == '2', 'both dcc notified')
expect_err(f"select review_request('{R1}', true)", U['devmgr'], '不能簽核', 'cannot approve twice')
expect_err(f"select deliver_request('{R1}', null)", U['dcc1'], '請選擇發放方式', 'deliver requires method')
expect_err(f"select deliver_request('{R1}', '其他')", U['dcc1'], '必須填寫說明', 'deliver 其他 requires note')
expect_err(f"select deliver_request('{R1}', 'LINE')", U['qcmgr'], '只有文管', 'non-dcc cannot deliver')
expect_err(f"select deliver_request('{R1}', 'Email')", U['dcc1'], '請選擇發放方式', 'old method Email no longer accepted')
expect_err(f"select deliver_request('{R1}', '雲端連結', null, 'https://drive.example.invalid/x')", U['dcc1'], '請選擇發放方式', 'old method 雲端連結 no longer accepted')
expect_err(f"select deliver_request('{R1}', 'LINE', null, repeat('x', 501))", U['dcc1'], '最多 500 字', 'delivery note max 500 chars')
ok(val(f"select deliver_request('{R1}', 'LINE', null, '  https://drive.example.invalid/abc  ')", U['dcc1']) == '已發放結案', 'dcc delivers by LINE with optional link')
ok(val(f"select delivery_note from requests where id='{R1}'", U['app']) == 'https://drive.example.invalid/abc', 'applicant sees trimmed delivery link')
expect_err(f"select deliver_request('{R1}', 'LINE')", U['dcc2'], '不能發放', 'second dcc cannot deliver again')
ok(val(f"select count(*) from notifications where request_id='{R1}' and kind='已發放' and recipient_id='{U['app']}'", role=None) == '1', 'applicant notified on delivery')
ok(val(f"select string_agg(action||coalesce(stage::text,''),',' order by id) from request_events where request_id='{R1}'", U['app']) == '送出,核准1,核准2,發放3', 'event log complete & visible to applicant')

# withdraw / reject paths
expect_err(f"select withdraw_request('{R2}')", U['app'], '只能撤回自己', 'cannot withdraw others')
ok(val(f"select withdraw_request('{R2}')", U['app2']) == '已撤回', 'withdraw before stage1')
expect_err(f"select review_request('{R2}', true)", U['qcmgr'], '不能簽核', 'cannot approve withdrawn')
d3 = val(submit(U['app'], QC), U['app']); R3 = val(f"select id from requests where doc_no='{d3}'", role=None)
val(f"select review_request('{R3}', true)", U['qcmgr'])
ok(val(f"select review_request('{R3}', false, '用途不明')", U['devmgr']) == '已駁回', 'stage2 reject')
ok(val(f"select string_agg(p.display_name,',' order by p.display_name) from notifications n join profiles p on p.id=n.recipient_id where request_id='{R3}' and kind='已駁回'", role=None) == '示範app,示範qcmgr', 'stage2 reject notifies applicant + stage1 manager')
# manager self-submit skips stage1
d4 = val(submit(U['qcmgr'], QC), U['qcmgr']); R4 = val(f"select id from requests where doc_no='{d4}'", role=None)
ok(val(f"select status||'|'||stage1_result from requests where id='{R4}'", role=None) == '核發主管簽核中|免簽', 'manager own request skips stage1')
expect_err(f"select withdraw_request('{R4}')", U['qcmgr'], '不能撤回', 'cannot withdraw after 免簽')

# 002：未啟用帳號只看得到自己
ok(val("select count(*) from departments", U['off']) == '0', 'inactive user cannot list departments')
ok(val("select count(*) from profiles", U['off']) == '1', 'inactive user sees only own profile')
ok(val("select count(*) from profiles", U['app']) == str(len(U)), 'active user sees all profiles')
ok(val("select count(*) from departments", U['app']) == '6', 'active user lists departments')

# 004：通知待發清單
expect_err("select * from claim_notifications(10)", U['admin'], 'permission denied', 'frontend cannot claim notifications')
expect_err("select finish_notification(1, true)", U['admin'], 'permission denied', 'frontend cannot finish notifications')
pending = val("select count(*) from notifications where sent_at is null", role=None)
got = val("select count(*) from claim_notifications(100)", role='service_role')
ok(got == pending and int(got) > 0, f'service_role claims all pending ({got})')
ok(val("select count(*) from claim_notifications(100)", role='service_role') == '0', 'claimed rows not re-claimed immediately')
nid = val("select min(id) from notifications", role=None)
val(f"select finish_notification({nid}, true)", role='service_role')
ok(val(f"select sent_at is not null and error is null from notifications where id={nid}", role=None) == 't', 'finish ok marks sent')
nid2 = val("select max(id) from notifications", role=None)
val(f"select finish_notification({nid2}, false, 'LINE 400')", role='service_role')
val(f"update notifications set last_attempt_at = now() - interval '2 minutes' where id={nid2}", role=None)
ok(val(f"select count(*) from claim_notifications(100) where id={nid2}", role='service_role') == '1', 'failed notification retried after 1 minute')
val(f"update notifications set attempts = 3, last_attempt_at = now() - interval '2 minutes' where id={nid2}", role=None)
ok(val(f"select count(*) from claim_notifications(100) where id={nid2}", role='service_role') == '0', 'gives up after 3 attempts')
ok(val(f"select count(*) from claim_notifications(100) c join notifications n on n.id=c.id where n.sent_at is not null", role='service_role') == '0', 'sent notifications never re-claimed')

# 005：管理看板
expect_err("select dashboard_data()", U['app'], '沒有權限', 'applicant cannot view dashboard')
expect_err("select count(*) from export_requests()", U['qcmgr'], '沒有權限', 'dept manager (non-issuer) cannot export')
expect_err("select dashboard_data()", None, 'permission denied', 'anon cannot call dashboard', role='anon')
ok(val("select dashboard_data()->'kpi'->>'total'", U['admin']) == val("select count(*) from requests", role=None), 'admin dashboard total matches')
ok(val("select (dashboard_data()->'kpi'->>'total')::int > 0", U['dcc1']) == 't', 'dcc can view dashboard')
# 歷史資料：固定時間，驗證處理時間與品號統計
val(f"""insert into requests (doc_no, created_at, applicant_id, department_id, data_types, items, purpose, formats,
      external_note, status, stage1_result, stage1_by, stage1_at, stage2_result, stage2_by, stage2_at,
      delivery_method, delivered_by, delivered_at) values
  ('DOC-20250105-901', '2025-01-05 01:00+00', '{U['app']}', {QC}, array['圖面'], E'HX-001/示範甲\\nHX-002/示範乙', '提供給客戶', array['2D PDF'],
   '示範客戶A', '已發放結案', '已核准', '{U['qcmgr']}', '2025-01-05 03:00+00', '已核准', '{U['devmgr']}', '2025-01-05 07:00+00',
   'Email', '{U['dcc1']}', '2025-01-05 08:00+00'),
  ('DOC-20250210-902', '2025-02-10 01:00+00', '{U['app']}', {QC}, array['材質證明'], 'hx-001/示範甲 Rev.B', '提供給客戶', array['2D PDF'],
   '示範客戶A', '已發放結案', '已核准', '{U['qcmgr']}', '2025-02-10 02:00+00', '已核准', '{U['devmgr']}', '2025-02-10 03:00+00',
   'Email', '{U['dcc1']}', '2025-02-10 13:00+00')""", role=None)
val("""insert into requests (doc_no, created_at, applicant_id, department_id, data_types, items, purpose, formats,
      status, stage1_result, stage1_by, stage1_at, stage1_reason) values
  ('DOC-20250211-903', '2025-02-11 01:00+00', '"""+U['app']+"""', """+QC+""", array['圖面'], 'HX-003/示範丙', '設計參考', array['2D PDF'],
   '已駁回', '已駁回', '"""+U['qcmgr']+"""', '2025-02-11 05:00+00', '用途不明')""", role=None)
D = "dashboard_data('2025-01-01', '2025-02-28')"
ok(val(f"select {D}->'kpi'->>'total'", U['admin']) == '3', 'date filter: 3 requests in Jan-Feb 2025')
ok(val(f"select string_agg(m->>'month'||':'||(m->>'total'), ',') from jsonb_array_elements({D}->'monthly') m", U['admin']) == '2025-01:1,2025-02:2', 'monthly series incl. counts')
ok(val(f"select {D}->'speed'->'stage1'->>'avg_hours'", U['admin']) == '2.3', 'stage1 avg hours (2,1,4)/3')
ok(val(f"select {D}->'speed'->'issue'->>'avg_hours'", U['admin']) == '5.5', 'issue avg hours (1,10)/2')
ok(val(f"select {D}->'speed'->'total'->>'median_hours'", U['admin']) == '9.5', 'total median hours (7,12)')
ok(val(f"select ({D}->'top_items'->0->>'part')||'|'||({D}->'top_items'->0->>'n')||'|'||({D}->'top_items'->0->>'name')", U['admin']) == 'HX-001|2|示範甲 Rev.B', 'top item merges case, latest name')
ok(val(f"select ({D}->'external_targets'->0->>'label')||'|'||({D}->'external_targets'->0->>'n')", U['admin']) == '示範客戶A|2', 'external targets')
ok(val(f"select ({D}->'reject_reasons'->0->>'label')||'|'||({D}->'kpi'->>'rejected_stage1')||'|'||({D}->'kpi'->>'decided')", U['admin']) == '用途不明|1|3', 'reject reasons and counts')
ok(val("select count(*) from export_requests('2025-01-01', '2025-02-28')", U['devmgr']) == '3', 'export respects date range')
ok(val("select applicant||'|'||department||'|'||coalesce(delivered_by,'') from export_requests('2025-01-05', '2025-01-05')", U['devmgr']) == '示範app|品管課|示範dcc1', 'export resolves names')
ok(val("select dashboard_data('2030-01-01','2030-01-31')->'kpi'->>'total'", U['admin']) == '0', 'empty range ok')

# stats
expect_err("select request_stats()", U['app'], '沒有權限', 'applicant cannot see stats')
st = val("select request_stats()->>'total'||','||(request_stats()->>'issued')", U['admin'])
ok(st == '7,3', 'admin sees stats ' + st)
# admin
ok(val(f"with u as (update profiles set is_admin=true where id='{U['app']}' returning 1) select count(*) from u", U['app']) == '0', 'non-admin cannot change roles')
ok(val(f"with u as (update profiles set is_dcc=true where id='{U['app2']}' returning 1) select count(*) from u", U['admin']) == '1', 'admin can change roles')
expect_err(f"update profiles set line_user_id='U'||repeat('0',32) where id='{U['app2']}'", U['admin'], 'permission denied', 'admin cannot change line_user_id')
ok(val("with u as (insert into departments(name) values ('測試課') returning 1) select count(*) from u", U['admin']) == '1', 'admin can add department')
expect_err("insert into departments(name) values ('測試課2')", U['app'], 'row-level security', 'non-admin cannot add department')
# 新帳號（待啟用）自動通知系統管理員；已啟用的帳號不通知
ok(val(f"select count(*) from notifications where kind='新帳號待啟用' and subject_id='{U['off']}' and recipient_id='{U['admin']}'", role=None) == '1', 'new pending account notifies admin')
ok(val(f"select count(*) from notifications where kind='新帳號待啟用' and subject_id<>'{U['off']}'", role=None) == '0', 'active accounts do not notify admins')
NEW = str(uuid.uuid4())
val(f"insert into auth.users values ('{NEW}'); insert into public.profiles (id,line_user_id,display_name,active) values ('{NEW}','U{uuid.uuid4().hex}','示範新人',false);", role=None)
ok(val(f"select kind||'|'||subject_name||'|'||(doc_no is null)::text from claim_notifications(100) where kind='新帳號待啟用'", role='service_role') == '新帳號待啟用|示範新人|true', 'claim returns new-account notice without request')
expect_err(f"insert into notifications (recipient_id, kind) values ('{U['admin']}', '新帳號待啟用')", None, 'notifications_target_check', 'new-account notice requires subject', role=None)
expect_err(f"select _notify_new_account()", U['admin'], 'permission denied', 'trigger function not callable')

# 管理設定的防呆（008）
expect_err(f"update profiles set is_admin=false where id='{U['admin']}'", U['admin'], '至少要保留一位', 'cannot remove the last admin')
expect_err(f"update profiles set active=false where id='{U['admin']}'", U['admin'], '至少要保留一位', 'cannot deactivate the last admin')
ok(val(f"with u as (update profiles set is_admin=true where id='{U['app2']}' returning 1) select count(*) from u", U['admin']) == '1', 'admin grants admin to another user')
ok(val(f"with u as (update profiles set is_admin=false where id='{U['admin']}' returning 1) select count(*) from u", U['admin']) == '1', 'admin can step down when another admin exists')
ok(val(f"with u as (update profiles set is_admin=true where id='{U['admin']}' returning 1) select count(*) from u", U['app2']) == '1', 'new admin restores the first admin')
expect_err(f"update profiles set active=false where id='{U['qcmgr']}'", U['admin'], '品管課', 'cannot deactivate a department manager')
expect_err(f"update departments set manager_id='{U['off']}' where id={BUY}", U['admin'], '必須是已啟用', 'department manager must be active')
ok(val(f"with u as (update departments set manager_id='{U['app2']}' where id={BUY} returning 1) select count(*) from u", U['admin']) == '1', 'admin sets department manager')
# 啟用帳號 → 通知本人
ok(val(f"with u as (update profiles set active=true where id='{U['off']}' returning 1) select count(*) from u", U['admin']) == '1', 'admin activates account')
ok(val(f"select count(*) from notifications where kind='帳號已開通' and recipient_id='{U['off']}' and subject_id='{U['off']}'", role=None) == '1', 'activation notifies the user')
ok(val(f"select kind||'|'||subject_name from claim_notifications(100) where kind='帳號已開通'", role='service_role') == '帳號已開通|示範off', 'claim returns activation notice')
ok(val(f"with u as (update profiles set is_dcc=true where id='{U['off']}' returning 1) select count(*) from u", U['admin']) == '1' and
   val(f"select count(*) from notifications where kind='帳號已開通' and recipient_id='{U['off']}'", role=None) == '1', 'role changes do not re-notify')
expect_err(f"select _guard_profile_update()", U['admin'], 'permission denied', 'guard functions not callable')

# 申請查詢（009）：範圍沿用 RLS
def total(uid, args=''):
    return val(f"select search_requests({args})->>'total'", uid)
ok(total(U['app']) == val(f"select count(*) from requests where applicant_id='{U['app']}'", role=None), 'search: applicant sees only own requests')
ok(total(U['qcmgr']) == val(f"select count(*) from requests where department_id={QC} or applicant_id='{U['qcmgr']}'", role=None), 'search: department manager sees own department')
ok(total(U['devmgr']) == val("select count(*) from requests", role=None), 'search: issuer sees all')
ok(total(U['dcc1']) == val("select count(*) from requests", role=None), 'search: dcc sees all')
ok(total(U['devmgr'], "p_status => '進行中'") == val("select count(*) from requests where status in ('申請主管簽核中','核發主管簽核中','待文管發放')", role=None), 'search: 進行中 filter')
ok(total(U['devmgr'], "p_status => '已駁回'") == val("select count(*) from requests where status='已駁回'", role=None), 'search: status filter')
ok(total(U['devmgr'], f"p_department_id => {QC}::smallint") == val(f"select count(*) from requests where department_id={QC}", role=None), 'search: department filter')
D1 = val(f"select doc_no from requests where id='{R1}'", role=None)
ok(total(U['devmgr'], f"p_q => '{D1[-7:]}'") == '1', 'search: by doc number')
ok(total(U['devmgr'], "p_q => 'ab-cd-123456'") == val("select count(*) from requests where items ilike '%ab-cd-123456%'", role=None), 'search: by part number, case-insensitive')
ok(total(U['devmgr'], "p_q => '示範app'") == val("select count(*) from requests r join profiles a on a.id=r.applicant_id where a.display_name like '示範app%'", role=None), 'search: by applicant name (partial match)')
ok(total(U['devmgr'], "p_q => '%'") == '0', 'search: % is literal, not a wildcard')
ok(val("select jsonb_array_length(search_requests(p_limit => 2)->'rows')", U['devmgr']) == '2', 'search: limit')
ok(val("select (search_requests(p_limit => 1, p_offset => 1)->'rows'->0->>'doc_no') = (search_requests(p_limit => 2)->'rows'->1->>'doc_no')", U['devmgr']) == 't', 'search: offset pages')
ok(val("select search_requests(p_limit => 1)->'rows'->0->'applicant'->>'display_name' is not null", U['devmgr']) == 't', 'search: rows include applicant name')
expect_err("select search_requests()", None, 'permission denied', 'search: anon cannot call', role='anon')

# 文管認領（010）
DOCC = val(submit(U['app'], QC), U['app'])
RC = val(f"select id from requests where doc_no='{DOCC}'", role=None)
expect_err(f"select claim_request('{RC}')", U['dcc1'], '不能認領', 'cannot claim before approvals')
val(f"select review_request('{RC}', true)", U['qcmgr']); val(f"select review_request('{RC}', true)", U['devmgr'])
expect_err(f"select claim_request('{RC}')", U['qcmgr'], '只有文管', 'non-dcc cannot claim')
ok(val(f"select claim_request('{RC}')", U['dcc1']) == '已認領', 'dcc claims')
ok(val(f"select claim_request('{RC}')", U['dcc1']) == '已認領', 'claiming again is harmless')
expect_err(f"select claim_request('{RC}')", U['dcc2'], '已由 示範dcc1 認領', 'other dcc cannot claim a claimed request')
expect_err(f"select claim_request('{RC}', false)", U['dcc2'], '只有認領的人', 'other dcc cannot unclaim')
ok(val(f"select claimed_by = '{U['dcc1']}' and claimed_at is not null from requests where id='{RC}'", U['app']) == 't', 'applicant can see who claimed')
ok(val(f"select search_requests(p_q => '{DOCC}')->'rows'->0->'claimed_by_profile'->>'display_name'", U['devmgr']) == '示範dcc1', 'search shows claimer')
ok(val(f"select claim_request('{RC}', false)", U['dcc1']) == '已取消認領', 'claimer can unclaim')
ok(val(f"select claim_request('{RC}')", U['dcc2']) == '已認領', 'after unclaim another dcc can claim')
ok(val(f"select deliver_request('{RC}', '紙本或實體')", U['dcc1']) == '已發放結案', 'claim does not block delivery by another dcc')
expect_err(f"select claim_request('{RC}')", U['dcc1'], '不能認領', 'cannot claim after delivery')
ok(val(f"select string_agg(action, ',' order by id) from request_events where request_id='{RC}' and stage=3", U['app']) == '認領,取消認領,認領,發放', 'claim events logged')
expect_err(f"select claim_request('{RC}')", None, 'permission denied', 'anon cannot claim', role='anon')

# 產品主檔與逐筆品項（011）
val("""insert into products (code, category, category_name, name, spec) values
  ('FA-T1/23-2', 'FA', '模板零配件', '示範六角螺絲 W1/2', '電'),
  ('AB-100a', 'AB', '示範類別', '示範小a零件', null),
  ('AB-100A', 'AB', '示範類別', '示範大A零件', '黑'),
  ('DW-001', 'DW', '示範類別', '示範槽鋼 2000', '紅丹漆'),
  ('OLD-1', 'DW', '示範類別', '示範停用品', null);
  update products set active = false where code = 'OLD-1';""", role=None)
def sp(q, uid=None):
    return val(f"select coalesce(string_agg(x->>'code', ',' order by ord), '-') from jsonb_array_elements(search_products('{q}')) with ordinality as t(x, ord)", uid or U['app'])
ok(sp('AB-100A') == 'AB-100A,AB-100a', 'search_products: exact code (case-sensitive) first')
ok(sp('槽鋼 2000') == 'DW-001', 'search_products: all words must match (name)')
ok(sp('紅丹') == 'DW-001', 'search_products: matches spec')
ok(sp('fa-t1/23') == 'FA-T1/23-2', 'search_products: code with slash, case-insensitive')
ok(sp('OLD-1') == '-', 'search_products: inactive products hidden')
ok(sp('%') == '-' and sp('   ') == '-', 'search_products: % literal, blank returns nothing')
expect_err("select search_products('AB')", None, 'permission denied', 'search_products: anon denied', role='anon')
# 模糊搜尋（024）：忽略符號、空白、全形；打錯一兩個字找得到相近的，並標 fuzzy
val("insert into products (code, category, category_name, name, spec) values ('FA-176426', 'FA', '示範類別', '示範平面調整座', 'φ20x40mm')", role=None)
ok(sp('dw001') == 'DW-001' and sp('槽鋼2000') == 'DW-001' and sp('ＤＷ－００１') == 'DW-001', 'search_products: ignores dashes, spaces, full-width')
ok(sp('φ20*40') == 'FA-176426' and sp('Ø20 X 40') == 'FA-176426', 'search_products: * × X and Ø treated alike')
ok(sp('fa176462') == 'FA-176426' and sp('平面調整坐') == 'FA-176426' and sp('平面調正座') == 'FA-176426', 'search_products: tolerates a typo (相近)')
ok(sp('fa176') == 'FA-176426' and sp('平面座') == '-', 'search_products: short words must match exactly')
ok(val("select string_agg(x->>'fuzzy', ',') from jsonb_array_elements(search_products('平面調整坐')||search_products('平面調整座')) x", U['app']) == 'true,false',
   'search_products: typo matches are marked fuzzy')
ok(sp('2001') == '-' and sp('槽鋼 3000') == '-', 'search_products: numbers are not fuzzy-matched')
val("update products set name = '示範萬向調整座' where code = 'FA-176426'", role=None)
ok(sp('萬向調整') == 'FA-176426' and sp('平面調整座') == '-', 'search_products: search text follows product updates')
ok(sp('dw001', str(uuid.uuid4())) == '-', 'search_products: user without an active account gets nothing')
expect_err("select * from product_search_keys", U['app'], 'permission denied', 'product_search_keys: not readable directly')
val("delete from products where code = 'FA-176426'", role=None)
ok(val("select count(*) from product_search_keys where code = 'FA-176426'", role=None) == '0' and
   val("select count(*) from product_search_keys", role=None) == val("select count(*) from products", role=None), 'product_search_keys: kept in sync')
expect_err("select * from products", None, 'permission denied', 'products: anon cannot read', role='anon')
expect_err("insert into products (code, name) values ('X-1', 'x')", U['admin'], 'permission denied', 'products: no direct writes')
ok(val("select product_summary()->>'total'||','||(product_summary()->>'active')", U['admin']) == '5,4', 'product_summary counts')

def items_submit(uid, items_json):
    return f"select submit_request_items({QC}::smallint, null, array['圖面'], '{items_json}'::jsonb, '設計參考', null, array['2D PDF'], null, null, null)"
DOCI = val(items_submit(U['app'], '[{"code":"FA-T1/23-2","name":"示範六角螺絲 W1/2 電","note":"急用"},{"code":"AB-100a","name":"示範小a零件"},{"code":"AB-100A","name":"示範大A零件 黑"},{"code":"NEW-9","name":"手動新零件"}]'), U['app'])
ok(DOCI.startswith('DOC-'), 'submit_request_items: submits ' + DOCI)
RI = val(f"select id from requests where doc_no='{DOCI}'", role=None)
ok(val(f"select string_agg(seq||':'||code||':'||from_master::text||':'||coalesce(note,''), '|' order by seq) from request_items where request_id='{RI}'", U['app'])
   == '1:FA-T1/23-2:true:急用|2:AB-100a:true:|3:AB-100A:true:|4:NEW-9:false:', 'submit_request_items: items stored with master flag (case-sensitive)')
ok(val(f"select split_part(items, E'\\n', 1) from requests where id='{RI}'", U['app']) == 'FA-T1/23-2/示範六角螺絲 W1/2 電', 'submit_request_items: items text kept for notifications')
ok(val(f"select count(*) from request_items where request_id='{RI}'", U['admin']) == '0', 'request_items: users who cannot see the request cannot read its items')
ok(val(f"select count(*) from request_items where request_id='{RI}'", U['qcmgr']) == '4', 'request_items: department manager can read')
expect_err(items_submit(U['app'], '[]'), U['app'], '至少填寫 1 筆', 'submit_request_items: requires at least one item')
eleven = '[' + ','.join(f'{{"code":"X-{i}","name":"n{i}"}}' for i in range(11)) + ']'
expect_err(items_submit(U['app'], eleven), U['app'], '最多 10 筆', 'submit_request_items: max 10 items')
expect_err(items_submit(U['app'], '[{"code":" ","name":"x"}]'), U['app'], '第 1 筆缺少產品編碼', 'submit_request_items: code required')
expect_err(items_submit(U['app'], '[{"code":"A-1","name":"x"},{"code":"B-1","name":""}]'), U['app'], '第 2 筆缺少品名', 'submit_request_items: name required')
expect_err(items_submit(U['app'], '[{"code":"A-1","name":"x"},{"code":"A-1","name":"y"}]'), U['app'], '第 2 筆與第 1 筆的產品編碼重複', 'submit_request_items: exact duplicate rejected')
expect_err(items_submit(U['app'], '[{"code":"A-1","name":"x\\ny"}]'), U['app'], '不能有換行', 'submit_request_items: no newline')
expect_err(items_submit(U['app'], '[{"code":"' + 'A'*41 + '","name":"x"}]'), U['app'], '最多 40 字', 'submit_request_items: code max 40')
expect_err(items_submit(U['off'], '[{"code":"A-1","name":"x"}]').replace(str(QC), str(QC)), None, 'permission denied', 'submit_request_items: anon denied', role='anon')
top = val("select string_agg((x->>'part')||'='||(x->>'n'), ',') from jsonb_array_elements(dashboard_data()->'top_items') x where x->>'part' in ('FA-T1/23-2','AB-100a','AB-100A')", U['devmgr'])
ok(top is not None and 'FA-T1/23-2=1' in top and 'AB-100a=1' in top and 'AB-100A=1' in top, 'dashboard top items use request_items (slash, case-sensitive): ' + str(top))
ok(val(f"select search_requests(p_q => '急用')->'rows'->0->'request_items'->0->>'code'", U['devmgr']) == 'FA-T1/23-2', 'search_requests: matches item note and returns items')

# 匯入（系統管理員）
rows = '[{"code":"DW-001","name":"示範槽鋼 2000 改","spec":"紅丹漆"},{"code":"DW-002","category_name":"示範類別","name":"示範新槽鋼"}]'
expect_err(f"select import_products('{rows}')", U['app'], '只有系統管理員', 'import_products: non-admin denied')
ok(val(f"select import_products('{rows}')->>'added'", U['admin']) == '1', 'import_products: adds new and updates existing')
ok(val("select name from products where code='DW-001'", role=None) == '示範槽鋼 2000 改', 'import_products: updates name')
expect_err("select deactivate_missing_products(array[]::text[])", U['admin'], '清單是空的', 'deactivate_missing_products: empty list refused')
ok(val("select deactivate_missing_products(array['DW-001','DW-002','FA-T1/23-2'])", U['admin']) == '2', 'deactivate_missing_products: deactivates others')
ok(sp('AB-100') == '-', 'deactivated products disappear from search')
ok(val(f"select import_products('[{{\"code\":\"AB-100a\",\"name\":\"示範小a零件\"}}]')->>'added'", U['admin']) == '0' and sp('AB-100a') == 'AB-100a', 'reimport reactivates a product')

# 各產品分類調閱次數（012）
# 舊申請：用原本的「品號/名稱」文字送出，品號大小寫不同也要對到主檔
val(submit(U['app'], QC).replace("'AB-CD-123456-1/示範固定座'", "'dw-002/舊寫法的槽鋼'"), U['app'])
def cat(label):
    return val(f"select coalesce((select (x->>'items')||'/'||(x->>'requests') from jsonb_array_elements(dashboard_categories()->'categories') x where x->>'label' = '{label}'), '-')", U['devmgr'])
ok(cat('模板零配件') == '1/1', 'categories: item matched by exact code (inactive product still counted)')
ok(cat('示範類別') == '2/2', 'categories: new item + legacy text matched case-insensitively')
ok(cat('未分類') == '1/1', 'categories: product without category shown as 未分類')
ok(int(val("select dashboard_categories()->>'unmatched'", U['devmgr'])) >= 1, 'categories: codes not in product master counted separately')
ok(val("select (dashboard_categories()->>'total')::int = (dashboard_categories()->>'unmatched')::int + (select coalesce(sum((x->>'items')::int), 0) from jsonb_array_elements(dashboard_categories()->'categories') x)", U['devmgr']) == 't',
   'categories: total = matched + unmatched')
ok(val("select dashboard_categories('2000-01-01', '2000-01-31')->>'total'", U['devmgr']) == '0', 'categories: date range filter')
expect_err("select dashboard_categories()", U['app'], '沒有權限', 'categories: applicant denied')
expect_err("select dashboard_categories()", None, 'permission denied', 'categories: anon denied', role='anon')

# 手機主畫面 App 的一次性登入碼（013）
code = val("select create_login_code()->>'code'", U['app'])
ok(len(code) == 8 and all(ch in '23456789ABCDEFGHJKMNPQRSTUVWXYZ' for ch in code), 'login code: 8 chars without ambiguous letters (' + code + ')')
ok(val(f"select count(*) from login_codes where code_hash = '{code}'", role=None) == '0', 'login code: only the hash is stored')
expect_err("select count(*) from login_codes", U['app'], 'permission denied', 'login code: table not readable by users')
expect_err(f"select redeem_login_code('{code}')", U['app'], 'permission denied', 'login code: users cannot redeem')
expect_err("select create_login_code()", None, 'permission denied', 'login code: anon cannot create', role='anon')
lid = val(f"select line_user_id from profiles where id = '{U['app']}'", role=None)
ok(val(f"select redeem_login_code('{code[:4].lower()}-{code[4:]}')->>'line_user_id'", role='service_role') == lid, 'login code: redeem (dash and lowercase ok) returns the LINE user')
ok(val(f"select coalesce(redeem_login_code('{code}')::text, 'null')", role='service_role') == 'null', 'login code: single use')
c1 = val("select create_login_code()->>'code'", U['app2'])
c2 = val("select create_login_code()->>'code'", U['app2'])
ok(val(f"select coalesce(redeem_login_code('{c1}')::text, 'null')", role='service_role') == 'null', 'login code: getting a new code voids the old one')
ok(val(f"select redeem_login_code('{c2}')->>'user_id'", role='service_role') == U['app2'], 'login code: newest code works')
c3 = val("select create_login_code()->>'code'", U['qcmgr'])
val("update login_codes set expires_at = now() - interval '1 second' where used_at is null", role=None)
ok(val(f"select coalesce(redeem_login_code('{c3}')::text, 'null')", role='service_role') == 'null', 'login code: expired code refused')
val("insert into login_code_failures (at) select now() from generate_series(1, 30)", role=None)
c4 = val("select create_login_code()->>'code'", U['qcmgr'])
ok(val(f"select redeem_login_code('{c4}')->>'error'", role='service_role') == 'throttled', 'login code: too many failures pauses redeeming')
val("delete from login_code_failures", role=None)
ok(val(f"select redeem_login_code('{c4}')->>'user_id'", role='service_role') == U['qcmgr'], 'login code: works again after the pause')
val(f"update login_codes set created_at = now() where user_id = '{U['dcc1']}'", role=None)
val(f"insert into login_codes (code_hash, user_id, expires_at) select 'h' || g, '{U['dcc1']}', now() from generate_series(1, 10) g", role=None)
expect_err("select create_login_code()", U['dcc1'], '太頻繁', 'login code: rate limited to 10 per hour')

# concurrency of doc numbers
import concurrent.futures as cf
with cf.ThreadPoolExecutor(8) as ex:
    nos = list(ex.map(lambda _: val(submit(U['app'], QC), U['app']), range(8)))
ok(len(set(nos)) == 8 and all(n.startswith('DOC-') for n in nos), 'concurrent submits get unique doc numbers')
# 文管休假模式（016）
RID = val("select id from requests order by created_at limit 1", role=None)
def dcc_notified():
    val("delete from notifications where kind = '待發放'", role=None)
    val(f"select public._notify_dcc('{RID}')", role=None)
    return set(val("select coalesce(string_agg(recipient_id::text, ',' order by recipient_id), '') from notifications where kind = '待發放'", role=None).split(',')) - {''}
ALL_DCC = set(val("select string_agg(id::text, ',') from profiles where active and is_dcc", role=None).split(','))
ok(len(ALL_DCC) >= 2 and dcc_notified() == ALL_DCC, f'away: all {len(ALL_DCC)} active dcc notified normally')
ok(val("select set_away((now() at time zone 'Asia/Taipei')::date + 3)", U['dcc1']) != '', 'away: dcc sets own leave until a date')
ok(dcc_notified() == ALL_DCC - {U['dcc1']}, 'away: dcc on leave is skipped')
val("update profiles set away_until = 'infinity' where active and is_dcc", role=None)
ok(dcc_notified() == ALL_DCC, 'away: everyone on leave -> notify all anyway')
val("update profiles set away_until = null where active and is_dcc", role=None)
val(f"update profiles set away_until = (now() at time zone 'Asia/Taipei')::date - 1 where id = '{U['dcc1']}'", role=None)
ok(dcc_notified() == ALL_DCC, 'away: leave ends automatically after the date')
ok(val(f"select set_away('infinity', '{U['dcc1']}')", U['admin']) == 'infinity', 'away: admin sets leave for a dcc')
ok(dcc_notified() == ALL_DCC - {U['dcc1']}, 'away: admin-set leave honored')
expect_err(f"select set_away(null, '{U['dcc1']}')", U['dcc2'], '只能設定自己', 'away: dcc cannot change another dcc')
expect_err("select set_away('infinity')", U['app'], '只給文管', 'away: only for dcc')
expect_err("select set_away('2000-01-01')", U['dcc2'], '不能早於今天', 'away: end date cannot be in the past')
expect_err("select set_away(null)", None, 'permission denied', 'away: anon denied', role='anon')
expect_err(f"update profiles set away_until = null where id = '{U['dcc1']}'", U['dcc1'], 'permission denied', 'away: column not directly writable')
ok(val(f"select away_until from profiles where id = '{U['dcc1']}'", U['app']) == 'infinity', 'away: visible to signed-in users')
val(f"select set_away(null, '{U['dcc1']}')", U['admin'])
val("delete from notifications where kind = '待發放'", role=None)

# 自動備份（017）
expect_err("select backup_export('bk_x')", None, '備份碼錯誤', 'backup: refused before a token exists', role='anon')
expect_err("select create_backup_token()", U['app'], '只有系統管理員', 'backup: only admins create tokens')
expect_err("select backup_status()", U['app'], '只有系統管理員', 'backup: only admins see status')
TOK = val("select create_backup_token()", U['admin'])
ok(TOK.startswith('bk_') and len(TOK) == 67, 'backup: admin gets a long random token')
ok(val("select count(*) from backup_settings where token_hash = '" + TOK + "'", role=None) == '0', 'backup: only the hash is stored')
expect_err("select backup_export('bk_wrong')", None, '備份碼錯誤', 'backup: wrong token refused', role='anon')
ok(val("select backup_status()->>'last_backup_at' is null", U['admin']) == 't', 'backup: status before first backup')
got = val(f"select (select string_agg(k || '=' || jsonb_array_length(v), ',' order by k) from jsonb_each(backup_export('{TOK}')->'tables') as t(k, v))", None, role='anon')
cnt = val("select string_agg(t || '=' || n, ',' order by t) from (values ('departments', (select count(*) from departments)), ('products', (select count(*) from products)), ('profiles', (select count(*) from profiles)), ('request_events', (select count(*) from request_events)), ('request_items', (select count(*) from request_items)), ('requests', (select count(*) from requests))) v(t, n)", role=None)
if val("select to_regclass('public.test_reports') is not null", role=None) == 't':
    cnt = val("select string_agg(t || '=' || n, ',' order by t) from (values ('departments', (select count(*) from departments)), ('products', (select count(*) from products)), ('profiles', (select count(*) from profiles)), ('request_events', (select count(*) from request_events)), ('request_items', (select count(*) from request_items)), ('request_test_reports', (select count(*) from request_test_reports)), ('requests', (select count(*) from requests)), ('test_reports', (select count(*) from test_reports))) v(t, n)", role=None)
if val("select to_regclass('public.dev_cases') is not null", role=None) == 't':   # 027：開發確認的資料表也要在備份裡
    cnt = val("select string_agg(t || '=' || n, ',' order by t) from (values ('departments', (select count(*) from departments)), ('dev_acks', (select count(*) from dev_acks)), ('dev_cases', (select count(*) from dev_cases)), ('dev_events', (select count(*) from dev_events)), ('dev_files', (select count(*) from dev_files)), ('dev_revisions', (select count(*) from dev_revisions)), ('dev_signatures', (select count(*) from dev_signatures)), ('products', (select count(*) from products)), ('profiles', (select count(*) from profiles)), ('request_events', (select count(*) from request_events)), ('request_items', (select count(*) from request_items)), ('request_test_reports', (select count(*) from request_test_reports)), ('requests', (select count(*) from requests)), ('test_reports', (select count(*) from test_reports))) v(t, n)", role=None)
ok(got == cnt, 'backup: export has every row of every table (' + got + ')')
ok(val(f"select backup_export('{TOK}')->'tables'->'profiles'->0 ? 'line_user_id'", None, role='anon') == 't', 'backup: profiles include LINE id for restore')
ok(val("select (backup_status()->>'last_backup_at') is not null", U['admin']) == 't', 'backup: status shows last backup time')
expect_err("update backup_settings set token_hash = null", U['admin'], 'permission denied', 'backup: settings not writable directly')
val("update backup_settings set day_count = 24, day = (now() at time zone 'Asia/Taipei')::date", role=None)
expect_err(f"select backup_export('{TOK}')", None, '太多次', 'backup: at most 24 exports a day', role='anon')
val("update backup_settings set day = day - 1", role=None)
ok(val(f"select backup_export('{TOK}') ? 'tables'", None, role='anon') == 't', 'backup: limit resets the next day')
TOK2 = val("select create_backup_token()", U['admin'])
expect_err(f"select backup_export('{TOK}')", None, '備份碼錯誤', 'backup: old token stops working after regenerating', role='anon')
ok(val(f"select backup_export('{TOK2}') ? 'tables'", None, role='anon') == 't', 'backup: new token works')
# 018：備份附上和看板匯出一樣的申請概況
val("insert into notifications (request_id, recipient_id, kind) select r.id, r.applicant_id, '已發放' from requests r order by r.created_at desc limit 1", role=None)
ok(val("select array_to_string(formats, '、') <> '' from claim_notifications(100) where kind = '已發放' limit 1", role='service_role') == 't', 'claim_notifications returns formats for LINE messages')
ok(val(f"select jsonb_array_length(backup_export('{TOK2}')->'export')", None, role='anon') == val("select count(*) from requests", role=None), 'backup: export sheet has every request')
ok(val(f"select backup_export('{TOK2}')->'export'->0->>'doc_no'", None, role='anon') == val("select doc_no from requests order by created_at desc limit 1", role=None), 'backup: export sheet newest first')
ok(val(f"select (select string_agg(k, ',' order by k) from jsonb_object_keys(backup_export('{TOK2}')->'export'->0) k) = (select string_agg(attname, ',' order by attname) from (select unnest(proargnames[3:]) attname from pg_proc where proname = 'export_requests') z)", None, role='anon') == 't', 'backup: export sheet has the same columns as 看板匯出')
ok(val("select count(*) = (select count(*) from requests) from export_requests()", U['devmgr']) == 't', 'export_requests still works for dashboard roles')
expect_err("select count(*) from _export_rows()", U['admin'], 'permission denied', 'backup: _export_rows not callable from the web')

# 測試報告（019）
def tr_submit(types, items, reports, other='null'):
    return f"select submit_request_items({QC}::smallint, null, array[{types}], '{items}'::jsonb, '設計參考', null, array['2D PDF'], null, null, null, {reports}, {other})"
TR1 = val("select id from test_reports where category = '施工架'", role=None)
TR2 = val("select id from test_reports where category = '支撐架'", role=None)
ok(val("select string_agg(category || ':' || name, ',' order by sort_order) from test_reports", U['app']) == '施工架:圓盤系統施工架 48.6,支撐架:圓盤系統支撐架 48、60.2', 'test reports: seeded list visible to users')
expect_err("select path from test_reports", U['app'], 'permission denied', 'test reports: path column hidden from users')
expect_err("select * from test_report_paths()", U['app'], '只有文管與系統管理員', 'test reports: applicants cannot see paths')
ok(val(f"select path from test_report_paths() where id = {TR1}", U['dcc1']).startswith('\\\\Sucoot-rs1619\\管理部-新\\開發部\\'), 'test reports: dcc sees the NAS path')
expect_err("select count(*) from test_reports", None, 'permission denied', 'test reports: anon denied', role='anon')
DTR = val(tr_submit("'測試報告'", '[]', f"array[{TR1},{TR2}]::smallint[]"), U['app'])
ok(DTR.startswith('DOC-'), 'test reports: report-only request needs no products (' + DTR + ')')
ok(val(f"select items from requests where doc_no = '{DTR}'", U['app']) == '測試報告/成功大學 圓盤系統支撐架 48、60.2' or 
   val(f"select replace(items, E'\\n', '|') from requests where doc_no = '{DTR}'", U['app']) == '測試報告/成功大學 圓盤系統施工架 48.6|測試報告/成功大學 圓盤系統支撐架 48、60.2', 'test reports: items text names the reports')
ok(val(f"select string_agg(category, ',' order by category) from request_test_reports t join requests r on r.id = t.request_id where r.doc_no = '{DTR}'", U['app']) == '支撐架,施工架', 'test reports: selections stored and visible to the applicant')
expect_err(f"select count(*) from request_test_reports t join requests r on r.id = t.request_id where r.doc_no = '{DTR}'", None, 'permission denied', 'test reports: selections hidden from anon', role='anon')
STR = str(uuid.uuid4())
val(f"insert into auth.users values ('{STR}'); insert into profiles (id, line_user_id, display_name, active) values ('{STR}', 'U{uuid.uuid4().hex}', '示範旁人', true)", role=None)
ok(val(f"select count(*) from request_test_reports t join requests r on r.id = t.request_id where r.doc_no = '{DTR}'", STR) == '0', 'test reports: other applicants cannot see selections')
DTO = val(tr_submit("'測試報告'", '[]', 'null', "'委外 A/B 試驗'"), U['app'])
ok(val(f"select items || '|' || test_report_other from requests where doc_no = '{DTO}'", U['app']) == '測試報告/委外 A／B 試驗|委外 A/B 試驗', 'test reports: 其他 description accepted')
expect_err(tr_submit("'測試報告'", '[]', 'null'), U['app'], '請選擇要哪一份測試報告', 'test reports: must choose a report or describe one')
expect_err(tr_submit("'圖面','測試報告'", '[]', f"array[{TR1}]::smallint[]"), U['app'], '至少填寫 1 筆', 'test reports: with 圖面, products still required')
DMX = val(tr_submit("'圖面','測試報告'", '[{"code":"MX-1","name":"示範混合"}]', f"array[{TR2}]::smallint[]"), U['app'])
ok(val(f"select r.items || '|' || (select count(*) from request_test_reports t where t.request_id = r.id) from requests r where doc_no = '{DMX}'", U['app']) == 'MX-1/示範混合|1', 'test reports: mixed request keeps products and report')
expect_err(tr_submit("'圖面'", '[{"code":"MX-2","name":"x"}]', f"array[{TR1}]::smallint[]"), U['app'], '請勾「測試報告」', 'test reports: report without 測試報告 type refused')
expect_err(tr_submit("'測試報告'", '[]', "array[999]::smallint[]"), U['app'], '不存在或已停用', 'test reports: unknown report refused')
expect_err(f"select admin_save_test_report(null, '施工架', 'x', null, null)", U['app'], '只有系統管理員', 'test reports: only admins edit the list')
NEWTR = val("select admin_save_test_report(null, '施工架', '示範委外報告', '示範實驗室', '\\\\nas\\x', true)", U['admin'])
ok(val(f"select name || '|' || active from test_reports where id = {NEWTR}", role=None) == '示範委外報告|true', 'test reports: admin adds a report')
val(f"select admin_save_test_report({NEWTR}::smallint, '施工架', '示範委外報告', '示範實驗室', null, false)", U['admin'])
expect_err(tr_submit("'測試報告'", '[]', f"array[{NEWTR}]::smallint[]"), U['app'], '不存在或已停用', 'test reports: inactive report cannot be requested')
expect_err("select admin_save_test_report(null, '', 'x', null, null)", U['admin'], '請填寫分類', 'test reports: category required')
ok(val("select count(*) from jsonb_array_elements(dashboard_data()->'top_items') x where x->>'part' = '測試報告'", U['devmgr']) == '0', 'test reports: report-only requests not counted as a 品號 on the dashboard')
ok(val("select count(*) from jsonb_array_elements(dashboard_categories()->'categories') x", U['devmgr']) != '' and val("select (dashboard_categories()->>'total')::int >= 0", U['devmgr']) == 't', 'test reports: category stats still work')
ok(val("select count(*) from export_requests() where test_reports like '%施工架：成功大學 圓盤系統施工架 48.6%'", U['devmgr']) >= '1' and val("select count(*) from export_requests() where test_reports is not null and items = ''", U['devmgr']) >= '1', 'test reports: export has a 測試報告 column and empty 品號 for report-only')

# 材質證明需求（020）
def mat_submit(types, items, note, reports='null'):
    return f"select submit_request_items({QC}::smallint, null, array[{types}], '{items}'::jsonb, '設計參考', null, array['2D PDF'], null, null, null, {reports}, null, {note})"
DM = val(mat_submit("'材質證明'", '[]', "'平面調整座材質證明'"), U['app'])
ok(DM.startswith('DOC-'), 'material: material-only request needs no products (' + DM + ')')
ok(val(f"select items || '|' || material_note from requests where doc_no = '{DM}'", U['app']) == '材質證明/平面調整座材質證明|平面調整座材質證明', 'material: description stored and used as item text')
expect_err(mat_submit("'材質證明'", '[]', 'null'), U['app'], '請說明需要哪一種材質證明', 'material: description required')
expect_err(mat_submit("'材質證明'", '[]', "'   '"), U['app'], '請說明需要哪一種材質證明', 'material: blank description refused')
expect_err(mat_submit("'圖面','材質證明'", '[]', "'示範'"), U['app'], '至少填寫 1 筆', 'material: with 圖面, products still required')
expect_err(mat_submit("'樣品'", '[]', 'null'), U['app'], '至少填寫 1 筆', 'material: 樣品 still requires products')
expect_err(mat_submit("'圖面'", '[{"code":"M-1","name":"x"}]', "'多寫的說明'"), U['app'], '請勾「材質證明」', 'material: description without 材質證明 type refused')
DMT = val(mat_submit("'材質證明','測試報告'", '[]', "'可調底座 SS400 材質證明'", f"array[{TR1}]::smallint[]"), U['app'])
ok(val(f"select replace(items, E'\\n', '|') from requests where doc_no = '{DMT}'", U['app']) == '材質證明/可調底座 SS400 材質證明|測試報告/成功大學 圓盤系統施工架 48.6', 'material: material + test report together without products')
DMI = val(mat_submit("'圖面','材質證明'", '[{"code":"MI-1","name":"示範"}]', "'示範 A/B 材質'"), U['app'])
ok(val(f"select items || '|' || material_note from requests where doc_no = '{DMI}'", U['app']) == 'MI-1/示範|示範 A/B 材質', 'material: with products, item text keeps products and note is stored')
ok(val(f"select material_note from export_requests() where doc_no = '{DM}'", U['devmgr']) == '平面調整座材質證明' and val(f"select coalesce(nullif(items, ''), '-') from export_requests() where doc_no = '{DM}'", U['devmgr']) == '-', 'material: export has 材質證明需求 column, 品號 empty')
ok(val("select count(*) from jsonb_array_elements(dashboard_data()->'top_items') x where x->>'part' in ('材質證明', '測試報告')", U['devmgr']) == '0', 'material: not counted as a 品號 on the dashboard')

# 測試報告資料庫（021）：匯入、最新版、搜尋與篩選、檔案位置
TRROWS = """[
 {"source_key":"2025-06-20|施工架|A|1","category":"施工架","name":"φ48.6 圓盤系統施工架 1.8×1.8m（STK500）","kind":"架體試驗","dia":48.6,"sizes":["1.8×1.8"],"material":"STK500","variants":[],"test_date":"2025-06-20","spec_key":"施工架|48.6|1.8×1.8|STK500","files":[{"label":"中文","rel_path":"示範施工架\\\\2025.06.20\\\\中文.pdf"},{"label":"英文","rel_path":"示範施工架\\\\2025.06.20\\\\英文.pdf"}]},
 {"source_key":"2018-05-22|施工架|A|1","category":"施工架","name":"φ48.6 圓盤系統施工架 1.8×1.8m（STK500）","kind":"架體試驗","dia":48.6,"sizes":["1.8×1.8"],"material":"STK500","variants":[],"test_date":"2018-05-22","spec_key":"施工架|48.6|1.8×1.8|STK500","files":[{"label":"中文","rel_path":"示範施工架\\\\2018.05.22\\\\中文.pdf"}]},
 {"source_key":"2025-09-16|支撐架|B|1","category":"支撐架","name":"φ60.2 圓盤系統支撐架 1.8×1.5m（STK540）","kind":"架體試驗","dia":60.2,"sizes":["1.8×1.5"],"material":"STK540","variants":["力固"],"test_date":"2025-09-16","spec_key":"支撐架|60.2|1.8×1.5|STK540|力固","files":[{"label":"中文","rel_path":"示範支撐架\\\\2025.09.16\\\\中文.pdf"}]},
 {"source_key":"2019-07-08|施工架|C|1","category":"施工架","name":"φ48.6 圓盤系統施工架 1.829×1.5m（STK500）","kind":"架體試驗","dia":48.6,"sizes":["1.829×1.5"],"material":"STK500","variants":[],"test_date":"2019-07-08","spec_key":"施工架|48.6|1.829×1.5|STK500","restricted":"僅提供給示範客戶","files":[{"label":"報告","rel_path":"示範施工架\\\\2019.07.08\\\\報告.pdf"}]}
]"""
expect_err(f"select admin_import_test_reports('C:\\示範\\報告', '{TRROWS}'::jsonb)", U['app'], '只有系統管理員', 'test library: only admins import')
ok(val(f"select admin_import_test_reports('C:\\示範\\報告', '{TRROWS}'::jsonb)->>'added'", U['admin']) == '4', 'test library: admin imports reports')
ok(val(f"select admin_import_test_reports('C:\\示範\\報告', '{TRROWS}'::jsonb)::text", U['admin']) == '{"added": 0, "updated": 4, "deactivated": 0}', 'test library: re-import updates by source key')
ok(val("select active::text || '|' || note from test_reports where source_key = '2019-07-08|施工架|C|1'", role=None) == 'false|僅提供給示範客戶', 'test library: restricted report imported but inactive')
def trs(args, uid=None):
    return val(f"select coalesce(string_agg((x->>'year') || ':' || (x->>'is_latest'), ',' order by ord), '-') from jsonb_array_elements(search_test_reports({args})) with ordinality as e(x, ord) where x->>'category' <> '施工架' or x->>'name' like '%1.8×1.8m%'", uid or U['app'])
ok(trs("p_q => '施工架 1.8x1.8'") == '2025:true,2018:false', 'test library: same spec newest first, older still found with year')
ok(trs("p_q => '1.8×1.8 2018'") == '2018:false', 'test library: search by year finds the older version')
ok(val("select jsonb_array_length(search_test_reports(p_q => '1.5x1.8'))", U['app']) == '1', 'test library: size typed either way round (1.5x1.8 = 1.8×1.5)')
ok(val("select search_test_reports(p_category => '支撐架', p_material => 'STK540')->0->>'name'", U['app']) == 'φ60.2 圓盤系統支撐架 1.8×1.5m（STK540）', 'test library: filter by 架體 and 材質')
ok(val("select jsonb_array_length(search_test_reports(p_dia => 60.2, p_size => '1.8×1.8'))", U['app']) == '0', 'test library: filters combine')
ok(val("select jsonb_array_length(search_test_reports(p_q => '示範客戶'))", U['app']) == '0', 'test library: inactive (restricted) reports not searchable')
ok(val("select (test_report_filters()->'sizes')::text", U['app']).startswith('["1.8×1.8", "1.8×1.5"') and val("select (test_report_filters()->'materials') ? 'STK540'", U['app']) == 't', 'test library: filter options from active reports')
INACT = str(uuid.uuid4())
val(f"insert into auth.users values ('{INACT}'); insert into profiles (id, line_user_id, display_name, active) values ('{INACT}', 'U{uuid.uuid4().hex}', '示範未開通', false)", role=None)
expect_err("select search_test_reports('x')", INACT, '請先登入並開通', 'test library: inactive users cannot search')
expect_err("select files from test_reports", U['app'], 'permission denied', 'test library: file list hidden from users')
TRID = val("select id from test_reports where source_key = '2025-06-20|施工架|A|1'", role=None)
GOT = val(f"select files->1->>'path' from test_report_paths() where id = {TRID}", U['dcc1'])
ok(GOT == 'C:\\示範\\報告\\示範施工架\\2025.06.20\\英文.pdf', 'test library: dcc sees full file paths (folder + relative path): ' + GOT)
expect_err("select test_report_base()", U['app'], '只有文管與系統管理員', 'test library: folder hidden from applicants')
DLIB = val(tr_submit("'測試報告'", '[]', f"array[{TRID}]::smallint[]"), U['app'])
ok(val(f"select t.test_date::text from request_test_reports t join requests r on r.id = t.request_id where r.doc_no = '{DLIB}'", U['app']) == '2025-06-20', 'test library: request keeps the report test date')
ok(val(f"select admin_import_test_reports('C:\\示範\\報告', '[{{\"source_key\":\"2025-06-20|施工架|A|1\",\"category\":\"施工架\",\"name\":\"φ48.6 圓盤系統施工架 1.8×1.8m（STK500）\",\"spec_key\":\"施工架|48.6|1.8×1.8|STK500\",\"test_date\":\"2025-06-20\",\"sizes\":[\"1.8×1.8\"],\"dia\":48.6,\"material\":\"STK500\"}}]'::jsonb, true)->>'deactivated'", U['admin']) == '2', 'test library: import can deactivate reports missing from the list')
ok(trs("p_q => '施工架 1.8x1.8'") == '2025:true', 'test library: deactivated old version no longer listed')

# 023：查詢頁帶出材質證明需求、測試報告；搜得到報告名稱與材質需求
ok(val(f"select search_requests(p_q => '平面調整座')->'rows'->0->>'material_note'", U['devmgr']) == '平面調整座材質證明', 'search: finds material description and returns it')
ok(val(f"select count(*) from jsonb_array_elements(search_requests(p_q => '圓盤系統支撐架 48、60.2')->'rows') x where x->>'doc_no' = '{DMX}'", U['devmgr']) == '1', 'search: finds a mixed request by test report name')
ok(val(f"select x->'request_test_reports'->0->>'category' from jsonb_array_elements(search_requests(p_q => '{DMX}')->'rows') x", U['devmgr']) == '支撐架', 'search: rows include chosen test reports')
# 023：019 的兩筆整個資料夾的報告，匯入過報告庫後停用
val("""update public.test_reports set active = false, updated_at = now()
where source_key is null and test_date is null and active and name in ('圓盤系統施工架 48.6', '圓盤系統支撐架 48、60.2')
  and exists (select 1 from public.test_reports where source_key is not null)""", role=None)
ok(val("select string_agg(active::text, ',') from test_reports where name in ('圓盤系統施工架 48.6', '圓盤系統支撐架 48、60.2')", role=None) == 'false,false', '023: placeholder folder reports deactivated after import')

# 022：組合尺寸的報告逐個尺寸判斷新舊
def latest_of(key):
    return val(f"select l.is_latest from _test_report_latest() l join test_reports t on t.id = l.id where t.source_key = '{key}'", role=None)
val("""insert into test_reports (category, name, kind, dia, sizes, material, variants, test_date, spec_key, source_key, active) values
  ('施工架', '示範組合 1.8×1.8＋1.8×1.5', '架體試驗', 48.6, array['1.8×1.8','1.8×1.5'], 'STK500', '{}', '2020-03-19', 'combo', 'combo-2020', true),
  ('施工架', '示範組合 力固', '架體試驗', 48.6, array['1.8×1.8'], 'STK500', array['力固'], '2019-01-01', 'combo-lg', 'combo-lg-2019', true)""", role=None)
ok(latest_of('combo-2020') == 't', 'latest: combo stays latest while one of its sizes has no newer report')
val("""insert into test_reports (category, name, kind, dia, sizes, material, variants, test_date, spec_key, source_key, active) values
  ('施工架', '示範 1.8×1.5', '架體試驗', 48.6, array['1.8×1.5'], 'STK500', '{}', '2025-03-11', 'single-15', 'single-15-2025', true)""", role=None)
ok(latest_of('combo-2020') == 'f', 'latest: combo becomes old once every size has a newer report')
ok(latest_of('combo-lg-2019') == 't', 'latest: different 樣式 (力固) compared separately')
val("update test_reports set active = false where source_key = 'single-15-2025'", role=None)
ok(latest_of('combo-2020') == 't', 'latest: deactivated newer report does not count')
val("delete from test_reports where source_key in ('combo-2020', 'combo-lg-2019', 'single-15-2025')", role=None)

# 自動記錄畫面錯誤（015）
ok(val("select log_client_error('無法連線到伺服器', 'TypeError: Failed to fetch', '27', 'index', '我的申請', 'Mozilla/5.0 (iPhone)')", U['app']) == 't', 'client error: logged by a user')
ok(val("select log_client_error('登入失敗：LINE 登入已過期', null, '27', 'index', null, 'x')", None, role='anon') == 't', 'client error: logged before sign-in (anon)')
ok(val("select log_client_error('   ')", U['app']) == 'f', 'client error: empty message ignored')
val(f"select log_client_error(repeat('長', 500), repeat('x', 5000), '27')", U['app'])
ok(val(f"select length(message)||'/'||length(detail) from client_errors where user_id = '{U['app']}' order by id desc limit 1", role=None) == '300/2000', 'client error: long text trimmed')
expect_err("select count(*) from client_errors", U['admin'], 'permission denied', 'client error: table not readable directly')
expect_err("select admin_client_errors()", U['app'], '只有系統管理員', 'client error: only admins can view')
expect_err("select admin_client_errors()", None, 'permission denied', 'client error: anon cannot view', role='anon')
ok(val("select (admin_client_errors()->'rows'->0->>'display_name')||'|'||(admin_client_errors()->>'week')", U['admin']) == '示範app|3', 'client error: admin sees newest first with name and weekly count')
val(f"insert into client_errors (user_id, message) select '{U['app2']}', 'x' from generate_series(1, 30)", role=None)
ok(val("select log_client_error('第 31 筆')", U['app2']) == 'f', 'client error: 30 per user per hour')
val("insert into client_errors (message) select 'x' from generate_series(1, 60)", role=None)
ok(val("select log_client_error('未登入第 61 筆')", None, role='anon') == 'f', 'client error: 60 anonymous per hour')
val("update client_errors set created_at = now() - interval '91 days' where message = 'x'", role=None)
val("select log_client_error('清理舊紀錄')", U['qcmgr'])
ok(val("select count(*) from client_errors where message = 'x'", role=None) == '0', 'client error: older than 90 days removed')

# 系統管理員刪除帳號（014）：只能刪沒有紀錄的帳號
GONE = str(uuid.uuid4())
val(f"insert into auth.users values ('{GONE}'); insert into profiles (id,line_user_id,display_name,active) values ('{GONE}','U{uuid.uuid4().hex}','示範誤登入',false);", role=None)
code_g = val("select create_login_code()->>'code'", GONE)
val(f"insert into notifications (recipient_id, subject_id, kind) select id, '{GONE}', '新帳號待啟用' from profiles where is_admin and active", role=None)
expect_err(f"select admin_delete_user('{GONE}')", U['app'], '只有系統管理員', 'delete user: non-admin denied')
expect_err(f"select admin_delete_user('{GONE}')", None, 'permission denied', 'delete user: anon denied', role='anon')
expect_err(f"select admin_delete_user('{U['admin']}')", U['admin'], '不能刪除自己', 'delete user: cannot delete yourself')
expect_err(f"select admin_delete_user('{U['qcmgr']}')", U['admin'], '部門主管', 'delete user: department manager must be replaced first')
expect_err(f"select admin_delete_user('{U['app']}')", U['admin'], '已有申請或簽核紀錄', 'delete user: account with history refused (use 停用)')
expect_err(f"select admin_delete_user('{U['dcc2']}')", U['admin'], '已有申請或簽核紀錄', 'delete user: dcc with claim/delivery history refused')
ok(val(f"select admin_delete_user('{GONE}')", U['admin']) == '示範誤登入', 'delete user: returns the deleted name')
ok(val(f"select (select count(*) from profiles where id='{GONE}')+(select count(*) from auth.users where id='{GONE}')+(select count(*) from login_codes where user_id='{GONE}')+(select count(*) from notifications where subject_id='{GONE}' or recipient_id='{GONE}')", role=None) == '0',
   'delete user: profile, auth user, login codes and notices removed')
expect_err(f"select admin_delete_user('{GONE}')", U['admin'], '找不到', 'delete user: already deleted')
ok(int(val("select count(*) from profiles where id in (select id from auth.users)", role=None)) == int(val("select count(*) from profiles", role=None)), 'delete user: other accounts untouched')

# 清除測試資料（上線前手動執行的 reset_test_data.sql）
import os
keep = val("select (select count(*) from profiles)||'/'||(select count(*) from departments)||'/'||(select count(*) from products)||'/'||(select count(*) from departments where manager_id is not null)", role=None)
ok(int(val("select count(*) from requests", role=None)) > 0 and int(val("select count(*) from notifications", role=None)) > 0, 'reset: there is test data before')
r = subprocess.run(['psql','-h',P,'-p',PORT,'-U','postgres','-d',DB,'-q','-v','ON_ERROR_STOP=1','-f',os.path.join(os.path.dirname(os.path.abspath(__file__)),'..','supabase','reset_test_data.sql')],capture_output=True,text=True)
ok(r.returncode == 0, 'reset: script runs' + ('' if r.returncode == 0 else ' ' + r.stderr[-200:]))
ok(val("select (select count(*) from requests)+(select count(*) from request_items)+(select count(*) from request_events)+(select count(*) from notifications)+(select count(*) from doc_counters)+(select count(*) from login_codes)+(select count(*) from client_errors)", role=None) == '0', 'reset: requests, items, events, notifications, counters, login codes, client errors cleared')
ok(val("select (select count(*) from profiles)||'/'||(select count(*) from departments)||'/'||(select count(*) from products)||'/'||(select count(*) from departments where manager_id is not null)", role=None) == keep, 'reset: accounts, departments (with managers), products kept (' + keep + ')')
ok(val(submit(U['app'], QC), U['app']).endswith('-001'), 'reset: next doc number starts from 001')

print('FAILS', fails); sys.exit(1 if fails else 0)
