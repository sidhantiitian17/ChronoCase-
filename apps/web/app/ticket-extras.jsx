'use client';
import { useEffect, useState } from 'react';
import { describeApiError } from '../api-client.mjs';

function useResource(load) {
  const [revision, setRevision] = useState(0);
  const [resource, setResource] = useState({ loading: true });
  useEffect(() => {
    let active = true;
    setResource({ loading: true });
    Promise.resolve().then(load).then(data => {
      if (active) setResource({ data });
    }, error => { if (active) setResource({ error }); });
    return () => { active = false; };
  }, [load, revision]);
  return { ...resource, retry: () => setRevision(value => value + 1) };
}
function ResourceState({ resource, label }) {
  if (resource.loading) return <p role="status">Loading {label}…</p>;
  if (!resource.error) return null;
  return <div className="notice risk"><p role="alert">{describeApiError(resource.error, 'Could not load ' + label + '.')}</p>
    <button type="button" onClick={resource.retry}>Retry {label}</button></div>;
}
function useMutation() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  return { busy,error,notice, run:async (operation, success) => {
    if (busy) return;
    setBusy(true); setError(''); setNotice('');
    try { await operation(); setNotice(success); }
    catch (cause) { setError(describeApiError(cause,'Could not save.')); }
    finally { setBusy(false); }
  } };
}
function Feedback({ mutation }) {
  return <>{mutation.error && <p className="notice risk" role="alert">{mutation.error}</p>}
    {mutation.notice && <p role="status">{mutation.notice}</p>}</>;
}

