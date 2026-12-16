'use client';
import { useEffect, useRef, useState } from 'react';
import { apiClient, describeApiError } from '../api-client.mjs';

const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const utc = value => value ? new Date(value + 'Z').toISOString() : '';
const prettyClock = value => new Intl.DateTimeFormat('en-GB', {
  timeZone:'UTC', dateStyle:'medium', timeStyle:'short',
}).format(new Date(value)) + ' UTC';

export default function CalendarDrawer({ session, onClose, onChange }) {
  const drawer = useRef(null);
  const [snapshot, setSnapshot] = useState(null);
  const [region, setRegion] = useState('');
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);

  useEffect(() => {
    const dialog = drawer.current;
    dialog.showModal();
    return () => { if (dialog.open) dialog.close(); };
  }, []);

  useEffect(() => {
    let active = true;
    setBusy(true); setError('');
    apiClient(session).calendar().then(result => {
      if (!active) return;
      setSnapshot(result);
      setRegion(current => result.calendars[current] ? current : (Object.keys(result.calendars)[0] ?? ''));
    }, failure => { if (active) setError(describeApiError(failure, 'Calendar is unavailable.')); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [session, reload]);

  // Older demo APIs had no controls field and enabled writes whenever the clock was frozen.
  const canSimulate = Boolean(snapshot?.frozen && (snapshot.controls?.enabled ?? true));

  async function change(mutation, form) {
    if (busy || !canSimulate) return;
    setBusy(true); setError('');
    try {
      setSnapshot(await mutation(apiClient(session)));
      form?.reset();
      onChange();
    } catch (failure) {
      setError(describeApiError(failure, 'Could not update the simulation.'));
    } finally { setBusy(false); }
  }

  const calendar = snapshot?.calendars[region];
  return <dialog ref={drawer} className="calendar-drawer" aria-labelledby="calendar-title"
    onClose={onClose} onCancel={event => { if (busy) event.preventDefault(); }}>
    <header>
      <div><p className="workspace-context">SLA simulation</p><h2 id="calendar-title">Regional calendar</h2></div>
      <button autoFocus disabled={busy && Boolean(snapshot)} onClick={() => drawer.current.close()} aria-label="Close calendar">Close</button>
    </header>
    <div className="calendar-body">
      {busy && <p role="status">Loading calendar…</p>}
      {error && <div className="notice risk"><p role="alert">{error}</p><button disabled={busy} onClick={() => setReload(n => n + 1)}>Reload calendar</button></div>}
      {snapshot && <>
        <section className="calendar-clock" aria-label="Simulation clock">
          <div><span>{snapshot.frozen ? 'Frozen demo clock' : 'Server time'}</span><strong>{prettyClock(snapshot.now)}</strong></div>
          {canSimulate && <div className="controls">
            <button disabled={busy} onClick={() => change(api=>api.advanceClock({ advanceMinutes:30 }))}>+30 min</button>
            <button disabled={busy} onClick={() => change(api=>api.advanceClock({ advanceMinutes:120 }))}>+2 hours</button>
          </div>}
        </section>
        {canSimulate && <p>Advancing the demo clock recalculates SLA and may auto-escalate open tickets.</p>}
        {snapshot.frozen && !canSimulate && <p>Simulation is disabled. The regional calendar is read-only.</p>}
        {snapshot.sweep && <p role="status" className="calendar-result">Checked {snapshot.sweep.checked.toLocaleString('en-US')} tickets; {snapshot.sweep.slaChanged.length} SLA changes, {snapshot.sweep.autoEscalated.length} escalations.</p>}
        <label>Region<select aria-label="Calendar region" value={region} onChange={e => setRegion(e.target.value)}>
          {Object.entries(snapshot.calendars).map(([id, value]) => <option key={id} value={id}>{value.name}</option>)}
        </select></label>
        {calendar ? <section className="operations" aria-label="Regional closures">
          <h3>Closures and holidays</h3>
          <p>Weekend: {calendar.weekendDays.map(day=>weekday[day] ?? day).join(', ') || 'None configured'}</p>
          {calendar.holidays.length ? <ul className="calendar-holidays">{calendar.holidays.map(holiday =>
            <li key={holiday.date + holiday.name}><time dateTime={holiday.date}>{holiday.date}</time><span>{holiday.name}{holiday.provisional ? ' (provisional)' : ''}</span></li>
          )}</ul> : <p>No named holidays are configured.</p>}
          {snapshot.outages.filter(outage=>outage.region===region).map(outage => <p key={outage.id}>
            {outage.name}: {prettyClock(outage.start)} to {prettyClock(outage.end)}
          </p>)}
        </section> : <p>No calendar configured for this region.</p>}
        {canSimulate && region && <details className="calendar-outage">
          <summary>Simulate a desk outage</summary>
          <form className="live-form" onSubmit={event => {
            event.preventDefault(); const form = event.currentTarget; const fields = new FormData(form);
            change(api=>api.addOutage({region,name:fields.get('name').trim(),start:utc(fields.get('start')),end:utc(fields.get('end'))}),form);
          }}>
            <label>Outage name<input name="name" required maxLength={120}/></label>
            <label>Starts (UTC)<input name="start" type="datetime-local" required /></label>
            <label>Ends (UTC)<input name="end" type="datetime-local" required /></label>
            <button className="primary" disabled={busy}>Add simulated outage</button>
          </form>
        </details>}
      </>}
    </div>
  </dialog>;
}
