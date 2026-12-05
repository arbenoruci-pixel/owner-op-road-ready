import test from 'node:test';
import assert from 'node:assert/strict';
import {readOfficerGatewayQuarter, withOfficerGatewayRows} from './officerGatewayQuarter.js';
import {quarterDistance} from './quarterDistance.js';

const selection = {accountId:'fixture-owner', truck:'T1', quarter:'2025-Q3'};
const source = {id:'original-a', fileName:'gateway.csv', sha256:'a'.repeat(64), periodStart:'2025-07-01', periodEnd:'2025-10-01'};
const other = {...source, id:'original-b', sha256:'b'.repeat(64)};
const header = 'Date,Vehicle,Jurisdiction,Distance (mi),Odometer Start,Odometer End';
const lines = ['2025-07-11,T1,OH,10.5,101,112', '2025-07-11,T1,PA,5,112,117', '2025-10-01,T1,PA,5,117,122', '2025-07-11,T2,IN,70,200,270'];
const csv = new Blob([[header,...lines].join('\n')]);
const api = (sources, open=async()=>csv) => ({list:async()=>sources, open});

test('reads verified originals for the quarter and selected tractor; rolling copies count once',async()=>{
  const past={...source,id:'past',periodEnd:'2025-06-30'};
  const called=[];
  const read=await readOfficerGatewayQuarter(selection,api([source,other,past],async({source:s})=>{called.push(s.id);return csv;}));
  assert.deepEqual(called,['original-a','original-b']); assert.equal(read.status,'ready');
  assert.equal(read.rows.length,4); assert.ok(read.rows.every(row=>row.truck==='T1' && row.date==='2025-07-11' && row.sourceSha256));
  const imported={...read.rows[0],officerGatewaySourceId:undefined,sourceDocumentId:'local-saved-pdf',providerAccount:'Fixture provider account'};
  const owner={mileageImports:[]};
  const effective=withOfficerGatewayRows(owner,read.rows);
  assert.equal(owner.mileageImports.length,0);
  assert.equal(quarterDistance({owner:effective,truck:'T1',quarter:'2025-Q3'}).gatewayMiles,15.5);
  const onlyOne=withOfficerGatewayRows({mileageImports:[imported]},read.rows);
  assert.equal(onlyOne.mileageImports.length,2); assert.equal(onlyOne.mileageImports[0],imported);
  assert.equal(quarterDistance({owner:onlyOne,truck:'T1',quarter:'2025-Q3'}).gatewayMiles,15.5);
  const changed=withOfficerGatewayRows(onlyOne,[{...read.rows[0], miles:7}]);
  assert.ok(quarterDistance({owner:changed,truck:'T1',quarter:'2025-Q3'}).conflicts.length);
});
test('bad or mismatched originals, aggregate data and other units cannot supply driver miles',async()=>{
  const aggregate=new Blob(['Vehicle,Jurisdiction,Miles\nT1,OH,100']);
  const partial=await readOfficerGatewayQuarter(selection,api([source,other],async({source:s})=>{if(s.id===source.id)return aggregate;throw Error('Integrity check failed');}));
  assert.equal(partial.status,'partial');assert.equal(partial.warnings.length,2);assert.deepEqual(partial.rows,[]);
  const noRows=await readOfficerGatewayQuarter({...selection,truck:'other'},api([source]));
  assert.equal(noRows.status,'ready');assert.deepEqual(noRows.rows,[]);
  await assert.rejects(readOfficerGatewayQuarter(selection,{list:async()=>{throw Error('denied')}}),/denied/);
});
