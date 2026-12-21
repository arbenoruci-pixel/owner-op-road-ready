import fs from 'node:fs';
import assert from 'node:assert/strict';

const root='source/src/modules/owneros/';
for (const name of ['linkedLoads.js','useMyLoad.jsx','FreightLearning.jsx','linkedOriginal.js','linkedLoads.css']) {
  fs.copyFileSync(new URL(name,import.meta.url),root+name);
}
function patch(file, before, after) {
  const source=fs.readFileSync(file,'utf8');
  if (source.includes(after)) return;
  assert.equal(source.split(before).length,2,'Owner folder anchor changed in '+file+' / '+before.slice(0,65));
  fs.writeFileSync(file,source.replace(before,()=>after));
}
const folders=root+'SmartLoadFolders.jsx';
const files=root+'EvidenceWorkspaceV110453.jsx';
const actions=root+'documentActionsV110415.js';
const home='source/src/modules/home/HomeScreen.jsx';
const app='source/src/app/App.jsx';
patch(actions,"import {createDocumentPreview}", "import {linkedOriginal} from './linkedOriginal.js';\nimport {createDocumentPreview}");
patch(actions,'  const blob=await readTransferOriginal(doc);',`  if (doc.myLoadOnly) return linkedOriginal(doc);
  let blob;
  try { blob=await readTransferOriginal(doc); }
  catch(err) { if (!doc.myLoadOriginal) throw err; }
  if (!blob?.size && doc.myLoadOriginal) return linkedOriginal(doc);`);

// Documents and load folders share one inventory. Keep linked files out of
// the edit, export-packet and filing inputs that expect native vault records.
patch(files,"import BusinessNav from",`import {useMyLoad,MyLoadStatus} from './useMyLoad.jsx';
import {linkFiles} from './linkedLoads.js';
import './linkedLoads.css';
import BusinessNav from`);
patch(files,' const rows=useMemo(()=>catalog(docs,state),[docs,state]);',` const bridge=useMyLoad(!state.activeDriverId || state.activeDriverId==='driver_primary');
 const rows=useMemo(()=>{
   if(tab!=='files' || !bridge.folders.length) return catalog(docs,state);
   return catalog(linkFiles(docs,bridge.folders.flatMap(f=>f.documents)),state)
     .map(r=>r.source?.myLoadOnly ? {...r,review:false,notes:'MyLoad'} : r);
 },[docs,state,bridge.folders,tab]);`);
patch(files,'const packetRows=useMemo(()=>filterRows(rows,filters),[rows,filters]);',`const packetRows=useMemo(()=>tab==='packets'?filterRows(rows,filters):[],[rows,filters,tab]);`);
patch(files,"function edit(row){const fileRecord=",`function edit(row){
   if(row.source?.myLoadOnly){setError('');openSource(row.source).catch(err=>setError(err.message || 'Could not open MyLoad original.'));return;}
   const fileRecord=`);
patch(files,"{tab==='loads'?loadsView:null}",`{tab==='loads' && React.isValidElement(loadsView) ? React.cloneElement(loadsView,{bridge}) : null}
  {tab==='files' && !selected && !adding && <MyLoadStatus bridge={bridge}/>}`);
patch(files,'[CATEGORIES[r.category],r.date||',"[r.source?.myLoadOnly?'MyLoad':'',r.source?.myLoadInactive?'Not marked current':'',CATEGORIES[r.category],r.date||");

patch(folders,"import ManualLoadForm from",`import {MyLoadStatus,useEarlierFolder} from './useMyLoad.jsx';
import {linkFolders,linkedChecklist} from './linkedLoads.js';
import ManualLoadForm from`);
patch(folders,' const smart=useMemo(()=>{',' const native=useMemo(()=>{');
patch(folders,' const views=useMemo(()=>new Map(smart.folders.map',` const {bridge}=props;
 const smart=useMemo(()=>({...native,folders:linkFolders(native.folders,bridge.folders)}),[native,bridge.folders]);
 const earlierNotice=useEarlierFolder({folders:native.folders,loads,loading,source:bridge.source,onSelect:setSelected});
 const views=useMemo(()=>new Map(native.folders.map`);
