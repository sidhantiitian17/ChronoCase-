// Tenant isolation: a second organization on the same database sees none of the demo tenant's data,
// and the demo tenant sees none of its data, whatever ids or filters either side sends.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { TicketList, TicketDetail, UserPublic, OrgConfig, SimState } from '@chronocase/shared';
import { setup } from './helpers.mjs';
import { upsertTenant } from '../src/tenant.mjs';

// A second customer with nothing in common with the demo tenant but the database: its own region code,
// calendar, team queue and routing table. Nothing about it exists in code.
const ACME_TENANT = {
  organization: { id: 'org_acme', slug: 'acme', name: 'Acme Travel',
    branding: { productName: 'Acme Desk', logoUrl: null, primaryColor: '#123456', accentColor: '#654321' } },
  regions: [{ code: 'GULF', name: 'Gulf desk', offsetMinutes: 180, weekendDays: [5], holidays: [{ date: '2026-12-18', name: 'Acme founders day' }] }],
  queues: [{ code: 'TRIAGE', name: 'Inbox', kind: 'SYSTEM' }, { code: 'GULF_DESK', name: 'Gulf desk', kind: 'TEAM' }],
  routingRules: {
    contentType: 'application/vnd.gorules.decision',
    edges: [{ id: 'e1', sourceId: 'in', targetId: 't', type: 'edge' }, { id: 'e2', sourceId: 't', targetId: 'out', type: 'edge' }],
    nodes: [
      { id: 'in', type: 'inputNode', name: 'Ticket', position: { x: 0, y: 0 } },
      { id: 't', type: 'decisionTableNode', name: 'Acme routing', position: { x: 200, y: 0 }, content: {
        hitPolicy: 'first',
        inputs: [{ id: 'i_region', name: 'Region', field: 'region' }],
        outputs: [{ id: 'o_queue', name: 'Queue', field: 'queue' }, { id: 'o_rule', name: 'Rule', field: 'ruleId' }, { id: 'o_why', name: 'Why', field: 'why' }],
        rules: [{ _id: 'a1', i_region: '"GULF"', o_queue: '"GULF_DESK"', o_rule: '"A-1"', o_why: '"Gulf agency"' }] } },
      { id: 'out', type: 'outputNode', name: 'Route', position: { x: 400, y: 0 } },
    ],
  },
};

let h;
let acme;
const ACME = { agent: 'agent@acme-travel.test', requester: 'desk@acme-agency.test', lead: 'lead@acme-travel.test' };

before(async () => {
  h = await setup();
  const org = await upsertTenant(h.prisma, ACME_TENANT);
  const agency = await h.prisma.agency.create({ data: { id: 'agency_acme_dxb', organizationId: org.id, code: 'DXB', name: 'Acme Dubai',
    region: 'GULF', tier: 'GOLD' } });
  const agent = await h.prisma.user.create({ data: { id: 'user_acme_agent', organizationId: org.id, email: ACME.agent, name: 'Acme Agent',
    role: 'AGENT', region: 'GULF', shiftStart: 0, shiftEnd: 24, skills: [] } });
  await h.prisma.user.create({ data: { id: 'user_acme_desk', organizationId: org.id, email: ACME.requester, name: 'Acme Desk',
    role: 'REQUESTER', agencyId: agency.id, skills: [] } });
  await h.prisma.user.create({ data: { id: 'user_acme_lead', organizationId: org.id, email: ACME.lead, name: 'Acme Lead',
    role: 'LEAD', skills: [] } });
  // Same agency code and the same booking reference as the demo tenant's journey A.
  const { body } = await h.call(ACME.requester, 'POST', '/api/tickets', { status: 201, schema: TicketDetail,
    body: { bookingRef: 'TBOH-77417', title: 'Refund still pending', priority: 'URGENT', intent: 'REFUND::STATUS' } });
  acme = { org, agency, agent, ticket: body };
});
after(async () => h.close());

const list = async (who, qs) => (await h.call(who, 'GET', `/api/tickets?${qs}`, { status: 200, schema: TicketList })).body;

