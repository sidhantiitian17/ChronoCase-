import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const readProjectFile = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

/**
 * Minimal zero-dependency DOM implementation parsed from real public/index.html
 * so tests verify exact element IDs, attributes, form controls, and CSP safety.
 */
function createFakeDocumentFromHtml(html) {
  const doc = {
    body: null,
    activeElement: null,
    _listeners: new Map(),
    createElement(tag) {
      return makeElement(tag.toLowerCase(), {}, doc);
    },
    createElementNS(_ns, tag) {
      return makeElement(tag.toLowerCase(), {}, doc);
    },
    createTextNode(text) {
      return { nodeType: 3, textContent: String(text), parentNode: null };
    },
    getElementById(id) {
      return findFirst(doc.body, (el) => el.id === id);
    },
    querySelector(selector) {
      return findFirst(doc.body, (el) => matchesSelector(el, selector));
    },
    querySelectorAll(selector) {
      return findAll(doc.body, (el) => matchesSelector(el, selector));
    },
    addEventListener(type, fn) {
      if (!doc._listeners.has(type)) doc._listeners.set(type, []);
      doc._listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = doc._listeners.get(type) || [];
      doc._listeners.set(type, list.filter((f) => f !== fn));
    },
    dispatchEvent(evt) {
      evt.target = evt.target || doc.body;
      for (const fn of doc._listeners.get(evt.type) || []) fn(evt);
    }
  };

  doc.body = parseHtmlIntoDom(html, doc);
  return doc;
}

function makeElement(tagName, attrs, ownerDocument) {
  const el = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    ownerDocument,
    parentNode: null,
    children: [],
    _attrs: { ...attrs },
    _listeners: new Map(),
    _text: '',
    value: attrs.value ?? '',
    checked: 'checked' in attrs,
    disabled: 'disabled' in attrs,
    hidden: 'hidden' in attrs,
    tabIndex: attrs.tabindex !== undefined ? Number(attrs.tabindex) : -1,
    get id() {
      return el._attrs.id || '';
    },
    set id(v) {
      el._attrs.id = String(v);
    },
    get className() {
      return el._attrs.class || '';
    },
    set className(v) {
      el._attrs.class = String(v);
    },
    get classList() {
      const getSet = () => new Set((el.className || '').split(/\s+/).filter(Boolean));
      return {
        add(...cls) {
          const s = getSet();
          cls.forEach((c) => s.add(c));
          el.className = [...s].join(' ');
        },
        remove(...cls) {
          const s = getSet();
          cls.forEach((c) => s.delete(c));
          el.className = [...s].join(' ');
        },
        toggle(c, force) {
          const s = getSet();
          const shouldAdd = force !== undefined ? force : !s.has(c);
          if (shouldAdd) s.add(c);
          else s.delete(c);
          el.className = [...s].join(' ');
        },
        contains(c) {
          return getSet().has(c);
        }
      };
    },
    get dataset() {
      return new Proxy({}, {
        get(_t, prop) {
          const kebab = String(prop).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
          return el._attrs[`data-${kebab}`];
        },
        set(_t, prop, val) {
          const kebab = String(prop).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
          el._attrs[`data-${kebab}`] = String(val);
          return true;
        }
      });
    },
    setAttribute(name, val) {
      const n = name.toLowerCase();
      el._attrs[n] = String(val);
      if (n === 'hidden') el.hidden = true;
      if (n === 'value') el.value = String(val);
      if (n === 'disabled') el.disabled = true;
    },
    getAttribute(name) {
      const n = name.toLowerCase();
      return n in el._attrs ? el._attrs[n] : null;
    },
    removeAttribute(name) {
      const n = name.toLowerCase();
      delete el._attrs[n];
      if (n === 'hidden') el.hidden = false;
      if (n === 'disabled') el.disabled = false;
    },
    hasAttribute(name) {
      return name.toLowerCase() in el._attrs;
    },
    get textContent() {
      if (el.children.length === 0) return el._text;
      return el.children.map((c) => c.textContent).join('');
    },
    set textContent(val) {
      el.children = [];
      el._text = String(val ?? '');
    },
    get innerHTML() {
      return serializeInner(el);
    },
    set innerHTML(val) {
      if (val === '') {
        el.children = [];
        el._text = '';
      } else {
        throw new Error('Test DOM forbids innerHTML assignment with non-empty strings');
      }
    },
    appendChild(child) {
      child.parentNode = el;
      el.children.push(child);
      if (el.tagName === 'SELECT' && child.tagName === 'OPTION' && !el.value) {
        el.value = child.value || child.textContent;
      }
      return child;
    },
    append(...nodes) {
      for (const n of nodes) {
        if (typeof n === 'string') el.appendChild(ownerDocument.createTextNode(n));
        else if (n) el.appendChild(n);
      }
    },
    replaceChildren(...nodes) {
      el.children = [];
      el._text = '';
      el.append(...nodes);
    },
    get options() {
      return findAll(el, (c) => c.tagName === 'OPTION');
    },
    get elements() {
      return findAll(el, (c) => ['INPUT', 'SELECT', 'TEXTAREA', 'BUTTON'].includes(c.tagName));
    },
    reset() {
      for (const field of el.elements) {
        if (field.tagName === 'INPUT' && field.getAttribute('type') === 'checkbox') {
          field.checked = 'checked' in field._attrs;
        } else if (field.tagName !== 'BUTTON') {
          field.value = field._attrs.value ?? '';
        }
      }
    },
    focus() {
      ownerDocument.activeElement = el;
    },
    addEventListener(type, fn) {
      if (!el._listeners.has(type)) el._listeners.set(type, []);
      el._listeners.get(type).push(fn);
    },
    dispatchEvent(evt) {
      evt.target = evt.target || el;
      evt.preventDefault = evt.preventDefault || (() => { evt.defaultPrevented = true; });
      let curr = el;
      while (curr) {
        evt.currentTarget = curr;
        for (const fn of curr._listeners.get(evt.type) || []) fn(evt);
        curr = curr.parentNode;
      }
      return !evt.defaultPrevented;
    },
    click() {
      el.dispatchEvent({ type: 'click', bubbles: true });
    },
    closest(selector) {
      let curr = el;
      while (curr && curr.nodeType === 1) {
        if (matchesSelector(curr, selector)) return curr;
        curr = curr.parentNode;
      }
      return null;
    },
    querySelector(selector) {
      return findFirst(el, (c) => c !== el && matchesSelector(c, selector));
    },
    querySelectorAll(selector) {
      return findAll(el, (c) => c !== el && matchesSelector(c, selector));
    }
  };
  return el;
}

function serializeInner(node) {
  if (node.nodeType === 3) return node.textContent;
  if (node.children.length === 0) return node._text || '';
  return node.children.map((c) => {
    if (c.nodeType === 3) return c.textContent;
    const tag = c.tagName.toLowerCase();
    return `<${tag}>${serializeInner(c)}</${tag}>`;
  }).join('');
}

function matchesSelector(el, selector) {
  if (!el || el.nodeType !== 1) return false;
  const parts = selector.split(',').map((s) => s.trim());
  return parts.some((part) => {
    let rem = part;
    const attrMatches = [];
    rem = rem.replace(/\[([^\]=]+)(?:="([^"]*)")?\]/g, (_m, k, v) => {
      attrMatches.push([k, v]);
      return '';
    });
    const idMatch = rem.match(/#([\w-]+)/);
    if (idMatch && el.id !== idMatch[1]) return false;
    const classMatches = [...rem.matchAll(/\.([\w-]+)/g)].map((m) => m[1]);
    for (const c of classMatches) {
      if (!el.classList.contains(c)) return false;
    }
    const tagMatch = rem.replace(/#[\w-]+/g, '').replace(/\.[\w-]+/g, '').trim();
    if (tagMatch && el.tagName !== tagMatch.toUpperCase()) return false;
    for (const [k, v] of attrMatches) {
      if (v === undefined) {
        if (!el.hasAttribute(k)) return false;
      } else if (el.getAttribute(k) !== v) {
        return false;
      }
    }
    return true;
  });
}

