/**
 * ChronoCase TBO Travel Operations Workbench
 * Pure domain helpers, API contract client, and DOM controller.
 */

const HTML_ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

/** Canonical demo operators and their lowercase role assignments. */
export const DEMO_USERS = Object.freeze([
  { user: 'dxb', role: 'requester' },
  { user: 'lon', role: 'requester' },
  { user: 'tariq', role: 'agent' },
  { user: 'elena', role: 'agent' },
  { user: 'priya', role: 'em' },
  { user: 'vikram', role: 'lead' },
  { user: 'finance', role: 'finance' }
]);

export const PRIORITIES = Object.freeze(['URGENT', 'HIGH', 'NORMAL', 'LOW']);
export const STATUSES = Object.freeze([
  'OPEN',
  'IN_PROGRESS',
  'PENDING_FINANCE',
  'ON_HOLD',
  'ESCALATED',
  'RETURNED',
  'RESOLVED',
  'CLOSED'
]);
export const INTENTS = Object.freeze([
  'REFUND',
  'AMENDMENT',
  'CANCELLATION',
  'VOUCHER',
  'BILLING',
  'XML_SYNC',
  'TRANSFER',
  'ESCALATION',
  'INQUIRY'
]);

const SLA_BREACHED_SLACK_HOURS = 0.5;
const SLA_AT_RISK_SLACK_HOURS = 4;
const KNOWN_SLA_STATUSES = new Set(['BREACHED', 'AT_RISK', 'ON_TRACK', 'PAUSED', 'MET']);
const SLA_TAG_CLASS_MAP = Object.freeze({
  BREACHED: 'tag tag-breach',
  AT_RISK: 'tag tag-risk',
  MET: 'tag tag-teal',
  ON_TRACK: 'tag tag-teal',
  PAUSED: 'tag'
});

const DESK_ROLE_MAP = Object.freeze({
  em: 'em',
  lead: 'lead',
  finance: 'finance'
});

const ACTION_ROLES = Object.freeze({
  create: new Set(['requester', 'agent', 'em']),
  assign: new Set(['agent', 'em']),
  transfer: new Set(['agent', 'em', 'finance']),
  hold: new Set(['agent', 'em', 'finance']),
  return: new Set(['agent', 'em', 'finance']),
  status: new Set(['agent', 'em', 'finance']),
  intent: new Set(['agent', 'em']),
  comment: new Set(['requester', 'agent', 'em', 'finance']),
  thread: new Set(['agent', 'em', 'finance']),
  reply: new Set(['agent', 'em', 'finance']),
  escalate: new Set(['agent', 'em']),
  claim: new Set(['agent', 'em', 'finance']),
  simulate: new Set(['agent', 'em', 'finance']),
  refund: new Set(['agent', 'em', 'finance']),
  approve: new Set(['finance']),
  execute: new Set(['finance'])
});

const ASSIGNABLE_USERS = Object.freeze(
  DEMO_USERS.filter((u) => u.role === 'agent' || u.role === 'em' || u.role === 'finance')
);

const SEED_REFERENCES = Object.freeze([
  { token: '77419', label: 'TBOH-77419 Refund' },
  { token: '88301', label: '88301 Transfer' },
  { token: '99104', label: '99104 Escalation' }
]);

/** Escape untrusted text for safe HTML serialization. */
export function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => HTML_ESCAPE_MAP[ch]);
}

/** Format integer cents into a fixed USD-style tabular currency string. */
export function formatCents(cents) {
  const num = Number(cents ?? 0);
  if (!Number.isFinite(num)) return '$0.00';
  const sign = num < 0 ? '-' : '';
  const abs = Math.abs(num);
  return `${sign}$${(abs / 100).toFixed(2)}`;
}

/** Normalize priorities, statuses, and regions to uppercase strings. */
export function normalizeUpper(value) {
  return String(value ?? '').trim().toUpperCase();
}

/** Format an ISO or date string into a compact, non-wrapping UTC display string. */
export function formatTimestamp(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return '—';
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return raw;
  const iso = new Date(ms).toISOString();
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}Z`;
}

function normalizeRole(role) {
  return String(role ?? '').trim().toLowerCase();
}

export function isDeskVisible(view, role) {
  const requiredRole = DESK_ROLE_MAP[view];
  if (!requiredRole) return true;
  return normalizeRole(role) === requiredRole;
}

export function canPerformAction(role, action, ticket = null) {
  const r = normalizeRole(role);
  const allowed = ACTION_ROLES[action];
  if (!allowed || !allowed.has(r)) return false;
  if (action === 'claim' && normalizeUpper(ticket?.status) === 'ESCALATED') {
    return r === 'em';
  }
  return true;
}

/** Compute period-over-period delta and direction for Lead Insights. */
export function computeTrendDelta(current, previous) {
  const curr = Number(current ?? 0);
  const prev = Number(previous ?? 0);
  const delta = curr - prev;
  const direction = delta > 0 ? 'up' : delta < 0 ? 'down' : 'flat';
  return { delta, direction };
}

/** Check whether an SLA string is a known categorical status rather than a timestamp fallback. */
export function isKnownSlaStatus(sla) {
  return KNOWN_SLA_STATUSES.has(normalizeUpper(sla));
}

/** Format remaining SLA slack strictly in hours, including timestamp fallback cases. */
export function formatSlackDisplay(slack, sla = '') {
  const raw = Number(slack ?? 0);
  const hours = Number.isFinite(raw) ? raw : 0;
  const slaUpper = normalizeUpper(sla);
  return isKnownSlaStatus(slaUpper) ? `${hours}h ${slaUpper}` : `${hours}h`;
}

/** Determine whether a ticket belongs on the Escalation Manager watchlist. */
export function isEmWatchlistTicket(ticket) {
  const status = normalizeUpper(ticket?.status);
  const sla = normalizeUpper(ticket?.sla);
  const slack = Number(ticket?.slack ?? 0);
  return (
    status === 'ESCALATED' ||
    sla === 'AT_RISK' ||
    sla === 'BREACHED' ||
    (Number.isFinite(slack) && slack <= SLA_AT_RISK_SLACK_HOURS)
  );
}

/** Resolve the semantic badge class for a ticket's SLA status or hour-based slack fallback. */
export function slackTagClass(slack, sla = '') {
  const slaUpper = normalizeUpper(sla);
  if (Object.hasOwn(SLA_TAG_CLASS_MAP, slaUpper)) {
    return SLA_TAG_CLASS_MAP[slaUpper];
  }
  const n = Number(slack ?? 0);
  if (n <= SLA_BREACHED_SLACK_HOURS) return 'tag tag-breach';
  if (n <= SLA_AT_RISK_SLACK_HOURS) return 'tag tag-risk';
  return 'tag tag-teal';
}

/** Flatten all ticket refund entries into Finance ledger rows. */
export function collectFinanceRefunds(tickets = []) {
  const rows = [];
  for (const t of tickets) {
    for (const r of t.refunds || []) {
      rows.push({
        ticketId: t.id,
        tboh: t.tboh || `#${t.id}`,
        agency: t.agency || '',
        region: normalizeUpper(t.region),
        refundId: r.id,
        cents: Number(r.cents ?? 0),
        status: normalizeUpper(r.status),
        by: r.by || '—'
      });
    }
  }
  return rows;
}

function isPriorTicket(ticket) {
  const st = normalizeUpper(ticket?.status);
  return st === 'CLOSED' || st === 'RESOLVED';
}

function sortByQscoreDesc(a, b) {
  const diff = Number(b?.score ?? 0) - Number(a?.score ?? 0);
  if (diff !== 0) return diff;
  return Number(a?.id ?? 0) - Number(b?.id ?? 0);
}

function isUnassignedTicket(ticket) {
  return !String(ticket?.owner ?? '').trim();
}

function sortTriageTickets(a, b) {
  const unassignedDiff = Number(isUnassignedTicket(b)) - Number(isUnassignedTicket(a));
  if (unassignedDiff !== 0) return unassignedDiff;
  return sortByQscoreDesc(a, b);
}

function matchesFilters(ticket, filters = {}) {
  const q = String(filters.q ?? '').trim().toLowerCase();
  if (q) {
    const haystack = [
      ticket.id,
      ticket.tboh,
      ticket.agency,
      ticket.region,
      ticket.title,
      ticket.description,
      ticket.owner,
      ticket.queue,
      ticket.reason,
      ticket.intent
    ]
      .map((v) => String(v ?? '').toLowerCase())
      .join(' ');
    if (!haystack.includes(q)) return false;
  }

  if (filters.priority && normalizeUpper(ticket.priority) !== normalizeUpper(filters.priority)) {
    return false;
  }
  if (filters.status && normalizeUpper(ticket.status) !== normalizeUpper(filters.status)) {
    return false;
  }
  if (filters.region && normalizeUpper(ticket.region) !== normalizeUpper(filters.region)) {
    return false;
  }
  if (filters.intent && normalizeUpper(ticket.intent) !== normalizeUpper(filters.intent)) {
    return false;
  }
  return true;
}

