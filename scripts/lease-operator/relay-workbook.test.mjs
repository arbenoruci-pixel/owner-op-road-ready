import assert from 'node:assert/strict';
import test from 'node:test';
import { crc32 } from 'node:zlib';
import { parseAmazon, parseXLSX } from '../../lib/rr-lease/report-import.js';
import { parseRelayWorkbook } from '../../lib/rr-lease/relay-workbook.js';

// Build the small, uncompressed XLSX parts in memory. No customer reports.
function zip(parts) {
  const local = [], directory = [];
  let offset = 0;
  for (const [path,xml] of Object.entries(parts)) {
    const name = Buffer.from(path), bytes = Buffer.from(xml), header = Buffer.alloc(30), record = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20,4);
    header.writeUInt32LE(crc32(bytes),14);
    header.writeUInt32LE(bytes.length,18);
    header.writeUInt32LE(bytes.length,22);
    header.writeUInt16LE(name.length,26);
    record.writeUInt32LE(0x02014b50);
    header.copy(record,6,4);
    record.writeUInt32LE(offset,42);
    local.push(header,name,bytes);
    directory.push(record,name);
    offset += header.length + name.length + bytes.length;
  }
  const end = Buffer.alloc(22), central = Buffer.concat(directory);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2,8);
  end.writeUInt16LE(directory.length / 2,10);
  end.writeUInt32LE(central.length,12);
  end.writeUInt32LE(offset,16);
  return Buffer.concat([...local,central,end]);
}

function sheet(rows) {
  return '<worksheet><sheetData>' + rows.map((row,i) => '<row>' + row.map((cell,j) =>
    '<c r="' + String.fromCharCode(65+j) + (i+1) + '" t="inlineStr"><is><t>' +
    String(cell).replaceAll('&','&amp;') + '</t></is></c>').join('') + '</row>').join('') + '</sheetData></worksheet>';
}

function workbook(change = () => {}) {
  const summary = [
    ['Carrier:', '', 'Fixture Trucking', 'Invoice #::', 'EX-100'],
    ['Work period::','Dec 27 - Jan 2, 2027'],
    ['Invoice total::','171.10'],
    ['Item','Completed','Cancelled','Base','Accesorials','Total'],
    ['Trips*','1.0','0','100','11.10','111.10'],
    ['Single Loads**','1','1','25','35','60'],
    ['Total','171.10'],
    ['Adjustment & Deductions Total:', '0'],
    ['Total','{amount=171.10, formattedAmount=$171,10}']
  ];
  const details = [
    ['Invoice Number','Block ID','Trip ID','Load ID','End Date','Route','Item Type','Base Rate','Fuel Surcharge','Tolls','Detention','TONU','Others','Gross Pay','Driver Name','Operator Type'],
    ['EX-100','','TR-A','LD-A','Dec 31, 2026','A->B','LOAD - COMPLETED',0,'4.05',0,0,0,0,'4.05'],
    ['EX-100','','TR-A','','Jan 1, 2027','','TOUR - COMPLETED',100,0,0,0,0,0,100],
    ['EX-100','','TR-A','LD-B','Jan 1, 2027','B->C','LOAD - COMPLETED',0,'6.05',1,0,0,0,'7.05'],
    ['EX-100','','','LD-C','Jan 2, 2027','D->E','LOAD - COMPLETED',25,3,0,1,0,1,30],
    ['EX-100','','','LD-D','Dec 27, 2026','A->D','LOAD - CANCELLED',0,0,0,0,30,0,30],
    [...Array(13).fill(''),'171.10'],
    [...Array(12).fill(''),'Paid Jan 6, 2027']
  ];
  const options = {summary,details,summaryExtra:'',detailsExtra:''};
  change(options);
  return zip({
    'xl/workbook.xml':'<sheets><sheet name="Payment Summary" r:id="s"/><sheet name="Payment Details" r:id="d"/></sheets>',
    'xl/_rels/workbook.xml.rels':'<Relationships><Relationship Id="s" Target="worksheets/sheet3.xml" Type="test/worksheet"/><Relationship Id="d" Target="worksheets/sheet4.xml" Type="test/worksheet"/></Relationships>',
    'xl/worksheets/sheet3.xml':sheet(summary).replace('</worksheet>','<mergeCells><mergeCell ref="A1:B1"/></mergeCells>'+options.summaryExtra+'</worksheet>'),
    'xl/worksheets/sheet4.xml':sheet(details).replace('</worksheet>',options.detailsExtra+'</worksheet>'),
  });
}

