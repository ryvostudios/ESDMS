import { randomUUID } from 'node:crypto';
import { mutateConfiguration } from '../src/shared/audit/configuration-audit.js';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pool from '../src/config/database.js';
import { startTestServer, seedUsers } from './setup.js';
import { authHeader, apiRequest, withStepUp } from './gate-pass-helpers.js';
let server, users, tokens;
const call = (token, method, path, body) => apiRequest(server.baseUrl,method,`/api/v1${path}`,{token,body});
const grant = (id,code,effect='GRANT') => call(tokens.ceo,'PUT',`/users/${id}/permissions/${code}`,{effect});
before(async()=>{
  server=await startTestServer(); users=await seedUsers();
  await pool.query('DELETE FROM user_permission_overrides WHERE user_id=ANY($1::uuid[])',[[users.hr,users.upperManagement,users.siteManager,users.employee]]);
  tokens={};for(const [key,email]of Object.entries({ceo:'ceo',hr:'hr',um:'um',manager:'manager',employee:'employee'}))tokens[key]=await authHeader(server.baseUrl,`${email}@test.eset.local`);
});
after(async()=>{
  await pool.query('DELETE FROM user_permission_overrides WHERE user_id=ANY($1::uuid[])',[[users.hr,users.upperManagement,users.siteManager,users.employee]]);
  await server.close();await pool.end();
});
test('CMS areas require effective capabilities; HR and explicitly authorized UM/manager stay bounded',async()=>{
  assert.equal((await call(null,'GET','/cms')).status,401);
  for(const path of ['/cms','/cms/permissions','/cms/audit','/cms/system','/cms/settings/content','/cms/sites','/cms/integrations']) assert.equal((await call(tokens.employee,'GET',path)).status,403,path);
  // 18 after Phase 9 adds Help Content; 19 with V2.1 Phase A's Recycle Bin; 22 with Phase C's Sites, Option Lists and Units of Measure; 23 with Security Monitoring; 25 with Data Management and Retention.
  const ceo=await call(tokens.ceo,'GET','/cms');assert.equal(ceo.status,200);assert.equal(ceo.body.data.length,28);
  const hr=await call(tokens.hr,'GET','/cms');assert.equal(hr.status,200);assert.ok(hr.body.data.some(a=>a.id==='organization'));assert.ok(hr.body.data.every(a=>['organization','users','roles','it-authority','workforce','recycle-bin','imports','records'].includes(a.id)));
  for(const token of [tokens.hr,tokens.um,tokens.manager]) assert.equal((await call(token,'GET','/cms/settings/content')).status,403);
  for(const id of [users.upperManagement,users.siteManager])assert.equal((await grant(id,'cms.permissions.view')).status,200);
  for(const token of [tokens.um,tokens.manager]){
    assert.equal((await call(token,'GET','/cms/permissions')).status,200);
    assert.equal((await call(token,'PATCH','/cms/permissions/users.view',{})).status,403);
    assert.equal((await call(token,'GET','/cms/system')).status,403);
  }
  assert.equal((await grant(users.upperManagement,'cms.permissions.view','DENY')).status,200);
  assert.equal((await call(tokens.um,'GET','/cms/permissions')).status,403);
});
test('Organization sites retain assigned-site filtering and CEO company visibility',async()=>{
  const hr=await call(tokens.hr,'GET','/cms/sites');assert.equal(hr.status,200);assert.deepEqual(hr.body.data.map(s=>s.id),[users.mainSite]);
  const ceo=await call(tokens.ceo,'GET','/cms/sites');assert.ok(ceo.body.data.some(s=>s.id===users.otherSite));
});
test('company palette takes only supported accessible colors with revisioned audited saves', async () => {
  const endpoint = '/cms/branding/palette/editor';
  assert.equal((await call(tokens.employee, 'GET', endpoint)).status, 403);
  const first = await call(tokens.ceo, 'GET', endpoint);
  assert.equal(first.status, 200, JSON.stringify(first.body));
  const { revision, defaults } = first.body.data;
  const changed = { ...defaults, primary: '#204e70', secondary: '#15191e', accent: '#7ddbff' };
  assert.equal((await call(tokens.ceo, 'PUT', endpoint, { revision, value: changed })).body.error.code, 'STEP_UP_REQUIRED');
  const stepped = await withStepUp(server.baseUrl, tokens.ceo);
  for (const value of [
    { ...changed, primary: '#eeeeee' },
    { ...changed, secondary: '#d2d2d2' },
    { ...changed, accent: '#1d242b' },
    { ...changed, background: '#171717' },
    { ...changed, primary: 'red;display:none' },
    { ...changed, warning: '#ffffff' },
  ]) {
    assert.equal((await call(stepped, 'PUT', endpoint, { revision, value })).status, 400);
  }
  assert.equal((await call(stepped, 'PUT', endpoint, { revision, value: changed })).status, 200);
  assert.equal((await call(stepped, 'PUT', endpoint, { revision, value: null })).status, 409);
  const publicPalette = await call(null, 'GET', '/cms/branding/palette');
  assert.equal(publicPalette.raw.headers.get('cache-control'), 'no-store');
  assert.deepEqual(publicPalette.body.data, changed);
  assert.equal((await call(stepped, 'GET', endpoint)).body.data.history[0].revision, revision + 1);
  assert.equal((await call(stepped, 'PUT', endpoint, { revision: revision + 1, value: null })).status, 200);
  assert.equal((await call(null, 'GET', '/cms/branding/palette')).body.data, null);
});
test('help publishes explicit revisions and enforces audiences and module availability', async () => {
  const endpoint = '/cms/help/editor';
  const content = { title: 'Synthetic attendance guide', body: 'Review the attendance sheet.\nCheck the dates.', moduleId: 'attendance', audience: 'HR' };
  const published = (token) => call(token, 'GET', '/cms/help/articles?search=Synthetic%20attendance');
  const stepped = await withStepUp(server.baseUrl, tokens.ceo);
  assert.equal((await call(tokens.employee, 'GET', endpoint)).status, 403);
  assert.equal((await published(null)).status, 401);
  assert.equal((await call(tokens.ceo, 'POST', endpoint, content)).status, 403);
  assert.equal((await call(stepped, 'POST', endpoint, { ...content, body: '<iframe>unsafe</iframe>' })).status, 400);
  assert.equal((await call(stepped, 'POST', endpoint, { ...content, moduleId: 'maintenance' })).status, 400);
  const created = await call(stepped, 'POST', endpoint, content);
  assert.equal(created.status, 200, JSON.stringify(created.body));
  const { id } = created.body.data;
  const path = `${endpoint}/${id}`;
  assert.deepEqual((await published(tokens.hr)).body.data, []);
  const live = await call(stepped, 'PUT', path, { revision: 1, state: 'PUBLISHED', content });
  assert.equal(live.status, 200, JSON.stringify(live.body));
  assert.equal((await published(tokens.hr)).body.data[0].body, content.body);
  assert.deepEqual((await published(tokens.employee)).body.data, []);
  assert.equal((await call(tokens.employee, 'GET', path)).status, 403);
  assert.equal((await call(stepped, 'PUT', path, { revision: 1, state: 'ARCHIVED', content })).status, 409);

  const draft = { ...content, audience: 'ALL', body: 'Unpublished details.' };
  assert.equal((await call(stepped, 'PUT', path, { revision: 2, state: 'DRAFT', content: draft })).status, 200);
  assert.equal((await published(tokens.hr)).body.data[0].body, content.body);
  assert.deepEqual((await published(tokens.employee)).body.data, []);
  await pool.query("INSERT INTO module_states(module_id, site_id, state, reason) VALUES ('attendance', NULL, 'MAINTENANCE','synthetic')");
  try { assert.deepEqual((await published(tokens.hr)).body.data, []); }
  finally { await pool.query("DELETE FROM module_states WHERE module_id = 'attendance'"); }

  assert.equal((await call(stepped, 'PUT', path, { revision: 3, state: 'ARCHIVED', content })).status, 200);
  assert.deepEqual((await published(tokens.hr)).body.data, []);
  assert.deepEqual((await call(stepped, 'GET', path)).body.data.map(({ revision }) => revision), [4, 3, 2, 1]);
  const audit = await pool.query("SELECT count(*)::int n FROM governance_audit_log WHERE metadata ->> 'articleId' = $1", [id]);
  assert.equal(audit.rows[0].n, 4);
});
test('official PDF templates are revisioned and preview only supported fields using synthetic documents', async () => {
  const endpoint = '/cms/branding/document-templates';
  const stepped = await withStepUp(server.baseUrl, tokens.ceo);
  const get = await call(tokens.ceo, 'GET', endpoint);
  assert.equal(get.status, 200, JSON.stringify(get.body));
  const { revision, types, defaultTemplate } = get.body.data;
  const template = { ...defaultTemplate, title: 'Synthetic proof', headerText: 'Operations team',
    footerText: 'For internal review', contactLine: 'Company support desk', layout: 'COMPACT_HEADER',
    signatureLabels: ['Warehouse signoff'] };
  assert.equal((await call(tokens.employee, 'GET', endpoint)).status, 403);
  assert.equal((await call(tokens.employee, 'POST', `${endpoint}/ipo/preview`, template)).status, 403);
  assert.equal((await call(stepped, 'PUT', `${endpoint}/gate_pass`, { revision, template })).status, 400);
  assert.equal((await call(stepped, 'PUT', `${endpoint}/ipo`, { revision, template: { ...template, footerText: '<script>' } })).status, 400);
  assert.equal((await call(tokens.ceo, 'PUT', `${endpoint}/ipo`, { revision, template })).status, 403);
  const applied = await call(stepped, 'PUT', `${endpoint}/ipo`, { revision, template });
  assert.equal(applied.status, 200, JSON.stringify(applied.body));
  assert.deepEqual(applied.body.data.value.ipo, template);
  assert.equal((await call(stepped, 'PUT', `${endpoint}/ipo`, { revision, template: null })).status, 409);
  for (const [type, definition] of Object.entries(types)) {
    const response = await fetch(`${server.baseUrl}/api/v1${endpoint}/${type}/preview`, {
      method: 'POST', headers: { Cookie: stepped, Origin: 'http://localhost:5173', 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...template, signatureLabels: definition.signatures.length ? template.signatureLabels : [] }),
    });
    assert.equal(response.status, 200, type);
    assert.equal(response.headers.get('content-type'), 'application/pdf');
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
    assert.equal(Buffer.from(await response.arrayBuffer()).subarray(0, 5).toString(), '%PDF-');
  }
  assert.equal((await call(stepped, 'PUT', `${endpoint}/ipo`, { revision: revision + 1, template: null })).status, 200);
  const publicContent = (await call(null, 'GET', '/cms/public-content')).body.data;
  assert.ok(!('document.templates' in publicContent));
});
test('navigation settings only edit supported presentation and have revisioned audited writes', async () => {
  const endpoint = '/cms/navigation/editor';
  const anonymous = await call(null, 'GET', '/cms/navigation');
  assert.equal(anonymous.status, 401);
  assert.equal((await call(tokens.employee, 'GET', endpoint)).status, 403);
  const editor = await call(tokens.ceo, 'GET', endpoint);
  assert.equal(editor.status, 200, JSON.stringify(editor.body));
  const { revision, paths } = editor.body.data;
  assert.ok(paths.includes('/gate-passes'));
  assert.ok(!paths.includes('/cms'));
  const entries = [{ path: '/gate-passes', label: 'Site passes', group: 'Operations', hidden: true }];
  assert.equal((await call(tokens.ceo, 'PUT', endpoint, { revision, entries })).body.error.code, 'STEP_UP_REQUIRED');
  const stepped = await withStepUp(server.baseUrl, tokens.ceo);
  for (const invalid of [
    [{ path: '/cms', hidden: true }],
    [{ path: '//example.invalid', label: 'External' }],
    [{ path: '/gate-passes', label: '<b>Unsafe</b>' }],
    [entries[0], entries[0]],
    [{ path: '/gate-passes', permission: 'gate_pass.approve' }],
  ]) {
    assert.equal((await call(stepped, 'PUT', endpoint, { revision, entries: invalid })).status, 400);
  }
  const changed = await call(stepped, 'PUT', endpoint, { revision, entries });
  assert.equal(changed.status, 200, JSON.stringify(changed.body));
  assert.equal(changed.body.data.revision, revision + 1);
  assert.equal((await call(stepped, 'PUT', endpoint, { revision, entries: [] })).status, 409);
  assert.deepEqual((await call(tokens.employee, 'GET', '/cms/navigation')).body.data, changed.body.data);
  const history = (await call(stepped, 'GET', endpoint)).body.data.history;
  assert.equal(history[0].revision, revision + 1);
  const restored = await call(stepped, 'PUT', endpoint, { revision: revision + 1, entries: [] });
  assert.equal(restored.status, 200);
  assert.deepEqual(restored.body.data.entries, []);
});
test('permission metadata is meaningful and editable without creation, rename or enforcement changes',async()=>{
  const catalog=await call(tokens.ceo,'GET','/cms/permissions');assert.equal(catalog.status,200);
  assert.ok(catalog.body.data.every(p=>p.display_name.trim()&&p.description.trim()&&p.category.trim()));
  const original=catalog.body.data.find(p=>p.code==='employees.view');
  const form={displayName:'View Employee Records',description:original.description,category:'Workforce',helpText:'Within permitted scope.'};
  assert.equal((await call(tokens.ceo,'PATCH','/cms/permissions/employees.view',{...form,code:'root.all'})).status,400);
  assert.equal((await call(tokens.ceo,'POST','/cms/permissions',{code:'root.all',...form})).status,404);
  assert.equal((await call(tokens.ceo,'PATCH','/cms/permissions/root.all',form)).status,404);
  const changed=await call(tokens.ceo,'PATCH','/cms/permissions/employees.view',form);assert.equal(changed.status,200);assert.equal(changed.body.data.code,'employees.view');
  assert.equal((await pool.query("SELECT count(*) FROM permissions WHERE code='root.all'")).rows[0].count,'0');
  const audit=await pool.query("SELECT metadata FROM governance_audit_log WHERE action='PERMISSION_METADATA_CHANGED' AND metadata->>'code'='employees.view' ORDER BY created_at DESC LIMIT 1");
  assert.equal(audit.rows[0].metadata.before.display_name,original.display_name);
  await call(tokens.ceo,'PATCH','/cms/permissions/employees.view',{displayName:original.display_name,description:original.description,category:original.category,helpText:original.help_text});
});
test('public text uses allowlisted typed keys, optimistic locking, transactional audit and independent category authority',async()=>{
  const get=()=>call(tokens.ceo,'GET','/cms/settings/content');
  const row=(await get()).body.data.find(r=>r.key==='login.heading');
  const patch=value=>call(tokens.ceo,'PATCH','/cms/settings/login.heading',{value,revision:row.revision});
  for(const value of ['<img src=x onerror=alert(1)>','<script>alert(1)</script>','',42,'x'.repeat(121)])assert.equal((await patch(value)).status,400);
  assert.equal((await call(tokens.ceo,'PATCH','/cms/settings/arbitrary.script',{value:'x',revision:1})).status,404);
  assert.equal((await call(tokens.ceo,'PATCH','/cms/settings/login.heading',{value:'Safe',revision:row.revision,secret:'not accepted'})).status,400);
  const changed=await patch('Welcome to E-Set');assert.equal(changed.status,200,JSON.stringify(changed.body));
  assert.equal((await patch('Stale overwrite')).status,409);
  const publicResult=await call(null,'GET','/cms/public-content');assert.equal(publicResult.status,200);assert.equal(publicResult.body.data['login.heading'],'Welcome to E-Set');assert.equal(Object.keys(publicResult.body.data).length,9);assert.ok(!('company.logo' in publicResult.body.data));
  const audit=await pool.query("SELECT metadata,scope_site_id FROM governance_audit_log WHERE action='CMS_SETTING_CHANGED' ORDER BY created_at DESC LIMIT 1");
  assert.equal(audit.rows[0].metadata.before,row.value);assert.equal(audit.rows[0].metadata.after,'Welcome to E-Set');assert.equal(audit.rows[0].scope_site_id,null);
  assert.equal((await grant(users.siteManager,'cms.content.manage')).status,200);
  assert.equal((await call(tokens.manager,'GET','/cms/settings/content')).status,200);
  assert.equal((await call(tokens.manager,'PATCH','/cms/settings/company.short_name',{value:'No',revision:1})).status,403);
  assert.equal((await grant(users.siteManager,'cms.content.manage','DENY')).status,200);
  assert.equal((await call(tokens.manager,'PATCH','/cms/settings/login.heading',{value:'No',revision:changed.body.data.revision})).status,403);
  await call(tokens.ceo,'PATCH','/cms/settings/login.heading',{value:row.value,revision:changed.body.data.revision});
});
test('audit projection retains historical site, paginates deterministically and withholds sensitive metadata',async()=>{
  assert.equal((await grant(users.siteManager,'cms.audit.view')).status,200);
  const inserted=[];
  for(const target of [users.employee,users.otherSiteTeamLead]){
    const r=await pool.query("INSERT INTO governance_audit_log(actor_user_id,target_user_id,action,metadata) VALUES ($1,$2,'USER_CREATED',$3) RETURNING id,scope_site_id",[users.ceo,target,{password:'DO_NOT_DISCLOSE',amount:123456,token:'DO_NOT_DISCLOSE'}]);inserted.push(r.rows[0]);
  }
  assert.equal(inserted[0].scope_site_id,users.mainSite);assert.equal(inserted[1].scope_site_id,users.otherSite);
  await pool.query('UPDATE users SET site_id=$1,department_id=$3 WHERE id=$2',[users.otherSite,users.employee,users.otherSiteDepartment]);
  try{
    const result=await call(tokens.manager,'GET','/cms/audit?action=USER_CREATED');assert.equal(result.status,200);
    assert.ok(result.body.data.items.some(r=>r.id===inserted[0].id));assert.ok(!result.body.data.items.some(r=>r.id===inserted[1].id));
    assert.ok(!JSON.stringify(result.body).includes('DO_NOT_DISCLOSE'));assert.ok(!JSON.stringify(result.body).includes('123456'));
    assert.equal((await call(tokens.manager,'GET',`/cms/audit?siteId=${users.otherSite}`)).status,403);
    const other=await call(tokens.ceo,'GET',`/cms/audit?siteId=${users.otherSite}&action=USER_CREATED`);assert.ok(other.body.data.items.some(r=>r.id===inserted[1].id));
    const p1=(await call(tokens.ceo,'GET','/cms/audit?pageSize=1')).body.data;
    const p2=(await call(tokens.ceo,'GET','/cms/audit?pageSize=1&page=2')).body.data;
    assert.equal(p1.hasMore,true);assert.notEqual(p1.items[0].id,p2.items[0].id);
    assert.equal((await call(tokens.ceo,'GET','/cms/audit?pageSize=10000')).status,400);
    assert.equal((await call(tokens.ceo,'GET','/cms/audit?unknown=x')).status,400);
  }finally{await pool.query('UPDATE users SET site_id=$1,department_id=$3 WHERE id=$2',[users.mainSite,users.employee,users.departmentA]);}
});
test('system and integration status only expose fixed safe projections, no credential endpoints',async()=>{
  const system=await call(tokens.ceo,'GET','/cms/system');assert.equal(system.status,200,JSON.stringify(system.body));
  assert.deepEqual(Object.keys(system.body.data).sort(),['backendRevision','environment','expectedMigration','latestMigration','expectedProvisioning','actualProvisioning','ready','schemaCompatible','authServingHealthy','runtimeAccessHealthy','runtimeProvisioningCompatible'].sort());
  assert.equal(system.body.data.expectedMigration,'1787464000000_data-management-hardening');
  const integrations=await call(tokens.ceo,'GET','/cms/integrations');assert.equal(integrations.status,200);
  assert.ok(integrations.body.data.filter(i=>['Dropbox','Google Drive','Attendance'].includes(i.name)).every(i=>i.state==='not_configured'));
  assert.equal((await call(tokens.ceo,'POST','/cms/integrations',{token:'not accepted'})).status,404);
});

