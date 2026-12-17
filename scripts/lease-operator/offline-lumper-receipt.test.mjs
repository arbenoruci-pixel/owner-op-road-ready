import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {queueCarrierPaid,replayCarrierPaid,releaseCarrierReceipt} from '../../app/operator/operatorNoLumper.js';
import {stopDocumentStore,stopDocumentScopeKey} from '../../app/operator/pendingStopDocuments.js';

const scope={userId:'driver',operatorId:'operator'};
const load={id:'load',operator_id:scope.operatorId};
const stop={kind:'delivery',key:'delivery-2',workflowRouteVersion:'route-a',workflowDriverVersion:'driver-a'};
const bytes='%PDF-1.4\nOriginal receipt\n%%EOF';
const digest=createHash('sha256').update(bytes).digest('hex');
const file=(body=bytes,type='application/pdf')=>new File([body],'receipt.pdf',{type});
const form={hasLumper:'yes',payer:'carrier',amount:'125.75',file:file()};
const report={load_id:load.id,stop_key:stop.key,payer:'carrier',amount_cents:12575,sha256:digest,document_id:'doc'};
const held=error=>error.reviewRequired===true;

function fixture(t){
  const rows=new Map(),commands=[],writes=[];
  const state={route:[stop],reply:report,current:true};
  const receiptScope={...scope,loadId:load.id,stopKey:stop.key,purpose:'lumper'};
  const key=input=>stopDocumentScopeKey(input);
  t.mock.method(stopDocumentStore,'put',async(input,row)=>{
    assert.equal(key(input),key(receiptScope));
    if(state.storageFull)throw Error('Storage full');
    const saved={...row,durable:true};
    rows.set(saved.id,saved);
    return saved;
  });
  t.mock.method(stopDocumentStore,'list',async input=>{
    assert.equal(key(input),key(receiptScope));
    return [...rows.values()];
  });
  t.mock.method(stopDocumentStore,'remove',async(input,id)=>{
    assert.equal(key(input),key(receiptScope));
    if(state.cleanupFailed)throw Error('Cleanup unavailable');
    rows.delete(id);
  });
  const queue={scope,forStop:(id,stopKey)=>commands.filter(row=>row.loadId===id&&row.stopKey===stopKey),
    async enqueue(input){
      assert.ok(rows.size,'save the original before queuing its upload');
      if(state.appendFailed)throw Error('Outbox unavailable');
      const command={...scope,...input,state:'pending',requestId:'upload-1'};
      commands.push(command);
      return command;
    }};
  const context={scope,isCurrent:async()=>state.current,client:{async rpc(name,args){
    if(name==='rr_lease_driver_route'){
      assert.deepEqual(args,{p_load_id:load.id});
      return {data:state.route};
    }
    assert.equal(name,'rr_driver_delivery_lumper_save');
    writes.push(args);
    if(state.disconnect)throw TypeError('Load failed');
    return {data:state.reply};
  }}};
  return {state,rows,commands,writes,context,save:(answer=form)=>queueCarrierPaid(queue,load,stop,answer)};
}

test('storage and queue failures reject Finish, retaining committed receipt bytes for retry',async t=>{
  const {state,rows,commands,save}=fixture(t);
  for(const answer of [{...form,file:null},{...form,amount:'0'},{...form,payer:'broker'}]){
    await assert.rejects(save(answer),/receipt/i);
  }
  state.storageFull=true;
  await assert.rejects(save(),/Storage full/);
  assert.equal(rows.size,0);
  assert.equal(commands.length,0);
  state.storageFull=false;state.appendFailed=true;
  await assert.rejects(save(),/Outbox unavailable/);
  assert.equal(commands.length,0);
  assert.equal(await [...rows.values()][0].file.text(),bytes);
  state.appendFailed=false;
  const command=await save();
  assert.equal(command.kind,'lumper_carrier');
  assert.equal(command.payload.cents,12575);
  assert.equal(command.payload.digest,digest);
  assert.equal(await save({...form,file:file()}),command);
  await assert.rejects(save({...form,amount:'125.76'}),held);
  await assert.rejects(save({...form,file:file('other receipt')}),held);
  assert.equal(commands.length,1);
  assert.equal(rows.size,1);
  assert.equal(await [...rows.values()][0].file.text(),bytes);
});

