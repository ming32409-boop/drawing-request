"""開發確認（025）資料庫測試：權限、狀態順序、簽名只能新增、開發取消對業務隱藏。
用法：tests/run_db_tests.sh（接在 test_schema.py 後面執行，共用同一個暫時資料庫）
參數：python3 test_dev_confirm.py <主機> <port> <資料庫名稱>
人名、客戶都是虛構的示範資料。
"""
import subprocess, sys, uuid, json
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
    print(('PASS ' if c else 'FAIL ')+'dev: '+m); fails += (not c)
def expect_err(sql, uid, frag, m, role='authenticated'):
    rc, out, err = run(sql, uid, role); good = rc != 0 and frag in err
    ok(good, m + ('' if good else f'  [{(err or out)[-160:]}]'))
def val(sql, uid=None, role='authenticated'):
    rc, out, err = run(sql, uid, role)
    if rc: print('   ERR', err[-200:])
    return out

# 示範帳號：開發 2 位、業務 2 位、主管 2 位、董事長、文管、開發部主管、一般人、停用
ROLES = {
  'dev1': 'is_dev', 'dev2': 'is_dev', 's1': '', 's2': '', 'm1': 'is_dev_approver', 'm2': 'is_dev_approver',
  'ch': 'is_chairman', 'dcc': 'is_dcc', 'devmgr': 'is_dev', 'other': '', 'off': 'is_dev',
}
U = {k: str(uuid.uuid4()) for k in ROLES}
for k, flag in ROLES.items():
    cols = ['is_dev', 'is_dev_approver', 'is_chairman', 'is_dcc']
    vals = ','.join('true' if c == flag else 'false' for c in cols)
    val(f"insert into auth.users values ('{U[k]}'); insert into public.profiles (id,line_user_id,display_name,{','.join(cols)},active) "
        f"values ('{U[k]}','U{uuid.uuid4().hex}','開發測試{k}',{vals},{str(k != 'off').lower()});", role=None)
val(f"update departments set manager_id='{U['devmgr']}' where name='開發部'", role=None)
SHA = 'a' * 64

def new_id(uid='dev1'):
    return val("select dev_new_case_id()", U[uid])
def create(cid, sales='s1', name='示範輔助桿 0.25m', uid='dev1', path=None):
    path = path or f'dev/{cid}/drawing-r1.pdf'
    return (f"select dev_create_case('{cid}', '{U[sales]}', '{name}', '口頭需求：要插銷孔', 'DEMO-01', '版次 1 初估圖', null, '', "
            f"'{{\"x\":0.1,\"y\":0.6,\"w\":0.2,\"h\":0.15,\"grid\":false}}'::jsonb, '{path}', '示範圖面.pdf', '{SHA}', 123456, "
            f"'dev/{cid}/sig-design-1.png', '{SHA}', 'test')")
FORM = json.dumps({'customer': '大明營造（示範）', 'sample_name': '示範輔助桿 0.25m', 'func': '要插銷孔', 'use_date': '2027-01-31',
                   'qty': '200 支', 'is_sample': True}, ensure_ascii=False)
def sales_sign(cid, rev=1, sup='m1', face='false', form=FORM, uid='s1'):
    return (f"select dev_sales_sign('{cid}', {rev}::smallint, '{form}'::jsonb, '{U[sup]}', {face}, "
            f"'dev/{cid}/sig-sales-{rev}.png', '{SHA}', '我已確認本圖面', 'test')")
def sup_sign(cid, decision='同意開發', reason='null', chair='false', rev=1):
    return (f"select dev_supervisor_sign('{cid}', {rev}::smallint, '{decision}', {reason}, {chair}, "
            f"'dev/{cid}/sig-sup-{rev}.png', '{SHA}', '我已確認', 'test')")
def status(cid):
    return val(f"select status from dev_cases where id='{cid}'", role=None)
def notes(cid, kind):
    return val(f"select count(*) from dev_notifications where case_id='{cid}' and kind='{kind}'", role=None)

