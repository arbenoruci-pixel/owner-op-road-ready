import fs from 'node:fs';
import assert from 'node:assert/strict';
const root='source/src/modules/scan/',sheet='SmartScanSheetV105.jsx',preview='OwnedReaderPreview.jsx';
function patch(file,before,after){
  const src=fs.readFileSync(root+file,'utf8');
  if(src.includes(after))return;
  assert.equal(src.split(before).length,2,'POD packet anchor: '+before.slice(0,80));
  fs.writeFileSync(root+file,src.replace(before,()=>after));
}
fs.copyFileSync('scripts/reader-auto/PodPacketReview.jsx',root+'PodPacketReview.jsx');
patch(preview,'import {ReaderContentReview}',`import PodPacketReview from './PodPacketReview.jsx';
import {receiptPages} from '../../../../lib/reader-ai/podPacket.js';
import {ReaderContentReview}`);
patch(preview,'  const queue=reviewQueue(result),reviewActions=steps();',`  const queue=reviewQueue(result),reviewActions=steps();
  const receipts=compact&&receiptPages(result,analysis,sources);`);
patch(preview,'    <ReaderContentReview result={result}',`    {receipts?<PodPacketReview key={result.documentId} rows={receipts} result={result} analysis={analysis} sources={sources}
      disabled={disabled||busy||saving||modalOpen} onConfirm={update}/>:null}
    <div hidden={Boolean(receipts)&&!advanced}><ReaderContentReview result={result}`);
patch(preview,'onConfirm={update}/>\n    {compact?result.documents.map',`onConfirm={update}/></div>
    {compact&&!receipts?result.documents.map`);
patch(sheet,'import {packetReviewReason,',`import {checkedPodPacket,packetLoadReady} from '../../../../lib/reader-ai/podPacket.js';
import {packetReviewReason,`);
patch(sheet,'  const contentReason = packetReviewReason(currentReading, analysis);\n  const packetOriginal = Boolean(contentReason);',`  const packet=checkedPodPacket(currentReading,analysis);
  const contentReason = packet ? '' : packetReviewReason(currentReading, analysis);
  const packetOriginal = Boolean(packet || contentReason);
  const packetReady=packet && selectedType==='pod' && documentDate===packet.deliveryDate && !selectedStopSequence &&
    (!folderRequest || sameStoredFolder(folderRequest,store)&&folderRequest.loadNo===selectedLoadNo) &&
    packetLoadReady(currentReading,analysis,selectedLoad,candidates,loadSelectionSourceV11037);`);
patch(sheet,'  const needsReview = Boolean(!readingReady && (','  const needsReview = Boolean(packet || !readingReady && (');
patch(sheet,'  const pendingReason=contentReason ||','  const pendingReason=packet ? \'\' : contentReason ||');
patch(sheet,'  const canSave = Boolean(sourceSettled && file &&','  const canSave = Boolean((!packet || packetReady && reviewed) && sourceSettled && file &&');
patch(sheet,'    const decision=value.result?.documents?.length===1&&value.result.documents[0].typeCorrection;',`    const confirmedPacket=checkedPodPacket(value.result,analysis);
    if(confirmedPacket){
      setSelectedType('pod');setDocumentDate(confirmedPacket.deliveryDate);setReviewed(false);
      setMatch(null);setSelectedStopSequence(0);setLinkToLogbook(false);
      setSelectedLoadNo(folderRequest ? folderTarget : '');
      setLoadSelectionSourceV11037(folderRequest && folderTarget ? 'driver_selected' : 'unassigned');
      return;
    }
    const decision=value.result?.documents?.length===1&&value.result.documents[0].typeCorrection;`);
patch(sheet,'  const readName = suggestedName(currentReading);',`  const readName = packet ? packet.pages.length+' signed PODs · '+packet.deliveryDate : suggestedName(currentReading);`);
patch(sheet,'      const currentStore = migrateBusinessStoreV105(readBusinessStore(), state);\n      function checkCurrentFolder(store){',`      const currentStore = migrateBusinessStoreV105(readBusinessStore(), state);
      function checkPacket(store){
        if(!packet)return;
        const fresh=explicitFolderScanCandidates(evidenceContextV110413,folderRequest?'bol':'pod',
          loadPickerCandidates(collectLoadCandidatesV105(state,store),state,store,operationalCandidateContext(state,store)),store);
        if(automaticSave||!reviewed||!packetReady||!packetLoadReady(currentReading,analysis,selectedLoad,fresh,loadSelectionSourceV11037))
          throw Error('Check the selected load again before saving these pages.');
      }
      checkPacket(currentStore);
      function checkCurrentFolder(store){`);
patch(sheet,"        if(!pendingOriginal&&selectedType==='pod'&&!readingReady){","        if(!packet&&!pendingOriginal&&selectedType==='pod'&&!readingReady){");
patch(sheet,'      const filingAnalysis=pendingOriginal && !receiptOnlyPending ?',`      const filingAnalysis=packet ? {type:meta,detectedType:meta,method:'human_signed_pod_packet',
        fields:{deliveryDate:packet.deliveryDate,readerAnalysisV1:sourceAnalysisV110393?.fields?.readerAnalysisV1}} :
        pendingOriginal && !receiptOnlyPending ?`);
patch(sheet,'      const instructionPlanForSaveV110311=!pendingOriginal &&', '      const instructionPlanForSaveV110311=!packet && !pendingOriginal &&');
patch(sheet,'      if(analysis?.scanMeta?.emailImport)storageFieldsV10964.emailImport=',`      if(packet)storageFieldsV10964.podPacket={...packet,loadNo:selectedLoadNo};
      if(analysis?.scanMeta?.emailImport)storageFieldsV10964.emailImport=`);
patch(sheet,'      const filingStore=folderRequest ? migrateBusinessStoreV105(readBusinessStore(), state) : currentStore;',`      const filingStore=folderRequest || packet ? migrateBusinessStoreV105(readBusinessStore(), state) : currentStore;
      checkPacket(filingStore);`);
patch(sheet,'      const deliveryCount = Number(finalMatchCandidate?',`      if(packet){record.stopSequence=0;record.stopId='';record.isFinalStop=false;}
      const deliveryCount = Number(finalMatchCandidate?`);
patch(sheet,'        {pendingOriginal ? <p role="status">',`        {packet && <section className="scan-three-v105" aria-label="File signed pages">
          {folderRequest?<ConfirmCard label="Selected folder" value={folderTarget} detail="All signed pages will stay together."/>:
            <LoadFolderPicker candidates={candidates.filter(c=>!c.shipmentFiling&&!c.shipmentAmbiguous&&!c.brokerIdentityConflict)}
              value={selectedLoadNo||''} onChange={chooseLoad} createLoadNo=""/>}
          {!packetReady && <p role="status">Choose one matching load for all signed pages.</p>}
        </section>}
        {pendingOriginal ? <p role="status">`);

patch(sheet,"          method:pendingOriginal ? 'folder_original_for_review' :", "          method:packet ? 'human_signed_pod_packet' : pendingOriginal ? 'folder_original_for_review' :");
patch(sheet,"        {selectedType === 'pod' ? <p className=", "        {!packet && selectedType === 'pod' ? <p className=");