test('audit date ranges compare instants when timestamp precision differs',async()=>{
  const range = (from, to) => `/cms/audit?${new URLSearchParams({from,to})}`;
  const start = '2026-01-01T00:00:00Z';
  const later = '2026-01-01T00:00:00.100Z';
  assert.equal((await call(tokens.ceo,'GET',range(start,later))).status,200);
  assert.equal((await call(tokens.ceo,'GET',range(later,start))).status,400);
  assert.equal((await call(tokens.ceo,'GET',range(start,'2026-01-01T00:00:00.000Z'))).status,200);
});

test('reused Organization and Workforce reference writes audit atomically without changing lifecycle rules',async()=>{
  const created=await call(tokens.hr,'POST','/departments',{name:`CMS audit department ${Date.now()}`});
  assert.equal(created.status,201,JSON.stringify(created.body));
  const id=created.body.data.id;
  assert.equal((await call(tokens.hr,'PATCH',`/departments/${id}`,{isActive:false})).status,200);
  const rows=await pool.query("SELECT metadata,scope_site_id FROM governance_audit_log WHERE action='CONFIGURATION_CHANGED' AND metadata->>'targetId'=$1 ORDER BY created_at,id",[id]);
  assert.equal(rows.rowCount,2);assert.equal(rows.rows[0].metadata.operation,'create');
  assert.equal(rows.rows[1].metadata.before.is_active,true);assert.equal(rows.rows[1].metadata.after.is_active,false);assert.equal(rows.rows[1].scope_site_id,users.mainSite);
  assert.equal((await call(tokens.hr,'PATCH',`/departments/${id}`,{isActive:true})).status,200);
  const global=await call(tokens.hr,'POST','/employment-types',{code:`CMS${Date.now()}`,name:'CMS audit employment type'});
  assert.equal(global.status,201,JSON.stringify(global.body));
  const globalAudit=await pool.query("SELECT scope_site_id FROM governance_audit_log WHERE metadata->>'targetId'=$1",[global.body.data.id]);assert.equal(globalAudit.rows[0].scope_site_id,null);
});

