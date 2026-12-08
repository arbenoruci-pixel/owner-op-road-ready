import test from 'node:test';
import assert from 'node:assert/strict';
import {rateLayoutIndex,learnRateRules,applyRateRules} from '../../app/operator/rateLayoutMemory.js';

const pages=(rows,source='pdf-text-layer')=>[{number:1,observations:[{source,lines:rows.map(r=>typeof r==='string'?{text:r}:r)}]}];
const classify=(rows,source)=>rateLayoutIndex(pages(rows,source));
const example=(suffix='1',broker='Sample Freight')=>[
  'Rate confirmation','Freight Broker: '+broker,'Trip Code: TR-000'+suffix,'All-in carrier compensation: $1,12'+suffix+'.00',
  'Ship from facility: Origin '+suffix,'Pickup address: '+suffix+' Sample St, Chicago, IL 60601',
  'PU release number: PU-0'+suffix,'Pickup appointment: 12/0'+suffix+'/2026 1400',
  'Consignee name: Warehouse '+suffix,'Ship to address: '+suffix+' Main St, Madison, WI 53703',
  'Delivery Ref: D-00'+suffix,'Delivery window: 12/1'+suffix+'/2026 0700–1000',
  'Operations email: dispatch'+suffix+'@sample.example','Broker phone: 312-555-010'+suffix,
];
const verified={
  broker:'Sample Freight',loadNumber:'TR-0001',gross:'1121.00',pickupPlace:'Origin 1',pickup:'1 Sample St, Chicago, IL 60601',
  pu:'PU-01',pickupWindow:'12/01/2026 1400',deliveryPlace:'Warehouse 1',delivery:'1 Main St, Madison, WI 53703',
  del:'D-001',deliveryWindow:'12/11/2026 0700–1000',brokerEmail:'dispatch1@sample.example',brokerPhone:'312-555-0101',
};

test('only hashed field anchors are saved and later sheets propose their own values',async()=>{
  const index=await classify(example()),newer=await classify(example('2'));
  const rules=learnRateRules(index,verified);
  assert.match(index.key,/^[a-f0-9]{64}$/);assert.equal(index.key,newer.key);
  assert.equal(rules.length,13);
  for(const rule of rules){assert.deepEqual(Object.keys(rule).sort(),['anchor','field']);assert.match(rule.anchor,/^[a-f0-9]{64}$/);}
  assert.doesNotMatch(JSON.stringify(rules),/TR-0001|Origin 1|1121|@sample|Sample Freight|Main St/);
  const reading=Object.freeze({broker:'Sample Freight',deliveryPlace:'Manually selected',pickup:'',gross:null});
  const added=applyRateRules(newer,rules,reading);
  assert.equal(added.loadNumber,'TR-0002');assert.equal(added.gross,'1122.00');assert.equal(added.pu,'PU-02');
  assert.equal(added.brokerEmail,'dispatch2@sample.example');assert.equal(added.brokerPhone,'312-555-0102');
  assert.equal(added.deliveryWindow,'12/12/2026 0700–1000');assert.ok(!('deliveryPlace' in added)&&!('broker' in added));
  assert.deepEqual(applyRateRules(index,rules,{}),verified);
});

test('a different broker, layout or read identity cannot reuse rules',async()=>{
  const index=await classify(example()),rules=learnRateRules(index,verified);
  for(const rows of [example('2','Other Brokerage'),example().map(s=>s.replace('@sample.','@other.')),
    example().map(s=>s.replace('Trip Code','Shipment Code'))]){
    const other=await classify(rows);
    assert.notEqual(other.key,index.key);assert.deepEqual(applyRateRules(other,rules,{}),{});
  }
  for(const current of [{broker:'Other company'},{loadNumber:'SECOND-009'},{invalidDocument:true},{identifiedRate:false},
    {warnings:['Different load number values found. Check the original.']}])assert.deepEqual(applyRateRules(index,rules,current),{});
  assert.equal(await classify(example().slice(1)),null);
  assert.equal(await classify([...example(),'Load #: OTHER-12']),null);
  assert.equal(await classify([...example(),'Bill of lading']),null);
  assert.equal(await classify([...example(),'Broker: Other Broker']),null);
  const domainOnly=example().filter(s=>!s.startsWith('Freight Broker:'));
  assert.ok(await classify(domainOnly));
  assert.equal(await classify(domainOnly.map(s=>s.replace('@sample.example','@gmail.com'))),null);
  assert.equal(await classify(domainOnly.filter(s=>!s.includes('@'))),null);
});

test('only verified matches can be taught and missing, uncertain and competing values stay empty',async()=>{
  const index=await classify(example()),form=new FormData();
  form.set('gross','1,121.00');form.set('pu','Not printed');form.set('loadNumber','TR-0001');
  const rules=learnRateRules(index,form);
  assert.deepEqual(rules.map(r=>r.field).sort(),['gross','loadNumber']);
  assert.deepEqual(learnRateRules(null,form),[]);assert.deepEqual(applyRateRules(null,rules,{}),{});
  const updated=example('2').map((text,i)=>({text,confidence:i===2?.28:.96}));
  const ocr=await classify(updated,'existing-phone-ocr');
  assert.deepEqual(applyRateRules(ocr,rules,{}),{gross:'1122.00'});
  for(const amount of ['','pending','$14.00 per pallet','$1,122.00 CAD','€1,122.00']){
    const rows=example('2');rows[3]='All-in carrier compensation: '+amount;
    assert.deepEqual(applyRateRules(await classify(rows),rules,{}),{loadNumber:'TR-0002'});
  }
  const competing=await classify([...example(),'Total Carrier Pay: $5,000.00','PU release number: PU-02']);
  assert.deepEqual(learnRateRules(competing,{gross:verified.gross,pu:verified.pu}),[]);
  assert.deepEqual(applyRateRules(index,[{field:'gross',anchor:rules.find(r=>r.field==='loadNumber').anchor}],{}),{});
});

