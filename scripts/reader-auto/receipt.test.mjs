import test from 'node:test';
import assert from 'node:assert/strict';
import {readDocument,textObservation} from '../../packages/smart-reader-core/src/index.js';
import {scanWithSourceFields} from '../../packages/smart-reader-core/src/scanFields.js';
import {applyAutomaticReading,automaticPayloadMatches} from '../../lib/reader-ai/automatic.js';
import {reconcileSmartReadings} from '../../lib/reader-ai/smartReading.js';

const local = text => readDocument({documentId:'ticket',pages:[{id:'p1',observations:[
  {...textObservation(text),sourceImageId:'ticket:p1:original'}
]}]});
const imageHash='f'.repeat(64),originalHash='a'.repeat(64);
function visual(result,rows,kind='receipt'){
  const first={kind,quality:'readable',mixed:false,delivery:'none',fields:rows.map(([field,value,quote])=>({field,value,quote,location:'middle',clear:true}))};
  const reading={...reconcileSmartReadings(first,structuredClone(first)),imageHash};
  return applyAutomaticReading(result,reading,{groupId:result.documents[0].id,pageId:'p1',sourceImageId:'ticket:p1:original',imageHash,originalHash,expectedRevision:0,year:2026});
}
const basic=[['merchant','Lakeview Station','Lakeview Station'],['date','12/05/2026','Date 12/05/2026'],['total','$83.45','Grand total: $83.45']];

test('visual receipt survives the API, canonical source group, and filing projection with distinct amounts',()=>{
  const result=visual(local(''),[...basic,['receiptNumber','TX-492','Receipt # TX-492'],['amountPaid','33.45','Amount paid: $33.45'],['amountDue','50.00','Balance due\n$50.00']]);
  const group=result.documents[0],proof=result.automaticReading;
  assert.equal(group.kind,'other_expense');assert.equal(proof.filingType,'other_expense');assert.equal(proof.reportedKind,'receipt');assert.equal(proof.ready,true);
  assert.equal(group.fields.date.value,'2026-12-05');assert.equal(group.fields.total.value,'83.45');
  const analysis={};const projected=scanWithSourceFields(analysis,{analysis,result},'other_expense');
  assert.equal(projected.fields.amountPaid,'33.45');assert.equal(projected.fields.amountDue,'50.00');
  assert.equal(projected.fields.merchant,'Lakeview Station');assert.equal(projected.fields.receiptNo,'TX-492');
  assert.equal(automaticPayloadMatches(result,projected,'other_expense'),true);
  projected.fields.amountDue='0.00';assert.equal(automaticPayloadMatches(result,projected,'other_expense'),false);
});

test('missing and mislabeled amounts, cash tender and smaller digit substrings stay unconfirmed',()=>{
  const result=visual(local(''),[...basic,['amountPaid','33.45','Cash tendered $33.45'],['amountDue','3.45','Balance due $33.45']]);
  assert.equal(result.documents[0].fields.amountPaid.value,null);assert.equal(result.documents[0].fields.amountDue.value,null);
  assert.deepEqual(result.automaticReading.unresolved,['amountPaid','amountDue']);assert.equal(result.automaticReading.ready,false);
  const unpaid=visual(local(''),[...basic.filter(([key])=>key!=='total'),['total','83.45','Subtotal $83.45'],['amountDue','$83.45','Total due $83.45']]);
  assert.equal(unpaid.automaticReading.ready,false);assert.equal(unpaid.documents[0].fields.total.value,null);
  assert.equal(unpaid.documents[0].fields.amountPaid.value,null);assert.equal(unpaid.documents[0].fields.amountDue.value,'83.45');
});

test('native restaurant receipt without server or tip labels reads its printed business, date and independent settlement rows',()=>{
  const group=local('BLUE HERON BISTRO\nRestaurant Receipt\n2026-11-18 14:37\nReceipt # DL-18\nSubtotal 38.20\nTax 3.06\nGrand Total $41.26\nAmount paid $30.00\nBalance due $11.26\nCash tendered $50.00\nChange $20.00').documents[0];
  assert.equal(group.kind,'meal_receipt');assert.equal(group.fields.merchant.value,'BLUE HERON BISTRO');assert.equal(group.fields.date.value,'2026-11-18');
  assert.equal(group.fields.total.value,'41.26');assert.equal(group.fields.amountPaid.value,'30.00');assert.equal(group.fields.amountDue.value,'11.26');
  assert.equal(group.fields.merchant.candidates[0].evidence[0].quote,'BLUE HERON BISTRO');
  const walkIn=local('Payment Receipt\nMerchant: Eastern Supply\nDate: 2026-11-18\nSubtotal $40.13\nTotal due $45.19\nCash tendered $50.00\nChange $4.81').documents[0];
  assert.equal(walkIn.kind,'other_expense');assert.equal(walkIn.fields.amountDue.value,'45.19');assert.equal(walkIn.fields.total.value,null);assert.equal(walkIn.fields.amountPaid.value,null);
});

