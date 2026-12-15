// SLA sweep: recompute every open ticket's slack, record band changes, and auto-escalate breaches.
// Deck: "<= 0.5h BREACHED + auto-escalate" (Escalation Manager owns the case before the cut-off).
// Idempotent: a ticket already ESCALATED, RESOLVED or CLOSED is never escalated again, and an
// unchanged band writes nothing. Storing the band does not bump the ticket version, so an agent's
// open form never gets a 409 just because time passed; auto-escalation does bump it.
import { canTransition } from '@chronocase/shared';
import { computeSla, storedSla } from './sla.mjs';
import { TICKET_INCLUDE } from './present.mjs';

const OPEN_STATUSES = ['NEW', 'OPEN', 'PENDING', 'ESCALATED'];

export async function sweepSla({ prisma, now }) {
  const tickets = await prisma.ticket.findMany({ where: { status: { in: OPEN_STATUSES } }, include: TICKET_INCLUDE, orderBy: { id: 'asc' } });
  const result = { checked: tickets.length, slaChanged: [], autoEscalated: [] };
  for (const ticket of tickets) {
    const sla = computeSla({ now, bookingCase: ticket.bookingCase, ticket, tier: ticket.agency.tier, region: ticket.agency.region,
      repeatCount: ticket.bookingCase.tickets.length });
    const stored = storedSla(sla);
    const escalate = stored.slaState === 'BREACHED' && ticket.status !== 'ESCALATED' && canTransition(ticket.status, 'ESCALATED');
    const bandChanged = stored.slaState !== ticket.slaState;
    if (!bandChanged && !escalate && stored.slackMinutes === ticket.slackMinutes && stored.qscore === ticket.qscore) continue;

    await prisma.$transaction(async tx => {
      const event = data => tx.caseEvent.create({ data: { bookingCaseId: ticket.bookingCaseId, ticketId: ticket.id, createdAt: now, ...data } });
      if (escalate) {
        const { count } = await tx.ticket.updateMany({ where: { id: ticket.id, version: ticket.version },
          data: { ...stored, status: 'ESCALATED', queue: 'ESCALATIONS', assigneeId: null, escalatedAt: now, version: ticket.version + 1, updatedAt: now } });
        if (count !== 1) return; // someone changed it meanwhile; the next sweep tries again
        result.autoEscalated.push(ticket.id);
      } else {
        await tx.ticket.update({ where: { id: ticket.id }, data: stored });
      }
      if (bandChanged) {
        result.slaChanged.push(ticket.id);
        await event({ type: 'SLA_CHANGED', message: `SLA ${ticket.slaState} -> ${stored.slaState} (slack ${stored.slackMinutes} min)`,
          payload: { from: ticket.slaState, to: stored.slaState, slackMinutes: stored.slackMinutes } });
      }
      if (escalate) {
        await event({ type: 'ESCALATED', visibility: 'PUBLIC',
          message: `Auto-escalated to the Escalation Manager queue: slack ${stored.slackMinutes} min is at or under 30 min`,
          payload: { auto: true, from: ticket.status, slackMinutes: stored.slackMinutes, previousAssigneeId: ticket.assigneeId } });
      }
    });
  }
  return result;
}

/**
 * Lists are ordered in SQL by the stored Q-score, which counts repeat contacts. When a new contact joins
 * a case the earlier tickets' Q-scores change too, so refresh them (Q-score only; bands stay with the sweep).
 */
export async function refreshQscores(db, where, now) {
  const tickets = await db.ticket.findMany({ where, include: TICKET_INCLUDE });
  for (const t of tickets) {
    const { qscore } = computeSla({ now, bookingCase: t.bookingCase, ticket: t, tier: t.agency.tier, region: t.agency.region,
      repeatCount: t.bookingCase.tickets.length });
    if (qscore !== t.qscore) await db.ticket.update({ where: { id: t.id }, data: { qscore } });
  }
}