# ---------- 前端不能直接碰資料表 ----------
expect_err("select * from dev_cases", U['dev1'], 'permission denied', 'frontend cannot read dev_cases directly')
expect_err("select * from dev_signatures", U['s1'], 'permission denied', 'frontend cannot read signatures directly')
expect_err("select * from dev_notifications", U['dev1'], 'permission denied', 'frontend cannot read dev notifications')
expect_err("select dev_list()", None, 'permission denied', 'anon cannot call dev_list', role='anon')
expect_err("select _dev_notify(gen_random_uuid(), gen_random_uuid(), '提醒')", U['dev1'], 'permission denied', 'internal _dev_notify not callable')
expect_err("select claim_dev_notifications(10)", U['dev1'], 'permission denied', 'only backend can claim dev notifications')

# ---------- 建案：只有開發部、必填 ----------
expect_err("select dev_new_case_id()", U['s1'], '只有開發部', 'sales cannot start a case')
expect_err("select dev_new_case_id()", U['off'], '只有開發部', 'inactive dev cannot start a case')
C1 = new_id()
expect_err(create(C1, name='  '), U['dev1'], '請填寫樣品名稱', 'sample name required')
expect_err(create(C1, path=f'dev/{uuid.uuid4()}/x.pdf'), U['dev1'], '請先上傳圖面', 'drawing must be under this case folder')
expect_err(create(C1, sales='off'), U['dev1'], '請選擇已啟用的業務', 'sales must be active')
no1 = val(create(C1), U['dev1'])
ok(no1.startswith('DEV-') and no1.endswith('-001'), f'case number {no1}')
expect_err(create(C1), U['dev1'], '編號無效', 'same case id cannot be created twice')
ok(status(C1) == '待業務確認' and notes(C1, '待業務確認') == '1', 'created: waiting for sales, sales notified')

# ---------- 看得到誰 ----------
C2 = new_id('dev2'); val(create(C2, sales='s2', name='示範插銷座', uid='dev2'), U['dev2'])
ok(val("select jsonb_array_length(dev_list())", U['s1']) == '1', 'sales sees only own cases')
ok(val("select jsonb_array_length(dev_list())", U['dev1']) == '2', 'every dev member sees all cases')
ok(val("select jsonb_array_length(dev_list())", U['other']) == '0', 'unrelated user sees nothing')
expect_err(f"select dev_get('{C2}')", U['s1'], '沒有權限', 'sales cannot open another sales case')
ok(val("select dev_todo_count()", U['s1']) == '1', 'todo count for sales')

# ---------- 機密聲明與業務簽名 ----------
expect_err(sales_sign(C1), U['s1'], '請先同意機密圖面管制通知', 'sales must accept confidentiality notice first')
expect_err(f"select dev_ack('{C1}', '同意')", U['s2'], '只有這個開發案的業務', 'other sales cannot ack')
val(f"select dev_ack('{C1}', '本人已詳閱並同意遵守機密文件管制規範。')", U['s1'])
val(f"select dev_ack('{C1}', '再按一次')", U['s1'])
ok(val(f"select count(*) from dev_events where case_id='{C1}' and action='同意機密聲明'", role=None) == '1', 'ack recorded once')
ok(val(f"select dev_get('{C1}')->'case'->>'acked'", U['s1']) == 'true', 'dev_get tells the sales they acked')
bad = json.dumps({'customer': '', 'sample_name': 'x', 'func': 'x', 'use_date': '2027-01-01'})
expect_err(sales_sign(C1, form=bad), U['s1'], '請填寫客戶名稱', 'customer required')
expect_err(sales_sign(C1, form=json.dumps({'customer': 'x', 'sample_name': 'x', 'func': 'x'})), U['s1'], '預計使用', 'use date required')
expect_err(sales_sign(C1, sup='s2'), U['s1'], '請選擇主管', 'supervisor must be a dev approver')
expect_err(sales_sign(C1, rev=2), U['s1'], '已經改版', 'cannot sign a different revision')
expect_err(sales_sign(C1, uid='s2'), U['s2'], '只有這個開發案的業務', 'other sales cannot sign')
ok(val(sales_sign(C1), U['s1']) == '待主管簽核', 'sales signs and sends to supervisor by LINE')
ok(notes(C1, '待主管簽核') == '1', 'supervisor notified by LINE')
expect_err(sales_sign(C1), U['s1'], '不能執行', 'sales cannot sign twice')

