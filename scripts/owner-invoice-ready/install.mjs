import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const owner = 'source/src/modules/owneros/';
const templates = path.dirname(fileURLToPath(import.meta.url));
const files = new Map();
function replace(file, before, after) {
  const input = files.get(file) ?? fs.readFileSync(owner + file,'utf8');
  assert.equal(input.split(before).length,2,'Unexpected owner billing code in '+file+': '+before.slice(0,55));
  files.set(file,input.replace(before,()=>after));
}
const store = 'ownerOpsStoreV102.js';
const ownerUI = 'OwnerOperatorOSV102.jsx';
const panel = 'InvoiceSendPanelV110320.jsx';
const submit = 'invoiceSubmissionV110320.js';
replace(store, '// SMART_IMPORT_RULES_V1', "import { invoiceEvidence } from './invoiceEvidence.js';\n// SMART_IMPORT_RULES_V1");
const existing = fs.readFileSync(owner+store,'utf8');
const start = existing.indexOf('export function billingReadinessV102(');
const end = existing.indexOf('  const accessorials = ',start);
assert.ok(start >= 0 && end > start);
replace(store,existing.slice(start,end),`export function billingReadinessV102(load = {}, documents = [], businessStore = {}, guides = []) {
  const loadNo = text(load.loadNo || load.orderNo).toUpperCase();
  const {docs,delivered,hasRate,hasBol,hasPod,tonu,stopProof} = invoiceEvidence(load,documents,businessStore,guides);
`);
replace(store,"label:'Final delivery proof', required:!tonu, complete:hasPod","label:'Final delivery proof', detail:stopProof.required?stopProof.detail:'Check the receiver signature, stamp or broker-authorized proof', required:!tonu, complete:hasPod");
replace(store,'complete:delivered || hasPod','complete:delivered');
replace(store,"label:'Rate Confirmation', required:true, complete:hasRate","label:'Rate Confirmation', detail:'Attach the accepted rate confirmation', required:true, complete:hasRate");

replace(submit,'// Billing-only packet planning.',"import { billingReadinessV102 } from './ownerOpsStoreV102.js';\n// Billing-only packet planning.");
replace(submit,'load_no: loadNo, type, podSigned: signature,','load_no: loadNo, document_type: type, type, podSigned: signature,');
replace(submit,'profile = {}, invoices = [], today =','profile = {}, invoices = [], businessStore = {}, guides = [], today =');
replace(submit,"const tonu=load.documentWorkflowStage==='tonu';",`const readiness = billingReadinessV102(load,documents,businessStore,guides);
  if (!readiness.ready) throw Error('Complete before invoicing: ' + readiness.missing.map(item=>item.detail || item.label).join(', '));
  const tonu = !readiness.checklist.find(item=>item.id==='delivery').required;`);
replace(submit,'const docs = documents.filter(doc => documentLoad(doc) === key(load.loadNo) && (kinds.has(documentKind(doc)) || billingEvidencePages(doc,load.loadNo).length))','const docs = readiness.docs.filter(doc => kinds.has(documentKind(doc)) || billingEvidencePages(doc,load.loadNo).length || [load.acceptedEvidenceV1?.bol?.sha256,load.acceptedEvidenceV1?.pod?.sha256].some(sha=>sha && sha === doc.sha256))');
const oldSubmission=fs.readFileSync(owner+submit,'utf8');
const previousChecks=oldSubmission.slice(oldSubmission.indexOf('  if (!docs.some(doc => documentKind(doc)'),oldSubmission.indexOf('  const unique = '));
assert.ok(previousChecks.includes('const signed ='));
replace(submit,previousChecks,'');
replace(submit,"clean(doc.extracted?.type || doc.classification?.selectedType || doc.type)","clean(doc.document_type || doc.extracted?.type || doc.classification?.selectedType || doc.type)");

