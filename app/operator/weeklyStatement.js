import {PDFDocument,StandardFonts,rgb} from 'pdf-lib';
import {formatDay,moveDay,weekStart as mondayOf} from './financials.js';

const clean=value=>String(value??'').normalize('NFC').replace(/\s+/gu,' ').trim();
const validDay=day=>typeof day==='string'&&/^\d{4}-\d\d-\d\d$/.test(day)&&
  Number.isFinite(Date.parse(day))&&moveDay(day,0)===day;
const centsPart=n=>String(n%100).padStart(2,'0');
const dollars=n=>Math.floor(n/100);
const money=n=>(n<0?'-$':'$')+dollars(Math.abs(n)).toLocaleString('en-US')+'.'+centsPart(Math.abs(n));
const small='zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const tens=['','','twenty','thirty','forty','fifty','sixty','seventy','eighty','ninety'];
const scales=['','thousand','million','billion','trillion'];

function checkWords(cents){
  const parts=[];
  for(let n=dollars(cents),i=0;n;n=Math.floor(n/1000),i++){
    const group=n%1000;
    if(!group)continue;
    const rest=group%100;
    const phrase=rest<20?small[rest]:tens[Math.floor(rest/10)]+(rest%10?'-'+small[rest%10]:'');
    parts.unshift([group>=100?small[Math.floor(group/100)]+' hundred':'',rest?phrase:'',scales[i]].filter(Boolean).join(' '));
  }
  const words=parts.join(' ')||'zero';
  return words[0].toUpperCase()+words.slice(1)+' and '+centsPart(cents)+'/100 dollars';
}

const sections=[
  ['Freight',['load']],
  ['Fuel',['fuel']],
  ['Deductions',['fee','insurance','deduction']],
  ['Credits',['credit']],
];

// A statement prints the exact signed effects in the reviewed snapshot. It
// never calculates a second fee or advances a payment or settlement status.
function reconcile(lines,grossCents,netCents){
  if(!Array.isArray(lines)||!Number.isSafeInteger(grossCents)||!Number.isSafeInteger(netCents))
    throw Error('Check the weekly totals.');
  const groups=sections.map(([name,kinds])=>({name,kinds,items:[],total:0}));
  let net=0;
  for(const row of lines){
    const group=groups.find(g=>g.kinds.includes(row?.kind));
    if(!group||!Number.isSafeInteger(row.amountCents)||!clean(row.label)||(row.date&&!validDay(row.date)))
      throw Error('Check the date, label and amount of each settlement item.');
    group.items.push(row);
    group.total+=row.amountCents;
    net+=row.amountCents;
    if(!Number.isSafeInteger(group.total)||!Number.isSafeInteger(net))throw Error('Check the settlement amounts.');
  }
  if(groups[0].total!==grossCents||net!==netCents)throw Error('The settlement totals changed. Refresh before printing.');
  return groups.filter(g=>g.items.length);
}

const ink=rgb(.07,.14,.24),muted=rgb(.28,.35,.44),blue=rgb(.09,.3,.59);
const green=rgb(.02,.37,.29),amber=rgb(.56,.29,.02),rule=rgb(.82,.86,.91),wash=rgb(.94,.965,.99);
const left=40,right=572,bottom=67;
// LOCKED template: change only with explicit approval and a versioned layout regression update.
export const WEEKLY_SETTLEMENT_TEMPLATE='narta-weekly-settlement-v1';