test('reference update rolls back when its audit cannot be recorded',async()=>{
  const before=(await pool.query('SELECT name FROM departments WHERE id=$1',[users.departmentA])).rows[0].name;
  await assert.rejects(()=>mutateConfiguration({id:randomUUID()},'departments',users.departmentA,
    async client=>(await client.query("UPDATE departments SET name='Must roll back' WHERE id=$1 RETURNING id",[users.departmentA])).rows[0]),{code:'23503'});
  assert.equal((await pool.query('SELECT name FROM departments WHERE id=$1',[users.departmentA])).rows[0].name,before);
});

test('audit names the target user and override capability, never the free-text reason',async()=>{
  const denied=await call(tokens.ceo,'PUT',`/users/${users.employee}/permissions/demand.view`,{effect:'DENY',reason:'DO_NOT_DISCLOSE_REASON'});
  assert.equal(denied.status,200,JSON.stringify(denied.body));
  try{
    const result=await call(tokens.ceo,'GET','/cms/audit?action=PERMISSION_DENIED&pageSize=5');
    assert.equal(result.status,200);
    const row=result.body.data.items.find(item=>item.target_user_id===users.employee);
    assert.ok(row,'the DENY event is listed');
    assert.equal(row.target_user_email,'employee@test.eset.local');
    assert.equal(row.target_user_name,'Test Employee');
    assert.equal(row.capability_code,'demand.view');
    assert.ok(!JSON.stringify(result.body).includes('DO_NOT_DISCLOSE_REASON'));
  }finally{
    await call(tokens.ceo,'DELETE',`/users/${users.employee}/permissions/demand.view`);
  }
});