# ---------- 主管 ----------
expect_err(sup_sign(C1), U['m2'], '只有業務選的主管', 'other supervisor cannot sign')
expect_err(sup_sign(C1), U['s1'], '只有業務選的主管', 'sales cannot sign for supervisor unless face-to-face')
expect_err(sup_sign(C1, decision='否決'), U['m1'], '請填寫原因', 'veto requires reason')
ok(val(sup_sign(C1), U['m1']) == '已簽認', 'supervisor approves -> signed')
ok(notes(C1, '已簽認') == '1', 'creator notified when signed')
expect_err(sup_sign(C1), U['m1'], '不能執行', 'cannot approve twice')
ok(val(f"select closed_at is not null from dev_cases where id='{C1}'", role=None) == 't', 'closed time recorded')
ok(val(f"select jsonb_array_length(dev_get('{C1}')->'signatures')", U['m1']) == '3', 'supervisor can still open the case he signed')

# ---------- 當面簽、需董事長批示 ----------
C3 = new_id(); val(create(C3, name='示範加長型'), U['dev1']); val(f"select dev_ack('{C3}', '同意')", U['s1'])
val(sales_sign(C3, face='true'), U['s1'])
ok(notes(C3, '待主管簽核') == '0', 'face-to-face: no LINE notice to supervisor')
ok(val(sup_sign(C3, chair='true'), U['s1']) == '待董事長批示', 'face-to-face: sales phone signs for supervisor, sent to chairman')
ok(val(f"select signer_id||'|'||operator_id||'|'||method from dev_signatures where case_id='{C3}' and role='supervisor'", role=None)
   == f"{U['m1']}|{U['s1']}|當面簽", 'face-to-face signature records supervisor as signer, sales as operator')
ok(notes(C3, '待董事長批示') == '1', 'chairman notified')
expect_err(f"select dev_chair_sign('{C3}', 1::smallint, '同意', 'dev/{C3}/c.png', '{SHA}')", U['m1'], '只有董事長', 'only chairman can sign')
ok(val(f"select dev_chair_sign('{C3}', 1::smallint, '先做 20 支', 'dev/{C3}/c.png', '{SHA}')", U['ch']) == '已簽認', 'chairman signs -> signed')

# 當面簽改傳 LINE
C4 = new_id(); val(create(C4, name='示範改傳'), U['dev1']); val(f"select dev_ack('{C4}', '同意')", U['s1'])
val(sales_sign(C4, face='true'), U['s1'])
val(f"select dev_send_to_supervisor('{C4}')", U['s1'])
ok(notes(C4, '待主管簽核') == '1', 'switch to LINE notifies supervisor')
expect_err(sup_sign(C4), U['s1'], '只有業務選的主管', 'after switching to LINE, sales can no longer sign for supervisor')
ok(val(sup_sign(C4, decision='否決', reason="'尺寸不適合'"), U['m1']) == '主管否決', 'supervisor vetoes')
ok(notes(C4, '主管否決') == '2', 'veto notifies creator and sales')

# ---------- 退回 → 改版 → 舊簽名失效 ----------
C5 = new_id(); val(create(C5, name='示範改版'), U['dev1']); val(f"select dev_ack('{C5}', '同意')", U['s1'])
expect_err(f"select dev_return('{C5}', ' ')", U['s1'], '請填寫原因', 'return requires reason')
ok(val(f"select dev_return('{C5}', '孔位需要調整')", U['s1']) == '退回修改', 'sales returns for changes')
ok(notes(C5, '退回修改') == '1', 'creator notified on return')
ok(val("select dev_todo_count()", U['dev2']) == '1', 'returned case counts as todo for every dev member')
rev_args = lambda cid, note, path: (f"select dev_revise('{cid}', {note}, 'DEMO-02', null, '{path}', '示範圖面v2.pdf', '{SHA}', 2000, "
                                    f"'dev/{cid}/sig-design-2.png', '{SHA}', 'test')")
expect_err(rev_args(C5, "'改了'", f'dev/{C5}/d2.pdf'), U['s1'], '只有開發部', 'sales cannot revise')
expect_err(rev_args(C5, "''", f'dev/{C5}/d2.pdf'), U['dev2'], '請填寫修改說明', 'revision note required')
ok(val(rev_args(C5, "'插銷孔下移 10mm'", f'dev/{C5}/d2.pdf'), U['dev2']) == '待業務確認', 'any dev member can revise')
ok(val(f"select rev from dev_cases where id='{C5}'", role=None) == '2', 'revision number +1')
ok(val(f"select string_agg((s->>'role')||':'||(s->>'void'), ',' order by (s->>'id')::int) from jsonb_array_elements(dev_get('{C5}')->'signatures') s", U['s1'])
   == 'design:true,design:false', 'old revision signature marked void')
