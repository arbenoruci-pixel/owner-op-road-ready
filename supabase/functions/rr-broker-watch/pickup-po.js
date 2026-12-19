import {PDFDocument,PDFName} from 'pdf-lib';
import {subjectMatches} from '../_shared/broker-identity.js';

const chain='chaintracking@triplettransport.com';
const office='nartaexpress@hotmail.com';
const address=v=>String(v?.emailAddress?.address||'').trim().toLowerCase();
const isTriple=job=>String(job.brokerEmail||'').toLowerCase().endsWith('@triplettransport.com');
const template=/^(?:\*{1,5}\s*reminder\s*\*{1,5}\s*)?(?:please )?(?:remember to )?(?:confirm|check|verify|make sure)(?: that)?(?: you(?: have)? (?:receive[d]?|have|get|got|pick(?:ed)? up))? all (?:the )?(?:po['’#]?s|purchase orders)(?: (?:listed )?(?:on|in|from) (?:your |the )?rate ?con(?:firmation)?)?(?: before (?:leaving|departing)(?: the (?:shipper|pickup))?)?[.!]?$/i;

// Validate the subject separately from ordinary broker routing. This channel
// can only cause a fixed internal PO check, never a reply to a tracking bot.
export function poHeader(m,job,loads){
  if(!m?.id||m.id.length>2048||m.isDraft!==false||!Number.isFinite(Date.parse(m.receivedDateTime))||
    ![...(m.toRecipients||[]),...(m.ccRecipients||[])].some(x=>address(x)===office))return false;
  const sender=address(m.from),subject=m.subject||'';
  if(subject.length>300||/\b(?:fw|fwd|forwarded)\s*:|automatic reply|out of office/i.test(subject))return false;
  if(sender===chain){
    const match=/^(?:re:\s*)?load\s*#\s*(\d{6,12})\s+[^#\r\n]+ - Triple T - (\d{2})\s*$/i.exec(subject);
    if(!match||!isTriple(job)||/\d{6,}/.test(subject.slice(match[0].indexOf(match[1])+match[1].length)))return false;
    const full=match[2]+'-'+match[1];
    return [full,match[1]].includes(job.number)&&loads.filter(x=>x.number===full||x.number===match[1]).length===1;
  }
  if(sender!==job.brokerEmail)return false;
  const ref=subjectMatches(subject,job.number)?job.number:
    isTriple(job)&&/^\d{2}-\d{6,12}$/.test(job.number)&&subjectMatches(subject,job.number.slice(3))?job.number.slice(3):'';
  return !!ref&&!/\d{6,}/.test(subject.replace(ref,''))&&
    loads.filter(x=>subjectMatches(subject,x.number)||
      (isTriple(x)&&/^\d{2}-\d{6,12}$/.test(x.number)&&subjectMatches(subject,x.number.slice(3)))).length===1;
}
export function verifiedReminder(m,meta,job,loads){
  if(!poHeader(m,job,loads)||m.id!==meta.id||m.receivedDateTime!==meta.receivedDateTime||
    m.subject!==meta.subject||address(m.from)!==address(meta.from)||address(m.sender)!==address(m.from)||
    m.uniqueBody?.contentType?.toLowerCase()!=='text'||!Array.isArray(m.internetMessageHeaders))return false;
  if(m.internetMessageHeaders.some(h=>/^authentication-results$/i.test(h.name)&&/\b(?:dmarc|compauth)\s*=\s*fail\b/i.test(h.value)))return false;
  const body=String(m.uniqueBody.content||'').trim();
  if(!body||body.length>24000)return false;
  if(address(m.from)!==chain)return template.test(body.split(/\r?\n/).map(x=>x.trim()).filter(x=>x&&!/^(hi|hello|good (morning|afternoon|evening))[,!]?$|^hi team,?$/i.test(x))[0]||'');
  const flat=body.replace(/\*\*Load\*\*/g,'Load').replace(/^\s*#{1,6} /gm,' ').replace(/[|]/g,' ').replace(/\s+/g,' ').trim();
  const id=job.number.split('-').at(-1);
  const title='Triple T - '+m.subject.trim().slice(-2)+' Load #'+id+' ';
  if(!flat.startsWith(title)&&!String(m.bodyPreview||'').replace(/\s+/g,' ').trim().startsWith(title))return false;
  const recent=flat.match(/Recent conversation:\s*[^:<>*]{1,120}?\(Triple T - (\d{2})\)\s*(?:AI|Team Member)\s*New\s+(.{1,260}?)\s+\d{1,2}:\d\d\s*[AP]M\b/i);
  return !!recent&&recent[1]===m.subject.trim().slice(-2)&&template.test(recent[2]);
}

// Triple T / Highway contract: literal text operators in ordered Form XObjects.
// Never use arbitrary numbers from the email, an audit page, or a partial table.
async function pageText(page,index){
  const forms=page.node.Resources()?.lookup(PDFName.of('XObject'));
  const stream=forms?.lookup(PDFName.of('Xf'+index));
  if(!stream||String(stream.dict.lookup(PDFName.of('Subtype')))!=='/Form'||
     String(stream.dict.lookup(PDFName.of('Filter')))!=='/FlateDecode')return [];
  const reader=new Blob([stream.getContents()]).stream().pipeThrough(new DecompressionStream('deflate')).getReader();
  let content='';
  try{
    while(true){
      const {done,value}=await reader.read();if(done)break;
      if(content.length+value.length>512000)throw Error('po_page_size');
      content+=new TextDecoder('latin1').decode(value);
    }
  }finally{await reader.cancel().catch(()=>{});}
  return [...content.matchAll(/\(((?:[^()\\\r\n]|\\.){1,400})\)\s*Tj\b/g)].map(m=>m[1].trim());
}
export function poRows(words,number,appointment){
  if(!/^\d{6,12}$/.test(appointment||'')||!words[0]?.startsWith('TRIPLE T TRANSPORT, INC.')||
    !words.includes('CONTRACT CARRIER LOAD CONFIRMATION'))return [];
  const labels=words.flatMap((v,i)=>v==='LOAD #'?[words[i+1]]:[]);
  if(!labels.length||labels.some(x=>x!==number))return [];
  const stops=words.flatMap((v,i)=>v==='Date and time:'?[i]:[]);
  if(stops.length!==2)return [];
  const pu=words.slice(stops[0],stops[1]),del=words.slice(stops[1]);
  const idx=pu.indexOf('Appointment number:');
  if(idx<0||pu[idx+1]!==appointment)return [];
  const items=pu.flatMap((v,i)=>v===appointment&&i>idx+1?[pu[i+1]]:[]);
  if(!items.length||items.length>24||items.some(x=>!/^FROZEN FOOD$/i.test(x)))return [];
  const orders=del.flatMap((v,i)=>/^FROZEN FOOD$/i.test(v)?[del[i-1]]:[]);
  if(orders.length!==items.length||new Set(orders).size!==orders.length||
     orders.some(x=>!/^\d{10}$/.test(x)||x===appointment)||
     del.filter(v=>/^\d{10}$/.test(v)).length!==orders.length)return [];
  return orders;
}
export async function readPickupOrders(file,number){
  if(!file?.data||file.data.length>2900000)return [];
  const bytes=Uint8Array.from(atob(file.data),c=>c.charCodeAt(0));
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
  if(hash!==file.hash)return [];
  const pdf=await PDFDocument.load(bytes,{updateMetadata:false,throwOnInvalidObject:true});
  if(pdf.getPageCount()>18)return [];
  const words=[];
  for(const [i,page] of pdf.getPages().entries()){
    const part=await pageText(page,i+1);
    // An unsigned/unknown final data page must not be mistaken for a complete table.
    if(!part.length&&(i!==pdf.getPageCount()-1||page.node.Resources()?.lookup(PDFName.of('XObject'))))return [];
    words.push(...part);
  }
  return poRows(words,number,file.appointment);
}

export async function preparePoWatch(call,lease,loads){
  const rpc=p_input=>call('rr_broker_pickup_po',{p_lease:lease,p_input});
  const jobs=await rpc({op:'list'});
  if(!Array.isArray(jobs)||!jobs.length)return null;
  const pending=new Map();
  for(const job of jobs)if(loads.some(l=>l.id===job.id&&l.number===job.number&&l.brokerEmail?.toLowerCase()===job.brokerEmail))pending.set(job,[]);
  return {
    observe(rows){
      for(const m of rows)for(const [job,list] of pending){
        if(!Array.isArray(m?.toRecipients||[])||!Array.isArray(m?.ccRecipients||[]))continue;
        if(poHeader(m,job,loads)&&!list.some(old=>old.id===m.id)){
          list.unshift(m);if(list.length>4)list.pop();
        }
      }
    },
    async finish(adapter){
      let budget=6;
      for(const [job,list] of pending){
        try{
          let notice=null;
          for(const meta of list){
            if(budget--<=0)break;
            const m=await adapter.pickupSource(meta.id).catch(()=>null);
            if(verifiedReminder(m,meta,job,loads)){
              notice={id:m.id,sender:address(m.from),at:m.receivedDateTime};break;
            }
          }
          if(!notice&&!job.due)continue;
          const file=await rpc({...job,notice,op:'read'});
          if(!file)continue;
          const orders=await readPickupOrders(file,job.number).catch(()=>[]);
          await rpc({...job,notice,op:'queue',orders,hash:file.hash||null});
        }catch{console.warn('pickup_po_task_unavailable');}
      }
    }
  };
}