/** Filter and sort tickets for the active queue view (triage/my/region/intent/linked). */
export function selectTicketsForView(tickets = [], view = 'triage', filters = {}, user = '', role = '') {
  const base = [...tickets].filter((t) => matchesFilters(t, filters));

  if (view === 'my') {
    const u = String(user ?? '').trim().toLowerCase();
    const r = String(role ?? '').trim().toLowerCase();
    return base
      .filter((t) => {
        if (String(t.owner ?? '').trim().toLowerCase() === u) return true;
        if (r === 'requester') {
          return (
            normalizeUpper(t.region) === normalizeUpper(u) ||
            String(t.agency ?? '').toLowerCase().includes(u)
          );
        }
        return false;
      })
      .sort(sortByQscoreDesc);
  }

  if (view === 'region') {
    return base.sort((a, b) => {
      const regCmp = normalizeUpper(a.region).localeCompare(normalizeUpper(b.region));
      return regCmp !== 0 ? regCmp : sortByQscoreDesc(a, b);
    });
  }

  if (view === 'intent') {
    return base.sort((a, b) => {
      const intCmp = normalizeUpper(a.intent).localeCompare(normalizeUpper(b.intent));
      return intCmp !== 0 ? intCmp : sortByQscoreDesc(a, b);
    });
  }

  return base.sort(sortTriageTickets);
}

/** Group tickets by shared TBOH reference (or agency) to expose active + related prior tickets. */
export function groupLinkedTickets(tickets = []) {
  const map = new Map();
  for (const ticket of tickets) {
    const key = normalizeUpper(ticket.tboh) || normalizeUpper(ticket.agency) || `ID-${ticket.id}`;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(ticket);
  }
  return [...map.entries()]
    .map(([key, items]) => {
      const sorted = [...items].sort((a, b) => {
        const priorDiff = Number(isPriorTicket(a)) - Number(isPriorTicket(b));
        return priorDiff !== 0 ? priorDiff : sortByQscoreDesc(a, b);
      });
      return {
        key,
        tickets: sorted,
        hasPriors: sorted.some(isPriorTicket) || sorted.length > 1
      };
    })
    .sort((a, b) => Number(b.tickets[0]?.score ?? 0) - Number(a.tickets[0]?.score ?? 0));
}

function groupTicketsByKey(tickets, keyFn) {
  const groups = new Map();
  for (const t of tickets) {
    const k = keyFn(t) || 'UNASSIGNED';
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(t);
  }
  return [...groups.entries()].map(([key, items]) => ({ key, tickets: items }));
}

/**
 * HTTP API client bound to the same-origin ChronoCase contract.
 * Dependency-injected fetch implementation supports browser and Node tests.
 */
