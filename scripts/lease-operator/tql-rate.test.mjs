import test from 'node:test';
import assert from 'node:assert/strict';
import {PDFDocument,StandardFonts} from 'pdf-lib';
import {parseCompanyRatePages,readCompanyRate} from '../../app/operator/companyRateReader.js';
import {tqlPacketIdentity} from '../../app/operator/tqlRateLayout.js';
import {rateLayoutIndex,learnRateRules,applyRateRules} from '../../app/operator/rateLayoutMemory.js';
import {tqlRatePages,tqlCdiPages} from './tql-rate-fixture.mjs';

const joined=(rate=tqlRatePages(),cdi=tqlCdiPages())=>[...rate,...cdi].map((p,i)=>({...p,number:i+1}));
const read=(rate,cdi)=>parseCompanyRatePages(joined(rate,cdi));
const replace=(pages,from,to)=>pages.map(p=>({...p,observations:p.observations.map(o=>({...o,lines:o.lines.map(l=>({...l,text:l.text.replace(from,to)}))}))}));
const extra=text=>({text,confidence:1,box:{x:.05,y:.90,width:.8,height:.012}});

async function pdfFile(pages){
  const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica);
  for(const {observations} of pages){
    const page=pdf.addPage([612,792]);
    for(const {text,box} of observations[0].lines){
      const size=Math.min(8,box.width*612/font.widthOfTextAtSize(text,1));
      page.drawText(text,{x:box.x*612,y:(1-box.y)*792-size,size,font});
    }
  }
  return new File([await pdf.save()],'synthetic-tql.pdf',{type:'application/pdf'});
}

test('TQL rate-only and CDI-only readings disclose the missing companion fields',()=>{
  const r=parseCompanyRatePages(tqlRatePages()),c=parseCompanyRatePages(tqlCdiPages());
  for(const out of [r,c]){
    assert.equal(out.identifiedRate,true);assert.equal(out.invalidDocument,false);
    assert.equal(out.broker,'TQL');assert.equal(out.loadNumber,'78123456');
    assert.equal(out.brokerEmail,'fixture@tql.com');assert.equal(out.brokerPhone,'800-555-0100 x12345');
  }
  assert.equal(r.gross,'1450.00');assert.equal(r.pickup,'');assert.equal(r.delivery,'');assert.equal(r.pu,'');
  assert.match(r.warnings.join(' '),/matching TQL driver instruction/);
  assert.doesNotMatch(r.pickup+r.delivery,/FACTOR|PO BOX/);
  assert.equal(c.gross,'');assert.equal(c.uncertainTotal,true);assert.match(c.warnings.join(' '),/no carrier rate/);
  assert.equal(c.pu,'DEMO-202612-0102');assert.equal(c.del,'');
  assert.equal(c.pickup,'110 Sample Blvd, Hainesport, NJ 08036');
  assert.equal(c.delivery,'220 Example Dr. STE 4, Amherst, NY 14228');
});

test('a native TQL packet reads its own price, full route, wrapped pickup reference and terms',async()=>{
  const file=await pdfFile(joined()),before=new Uint8Array(await file.arrayBuffer());
  const r=await readCompanyRate(file);
  assert.equal(r.identifiedRate,true);assert.equal(r.invalidDocument,false);assert.equal(r.loadNumber,'78123456');
  assert.equal(r.gross,'1450.00');assert.equal(r.pu,'DEMO-202612-0102');assert.equal(r.del,'');
  assert.equal(r.pickupPlace,'Example Origin');assert.equal(r.deliveryPlace,'EXAMPLE RECEIVER (AMHERST, NY)');
  assert.equal(r.pickup,'110 Sample Blvd, Hainesport, NJ 08036');assert.equal(r.delivery,'220 Example Dr. STE 4, Amherst, NY 14228');
  assert.match(r.pickupWindow,/12\/9\/2026.*FCFS 12:00 to 15:00/);
  assert.match(r.steps,/Equipment: Van.*48 ft or 53 ft/);assert.match(r.steps,/Estimated weight: 12000/);
  assert.match(r.steps,/Commodity: Sample machinery parts/);assert.match(r.steps,/No Redirect/);
  assert.match(r.tracking,/TRACKING REQ'D/);assert.match(r.detention,/3 hours.*30 minutes/);
  assert.match(r.podDeadline,/24 HOURS OF DELIVERY/);assert.match(r.lumper,/valid unloading receipt/);
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()),before);
});

test('pending appointments suppress placeholder midnight while printed actual midnight remains reviewable',()=>{
  for(const pages of [tqlRatePages(),tqlCdiPages(),joined()]){
    const r=parseCompanyRatePages(pages);
    assert.equal(r.deliveryAt,'');assert.equal(r.deliveryTz,'');assert.equal(r.pickupAt,'');
    assert.match(r.deliveryWindow,/12\/10\/2026.*Appointment pending.*NEED TO SET/);
    assert.doesNotMatch(r.deliveryWindow,/00:00/);assert.match(r.deliveryInstructions,/Confirm the delivery time/);
  }
  const midnight=read(tqlRatePages({deliveryNote:''}),tqlCdiPages({deliveryNote:''}));
  assert.match(midnight.deliveryWindow,/Appt 00:00/);assert.doesNotMatch(midnight.warnings.join(' '),/appointment needs to be set/);
});

