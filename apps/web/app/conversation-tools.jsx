'use client';
import { useState } from 'react';
import { describeApiError, supplierTokenPath } from '../api-client.mjs';

export function ConversationIntent({ currentIntent, load, apply, onApplied }) {
  const [state, setState] = useState({});
  const [busy, setBusy] = useState(false);
  const proposal = state.currentIntent === currentIntent ? state.proposal : null;
  async function suggest() {
    setBusy(true); setState({ loading: true });
    try { setState({ currentIntent, proposal: await load() }); }
    catch (error) { setState({ error: describeApiError(error, 'Could not suggest an intent.') }); }
    finally { setBusy(false); }
  }
  async function useIntent() {
    if (!proposal?.changed || busy) return;
    setBusy(true);
    try { const ticket = await apply(proposal.code); onApplied(ticket); setState({ saved: true }); }
    catch (error) { setState({ currentIntent, proposal, error: describeApiError(error, 'Could not update the intent.') }); }
    finally { setBusy(false); }
  }
  return <div className="conversation-intent">
    <button type="button" onClick={suggest} disabled={busy}>Suggest intent from conversation</button>
    {state.loading && <p role="status">Checking the conversation…</p>}
    {state.error && <p role="alert">{state.error}</p>}
    {state.saved && <p role="status">Intent updated.</p>}
    {proposal && (proposal.changed ? <div>
      <p role="status"><strong>{proposal.code}</strong> · {Math.round(proposal.confidence * 100)}% confidence</p>
      <p>{proposal.explanation}</p>
      <button type="button" disabled={busy} onClick={useIntent}>Use this intent</button>
    </div> : <p role="status">The current intent still fits</p>)}
  </div>;
}

export function SupplierLinksPanel({ load }) {
  const [state, setState] = useState({});
  async function showLinks() {
    setState({ loading: true });
    try { setState({ result: await load() }); }
    catch (error) { setState({ error: describeApiError(error, 'Could not get supplier links.') }); }
  }
  return <div className="supplier-links">
    <button type="button" disabled={state.loading} onClick={showLinks}>Get supplier reply links</button>
    {state.loading && <p role="status">Loading supplier links…</p>}
    {state.error && <p role="alert">{state.error}</p>}
    {state.result?.links.length === 0 && <p>No pinned supplier recipients.</p>}
    {state.result?.links.length > 0 && <><p>Each link grants access to this thread only. Share it only with the named recipient.</p>
      <ul>{state.result.links.map(entry => {
        const href = supplierTokenPath(entry.token);
        return href ? <li key={entry.role + entry.email}><a href={href} target="_blank" rel="noopener noreferrer">{entry.role}: {entry.email}</a></li> : null;
      })}</ul></>}
  </div>;
}