patch(folders,'loadView(f.source,f.documents,businessStore)])),[smart,businessStore]);','loadView(f.source,f.documents,businessStore)])),[native,businessStore]);');
patch(folders,'[f.id,folderChecklist(f,views.get(f.id)?.rows)]','[f.id,linkedChecklist(f,folderChecklist(f,views.get(f.id)?.rows))]');
patch(folders,'const folder=resolveFolderTarget(smart.folders,selected),',`const folder=selected.startsWith('myload:')?smart.folders.find(f=>'myload:'+f.myLoadId===selected):resolveFolderTarget(smart.folders.filter(f=>!f.myLoadOnly),selected),`);
patch(folders,'[f.reference,f.origin,f.destination,f.broker,',"[f.reference,f.origin,f.destination,f.broker,f.myLoadId?'MyLoad':'',");
patch(folders,'const savedLoad=folder&&!folder.shipment?', 'const savedLoad=folder&&!folder.myLoadOnly&&!folder.shipment?');
patch(folders,'documents={folder?.documents||[]}', 'documents={native.folders.find(f=>f.id===folder?.id)?.documents||[]}');
patch(folders,'<p className="rr-smart-muted">One trip. All its paperwork.</p>',`<MyLoadStatus bridge={bridge}/>
   {earlierNotice && <p className="rr-linked-info" role="status">{earlierNotice}</p>}`);
patch(folders,'<span className="rr-smart-card-bottom">',`{f.myLoadId && <span className="rr-linked-label">{f.separate?'MyLoad · Separate record':f.myLoadOnly?'MyLoad':'RoadReady + MyLoad'}</span>}<span className="rr-smart-card-bottom">`);
patch(folders,'<div className="rr-smart-actions"><button type="button" onClick={()=>scan(\'pod\')}>Scan POD</button></div>',`{folder.myLoadId && <p className="rr-linked-info">{folder.myLoadOnly?'MyLoad':'RoadReady + MyLoad'} · Open the original files online.{folder.separate?' Another folder shares this number. Its files are kept separate.':''}</p>}
   {!folder.myLoadOnly && <div className="rr-smart-actions"><button type="button" onClick={()=>scan('pod')}>Scan POD</button></div>}`);
patch(folders,'disabled={Boolean(opening)} onClick={()=>row.sources.length?', 'disabled={Boolean(opening)||Boolean(folder.myLoadOnly&&!row.sources.length)} onClick={()=>row.sources.length?');
patch(folders,"!row.sources.length?'Add ›':row.files.length", "!row.sources.length?(folder.myLoadOnly?'—':'Add ›'):row.files.length");
patch(folders,'<section className="rr-smart-section" aria-label="Trip logbooks">','{!folder.myLoadOnly && <><section className="rr-smart-section" aria-label="Trip logbooks">');
patch(folders,'>+ Add fuel receipt</button></section>', '>+ Add fuel receipt</button></section></>}');
patch(folders,'<button type="button" onClick={()=>scan()}>+ Add document</button>', '{!folder.myLoadOnly && <button type="button" onClick={()=>scan()}>+ Add document</button>}');
patch(folders,'{props.onContinueBilling&&!folder.shipment?',`{folder.myLoadId && <a href="/operator" className="rr-linked-open">Open MyLoad ›</a>}
   {props.onContinueBilling&&!folder.shipment&&!folder.myLoadOnly?`);
patch(folders,"{originalSyncLabel(doc)?' · '+originalSyncLabel(doc):''}","{doc.myLoadOnly?' · MyLoad':''}{doc.myLoadInactive?' · Not marked current':''}{originalSyncLabel(doc)?' · '+originalSyncLabel(doc):''}");

// Cold launches honor only our own fragment, never interrupt driving or dismiss an editor.
patch(app,"setState(initial.currentStatus === 'D' ? { ...initial, view:'driveMode', sheet:null } : initial);",`const requestedFolder=/^#rr-folder=(?:all|[a-f0-9]{64})$/.test(window.location.hash);
      setState(initial.currentStatus === 'D' ? { ...initial, view:'driveMode', sheet:null }
        : requestedFolder && !initial.sheet && !initial.selectMode && initial.view!=='dot'
          ? {...initial,view:'logs',homeSection:'load_documents'} : initial);`);
const learningImport="import {useFreightLearning} from '../owneros/FreightLearning.jsx';";
if(!fs.readFileSync(home,'utf8').includes(learningImport))fs.appendFileSync(home,'\n'+learningImport+'\n');
patch(home,"  const [businessSection, setBusinessSection] = useState(()=>state.homeSection||'');",`  const [businessSection, setBusinessSection] = useState(()=>state.homeSection||'');
  useFreightLearning((!state.activeDriverId||state.activeDriverId==='driver_primary')&&
    !state.sheet&&!state.selectMode&&state.view!=='dot'&&state.currentStatus!=='D');
  useEffect(()=>{
    const route=()=>{if(/^#rr-folder=(?:all|[a-f0-9]{64})$/.test(location.hash) && !state.sheet && state.currentStatus!=='D')setBusinessSection('load_documents');};
    route(); window.addEventListener('hashchange',route);
    return ()=>window.removeEventListener('hashchange',route);
  },[state.sheet,state.currentStatus]);`);
