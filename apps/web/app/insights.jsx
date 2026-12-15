'use client';
import { useEffect, useState } from 'react';
import { can } from '@chronocase/shared';
import { apiClient } from '../api-client.mjs';

export default function Insights({ session, onBack, onTicket }) {
  const [state, setState] = useState({ loading: true });
  const [download, setDownload] = useState('');
  const [downloading, setDownloading] = useState(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let active = true;
    const api = apiClient(session);
    async function load() {
      setState({ loading: true });
      const [themes, health] = await Promise.allSettled([api.themes({ limit: 8 }), api.health()]);
      if (!active) return;
      setState({
        loading: false,
        ...(themes.status === 'fulfilled' ? { data: themes.value } : { error: themes.reason?.message ?? 'Insights unavailable.' }),
        ...(health.status === 'fulfilled' && { engine: health.value.embedder }),
      });
    }
    load();
    return () => { active = false; };
  }, [session, reload]);

  async function exportCsv() {
    if (downloading) return;
    setDownloading(true);
    setDownload('');
    try {
      const response = await apiClient(session).exportCsv();
      const blob = await response.blob();
      const href = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = href;
      link.download = 'chronocase-tickets.csv';
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(href), 1000);
      setDownload('CSV ready: ' + new Intl.NumberFormat('en', { notation: 'compact' }).format(blob.size) + ' bytes.');
    } catch (error) {
      setDownload(error.message || 'Export failed.');
    } finally { setDownloading(false); }
  }

  const themes = state.data?.themes ?? [];
  return <main>
    <header><div className="brand"><span className="mark" aria-hidden="true">C</span>ChronoCase</div>
      <button onClick={onBack}>Back to queue</button></header>
    <section className="intro"><p className="fixture">Live API integration · Ops lead</p><h1>Weekly insights</h1>
      <p>Find repeat problems and open the tickets behind them.</p>
    </section>
    <section className="queue" aria-label="Weekly themes">
      <div className="section-title"><h2>Top themes</h2>
        <div className="controls">
          <button onClick={() => setReload(n => n + 1)} disabled={state.loading}>Refresh insights</button>
          {can(session.user.role,'export:read') && <button className="primary" disabled={downloading} onClick={exportCsv}>
            {downloading ? 'Preparing CSV…' : 'Export CSV'}
          </button>}
        </div>
      </div>
      {download && <p className="notice" role="status">{download}</p>}
      {state.engine && <p className="notice">
        Similarity engine: <strong>{state.engine.name}</strong>
        {state.engine.name === 'hash-ngram' && ' (fallback, not FastEmbed)'}
      </p>}
      {state.loading ? <p className="notice" role="status">Loading weekly themes…</p>
        : state.error ? <p className="notice risk" role="alert">{state.error}</p>
        : !themes.length ? <p className="notice">No themes for this week.</p>
        : <><p className="notice">{state.data.weekStart.slice(0,10)} to {state.data.weekEnd.slice(0,10)} · {state.data.total} tickets analyzed</p>
          <div className="themes">{themes.map(theme => <article key={theme.key} className="theme">
            <div><h3>{theme.label}</h3><p>{theme.intent}</p></div>
            <div><strong>{theme.count}</strong> this week · {theme.lastWeek} last week
              <p>{theme.wow == null ? 'New this week' : (theme.wow > 0 ? '+' : '') + theme.wow + '% week over week'}</p>
              {theme.bug && <p>Suggested bug: {theme.bug.id} · {theme.bug.title}</p>}
            </div>
            <ul aria-label={theme.label + ' example tickets'}>{theme.examples.map(ticket => <li key={ticket.id}>
              <button className="ticket" onClick={() => onTicket(ticket.id)}>#{ticket.id} · {ticket.title}</button>
            </li>)}</ul>
          </article>)}</div>
        </>}
    </section>
  </main>;
}