export function TicketMacros({ load, apply, onApplied }) {
  const resource = useResource(load), mutation = useMutation();
  const [draft,setDraft] = useState(null);
  return <section className="operations" aria-label="Ticket macros"><h3>Ticket macros</h3>
    <ResourceState resource={resource} label="macros" />
    {resource.data?.items.length===0 && <p>No macros match this ticket.</p>}
    {resource.data?.items.length>0 && <label>Choose a macro
      <select value={draft?.id??''} disabled={mutation.busy} onChange={event=>{
        const item=resource.data.items.find(value=>String(value.id)===event.target.value);
        setDraft(item?{id:item.id,body:item.rendered,internal:item.internal}:null);
      }}><option value="">Choose a macro</option>{resource.data.items.map(item=><option key={item.id} value={item.id}>{item.title} ({item.match.toLowerCase()})</option>)}</select>
    </label>}
    {draft && <form className="live-form" onSubmit={event=>{
      event.preventDefault(); if (!draft.body.trim()) return;
      mutation.run(async()=>{const ticket=await apply(draft.id,{body:draft.body.trim(),internal:draft.internal});setDraft(null);onApplied(ticket);},'Macro posted.');
    }}>
      <label>Macro text<textarea required maxLength={5000} rows={4} disabled={mutation.busy} value={draft.body} onChange={event=>setDraft({...draft,body:event.target.value})}/></label>
      <label><input type="checkbox" disabled={mutation.busy} checked={draft.internal} onChange={event=>setDraft({...draft,internal:event.target.checked})}/> Internal note</label>
      <button disabled={mutation.busy||!draft.body.trim()}>{mutation.busy?'Posting…':'Apply macro'}</button>
    </form>}
    <Feedback mutation={mutation}/>
  </section>;
}
export function TicketSatisfaction({ csat, eligible, submit, onRated }) {
  const [score,setScore]=useState(''), [comment,setComment]=useState(''), mutation=useMutation();
  if (!csat&&!eligible) return null;
  return <section className="operations" aria-label="Customer satisfaction"><h3>Customer satisfaction</h3>
    {csat?<><p>Rating submitted: {csat.score} of 5.</p>{csat.comment&&<p>{csat.comment}</p>}</>:
      <form className="live-form" onSubmit={event=>{
        event.preventDefault(); if (!score) return;
        mutation.run(async()=>onRated(await submit({score:Number(score),...(comment.trim()?{comment:comment.trim()}:{})})),'Rating submitted.');
      }}><label>Overall rating<select required disabled={mutation.busy} value={score} onChange={event=>setScore(event.target.value)}>
        <option value="">Select a rating</option>{[1,2,3,4,5].map(n=><option key={n} value={n}>{n} of 5</option>)}
      </select></label><label>Feedback (optional)<textarea maxLength={1000} rows={3} disabled={mutation.busy} value={comment} onChange={event=>setComment(event.target.value)}/></label>
      <button disabled={!score||mutation.busy}>{mutation.busy?'Submitting…':'Submit rating'}</button></form>}
    <Feedback mutation={mutation}/>
  </section>;
}
const average = value => typeof value === 'number' ? value.toFixed(1) : 'Not yet rated';
export function SatisfactionInsights({ load, onOpenTicket }) {
  const resource=useResource(load), data=resource.data;
  return <section className="operations" aria-label="Customer satisfaction analytics"><h3>Customer satisfaction</h3>
    <ResourceState resource={resource} label="customer satisfaction" />
    {data?.responses===0 && <p>No customer ratings yet.</p>}
    {data?.responses>0 && <><p>{average(data.average)} average across {data.responses} responses</p>
      <table><caption>Rating distribution</caption><thead><tr><th scope="col">Rating</th><th scope="col">Responses</th></tr></thead>
        <tbody>{[5,4,3,2,1].map(n=><tr key={n}><th scope="row">{n} of 5</th><td>{data.distribution[n]??0}</td></tr>)}</tbody></table>
      {data.byIntent.length>0&&<table><caption>Ratings by intent</caption><thead><tr><th scope="col">Intent</th><th scope="col">Responses</th><th scope="col">Average</th></tr></thead>
        <tbody>{data.byIntent.map(row=><tr key={row.intent}><th scope="row">{row.intent}</th><td>{row.responses}</td><td>{average(row.average)}</td></tr>)}</tbody></table>}
      {data.lowScores.length>0&&<><h4>Low scores</h4><ul>{data.lowScores.map(row=><li key={row.ticketId}>
        <button type="button" onClick={()=>onOpenTicket(row.ticketId)}>#{row.ticketId} · {row.title}</button>
        {' · '}{row.score} of 5{row.comment?': '+row.comment:''}</li>)}</ul></>}
    </>}
  </section>;
}
const emptyMacro = { title:'',body:'',intents:'',internal:false };
export function ManageMacros({ load, save, remove }) {
  const resource=useResource(load), mutation=useMutation();
  const [draft,setDraft]=useState(emptyMacro), [removeId,setRemoveId]=useState(null);
  function finish() { setDraft(emptyMacro); setRemoveId(null); resource.retry(); }
  return <section className="operations" aria-label="Manage macros"><h3>Manage macros</h3>
    <ResourceState resource={resource} label="macro library" /><Feedback mutation={mutation}/>
    {resource.data && <>{resource.data.items.length===0 ? <p>No macros have been created.</p> :
      <ul>{resource.data.items.map(row=><li key={row.id}><strong>{row.title}</strong>{' '}
        <button type="button" disabled={mutation.busy} aria-label={'Edit '+row.title} onClick={()=>{setRemoveId(null);setDraft({...row,intents:row.intents.join(', ')});}}>Edit</button>{' '}
        {removeId===row.id?<><button type="button" disabled={mutation.busy} onClick={()=>mutation.run(async()=>{await remove(row.id);finish();},'Macro deleted.')}>Confirm deletion</button>
          <button type="button" disabled={mutation.busy} onClick={()=>setRemoveId(null)}>Cancel deletion</button></>:
          <button type="button" disabled={mutation.busy} aria-label={'Delete '+row.title} onClick={()=>setRemoveId(row.id)}>Delete</button>}</li>)}</ul>}
      <form className="live-form" onSubmit={event=>{
        event.preventDefault();const title=draft.title.trim(),body=draft.body.trim();if(!title||!body)return;
        const intents=[...new Set(draft.intents.split(',').map(value=>value.trim()).filter(Boolean))];
        mutation.run(async()=>{await save(draft.id??null,{title,body,intents,internal:draft.internal});finish();},draft.id==null?'Macro created.':'Macro saved.');
      }}><h4>{draft.id==null?'Create a macro':'Edit macro'}</h4>
        <label>Title<input required disabled={mutation.busy} value={draft.title} onChange={event=>setDraft({...draft,title:event.target.value})}/></label>
        <label>Template<textarea required maxLength={5000} rows={4} disabled={mutation.busy} value={draft.body} onChange={event=>setDraft({...draft,body:event.target.value})}/></label>
        <label>Intent codes (optional, comma-separated)<input disabled={mutation.busy} value={draft.intents} onChange={event=>setDraft({...draft,intents:event.target.value})}/></label>
        <label><input type="checkbox" disabled={mutation.busy} checked={draft.internal} onChange={event=>setDraft({...draft,internal:event.target.checked})}/> Internal note</label>
        <button disabled={mutation.busy}>{mutation.busy?'Saving…':'Save macro'}</button>
        {draft.id!=null&&<button type="button" disabled={mutation.busy} onClick={()=>setDraft(emptyMacro)}>Cancel editing</button>}
      </form></>}
  </section>;
}