function findFirst(root, pred) {
  if (!root) return null;
  if (root.nodeType === 1 && pred(root)) return root;
  for (const c of root.children || []) {
    const found = findFirst(c, pred);
    if (found) return found;
  }
  return null;
}

function findAll(root, pred, acc = []) {
  if (!root) return acc;
  if (root.nodeType === 1 && pred(root)) acc.push(root);
  for (const c of root.children || []) {
    findAll(c, pred, acc);
  }
  return acc;
}

function parseHtmlIntoDom(html, doc) {
  const bodyMatch = html.match(/<body[^>]*>([\s\S]*)<\/body>/i);
  const content = bodyMatch ? bodyMatch[1] : html;
  const root = makeElement('body', {}, doc);
  const stack = [root];
  const voidTags = new Set(['input', 'meta', 'link', 'br', 'hr']);
  const tokenRe = /<(\/?)([a-zA-Z0-9-]+)([^>]*)>|([^<]+)/g;
  let match;
  while ((match = tokenRe.exec(content)) !== null) {
    if (match[4] !== undefined) {
      const txt = match[4].trim();
      if (txt) stack[stack.length - 1].appendChild(doc.createTextNode(txt));
      continue;
    }
    const isClose = match[1] === '/';
    const tag = match[2].toLowerCase();
    const attrStr = match[3] || '';
    if (isClose) {
      while (stack.length > 1 && stack[stack.length - 1].tagName !== tag.toUpperCase()) {
        stack.pop();
      }
      if (stack.length > 1) stack.pop();
      continue;
    }
    const attrs = {};
    const attrRe = /([a-zA-Z0-9-:]+)(?:="([^"]*)")?/g;
    let aMatch;
    while ((aMatch = attrRe.exec(attrStr)) !== null) {
      if (aMatch[1] === '/') continue;
      attrs[aMatch[1].toLowerCase()] = aMatch[2] ?? '';
    }
    const el = makeElement(tag, attrs, doc);
    stack[stack.length - 1].appendChild(el);
    if (!voidTags.has(tag) && !attrStr.trim().endsWith('/')) {
      stack.push(el);
    }
  }
  return root;
}

function createStubBackend(initialUser = 'tariq') {
  const roles = {
    dxb: 'requester',
    lon: 'requester',
    tariq: 'agent',
    elena: 'agent',
    priya: 'em',
    vikram: 'lead',
    finance: 'finance'
  };
  let sessionUser = initialUser;
  let csrfCounter = 1;
  const actionLog = [];
  const state = {
    tickets: [
      {
        id: 77419,
        tboh: 'TBOH-77419',
        agency: 'DXB Horizon Travels',
        region: 'DXB',
        title: 'Duplicate hotel charge refund pending',
        description: 'Guest charged twice at Atlantis DXB checkout.',
        priority: 'URGENT',
        intent: 'REFUND',
        confidence: 0.94,
        status: 'OPEN',
        queue: 'REFUNDS',
        owner: 'tariq',
        reason: 'Double settlement confirmed on voucher',
        slack: -0.75,
        sla: '2026-12-14T20:00:00Z',
        score: 98,
        contacts: 4,
        lcd: '2026-12-15',
        checkin: '2026-12-17',
        events: [{ at: '2026-12-14T18:00:00Z', text: 'Ticket created by dxb' }],
        comments: [{ author: 'dxb', text: 'Please expedite refund', kind: 'public' }],
        threads: [{ id: 1, to: 'billing@dxbhorizon.ae', cc: 'ops@tbo.com', messages: [{ text: 'Invoice attached', to: 'billing@dxbhorizon.ae', cc: 'ops@tbo.com' }] }],
        refunds: [{ id: 501, cents: 77419, status: 'PENDING', by: 'tariq' }]
      },
      {
        id: 88301,
        tboh: 'TBOH-88301',
        agency: 'LON Mayfair Tours',
        region: 'LON',
        title: 'Airport transfer manifest mismatch',
        description: 'Flight EK002 arrival updated; transfer dispatch unconfirmed.',
        priority: 'HIGH',
        intent: 'TRANSFER',
        confidence: 0.87,
        status: 'IN_PROGRESS',
        queue: 'TRANSFERS',
        owner: 'elena',
        reason: 'Pickup window within 4h',
        slack: 2.5,
        sla: '2026-12-14T22:30:00Z',
        score: 89,
        contacts: 2,
        lcd: '2026-12-14',
        checkin: '2026-12-15',
        events: [{ at: '2026-12-14T19:00:00Z', text: 'Assigned to elena' }],
        comments: [],
        threads: [],
        refunds: []
      },
      {
        id: 99104,
        tboh: 'TBOH-99104',
        agency: 'DXB Falcon Voyages',
        region: 'DXB',
        title: 'VIP suite overbooking escalation',
        description: 'Supplier relocated guest without comparable category.',
        priority: 'URGENT',
        intent: 'ESCALATION',
        confidence: 0.91,
        status: 'ESCALATED',
        queue: 'EM_DESK',
        owner: 'priya',
        reason: 'Check-in today; supplier unresponsive',
        slack: -0.25,
        sla: '2026-12-14T21:15:00Z',
        score: 95,
        contacts: 6,
        lcd: '2026-12-14',
        checkin: '2026-12-14',
        events: [{ at: '2026-12-14T20:15:00Z', text: 'Escalated to EM Desk' }],
        comments: [{ author: 'priya', text: 'Contacting hotel GM', kind: 'internal' }],
        threads: [],
        refunds: []
      },
      {
        id: 77102,
        tboh: 'TBOH-77419',
        agency: 'DXB Horizon Travels',
        region: 'dxb',
        title: 'Prior voucher <img src=x onerror=alert(1)> audit',
        description: 'Historical prior ticket for TBOH-77419',
        priority: 'low',
        intent: 'REFUND',
        confidence: 0.72,
        status: 'closed',
        queue: 'REFUNDS',
        owner: 'tariq',
        reason: 'Prior closed reference',
        slack: 12,
        sla: '2026-12-10T12:00:00Z',
        score: 41,
        contacts: 1,
        lcd: '2026-12-09',
        checkin: '2026-12-11',
        events: [],
        comments: [],
        threads: [],
        refunds: []
      }
    ],
    insights: [
      { theme: 'Duplicate settlement refunds', count: 14, previous: 9, bug: 'PROD-BUG-409', ids: [77419] },
      { theme: 'Transfer manifest lag', count: 7, previous: 10, bug: false, ids: [88301] }
    ]
  };

  async function fetchImpl(url, opts = {}) {
    const method = (opts.method || 'GET').toUpperCase();
    const jsonRes = (status, data) => ({
      ok: status >= 200 && status < 300,
      status,
      headers: { get: () => 'application/json' },
      async json() { return data; },
      async text() { return JSON.stringify(data); }
    });

    if (url === '/api/login' && method === 'POST') {
      const body = JSON.parse(opts.body || '{}');
      if (!roles[body.user]) return jsonRes(400, { error: 'Unknown user' });
      sessionUser = body.user;
      csrfCounter += 1;
      return jsonRes(200, { ok: true, user: sessionUser, role: roles[sessionUser] });
    }

    if (url === '/api/state' && method === 'GET') {
      if (!sessionUser) return jsonRes(401, { error: 'Not authenticated' });
      const risk = state.tickets.filter((t) => t.slack > 0.5 && t.slack <= 4).length;
      const breached = state.tickets.filter((t) => t.slack <= 0.5).length;
      return jsonRes(200, {
        user: sessionUser,
        role: roles[sessionUser],
        csrf: `csrf-token-${csrfCounter}`,
        tickets: state.tickets,
        insights: state.insights,
        stats: { total: state.tickets.length, risk, breached }
      });
    }

    if (url === '/api/action' && method === 'POST') {
      const headers = opts.headers || {};
      const token = headers['x-csrf-token'] || headers['X-CSRF-Token'];
      if (token !== `csrf-token-${csrfCounter}`) {
        return jsonRes(403, { error: 'Invalid CSRF token' });
      }
      const body = JSON.parse(opts.body || '{}');
      actionLog.push(body);
      if (body.action === 'fail-test') return jsonRes(400, { error: 'Forced backend error' });
      const id = body.id ?? 100501;
      return jsonRes(200, { ok: true, id });
    }

    if (url === '/api/export' && method === 'GET') {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'text/csv' },
        async text() { return 'id,tboh,priority,status\n77419,TBOH-77419,URGENT,OPEN\n'; }
      };
    }

    return jsonRes(404, { error: 'Not found' });
  }

  return { fetchImpl, actionLog, state };
}

