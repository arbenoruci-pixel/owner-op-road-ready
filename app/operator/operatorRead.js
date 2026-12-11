const authParameters=['code','token_hash','access_token','refresh_token','error','error_description'];

export function operatorAuthReturn(value) {
  const url=new URL(value,'https://operator.invalid');
  const fragment=new URLSearchParams(url.hash.slice(1));
  return url.pathname.replace(/\/$/,'')==='/operator/confirm' ||
    authParameters.some(key=>url.searchParams.has(key)||fragment.has(key));
}

export function readDeadline(value, milliseconds=10000) {
  let timer;
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>{
    const error=new Error('The connection is taking too long. Your saved information is still available.');
    error.code='OPERATOR_READ_TIMEOUT';reject(error);
  },milliseconds);});
  return Promise.race([Promise.resolve(value),timeout]).finally(()=>clearTimeout(timer));
}

export function isReadConnectionFailure(error) {
  if(isAccessDenied(error))return false;
  return error?.code==='OPERATOR_READ_TIMEOUT' || error?.name==='AbortError' || error?.name==='TimeoutError' ||
    error?.status===0 || (error?.status>=500&&error?.status<=599) || /failed to fetch|fetch failed|network|load failed|offline|timed? ?out/i.test(error?.message||'');
}

export function isAccessDenied(error) {
  return error?.status===401 || error?.status===403 || ['PGRST301','PGRST302','42501'].includes(error?.code) ||
    /not authorized|unauthorized|permission denied|access denied|invalid.*token|jwt.*expired/i.test(error?.message||'');
}

export function requireOperatorConnection() {
  if(typeof navigator!=='undefined' && navigator.onLine===false) {
    const error=new Error('You are offline. Open saved information; reconnect to save changes or send documents.');
    error.code='OPERATOR_OFFLINE';throw error;
  }
}
