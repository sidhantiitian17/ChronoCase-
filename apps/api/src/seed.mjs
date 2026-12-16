// Seed data for demos and tests. Covers the A+D fixture agreed with the web app and the problem
// statement's seed asks: 3 agencies, at-risk and breached tickets, a transferred ticket with an active
// supplier conversation, and items already in the Escalation Manager queue.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { FIXTURE } from '@chronocase/shared';
import { computeSla, storedSla, AGENCY_WITH_CALENDAR } from './sla.mjs';
import { upsertTenant } from './tenant.mjs';
import { routingAddress } from './present.mjs';
import { resetSimulation } from './simulation.mjs';
import { sweepSla, refreshQscores } from './sweep.mjs';

const NOW = new Date(FIXTURE.now);
// The demo tenant's configuration is a data file: branding, regions with calendars, queues, routing table.
const TENANT_FILE = new URL('../seed-data/demo-tenant.json', import.meta.url);
export function loadTenantFile(url = TENANT_FILE) {
  const config = JSON.parse(readFileSync(url, 'utf8'));
  const routingRules = config.routingRulesFile ? JSON.parse(readFileSync(new URL(config.routingRulesFile, url), 'utf8')) : null;
  return { ...config, routingRules };
}
const DEMO_TENANT = loadTenantFile();
export const DEMO_ORG = Object.freeze({ id: DEMO_TENANT.organization.id, slug: DEMO_TENANT.organization.slug,
  name: DEMO_TENANT.organization.name, productName: DEMO_TENANT.organization.branding.productName });
const at = minutes => new Date(NOW.getTime() + minutes * 60_000);

