'use client';
import { useEffect, useState } from 'react';
import { apiClient } from '../../../api-client.mjs';

const api = apiClient();
const formatDate = value => new Date(value).toLocaleString();
const expired = error => error?.status === 404;

export default function SupplierThreadView({ token }) {
  const [state, setState] = useState({ loading: true }), [retry, setRetry] = useState(0);
  const [body, setBody] = useState(''), [sending, setSending] = useState(false), [feedback, setFeedback] = useState(null);
  useEffect(() => {
    let current = true;
    setState({ loading: true });
    api.supplierThread(token).then(thread => { if (current) setState({ thread }); },
      error => { if (current) setState({ error }); });
    return () => { current = false; };
  }, [token,retry]);
  const thread = state.thread;
  async function send(event) {
    event.preventDefault();
    if (!thread?.canReply || sending || !body.trim()) return;
    setSending(true); setFeedback(null);
    try {
      const updated = await api.supplierReply(token, { body });
      setState({ thread: updated }); setBody(''); setFeedback({ sent: true });
    } catch (error) {
      if (expired(error)) setState({ error });
      else if ([403, 409].includes(error?.status)) {
        setState({ thread: { ...thread, canReply: false } });
        setFeedback({ error: 'Replies are no longer available on this thread.' });
      } else if (error?.status === 429) setFeedback({ error: 'Too many replies. Try again shortly.' });
      else setFeedback({ error: 'Could not send your reply. Your draft is still here.' });
    } finally { setSending(false); }
  }
  return <main className="supplier-portal" aria-label="Supplier conversation">
    <header><div className="supplier-kicker">ChronoCase · Supplier conversation</div>
      <h1>{thread?.subject ?? 'Supplier conversation'}</h1>
      {thread && <p>Booking {thread.bookingRef} · Link expires {formatDate(thread.expiresAt)}</p>}
    </header>
    {state.loading && <p role="status">Loading conversation…</p>}
    {state.error && (expired(state.error) ? <section className="supplier-card">
      <h2>This link is not valid or has expired</h2><p>Ask the operations team for a new link.</p>
    </section> : <section className="supplier-card"><p role="alert">Could not load this conversation.</p>
      <button type="button" onClick={() => setRetry(value => value + 1)}>Try again</button></section>)}
    {thread && <>
      <section className="supplier-card" aria-label="Recipients"><h2>Pinned recipients</h2>
        <p>Viewing as {thread.you.email} ({thread.you.role}).</p>
        {thread.recipients.length ? <ul>{thread.recipients.map(p => <li key={p.role + p.email}>{p.role}: {p.email}</li>)}</ul>
          : <p>No pinned recipients.</p>}
      </section>
      <section className="supplier-card" aria-label="Messages"><h2>Messages</h2>
        {thread.messages.length ? <ol className="supplier-messages">{thread.messages.map(m => <li key={m.id}>
          <strong>{m.fromYou ? 'You' : m.from}</strong> <time dateTime={m.at}>{formatDate(m.at)}</time>
          <p>{m.body}</p>
        </li>)}</ol> : <p>No messages yet.</p>}
        {thread.canReply ? <form className="live-form" onSubmit={send}>
          <label>Your reply<textarea value={body} onChange={event => setBody(event.target.value)} rows={4} required maxLength={5000} disabled={sending}/></label>
          <button disabled={sending || !body.trim()}>{sending ? 'Sending…' : 'Send reply'}</button>
        </form> : <p>This conversation is read-only.</p>}
        {feedback?.error && <p role="alert">{feedback.error}</p>}
        {feedback?.sent && <p role="status">Reply sent.</p>}
      </section>
    </>}
  </main>;
}
