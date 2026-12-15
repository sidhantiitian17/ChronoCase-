export const bookingRef = 'TBOH-77419';
export const personas = {
  dxb: { role: 'requester', agency: 'DXB', name: 'Dubai agency' },
  lon: { role: 'requester', agency: 'LON', name: 'London agency' },
  elena: { role: 'agent', name: 'Elena · Ops agent' },
  priya: { role: 'manager', name: 'Priya · Escalation manager' },
};
export const initial = [
  { id: '77417', agency: 'DXB', subject: 'Refund requested', status: 'RESOLVED' },
  { id: '77418', agency: 'DXB', subject: 'Refund follow-up', status: 'RESOLVED' },
  { id: '88110', agency: 'LON', subject: 'London agency refund', status: 'OPEN' },
].map(ticket => ({ ...ticket, bookingRef, intent: 'Refund', events: [] }));
export function visible(tickets, actor) {
  return tickets.filter(ticket =>
    actor.role === 'requester' ? ticket.agency === actor.agency :
    actor.role === 'manager' ? ticket.queue === 'ESCALATIONS' : true
  );
}
export function related(tickets, ticket) {
  return tickets.filter(other => other.id !== ticket.id && other.agency === ticket.agency && other.bookingRef === ticket.bookingRef);
}
export function create(tickets, actor) {
  if (actor.role !== 'requester' || tickets.some(t => t.id === '77419')) return tickets;
  return [...tickets, { id: '77419', agency: actor.agency, bookingRef, subject: 'Third contact on outstanding refund',
    status: 'OPEN', queue: 'TRIAGE', intent: 'Refund', slackMinutes: 180,
    events: ['Refund request created'], internal: 'Finance review pending' }];
}
export function change(tickets, id, actor, action) {
  return tickets.map(t => {
    if (t.id !== id) return t;
    if (action === 'escalate' && actor.role === 'agent' && ['OPEN', 'PENDING'].includes(t.status)) {
      return { ...t, status: 'ESCALATED', queue: 'ESCALATIONS', events: [...t.events, 'Escalated to manager queue'] };
    }
    if (action === 'claim' && actor.role === 'manager' && t.status === 'ESCALATED' && !t.assignee) {
      return { ...t, assignee: 'Priya', events: [...t.events, 'Claimed by Priya'] };
    }
    return t;
  });
}