replace(ownerUI,"import InvoiceSendPanelV110320", "import { reconcileBillingDocuments, requireCompletePacket } from './invoiceSubmissionV110320.js';\nimport { downloadPdfBytesV102 } from './ownerOpsPdfV102.js';\nimport InvoiceSendPanelV110320");
replace(ownerUI, '  const readiness = selectedLoad ? billingReadinessV102(selectedLoad,documents,businessStore) : null;',`  const billingGuides = useMemo(()=>Object.values(state.loadGuidesById || {}),[state.loadGuidesById]);
  const billingDocs = useMemo(()=>reconcileBillingDocuments(documents,businessStore.documents),[documents,businessStore.documents]);
  const readiness = selectedLoad ? billingReadinessV102(selectedLoad,billingDocs,businessStore,billingGuides) : null;
  const latestBilling = useRef(null);
  latestBilling.current = {state,selectedLoad,billingGuides};
  async function currentInvoiceContext(expected) {
    const vault = await listVaultDocumentsV102();
    const latest = latestBilling.current;
    const store = readBusinessStore();
    const loads = businessLoadRows(store,operationalCandidateContext(latest.state,store));
    const matches = loads.filter(row=>row.id===expected?.id && row.loadNo===expected.loadNo);
    if (latest.selectedLoad?.id!==expected?.id || latest.selectedLoad?.loadNo!==expected?.loadNo || matches.length!==1)
      throw Error('This load changed. Reopen Billing before preparing the invoice.');
    const originals = reconcileLoadFoldersV10974({loads,documents:vault,state:latest.state,businessStore:store}).allDocuments;
    const documents = reconcileBillingDocuments(originals,store.documents);
    const load = matches[0];
    const readiness = billingReadinessV102(load,documents,store,latest.billingGuides);
    if (!readiness.ready) throw Error('Complete before invoicing: '+readiness.missing.map(item=>item.detail || item.label).join(', '));
    return {load,documents: readiness.docs,businessStore:store,guides:latest.billingGuides};
  }`);
replace(ownerUI,'const updatedBusiness = updateBusinessRecord(businessStore,','const updatedBusiness = updateBusinessRecord(readBusinessStore(),');
replace(ownerUI,'async function generateInvoice() {\n    if (!selectedLoad) return;','async function generateInvoice() {\n    if (!readiness?.ready) return;');
replace(ownerUI,'await buildInvoicePdfV102({ invoice,load:selectedLoad,profile:profileDraft });',`const first = await currentInvoiceContext(selectedLoad);
      const {load} = first;
      if (number(load.gross || load.total) !== total) throw Error('The rate changed. Review the load and try again.');
      const {bytes} = await buildInvoicePdfV102({ invoice,load,profile:profileDraft,download:false });
      const latest = await currentInvoiceContext(load);
      if (invoiceSourcesChanged(first,latest)) throw Error('The billing paperwork changed. Review the updated invoice.');
      downloadPdfBytesV102(bytes,fileSafe(invoiceNo)+'.pdf');`);
replace(ownerUI,'async function generatePacket() {\n    if (!selectedLoad) return;','async function generatePacket() {\n    if (!readiness?.ready) return;');
replace(ownerUI,'const result = await buildBillingPacketPdfV102({ invoice,load:selectedLoad,profile:profileDraft,documents:selectedDocs });',`const first = await currentInvoiceContext(selectedLoad);
      if (number(first.load.gross) !== invoice.total) throw Error('The rate changed. Review the load and try again.');
      const result = await buildBillingPacketPdfV102({ invoice,load:first.load,profile:profileDraft,documents:first.documents,download:false });
      requireCompletePacket(first,result);
      const latest = await currentInvoiceContext(first.load);
      if (invoiceSourcesChanged(first,latest)) throw Error('The billing paperwork changed. Review the updated packet.');
      downloadPdfBytesV102(result.bytes,'billing-packet-'+fileSafe(first.load.loadNo)+'.pdf');`);
replace(ownerUI,'reconcileBillingDocuments, requireCompletePacket','invoiceSourcesChanged, reconcileBillingDocuments, requireCompletePacket');
replace(ownerUI,'onClick={generateInvoice}>Generate invoice','onClick={generateInvoice} disabled={!readiness.ready || loadingDocs}>Generate invoice');
replace(ownerUI,'onClick={generatePacket} disabled={!readiness.ready}','onClick={generatePacket} disabled={!readiness.ready || loadingDocs}');
replace(ownerUI,"{status:'submitted',invoiceNo:receipt.invoiceNo","{status:'submitted',operationalStatus:selectedLoad.operationalStatus,invoiceNo:receipt.invoiceNo");
replace(ownerUI,'load={selectedLoad} documents={documents} reviewedDocuments={businessStore.documents}', 'load={selectedLoad} documents={billingDocs} businessStore={businessStore} guides={billingGuides} getCurrent={currentInvoiceContext} loading={loadingDocs}');
replace(panel,'planInvoiceSubmission, reconcileBillingDocuments, requireCompletePacket','invoiceSourcesChanged, planInvoiceSubmission, requireCompletePacket');
replace(panel,'invoices, reviewedDocuments, onAccepted','invoices, businessStore, guides, getCurrent, loading, onAccepted');
replace(panel,'try { return { plan: planInvoiceSubmission({ load, documents: reconcileBillingDocuments(documents, reviewedDocuments), profile, invoices }) }; }',`if (loading) return {};
    try { return { plan: planInvoiceSubmission({ load, documents, businessStore, guides, profile, invoices }) }; }`);
