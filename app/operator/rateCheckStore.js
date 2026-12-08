import Dexie from 'dexie';

// A separate device-only cache. Keys are scoped digests. Results contain only
// hashes and offsets into the original page, never document contents or tokens.
let db;
function database(){
  if(!db){
    db=new Dexie('myload-rate-checks-v1');
    db.version(1).stores({pages:'key,finished,expires'});
  }
  return db;
}
export const deviceRateChecks={
  async check(key,claim){
    const db=database(),pages=db.pages;
    // IndexedDB serializes these short read/write transactions across tabs.
    // Never leave the transaction open during the model request.
    return db.transaction(claim?'rw':'r',pages,async()=>{
      const row=await pages.get(key),now=Date.now();
      if(row?.result)return {state:'ready',result:row.result};
      if(row?.expires>now)return {state:'busy'};
      if(!claim)return {state:'miss'};
      const token=crypto.randomUUID();
      await pages.where('expires').belowOrEqual(now).delete();
      await pages.put({key,token,expires:now+90_000});
      return {state:'claimed',token};
    });
  },
  async finish(key,token,result){
    const db=database(),pages=db.pages;
    return db.transaction('rw',pages,async()=>{
      const row=await pages.get(key);
      if(!token||row?.token!==token||row.expires<=Date.now())return false;
      if(!result)await pages.delete(key);
      else{
        await pages.put({key,result,finished:Date.now()});
        const surplus=await pages.orderBy('finished').count()-2048;
        if(surplus>0)await pages.orderBy('finished').limit(surplus).delete();
      }
      return true;
    });
  },
};
