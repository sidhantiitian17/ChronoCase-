// Routing: the tenant's ZEN decision table picks the queue and rule (region, priority, agents on shift);
// the code then assigns the on-shift agent in that region with the lowest open load. The table is tenant
// data (Organization.routingRules); a tenant without one routes everything to TRIAGE.
import { routingDecision } from './tenant.mjs';
const OPEN_STATUSES = ['NEW', 'OPEN', 'PENDING'];

export const isOnShift = (user, now) =>
  user.shiftStart != null && user.shiftEnd != null &&
  user.shiftStart <= now.getUTCHours() && now.getUTCHours() < user.shiftEnd;

async function loads(db, ids) {
  if (!ids.length) return new Map();
  const rows = await db.ticket.groupBy({
    by: ['assigneeId'], where: { assigneeId: { in: ids }, status: { in: OPEN_STATUSES } }, _count: { _all: true },
  });
  return new Map(rows.map(r => [r.assigneeId, r._count._all]));
}

export async function listAgents({ prisma, now, organizationId }) {
  const agents = await prisma.user.findMany({ where: { organizationId, role: 'AGENT' }, orderBy: { name: 'asc' } });
  const load = await loads(prisma, agents.map(a => a.id));
  return { items: agents.map(a => ({ id: a.id, name: a.name, region: a.region, onShift: isOnShift(a, now), openLoad: load.get(a.id) ?? 0 })) };
}

export async function routeTicket({ prisma, now, agency, priority }) {
  // Only the agency's own organization's agents are candidates (tenant isolation).
  const regional = await prisma.user.findMany({ where: { organizationId: agency.organizationId, role: 'AGENT', region: agency.region }, orderBy: { name: 'asc' } });
  const onShift = regional.filter(a => isOnShift(a, now));
  const organization = await prisma.organization.findUniqueOrThrow({ where: { id: agency.organizationId },
    select: { id: true, routingRules: true } });
  const decision = routingDecision(organization);
  let result = decision
    ? (await decision.evaluate({ agentsOnShift: onShift.length, region: agency.region, priority })).result
    : { queue: 'TRIAGE', ruleId: 'R-DEFAULT', why: 'the organization has no routing table' };
  if (!result?.queue) result = { queue: 'TRIAGE', ruleId: result?.ruleId ?? 'R-NONE', why: 'no routing rule matched' };
  // A table that names a queue the tenant does not have would strand the ticket: send it to TRIAGE instead.
  if (!(await prisma.queue.findFirst({ where: { organizationId: agency.organizationId, code: result.queue }, select: { id: true } }))) {
    result = { queue: 'TRIAGE', ruleId: result.ruleId, why: `${result.why}; queue ${result.queue} does not exist, sent to TRIAGE` };
  }
  let assignee = null;
  let assigneeNote = 'left unassigned';
  if (result.queue !== 'TRIAGE' && onShift.length) {
    const load = await loads(prisma, onShift.map(a => a.id));
    assignee = [...onShift].sort((a, b) => (load.get(a.id) ?? 0) - (load.get(b.id) ?? 0) || a.name.localeCompare(b.name))[0];
    assigneeNote = `assigned ${assignee.name} (open load ${load.get(assignee.id) ?? 0})`;
  }
  const reason = `${result.ruleId}: ${result.why}; ${agency.region} region, ${onShift.length} agent(s) on shift; ` +
    `${priority} priority -> ${result.queue}, ${assigneeNote}`;
  return { queue: result.queue, ruleId: result.ruleId, assigneeId: assignee?.id ?? null, reason };
}
