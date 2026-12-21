import fs from 'node:fs';
import assert from 'node:assert/strict';
import './local-pdf.mjs';

const scan = 'source/src/modules/scan/';
const owner = 'source/src/modules/owneros/';
const docs = 'source/src/modules/documents/';
const sheet = scan+'SmartScanSheetV105.jsx';
function patch(path, before, after) {
  const source = fs.readFileSync(path,'utf8');
  if (source.includes(after)) return;
  assert.equal(source.split(before).length,2,'Smart Reader source changed: '+path+' '+before.slice(0,100));
  fs.writeFileSync(path,source.replace(before,() => after));
}
for (const file of ['readerPresentation.js','ReaderDocumentIndex.jsx','readerIndex.css']) {
  fs.copyFileSync('scripts/reader-intake/'+file,scan+file);
}
patch(scan+'OwnedReaderPreview.jsx', "import CompactReading from", "import {ReaderContentReview} from './ReaderDocumentIndex.jsx';\nimport './readerIndex.css';\nimport CompactReading from");
patch(scan+'OwnedReaderPreview.jsx','    {compact?result.documents.map(group=>','    <ReaderContentReview result={result} sources={sources} disabled={disabled||busy||saving||modalOpen} onConfirm={update}/>\n    {compact?result.documents.map(group=>');
patch(scan+'compactReadingV1104101.js','export function keyReadingFields(group){',`export function keyReadingFields(group){
  const paymentKeys = ['amountPaid','amountDue'].filter(key => {
    const field = group?.fields?.[key];
    return field && (field.correction || field.value != null || field.candidates?.length);
  });
  const base = primaryReadingFields(group);
  return [...new Set([...base, ...paymentKeys])];
}
function primaryReadingFields(group){`);
patch(sheet,"import {recoverLegacyContractOriginalsV110327}", "import {packetReviewReason,reconcilePageReview,unclassifiedReason,suggestedName,retainedReaderName,receiptRequiresTotal,verifiedReceiptTotal} from './readerPresentation.js';\nimport {recoverLegacyContractOriginalsV110327}");
patch(sheet,'  const [readerReviewV110345,setReaderReviewV110345]', '  const [nameDraft,setNameDraft] = useState(null);\n  const [readerReviewV110345,setReaderReviewV110345]');
patch(sheet,'    setFile(nextFile);','    setNameDraft(null);\n    setFile(nextFile);');
patch(sheet,'  const machineProof=readerReviewV110345?.result?.automaticReading;',`  const currentReading = readerReviewV110345?.analysis === analysis ? readerReviewV110345?.result : null;
  const contentReason = packetReviewReason(currentReading, analysis);
  const packetOriginal = Boolean(contentReason);
  const unknownReason = unclassifiedReason(currentReading,typeChosenByDriver.current);
  const isolatedOriginal = Boolean(contentReason || unknownReason);
  const previousDocument = resumeDocumentIdV110312 ? store.documents?.find(d => d.id === resumeDocumentIdV110312 || d.clientDocumentId === resumeDocumentIdV110312) : null;
  const receiptProjection = readerReviewV110345?.analysis === analysis ? readerReviewV110345?.summary?.readerAnalysisV1 : null;
  const receiptTotal = verifiedReceiptTotal(receiptProjection);
  const statementInput = useMemo(() => {
    if (selectedType !== 'fuel_receipt') return false;
    if (/\\.csv$/i.test(file?.name || '')) return true;
    // Malformed statement input goes through the existing save error handler.
    try { return Boolean(parseFuelStatement(analysis?.text || '',file?.name || '')); }
    catch { return true; }
  },[selectedType,analysis,file]);
  const amountReason = receiptRequiresTotal(selectedType,operationalBucket(selectedMeta)) && receiptTotal === null && !statementInput ?
    'Check the receipt total against the original. Enter the total in the reader or save the original for review.' : '';
  const readName = suggestedName(currentReading);
  const displayName = nameDraft ?? (previousDocument?.title || readName);
  const machineProof=readerReviewV110345?.result?.automaticReading;`);
