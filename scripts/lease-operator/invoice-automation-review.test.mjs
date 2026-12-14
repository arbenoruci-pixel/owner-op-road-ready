import test from 'node:test';
import assert from 'node:assert/strict';
import {automaticInvoiceState,readAutomaticInvoice,automaticInvoiceReasons} from '../../app/operator/invoiceAutomationReview.js';
const state={owner:true,enabled:true,future_only:true,recipient:'ffg@firstlinefundinggroup.com',
 loads:[{load_id:'load',status:'pending',manual_allowed:false,can_review:false,can_revoke:true,blocking_reasons:[]}]};
test('automation state binds one current load and explicit server permissions',()=>{
 assert.equal(automaticInvoiceState(state,'load').manual_allowed,false);
 for(const changed of [{...state,owner:false},{...state,recipient:'other@example.test'},
  {...state,loads:[]},{...state,loads:[...state.loads,...state.loads]},
  {...state,loads:[{...state.loads[0],load_id:'other'}]},
  {...state,loads:[{...state.loads[0],manual_allowed:null}]},
  {...state,loads:[{...state.loads[0],can_review:null}]},
  {...state,loads:[{...state.loads[0],status:'unrecognized'}]}])assert.equal(automaticInvoiceState(changed,'load'),null);
});
test('unavailable automation remains unknown and never invents approval',async()=>{
 assert.equal(await readAutomaticInvoice({rpc:async()=>({error:{message:'offline'}})},'load'),null);
 assert.equal(await readAutomaticInvoice({rpc:async()=>{throw Error('offline');}},'load'),null);
 assert.equal(automaticInvoiceReasons(['private source body']),'Review the current invoice requirements.');
});
test('authorized reviewer reads manual permissions without owner automation controls',()=>{
 const reviewer={...state,owner:false,loads:[{...state.loads[0],status:'none',manual_allowed:true,can_review:false,can_revoke:false}]};
 assert.equal(automaticInvoiceState(reviewer,'load').manual_allowed,true);
 assert.equal(automaticInvoiceState({...reviewer,loads:[{...reviewer.loads[0],status:'pending',manual_allowed:false}]},'load').manual_allowed,false);
 for(const key of ['can_review','can_revoke'])assert.equal(automaticInvoiceState({...reviewer,loads:[{...reviewer.loads[0],[key]:true}]},'load'),null);
 assert.equal(automaticInvoiceState({...reviewer,owner:'false'},'load'),null);
 assert.equal(automaticInvoiceState(reviewer,'another-load'),null);
});
