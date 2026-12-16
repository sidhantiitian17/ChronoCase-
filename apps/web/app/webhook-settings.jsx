'use client';
import { useEffect, useRef, useState } from 'react';
import { describeApiError } from '../api-client.mjs';

const events = ['ticket.created', 'ticket.updated'];
const empty = { url: '', events: events.slice() };
function EventPicker({ selected, onChange, disabled }) {
  return <fieldset disabled={disabled}><legend>Ticket events</legend>{events.map(event =>
    <label key={event}><input type="checkbox" checked={selected.includes(event)} onChange={e =>
      onChange(e.target.checked ? [...selected, event] : selected.filter(value => value !== event))} /> {event}</label>
  )}</fieldset>;
}

export default function WebhookSettings({ api }) {
  const [state, setState] = useState({ loading: true });
  const [draft, setDraft] = useState(empty);
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(null);
  const [secret, setSecret] = useState(null);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(null);
  const [history, setHistory] = useState(null);
  const [confirmRemoval, setConfirmRemoval] = useState(null);
  const [revision, setRevision] = useState(0);
  const historySequence = useRef(0);

  useEffect(() => {
    let active = true;
    api.listWebhooks().then(({ items }) => {
      if (active) setState({ items });
    }, cause => { if (active) setState({ error: describeApiError(cause,'The webhook list is unavailable.') }); });
    return () => { active = false; };
  }, [api,revision]);

  function retry() { setState({ loading: true }); setRevision(value => value + 1); }
  async function mutate(operation) {
    if (busy) return;
    setBusy(true); setNotice(''); setError('');
    try { await operation(); }
    catch (cause) { setError(describeApiError(cause,'The webhook change could not be saved.')); }
    finally { setBusy(false); }
  }
  async function openHistory(id) {
    const request = ++historySequence.current;
    setSelected(id); setHistory({ loading: true });
    try {
      const { items } = await api.webhookDeliveries(id);
      if (request === historySequence.current) setHistory({ items });
    } catch (cause) {
      if (request === historySequence.current) setHistory({ error: describeApiError(cause,'Delivery history is unavailable.') });
    }
  }
  function save(e) {
    e.preventDefault();
    mutate(async () => {
      if (editing) {
        await api.updateWebhook(editing, { events: draft.events });
        setNotice('Webhook events saved.');
      } else {
        const result = await api.createWebhook(draft);
        setSecret(result.secret);
        setNotice('Webhook created.');
      }
      setDraft(empty); setEditing(null); retry();
    });
  }

  return <section className="panel" aria-labelledby="webhooks-heading">
    <h2 id="webhooks-heading">Webhooks</h2>
    <p>Send signed ticket event notifications to an HTTPS endpoint you control.</p>
    {notice && <p className="notice" role="status">{notice}</p>}
    {error && <p className="notice risk" role="alert">{error}</p>}
    {secret && <div className="notice">
      <label>Signing secret (shown once)<input readOnly value={secret} autoComplete="off" spellCheck={false} /></label>
      <p>Save it securely before dismissing this message.</p>
      <button type="button" onClick={() => setSecret(null)}>Dismiss signing secret</button>
    </div>}
    <form className="live-form" onSubmit={save}>
      <label>Endpoint URL <input type="url" required value={draft.url} disabled={Boolean(editing)||busy}
        placeholder="https://your-server.example/webhook" onChange={e=>setDraft({ ...draft, url:e.target.value.trim() })} /></label>
      <EventPicker selected={draft.events} onChange={events=>setDraft({ ...draft, events })} disabled={busy}/>
      <button className="primary" disabled={busy || !draft.events.length || Boolean(secret&&!editing)}>{editing?'Save events':'Add webhook'}</button>
      {editing && <button type="button" onClick={()=>{setEditing(null);setDraft(empty);}}>Cancel editing</button>}
    </form>
    {state.loading && <p className="notice" role="status">Loading webhooks…</p>}
    {state.error && <div className="notice risk"><p role="alert">{state.error}</p><button type="button" onClick={retry}>Retry webhooks</button></div>}
    {state.items?.length === 0 && <p>No webhooks configured.</p>}
    {state.items?.map(hook => <article className="operations" key={hook.id}>
      <strong>{hook.url}</strong><p>{hook.active?'Active':'Paused'} · {hook.events.join(', ')}</p>
      <div className="controls">
        <button type="button" disabled={busy} onClick={()=>{setEditing(hook.id);setDraft({ url:hook.url, events:hook.events });}}>Edit events</button>
        <button type="button" disabled={busy} onClick={()=>mutate(async()=>{
          await api.updateWebhook(hook.id,{ active:!hook.active }); setNotice(hook.active?'Webhook paused.':'Webhook resumed.'); retry();
        })}>{hook.active?'Pause webhook':'Resume webhook'}</button>
        <button type="button" disabled={busy} onClick={()=>openHistory(hook.id)}>View deliveries</button>
        <button type="button" disabled={busy||!hook.active} onClick={()=>mutate(async()=>{
          const result = await api.testWebhook(hook.id);
          setNotice(result.status==='SUCCEEDED'?'Test ping delivered.':result.status==='FAILED'?'Test ping failed. See delivery history.':'Test ping pending.');
          await openHistory(hook.id);
        })}>Send test ping</button>
        <button type="button" disabled={busy} onClick={()=>setConfirmRemoval(hook.id)}>Remove webhook</button>
      </div>
      {confirmRemoval===hook.id && <div className="notice">
        <p>Remove this webhook? New ticket notifications will stop.</p>
        <button type="button" disabled={busy} onClick={()=>mutate(async()=>{
          await api.removeWebhook(hook.id);setConfirmRemoval(null);
          if(selected===hook.id){historySequence.current++;setSelected(null);setHistory(null);}
          if(editing===hook.id){setEditing(null);setDraft(empty);}
          setNotice('Webhook removed.');retry();
        })}>Confirm removal</button>{' '}
        <button type="button" disabled={busy} onClick={()=>setConfirmRemoval(null)}>Cancel removal</button>
      </div>}
      {selected===hook.id && history && <div aria-label="Webhook deliveries">
        <h3>Delivery history</h3>
        {history.loading && <p role="status">Loading deliveries…</p>}
        {history.error && <div><p role="alert">{history.error}</p><button type="button" onClick={()=>openHistory(hook.id)}>Retry deliveries</button></div>}
        {history.items?.length===0 && <p>No deliveries yet.</p>}
        {history.items?.length>0 && <ul>{history.items.map((row,index)=><li key={row.id??index}>
          <strong>{row.event}</strong>{' · '}{({SUCCEEDED:'Delivered',FAILED:'Failed',PENDING:'Pending'})[row.status]}
          {row.responseStatus!=null?' · HTTP '+row.responseStatus:''}
          {' · '}<time dateTime={row.createdAt}>{new Date(row.createdAt).toLocaleString()}</time>
        </li>)}</ul>}
      </div>}
    </article>)}
  </section>;
}