export function createApiClient(fetchImpl) {
  const doFetch = fetchImpl || globalThis.fetch.bind(globalThis);

  async function requestJson(url, options = {}) {
    const res = await doFetch(url, {
      credentials: 'same-origin',
      ...options
    });
    const text = await res.text();
    let data = {};
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { error: text };
      }
    }
    if (!res.ok || data?.error) {
      const err = new Error(data?.error || `HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  return {
    login(user) {
      return requestJson('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ user })
      });
    },
    getState() {
      return requestJson('/api/state', { method: 'GET' });
    },
    postAction(csrf, payload) {
      return requestJson('/api/action', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-csrf-token': csrf || ''
        },
        body: JSON.stringify(payload)
      });
    },
    async exportCsv() {
      const res = await doFetch('/api/export', {
        method: 'GET',
        credentials: 'same-origin'
      });
      if (!res.ok) {
        throw new Error(`Export failed (HTTP ${res.status})`);
      }
      return res.text();
    }
  };
}

/** Create an element using safe DOM properties (no innerHTML injection). */
function createDomBuilder(doc) {
  return function el(tag, attrs = {}, children = []) {
    const node = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'className') node.className = v;
      else if (k === 'text') node.textContent = String(v);
      else if (k === 'hidden') node.hidden = Boolean(v);
      else if (k === 'disabled') node.disabled = Boolean(v);
      else if (k === 'checked') node.checked = Boolean(v);
      else if (k === 'dataset' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v)) node.dataset[dk] = String(dv);
      } else {
        node.setAttribute(k, String(v));
      }
    }
    const list = Array.isArray(children) ? children : [children];
    for (const child of list) {
      if (child === undefined || child === null || child === false) continue;
      if (typeof child === 'string' || typeof child === 'number') {
        node.appendChild(doc.createTextNode(String(child)));
      } else {
        node.appendChild(child);
      }
    }
    return node;
  };
}

function createLineIcon(doc, kind) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = doc.createElementNS(ns, 'svg');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.75');
  svg.setAttribute('aria-hidden', 'true');
  const path = doc.createElementNS(ns, 'path');
  const paths = {
    clock: 'M12 6v6l4 2M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z',
    up: 'M7 17L17 7M7 7h10v10',
    down: 'M7 7l10 10M17 7v10H7',
    flat: 'M5 12h14'
  };
  path.setAttribute('d', paths[kind] || paths.flat);
  svg.appendChild(path);
  return svg;
}

function createComparisonBarSvg(doc, current, previous, maxVal) {
  const ns = 'http://www.w3.org/2000/svg';
  const width = 120;
  const scale = maxVal > 0 ? width / maxVal : 0;
  const svg = doc.createElementNS(ns, 'svg');
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', '16');
  svg.setAttribute('viewBox', `0 0 ${width} 16`);
  svg.setAttribute('aria-hidden', 'true');

  const prevRect = doc.createElementNS(ns, 'rect');
  prevRect.setAttribute('x', '0');
  prevRect.setAttribute('y', '2');
  prevRect.setAttribute('height', '5');
  prevRect.setAttribute('width', String(Math.max(2, Math.round(previous * scale))));
  prevRect.setAttribute('fill', '#94a3b8');

  const currRect = doc.createElementNS(ns, 'rect');
  currRect.setAttribute('x', '0');
  currRect.setAttribute('y', '9');
  currRect.setAttribute('height', '5');
  currRect.setAttribute('width', String(Math.max(2, Math.round(current * scale))));
  currRect.setAttribute('fill', '#0f766e');

  svg.appendChild(prevRect);
  svg.appendChild(currRect);
  return svg;
}

function defaultDownloadCsv(csvText) {
  if (typeof Blob === 'undefined' || typeof URL === 'undefined' || typeof document === 'undefined') return;
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
  const href = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('href', href);
  link.setAttribute('download', 'chronocase-export.csv');
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(href);
}

/**
 * Main Workbench Controller coordinating API state, role switching,
 * view navigation, accessible drawers, and action dispatch.
 */
export function createWorkbenchController({
  doc = globalThis.document,
  fetchImpl = globalThis.fetch?.bind(globalThis),
  downloadCsv = defaultDownloadCsv
} = {}) {
  const api = createApiClient(fetchImpl);
  const el = createDomBuilder(doc);
  const pendingPromises = new Set();

  const model = {
    state: null,
    view: 'triage',
    selectedTicketId: null,
    openTicketSnapshot: null,
    awaitingConfirmationTicketId: null,
    drawerOpen: false,
    createOpen: false,
    lastTriggerEl: null,
    filters: { q: '', priority: '', status: '', region: '', intent: '' },
    statusMsg: '',
    errorMsg: ''
  };

  function track(promise) {
    pendingPromises.add(promise);
    promise.finally(() => pendingPromises.delete(promise));
    return promise;
  }

  async function flush() {
    while (pendingPromises.size > 0) {
      await Promise.all([...pendingPromises]);
    }
  }

  function setBanner(kind, message) {
    if (kind === 'error') {
      model.errorMsg = message;
      model.statusMsg = '';
    } else {
      model.statusMsg = message;
      model.errorMsg = '';
    }
    renderBanners();
  }

  function renderBanners() {
    const statusEl = doc.getElementById('status-banner');
    const errorEl = doc.getElementById('error-banner');
    if (statusEl) {
      statusEl.hidden = !model.statusMsg;
      statusEl.textContent = model.statusMsg;
    }
    if (errorEl) {
      errorEl.hidden = !model.errorMsg;
      errorEl.textContent = model.errorMsg;
    }
  }

  function renderLoginGate() {
    const gate = doc.getElementById('login-gate');
    const container = doc.getElementById('login-buttons');
    const authenticated = Boolean(model.state?.user);
    if (gate) gate.hidden = authenticated;
    if (!container) return;

    const buttons = DEMO_USERS.map(({ user, role }) =>
      el(
        'button',
        {
          type: 'button',
          className: 'btn btn-paper-outline',
          dataset: { loginUser: user }
        },
        `${user} (${role})`
      )
    );
    container.replaceChildren(...buttons);
  }

  function renderHeader() {
    const userEl = doc.getElementById('current-user');
    const roleEl = doc.getElementById('current-role');
    const switcher = doc.getElementById('role-switcher');
    const totalEl = doc.getElementById('stat-total');
    const riskEl = doc.getElementById('stat-risk');
    const breachedEl = doc.getElementById('stat-breached');

    const user = model.state?.user || '—';
    const role = model.state?.role ? String(model.state.role).toLowerCase() : '—';
    const stats = model.state?.stats || { total: 0, risk: 0, breached: 0 };

    if (userEl) userEl.textContent = user;
    if (roleEl) roleEl.textContent = role;
    if (switcher && model.state?.user) switcher.value = model.state.user;
    if (totalEl) totalEl.textContent = String(stats.total ?? 0);
    if (riskEl) riskEl.textContent = String(stats.risk ?? 0);
    if (breachedEl) breachedEl.textContent = String(stats.breached ?? 0);
  }

  function renderNav() {
    const authenticated = Boolean(model.state?.user);
    const role = normalizeRole(model.state?.role);
    if (!isDeskVisible(model.view, role)) {
      model.view = 'triage';
    }

    let visibleDesks = 0;
    for (const btn of doc.querySelectorAll('[data-view]')) {
      const view = btn.dataset.view;
      const isDesk = Object.hasOwn(DESK_ROLE_MAP, view);
      const allowed = authenticated && isDeskVisible(view, role);
      if (isDesk) {
        btn.hidden = !allowed;
        if (allowed) visibleDesks += 1;
      }
      const active = view === model.view;
      btn.classList.toggle('is-active', active);
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
    }

    const desksSection = doc.getElementById('desks-nav-section');
    if (desksSection) desksSection.hidden = !authenticated || visibleDesks === 0;

    const createBtn = doc.getElementById('open-create-btn');
    if (createBtn) createBtn.hidden = !authenticated || !canPerformAction(role, 'create');

    const exportBtn = doc.getElementById('export-csv-btn');
    if (exportBtn) exportBtn.hidden = !authenticated;

    const refreshBtn = doc.getElementById('refresh-state-btn');
    if (refreshBtn) refreshBtn.hidden = !authenticated;
  }

  function renderDigest() {
    const strip = doc.getElementById('digest-strip');
    if (!strip) return;
    const tickets = model.state?.tickets || [];
    if (!model.state?.user) {
      strip.hidden = true;
      strip.replaceChildren();
      return;
    }
    strip.hidden = false;
    const stats = model.state.stats || { total: tickets.length, risk: 0, breached: 0 };
    const topTicket = [...tickets].sort(sortByQscoreDesc)[0];
    const summaryText = topTicket
      ? `Desk Brief: ${stats.total} cases (${stats.breached} breached, ${stats.risk} at risk). Highest Qscore ${topTicket.score} on ${topTicket.tboh} (${normalizeUpper(topTicket.priority)}).`
      : `Desk Brief: 0 active cases in ledger.`;

    const chips = SEED_REFERENCES.map(({ token, label }) => {
      const match = tickets.find(
        (t) => String(t.id) === token || normalizeUpper(t.tboh).includes(token)
      );
      return el(
        'button',
        {
          type: 'button',
          className: 'ref-chip',
          dataset: match ? { openTicketId: String(match.id) } : { searchToken: token }
        },
        match ? `${label} (${normalizeUpper(match.status)})` : label
      );
    });

    strip.replaceChildren(
      el('div', { className: 'digest-summary' }, [
        el('p', { className: 'digest-kicker', text: 'Shift Digest' }),
        el('p', { className: 'digest-text', text: summaryText })
      ]),
      el('div', { className: 'digest-refs' }, chips)
    );
  }

  function syncSelectOptions(selectEl, values, current) {
    if (!selectEl) return;
    const opts = [
      el('option', { value: '' }, 'ALL'),
      ...values.map((v) => el('option', { value: v }, v))
    ];
    selectEl.replaceChildren(...opts);
    selectEl.value = current || '';
  }

  function renderFilterOptions() {
    const tickets = model.state?.tickets || [];
    const toolbar = doc.getElementById('filter-toolbar');
    const isQueueView = ['triage', 'my', 'region', 'intent', 'linked'].includes(model.view);
    if (toolbar) toolbar.hidden = !model.state?.user || !isQueueView;

    const uniq = (defaults, getter) => [
      ...new Set([...defaults, ...tickets.map((t) => normalizeUpper(getter(t))).filter(Boolean)])
    ];

    syncSelectOptions(
      doc.getElementById('filter-priority'),
      uniq(PRIORITIES, (t) => t.priority),
      model.filters.priority
    );
    syncSelectOptions(
      doc.getElementById('filter-status'),
      uniq(STATUSES, (t) => t.status),
      model.filters.status
    );
    syncSelectOptions(
      doc.getElementById('filter-region'),
      uniq([], (t) => t.region).sort(),
      model.filters.region
    );
    syncSelectOptions(
      doc.getElementById('filter-intent'),
      uniq(INTENTS, (t) => t.intent),
      model.filters.intent
    );
  }

  function priorityTagClass(priority) {
    const p = normalizeUpper(priority);
    if (p === 'URGENT' || p === 'P0' || p === 'CRITICAL') return 'tag tag-p0';
    if (p === 'HIGH' || p === 'P1') return 'tag tag-p1';
    return 'tag';
  }

  function findTicketById(id) {
    if (id === undefined || id === null) return null;
    return (model.state?.tickets || []).find((t) => Number(t.id) === Number(id)) || null;
  }

  function buildTicketTable(tickets, { markPriors = false } = {}) {
    if (!tickets.length) {
      return el('div', { className: 'section-block' }, [
        el('p', { className: 'editorial-lead', text: 'No tickets match the current view or filter.' })
      ]);
    }

    const role = normalizeRole(model.state?.role);
    const showActionCol = ACTION_ROLES.claim.has(role);

    const headers = [
      'Qscore',
      'Ref / ID',
      'Priority',
      'Status',
      'Region',
      'Case & Reason',
      'Intent / Conf',
      'Owner / Queue',
      'Slack / Deadlines'
    ];
    if (showActionCol) headers.push('Action');

    const thead = el(
      'thead',
      {},
      el(
        'tr',
        {},
        headers.map((h) => el('th', { scope: 'col' }, h))
      )
    );

    const rows = tickets.map((t) => {
      const selected = Number(model.selectedTicketId) === Number(t.id);
      const priorFlag = markPriors && isPriorTicket(t);
      const confPct = `${Math.round(Number(t.confidence ?? 0) * 100)}%`;
      const canClaim = canPerformAction(role, 'claim', t);
      const slackText = formatSlackDisplay(t.slack, t.sla);

      const cells = [
        el('td', { className: 'mono cell-nowrap' }, String(t.score ?? 0)),
        el('td', { className: 'cell-nowrap' }, [
          el('div', { className: 'mono cell-title', text: t.tboh || `#${t.id}` }),
          el('div', { className: 'mono cell-sub', text: `#${t.id}` })
        ]),
        el('td', { className: 'cell-nowrap' }, el('span', { className: priorityTagClass(t.priority), text: normalizeUpper(t.priority) })),
        el('td', { className: 'cell-nowrap' }, [
          el('span', { className: 'tag', text: normalizeUpper(t.status) }),
          priorFlag ? el('span', { className: 'tag', text: 'PRIOR' }) : null
        ]),
        el('td', {}, [
          el('div', { className: 'mono cell-nowrap', text: normalizeUpper(t.region) }),
          el('div', { className: 'cell-sub', text: t.agency || '' })
        ]),
        el('td', { className: 'col-case' }, [
          el('div', { className: 'cell-title', text: t.title || '' }),
          el('div', { className: 'cell-sub', text: t.reason || t.description || '' })
        ]),
        el('td', { className: 'cell-nowrap' }, [
          el('div', { className: 'mono', text: normalizeUpper(t.intent) }),
          el('div', { className: 'mono cell-sub', text: `${confPct} (${Number(t.confidence ?? 0).toFixed(2)})` })
        ]),
        el('td', { className: 'cell-nowrap' }, [
          el('div', { className: 'mono', text: t.owner || 'unassigned' }),
          el('div', { className: 'mono cell-sub', text: normalizeUpper(t.queue || '—') })
        ]),
        el('td', { className: 'cell-nowrap' }, [
          el('span', { className: slackTagClass(t.slack, t.sla), text: slackText }),
          el('div', { className: 'mono cell-sub ts-nowrap', title: t.lcd || '', text: `LCD ${formatTimestamp(t.lcd)}` }),
          el('div', { className: 'mono cell-sub ts-nowrap', title: t.checkin || '', text: `CI ${formatTimestamp(t.checkin)}` })
        ])
      ];

      if (showActionCol) {
        cells.push(
          el('td', { className: 'cell-nowrap' }, [
            canClaim
              ? el(
                  'button',
                  {
                    type: 'button',
                    className: 'btn btn-paper-outline btn-sm',
                    dataset: { quickClaimId: String(t.id) }
                  },
                  'Claim'
                )
              : el('span', { className: 'cell-sub', text: '—' })
          ])
        );
      }

      return el(
        'tr',
        {
          className: 'ledger-row',
          tabindex: '0',
          'aria-selected': selected ? 'true' : 'false',
          dataset: { ticketRowId: String(t.id) }
        },
        cells
      );
    });

    return el('div', { className: 'table-wrap' }, [
      el('table', { className: 'ledger-table' }, [thead, el('tbody', {}, rows)])
    ]);
  }

  function renderGroupedSection(groups, { markPriors = false } = {}) {
    if (!groups.length) {
      return el('div', { className: 'section-block' }, [
        el('p', { className: 'editorial-lead', text: 'No grouped records available.' })
      ]);
    }
    return el(
      'div',
      { className: 'form-stack' },
      groups.map((g) =>
        el('section', { className: 'section-block' }, [
          el('header', { className: 'section-header' }, [
            el('h3', { className: 'mono', text: g.key }),
            el('span', { className: 'mono cell-sub', text: `${g.tickets.length} case(s)` })
          ]),
          buildTicketTable(g.tickets, { markPriors })
        ])
      )
    );
  }

  function renderEmView(tickets) {
    const escalatedOrRisk = [...tickets]
      .filter(isEmWatchlistTicket)
      .sort(sortByQscoreDesc);

    const simTicketOpts = tickets.map((t) =>
      el('option', { value: String(t.id) }, `${t.tboh || t.id} · ${t.title}`)
    );
    const simSelect = el('select', { id: 'em-sim-ticket', name: 'id' }, simTicketOpts);
    if (tickets[0]) simSelect.value = String(model.selectedTicketId || tickets[0].id);

    const simPanel = el('section', { className: 'section-block' }, [
      el('header', { className: 'section-header' }, [
        el('h2', {}, 'Escalation Manager — SLA Clock Simulation'),
        el('span', { className: 'cell-sub', text: 'Model hours elapsed, holiday rules, and desk coverage' })
      ]),
      el('form', { id: 'em-simulate-form', className: 'inline-form' }, [
        el('label', { for: 'em-sim-ticket', className: 'sr-only' }, 'Target Ticket'),
        simSelect,
        el('label', { for: 'em-sim-hours' }, 'Hours'),
        el('input', { id: 'em-sim-hours', name: 'hours', type: 'number', value: '4', required: 'required' }),
        el('label', { className: 'checkbox-label' }, [
          el('input', { id: 'em-sim-holiday', name: 'holiday', type: 'checkbox' }),
          'Holiday calendar'
        ]),
        el('label', { className: 'checkbox-label' }, [
          el('input', { id: 'em-sim-available', name: 'available', type: 'checkbox', checked: true }),
          'Owner available'
        ]),
        el('button', { type: 'submit', className: 'btn btn-teal-solid btn-sm' }, 'Run Simulation')
      ])
    ]);

    const queuePanel = el('section', { className: 'section-block' }, [
      el('header', { className: 'section-header' }, [
        el('h3', {}, 'Escalated & At-Risk Watchlist'),
        el('span', { className: 'mono cell-sub', text: `${escalatedOrRisk.length} case(s)` })
      ]),
      buildTicketTable(escalatedOrRisk)
    ]);

    const shifts = (model.state.roster || []).map(agent => {
      const field = (name,label,min,max) => el('label',{},[label,
        el('input',{type:'number',name,min,max,value:agent[name],required:true})]);
      return el('form',{id:'shift-'+agent.user,className:'inline-form shift-row',dataset:{agent:agent.user}},[
        el('strong',{},agent.user+' · '+agent.region),
        el('span',{className:'cell-sub'},agent.load+' assigned'),
        el('label',{className:'checkbox-label'},[
          el('input',{name:'available',type:'checkbox',checked:agent.available}),'Available']),
        field('start','Start UTC',0,23),field('end','End UTC',0,24),field('capacity','Capacity',1,100000),
        el('label',{},['Regional closure (hours)',el('input',{type:'number',name:'holidayHours',min:0,max:168,placeholder:'Unchanged'})]),
        agent.blackoutEnd && Date.parse(agent.blackoutEnd)>Date.now()
          ? el('span',{className:'cell-sub'},'Closed until '+formatTimestamp(agent.blackoutEnd)) : null,
        el('button',{type:'submit',className:'btn btn-teal-solid btn-sm'},'Save coverage')
      ]);
    });
    const coverage = el('section',{className:'section-block'},[
      el('h3',{},'Agent coverage'),
      el('p',{className:'cell-sub'},'Applies to new bookings. Use 0–24 for all day or 22–6 for an overnight shift. Closures start now and reduce available SLA hours. Enter 0 to clear.'),
      ...shifts
    ]);
    return el('div', { className: 'form-stack' }, [simPanel, coverage, queuePanel]);
  }

  function renderLeadView(insights, tickets) {
    const maxCount = Math.max(
      1,
      ...insights.map((i) => Math.max(Number(i.count ?? 0), Number(i.previous ?? 0)))
    );

    const rows = insights.map((ins) => {
      const { delta, direction } = computeTrendDelta(ins.count, ins.previous);
      const deltaLabel = delta > 0 ? `+${delta}` : String(delta);
      const sampleChips = (ins.ids || []).map((id) => {
        const match = tickets.find((t) => Number(t.id) === Number(id));
        return el(
          'button',
          {
            type: 'button',
            className: 'ref-chip',
            dataset: { openTicketId: String(id) }
          },
          match ? `${match.tboh || `#${id}`} (#${id})` : `#${id}`
        );
      });

      return el('tr', {}, [
        el('td', { className: 'cell-title', text: ins.theme || '—' }),
        el('td', { className: 'mono' }, String(ins.count ?? 0)),
        el('td', { className: 'mono' }, String(ins.previous ?? 0)),
        el('td', {}, [
          el('span', { className: `trend-cell mono trend-${direction}` }, [
            createLineIcon(doc, direction),
            deltaLabel
          ])
        ]),
        el('td', {}, createComparisonBarSvg(doc, Number(ins.count ?? 0), Number(ins.previous ?? 0), maxCount)),
        el('td', {}, ins.bug ? el('span', { className: 'tag tag-breach', text: typeof ins.bug === 'string' ? ins.bug : 'BUG' }) : el('span', { className: 'tag', text: 'OPS' })),
        el('td', {}, el('div', { className: 'digest-refs' }, sampleChips))
      ]);
    });

    const table = insights.length
      ? el('div', { className: 'table-wrap' }, [
          el('table', { className: 'ledger-table' }, [
            el(
              'thead',
              {},
              el('tr', {}, [
                el('th', { scope: 'col' }, 'Theme'),
                el('th', { scope: 'col' }, 'Current'),
                el('th', { scope: 'col' }, 'Previous'),
                el('th', { scope: 'col' }, 'Trend'),
                el('th', { scope: 'col' }, 'Comparison'),
                el('th', { scope: 'col' }, 'Class'),
                el('th', { scope: 'col' }, 'Samples')
              ])
            ),
            el('tbody', {}, rows)
          ])
        ])
      : el('p', { className: 'editorial-lead', text: 'No insight clusters reported.' });

    return el('section', { className: 'section-block' }, [
      el('header', { className: 'section-header' }, [
        el('div', {}, [
          el('h2', {}, 'Lead Insights — Root Cause Clusters & Trends'),
          el('p', { className: 'cell-sub', text: 'Inspect recurring themes, period deltas, bug flags, and sampled cases.' })
        ]),
        el('button', { id: 'lead-export-btn', type: 'button', className: 'btn btn-teal-solid btn-sm' }, 'Export CSV')
      ]),
      table
    ]);
  }

  function buildRefundActionButtons(refundId, ticketId, canApprove, canExecute) {
    return [
      canApprove
        ? el(
            'button',
            {
              type: 'button',
              className: 'btn btn-paper-outline btn-sm',
              dataset: { approveRefundId: String(refundId), ticketId: String(ticketId) }
            },
            'Approve'
          )
        : null,
      canExecute
        ? el(
            'button',
            {
              type: 'button',
              className: 'btn btn-teal-solid btn-sm',
              dataset: { executeRefundId: String(refundId), ticketId: String(ticketId) }
            },
            'Execute'
          )
        : null
    ].filter(Boolean);
  }

  function renderFinanceView(tickets) {
    const refunds = collectFinanceRefunds(tickets);
    const sumByStatus = (target) =>
      refunds
        .filter((r) => !target || r.status === target)
        .reduce((acc, r) => acc + r.cents, 0);

    const summaryStrip = el('dl', { className: 'meta-grid' }, [
      el('div', { className: 'meta-cell' }, [
        el('dt', {}, 'Total Refunds'),
        el('dd', { className: 'mono', text: `${refunds.length} (${formatCents(sumByStatus(null))})` })
      ]),
      el('div', { className: 'meta-cell' }, [
        el('dt', {}, 'Pending'),
        el('dd', { className: 'mono', text: formatCents(sumByStatus('PENDING') + sumByStatus('REQUESTED')) })
      ]),
      el('div', { className: 'meta-cell' }, [
        el('dt', {}, 'Approved'),
        el('dd', { className: 'mono', text: formatCents(sumByStatus('APPROVED')) })
      ]),
      el('div', { className: 'meta-cell' }, [
        el('dt', {}, 'Executed'),
        el('dd', { className: 'mono', text: formatCents(sumByStatus('EXECUTED')) })
      ])
    ]);

    const ticketOpts = tickets.map((t) =>
      el('option', { value: String(t.id) }, `${t.tboh || t.id} · ${t.agency || ''}`)
    );
    const refundTicketSelect = el('select', { id: 'finance-refund-ticket', name: 'id' }, ticketOpts);
    if (tickets[0]) refundTicketSelect.value = String(tickets[0].id);

    const requestForm = el('form', { id: 'finance-refund-form', className: 'inline-form' }, [
      el('label', { for: 'finance-refund-ticket', className: 'sr-only' }, 'Ticket'),
      refundTicketSelect,
      el('input', {
        id: 'finance-refund-cents',
        name: 'cents',
        type: 'number',
        placeholder: 'Amount in cents',
        required: 'required'
      }),
      el('input', {
        id: 'finance-refund-key',
        name: 'key',
        type: 'text',
        placeholder: 'Idempotency key',
        required: 'required'
      }),
      el('button', { type: 'submit', className: 'btn btn-paper-outline btn-sm' }, 'Request Refund')
    ]);

    const rows = refunds.map((r) =>
      el(
        'tr',
        {
          className: 'ledger-row',
          tabindex: '0',
          dataset: { ticketRowId: String(r.ticketId) }
        },
        [
        el('td', { className: 'mono' }, `#${r.refundId}`),
        el('td', {}, [
          el(
            'button',
            { type: 'button', className: 'ref-chip', dataset: { openTicketId: String(r.ticketId) } },
            `${r.tboh} (#${r.ticketId})`
          )
        ]),
        el('td', {}, `${r.agency} (${r.region})`),
        el('td', { className: 'mono' }, formatCents(r.cents)),
        el('td', {}, el('span', { className: 'tag', text: r.status })),
        el('td', { className: 'mono' }, r.by),
        el('td', { className: 'inline-form' }, buildRefundActionButtons(r.refundId, r.ticketId, true, true))
      ])
    );

    const table = refunds.length
      ? el('div', { className: 'table-wrap' }, [
          el('table', { className: 'ledger-table' }, [
            el(
              'thead',
              {},
              el('tr', {}, [
                el('th', { scope: 'col' }, 'Refund ID'),
                el('th', { scope: 'col' }, 'Case Ref'),
                el('th', { scope: 'col' }, 'Agency / Region'),
                el('th', { scope: 'col' }, 'Amount'),
                el('th', { scope: 'col' }, 'Status'),
                el('th', { scope: 'col' }, 'Requested By'),
                el('th', { scope: 'col' }, 'Settlement')
              ])
            ),
            el('tbody', {}, rows)
          ])
        ])
      : el('p', { className: 'editorial-lead', text: 'No refund entries in current state.' });

    return el('section', { className: 'section-block' }, [
      el('header', { className: 'section-header' }, [
        el('h2', {}, 'Finance Settlement & Refund Ledger'),
        el('span', { className: 'cell-sub', text: 'Dual-control approval and idempotent execution' })
      ]),
      summaryStrip,
      requestForm,
      table
    ]);
  }

  function renderViewOutlet() {
    const outlet = doc.getElementById('view-outlet');
    if (!outlet) return;
    if (!model.state?.user) {
      outlet.replaceChildren();
      return;
    }

    const tickets = model.state.tickets || [];
    if (model.view === 'em') {
      outlet.replaceChildren(renderEmView(tickets));
      return;
    }
    if (model.view === 'lead') {
      outlet.replaceChildren(renderLeadView(model.state.insights || [], tickets));
      return;
    }
    if (model.view === 'finance') {
      outlet.replaceChildren(renderFinanceView(tickets));
      return;
    }

    const filtered = selectTicketsForView(
      tickets,
      model.view,
      model.filters,
      model.state.user,
      model.state.role
    );

    if (model.view === 'region') {
      const groups = groupTicketsByKey(filtered, (t) => normalizeUpper(t.region));
      outlet.replaceChildren(renderGroupedSection(groups));
      return;
    }
    if (model.view === 'intent') {
      const groups = groupTicketsByKey(filtered, (t) => normalizeUpper(t.intent));
      outlet.replaceChildren(renderGroupedSection(groups));
      return;
    }
    if (model.view === 'linked') {
      const groups = groupLinkedTickets(filtered);
      outlet.replaceChildren(renderGroupedSection(groups, { markPriors: true }));
      return;
    }

    outlet.replaceChildren(buildTicketTable(filtered));
  }

  function buildMetaGrid(ticket) {
    const slaDisplay = isKnownSlaStatus(ticket.sla)
      ? normalizeUpper(ticket.sla)
      : formatTimestamp(ticket.sla);
    const cells = [
      ['Priority', normalizeUpper(ticket.priority)],
      ['Status', normalizeUpper(ticket.status)],
      ['Region', normalizeUpper(ticket.region)],
      ['Agency', ticket.agency || '—'],
      ['Owner', ticket.owner || 'unassigned'],
      ['Queue', normalizeUpper(ticket.queue || '—')],
      ['Qscore', String(ticket.score ?? 0)],
      ['Slack', formatSlackDisplay(ticket.slack)],
      ['SLA', slaDisplay],
      ['LCD', formatTimestamp(ticket.lcd)],
      ['Check-in', formatTimestamp(ticket.checkin)],
      ['Booking touches', String(ticket.repeatContactCount ?? 1)],
      ['Contacts', String(typeof ticket.contacts === 'number' ? ticket.contacts : (ticket.contacts?.length ?? 0))],
      ['Intent / Conf', `${normalizeUpper(ticket.intent)} (${Number(ticket.confidence ?? 0).toFixed(2)})`]
    ];
    return el(
      'dl',
      { className: 'meta-grid' },
      cells.map(([label, val]) =>
        el('div', { className: 'meta-cell' }, [
          el('dt', {}, label),
          el('dd', { className: 'mono', text: val })
        ])
      )
    );
  }

  function buildDrawerActions(ticket) {
    const role = normalizeRole(model.state?.role);
    const actionButtons = [
      canPerformAction(role, 'claim', ticket)
        ? el('button', { type: 'button', className: 'btn btn-teal-solid btn-sm', dataset: { ticketAction: 'claim' } }, 'Claim')
        : null,
      canPerformAction(role, 'hold', ticket)
        ? el('button', { type: 'button', className: 'btn btn-paper-outline btn-sm', dataset: { ticketAction: 'hold' } }, 'Hold')
        : null,
      canPerformAction(role, 'return', ticket)
        ? el('button', { type: 'button', className: 'btn btn-paper-outline btn-sm', dataset: { ticketAction: 'return' } }, 'Return')
        : null,
      canPerformAction(role, 'escalate', ticket)
        ? el('button', { type: 'button', className: 'btn btn-paper-outline btn-sm', dataset: { ticketAction: 'escalate' } }, 'Escalate')
        : null
    ].filter(Boolean);

    const forms = [];
    if (canPerformAction(role, 'assign', ticket)) {
      const ownerOpts = ASSIGNABLE_USERS.map((u) => el('option', { value: u.user }, `${u.user} (${u.role})`));
      const assignSelect = el('select', { id: 'action-assign-owner', name: 'owner' }, ownerOpts);
      if (ticket.owner && ASSIGNABLE_USERS.some((u) => u.user === ticket.owner)) {
        assignSelect.value = ticket.owner;
      }
      forms.push(
        el('form', { id: 'action-assign-form', className: 'inline-form' }, [
          el('label', { for: 'action-assign-owner', className: 'sr-only' }, 'Assign owner'),
          assignSelect,
          el('button', { type: 'submit', className: 'btn btn-paper-outline btn-sm' }, 'Assign')
        ])
      );
    }

    if (canPerformAction(role, 'transfer', ticket)) {
      const transferOwner = el('select', { id: 'action-transfer-owner', name: 'owner' }, [
        el('option', { value: '' }, 'Unassigned'),
        ...ASSIGNABLE_USERS.map((u) => el('option', { value: u.user }, u.user))
      ]);
      forms.push(
        el('form', { id: 'action-transfer-form', className: 'inline-form' }, [
          el('input', {
            id: 'action-transfer-queue',
            name: 'queue',
            type: 'text',
            value: ticket.queue || 'EM_DESK',
            placeholder: 'Queue'
          }),
          transferOwner,
          el('button', { type: 'submit', className: 'btn btn-paper-outline btn-sm' }, 'Transfer')
        ])
      );
    }

    if (canPerformAction(role, 'status', ticket)) {
      const statusOpts = STATUSES.map((s) => el('option', { value: s }, s));
      const statusSelect = el('select', { id: 'action-status-value', name: 'status' }, statusOpts);
      statusSelect.value = normalizeUpper(ticket.status) || 'OPEN';
      forms.push(
        el('form', { id: 'action-status-form', className: 'inline-form' }, [
          statusSelect,
          el('button', { type: 'submit', className: 'btn btn-paper-outline btn-sm' }, 'Set Status')
        ])
      );
    }

    if (canPerformAction(role, 'intent', ticket)) {
      const intentOpts = INTENTS.map((i) => el('option', { value: i }, i));
      const intentSelect = el('select', { id: 'action-intent-value', name: 'intent' }, intentOpts);
      intentSelect.value = normalizeUpper(ticket.intent) || 'REFUND';
      forms.push(
        el('form', { id: 'action-intent-form', className: 'inline-form' }, [
          intentSelect,
          el('button', { type: 'submit', className: 'btn btn-paper-outline btn-sm' }, 'Set Intent')
        ])
      );
    }

    if (!actionButtons.length && !forms.length) return null;

    return el('section', { className: 'drawer-section' }, [
      el('h3', {}, 'Workflow Actions'),
      actionButtons.length ? el('div', { className: 'action-strip' }, actionButtons) : null,
      ...forms
    ]);
  }

  function buildDrawerRefunds(ticket) {
    const role = normalizeRole(model.state?.role);
    const refunds = ticket.refunds || [];
    const canRequest = canPerformAction(role, 'refund', ticket);
    const canApprove = canPerformAction(role, 'approve', ticket);
    const canExecute = canPerformAction(role, 'execute', ticket);

    if (!refunds.length && !canRequest) return null;

    const list = refunds.length
      ? el(
          'ul',
          { className: 'comment-list' },
          refunds.map((r) =>
            el('li', { className: 'comment-item inline-form' }, [
              el('span', { className: 'mono', text: `#${r.id} · ${formatCents(r.cents)}` }),
              el('span', { className: 'tag', text: normalizeUpper(r.status) }),
              el('span', { className: 'cell-sub', text: `by ${r.by || '—'}` }),
              ...buildRefundActionButtons(r.id, ticket.id, canApprove, canExecute)
            ])
          )
        )
      : el('p', { className: 'cell-sub', text: 'No refund entries recorded.' });

    const form = canRequest
      ? el('form', { id: 'action-refund-form', className: 'inline-form' }, [
          el('input', {
            id: 'action-refund-cents',
            name: 'cents',
            type: 'number',
            placeholder: 'Cents (e.g. 77419)',
            required: 'required'
          }),
          el('input', {
            id: 'action-refund-key',
            name: 'key',
            type: 'text',
            placeholder: 'Idempotency key',
            required: 'required'
          }),
          el('button', { type: 'submit', className: 'btn btn-paper-outline btn-sm' }, 'Request Refund')
        ])
      : null;

    return el('section', { className: 'drawer-section' }, [
      el('h3', {}, 'Refunds Ledger'),
      list,
      form
    ]);
  }

  function buildDrawerComments(ticket) {
    const role = normalizeRole(model.state?.role);
    const comments = ticket.comments || [];
    const list = comments.length
      ? el(
          'ul',
          { className: 'comment-list' },
          comments.map((c) =>
            el(
              'li',
              {
                className: `comment-item ${c.kind === 'internal' ? 'comment-internal' : 'comment-public'}`
              },
              [
                el('div', { className: 'cell-sub mono', text: `${c.author || 'system'} · ${normalizeUpper(c.kind || 'internal')}` }),
                el('div', { text: c.text || '' })
              ]
            )
          )
        )
      : el('p', { className: 'cell-sub', text: 'No comments yet.' });

    const canComment = canPerformAction(role, 'comment', ticket);
    const kindOptions =
      role === 'requester'
        ? [el('option', { value: 'public' }, 'public')]
        : [el('option', { value: 'internal' }, 'internal'), el('option', { value: 'public' }, 'public')];

    const form = canComment
      ? el('form', { id: 'action-comment-form', className: 'inline-form' }, [
          el('select', { id: 'action-comment-kind', name: 'kind' }, kindOptions),
          el('input', {
            id: 'action-comment-text',
            name: 'text',
            type: 'text',
            placeholder: 'Add case note',
            required: 'required'
          }),
          el('button', { type: 'submit', className: 'btn btn-paper-outline btn-sm' }, 'Post Note')
        ])
      : null;

    return el('section', { className: 'drawer-section' }, [
      el('h3', {}, 'Comments'),
      list,
      form
    ]);
  }

  function buildDrawerThreads(ticket) {
    const role = normalizeRole(model.state?.role);
    if (role === 'requester') return null;

    const threads = ticket.threads || [];
    const canReply = canPerformAction(role, 'reply', ticket);
    const canThread = canPerformAction(role, 'thread', ticket);

    const list = threads.length
      ? el(
          'ul',
          { className: 'thread-list' },
          threads.map((th) =>
            el('li', { className: 'thread-card' }, [
              el('div', {
                className: 'cell-sub mono',
                text: `Thread ${th.id} · To: ${th.to || '—'} · Cc: ${th.cc || '—'}`
              }),
              el(
                'div',
                { className: 'form-stack' },
                (th.messages || []).map((m) =>
                  el('div', { className: 'cell-sub' }, `${m.to ? `[${m.to}] ` : ''}${m.text || ''}`)
                )
              ),
              canReply
                ? el('form', { className: 'inline-form', dataset: { replyThreadId: String(th.id) } }, [
                    el('input', { name: 'text', type: 'text', placeholder: 'Reply to thread', required: 'required' }),
                    el('button', { type: 'submit', className: 'btn btn-paper-outline btn-sm' }, 'Reply')
                  ])
                : null
            ])
          )
        )
      : el('p', { className: 'cell-sub', text: 'No email threads started.' });

    const newThreadForm = canThread
      ? el('form', { id: 'action-thread-form', className: 'form-stack' }, [
          el('div', { className: 'field-grid-2' }, [
            el('input', { id: 'action-thread-to', name: 'to', type: 'text', placeholder: 'To email', required: 'required' }),
            el('input', { id: 'action-thread-cc', name: 'cc', type: 'text', placeholder: 'Cc email' })
          ]),
          el('div', { className: 'inline-form' }, [
            el('input', { id: 'action-thread-text', name: 'text', type: 'text', placeholder: 'Message body', required: 'required' }),
            el('button', { type: 'submit', className: 'btn btn-paper-outline btn-sm' }, 'Start Thread')
          ])
        ])
      : null;

    return el('section', { className: 'drawer-section' }, [
      el('h3', {}, 'Agency & Supplier Threads'),
      list,
      newThreadForm
    ]);
  }

  function buildDrawerTimeline(ticket) {
    const events = ticket.events || [];
    const list = events.length
      ? el(
          'ul',
          { className: 'timeline-list' },
          events.map((ev) =>
            el('li', { className: 'timeline-item' }, [
              createLineIcon(doc, 'clock'),
              el('span', { className: 'mono cell-sub timeline-time', title: ev.at || '', text: formatTimestamp(ev.at) }),
              el('span', { text: ev.text || '' })
            ])
          )
        )
      : el('p', { className: 'cell-sub', text: 'No audit events recorded.' });

    return el('section', { className: 'drawer-section' }, [
      el('h3', {}, 'Event Timeline'),
      list
    ]);
  }

  function renderDetailDrawer() {
    const drawer = doc.getElementById('detail-drawer');
    const kickerEl = doc.getElementById('drawer-kicker');
    const titleEl = doc.getElementById('drawer-title');
    const bodyEl = doc.getElementById('drawer-body');
    if (!drawer || !bodyEl) return;

    const liveTicket = findTicketById(model.selectedTicketId);
    if (liveTicket) model.openTicketSnapshot = liveTicket;
    const ticket =
      liveTicket ||
      (Number(model.openTicketSnapshot?.id) === Number(model.selectedTicketId)
        ? model.openTicketSnapshot
        : null);
    if (!model.drawerOpen || !ticket) {
      drawer.hidden = true;
      if (kickerEl) kickerEl.textContent = '';
      if (titleEl) titleEl.textContent = '';
      bodyEl.replaceChildren();
      return;
    }

    drawer.hidden = false;
    if (kickerEl) kickerEl.textContent = `${ticket.tboh || ''} · CASE #${ticket.id}`;
    if (titleEl) titleEl.textContent = ticket.title || `Case #${ticket.id}`;

    const awaitingConfirmation =
      !liveTicket || Number(model.awaitingConfirmationTicketId) === Number(ticket.id);
    const confirmationNotice = awaitingConfirmation
      ? el('p', {
          className: 'status-banner',
          role: 'status',
          text: 'Awaiting server confirmation — latest state could not confirm this update.'
        })
      : null;

    const sections = [
      confirmationNotice,
      el('p', { className: 'editorial-lead', text: ticket.description || '' }),
      el('p', { className: 'cell-sub', text: `Routing reason: ${ticket.reason || '—'}` }),
      buildMetaGrid(ticket),
      buildDrawerActions(ticket),
      buildDrawerRefunds(ticket),
      buildDrawerComments(ticket),
      buildDrawerThreads(ticket),
      buildDrawerTimeline(ticket)
    ].filter(Boolean);

    bodyEl.replaceChildren(...sections);
  }

  function renderCreateDrawer() {
    const drawer = doc.getElementById('create-drawer');
    if (drawer) drawer.hidden = !model.createOpen;
  }

  function openTicketDrawer(ticketId, triggerEl) {
    model.selectedTicketId = Number(ticketId);
    model.openTicketSnapshot = findTicketById(model.selectedTicketId);
    model.awaitingConfirmationTicketId = null;
    model.drawerOpen = true;
    model.createOpen = false;
    model.lastTriggerEl = triggerEl || doc.activeElement || null;
    renderAll();
    doc.getElementById('close-drawer-btn')?.focus?.();
  }

  function closeDrawers() {
    const wasOpen = model.drawerOpen || model.createOpen;
    model.drawerOpen = false;
    model.createOpen = false;
    model.openTicketSnapshot = null;
    model.awaitingConfirmationTicketId = null;
    renderDetailDrawer();
    renderCreateDrawer();
    if (wasOpen && model.lastTriggerEl?.focus) {
      model.lastTriggerEl.focus();
      model.lastTriggerEl = null;
    }
  }

  function renderAll() {
    renderBanners();
    renderHeader();
    renderNav();
    renderLoginGate();
    renderDigest();
    renderFilterOptions();
    renderViewOutlet();
    renderDetailDrawer();
    renderCreateDrawer();
  }

  function resetDrawerState() {
    model.drawerOpen = false;
    model.createOpen = false;
    model.selectedTicketId = null;
    model.openTicketSnapshot = null;
    model.awaitingConfirmationTicketId = null;
    model.lastTriggerEl = null;
    doc.getElementById('create-ticket-form')?.reset?.();
  }

  async function loadState() {
    const prevUser = model.state?.user || null;
    const prevRole = normalizeRole(model.state?.role);
    try {
      const state = await api.getState();
      const nextUser = state?.user || null;
      const nextRole = normalizeRole(state?.role);
      if (prevUser && (nextUser !== prevUser || nextRole !== prevRole)) {
        resetDrawerState();
      }
      model.state = state;
      model.errorMsg = '';
    } catch (err) {
      if (err.status === 401) {
        model.state = null;
        resetDrawerState();
      } else {
        model.errorMsg = err.message;
      }
    }
    renderAll();
  }

  async function loginAndReload(user) {
    try {
      await api.login(user);
      resetDrawerState();
      await loadState();
      setBanner('status', `Signed in as ${user}`);
    } catch (err) {
      setBanner('error', err.message);
    }
  }

  async function runAction(payload, successLabel) {
    try {
      const targetId = payload.id;
      const hadTicketBefore =
        targetId !== undefined &&
        targetId !== null &&
        (Boolean(findTicketById(targetId)) ||
          (model.drawerOpen && Number(model.selectedTicketId) === Number(targetId)));
      const res = await api.postAction(model.state?.csrf, payload);
      if (res?.id && payload.action === 'create') {
        model.selectedTicketId = res.id;
      }
      model.awaitingConfirmationTicketId = null;
      await loadState();
      const refreshed = findTicketById(targetId);
      const refundMissing =
        (payload.action === 'execute' || payload.action === 'approve') &&
        refreshed &&
        !(refreshed.refunds || []).some((r) => Number(r.id) === Number(payload.refundId));
      const awaitingConfirmation = (hadTicketBefore && !refreshed) || refundMissing;
      if (awaitingConfirmation && targetId !== undefined && targetId !== null) {
        model.awaitingConfirmationTicketId = Number(targetId);
        if (model.drawerOpen && Number(model.selectedTicketId) === Number(targetId)) {
          renderDetailDrawer();
        }
      }
      setBanner(
        'status',
        awaitingConfirmation
          ? 'Awaiting server confirmation'
          : successLabel || `Action ${payload.action} applied`
      );
      return res;
    } catch (err) {
      setBanner('error', err.message);
      return null;
    }
  }

  function exportCsvAndDownload() {
    return track(
      api
        .exportCsv()
        .then((csv) => {
          downloadCsv(csv);
          setBanner('status', 'Exported CSV ledger');
        })
        .catch((err) => setBanner('error', err.message))
    );
  }

  function dispatchRefundLifecycleAction(actionName, rawRefundId, rawTicketId, successMessage) {
    const refundId = Number(rawRefundId);
    const ticketId = Number(rawTicketId);
    if (!Number.isSafeInteger(refundId) || refundId <= 0) {
      setBanner('error', 'Refund ID must be a positive integer');
      return true;
    }
    track(runAction({ action: actionName, id: ticketId, refundId }, successMessage));
    return true;
  }

  function handleRefundActionClick(evt, fallbackTicketId) {
    const approveBtn = evt.target?.closest?.('[data-approve-refund-id]');
    if (approveBtn) {
      return dispatchRefundLifecycleAction(
        'approve',
        approveBtn.dataset.approveRefundId,
        approveBtn.dataset.ticketId || fallbackTicketId,
        'Refund approved'
      );
    }

    const executeBtn = evt.target?.closest?.('[data-execute-refund-id]');
    if (executeBtn) {
      return dispatchRefundLifecycleAction(
        'execute',
        executeBtn.dataset.executeRefundId,
        executeBtn.dataset.ticketId || fallbackTicketId,
        'Refund executed'
      );
    }
    return false;
  }

  function submitRefundRequest(id, rawCents, rawKey) {
    const cents = Number(rawCents);
    const key = String(rawKey ?? '').trim();
    if (!Number.isInteger(cents) || cents <= 0) {
      setBanner('error', 'Refund cents must be a positive integer');
      return;
    }
    if (!key) {
      setBanner('error', 'Refund idempotency key is required');
      return;
    }
    track(runAction({ action: 'refund', id, cents, key }, 'Refund requested'));
  }

  function handleDrawerSubmit(evt) {
    const form = evt.target;
    if (!form || model.selectedTicketId === null) return;
    const id = Number(model.selectedTicketId);
    evt.preventDefault();

    if (form.id === 'action-assign-form') {
      const owner = doc.getElementById('action-assign-owner')?.value || '';
      track(runAction({ action: 'assign', id, owner }, `Assigned to ${owner}`));
    } else if (form.id === 'action-transfer-form') {
      const queue = doc.getElementById('action-transfer-queue')?.value || '';
      const owner = doc.getElementById('action-transfer-owner')?.value || '';
      track(runAction({ action: 'transfer', id, queue, owner }, `Transferred to ${queue}`));
    } else if (form.id === 'action-status-form') {
      const status = doc.getElementById('action-status-value')?.value || '';
      track(runAction({ action: 'status', id, status }, `Status set to ${status}`));
    } else if (form.id === 'action-intent-form') {
      const intent = doc.getElementById('action-intent-value')?.value || '';
      track(runAction({ action: 'intent', id, intent }, `Intent set to ${intent}`));
    } else if (form.id === 'action-comment-form') {
      const kind = doc.getElementById('action-comment-kind')?.value || 'internal';
      const text = doc.getElementById('action-comment-text')?.value || '';
      track(runAction({ action: 'comment', id, kind, text }, 'Comment posted'));
    } else if (form.id === 'action-thread-form') {
      const to = doc.getElementById('action-thread-to')?.value || '';
      const cc = doc.getElementById('action-thread-cc')?.value || '';
      const text = doc.getElementById('action-thread-text')?.value || '';
      track(runAction({ action: 'thread', id, to, cc, text }, 'Thread started'));
    } else if (form.dataset?.replyThreadId) {
      const threadId = Number(form.dataset.replyThreadId);
      const text = form.querySelector('input[name="text"]')?.value || '';
      if (!Number.isSafeInteger(threadId) || threadId <= 0) {
        setBanner('error', 'Thread ID must be a positive integer');
        return;
      }
      track(runAction({ action: 'reply', id, threadId, text }, 'Reply sent'));
    } else if (form.id === 'action-refund-form') {
      submitRefundRequest(
        id,
        doc.getElementById('action-refund-cents')?.value,
        doc.getElementById('action-refund-key')?.value
      );
    }
  }

  function handleDrawerClick(evt) {
    const id = Number(model.selectedTicketId);
    const actionBtn = evt.target?.closest?.('[data-ticket-action]');
    if (actionBtn && model.selectedTicketId !== null) {
      const action = actionBtn.dataset.ticketAction;
      track(runAction({ action, id }, `Action ${action} executed`));
      return;
    }
    handleRefundActionClick(evt, id);
  }

  function handleOutletSubmit(evt) {
    const form = evt.target;
    if (!form) return;
    if (form.dataset?.agent) {
      evt.preventDefault();
      const fields = form.elements;
      track(runAction({action:'configure',user:form.dataset.agent,available:fields.available.checked,
        start:fields.start.valueAsNumber,end:fields.end.valueAsNumber,capacity:fields.capacity.valueAsNumber,
        holidayHours:fields.holidayHours.value === '' ? undefined : fields.holidayHours.valueAsNumber},
        'Coverage saved'));
      return;
    }
    if (form.id === 'em-simulate-form') {
      evt.preventDefault();
      const id = Number(doc.getElementById('em-sim-ticket')?.value || 0);
      const hours = Number(doc.getElementById('em-sim-hours')?.value || 0);
      if (!Number.isFinite(hours)) {
        setBanner('error', 'Simulation hours must be numeric');
        return;
      }
      const holiday = Boolean(doc.getElementById('em-sim-holiday')?.checked);
      const available = Boolean(doc.getElementById('em-sim-available')?.checked);
      track(runAction({ action: 'simulate', id, hours, holiday, available }, 'SLA simulation executed'));
    } else if (form.id === 'finance-refund-form') {
      evt.preventDefault();
      const id = Number(doc.getElementById('finance-refund-ticket')?.value || 0);
      submitRefundRequest(
        id,
        doc.getElementById('finance-refund-cents')?.value,
        doc.getElementById('finance-refund-key')?.value
      );
    }
  }

  function bindEvents() {
    doc.addEventListener('keydown', (evt) => {
      if (evt.key === 'Escape' && (model.drawerOpen || model.createOpen)) {
        closeDrawers();
      }
    });

    doc.getElementById('switch-user-btn')?.addEventListener('click', () => {
      const switcher = doc.getElementById('role-switcher');
      if (switcher?.value) track(loginAndReload(switcher.value));
    });

    doc.getElementById('login-buttons')?.addEventListener('click', (evt) => {
      const btn = evt.target?.closest?.('[data-login-user]');
      if (btn) track(loginAndReload(btn.dataset.loginUser));
    });

    for (const navBtn of doc.querySelectorAll('[data-view]')) {
      navBtn.addEventListener('click', () => {
        model.view = navBtn.dataset.view;
        renderAll();
      });
    }

    const filterIds = [
      ['filter-q', 'q', 'input'],
      ['filter-priority', 'priority', 'change'],
      ['filter-status', 'status', 'change'],
      ['filter-region', 'region', 'change'],
      ['filter-intent', 'intent', 'change']
    ];
    for (const [id, key, eventName] of filterIds) {
      doc.getElementById(id)?.addEventListener(eventName, (evt) => {
        model.filters[key] = evt.target.value;
        renderViewOutlet();
      });
    }

    doc.getElementById('clear-filters-btn')?.addEventListener('click', () => {
      model.filters = { q: '', priority: '', status: '', region: '', intent: '' };
      const qInput = doc.getElementById('filter-q');
      if (qInput) qInput.value = '';
      renderFilterOptions();
      renderViewOutlet();
    });

    doc.getElementById('digest-strip')?.addEventListener('click', (evt) => {
      const openBtn = evt.target?.closest?.('[data-open-ticket-id]');
      if (openBtn) {
        openTicketDrawer(openBtn.dataset.openTicketId, openBtn);
        return;
      }
      const searchBtn = evt.target?.closest?.('[data-search-token]');
      if (searchBtn) {
        model.filters.q = searchBtn.dataset.searchToken;
        const qInput = doc.getElementById('filter-q');
        if (qInput) qInput.value = model.filters.q;
        renderViewOutlet();
      }
    });

    const outlet = doc.getElementById('view-outlet');
    if (outlet) {
      outlet.addEventListener('submit', handleOutletSubmit);
      outlet.addEventListener('click', (evt) => {
        if (evt.target?.id === 'lead-export-btn') {
          exportCsvAndDownload();
          return;
        }
        if (handleRefundActionClick(evt)) return;
        const openBtn = evt.target?.closest?.('[data-open-ticket-id]');
        if (openBtn) {
          openTicketDrawer(openBtn.dataset.openTicketId, openBtn);
          return;
        }
        const claimBtn = evt.target?.closest?.('[data-quick-claim-id]');
        if (claimBtn) {
          track(runAction({ action: 'claim', id: Number(claimBtn.dataset.quickClaimId) }, 'Ticket claimed'));
          return;
        }
        const row = evt.target?.closest?.('[data-ticket-row-id]');
        if (row) {
          openTicketDrawer(row.dataset.ticketRowId, row);
        }
      });
      outlet.addEventListener('keydown', (evt) => {
        if (evt.key === 'Enter' || evt.key === ' ') {
          const row = evt.target?.closest?.('[data-ticket-row-id]');
          if (row) {
            evt.preventDefault();
            openTicketDrawer(row.dataset.ticketRowId, row);
          }
        }
      });
    }

    const drawerBody = doc.getElementById('drawer-body');
    if (drawerBody) {
      drawerBody.addEventListener('submit', handleDrawerSubmit);
      drawerBody.addEventListener('click', handleDrawerClick);
    }

    doc.getElementById('close-drawer-btn')?.addEventListener('click', closeDrawers);
    doc.getElementById('close-create-btn')?.addEventListener('click', closeDrawers);
    doc.getElementById('cancel-create-btn')?.addEventListener('click', closeDrawers);

    doc.getElementById('open-create-btn')?.addEventListener('click', (evt) => {
      model.lastTriggerEl = evt.target;
      model.createOpen = true;
      model.drawerOpen = false;
      renderDetailDrawer();
      renderCreateDrawer();
    });

    doc.getElementById('create-ticket-form')?.addEventListener('submit', (evt) => {
      evt.preventDefault();
      const payload = {
        action: 'create',
        tboh: doc.getElementById('create-tboh')?.value || '',
        title: doc.getElementById('create-title-input')?.value || '',
        description: doc.getElementById('create-description')?.value || '',
        priority: normalizeUpper(doc.getElementById('create-priority')?.value || 'NORMAL'),
        intent: normalizeUpper(doc.getElementById('create-intent')?.value || 'AUTO'),
        lcd: doc.getElementById('create-lcd')?.value || '',
        checkin: doc.getElementById('create-checkin')?.value || ''
      };
      track(
        runAction(payload, 'Ticket created').then((res) => {
          if (res?.ok) {
            doc.getElementById('create-ticket-form')?.reset?.();
            model.createOpen = false;
            renderCreateDrawer();
          }
        })
      );
    });

    doc.getElementById('refresh-state-btn')?.addEventListener('click', () => track(loadState()));
    doc.getElementById('export-csv-btn')?.addEventListener('click', exportCsvAndDownload);
  }

  async function init() {
    bindEvents();
    await loadState();
  }

  return {
    init,
    flush,
    loadState,
    loginAndReload,
    runAction,
    openTicketDrawer,
    closeDrawers,
    getModel: () => model
  };
}

if (typeof document !== 'undefined' && document.getElementById('app')) {
  const controller = createWorkbenchController({ doc: document });
  controller.init();
  window.setInterval(() => {
    const m = controller.getModel();
    if (!document.hidden && m.state && !m.drawerOpen && !m.createOpen && m.view !== 'em' &&
        m.view !== 'finance' && document.activeElement === document.body) controller.loadState();
  }, 30000);
}
