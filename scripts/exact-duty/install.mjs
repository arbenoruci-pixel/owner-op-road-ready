import assert from 'node:assert/strict';
import {copyFileSync,readFileSync,writeFileSync} from 'node:fs';

copyFileSync(new URL('./core.js',import.meta.url),'lib/owner-op-cloud/exactManualDuty.js');
function patch(path,marker,actions) {
  let text=readFileSync(path,'utf8');
  if(text.includes(marker)) return;
  for(const [from,to] of actions) {
    assert.equal(text.split(from).length,2,'Expected one exact manual delivery anchor: '+from);
    text=text.replace(from,()=>to);
  }
  writeFileSync(path,text);
}

const discovery=`
async function pendingCorrection(params) {
  const historical=await rpc('rr_pending_duty_repair_v1',params);
  if(historical) return {...historical,exact:false};
  try {
    const exact=await rpc('rr_pending_exact_manual_duty_v1',params);
    return exact ? {...exact,exact:true} : null;
  } catch(error) {
    if(error?.code==='PGRST202' || error?.code==='42883') return null;
    throw error;
  }
}
`;

patch('lib/owner-op-cloud/confirmedDutyDelivery.js','pendingCorrection(params)',[
  ["import {prepareConfirmedDelivery}","import {exactManualApplied,prepareExactManual} from './exactManualDuty.js';\nimport {prepareConfirmedDelivery}"],
  ['async function eligible(lease,db)',discovery+'\nasync function eligible(lease,db)'],
  ["const job=await rpc('rr_pending_duty_repair_v1',params);","const job=await pendingCorrection(params);"],
  ["const key=scoped(lease)+':'+job.id;","const verified=state=>job.exact?exactManualApplied(state,job.manifest,job.id):appliedRowsMatch(state,job.manifest);\n  const key=scoped(lease)+':'+job.id;"],
  ["await rpc('rr_ack_duty_repair_v1',","await rpc(job.exact?'rr_ack_exact_manual_duty_v1':'rr_ack_duty_repair_v1',"],
  ["return {status,...(status==='conflict'?{error:receipt.reason}:{})};",
   `const next=await pendingCorrection(params);
    if(next?.id===job.id) throw Error('The saved receipt is still pending. Retry recovery to verify it.');
    return {status,jobId:job.id,more:!!next,...(status==='conflict'?{error:receipt.reason}:{})};`],
  ['!appliedRowsMatch(stored.state,job.manifest)','!verified(stored.state)'],
  ['const plan=prepareConfirmedDelivery(stored.state,job.manifest,now);','const plan=job.exact ? prepareExactManual(stored.state,job.manifest,job.id,now,job.createdAt) : prepareConfirmedDelivery(stored.state,job.manifest,now);'],
  ["const latest=await rpc('rr_pending_duty_repair_v1',params);","const latest=await pendingCorrection(params);"],
  ['latest.id!==job.id ||','latest.id!==job.id || latest.exact!==job.exact ||'],
  ['!appliedRowsMatch(persisted,job.manifest)','!verified(persisted)'],
  ["try {job=await rpc('rr_pending_duty_repair_v1',{p_device:deviceId(),p_generation:lease.generation});}",
   "try {job=await pendingCorrection({p_device:deviceId(),p_generation:lease.generation});}"],
]);
patch('source/src/modules/cloud/AuthorizedLogbookRecoveryPage.jsx','result.more',[
  ['let stopped=false,running=false,current=null,timer;', `let stopped=false,running=false,current=null,timer,batchCount=0;
  const conflicts=new Map();`],
  ['if(result.error)throw Error(result.error);',`if(result.status==='conflict') conflicts.set(result.jobId,result.error);
    else if(result.error)throw Error(result.error);
    if(result.more){
      batchCount++;
      const soFar=conflicts.size?'An earlier request needs review. ':'Saved on this phone. ';
      if(batchCount>=8){batchCount=0;setMessage(soFar+'Use Retry recovery to continue with the remaining requests.');return;}
      setMessage(soFar+'Checking the next authorized correction…');clearTimeout(timer);timer=setTimeout(run,250);return;
    }
    if(!result.deferred && conflicts.size){
      setMessage('Finished checking the pending corrections. '+conflicts.size+' request(s) still need review. '+[...conflicts.values()].join(' '));return;
    }`],
  ['Checking the exact intervals confirmed by the driver…','Checking the corrections confirmed by the driver…'],
  ['Confirmed duty intervals saved on this phone. Opening the review…','Confirmed corrections saved on this phone. Opening the review…'],
  ['Confirming duty intervals','Saving confirmed logbook corrections'],
]);