expect_err(sales_sign(C5, rev=1), U['s1'], '已經改版', 'cannot sign against the old revision')
ok(val(sales_sign(C5, rev=2), U['s1']) == '待主管簽核', 'sales signs revision 2 (ack kept)')
ok(val(f"select dev_return('{C5}', '請先和業務確認')", U['m1']) == '退回修改', 'supervisor can return too')

# ---------- 業務取消、開發取消 ----------
C6 = new_id(); val(create(C6, name='示範業務取消'), U['dev1'])
expect_err(f"select dev_sales_cancel('{C6}', '', 'dev/{C6}/x.png', '{SHA}')", U['s1'], '請填寫原因', 'sales cancel requires reason')
expect_err(f"select dev_sales_cancel('{C6}', '客戶不需要了', null, null)", U['s1'], '缺少手寫簽名', 'sales cancel requires signature')
ok(val(f"select dev_sales_cancel('{C6}', '客戶不需要了', 'dev/{C6}/x.png', '{SHA}')", U['s1']) == '業務取消', 'sales cancels')
ok(notes(C6, '業務取消') == '1', 'creator notified on sales cancel')

C7 = new_id(); val(create(C7, name='示範插銷套'), U['dev1'])
expect_err(f"select dev_dev_cancel('{C7}', '業務口頭說不做了', 'dev/{C7}/x.png', '{SHA}')", U['s1'], '只有開發部', 'sales cannot use dev cancel')
before = val(f"select count(*) from dev_notifications where case_id='{C7}'", role=None)
ok(val(f"select dev_dev_cancel('{C7}', '業務口頭說不做了', 'dev/{C7}/x.png', '{SHA}')", U['dev2']) == '開發取消', 'dev cancels')
ok(val(f"select count(*) from dev_notifications where case_id='{C7}'", role=None) == before, 'dev cancel sends no notice')
ok(val(f"select dev_get('{C7}')->'case'->>'status'", U['dev1']) == '開發取消', 'dev sees 開發取消')
s_view = val(f"select dev_get('{C7}')::text", U['s1'])
ok('"status": "已結案"' in s_view and '開發取消' not in s_view and '業務口頭說不做了' not in s_view,
   'sales sees 已結案 with no dev-cancel reason, event or signature')
ok(val(f"select l->>'status' from jsonb_array_elements(dev_list()) l where l->>'id'='{C7}'", U['s1']) == '已結案', 'sales list shows 已結案')

# ---------- 狀態順序 ----------
expect_err(f"select dev_return('{C1}', 'x')", U['s1'], '不能執行', 'cannot return a signed case')
expect_err(f"select dev_dev_cancel('{C1}', 'x', 'dev/{C1}/x.png', '{SHA}')", U['dev1'], '不能執行', 'cannot cancel a signed case')
expect_err(f"select dev_ack('{C1}', 'x')", U['s1'], '不能執行', 'cannot ack a signed case')

# ---------- 提醒 ----------
C8 = new_id(); val(create(C8, name='示範提醒'), U['dev1'])
expect_err(f"select dev_remind('{C8}')", U['s1'], '只有開發部', 'only dev can remind')
val(f"select dev_remind('{C8}')", U['dev1'])
ok(notes(C8, '提醒') == '1', 'reminder notifies sales')
expect_err(f"select dev_remind('{C8}')", U['dev2'], '12 小時內', 'reminder limited to once per 12 hours')

# ---------- 只能新增 ----------
expect_err(f"update dev_signatures set reason='改' where case_id='{C1}'", None, '只能新增', 'signatures cannot be updated (even by backend)', role='service_role')
expect_err(f"delete from dev_events where case_id='{C1}'", None, '只能新增', 'events cannot be deleted (even by backend)', role='service_role')
expect_err(f"delete from dev_acks where case_id='{C1}'", None, '只能新增', 'acks cannot be deleted', role='service_role')
expect_err(f"update dev_revisions set sha256='{'b'*64}' where case_id='{C1}'", None, '只能新增', 'revision hash cannot be changed', role='service_role')