patch(sheet,'  const readingReady=Boolean(machineProof?.ready','  const readingReady=Boolean(!isolatedOriginal && machineProof?.ready');
patch(sheet,'  const pendingReason=folderReviewReason(', '  const pendingReason=contentReason || unknownReason || amountReason || folderReviewReason(');
patch(sheet,' : !needsReview || reviewed) && (!riskBlocked', ' : pendingOriginal || !needsReview || reviewed) && (!riskBlocked');
patch(sheet,'    const linkToLogbook=folderRequest||automaticSave?false:scanLogbookLink;', '    const linkToLogbook=folderRequest||pendingOriginal||automaticSave?false:scanLogbookLink;');
patch(sheet,'      const shipmentFields=shipmentFilingFields(selectedLoad);', '      const shipmentFields=isolatedOriginal && !folderRequest ? {} : shipmentFilingFields(selectedLoad);');
patch(sheet,"      const selectedLoadNo=selectedLoad?.shipmentFiling?'':filingSelectedLoadNo;", "      const selectedLoadNo=selectedLoad?.shipmentFiling || isolatedOriginal && !folderRequest ? '' : filingSelectedLoadNo;");
patch(sheet, "      else if(selectedLoad?.evidenceFolderOnly || evidenceContextV110413?.loadNo && !selectedLoad && filingSelectedLoadNo){","      else if(!isolatedOriginal && (selectedLoad?.evidenceFolderOnly || evidenceContextV110413?.loadNo && !selectedLoad && filingSelectedLoadNo)){");
patch(sheet,"      assertReviewedRateFolder(meta.id,sourceAnalysisV110393,selectedLoadNo);","      assertReviewedRateFolder(meta.id,filingAnalysis,selectedLoadNo);");
patch(sheet,"      assertScanLoadIdentityV110326(meta.id,sourceAnalysisV110393?.fields,sourceAnalysisV110393,selectedLoadNo);","      assertScanLoadIdentityV110326(meta.id,filingAnalysis?.fields,filingAnalysis,selectedLoadNo);");
patch(sheet,"        title:pendingOriginal ? file.name : analysis?.fields?.title || meta.label,",`        title:displayName?.trim() || (pendingOriginal ? file.name : analysis?.fields?.title || meta.label),`);
patch(sheet,"        date:documentDate,\n        documentDate,", "        date:isolatedOriginal ? '' : documentDate,\n        documentDate:isolatedOriginal ? '' : documentDate,");
patch(sheet,"      if(pendingOriginal)storageFieldsV10964.folderScanReview=", "      if(pendingOriginal && folderRequest)storageFieldsV10964.folderScanReview=");
patch(sheet,"      if(!pendingOriginal && readerReviewV110345?.analysis===analysis)", "      if(readerReviewV110345?.analysis===analysis)");
patch(sheet,"        documentDate,\n        linkDay:linkToLogbook", "        documentDate:isolatedOriginal ? '' : documentDate,\n        linkDay:linkToLogbook");
patch(sheet,"      if(pendingOriginal){record.reviewReason=pendingReason;record.folderScanReview=storageFieldsV10964.folderScanReview;}",`      const retainedName = retainedReaderName((currentStore.documents || []).find(d=>d.id===record.id || (record.clientDocumentId && d.clientDocumentId===record.clientDocumentId)));
      if (nameDraft === null && retainedName) record.title = retainedName;
      if (nameDraft?.trim()) record.readerNameEdited = true;
      if(pendingOriginal) {
        record.reviewReason = pendingReason;
        if (folderRequest) record.folderScanReview = storageFieldsV10964.folderScanReview;
      }`);
patch(sheet,"      if(!folderRequest || meta.id!=='rate_confirmation')nextStore = addOperationalRecord(", "      if(!pendingOriginal && (!folderRequest || meta.id!=='rate_confirmation'))nextStore = addOperationalRecord(");
patch(sheet,"      const savedViewV10964 = savedViewModelV10964({ record, meta, stored });",`      const savedViewV10964 = savedViewModelV10964({ record, meta, stored });
      savedViewV10964.readerTitle = retainedName && nameDraft === null ? retainedName : displayName?.trim() || '';`);
patch(sheet,"<h1>{saved.pendingOriginal ? saved.record.fileName : saved.meta.label}</h1>","<h1>{saved.readerTitle || (saved.pendingOriginal ? saved.record.fileName : saved.meta.label)}</h1>");
patch(sheet,"<h1>{selectedMeta.label}</h1><p>{needsReview ?", "<h1>{displayName || (packetOriginal ? 'Review original' : selectedMeta.label)}</h1><p>{packetOriginal ? 'Check the documents and page groups below.' : needsReview ?");
patch(sheet,"        <section className=\"scan-three-v105\">",`        {(readName || currentReading?.documents?.some(g => g.kind === 'unknown') || packetOriginal) && <label className="rr-reader-name">Name for this original<input aria-label="Name for this original" maxLength={180} value={displayName || ''} placeholder={file?.name} disabled={stage==='saving'} onChange={event=>setNameDraft(event.target.value)}/></label>}
        {!packetOriginal && <section className="scan-three-v105">`);
