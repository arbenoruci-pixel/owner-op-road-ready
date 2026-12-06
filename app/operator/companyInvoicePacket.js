import {PDFDocument, StandardFonts, rgb} from 'pdf-lib';
import {canPrepareDraft} from './officeInvoices.js';
import {sha256} from './driverRecordUpload.js';

const recipient='ffg@firstlinefundinggroup.com';
const usd=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'});
const text=value=>String(value??'').replace(/\s+/g,' ').trim();
const calendarDay=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)&&
  Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;

// The draft RPC proves rate approval and coverage. The fresh detail read supplies
// original hashes, final proof and the actual delivery date for this same load.
function selectEvidence({draft,load,billing,ratecon,documents,date}){
  if(!canPrepareDraft(draft,billing)||billing.invoice_number||load?.id!==draft.load_id||
    load.load_type!=='FREIGHT'||load.billing_channel!=='FIRSTLINE_FACTORED'||load.cancelled_at||
    !['delivered','closed'].includes(load.status)||load.load_number!==draft.load_number||
    load.broker_name!==draft.broker_name||!Number.isSafeInteger(load.gross_cents)||
    load.gross_cents!==Number(draft.gross_cents)||!calendarDay(load.actual_delivery_date)||
    !calendarDay(date)||date<load.actual_delivery_date)
    throw Error('Refresh the load and confirm the rate, delivery date and billing status.');
  if(!/^[A-Za-z0-9._-]{1,60}$/.test(load.load_number))
    throw Error('Check the load number before creating an invoice.');
  if(!Array.isArray(documents)||!Array.isArray(draft.notifications)||ratecon?.kind!=='ratecon'||
    ratecon.verified_for_billing===false||ratecon.rejected_at)
    throw Error('Check the current rate confirmation and signed PODs.');

  const ordered=[...draft.deliveries.covered].sort((a,b)=>a.delivery-b.delivery);
  if(ordered.at(-1).document_id!==load.final_pod_id)
    throw Error('Check the signed POD for the last delivery.');
  const selected=[ratecon];
  // A single multi-page original explicitly verified for multiple stops goes in
  // once. Never infer matches from a filename, page count or receipt timestamp.
  for(const id of new Set(ordered.map(stop=>stop.document_id))){
    const matches=documents.filter(doc=>doc.id===id);
    const notices=draft.notifications.filter(doc=>doc.document_id===id);
    const [doc]=matches,[notice]=notices;
    if(!id||matches.length!==1||doc.kind!=='pod'||notices.length!==1||
      notice.addendum||notice.review_status!=='APPROVED'||notice.verified_for_billing!==true||
      (notice.load_id&&notice.load_id!==load.id)||notice.sha256!==doc.sha256)
      throw Error('Review each signed POD and its delivery before creating the packet.');
    selected.push(doc);
  }
  const ids=new Set(),hashes=new Set();
  for(const doc of selected){
    if(!doc.id||ids.has(doc.id)||doc.load_id!==load.id||!Number.isSafeInteger(doc.byte_size)||
      doc.byte_size<1||doc.is_current!==true||doc.is_ready!==true||!/^[a-f0-9]{64}$/.test(doc.sha256)||
      hashes.has(doc.sha256))throw Error('A document is missing, duplicated or out of date. Refresh the load.');
    ids.add(doc.id);
    hashes.add(doc.sha256);
  }
  return selected;
}

