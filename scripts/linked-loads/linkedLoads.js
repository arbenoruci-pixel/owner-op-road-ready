// Read-only projections. Never persist a linked load, add it to a settlement,
// or use a carrier account as evidence of which driver operated a vehicle.
const ref = v => String(v || '').trim().toUpperCase();
const number = row => ref(row.canonicalLoadNo || row.loadNo || row.load_no || row.loadNumber);
const hash = doc => {
  const value = String(doc.sha256 || doc.content_hash || '').toLowerCase();
  return /^[0-9a-f]{64}$/.test(value) ? value : '';
};
const labels = {ratecon:'Ratecon', pod:'POD', bol:'Pickup BOL', invoice:'Invoice', supporting:'Supporting document'};
const statusDone = new Set(['delivered','closed','paid','cancelled','canceled','completed','settled','invoiced','void']);
const originalKey = doc => hash(doc) || doc.id;

export function projectMyLoad(source) {
  if (!source?.accountId || source.status !== 'loaded') return [];
  return source.loads.map(row => {
    const reference = ref(row.loadNo);
    const seen = new Set();
    const documents = [...row.documents].sort((a,b)=>Number(b.current)-Number(a.current)).flatMap(doc=>{
      if (!doc.id || doc.loadId !== row.id || seen.has(originalKey(doc))) return [];
      seen.add(originalKey(doc));
      const label = labels[doc.kind] || 'Document';
      const inactive = doc.current===false;
      const dated = doc.kind==='ratecon' || doc.kind==='bol' ? row.pickup || row.delivery : row.delivery || row.pickup;
      const name = doc.name || label;
      return [{
        id:'myload-doc:'+doc.id, loadNo:reference, type:doc.kind==='ratecon'?'rate_confirmation':doc.kind,
        title:label+' · '+reference+' · MyLoad'+(inactive?' · Not marked current':''), original_file_name:name, fileName:name,
        myLoadInactive:inactive,
        document_date:dated, created_at:doc.createdAt, mime_type:doc.mimeType, sha256:doc.sha256,
        myLoadOriginal:{accountId:source.accountId,document:doc}, myLoadOnly:true,
      }];
    });
    return {
      id:'myload:'+row.id, myLoadId:row.id, myLoadOnly:true, reference, loadNo:reference,
      origin:row.origin, destination:row.destination, broker:row.broker,
      source:{loadNo:reference,pickupDate:row.pickup,deliveryDate:row.delivery,status:row.status,broker:row.broker},
      updatedAt:Date.parse(row.delivery || row.pickup) || 0, logs:[], documents,
      completed:statusDone.has(String(row.status || '').toLowerCase()),
    };
  });
}

// Keep an existing original's annotations and provide its byte-identical MyLoad
// copy as a fallback. Same name or number without the same hash is insufficient.
export function linkFiles(local, incoming) {
  const byHash = new Map();
  const result = [...local];
  const key = d => hash(d) && number(d) ? JSON.stringify([number(d),hash(d)]) : d.myLoadOnly && d.id ? 'source:'+d.id : '';
  local.forEach((doc,i)=>{ if (key(doc)) byHash.set(key(doc),i); });
  for (const doc of incoming) {
    const i = byHash.get(key(doc));
    if (i === undefined) {
      if (key(doc)) byHash.set(key(doc),result.length);
      result.push(doc);
    } else if (!result[i].myLoadOriginal) {
      result[i] = {...result[i],myLoadOriginal:doc.myLoadOriginal};
    }
  }
  return result;
}

function linkedPair(local, remote) {
  const stable = local.source.myLoadSourceId || local.source.myload_load_id;
  if (stable) return stable===remote.myLoadId;
  if (!local.reference || local.reference!==remote.reference) return false;
  const hashes = new Set(local.documents.map(hash).filter(Boolean));
  return remote.documents.some(d=>hashes.has(hash(d)));
}

export function linkFolders(local, incoming) {
  if (!incoming.length) return local;
  const matches = incoming.map(remote=>local.filter(f=>!f.shipment && linkedPair(f,remote)));
  const folders = [...local];
  incoming.forEach((remote,i)=>{
    const [found] = matches[i];
    if (found && matches[i].length===1 && matches.filter(group=>group.includes(found)).length===1) {
      const position = local.indexOf(found);
      folders[position] = {...found,myLoadId:remote.myLoadId,documents:linkFiles(found.documents,remote.documents),
        origin:found.origin || remote.origin,destination:found.destination || remote.destination,broker:found.broker || remote.broker};
    } else {
      const separate = local.some(f=>f.reference===remote.reference) || incoming.some(f=>f!==remote && f.reference===remote.reference);
      folders.push({...remote,separate});
    }
  });
  return folders.sort((a,b)=>(b.updatedAt||0)-(a.updatedAt||0) || a.reference.localeCompare(b.reference));
}

// Show the document type supplied by MyLoad. A delivery POD is not a pickup BOL.
export function linkedChecklist(folder, rows) {
  if (!folder.myLoadId) return rows;
  return rows.map(row=>{
    const sources = row.sources.filter(s=>!s.doc.myLoadOnly).map(s=>{
      const linked=folder.documents.find(d=>!d.myLoadOnly && d.myLoadOriginal && hash(d) && hash(d)===hash(s.doc));
      return linked ? {...s,doc:linked} : s;
    });
    for (const doc of folder.documents) {
      if (doc.myLoadOnly && doc.type===row.kind) sources.push({doc,pages:[]});
    }
    const files = sources.map(s=>s.doc);
    if (!files.length) return {...row,files,sources,status:row.due?'missing':'later',detail:row.due?'Missing':row.kind==='pod'?'Add after delivery':'Add at pickup'};
    if (!files.some(d=>d.myLoadOnly)) return {...row,files,sources};
    const review = sources.some(s=>!s.doc.myLoadOnly) && ['review','partial'].includes(row.status);
    const inactive = files.every(d=>d.myLoadInactive);
    return {...row,files,sources,status:inactive?'review':review?row.status:'saved',
      detail:inactive?'MyLoad · Not marked current':files.length+' linked · MyLoad'+(review?' · Check details':'')};
  });
}

export function linkMonth(model, incoming, documents) {
  const active = incoming.filter(f=>{
    const {pickupDate:first,deliveryDate:last}=f.source;
    return (first || last) && (first || last)<=model.end && (last || first)>=model.start;
  });
  if (!active.length) return model;
  const local = model.loads.map(row=>({source:row, reference:number(row), documents:documents.filter(d=>number(d)===number(row))}));
  const loads = linkFolders(local,active);
  return {...model,loads,files:linkFiles(model.files,active.flatMap(f=>f.documents)),myLoadCount:active.length};
}
