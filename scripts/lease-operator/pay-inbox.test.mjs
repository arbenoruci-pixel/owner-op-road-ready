import test from 'node:test';
import assert from 'node:assert/strict';
import {settlementInbox} from '../../app/operator/payInbox.js';

const period = {report:{id:'source'},draft:{id:'draft'},invoiceId:'first',periodStart:'2026-11-22',
  periodEnd:'2026-11-28',grossCents:20000,netCents:12000};

test('week inbox uses the covered dates, opens one row per week and tracks revised originals', () => {
  const older = {...period,invoiceId:'older',periodStart:'2026-11-15',periodEnd:'2026-11-21'};
  const [recent, previous] = settlementInbox([older,period],[]);
  assert.deepEqual([recent.key,previous.key],['2026-11-23','2026-11-16']);
  assert.equal(recent.amount,12000);
  assert.equal(recent.status,'Draft');
  assert.notEqual(recent.version,settlementInbox([{...period,draft:{id:'revised'}}],[])[0].version);
  const second = {...period,invoiceId:'second',report:{id:'second-doc'}};
  const [multiple] = settlementInbox([period,second],[]);
  assert.equal(multiple.periods.length,2);
  assert.equal(multiple.amount,undefined);
  assert.equal(multiple.version,settlementInbox([second,period],[])[0].version);
});

test('undated original stays available without an invented date or payout', () => {
  const original = {...period,periodEnd:null,periodStart:null,report:{id:'old',title:'Archived report'},draft:null,netCents:null};
  const rows = settlementInbox([original,period],[]);
  assert.equal(rows[1].date,'Archived report');
  assert.equal(rows[1].amount,null);
  assert.equal(rows[1].status,'');
});

test('work and fuel appear before a settlement, without creating a payable or duplicating its week', () => {
  const activity = [{id:'fuel',date:'2026-12-03'},{id:'load',date:'2026-12-01'},{id:'prior',date:'2026-11-27'}];
  const [work, settled] = settlementInbox([period],[],activity);
  assert.equal(work.key,'2026-11-30');
  assert.equal(work.status,'Awaiting settlement');
  assert.equal(work.amount,undefined);
  assert.deepEqual(work.activity,['fuel','load']);
  assert.equal(settled.amount,12000);
  assert.equal(settled.version,settlementInbox([period],[])[0].version);
});

test('published driver statements open the exact PDF and drafts and source reports retain week details', () => {
  const released = {...period,draft:{id:'driver-pdf',title:'Driver settlement',file_name:'issued.pdf'}};
  const [ready] = settlementInbox([released],[]);
  assert.deepEqual(ready.openDocument,{walletId:'driver-pdf'});
  assert.equal(ready.status,'Statement ready');
  assert.equal(settlementInbox([period],[])[0].openDocument,undefined);
  assert.equal(settlementInbox([{...period,draft:null}],[])[0].openDocument,undefined);
  assert.equal(settlementInbox([released,{...released,invoiceId:'second'}],[])[0].openDocument,undefined);
});

test('only a verified payment earns the paid date and matching statement originals take priority', () => {
  const paid = {settlement_id:'driver-123',week_start:'2026-11-23',status:'paid',load_count:3,
    invoice_gross_cents:10000,fee_eligible_gross_cents:10000,lumper_reimbursement_cents:0,credit_cents:0,
    estimated_net_cents:9200,verified_net_cents:9200,net_cents:9200,negative_balance_cents:0};
  const proof = {id:paid.settlement_id,status:'paid',paid_at:'2026-11-30T16:00:00Z',payment_reference:'posted',payment_amount_cents:9200};
  const doc = {id:'original',slot_key:'settlement.2026-11-23.driver-123',title:'Issued settlement'};
  const [row] = settlementInbox([], [paid], [], [proof], [doc]);
  assert.equal(row.status,'Paid');
  assert.equal(row.paidDate,'Nov 30, 2026');
  assert.deepEqual(row.openDocument,{walletId:'original'});
  const [pending] = settlementInbox([], [paid], [], [{...proof,payment_amount_cents:8000}]);
  assert.equal(pending.status,'Payment details pending');
  assert.equal(pending.paidDate,undefined);
  assert.deepEqual(pending.openDocument,{statementId:'driver-123'});
});

