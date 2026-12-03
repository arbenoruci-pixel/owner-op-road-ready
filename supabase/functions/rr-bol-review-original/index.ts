import {redeemOriginal} from './worker.js';

Deno.serve(request => redeemOriginal(request,{
  getKey: () => Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
  fetcher:(url:string,init:RequestInit) => fetch(url,{...init,signal:AbortSignal.timeout(18000)}),
}));
