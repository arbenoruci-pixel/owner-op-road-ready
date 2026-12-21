import test from 'node:test';
import assert from 'node:assert/strict';
import {boundedOcrContext,focusedOcrContext} from '../../lib/reader-ai/ocrContext.js';
import {createAiFallback} from '../../lib/reader-ai/fallback.js';

const pass=(text,id='view1')=>({id,source:'existing-phone-ocr',lines:text.split('\n').map(text=>({text}))});
const form='STRAIGHT BILL OF LADING — Original-Not Negotiable\nSHIP TO:\nVICS BILL OF LADING\nLoader\n00123456789012345';
test('freight context keeps evidence near labeled cells and excludes products, contacts, boilerplate and AI',()=>{
  const views=[pass(form+'\nCUSTOMER P.O.#\nDATE ENTERED\n1122334455\nSEAL NO.\nTRAILER #\n900002\n900\nSKU 9000\nProduct: red chairs\nBroker: +1 555-555-0123\nCarrier: team@example.org\n'+'Printed freight terms\n'.repeat(500)+'Receiver Signature: blank\nExceptions: refused 3 cases'),pass(form,'view2'),{source:'ai',lines:[{text:'BOL No: FAKE-123'}]}];
  const before=structuredClone(views);
  const text=focusedOcrContext(views,'unknown');
  assert.deepEqual(views,before);
  for(const value of ['00123456789012345','CUSTOMER P.O.#','1122334455','SEAL NO.','TRAILER #','900002\n900','Receiver Signature: blank','Exceptions: refused 3 cases'])assert.ok(text.includes(value),value);
  assert.equal(text.split('00123456789012345').length,2);
  assert.doesNotMatch(text,/FAKE|Printed freight terms|red chairs|SKU|555|example/);
  assert.equal(focusedOcrContext([pass(text)],'bol'),text);
});
test('POD footer survives long context without truncating field values',()=>{
  const page=pass('PROOF OF DELIVERY\n'+Array.from({length:300},(_,i)=>'Delivery date: 2026-10-12 stop '+i).join('\n')+'\nSigned by: J. Test\nShortage: 3 cases\nUnloaded & Signed Out: unclear');
  const text=focusedOcrContext([page]);
  assert.ok(text.length<=1600);
  assert.match(text,/Signed by: J. Test\nShortage: 3 cases\nUnloaded & Signed Out: unclear$/);
  assert.equal(focusedOcrContext([pass('BOL #: 00001234123')],'bol',7),'');
});
test('rate confirmation targets load, stops, schedule and carrier pay, leaving other types alone',()=>{
  const views=[pass('RATE CONFIRMATION\nLoad No: L-1234\nOrigin: Testville\nPickup Date: 2026-10-12\nDelivery Date: 2026-10-13\nTotal Carrier Pay: $2,850.00\nGoods: 820 widgets\nDriver Phone: 555-123-4567')];
  const text=focusedOcrContext(views);
  assert.match(text,/L-1234\nOrigin: Testville\nPickup Date: 2026-10-12\nDelivery Date: 2026-10-13\nTotal Carrier Pay: \$2,850.00/);
  assert.doesNotMatch(text,/widgets|555/);
  assert.equal(focusedOcrContext(views,'invoice'),boundedOcrContext(views));
});
function preflight(reads){
  const pages=reads.map((views,index)=>({id:'p'+index,number:index+1,observations:views.map((text,i)=>pass(text,'view'+i))}));
  const pageIdentities=pages.map(p=>({pageId:p.id,kind:'unknown',status:'unknown'}));
  return createAiFallback({identify:()=>({pages,pageIdentities}),online:()=>false})({});
}
test('repeated VICS pages save type calls without assigning a document or approving any field',async()=>{
  const result=await preflight([[form,form],[form,form.replace('VICS BILL OF LADING','VICS BILL OF LADIN')],['illegible']]);
  assert.deepEqual(result.aiClassification.skippedPages.map(p=>p.reason),['repeated_vics_heading','repeated_vics_heading']);
  assert.deepEqual(result.aiClassification.pages.map(p=>p.pageNumber),[3]);
  assert.equal(result.aiClassification.canAutoFile,false);
  assert.equal(result.aiExtraction.reason,'not_requested');
});
test('single readings, different bills, conflicting codes and receiver marks still need classification',async()=>{
  const other=form.replace('00123456789012345','99123456789012345');
  for(const next of [[form],[other,other],[form,other],[form,form+'\nReceiver signature: ____'],[form,form+'\nProof of delivery']]){
    const result=await preflight([[form,form],next]);
    assert.deepEqual(result.aiClassification.pages.map(p=>p.pageNumber),[1,2]);
  }
});
