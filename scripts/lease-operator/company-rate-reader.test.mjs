import test from 'node:test';
import assert from 'node:assert/strict';
import {PDFDocument,StandardFonts} from 'pdf-lib';
import {textObservation} from '../../packages/smart-reader-core/src/index.js';
import {brokerTermsInput} from '../../packages/smart-reader-core/test/native-rate-broker-fixture.mjs';
import {routeTableInput} from '../../packages/smart-reader-core/test/rate-vocabulary-fixture.mjs';
import {parseCompanyRatePages,readCompanyRate} from '../../app/operator/companyRateReader.js';

const base=[
  'RATE CONFIRMATION','Broker: Sample Logistics LLC','Load #: TEST-1234','Total Carrier Pay: $2,450.00',
  'Pickup','Example Warehouse','123 Main St','Chicago, IL 60601',
  'Delivery','Sample Receiving','456 State St','Madison, WI 53703',
];
const parse=(lines=base)=>parseCompanyRatePages([{observations:[textObservation(lines.join('\n'),{source:'pdf-text-layer'})]}]);
async function pdfFile(pages){
  const pdf=await PDFDocument.create(),font=await pdf.embedFont(StandardFonts.Helvetica);
  for(const lines of pages){
    const sheet=pdf.addPage([612,792]);
    for(const [i,line] of lines.entries()){
      const {text,box}=typeof line==='string'?{text:line}:line;
      const size=box?Math.min(11,box.width*612/font.widthOfTextAtSize(text,1)):11;
      sheet.drawText(text,{x:box?box.x*612:40,y:box?(1-box.y)*792-size:750-i*20,size,font});
    }
  }
  return new File([await pdf.save()],'synthetic-rate.pdf',{type:'application/pdf'});
}

test('native PDF proposals keep original bytes, decimal gross, route and explicit references',async()=>{
  const file=await pdfFile([[...base,'Pickup #: 004422','Delivery #: REF-333',
    'Pickup Appointment: 12/10/2026 8:00 AM - 2:00 PM','Delivery Appointment: 2026-12-12T08:00:00-06:00',
    'Delivery timezone: America/Chicago','Pickup instructions: Gate 2','Broker email: dispatch@example.test',
    'Send invoice to billing@example.test','Detention: $75 after 2 hours.','Lumper: call dispatch first.']]);
  const before=new Uint8Array(await file.arrayBuffer());
  const v=await readCompanyRate(file);
  assert.equal(v.identifiedRate,true);
  assert.equal(v.loadNumber,'TEST-1234');assert.equal(v.gross,'2450.00');assert.equal(v.broker,'Sample Logistics LLC');
  assert.equal(v.pickup,'123 Main St, Chicago, IL 60601');assert.equal(v.delivery,'456 State St, Madison, WI 53703');
  assert.equal(v.pu,'004422');assert.equal(v.del,'REF-333');assert.equal(v.pickupAt,'');
  assert.equal(v.pickupPlace,'Example Warehouse');assert.equal(v.deliveryPlace,'Sample Receiving');
  assert.match(v.pickupWindow,/8:00 AM - 2:00 PM/);assert.match(v.pickupInstructions,/Gate 2/);
  assert.equal(v.deliveryAt,'2026-12-12T08:00:00-06:00');assert.equal(v.deliveryTz,'America/Chicago');
  assert.equal(v.brokerEmail,'dispatch@example.test');assert.match(v.detention,/\$75/);assert.match(v.lumper,/call dispatch/);
  assert.deepEqual(new Uint8Array(await file.arrayBuffer()),before);
});

test('native layout joins matching terms pages and keeps the broker distinct from carrier and billing',async()=>{
  const fixture=brokerTermsInput();
  const v=await readCompanyRate(await pdfFile(fixture.pages.map(p=>p.observations[0].lines)));
  assert.equal(v.loadNumber,'TEST-90210');assert.equal(v.broker,'EXAMPLE LOGISTICS');assert.equal(v.gross,'3200.00');
  assert.match(v.pickup,/123 EXAMPLE WAY/);assert.match(v.delivery,/456 SAMPLE ROAD/);
  assert.equal(v.brokerEmail,'');assert.equal(v.pu,'884002');assert.equal(v.del,'337002');
  assert.match(v.deliveryWindow,/07:00 Apt/);assert.match(v.podDeadline,/7 days/);
});

