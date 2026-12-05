import {handleInvite} from './worker.js';

Deno.serve(req => handleInvite(req,{
  getEnv:(name:string) => Deno.env.get(name),
  request:(url:string,init:RequestInit) => fetch(url,{...init,redirect:'error',signal:AbortSignal.timeout(15000)}),
}));
