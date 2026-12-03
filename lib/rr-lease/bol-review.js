import {portalProject,portalPublicKey} from './portal-project.js';
import {bolTypes,originalHeaders,readToken,retry,unavailable} from '../../supabase/functions/rr-bol-review-original/http.js';

export function brokerOriginal(fetcher = fetch) {
  return async request => {
    try {
      const token = await readToken(request);
      if (!token) return unavailable();
      const upstream = await fetcher(portalProject+'/functions/v1/rr-bol-review-original',{
        method:'POST',cache:'no-store',redirect:'error',signal:AbortSignal.timeout(20000),
        headers:{'Content-Type':'application/x-www-form-urlencoded',apikey:portalPublicKey},
        body:'token='+token,
      });
      if (upstream.status===404) return unavailable();
      if (!upstream.ok) return retry();
      const type = upstream.headers.get('Content-Type')?.split(';')[0];
      if (!upstream.body || !bolTypes.has(type)) return retry();
      return new Response(upstream.body,{headers:{...originalHeaders,'Content-Type':type,
        'Content-Disposition':upstream.headers.get('Content-Disposition') || 'inline'}});
    } catch {return retry();}
  };
}
