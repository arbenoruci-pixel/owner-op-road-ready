const graphSendMail = 'https://graph.microsoft.com/v1.0/me/sendMail';
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

function httpDate(value) {
  if (!/^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value || '')) return NaN;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) && new Date(parsed).toUTCString() === value ? parsed : NaN;
}

// A missing/invalid header leaves the queue's existing exponential backoff in charge.
// Values beyond the queue's one-day limit must be held for review, never shortened.
export function retryAfterSeconds(response, now = Date.now()) {
  const raw = response.headers?.get('Retry-After')?.trim();
  if (!raw || raw.length > 128) return null;
  if (/^\d+$/.test(raw)) return Math.max(1, Number(raw));
  const until = httpDate(raw);
  if (!Number.isFinite(until)) return null;
  const serverTime = httpDate(response.headers?.get('Date'));
  return Math.max(1, Math.ceil((until - (Number.isFinite(serverTime) ? serverTime : now)) / 1000));
}

// Keep the original Response and do not retry here: a timeout may follow acceptance.
// Only support correlation metadata is logged; never addresses, bodies or credentials.
export function createMailRequest({timeoutMs = 15000, request = fetch, log = console.info} = {}) {
  const report = record => {
    try { log(JSON.stringify({event:'roadready_graph_mail', ...record})); }
    catch { /* Logging failure must not turn an accepted send into a replay. */ }
  };
  return async (url, init = {}) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const bounded = {...init, redirect:'error', signal:init.signal ? AbortSignal.any([init.signal, timeout]) : timeout};
    if (String(url) !== graphSendMail || init.method?.toUpperCase() !== 'POST') return request(url, bounded);
    const clientRequestId = crypto.randomUUID();
    const headers = new Headers(init.headers);
    headers.set('client-request-id', clientRequestId);
    headers.set('return-client-request-id', 'true');
    let response;
    try {
      response = await request(url, {...bounded, headers});
    } catch (error) {
      report({client_request_id:clientRequestId, outcome:'unknown'});
      throw error;
    }
    const requestId = response.headers?.get('request-id');
    const date = httpDate(response.headers?.get('Date'));
    const delay = retryAfterSeconds(response);
    report({client_request_id:clientRequestId, provider_request_id:uuid.test(requestId || '') ? requestId : null,
      provider_date:Number.isFinite(date) ? new Date(date).toISOString() : null,
      http_status:response.status, outcome:response.status === 202 ? 'accepted' : 'rejected',
      retry_after_seconds:Number.isFinite(delay) ? delay : null});
    return response;
  };
}