test('a new ticket links and routes only inside its own organization', async () => {
  assert.deepEqual(acme.ticket.linked, [], 'the demo tenant has TBOH-77417 too, but it is not linked');
  assert.equal(acme.ticket.assignee?.id, acme.agent.id, 'routed to the only agent of its own organization');
  assert.equal(acme.ticket.queue, 'GULF_DESK', 'by its own routing table');
  const staffView = (await h.call(ACME.agent, 'GET', `/api/tickets/${acme.ticket.id}`, { status: 200, schema: TicketDetail })).body;
  assert.equal(staffView.routing.ruleId, 'A-1');
});

test('each tenant reads its own regions, calendars and queues; none come from code', async () => {
  const theirs = (await h.call(ACME.agent, 'GET', '/api/org/config', { status: 200, schema: OrgConfig })).body;
  assert.deepEqual(theirs.regions.map(r => r.code), ['GULF']);
  assert.deepEqual(theirs.regions[0].weekendDays, [5]);
  assert.deepEqual(theirs.queues.map(q => [q.code, q.name, q.kind]),
    [['TRIAGE', 'Inbox', 'SYSTEM'], ['GULF_DESK', 'Gulf desk', 'TEAM'], ['FINANCE', 'Finance', 'SYSTEM'], ['ESCALATIONS', 'Escalations', 'SYSTEM']],
    'system queues are added to every tenant');
  assert.equal(theirs.organization.branding.productName, 'Acme Desk');
  const ours = (await h.call('elena', 'GET', '/api/org/config', { status: 200, schema: OrgConfig })).body;
  assert.deepEqual(ours.regions.map(r => r.code), ['EU', 'MEA']);
  assert.ok(ours.queues.some(q => q.code === 'MEA_OPS') && !ours.queues.some(q => q.code === 'GULF_DESK'));
  // The simulation drawer shows only the caller's calendars.
  const sim = (await h.call(ACME.lead, 'GET', '/api/sim', { status: 200, schema: SimState })).body;
  assert.deepEqual(Object.keys(sim.calendars), ['GULF']);
});

test('queue and region codes are checked against the caller\'s own tenant', async () => {
  // Moves and filters accept only the tenant's own codes; another tenant's code is unknown.
  await h.call(ACME.agent, 'POST', `/api/tickets/${acme.ticket.id}/transfer`, { status: 400, body: { queue: 'MEA_OPS', reason: 'x' } });
  await h.call('elena', 'POST', '/api/tickets/90213/transfer', { status: 400, body: { queue: 'GULF_DESK', reason: 'x' } });
  await h.call(ACME.agent, 'GET', '/api/tickets?view=all&region=MEA', { status: 400 });
  await h.call(ACME.agent, 'GET', '/api/tickets?view=all&queue=EU_OPS', { status: 400 });
  await h.call(ACME.lead, 'POST', '/api/sim/outages', { status: 400,
    body: { region: 'EU', name: 'x', start: '2026-12-17T08:00:00Z', end: '2026-12-17T09:00:00Z' } });
});

test('the SLA reads the tenant\'s own calendar', async () => {
  // Acme's founders day (Friday 18 Dec, UTC+3) is a closed day for its desk; the demo tenant has no such holiday.
  const t = await h.prisma.ticket.findUnique({ where: { id: acme.ticket.id }, include: { bookingCase: true } });
  await h.prisma.bookingCase.update({ where: { id: t.bookingCaseId }, data: { lcd: new Date('2026-12-19T08:00:00Z') } });
  const body = (await h.call(ACME.agent, 'GET', `/api/tickets/${acme.ticket.id}`, { status: 200, schema: TicketDetail })).body;
  assert.ok(body.sla.closures.some(c => c.name === 'Acme founders day'), JSON.stringify(body.sla.closures));
});

test('lists never cross organizations, whatever the filters', async () => {
  const theirs = await list(ACME.agent, 'view=all&limit=500');
  assert.deepEqual(theirs.items.map(t => t.id), [acme.ticket.id]);
  assert.equal(theirs.total, 1);
  assert.equal((await list(ACME.agent, 'view=all&bookingRef=TBOH-77417')).total, 1);
  assert.equal((await list(ACME.agent, 'view=all&region=GULF')).total, 1);
  const ours = await list('elena', 'view=all&limit=500');
  assert.ok(!ours.items.some(t => t.id === acme.ticket.id));
  assert.ok(!(await list('elena', 'view=all&bookingRef=TBOH-77417')).items.some(t => t.id === acme.ticket.id));
});

