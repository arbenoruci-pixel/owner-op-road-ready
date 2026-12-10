import {handleOfficeNotice} from './worker.js';
import {createMailRequest} from '../_shared/mail-request.js';

const getEnv = (name: string) => Deno.env.get(name);
const request = createMailRequest({timeoutMs:10000});

Deno.serve(req => handleOfficeNotice(req, {getEnv, request}));
