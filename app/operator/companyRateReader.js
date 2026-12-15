import {bestBayRate,bestBayLogoOnly} from './bestBayRate.js';
// Local proposals only. No dispatch, storage, logbook, credential or AI access.
import {readDocument} from '../../packages/smart-reader-core/src/index.js';
import {nativePdfLayout} from '../../packages/smart-reader-core/src/pdfLayout.js';
import {separateWordColumns} from '../../packages/smart-reader-core/src/wordLayout.js';
import {isDocumentParty} from '../../packages/smart-reader-core/src/fieldGuards.js';
import {rateHeading} from '../../packages/smart-reader-core/src/rateVocabulary.js';
import {assessPdfCoverageV110363} from '../../scripts/v110363/pdfCoverage.js';
import {carrierClauses,carrierFeeRows,carrierHeader,combinedTitle,headerGraphicOnly,layoutPages,numberedRoute} from './carrierRateLayout.js';
import {rateFormLabels} from './rateFormLabels.js';
import {parseScotlynnRate} from './scotlynnRateLayout.js';
import {parseTqlRate} from './tqlRateLayout.js';
import {parseEchoRate,echoLogoOnly} from './echoRateLayout.js';
import {parseIelRate} from './ielRateLayout.js';
import {parseLangeRate} from './langeRateLayout.js';
import {invoiceReading} from './companyInvoiceReader.js';
import {parseUSDCents} from '../../lib/rr-lease/intake-contract.js';

const fields='broker loadNumber gross pickup delivery pu del pickupAt deliveryAt pickupTz deliveryTz steps brokerEmail brokerPhone tracking detention layover lumper podDeadline pickupInstructions deliveryInstructions pickupPlace deliveryPlace pickupWindow deliveryWindow reeferInstructions'.split(' ');
const empty=(...warnings)=>({...Object.fromEntries(fields.map(k=>[k,''])),extraStops:[],invalidDocument:false,identifiedRate:false,pageText:[],warnings});
const clean=s=>String(s??'').replace(/[\u0000-\u001f]+/g,' ').replace(/\s+/g,' ').trim();
const unique=values=>[...new Set(values.map(clean).filter(Boolean))];
const join=values=>unique(values).join('\n');
const matches=(lines,regex)=>lines.map(line=>line.match(regex)?.[1]).filter(Boolean);
const street=/^\d+[A-Z]?(?:[-/]\d+)?\s+.+\s+[A-Z]{2}\s+\d{5}(?:-\d{4})?$/i;
const locality=/^[A-Z][A-Z .'-]+,?\s+[A-Z]{2}\s+\d{5}(?:-\d{4})?$/i;
const iso=/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d)?(?:Z|[+-]\d\d:\d\d)$/;

// Keep PDF columns separate for Smart Reader. Only join a label and value
// on the same baseline for the independent carrier-total cross-check.
function moneyRows(lines) {
  const rows=[];
  for(const cell of lines){
    const last=rows.at(-1);
    if(last?.box&&cell.box&&Math.abs(cell.box.y-last.box.y)<.45*Math.min(last.box.height,cell.box.height)){
      last.text+=' '+cell.text;
      last.confidence=Math.min(last.confidence,cell.confidence*100);
    } else rows.push({...cell,confidence:cell.confidence==null?null:cell.confidence*100});
  }
  return rows;
}

// A named stop must own a contiguous street and city block on one page.
// Inline phone, pickup and order numbers cannot supply a street or a party.
function addressBlock(block){
  const addresses=[];
  for(const [j,v] of block.entries()){
    const text=v.replace(/^(?:street )?address\s*:\s*/i,'');
    if(street.test(text))addresses.push({j,text});
    else if(/^\d+[A-Z]?\s+[A-Z0-9]/i.test(text)&&locality.test(block[j+1]||''))
      addresses.push({j,text:text+', '+block[j+1]});
  }
  const address=addresses.length===1?addresses[0]:null;
  const name=address?.j===1?block[0].replace(/^(?:company|facility|shipper|consignee)\s*:\s*/i,''):'';
  const place=name&&isDocumentParty(name)&&!/^\d|^(?:appointment|appt|hours|instructions|contact|phone|date|time|pickup|delivery|reference|notes?|check[ -]?in)\b|[:@]/i.test(name)?name:'';
  return {address:address?.text||'',place};
}

