import {isAccessDenied,isReadConnectionFailure,readDeadline} from './operatorRead.js';

// For company inbox queries only. Never replay a send, upload, save or acknowledgement.
function transient(error,response){
  if(!error||isAccessDenied(error)||isAccessDenied(response))return false;
  const status=response?.status??error.status;
  if(status===429||error.code==='OPERATOR_OFFLINE')return false;
  return isReadConnectionFailure(error)||status===408||status===0||status>=500&&status<600||
    ['57014','PGRST003','08006','08001'].includes(error.code);
}

export async function retryInboxRead(start,{timeoutMs=10000,attempts=2,delayMs=350,until=Infinity,signal}={}){
  for(let attempt=1;;attempt++){
    if(signal?.aborted)throw signal.reason;
    const remaining=Math.min(timeoutMs,until-Date.now());
    if(remaining<=0)throw Object.assign(Error('Inbox check timed out.'),{code:'OPERATOR_READ_TIMEOUT'});
    const controller=new AbortController();
    const cancel=()=>controller.abort();
    signal?.addEventListener('abort',cancel,{once:true});
    let response;
    try{
      const request=start();
      const value=typeof request?.abortSignal==='function'?request.abortSignal(controller.signal):request;
      response=await readDeadline(value,remaining);
      if(signal?.aborted)throw signal.reason;
      if(!response?.error||!transient(response.error,response)||attempt>=attempts||
         globalThis.navigator?.onLine===false||until-Date.now()<=delayMs)return response;
    }catch(error){
      if(error?.code==='OPERATOR_READ_TIMEOUT')controller.abort();
      if(signal?.aborted||attempt>=attempts||!transient(error)||globalThis.navigator?.onLine===false||
         until-Date.now()<=delayMs)throw error;
    }finally{
      signal?.removeEventListener('abort',cancel);
    }
    await new Promise(resolve=>setTimeout(resolve,delayMs));
  }
}