async function addInvoice(pdf,load,number,date){
  const regular=await pdf.embedFont(StandardFonts.Helvetica),bold=await pdf.embedFont(StandardFonts.HelveticaBold);
  const page=pdf.addPage([612,792]);
  const ink=rgb(.07,.12,.2),subtle=rgb(.26,.33,.43),blue=rgb(.1,.30,.61),rule=rgb(.82,.86,.91);
  function write(value,x,y,size=11,font=regular,color=ink){
    if(y<50||x+font.widthOfTextAtSize(value,size)>565)
      throw Error('Review the invoice details. The text exceeds the page.');
    page.drawText(value,{x,y,size,font,color});
  }
  function split(value,x,y,width,font=regular,size=11){
    let line='';
    for(const word of text(value).split(' ')){
      const next=line?line+' '+word:word;
      if(font.widthOfTextAtSize(next,size)>width){
        if(!line||font.widthOfTextAtSize(word,size)>width)throw Error('Check the invoice text for oversized fields.');
        write(line,x,y,size,font);
        y-=size+5;
        line=word;
      }else line=next;
    }
    write(line,x,y,size,font);
    return y-size-5;
  }
  function divider(y){page.drawLine({start:{x:48,y},end:{x:564,y},color:rule,thickness:1});}
  write('NARTA EXPRESS LLC',48,730,20,bold);
  write('FREIGHT INVOICE',455,732,11,bold,blue);
  write('MC 871792   /   USDOT 2513324   /   nartaexpress@hotmail.com',48,709,10,regular,subtle);
  divider(688);
  let y=668;
  for(const [label,value] of [['Invoice number',number],['Invoice date',date],['Bill to',load.broker_name],
    ['Broker load / order',load.load_number],['Pickup',load.pickup_address],['Delivery',load.delivery_address],
    ['Delivered',load.actual_delivery_date]]){
    if(!text(value))continue;
    write(label,48,y,10,bold,subtle);
    y=split(value,182,y,382,label==='Bill to'||label==='Invoice number'?bold:regular,12)-11;
  }
  if(y<234)throw Error('Review the addresses before creating a one-page invoice.');
  divider(y);
  write('Transportation and approved charges per attached rate confirmation',48,y-29,11);
  page.drawRectangle({x:48,y:y-102,width:516,height:48,color:rgb(.93,.96,1)});
  write('TOTAL DUE  /  USD',62,y-83,11,bold,blue);
  const total=usd.format(load.gross_cents/100);
  write(total,550-bold.widthOfTextAtSize(total,19),y-85,19,bold,blue);
  write('Remit to FirstLine Funding Group according to the Notice of Assignment on file.',48,y-134,11);
}

// Use the browser's orientation-aware image decoder for camera photos.
async function addPhoto(pdf,file){
  if(!['image/jpeg','image/png','image/webp'].includes(file.type))
    throw Error('Open the document in AI Scan and save a PDF first.');
  const image=new Image(),canvas=document.createElement('canvas'),url=URL.createObjectURL(file);
  try{
    image.src=url;
    await image.decode();
    const width=image.naturalWidth,height=image.naturalHeight;
    if(!width||!height||width*height>100000000)throw Error();
    const scale=Math.min(1,3600/Math.max(width,height));
    canvas.width=Math.max(1,Math.round(width*scale));
    canvas.height=Math.max(1,Math.round(height*scale));
    const ctx=canvas.getContext('2d',{alpha:false});
    ctx.fillStyle='#fff';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(image,0,0,canvas.width,canvas.height);
    const jpeg=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.95));
    const photo=await pdf.embedJpg(await jpeg.arrayBuffer());
    const fit=photo.scaleToFit(592,772);
    pdf.addPage([612,792]).drawImage(photo,{x:(612-fit.width)/2,y:(792-fit.height)/2,...fit});
  }catch{throw Error('The photo could not be opened. Check the file in AI Scan.');}
  finally{URL.revokeObjectURL(url);canvas.width=canvas.height=1;}
}

// No writes or email side effects. The caller verifies the original first and
// returns a reviewed, checksum-verified scan revision only when one was chosen.
export async function buildCompanyInvoicePacket(input){
  const {load,readFile,date}=input;
  const evidence=selectEvidence(input);
  const number='NEX-'+load.load_number;
  const subject='Narta Express LLC | Invoice '+number+' | Load '+load.load_number;
  const pdf=await PDFDocument.create();
  pdf.setTitle(subject);
  pdf.setAuthor('Narta Express LLC');
  await addInvoice(pdf,load,number,date);
  const included=new Set(),correctedIds=[];
  for(const doc of evidence){
    const {file,corrected,revision}=await readFile(doc);
    if(!file?.size||typeof corrected!=='boolean'||!Number.isSafeInteger(revision)||revision<0||
      (corrected?(!revision||file.type!=='application/pdf'):(doc.byte_size!==file.size||file.type!==doc.mime_type)))
      throw Error('Check the document version and reopen the packet.');
    const bytes=await file.arrayBuffer();
    const hash=await sha256(bytes);
    if((!corrected&&hash!==doc.sha256)||included.has(hash))
      throw Error('A file changed or appears twice. Check the documents.');
    included.add(hash);
    if(corrected)correctedIds.push(doc.id);
    if(file.type==='application/pdf'){
      const source=await PDFDocument.load(bytes);
      if(!source.getPageCount())throw Error('A PDF has no pages. Check the documents.');
      const pages=await pdf.copyPages(source,source.getPageIndices());
      for(const page of pages)pdf.addPage(page);
    }else await addPhoto(pdf,file);
  }
  const file=new File([await pdf.save()],number+'.pdf',{type:'application/pdf'});
  return {file,number,pageCount:pdf.getPageCount(),subject,recipient,correctedIds};
}