describe('Slice 1: Static shell, CSP compliance, design tokens, and pure utilities', () => {
  it('index.html enforces CSP hygiene with no inline scripts, event attributes, or inline styles', () => {
    const html = readProjectFile('public/index.html');
    assert.match(html, /<link[^>]+href="style\.css"/);
    assert.match(html, /<script[^>]+type="module"[^>]+src="app\.js"/);

    const scriptTags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    assert.ok(scriptTags.length >= 1);
    for (const [, attrs, body] of scriptTags) {
      assert.match(attrs, /\bsrc=/i, 'script tag must use external src');
      assert.equal(body.trim(), '', 'inline script body must be empty');
    }

    assert.doesNotMatch(html, /\son[a-z]+\s*=/i, 'must not contain inline event attributes');
    assert.doesNotMatch(html, /\sstyle\s*=/i, 'must not contain inline style attributes');
    assert.match(html, /id="app"/);
  });

  it('style.css defines editorial ink navy, ivory paper, teal accent without gradients or glassmorphism', () => {
    const css = readProjectFile('public/style.css');
    assert.match(css, /--ink-navy/);
    assert.match(css, /--ivory-paper/);
    assert.match(css, /--teal-accent/);
    assert.match(css, /tabular-nums/);
    assert.doesNotMatch(css, /linear-gradient|radial-gradient|conic-gradient/i);
    assert.doesNotMatch(css, /backdrop-filter/i);
  });

  it('app.js exports safe formatting and escaping utilities', async () => {
    const app = await import('./public/app.js');
    assert.equal(
      app.escapeHtml('<script>alert("xss")</script>&\''),
      '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;&amp;&#39;'
    );
    assert.equal(app.formatCents(77419), '$774.19');
    assert.equal(app.formatCents(0), '$0.00');
    assert.equal(app.normalizeUpper('open'), 'OPEN');
    assert.equal(app.normalizeUpper('dxb'), 'DXB');
    assert.deepEqual(app.computeTrendDelta(14, 10), { delta: 4, direction: 'up' });
    assert.deepEqual(app.computeTrendDelta(8, 12), { delta: -4, direction: 'down' });
    assert.deepEqual(app.computeTrendDelta(5, 5), { delta: 0, direction: 'flat' });
    assert.deepEqual(app.PRIORITIES, ['URGENT', 'HIGH', 'NORMAL', 'LOW']);
    assert.ok(app.STATUSES.includes('ON_HOLD'));
    assert.ok(app.STATUSES.includes('PENDING_FINANCE'));
    assert.equal(app.formatTimestamp('2026-12-14T18:00:00.000Z'), '2026-12-14 18:00Z');
    assert.doesNotMatch(app.formatTimestamp('2026-12-14T18:00:00.000Z'), /T.*Z/);
  });
});

describe('Slice 2: API contract client and role switcher', () => {
  it('DEMO_USERS covers all 7 demo users with lowercase roles', async () => {
    const app = await import('./public/app.js');
    assert.deepEqual(app.DEMO_USERS, [
      { user: 'dxb', role: 'requester' },
      { user: 'lon', role: 'requester' },
      { user: 'tariq', role: 'agent' },
      { user: 'elena', role: 'agent' },
      { user: 'priya', role: 'em' },
      { user: 'vikram', role: 'lead' },
      { user: 'finance', role: 'finance' }
    ]);
  });

  it('createApiClient executes login, state, CSRF action, and CSV export contracts', async () => {
    const app = await import('./public/app.js');
    const backend = createStubBackend('tariq');
    const client = app.createApiClient(backend.fetchImpl);

    const state1 = await client.getState();
    assert.equal(state1.user, 'tariq');
    assert.equal(state1.role, 'agent');

    await client.login('priya');
    const state2 = await client.getState();
    assert.equal(state2.user, 'priya');
    assert.equal(state2.role, 'em');

    const res = await client.postAction(state2.csrf, { action: 'claim', id: 77419 });
    assert.equal(res.ok, true);
    assert.equal(res.id, 77419);

    await assert.rejects(() => client.postAction('wrong-csrf', { action: 'claim', id: 77419 }), /Invalid CSRF/);
    const csv = await client.exportCsv();
    assert.match(csv, /TBOH-77419/);
  });

  it('workbench controller shows login gate when unauthenticated and switches demo users', async () => {
    const app = await import('./public/app.js');
    const doc = createFakeDocumentFromHtml(readProjectFile('public/index.html'));
    const backend = createStubBackend(null);

    const ctrl = app.createWorkbenchController({
      doc,
      fetchImpl: backend.fetchImpl,
      downloadCsv: () => {}
    });
    await ctrl.init();

    assert.equal(doc.getElementById('login-gate').hidden, false);
    const dxbBtn = doc.querySelector('[data-login-user="dxb"]');
    assert.ok(dxbBtn, 'login button for dxb must render');
    dxbBtn.click();
    await ctrl.flush();

    assert.equal(doc.getElementById('login-gate').hidden, true);
    assert.equal(doc.getElementById('current-user').textContent, 'dxb');
    assert.equal(doc.getElementById('current-role').textContent, 'requester');

    const switcher = doc.getElementById('role-switcher');
    switcher.value = 'finance';
    doc.getElementById('switch-user-btn').click();
    await ctrl.flush();

    assert.equal(doc.getElementById('current-user').textContent, 'finance');
    assert.equal(doc.getElementById('current-role').textContent, 'finance');
    assert.equal(doc.getElementById('stat-total').textContent, '4');
    assert.equal(doc.getElementById('stat-risk').textContent, '1');
    assert.equal(doc.getElementById('stat-breached').textContent, '2');
  });
});