test('generic receipt vision preserves specialized restaurant/fuel fields and shipping identity',()=>{
  const meal=local('RESTAURANT RECEIPT\nMerchant: Lakeview Station\nServer: M\nTip 5.50\nTotal $83.45');
  const checked=visual(meal,basic);
  assert.equal(checked.documents[0].kind,'meal_receipt');assert.equal(checked.documents[0].fields.tip.value,'5.50');
  assert.equal(checked.documents[0].fields.merchant.correction.origin,'machine');assert.equal(checked.automaticReading.ready,false);
  const fuel=local('FUEL RECEIPT\nDate 2026-11-18\nDiesel 1\nGallons 25.000\nMerchant: Lakeview Station\nTotal $83.45\nPaid $83.45');
  const checkedFuel=visual(fuel,basic);
  assert.equal(checkedFuel.documents[0].kind,'fuel_receipt');assert.equal(checkedFuel.documents[0].fields.gallons.value,'25.000');
  const shipment=local('BILL OF LADING\nBOL # B-8323\nShipper: Birch LLC\nConsignee: Maple LLC');
  const untouched=visual(shipment,basic);
  assert.equal(untouched.documents[0].kind,'bol');assert.equal(untouched.automaticReading.ready,false);
});

test('a titleless POS slip is distinguished from a purchase quote with the same prices',()=>{
  const lines=['Coffee Island Supply Co.','74 Harbor Road','2026-10-19 10:20','Snips 10.00','Subtotal $10.00','Tax $0.83','Total $10.83'];
  const accepted=local([...lines,'Tap card approved','VISA debit ending in 1037'].join('\n')).documents[0];
  assert.equal(accepted.kind,'other_expense');assert.equal(accepted.fields.merchant.value,'Coffee Island Supply Co.');
  assert.equal(accepted.fields.date.value,'2026-10-19');assert.equal(accepted.fields.total.value,'10.83');
  assert.equal(accepted.fields.amountPaid.value,null);
  assert.equal(local([...lines,'We accept cards'].join('\n')).documents[0].kind,'unknown');
});

test('an ambiguous numeric receipt date keeps its source until the printed address establishes US ordering',()=>{
  const heading=['Restaurant Receipt','Merchant: Kite Bistro'];
  const lines=['Date & time: 03/07/2026 7:45 PM','Subtotal 2.50','Total 2.50'];
  const ambiguous=local([...heading,...lines].join('\n')).documents[0].fields.date;
  assert.equal(ambiguous.value,null);assert.ok(ambiguous.issues.includes('ambiguous_date'));
  assert.equal(ambiguous.candidates[0].evidence[0].quote,'03/07/2026');
  const accepted=local([...heading,'Tacoma, WA 98402',...lines].join('\n')).documents[0].fields.date;
  assert.equal(accepted.value,'2026-03-07');assert.equal(accepted.candidates[0].labelEvidence[0].quote,'Tacoma, WA 98402');
});

test('fuel vision accepts an equivalent vendor label while contradictory vendor/merchant suggestions stay in review',()=>{
  const fuelRows=[['vendor','Lakeview Station','Vendor: Lakeview Station'],...basic.filter(([key])=>key!=='merchant'),['gallons','22.184','Gallons 22.184']];
  const agreed=visual(local(''),fuelRows,'fuel_receipt');
  assert.equal(agreed.automaticReading.ready,true);assert.equal(agreed.documents[0].fields.merchant.value,'Lakeview Station');
  const analysis={};const projected=scanWithSourceFields(analysis,{analysis,result:agreed},'fuel_receipt');
  assert.equal(projected.fields.vendor,'Lakeview Station');assert.equal(automaticPayloadMatches(agreed,projected,'fuel_receipt'),true);
  const disputed=visual(local(''),[...fuelRows,['merchant','Another Market','Another Market']],'fuel_receipt');
  assert.equal(disputed.documents[0].fields.merchant.value,null);assert.equal(disputed.automaticReading.ready,false);
});