replace(panel,'[load, documents, reviewedDocuments, profile, invoices]','[load, documents, businessStore, guides, loading, profile, invoices]');
replace(panel,'const execute = () => submitInvoiceOnce(',`const execute = async () => {
        const current = planInvoiceSubmission({...await getCurrent(load),profile,invoices});
        if (invoiceSourcesChanged(plan,current) || current.to !== plan.to) throw Error('The billing paperwork changed. Review the updated packet.');
        return submitInvoiceOnce(`);
replace(panel,'signal: AbortSignal.timeout(60_000) }) });','signal: AbortSignal.timeout(60_000) }) });\n      };');
replace(submit,'export function requireCompletePacket(plan, result) {',`export function invoiceSourcesChanged(before,after) {
  const keys = plan => plan.documents.map(doc => JSON.stringify([
    doc.sha256 || doc.content_hash || '', doc.client_document_id || doc.local_id || doc.id || '',
    documentKind(doc), doc.billingEvidencePagesV110413 || [],
  ])).sort();
  return before.load.id !== after.load.id || before.load.loadNo !== after.load.loadNo ||
    ['broker','billingEmail','origin','destination'].some(key=>before.load[key]!==after.load[key]) ||
    amount(before.load.gross ?? before.load.total) !== amount(after.load.gross ?? after.load.total) ||
    JSON.stringify(keys(before)) !== JSON.stringify(keys(after));
}
export function requireCompletePacket(plan, result) {`);
replace(panel,'const [packet, setPacket] = useState(null);','const [prepared, setPacket] = useState(null);');
replace(panel,'const plan = planning.plan;','const plan = planning.plan;\n  const packet = prepared && prepared.plan === plan ? prepared : null;');
replace(panel,'const recordKey = plan && `road-ready-invoice-send-v110320:${outlookOwnerKey()}:${plan.load.id || plan.load.loadNo}`;','const recordKey = load && `road-ready-invoice-send-v110320:${outlookOwnerKey()}:${load.id || load.loadNo}`;');
replace(panel,"JSON.parse(localStorage.getItem(recordKey) || 'null') || plan?.priorSubmission","JSON.parse(localStorage.getItem(recordKey) || 'null') || priorReceipt");
replace(panel,'  const recordKey = load &&',`  const priorReceipt = useMemo(()=>{
    const row = (invoices || []).find(item=>load && item.loadNo===load.loadNo && item.acceptedAt);
    return row ? {...row,status:'accepted'} : null;
  },[invoices,load?.loadNo]);
  const recordKey = load &&`);
replace(panel,'[plan, recordKey]','[plan, recordKey, priorReceipt]');
const initialPanel=fs.readFileSync(owner+panel,'utf8');
const preview=initialPanel.slice(initialPanel.indexOf('  function preview()'), initialPanel.indexOf('  const tooLarge'));
replace(panel,preview,`  async function openPacket(download = false) {
    if (!packet || busy) return;
    const popup = download ? null : window.open('about:blank','_blank');
    if (popup) popup.opener = null;
    try {
      const current = planInvoiceSubmission({...await getCurrent(load),profile,invoices});
      if (invoiceSourcesChanged(plan,current) || plan.to !== current.to) throw Error('The billing paperwork changed. Review the updated packet.');
      if (download) downloadPdfBytesV102(packet.bytes,plan.fileName);
      else if (popup) {
        const url = URL.createObjectURL(new Blob([packet.bytes],{type:'application/pdf'}));
        popup.location.replace(url); setTimeout(()=>URL.revokeObjectURL(url),120_000);
      }
    } catch(e) { popup?.close(); setError(e.message); }
  }
`);
replace(panel,'onClick={preview}>Preview','onClick={()=>openPacket()}>Preview');
replace(panel,'onClick={() => downloadPdfBytesV102(packet.bytes, plan.fileName)}','onClick={()=>openPacket(true)}');
for(const [name,source] of files)fs.writeFileSync(owner+name,source);
fs.copyFileSync(path.join(templates,'invoiceEvidence.js'),owner+'invoiceEvidence.js');