patch(sheet,"        </section>\n\n        {requiresLoad && selectedLoadNo", "        </section>}\n\n        {!packetOriginal && requiresLoad && selectedLoadNo");
patch(sheet,"        {!folderRequest && documentLinkableV1040(", "        {!packetOriginal && !folderRequest && documentLinkableV1040(");
patch(sheet,"        {['rate_confirmation','load_tender'].includes(selectedType) && riskReview", "        {!packetOriginal && ['rate_confirmation','load_tender'].includes(selectedType) && riskReview");
patch(sheet,"{pendingReason} Save the original in this folder for review.", "{pendingReason} {folderRequest ? 'Save the original in this folder for review.' : 'Save the complete original in Documents → Files for review.'}");
patch(sheet,"{riskBlocked ? <p className=", "{!pendingOriginal && riskBlocked ? <p className=");
const core = owner+'smartFolders.js';
patch(core,"import {acceptedPhotoProof}","import {sourceDisplayName} from '../scan/readerPresentation.js';\nimport {acceptedPhotoProof}");
patch(core," const title=pending?(labels[pending.requestedType]", " const name=sourceDisplayName(d);\n const title=name ? name+(pending?' · Needs review':'') : pending?(labels[pending.requestedType]");
patch(owner+'SmartLoadFolders.jsx',"import {reviewedFreightAliases}", "import {searchableReading} from '../scan/readerPresentation.js';\nimport {reviewedFreightAliases}");
patch(owner+'SmartLoadFolders.jsx',"...f.documents.map(documentLabel)", "...f.documents.flatMap(d=>[documentLabel(d),searchableReading(d)])");
patch(owner+'evidenceWorkspaceCoreV110453.js', "import {savedTime,documentLabel}", "import {searchableReading} from '../scan/readerPresentation.js';\nimport {savedTime,documentLabel}");
patch(owner+'evidenceWorkspaceCoreV110453.js', "documentLabel(r.source),r.unit", "documentLabel(r.source),searchableReading(r.source),r.unit");
const ws = owner+'EvidenceWorkspaceV110453.jsx';
patch(ws,"import {requestLoadFolder}", "import {ReaderNames} from '../scan/ReaderDocumentIndex.jsx';\nimport {savedReading} from '../scan/readerPresentation.js';\nimport {requestLoadFolder}");
patch(ws,"   {adding?<><input ref={picker}", "   {selected?.kind==='document' && <ReaderNames reading={savedReading(selected.source)}/>}\n   {adding?<><input ref={picker}");
const foundation = docs+'documentFoundationV105.js';
const foundationImport = "import {searchableReading} from '../scan/readerPresentation.js';\n";
if (!fs.readFileSync(foundation,'utf8').includes(foundationImport)) fs.writeFileSync(foundation,foundationImport+fs.readFileSync(foundation,'utf8'));
patch(foundation,"      document.fileName,\n      references,", "      document.fileName,\n      searchableReading(document),\n      references,");

patch(sheet,"      Object.assign(storageFieldsV10964,shipmentFields);","      Object.assign(storageFieldsV10964,shipmentFields);\n      if (nameDraft?.trim() || previousDocument && retainedReaderName(previousDocument)) storageFieldsV10964.readerCustomName = true;");
patch(sheet,"    const typeId=typeChosenByDriver.current || (folderRequest && folderKind!=='auto') ?selectedType:filingTypeForReview(value.summary)||selectedType;",`    const decision=value.result?.documents?.length===1&&value.result.documents[0].typeCorrection;
    const deliveryKind=decision?.origin==='human'&&decision.delivery&&['pod','bol'].includes(decision.kind)&&decision.kind;
    if(deliveryKind==='pod'&&!dateChosenByDriverV110411.current&&!value.result.documents[0].fields.deliveryDate?.value)setDocumentDate('');
    const typeId=deliveryKind || (typeChosenByDriver.current || (folderRequest && folderKind!=='auto') ? selectedType :
      (unclassifiedReason(value.result,false) ? 'other' : filingTypeForReview(value.summary)||selectedType));`);
patch(sheet,"    let refreshed=reviewAssignment(",`    if (unclassifiedReason(value.result,typeChosenByDriver.current)) {
      if (!folderRequest && !loadSelectionSourceV11037.startsWith('driver_')) {
        setSelectedLoadNo('');setLoadSelectionSourceV11037('unassigned');
      }
      setLinkToLogbook(false);
      return;
    }
    let refreshed=reviewAssignment(`);
