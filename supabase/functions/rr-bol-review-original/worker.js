import {bolTypes,originalHeaders,problem,readToken,retry,unavailable} from './http.js';

const readRpc = 'https://ghwkcgczuwctzxsxmqzx.supabase.co/rest/v1/rpc/rr_read_bol_review';
function matchesFileType(bytes,mime) {
  const head = String.fromCharCode(...bytes.subarray(0,12));
  if (mime === 'application/pdf') return head.startsWith('%PDF-');
  if (mime === 'image/jpeg') return bytes[0]===255 && bytes[1]===216 && bytes[2]===255;
  if (mime === 'image/png') return head.startsWith('\x89PNG\r\n\x1a\n');
  return head.startsWith('RIFF') && head.slice(8) === 'WEBP';
}

function disposition(value) {
  const name = String(value||'Pickup BOL').slice(0,255).replace(/[\x00-\x1f\x7f\\/"]/g,'_');
  const fallback = name.replace(/[^a-z0-9 ._-]/gi,'_');
  const encoded = encodeURIComponent(name).replace(/['()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase());
  return 'inline; filename="'+fallback+'"; filename*=UTF-8\'\''+encoded;
}

export async function redeemOriginal(request,{getKey,fetcher}) {
  if (request.method!=='POST') return problem(405,'POST required.');
  try {
    const token = await readToken(request);
    if (!token) return unavailable();
    const key = getKey();
    if (!key) return retry();
    const rpc = await fetcher(readRpc,{method:'POST',redirect:'error',cache:'no-store',headers:{
      'Content-Type':'application/json',apikey:key,Authorization:'Bearer '+key,
    },body:JSON.stringify({p_token:token})});
    if (!rpc.ok) return retry();
    const doc = await rpc.json();
    if (!doc || !bolTypes.has(doc.mime) || typeof doc.bytes!=='string' || !doc.bytes.length || doc.bytes.length>3866668) return unavailable();
    const decoded = atob(doc.bytes);
    if (decoded.length>2900000) return unavailable();
    const bytes = Uint8Array.from(decoded,c=>c.charCodeAt(0));
    if (!matchesFileType(bytes,doc.mime)) return unavailable();
    return new Response(bytes,{headers:{...originalHeaders,'Content-Type':doc.mime,
      'Content-Length':String(bytes.length),'Content-Disposition':disposition(doc.name)}});
  } catch {return retry();}
}
