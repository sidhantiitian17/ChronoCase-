'use client';
import { useState, useRef } from 'react';
import { FIXTURE, can, canTransition } from '@chronocase/shared';
import { apiClient } from '../api-client.mjs';

function viewFor(role) {
  return role === 'REQUESTER' ? 'mine' : role === 'ESCALATION_MANAGER' ? 'escalations' : 'all';
}
function display(value) { return value?.replaceAll('_', ' ') ?? '—'; }

export default function LiveWorkbench({ onFixture }) {
  const [session, setSession] = useState(null);
  const [actor, setActor] = useState('elena');
  const [tickets, setTickets] = useState([]);
  const [detail, setDetail] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [draft, setDraft] = useState({ bookingRef: '', title: '', description: '', lcd: '', checkIn: '' });
  const selected = useRef(null);
  const running = useRef(false);

  async function run(work) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    try { await work(); }
    catch (e) {
      if (e.status === 401) { setSession(null); setTickets([]); setDetail(null); selected.current = null; }
      setError(e.message || 'The live request failed.');
    } finally { running.current = false; setBusy(false); }
  }

  async function refresh(current) {
    const api = apiClient(current);
    const list = await api.list(viewFor(current.user.role));
    setTickets(list.items);
    return api;
  }

  const role = session?.user.role;
  const isRequester = role === 'REQUESTER';
  const canEscalate = can(role, 'ticket:escalate') && canTransition(detail?.status, 'ESCALATED');
  const canClaim = can(role, 'ticket:claim') && detail?.status === 'ESCALATED' && !detail.assignee;
  const submitTicket = (event) => {
    event.preventDefault();
    run(async () => {
      const payload = { bookingRef: draft.bookingRef.trim(), title: draft.title.trim(), description: draft.description.trim(),
        priority: 'NORMAL', ...(draft.lcd ? { lcd: new Date(draft.lcd).toISOString() } : {}),
        ...(draft.checkIn ? { checkIn: new Date(draft.checkIn).toISOString() } : {}) };
      const ticket = await apiClient(session).create(payload);
      selected.current = ticket.id;
      setDetail(ticket);
      setDraft({ bookingRef: '', title: '', description: '', lcd: '', checkIn: '' });
      await refresh(session);
    });
  };

  function perform(action) {
    run(async () => {
      const api = apiClient(session);
      const result = action === 'escalate' ? await api.escalate(detail.id) : await api.claim(detail.id);
      selected.current = result.id;
      setDetail(result);
      await refresh(session);
    });
  }

  return <main>
    <header><div className="brand"><span className="mark" aria-hidden="true">C</span>ChronoCase</div>
      <nav className="controls" aria-label="Workbench controls">
        <button disabled={busy} onClick={onFixture}>Synthetic fixture</button>
        {session && <button disabled={busy} onClick={() => { setSession(null); setTickets([]); setDetail(null); selected.current = null; setError(''); }}>Sign out of demo</button>}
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
        await refresh(found);
        setSession(found);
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
        <label>Title<input required value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })} maxLength={200}/></label>
        <label>Description<textarea value={draft.description} onChange={e => setDraft({ ...draft, description: e.target.value })} maxLength={5000}/></label>
        <label>Check-in (local time)<input type="datetime-local" value={draft.checkIn} onChange={e => setDraft({ ...draft, checkIn: e.target.value })}/></label>
        <label>Cancellation deadline (local time)<input type="datetime-local" value={draft.lcd} onChange={e => setDraft({ ...draft, lcd: e.target.value })}/></label>
        <button className="primary" disabled={busy}>Create ticket</button>
      </form>}
      <div className="split">
        <section className="queue" aria-label="Live queue">
          <div className="section-title"><h2>Tickets</h2><button disabled={busy} onClick={() => run(async () => {
            const api = await refresh(session);
            if (selected.current != null) setDetail(await api.detail(selected.current));
          })}>Refresh</button></div>
          {busy && <p role="status" className="notice">Loading live data…</p>}
          {!tickets.length && !busy ? <p className="notice">No tickets in this queue.</p> : <table><thead><tr><th>Ticket</th><th>Booking</th><th>Status</th></tr></thead>
            <tbody>{tickets.map(ticket => <tr key={ticket.id}>
              <td><button className="ticket" aria-pressed={ticket.id === selected.current} disabled={busy} onClick={() => run(async () => {
                setDetail(null); selected.current = null;
                const found = await apiClient(session).detail(ticket.id);
                selected.current = found.id; setDetail(found);
              })}><strong>{ticket.title}</strong><span>#{ticket.id} · {ticket.agency.code}</span></button></td>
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
          {detail.linked.length ? <ul>{detail.linked.map(t => <li key={t.id}>#{t.id} · {t.title}</li>)}</ul> : <p>No linked contacts.</p>}
          <h3>Timeline</h3>
          {detail.timeline.length ? <ul aria-live="polite">{detail.timeline.map(e => <li key={e.id}>{e.message}</li>)}</ul> : <p>No events yet.</p>}
          {detail.comments.length > 0 && <section><h3>Comments</h3><ul>{detail.comments.map(c => <li key={c.id}>{c.internal ? 'Internal: ' : ''}{c.body}</li>)}</ul></section>}
          {detail.envelopes.length > 0 && <section className="envelopes"><h3>Side conversations</h3>
            {detail.envelopes.map(e => <section key={e.id} className="envelope"><h4>{e.subject}</h4><p>{display(e.kind)}</p>
              <ul>{e.participants.map(p => <li key={p.role + p.email}>{p.role}: {p.email}{p.pinned ? ' (pinned)' : ''}</li>)}</ul>
              <ul>{e.messages.map(m => <li key={m.id}>{m.body}<small>Recipients: {m.deliveredTo.join(', ')}</small></li>)}</ul>
            </section>)}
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
