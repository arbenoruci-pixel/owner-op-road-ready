import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const templates=path.dirname(fileURLToPath(import.meta.url));
const dir='source/src/modules/scan/';
const changes=new Map();
function replace(file, before, after) {
  const key=dir+file;
  const source=changes.get(key) ?? fs.readFileSync(key,'utf8');
  if(source.includes(after))return;
  if(source.split(before).length!==2)throw Error('Folder scan anchor changed in '+file+': '+before.slice(0,80));
  changes.set(key,source.replace(before,()=>after));
}
const sheet=(a,b)=>replace('SmartScanSheetV105.jsx',a,b);
const intake=(a,b)=>replace('ScanIntakeV110328.jsx',a,b);
const guard="import DiscardFolderScan from './DiscardFolderScan.jsx';";
sheet("import {requestedScanFolder,explicitFolderScanCandidates}",guard+"\nimport {folderScanRequest,folderScanLabel,folderReviewReason,sameStoredFolder} from './folderScan.js';\nimport {requestedScanFolder,explicitFolderScanCandidates}");
sheet("  const [selectedType, setSelectedType] = useState('');",`  const [selectedType, setSelectedType] = useState('');
  const folderRequest=folderScanRequest(evidenceContextV110413);
  const folderKind=normalizeScanPreferenceV11039(folderRequest?.kind);
  const [discarding,setDiscarding]=useState(false);`);
sheet("  const [saved, setSaved] = useState(null);",`  const [saved, setSaved] = useState(null);
  const contextLabel=folderScanLabel(folderRequest,selectedType,kind=>documentTypeMeta(kind).label)
    +(saved?.pendingOriginal?' · Needs review':'');`);
sheet('explicitFolderScanCandidates(evidenceContextV110413,selectedType,loadPickerCandidates','explicitFolderScanCandidates(evidenceContextV110413,folderRequest?\'bol\':selectedType,loadPickerCandidates');
sheet('const requiresLoad = loadDocumentType(selectedType)','const requiresLoad = Boolean(folderRequest)||loadDocumentType(selectedType)');
sheet('  const riskReview = useMemo(',`  const folderTarget=sameStoredFolder(folderRequest,store)?requestedScanFolder(evidenceContextV110413,'bol',candidates):'';
  const pendingReason=folderReviewReason({request:folderRequest,selectedType,analysis,documentDate,readingReady,
    machineFolder:readingReady?automaticFolder(readerReviewV110345.result,candidates):null,actualFolder:folderTarget,
    folderCandidate:candidates.find(candidate=>candidate.loadNo===folderTarget),readerResult:readerReviewV110345?.result});
  const pendingOriginal=Boolean(pendingReason);
  const riskReview = useMemo(`);
sheet("(!needsReview || reviewed) && !riskBlocked","(folderRequest ? folderTarget===folderRequest.loadNo && (pendingOriginal || reviewed) : !needsReview || reviewed) && (!riskBlocked || pendingOriginal)");
sheet("function applyResult(result, preferredLoadNo = '', preserveLoadChoice = false)","function applyResult(result, preferredLoadNo = '', preserveLoadChoice = false, chosenFolderType = '')");
sheet("const typeId = result.type?.id || 'other';","const typeId = (folderRequest && (chosenFolderType || (folderKind !== 'auto' && folderKind))) || result.type?.id || 'other';");
sheet("selectedLoadNo, loadSelectionSourceV11037.startsWith('driver_'));","selectedLoadNo, loadSelectionSourceV11037.startsWith('driver_'),typeId);");
sheet("const requestedFolder=!preserveLoadChoice&&!resumed?requestedScanFolder","const requestedFolder=folderRequest?requestedScanFolder(evidenceContextV110413,'bol',explicitFolderScanCandidates(evidenceContextV110413,'bol',collectLoadCandidatesV105(state,businessStore),businessStore)):!preserveLoadChoice&&!resumed?requestedScanFolder");
sheet('const loadNo = requestedFolder ||','const loadNo = folderRequest ? requestedFolder : requestedFolder ||');
sheet("const safeSelectedLoadV11034 = typeId ===","const safeSelectedLoadV11034 = !folderRequest && typeId ===");
sheet("    setSelectedStopSequence(stopSequence);","    setSelectedStopSequence(folderRequest ? 0 : stopSequence);");
sheet("setPreviewUrl(String(displayFileV3.type || '').startsWith('image/')", "setPreviewUrl(!scanMeta.folderOriginalOnly && String(displayFileV3.type || '').startsWith('image/')");
sheet("      if(nextFile.savedScanResultV110318",`      if(folderRequest && scanMeta.folderOriginalOnly){
        applyResult({type:documentTypeMeta('other'),detectedType:documentTypeMeta('other'),confidence:0,
          text:'',method:'folder_original_for_review',needsReview:true,fields:{},scanMeta});
        return;
      }
      if(nextFile.savedScanResultV110318`);