describe('Slice 3: Five views (triage/my/region/intent/linked), high-density table, digest, and XSS safety', () => {
  it('selectTicketsForView sorts triage by Qscore and filters my, region, intent, and search', async () => {
    const app = await import('./public/app.js');
    const backend = createStubBackend('tariq');
    const tickets = backend.state.tickets;

    const triage = app.selectTicketsForView(tickets, 'triage', {}, 'tariq', 'agent');
    assert.deepEqual(triage.map((t) => t.id), [77419, 99104, 88301, 77102]);

    const withUnassigned = [
      ...tickets,
      { ...tickets[0], id: 55555, owner: null, score: 10 },
      { ...tickets[0], id: 55556, owner: '', score: 50 }
    ];
    const triageUnassignedFirst = app.selectTicketsForView(withUnassigned, 'triage', {}, 'tariq', 'agent');
    assert.deepEqual(triageUnassignedFirst.slice(0, 2).map((t) => t.id), [55556, 55555]);

    const myAgent = app.selectTicketsForView(tickets, 'my', {}, 'tariq', 'agent');
    assert.deepEqual(myAgent.map((t) => t.id), [77419, 77102]);

    const myRequester = app.selectTicketsForView(tickets, 'my', {}, 'lon', 'requester');
    assert.deepEqual(myRequester.map((t) => t.id), [88301]);

    const regionFiltered = app.selectTicketsForView(tickets, 'region', { region: 'LON' }, 'tariq', 'agent');
    assert.deepEqual(regionFiltered.map((t) => t.id), [88301]);

    const intentFiltered = app.selectTicketsForView(tickets, 'intent', { intent: 'ESCALATION' }, 'tariq', 'agent');
    assert.deepEqual(intentFiltered.map((t) => t.id), [99104]);

    const searchFiltered = app.selectTicketsForView(tickets, 'triage', { q: '88301' }, 'tariq', 'agent');
    assert.deepEqual(searchFiltered.map((t) => t.id), [88301]);

    const linkedGroups = app.groupLinkedTickets(tickets);
    const tboh77419Group = linkedGroups.find((g) => g.key === 'TBOH-77419');
    assert.ok(tboh77419Group);
    assert.deepEqual(tboh77419Group.tickets.map((t) => t.id), [77419, 77102]);
  });

  it('renders digest strip with seeded references and switches across all five queue views safely', async () => {
    const app = await import('./public/app.js');
    const doc = createFakeDocumentFromHtml(readProjectFile('public/index.html'));
    const backend = createStubBackend('tariq');

    const ctrl = app.createWorkbenchController({
      doc,
      fetchImpl: backend.fetchImpl,
      downloadCsv: () => {}
    });
    await ctrl.init();

    // Digest references seeded scenarios
    const digestText = doc.getElementById('digest-strip').textContent;
    assert.match(digestText, /TBOH-77419/);
    assert.match(digestText, /88301/);
    assert.match(digestText, /99104/);

    // High-density table renders uppercase priority, status, region and escapes HTML in title
    const outlet = doc.getElementById('view-outlet');
    const rows = outlet.querySelectorAll('.ledger-row');
    assert.equal(rows.length, 4);
    assert.match(outlet.textContent, /DXB/);
    assert.match(outlet.textContent, /CLOSED/);
    assert.match(outlet.textContent, /LOW/);
    assert.equal(outlet.querySelectorAll('img').length, 0, 'untrusted HTML must not create DOM elements');

    // Switch to My Queue
    doc.querySelector('[data-view="my"]').click();
    assert.equal(doc.getElementById('view-outlet').querySelectorAll('.ledger-row').length, 2);

    // Switch to Region View
    doc.querySelector('[data-view="region"]').click();
    assert.match(doc.getElementById('view-outlet').textContent, /DXB/);
    assert.match(doc.getElementById('view-outlet').textContent, /LON/);

    // Switch to Intent View
    doc.querySelector('[data-view="intent"]').click();
    assert.match(doc.getElementById('view-outlet').textContent, /REFUND/);
    assert.match(doc.getElementById('view-outlet').textContent, /TRANSFER/);

    // Switch to Linked View
    doc.querySelector('[data-view="linked"]').click();
    assert.match(doc.getElementById('view-outlet').textContent, /TBOH-77419/);
    assert.match(doc.getElementById('view-outlet').textContent, /PRIOR/i);
  });
});