test('pending payment-date footer preserves earnings and never marks the driver paid', () => {
  const original=parseRelayWorkbook(workbook());
  const pending=workbook(({details})=>{details.at(-1)[12]='Pending Jan 6, 2027';});
  assert.deepEqual(parseRelayWorkbook(pending),original);
  assert.equal(Object.hasOwn(parseRelayWorkbook(pending),'paidOn'),false);
  assert.throws(()=>parseRelayWorkbook(workbook(({details})=>{details.at(-1)[12]='Pending unknown';})));
  assert.throws(()=>parseRelayWorkbook(workbook(({details})=>{details.push([...Array(12).fill(''),'Pending Jan 6, 2027']);})));
  assert.throws(()=>parseRelayWorkbook(workbook(({details})=>{details.at(-1)[13]='100';})));
});

test('Relay groups parent and child pay once, counts completed load IDs and keeps cancellations separate', () => {
  const {items,...statement} = parseRelayWorkbook(new Uint8Array(workbook()));
  assert.deepEqual(statement,{
    carrier:'Fixture Trucking', invoiceId:'EX-100', periodStart:'2026-12-27', periodEnd:'2027-01-02',
    grossCents:17110, baseCents:12500, fuelCents:1310, otherCents:300, tonuCents:3000,
    tripCount:1, blockCount:0, singleCount:1, completedCount:3, tonuCount:1,
    driverName:null, requiresDriverConfirmation:true
  });
  assert.deepEqual(items.map(item => [item.type,item.id,item.grossCents]),[
    ['trip','TR-A',11110],['single','LD-C',3000],['tonu','LD-D',3000]
  ]);
  assert.deepEqual(items[0].loads,[
    {id:'LD-A',date:'2026-12-31',route:'A->B',grossCents:405},
    {id:'LD-B',date:'2027-01-01',route:'B->C',grossCents:705}
  ]);
  assert.equal(items[0].date,'2027-01-01');
  assert.deepEqual(items[1].loads,[]);
  assert.deepEqual(items[2].loads,[]);
});

test('Relay rejects mismatched names, mixed invoices, duplicates, unsupported payouts and incomplete weeks', () => {
  const cases = [
    [({details:d}) => { d[1][14]='Test Driver'; d[4][14]='Different Driver'; },/Multiple drivers/],
    [({details:d}) => { d[1][15]='Team'; },/Team loads/],
    [({summary:s}) => { s.push(['Driver Name:', 'Test Driver'], ['Driver:', 'Another Driver']); },/Multiple drivers/],
    [({details:d}) => { d[0][14]='Driver ID'; d[1][14]='D1'; d[2][14]='D2'; },/Multiple driver IDs/],
    [({details:d}) => { d[1][0]='EX-200'; },/invoice numbers/],
    [({details:d}) => { d[4][3]='LD-B'; },/Duplicate Relay load/],
    [({details:d}) => { d[3][2]='UNKNOWN'; },/Incomplete Relay/],
    [({details:d}) => { d[5][11]=0; d[5][7]=30; },/cancellation/],
    [({details:d}) => { d[4][8]='3.01'; },/component total/],
    [({details:d}) => { d[4][4]='Jan 3, 2027'; },/outside/],
    [({details:d}) => { d[6][13]='190.00'; },/does not reconcile/],
    [({summary:s}) => { s[1][1]='Dec 28 - Jan 3, 2027'; },/Sunday through Saturday/],
    [({summary:s}) => { s[4][1]='2'; },/disagree/],
    [({summary:s}) => { s[6][1]='1.10'; },/totals do not match/],
    [({summary:s}) => { s[7][1]='15.00'; },/adjustments/],
    [options => { options.summaryExtra='<f>10+10</f>'; },/Formula/],
    [options => { options.detailsExtra='<mergeCell ref="A2:B2"/>'; },/merged cells/],
  ];
  for (const [change,error] of cases) assert.throws(() => parseRelayWorkbook(workbook(change)),error);
});

test('Relay exposes explicit driver names and keeps legacy Payment Details-only imports intact', () => {
  const bytes = workbook(({summary,details}) => { summary.push(['Driver:', 'Example Driver']); details[1][14]='EXAMPLE DRIVER'; });
  assert.equal(parseRelayWorkbook(bytes).driverName,'example driver');
  assert.equal(parseXLSX(bytes).length,8);
  const legacy = parseAmazon(bytes,'xlsx');
  assert.equal(legacy.reportTotalCents,17110);
  assert.equal(legacy.rows.length,3);
  assert.equal(legacy.paymentReportedOn,'2027-01-06');
  assert.equal(legacy.rows[2].review_reason,'Unsupported Relay item type');
});

