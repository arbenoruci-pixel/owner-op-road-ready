import {handleResendWebhook} from './worker.js';
Deno.serve(req=>handleResendWebhook(req,{
  getEnv:name=>Deno.env.get(name),request:fetch,
}));
