import {SMART_READING_VERSION} from '../../lib/reader-ai/smartReading.js';
import {nativePdfLayout} from '../../packages/smart-reader-core/src/pdfLayout.js';

const endpoint='/api/reader/classify';
const maxImageBytes=2_000_000;
const clean=value=>String(value||'').trim().replace(/\s+/g,' ');
const normalized=value=>clean(value).replace(/^#+\s*/,'').toUpperCase();
const problem=(message,extra={})=>Object.assign(Error(message),extra);
const digest=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');

// Only a native PDF text line carrying an explicit LOAD label may challenge
// the booked load number. BOL, PO, seal and AI-suggested IDs are different facts.
export function printedLoadCheck(lines,expected) {
  if(!expected)return null;
  const values=[];
  const label=/^(?:BROKER\s+)?LOAD\s*(?:NUMBER\b|NO\b\.?|ID\b|#)\s*[:#]?\s*([A-Z0-9][A-Z0-9._/-]{0,79})\s*$/i;
  const labelOnly=/^(?:BROKER\s+)?LOAD\s*(?:NUMBER\b|NO\b\.?|ID\b|#)\s*[:#]?\s*$/i;
  for(let index=0;index<lines.length;index++){
    const line=lines[index];if(line?.source!=='pdf')continue;
    let text=clean(line.text),match=label.exec(text);
    if(!match&&labelOnly.test(text)){
      const next=lines[index+1];
      if(next?.source==='pdf'&&next.page===line.page&&/^[A-Z0-9][A-Z0-9._/-]{0,79}$/i.test(clean(next.text))){text+=' '+clean(next.text);match=label.exec(text);}
    }
    if(match)values.push({value:match[1],quote:text,page:line.page});
  }
  const unique=[...new Set(values.map(row=>normalized(row.value)))];
  if(!unique.length)return null;
  return {mismatch:unique.some(value=>value!==normalized(expected)),ambiguous:unique.length>1,
    expected:clean(expected),printed:values};
}

export function stopDocumentAdvice(result,{kind,loadNumber,nativeLines=[]}={}) {
  const issues=new Set(result.issues||[]),warnings=[];
  if(result.quality!=='readable'||issues.has('page_not_fully_readable'))warnings.push('This page may be blurry or incomplete. Check every edge and the printed details.');
  if(issues.has('mixed_documents'))warnings.push('This image may contain more than one document. Review each page separately.');
  if(issues.has('document_type_uncertain'))warnings.push('The document type is uncertain. Confirm it from the original.');
  else if(kind==='pod'&&!['pod','delivery_receipt'].includes(result.kind))warnings.push('This page may still be a pickup document. Check that the receiver acknowledged delivery.');
  else if(kind==='bol'&&!['bol','pod'].includes(result.kind))warnings.push('This page may be a different document type. Confirm it belongs in this pickup.');
  const receiverSuggested=['receiver_signed','receiver_stamped'].includes(result.delivery)&&
    !issues.has('delivery_acknowledgement_uncertain')&&!issues.has('receiver_acknowledgement_missing');
  if(kind==='pod'&&!receiverSuggested)warnings.push('Possible missing or unclear receiver acknowledgement. Check the receiver’s signature or stamp and delivery date on the original.');
  const load=printedLoadCheck(nativeLines,loadNumber);
  if(load?.mismatch)warnings.push('Printed load number needs review: '+load.printed.map(row=>row.value).join(', ')+'; assigned load: '+load.expected+'.');
  const fields=(result.fields||[]).filter(row=>['bolNumber','poNumber','trailerNumber','documentDate','deliveryDate','shipper','consignee'].includes(row.field))
    .map(row=>({field:row.field,value:row.rawValue,quote:row.quotes[0],location:row.locations?.[0]}));
  return {kind:result.kind,quality:result.quality,warnings:[...new Set(warnings)],load,
    acknowledgement:kind==='pod'?(receiverSuggested?'The reader suggests receiver acknowledgement. Confirm the receiver and date on the original.':'Receiver acknowledgement needs manual review.'):null,
    fields,checkedAt:result.checkedAt};
}

function nativeLines(content,viewport,page) {
  const cells=nativePdfLayout(content,viewport),rows=[];
  for(const cell of cells){
    const last=rows.at(-1);
    if(last&&Math.abs(last.top+last.height-cell.top-cell.height)<.45*Math.min(last.height,cell.height))last.text+=' '+cell.text;
    else rows.push({...cell});
  }
  return rows.map(row=>({text:clean(row.text),source:'pdf',page})).filter(row=>row.text);
}

async function jpeg(canvas) {
  for(const quality of [.88,.8,.7]){
    const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));
    if(blob?.size&&blob.size<=maxImageBytes)return blob;
  }
  throw problem('This page is too large for Smart check. Review its original manually.');
}
function dataURL(blob) {return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(problem('Could not prepare this page.'));r.readAsDataURL(blob);});}

