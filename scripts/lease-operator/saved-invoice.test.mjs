import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {canEmailSavedInvoice,readSavedInvoice} from '../../app/operator/savedInvoice.js';

const load={id:'invoice-load',load_number:'31436-17550',gross_cents:360000};
const bytes=Buffer.from('%PDF-1.7\nInvoice NEX-31436-17550 | USD 3600.00\nRate confirmation and signed POD\n%%EOF');
const doc={id:'issued-pdf',load_id:load.id,kind:'invoice',file_name:'NEX-31436-17550.pdf',
  mime_type:'application/pdf',storage_backend:'database',chunk_count:1,byte_size:bytes.length,
  sha256:createHash('sha256').update(bytes).digest('hex'),is_current:true,is_ready:true};
const billing={load_id:load.id,status:'invoiced',revision:1,invoice_number:'NEX-31436-17550',
  invoice_total_cents:360000,source:'outlook',firstlineDelivery:'failed',can_edit:true,canConfirmDelivery:true};
function fixture({current=doc,fresh=billing,original=bytes}={}){
  const calls=[];
  const client={
    from(table){
      assert.equal(table,'rr_lease_documents');const filters={};
      return {select(){return this;},eq(key,value){filters[key]=value;return this;},
        async single(){calls.push(['document',filters]);return {data:current};}};
    },
    async rpc(name,args){
      calls.push([name,args]);
      if(name==='rr_lease_download_chunk')return {data:original.toString('base64')};
      if(name==='rr_company_billing_status')return {data:[fresh]};
      throw Error('Unexpected mutation or RPC '+name);
    },
  };
  return {client,calls};
}
test('received, pending and paid invoices remain viewable without a resend action',()=>{
  for(const firstlineDelivery of ['pending','received',null])
    assert.equal(canEmailSavedInvoice({...billing,firstlineDelivery},load.id),false);
  assert.equal(canEmailSavedInvoice({...billing,status:'paid'},load.id),false);
  assert.equal(canEmailSavedInvoice(billing,'another-load'),false);
  assert.equal(canEmailSavedInvoice({...billing,can_edit:false,canConfirmDelivery:false},load.id),false);
  assert.equal(canEmailSavedInvoice(billing,load.id),true);
  assert.equal(canEmailSavedInvoice({...billing,status:'none'},load.id),true);
});
test('reopening the $3600 issued PDF preserves its exact bytes and performs no billing writes',async()=>{
  const {client,calls}=fixture({fresh:{...billing,firstlineDelivery:'received'}});
  const file=await readSavedInvoice(client,load,doc);
  assert.equal(file.name,doc.file_name);assert.equal(file.type,'application/pdf');
  assert.deepEqual(Buffer.from(await file.arrayBuffer()),bytes);
  assert.deepEqual(calls.map(c=>c[0]),['document','rr_lease_download_chunk']);
});
test('manual sharing verifies current billing after downloading the original',async()=>{
  const {client,calls}=fixture();
  const file=await readSavedInvoice(client,load,doc,{forEmail:true,billing});
  assert.deepEqual(Buffer.from(await file.arrayBuffer()),bytes);
  assert.deepEqual(calls.map(c=>c[0]),['document','rr_lease_download_chunk','rr_company_billing_status']);
});
test('a later receipt or changed billing prevents preparing another email',async()=>{
  for(const fresh of [{...billing,firstlineDelivery:'received'}, {...billing,firstlineDelivery:'pending'},
    {...billing,revision:2},{...billing,invoice_total_cents:365000}]){
    const {client}=fixture({fresh});
    await assert.rejects(readSavedInvoice(client,load,doc,{forEmail:true,billing}),/FirstLine status changed/);
  }
});
test('replaced, foreign and corrupted files never become the saved invoice attachment',async()=>{
  for(const change of [{is_current:false},{sha256:'0'.repeat(64)},{load_id:'another-load'}]){
    const {client}=fixture({current:{...doc,...change}});
    await assert.rejects(readSavedInvoice(client,load,doc),/saved invoice changed/);
  }
  await assert.rejects(readSavedInvoice(fixture().client,load,{...doc,kind:'pod'}),/current saved invoice/);
  await assert.rejects(readSavedInvoice(fixture({original:Buffer.from('invalid')}).client,load,doc),/size differs/);
});
