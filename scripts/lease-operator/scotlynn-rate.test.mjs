import test from 'node:test';
import assert from 'node:assert/strict';
import {parseScotlynnRate} from '../../app/operator/scotlynnRateLayout.js';

const cell=(text,confidence=.96,x,y)=>({text,confidence,...(x!=null&&{box:{x,y,width:.12,height:.01}})});
const sheet=(lines,number=2)=>({number,observations:[{source:'existing-phone-ocr',sourceImageId:'sample-'+number,
  lines:lines.map(line=>typeof line==='string'?cell(line):line)}]});
const terms=sheet(['Rate Confirmation Agreement for Scotlynn USA Division',
  'Check Calls must be made twice each','day the shipment travels.',
  'Loading/Unloading delays require notification.','All trailers must be sealed before leaving.',
  'Generic temperature instructions for cold freight.','Send invoices to billing@scotlynn.com'],1);
const header=['Rate Confirmation','Scotlynn USA Division V10.1','Operations Contact','shipping@scotlynn.com',
  cell('ph: 312-555-0123 x',.74),'Billing Contact','email: accounting@scotlynn.com','Carrier: Sample Haul',
  'Trailer: Van','Commodity: Dry goods','Temp:','to','Reefer Mode:','Hazmat? No'];
const pickup=[cell('Stop Details',.44),'PU 1 Name: SAMPLE WORKS','Arrive Between: 12/09/2026 1700',
  'Address: 123 Sample Drive','And:','MADISON WI 53703','Contact:','Cases: 16','Weight: 18000.0',cell('Ref: PU 008833',.76)];
const drop=[cell('Stop Details',.61),'SO 2 Name: Sample Depot','Arrive Between: 12/10/2026 0100',
  'Address: 456 Test Street','And: 12/10/2026 0700',cell('SAMPLE CITY MI 48001',.57),'Contact:'];
const pay=[cell('$1,805.25',.95,.81,.71),cell('Carrier Freight Pay:',.96,.59,.711),
  cell('$1,805.25',.96,.81,.74),cell('Total Carrier Pay:',.96,.59,.741),'Order: 1234567'];
const parse=(lines=[...header,...pickup,...drop,...pay])=>parseScotlynnRate([terms,sheet(lines)]);

test('Scotlynn OCR preserves the stop windows, references and printed units across split columns',()=>{
  const result=parse();
  assert.equal(result.broker,'Scotlynn USA Division');
  assert.equal(result.loadNumber,'1234567');assert.equal(result.gross,'1805.25');
  assert.equal(result.brokerEmail,'shipping@scotlynn.com');assert.equal(result.brokerPhone,'312-555-0123');
  assert.equal(result.pickupPlace,'SAMPLE WORKS');assert.equal(result.pu,'008833');
  assert.equal(result.pickup,'123 Sample Drive, MADISON, WI 53703');
  assert.equal(result.pickupWindow,'12/09/2026 1700');
  assert.equal(result.pickupInstructions,'Commodity: Dry goods\nCases: 16\nWeight: 18000.0');
  assert.equal(result.delivery,'456 Test Street, SAMPLE CITY, MI 48001');
  assert.equal(result.deliveryPlace,'Sample Depot');assert.equal(result.del,'');
  assert.equal(result.deliveryWindow,'12/10/2026 0100 – 12/10/2026 0700');
  assert.ok(!result.deliveryAt&&!result.deliveryTz);
  assert.equal(result.reeferInstructions,'');
  assert.match(result.tracking,/each day/);assert.match(result.detention,/delays/);assert.match(result.steps,/sealed/);
  assert.match(result.warnings.join(' '),/city and ZIP/);
});

test('flattened rows pair their own location and appointment, and preserve intermediate stops',()=>{
  const v=parse([...header,'Stop Details','PU 1 Name: Sample Plant Arrive Between: 12/09/2026 1000',
    'Address: 19 Test Street And: 12/09/2026 1100','MADISON WI 53703 Contact:','Ref: PU 00330 Pcs: 1',
    'Stop Details','PU 2','Name: Sample Warehouse','Address:','111 Example Court','CHICAGO IL 60601',
    'Stop Details','SO 3 Name: Test Receiver','Address: 222 Main Drive','DETROIT MI 48201',
    'Total Carrier Pay: $1,223.00','Order: 0112233']);
  assert.equal(v.pickupPlace,'Sample Plant');assert.equal(v.pickupWindow,'12/09/2026 1000 – 12/09/2026 1100');
  assert.equal(v.pu,'00330');assert.equal(v.loadNumber,'0112233');assert.equal(v.gross,'1223.00');
  assert.equal(v.extraStops.length,1);assert.equal(v.extraStops[0].address,'111 Example Court, CHICAGO, IL 60601');
  assert.equal(v.deliveryPlace,'Test Receiver');
});

test('ambiguous identity, extra orders or broken sequencing cannot become a complete route',()=>{
  assert.equal(parseScotlynnRate([terms]),null);
  assert.equal(parseScotlynnRate([sheet(['Rate Confirmation',...pickup,...drop,...pay])]),null);
  assert.equal(parse([...header,...pickup,...drop,...pay,'Order: 1111111']).invalidDocument,true);
  assert.equal(parse([...header,...pickup,...drop,...pay,'Load #: 7777777']).invalidDocument,true);
  const broken=parse([...header,...pickup,...drop.slice(0,1),'SO 3 Name: Wrong',...drop.slice(2),...pay]);
  assert.ok(!broken.delivery&&!broken.pickup);
  assert.equal(parse([...header,...pickup,...drop,cell('Order: 1234567',.2)]).loadNumber,'');
});

test('conflicting, foreign, unit-price and weak totals stay blank',()=>{
  const amount=(...rows)=>parse([...header,...pickup,...drop,'Order: 7654321',...rows]).gross;
  assert.equal(amount('Total Carrier Pay: $1,000.00','Total Carrier Pay: $1,100.00'),'');
  assert.equal(amount('Total Carrier Pay: $1,000.00','CAD'),'');
  assert.equal(amount('Total Carrier Pay: $4.25','per mile'),'');
  assert.equal(amount(cell('Total Carrier Pay: $4,888.00',.5)),'');
  assert.equal(amount('Carrier Freight Pay: $200.00','Weight: 53000'),'');
});

test('only a unique operations contact can be suggested, even with interleaved billing fields',()=>{
  const contact=(...rows)=>parse(['Rate Confirmation','Scotlynn USA Division',...rows,'Carrier: Fleet',...pickup,...drop,...pay]);
  const ops=cell('Operations Contact',.95,.38,.2);
  assert.equal(contact(ops,cell('other@scotlynn.com',.98,.67,.21),cell('shipping@scotlynn.com',.93,.38,.22)).brokerEmail,'shipping@scotlynn.com');
  assert.equal(contact(ops,cell('other@scotlynn.com',.98,.67,.21)).brokerEmail,'');
  assert.equal(contact('Operations Contact','acct@bad.example','Billing Contact','shipping@scotlynn.com').brokerEmail,'');
  assert.equal(contact('Operations Contact','a@scotlynn.com','b@scotlynn.com').brokerEmail,'');
  assert.equal(contact('Operations Contact','usa-accounting@scotlynn.com').brokerEmail,'');
});
