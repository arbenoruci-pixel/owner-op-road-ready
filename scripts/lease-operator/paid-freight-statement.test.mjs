import test from 'node:test';
import assert from 'node:assert/strict';
import {paidFreightSnapshot} from '../../app/operator/paidFreightSnapshot.js';
import {settlementInbox} from '../../app/operator/payInbox.js';
import {buildWeeklyStatement,WEEKLY_SETTLEMENT_TEMPLATE} from '../../app/operator/weeklyStatement.js';
import {PDFDocument} from 'pdf-lib';

const week='2025-12-15';
const receipt={operator_id:'driver-A',week_start:week,paid_at:'2025-12-22T18:45:00Z',payment_amount_cents:87500};
const entry={status:'POSTED',settlement_id:'draft',paid_by:'carrier'};
const raw={...receipt,driver_name:'Test Driver',company_name:'Test Trucking',status:'draft',settlement_id:'draft',
  loads:[{id:'trip',load_number:'123',settlement_id:'draft',delivery_date:'2025-12-22',actual_delivery_date:'2025-12-22',
    cutoff_week:week,status:'delivered',pod_complete:true,billing_channel:'FIRSTLINE_FACTORED',gross_cents:100000,share_bps:9200}],
  ledger:[
    {...entry,id:'load',entry_type:'FREIGHT',load_id:'trip',fee_bps:800,amount_cents:100000,driver_effect_cents:92000},
    {...entry,id:'insurance',entry_type:'INSURANCE',amount_cents:-3300,driver_effect_cents:-3300},
    {...entry,id:'eld',entry_type:'ELD',amount_cents:-1200,driver_effect_cents:-1200},
    {...entry,id:'fuel',entry_type:'FUEL',source_wallet_document_id:'f',status:'DRAFT',paid_by:'operator',amount_cents:4000,driver_effect_cents:0}],
  receipts:[{id:'f',issued_on:'2025-12-14',deferred_to:week,is_ready:true}],
  schedules:[{kind:'insurance',paid_by:'carrier',weekly_cents:3300}],extras:[],reviews:[]};
const snapshot=(data)=>paidFreightSnapshot(receipt.operator_id,receipt,data);

test('payment opens the fixed paid template even with no archived PDF and a provisional ledger',async()=>{
  const [row]=settlementInbox([],[{week_start:week,status:'draft',settlement_id:'draft'}],[],[],[],[receipt]);
  assert.equal(row.status,'Paid');
  assert.equal(row.statements.length,0);
  const paid=paidFreightSnapshot(receipt.operator_id,row.officePayment,raw);
  assert.equal(paid.status,'Paid');
  assert.equal(paid.statementDate,null);
  assert.deepEqual(paid.warnings,['Payment recorded on Dec 22, 2025.']);
  assert.deepEqual(paid.lines.map(l=>l.amountCents),[100000,-8000,0,-3300,-1200]);
  assert.equal(paid.netCents,87500);
  const pdf=await PDFDocument.load(await (await buildWeeklyStatement(paid)).arrayBuffer());
  assert.equal(pdf.getSubject(),WEEKLY_SETTLEMENT_TEMPLATE);
  assert.equal(pdf.getSubject(),'narta-weekly-settlement-v1');
});

test('earlier office weeks retain one-time items and scheduled insurance without reading live drafts',()=>{
  const data={...raw,ledger:[raw.ledger[0]],receipts:[],extras:[{kind:'eld',description:'Equipment',amount_cents:1200}]};
  const paid=snapshot(data);
  assert.deepEqual(paid.lines.map(l=>l.amountCents),[100000,-8000,-3300,-1200]);
  assert.equal(paid.lines.at(-1).label,'Equipment');
  assert.equal(paid.netCents,receipt.payment_amount_cents);
});

test('never relabel another week, a changed draft or an incomplete receipt as paid',()=>{
  for(const patch of [{operator_id:'driver-B'},{week_start:'2025-12-08'},{payment_amount_cents:87501},
    {paid_at:'2025-12-23T00:00:00Z'},{ledger:raw.ledger.slice(0,2)},{loads:[]},{receipts:[]},
    {loads:[...raw.loads,raw.loads[0]]},{ledger:[...raw.ledger,raw.ledger[2]]}]){
    assert.throws(()=>snapshot({...raw,...patch}));
  }
  assert.throws(()=>snapshot(null));
  assert.throws(()=>paidFreightSnapshot('driver-B',receipt,raw));
});
