import test from 'node:test';
import assert from 'node:assert/strict';
import { createEventDecoder, readQueueStream } from './live-events.mjs';

test('decodes chunked named events, ignores heartbeats and malformed or mismatched frames', () => {
  const received = [];
  const push = createEventDecoder(event => received.push(event));
  push('retry: 5000\n: connected\n\nevent: ticket.');
  push('changed\r\ndata: {"type":"ticket.changed",\r\ndata: "ticketId":42}\r\n\r\n');
  push(': ping\n\nevent: refresh\ndata: invalid\n\nevent: refresh\ndata: {"type":"different"}\n\n');
  push('event: refresh\ndata: {"type":"refresh","reason":"clock"}\n\n');
  assert.deepEqual(received, [{type:'ticket.changed',ticketId:42},{type:'refresh',reason:'clock'}]);
  assert.throws(() => push('x'.repeat(65_537)), /frame limit/);
});

test('signed-in stream uses only the authorization header and stops cleanly on abort', async () => {
  const abort = new AbortController();
  const log = [];
  const result = await readQueueStream({
    path: '/api/events', token: 'fake', signal: abort.signal,
    onOpen: () => log.push('open'),
    onEvent: event => { log.push(event.type); abort.abort(); },
    transport: async (url, request) => {
      assert.equal(url, '/api/events');
      assert.equal(request.headers.Authorization, 'Bearer fake');
      assert.equal(request.headers.Accept, 'text/event-stream');
      assert.equal(request.redirect, 'error');
      return new Response(new ReadableStream({ start(controller) {
        controller.enqueue(new TextEncoder().encode('event: refresh\ndata: {"type":"refresh"}\n\n'));
      }}), { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
    },
  });
  assert.deepEqual(log, ['open','refresh']);
  assert.equal(result.retry, false);
});

test('legacy API falls back to polling; an API restart permits reconnect', async () => {
  const options = {path:'/api/events', token:'fake', onOpen:()=>assert.fail(), onEvent:()=>assert.fail()};
  assert.deepEqual(await readQueueStream({...options, transport:async()=>new Response(null,{status:404})}), {retry:false});
  assert.deepEqual(await readQueueStream({...options, transport:async()=>new Response(null,{status:503})}), {retry:true});
  await assert.rejects(readQueueStream({...options,path:'https://outside.invalid/api/events'}), /local API path/);
});
