import {handleArrivalPodMail} from './worker.js';

Deno.serve(req => handleArrivalPodMail(req, {
  getEnv: (name: string) => Deno.env.get(name),
  request: (url: string, init: RequestInit) =>
    fetch(url, {...init, redirect:'error', signal:AbortSignal.timeout(18000)}),
}));
