import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from './server.mjs';
import {executeAction} from './actions.mjs';
import {getUserProfile} from './policy.mjs';
import {getStateForUser} from './db.mjs';

const now = Date.UTC(2026,11,14,23);
function fixture(t) {
  const server = createServer({dbPath:':memory:',seedCount:100,now:()=>now});
  t.after(()=>server.emit('close'));
  const {db}=server;
  const act=(user,body)=>executeAction(db,getUserProfile(user),body,now);
  const create=(extra={})=>act('tariq',{action:'create',title:'Room amendment',tboh:'TBOH-DXB-101',...extra}).payload.id;
  const read=id=>db.prepare('SELECT * FROM tickets WHERE id=?').get(id);
  return {db,act,create,read,server};
}
test('third booking touch reprioritizes all active siblings, independently of email recipients',t=>{
  const {db,create,read}=fixture(t);
  const id=create();
  const score=read(id).score;
  create();create();
  assert.equal(read(id).sla,'AT_RISK');
  assert.equal(read(id).score,score+30);
  assert.equal(getStateForUser(db,getUserProfile('dxb'),now).tickets.find(x=>x.id===id).repeatContactCount,3);
});
test('EM configures overnight shifts, availability and real capacity limits',t=>{
  const {act,create,read}=fixture(t);
  const settings={action:'configure',user:'tariq',start:22,end:6,capacity:100,available:true};
  assert.equal(act('dxb',settings).status,403);
  assert.equal(act('priya',settings).status,200);
  assert.equal(read(create()).owner,'tariq');
  for(const change of [{available:false},{capacity:1},{end:23,start:9}]){
    assert.equal(act('priya',{...settings,...change}).status,200);
    assert.equal(read(create()).owner,null);
  }
});
test('deadline crossing on intake and timer moves ownership once, never reopens closed cases',t=>{
  const {db,create,read,server}=fixture(t);
  const id=create({lcd:new Date(now+1800000).toISOString()});
  assert.equal(read(id).owner,'priya');
  const next=create({lcd:new Date(now+3600000).toISOString()});
  server.tick(now+1800000);
  server.tick(now+1800001);
  assert.equal(read(next).status,'ESCALATED');
  assert.equal(read(next).queue,'ESCALATIONS');
  assert.equal(read(77417).status,'CLOSED');
  for(const ticket of [id,next]) assert.equal(db.prepare("SELECT count(*) n FROM audit_log WHERE action='auto_escalate' AND ticket_id=?").get(ticket).n,1);
});
test('a regional blackout remains effective on the next clock tick and expires at its end',t=>{
  const {act,create,read,server}=fixture(t);
  const change=act('priya',{action:'configure',user:'tariq',available:true,start:0,end:24,capacity:900,holidayHours:5});
  assert.equal(change.status,200);
  const id=create();
  assert.equal(read(id).slack,13);
  server.tick(now+3600000);
  assert.equal(read(id).slack,13);
  server.tick(now+6*3600000);
  assert.equal(read(id).slack,12);
});
