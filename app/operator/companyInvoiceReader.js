// Reading is advisory only. No email, approval, storage or change to the load.
import {parseUSDCents} from '../../lib/rr-lease/intake-contract.js';
import {nativePdfLayout} from '../../packages/smart-reader-core/src/pdfLayout.js';
import {totalRateLabel} from '../../packages/smart-reader-core/src/rateVocabulary.js';

const rateLabel = String.raw`(?:${totalRateLabel}|TOTAL (?:TO|DUE TO) CARRIER|(?:TOTAL )?PAY TO CARRIER|CARRIER (?:PAY )?TOTAL|TOTAL (?:LOAD (?:PAY|RATE)|AGREED RATE|CARRIER CHARGES)|FREIGHT RATE|RATE TO CARRIER)`;
const receiptLabel = String.raw`(?:ELECTRONIC PAYMENT|AMOUNT PAID|PAID AMOUNT|TOTAL (?:PAYMENTS?|PAID|COST|CHARGED|AMOUNT PAID)|GRAND TOTAL|RECEIPT TOTAL|TOTAL|LUMPER (?:TOTAL|CHARGE|FEE))`;
const money = String.raw`(?:US\$|\$|USD\s*\$?)?\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{2})?(?:\s*USD)?`;
const labeled = label => new RegExp(String.raw`^(${label})(?:\s*[:=]\s*|\s+|(?=\$))(${money})$`,'i');
const rate = labeled(rateLabel), receipt = labeled(receiptLabel);
const foreign = /[€£¥]|\b(?:CAD|EUR|GBP|MXN|AUD|CHF)\b|(?:CA|C)\$/i;
const clean = text => String(text).replace(/[\u0000-\u001f|]/g,' ').replace(/\s+/g,' ').trim();
function dollars(value) {
  const amount = value.replace(/^(?:US\$|USD)\s*/i,'').replace(/\s*USD$/i,'').replace(/^\$\s*/,'');
  try { return parseUSDCents(amount); } catch { return null; }
}

function includesLumper(lines) {
  // "Include lumper receipt with your invoice" is a submission instruction.
  return lines.some(({text,page,source},i)=>{
    if (/\b(?:no|exclude[ds]?|not included|not paid)\b/i.test(text)) return false;
    if (/\b(?:rate|total|pay) (?:already )?includes? (?:the |all )?lumpers?\b|\blumpers?(?: fees?| charges?)? (?:is |are )?(?:already )?included\b|\binclud(?:es|ing) \$[\d,.]+ (?:for )?lumpers?\b/i.test(text)) return true;
    const next=lines[i+1];
    if (/^(?:lumper|unloading)(?: (?:fee|charge|reimbursement|service|cost|expense))?\s*:?$/i.test(text)
      &&next?.page===page&&next.source===source&&/^(?:USD\s*|\$)\s*\d/i.test(next.text)) text+=' '+next.text;
    if (!/^(?:\d+ )?(?:lumper|unloading)(?: (?:fee|charge|reimbursement|service|cost|expense))?(?=\s*[:=$\d]|\s+USD)/i.test(text)) return false;
    return [...text.matchAll(/\$\s*\d[\d,]*(?:\.\d{2})?|\d[\d,]*\.\d{2}\b/g)].some(m=>dollars(m[0])>0);
  });
}

function unresolved(reason,lumperIncluded=false) {
  return {cents:null,page:null,label:'',source:null,reason,lumperIncluded,loadMismatch:false,receiptReference:null};
}