describe('Slice 4: Accessible detail drawer, timeline, comments, threads/replies, create, and ticket actions', () => {
  it('opens detail drawer with timeline, comments, threads and closes on Escape key', async () => {
    const app = await import('./public/app.js');
    const doc = createFakeDocumentFromHtml(readProjectFile('public/index.html'));
    const backend = createStubBackend('tariq');

    const ctrl = app.createWorkbenchController({
      doc,
      fetchImpl: backend.fetchImpl,
      downloadCsv: () => {}
    });
    await ctrl.init();

    const row = doc.querySelector('[data-ticket-row-id="77419"]');
    row.focus();
    row.dispatchEvent({ type: 'keydown', key: 'Enter', bubbles: true });

    const drawer = doc.getElementById('detail-drawer');
    assert.equal(drawer.hidden, false);
    assert.match(doc.getElementById('drawer-title').textContent, /Duplicate hotel charge refund pending/);
    assert.match(drawer.textContent, /Ticket created by dxb/);
    assert.match(drawer.textContent, /Please expedite refund/);
    assert.match(drawer.textContent, /billing@dxbhorizon\.ae/);
    assert.match(drawer.textContent, /Invoice attached/);
    assert.match(drawer.textContent, /\$774\.19/);

    doc.dispatchEvent({ type: 'keydown', key: 'Escape' });
    assert.equal(drawer.hidden, true);
  });

  it('wires create, assign, transfer, hold, return, status, intent, comment, thread, reply, escalate, claim and reloads state', async () => {
    const app = await import('./public/app.js');
    const doc = createFakeDocumentFromHtml(readProjectFile('public/index.html'));
    const backend = createStubBackend('tariq');

    const ctrl = app.createWorkbenchController({
      doc,
      fetchImpl: backend.fetchImpl,
      downloadCsv: () => {}
    });
    await ctrl.init();

    // 1. Create ticket
    doc.getElementById('open-create-btn').click();
    assert.equal(doc.getElementById('create-drawer').hidden, false);
    doc.getElementById('create-tboh').value = 'TBOH-55100';
    doc.getElementById('create-title-input').value = 'Late check-in confirmation';
    doc.getElementById('create-description').value = 'Guest arriving 23:45';
    doc.getElementById('create-priority').value = 'HIGH';
    doc.getElementById('create-intent').value = 'AMENDMENT';
    doc.getElementById('create-lcd').value = '2026-12-16';
    doc.getElementById('create-checkin').value = '2026-12-18';
    doc.getElementById('create-ticket-form').dispatchEvent({ type: 'submit', bubbles: true });
    await ctrl.flush();

    assert.deepEqual(backend.actionLog.at(-1), {
      action: 'create',
      tboh: 'TBOH-55100',
      title: 'Late check-in confirmation',
      description: 'Guest arriving 23:45',
      priority: 'HIGH',
      intent: 'AMENDMENT',
      lcd: '2026-12-16',
      checkin: '2026-12-18'
    });
    assert.equal(doc.getElementById('create-drawer').hidden, true);

    // Open ticket 77419 in detail drawer
    doc.querySelector('[data-ticket-row-id="77419"]').click();

    // 2. Claim, Hold, Return, Escalate
    doc.querySelector('[data-ticket-action="claim"]').click();
    await ctrl.flush();
    assert.deepEqual(backend.actionLog.at(-1), { action: 'claim', id: 77419 });

    doc.querySelector('[data-ticket-action="hold"]').click();
    await ctrl.flush();
    assert.deepEqual(backend.actionLog.at(-1), { action: 'hold', id: 77419 });

    doc.querySelector('[data-ticket-action="return"]').click();
    await ctrl.flush();
    assert.deepEqual(backend.actionLog.at(-1), { action: 'return', id: 77419 });

    doc.querySelector('[data-ticket-action="escalate"]').click();
    await ctrl.flush();
    assert.deepEqual(backend.actionLog.at(-1), { action: 'escalate', id: 77419 });

    // 3. Assign
    doc.getElementById('action-assign-owner').value = 'elena';
    doc.getElementById('action-assign-form').dispatchEvent({ type: 'submit', bubbles: true });
    await ctrl.flush();
    assert.deepEqual(backend.actionLog.at(-1), { action: 'assign', id: 77419, owner: 'elena' });

    // 4. Transfer
    doc.getElementById('action-transfer-queue').value = 'EM_DESK';
    doc.getElementById('action-transfer-owner').value = 'priya';
    doc.getElementById('action-transfer-form').dispatchEvent({ type: 'submit', bubbles: true });
    await ctrl.flush();
    assert.deepEqual(backend.actionLog.at(-1), {
      action: 'transfer',
      id: 77419,
      queue: 'EM_DESK',
      owner: 'priya'
    });

    // 5. Status & Intent
    doc.getElementById('action-status-value').value = 'IN_PROGRESS';
    doc.getElementById('action-status-form').dispatchEvent({ type: 'submit', bubbles: true });
    await ctrl.flush();
    assert.deepEqual(backend.actionLog.at(-1), {
      action: 'status',
      id: 77419,
      status: 'IN_PROGRESS'
    });

    doc.getElementById('action-intent-value').value = 'ESCALATION';
    doc.getElementById('action-intent-form').dispatchEvent({ type: 'submit', bubbles: true });
    await ctrl.flush();
    assert.deepEqual(backend.actionLog.at(-1), {
      action: 'intent',
      id: 77419,
      intent: 'ESCALATION'
    });

    // 6. Comment (internal & public)
    doc.getElementById('action-comment-kind').value = 'internal';
    doc.getElementById('action-comment-text').value = 'Supplier credit memo verified';
    doc.getElementById('action-comment-form').dispatchEvent({ type: 'submit', bubbles: true });
    await ctrl.flush();
    assert.deepEqual(backend.actionLog.at(-1), {
      action: 'comment',
      id: 77419,
      kind: 'internal',
      text: 'Supplier credit memo verified'
    });

    // 7. New Thread & Reply
    doc.getElementById('action-thread-to').value = 'gm@atlantis.ae';
    doc.getElementById('action-thread-cc').value = 'ops@tbo.com';
    doc.getElementById('action-thread-text').value = 'Requesting duplicate settlement waiver';
    doc.getElementById('action-thread-form').dispatchEvent({ type: 'submit', bubbles: true });
    await ctrl.flush();
    assert.deepEqual(backend.actionLog.at(-1), {
      action: 'thread',
      id: 77419,
      to: 'gm@atlantis.ae',
      cc: 'ops@tbo.com',
      text: 'Requesting duplicate settlement waiver'
    });

    const replyForm = doc.querySelector('[data-reply-thread-id="1"]');
    replyForm.querySelector('input[name="text"]').value = 'Following up on voucher';
    replyForm.dispatchEvent({ type: 'submit', bubbles: true });
    await ctrl.flush();
    const replyPayload = backend.actionLog.at(-1);
    assert.equal(typeof replyPayload.threadId, 'number');
    assert.deepEqual(replyPayload, {
      action: 'reply',
      id: 77419,
      threadId: 1,
      text: 'Following up on voucher'
    });
  });
});