test('Relay API re-parses the file, checks owner terms, verifies saved PDFs and handles repeats',async()=>{
  const {relayWeekHandler}=await import('../../lib/rr-lease/relay-week-api.js');
  const {reportDigest}=await import('../../lib/rr-lease/report-import.js');
  const id='00000000-0000-4000-8000-000000000123';
  const result={reportId:'report',draftId:'draft'};
  const bytes=workbook();
  const quote={carrierName:'Fixture Trucking',driverName:'Fixture Driver',companyName:'Example LLC',status:'preview',
    feeCents:1369,feeBps:800,insuranceCents:0,eldCents:0,recoveryCents:50,recoveryRemainingCents:0,recoveryOpeningCents:50,
    recoveryInvoiceId:'EX-1',netCents:15691,stamp:'a'.repeat(64),payDate:'2027-01-07'};
  let writes=0,saved=false,verify=false;
  const auth=()=>({token:'synthetic',client:{
    auth:{getUser:async()=>({data:{user:{id,email_confirmed_at:'2026-01-01'}}})},
    rpc:async(name,args)=>{
      if(name==='rr_company_relay_quote')return {data:saved && verify ? {...quote,...result,status:'existing'} : quote};
      assert.equal(name,'rr_company_relay_save');
      writes++;
      assert.equal(args.p_sha256,reportDigest(bytes));
      assert.equal(args.p_gross,17110);
      assert.equal(args.p_start,'2026-12-27');
      assert.equal(args.p_invoice,'EX-100');
      for(const key of ['p_report','p_draft','p_recovery'])assert.equal(Buffer.from(args[key],'base64').toString('ascii',0,5),'%PDF-');
      saved=true;
      return {data:{status:'saved',...result}};
    }
  }});
  const req=(action,headers={},body=bytes)=>new Request('https://fixture.test/?operatorId='+id+'&action='+action,
    {method:'POST',headers:{'content-type':'application/octet-stream',...headers},body});
  const run=relayWeekHandler(auth);
  const verified={'X-Relay-Stamp':quote.stamp,'X-Relay-Confirmed':'yes','X-Relay-Recovery':'yes'};
  assert.equal((await relayWeekHandler()(req('preview'))).status,401);
  assert.equal((await run(req('preview',{},Buffer.from('invalid')))).status,422);
  assert.equal((await run(req('preview',{},workbook(({details})=>{details[1][14]='Other Driver';})))).status,422);
  assert.equal((await run(req('preview',{},workbook(({summary})=>{summary[0][2]='Other Company';})))).status,422);
  const model=await (await run(req('preview'))).json();
  assert.equal(model.completedCount,3);
  assert.equal(model.driverName,quote.driverName);
  assert.equal((await run(req('save',{...verified,'X-Relay-Stamp':'changed'}))).status,409);
  assert.equal((await run(req('save',{...verified,'X-Relay-Recovery':'no'}))).status,409);
  assert.equal((await run(req('save',{...verified,'X-Relay-Confirmed':'no'}))).status,409);
  assert.equal(writes,0);
  assert.equal((await run(req('save',verified))).status,503);
  verify=true;
  assert.equal((await (await run(req('save',verified))).json()).status,'existing');
  assert.equal(writes,1);
  saved=false;
  assert.deepEqual(await (await run(req('save',verified))).json(),{status:'saved',...result});
});

// A trip cancellation has no child loads and is paid once, in the Trips category.
test('Relay reconciles cancelled tours separately from standalone cancellations', () => {
  const make = (change = () => {}) => workbook(({summary,details}) => {
    summary[4].splice(2,4,'1','100','41.10','141.10');
    summary[5].splice(2,4,'0','25','5','30');
    const row = details[5];
    row[2]='TR-B'; row[3]=''; row[5]=''; row[6]='TOUR - CANCELLED';
    change(row,summary,details);
  });
  const result = parseRelayWorkbook(make());
  assert.equal(result.grossCents,17110);
  assert.equal(result.tonuCents,3000);
  assert.equal(result.tonuCount,1);
  assert.equal(result.tripCount,1);
  assert.equal(result.completedCount,3);
  assert.equal(result.items[2].type,'tonu');
  assert.equal(result.items[2].id,'TR-B');
  assert.equal(result.items[2].cancelledTrip,true);
  assert.equal(parseRelayWorkbook(make(r=>{r[6]='TRIP - CANCELED';})).tonuCount,1);
  for (const change of [
    r=>{r[2]='';}, r=>{r[3]='LD-D';}, r=>{r[2]='TR-A';}, r=>{r[2]='LD-A';},
    r=>{r[11]=29;r[7]=1;}, r=>{r[6]='LOAD - CANCELLED';},
    (r,s)=>{s[4][2]='0';s[5][2]='1';},
    (r,s,d)=>{d.splice(5,0,[...r]);},
    (r,s,d)=>{d[1][2]='TR-B';}
  ]) assert.throws(()=>parseRelayWorkbook(make(change)));
});
