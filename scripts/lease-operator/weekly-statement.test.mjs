import assert from 'node:assert/strict';
import test from 'node:test';
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs';
import {buildWeeklyStatement as build} from '../../app/operator/weeklyStatementPreview.js';

const sample={
  status:'Draft',driverName:'Test Dërgesa',payee:'Fixture Trucking LLC',reference:'Weekly pay · R5',
  weekStart:'2026-11-30',weekEnd:'2026-12-06',statementDate:'2026-12-07',
  grossCents:1060000,netCents:892795,
  lines:[
    {kind:'load',date:'2026-12-02',label:'Load EX-05',detail:'Sample, NJ → St Paul, MN',amountCents:390000},
    {kind:'load',date:'2026-12-06',label:'Load EX-07',detail:'St Cloud, MN → Orlando, FL',amountCents:670000},
    {kind:'fuel',date:'2026-12-03',label:'Fuel stop X1',detail:'Receipt 785 · 130 gal',amountCents:-52105},
    {kind:'fee',label:'Carrier fee',amountCents:-84800},
    {kind:'insurance',label:'Weekly insurance',amountCents:-33300},
    {kind:'deduction',label:'Drug test · One time',amountCents:-4500},
    {kind:'credit',label:'Reimbursement',amountCents:7500},
  ],
};

async function contents(input){
  const file=await build(input);
  assert.equal(file.type,'application/pdf');
  assert.match(file.name,/^Weekly-Settlement-\d{4}-\d\d-\d\d-.+\.pdf$/);
  const reader=getDocument({data:new Uint8Array(await file.arrayBuffer()),useSystemFonts:true,isEvalSupported:false});
  try{
    const document=await reader.promise;
    const result=[];
    for(let i=1;i<=document.numPages;i++){
      const page=await document.getPage(i);
      const {items}=await page.getTextContent();
      for(const item of items){
        if(!item.str?.trim())continue;
        const x=item.transform[4],y=item.transform[5];
        assert.ok(x>=37&&x+item.width<=575&&y>=29&&y<=756,'Outside margins '+item.str);
      }
      result.push(items.map(x=>x.str).join(' ').replace(/\s+/g,' '));
    }
    return result;
  }finally{await reader.destroy();}
}

test('weekly statement balances gross, deductions and credit and prints a non-negotiable check preview',async()=>{
  const pages=await contents(sample);
  assert.equal(pages.length,1);
  for(const value of ['Nov 30, 2026','Dec 6, 2026','Dec 7, 2026','Chicago time','Draft','Fixture Trucking LLC','Test Dërgesa',
    'CHECK PREVIEW','NON-NEGOTIABLE','$10,600.00','Load EX-05','St Cloud, MN to Orlando, FL',
    '-$521.05','-$848.00','-$333.00','Drug test · One time','$75.00','$8,927.95',
    'Eight thousand nine hundred twenty-seven and 95/100 dollars','Net settlement','No funds issued']){
    assert.ok(pages[0].includes(value),value);
  }
  assert.doesNotMatch(pages[0],/Paid|Routing number|Signature/);
});

test('zero and negative net values never produce a positive check',async()=>{
  for(const n of [0,-300]){
    const [text]=await contents({...sample,grossCents:0,netCents:n,lines:[{kind:'insurance',label:'Adjustment',amountCents:n}]});
    assert.ok(text.includes('No check due'));
    assert.ok(text.includes('$0.00'));
    assert.ok(text.includes('Net settlement '+(n?'-$3.00':'$0.00')));
    assert.doesNotMatch(text,/\/100 dollars/);
  }
  const [pennies]=await contents({...sample,grossCents:0,netCents:3,lines:[{kind:'credit',label:'Credit',amountCents:3}]});
  assert.match(pennies,/Zero and 03\/100 dollars/);
});

test('unresolved items hold the check and warnings remain visible on draft previews',async()=>{
  const warnings=['Check the fuel receipt.'];
  const [pending]=await contents({...sample,blockers:['Confirm the last delivery.'],warnings});
  for(const value of ['Draft · Review required','CHECK ON HOLD','Pending review','Confirm the last delivery.',
    warnings[0],'Partial total · Review required'])assert.ok(pending.includes(value),value);
  assert.doesNotMatch(pending,/CHECK PREVIEW|Net settlement|\/100 dollars/);
  const [draft]=await contents({...sample,warnings});
  for(const value of ['Draft','For review',warnings[0],'CHECK PREVIEW','Net settlement'])assert.ok(draft.includes(value),value);
});

test('rollovers, long payees, unbroken references and multiple pages keep every receipt exactly once',async()=>{
  const lines=Array.from({length:63},(_,i)=>({kind:'fuel',date:i%2?'2026-12-31':'2027-01-01',label:'Receipt '+String(i).padStart(3,'0'),
    detail:i===23?'x'.repeat(4500)+' end of note':'Pump '+i,amountCents:-13715}));
  const pages=await contents({...sample,weekStart:'2026-12-28',weekEnd:'2027-01-03',statementDate:'2027-01-04',status:'Reviewed',
    payee:'Fleet '.repeat(25)+'Express LLC',driverName:'Testdriver'.repeat(13),lines,grossCents:0,netCents:-13715*lines.length});
  assert.ok(pages.length>=4);
  const text=pages.join(' ');
  for(const row of lines)assert.equal(text.split(row.label).length,2);
  assert.equal(text.split('-$137.15').length,64);
  assert.ok(text.includes('end of note'));
  pages.forEach((p,i)=>{
    for(const part of ['Reviewed','NON-NEGOTIABLE','Dec 28, 2026','Jan 3, 2027','Express LLC',(i+1)+' / '+pages.length])assert.ok(p.includes(part),part);
  });
});

test('a stale, invalid or paid summary cannot generate a new preview',async()=>{
  for(const change of [
    {netCents:sample.netCents+1},{grossCents:0},{status:'Paid'},{status:'Issued · Not paid'},{status:'Payment details pending'},{weekStart:'2026-11-29'},{weekEnd:'2026-12-07'},
    {statementDate:'2026-12-06'},{driverName:' '},{payee:null},{lines:[{kind:'fee',label:'rate',amountCents:0.03}]},
    {lines:[{kind:'other',label:'new',amountCents:0}]},{lines:[{kind:'load',date:'2026-11-31',label:'bad date',amountCents:0}]},
  ])await assert.rejects(build({...sample,...change}),undefined,JSON.stringify(change));
});