export async function seed(prisma) {
  resetSimulation();
  await prisma.$transaction([
    prisma.webhookDelivery.deleteMany(), prisma.webhook.deleteMany(), prisma.macro.deleteMany(), prisma.csatResponse.deleteMany(),
    prisma.caseEvent.deleteMany(), prisma.envelopeMessage.deleteMany(), prisma.envelopeParticipant.deleteMany(),
    prisma.envelopeChannel.deleteMany(), prisma.ticketComment.deleteMany(), prisma.ticket.deleteMany(),
    prisma.bookingCase.deleteMany(), prisma.user.deleteMany(), prisma.agency.deleteMany(), prisma.queue.deleteMany(),
    prisma.region.deleteMany(), prisma.organization.deleteMany(),
  ]);

  // The demo tenant. Customer names, branding, agencies and staff are data, never code.
  const org = await upsertTenant(prisma, DEMO_TENANT);

  const agencies = {};
  for (const [code, a] of Object.entries(FIXTURE.agencies)) {
    // Stable ids so tokens and the web app survive a demo reset (POST /api/sim/reset).
    agencies[code] = await prisma.agency.create({ data: { id: `agency_${code.toLowerCase()}`, organizationId: org.id, code, name: a.name, region: a.region, tier: a.tier }, include: AGENCY_WITH_CALENDAR });
  }
  const user = data => prisma.user.create({ data: { id: `user_${data.email.split('@')[0].replace(/[^a-z0-9]+/gi, '_').toLowerCase()}`, organizationId: org.id, skills: [], ...data } });
  const u = {
    dxb: await user({ email: FIXTURE.users.dxb, name: 'Al Riyadh desk', role: 'REQUESTER', agencyId: agencies.DXB.id }),
    lon: await user({ email: FIXTURE.users.lon, name: 'Britannia desk', role: 'REQUESTER', agencyId: agencies.LON.id }),
    ruh: await user({ email: FIXTURE.users.ruh, name: 'Najd desk', role: 'REQUESTER', agencyId: agencies.RUH.id }),
    tariq: await user({ email: FIXTURE.users.tariq, name: 'Tariq Al-Amin', role: 'AGENT', region: 'MEA', shiftStart: 4, shiftEnd: 16, skills: ['refund', 'priority'] }),
    elena: await user({ email: FIXTURE.users.elena, name: 'Elena Rossi', role: 'AGENT', region: 'EU', shiftStart: 7, shiftEnd: 19, skills: ['refund', 'amendment'] }),
    omar: await user({ email: 'omar.agent@tbo.com', name: 'Omar Haddad', role: 'AGENT', region: 'MEA', shiftStart: 16, shiftEnd: 24, skills: ['voucher'] }),
    priya: await user({ email: FIXTURE.users.priya, name: 'Priya Nair', role: 'ESCALATION_MANAGER' }),
    vikram: await user({ email: FIXTURE.users.vikram, name: 'Vikram Shah', role: 'LEAD' }),
  };

  const cases = {};
  async function bookingCase(agencyCode, bookingRef, { lcd = null, checkIn = null } = {}) {
    const key = `${agencyCode}:${bookingRef}`;
    cases[key] ??= await prisma.bookingCase.create({ data: { agencyId: agencies[agencyCode].id, bookingRef, lcd, checkIn, createdAt: at(-3 * 1440) } });
    return cases[key];
  }

  async function ticket({ id, agency, ref, dates, title, intent, priority = 'NORMAL', status, queue, assignee = null,
    requester, createdMinutes = -60, financePending = false, rule = null, events = [] }) {
    const bc = await bookingCase(agency, ref, dates);
    const repeatCount = (await prisma.ticket.count({ where: { bookingCaseId: bc.id } })) + 1;
    const sla = storedSla(computeSla({ now: NOW, bookingCase: bc, ticket: { priority, financePending, dmcPending: false }, agency: agencies[agency], repeatCount }));
    const createdAt = at(createdMinutes);
    const row = await prisma.ticket.create({
      data: {
        id, bookingCaseId: bc.id, agencyId: agencies[agency].id, requesterId: requester?.id ?? null, title, priority, status, queue,
        assigneeId: assignee?.id ?? null, intent, intentSource: 'SELECTED', financePending, ...sla,
        routingRuleId: rule?.[0] ?? null, routingAuditReason: rule?.[1] ?? null,
        escalatedAt: status === 'ESCALATED' ? at(createdMinutes + 30) : null, createdAt, updatedAt: createdAt,
      },
    });
    await prisma.bookingCase.update({ where: { id: bc.id }, data: { repeatCount } });
    const all = [{ type: 'CREATED', visibility: 'PUBLIC', message: `Ticket created by ${requester?.name ?? 'operations'}`, actor: requester }, ...events];
    for (const [i, e] of all.entries()) {
      await prisma.caseEvent.create({ data: { bookingCaseId: bc.id, ticketId: row.id, type: e.type, visibility: e.visibility ?? 'INTERNAL',
        message: e.message, actorId: e.actor?.id ?? null, payload: e.payload ?? {}, createdAt: at(createdMinutes + i * 5) } });
    }
    return row;
  }

  const opened = { type: 'STATUS_CHANGED', visibility: 'PUBLIC', message: 'Status NEW -> OPEN' };
  const mea = ['R-102', 'R-102: MEA agency; MEA region, 1 agent(s) on shift; NORMAL priority -> MEA_OPS, assigned Tariq Al-Amin (open load 0)'];

  // Journey A + D: two resolved refund contacts on DXB's TBOH-77419.
  for (const [id, title, mins] of [[77417, 'Refund requested', -2 * 1440], [77418, 'Refund follow-up', -1440]]) {
    await ticket({ id, agency: 'DXB', ref: FIXTURE.bookingRef, dates: { lcd: new Date(FIXTURE.lcd), checkIn: new Date(FIXTURE.checkIn) },
      title, intent: 'REFUND::STATUS', status: 'RESOLVED', queue: 'MEA_OPS', assignee: u.tariq, requester: u.dxb, createdMinutes: mins, rule: mea,
      events: [opened, { type: 'STATUS_CHANGED', visibility: 'PUBLIC', message: 'Status OPEN -> RESOLVED', actor: u.tariq }] });
  }
  // Isolation check: LON holds the same reference on its own booking.
  await ticket({ id: FIXTURE.otherAgencyTicket, agency: 'LON', ref: FIXTURE.bookingRef, dates: { lcd: at(2 * 1440), checkIn: at(3 * 1440) },
    title: 'London agency refund', intent: 'REFUND::STATUS', status: 'OPEN', queue: 'EU_OPS', assignee: u.elena, requester: u.lon,
    rule: ['R-104', 'R-104: EU agency; EU region, 1 agent(s) on shift; NORMAL priority -> EU_OPS, assigned Elena Rossi (open load 0)'], events: [opened] });

  // Breached: guest at the hotel in 20 minutes with no voucher.
  await ticket({ id: 90211, agency: 'DXB', ref: 'TBOH-90211', dates: { checkIn: at(20) }, title: 'Voucher not found at check-in',
    intent: 'VOUCHER_CHECKIN::NOT_FOUND', priority: 'URGENT', status: 'OPEN', queue: 'MEA_OPS', assignee: u.tariq, requester: u.dxb, createdMinutes: -25,
    rule: ['R-101', 'R-101: MEA agency, high priority; MEA region, 1 agent(s) on shift; URGENT priority -> MEA_OPS, assigned Tariq Al-Amin (open load 1)'], events: [opened] });
  // At risk: amendment cutoff in 3 hours, HIGH priority.
  await ticket({ id: 90212, agency: 'RUH', ref: 'TBOH-90212', dates: { lcd: at(180), checkIn: at(5 * 1440) }, title: 'Date change before cutoff',
    intent: 'AMENDMENT::DATE_CHANGE', priority: 'HIGH', status: 'OPEN', queue: 'MEA_OPS', assignee: u.tariq, requester: u.ruh, createdMinutes: -40,
    rule: ['R-101', 'R-101: MEA agency, high priority; MEA region, 1 agent(s) on shift; HIGH priority -> MEA_OPS, assigned Tariq Al-Amin (open load 2)'], events: [opened] });

  // Journey C: already transferred (MEA_OPS, Tariq -> EU_OPS, Elena) with a live supplier conversation whose pinned
  // TO/CC recipients did not change, plus a separate agency thread.
  const c = await ticket({ id: 90213, agency: 'LON', ref: 'TBOH-90213', dates: { lcd: at(30 * 60), checkIn: at(2 * 1440) },
    title: 'Room type mismatch, supplier contacted', intent: 'VOUCHER_CHECKIN::CHECKIN_DENIED', priority: 'HIGH', status: 'PENDING',
    queue: 'EU_OPS', assignee: u.elena, requester: u.lon, createdMinutes: -180,
    rule: ['R-103', 'R-103: EU agency, high priority; EU region, 1 agent(s) on shift; HIGH priority -> EU_OPS, assigned Elena Rossi (open load 1)'],
    events: [opened, { type: 'ENVELOPE_OPENED', message: 'Supplier side conversation opened with reservations@jumeirah-dubai.ae', actor: u.tariq },
      { type: 'TRANSFERRED', message: 'Transferred from MEA_OPS to EU_OPS, Tariq Al-Amin -> Elena Rossi: London agency booking, EU desk owns it',
        actor: u.tariq, payload: { fromQueue: 'MEA_OPS', toQueue: 'EU_OPS', fromAssigneeId: u.tariq.id, toAssigneeId: u.elena.id } },
      { type: 'ENVELOPE_MESSAGE', message: 'Supplier side conversation: follow-up sent after transfer', actor: u.elena },
      { type: 'STATUS_CHANGED', visibility: 'PUBLIC', message: 'Status OPEN -> PENDING', actor: u.elena }] });
  const supplierRecipients = ['reservations@jumeirah-dubai.ae', 'contracts@hotelbeds.com'];
  await prisma.envelopeChannel.create({ data: {
    ticketId: c.id, kind: 'SUPPLIER', subject: 'Room type on TBOH-90213', routingToken: 'c90213sup1', createdById: u.tariq.id, createdAt: at(-170),
    participants: { create: [{ email: supplierRecipients[0], role: 'TO' }, { email: supplierRecipients[1], role: 'CC' }] },
    messages: { create: [
      { fromEmail: routingAddress('c90213sup1'), body: 'Guest was given a standard room; booking shows deluxe sea view. Please confirm the upgrade.', deliveredToList: supplierRecipients, createdAt: at(-170) },
      { fromEmail: supplierRecipients[0], body: 'Checking with the front office, will revert within the hour.', deliveredToList: [routingAddress('c90213sup1')], createdAt: at(-120) },
      { fromEmail: routingAddress('c90213sup1'), body: 'Following up after the transfer to our EU desk: can you confirm the deluxe sea view room for tonight?', deliveredToList: supplierRecipients, createdAt: at(-90) },
    ] },
  } });
  await prisma.envelopeChannel.create({ data: {
    ticketId: c.id, kind: 'AGENCY', subject: 'Update on TBOH-90213', routingToken: 'c90213agy1', createdById: u.elena.id, createdAt: at(-60),
    participants: { create: [{ email: FIXTURE.users.lon, role: 'TO' }] },
    messages: { create: [{ fromEmail: routingAddress('c90213agy1'), body: 'We are confirming the room type with the hotel and will update you shortly.', deliveredToList: [FIXTURE.users.lon], createdAt: at(-60) }] },
  } });

  // Already with the Escalation Manager: one waiting to be claimed, one claimed by Priya.
  await ticket({ id: 90214, agency: 'DXB', ref: 'TBOH-90214', dates: { lcd: at(6 * 60), checkIn: at(4 * 1440) }, title: 'Refund overdue, customer escalating',
    intent: 'REFUND::PARTIAL', priority: 'URGENT', status: 'ESCALATED', queue: 'ESCALATIONS', requester: u.dxb, createdMinutes: -300, rule: mea,
    events: [opened, { type: 'ESCALATED', visibility: 'PUBLIC', message: 'Escalated to the Escalation Manager queue', actor: u.tariq }] });
  await ticket({ id: 90215, agency: 'RUH', ref: 'TBOH-90215', dates: { checkIn: at(10 * 1440) }, title: 'Portal error on amendment',
    intent: 'TECH_ISSUE::PORTAL_ERROR', status: 'ESCALATED', queue: 'ESCALATIONS', assignee: u.priya, requester: u.ruh, createdMinutes: -400, rule: mea,
    events: [opened, { type: 'ESCALATED', visibility: 'PUBLIC', message: 'Escalated to the Escalation Manager queue', actor: u.tariq },
      { type: 'CLAIMED', visibility: 'PUBLIC', message: 'Claimed by Priya Nair', actor: u.priya }] });

  // Triage (unassigned): contacts that arrived before any agent in the agency's region was on shift (R-100).
  await ticket({ id: 90216, agency: 'RUH', ref: 'TBOH-90216', dates: { lcd: at(3 * 1440), checkIn: at(6 * 1440) }, title: 'Guest name correction',
    intent: 'AMENDMENT::NAME_CHANGE', status: 'NEW', queue: 'TRIAGE', requester: u.ruh, createdMinutes: -330,
    rule: ['R-100', "R-100: no agent on shift in the agency's region; MEA region, 0 agent(s) on shift; NORMAL priority -> TRIAGE, unassigned"] });
  await ticket({ id: 90217, agency: 'LON', ref: 'TBOH-90217', dates: { lcd: at(4 * 1440), checkIn: at(9 * 1440) }, title: 'Hotel rate differs from portal after sync',
    intent: 'TECH_ISSUE::XML_SYNC', status: 'NEW', queue: 'TRIAGE', requester: u.lon, createdMinutes: -75,
    rule: ['R-100', "R-100: no agent on shift in the agency's region; EU region, 0 agent(s) on shift; NORMAL priority -> TRIAGE, unassigned"] });

  // The next ticket created is #77419, the third contact in journey A.
  await prisma.$executeRawUnsafe(`SELECT setval(pg_get_serial_sequence('"Ticket"', 'id'), 77418)`);
  // Bring the seeded data in line with the SLA rules at the fixture time (breaches auto-escalate).
  const sweep = await sweepSla({ prisma, now: NOW });
  await refreshQscores(prisma, {}, NOW); // closed tickets too, so list order matches the repeat counts
  return { org, agencies, users: u, sweep };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const prisma = new PrismaClient();
  await seed(prisma);
  console.log('Seeded ChronoCase demo data');
  await prisma.$disconnect();
}
