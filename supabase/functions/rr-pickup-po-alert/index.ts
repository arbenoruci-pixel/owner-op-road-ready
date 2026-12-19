import {createMailRequest} from '../_shared/mail-request.js';
import {handlePickupPoAlert} from './worker.js';

const deps={getEnv:(key:string)=>Deno.env.get(key),request:createMailRequest({timeoutMs:12000})};
Deno.serve(req=>handlePickupPoAlert(req,deps));
