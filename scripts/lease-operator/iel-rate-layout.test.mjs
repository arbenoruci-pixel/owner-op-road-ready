import {test} from 'node:test';
import assert from 'node:assert/strict';
import {parseCompanyRatePages} from '../../app/operator/companyRateReader.js';
import {dispatchDraft,stopFromReading} from '../../app/operator/companyRateDispatch.js';

function stop(i,ref,begin,zone='EST',end='N/A',mode='APPT'){
  return ['Stop '+i+' - '+(i===2||i===3?'Same Customer':'Warehouse '+i),
    ...(ref?[ref]:[]),'Start Date/Time',begin,'End Date/Time',end,
    'Address',i===2||i===3?'9 Example Lane':'1 Fixture Drive',
    'City/State/Zip',zone==='EST'?'Example, NY 10001':'Fixture, IL 60001',
    'Timezone',zone,'FCFS/APPT',mode,'Instructions','-'];
}
function input(){
  return [
    ['IEL PO#: 001237','Rate Confirmation (USD)','Integrity Express Logistics',
      'Email: dispatch@intxlog.com','Load Summary','IEL PO #','001237','Pick Up','Drop Off',
      'Temperature/Units','Continuous Run 36 F','Carrier Information','Email: driver@example.com',
      'Carrier Pay Information (USD)','Rate (USD)','$1,000.00','Total Carrier Rate (USD)','$1,250.00',
      'Stop Information','Stop 1 - Warehouse 1','Pickup Number: TEST-PU'],
    [...stop(1,'','12/07/26 8:30 AM','CST').slice(1),
      ...stop(2,'Delivery Number REF-A','12/08/26 6:00 AM','EST','12/08/26 12:00 PM','FCFS'),
      ...stop(3,'','12/08/26 12:00 PM'),
      ...stop(4,'','12/09/26 7:30 AM','CST','12/09/26 5:00 PM','FCFS')],
    ['Special Instructions','*** Provide a location update','once a day ***','Email: billing@intxlog.com']
  ];
}
const parse=(rows=input())=>parseCompanyRatePages(rows.map((page,i)=>({number:i+1,observations:[
  {source:'pdf-text-layer',sourceImageId:'test-page-'+i,lines:page.map(text=>({text,confidence:1}))}
]})));
test('IEL split pages keep both visits to the same place, exact carrier total, appointments and FCFS windows',()=>{
  const x=parse();
  assert.equal(x.identifiedRate,true);assert.equal(x.invalidDocument,false);
  assert.equal(x.loadNumber,'001237');assert.equal(x.gross,'1250.00');
  assert.equal(x.brokerEmail,'dispatch@intxlog.com');assert.equal(x.pu,'TEST-PU');
  assert.equal(x.reeferInstructions,'Continuous Run 36 F');
  assert.equal(x.steps,'Provide a location update once a day');
  assert.equal(stopFromReading(x,'pickup').wall,'2026-12-07T08:30');
  assert.equal(x.pickupAt,'2026-12-07T14:30:00.000Z');
  assert.equal(x.extraStops.length,2);
  const [a,b]=x.extraStops;
  assert.equal(a.address,'9 Example Lane, Example, NY 10001');assert.equal(a.address,b.address);
  assert.equal(a.kind,'delivery');assert.equal(a.reference,'REF-A');
  assert.equal(a.wall,'');assert.equal(a.schedule,'FCFS 12/08/26 6:00 AM – 12/08/26 12:00 PM EST');
  assert.equal(b.kind,'');assert.equal(b.chooseKind,true);assert.equal(b.reference,'');
  assert.equal(b.wall,'2026-12-08T12:00');assert.equal(b.at,'2026-12-08T17:00:00.000Z');
  assert.equal(x.deliveryAt,'');assert.match(x.deliveryWindow,/FCFS .*5:00 PM CST/);
});
test('an unlabeled middle stop needs a dispatch decision before assignment',()=>{
  const form=new FormData();
  for(const [k,v] of Object.entries({operatorId:'op',broker:'Test',loadNumber:'A12',gross:'100',
    pickup:'Example',middle:'Market',delivery:'Factory'}))form.set(k,v);
  const dispatch=kind=>dispatchDraft(form,[{id:'op',carrier_user_id:'owner',workspace_kind:'carrier'}],
    'owner',[{key:'middle',kind}]);
  assert.throws(()=>dispatch(''),/Choose pickup or delivery/);
  assert.throws(()=>dispatch('other'),/Choose pickup or delivery/);
  for(const kind of ['delivery','pickup'])assert.equal(dispatch(kind).fields.steps[1].kind,kind);
});
test('companion sheet, conflicting PO, mixed paperwork and missing, repeated or conflicting stops cannot create a dispatch',()=>{
  for(const change of [
    pages=>pages[0][1]='Carrier Info Sheet',
    pages=>pages[0][6]='998877',
    pages=>pages.push(['IEL PO#: 999888','Rate Confirmation (USD)']),
    pages=>pages.push(['Bill of Lading']),
    pages=>pages[1]=pages[1].filter(s=>!s.startsWith('Stop 3')),
    pages=>pages[1][pages[1].findIndex(s=>s.startsWith('Stop 4'))]='Stop 2 - Wrong',
    pages=>pages[1].push('Pickup Number: WRONG')
  ]){
    const pages=input();change(pages);const x=parse(pages);
    assert.equal(x.invalidDocument,true);assert.equal(x.identifiedRate,false);assert.equal(x.gross,'');
  }
});
test('no fee fallback, no cross-load values, repeated local hour and conflicting totals need review',()=>{
  const rows=input();rows[0].splice(rows[0].indexOf('Total Carrier Rate (USD)'),2);
  assert.equal(parse(rows).gross,'');
  const more=input();more[1].push('Total Carrier Rate (USD)','$3,207.10');
  assert.equal(parse(more).gross,'');
  const changed=input();changed[0][0]='IEL PO#: 001238';changed[0][6]='001238';
  changed[0][3]='Email: accounting@intxlog.com';changed[0][changed[0].indexOf('$1,250.00')]='$870.03';
  changed[1][changed[1].indexOf('12/08/26 12:00 PM',changed[1].indexOf('Stop 3 - Same Customer'))]='11/01/26 1:30 AM';
  const x=parse(changed);assert.equal(x.loadNumber,'001238');assert.equal(x.gross,'870.03');
  assert.equal(x.brokerEmail,'');assert.equal(x.extraStops[1].wall,'');
  assert.ok(x.warnings.some(s=>s.includes('time zone at stop 3')));
});
