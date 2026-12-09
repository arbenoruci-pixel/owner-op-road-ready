import {createHash} from 'node:crypto';
import {PDFDocument,PDFDict,PDFArray,PDFName,PDFString,PDFHexString,PDFRawStream,decodePDFRawStream} from 'pdf-lib';
import {parseRelayWorkbook} from './relay-workbook.js';

const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const kinds=new Set(['other','eld','drug_test','advance','credit']);
const fail=message=>{throw Error(message);};

export function normalizeRelayExtras(items) {
  if (!Array.isArray(items) || items.length>20) fail('Use up to 20 one-time items.');
  const ids=new Set(),references=new Set();
  return items.map(item=>{
    if (!item || typeof item!=='object' || Array.isArray(item) ||
      Object.keys(item).some(key=>!['id','kind','description','amountCents','reference'].includes(key)) ||
      typeof item.id!=='string' || !uuid.test(item.id) || !kinds.has(item.kind) ||
      !Number.isSafeInteger(item.amountCents) || item.amountCents<1 || item.amountCents>100000000 ||
      typeof item.description!=='string' || (item.reference!=null && typeof item.reference!=='string'))
      fail('Check the item type, amount and reason.');
    const id=item.id.toLowerCase(),description=item.description.trim(),reference=(item.reference || '').trim().replace(/\s+/g,' ');
    if (!description || description.length>160 || reference.length>120 || /[\x00-\x1f\x7f]/.test(description+reference))
      fail('Use a reason up to 160 characters and a reference up to 120 characters.');
    if (ids.has(id) || reference && references.has(reference.toLowerCase())) fail('duplicate');
    ids.add(id); if (reference) references.add(reference.toLowerCase());
    return {id,kind:item.kind,description,amountCents:item.amountCents,reference};
  });
}

export function relayExtrasNet(baseNetCents,extras) {
  if (!Number.isSafeInteger(baseNetCents) || Math.abs(baseNetCents)>100000000000) fail('Invalid original net.');
  return normalizeRelayExtras(extras).reduce((net,item)=>net+(item.kind==='credit'?1:-1)*item.amountCents,baseNetCents);
}

// Only the single workbook inside the exact, checksum-verified saved report is
// accepted. No uploaded or browser-supplied replacement report enters editing.
export async function relayWorkbookFromReport(bytes,expectedSha) {
  if (!(bytes instanceof Uint8Array) || bytes.length>4194304 || sha(bytes)!==expectedSha) fail('Original report checksum differs.');
  const document=await PDFDocument.load(bytes,{updateMetadata:false});
  const names=document.catalog.lookupMaybe(PDFName.of('Names'),PDFDict);
  const tree=names?.lookupMaybe(PDFName.of('EmbeddedFiles'),PDFDict);
  if (!tree) fail('Original workbook is missing.');
  const files=[],visited=new Set();
  function read(node,depth=0) {
    if (depth>8 || visited.has(node) || visited.size>50) fail('Ambiguous report attachments.');
    visited.add(node);
    const pairs=node.lookupMaybe(PDFName.of('Names'),PDFArray);
    if (pairs) {
      if (pairs.size()%2 || pairs.size()>40) fail('Ambiguous report attachments.');
      for(let i=0;i<pairs.size();i+=2) {
        const spec=pairs.lookup(i+1,PDFDict);
        const name=spec.lookupMaybe(PDFName.of('UF'),PDFString,PDFHexString)?.decodeText() ||
          spec.lookupMaybe(PDFName.of('F'),PDFString,PDFHexString)?.decodeText();
        if (!/\.xlsx$/i.test(name || '')) continue;
        const embedded=spec.lookup(PDFName.of('EF'),PDFDict);
        const stream=embedded.lookupMaybe(PDFName.of('UF'),PDFRawStream) || embedded.lookup(PDFName.of('F'),PDFRawStream);
        const content=decodePDFRawStream(stream).decode();
        if (content.length>3145728) fail('Original workbook is too large.');
        files.push({name,bytes:new Uint8Array(content)});
      }
    }
    const children=node.lookupMaybe(PDFName.of('Kids'),PDFArray);
    if (children) for(let i=0;i<children.size();i++) read(children.lookup(i,PDFDict),depth+1);
  }
  read(tree);
  if (files.length!==1) fail('One original workbook is required.');
  return files[0].bytes;
}

const companyName=value=>String(value || '').normalize('NFKC').trim().toLowerCase().replace(/[.,]/g,'').replace(/\s+/g,' ');
export async function relayCostPdfModel(context,reportBytes) {
  const workbook=await relayWorkbookFromReport(reportBytes,context.report.sha256);
  const source=parseRelayWorkbook(workbook),q=context.quote;
  if (sha(workbook)!==q.workbookSha || source.invoiceId!==context.invoiceId || source.periodStart!==context.periodStart ||
      source.periodEnd!==context.periodEnd || source.grossCents!==context.base.grossCents ||
      source.grossCents!==q.grossCents || companyName(source.carrier)!==companyName(q.carrierName) ||
      source.driverName && companyName(source.driverName)!==companyName(q.driverName)) fail('Original workbook and saved draft differ.');
  const base=context.base;
  for (const key of ['grossCents','feeCents','insuranceCents','eldCents','recoveryCents','netCents']) {
    if (!Number.isSafeInteger(base[key]) || Math.abs(base[key])>100000000000 || base[key]!==q[key] ||
      key!=='netCents' && base[key]<0) fail('Original draft amounts differ.');
  }
  if (base.grossCents-base.feeCents-base.insuranceCents-base.eldCents-base.recoveryCents!==base.netCents)
    fail('Original draft amounts do not balance.');
  const extras=normalizeRelayExtras(context.extras),netCents=relayExtrasNet(base.netCents,extras);
  if (netCents!==context.netCents) fail('Extra items do not balance.');
  return {...source,...q,extras,netCents};
}

export function relayCostResponse(context) {
  const keys=['editable','reason','status','operatorId','reportId','draftId','revision','stamp','invoiceId','periodStart',
    'periodEnd','base','extras','netCents'];
  return Object.fromEntries(keys.filter(key=>context[key]!==undefined).map(key=>[key,context[key]]));
}
