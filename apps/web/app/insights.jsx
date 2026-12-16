'use client';
import { useEffect, useState } from 'react';
import { can } from '@chronocase/shared';
import { apiClient, describeApiError } from '../api-client.mjs';
import Brand from './brand.jsx';
import { copy } from './branding.mjs';

export default function Insights({ session, onBack, onTicket, embedded = false }) {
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
        ...(themes.status === 'fulfilled' ? { data: themes.value } : { error: describeApiError(themes.reason, 'Insights unavailable.') }),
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
      setDownload(describeApiError(error, 'Export failed.'));
    } finally { setDownloading(false); }
  }

  const themes = state.data?.themes ?? [];
  return <div className={embedded ? 'insights-main' : 'workspace-main insights-main'}>
    {!embedded && <header className="workspace-masthead"><Brand />
      <button onClick={onBack}>Back to queue</button></header>}
    <section className="intro workspace-intro"><div><p className="workspace-context">Operations reporting</p><h1>{copy.insights}</h1>
      <p>Find repeat problems and open the tickets behind them.</p></div>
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
      {state.engine && <p className="notice engine-note">
        Similarity engine: <strong>{state.engine.name}</strong>
        {state.engine.name === 'hash-ngram' && ' (fallback, not FastEmbed)'}
      </p>}
      {state.loading ? <p className="notice" role="status">Loading weekly themes…</p>
        : state.error ? <div className="notice risk"><p role="alert">{state.error}</p><button onClick={() => setReload(n => n + 1)}>Retry insights</button></div>
        : !themes.length ? <p className="notice">No themes for this week.</p>
        : <><div className="insights-period"><strong>{state.data.total.toLocaleString('en-US')} tickets analyzed</strong>
          <span>{state.data.weekStart.slice(0,10)} to {state.data.weekEnd.slice(0,10)}</span></div>
          <div className="themes">{themes.map((theme,index) => <article key={theme.key} className="theme">
            <div className="theme-heading"><span className="theme-index" aria-hidden="true">{String(index+1).padStart(2,'0')}</span>
              <div><h3>{theme.label}</h3><p className="mono">{theme.intent}</p></div></div>
            <div className="theme-metrics">
              <p><strong>{theme.count}</strong> this week <span>· {theme.lastWeek} last week</span></p>
              <div className="theme-bars" aria-hidden="true">
                <span style={{width: (100*theme.count/Math.max(theme.count,theme.lastWeek,1)) + '%'}} />
                <span style={{width: (100*theme.lastWeek/Math.max(theme.count,theme.lastWeek,1)) + '%'}} />
              </div>
              <p><span data-trend={theme.trend} className="trend-badge">{theme.wow == null ? 'New this week' : (theme.wow > 0 ? '+' : '') + theme.wow + '% week over week'}</span></p>
              {theme.bug && <p>Suggested bug: {theme.bug.id} · {theme.bug.title}</p>}
            </div>
            <ul className="theme-examples" aria-label={theme.label + ' example tickets'}>{theme.examples.map(ticket => <li key={ticket.id}>
              <button className="ticket" onClick={() => onTicket(ticket.id)}>#{ticket.id} · {ticket.title}</button>
            </li>)}</ul>
          </article>)}</div>
        </>}
    </section>
  </div>;
}
