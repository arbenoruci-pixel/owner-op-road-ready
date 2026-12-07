import {authenticatedClient,readBounded} from './operator-api.js';
import {reportDigest} from './report-import.js';
import {parseRelayWorkbook} from './relay-workbook.js';
import {buildRelayPdf,buildRecoveryPdf} from './relay-pdf.js';

const reply=(body,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
const reject=(error,status=409)=>reply({error},status);
const signIn=()=>reject('Sign in again to open this report.',401);
const unavailable=()=>reject('Open this driver as the carrier owner to import a weekly report.',403);
const id=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const name=value=>String(value || '').normalize('NFKC').trim().toLowerCase().replace(/[.,]/g,'').replace(/\s+/g,' ');
const pdf=async data=>Buffer.from(await data).toString('base64');
const stale='The report or settlement changed. Choose the file again to verify the latest amounts.';

export function relayWeekHandler(authFactory=authenticatedClient) {
  return async request=>{
    let auth;
    try { auth=authFactory(request); } catch { return signIn(); }
    try {
      const {client,token}=auth;
      const {data,error}=await client.auth.getUser(token);
      if (error || !data?.user?.id || data.user.is_anonymous || !data.user.email_confirmed_at) return signIn();
      const query=new URL(request.url).searchParams;
      const operatorId=query.get('operatorId'),action=query.get('action');
      if (!id.test(operatorId) || !['preview','save','details'].includes(action)) return reject('Invalid import request.',400);
      if (request.headers.get('content-type')?.split(';')[0]!=='application/octet-stream') return reject('Choose an Amazon Relay .xlsx file.',415);
      const bytes=await readBounded(request,3145728);
      let report;
      try { report=parseRelayWorkbook(bytes); }
      catch (err) {
        const msg=/^[A-Za-z][ A-Za-z0-9.,#:-]{1,150}$/.test(err.message) ? err.message : 'Check the original workbook and the totals on both sheets.';
        return reject('Could not verify the Amazon report. '+msg,422);
      }
      // Only a reader with access to this particular wallet PDF can inspect its load lines.
      if (action==='details') {
        const source=request.headers.get('X-Relay-Report');
        if (!id.test(source)) return reject('Invalid report.',400);
        const saved=await client.from('rr_lease_wallet_documents').select('id').eq('operator_id',operatorId)
          .eq('id',source).eq('is_ready',true).eq('is_current',true).eq('category','other')
          .eq('slot_key','relay.statement.'+report.invoiceId.toLowerCase()).maybeSingle();
        if (saved.error || !saved.data) return reject('This report is unavailable.',403);
        return reply(report);
      }
      const args={p_operator_id:operatorId,p_invoice:report.invoiceId,p_start:report.periodStart,
        p_gross:report.grossCents,p_sha256:reportDigest(bytes)};
      const quote=await client.rpc('rr_company_relay_quote',args);
      if (quote.error || !quote.data) return quote.error?.code==='42501' ? unavailable() : reject('Unable to check this settlement. Refresh and try again.',503);
      const q=quote.data;
      if (q.status==='review') return action==='save' ? reject(q.message || stale) : reply({...report,...q});
      if (name(q.carrierName)!==name(report.carrier)) return reject('The carrier on this report does not match your company.',422);
      if (report.driverName && name(q.driverName)!==name(report.driverName)) return reject('The report names a different driver.',422);
      const model={...report,...q};
      if (action==='preview' || q.status==='existing') return reply(model);
      if (q.status!=='preview' || !q.stamp || request.headers.get('X-Relay-Stamp')!==q.stamp) return reject(stale);
      const confirmed=request.headers.get('X-Relay-Confirmed')==='yes';
      const recovery=request.headers.get('X-Relay-Recovery')==='yes';
      if (!confirmed || (q.recoveryCents>0 && !recovery)) return reject('Confirm the assigned loads and any outstanding balance first.');
      const saved=await client.rpc('rr_company_relay_save',{...args,p_stamp:q.stamp,p_confirmed:confirmed,
        p_recovery_confirmed:recovery,p_report:await pdf(buildRelayPdf(model,bytes)),p_draft:await pdf(buildRelayPdf(model)),
        p_recovery:q.recoveryCents>0 ? await pdf(buildRecoveryPdf(model)) : null});
      if (saved.error?.code==='42501') return unavailable();
      if (saved.error || !['saved','existing'].includes(saved.data?.status)) return reject(saved.data?.message || stale);
      const verified=await client.rpc('rr_company_relay_quote',args);
      if (verified.error || verified.data?.status!=='existing' || !saved.data.reportId || !saved.data.draftId ||
          verified.data.reportId!==saved.data.reportId || verified.data.draftId!==saved.data.draftId)
        return reject('Save unverified. Reopen the report to check the current draft.',503);
      return reply(saved.data);
    } catch (err) {
      if (err.status===413) return reject('Select a workbook up to 3 MB.',413);
      if (err.status===400) return reject('Choose a non-empty .xlsx file.',400);
      return reject('Unable to verify the report. Reopen it before trying again.',503);
    }
  };
}
