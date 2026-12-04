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
BOX = {"x": 0.1, "y": 0.6, "w": 0.2, "h": 0.15, "grid": False}
def item(cid, name, path=None, sha=SHA, size=123456):
    return {'sample_name': name, 'file_path': path or f'dev/{cid}/drawing-r1-{uuid.uuid4().hex[:8]}.pdf',
            'file_name': name + '.pdf', 'sha256': sha, 'file_size': size, 'stamp_box': BOX}
def create_items(cid, items, sales='s1'):
    return (f"select dev_create_case('{cid}', '{U[sales]}', '口頭需求：要插銷孔', 'DEMO-01', '版次 1 初估圖', null, '', "
            f"'{json.dumps(items, ensure_ascii=False)}'::jsonb)")
def create(cid, sales='s1', name='示範輔助桿 0.25m', uid='dev1', path=None):
    return create_items(cid, [item(cid, name, path or f'dev/{cid}/drawing-r1.pdf')], sales)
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
expect_err(create(C1, name='  '), U['dev1'], '請填寫品項 1 的樣品名稱', 'sample name required')
expect_err(create(C1, path=f'dev/{uuid.uuid4()}/x.pdf'), U['dev1'], '請先上傳品項 1 的圖面', 'drawing must be under this case folder')
expect_err(create(C1, sales='off'), U['dev1'], '請選擇已啟用的業務', 'sales must be active')
no1 = val(create(C1), U['dev1'])
ok(no1.startswith('DEV-') and no1.endswith('-001'), f'case number {no1}')
expect_err(create(C1), U['dev1'], '編號無效', 'same case id cannot be created twice')
ok(status(C1) == '待業務確認' and notes(C1, '待業務確認') == '1', 'created: waiting for sales, sales notified')
ok(val(f"select count(*) from dev_signatures where case_id='{C1}'", role=None) == '0', 'create needs no design signature (設計 box stays blank)')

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
ok(val(f"select jsonb_array_length(dev_get('{C1}')->'signatures')", U['m1']) == '2', 'supervisor can still open the case they signed')
ok(val(f"select sample_name from dev_cases where id='{C1}'", role=None) == '示範輔助桿 0.25m', 'sales form does not change the sample name')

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
def rev_items(cid, items, note="'改版'"):
    return f"select dev_revise('{cid}', {note}, 'DEMO-02', '{json.dumps(items, ensure_ascii=False)}'::jsonb)"
rev_args = lambda cid, note, path: rev_items(cid, [item(cid, '示範改版', path, size=2000)], note)
expect_err(rev_args(C5, "'改了'", f'dev/{C5}/d2.pdf'), U['s1'], '只有開發部', 'sales cannot revise')
expect_err(rev_args(C5, "''", f'dev/{C5}/d2.pdf'), U['dev2'], '請填寫修改說明', 'revision note required')
ok(val(rev_args(C5, "'插銷孔下移 10mm'", f'dev/{C5}/d2.pdf'), U['dev2']) == '待業務確認', 'any dev member can revise')
ok(val(f"select rev from dev_cases where id='{C5}'", role=None) == '2', 'revision number +1')
expect_err(sales_sign(C5, rev=1), U['s1'], '已經改版', 'cannot sign against the old revision')
ok(val(sales_sign(C5, rev=2), U['s1']) == '待主管簽核', 'sales signs revision 2 (ack kept)')
ok(val(f"select dev_return('{C5}', '請先和業務確認')", U['m1']) == '退回修改', 'supervisor can return too')
val(rev_args(C5, "'再改一次'", f'dev/{C5}/d3.pdf'), U['dev1'])
ok(val(f"select string_agg((s->>'role')||':'||(s->>'void'), ',' order by (s->>'id')::int) from jsonb_array_elements(dev_get('{C5}')->'signatures') s", U['s1'])
   == 'sales:true', 'old revision signature marked void')
expect_err(rev_args(C5, "'x'", f'dev/{C5}/d3.pdf'), U['dev1'], '不能執行', 'cannot revise unless returned')