test('PO, fee, vehicle, billing and unit-price cells never supply a dispatch field',async()=>{
  const rows=['Carrier Rate Confirmation','Broker: Sample Freight','Pickup name: Warehouse','Order #: 001234',
    'PO #: 12345','Trailer number: 12345','Detention fee: $350.00','Rate per mile: $350.00','Carrier rate: $350.00','PER MILE',
    'Billing email: ar@sample.example','Dispatch email: invoices@sample.example','Ref: 12345'];
  const index=await classify(rows);
  assert.deepEqual(learnRateRules(index,{loadNumber:'12345',pu:'12345',gross:'350.00',brokerEmail:'invoices@sample.example'}),[]);
  const suggestions=applyRateRules(index,learnRateRules(index,{loadNumber:'001234',pickupPlace:'Warehouse'}),{extraStops:[{}]});
  assert.deepEqual(suggestions,{loadNumber:'001234'});
});

test('only a unique right-hand value aligned to its label is eligible',async()=>{
  const cell=(text,x,y=.25)=>({text,box:{x,y,width:.1,height:.015}});
  const rows=['Rate Confirmation','Broker: Sample Freight','Total Carrier Pay: $900.00'];
  const index=await classify([...rows,cell('Trip Code:',.1),cell('TR-123',.27)]);
  const rules=learnRateRules(index,{loadNumber:'TR-123'});
  assert.equal(rules.length,1);
  const reuse=(...cells)=>classify([...rows,cell('Trip Code:',.1),...cells]).then(idx=>applyRateRules(idx,rules,{}));
  assert.deepEqual(await reuse(cell('TR-888',.27)),{loadNumber:'TR-888'});
  assert.deepEqual(await reuse(cell('TR-888',.27,.29)),{});
  assert.deepEqual(await reuse(cell('TR-888',.27),cell('TR-999',.4)),{});
  assert.deepEqual(await reuse(cell('PO:',.27),cell('12345',.4)),{});
  assert.deepEqual(await reuse(cell('TR-888',.38)),{});
});

test('a confirmed unusual key learns its own anchor without borrowing a PO or pickup number',async()=>{
  const custom=number=>['Rate Confirmation','Broker: Sample Freight','Haul key: '+number,
    'PO Number: 777777','P.O. key: 777777','Customer ID: 777777','Pickup key: 777777',
    'Delivery code: D-19','Total Carrier Pay: $1,200.00'];
  const first=await classify(custom('XA-991'));
  const rules=learnRateRules(first,{loadNumber:'XA-991',gross:'1200'});
  assert.deepEqual(rules.map(r=>r.field).sort(),['gross','loadNumber']);
  assert.deepEqual(learnRateRules(first,{loadNumber:'777777'}),[]);
  assert.deepEqual(applyRateRules(await classify(custom('XA-992')),rules,{}),{loadNumber:'XA-992',gross:'1200.00'});
  assert.deepEqual(applyRateRules(await classify(custom('')),rules,{gross:'1200.00'}),{});
  assert.equal(await classify([...custom('XA-992'),'Ticket key: XY-002']),null);
});

test('the branded operations column, not the separate terms or billing address, anchors a scanned sheet',async()=>{
  const sheet=(id,ops)=>[
    {number:1,observations:[{source:'existing-phone-ocr',lines:[{text:'Rate Confirmation Agreement for Scotlynn USA Division',confidence:.95}]}]},
    {number:2,observations:[{source:'existing-phone-ocr',lines:['Rate Confirmation','Scotlynn USA Division V20.3',
      'Operations Contact',ops,'Billing Contact','accounts@scotlynn.com','Carrier: Sample Fleet',
      'Stop Details','PU 1 Name: Example Plant','Address: 100 Sample Blvd','MADISON WI 53703','Ref: PU '+id,
      'Stop Details','SO 2 Name: Example Customer','Address: 120 Test Drive','CHICAGO IL 60601',
      'Total Carrier Pay: $1,280.00','Order: '+id].map(text=>({text,confidence:.95}))}]},
  ];
  const first=await rateLayoutIndex(sheet('1111122','team1@scotlynn.com'));
  const second=await rateLayoutIndex(sheet('1111133','team2@scotlynn.com'));
  const rules=learnRateRules(first,{loadNumber:'1111122',brokerEmail:'team1@scotlynn.com',pu:'1111122',gross:'1280.00'});
  assert.equal(rules.length,4);
  assert.deepEqual(applyRateRules(second,rules,{}),{loadNumber:'1111133',brokerEmail:'team2@scotlynn.com',pu:'1111133',gross:'1280.00'});
  assert.deepEqual(learnRateRules(first,{brokerEmail:'accounts@scotlynn.com'}),[]);
});
