import {handleArrivalPodMail} from './worker.js';
import {createMailRequest} from '../_shared/mail-request.js';

Deno.serve(req => handleArrivalPodMail(req, {
  getEnv: (name: string) => Deno.env.get(name),
  request:createMailRequest({timeoutMs:18000}),
}));
