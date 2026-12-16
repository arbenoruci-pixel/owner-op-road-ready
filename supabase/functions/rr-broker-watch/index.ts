import {handleBrokerWatch} from './worker.js';
import {createMailRequest} from '../_shared/mail-request.js';
const deps={getEnv:(key:string)=>Deno.env.get(key),request:createMailRequest({timeoutMs:15000}),
  aiRequest:createMailRequest({timeoutMs:50000})};
Deno.serve(req=>handleBrokerWatch(req,deps));
