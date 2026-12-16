// Ticket status flow. Escalation and claim use their own actions, not generic status edits.

export const TRANSITIONS = Object.freeze({
  NEW: ['OPEN'],
  OPEN: ['PENDING', 'ESCALATED', 'RESOLVED'],
  PENDING: ['OPEN', 'ESCALATED', 'RESOLVED'],
  ESCALATED: ['RESOLVED'],
  RESOLVED: ['CLOSED', 'OPEN'],
  CLOSED: [],
});

/** Statuses an agent may set through the generic status endpoint (escalation has its own action). */
export const GENERIC_TARGETS = Object.freeze(['OPEN', 'PENDING', 'RESOLVED', 'CLOSED']);

export function canTransition(from, to) {
  return (TRANSITIONS[from] ?? []).includes(to);
}

/** Who may do what. The API enforces this; the web app uses it only to hide controls. */
export const PERMISSIONS = Object.freeze({
  REQUESTER: ['ticket:create', 'ticket:read:own-agency', 'comment:public', 'csat:submit'],
  AGENT: ['ticket:create', 'ticket:read:all', 'ticket:assign', 'ticket:status', 'ticket:escalate',
    'ticket:intent', 'comment:public', 'comment:internal', 'envelope:write', 'macro:use'],
  ESCALATION_MANAGER: ['ticket:read:all', 'ticket:claim', 'ticket:assign', 'ticket:status',
    'comment:public', 'comment:internal', 'envelope:write', 'macro:use', 'csat:read'],
  LEAD: ['ticket:read:all', 'ticket:assign', 'report:read', 'export:read', 'sim:reset', 'macro:manage', 'webhook:manage', 'csat:read'],
});

export function can(role, permission) {
  return (PERMISSIONS[role] ?? []).includes(permission);
}
