import {handlePacketSend} from './worker.js';
import {createMailRequest} from '../_shared/mail-request.js';

const getEnv = (name:string) => Deno.env.get(name);
const request = createMailRequest();
Deno.serve(req => handlePacketSend(req,{getEnv,request}));
