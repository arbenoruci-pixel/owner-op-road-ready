import {handleCompanyActivation} from './worker.js';

Deno.serve((request:Request)=>handleCompanyActivation(request,{
  getEnv:(name:string)=>Deno.env.get(name),request:fetch,crypto,
}));
