import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
test('A + D in browser: create, isolate, escalate, claim, reload', async () => {
  const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}), headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(process.env.DEMO_URL ?? 'http://127.0.0.1:3101');
    const role = page.getByLabel('Demo role');
    const detail = page.getByRole('complementary', { name: 'Ticket detail' });
    const ticket = () => page.getByRole('button', { name: /Third contact/ });
    await role.selectOption('dxb');
    await page.getByRole('button', { name: 'Create refund ticket' }).click();
    assert.match(await detail.innerText(), /#77417/);
    assert.match(await detail.innerText(), /#77418/);
    assert.doesNotMatch(await detail.innerText(), /88110|Finance review pending/);
    await role.selectOption('lon');
    assert.equal(await ticket().count(), 0);
    await role.selectOption('elena');
    await ticket().click();
    assert.match(await detail.innerText(), /180 min/);
    await page.getByRole('button', { name: 'Escalate', exact: true }).click();
    await role.selectOption('priya');
    await ticket().click();
    await page.getByRole('button', { name: 'Claim ticket' }).click();
    assert.match(await detail.innerText(), /Claimed by Priya/);
    await page.reload();
    await role.selectOption('priya');
    await ticket().click();
    assert.match(await detail.innerText(), /Claimed by Priya/);
  } finally { await browser.close(); }
});
test('C in browser: supplier TO/CC survive transfer; agency thread stays separate', async () => {
  const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}), headless: true });
  try {
    const page = await browser.newPage();
    await page.goto(process.env.DEMO_URL ?? 'http://127.0.0.1:3101');
    const ticket = page.getByRole('button', { name: /Supplier refund correspondence/ });
    await ticket.click();
    const supplier = page.getByRole('region', { name: 'Supplier conversation' });
    const agency = page.getByRole('region', { name: 'Agency conversation' });
    await supplier.getByRole('textbox').fill('Please confirm the supplier refund.');
    await supplier.getByRole('button', { name: 'Record preview' }).click();
    const before = await supplier.locator('dl').innerText();
    await page.getByRole('button', { name: 'Transfer to Supplier disputes' }).click();
    assert.equal(await supplier.locator('dl').innerText(), before);
    assert.match(await supplier.innerText(), /Preview recipients: reservations@hotel.example, ops@partner.example/);
    assert.match(await agency.innerText(), /refunds@agency.example/);
    assert.doesNotMatch(await agency.innerText(), /supplier refund/);
    await page.reload();
    await ticket.click();
    assert.equal(await supplier.locator('dl').innerText(), before);
    await page.getByLabel('Demo role').selectOption('dxb');
    await ticket.click();
    assert.equal(await supplier.count(), 0);
  } finally { await browser.close(); }
});

test('live frontend reads the shared schema and escalates through the HTTP contract', async () => {
  const { FIXTURE } = await import('@chronocase/shared');
  const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}), headless: true });
  try {
    const page = await browser.newPage();
    const t = { id: 77419, bookingRef: FIXTURE.bookingRef, bookingCaseId: 'case-demo',
      agency: { id: 'dxb', code: 'DXB', name: 'DXB' }, title: 'Contract refund ticket', description: '',
      status: 'OPEN', queue: 'MEA_OPS', priority: 'NORMAL', assignee: null,
      intent: { code: 'REFUND::STATUS', source: 'SUGGESTED', confidence: 0.9 },
      sla: { state: 'AT_RISK', slackMinutes: 180, qscore: 153, deadline: FIXTURE.lcd },
      repeatCount: 3, version: 1, createdAt: FIXTURE.now, updatedAt: FIXTURE.now,
      checkIn: FIXTURE.checkIn, lcd: FIXTURE.lcd, dependencies: null, routing: { ruleId: 'R-demo', reason: 'MEA and priority' },
      linked: [{ id: 77417, title: 'Prior contact', status: 'RESOLVED', createdAt: FIXTURE.now }],
      timeline: [], comments: [], envelopes: [],
    };
    await page.route('**/api/**', async route => {
      const req = route.request(), path = new URL(req.url()).pathname;
      if (path === '/api/auth/login') {
        assert.equal(req.postDataJSON().email, FIXTURE.users.elena);
        return route.fulfill({ json: { token: 'fixture-token', user: {
          id: 'elena', email: FIXTURE.users.elena, name: 'Elena', role: 'AGENT', agency: null, region: 'EU',
        }} });
      }
      assert.equal(req.headers().authorization, 'Bearer fixture-token');
      if (path === '/api/tickets') return route.fulfill({ json: { items: [t], total: 1 } });
      if (path === '/api/events' || path === '/api/org/config') return route.fulfill({ status: 404, body: '' });
      if (path === '/api/agents') return route.fulfill({ json: { items: [] } });
      if (path === '/api/tickets/77419/escalate') {
        assert.equal(req.method(), 'POST');
        Object.assign(t, { status: 'ESCALATED', queue: 'ESCALATIONS', timeline: [
          { id: 'e1', type: 'ESCALATED', at: FIXTURE.now, actor: null, message: 'Moved to manager queue', visibility: 'PUBLIC' },
        ]});
      }
      return route.fulfill({ json: t });
    });
    await page.goto(process.env.DEMO_URL ?? 'http://127.0.0.1:3101');
    await page.getByRole('button', { name: 'Live API' }).click();
    await page.getByRole('button', { name: 'Connect to API' }).click();
    await page.getByRole('button', { name: /Contract refund ticket/ }).click();
    const detail = page.getByRole('complementary', { name: 'Live ticket detail' });
    await detail.getByText(/180 min slack/).waitFor();
    assert.match(await detail.innerText(), /77417/);
    await page.getByRole('button', { name: 'Escalate', exact: true }).click();
    await detail.getByText('Moved to manager queue').waitFor();
    assert.ok(await page.evaluate(() => !JSON.stringify(localStorage).includes('fixture-token')));
    await page.getByRole('button', { name: 'Sign out of demo' }).click();
    assert.equal(await page.getByRole('button', { name: 'Connect to API' }).count(), 1);
  } finally { await browser.close(); }
});