sheet("preferredType:requestedType,","preferredType:folderRequest ? 'auto' : requestedType,");
sheet("const typeId=typeChosenByDriver.current?selectedType:","const typeId=typeChosenByDriver.current || (folderRequest && folderKind!=='auto') ?selectedType:");
sheet("    if(!loadSelectionSourceV11037.startsWith('driver_')){","    if(!folderRequest && !loadSelectionSourceV11037.startsWith('driver_')){");
sheet("if(stage!=='confirm'||!readingReady","if(folderRequest||stage!=='confirm'||!readingReady");
sheet("const linkToLogbook=automaticSave?false:scanLogbookLink;","const linkToLogbook=folderRequest||automaticSave?false:scanLogbookLink;");
sheet("      if(selectedLoad?.evidenceFolderOnly",`      function checkCurrentFolder(store){
        const fresh=explicitFolderScanCandidates(evidenceContextV110413,'bol',collectLoadCandidatesV105(state,store),store);
        const target=requestedScanFolder(evidenceContextV110413,'bol',fresh);
        if(!sameStoredFolder(folderRequest,store) || !target || target!==folderRequest.loadNo || target!==filingSelectedLoadNo || !fresh.some(candidate=>candidate.loadNo===target && candidate.id===selectedLoad?.id))
          throw Error('This folder changed. Reopen it before saving the original.');
      }
      if(folderRequest)checkCurrentFolder(currentStore);
      else if(selectedLoad?.evidenceFolderOnly`);
sheet("      const meta = selectedMeta;",`      const meta = pendingOriginal ? documentTypeMeta('other') : selectedMeta;
      const filingAnalysis=pendingOriginal ? {type:meta,detectedType:meta,fields:{},needsReview:true,method:'folder_original_for_review'} : sourceAnalysisV110393;`);
sheet("...(sourceAnalysisV110393?.fields || {}),","...(filingAnalysis?.fields || {}),");
sheet("title:analysis?.fields?.title || meta.label,","title:pendingOriginal ? file.name : analysis?.fields?.title || meta.label,");
sheet("const instructionPlanForSaveV110311=instructionPlanV110311(","const instructionPlanForSaveV110311=!pendingOriginal && instructionPlanV110311(");
sheet("storageFieldsV10964.readerAnalysisV1=sourceAnalysisV110393?.fields?.readerAnalysisV1;","if(!pendingOriginal)storageFieldsV10964.readerAnalysisV1=filingAnalysis?.fields?.readerAnalysisV1;\n      if(folderRequest)storageFieldsV10964.folderScanFiling={folderId:evidenceContextV110413.folderId,folderLoadId:folderRequest.folderLoadId};\n      if(pendingOriginal)storageFieldsV10964.folderScanReview={requestedType:folderKind,selectedType,folderId:evidenceContextV110413.folderId,reason:pendingReason};");
sheet("if(sourceAnalysisV110393?.fields?.readerSourceFieldsV110393)","if(!pendingOriginal && sourceAnalysisV110393?.fields?.readerSourceFieldsV110393)");
sheet("if(readerReviewV110345?.analysis===analysis)storageFields","if(!pendingOriginal && readerReviewV110345?.analysis===analysis)storageFields");
sheet("compactRateConAnalysisV10964(sourceAnalysisV110393 || {}, storageFieldsV10964)","compactRateConAnalysisV10964(filingAnalysis || {}, storageFieldsV10964)");
sheet("detectedType:analysis?.detectedType?.id || analysis?.type?.id || 'other',","detectedType:pendingOriginal ? 'other' : analysis?.detectedType?.id || analysis?.type?.id || 'other',");
sheet("confidence:analysis?.confidence || 0,\n          method:analysis?.method","confidence:pendingOriginal ? 0 : analysis?.confidence || 0,\n          method:pendingOriginal ? 'folder_original_for_review' : analysis?.method");
sheet("userConfirmed:!automaticSave,","userConfirmed:!automaticSave && !pendingOriginal,");
sheet("      record.evidenceOnlyV110413=Boolean", "      if(folderRequest)record.folderScanFiling=storageFieldsV10964.folderScanFiling;\n      if(pendingOriginal){record.reviewReason=pendingReason;record.folderScanReview=storageFieldsV10964.folderScanReview;}\n      record.evidenceOnlyV110413=Boolean");
sheet("        stop:selectedStop,","        stop:pendingOriginal ? null : selectedStop,");
sheet("        selectedStopSequence,\n        selectedStop,", "        selectedStopSequence:pendingOriginal ? 0 : selectedStopSequence,\n        selectedStop:pendingOriginal ? null : selectedStop,");
sheet("        stopSequence:Number(selectedStopSequence || 0),\n      };", "        stopSequence:pendingOriginal ? 0 : Number(selectedStopSequence || 0),\n      };");
sheet("        stopSequence:Number(selectedStopSequence || 0),\n        linkDay:", "        stopSequence:pendingOriginal ? 0 : Number(selectedStopSequence || 0),\n        linkDay:");
sheet("const instructionSaveV110311=persistInstructionGuideV110311(currentStore,record,storageFieldsV10964.instructionPlanV110311);",`const filingStore=folderRequest ? migrateBusinessStoreV105(readBusinessStore(), state) : currentStore;
      if(folderRequest)checkCurrentFolder(filingStore);
      const instructionSaveV110311=folderRequest ? {store:filingStore} : persistInstructionGuideV110311(filingStore,record,storageFieldsV10964.instructionPlanV110311);`);
