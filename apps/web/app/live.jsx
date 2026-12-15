'use client';
import { useState, useRef } from 'react';
import { FIXTURE, INTENTS, PRIORITIES, QUEUES, GENERIC_TARGETS, can, canTransition } from '@chronocase/shared';
import { apiClient } from '../api-client.mjs';
import Insights from './insights.jsx';

function viewFor(role) {
  return role === 'REQUESTER' ? 'mine' : role === 'ESCALATION_MANAGER' ? 'escalations' : 'all';
}
const PAGE_SIZE = 60;
const emails = value => String(value ?? '').split(',').map(email => email.trim()).filter(Boolean);
const EMPTY_FILTERS = { view: '', queue: '', intent: '', bookingRef: '' };
function display(value) { return value?.replaceAll('_', ' ') ?? '—'; }

export default function LiveWorkbench({ onFixture }) {
  const [session, setSession] = useState(null);
  const [actor, setActor] = useState('elena');
  const [tickets, setTickets] = useState([]);
  const [detail, setDetail] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [agents, setAgents] = useState([]);
  const [targetQueue, setTargetQueue] = useState('');
  const [targetAssignee, setTargetAssignee] = useState('');
  const [targetIntent, setTargetIntent] = useState('');
  const [suggestion, setSuggestion] = useState(null);
  const [digest, setDigest] = useState(null);
  const [showInsights, setShowInsights] = useState(false);
  const [queueFilters, setQueueFilters] = useState(EMPTY_FILTERS);
  const applied = useRef({});
  const [page, setPage] = useState(0);
  const [total, setTotal] = useState(0);
  const [nextOffset, setNextOffset] = useState(null);
  const activeListQuery = useRef(null);
  const [draft, setDraft] = useState({ bookingRef: '', title: '', description: '', lcd: '', checkIn: '', intent: '', priority: 'NORMAL' });
  const selected = useRef(null);
  const running = useRef(false);

  async function run(work) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    try { await work(); }
    catch (e) {
      if (e.status === 401) { setSession(null); setTickets([]); setDetail(null); setShowInsights(false); selected.current = null; activeListQuery.current = null; setNextOffset(null); }
      setError(e.message || 'The live request failed.');
    } finally { running.current = false; setBusy(false); }
  }

  async function refresh(current) {
    const api = apiClient(current);
    const filters = current.user.role === 'REQUESTER'
      ? (applied.current.bookingRef ? { bookingRef: applied.current.bookingRef } : {}) : applied.current;
    const { view, ...query } = filters;
    const activeView = view ?? viewFor(current.user.role);
    const list = await api.list(activeView, query);
    activeListQuery.current = { view: activeView, query };
    setTickets(list.items);
    setPage(0);
    setTotal(list.total);
    setNextOffset(list.nextOffset ?? null);
    return api;
  }

  function loadMore() {
    if (nextOffset === null || !activeListQuery.current) return;
    run(async () => {
      const { view, query } = activeListQuery.current;
      const list = await apiClient(session).list(view, { ...query, offset: nextOffset });
      const known = new Set(tickets.map(ticket => ticket.id));
      const extra = list.items.filter(ticket => !known.has(ticket.id));
      if (extra.length) {
        setTickets([...tickets, ...extra]);
        setPage(Math.floor(tickets.length / PAGE_SIZE));
      }
      setTotal(list.total);
      setNextOffset(list.nextOffset > nextOffset ? list.nextOffset : null);
    });
  }

  const role = session?.user.role;
  const isRequester = role === 'REQUESTER';
  const canEscalate = can(role, 'ticket:escalate') && canTransition(detail?.status, 'ESCALATED');
  const canClaim = can(role, 'ticket:claim') && detail?.status === 'ESCALATED' && !detail.assignee;
  const submitTicket = (event) => {
    event.preventDefault();
    run(async () => {
      const payload = { bookingRef: draft.bookingRef.trim(), title: draft.title.trim(), description: draft.description.trim(),
        priority: draft.priority, ...(draft.intent ? { intent: draft.intent } : {}), ...(draft.lcd ? { lcd: new Date(draft.lcd).toISOString() } : {}),
        ...(draft.checkIn ? { checkIn: new Date(draft.checkIn).toISOString() } : {}) };
      const ticket = await apiClient(session).create(payload);
      selected.current = ticket.id;
      setDetail(ticket);
      setDraft({ bookingRef: '', title: '', description: '', lcd: '', checkIn: '', intent: '', priority: 'NORMAL' });
      await refresh(session);
    });
  };

  function openDetail(id) {
    run(async () => {
      setDetail(null);
      setDigest(null);
      selected.current = null;
      const found = await apiClient(session).detail(id);
      selected.current = found.id;
      setDetail(found);
      setTargetQueue(found.queue);
      setTargetAssignee(found.assignee?.id ?? '');
      setTargetIntent(found.intent.code);
    });
  }

  function perform(action) {
    run(async () => {
      const api = apiClient(session);
      let result;
      if (action === 'escalate') result = await api.escalate(detail.id);
      else if (action === 'claim') result = await api.claim(detail.id);
      else if (action === 'transfer') result = await api.transfer(detail.id, {
        queue: targetQueue, ...(targetAssignee ? { assigneeId: targetAssignee } : {}),
        expectedVersion: detail.version,
      });
      else if (action === 'assign') result = await api.assign(detail.id, {
        assigneeId: targetAssignee || null, expectedVersion: detail.version,
      });
      else if (action === 'intent') result = await api.setIntent(detail.id, targetIntent);
      else return;
      selected.current = result.id;
      setDetail(result);
      setTargetQueue(result.queue);
      setTargetAssignee(result.assignee?.id ?? '');
      setTargetIntent(result.intent.code);
      await refresh(session);
    });
  }

  function submitDetail(event, mutation, { refreshQueue = false } = {}) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    run(async () => {
      const result = await mutation(apiClient(session), fields);
      setDetail(result);
      form.reset();
      if (refreshQueue) await refresh(session);
    });
  }

  if (session && showInsights && can(role,'report:read')) return <Insights session={session}
    onBack={() => setShowInsights(false)} onTicket={id => { setShowInsights(false); openDetail(id); }} />;

  return <main>
    <header><div className="brand"><span className="mark" aria-hidden="true">C</span>ChronoCase</div>
      <nav className="controls" aria-label="Workbench controls">
        <button disabled={busy} onClick={onFixture}>Synthetic fixture</button>
        {can(role,'report:read') && <button disabled={busy} onClick={() => setShowInsights(true)}>Insights</button>}
        {session && <button disabled={busy} onClick={() => { setSession(null); setTickets([]); setDetail(null); setShowInsights(false); selected.current = null; setQueueFilters(EMPTY_FILTERS); applied.current = {}; activeListQuery.current = null; setNextOffset(null); setError(''); }}>Sign out of demo</button>}
      </nav>
    </header>
    <section className="intro">
      <p className="fixture">Live API integration · Synthetic accounts</p>
      <h1>{role === 'ESCALATION_MANAGER' ? 'Escalation queue' : isRequester ? 'My tickets' : 'Operations queue'}</h1>
      <p>{session ? session.user.name + ' · ' + display(role) : 'Choose a demo account to connect to the local API.'}</p>
    </section>
    {error && <p role="alert" className="notice risk">{error}</p>}
    {!session ? <form className="live-form queue" onSubmit={event => {
      event.preventDefault();
      run(async () => {
        const found = await apiClient().login(FIXTURE.users[actor]);
        const api = await refresh(found);
        setAgents([]);
        setSession(found);
        if (can(found.user.role, 'ticket:assign')) {
          try { setAgents((await api.agents()).items); }
          catch (agentError) {
            if (agentError.status !== 401) setError('Agent roster unavailable. Ticket viewing is still available.');
            else throw agentError;
          }
        }
      });
    }}>
      <label htmlFor="account">Demo account<select id="account" value={actor} onChange={e => setActor(e.target.value)} disabled={busy}>
        {Object.keys(FIXTURE.users).map(key => <option key={key} value={key}>{key.toUpperCase()}</option>)}
      </select></label>
      <button className="primary" disabled={busy}>{busy ? 'Connecting…' : 'Connect to API'}</button>
    </form> : <>
      {isRequester && <form className="live-form queue" onSubmit={submitTicket}>
        <h2>Create ticket</h2>
        <label>Booking reference<input required value={draft.bookingRef} onChange={e => setDraft({ ...draft, bookingRef: e.target.value })} maxLength={64}/></label>
        <label>Intent<select aria-label="Intent" value={draft.intent} onChange={e => setDraft({ ...draft, intent: e.target.value })}>
          <option value="">Suggest intent</option>{INTENTS.map(intent => <option key={intent}>{intent}</option>)}
        </select></label>
        <label>Priority<select aria-label="Priority" value={draft.priority} onChange={e => setDraft({ ...draft, priority: e.target.value })}>
          {PRIORITIES.map(priority => <option key={priority}>{priority}</option>)}
        </select></label>
        <label>Title<input required value={draft.title} onChange={e => { setSuggestion(null); setDraft({ ...draft, title: e.target.value }); }} maxLength={200}/></label>
        <label>Description<textarea value={draft.description} onChange={e => { setSuggestion(null); setDraft({ ...draft, description: e.target.value }); }} maxLength={5000}/></label>
        <label>Check-in (local time)<input type="datetime-local" value={draft.checkIn} onChange={e => setDraft({ ...draft, checkIn: e.target.value })}/></label>
        <label>Cancellation deadline (local time)<input type="datetime-local" value={draft.lcd} onChange={e => setDraft({ ...draft, lcd: e.target.value })}/></label>
        <button type="button" disabled={busy || !draft.title.trim()} onClick={() => run(async () => {
          setSuggestion(await apiClient(session).suggestIntent({ title: draft.title, description: draft.description }));
        })}>Get intent hint</button>
        {suggestion && <div className="intent-hint" role="status"><strong>{suggestion.code}</strong>
          <small>{suggestion.method.toLowerCase()} · confidence {Math.round(suggestion.confidence * 100)}%</small>
          <p>{suggestion.explanation}</p>
          <button type="button" disabled={busy} onClick={() => setDraft({ ...draft, intent: suggestion.code })}>Use suggested intent</button>
        </div>}
        <button className="primary" disabled={busy}>Create ticket</button>
      </form>}
      <div className="split">
        <section className="queue" aria-label="Live queue">
          <div className="section-title"><h2>Tickets</h2><button disabled={busy} onClick={() => run(async () => {
            const api = await refresh(session);
            if (selected.current != null) setDetail(await api.detail(selected.current));
          })}>Refresh</button></div>
          <form className="queue-filters controls" onSubmit={event => {
            event.preventDefault();
            run(async () => {
              applied.current = Object.fromEntries(Object.entries(queueFilters).filter(([,value])=>value.trim()).map(([key,value])=>[key,value.trim()]));
              setDetail(null);
              selected.current=null;
              await refresh(session);
            });
          }}>
            <label>Filter by booking reference <input value={queueFilters.bookingRef} onChange={e=>setQueueFilters({...queueFilters,bookingRef:e.target.value})} maxLength={64}/></label>
            {!isRequester && <>
            <label>View <select value={queueFilters.view} onChange={e=>setQueueFilters({...queueFilters,view:e.target.value})}>
              <option value="">Default</option><option value="triage">Unassigned queue</option><option value="mine">My queue</option>
              <option value="escalations">Escalations</option><option value="all">All tickets</option>
            </select></label>
            <label>Region queue <select value={queueFilters.queue} onChange={e=>setQueueFilters({...queueFilters,queue:e.target.value})}>
              <option value="">All regions</option><option value="MEA_OPS">MEA Ops</option><option value="EU_OPS">EU Ops</option>
            </select></label>
            <label>Filter by intent <select value={queueFilters.intent} onChange={e=>setQueueFilters({...queueFilters,intent:e.target.value})}>
              <option value="">All intents</option>{[...new Set(INTENTS.map(i=>i.split('::')[0])),...INTENTS].map(i=><option key={i}>{i}</option>)}
            </select></label>
            </>}
            <button disabled={busy}>Apply filters</button>
          </form>
          {busy && <p role="status" className="notice">Loading live data…</p>}
          {tickets.length > 0 && <div className="controls" aria-label="Queue results">
            <span aria-live="polite">{tickets.length.toLocaleString('en-US')} of {total.toLocaleString('en-US')} tickets loaded</span>
            {nextOffset !== null && <button disabled={busy} onClick={loadMore}>Load more tickets</button>}
          </div>}
          {tickets.length > PAGE_SIZE && <div className="controls" aria-label="Queue pages">
            <button disabled={busy || page === 0} onClick={() => setPage(page - 1)}>Previous page</button>
            <span>{page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, tickets.length)} of {tickets.length} loaded</span>
            <button disabled={busy || (page + 1) * PAGE_SIZE >= tickets.length} onClick={() => setPage(page + 1)}>Next page</button>
          </div>}
          {!tickets.length && !busy ? <p className="notice">No tickets in this queue.</p> : <table><thead><tr><th>Ticket</th><th>Booking</th><th>Status</th></tr></thead>
            <tbody>{tickets.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(ticket => <tr key={ticket.id}>
              <td><button className="ticket" aria-pressed={ticket.id === selected.current} disabled={busy} onClick={() => openDetail(ticket.id)}><strong>{ticket.title}</strong><span>#{ticket.id} · {ticket.agency.code}</span></button></td>
              <td className="mono">{ticket.bookingRef}</td><td><span className="status">{display(ticket.status)}</span></td>
            </tr>)}</tbody></table>}
        </section>
        <aside aria-label="Live ticket detail">{detail ? <>
          <p className="mono">{detail.bookingRef} · #{detail.id}</p><h2>{detail.title}</h2>
          <p>{detail.assignee?.name ?? 'Unassigned'} · {display(detail.queue)}</p>
          <p>{detail.intent.code} · {display(detail.intent.source)}</p>
          <p className={detail.sla.state === 'AT_RISK' || detail.sla.state === 'BREACHED' ? 'risk' : undefined}>
            <strong>{display(detail.sla.state)}</strong>{detail.sla.slackMinutes != null ? ' · ' + detail.sla.slackMinutes + ' min slack' : ''}
          </p>
          {detail.routing && <p>Routing: {detail.routing.ruleId} · {detail.routing.reason}</p>}
          <h3>Linked contacts</h3>
          {detail.linked.length ? <ul>{detail.linked.map(t => <li key={t.id}><button disabled={busy} onClick={() => openDetail(t.id)}>#{t.id} · {t.title}</button></li>)}</ul> : <p>No linked contacts.</p>}
          {!isRequester && <section className="operations" aria-label="Linked-history digest">
            <h3>Case digest</h3>
            <button disabled={busy} onClick={() => run(async () => { setDigest(await apiClient(session).digest(detail.id)); })}>Load case digest</button>
            {digest?.ticketId === detail.id && <ul>{digest.bullets.map((line,index) => <li key={index}>{line}</li>)}</ul>}
          </section>}
          <h3>Timeline</h3>
          {detail.timeline.length ? <ul aria-live="polite">{detail.timeline.map(e => <li key={e.id}>{e.message}</li>)}</ul> : <p>No events yet.</p>}
          {detail.comments.length > 0 && <section><h3>Comments</h3><ul>{detail.comments.map(c => <li key={c.id}>{c.internal ? 'Internal: ' : ''}{c.body}</li>)}</ul></section>}
          {can(role,'comment:public') && <form className="live-form" key={detail.id + '-comment'} onSubmit={event =>
            submitDetail(event, (api, fields) => api.comment(detail.id, {
              body: fields.get('body').trim(), internal: fields.get('visibility') === 'INTERNAL',
            }))}>
            <label>Comment<textarea name="body" required maxLength={5000}/></label>
            {can(role,'comment:internal') && <label>Comment visibility<select name="visibility">
              <option value="PUBLIC">Requester can see</option><option value="INTERNAL">Internal note</option>
            </select></label>}
            <button disabled={busy}>Save comment</button>
          </form>}
          {(detail.envelopes.length > 0 || can(role,'envelope:write')) && <section className="envelopes"><h3>Side conversations</h3>
            {detail.envelopes.map(e => <section key={e.id} className="envelope"><h4>{e.subject}</h4><p>{display(e.kind)}</p>
              <ul>{e.participants.map(p => <li key={p.role + p.email}>{p.role}: {p.email}{p.pinned ? ' (pinned)' : ''}</li>)}</ul>
              <ul>{e.messages.map(m => <li key={m.id}>{m.body}<small>Recipients: {m.deliveredTo.join(', ')}</small></li>)}</ul>
              {can(role,'envelope:write') && <form className="live-form" onSubmit={event =>
                submitDetail(event, (api, fields) => api.replyEnvelope(e.id, { body: fields.get('body').trim() }))}>
                <label>Reply in {display(e.kind).toLowerCase()} thread<textarea name="body" required maxLength={5000}/></label>
                <button disabled={busy}>Log reply</button>
              </form>}
            </section>)}
            {can(role,'envelope:write') && <details key={detail.id + '-conversation'}><summary>Open a side conversation</summary>
              <p>Demo only. Replies are logged for the pinned recipients; no email is sent.</p>
              <form className="live-form" onSubmit={event => submitDetail(event, (api, fields) => api.openEnvelope(detail.id, {
                kind: fields.get('kind'), subject: fields.get('subject').trim(), to: emails(fields.get('to')),
                cc: emails(fields.get('cc')), body: fields.get('body').trim(),
              }))}>
                <label>Recipient type<select name="kind"><option value="SUPPLIER">Supplier</option><option value="AGENCY">Agency</option></select></label>
                <label>To (comma-separated)<input name="to" type="email" multiple required /></label>
                <label>CC (comma-separated)<input name="cc" type="email" multiple /></label>
                <label>Subject<input name="subject" required maxLength={200}/></label>
                <label>First message<textarea name="body" required maxLength={5000}/></label>
                <button disabled={busy}>Log conversation</button>
              </form>
            </details>}
          </section>}
          {can(role,'ticket:status') && GENERIC_TARGETS.some(status => canTransition(detail.status,status)) &&
            <form className="operations" key={detail.id + '-' + detail.status} onSubmit={event =>
              submitDetail(event, (api, fields) => api.setStatus(detail.id, {
                to: fields.get('status'), expectedVersion: detail.version,
              }), { refreshQueue: true })}>
              <label>Change status<select name="status">
                {GENERIC_TARGETS.filter(status => canTransition(detail.status,status)).map(status =>
                  <option key={status} value={status}>{display(status)}</option>)}
              </select></label><button disabled={busy}>Save status</button>
            </form>}
          {can(role,'ticket:assign') && <section className="operations" aria-label="Ownership">
            <h3>Ownership</h3>
            <label>Assignee <select aria-label="Assignee" value={targetAssignee} onChange={e => setTargetAssignee(e.target.value)} disabled={busy}>
              <option value="">Unassigned</option>
              {detail.assignee && !agents.some(agent => agent.id === detail.assignee.id) && <option value={detail.assignee.id}>{detail.assignee.name}</option>}
              {agents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}{agent.onShift ? '' : ' (off shift)'}</option>)}
            </select></label>
            <button disabled={busy || (detail.assignee?.id ?? '') === targetAssignee} onClick={() => perform('assign')}>Save assignment</button>
            {role === 'AGENT' && <><label>Transfer queue <select value={targetQueue} onChange={e => setTargetQueue(e.target.value)} disabled={busy}>
              {QUEUES.filter(queue => queue !== 'ESCALATIONS' || detail.queue === 'ESCALATIONS').map(queue => <option key={queue} value={queue}>{display(queue)}</option>)}
            </select></label><button disabled={busy || !targetQueue || targetQueue === detail.queue} onClick={() => perform('transfer')}>Transfer ticket</button></>}
          </section>}
          {can(role,'ticket:intent') && <section className="operations" aria-label="Intent override">
            <h3>Intent</h3><label>Override intent <select value={targetIntent} onChange={e => setTargetIntent(e.target.value)} disabled={busy}>
              {INTENTS.map(intent => <option key={intent}>{intent}</option>)}
            </select></label><button disabled={busy || !targetIntent || targetIntent === detail.intent.code} onClick={() => perform('intent')}>Save intent</button>
          </section>}
          <div className="controls">
            {canEscalate && <button className="primary" disabled={busy} onClick={() => perform('escalate')}>Escalate</button>}
            {canClaim && <button className="primary" disabled={busy} onClick={() => perform('claim')}>Claim ticket</button>}
          </div>
        </> : <p className="notice">Select a ticket to view details.</p>}</aside>
      </div>
    </>}
  </main>;
}
