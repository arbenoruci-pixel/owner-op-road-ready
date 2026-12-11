// A transport timeout cannot prove whether the server committed a mutation.
// Release the UI and abort the request; callers keep its bytes and request ID.
export function requestWithDeadline(start,{timeoutMs=45000,message='The request status is not confirmed.',signal}={}) {
  const controller=new AbortController();
  let timer,abort;
  const unavailable=()=>{const error=Error(message);error.code='OPERATOR_REQUEST_UNCONFIRMED';return error;};
  const deadline=new Promise((_,reject)=>{
    abort=()=>{reject(unavailable());controller.abort();};
    if(signal?.aborted){abort();return;}
    signal?.addEventListener('abort',abort,{once:true});
    timer=setTimeout(abort,timeoutMs);
  });
  const operation=Promise.resolve().then(()=>{
    if(controller.signal.aborted)throw unavailable();
    return start(controller.signal);
  });
  return Promise.race([operation,deadline]).finally(()=>{
    clearTimeout(timer);signal?.removeEventListener('abort',abort);
  });
}