function stopSections(readings){
  const stops=[];
  const heading=/^(?:stop\s+\d+\s*[-–:]\s*)?(pick[ -]?up|shipper|load at|loading location|origin|ship from|pu|delivery|deliver to|drop(?:[ -]?off)?|consignee|receiver|unload at|unloading location|destination|ship to|del)(?:\s+\d{1,2})?\s*:?$/i;
  for(const page of readings){
    const rows=page.lines.map(l=>page.source==='pdf'||l.confidence>=.88?clean(l.text):'');
    for(const [i,line] of rows.entries()){
      const marker=heading.exec(line);
      if(!marker)continue;
      const kind=/^(?:pick|shipper|load|origin|ship from|pu)/i.test(marker[1])?'pickup':'delivery';
      const block=[];
      for(let j=i+1;j<rows.length&&block.length<14;j++){
        if(heading.test(rows[j])||/^(?:terms and conditions|carrier signature|pay information|remarks)$/i.test(rows[j]))break;
        block.push(rows[j]);
      }
      const labels=kind==='pickup'?'(?:pick[ -]?up|pu)':'(?:delivery|del|drop)';
      const ref=unique(matches(block,new RegExp('^(?:'+labels+'\\s*(?:#|number|ref(?:erence)?|no\\.?)|reference)\\s*[:#]?\\s*([A-Z0-9._/-]+)$','i')));
      const schedule=join(matches(block,new RegExp('^(?:'+labels+'\\s+)?(?:appointment|appt\\.?|window|time|date)\\s*[:=-]\\s*(.+)$','i')));
      const detail=join(matches(block,new RegExp('^(?:'+labels+'\\s+)?(?:instructions|notes?)\\s*:\\s*(.+)$','i')));
      stops.push({kind,...addressBlock(block),reference:ref.length===1?ref[0]:'',schedule,detail});
    }
  }
  return stops;
}