sheet("if(meta.id==='rate_confirmation')record.loadGuideV110312", "if(!folderRequest && meta.id==='rate_confirmation')record.loadGuideV110312");
sheet("nextStore = addOperationalRecord(nextStore, record, meta, storageFieldsV10964);","if(!folderRequest || meta.id!=='rate_confirmation')nextStore = addOperationalRecord(nextStore, record, meta, storageFieldsV10964);");
sheet("      setSaved(savedViewV10964);","      if(pendingOriginal)savedViewV10964.pendingOriginal=true;\n      setSaved(savedViewV10964);");
sheet("if(emailOpen)return <EmailInbox onClose=","if(emailOpen)return <EmailInbox contextLabel={contextLabel} onClose=");
sheet("return <SmartDocumentCaptureV100 onClose=","return <SmartDocumentCaptureV100 contextLabel={contextLabel} onClose=");
sheet("<div><span>Road Ready OS</span><b>Smart Scan</b></div>","<div><span>{contextLabel?'Smart Scan':'Road Ready OS'}</span><b>{contextLabel || 'Smart Scan'}</b></div>");
sheet(": () => reset(true)} disabled={stage === 'saving'}",": () => {if(folderRequest && file && !intakeDraftV110328)setDiscarding(true);else reset(true);}} disabled={stage === 'saving'}");
sheet('<button type="button" onClick={reset}>New</button>', '<button type="button" onClick={()=>folderRequest && file ? setDiscarding(true) : reset()}>New</button>');
sheet("      {stage === 'analyzing' ? <main", "      {discarding && <DiscardFolderScan onKeep={()=>setDiscarding(false)} onDiscard={()=>{setDiscarding(false);reset();}}/>}\n      {stage === 'analyzing' ? <main");
sheet("{evidenceContextV110413?.loadNo?<p role=\"status\">Requested folder:", "{!folderRequest && evidenceContextV110413?.loadNo?<p role=\"status\">Requested folder:");
sheet("{requiresLoad ? <LoadFolderPicker", "{folderRequest ? <ConfirmCard label=\"2 · Selected folder\" value={contextLabel.split(' · ')[0]} detail={folderTarget?'Original will stay in this folder':'Folder changed. Reopen it before saving.'}/> : requiresLoad ? <LoadFolderPicker");
sheet("{needsReview ? <label className=\"scan-driver-check-v105\">","{pendingOriginal ? <p role=\"status\">{pendingReason} Save the original in this folder for review.</p> : needsReview || folderRequest ? <label className=\"scan-driver-check-v105\">");
sheet("{(!documentDate || selectedType === 'other'", "{(pendingOriginal || !documentDate || selectedType === 'other'");
sheet("<em>{saved.record.automaticFilingV1?.deliveryStatus", "<em>{saved.pendingOriginal ? 'Original saved for review' : saved.record.automaticFilingV1?.deliveryStatus");
sheet("<h1>{saved.meta.label}</h1>", "<h1>{saved.pendingOriginal ? saved.record.fileName : saved.meta.label}</h1>");
sheet("{documentLinkableV1040(selectedType) ? <section", "{!folderRequest && documentLinkableV1040(selectedType) ? <section");
intake("import React,{useEffect,useRef,useState}",guard+"\nimport React,{useEffect,useRef,useState}");
intake("onReady,onClose,initialDraft,onImportEmail})","onReady,onClose,initialDraft,onImportEmail,contextLabel=''})");
intake("  const photosRef=useRef(null)","  const [discarding,setDiscarding]=useState(false);\n  const photosRef=useRef(null)");
intake("  function close(){generation.current++;onClose?.();}","  function leave(){generation.current++;onClose?.();}\n  function close(){if(contextLabel && (pages.length || busy)){setDiscarding(true);return;}leave();}");
intake("<CameraAdapterV3 pageCount=","<CameraAdapterV3 contextLabel={contextLabel} pageCount=");
intake("<ReviewScreenV3 session={crop.session}","<ReviewScreenV3 contextLabel={contextLabel} session={crop.session}");
intake("<span>ROAD READY</span><b>{pages.length?'Review pages':'Smart Scan'}</b>","<span>{contextLabel ? 'SMART SCAN' : 'ROAD READY'}</span><b>{contextLabel || (pages.length?'Review pages':'Smart Scan')}</b>");
intake('<h1>A clear scan.<br/>An easier day.</h1>',"<h1>{contextLabel ? 'Add your original' : <>A clear scan.<br/>An easier day.</>}</h1>");
intake("isImage=current?.file.type.startsWith('image/'),imagePages=pages.every(page=>page.file.type.startsWith('image/'))","isImage=!current?.folderOriginalOnly && current?.file.type.startsWith('image/'),imagePages=pages.every(page=>!page.folderOriginalOnly && page.file.type.startsWith('image/'))");
intake("let preview=null,result=null,corners=FULL_PAGE,rotation=0;","let preview=null,result=null,corners=FULL_PAGE,rotation=0,folderOriginalOnly=false;");
intake('catch{throw new Error(`“${file.name}” could not be opened. Try a JPG, PNG or a new photo.`);}',`catch{
            if(!contextLabel || fromCamera || pages.length || files.length!==1)throw new Error(\`“\${file.name}” could not be opened. Try a JPG, PNG or a new photo.\`);
            folderOriginalOnly=true;
          }`);