export async function buildWeeklyStatement({weekStart,weekEnd,statementDate,driverName,payee,lines,
  grossCents,netCents,status='Draft',reference,blockers=[],warnings=[]}){
  if(!validDay(weekStart)||mondayOf(weekStart)!==weekStart||weekEnd!==moveDay(weekStart,6)||
    (statementDate!=null&&(!validDay(statementDate)||statementDate<weekStart))||!clean(driverName)||!clean(payee)||!['Preview','Draft','Reviewed','Issued · Not paid','Paid','Payment details pending'].includes(status))
    throw Error('Check the driver, payee, Monday settlement date and week.');
  const groups=reconcile(lines,grossCents,netCents);
  const blocked=blockers.length>0;
  const issues=[...new Set([...blockers,...warnings].map(clean).filter(Boolean))];
  const state=blocked?'Draft · Review required':status;
  const pdf=await PDFDocument.create();
  const regular=await pdf.embedFont(StandardFonts.Helvetica);
  const bold=await pdf.embedFont(StandardFonts.HelveticaBold);
  const glyphs=new Set(regular.getCharacterSet());
  const period=formatDay(weekStart)+' – '+formatDay(weekEnd);
  pdf.setAuthor('Narta Express LLC');
  pdf.setSubject(WEEKLY_SETTLEMENT_TEMPLATE);
  pdf.setTitle('Weekly settlement · '+clean(payee)+' · '+period);
  let page,y;
  function text(str,x,base,size,font=regular,color=ink){
    page.drawText(str,{x,y:base,size,font,color});
  }
  function end(str,x,base,size,font=regular,color=ink){
    text(str,x-font.widthOfTextAtSize(str,size),base,size,font,color);
  }
  function divider(base){
    page.drawLine({start:{x:left,y:base},end:{x:right,y:base},thickness:.6,color:rule});
  }
  // The same browser-font fallback as weekly summaries preserves non-Latin
  // names. Measure before pagination, including unbroken receipt references.
  function wrap(value,max,size,font=regular,color=ink){
    const str=clean(value).replace(/→/gu,' to ');
    if(!str)return [];
    const raster=Array.from(str).some(c=>!glyphs.has(c.codePointAt(0)));
    const canvas=raster?globalThis.document?.createElement('canvas'):null;
    const ctx=canvas?.getContext('2d');
    if(raster&&!ctx)throw Error('Open the settlement in a browser to print these characters.');
    const style=(font===bold?'bold ':'')+size*3+'px sans-serif';
    if(ctx)ctx.font=style;
    const width=s=>ctx?ctx.measureText(s).width/3:font.widthOfTextAtSize(s,size);
    const rows=[];
    let line='';
    function push(){
      const part=line;
      rows.push(async(x,base)=>{
        if(!ctx)return text(part,x,base,size,font,color);
        canvas.width=Math.ceil(max*3)+3;canvas.height=Math.ceil((size+7)*3);
        ctx.font=style;ctx.fillStyle='#172a41';
        ctx.fillText(part,0,(size+1)*3);
        const img=await pdf.embedPng(canvas.toDataURL('image/png'));
        page.drawImage(img,{x,y:base-6,width:canvas.width/3,height:canvas.height/3});
      });
      line='';
    }
    for(const word of str.split(/ +/)){
      if(line&&width(line+' '+word)>max)push();
      if(width(word)<=max)line+=(line?' ':'')+word;
      else for(const ch of word){
        if(line&&width(line+ch)>max)push();
        line+=ch;
      }
    }
    if(line)push();
    return rows;
  }
  const names=wrap(payee,305,13,bold);
  const driver=wrap('Driver · '+clean(driverName),305,10,regular,muted);
  const ref=wrap(reference,500,9,regular,muted);
  const words=wrap(blocked?'Resolve the items below before preparing a check.':
    netCents>0?checkWords(netCents):'No check due',500,11,bold,!blocked&&netCents>0?green:amber);
  const identity=wrap(clean(payee)+'  /  '+clean(driverName),522,10,bold);
  async function newPage(){
    const first=!page;
    page=pdf.addPage([612,792]);
    page.drawRectangle({x:left,y:748,width:4,height:12,color:blue});
    text('NARTA EXPRESS LLC',left+11,749,11,bold);
    end(state,right,749,11,bold,state==='Reviewed'||state==='Paid'?green:amber);
    divider(736);
    text('Weekly settlement',left,704,22,bold);
    end(statementDate?'Statement date  ·  '+formatDay(statementDate):'Week ending  ·  '+formatDay(weekEnd),right,706,10,regular,muted);
    text(period+'   /   Chicago time',left,684,11,regular,muted);
    y=665;
    if(!first){
      for(const line of identity){await line(left,y);y-=14;}
      y-=4;return;
    }
    const height=60+16*names.length+14*driver.length+14*words.length+12*ref.length;
    if(height>445||identity.length>24)throw Error('Check the length of the driver, payee and reference.');
    page.drawRectangle({x:left,y:y-height,width:right-left,height,color:wash});
    text('PAYEE',left+14,y-20,9,bold,blue);
    end(blocked?'CHECK ON HOLD':status==='Paid'?'PAID AMOUNT  /  NON-NEGOTIABLE':status==='Issued · Not paid'||status==='Payment details pending'?'STATEMENT  /  NON-NEGOTIABLE':'CHECK PREVIEW  /  NON-NEGOTIABLE',right-14,y-20,8.5,bold,blue);
    const amount=blocked?'Pending review':money(Math.max(0,netCents));
    const amountSize=Math.min(21,185/bold.widthOfTextAtSize(amount,1));
    end(amount,right-14,y-46,amountSize,bold,blocked?amber:netCents>0?green:ink);
    let base=y-40;
    for(const line of names){await line(left+14,base);base-=16;}
    for(const line of driver){await line(left+14,base);base-=14;}
    base-=6;
    for(const line of words){await line(left+14,base);base-=14;}
    for(const line of ref){await line(left+14,base);base-=12;}
    y-=height+15;
  }

  function heading(group,continued=false){
    page.drawRectangle({x:left,y:y-23,width:right-left,height:23,color:rgb(.954,.96,.972)});
    text(group.name+(continued?'  ·  continued':'  ·  '+group.items.length),left+8,y-15,10,bold,blue);
    if(!continued)end(money(group.total),right-8,y-15,10,bold);
    y-=23;
  }
  await newPage();
  if(issues.length){
    text(blocked?'Items to resolve':status==='Paid'?'Payment details':'For review',left+8,y-9,10,bold,status==='Paid'&&!blocked?green:amber);
    y-=24;
    for(const issue of issues){
      for(const line of wrap('•  '+issue,510,9.5,regular,muted)){
        if(y<bottom)await newPage();
        await line(left+8,y);y-=13;
      }
    }
    y-=6;
  }
  if(!groups.length&&y<bottom+78)await newPage();
  if(!groups.length){text('No entries for this week',left,y-17,11,regular,muted);y-=38;}
  // Preserve the original layout: Freight, Fuel, Deductions, Credits in order.
  // Only overflow adds a page; a change of payment status never selects another template.
  for(const group of groups){
    let started=false;
    for(const row of group.items){
      const rows=[...wrap(row.label,310,10,bold),...wrap(row.detail,310,9.5,regular,muted)];
      // Move a complete entry to the next page when possible. An unusually
      // long supporting note can span pages, with its amount printed once.
      const last=group===groups.at(-1)&&row===group.items.at(-1);
      if(y-bottom<Math.min(rows.length*13+13,480)+(started?0:23)+(last?50:0)){
        await newPage();heading(group,started);
      }else if(!started)heading(group);
      started=true;
      if(row.date)text(formatDay(row.date),left+8,y-16,9,regular,muted);
      const value=money(row.amountCents);
      end(value,right-8,y-16,Math.min(10.5,109/bold.widthOfTextAtSize(value,1)),bold,row.amountCents>0?green:ink);
      y-=16;
      for(const draw of rows){
        if(y<bottom-4){await newPage();heading(group,true);y-=16;}
        await draw(left+94,y);y-=13;
      }
      y+=3;divider(y);
    }
    y-=9;
  }
  if(y<bottom+41)await newPage();
  text(blocked?'Partial total · Review required':'Net settlement',left+8,y-23,13,bold);
  end(money(netCents),right-8,y-23,16,bold,blocked||netCents<0?amber:green);
  divider(y-37);
  const pages=pdf.getPages();
  pages.forEach((p,i)=>{
    page=p;divider(47);
    text(status==='Paid'?'NON-NEGOTIABLE   /   Statement copy. Payment recorded.':
      status==='Issued · Not paid'||status==='Payment details pending'?'NON-NEGOTIABLE   /   Statement copy. No payment confirmation.':
      'NON-NEGOTIABLE   /   Check preview only. No funds issued.',left,30,9,bold,muted);
    end((i+1)+' / '+pages.length,right,30,9,regular,muted);
  });
  const name=clean(payee).replace(/[^\p{L}\p{N}]+/gu,'-').replace(/^-|-$/g,'').slice(0,65);
  return new File([await pdf.save()],'Weekly-Settlement-'+weekStart+'-'+(name||'Operator')+'.pdf',{type:'application/pdf'});
}

// Keep internal review instructions in Company Control. The driver's copy
// identifies the estimate and uses exactly the same reconciled line items.
export function buildDriverStatement(snapshot,open){
  if(snapshot.blockers.length)throw Error('Resolve the alerts before sharing.');
  const warnings=[open?'Week still open. New deliveries and fuel receipts can change this estimate.':
    'Please review this draft and let the office know if you see a difference.'];
  return buildWeeklyStatement({...snapshot,status:'Draft',warnings});
}
