import { API, ErrorBody, LoginInput, LoginOutput, CreateTicketInput, TicketList,
  TicketDetail, TicketQuery, EscalateInput, TransferInput, AssignInput, AgentList, IntentInput, StatusInput, CommentInput, OpenEnvelopeInput, EnvelopeMessageInput, SimState, SimClockInput, SimOutageInput, ENGINE_API, EngineHealth, ThemesQuery, ThemesReport, ExportQuery, SuggestIntentInput, IntentSuggestion, Digest } from '@chronocase/shared';
import * as Shared from '@chronocase/shared';

// Keep pagination fields when talking to newer servers, without requiring them on the fallback API.
const TicketPage = TicketList.extend({ nextOffset: TicketList.shape.total.nonnegative().nullable().optional() });

export class ApiError extends Error {
  constructor(message, status, code, requestId = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

const cleanRequestId = value => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,96}$/.test(value) ? value : null;
const apiResponseError = (response, data, fallback) => {
  const parsed = ErrorBody.safeParse(data);
  const error = parsed.success ? parsed.data.error : null;
  const requestId = cleanRequestId(error?.requestId) ?? cleanRequestId(response.headers.get('x-request-id'));
  return new ApiError(error?.message || (response.status === 429 ? 'Too many requests. Try again shortly.' : fallback),
    response.status, error?.code ?? 'INVALID_RESPONSE', requestId);
};
export function describeApiError(error, fallback) {
  const message = error?.message || fallback;
  return error?.requestId ? message + ' (Request ID: ' + error.requestId + ')' : message;
}

export function apiClient({ token, transport = fetch } = {}) {
  async function request(route, output, { id, envelopeId, params, query, body } = {}) {
    const path = params ? route.path.replace(/:([a-zA-Z]+)/g, (_, key) => {
      const value = params[key];
      if (!['string', 'number'].includes(typeof value) || !/^[A-Za-z0-9_-]{1,100}$/.test(String(value))) throw new TypeError('Invalid record ID.');
      return encodeURIComponent(value);
    }) : route.path.replace(':id', () => {
      if (route === API.envelopeMessage) {
        if (typeof envelopeId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(envelopeId)) throw new TypeError('Invalid conversation ID.');
        return envelopeId;
      }
      if (!Number.isSafeInteger(id) || id <= 0) throw new TypeError('Invalid ticket ID.');
      return String(id);
    });
    const url = query ? path + '?' + new URLSearchParams(query) : path;
    const response = await transport(url, {
      method: route.method,
      cache: 'no-store',
      redirect: 'error',
      headers: {
        Accept: 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok) {
      throw apiResponseError(response, data, 'The live API is unavailable.');
    }
    if (!output) return data;
    const parsed = output.safeParse(data);
    if (!parsed.success) throw new ApiError('The server response does not match the shared API contract.', response.status, 'INVALID_RESPONSE', cleanRequestId(response.headers.get('x-request-id')));
    return parsed.data;
  }

  async function exportCsv(filters = {}) {
    const route = ENGINE_API.exportTickets;
    const query = new URLSearchParams(ExportQuery.parse(filters));
    const response = await transport(route.path + (query.size ? '?' + query : ''), {
      method: route.method, cache: 'no-store', redirect: 'error', headers: {
        Accept: 'text/csv', ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
    });
    if (!response.ok) {
      throw apiResponseError(response, await response.json().catch(() => null), 'CSV export is unavailable.');
    }
    if (!/^text\/csv(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) {
      throw new ApiError('The server did not return a CSV export.', response.status, 'INVALID_RESPONSE');
    }
    return response;
  }

  function list(view, filters = {}) {
    const { limit, offset, ...filterFields } = filters;
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 500)) {
      throw new TypeError('Invalid ticket page size.');
    }
    if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0)) {
      throw new TypeError('Invalid ticket page offset.');
    }
    const query = TicketQuery.parse({ ...filterFields, view });
    // Use the server's defaults unless this call requested an explicit page size/offset.
    delete query.limit;
    delete query.offset;
    if (limit !== undefined) query.limit = limit;
    if (offset !== undefined) query.offset = offset;
    return request(API.listTickets, TicketPage, { query });
  }

  const optional = (method, path, settings = {}, schema = null) => request({method,path}, schema, settings);
  const listBody = { safeParse: value => ({ success: Boolean(value && Array.isArray(value.items)), data:value }) };
  const objectBody = { safeParse: value => ({ success: Boolean(value && typeof value==='object' && !Array.isArray(value)), data:value }) };
  return {
    listTicketMacros: id => optional('GET','/api/tickets/:id/macros',{id},listBody),
    applyTicketMacro: (id, macroId, body) => optional('POST','/api/tickets/:id/macros/:macroId/apply',{params:{id,macroId},body},TicketDetail),
    listMacros: () => optional('GET','/api/macros',{},listBody),
    saveMacro: (id, body) => id == null ? optional('POST','/api/macros',{body},objectBody)
      : optional('POST','/api/macros/:id',{params:{id},body},objectBody),
    removeMacro: id => optional('DELETE','/api/macros/:id',{params:{id}}),
    submitCsat: (id, body) => optional('POST','/api/tickets/:id/csat',{id,body},TicketDetail),
    csatInsights: () => optional('GET','/api/insights/csat',{},objectBody),
    listWebhooks: () => optional('GET','/api/webhooks',{},listBody),
    createWebhook: body => optional('POST','/api/webhooks',{body},objectBody),
    updateWebhook: (id, body) => optional('POST','/api/webhooks/:id',{params:{id},body}),
    removeWebhook: id => optional('DELETE','/api/webhooks/:id',{params:{id}}),
    webhookDeliveries: id => optional('GET','/api/webhooks/:id/deliveries',{params:{id}},listBody),
    testWebhook: id => optional('POST','/api/webhooks/:id/test',{params:{id},body:{}}),
    exportCsv,
    health: () => request(ENGINE_API.engineHealth, EngineHealth),
    themes: (query = {}) => request(ENGINE_API.themes, ThemesReport, { query: ThemesQuery.parse(query) }),
    suggestIntent: body => request(ENGINE_API.suggestIntent, IntentSuggestion, { body: SuggestIntentInput.parse(body) }),
    digest: id => request(ENGINE_API.digest, Digest, { id }),
    login: email => request(API.login, LoginOutput, { body: LoginInput.parse({ email }) }),
    async orgConfig() {
      // Older mounted APIs remain usable, but never receive fabricated tenant data.
      const schema = Reflect.get(Shared, 'OrgConfig');
      if (!API.orgConfig || !schema) return null;
      try { return await request(API.orgConfig, schema); }
      catch (error) { if (error.status === 404) return null; throw error; }
    },
    list,
    detail: id => request(API.getTicket, TicketDetail, { id }),
    create: body => request(API.createTicket, TicketDetail, { body: CreateTicketInput.parse(body) }),
    escalate: (id, reason) => request(API.escalate, TicketDetail, { id, body: EscalateInput.parse({ reason }) }),
    claim: id => request(API.claim, TicketDetail, { id, body: {} }),
    agents: () => request(API.agents, AgentList),
    assign: (id, body) => request(API.assign, TicketDetail, { id, body: AssignInput.parse(body) }),
    transfer: (id, body) => request(API.transfer, TicketDetail, { id, body: TransferInput.parse(body) }),
    calendar: () => request(API.simState, SimState),
    advanceClock: body => request(API.simClock, SimState, { body: SimClockInput.parse(body) }),
    addOutage: body => request(API.simOutage, SimState, { body: SimOutageInput.parse(body) }),
    setStatus: (id, body) => request(API.status, TicketDetail, { id, body: StatusInput.parse(body) }),
    comment: (id, body) => request(API.comment, TicketDetail, { id, body: CommentInput.parse(body) }),
    openEnvelope: (id, body) => request(API.openEnvelope, TicketDetail, { id, body: OpenEnvelopeInput.parse(body) }),
    replyEnvelope: (envelopeId, body) => request(API.envelopeMessage, TicketDetail, { envelopeId, body: EnvelopeMessageInput.parse(body) }),
    setIntent: (id, intent) => request(API.intent, TicketDetail, { id, body: IntentInput.parse({ intent }) }),
  };
}
