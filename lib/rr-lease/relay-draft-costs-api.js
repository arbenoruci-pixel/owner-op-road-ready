import {createHash} from 'node:crypto';
import {authenticatedClient,readBounded} from './operator-api.js';
import {buildRelayPdf} from './relay-pdf.js';
import {normalizeRelayExtras,relayCostPdfModel,relayCostResponse} from './relay-draft-costs.js';
import {signRelayDraft} from './relay-draft-attestation.js';

const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const reply=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
class CostError extends Error { constructor(status,code,message){super(message);this.status=status;this.code=code;} }
const reject=(status,code,message)=>{throw new CostError(status,code,message);};
async function rpc(client,name,args) {
  const {data,error}=await client.rpc(name,args);
  if (error) {
    if (error.code==='42501') reject(403,'access','Open this draft with an authorized company account.');
    if (error.code==='40001' || error.code==='40P01') reject(409,'stale','This draft changed. Reload its saved amounts before trying again.');
    if (error.code==='55000') reject(409,'locked','This statement is locked. Its recorded amounts cannot be changed.');
    if (error.code==='23505') reject(409,'duplicate','This item or save request already exists. Check its reference before saving.');
    if (['22023','22P02'].includes(error.code)) reject(400,'invalid','Check the item type, amount and reason.');
    reject(503,'unavailable','The draft could not be checked. Reopen it before trying again.');
  }
  if (!data || typeof data.editable!=='boolean') reject(503,'unavailable','The draft could not be verified.');
  return data;
}
async function original(client,metadata) {
  if (!metadata || !uuid.test(metadata.id) || !/^[a-f0-9]{64}$/.test(metadata.sha256) ||
      !Number.isSafeInteger(metadata.byteSize) || metadata.byteSize<20 || metadata.byteSize>4194304 ||
      metadata.chunkCount!==Math.ceil(metadata.byteSize/49152)) throw Error('Invalid report metadata');
  const parts=[];
  for(let index=0;index<metadata.chunkCount;index++) {
    const {data,error}=await client.rpc('rr_lease_wallet_download_chunk',{p_document_id:metadata.id,p_index:index});
    if (error || typeof data!=='string') throw Error('Report is unavailable');
    const bytes=Buffer.from(data,'base64');
    if (bytes.length!==Math.min(49152,metadata.byteSize-index*49152)) throw Error('Report chunk differs');
    parts.push(bytes);
  }
  const bytes=Buffer.concat(parts);
  if (createHash('sha256').update(bytes).digest('hex')!==metadata.sha256) throw Error('Report checksum differs');
  return bytes;
}
function checkContext(context,operatorId,reportId) {
  if (context.operatorId!==operatorId || context.reportId!==reportId) reject(503,'unavailable','The draft could not be verified.');
}