// Accept the same normalized page objects as Smart Reader, including native
// geometry and per-line OCR confidence. Never splice unrelated documents.
export function parseCompanyRatePages(pages){
  const out=empty(),warn=text=>out.warnings.push(text);
  if(!pages.length)return empty('No readable pages. Check the original and enter the details manually.');
  if(pages.length>200)return empty('This PDF exceeds the 200-page reader limit. Check all pages in the original.');
  out.pageText=pages.map((p,i)=>{
    const text=p.observations.flatMap(o=>o.lines.map(l=>clean(l.text))).filter(Boolean).join('\n');
    if(!text||p.incomplete)warn('Page '+(i+1)+' could not be fully read. Check this page in the original PDF.');
    return text||'[Unreadable page. Check the original PDF.]';
  });
  if(!pages.some(p=>p.observations.some(o=>o.lines.length)))return out;
  let result;
  try{result=readDocument({documentId:'company-rate-review',pages});}
  catch{warn('Smart Reader could not verify this layout. Check the original and enter the details manually.');return out;}
  const rates=result.documents.filter(d=>d.kind==='rate_confirmation');
  const all=result.pages.flatMap(p=>p.observations.flatMap(o=>o.lines.map(l=>clean(l.text)))).filter(Boolean);
  const wrongDoc=all.some(s=>/^(?:(?:freight|tax) )?invoice(?:$|\s*(?:#|no\b|number\b))|^(?:(?:master|straight|uniform|original) )*bill of lading(?:\s*[-–:]\s*short form)?$|^(?:proof of delivery|fuel receipt|lumper receipt|packing list)$/i.test(s));
  const ids=unique(matches(all,/^(?:load|TQL P\.?O\.?)\s*(?:#|number\b|no\b\.?|id\b|:)\s*[:#]?\s*([A-Z\d._/-]*\d[A-Z\d._/-]*)$/i));
  const other=result.documents.some(d=>!['other','unknown','rate_confirmation','signing_certificate'].includes(d.kind));
  const readings=result.pages.filter(p=>!result.documents.some(d=>d.kind==='signing_certificate'&&d.pageIds.includes(p.id)))
    .flatMap(p=>p.observations.map(o=>({number:p.number,source:o.source==='pdf-text-layer'?'pdf':'ocr',lines:o.lines})));
  const combined=readings.some(p=>p.lines.slice(0,5).some(l=>(p.source==='pdf'||l.confidence>=.88)&&combinedTitle.test(clean(l.text))));
  const iel=parseIelRate(pages);
  if(iel){
    if(wrongDoc||other||rates.length>1)
      return {...out,invalidDocument:true,warnings:[...out.warnings,'Select one IEL confirmation without unrelated paperwork.']};
    return {...out,...iel,uncertainTotal:!iel.gross,warnings:[...out.warnings,...iel.warnings]};
  }
  const lange=parseLangeRate(pages);
  if(lange){
    if(wrongDoc||other||rates.length>1)
      return {...out,invalidDocument:true,warnings:[...out.warnings,'Select one Lange rate confirmation without unrelated paperwork.']};
    return {...out,...lange,uncertainTotal:!lange.gross,warnings:[...out.warnings,...lange.warnings]};
  }
  const echo=parseEchoRate(pages);
  if(echo){
    if(wrongDoc||other||pages.some(p=>!p.observations.some(o=>o.source==='pdf-text-layer'&&o.lines.length)))
      return {...out,invalidDocument:true,warnings:[...out.warnings,'Select the complete Echo confirmation for one load.']};
    return {...out,...echo,uncertainTotal:!echo.gross,warnings:[...out.warnings,...echo.warnings]};
  }
  const tql=parseTqlRate(pages);
  if(tql){
    if(wrongDoc||other)return {...out,invalidDocument:true,warnings:[...out.warnings,'Select the TQL confirmation and matching driver instructions for one load.']};
    return {...out,...tql,uncertainTotal:!tql.gross,warnings:[...out.warnings,...tql.warnings]};
  }
  if(wrongDoc||other||rates.length>1||ids.length>1&&(combined||all.filter(s=>rateHeading.test(s)).length>1))
    return {...out,invalidDocument:true,warnings:[...out.warnings,'Select a single rate confirmation. Check the document type and load number.']};
  const form=rateFormLabels(readings);
  if(unique(form.ids).length>1&&readings.filter(p=>p.lines.some(l=>rateHeading.test(l.text))).length>1)
    return {...out,invalidDocument:true,warnings:[...out.warnings,'Multiple shipment IDs found. Choose one rate confirmation.']};
  const best=bestBayRate(pages);
  if(best)return {...out,...best,uncertainTotal:!best.gross,warnings:[...out.warnings,...best.warnings]};
  const scotlynn=parseScotlynnRate(pages);
  if(scotlynn)return {...out,...scotlynn,uncertainTotal:!scotlynn.gross,warnings:[...out.warnings,...scotlynn.warnings]};
  if(!combined&&!rates.length&&!all.some(s=>rateHeading.test(s)))
    return {...out,warnings:[...out.warnings,'Could not identify a rate confirmation. Check the original and enter the details manually.']};
  out.identifiedRate=true;
  const doc=rates[0],f=doc?.fields||{};
  const get=k=>['supported','confirmed'].includes(f[k]?.status)?clean(f[k].value):'';
  const layout=combined?layoutPages(readings):readings;
  const scan=readings.some(p=>p.source==='ocr');
  if(scan)warn('Scanned page. Compare every suggested field with the original.');
  const lines=readings.flatMap(p=>p.lines.filter(l=>p.source==='pdf'||l.confidence>=.88).map(l=>clean(l.text))).filter(Boolean);
  const one=(values,label)=>{
    const list=unique(values);
    if(list.length>1){warn('Different '+label+' values found. Check the original.');return '';}
    return list[0]||'';
  };
  const header=combined?carrierHeader(layout,one):{};
  out.broker=one([get('broker'),header.name,...form.brokers,...matches(lines,/^broker(?: name)?\s*[:=-]\s*(.{2,100})$/i)],'broker');
  out.loadNumber=one([get('loadNumber'),...form.ids,...matches(lines,/^(?:load|TQL P\.?O\.?)\s*(?:#|number\b|no\b\.?|id\b|:)\s*[:#]?\s*([A-Z\d._/-]*\d[A-Z\d._/-]*)$/i)],'load number');
  const bill=invoiceReading(readings.map(p=>{
    const rows=moneyRows(p.lines);
    return {...p,lines:combined?carrierFeeRows(rows,p.source):rows};
  }),'ratecon',{loadNumber:out.loadNumber});
  const conflict=f.totalRate?.issues?.includes('conflicting_reads')||/different carrier totals|currency|check the load number/i.test(bill.reason);
  const money=get('totalRate');
  let cents=bill.cents;
  if(money){
    try{
      const amount=parseUSDCents(money);
      cents=cents!=null&&cents!==amount?null:amount;
    }catch{cents=null;}
  }
  // Independent readings may confirm the same printed rate. Never pick
  // between conflicting totals or mistake a per-unit price for agreed pay.
  const totals=new Set(cents!=null?[cents]:[]);
  for(const raw of form.totals)try{totals.add(parseUSDCents(raw));}catch{}
  if(totals.size>1)cents=null;
  else if(!money&&cents==null&&totals.size===1&&!all.some(l=>/^(?:per |\/\s*)(?:mile|mi|hour|hr|pallet|cwt|day)\b/i.test(l)))cents=[...totals][0];
  if(conflict||bill.loadMismatch||totals.size>1||(money&&cents==null))out.uncertainTotal=true;
  if(!conflict&&!bill.loadMismatch&&cents>0&&!all.some(l=>/[€£¥]|\b(?:CAD|EUR|GBP|MXN|AUD|CHF)\b|(?:CA|C)\$/i.test(l)))
    out.gross=Math.floor(cents/100)+'.'+String(cents%100).padStart(2,'0');
  else warn('Verify the agreed USD carrier total. Fees and unit rates are separate.');
  if(!out.broker||!out.loadNumber)warn('Check the broker and load number on the original.');
  const labeled=(regex,label,extra)=>one([...matches(lines,regex),out.broker?extra:''],label);
  const dispatchEmails=matches(lines,/^(?:broker|dispatch(?:er)?)\s*(?:e-?mail)?\s*[:=-]\s*([\w.+-]+@[\w.-]+\.[a-z]{2,})$/i);
  out.brokerEmail=one([...dispatchEmails,...(out.broker?[...form.emails,header.email]:[])].filter(v=>v&&!/^(?:billing|accounting|payables?|invoices?|noreply)@/i.test(v)),'broker email');
  out.brokerPhone=labeled(/^(?:broker|dispatch(?:er)?)\s*(?:phone|tel)\s*[:=-]\s*([\d+(). -]{7,30})$/i,'broker phone',header.phone);
  out.tracking=join(lines.filter(l=>/^(?:tracking\b|macropoint\b|fourkites\b)|\b(?:must|require[ds]?)\b.*\btracking\b/i.test(l)));
  out.detention=join([get('detentionTerms'),...lines.filter(l=>/^detention\b/i.test(l))]);
  out.layover=join(lines.filter(l=>/^layover\b/i.test(l)));
  out.lumper=join(lines.filter(l=>/^lumpers?\b/i.test(l)));
  out.podDeadline=join([get('podRequirement'),...lines.filter(l=>/^(?:signed )?(?:PODs?|proof of delivery)\b.*\b(?:within|by|due|deadline|hours?|days?|immediately)\b/i.test(l))]);
  out.steps=join([...matches(lines,/^(?:dispatch|driver|special) instructions\s*:\s*(.+)$/i),get('lateFeeTerms')]);
  out.reeferInstructions=join(lines.filter(l=>/^(?:reefer(?: (?:instructions|setting|temperature|temp))?|temperature|temp|set ?point|keep (?:at|frozen)|maintain (?:at|temperature))\b.{1,220}$/i.test(l)));
  if(combined){
    const clauses=carrierClauses(layout);
    const matching=re=>join(clauses.filter(s=>re.test(s)));
    out.tracking=matching(/^failure to .*tracking/i)||out.tracking;
    out.detention=matching(/^to collect detention/i)||join(lines.filter(l=>/^detention(?:\s*[:–-]|\s+terms\b)/i.test(l)));
    out.podDeadline=matching(/^pod & backup/i)||out.podDeadline;
    out.steps=[out.steps,matching(/^(?:check calls|if pickup or delivery|the driver is responsible|no drivers are authorized)/i)].filter(Boolean).join('\n');
  }
  const numbered=combined?numberedRoute(layout,addressBlock,one):[];
  if(!numbered){warn('Check the stop numbers and enter the full route in the printed order.');return out;}
  const stops=numbered.length?numbered:stopSections(readings);
  const multi=stops.length>2;
  const ordered=multi&&stops[0].kind==='pickup'&&stops.at(-1).kind==='delivery'&&stops.every(s=>s.address);
  if(multi){
    if(ordered)out.extraStops=stops.slice(1,-1);
    warn(ordered?'Review all '+stops.length+' stops and their order.':'Review the full route. Add any missing stops in the printed order.');
  }
  for(const [type,party,ref,label] of [['pickup','shipper','pu','(?:pick[ -]?up|pu|shipper|load at)'],['delivery','consignee','del','(?:delivery|del|consignee|deliver to|receiver|drop)']]){
    const capture=s=>matches(lines,new RegExp('^'+label+'\\s*'+s,'i'));
    const parts=stops.filter(s=>s.kind===type);
    const stop=type==='pickup'?parts[0]:parts.at(-1);
    const addresses=capture('(?:address|location)?\\s*[:=-]\\s*(.+)$').filter(v=>street.test(v));
    if(!ordered&&(parts.length>1||unique(addresses).length>1||f[type+'Address']?.issues?.includes('conflicting_reads'))){
      warn('Review every '+type+' stop and its order before assigning.');continue;
    }
    out[type]=ordered?stop.address:get(type+'Address')||stop?.address||one(addresses,type+' address');
    if(!out[type])warn('Check the '+type+' address.');
    out[type+'Place']=ordered?stop.place:get(party)||stop?.place||'';
    out[ref]=ordered?stop.reference:one([stop?.reference,...capture('(?:#|number\\b|no\\b\\.?|ref(?:erence)?\\b|id\\b)\\s*[:#]?\\s*([A-Z0-9._/-]+)$')],type+' reference');
    const appts=ordered?unique([stop.schedule]):unique([get(type+'Appointment'),stop?.schedule,...capture('(?:appointment|appt\\.?|window|time|date)\\s*[:=-]\\s*(.+)$')]);
    out[type+'Window']=join([ordered?'':get(type+'Date'),...appts]);
    if(appts.length===1&&iso.test(appts[0])&&Number.isFinite(Date.parse(appts[0])))out[type+'At']=appts[0];
    const zone=ordered?'':one(capture('(?:time zone|timezone|tz)\\s*:\\s*([A-Za-z_]+/[A-Za-z_/]+)$'),type+' time zone');
    if(zone)try{new Intl.DateTimeFormat('en',{timeZone:zone});out[type+'Tz']=zone;}catch{warn('Check the '+type+' time zone.');}
    out[type+'Instructions']=ordered?stop.detail:join([stop?.detail,...capture('(?:instructions|notes?)\\s*:\\s*(.+)$')]);
  }
  return out;
}

function nativeLines(content,viewport){
  const cells=nativePdfLayout(content,viewport);
  if(cells.length)return cells.map(c=>({text:clean(c.text),confidence:1,
    box:{x:c.left/Math.ceil(viewport.width),y:c.top/Math.ceil(viewport.height),width:c.width/Math.ceil(viewport.width),height:c.height/Math.ceil(viewport.height)}}));
  const lines=[];
  let row='';
  for(const item of content.items){
    if(typeof item.str!=='string')continue;
    row+=item.str;
    if(item.hasEOL){if(clean(row))lines.push({text:clean(row),confidence:1});row='';}
  }
  if(clean(row))lines.push({text:clean(row),confidence:1});
  return lines;
}

async function scan(page,signal){
  if(typeof document==='undefined')return [];
  const base=page.getViewport({scale:1});
  const viewport=page.getViewport({scale:Math.min(4,2200/Math.max(base.width,base.height))});
  const canvas=document.createElement('canvas');
  canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
  const task=page.render({canvasContext:canvas.getContext('2d'),viewport});
  const cancel=()=>task.cancel();
  signal?.addEventListener('abort',cancel,{once:true});
  try{
    await task.promise;
    signal?.throwIfAborted();
    if(globalThis.TextDetector)try{
      const items=await new globalThis.TextDetector().detect(canvas);
      if(items.length&&items.every(i=>Number.isFinite(i.confidence)))
        return items.flatMap(i=>String(i.rawValue||'').split(/\r?\n/).map(text=>({text:clean(text),confidence:i.confidence})));
    }catch{signal?.throwIfAborted();}
    // The shared browser OCR worker loads its runtime and language assets.
    // PDF pages and their recognized text stay on this device.
    const image=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
    if(!image)return [];
    const {recognizeDocumentText}=await import('../../scripts/v110383/webOcr.js');
    const ocr=await recognizeDocumentText(image,{signal,pageSegMode:'6',returnLayout:true});
    if(!ocr?.lines?.length)return [];
    const {width,height}=ocr.imageSize||canvas;
    return separateWordColumns(ocr.lines,ocr.words,ocr.imageSize).map(l=>{
      const box={x:l.left/width,y:l.top/height,width:l.width/width,height:l.height/height};
      return {text:clean(l.text),confidence:l.confidence==null?null:l.confidence/100,
        ...(box.x>=0&&box.y>=0&&box.width>0&&box.height>0&&box.x+box.width<=1&&box.y+box.height<=1?{box}:{})};
    });
  }finally{signal?.removeEventListener('abort',cancel);canvas.width=canvas.height=1;}
}

export async function readCompanyRate(file,{signal,onPages}={}){
  signal?.throwIfAborted();
  if(!file?.size||!(file.type==='application/pdf'||/\.pdf$/i.test(file.name||'')))return empty('Choose the original rate confirmation PDF.');
  let task;
  const cancel=()=>task?.destroy().catch(()=>{});
  try{
    const pdfjs=await import('pdfjs-dist/legacy/build/pdf.mjs');
    if(typeof window!=='undefined')pdfjs.GlobalWorkerOptions.workerSrc=new URL('pdfjs-dist/legacy/build/pdf.worker.min.mjs',import.meta.url).href;
    const data=await file.arrayBuffer();
    signal?.throwIfAborted();
    task=pdfjs.getDocument({data,isEvalSupported:false,useSystemFonts:true});
    signal?.addEventListener('abort',cancel,{once:true});
    const pdf=await task.promise,pages=[];
    if(pdf.numPages>200)return empty('This PDF has '+pdf.numPages+' pages and exceeds the 200-page reader limit. Check all pages in the original.');
    for(let n=1;n<=pdf.numPages;n++){
      signal?.throwIfAborted();
      const observations=[];
      let page,incomplete=false;
      try{
        page=await pdf.getPage(n);
        const viewport=page.getViewport({scale:1});
        let lines=[];
        try{lines=nativeLines(await page.getTextContent(),viewport);}catch{signal?.throwIfAborted();}
        if(lines.length)observations.push({source:'pdf-text-layer',sourceImageId:'company-page-'+n,lines});
        // A page can have both selectable terms and a photographed rate.
        // Keep both observations, even if the scan or page inspection fails.
        const text=lines.map(l=>l.text).join('\n');
        const coverage=await assessPdfCoverageV110363(page,text,viewport);
        signal?.throwIfAborted();
        incomplete=coverage.rasterInspection!=='inspected';
        const echoGraphicsOnly=echoLogoOnly(lines,coverage);
        if(!lines.length||(coverage.rasterRegions.length&&!headerGraphicOnly(lines,coverage)&&!bestBayLogoOnly(lines,coverage)&&!echoGraphicsOnly)||(coverage.imageCount&&coverage.nativeQuality!=='usable'&&!echoGraphicsOnly)||
          coverage.reasons.some(r=>r==='damaged-native-text'||r==='fragmented-native-text')){
          const detected=await scan(page,signal).catch(()=>{signal?.throwIfAborted();return [];});
          if(!detected.length)incomplete=true;
          else observations.push({source:'existing-phone-ocr',sourceImageId:'company-scan-'+n,lines:detected});
        }
      }catch{signal?.throwIfAborted();incomplete=true;}
      finally{page?.cleanup();}
      pages.push({number:n,incomplete,observations});
    }
    signal?.throwIfAborted();
    const reading=parseCompanyRatePages(pages);
    onPages?.(pages);
    return reading;
  }catch{
    signal?.throwIfAborted();
    return empty('Could not read the whole PDF. Check the original and enter the details manually.');
  }finally{signal?.removeEventListener('abort',cancel);await task?.destroy().catch(()=>{});}
}
