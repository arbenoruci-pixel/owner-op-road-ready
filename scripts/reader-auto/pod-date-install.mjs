import assert from 'node:assert/strict';
import fs from 'node:fs';

const sheet='source/src/modules/scan/SmartScanSheetV105.jsx';
let source=fs.readFileSync(sheet,'utf8');
function patch(before,after){
  if(source.includes(after))return;
  assert.equal(source.split(before).length,2,'POD delivery review anchor: '+before);
  source=source.replace(before,()=>after);
}
patch("import {checkedPodPacket,packetLoadReady}", `import {deliveryChoice,deliveryReviewReason} from '../../../../lib/reader-ai/deliveryReview.js';
import {checkedPodPacket,packetLoadReady}`);
patch('  const pendingReason=packet ? \'\' : contentReason || unknownReason || amountReason || folderReviewReason(',
  `  const receiptCheck=deliveryReviewReason(currentReading,selectedType,documentDate);
  const pendingReason=packet ? '' : contentReason || unknownReason || amountReason || receiptCheck || folderReviewReason(`);
patch("    const typeId=deliveryKind || (typeChosenByDriver.current", `    const podReview=value.result?.automaticReading?.needsDeliveryReview||
      deliveryChoice(value.result,value.result?.documents?.[0]);
    if(podReview){
      const checkedDate=value.result.documents[0].fields.deliveryDate;
      if(deliveryKind==='pod'&&checkedDate?.correction?.origin==='human')setDocumentDate(checkedDate.value);
      else if(!deliveryKind||deliveryKind==='pod')setDocumentDate('');
      dateChosenByDriverV110411.current=false;
      setReviewed(false);
    }
    const typeId=deliveryKind || (podReview&&!typeChosenByDriver.current?'pod':'') || (typeChosenByDriver.current`);
patch("    if(!dateChosenByDriverV110411.current&&refreshed.documentDate){",
  "    if((!podReview||deliveryKind)&&!dateChosenByDriverV110411.current&&refreshed.documentDate){");
patch("  const needsReview = Boolean(packet || !readingReady && (",
  "  const needsReview = Boolean(packet || currentReading?.automaticReading?.needsDeliveryReview || !readingReady && (");

// Match an existing folder by its bill number, then show the existing trip
// logs in that folder. The scanner never dispatches a duty update for this.
patch('import {requestedScanFolder,explicitFolderScanCandidates}',`import {bolLoadMatch} from '../../../../lib/reader-ai/bolLoad.js';
import {verifiedBolLogDays,requestedScanFolder,explicitFolderScanCandidates}`);
patch('reviewAssignment({analysis,review:value,typeId,state,businessStore:', 'reviewAssignment({analysis,review:value,typeId,state,candidates,businessStore:');
patch('  const packetOriginal = Boolean(packet || contentReason);',`  const packetOriginal = Boolean(packet || contentReason);
  const billGroup=!packetOriginal&&currentReading?.pageCount===1&&currentReading.documents?.length===1&&
    ['bol','pod'].includes(currentReading.documents[0].kind)&&['bol','pod'].includes(selectedType)?currentReading.documents[0]:null;
  const billNumber=billGroup?.fields.bolNumber?.value;
  const billSuggestion=billGroup&&deliveryChoice(currentReading,billGroup);
  const exactLoad=useMemo(()=>billGroup&&bolLoadMatch(currentReading,candidates,{analysis,businessStore:store}),
    [billGroup,currentReading,candidates,analysis,store]);
  const billDays=useMemo(()=>exactLoad?.automatic&&exactLoad.loadNo===selectedLoadNo&&!selectedLoad?.shipmentFiling?
    verifiedBolLogDays(state,billNumber,selectedLoad?.driverId||selectedLoad?.driver_id,selectedLoadNo):[],
    [exactLoad,selectedLoadNo,selectedLoad,billNumber,state]);`);
patch('    setLinkToLogbook(!evidenceContextV110413 && Boolean(resumed ?', "    setLinkToLogbook(!['bol','pod'].includes(typeId) && !evidenceContextV110413 && Boolean(resumed ?");
patch('    const linkToLogbook=folderRequest||pendingOriginal||automaticSave?false:scanLogbookLink;',
  "    const linkToLogbook=['bol','pod'].includes(selectedType)||folderRequest||pendingOriginal||automaticSave?false:scanLogbookLink;");
patch('        {!packetOriginal && !folderRequest && documentLinkableV1040(selectedType)', "        {!packetOriginal && !['bol','pod'].includes(selectedType) && !folderRequest && documentLinkableV1040(selectedType)");
patch("          <div><em>{needsReview ? 'CHECK 3 ITEMS'", `          {billGroup?<div>
            <em>{billSuggestion?'POD SUGGESTED':selectedType==='pod'?'PROOF OF DELIVERY':'PICKUP BOL'}</em>
            <h1 style={{overflowWrap:'anywhere',fontVariantNumeric:'tabular-nums'}}>BOL # {billNumber||'Check original'}</h1>
            <p>{selectedLoadNo?(selectedLoad?.shipmentFiling?'Shipment ':'Load ')+selectedLoadNo:'Choose a load'}</p>
            <p>{billDays.length?'Logbook · '+billDays.join(', '):selectedLoadNo?'Logbook · See trip in load folder':'Logbook · Select a load'}</p>
          </div>:<div><em>{needsReview ? 'CHECK 3 ITEMS'`);
patch("'Road Ready found a strong filing match.'}</p></div>", "'Road Ready found a strong filing match.'}</p></div>}");
patch('        {analysis.pageReadingV110328&&<p role="status"',
  '        {analysis.pageReadingV110328&&(!billGroup||analysis.pageReadingV110328.unreadablePages.length>0)&&<p role="status"');
patch("        {!packet && selectedType === 'pod' ? <p className=", "        {!billGroup && !packet && selectedType === 'pod' ? <p className=");
patch("          <label>\n            <span>3 · {analysis?.fields?.filingDateSource", "          <label hidden={Boolean(billSuggestion)} style={billSuggestion?{display:'none'}:undefined}>\n            <span>3 · {analysis?.fields?.filingDateSource");
patch('        {!packetOriginal && requiresLoad && selectedLoadNo ? <section className="scan-destination-v105">',
  '        {!packetOriginal && requiresLoad && selectedLoadNo && (!billGroup || deliveryStops.length>1) ? <section className="scan-destination-v105">');
patch('        <section className="scan-details-v105">', '        <section className="scan-details-v105" data-bol-focus={billGroup?true:undefined}>');
fs.writeFileSync(sheet,source);
const preview='source/src/modules/scan/OwnedReaderPreview.jsx';
source=fs.readFileSync(preview,'utf8');
patch('hidden={Boolean(receipts)&&!advanced}',"hidden={(Boolean(receipts)||compact&&result.pageCount===1&&['bol','pod'].includes(result.documents[0]?.kind))&&!advanced}");
fs.writeFileSync(preview,source);
// Keep the independent page reads and identifier/barcode check. Re-reading
// company names and cargo cells is unnecessary once the bill ID is supported.
const imageReader='source/src/modules/scan/imageReaderV110323.js';
source=fs.readFileSync(imageReader,'utf8');
patch('    if(shippingPage)try{\n      const details=await prepareMeasurementDetails',
  '    const numberRead=shippingPage&&hasReadableBolReference(completed);\n    if(shippingPage&&!numberRead)try{\n      const details=await prepareMeasurementDetails');
patch('    try{\n      const details=await preparePartyDetails',
  '    if(!numberRead)try{\n      const details=await preparePartyDetails');
fs.writeFileSync(imageReader,source);