describe('Slice 5: EM simulate, Lead insights/samples/trends/export, Finance refunds, and error handling', () => {
  it('EM Console wires simulate {hours, holiday, available} with CSRF and state reload', async () => {
    const app = await import('./public/app.js');
    const doc = createFakeDocumentFromHtml(readProjectFile('public/index.html'));
    const backend = createStubBackend('priya');

    const ctrl = app.createWorkbenchController({
      doc,
      fetchImpl: backend.fetchImpl,
      downloadCsv: () => {}
    });
    await ctrl.init();

    doc.querySelector('[data-view="em"]').click();
    const outlet = doc.getElementById('view-outlet');
    assert.match(outlet.textContent, /99104/);

    doc.getElementById('em-sim-ticket').value = '99104';
    doc.getElementById('em-sim-hours').value = '6';
    doc.getElementById('em-sim-holiday').checked = true;
    doc.getElementById('em-sim-available').checked = false;
    doc.getElementById('em-simulate-form').dispatchEvent({ type: 'submit', bubbles: true });
    await ctrl.flush();

    assert.deepEqual(backend.actionLog.at(-1), {
      action: 'simulate',
      id: 99104,
      hours: 6,
      holiday: true,
      available: false
    });
  });

  it('Lead Insights renders themes, trend deltas, bug flags, clickable sample IDs, and CSV export', async () => {
    const app = await import('./public/app.js');
    const doc = createFakeDocumentFromHtml(readProjectFile('public/index.html'));
    const backend = createStubBackend('vikram');
    let exportedCsv = '';

    const ctrl = app.createWorkbenchController({
      doc,
      fetchImpl: backend.fetchImpl,
      downloadCsv: (csv) => { exportedCsv = csv; }
    });
    await ctrl.init();

    doc.querySelector('[data-view="lead"]').click();
    const outlet = doc.getElementById('view-outlet');
    assert.match(outlet.textContent, /Duplicate settlement refunds/);
    assert.match(outlet.textContent, /\+5/);
    assert.match(outlet.textContent, /-3/);
    assert.match(outlet.textContent, /PROD-BUG-409/);

    // Click sample ticket ID 77419 to open its detail drawer
    const sampleBtn = outlet.querySelector('[data-open-ticket-id="77419"]');
    assert.ok(sampleBtn);
    sampleBtn.click();
    assert.equal(doc.getElementById('detail-drawer').hidden, false);

    // Export CSV from Lead Insights
    doc.getElementById('lead-export-btn').click();
    await ctrl.flush();
    assert.match(exportedCsv, /TBOH-77419/);
  });

  it('Finance Ledger aggregates refunds and wires refund, approve, and execute actions', async () => {
    const app = await import('./public/app.js');
    const doc = createFakeDocumentFromHtml(readProjectFile('public/index.html'));
    const backend = createStubBackend('finance');

    const refunds = app.collectFinanceRefunds(backend.state.tickets);
    assert.equal(refunds.length, 1);
    assert.equal(refunds[0].refundId, 501);
    assert.equal(refunds[0].cents, 77419);

    const ctrl = app.createWorkbenchController({
      doc,
      fetchImpl: backend.fetchImpl,
      downloadCsv: () => {}
    });
    await ctrl.init();

    doc.querySelector('[data-view="finance"]').click();
    const outlet = doc.getElementById('view-outlet');
    assert.match(outlet.textContent, /TBOH-77419/);
    assert.match(outlet.textContent, /\$774\.19/);
    const finRow = outlet.querySelector('[data-ticket-row-id="77419"]');
    assert.ok(finRow, 'Finance ledger row must expose data-ticket-row-id');
    finRow.click();
    assert.equal(doc.getElementById('detail-drawer').hidden, false);
    ctrl.closeDrawers();

    // Approve refund 501
    outlet.querySelector('[data-approve-refund-id="501"]').click();
    await ctrl.flush();
    assert.deepEqual(backend.actionLog.at(-1), {
      action: 'approve',
      id: 77419,
      refundId: 501
    });

    // Execute refund 501
    outlet.querySelector('[data-execute-refund-id="501"]').click();
    await ctrl.flush();
    assert.deepEqual(backend.actionLog.at(-1), {
      action: 'execute',
      id: 77419,
      refundId: 501
    });

    // Request new refund
    doc.getElementById('finance-refund-ticket').value = '88301';
    doc.getElementById('finance-refund-cents').value = '12500';
    doc.getElementById('finance-refund-key').value = 'idem-88301-1';
    doc.getElementById('finance-refund-form').dispatchEvent({ type: 'submit', bubbles: true });
    await ctrl.flush();
    assert.deepEqual(backend.actionLog.at(-1), {
      action: 'refund',
      id: 88301,
      cents: 12500,
      key: 'idem-88301-1'
    });
  });

  it('surfaces backend {error} responses in the alert banner without crashing', async () => {
    const app = await import('./public/app.js');
    const doc = createFakeDocumentFromHtml(readProjectFile('public/index.html'));
    const backend = createStubBackend('tariq');

    const ctrl = app.createWorkbenchController({
      doc,
      fetchImpl: backend.fetchImpl,
      downloadCsv: () => {}
    });
    await ctrl.init();

    await ctrl.runAction({ action: 'fail-test', id: 77419 });
    const errBanner = doc.getElementById('error-banner');
    assert.equal(errBanner.hidden, false);
    assert.match(errBanner.textContent, /Forced backend error/);
  });

  it('validates positive integer refund cents and avoids innerHTML/emoji/inline-style anti-patterns', async () => {
    const app = await import('./public/app.js');
    const doc = createFakeDocumentFromHtml(readProjectFile('public/index.html'));
    const backend = createStubBackend('finance');

    const ctrl = app.createWorkbenchController({
      doc,
      fetchImpl: backend.fetchImpl,
      downloadCsv: () => {}
    });
    await ctrl.init();

    doc.querySelector('[data-view="finance"]').click();
    doc.getElementById('finance-refund-ticket').value = '88301';
    doc.getElementById('finance-refund-cents').value = '-50';
    doc.getElementById('finance-refund-key').value = 'bad-key';
    doc.getElementById('finance-refund-form').dispatchEvent({ type: 'submit', bubbles: true });
    await ctrl.flush();

    assert.equal(doc.getElementById('error-banner').hidden, false);
    assert.match(doc.getElementById('error-banner').textContent, /positive integer/);
    assert.equal(backend.actionLog.length, 0);

    const appSource = readProjectFile('public/app.js');
    assert.doesNotMatch(appSource, /\.innerHTML\s*=/);
    assert.doesNotMatch(appSource, /[\u{1F300}-\u{1FAFF}]/u);
    assert.doesNotMatch(readProjectFile('public/index.html'), /[\u{1F300}-\u{1FAFF}]/u);
  });

  it('hides unauthorized desks and buttons by role and restricts escalated claims to EM', async () => {
    const app = await import('./public/app.js');
    const doc = createFakeDocumentFromHtml(readProjectFile('public/index.html'));
    const backend = createStubBackend('dxb');

    const ctrl = app.createWorkbenchController({
      doc,
      fetchImpl: backend.fetchImpl,
      downloadCsv: () => {}
    });
    await ctrl.init();

    // Requester: all 3 desks hidden, quick-claim hidden, only public comments allowed
    assert.equal(doc.querySelector('[data-view="em"]').hidden, true);
    assert.equal(doc.querySelector('[data-view="lead"]').hidden, true);
    assert.equal(doc.querySelector('[data-view="finance"]').hidden, true);
    assert.equal(doc.getElementById('open-create-btn').hidden, false);
    assert.equal(doc.querySelectorAll('[data-quick-claim-id]').length, 0);

    doc.querySelector('[data-ticket-row-id="77419"]').click();
    assert.equal(doc.querySelector('[data-ticket-action="claim"]'), null);
    assert.equal(doc.querySelector('[data-ticket-action="escalate"]'), null);
    assert.equal(doc.getElementById('action-refund-form'), null);
    assert.equal(doc.querySelector('[data-approve-refund-id]'), null);
    assert.deepEqual(
      doc.getElementById('action-comment-kind').options.map((o) => o.value),
      ['public']
    );
    ctrl.closeDrawers();

    // Agent (tariq): desks hidden, cannot claim ESCALATED 99104, cannot approve/execute refunds, cannot assign lead/requester
    await ctrl.loginAndReload('tariq');
    assert.equal(doc.querySelector('[data-view="em"]').hidden, true);
    assert.equal(doc.querySelector('[data-view="lead"]').hidden, true);
    assert.equal(doc.querySelector('[data-view="finance"]').hidden, true);
    assert.equal(doc.querySelector('[data-quick-claim-id="99104"]'), null);
    assert.ok(doc.querySelector('[data-quick-claim-id="77419"]'));

    doc.querySelector('[data-ticket-row-id="99104"]').click();
    assert.equal(doc.querySelector('[data-ticket-action="claim"]'), null);
    const assignVals = doc.getElementById('action-assign-owner').options.map((o) => o.value);
    assert.ok(!assignVals.includes('vikram'), 'Lead cannot be assigned tickets');
    assert.ok(!assignVals.includes('dxb'), 'Requester cannot be assigned tickets');
    ctrl.closeDrawers();

    doc.querySelector('[data-ticket-row-id="77419"]').click();
    assert.equal(doc.querySelector('[data-approve-refund-id]'), null);
    assert.equal(doc.querySelector('[data-execute-refund-id]'), null);
    ctrl.closeDrawers();

    // EM (priya): EM desk visible, lead/finance hidden, CAN claim ESCALATED 99104
    await ctrl.loginAndReload('priya');
    assert.equal(doc.querySelector('[data-view="em"]').hidden, false);
    assert.equal(doc.querySelector('[data-view="lead"]').hidden, true);
    assert.equal(doc.querySelector('[data-view="finance"]').hidden, true);
    assert.ok(doc.querySelector('[data-quick-claim-id="99104"]'));

    // Lead (vikram): Lead desk visible, export visible, New Ticket & mutating actions hidden
    await ctrl.loginAndReload('vikram');
    assert.equal(doc.querySelector('[data-view="em"]').hidden, true);
    assert.equal(doc.querySelector('[data-view="lead"]').hidden, false);
    assert.equal(doc.querySelector('[data-view="finance"]').hidden, true);
    assert.equal(doc.getElementById('open-create-btn').hidden, true);
    assert.equal(doc.getElementById('export-csv-btn').hidden, false);
    assert.equal(doc.querySelectorAll('[data-quick-claim-id]').length, 0);
    doc.querySelector('[data-ticket-row-id="77419"]').click();
    assert.equal(doc.querySelector('[data-ticket-action="escalate"]'), null);
    assert.equal(doc.getElementById('action-comment-form'), null);
    assert.equal(doc.getElementById('action-refund-form'), null);
    ctrl.closeDrawers();

    // Finance: Finance desk visible, approve/execute visible, create/escalate/assign/intent hidden
    await ctrl.loginAndReload('finance');
    assert.equal(doc.querySelector('[data-view="em"]').hidden, true);
    assert.equal(doc.querySelector('[data-view="lead"]').hidden, true);
    assert.equal(doc.querySelector('[data-view="finance"]').hidden, false);
    assert.equal(doc.getElementById('open-create-btn').hidden, true);
    doc.querySelector('[data-ticket-row-id="77419"]').click();
    assert.ok(doc.querySelector('[data-approve-refund-id]'));
    assert.ok(doc.querySelector('[data-execute-refund-id]'));
    assert.equal(doc.querySelector('[data-ticket-action="escalate"]'), null);
    assert.equal(doc.getElementById('action-assign-form'), null);
    assert.equal(doc.getElementById('action-intent-form'), null);
  });

  it('does not invent synthetic EXECUTED or RESOLVED when executed ticket disappears from /api/state, showing Awaiting server confirmation', async () => {
    const app = await import('./public/app.js');
    const doc = createFakeDocumentFromHtml(readProjectFile('public/index.html'));
    const backend = createStubBackend('finance');
    backend.state.tickets[0].refunds = [{ id: 501, cents: 85000, status: 'APPROVED', by: 'tariq' }];

    const baseFetch = backend.fetchImpl;
    const filteredFetch = async (url, opts) => {
      if (url === '/api/action' && (opts?.method || 'GET').toUpperCase() === 'POST') {
        const body = JSON.parse(opts.body || '{}');
        if (body.action === 'execute' && body.id === 77419) {
          backend.state.tickets = backend.state.tickets.filter((t) => t.id !== 77419);
        }
      }
      return baseFetch(url, opts);
    };

    const ctrl = app.createWorkbenchController({
      doc,
      fetchImpl: filteredFetch,
      downloadCsv: () => {}
    });
    await ctrl.init();

    doc.querySelector('[data-ticket-row-id="77419"]').click();
    assert.equal(doc.getElementById('detail-drawer').hidden, false);

    doc.getElementById('detail-drawer').querySelector('[data-execute-refund-id="501"]').click();
    await ctrl.flush();

    const drawer = doc.getElementById('detail-drawer');
    const drawerBody = doc.getElementById('drawer-body');
    const drawerText = drawerBody.textContent;
    const metaText = drawerBody.querySelector('.meta-grid').textContent;
    assert.equal(drawer.hidden, false);
    assert.match(drawerText, /Awaiting server confirmation/i);
    assert.doesNotMatch(drawerText, /EXECUTED/);
    assert.doesNotMatch(metaText, /RESOLVED/);
    assert.equal(doc.getElementById('action-status-value').value, 'OPEN');
    assert.match(drawerText, /APPROVED/);
    assert.match(doc.getElementById('status-banner').textContent, /Awaiting server confirmation/i);

    doc.getElementById('close-drawer-btn').click();
    assert.equal(drawer.hidden, true);
  });

  it('shows Awaiting server confirmation without inventing financial status if refund disappears from live ticket', async () => {
    const app = await import('./public/app.js');
    const doc = createFakeDocumentFromHtml(readProjectFile('public/index.html'));
    const backend = createStubBackend('finance');
    backend.state.tickets[0].refunds = [{ id: 501, cents: 85000, status: 'APPROVED', by: 'tariq' }];

    const baseFetch = backend.fetchImpl;
    const missingRefundFetch = async (url, opts) => {
      if (url === '/api/action' && (opts?.method || 'GET').toUpperCase() === 'POST') {
        const body = JSON.parse(opts.body || '{}');
        if (body.action === 'execute' && body.id === 77419) {
          backend.state.tickets[0].refunds = [];
        }
      }
      return baseFetch(url, opts);
    };

    const ctrl = app.createWorkbenchController({
      doc,
      fetchImpl: missingRefundFetch,
      downloadCsv: () => {}
    });
    await ctrl.init();

    doc.querySelector('[data-ticket-row-id="77419"]').click();
    doc.getElementById('detail-drawer').querySelector('[data-execute-refund-id="501"]').click();
    await ctrl.flush();

    const drawerBody = doc.getElementById('drawer-body');
    const drawerText = drawerBody.textContent;
    const metaText = drawerBody.querySelector('.meta-grid').textContent;
    assert.match(drawerText, /Awaiting server confirmation/i);
    assert.doesNotMatch(drawerText, /EXECUTED/);
    assert.doesNotMatch(metaText, /RESOLVED/);
    assert.equal(doc.getElementById('action-status-value').value, 'OPEN');
    assert.match(doc.getElementById('status-banner').textContent, /Awaiting server confirmation/i);
  });

  it('displays server-confirmed EXECUTED and RESOLVED when backend includes resolved refunds independently', async () => {
    const app = await import('./public/app.js');
    const doc = createFakeDocumentFromHtml(readProjectFile('public/index.html'));
    const backend = createStubBackend('finance');
    backend.state.tickets[0].refunds = [{ id: 501, cents: 85000, status: 'APPROVED', by: 'tariq' }];

    const baseFetch = backend.fetchImpl;
    const serverConfirmedFetch = async (url, opts) => {
      if (url === '/api/action' && (opts?.method || 'GET').toUpperCase() === 'POST') {
        const body = JSON.parse(opts.body || '{}');
        if (body.action === 'execute' && body.id === 77419) {
          backend.state.tickets[0].status = 'RESOLVED';
          backend.state.tickets[0].sla = 'MET';
          backend.state.tickets[0].refunds = [{ id: 501, cents: 85000, status: 'EXECUTED', by: 'tariq' }];
        }
      }
      return baseFetch(url, opts);
    };

    const ctrl = app.createWorkbenchController({
      doc,
      fetchImpl: serverConfirmedFetch,
      downloadCsv: () => {}
    });
    await ctrl.init();

    doc.querySelector('[data-ticket-row-id="77419"]').click();
    doc.getElementById('detail-drawer').querySelector('[data-execute-refund-id="501"]').click();
    await ctrl.flush();

    const drawerBody = doc.getElementById('drawer-body');
    const drawerText = drawerBody.textContent;
    const metaText = drawerBody.querySelector('.meta-grid').textContent;
    assert.match(drawerText, /EXECUTED/);
    assert.match(metaText, /RESOLVED/);
    assert.equal(doc.getElementById('action-status-value').value, 'RESOLVED');
    assert.doesNotMatch(drawerText, /Awaiting server confirmation/i);
    assert.match(doc.getElementById('status-banner').textContent, /Refund executed/);
  });
});