intake("file,preview,result,corners,rotation});","file,preview,result,corners,rotation,folderOriginalOnly});");
intake("imported:true,pageCount:pdfCount","imported:true,folderOriginalOnly:Boolean(pages[0].folderOriginalOnly),pageCount:pdfCount");
intake("let file=captures[0].displayFile;", "let file=contextLabel && pages.length===1 ? pages[0].file : captures[0].displayFile;");
intake("setError(cause.message||'Could not prepare this document. Your selected pages are still here.');",`{
      if(contextLabel && pages.length===1){const original=pages[0].file;onReady?.(original,'auto',{source:'file-intake-v110328',folderOriginalOnly:true,originalFileName:original.name,intakeDraftV110328:{pages}});}
      else setError(cause.message||'Could not prepare this document. Your selected pages are still here.');
    }`);
intake("    {zoom&&<FullPagePreview", "    {discarding && <DiscardFolderScan onKeep={()=>setDiscarding(false)} onDiscard={leave}/>}\n    {zoom&&<FullPagePreview");
replace('v3/CameraAdapterV3.jsx','maxPages=20,lastPage=null,profile})','maxPages=20,lastPage=null,profile,contextLabel=\'\'})');
replace('v3/CameraAdapterV3.jsx','<b>Scan document</b>',"<b>{contextLabel || 'Scan document'}</b>");
replace('v3/ReviewScreenV3.jsx',"  onRetake,\n  onDone,","  onRetake,\n  contextLabel='',\n  onDone,");
replace('v3/ReviewScreenV3.jsx','>Crop & rotate</b>',">{contextLabel || 'Crop & rotate'}</b>");
replace('EmailInbox.jsx','function EmailInbox({onClose,onReady})','function EmailInbox({onClose,onReady,contextLabel=\'\'})');
replace('EmailInbox.jsx','<h1>Documents from email</h1>',"<h1>{contextLabel || 'Documents from email'}</h1>");
replace('../documents/documentFoundationV105.js','import {repairBusinessIdentityV110326',"import {restoredFolderNumber} from '../scan/folderScan.js';\nimport {repairBusinessIdentityV110326");
replace('../documents/documentFoundationV105.js',"const canonicalLoadNo = normalizedLoad && candidateLoads.has(normalizedLoad) ? normalizedLoad : '';","const canonicalLoadNo = restoredFolderNumber(document,businessStore,normalizedLoad,normalizedLoad && candidateLoads.has(normalizedLoad) ? normalizedLoad : '');");
for(const file of ['folderScan.js','DiscardFolderScan.jsx'])changes.set(dir+file,fs.readFileSync(path.join(templates,file),'utf8'));
// Validate the entire materialized source set before writing any file.
for(const [file,source] of changes)fs.writeFileSync(file,source);
