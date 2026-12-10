import {handleInvoiceDraft} from './worker.js';
import {createMailRequest} from '../_shared/mail-request.js';

const getEnv = (name:string) => Deno.env.get(name);
const request = createMailRequest({timeoutMs:30000});
Deno.serve(req => handleInvoiceDraft(req,{getEnv,request}));