const storage=scan+'quotaSafeScanStorageV10963.js';
const nameImport="import {retainedReaderName} from './readerPresentation.js';\n";
patch(storage,"'use client';\n","'use client';\n"+nameImport);
patch(storage,"        title:title || existing.title || originalFileName,",`        title:(extracted?.readerCustomName ? title : retainedReaderName(existing)) || title || existing.title || originalFileName,`);
patch(storage,"        extracted,\n        classification,\n        updated_at:",`        extracted:retainedReaderName(existing) && !extracted?.readerCustomName ? {...extracted,readerCustomName:true} : extracted,
        classification,
        updated_at:`);
patch(docs+'DocumentVaultV105.jsx',"      ...draft,\n      type:draft.type,",`      ...draft,
      readerNameEdited:document.readerNameEdited || draft.title !== document.title,
      type:draft.type,`);
patch(scan+'OwnedReaderPreview.jsx',"    })().catch(e=>{if(active.current===generation)setError(e.message);});",`    })().catch(e=>{
      if(active.current!==generation)return;
      setError(e.message);
      if(compact) latestCallbacks.current.onReady?.({analysis,result:null,summary:null,failed:true});
    });`);
patch(sheet, "    setReaderReviewV110345(value);", `    const reconciled=reconcilePageReview(analysis,value.result);
    if(reconciled!==analysis){
      setAnalysis(reconciled);
      setReaderReviewV110345({...value,analysis:reconciled});
      setReviewed(false);
      return;
    }
    setReaderReviewV110345(value);
    if (!value.result) return;`);
patch(sheet, "  const canSave = Boolean(file && selectedType &&",`  const sourceSettled = currentReading || readerReviewV110345?.analysis === analysis && readerReviewV110345?.failed || analysis?.scanMeta?.folderOriginalOnly;
  const canSave = Boolean(sourceSettled && file && selectedType &&`);
patch(sheet,"{pendingReason} {folderRequest ?", "{!sourceSettled ? 'Preparing the page reading…' : pendingReason} {folderRequest ?");

patch(sheet,"  const readingReady=Boolean(!isolatedOriginal && machineProof?.ready","  const readingReady=Boolean(!isolatedOriginal && !amountReason && machineProof?.ready");
patch(sheet,"      const meta = pendingOriginal ? documentTypeMeta('other') : selectedMeta;","      const receiptOnlyPending = Boolean(amountReason && !isolatedOriginal && !folderRequest);\n      const meta = pendingOriginal && !receiptOnlyPending ? documentTypeMeta('other') : selectedMeta;");
patch(sheet,"      const filingAnalysis=pendingOriginal ?","      const filingAnalysis=pendingOriginal && !receiptOnlyPending ?");
patch(sheet,"      Object.assign(mergedFields,shipmentFields);",`      if (receiptRequiresTotal(meta.id,operationalBucket(meta)) && !statementV1103) {
        if (receiptTotal !== null) mergedFields.total = receiptTotal;
        else { delete mergedFields.total; delete mergedFields.gross; }
      }
      Object.assign(mergedFields,shipmentFields);`);
patch(sheet,"      if(!pendingOriginal)storageFieldsV10964.readerAnalysisV1=", "      if(!pendingOriginal || receiptOnlyPending)storageFieldsV10964.readerAnalysisV1=");
patch(sheet,"  if (record.status === 'needs_review') return store;", `  if (record.status === 'needs_review') return store;
  if (receiptRequiresTotal(meta.id,operationalBucket(meta))) {
    const projection=fields.readerReviewV110345?.readerAnalysisV1 || fields.readerAnalysisV1;
    const total=verifiedReceiptTotal(projection);
    if (total === null) return store;
    fields={...fields,total};
  }`);
patch(sheet,"      setMessage(`The reader could not verify this file. The original is safe; confirm the three fields below. ${String(error?.message || '')}`.trim());",
  "      setMessage('The page text could not be verified. You can retake the page or save the original for review.');");

patch(sheet,"readerResult:readerReviewV110345?.result});","readerResult:currentReading,folderCandidates:candidates});");
patch(sheet,"        const target=requestedScanFolder(evidenceContextV110413,'bol',fresh);",`        const target=requestedScanFolder(evidenceContextV110413,'bol',fresh);
        if(!pendingOriginal&&selectedType==='pod'&&!readingReady){
          const reason=folderReviewReason({request:folderRequest,selectedType,analysis,documentDate,readingReady,
            actualFolder:target,folderCandidate:fresh.find(c=>c.loadNo===target),folderCandidates:fresh,readerResult:currentReading});
          if(reason)throw Error(reason);
        }`);