function identity(lines,freight,loadNumber) {
  const pattern=freight
    ? /(?:^|\s)(?:LOAD|TQL P\.?O\.?)\s*(?:#|NO\b\.?|NUMBER\b|ID\b|:)\s*[:#]?\s*([\w./-]*\d[\w./-]*)/i
    : /^RECEIPT\s*(?:#|NO\b\.?|NUMBER\b|ID\b|:)\s*[:#]?\s*([\w./-]*\d[\w./-]*)/i;
  const references=new Set();
  let uncertain=false;
  for (const {text,confidence,source} of lines) {
    const match=pattern.exec(text);
    if (!match) continue;
    if (source==='ocr' && !(confidence>=88)) uncertain=true;
    else references.add(match[1].replace(/\.$/,'').toUpperCase());
  }
  const loadMismatch=freight && (references.size>1 ||
    Boolean(loadNumber&&references.size&&!references.has(String(loadNumber).trim().toUpperCase())));
  const receiptReference=!freight&&!uncertain&&references.size===1?[...references][0]:null;
  return {identityMatched:freight&&!!loadNumber&&references.size===1&&!loadMismatch&&!uncertain,loadMismatch,receiptReference,check:uncertain||references.size>1||loadMismatch};
}

// Every amount must follow a complete label. Do not select the biggest
// number, add line items, assign a payer, or use the booked rate as proof.
export function invoiceReading(pages,kind,{loadNumber,embedded=false,requireIdentity=false}={}) {
  const freight=kind==='ratecon';
  if (!freight&&embedded) {
    // An approved POD may include one receipt. Never borrow a total from a
    // neighboring signed BOL, pallet count or delivery summary.
    const marker=/^(?:(?:LUMPER |UNLOADING )?RECEIPT(?:$|\s*(?:#|NO\b|NUMBER\b|ID\b|:))|CAPSTONE LOGISTICS\b|ELECTRONIC PAYMENT\b|TOTAL PAYMENTS\b)/i;
    pages=pages.map((p,i)=>({...p,number:p.number??i+1})).filter(p=>p.lines.some(l=>marker.test(clean(l.text))));
    const numbers=new Set(pages.map(p=>p.number));
    if (numbers.size!==1) return unresolved(numbers.size?'Multiple receipt pages. Check each payment.':'Identify the receipt page in the POD.');
  }
  const lines=pages.flatMap(({lines,source,number},i)=>lines.map(line=>({
    text:clean(line.text),confidence:line.confidence,page:number??i+1,source,
  }))).filter(line=>line.text);
  const lumperIncluded=freight&&includesLumper(lines);
  const {loadMismatch,receiptReference,identityMatched,check}=identity(lines,freight,loadNumber);
  const review=reason=>({...unresolved(reason,lumperIncluded),loadMismatch,receiptReference});
  if (check) return review(freight?'Check the load number on the rate confirmation.':'Check the receipt numbers. Use one receipt at a time.');
  if (lines.some(l=>foreign.test(l.text))) return review('Check the currency on the original. Enter USD only.');
  const results=[];
  for(const [index,line] of lines.entries()) {
    const {text,page,source}=line;
    if (freight && /^(?:FREIGHT |TAX )?INVOICE(?:$|\s*(?:#|NO\b|NUMBER\b|TOTAL\b))|^(?:LUMPER )?RECEIPT\s*(?:$|#)/i.test(text))
      return review('Check that this is the current rate confirmation.');
    if (!freight && /^(?:(?:CARRIER )?RATE CONFIRMATION|(?:MASTER )?BILL OF LADING)\b/i.test(text))
      return review('Check that this is the lumper receipt.');
    const pattern=freight?rate:receipt;
    let hit=pattern.exec(text),confidence=line.confidence;
    const next=lines[index+1];
    // A wrapped amount can be paired only with the immediately preceding
    // label on its own page. Never bridge a page break or two observations.
    if (!hit && next?.page===page && next.source===source && /^[\d$]|^US[D$]/i.test(next.text)) {
      hit=pattern.exec(text+' '+next.text);
      confidence=Math.min(confidence,next.confidence);
    }
    if (!hit) continue;
    const [,label,raw]=hit;
    const cents=dollars(raw);
    if (!/[.$]|USD/i.test(raw) && !label.includes('$')) continue;
    if (next?.page===page&&/^(?:PER\s+|\/\s*)(?:MILE|MI|HOUR|HR|PALLET|CWT|DAY)\b/i.test(next.text)) continue;
    const secondary=freight?/^RATE(?:\s*\(\$\))?$/i.test(label):/^LUMPER (?:FEE|CHARGE)$/i.test(label);
    results.push({cents,label,page,source,secondary,uncertain:source==='ocr'&&!(confidence>=80)});
  }
  const finals=results.some(r=>!r.secondary)?results.filter(r=>!r.secondary):results;
  if (new Set(finals.map(r=>r.cents)).size>1)
    return review(freight?'Different carrier totals found. Check the signed rate.':'Different payment totals found. Check the receipt.');
  const best=finals.find(r=>!r.uncertain);
  if (!best || !(best.cents>0)) return review(freight?'Check the carrier total on the signed rate con.':'Check the amount paid on the receipt.');
  const {cents,label,page,source}=best;
  return {cents,label,page,source,...(requireIdentity?{identityMatched}:{}),reason:'',lumperIncluded,loadMismatch,receiptReference};
}

function textRows(content,viewport) {
  const rows=[];
  const cells=nativePdfLayout(content,viewport);
  if (!cells.length) {
    // PDF.js supplies line breaks even in forms with a rotated watermark.
    let text='';
    for (const item of content.items) {
      if (typeof item.str!=='string') continue;
      text+=item.str;
      if (item.hasEOL) { rows.push({text});text=''; }
    }
    if (text) rows.push({text});
    return rows;
  }
  for(const cell of cells) {
    const row=rows.at(-1);
    if(row&&Math.abs(row.top+row.height-cell.top-cell.height)<.45*Math.min(row.height,cell.height))
      row.text+=' '+cell.text;
    else rows.push({...cell});
  }
  return rows;
}

async function localOCR(file,signal) {
  const {recognizeDocumentText}=await import('../../scripts/v110383/webOcr.js');
  const read=await recognizeDocumentText(file,{signal,pageSegMode:'6',returnLayout:true});
  if (!read?.lines?.length) throw Error('Unreadable page');
  // A clear label cannot compensate for an uncertain dollar figure or ID.
  const groups=new Map();
  for (const word of read.words) {
    const key=[word.page,word.block,word.paragraph,word.line].join(':');
    if (!groups.has(key)) groups.set(key,[]);
    groups.get(key).push(word);
  }
  return [...groups.values()].map(words=>{
    const mean=words.reduce((n,w)=>n+w.confidence,0)/words.length;
    const confidence=words.reduce((n,w)=>/\d/.test(w.text)?Math.min(n,w.confidence):n,mean);
    const text=words.sort((a,b)=>a.left-b.left).map(w=>w.text).join(' ');
    return {text,confidence,top:words[0].top,left:words[0].left};
  }).sort((a,b)=>a.top-b.top||a.left-b.left);
}

async function scanPage(page,viewport,signal) {
  const canvas=document.createElement('canvas');
  const size=page.getViewport({scale:Math.min(4,2300/Math.max(viewport.width,viewport.height))});
  canvas.width=Math.ceil(size.width);
  canvas.height=Math.ceil(size.height);
  const render=page.render({canvasContext:canvas.getContext('2d',{alpha:false}),viewport:size});
  const cancel=()=>render.cancel();
  try {
    signal?.throwIfAborted();
    signal?.addEventListener('abort',cancel,{once:true});
    await render.promise;
    const image=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    return await localOCR(image,signal);
  } finally {
    signal?.removeEventListener('abort',cancel);
    canvas.width=canvas.height=1;
  }
}

export async function readInvoiceDocument(file,kind,{signal,loadNumber,embedded=false,requireIdentity=false}={}) {
  const pages=[];
  let task;
  const cancel=()=>task?.destroy().catch(()=>{});
  try {
    signal?.throwIfAborted();
    if (!file?.size||!['ratecon','lumper'].includes(kind)) throw Error();
    if (/^image\//.test(file.type))
      pages.push({source:'ocr',number:1,lines:await localOCR(file,signal)});
    else if (file.type==='application/pdf'||/\.pdf$/i.test(file.name||'')) {
      const pdfjs=await import('pdfjs-dist/legacy/build/pdf.mjs');
      if (typeof window!=='undefined') pdfjs.GlobalWorkerOptions.workerSrc=new URL('pdfjs-dist/legacy/build/pdf.worker.min.mjs',import.meta.url).href;
      const data=await file.arrayBuffer();
      signal?.throwIfAborted();
      task=pdfjs.getDocument({data,isEvalSupported:false,useSystemFonts:true});
      signal?.addEventListener('abort',cancel,{once:true});
      const pdf=await task.promise;
      for (let number=1;number<=pdf.numPages;number++) {
        signal?.throwIfAborted();
        const page=await pdf.getPage(number);
        try {
          const viewport=page.getViewport({scale:1});
          const lines=textRows(await page.getTextContent(),viewport);
          if (lines.length) pages.push({source:'pdf',number,lines});
          // A page number or watermark can sit on top of a photographed sheet.
          // Use the camera reader only for scans, not plain text legal terms.
          if (lines.map(l=>l.text).join('').trim().length<100&&!lines.some(l=>/[\d,]+\.\d\d\b/.test(l.text))) {
            const ops=await page.getOperatorList();
            if (ops.fnArray.some(fn=>fn===pdfjs.OPS.paintImageXObject||fn===pdfjs.OPS.paintInlineImageXObject)) {
              pages.push({source:'ocr',number,lines:await scanPage(page,viewport,signal)});
            }
          }
        } finally { page.cleanup(); }
      }
    } else throw Error();
    signal?.throwIfAborted();
    return invoiceReading(pages,kind,{loadNumber,embedded,requireIdentity});
  } catch {
    signal?.throwIfAborted();
    // A failed scan later in the file must not erase an earlier mismatch.
    const partial=invoiceReading(pages,kind,{loadNumber,embedded,requireIdentity});
    if (partial.loadMismatch) return partial;
    return {...unresolved('Could not read the whole document. Check the original.',partial.lumperIncluded),
      receiptReference:partial.receiptReference};
  } finally {
    signal?.removeEventListener('abort',cancel);
    await task?.destroy().catch(()=>{});
  }
}
