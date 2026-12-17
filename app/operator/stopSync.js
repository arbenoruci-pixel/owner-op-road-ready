export const unfinished = r => r.kind==='workflow' && r.action==='complete' &&
  ['pending','sending','blocked','review','conflict'].includes(r.state);

export function lateStops(route,receipts,now=Date.now()){
  return route.filter(stop=>{
    const progress=stop.terminalProgress;
    const start=Date.parse(progress?.handledAt);
    if(!['pickup','delivery'].includes(stop.kind)||!Number.isFinite(start)||
      start>now-300000||progress.manuallySentAt||!stop.key)return false;
    const kind=stop.kind==='pickup'?'bol':'pod';
    return !receipts.some(r=>r.stopKey===stop.key&&r.status==='accepted'&&r.kind===kind);
  });
}

export async function dispatchChecks(client,ids,signal){
  if(!ids.length)return [];
  const result=await client.from('rr_lease_loads').select('id,load_number,operator_id')
    .in('operator_id',ids).in('status',['assigned','picked_up']).eq('load_type','FREIGHT')
    .is('cancelled_at',null).order('updated_at',{ascending:false}).limit(100).abortSignal(signal);
  if(result.error)throw result.error;
  const alerts=[];
  for(const load of result.data){
    if(/^TEST/i.test(load.load_number))continue;
    const args={p_load_id:load.id};
    const route=await client.rpc('rr_lease_driver_route',args).abortSignal(signal);
    if(route.error)throw route.error;
    if(!lateStops(route.data,[]).length)continue;
    const receipt=await client.rpc('rr_driver_stop_mail_receipts',args).abortSignal(signal);
    if(receipt.error)throw receipt.error;
    for(const stop of lateStops(route.data,receipt.data)){
      alerts.push({id:load.id+':'+stop.key,number:load.load_number,kind:stop.kind,operator:load.operator_id});
    }
  }
  return alerts;
}