test('only one explicit TQL PO can join documents; unrelated confirmations remain invalid',()=>{
  const wrong=joined(tqlRatePages(),tqlCdiPages({po:'78123457'}));
  assert.equal(tqlPacketIdentity(wrong).invalidDocument,true);assert.equal(parseCompanyRatePages(wrong).invalidDocument,true);
  const footer=tqlRatePages();footer[1].observations[0].lines.push(extra('TQL PO# 78123457'));
  assert.equal(read(footer).invalidDocument,true);
  const missing=replace(tqlCdiPages(),'PO# 78123456','PO#');
  assert.equal(read(tqlRatePages(),missing).invalidDocument,true);
  for(const heading of ['Carrier Rate Confirmation','BILL OF LADING','INVOICE # 1122']){
    const p=joined();p.push({number:4,observations:[{source:'pdf-text-layer',sourceImageId:'foreign-document',lines:[extra(heading),extra('Load # 991122')]}]});
    assert.equal(parseCompanyRatePages(p).invalidDocument,true);
  }
});

test('conflicting totals, dates, locations and appointment windows remain unresolved',()=>{
  const rate=tqlRatePages();rate[0].observations[0].lines.push(extra('Total Carrier Pay: $2,000.00 USD'));
  assert.equal(read(rate).gross,'');assert.equal(read(rate).uncertainTotal,true);
  assert.equal(read(replace(tqlRatePages(),'USD','CAD')).gross,'');
  for(const [from,to,warning,clearAddress] of [
    ['12/10/2026','12/11/2026',/Different delivery dates/,false],
    ['Amherst, NY','Buffalo, NY',/Different delivery cities/,true],
    ['FCFS 12:00 to 15:00','FCFS 13:00 to 16:00',/Different pickup appointment windows/,false],
  ]){
    const r=read(replace(tqlRatePages(),from,to));
    assert.match(r.warnings.join(' '),warning);
    assert.equal(r[from.startsWith('FCFS')?'pickupWindow':'deliveryWindow'],'');
    if(clearAddress){assert.equal(r.delivery,'');assert.equal(r.deliveryPlace,'');}
  }
});

test('unrecognized continuation stops and repeated stop tables require the complete route to be checked',()=>{
  const continued=tqlCdiPages();continued.push({number:2,observations:[{source:'pdf-text-layer',sourceImageId:'continued-cdi',lines:[
    extra('DROPS'),extra('Information:'),extra('330 Third St'),extra('Buffalo, NY 14201')]}]});
  for(const cdi of [continued,replace(tqlCdiPages(),'Page 1 of 1','DROPS')]){
    const r=read(tqlRatePages(),cdi);
    assert.equal(r.pickup,'');assert.equal(r.delivery,'');assert.equal(r.pickupWindow,'');assert.equal(r.deliveryWindow,'');
    assert.match(r.warnings.join(' '),/route in printed order.*continuation or extra stop/);
  }
});

test('a low-confidence wrapped OCR reference never becomes its readable suffix',()=>{
  const cdi=tqlCdiPages();
  for(const p of cdi)for(const o of p.observations){o.source='existing-phone-ocr';for(const l of o.lines)l.confidence=l.text==='DEMO-202612-'?.4:.96;}
  const r=parseCompanyRatePages(cdi);
  assert.equal(r.loadNumber,'78123456');assert.equal(r.pu,'');assert.equal(r.delivery,'220 Example Dr. STE 4, Amherst, NY 14228');
  assert.match(r.warnings.join(' '),/Scanned TQL/);
});

test('learned TQL layouts retain field anchors and read future values from the new PDFs',async()=>{
  const pages=joined(),reading=parseCompanyRatePages(pages),index=await rateLayoutIndex(pages);
  const next=joined(tqlRatePages({po:'78123457',gross:'1890.00'}),tqlCdiPages({po:'78123457',pickupRef:'DEMO-202612-0203'}));
  const newer=await rateLayoutIndex(next),rules=learnRateRules(index,reading);
  assert.ok(index);assert.equal(index.key,newer.key);assert.ok(rules.length>=9);
  assert.doesNotMatch(JSON.stringify(rules),/78123456|1450|0102|@tql/);
  const applied=applyRateRules(newer,rules,{});
  assert.equal(applied.loadNumber,'78123457');assert.equal(applied.gross,'1890.00');assert.equal(applied.pu,'DEMO-202612-0203');
  assert.equal('deliveryAt' in applied,false);
  assert.equal(await rateLayoutIndex(joined(tqlRatePages(),tqlCdiPages({po:'99999999'}))),null);
});