# ---------- 028：多個品項 ----------
CM = new_id()
expect_err(create_items(CM, []), U['dev1'], '請至少加入一個品項', 'multi: at least one item')
expect_err(create_items(CM, [item(CM, f'品項{i}') for i in range(11)]), U['dev1'], '最多 10 個品項', 'multi: at most 10 items')
same = f'dev/{CM}/drawing-r1-same.pdf'
expect_err(create_items(CM, [item(CM, 'A', same), item(CM, 'B', same)]), U['dev1'], '自己的圖面', 'multi: each item needs its own drawing')
expect_err(create_items(CM, [item(CM, 'A'), item(CM, 'B', sha='zz')]), U['dev1'], '品項 2 的圖面資訊不正確', 'multi: bad hash names the item')
P1, P2, P3 = (f'dev/{CM}/drawing-r1-i{i}.pdf' for i in (1, 2, 3))
val(create_items(CM, [item(CM, '示範插銷 A', P1), item(CM, '示範插銷 B', P2), item(CM, '示範插銷 C', P3)]), U['dev1'])
ok(val(f"select sample_name from dev_cases where id='{CM}'", role=None) == '示範插銷 A、示範插銷 B、示範插銷 C', 'multi: case shows item names summary')
g = json.loads(val(f"select dev_get('{CM}')::text", U['s1']))
ok([r['item_no'] for r in g['revisions']] == [1, 2, 3] and g['revisions'][1]['sample_name'] == '示範插銷 B', 'multi: dev_get returns each item drawing in order')
ok(val(f"select note from dev_events where case_id='{CM}' and action='建案'", role=None).startswith('3 個品項'), 'multi: event mentions item count')
val(f"select dev_ack('{CM}', '同意')", U['s1']); val(f"select dev_return('{CM}', 'B 的孔位要改')", U['s1'])
keep = lambda n: {'sample_name': n}
expect_err(rev_items(CM, [keep('A'), keep('B')]), U['dev1'], '品項數量不符', 'multi: revise must list every item')
expect_err(rev_items(CM, [keep('示範插銷 A'), keep('示範插銷 B'), keep('示範插銷 C')]), U['dev1'], '至少換一張', 'multi: revise needs a new drawing')
expect_err(rev_items(CM, [keep('示範插銷 A'), item(CM, '示範插銷 B', P2), keep('示範插銷 C')]), U['dev1'], '和舊版相同', 'multi: replaced drawing must be new')
val(rev_items(CM, [keep('示範插銷 A'), item(CM, '示範插銷 B2', f'dev/{CM}/drawing-r2-i2.pdf'), keep('示範插銷 C')], "'B 孔位下移'"), U['dev1'])
rows = val(f"select string_agg(item_no||'='||file_path, ',' order by item_no) from dev_revisions where case_id='{CM}' and rev=2", role=None)
ok(rows == f'1={P1},2=dev/{CM}/drawing-r2-i2.pdf,3={P3}', 'multi: revise replaces only item 2, others keep their drawing')
ok(val(f"select sample_name from dev_cases where id='{CM}'", role=None) == '示範插銷 A、示範插銷 B2、示範插銷 C', 'multi: renamed item updates summary')
ok(val(sales_sign(CM, rev=2), U['s1']) == '待主管簽核' and val(sup_sign(CM, rev=2), U['m1']) == '已簽認', 'multi: one sales + one supervisor signature closes all items')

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
# 業務簽完後可以提醒主管（029）；別的業務不行
C9 = new_id(); val(create(C9, name='示範業務提醒'), U['dev1'])
expect_err(f"select dev_remind('{C9}')", U['s1'], '只有開發部或這個案子的業務', 'sales cannot remind before signing')
val(f"select dev_ack('{C9}', '同意')", U['s1']); val(sales_sign(C9), U['s1'])
ok(status(C9) == '待主管簽核', 'remind test case is waiting for the supervisor')
expect_err(f"select dev_remind('{C9}')", U['s2'], '只有開發部或這個案子的業務', 'other sales cannot remind')
ok(val(f"select dev_remind('{C9}')", U['s1']) == '開發測試m1', 'sales can remind the supervisor after signing')
ok(notes(C9, '提醒') == '1', 'sales reminder notifies the supervisor')
ok(val(f"select note from dev_events where case_id='{C9}' and action='提醒'", role=None) == '業務手動提醒', 'sales reminder is logged as 業務手動提醒')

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
val(f"select dev_register_pdf('{CM}', 'dev/{CM}/signed-r2-abcdef12.pdf', '{SHA}', 50000)", U['dev1'])
val(f"update dev_cases set closed_at = now() - interval '40 days' where id = '{CM}'", role=None)
lst = json.loads(val("select dev_archive_list('bk_devtest')::text", role='service_role'))
ok(len(lst) == 1 and [d['item_no'] for d in lst[0]['drawings']] == [1, 2, 3], 'multi: archive list has every item drawing')
old_done = f"select dev_archive_done('bk_devtest', '{CM}', '{SHA}', 'drive-file-id-0002', '{SHA}', 'drive-drawing-id-02')::text"
expect_err(old_done, None, '請更新自動備份程式', 'multi: old backup script is refused (nothing deleted)', role='service_role')
dr = lambda n: json.dumps([{'item_no': i, 'sha256': SHA, 'drive_id': f'drive-drawing-{i:04d}'} for i in range(1, n + 1)])
new_done = lambda n: f"select dev_archive_done('bk_devtest', '{CM}', '{SHA}', 'drive-file-id-0002', p_drawings => '{dr(n)}'::jsonb)::text"
expect_err(new_done(2), None, '數量和系統紀錄不符', 'multi: every drawing must be archived', role='service_role')
res = json.loads(val(new_done(3), role='service_role'))
ok(sum(p.startswith(f'dev/{CM}/drawing') for p in res['paths']) == 4, 'multi: all drawings of every version are deleted from Supabase')
ok(val(f"select count(*) from dev_files where case_id='{CM}' and kind='drawing' and drive_file_id is not null", role=None) == '3', 'multi: each drawing recorded with its Drive ID')

# ---------- 027：刪除帳號的提示 ----------
val(f"update profiles set is_admin = true where id = '{U['dcc']}'", role=None)
expect_err(f"select admin_delete_user('{U['s2']}')", U['dcc'], '開發確認紀錄', 'cannot delete a user with dev history (clear message)')

# ---------- 既有圖面申請不受影響 ----------
ok(val("select count(*) from notifications where kind like '%開發%'", role=None) == '0', 'drawing-request notifications untouched')

print('FAILS', fails); sys.exit(1 if fails else 0)
