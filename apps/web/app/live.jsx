'use client';
import { useCallback, useEffect, useMemo, useState, useRef } from 'react';
import { FIXTURE, INTENTS, PRIORITIES, GENERIC_TARGETS, can, canTransition } from '@chronocase/shared';
import { apiClient, describeApiError } from '../api-client.mjs';
import * as Shared from '@chronocase/shared';
import { readQueueStream } from '../live-events.mjs';
import Insights from './insights.jsx';
import WebhookSettings from './webhook-settings.jsx';
import { TicketMacros, TicketSatisfaction, SatisfactionInsights, ManageMacros } from './ticket-extras.jsx';
import Brand from './brand.jsx';
import { ConversationIntent, SupplierLinksPanel } from './conversation-tools.jsx';
import CalendarDrawer from './calendar-drawer.jsx';
import WorkspaceSidebar from './workspace-sidebar.jsx';
import { copy, brandingFor, brandingVariables } from './branding.mjs';

function viewFor(role) {
  return role === 'REQUESTER' ? 'mine' : role === 'ESCALATION_MANAGER' ? 'escalations' : 'all';
}
const JUDGE_DEMO = process.env.NEXT_PUBLIC_CHRONOCASE_JUDGE_DEMO === '1';
const PAGE_SIZE = 60;
const emails = value => String(value ?? '').split(',').map(email => email.trim()).filter(Boolean);
const EMPTY_FILTERS = { view: '', queue: '', region: '', intent: '', bookingRef: '' };
const EMPTY_DRAFT = { bookingRef: '', title: '', description: '', lcd: '', checkIn: '', intent: '', priority: 'NORMAL' };
const RESERVED_QUEUES = new Set(['TRIAGE', 'FINANCE', 'ESCALATIONS']);
function display(value) { return value?.replaceAll('_', ' ') ?? '—'; }
function slackLabel(minutes) {
  if (minutes == null) return '';
  if (minutes >= 0) return minutes + ' min slack';
  const late = -minutes;
  if (late < 60) return late + ' min overdue';
  if (late < 1440) return Math.floor(late / 60) + 'h ' + (late % 60) + 'm overdue';
  return Math.floor(late / 1440) + 'd ' + Math.floor((late % 1440) / 60) + 'h overdue';
}

