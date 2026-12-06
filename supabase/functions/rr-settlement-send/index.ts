import {handleWeeklyDelivery} from './worker.js';

const getEnv = (name:string) => Deno.env.get(name);
const request = (url:string, init:RequestInit) =>
  fetch(url,{...init,redirect:'error',signal:AbortSignal.timeout(12000)});
Deno.serve(req => handleWeeklyDelivery(req,{getEnv,request}));
