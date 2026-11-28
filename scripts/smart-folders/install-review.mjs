import assert from 'node:assert/strict';
import fs from 'node:fs';

const owner = 'source/src/modules/owneros/';
function patch(file, before, after) {
  const path = owner + file;
  const source = fs.readFileSync(path, 'utf8');
  if (source.includes(after)) return;
  assert.equal(source.split(before).length, 2, file + ' review anchor: ' + before.slice(0, 80));
  fs.writeFileSync(path, source.replace(before, () => after));
}

fs.copyFileSync('scripts/smart-folders/folderOriginalReview.js', owner + 'folderOriginalReview.js');

const folder = 'SmartLoadFolders.jsx';
patch(folder, "import ManualDocument", "import EvidenceCenter from './EvidenceCenterV110413.jsx';\nimport ManualDocument");
patch(folder, " const [creating,setCreating]", " const [reviewFile,setReviewFile]=useState(null);\n const [creating,setCreating]");
patch(folder, ' if(creating)return', ` if(reviewFile)return <EvidenceCenter initialReviewDocument={reviewFile} onReviewDone={()=>{setReviewFile(null);setRevision(v=>v+1);}} documents={folder?.documents||[]} businessStore={businessStore} hideRecovery/>;
 if(creating)return`);
patch(folder, '{pendingFiles.map(d=>fileRow(d))}', `{pendingFiles.map(d=><div key={documentIdentity(d)}>{fileRow(d)}{!folder.shipment?<button type="button" className="rr-smart-add" onClick={()=>setReviewFile(d)}>Review original</button>:null}</div>)}`);

const center = 'EvidenceCenterV110413.jsx';
patch(center, "reviewScope='all'})", "reviewScope='all',initialReviewDocument=null,onReviewDone})");
patch(center, '  async function save(book)', `  useEffect(()=>{
    if(!initialReviewDocument)return;
    review(initialReviewDocument);
    const pending=initialReviewDocument.folderScanReview||initialReviewDocument.extracted?.folderScanReview;
    if(CATALOG[pending?.requestedType])setKind(pending.requestedType);
    setFields(previous=>({...previous,podSigned:false}));
  },[initialReviewDocument]);
  async function save(book)`);
patch(center, 'setSelected(next);setFilingMatch(null);', 'setSelected(next);setFilingMatch(null);if(initialReviewDocument)onReviewDone?.();');
patch(center, '    <Checklist {...', '    {!initialReviewDocument&&<Checklist {...');
patch(center, '    </Checklist>', '    </Checklist>}');
patch(center, "onClick={()=>setSelected(null)}>Close review", "onClick={()=>{setSelected(null);if(initialReviewDocument)onReviewDone?.();}}>Close review");

const storage = 'evidenceStorageV110413.js';
patch(storage, "import {stageReviewedPodPromotion", "import {completeFolderOriginalReview} from './folderOriginalReview.js';\nimport {stageReviewedPodPromotion");
patch(storage, 'export function mirrorFacts(store,doc) {', 'export function mirrorFacts(store,doc,resolvedFolderReview=false) {');
patch(storage, '  mirror.evidenceOnlyV110413=true;', `  if(resolvedFolderReview){
    delete mirror.folderScanReview;
    mirror.status='verified';
    if('review_status' in mirror)mirror.review_status='verified';
  }
  mirror.evidenceOnlyV110413=true;`);
patch(storage, 'const next=stageReviewedPodPromotion(originalForReview,', 'const reviewed=stageReviewedPodPromotion(originalForReview,');
patch(storage, '        if(book){', `        const next=completeFolderOriginalReview(originalForReview,reviewed,store);
        if(book){`);
patch(storage, 'mirrorFacts(store,next);await db.documents_local.put(next);', 'mirrorFacts(store,next,next!==reviewed);await db.documents_local.put(next);');