export default function LiveWorkbench({ onFixture }) {
  const [session, setSession] = useState(null);
  const [actor, setActor] = useState('elena');
  const [tickets, setTickets] = useState([]);
  const [detail, setDetail] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [queueError, setQueueError] = useState('');
  const [detailState, setDetailState] = useState(null);
  const [notice, setNotice] = useState('');
  const [agents, setAgents] = useState([]);
  const [org, setOrg] = useState({ state: 'loading', config: null });
  const [orgRetry, setOrgRetry] = useState(0);
  const [observedQueues, setObservedQueues] = useState([]);
  const [targetQueue, setTargetQueue] = useState('');
  const [targetAssignee, setTargetAssignee] = useState('');
  const [targetIntent, setTargetIntent] = useState('');
  const [suggestion, setSuggestion] = useState(null);
  const [digest, setDigest] = useState(null);
  const [showInsights, setShowInsights] = useState(false);
  const [extrasView, setExtrasView] = useState(null);
  const [calendarOpen, setCalendarOpen] = useState(false);
  const [updatesPaused, setUpdatesPaused] = useState(false);
  const [syncFailed, setSyncFailed] = useState(false);
  const [streamOnline, setStreamOnline] = useState(false);
  const [changedTicketId, setChangedTicketId] = useState(null);
  const [queueFilters, setQueueFilters] = useState(EMPTY_FILTERS);
  const applied = useRef({});
  const [page, setPage] = useState(0);
  const [total, setTotal] = useState(0);
  const [nextOffset, setNextOffset] = useState(null);
  const activeListQuery = useRef(null);
  const [draft, setDraft] = useState(EMPTY_DRAFT);
  const selected = useRef(null);
  const detailPanel = useRef(null);
  const running = useRef(false);

  function observeQueues(items) {
    const codes = items.map(item => item.queue).filter(Boolean);
    setObservedQueues(previous => {
      const next = [...new Set([...previous, ...codes])];
      return next.length === previous.length ? previous : next;
    });
  }

  useEffect(() => {
    if (!session) return;
    let active = true;
    setOrg({ state:'loading', config:null });
    apiClient(session).orgConfig().then(config => {
      if (!active) return;
      if (config && session.user.organization?.id && config.organization.id !== session.user.organization.id) {
        setOrg({ state:'error', config:null, error:'Organization configuration does not match this session.' });
        return;
      }
      setOrg(config ? { state:'ready', config } : { state:'legacy', config:null });
    }, error => {
      if (active) setOrg({ state:'error', config:null, error:describeApiError(error,'Queue configuration is unavailable.') });
    });
    return () => { active = false; };
  }, [session, orgRetry]);

  function resetSession() {
    setSession(null);
    setQueueError('');
    setDetailState(null);
    setTickets([]);
    setDetail(null);
    setAgents([]);
    setOrg({ state:'loading', config:null });
    setObservedQueues([]);
    setDraft(EMPTY_DRAFT);
    setSuggestion(null);
    setDigest(null);
    setChangedTicketId(null);
    setTargetQueue('');
    setTargetAssignee('');
    setTargetIntent('');
    setShowInsights(false);
    setExtrasView(null);
    setCalendarOpen(false);
    setQueueFilters(EMPTY_FILTERS);
    setNextOffset(null);
    setError('');
    setNotice('');
    applied.current = {};
    selected.current = null;
    activeListQuery.current = null;
  }

  async function run(work, onError = message => setError(message)) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError('');
    try { await work(); }
    catch (e) {
      if (e.status === 401) {
        resetSession();
        setError(describeApiError(e, 'Please reconnect to the demo API.'));
      } else onError(describeApiError(e, 'The live request failed.'));
    } finally { running.current = false; setBusy(false); }
  }

  async function refresh(current) {
    const api = apiClient(current);
    const filters = current.user.role === 'REQUESTER'
      ? (applied.current.bookingRef ? { bookingRef: applied.current.bookingRef } : {}) : applied.current;
    const { view, ...query } = filters;
    const activeView = view ?? viewFor(current.user.role);
    setQueueError('');
    const list = await api.list(activeView, query);
    activeListQuery.current = { view: activeView, query };
    setTickets(list.items);
    observeQueues(list.items);
    setPage(0);
    setTotal(list.total);
    setNextOffset(list.nextOffset ?? null);
    setUpdatesPaused(false);
    setSyncFailed(false);
    return api;
  }

  function retryQueue() {
    run(() => refresh(session), setQueueError);
  }

  function loadMore() {
    if (nextOffset === null || !activeListQuery.current) return;
    run(async () => {
      const { view, query } = activeListQuery.current;
      const list = await apiClient(session).list(view, { ...query, offset: nextOffset });
      const known = new Set(tickets.map(ticket => ticket.id));
      observeQueues(list.items);
      const extra = list.items.filter(ticket => !known.has(ticket.id));
      if (extra.length) {
        setTickets([...tickets, ...extra]);
        setPage(Math.floor(tickets.length / PAGE_SIZE));
      }
      setTotal(list.total);
      setNextOffset(list.nextOffset > nextOffset ? list.nextOffset : null);
      setUpdatesPaused(true);
    });
  }

  useEffect(() => {
    setStreamOnline(false);
    if (!session || showInsights || calendarOpen || updatesPaused) return;
    let active = true, fetching = false, connected = false, dirty = false;
    let queuedRefresh, reconnect, retryDelay = 5_000;
    const abort = new AbortController();

    async function syncQueue() {
      const request = activeListQuery.current;
      if (!request || running.current || fetching || document.visibilityState !== 'visible') return;
      fetching = true;
      dirty = false;
      try {
        const list = await apiClient(session).list(request.view, request.query);
        if (!active || request !== activeListQuery.current) return;
        if (running.current) { dirty = true; return; }
        setTickets(list.items);
        observeQueues(list.items);
        setTotal(list.total);
        setNextOffset(list.nextOffset ?? null);
        setPage(previous => Math.min(previous, Math.max(0, Math.ceil(list.items.length / PAGE_SIZE) - 1)));
        setSyncFailed(false);
      } catch {
        if (active && request === activeListQuery.current) { dirty = true; setSyncFailed(true); }
      } finally { fetching = false; }
    }
    function invalidate() {
      dirty = true;
      if (queuedRefresh) return;
      queuedRefresh = setTimeout(() => { queuedRefresh = undefined; void syncQueue(); }, 300);
    }
    async function connect() {
      const schema = Reflect.get(Shared, 'LiveEvent');
      if (!Shared.API.events || !schema || !active) return;
      let retry = true;
      const startedAt = Date.now();
      try {
        const result = await readQueueStream({
          path: Shared.API.events.path, token: session.token, signal: abort.signal,
          onOpen() {
            if (!active) return;
            connected = true;
            setStreamOnline(true);
            // Events are not replayed after a disconnect; reconcile once whenever a stream opens.
            invalidate();
          },
          onEvent(raw) {
            if (!active) return;
            const parsed = schema.safeParse(raw);
            if (!parsed.success) return;
            const event = parsed.data;
            if (!running.current && selected.current != null
                && (event.type === 'refresh' || event.ticketId === selected.current)) {
              // Keep in-progress inputs and optimistic version checks intact.
              setChangedTicketId(selected.current);
            }
            invalidate();
          },
        });
        retry = result.retry;
      } catch {
        // Polling remains available during proxy or connection failures.
      } finally {
        connected = false;
        if (active) setStreamOnline(false);
      }
      if (active && retry) {
        if (Date.now() - startedAt > 15_000) retryDelay = 5_000;
        reconnect = setTimeout(() => void connect(), retryDelay);
        retryDelay = Math.min(30_000, retryDelay * 2);
      }
    }
    const interval = setInterval(() => { if (!connected || dirty) void syncQueue(); }, 12_000);
    function onVisibility() { if (document.visibilityState === 'visible' && dirty) void syncQueue(); }
    document.addEventListener('visibilitychange', onVisibility);
    void connect();
    return () => {
      active = false;
      abort.abort();
      clearInterval(interval);
      clearTimeout(queuedRefresh);
      clearTimeout(reconnect);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [session, showInsights, calendarOpen, updatesPaused]);

  const appearance = brandingFor(session?.user.organization);
  useEffect(() => {
    if (!session) return;
    const prior = document.title;
    document.title = appearance.name + ' | Operations desk';
    return () => { document.title = prior; };
  }, [session, appearance.name]);
  const queues = org.config?.queues ?? (org.state === 'legacy'
    ? observedQueues.map(code => ({ code, name:display(code), kind:RESERVED_QUEUES.has(code) ? 'SYSTEM' : 'TEAM' })) : []);
  const regions = org.config?.regions ?? [];
  const queueName = code => queues.find(queue => queue.code === code)?.name ?? display(code);
  const queueCatalogLoading = org.state === 'loading' || org.state === 'error';

  const role = session?.user.role;
  const extensionApi = useMemo(() => apiClient(session ?? {}), [session]);
  const detailId = detail?.id;
  const loadTicketMacros = useCallback(() => extensionApi.listTicketMacros(detailId), [extensionApi, detailId]);
  const commitTicketExtra = ticket => {
    if (selected.current === ticket.id) setDetail(ticket);
  };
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
      setDraft(EMPTY_DRAFT);
      await refresh(session);
      setNotice('Ticket #' + ticket.id + ' created.');
    });
  };

  function openDetail(id) {
    run(async () => {
      setDetail(null);
      setDetailState({ id, loading: true });
      setDigest(null);
      selected.current = null;
      const found = await apiClient(session).detail(id);
      setChangedTicketId(null);
      selected.current = found.id;
      setDetail(found);
      setDetailState(null);
      setTargetQueue(found.queue);
      setTargetAssignee(found.assignee?.id ?? '');
      setTargetIntent(found.intent.code);
    }, error => setDetailState({ id, error }));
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
      setNotice({ escalate: 'Ticket sent to the escalation queue.', claim: 'Ticket claimed.', transfer: 'Ticket transferred. Conversation recipients are unchanged.', assign: 'Assignment saved.', intent: 'Intent updated.' }[action] ?? 'Changes saved.');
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
      setNotice('Changes saved.');
    });
  }

  function selectQueue(view) {
    setShowInsights(false);
    setExtrasView(null);
    run(async () => {
      setQueueFilters({ ...EMPTY_FILTERS, view });
      applied.current = { view };
      selected.current = null;
      setDetail(null);
      setDetailState(null);
      await refresh(session);
    }, setQueueError);
  }
  const hasSidebar = Boolean(session && !isRequester);
  const extraPermission = { macros:'macro:manage', webhooks:'webhook:manage', satisfaction:'csat:read' };
  const extrasVisible = Boolean(session && extrasView && (!JUDGE_DEMO || extrasView === 'satisfaction') && can(role,extraPermission[extrasView]));
  const showReport = Boolean(session && showInsights && can(role,'report:read'));
  const activeView = queueFilters.view || viewFor(role);
  const heading = isRequester ? copy.requester : ({ triage:'Unassigned queue', mine:'My queue', escalations:copy.escalations }[activeView]
    ?? copy.operations);
  function moveTicketFocus(event) {
    if (!['ArrowUp','ArrowDown'].includes(event.key)) return;
    const table = event.currentTarget.closest('tbody');
    const rows = [...(table?.querySelectorAll('button.ticket:not(:disabled)') ?? [])];
    const index = rows.indexOf(event.currentTarget);
    const next = rows[index + (event.key === 'ArrowDown' ? 1 : -1)];
    if (next) { event.preventDefault(); next.focus(); }
  }

  const nextCutoff = tickets.filter(ticket => Number.isFinite(ticket.sla.slackMinutes)
      && ticket.sla.slackMinutes >= 0 && ticket.sla.deadline
      && !['RESOLVED','CLOSED'].includes(ticket.status))
    .sort((a,b) => a.sla.deadline.localeCompare(b.sla.deadline))[0];
  const atRisk = tickets.filter(ticket => ticket.sla.state === 'AT_RISK').length;
  const breached = tickets.filter(ticket => ticket.sla.state === 'BREACHED').length;
  return <main style={brandingVariables(appearance)} className={hasSidebar ? "workspace-main studio-workspace" : "workspace-main"}>
    <header className="workspace-masthead"><Brand appearance={appearance} />
      <nav className="controls" aria-label="Workbench controls">
        <button disabled={busy} onClick={onFixture}>Synthetic fixture</button>
        {session && <span className="demo-marker">Demo workspace</span>}
        {!JUDGE_DEMO && can(role,'macro:manage') && <button type="button" aria-pressed={extrasView==='macros'} onClick={()=>setExtrasView('macros')}>Macro library</button>}
        {can(role,'csat:read') && <button type="button" aria-pressed={extrasView==='satisfaction'} onClick={()=>setExtrasView('satisfaction')}>Satisfaction</button>}
        {!JUDGE_DEMO && can(role,'webhook:manage') && <button type="button" aria-pressed={extrasView==='webhooks'} onClick={()=>setExtrasView('webhooks')}>Webhooks</button>}
        {session && <button disabled={busy} onClick={resetSession}>Sign out of demo</button>}
      </nav>
    </header>
    {calendarOpen && session && !isRequester && <CalendarDrawer session={session}
      onClose={() => setCalendarOpen(false)} onChange={() => run(async () => {
        const api = await refresh(session);
        if (selected.current != null) setDetail(await api.detail(selected.current));
      })} />}
    <div className={hasSidebar ? 'workspace-frame' : undefined}>
    {hasSidebar && <WorkspaceSidebar active={showReport ? 'insights' : activeView} busy={busy} user={session.user}
      canSeeInsights={can(role,'report:read')} onView={selectQueue} onInsights={() => { setExtrasView(null); setShowInsights(true); }} onCalendar={() => setCalendarOpen(true)} />}
    <div className="workspace-content" id="main-content" tabIndex={-1}>
    {extrasVisible ? <>
      <div className="controls"><button type="button" onClick={()=>setExtrasView(null)}>Back to queue</button></div>
      {extrasView==='macros' && <ManageMacros load={extensionApi.listMacros} save={extensionApi.saveMacro} remove={extensionApi.removeMacro}/>}
      {extrasView==='satisfaction' && <SatisfactionInsights load={extensionApi.csatInsights} onOpenTicket={id=>{setExtrasView(null);setShowInsights(false);openDetail(id);}}/>}
      {extrasView==='webhooks' && <WebhookSettings api={extensionApi}/>}
    </> : showReport ? <Insights embedded session={session} onBack={() => setShowInsights(false)}
      onTicket={id => { setShowInsights(false); openDetail(id); }} /> : <>
    <section className="intro workspace-intro">
      <div><p className="workspace-context">{copy.workbenchContext}</p>
        <h1>{heading}</h1>
        <p>{session ? (isRequester ? 'Track your agency’s booking requests.' : 'Review booking history, deadlines and ownership in one place.') : 'Choose a synthetic account to connect to the demo API.'}</p>
      </div>
      {session && !hasSidebar && <div className="desk-user"><span className="desk-avatar" aria-hidden="true">{session.user.name.split(' ').slice(0,2).map(word=>word[0]).join('')}</span>
        <span><strong>{session.user.name}</strong><small>{display(role)} · Demo account</small></span></div>}
    </section>
    {error && <p role="alert" className="notice risk">{error}</p>}
    {session && org.state === 'error' && <div className="notice risk">
      <span role="alert">{org.error}</span>{' '}
      <button type="button" disabled={busy} onClick={()=>setOrgRetry(count=>count+1)}>Retry configuration</button>
    </div>}
    {notice && <div className="status-toast"><span role="status">{notice}</span><button type="button" onClick={()=>setNotice('')} aria-label="Dismiss notification">×</button></div>}
    {session && !isRequester && <section className="cutoff-board" aria-label={copy.cutoffTitle}>
      <div className="cutoff-next">
        <div><h2>{copy.cutoffTitle}</h2><p>{copy.cutoffDescription}</p></div>
        {nextCutoff ? <button className="cutoff-ticket" disabled={busy} onClick={()=>openDetail(nextCutoff.id)}>
          <span><small>Next upcoming deadline</small><strong>{nextCutoff.bookingRef}</strong></span>
          <span className="cutoff-time"><strong>{new Date(nextCutoff.sla.deadline).toISOString().slice(11,16)}</strong><small>UTC</small></span>
        </button> : <p className="cutoff-empty">{copy.noCutoff}</p>}
      </div>
      <dl className="cutoff-counts">
        <div data-tone="AT_RISK"><dt>At risk</dt><dd>{atRisk.toLocaleString('en-US')}</dd></div>
        <div data-tone="BREACHED"><dt>Breached</dt><dd>{breached.toLocaleString('en-US')}</dd></div>
      </dl>
    </section>}
    {!session ? <form className="live-form queue" onSubmit={event => {
      event.preventDefault();
      run(async () => {
        const found = await apiClient().login(FIXTURE.users[actor]);
        setObservedQueues([]);
        setOrg({ state:'loading', config:null });
        const api = apiClient(found);
        setAgents([]);
        setSession(found);
        try { await refresh(found); }
        catch (listError) {
          if (listError.status === 401) throw listError;
          setQueueError(describeApiError(listError,'The queue is unavailable.'));
        }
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
          <div className="section-title"><h2>Tickets</h2><div className="controls"><span className="sync-label">
            {updatesPaused ? 'Auto-refresh paused on loaded pages' : syncFailed ? 'Sync delayed' : streamOnline ? 'Live updates connected' : 'Refreshes every 12s when visible'}
          </span><button disabled={busy} onClick={() => run(async () => {
            const api = await refresh(session);
            if (selected.current != null) setDetail(await api.detail(selected.current));
          }, setQueueError)}>Refresh</button></div></div>
          <form className="queue-filters controls" onSubmit={event => {
            event.preventDefault();
            run(async () => {
              applied.current = Object.fromEntries(Object.entries(queueFilters).filter(([,value])=>value.trim()).map(([key,value])=>[key,value.trim()]));
              setDetail(null);
              setDetailState(null);
              selected.current=null;
              await refresh(session);
            }, setQueueError);
          }}>
            <label>Filter by booking reference <input value={queueFilters.bookingRef} onChange={e=>setQueueFilters({...queueFilters,bookingRef:e.target.value})} maxLength={64}/></label>
            {!isRequester && <>
            <label>View <select value={queueFilters.view} onChange={e=>setQueueFilters({...queueFilters,view:e.target.value})}>
              <option value="">Default</option><option value="triage">Unassigned queue</option><option value="mine">My queue</option>
              <option value="escalations">Escalations</option><option value="all">All tickets</option>
            </select></label>
            <label>Team queue <select aria-label="Team queue" value={queueFilters.queue} disabled={queueCatalogLoading} onChange={e=>setQueueFilters({...queueFilters,queue:e.target.value})}>
              <option value="">All team queues</option>{queues.filter(queue=>queue.kind==='TEAM').map(queue=>
                <option key={queue.code} value={queue.code}>{queue.name}</option>)}
            </select></label>
            {regions.length > 0 && <label>Region <select aria-label="Region" value={queueFilters.region} onChange={e=>setQueueFilters({...queueFilters,region:e.target.value})}>
              <option value="">All regions</option>{regions.map(region=><option key={region.code} value={region.code}>{region.name}</option>)}
            </select></label>}
            <label>Filter by intent <select value={queueFilters.intent} onChange={e=>setQueueFilters({...queueFilters,intent:e.target.value})}>
              <option value="">All intents</option>{[...new Set(INTENTS.map(i=>i.split('::')[0])),...INTENTS].map(i=><option key={i}>{i}</option>)}
            </select></label>
            </>}
            <button disabled={busy}>Apply filters</button>
          </form>
          {busy && <p role="status" className="notice">Loading live data…</p>}
          {queueError && <div className="notice risk"><p role="alert">{queueError}</p><button disabled={busy} onClick={retryQueue}>Retry queue</button></div>}
          {tickets.length > 0 && <div className="controls queue-result-controls" aria-label="Queue results">
            <span aria-live="polite">{tickets.length.toLocaleString('en-US')} of {total.toLocaleString('en-US')} tickets loaded</span>
            {nextOffset !== null && <button disabled={busy} onClick={loadMore}>Load more tickets</button>}
          </div>}
          {tickets.length > PAGE_SIZE && <div className="controls queue-result-controls queue-previous-next" aria-label="Queue pages">
            <button disabled={busy || page === 0} onClick={() => setPage(page - 1)}>Previous page</button>
            <span>{page * PAGE_SIZE + 1}–{Math.min((page + 1) * PAGE_SIZE, tickets.length)} of {tickets.length} loaded</span>
            <button disabled={busy || (page + 1) * PAGE_SIZE >= tickets.length} onClick={() => setPage(page + 1)}>Next page</button>
          </div>}
          {!tickets.length && !busy && !queueError ? <div className="queue-empty"><strong>No tickets in this queue.</strong><p>Try another booking reference or change the filters.</p></div> : <table className="desk-ticket-table"><caption className="sr-only">Booking operations tickets, ordered by priority score</caption><thead><tr><th scope="col">Ticket</th><th scope="col">Booking</th><th scope="col">Status</th><th scope="col" className="sla-column">SLA</th></tr></thead>
            <tbody>{tickets.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE).map(ticket => <tr key={ticket.id}>
              <td><button className="ticket" aria-pressed={ticket.id === selected.current} disabled={busy} onKeyDown={moveTicketFocus} onClick={() => openDetail(ticket.id)}><strong>{ticket.title}</strong><span>#{ticket.id} · {ticket.agency.code}</span></button></td>
              <td className="mono">{ticket.bookingRef}</td><td><span className="status" data-state={ticket.status}>{display(ticket.status)}</span></td>
              <td className="sla-column"><span className="status" data-state={ticket.sla.state}>{display(ticket.sla.state)}</span></td>
            </tr>)}</tbody></table>}
        </section>
        <aside ref={detailPanel} tabIndex={-1} className="desk-detail" aria-label="Live ticket detail">{detail ? <>
          {changedTicketId === detail.id && <div className="calendar-result">
            <span>Ticket changed. Reload details to see the latest version.</span>{' '}
            <button type="button" disabled={busy} onClick={() => openDetail(detail.id)}>Reload details</button>
          </div>}
          <div className="case-heading">
            <p className="mono detail-booking">{detail.bookingRef} · #{detail.id}</p><h2>{detail.title}</h2>
            <p>{detail.assignee?.name ?? 'Unassigned'} · {queueName(detail.queue)}</p>
            <div className="case-labels"><span className="status" data-state={detail.status}>{display(detail.status)}</span>
              <span>{detail.agency.name}</span><span>{detail.intent.code}</span></div>
          </div>
          <p className="detail-sla" data-state={detail.sla.state}>
            <strong>{display(detail.sla.state)}</strong>{detail.sla.slackMinutes != null ? ' · ' + slackLabel(detail.sla.slackMinutes) : ''}
          </p>
          {(canEscalate || canClaim) && <div className="controls case-actions">
            {canEscalate && <button className="primary" disabled={busy} onClick={() => perform('escalate')}>Escalate</button>}
            {canClaim && <button className="primary" disabled={busy} onClick={() => perform('claim')}>Claim ticket</button>}
          </div>}
          {detail.routing && <p>Routing: {detail.routing.ruleId} · {detail.routing.reason}</p>}
          <h3>Linked contacts</h3>
          {detail.linked.length ? <ul className="case-linked-list">{detail.linked.map(t => <li key={t.id}>
            <button disabled={busy} onClick={() => openDetail(t.id)}><span className="mono">#{t.id}</span> <span>{t.title}</span></button>
          </li>)}</ul> : <p>No linked contacts.</p>}
          {!isRequester && <section className="operations" aria-label="Linked-history digest">
            <h3>Case digest</h3>
            <button disabled={busy} onClick={() => run(async () => { setDigest(await apiClient(session).digest(detail.id)); })}>Load case digest</button>
            {digest?.ticketId === detail.id && <ul>{digest.bullets.map((line,index) => <li key={index}>{line}</li>)}</ul>}
          </section>}
          <h3>Timeline</h3>
          {detail.timeline.length ? <ul aria-live="polite">{detail.timeline.map(e => <li key={e.id}>{e.type === 'CSAT_SUBMITTED' && <strong>Satisfaction rating: </strong>}{e.message}</li>)}</ul> : <p>No events yet.</p>}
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
          {can(role,'macro:use') && <TicketMacros key={'macro-'+detail.id} load={loadTicketMacros}
            apply={(id,body)=>extensionApi.applyTicketMacro(detail.id,id,body)} onApplied={commitTicketExtra}/>}
          {(detail.csat || can(role,'csat:submit')) && <TicketSatisfaction key={'csat-'+detail.id} csat={detail.csat}
            eligible={can(role,'csat:submit')&&detail.csatEligible} submit={body=>extensionApi.submitCsat(detail.id,body)} onRated={commitTicketExtra}/>}
          {(detail.envelopes.length > 0 || can(role,'envelope:write')) && <section className="envelopes"><h3>Side conversations</h3>
            {detail.envelopes.map(e => <section key={e.id} className="envelope"><h4>{e.subject}</h4><p>{display(e.kind)}</p>
              <ul>{e.participants.map(p => <li key={p.role + p.email}>{p.role}: {p.email}{p.pinned ? ' (pinned)' : ''}</li>)}</ul>
              <ul>{e.messages.map(m => <li key={m.id}>{m.body}<small>Recipients: {m.deliveredTo.join(', ')}</small></li>)}</ul>
              {e.kind === 'SUPPLIER' && can(role,'envelope:write') && process.env.NEXT_PUBLIC_CHRONOCASE_JUDGE_DEMO !== '1' &&
                <SupplierLinksPanel load={() => extensionApi.supplierLinks(e.id)}/>}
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
            {role === 'AGENT' && <><label>Transfer queue <select aria-label="Transfer queue" value={targetQueue} onChange={e => setTargetQueue(e.target.value)} disabled={busy || queueCatalogLoading}>
              {!queues.some(queue=>queue.code===detail.queue) && <option value={detail.queue}>{queueName(detail.queue)}</option>}
              {queues.filter(queue => queue.code !== 'ESCALATIONS' || detail.queue === 'ESCALATIONS').map(queue => <option key={queue.code} value={queue.code}>{queue.name}</option>)}
            </select></label><button disabled={busy || queueCatalogLoading || !queues.some(queue=>queue.code===targetQueue) || targetQueue === detail.queue} onClick={() => perform('transfer')}>Transfer ticket</button></>}
          </section>}
          {can(role,'ticket:intent') && <section className="operations" aria-label="Intent override">
            <h3>Intent</h3><label>Override intent <select value={targetIntent} onChange={e => setTargetIntent(e.target.value)} disabled={busy}>
              {INTENTS.map(intent => <option key={intent}>{intent}</option>)}
            </select></label><button disabled={busy || !targetIntent || targetIntent === detail.intent.code} onClick={() => perform('intent')}>Save intent</button>
            <ConversationIntent key={detail.id} currentIntent={detail.intent.code} load={() => extensionApi.intentFromConversation(detail.id)}
              apply={intent => extensionApi.setIntent(detail.id, intent)}
              onApplied={ticket => {
                commitTicketExtra(ticket);
                if (selected.current === ticket.id) setTargetIntent(ticket.intent.code);
                refresh(session).catch(error => setNotice(describeApiError(error, 'Could not refresh the queue.')));
              }}/>
          </section>}

        </> : detailState?.loading ? <p role="status" className="notice">Loading ticket details…</p>
          : detailState?.error ? <div className="notice risk"><p role="alert">{detailState.error}</p><button disabled={busy} onClick={() => openDetail(detailState.id)}>Retry ticket details</button></div>
          : <div className="desk-empty-detail"><span aria-hidden="true">⌁</span>
          <strong>{copy.noSelection}</strong><p>Look up a booking to see its history, deadlines and owners.</p></div>}</aside>
      </div>
    </>}
    </>}
    </div>
    </div>
  </main>;
}
