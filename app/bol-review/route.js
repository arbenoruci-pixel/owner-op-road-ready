import {createHash} from 'node:crypto';

export const runtime = 'nodejs';
// Keep the capability in the fragment until submitting it in a POST body.
// Mail scanners and ordinary access logs see only the generic landing page.
const start = `const token=location.hash.slice(1);const form=document.querySelector('form');if(/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(token)){form.elements.token.value=token;form.hidden=false;document.querySelector('p').textContent='Open the original document shared by the driver.';}else{document.querySelector('p').textContent='Open the complete link from the driver’s email.';}`;
const hash = createHash('sha256').update(start).digest('base64');
export function GET() {
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Pickup BOL · RoadReady</title><style>body{font:17px/1.5 system-ui,sans-serif;background:#f4f7fb;color:#172434;margin:0;padding:9vh 20px}main{box-sizing:border-box;max-width:420px;background:white;border:1px solid #ccd6e3;border-radius:16px;padding:26px;margin:auto}small{color:#46596c}h1{font-size:27px;margin:8px 0}button{font:inherit;font-weight:650;padding:12px 18px;border:0;border-radius:10px;background:#204ec0;color:white;cursor:pointer}</style></head><body><main><small>RoadReady</small><h1>Pickup bill of lading</h1><p>Open the complete link from the driver’s email.</p><form hidden method="post" action="/api/operator/bol/original"><input type="hidden" name="token"><button>Open original BOL</button></form></main><script>${start}</script></body></html>`,{headers:{
    'Content-Type':'text/html; charset=utf-8','Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow',
    'Content-Security-Policy':`default-src 'none'; style-src 'unsafe-inline'; script-src 'sha256-${hash}'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`,
  }});
}