# ---------- 看板：只有文管與開發部主管 ----------
expect_err("select dev_dashboard()", U['dev1'], '只有文管與開發部主管', 'dev member (not manager) cannot open dashboard')
expect_err("select dev_dashboard()", U['s1'], '只有文管與開發部主管', 'sales cannot open dashboard')
ok(val("select dev_dashboard()->'counts'->>'dev_cancel'", U['dcc']) == '1', 'dcc sees dashboard incl. dev cancels')
ok(int(val("select jsonb_array_length(dev_dashboard()->'waiting')", U['devmgr'])) >= 2, 'dev manager sees waiting list')
ok(val("select jsonb_array_length(dev_export())", U['dcc']) == val("select count(*) from dev_cases", role=None), 'export has every case')
expect_err("select dev_export()", U['m1'], '只有文管與開發部主管', 'supervisor cannot export')

# ---------- 後端發通知 ----------
claimed = val("select count(*) from claim_dev_notifications(100)", role='service_role')
ok(int(claimed) > 0, f'backend claims dev notifications ({claimed})')
nid = val("select id from dev_notifications order by id limit 1", role=None)
val(f"select finish_dev_notification({nid}, true)", role='service_role')
ok(val(f"select sent_at is not null from dev_notifications where id={nid}", role=None) == 't', 'backend marks notification sent')

# ---------- 026：檔案存放 ----------
def up(path, uid, role='authenticated'):
    return run(f"insert into storage.objects (bucket_id, name) values ('dev-files', '{path}')", U[uid] if uid else None, role)
ok(val("select public||'|'||file_size_limit from storage.buckets where id='dev-files'", role=None) == 'false|20971520', 'storage: private bucket, 20MB limit')
NEW = str(uuid.uuid4())
ok(up(f'dev/{NEW}/drawing-r1-abc123.pdf', 'dev1')[0] == 0, 'storage: dev uploads drawing before the case exists')
ok(up(f'dev/{NEW}/drawing-r1-zzz999.pdf', 's1')[0] != 0, 'storage: sales cannot upload into a case that does not exist')
ok(up(f'dev/{C8}/sig-sales-r1-abc123.png', 's1')[0] == 0, 'storage: sales uploads own signature to an open case')
ok(up(f'dev/{C8}/sig-sales-r1-xyz789.png', 's2')[0] != 0, 'storage: other sales cannot upload to this case')
ok(up(f'dev/{C1}/sig-sales-r1-late00.png', 's1')[0] != 0, 'storage: no signature upload after the case is closed')
ok(up(f'dev/../etc/passwd', 'dev1')[0] != 0, 'storage: bad path refused')
ok(up(f'dev/{C8}/sig-sales-r1-abc123.png', 'dev1')[0] != 0, 'storage: same file name cannot be uploaded twice')
ok(run(f"update storage.objects set name='x' where bucket_id='dev-files'", U['dev1'])[0] != 0, 'storage: frontend cannot rename/overwrite files')
ok(run(f"delete from storage.objects where bucket_id='dev-files'", U['dev1'])[0] != 0, 'storage: frontend cannot delete files')
val(f"insert into storage.objects (bucket_id, name) values ('dev-files','dev/{C7}/sig-devcancel-r1-aaa111.png'),('dev-files','dev/{C7}/drawing-r1-bbb222.pdf'),('dev-files','dev/{C2}/drawing-r1-ccc333.pdf')", role=None)
ok(val(f"select count(*) from storage.objects where name like 'dev/{C7}/%'", U['s1']) == '1', 'storage: sales reads drawing of a dev-cancelled case but not the cancel signature')
ok(val(f"select count(*) from storage.objects where name like 'dev/{C7}/%'", U['dev2']) == '2', 'storage: dev reads every file')
ok(val(f"select count(*) from storage.objects where name like 'dev/{C2}/%'", U['s1']) == '0', 'storage: sales cannot read another sales case')

# ---------- 026：登記已簽認 PDF ----------
pdf = lambda cid, name='signed-r1-abcdef12.pdf': f"select dev_register_pdf('{cid}', 'dev/{cid}/{name}', '{SHA}', 50000)"
expect_err(pdf(C8), U['dev1'], '還沒結案', 'pdf: cannot register before the case is closed')
expect_err(pdf(C1, 'evil.pdf'), U['s1'], '位置不正確', 'pdf: path must be signed-r<rev>-<random>.pdf')
expect_err(pdf(C1), U['s2'], '沒有權限', 'pdf: unrelated sales cannot register')
ok(val(pdf(C1), U['m1']) == 't', 'pdf: supervisor registers the signed PDF')
ok(val(pdf(C1, 'signed-r1-zzzzzz99.pdf'), U['s1']) == 'f', 'pdf: second registration for the same version is ignored')
expect_err(pdf(C7), U['s1'], '沒有權限', 'pdf: sales cannot register a dev-cancelled case')
ok(val(pdf(C7), U['dev1']) == 't', 'pdf: dev registers the dev-cancel record PDF')
ok(val(f"select jsonb_array_length(dev_get('{C7}')->'files')", U['s1']) == '0', 'pdf: sales does not see the dev-cancel PDF')

