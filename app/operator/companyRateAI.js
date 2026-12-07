import {createAiExtraction} from '../../lib/reader-ai/extract.js';
import {AI_READER_LIMITS} from '../../lib/reader-ai/diagnostics.js';

const labels={
  stopDetail:'Stop details',specialInstructions:'Special instructions',feeTerms:'Fee terms',
  loadNumber:'Load number',poNumber:'Purchase order',pickupDate:'Pickup date',deliveryDate:'Delivery date',
  shipper:'Shipper',consignee:'Consignee',carrier:'Carrier',totalRate:'Total rate',
};
const messages={
  already_running:'An AI check is already running.',
  limit_reached:'AI check limit reached. Review the original PDF.',
  signed_out:'AI access requires an approved account. Review the original PDF.',
  not_configured:'AI is unavailable. You can still review the original PDF.',
  offline:'You are offline. Review the original PDF.',
  timed_out:'AI timed out. Review the original PDF.',
  page_too_large:'This page is too large for AI. Review the original PDF.',
  invalid_ai_result:'The AI result could not be verified. Review the original PDF.',
  no_source_linked_candidates:'No AI suggestions matched the page text. Review the original PDF.',
};

// Render just the page chosen in Company Control. No original PDF, driver,
// load draft, other pages, or filenames leave the browser during this check.
async function renderPage({file,pageNumber},signal){
  const pdfjs=await import('pdfjs-dist/legacy/build/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc=new URL('pdfjs-dist/legacy/build/pdf.worker.min.mjs',import.meta.url).href;
  signal.throwIfAborted();
  const data=await file.arrayBuffer();
  signal.throwIfAborted();
  const pdfTask=pdfjs.getDocument({data,isEvalSupported:false,useSystemFonts:true});
  let render,canvas;
  const cancel=()=>{render?.cancel();void pdfTask.destroy().catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  try{
    const pdf=await pdfTask.promise;
    const page=await pdf.getPage(pageNumber);
    signal.throwIfAborted();
    const base=page.getViewport({scale:1});
    const max=AI_READER_LIMITS.maxImageDimension;
    const viewport=page.getViewport({scale:Math.min(4,max/Math.max(base.width,base.height))});
    canvas=document.createElement('canvas');
    canvas.width=Math.min(max,Math.ceil(viewport.width));
    canvas.height=Math.min(max,Math.ceil(viewport.height));
    render=page.render({canvasContext:canvas.getContext('2d'),viewport,background:'white'});
    await render.promise;
    signal.throwIfAborted();
    const image=canvas.toDataURL('image/jpeg',.85);
    const prefix='data:image/jpeg;base64,';
    if(!image.startsWith(prefix))throw Error('source_unavailable');
    const bytes=(image.length-prefix.length)*3/4-(image.endsWith('==')?2:image.endsWith('=')?1:0);
    if(bytes>AI_READER_LIMITS.maxImageBytes)throw Error('page_too_large');
    return image;
  }finally{
    signal.removeEventListener('abort',cancel);
    if(canvas)canvas.width=canvas.height=1;
    await pdfTask.destroy().catch(()=>{});
  }
}

export function createCompanyRateAI({prepare=renderPage,fetcher=fetch,online=()=>globalThis.navigator?.onLine!==false}={}){
  // One shared ledger and repeat cache per imported file. The normal reader
  // enforces its page budget, timeout, authenticated session and hash checks.
  const scans=new WeakMap();
  return async function checkPage({client,file,pageNumber,text,signal}){
    signal?.throwIfAborted();
    const empty={model:null,pageNumber,suggestions:[]};
    if(!client?.auth?.getSession)return {...empty,message:messages.signed_out};
    if(!file?.size||file.type!=='application/pdf'||!Number.isInteger(pageNumber)||pageNumber<1||pageNumber>AI_READER_LIMITS.maxPageNumber||
      typeof text!=='string'||!text.trim()||text.startsWith('[Unreadable page.'))
      return {...empty,message:'No readable page text to compare. Check the original PDF.'};
    let scan=scans.get(file);
    if(!scan||scan.client!==client){
      const extract=createAiExtraction({
        prepare,online,
        session:async()=>{
          const {data,error}=await client.auth.getSession();
          return error?null:data?.session;
        },
        fetcher:async(url,options)=>{
          const response=await fetcher(url,{...options,redirect:'error'});
          if(options.method==='POST'||!response.ok)return response;
          const config=await response.json();
          if(config.extraction?.enabled!==true)throw Error('not_configured');
          return {ok:true,json:async()=>config};
        },
      });
      scan={client,extract};
      scans.set(file,scan);
    }
    // The caller offers this action only for a single locally identified rate
    // confirmation. The shared extractor links each quote to a retained line.
    const documentId='company-rate',groupId='rate',pageId='p'+pageNumber;
    const sourceImageId=documentId+':'+pageId+':original';
    const observation={id:pageId+'-local',source:'local',sourceImageId,
      lines:text.split(/\r?\n/).map((text,n)=>({id:pageId+'-'+n,text}))};
    const fields=Object.fromEntries(Object.keys(labels).map(key=>[key,{status:'needs_review'}]));
    const result={documentId,pages:[{id:pageId,number:pageNumber,observations:[observation]}],
      documents:[{id:groupId,kind:'rate_confirmation',identityStatus:'supported',pageIds:[pageId],fields}]};
    const review=await scan.extract({analysis:file,result,groupId,pageId,sourceImageId,file:{file,pageNumber},signal});
    signal?.throwIfAborted();
    const suggestions=review.candidates.map(c=>({
      key:c.field,label:labels[c.field],value:c.rawValue,quote:c.provenance.evidence[0].quote,
    }));
    const message=suggestions.length
      ? (review.pages[0]?.rejectedCount?'Some suggestions did not match the original text and were omitted.':'')
      : (messages[review.reason]||'AI could not check this page. Review the original PDF.');
    return {model:review.model,pageNumber,suggestions,message};
  };
}

export const readRatePageAI=createCompanyRateAI();
