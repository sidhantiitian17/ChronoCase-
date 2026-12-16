'use client';
import Brand from "./brand.jsx";
import { useEffect, useState } from 'react';
import LiveWorkbench from './live.jsx';
import { bookingRef, personas, initial, visible, related, create, change, getEnvelopes, transfer, recordPreview, fixtureTransferDestination, fixtureQueueName } from '../fixture.mjs';

const key = 'chronocase-fixture-v1';
export default function Workbench() {
  const [mode, setMode] = useState('fixture');
  return mode === 'live' ? <LiveWorkbench onFixture={() => setMode('fixture')} /> : <FixtureWorkbench onLive={() => setMode('live')} />;
}

function FixtureWorkbench({ onLive }) {
  const [role, setRole] = useState('elena');
  const [ticketId, setTicketId] = useState(null);
  const [tickets, setTickets] = useState(null);
  const [error, setError] = useState(false);
  const [drafts, setDrafts] = useState({});
  useEffect(() => {
    try {
      const stored = localStorage.getItem(key);
      const data = stored ? JSON.parse(stored) : initial;
      if (!Array.isArray(data)) throw new Error('Invalid fixture state');
      setTickets(data);
    } catch { setError(true); }
  }, []);
  function update(data) {
    try {
      localStorage.setItem(key, JSON.stringify(data));
      setTickets(data);
      setError(false);
    } catch { setError(true); }
  }
  const actor = personas[role];
  const rows = visible(tickets ?? [], actor);
  const selected = rows.find(t => t.id === ticketId);
  return <main id="main-content" tabIndex={-1}>
    <header><Brand />
      <div className="controls"><button onClick={onLive}>Live API</button><label>Demo role <select value={role} onChange={e => { setRole(e.target.value); setTicketId(null); }}>
        {Object.entries(personas).map(([id, p]) => <option key={id} value={id}>{p.name}</option>)}
      </select></label></div></header>
    <section className="intro"><p className="fixture">Synthetic fixture · No API connection</p>
      <h1>{actor.role === 'manager' ? 'Escalation queue' : actor.role === 'requester' ? 'My tickets' : 'Operations queue'}</h1>
      <p>Review booking history, cancellation risk and case ownership.</p></section>
    <div className="split"><section className="queue" aria-label="Queue">
      <div className="section-title"><h2>Tickets</h2>
        {actor.role === 'requester' && actor.agency === 'DXB' && tickets && !tickets.some(t => t.id === '77419') &&
          <button className="primary" onClick={() => { update(create(tickets, actor)); setTicketId('77419'); }}>Create refund ticket</button>}
      </div>
      {error ? <div className="notice" role="alert">Could not load local demo data. <button onClick={() => update(initial)}>Reset fixture</button></div>
        : !tickets ? <p className="notice" role="status">Loading tickets…</p>
        : !rows.length ? <p className="notice">No tickets in this queue.</p>
        : <table><caption className="sr-only">Synthetic demo tickets</caption><thead><tr><th>Ticket</th><th>Booking</th><th>Status</th></tr></thead><tbody>
          {rows.map(t => <tr key={t.id}><td><button className="ticket" aria-pressed={t.id === ticketId} onClick={() => setTicketId(t.id)}>
            <strong>{t.subject}</strong><span>#{t.id} · {t.agency}</span></button></td><td className="mono">{t.bookingRef}</td>
            <td><span className={t.status === 'ESCALATED' ? 'status hot' : 'status'}>{t.status}</span></td></tr>)}
        </tbody></table>}
    </section>
    <aside aria-label="Ticket detail">
      {!selected ? <p className="notice">Select a ticket to view its booking and timeline.</p> : <>
        <p className="mono">{selected.bookingRef} · #{selected.id}</p><h2>{selected.subject}</h2>
        <p>{selected.intent} · {selected.assignee ?? 'Unassigned'}{selected.queue ? ' · ' + fixtureQueueName(selected.queue) : ''}</p>
        {selected.slackMinutes != null && <p className="risk"><strong>At risk</strong> · {selected.slackMinutes} min remaining after reserves</p>}
        <h3>Linked contacts</h3>
        <ul>{related(rows, selected).map(t => <li key={t.id}>#{t.id} · {t.subject}</li>)}</ul>
        {actor.role !== 'requester' && selected.internal && <p className="internal">Internal note: {selected.internal}</p>}
        {getEnvelopes(selected, actor).length > 0 && <section className="envelopes" aria-label="Side conversations">
          <h3>Side conversations</h3>
          <p>Recipients belong to each conversation, not the ticket queue.</p>
          {getEnvelopes(selected, actor).map(e => <section key={e.id} aria-label={e.audience + ' conversation'} className="envelope">
            <h4>{e.audience} conversation</h4>
            <dl><dt>To</dt><dd>{e.to.join(', ')}</dd><dt>Cc</dt><dd>{e.cc.join(', ') || 'None'}</dd></dl>
            <ul aria-live="polite">{e.messages.map((m, index) => <li key={index}>
              {m.body}<small>Preview recipients: {m.deliveredToList.join(', ')}</small>
            </li>)}</ul>
            {actor.role === 'agent' && <form onSubmit={event => {
              event.preventDefault();
              const message = (drafts[e.id] ?? '').trim();
              if (!message) return;
              update(recordPreview(tickets, selected.id, actor, e.id, message));
              setDrafts(previous => ({ ...previous, [e.id]: '' }));
            }}>
              <label htmlFor={e.id}>{e.audience} message preview</label>
              <textarea id={e.id} value={drafts[e.id] ?? ''} onChange={event => setDrafts(previous => ({ ...previous, [e.id]: event.target.value }))} maxLength={1000} rows={2} />
              <button disabled={!(drafts[e.id] ?? '').trim()}>Record preview</button>
            </form>}
          </section>)}
          {fixtureTransferDestination(selected, actor) &&
            <button className="primary" onClick={() => update(transfer(tickets, selected.id, actor))}>Transfer to {fixtureTransferDestination(selected, actor).label}</button>}
        </section>}
        <h3>Timeline</h3><ul aria-live="polite">{selected.events.map(event => <li key={event}>{event}</li>)}</ul>
        {actor.role === 'agent' && ['OPEN','PENDING'].includes(selected.status) &&
          <button className="primary" onClick={() => update(change(tickets, selected.id, actor, 'escalate'))}>Escalate</button>}
        {actor.role === 'manager' && selected.status === 'ESCALATED' && !selected.assignee &&
          <button className="primary" onClick={() => update(change(tickets, selected.id, actor, 'claim'))}>Claim ticket</button>}
      </>}
    </aside></div>
    <footer>Fixture booking {bookingRef} · Browser-local state · No production data</footer>
  </main>;
}