export function relayDraftCostsHandler({authFactory=authenticatedClient,modelFactory=relayCostPdfModel,env=process.env}={}) {
  return async request=>{
    try {
      const {client,token}=authFactory(request);
      const {data,error}=await client.auth.getUser(token);
      if (error || !data?.user?.id || data.user.is_anonymous || !data.user.email_confirmed_at)
        reject(401,'auth','Sign in again to open this draft.');
      if (request.method==='GET') {
        const params=new URL(request.url).searchParams;
        if ([...params.keys()].some(key=>!['operatorId','reportId'].includes(key)) ||
          params.getAll('operatorId').length!==1 || params.getAll('reportId').length!==1) reject(400,'invalid','Choose a driver and report.');
        const operatorId=params.get('operatorId'),reportId=params.get('reportId');
        if (!uuid.test(operatorId || '') || !uuid.test(reportId || '')) reject(400,'invalid','Choose a driver and report.');
        const context=await rpc(client,'rr_company_relay_draft_costs',{p_operator_id:operatorId,p_report_id:reportId});
        checkContext(context,operatorId,reportId);
        if (context.editable) {
          try { await modelFactory(context,await original(client,context.report)); }
          catch { return reply({editable:false,operatorId,reportId,reason:'The original workbook and draft need review before costs can be changed.'}); }
        }
        return reply(relayCostResponse(context));
      }
      if (request.method!=='POST') return reply({error:'Use GET or POST.'},405);
      if (request.headers.get('content-type')?.split(';')[0]!=='application/json') reject(415,'invalid','Send draft costs as JSON.');
      let body;
      try { body=JSON.parse((await readBounded(request,16384)).toString('utf8')); }
      catch(error) { reject(error.status===413?413:400,'invalid','Check the draft cost request.'); }
      if (!body || typeof body!=='object' || Array.isArray(body) || Object.keys(body).some(key=>
        !['operatorId','reportId','draftId','revision','stamp','requestId','extras'].includes(key)) ||
        !['operatorId','reportId','draftId','requestId'].every(key=>typeof body[key]==='string'&&uuid.test(body[key])) ||
        !Number.isInteger(body.revision) || body.revision<0 || !/^[a-f0-9]{64}$/.test(body.stamp || ''))
        reject(400,'invalid','Check the draft cost request.');
      let extras;
      try { extras=normalizeRelayExtras(body.extras); }
      catch(error) { reject(error.message==='duplicate'?409:400,error.message==='duplicate'?'duplicate':'invalid',error.message); }
      const args={p_operator_id:body.operatorId,p_report_id:body.reportId,p_draft_id:body.draftId,p_revision:body.revision,
        p_stamp:body.stamp,p_request_id:body.requestId,p_extras:extras};
      // A retry is recognized before generating bytes; changing the submitted
      // items with an already-used request ID is rejected in the same RPC.
      const preview=await rpc(client,'rr_company_relay_save_draft_costs',args);
      checkContext(preview,body.operatorId,body.reportId);
      if (preview.status==='existing') return reply(relayCostResponse(preview));
      if (preview.status!=='preview' || !preview.editable) reject(409,'locked','This draft cannot be edited.');
      let model;
      try { model=await modelFactory(preview,await original(client,preview.report)); }
      catch { reject(409,'locked','The original workbook and draft need review before costs can be changed.'); }
      const pdf=Buffer.from(await buildRelayPdf({...model,draftCostRevision:body.revision+1}));
      let proof;
      try { proof=signRelayDraft({actorId:data.user.id,requestHash:preview.requestHash,pdf,keyValue:env.RR_RELAY_DRAFT_SIGNING_KEY}); }
      catch { reject(503,'unavailable','Draft saving is unavailable. Keep your entries and try again.'); }
      // The short-lived proof binds these exact server-rendered bytes and SQL's
      // canonical request to the verified bearer. No caller-supplied PDF/actor.
      const saved=await rpc(client,'rr_company_relay_commit_draft_costs',{...args,p_pdf:pdf.toString('base64'),
        p_key_id:proof.keyId,p_expires_at:proof.expiresAt,p_signature:proof.signature});
      checkContext(saved,body.operatorId,body.reportId);
      if (!['saved','existing'].includes(saved.status)) reject(503,'unverified','Save could not be verified. Reopen the draft before retrying.');
      // Confirm the live pointer after publication. A later edit must be reviewed
      // instead of displaying an old net as the current saved amount.
      const current=await rpc(client,'rr_company_relay_draft_costs',{p_operator_id:body.operatorId,p_report_id:body.reportId});
      checkContext(current,body.operatorId,body.reportId);
      if (!current.editable || current.draftId!==saved.draftId || current.revision!==saved.revision || current.stamp!==saved.stamp)
        reject(409,'stale','The draft changed after saving. Reopen it to check the latest amounts.');
      return reply({...relayCostResponse(current),status:saved.status});
    } catch(error) {
      if (error instanceof CostError) return reply({error:error.message,code:error.code},error.status);
      if (error.status===401) return reply({error:'Sign in again to open this draft.',code:'auth'},401);
      return reply({error:'The draft could not be saved or verified. Keep your entries and try again.',code:'unavailable'},503);
    }
  };
}