export async function prepareStopDocumentPage(file,pageNumber=1,{signal}={}) {
  signal?.throwIfAborted();
  if(!(file instanceof Blob)||!file.size)throw problem('The saved original is unavailable.');
  const canvas=document.createElement('canvas');
  let task,render,url,page,pageCount=1,lines=[];
  const cancel=()=>{render?.cancel();void task?.destroy().catch(()=>{});};
  signal?.addEventListener('abort',cancel,{once:true});
  try{
    if(file.type==='application/pdf'||/\.pdf$/i.test(file.name||'')){
      const pdfjs=await import('pdfjs-dist/legacy/build/pdf.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc=new URL('pdfjs-dist/legacy/build/pdf.worker.min.mjs',import.meta.url).href;
      task=pdfjs.getDocument({data:await file.arrayBuffer(),isEvalSupported:false,useSystemFonts:true});
      signal?.throwIfAborted();
      const pdf=await task.promise;pageCount=pdf.numPages;
      if(!Number.isInteger(pageNumber)||pageNumber<1||pageNumber>pageCount)throw problem('Choose an available document page.');
      page=await pdf.getPage(pageNumber);
      const base=page.getViewport({scale:1});
      lines=nativeLines(await page.getTextContent(),base,pageNumber);
      const view=page.getViewport({scale:Math.min(3,1800/Math.max(base.width,base.height))});
      // PDF viewport arithmetic can return 1800.0000000000002 at the limit.
      canvas.width=Math.min(1800,Math.ceil(view.width));canvas.height=Math.min(1800,Math.ceil(view.height));
      const context=canvas.getContext('2d',{alpha:false});if(!context)throw problem('Could not preview this document.');
      render=page.render({canvasContext:context,viewport:view});await render.promise;
    }else if(/^image\//.test(file.type)){
      if(pageNumber!==1)throw problem('This image has one page.');
      const image=new Image();url=URL.createObjectURL(file);
      await new Promise((resolve,reject)=>{image.onload=resolve;image.onerror=()=>reject(problem('Could not preview this photo. Open the original to review it.'));image.src=url;});
      signal?.throwIfAborted();
      const scale=Math.min(1,1800/Math.max(image.naturalWidth,image.naturalHeight));
      canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));
      const context=canvas.getContext('2d',{alpha:false});if(!context)throw problem('Could not preview this photo.');
      context.fillStyle='#fff';context.fillRect(0,0,canvas.width,canvas.height);context.drawImage(image,0,0,canvas.width,canvas.height);
    }else throw problem('Smart check supports a saved PDF or photo. Review this original manually.');
    signal?.throwIfAborted();
    const blob=await jpeg(canvas),image=await dataURL(blob);
    return {image,imageHash:await digest(await blob.arrayBuffer()),pageNumber,pageCount,nativeLines:lines,
      text:lines.map(row=>row.text).join('\n').slice(0,6000)};
  }finally{signal?.removeEventListener('abort',cancel);page?.cleanup();await task?.destroy().catch(()=>{});if(url)URL.revokeObjectURL(url);canvas.width=canvas.height=1;}
}

function retryDelay(response,value,now) {
  const raw=response.headers.get('retry-after'),seconds=Number(raw),date=Date.parse(raw||'');
  const header=raw?(Number.isFinite(seconds)?seconds*1000:Number.isFinite(date)?date-now:0):0;
  return Math.max(1000,Number(value?.diagnostic?.retryAfterMs)||0,header);
}

export function createStopDocumentCheck({fetcher=fetch,online=()=>globalThis.navigator?.onLine!==false,now=Date.now}={}) {
  return async function check({client,prepared,kind,loadNumber,signal}) {
    signal?.throwIfAborted();
    if(!online())throw problem('Connect to use Smart check. The saved original is available for manual review.');
    const available=await fetcher(endpoint,{signal,cache:'no-store'}),config=await available.json();
    if(!available.ok||!config.enabled||config.smartReading?.enabled!==true||config.smartReading.version!==SMART_READING_VERSION){
      throw problem('Smart check is unavailable. Review the original manually.');
    }
    const {data,error}=await client.auth.getSession(),session=data?.session;
    if(error||!session?.access_token||!session.user?.id)throw problem('Sign in to use Smart check. Your original remains saved.');
    const response=await fetcher(endpoint,{method:'POST',signal,cache:'no-store',headers:{'Content-Type':'application/json',Authorization:'Bearer '+session.access_token},
      body:JSON.stringify({operation:'read',image:prepared.image,text:prepared.text||'',pageNumber:prepared.pageNumber})});
    const value=await response.json();
    if(response.status===429)throw problem('Smart check is busy. Wait before checking another page.',{retryAfterMs:retryDelay(response,value,now())});
    if(response.status===401||response.status===403)throw problem('Smart check is unavailable for this account. Review the original manually.');
    if(!response.ok||value.ok!==true)throw problem('This page could not be checked. Review the original manually, or try again.');
    const result=value.result;
    if(value.pageNumber!==prepared.pageNumber||result?.version!==SMART_READING_VERSION||result.imageHash!==prepared.imageHash||result.model!==config.model||
      result.origin!=='machine'||result.passes!==2||result.method!=='two_independent_image_reads'||
      !Array.isArray(result.fields)||result.fields.some(row=>typeof row.rawValue!=='string'||!Array.isArray(row.quotes)||!row.quotes.length||row.quotes.some(q=>typeof q!=='string'))){
      throw problem('This result could not be matched to the selected page. Review the original and try again.');
    }
    const current=await client.auth.getSession();
    if(current.error||current.data?.session?.user?.id!==session.user.id)throw problem('The account changed. Open the saved document again.');
    signal?.throwIfAborted();
    return stopDocumentAdvice(result,{kind,loadNumber,nativeLines:prepared.nativeLines});
  };
}