describe('Slice 6: Hours-only slack fallback and EM watchlist <=4h/AT_RISK/BREACHED/ESCALATED', () => {
  it('renders slack in hours everywhere including ISO SLA fallback and applies hour-based risk thresholds', async () => {
    const app = await import('./public/app.js');
    const doc = createFakeDocumentFromHtml(readProjectFile('public/index.html'));
    const backend = createStubBackend('tariq');
    backend.state.tickets.push({
      id: 66001,
      tboh: 'TBOH-66001',
      agency: 'DXB',
      region: 'DXB',
      title: 'Fallback hours boundary check',
      description: '6h remaining with ISO SLA string',
      priority: 'NORMAL',
      intent: 'INQUIRY',
      confidence: 0.8,
      status: 'OPEN',
      queue: 'L1_OPS',
      owner: 'tariq',
      reason: '6h remaining',
      slack: 6,
      sla: '2026-12-15T04:00:00Z',
      score: 60,
      contacts: 1,
      lcd: '2026-12-15',
      checkin: '2026-12-16',
      events: [],
      comments: [],
      threads: [],
      refunds: []
    });

    const ctrl = app.createWorkbenchController({
      doc,
      fetchImpl: backend.fetchImpl,
      downloadCsv: () => {}
    });
    await ctrl.init();

    const outlet = doc.getElementById('view-outlet');
    assert.doesNotMatch(outlet.textContent, /-0\.75m|2\.5m|-0\.25m|12m|6m/);
    assert.match(outlet.textContent, /-0\.75h/);
    assert.match(outlet.textContent, /2\.5h/);
    assert.match(outlet.textContent, /12h/);
    assert.match(outlet.textContent, /6h/);

    const row6h = outlet.querySelector('[data-ticket-row-id="66001"]');
    const row6hSlackTag = row6h.querySelector('.tag-teal');
    assert.ok(row6hSlackTag, '6h slack with fallback ISO SLA must use tag-teal (>4h), not tag-risk');
    assert.equal(row6hSlackTag.textContent, '6h');

    const row2h5 = outlet.querySelector('[data-ticket-row-id="88301"]');
    assert.ok(row2h5.querySelector('.tag-risk'), '2.5h slack with fallback ISO SLA must use tag-risk (<=4h)');
  });

  it('filters EM watchlist to <=4h slack, AT_RISK, BREACHED, or ESCALATED', async () => {
    const app = await import('./public/app.js');
    const doc = createFakeDocumentFromHtml(readProjectFile('public/index.html'));
    const backend = createStubBackend('priya');
    backend.state.tickets = [
      { ...backend.state.tickets[0], id: 101, tboh: 'TBOH-101', status: 'IN_PROGRESS', sla: '2026-12-15T02:00:00Z', slack: 4, score: 90 },
      { ...backend.state.tickets[0], id: 102, tboh: 'TBOH-102', status: 'OPEN', sla: 'AT_RISK', slack: 8, score: 85 },
      { ...backend.state.tickets[0], id: 103, tboh: 'TBOH-103', status: 'OPEN', sla: 'BREACHED', slack: 7, score: 80 },
      { ...backend.state.tickets[0], id: 104, tboh: 'TBOH-104', status: 'ESCALATED', sla: 'ON_TRACK', slack: 10, score: 75 },
      { ...backend.state.tickets[0], id: 105, tboh: 'TBOH-105', status: 'OPEN', sla: 'ON_TRACK', slack: 4.1, score: 70 },
      { ...backend.state.tickets[0], id: 106, tboh: 'TBOH-106', status: 'OPEN', sla: '2026-12-15T12:00:00Z', slack: 10, score: 65 }
    ];

    const ctrl = app.createWorkbenchController({
      doc,
      fetchImpl: backend.fetchImpl,
      downloadCsv: () => {}
    });
    await ctrl.init();

    doc.querySelector('[data-view="em"]').click();
    const outlet = doc.getElementById('view-outlet');
    const ids = outlet.querySelectorAll('.ledger-row').map((r) => Number(r.dataset.ticketRowId));
    assert.deepEqual(ids, [101, 102, 103, 104]);
  });

  it('pure slack and watchlist helpers enforce hour units and boundary thresholds', async () => {
    const app = await import('./public/app.js');
    assert.equal(app.formatSlackDisplay(6, '2026-12-15T04:00:00Z'), '6h');
    assert.equal(app.formatSlackDisplay(2.5, 'AT_RISK'), '2.5h AT_RISK');
    assert.equal(app.formatSlackDisplay(null, ''), '0h');
    assert.equal(app.slackTagClass(0.5, '2026-12-15T04:00:00Z'), 'tag tag-breach');
    assert.equal(app.slackTagClass(4, '2026-12-15T04:00:00Z'), 'tag tag-risk');
    assert.equal(app.slackTagClass(4.1, '2026-12-15T04:00:00Z'), 'tag tag-teal');
    assert.equal(app.isEmWatchlistTicket({ status: 'OPEN', sla: 'ON_TRACK', slack: 4 }), true);
    assert.equal(app.isEmWatchlistTicket({ status: 'OPEN', sla: 'ON_TRACK', slack: 4.01 }), false);
    assert.equal(app.isEmWatchlistTicket({ status: 'OPEN', sla: 'AT_RISK', slack: 20 }), true);
    assert.equal(app.isEmWatchlistTicket({ status: 'OPEN', sla: 'BREACHED', slack: 20 }), true);
    assert.equal(app.isEmWatchlistTicket({ status: 'ESCALATED', sla: 'ON_TRACK', slack: 20 }), true);
  });
});

