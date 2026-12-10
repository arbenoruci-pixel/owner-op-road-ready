import test from 'node:test';
import assert from 'node:assert/strict';
import {PDFDocument,StandardFonts} from 'pdf-lib';
import {readCompanyRate} from '../../app/operator/companyRateReader.js';
import {rateLayoutIndex,learnRateRules,applyRateRules} from '../../app/operator/rateLayoutMemory.js';
import {echoRatePages} from './echo-rate-fixture.mjs';

async function original(pages){
  const pdf=await PDFDocument.create({updateMetadata:false});
  const font=await pdf.embedFont(StandardFonts.Helvetica);
  for(const source of pages){
    const page=pdf.addPage([612,792]);
    for(const {text,box} of source.observations[0].lines){
      const size=Math.min(11,box.width*612/font.widthOfTextAtSize(text,1));
      page.drawText(text,{font,size,x:box.x*612,y:(1-box.y)*792-size});
    }
  }
  return new File([await pdf.save()],'synthetic-echo.pdf',{type:'application/pdf'});
}

test('the normal PDF importer reads both Echo pages and retains their window semantics',async()=>{
  const file=await original(echoRatePages('88440012','3,125.75','PX-123, PO-456','DL-789, PO-456'));
  let pages;
  const reading=await readCompanyRate(file,{onPages:value=>pages=value});
  assert.equal(reading.invalidDocument,false);
  assert.equal(reading.broker,'Echo Global Logistics');
  assert.equal(reading.loadNumber,'88440012');
  assert.equal(reading.gross,'3125.75');
  assert.equal(reading.pickup,'123 Test Ave, ALBANY, NY 12201');
  assert.equal(reading.delivery,'456 Test Blvd, INDIANAPOLIS, IN 46201');
  assert.equal(reading.pu,'PX-123, PO-456');
  assert.equal(reading.del,'DL-789, PO-456');
  assert.equal(reading.pickupAt,'');
  assert.equal(reading.pickupTz,'America/New_York');
  assert.match(reading.pickupWindow,/13:00.*15:00/);
  assert.equal(reading.deliveryAt,'2027-01-06T21:30:00Z');
  assert.match(reading.steps,/\$500 late fee/);
  assert.equal(reading.detention,'');
  assert.equal(reading.podDeadline,'');
  assert.equal(reading.pageText.length,2);
  assert.ok(pages.every(page=>!page.incomplete));
  assert.deepEqual(reading.warnings,[]);
});

test('reviewed Echo rules carry only field anchors and read each new load from its own PDF',async()=>{
  const first=await rateLayoutIndex(echoRatePages('88440012','3,125.75','PX-123, PO-456','DL-789, PO-456'));
  const verified=Object.fromEntries(first.cells.map(({field,value})=>[field,value]));
  const rules=learnRateRules(first,verified);
  assert.equal(rules.length,13);
  assert.ok(rules.every(rule=>Object.keys(rule).sort().join(',')==='anchor,field'));
  assert.doesNotMatch(JSON.stringify(rules),/88440012|3125|PX-123|PO-456|dispatch@/);
  const next=await rateLayoutIndex(echoRatePages('98992334','1,100.00','PX-999, PO-888','DL-777, PO-888'));
  assert.equal(next.key,first.key);
  const added=applyRateRules(next,rules,{broker:'Echo Global Logistics',pickup:'Reviewed address'});
  assert.equal(added.loadNumber,'98992334');
  assert.equal(added.gross,'1100.00');
  assert.equal(added.pu,'PX-999, PO-888');
  assert.equal(added.del,'DL-777, PO-888');
  assert.equal(added.pickup,undefined);
  const conflict=echoRatePages();
  conflict[0].observations[0].lines.at(-1).text='$9,999.99';
  const ambiguous=await rateLayoutIndex(conflict);
  assert.equal(ambiguous.cells.some(cell=>cell.field==='gross'),false);
  assert.equal(applyRateRules(ambiguous,rules,{}).gross,undefined);
});