test('retry after a lost reply replays the exact amount and original without discarding the local copy',async t=>{
  const {state,rows,writes,context,save}=fixture(t);
  const saved=JSON.parse(JSON.stringify(await save()));
  state.disconnect=true;
  await assert.rejects(replayCarrierPaid(saved,context),/Load failed/);
  assert.equal(rows.size,1);
  state.disconnect=false;
  state.reply={...report,sha256:'0'.repeat(64)};
  await assert.rejects(replayCarrierPaid(saved,context),/not confirmed/);
  assert.equal(rows.size,1);
  state.reply=report;
  assert.deepEqual(await replayCarrierPaid(saved,context),report);
  assert.equal(writes.length,3);
  for(const request of writes)assert.deepEqual(request,{
    p_load_id:load.id,p_stop_key:stop.key,p_payer:'carrier',p_amount_cents:12575,p_sha256:digest,
    p_file_name:'receipt.pdf',p_mime:'application/pdf',p_base64:Buffer.from(bytes).toString('base64'),
  });
  assert.equal(rows.size,1,'wait for the queue to persist the acknowledgement');
});

test('a changed route, assignment or signed-in account prevents upload and preserves the original',async t=>{
  const {state,rows,writes,context,save}=fixture(t);
  const saved=await save();
  for(const route of [[],[stop,stop],[{...stop,arrivalNeedsReview:true}],
    [{...stop,workflowRouteVersion:'route-b'}],[{...stop,workflowDriverVersion:'driver-b'}]]){
    state.route=route;
    await assert.rejects(replayCarrierPaid(saved,context),held);
  }
  state.route=[stop];
  await assert.rejects(replayCarrierPaid(saved,{...context,scope:{...scope,userId:'other'}}),held);
  state.current=false;
  await assert.rejects(replayCarrierPaid(saved,context),held);
  assert.equal(writes.length,0);
  assert.equal(await [...rows.values()][0].file.text(),bytes);
});

test('missing, unsaved or modified receipt bytes and metadata block replay before any charge',async t=>{
  const {rows,writes,context,save}=fixture(t);
  const saved=await save(),[original]=rows.values();
  rows.clear();
  await assert.rejects(replayCarrierPaid(saved,context),held);
  for(const patch of [{durable:false},{queued:false},{ready:false},{file:file('tampered')},
    {sha256:'1'.repeat(64)},{file:file(bytes,'image/jpeg')},{category:'pod'}]){
    rows.set(original.id,{...original,...patch});
    await assert.rejects(replayCarrierPaid(saved,context),held);
    assert.equal(rows.size,1);
  }
  assert.equal(writes.length,0);
});

test('an imported file with a recognized extension and no MIME type can replay',async t=>{
  const {writes,context,save}=fixture(t);
  const saved=await save({...form,file:file(bytes,'')});
  assert.deepEqual(await replayCarrierPaid(saved,context),report);
  assert.equal(writes[0].p_mime,'application/pdf');
});

test('release deletes only the acknowledged receipt for the same account, stop, hash and amount',async t=>{
  const {state,rows,context,save}=fixture(t);
  const saved={...await save(),state:'confirmed',result:report};
  rows.set('other',{id:'other',file:file('unrelated')});
  for(const patch of [{payer:'broker'},{load_id:'other'},{stop_key:'other'},{document_id:null},
    {amount_cents:12574},{sha256:'0'.repeat(64)}]){
    await releaseCarrierReceipt(saved,{...report,...patch},context);
  }
  await releaseCarrierReceipt(saved,report,{...context,scope:{...scope,operatorId:'other'}});
  state.current=false;
  await releaseCarrierReceipt(saved,report,context);
  assert.equal(rows.size,2);
  state.current=true;
  state.cleanupFailed=true;
  await assert.rejects(releaseCarrierReceipt(saved,report,context),/Cleanup unavailable/);
  assert.equal(rows.size,2);
  state.cleanupFailed=false;
  await releaseCarrierReceipt(saved,report,context);
  assert.deepEqual([...rows.keys()],['other']);
});