test('saved standalone wallet statements keep their own coverage, and never guess the amount', () => {
  const doc = {id:'attached',slot_key:'settlement.2026-12-02.case-1',title:'Driver settlement | Nov 22–28, 2026'};
  const [row] = settlementInbox([],[],[],[],[doc]);
  assert.equal(row.key,'2026-11-23');
  assert.equal(row.amount,undefined);
  assert.deepEqual(row.openDocument,{walletId:'attached'});
  const [archive] = settlementInbox([],[],[],[],[{...doc,title:'Archived driver statement'}]);
  assert.equal(archive.date,'Archived driver statement');
  assert.deepEqual(archive.openDocument,{walletId:'attached'});
});

const office = {id:'week-draft',slot_key:'settlement.2026-11-30.freight-office',
  title:'Draft | Nov 30, 2026 – Dec 6, 2026 | $2,374.88 net'};
const provisional = {settlement_id:'road-ready',week_start:'2026-11-30',status:'draft',load_count:0,
  invoice_gross_cents:0,fee_eligible_gross_cents:0,lumper_reimbursement_cents:0,credit_cents:0,
  estimated_net_cents:-22053,verified_net_cents:0,net_cents:null,negative_balance_cents:22053};

test('a shared office PDF replaces an incomplete draft and opens directly, even without a ledger', () => {
  for (const ledger of [[],[provisional]]) {
    const rows = settlementInbox([],ledger,[{id:'fuel',date:'2026-12-01'}],[],[office]);
    assert.equal(rows.length,1);
    const [row] = rows;
    assert.equal(row.status,'Draft from office');
    assert.equal(row.amount,237488);
    assert.equal(row.paidDate,undefined);
    assert.deepEqual(row.statements,[]);
    assert.deepEqual(row.openDocument,{walletId:office.id});
    assert.equal(row.walletStatements[0].doc.id,office.id);
    const [replacement] = settlementInbox([],ledger,[],[],[{...office,id:'revision-2'}]);
    assert.notEqual(row.version,replacement.version);
  }
});

test('issued and paid statements take priority over a draft shared with the same driver', () => {
  for (const status of ['issued','paid']) {
    const ledger = {...provisional,status,verified_net_cents:9000,net_cents:9000,negative_balance_cents:0,
      invoice_gross_cents:10000,fee_eligible_gross_cents:10000,estimated_net_cents:9000};
    const payments = [{id:ledger.settlement_id,status:'paid',paid_at:new Date(Date.now()-60000).toISOString(),
      payment_reference:'proof',payment_amount_cents:9000}];
    const [row] = settlementInbox([],[ledger],[],payments,[office]);
    assert.equal(row.status,status === 'paid' ? 'Paid' : 'Statement ready');
    assert.equal(row.amount,9000);
    assert.deepEqual(row.openDocument,{statementId:'road-ready'});
    assert.equal(row.walletStatements,undefined);
  }
});

test('stale, unready and mismatched office files cannot take over another week', () => {
  for (const change of [{is_ready:false},{is_current:false},{slot_key:'settlement.2026-11-23.freight-office'},
    {title:'Draft | Nov 30, 2026 – Dec 6, 2026 | unknown net'},{title:'Draft | Dec 1, 2026 – Dec 6, 2026 | $5.00 net'}]) {
    assert.deepEqual(settlementInbox([],[],[],[],[{...office,...change}]),[]);
  }
});

test('office payment takes precedence over prior draft PDF and provisional fuel, preserving the original',()=>{
  const week='2024-12-02';
  const doc={...office,slot_key:'settlement.'+week+'.freight-office',title:'Draft | Dec 2, 2024 – Dec 8, 2024 | $6,703.28 net'};
  const receipt={week_start:week,paid_at:'2024-12-09T05:30:00Z',payment_amount_cents:670328};
  for(const statements of [[],[{...provisional,week_start:week}]]){
    const [paid,...more]=settlementInbox([],statements,[],[],[doc],[receipt]);
    assert.equal(more.length,0);
    assert.equal(paid.amount,670328);
    assert.equal(paid.status,'Paid');
    assert.equal(paid.paidDate,'Dec 8, 2024');
    assert.equal(paid.markedPaid,true);
    assert.equal(paid.openDocument,null);
    assert.equal(paid.walletStatements[0].doc.id,doc.id);
    assert.equal(paid.statements.length,0);
  }
  for(const invalid of [{payment_amount_cents:0},{paid_at:'2099-01-01T00:00Z'},{paid_at:'invalid'},{paid_at:'2024-12-02T04:00Z'}]){
    const [draft]=settlementInbox([],[],[],[],[doc],[{...receipt,...invalid}]);
    assert.equal(draft.status,'Draft from office');
  }
});