test('lead insights open the exact linked ticket in the mocked live HTTP contract', async () => {
  const { FIXTURE } = await import('@chronocase/shared');
  const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}), headless: true });
  try {
    const page = await browser.newPage();
    const ticket = { id: 90213, bookingRef: 'TBOH-90213', bookingCaseId: 'synthetic-case',
      agency: { id: 'lon', code: 'LON', name: 'London fixture' }, title: 'Exact insights sample',
      status: 'OPEN', queue: 'EU_OPS', priority: 'NORMAL', assignee: null,
      intent: { code: 'TECH_ISSUE::XML_SYNC', source: 'SELECTED', confidence: null },
      sla: {state:'HEALTHY',slackMinutes:null,qscore:0,deadline:null}, repeatCount:1, version:1,
      createdAt:FIXTURE.now, updatedAt:FIXTURE.now, description:'', checkIn:null,lcd:null,dependencies:null,routing:null,
      linked:[],timeline:[],comments:[],envelopes:[] };
    await page.route('**/api/**', async route => {
      const path = new URL(route.request().url()).pathname;
      if (path === '/api/auth/login') return route.fulfill({ json: {
        token:'fixture-token', user:{ id:'lead', email:FIXTURE.users.vikram, name:'Vikram', role:'LEAD', region:null, agency:null },
      }});
      if (path === '/api/engines/health') return route.fulfill({ json:{
        embedder:{name:'hash-ngram',model:'synthetic-fallback',fallbackReason:'fixture',state:'test'},bands:{auto:0.82,suggest:0.65},linkWindowDays:14,
      }});
      if (path === '/api/insights/themes') return route.fulfill({ json:{
        weekStart:FIXTURE.now, weekEnd:FIXTURE.checkIn, backend:'fixture', total:42,
        themes:[{key:'xml',label:'XML LCD follow-up',intent:'TECH_ISSUE::XML_SYNC',family:'TECH_ISSUE',
          terms:['lcd'],count:42,lastWeek:15,wow:180,trend:'UP',bug:null,
          examples:[{id:ticket.id,title:ticket.title,bookingRef:ticket.bookingRef,createdAt:FIXTURE.now}] }],
      }});
      if (path === '/api/tickets') {
        const offset = new URL(route.request().url()).searchParams.get('offset');
        if (!offset) return route.fulfill({ json: { items: [{ ...ticket, id: 90212, title: 'First queue page' }], total: 2, nextOffset: 1 } });
        assert.equal(offset, '1');
        return route.fulfill({ json: { items: [ticket], total: 2, nextOffset: null } });
      }
      if (path === '/api/events' || path === '/api/org/config') return route.fulfill({ status: 404, body: '' });
      if (path === '/api/agents') return route.fulfill({ json:{ items:[] } });
      if (path === '/api/tickets/90213') return route.fulfill({ json:ticket });
      throw new Error('Unexpected route: '+path);
    });
    await page.goto(process.env.DEMO_URL ?? 'http://127.0.0.1:3101');
    await page.getByRole('button',{name:'Live API'}).click();
    await page.getByLabel('Demo account').selectOption('vikram');
    await page.getByRole('button',{name:'Connect to API'}).click();
    await page.getByText('1 of 2 tickets loaded', { exact: true }).waitFor();
    await page.getByRole('button',{name:'Load more tickets', exact:true}).click();
    await page.getByText('2 of 2 tickets loaded', { exact: true }).waitFor();
    await page.getByRole('button',{name:/Exact insights sample/}).waitFor();
    assert.equal(await page.getByRole('button',{name:'Load more tickets', exact:true}).count(), 0);
    await page.getByRole('button',{name:'Insights', exact:true}).click();
    await page.getByText('(fallback, not FastEmbed)',{exact:false}).waitFor();
    await page.getByRole('button',{name:/#90213.*Exact insights sample/}).click();
    await page.getByRole('complementary',{name:'Live ticket detail'}).getByRole('heading',{name:'Exact insights sample'}).waitFor();
  } finally { await browser.close(); }
});