test('reading or changing another organization\'s ticket is 404', async () => {
  await h.call(ACME.agent, 'GET', '/api/tickets/77417', { status: 404 });
  await h.call(ACME.requester, 'GET', '/api/tickets/77417', { status: 404 });
  await h.call('elena', 'GET', `/api/tickets/${acme.ticket.id}`, { status: 404 });
  await h.call('vikram', 'GET', `/api/tickets/${acme.ticket.id}`, { status: 404 });
  await h.call(ACME.agent, 'POST', '/api/tickets/77417/escalate', { status: 404 });
  await h.call(ACME.agent, 'POST', '/api/tickets/77417/comments', { status: 404, body: { body: 'hello', internal: true } });
  await h.call('priya', 'POST', `/api/tickets/${acme.ticket.id}/claim`, { status: 404 });
});

test('people, agencies and side conversations of another organization cannot be used', async () => {
  await h.call('elena', 'POST', '/api/tickets/90213/assign', { status: 400, body: { assigneeId: acme.agent.id } });
  await h.call('elena', 'POST', '/api/tickets/90213/transfer', { status: 400, body: { queue: 'MEA_OPS', assigneeId: acme.agent.id, reason: 'x' } });
  await h.call('elena', 'POST', '/api/tickets', { status: 400,
    body: { agencyId: acme.agency.id, bookingRef: 'TBOH-11111', title: 'Wrong tenant', priority: 'NORMAL', intent: 'REFUND::STATUS' } });
  const agents = (await h.call('elena', 'GET', '/api/agents', { status: 200 })).body.items.map(a => a.id);
  assert.ok(!agents.includes(acme.agent.id));
  assert.deepEqual((await h.call(ACME.agent, 'GET', '/api/agents', { status: 200 })).body.items.map(a => a.id), [acme.agent.id]);
  const envelope = await h.prisma.envelopeChannel.findFirst({ where: { ticketId: 90213 } });
  await h.call(ACME.agent, 'POST', `/api/envelopes/${envelope.id}/messages`, { status: 404, body: { body: 'hello' } });
});

test('each user gets their own organization and branding', async () => {
  const me = (await h.call(ACME.agent, 'GET', '/api/me', { status: 200, schema: UserPublic })).body;
  assert.deepEqual(me.organization, { id: 'org_acme', slug: 'acme', name: 'Acme Travel',
    branding: { productName: 'Acme Desk', logoUrl: null, primaryColor: '#123456', accentColor: '#654321' } });
  const demo = (await h.call('elena', 'GET', '/api/me', { status: 200, schema: UserPublic })).body;
  assert.equal(demo.organization.slug, 'tbo');
});

test('engine routes stay inside the organization: themes, export, links, digest, link preview', async () => {
  const csv = async who => {
    const res = await h.app.inject({ method: 'GET', url: '/api/export/tickets.csv',
      headers: { authorization: `Bearer ${(await h.app.inject({ method: 'POST', url: '/api/auth/login', payload: { email: who } })).json().token}` } });
    assert.equal(res.statusCode, 200, res.body);
    return res.body.trimEnd().split(/\r?\n/).slice(1).map(line => Number(line.split(',')[0]));
  };
  assert.deepEqual(await csv(ACME.lead), [acme.ticket.id]);
  assert.ok(!(await csv('vikram.lead@tbo.com')).includes(acme.ticket.id));
  const themes = (await h.call(ACME.lead, 'GET', '/api/insights/themes?limit=8', { status: 200 })).body;
  assert.equal(themes.total, 1, 'only its own ticket is analysed');
  for (const t of themes.themes) for (const e of t.examples) assert.equal(e.id, acme.ticket.id);
  await h.call(ACME.agent, 'GET', '/api/tickets/77417/links', { status: 404 });
  await h.call(ACME.agent, 'GET', '/api/tickets/77417/digest', { status: 404 });
  await h.call('elena', 'GET', `/api/tickets/${acme.ticket.id}/digest`, { status: 404 });
  await h.call('elena', 'POST', '/api/link/preview', { status: 400,
    body: { agencyId: acme.agency.id, bookingRef: 'TBOH-77417', title: 'Refund', description: '' } });
});
