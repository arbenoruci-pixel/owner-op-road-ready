import {handleInvite} from './worker.js';
import {createMailRequest} from '../_shared/mail-request.js';

Deno.serve(req => handleInvite(req,{
  getEnv:(name:string) => Deno.env.get(name),
  request:createMailRequest(),
}));
