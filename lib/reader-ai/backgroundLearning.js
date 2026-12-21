import {candidateFreightLayouts,mergeFreightLayouts} from '../../packages/smart-reader-core/src/freightLayout.js';

export const learningEvent='roadready-freight-learning';
const key=owner=>'roadready-freight-learning-v1:'+owner;
const token=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const tag=async values=>{
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(values)));
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('');
};

// No page text, field values, filenames or load references in storage.
// Tags prevent two scans of the same load or the same file from voting twice.
export function learningState(owner,storage){
  const empty={enabled:false,samples:[],templates:[],next:0};
  if(!owner)return empty;
  try{
    const raw=JSON.parse((storage||globalThis.localStorage).getItem(key(owner)));
    if(raw?.enabled!==true||!Array.isArray(raw.samples))return empty;
    const samples=[];
    for(const item of raw.samples.slice(-30)){
      if(!token(item?.file)||!token(item.trip)||samples.some(s=>s.file===item.file))continue;
      samples.push({file:item.file,trip:item.trip,forms:mergeFreightLayouts([],item.forms).slice(0,5)});
    }
    let templates=[];
    for(const [i,s] of samples.entries()){
      for(const form of s.forms){
        if(samples.slice(0,i).some(other=>other.trip!==s.trip&&other.forms.some(f=>mergeFreightLayouts([f],[form]).length===1))){
          templates=mergeFreightLayouts(templates,[form]);
        }
      }
    }
    return {enabled:true,samples,templates,next:Number.isSafeInteger(raw.next)?raw.next:0};
  }catch{return empty;}
}

export function setLearning(owner,enabled,storage=globalThis.localStorage){
  if(!owner)return;
  if(enabled)storage.setItem(key(owner),JSON.stringify({enabled:true,samples:[],next:0}));
  else storage.removeItem(key(owner));
}

const running=new Set();
export async function learnNext({owner,active,list,read,recognize,signal,storage=globalThis.localStorage,now=Date.now}){
  const current=()=>!signal.aborted&&active()&&learningState(owner,storage).enabled;
  if(!owner||running.has(owner)||!current()||learningState(owner,storage).next>now())return;
  running.add(owner);
  try{
    const originals=await list({accountId:owner,deferPickupCheck:true});
    if(!current()||!Array.isArray(originals))return;
    const sources=[];
    for(const document of originals.slice(0,30)){
      if(!document?.loadId||!document.id||!['bol','pod'].includes(document.kind)||!token(document.sha256)||
        !(document.byteSize>0&&document.byteSize<=12*1024*1024))continue;
      const file=await tag([owner,'file',document.sha256]);
      if(!sources.some(s=>s.file===file))sources.push({document,file,trip:await tag([owner,'trip',document.loadId])});
    }
    if(!current())return;
    const state=learningState(owner,storage);
    const samples=state.samples.filter(s=>sources.some(src=>src.file===s.file&&src.trip===s.trip&&s.forms.every(t=>t.kind===src.document.kind)));
    // Prefer different loads, then process other originals from the same load.
    const pending=sources.filter(src=>!samples.some(s=>s.file===src.file));
    const item=pending.find(src=>!samples.some(s=>s.trip===src.trip))||pending[0];
    if(item){
      const {document,file,trip}=item;
      let forms=[];
      try{
        const blob=await read({accountId:owner,document,learning:true});
        if(!current())return;
        if(blob?.size===document.byteSize){
          const pages=await recognize(blob,{signal});
          if(!current())return;
          forms=candidateFreightLayouts(pages,document.kind);
        }
      }catch{
        // A superseded BOL or an unreadable file cannot block other loads.
        if(!current())return;
      }
      samples.push({file,trip,forms});
    }
    // Pause between originals. When caught up, refresh the list every 4 hours.
    if(current()&&sources.length)storage.setItem(key(owner),JSON.stringify({enabled:true,samples,next:now()+(pending.length>1?5:240)*60000}));
  }finally{running.delete(owner);}
}