describe('Slice 7: Role change clears stale drawer state and DOM', () => {
  it('clears detail and create drawers, snapshot, and DOM content when switching user via role switcher', async () => {
    const app = await import('./public/app.js');
    const doc = createFakeDocumentFromHtml(readProjectFile('public/index.html'));
    const backend = createStubBackend('tariq');

    const ctrl = app.createWorkbenchController({
      doc,
      fetchImpl: backend.fetchImpl,
      downloadCsv: () => {}
    });
    await ctrl.init();

    // Open ticket 77419 as agent tariq (populates internal threads & refunds in drawer DOM)
    doc.querySelector('[data-ticket-row-id="77419"]').click();
    assert.equal(doc.getElementById('detail-drawer').hidden, false);
    assert.match(doc.getElementById('drawer-body').textContent, /billing@dxbhorizon\.ae/);
    assert.notEqual(ctrl.getModel().selectedTicketId, null);
    assert.notEqual(ctrl.getModel().openTicketSnapshot, null);

    // Switch role to requester dxb via role switcher UI
    doc.getElementById('role-switcher').value = 'dxb';
    doc.getElementById('switch-user-btn').click();
    await ctrl.flush();

    assert.equal(doc.getElementById('detail-drawer').hidden, true);
    assert.equal(doc.getElementById('create-drawer').hidden, true);
    assert.equal(doc.getElementById('drawer-kicker').textContent, '');
    assert.equal(doc.getElementById('drawer-title').textContent, '');
    assert.equal(doc.getElementById('drawer-body').textContent, '');
    assert.equal(ctrl.getModel().drawerOpen, false);
    assert.equal(ctrl.getModel().createOpen, false);
    assert.equal(ctrl.getModel().selectedTicketId, null);
    assert.equal(ctrl.getModel().openTicketSnapshot, null);
  });

  it('clears stale drawer when loadState detects a role or user change on reload', async () => {
    const app = await import('./public/app.js');
    const doc = createFakeDocumentFromHtml(readProjectFile('public/index.html'));
    let activeUser = 'tariq';
    const backend = createStubBackend('tariq');
    const baseFetch = backend.fetchImpl;
    const sessionSwitchFetch = async (url, opts) => {
      if (url === '/api/state') {
        const res = await baseFetch(url, opts);
        const data = await res.json();
        data.user = activeUser;
        data.role = activeUser === 'lon' ? 'requester' : 'agent';
        if (activeUser === 'lon') {
          data.tickets = data.tickets.filter((t) => t.region === 'LON');
        }
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          async json() { return data; },
          async text() { return JSON.stringify(data); }
        };
      }
      return baseFetch(url, opts);
    };

    const ctrl = app.createWorkbenchController({
      doc,
      fetchImpl: sessionSwitchFetch,
      downloadCsv: () => {}
    });
    await ctrl.init();

    // Open DXB ticket 77419 while signed in as tariq
    doc.querySelector('[data-ticket-row-id="77419"]').click();
    assert.equal(doc.getElementById('detail-drawer').hidden, false);

    // Backend session changes to lon (requester, no access to 77419) and user clicks Reload State
    activeUser = 'lon';
    doc.getElementById('refresh-state-btn').click();
    await ctrl.flush();

    assert.equal(doc.getElementById('detail-drawer').hidden, true);
    assert.equal(doc.getElementById('drawer-body').textContent, '');
    assert.equal(ctrl.getModel().drawerOpen, false);
    assert.equal(ctrl.getModel().selectedTicketId, null);
    assert.equal(ctrl.getModel().openTicketSnapshot, null);
  });
});



