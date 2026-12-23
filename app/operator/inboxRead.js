import {isAccessDenied,isReadConnectionFailure,readDeadline} from './operatorRead.js';

// For company inbox queries only. Never replay a send, upload, save or acknowledgement.
function transient(error,response){
  if(!error||isAccessDenied(error)||isAccessDenied(response))return false;
  const status=response?.status??error.status;
  if(status===429||error.code==='OPERATOR_OFFLINE')return false;
  return isReadConnectionFailure(error)||status===408||status===0||status>=500&&status<600||
    ['57014','PGRST003','08006','08001'].includes(error.code);
}

// One queue per signed-in company view. Keep the two costly aggregate checks
// apart, leaving space for the load list and stop paperwork. Never queue writes.
export function createInboxQueue(){
  const waiting=[];
  let running=0,aggregateBusy=false;
  function drain(){
    while(running<3){
      const index=waiting.findIndex(job=>!job.aggregate||!aggregateBusy);
      if(index<0)return;
      const [job]=waiting.splice(index,1);
      job.signal?.removeEventListener('abort',job.cancel);
      running++;
      if(job.aggregate)aggregateBusy=true;
      Promise.resolve().then(()=>{
        if(job.signal?.aborted)throw job.signal.reason;
        return job.run();
      }).then(job.resolve,job.reject).finally(()=>{
        running--;
        if(job.aggregate)aggregateBusy=false;
        drain();
      });
    }
  }
  return (run,signal,aggregate=false)=>new Promise((resolve,reject)=>{
    if(signal?.aborted)return reject(signal.reason);
    const job={run,signal,aggregate,resolve,reject};
    job.cancel=()=>{
      const index=waiting.indexOf(job);
      if(index>=0)waiting.splice(index,1);
      reject(signal.reason);
    };
    signal?.addEventListener('abort',job.cancel,{once:true});
    waiting.push(job);
    drain();
  });
}

export async function retryInboxRead(start,{timeoutMs=10000,attempts=2,delayMs=350,until=Infinity,signal,deferTimeout=false}={}){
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
      if(!response?.error||(deferTimeout&&response.error.code==='57014')||!transient(response.error,response)||attempt>=attempts||
         globalThis.navigator?.onLine===false||until-Date.now()<=delayMs)return response;
    }catch(error){
      if(error?.code==='OPERATOR_READ_TIMEOUT')controller.abort();
      if(signal?.aborted||(deferTimeout&&['57014','OPERATOR_READ_TIMEOUT'].includes(error?.code))||
         attempt>=attempts||!transient(error)||globalThis.navigator?.onLine===false||
         until-Date.now()<=delayMs)throw error;
    }finally{
      signal?.removeEventListener('abort',cancel);
    }
    await new Promise(resolve=>setTimeout(resolve,delayMs));
  }
}