test('queue, detail, Insights and calendar failures show request IDs and retry in place', async () => {
  const { FIXTURE } = await import('@chronocase/shared');
  const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}), headless: true });
  try {
    const page=await browser.newPage();
    const ticket={id:90213,bookingRef:'TBOH-90213',bookingCaseId:'case-synthetic',agency:{id:'lon',code:'LON',name:'London fixture'},
      title:'State recovery ticket',status:'OPEN',queue:'EU_OPS',priority:'NORMAL',assignee:null,description:'',
      intent:{code:'REFUND::STATUS',source:'SELECTED',confidence:null},sla:{state:'HEALTHY',slackMinutes:null,qscore:0,deadline:null},
      repeatCount:1,version:1,createdAt:FIXTURE.now,updatedAt:FIXTURE.now,checkIn:null,lcd:null,dependencies:null,routing:null,
      linked:[],timeline:[],comments:[],envelopes:[]};
    const failed = new Set();
    const recoverable = {
      '/api/tickets':['queue',{items:[ticket],total:1}],
      '/api/tickets/90213':['detail',ticket],
      '/api/insights/themes':['insights',{weekStart:FIXTURE.now,weekEnd:FIXTURE.checkIn,backend:'fixture',total:0,themes:[]}],
      '/api/sim':['calendar',{now:FIXTURE.now,frozen:false,calendars:{},outages:[]}],
    };
    await page.route('**/api/**', async route=>{
      const path=new URL(route.request().url()).pathname;
      if(path==='/api/auth/login') return route.fulfill({json:{token:'fixture-token',user:{
        id:'lead',email:FIXTURE.users.vikram,name:'Vikram',role:'LEAD',region:null,agency:null
      }}});
      if(path==='/api/agents') return route.fulfill({json:{items:[]}});
      if(!recoverable[path]) return route.fulfill({status:404,body:''});
      const [scope,data]=recoverable[path];
      if(failed.has(path)) return route.fulfill({json:data});
      failed.add(path);
      return route.fulfill({status:503,headers:{'x-request-id':'req-'+scope},json:{error:{code:'UNAVAILABLE',message:'Try again.'}}});
    });
    await page.goto(process.env.DEMO_URL??'http://127.0.0.1:3101');
    await page.getByRole('button',{name:'Live API'}).click();
    await page.getByLabel('Demo account').selectOption('vikram');
    await page.getByRole('button',{name:'Connect to API'}).click();
    await page.getByRole('alert').getByText(/Request ID: req-queue/).waitFor();
    await page.getByRole('button',{name:'Retry queue'}).click();
    await page.getByRole('button',{name:/State recovery ticket/}).click();
    await page.getByRole('alert').getByText(/Request ID: req-detail/).waitFor();
    await page.getByRole('button',{name:'Retry ticket details'}).click();
    await page.getByRole('heading',{name:'State recovery ticket'}).waitFor();
    await page.getByRole('button',{name:'Insights',exact:true}).click();
    await page.getByRole('alert').getByText(/Request ID: req-insights/).waitFor();
    await page.getByRole('button',{name:'Retry insights'}).click();
    await page.getByText('No themes for this week.').waitFor();
    await page.getByRole('button',{name:'Calendar',exact:true}).click();
    const drawer=page.getByRole('dialog',{name:'Regional calendar'});
    await drawer.getByText(/Request ID: req-calendar/).waitFor();
    await drawer.getByRole('button',{name:'Reload calendar'}).click();
    await drawer.getByText('No calendar configured for this region.').waitFor();
  } finally { await browser.close(); }
});
