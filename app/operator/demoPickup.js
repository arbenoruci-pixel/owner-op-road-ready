import {pickupParts} from './pickupWizard.js';

const success = data => ({data,error:null});
const denied = (code='DEMO_ONLY') => ({data:null,error:{code,message:'Unavailable in this demo pickup.'}});
const now = () => new Date().toISOString();
// 48 KiB of original data. Each base64 segment can be independently decoded
// and checked by the same preview reader used by the real pickup wizard.
const segment = 65536;

// This intentionally has no Supabase dependency, login or fallback transport.
// A new run owns all its own bytes, progress and simulated mail receipts.
export function createDemoPickup({loadId,stopKey,loadNumber,onComplete,onLoaded,onFiles}) {
  const docs = new Map(), contents = new Map(), hashes = new Map(), requests = new Map();
  const address = {recipient:'broker@example.test',cc:'driver@example.test',loadNumber,awaitBrokerOk:false,source:'demo'};
  let handledAt=null, doneAt=null, receipt=null;
  function status() {
    return receipt ? {...receipt,documentIds:[...receipt.documentIds]} : {
      ...address,status:handledAt?'ready':'unavailable',documentIds:[],sentParts:0,count:0,
    };
  }

  function save(args) {
    const {p_request_id:request,p_kind:kind,p_base64:bytes,p_file_name:name,p_sha256:hash,p_mime:mime}=args;
    if (!handledAt || receipt || !request || !name || !['bol','cargo','seal'].includes(kind) ||
        !['application/pdf','image/jpeg','image/png','image/webp'].includes(mime) ||
        !/^[a-f0-9]{64}$/.test(hash) || typeof bytes!=='string' || !bytes || bytes.length%4) return denied();
    const existing=docs.get(requests.get(request) || hashes.get(hash));
    if (existing) {
      if (existing.attachment_kind!==kind || existing.mime_type!==mime || existing.sha256!==hash ||
          contents.get(existing.id)!==bytes) return denied('23505');
      requests.set(request,existing.id);
      return success({...existing});
    }
    const id='demo-'+crypto.randomUUID();
    const doc={
      id,load_id:loadId,kind:kind==='bol'?'bol':'supporting',attachment_kind:kind,
      file_name:name,mime_type:mime,sha256:hash,is_ready:true,created_at:now(),
      byte_size:bytes.length*3/4-(bytes.endsWith('==')?2:bytes.endsWith('=')?1:0),
      storage_backend:'database',chunk_count:Math.ceil(bytes.length/segment),
    };
    docs.set(id,doc);
    contents.set(id,bytes);
    hashes.set(hash,id);
    requests.set(request,id);
    onFiles?.(docs.size);
    return success({...doc});
  }

  async function rpc(name,args={}) {
    if (name==='rr_lease_download_chunk') {
      const {p_document_id:id,p_index:index}=args;
      if (!docs.has(id) || !Number.isInteger(index) || index<0 || index>=docs.get(id).chunk_count) return denied();
      return success(contents.get(id).slice(index*segment,(index+1)*segment));
    }
    if (args.p_load_id!==loadId || args.p_stop_key!==stopKey) return denied();
    switch (name) {
      case 'rr_pickup_mail_status': return success(status());
      case 'rr_pickup_attachments': return success(Array.from(docs.values(),doc=>({...doc})));
      case 'rr_pickup_attachment_file': return save(args);
      case 'rr_driver_terminal_step':
        if (args.p_action==='handled') {
          if (!handledAt) {handledAt=now();onLoaded?.(handledAt);}
        } else if (args.p_action==='complete' && receipt?.status==='accepted') {
          if (!doneAt) {doneAt=now();onComplete?.();}
        } else return denied();
        return success({key:stopKey,terminalProgress:{handledAt},doneAt});
      default: return denied();
    }
  }

  async function invoke(name,{body}={}) {
    if (name!=='rr-pickup-packet' || !handledAt || !body || body.loadId!==loadId || body.stopKey!==stopKey ||
        body.loadNumber!==loadNumber || body.recipient!==address.recipient || body.cc!==address.cc ||
        body.awaitBrokerOk!==false) return denied();
    const ids=body.documentIds;
    if (!Array.isArray(ids) || new Set(ids).size!==ids.length || !ids.every(id=>docs.has(id)) ||
        !ids.some(id=>docs.get(id).kind==='bol')) return denied();
    if (receipt && (receipt.documentIds.length!==ids.length || ids.some((id,i)=>receipt.documentIds[i]!==id))) return denied();
    if (receipt?.status==='accepted') return success(status());
    const parts=pickupParts(ids.map(id=>docs.get(id))).length;
    const part=(receipt?.sentParts||0)+1;
    const final=part===parts;
    receipt={...address,documentIds:[...ids],count:ids.length,parts,part,sentParts:part,
      status:final?'accepted':'retry',sentAt:final?now():null};
    return success({...status(),status:final?'accepted':'continue'});
  }

  return Object.freeze({demoPickup:true,rpc,functions:Object.freeze({invoke})});
}
