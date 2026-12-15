const MAX_FRAME = 65_536;
const EVENT_NAMES = new Set(['ticket.changed', 'refresh']);

export function createEventDecoder(onEvent) {
  let buffered = '', type = '', data = [];
  return chunk => {
    buffered += chunk;
    for (;;) {
      const newline = buffered.indexOf('\n');
      if (newline === -1) break;
      if (newline > MAX_FRAME) throw new Error('Live event exceeded the frame limit.');
      const line = buffered.slice(0, newline).replace(/\r$/, '');
      buffered = buffered.slice(newline + 1);
      if (!line) {
        if (EVENT_NAMES.has(type) && data.length) {
          let event;
          try { event = JSON.parse(data.join('\n')); } catch { /* Ignore malformed frames. */ }
          if (event?.type === type) onEvent(event);
        }
        type = '';
        data = [];
      } else if (line.startsWith('event:')) {
        type = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        data.push(line.slice(5).replace(/^ /, ''));
        if (data.length > 16) throw new Error('Live event exceeded the frame limit.');
      }
    }
    if (buffered.length > MAX_FRAME) throw new Error('Live event exceeded the frame limit.');
  };
}

export async function readQueueStream({ path, token, signal, onOpen, onEvent, transport = fetch, idleMs = 60_000 }) {
  if (!/^\/api\/[a-z/-]+$/.test(path)) throw new Error('Live events require a local API path.');
  const response = await transport(path, {
    method: 'GET', cache: 'no-store', redirect: 'error', signal,
    headers: { Accept: 'text/event-stream', Authorization: 'Bearer ' + token },
  });
  if (!response.ok || !response.body || !/^text\/event-stream(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
    await response.body?.cancel().catch(() => {});
    return { retry: [429, 500, 502, 503, 504].includes(response.status) };
  }
  if (signal?.aborted) {
    await response.body.cancel().catch(() => {});
    return { retry: false };
  }
  const reader = response.body.getReader();
  const stop = () => { void reader.cancel().catch(() => {}); };
  const decoder = new TextDecoder();
  const push = createEventDecoder(onEvent);
  let idle;
  signal?.addEventListener('abort', stop, { once: true });
  try {
    idle = setTimeout(stop, idleMs);
    onOpen();
    for (;;) {
      const { done, value } = await reader.read();
      clearTimeout(idle);
      if (done || signal?.aborted) break;
      idle = setTimeout(stop, idleMs);
      push(decoder.decode(value, { stream: true }));
    }
  } finally {
    clearTimeout(idle);
    signal?.removeEventListener('abort', stop);
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  return { retry: !signal?.aborted };
}