# ---------- 027：看板多的資料 ----------
d = json.loads(val("select dev_dashboard()::text", U['dcc']))
ok(int(d['counts']['total']) >= 8 and 'by_sales' in d and 'reasons' in d and 'speed' in d, 'dashboard has counts, by_sales, reasons, speed')
ok(any(r['action'] == '開發取消' for r in d['reasons']), 'dashboard reasons include dev cancel (dashboard only)')
ok(int(d['counts']['revised']) >= 1, 'dashboard counts revised cases')

# ---------- 027：自動備份含開發確認 ----------
TOKEN = val("select create_backup_token()", U['admin'] if 'admin' in U else U['dcc'], role='authenticated') if False else None
val("update backup_settings set token_hash = encode(sha256(convert_to('bk_devtest', 'UTF8')), 'hex') where id", role=None)
b = json.loads(val("select backup_export('bk_devtest')::text", None, role='anon'))
ok(len(b['tables']['dev_cases']) == int(val("select count(*) from dev_cases", role=None)) and 'dev_signatures' in b['tables'], 'backup export includes dev tables')
ok('is_dev' in b['tables']['profiles'][0], 'backup export includes new role columns')

# ---------- 027：封存 ----------
expect_err("select dev_archive_list('bk_devtest')", U['dcc'], 'permission denied', 'archive list not callable from frontend')
expect_err("select dev_archive_list('wrong')", None, '備份碼錯誤', 'archive list needs the backup code', role='service_role')
ok(val("select jsonb_array_length(dev_archive_list('bk_devtest'))", role='service_role') == '0', 'nothing to archive right after closing')
val(f"update dev_cases set closed_at = now() - interval '40 days' where id = '{C1}'", role=None)
lst = json.loads(val("select dev_archive_list('bk_devtest')::text", role='service_role'))
ok(len(lst) == 1 and lst[0]['case_id'] == C1 and lst[0]['pdf_path'].startswith('dev/'), 'closed > 30 days with a PDF is listed for archive')
done = lambda sha, did='drive-file-id-0001': f"select dev_archive_done('bk_devtest', '{C1}', '{sha}', '{did}', '{SHA}', 'drive-drawing-id-01')::text"
expect_err(done('b' * 64), None, 'SHA-256 不同', 'archive refused when the Drive copy does not match', role='service_role')
expect_err(done(SHA, 'x'), None, '缺少雲端硬碟檔案 ID', 'archive needs Drive file IDs', role='service_role')
res = json.loads(val(done(SHA), role='service_role'))
ok(len(res['paths']) >= 4 and all(p.startswith('dev/' + C1 + '/') for p in res['paths']), 'archive returns every file of the case to delete')
ok(val(f"select archived_at is not null from dev_cases where id = '{C1}'", role=None) == 't', 'case marked archived')
ok(val(f"select count(*) from dev_files where case_id = '{C1}' and drive_file_id is not null and file_path is null", role=None) == '2', 'PDF and drawing recorded with Drive IDs')
expect_err(done(SHA), None, '不需要封存', 'cannot archive twice', role='service_role')
ok(val("select jsonb_array_length(dev_archive_list('bk_devtest'))", role='service_role') == '0', 'archived case no longer listed')

# ---------- 027：刪除帳號的提示 ----------
val(f"update profiles set is_admin = true where id = '{U['dcc']}'", role=None)
expect_err(f"select admin_delete_user('{U['s2']}')", U['dcc'], '開發確認紀錄', 'cannot delete a user with dev history (clear message)')

# ---------- 既有圖面申請不受影響 ----------
ok(val("select count(*) from notifications where kind like '%開發%'", role=None) == '0', 'drawing-request notifications untouched')

print('FAILS', fails); sys.exit(1 if fails else 0)