test('dates, money, ambiguous identity and multi-stop routes require source support',()=>{
  const v=parse([...base,'Load # OTHER-555','Carrier Rate: $3,100.00','Billing email: pay@example.test']);
  assert.equal(v.loadNumber,'');assert.equal(v.gross,'');assert.equal(v.brokerEmail,'');assert.ok(v.warnings.length);
  assert.equal(parse([...base,'Total Carrier Pay: $1,000.00']).gross,'');
  assert.equal(parse([...base,'Total Carrier Pay CAD 2450.00']).gross,'');
  assert.equal(parse([...base.filter(l=>!l.startsWith('Total')),'Detention $50/hour','Rate: $3.50 per mile']).gross,'');
  assert.equal(parse([...base,'Delivery','Another facility','987 Example Dr']).delivery,'');
  const wrong=parse(['BILL OF LADING','Load #: TEST-4444','Rate $33.00']);
  assert.equal(wrong.invalidDocument,true);assert.equal(wrong.identifiedRate,false);
  assert.equal(parse(['Unidentified note']).identifiedRate,false);
  const flat=parse(['Carrier Rate Confirmation','Load # R-117','Broker: Lakeview Freight','Total Carrier Pay $2200',
    'Pickup Address: 100 Fixture Way, Chicago, IL 60601','Delivery Address: 200 Fixture Way, Madison, WI 53703']);
  assert.match(flat.pickup,/100 Fixture/);assert.match(flat.delivery,/200 Fixture/);assert.equal(flat.gross,'2200.00');
});

test('positioned OCR preserves printed windows without inferring timezone or a single time',()=>{
  const {pages}=routeTableInput();
  for(const p of pages)for(const o of p.observations){o.source='existing-phone-ocr';for(const l of o.lines)l.confidence=.96;}
  const v=parseCompanyRatePages(pages);
  assert.equal(v.loadNumber,'TEST-74123');assert.equal(v.gross,'4250.00');assert.match(v.pickupWindow,/08:00 - 16:00/);
  assert.equal(v.pickupAt,'');assert.equal(v.pickupTz,'');assert.equal(v.broker,'');assert.ok(v.warnings.some(w=>w.includes('Scanned')));
});

test('cancel and manual fallback preserve readable pages and include a placeholder for weak scans',async()=>{
  const stop=new AbortController();stop.abort();
  await assert.rejects(readCompanyRate(null,{signal:stop.signal}),{name:'AbortError'});
  const file=await pdfFile([base,[]]);
  const v=await readCompanyRate(file);assert.equal(v.pageText.length,2);assert.equal(v.invalidDocument,false);
  assert.match(v.pageText[0],/TEST-1234/);assert.match(v.pageText[1],/Unreadable/);assert.ok(v.warnings.some(s=>s.includes('Page 2')));
  const blank=await readCompanyRate(await pdfFile([[]]));assert.equal(blank.loadNumber,'');assert.equal(blank.gross,'');
  assert.equal(blank.identifiedRate,false);assert.equal(blank.invalidDocument,false);assert.ok(blank.warnings.length);
  const other=await readCompanyRate(new File(['text'],'bad.txt'));assert.equal(other.broker,'');assert.ok(other.warnings.length);
});

test('route sections associate an intermediate delivery with its own instructions and appointment',()=>{
  const v=parse([...base,'Delivery #: D-12','Appointment: 8 AM - 12 PM','Instructions: Call at gate',
    'Delivery 2','Final receiver','987 Example Dr','Albany, NY 12201','Delivery #: D-13','Reefer: Maintain 38 F']);
  assert.equal(v.pickupPlace,'Example Warehouse');assert.equal(v.deliveryPlace,'Final receiver');assert.equal(v.del,'D-13');
  assert.deepEqual(v.extraStops,[{kind:'delivery',place:'Sample Receiving',address:'456 State St, Madison, WI 53703',
    reference:'D-12',schedule:'8 AM - 12 PM',detail:'Call at gate'}]);
  assert.equal(v.reeferInstructions,'Reefer: Maintain 38 F');assert.ok(v.warnings.length);
});

test('unrelated confirmations cannot be joined or assigned, unknown text remains available to check',async()=>{
  const v=await readCompanyRate(await pdfFile([base,base.map(l=>l.replace('TEST-1234','TEST-5678'))]));
  assert.equal(v.invalidDocument,true);assert.equal(v.broker,'');assert.equal(v.pageText.length,2);assert.match(v.pageText[1],/TEST-5678/);
  const unknown=parse(['Terms only','Check the original']);
  assert.equal(unknown.invalidDocument,false);assert.equal(unknown.pageText[0],'Terms only\nCheck the original');
  assert.match(parseCompanyRatePages(Array(201)).warnings[0],/200-page/);
});

test('an unreadable scanned region below selectable text is disclosed without losing the text',async()=>{
  const pdf=await PDFDocument.create(),sheet=pdf.addPage([612,792]);
  sheet.drawText(base.join('\n'),{x:36,y:750,size:10,lineHeight:15});
  const image=await pdf.embedPng('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+XxtKBQAAAABJRU5ErkJggg==');
  sheet.drawImage(image,{x:35,y:50,width:540,height:320});
  const out=await readCompanyRate(new File([await pdf.save()],'hybrid.pdf',{type:'application/pdf'}));
  assert.match(out.pageText[0],/TEST-1234/);assert.ok(out.warnings.some(w=>w.includes('Page 1')));
});
