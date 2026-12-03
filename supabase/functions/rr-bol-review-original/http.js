// Shared by the same-origin landing page's POST endpoint and the Edge redeemer.
export const bolTypes = new Set(['application/pdf','image/jpeg','image/png','image/webp']);
export const originalHeaders = {'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer',
  'X-Robots-Tag':'noindex, nofollow','X-Content-Type-Options':'nosniff',"Content-Security-Policy":"sandbox; default-src 'none'"};
export const problem = (status,text) => new Response(text,{status,headers:{...originalHeaders,'Content-Type':'text/plain; charset=utf-8'}});
export const unavailable = () => problem(404,'This BOL link is unavailable or has expired. Ask the driver to send a new link.');
export const retry = () => problem(503,'The BOL could not be opened right now. Try the link again.');

const tokenForm = /^token=([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i;
export async function readToken(request) {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded') return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let value = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (chunk.value.length+value.length>42) {await reader.cancel();return null;}
      value += decoder.decode(chunk.value);
    }
    return value.length === 42 ? tokenForm.exec(value)?.[1] : null;
  } finally {reader.releaseLock();}
}
