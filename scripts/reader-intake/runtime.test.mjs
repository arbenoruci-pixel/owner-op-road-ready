import test from 'node:test';
import assert from 'node:assert/strict';
import {register} from 'node:module';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {readFileSync} from 'node:fs';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';

const url = path => pathToFileURL(resolve(path));
register(url('scripts/test-jsx-loader.mjs'));
const load = path => import(url(path));
const root = 'source/src/modules/';
const {readDocument,textObservation} = await load('packages/smart-reader-core/src/index.js');
const {savedReadingReview} = await load('packages/smart-reader-core/src/recovery.js');
const {confirmPacketBoundaries} = await load('packages/smart-reader-core/src/packetReview.js');
const {ReaderContentReview, ReaderNames} = await load(root+'scan/ReaderDocumentIndex.jsx');
const {searchVaultDocumentsV105,buildVaultDocumentV105} = await load(root+'documents/documentFoundationV105.js');
const {catalog,filterRows} = await load(root+'owneros/evidenceWorkspaceCoreV110453.js');
const {documentLabel} = await load(root+'owneros/smartFolders.js');
const {packetReviewReason,unclassifiedReason,suggestedName,pageLabel,sourceDisplayName,retainedReaderName,verifiedReceiptTotal} = await load(root+'scan/readerPresentation.js');
const {keyReadingFields} = await load(root+'scan/compactReadingV1104101.js');
const page = text => ({observations:[textObservation(text,{source:'pdf-text-layer'})]});
const read = (...texts) => readDocument({documentId:'synthetic-source',pages:texts.map(page)});
const text = 'FACILITY ACCESS ADVISORY\nIssued by: North County Bureau\nDocument date: 2026-12-05\nForklift traffic uses the south entrance during business hours.';
const markup = (component,props) => renderToStaticMarkup(React.createElement(component,props));

test('the live intake and saved Files rendering name an uncatalogued original and preserve its source',() => {
  const result = read(text);
  const title = result.documents[0].description.title;
  assert.equal(result.documents[0].kind,'unknown');
  assert.equal(title,'FACILITY ACCESS ADVISORY');
  assert.equal(suggestedName(result),title);
  const html = markup(ReaderContentReview,{result,onConfirm:()=>{},disabled:false});
  assert.match(html,/FACILITY ACCESS ADVISORY/); assert.match(html,/Page 1/); assert.match(html,/Source of suggested name/);
  assert.match(html,/North County Bureau/); assert.doesNotMatch(html,/retake/);
  const saved = savedReadingReview(result);
  const record = buildVaultDocumentV105({
    stored:{localDocument:{local_id:'synthetic',original_file_name:'capture.pdf'}},type:{id:'other',label:'Other'},
    fields:{title,readerReviewV110345:saved},userConfirmed:false
  });
  assert.equal(record.fileName,'capture.pdf'); assert.equal(record.status,'needs_review');
  assert.equal(documentLabel(record),title);
  for (const q of [title,'North County','capture.pdf']) {
    assert.equal(searchVaultDocumentsV105([record],q).length,1);
    assert.equal(filterRows(catalog([record]),{query:q}).length,1);
  }
  assert.match(markup(ReaderNames,{reading:record.extracted.readerReviewV110345}),/FACILITY ACCESS ADVISORY/);
  assert.equal(documentLabel({...record,title:'My warehouse note'}),'My warehouse note');
  assert.equal(sourceDisplayName({...record,title:'capture.pdf',readerNameEdited:true}),'capture.pdf');
  assert.equal(retainedReaderName({...record,title:'New name'}),'New name');
});

