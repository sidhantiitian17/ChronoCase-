const glyphs = {
  all: <><rect x="3" y="4" width="14" height="12" rx="2"/><path d="M3 9h14M8 4v12"/></>,
  triage: <><path d="M3 11l2-6h10l2 6v5H3z"/><path d="M3 11h5l1 2h2l1-2h5"/></>,
  mine: <><circle cx="10" cy="6" r="2.5"/><path d="M5 16c0-3 2-4.5 5-4.5s5 1.5 5 4.5"/></>,
  escalations: <><path d="M10 16V4m-4 4 4-4 4 4"/></>,
  insights: <><path d="M4 16V5m0 11h13M7 13l3-4 3 2 4-5"/></>,
  calendar: <><rect x="3" y="5" width="14" height="12" rx="2"/><path d="M6 3v4m8-4v4M3 9h14"/></>,
};

function Glyph({ name }) {
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 20 20" fill="none"
    stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">{glyphs[name]}</svg>;
}

export default function WorkspaceSidebar({ active, busy, user, canSeeInsights, onView, onInsights, onCalendar }) {
  const queues = [['all','All tickets'], ['triage','Unassigned'], ['mine','My queue'], ['escalations','Escalations']];
  const initials = user.name.split(' ').slice(0,2).map(word=>word[0]).join('');
  return <div className="workspace-sidebar">
    <nav aria-label="Workspace navigation">
      <p>Queues</p>
      {queues.map(([key,label]) => <button type="button" key={key} aria-pressed={active===key} disabled={busy} onClick={() => onView(key)}>
        <Glyph name={key}/><span>{label}</span>
      </button>)}
      <p>Workspace</p>
      {canSeeInsights && <button type="button" aria-pressed={active==='insights'} disabled={busy} onClick={onInsights}><Glyph name="insights"/><span>Insights</span></button>}
      <button type="button" disabled={busy} onClick={onCalendar}><Glyph name="calendar"/><span>Calendar</span></button>
    </nav>
    <div className="sidebar-person"><span className="desk-avatar" aria-hidden="true">{initials}</span>
      <span><strong>{user.name}</strong><small>{user.role.toLowerCase().replaceAll('_',' ')}</small></span></div>
  </div>;
}
