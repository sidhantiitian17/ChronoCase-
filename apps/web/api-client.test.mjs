import assert from 'node:assert/strict';
import test from 'node:test';
import { API, FIXTURE } from '@chronocase/shared';
import { apiClient, ApiError, describeApiError } from './api-client.mjs';

test('sends schema-validated same-origin API requests using only the demo-session token', async () => {
  const client = apiClient({ token: 'synthetic', transport: async (url, init) => {
    assert.equal(url, '/api/tickets?view=mine');
    assert.equal(init.headers.Authorization, 'Bearer synthetic');
    assert.equal(init.redirect, 'error');
    return Response.json({ items: [], total: 0 });
  } });
  assert.deepEqual(await client.list('mine'), { items: [], total: 0 });
  await assert.rejects(client.detail('77419'), TypeError);
  assert.throws(() => client.list('invalid'), { name: 'ZodError' });
  const login = apiClient({ transport: async (url, init) => {
    assert.equal(url, '/api/auth/login');
    assert.equal(init.headers.Authorization, undefined);
    assert.deepEqual(JSON.parse(init.body), { email: FIXTURE.users.elena });
    return Response.json({}, { status: 503 });
  } });
  await assert.rejects(login.login(FIXTURE.users.elena), { name: 'ApiError', status: 503 });
});

test('rejects malformed live responses and respects a typed 404', async () => {
  const bad = apiClient({ transport: async () => Response.json({ items: [], total: '0' }) });
  await assert.rejects(bad.list('mine'), e => e instanceof ApiError && e.code === 'INVALID_RESPONSE');
  const denied = apiClient({ transport: async () => Response.json({ error: { code: 'NOT_FOUND', message: 'Not found' } }, { status: 404 }) });
  await assert.rejects(denied.detail(77419), { status: 404, code: 'NOT_FOUND' });
});

test('lead CSV adapter uses the declared filters and rejects non-CSV payloads', async () => {
  const response = await apiClient({ transport: async (url, init) => {
    assert.equal(url, '/api/export/tickets.csv?status=OPEN');
    assert.equal(init.headers.Accept, 'text/csv');
    return new Response('id,title\n1,Fixture\n', { headers: { 'Content-Type': 'text/csv; charset=utf-8' } });
  } }).exportCsv({ status:'OPEN', agency:'ignored-by-shared-contract' });
  assert.match(await response.text(), /1,Fixture/);
  await assert.rejects(apiClient({ transport: async () => Response.json({ items: [] }) }).exportCsv(), { code: 'INVALID_RESPONSE' });
});

test('queue list retains the next offset and forwards an explicit page without dropping filters', async () => {
  const client = apiClient({ transport: async url => {
    const query = new URL(url, 'http://127.0.0.1').searchParams;
    assert.equal(query.get('view'), 'all');
    assert.equal(query.get('bookingRef'), 'TBOH-77419');
    assert.equal(query.get('offset'), '200');
    assert.equal(query.has('limit'), false);
    return Response.json({ items: [], total: 55010, nextOffset: 400 });
  } });
  const page = await client.list('all', { bookingRef: 'TBOH-77419', offset: 200 });
  assert.deepEqual(page, { items: [], total: 55010, nextOffset: 400 });
  assert.throws(() => client.list('all', { offset: -1 }), TypeError);
  assert.throws(() => client.list('all', { limit: 501 }), TypeError);
});

test('error messages include the server request ID when available', async () => {
  const client = apiClient({ transport: async () => Response.json({
    error: { code: 'NOT_FOUND', message: 'Ticket not found', requestId: 'req-311' },
  }, { status: 404, headers: { 'X-Request-Id': 'req-311' } }) });
  await assert.rejects(client.detail(77419), error => error.code === 'NOT_FOUND'
    && error.requestId === 'req-311'
    && describeApiError(error, 'Failed') === 'Ticket not found (Request ID: req-311)');
  assert.equal(describeApiError(new Error('Disconnected'), 'Failed'), 'Disconnected');
});

test('organization configuration accepts tenant-specific codes and preserves the server labels', async () => {
  const config = {
    organization:{id:'demo-org',slug:'demo',name:'Demo',branding:{productName:'Demo Desk',logoUrl:null,primaryColor:'#234F43',accentColor:'#587A61'}},
    regions:[{code:'APJ',name:'Asia-Pacific',offsetMinutes:480,weekendDays:[0,6],holidays:[]}],
    queues:[{code:'OVERNIGHT_DESK',name:'Overnight desk',kind:'TEAM'}],
  };
  const api = apiClient({token:'fake', transport:async (url, request) => {
    assert.equal(url, '/api/org/config');
    assert.equal(request.headers.Authorization, 'Bearer fake');
    return Response.json(config);
  }});
  assert.deepEqual(await api.orgConfig(), API.orgConfig ? config : null);
});

test('optional settings use the same authenticated transport and reject malformed IDs', async () => {
  const requests=[];
  const api=apiClient({token:'synthetic',transport:async(url,init)=>{
    requests.push([url,init.method,init.headers.Authorization,init.body?JSON.parse(init.body):null]);
    return init.method==='DELETE' ? new Response(null,{status:204}) : Response.json({items:[]});
  }});
  assert.deepEqual(await api.listTicketMacros(77419),{items:[]});
  assert.deepEqual(await api.webhookDeliveries('hook-42'),{items:[]});
  await api.removeWebhook('hook-42');
  await assert.rejects(api.removeWebhook('../another-route'),TypeError);
  assert.deepEqual(requests,[
    ['/api/tickets/77419/macros','GET','Bearer synthetic',null],
    ['/api/webhooks/hook-42/deliveries','GET','Bearer synthetic',null],
    ['/api/webhooks/hook-42','DELETE','Bearer synthetic',null]
  ]);
});
test('optional route errors surface request IDs and never treat forbidden as empty', async () => {
  const api=apiClient({transport:async()=>Response.json({error:{code:'FORBIDDEN',message:'Forbidden'}},{status:403,headers:{'x-request-id':'req-extra-test'}})});
  await assert.rejects(api.listWebhooks(),error =>
    error.status===403 && describeApiError(error).includes('Request ID: req-extra-test'));
});