test('mixed source, grouping edits and low legibility preserve review and original page order',() => {
  const result = read(text,'INVOICE\nInvoice Number: INV-891\nInvoice Date: 2026-12-04\nInvoice Total: $95.00');
  assert.equal(result.documents.length,2);
  assert.equal(suggestedName(result),'Document packet');
  assert.ok(packetReviewReason(result,{}));
  const confirmed = confirmPacketBoundaries(result,{documentId:result.documentId,expectedRevision:result.reviewRevision,startPageIds:result.pages.map(p=>p.id),userConfirmed:true});
  const html = markup(ReaderContentReview,{result:confirmed,onConfirm:()=>{},disabled:false});
  for (const label of ['Documents in this original','Page 1 starts a document','Page 2 starts a document','Page grouping confirmed']) assert.ok(html.includes(label),label);
  assert.ok(packetReviewReason(confirmed,{}));
  const blank = read('');
  assert.match(unclassifiedReason(blank,false),/text could not be verified/); assert.equal(unclassifiedReason(blank,true),'');
  assert.match(markup(ReaderContentReview,{result:blank}),/retake/);
  assert.match(unclassifiedReason(read(text),false),/document type/);
  assert.ok(unclassifiedReason(null,false)); assert.equal(unclassifiedReason(null,true),'');
  assert.equal(pageLabel([1,2,4,6,7]),'Pages 1–2, 4, 6–7');
});
test('the expense preview distinguishes paid, total and due amounts when the source supplies them',() => {
  const field = value => ({value,status:'supported',candidates:[]});
  const keys = keyReadingFields({kind:'receipt',fields:{total:field('125.00'),amountPaid:field('100.00'),amountDue:field('25.00')}});
  assert.deepEqual(keys,['total','amountPaid','amountDue']);
});
test('the production form gates automatic saves and operational updates and retains the original file field',() => {
  const sheet = readFileSync(root+'scan/SmartScanSheetV105.jsx','utf8');
  for (const action of ['!isolatedOriginal && !amountReason && machineProof?.ready','if(!pendingOriginal && (!folderRequest','isolatedOriginal && !folderRequest','!automaticSave && !pendingOriginal','extracted:{ ...storageFieldsV10964','Name for this original']) assert.ok(sheet.includes(action),action);
  assert.match(sheet,/const stored = await saveScannedDocument\(\{\s*file,/);
});

test('search uses supported group identifiers after save or regroup with a source on the same original page', async () => {
  const {createAnalysisProjection} = await load('packages/smart-reader-core/src/analysisProjection.js');
  const analysis = {};
  const result = read('PURCHASE ORDER\nPO NUMBER: KH-720638\nVendor: North County Supply\nOrder Total: $500.00');
  const projection = createAnalysisProjection({analysis,review:{analysis,result}});
  const field=projection.groups[0].fields.poNumber;
  assert.equal(field.status,'supported'); assert.equal(field.value,'KH-720638');
  for (const extracted of [{readerAnalysisV1:projection},{readerReviewV110345:{...savedReadingReview(result),readerAnalysisV1:projection}}]) {
    const record={title:'Original',original_file_name:'original.pdf',extracted};
    assert.equal(filterRows(catalog([record]),{query:'KH-720638'}).length,1);
    assert.equal(searchVaultDocumentsV105([record],'kh-720638').length,1);
  }
  field.candidates[0].evidence[0].pageId = 'foreign-page';
  assert.equal(filterRows(catalog([{extracted:{readerAnalysisV1:projection}}]),{query:'KH-720638'}).length,0);
});
test('receipt operational writer only posts supported totals, including a printed zero and an explicitly checked value', async () => {
  const sheet = readFileSync(root+'scan/SmartScanSheetV105.jsx','utf8');
  const start = sheet.indexOf('function addOperationalRecord(');
  const end = sheet.indexOf('\n}',start)+2;
  const {receiptRequiresTotal} = await load(root+'scan/readerPresentation.js');
  const {createAnalysisProjection} = await load('packages/smart-reader-core/src/analysisProjection.js');
  // Run the installed writer verbatim, substituting just its store utilities.
  const append = Function('verifiedReceiptTotal','receiptRequiresTotal','operationalBucket','businessRecordId','number',
    sheet.slice(start,end)+'; return addOperationalRecord;')(verifiedReceiptTotal,receiptRequiresTotal,()=> 'expenses',()=> 'expense',Number);
  const input = read('RECEIPT\nMERCHANT: North Shop\nTOTAL: $0.00\nAmount Paid: $0.00');
  const analysis = {};
  const proof = createAnalysisProjection({analysis,review:{analysis,result:input}});
  const field=proof.groups[0].fields.total;
  const store={expenses:[]}, record={id:'scan',status:'verified'}, meta={id:'other_expense',label:'Business receipt'};
  const post = data => append(store,record,meta,{readerAnalysisV1:data,total:'199.00'});
  assert.equal(verifiedReceiptTotal(proof),'0.00'); assert.equal(post(proof).expenses[0].total,0);
  const twoSources=structuredClone(proof), candidate=twoSources.groups[0].fields.total.candidates[0];
  candidate.issue='layout_needs_review';
  candidate.evidence.push({...candidate.evidence[0],observationId:'second-layout',matchIssue:'layout_needs_review'});
  assert.equal(post(twoSources).expenses[0].total,0);
  candidate.evidence[0].recognizerConfidence=.4;
  assert.equal(post(twoSources),store);
  const subtype=structuredClone(proof); subtype.groups[0].kind='meal_receipt';
  assert.equal(post(subtype).expenses[0].total,0);
  assert.ok(receiptRequiresTotal('scale_ticket','expenses'));
  assert.equal(receiptRequiresTotal('load_invoice','settlements'),false);
  field.status='missing'; field.value=null;
  assert.equal(verifiedReceiptTotal(proof),null); assert.equal(post(proof),store);
  field.value='9.87'; field.status='confirmed'; field.confirmation={sourcePage:{pageId:proof.groups[0].pageIds[0],sourceImageId:'original'}};
  assert.equal(post(proof).expenses[0].total,9.87);
  assert.match(sheet,/const receiptOnlyPending = Boolean\(amountReason/); assert.match(sheet,/userConfirmed:!automaticSave && !pendingOriginal/);
  assert.doesNotMatch(sheet,/confirm the three fields below/);
});
test('carriage returns in OCR or native text remain separate source lines', () => {
  assert.deepEqual(textObservation('first\rsecond\r\nthird').lines.map(l=>l.text),['first','second','third']);
  assert.doesNotThrow(()=>read('FIRST LINE\rSECOND LINE'));
});

test('unlocalized PDF recovery never supplies a heading, quote or page legibility', async () => {
  const {reviewScanAnalysis} = await load(root+'scan/ownedReaderAdapter.js');
  const supplement = '[[SUPPLEMENTAL PDF TEXT]]\nTitle: Detached metadata\n[[PAGE:13]]\nUnlocalized text';
  const joined = '[[PAGE:1]]\rFull source heading\r[[PAGE:2]]\r'+supplement;
  for (const pages of [undefined,[{page:1,text:'Title: Community Archive'},{page:2,text:''}]]) {
    const result = reviewScanAnalysis({text:joined,pages,pageCount:2});
    assert.equal(result.pageCount,2);assert.deepEqual(result.unreadablePageIds,['page-2']);
    assert.ok(result.pages[1].observations.every(observation => observation.lines.every(line => !line.text.trim())));
    assert.equal(result.documents.at(-1).description.legibility,'unreadable');
    assert.equal(result.documents.at(-1).description.excerpt,null);
    if (pages) assert.equal(result.documents[0].description.title,'Community Archive');
  }
  const original = 'The symbol [[PAGE:9]] is printed in the instructions.';
  const page = reviewScanAnalysis({text:'[[PAGE:1]]\n'+original,pageCount:1});
  assert.equal(page.pageCount,1);assert.equal(page.documents[0].description.excerpt,original);
  const printed='Community Guide\n[[PAGE:9]]\n[[SUPPLEMENTAL PDF TEXT]]\nThe following words are printed.';
  const explicit=reviewScanAnalysis({text:'[[PAGE:1]]\n'+printed,pages:[{page:1,text:printed}],pageCount:1});
  assert.equal(explicit.pageCount,1);assert.equal(explicit.pages[0].observations[0].lines.map(line=>line.text).join('\n'),printed);
});

// The initial guard reads text without image dimensions. A later source
// review must distinguish that provisional split from mixed shipments.
const {guardOcrLayoutReading} = await load(root+'scan/documentLayoutGuardV110337.js');
const {reconcilePageReview} = await load(root+'scan/readerPresentation.js');
const {scanWithSourceFields} = await load('packages/smart-reader-core/src/scanFields.js');
test('a corroborated VICS reference replaces only a provisional split and leaves filing manual',()=>{
  const cell=(text,x,y)=>({text,box:{x,y,width:.2,height:.01},confidence:.95});
  const key='00010010010010010';
  const pages=[1,2,3].map(n=>({id:'p'+n,observations:['table','source'].map(id=>({
    id,sourceImageId:n+':'+id,lines:[cell('STRAIGHT BILL OF LADING - Original--Not Negotiable',.3,.05),
      cell('SHIP TO:',.5,.22),cell('VICS BILL OF LADING',.3,.81),cell(key,.3,.83)]
  }))}));
  const plain={type:{id:'bol'},pages:pages.map((p,i)=>({page:i+1,text:p.observations[0].lines.map(l=>l.text).join('\n')}))};
  const result=readDocument({documentId:'vics',pages}),initial=guardOcrLayoutReading(plain);
  assert.ok(packetReviewReason(result,initial));
  const current=reconcilePageReview(initial,result);
  assert.equal(packetReviewReason(result,current),'');
  assert.equal(current.routing.autoFile,false);
  assert.equal(current.matchedLoad,null);
  assert.equal(scanWithSourceFields(current,{analysis:current,result},'bol').fields.bolNo,key);
  assert.equal(reconcilePageReview(current,result),current);
  assert.equal(initial.typeEvidenceV110334.mixedDocuments,true);
  const conflict=guardOcrLayoutReading({...plain,typeEvidenceV110334:{mixedDocuments:true,reason:'Different shipment numbers'}});
  assert.equal(reconcilePageReview(conflict,result),conflict);
  for(const o of pages[2].observations)o.lines.at(-1).text='00010010010010011';
  const different=readDocument({documentId:'vics',pages});
  assert.equal(reconcilePageReview(initial,different),initial);
});
test('only explicit grouping of compatible fuel pages can release the text-only split',()=>{
  const fuel='FUEL RECEIPT\nDATE: 09/13/2026\nTOTAL: $55.00\nGALLONS: 12.00\nDIESEL FUEL\nEXAMPLE FUEL STATION';
  for(const second of [fuel,fuel.replace('55.00','89.00')]){
    const initial=guardOcrLayoutReading({type:{id:'fuel_receipt'},pages:[{page:1,text:fuel},{page:2,text:second}]});
    const result=read(fuel,second);
    assert.equal(reconcilePageReview(initial,result),initial);
    const merged=confirmPacketBoundaries(result,{documentId:result.documentId,expectedRevision:result.reviewRevision,startPageIds:[result.pages[0].id],userConfirmed:true});
    const current=reconcilePageReview(initial,merged);
    assert.equal(Boolean(packetReviewReason(merged,current)),second!==fuel);
    assert.equal(current.routing.autoFile,false);
  }
});
