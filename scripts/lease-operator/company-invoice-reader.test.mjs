import test from 'node:test';
import assert from 'node:assert/strict';
import {PDFDocument} from 'pdf-lib';
import {invoiceReading,readInvoiceDocument} from '../../app/operator/companyInvoiceReader.js';

const page=(text,source='pdf',confidence=100)=>({source,lines:text.split('\n').map(text=>({text,confidence}))});
const rate=(...pages)=>invoiceReading(pages.map(p=>page(p)),'ratecon',{loadNumber:'R-241'});
const receipt=(...pages)=>invoiceReading(pages.map(p=>page(p)),'lumper');
async function pdfFile(...pages) {
  const pdf=await PDFDocument.create();
  for(const lines of pages) {
    const sheet=pdf.addPage([612,792]);
    for(const [i,line] of lines.entries()) {
      const [label,amount]=line.split('|');
      sheet.drawText(label,{x:42,y:750-i*21,size:12});
      if (amount) sheet.drawText(amount,{x:425,y:750-i*21,size:12});
    }
  }
  return new File([await pdf.save()],'fixture.pdf',{type:'application/pdf'});
}

test('real PDF coordinates, non-first page, same total repeated and unrelated fees',async()=>{
  const file=await pdfFile(['Carrier Rate Confirmation','Load # R-241','Customer Rate $4,200.00','Detention $50/hour'],
    ['Fuel Surcharge|$200.00','Line Haul|$3,700.00','Total Carrier Pay|$3,900.00','Total|USD 3900.00'],
    ['Please attach the lumper receipt with your invoice.']);
  assert.deepEqual(await readInvoiceDocument(file,'ratecon',{loadNumber:'R-241'}),{
    cents:390000,label:'Total Carrier Pay',page:2,source:'pdf',reason:'',lumperIncluded:false,loadMismatch:false,receiptReference:null,
  });
  assert.equal((await readInvoiceDocument(file,'ratecon',{loadNumber:'R-248'})).loadMismatch,true);
});

test('electronic payment includes convenience fee and is independent of balance due',async()=>{
  const file=await pdfFile(['RECEIPT','Receipt #:|KST261206075322','Amount Due|$137.40','Convenience Fee|$9.75',
    'Electronic Payment|$147.15','Balance Due|$0.00']);
  assert.deepEqual(await readInvoiceDocument(file,'lumper'),{
    cents:14715,label:'Electronic Payment',page:1,source:'pdf',reason:'',lumperIncluded:false,loadMismatch:false,receiptReference:'KST261206075322',
  });
  assert.equal(receipt('Total Add Charges $80.00\nConvenience Fee: $10.00\nBase Charge: $205.00\nTotal Cost: $295.00\nTotal Payments $295.00').cents,29500);
  assert.equal(receipt('Lumper fee $80.00\nTotal paid $90.25').cents,9025);
  assert.equal(receipt('Amount Due $137.40\nConvenience Fee $9.75\nBalance Due $0.00').cents,null);
});

test('rate labels, multiple forms, explicit lumper inclusion and wrapped rows',()=>{
  for (const label of ['Total Rate','Total Carrier Rate','Total Charges','Total Carrier Compensation','Carrier Pay','All-in Rate','Flat Rate','Rate ($)','Total to Carrier']) {
    assert.equal(rate(label+':\n2,800.00 USD').cents,280000,label);
  }
  assert.equal(rate('Total USD 1700.00').cents,170000);
  assert.equal(rate('Total $3,100\nLumper reimbursement: $100.00').lumperIncluded,true);
  assert.equal(rate('Rate includes lumper\nTotal $3,100').lumperIncluded,true);
  assert.equal(rate('Lumper is not included\nPlease include lumper receipts with billing.\nLumper $0.00\nTOTAL $2,800.00').lumperIncluded,false);
  assert.equal(rate('Total Rate:','$100.00').cents,null);
  assert.equal(rate('Rate $2.32\nTotal Freight Charges $2,132.70').cents,213270);
});

test('ambiguous figures and mismatched or mixed documents never prefill a total',()=>{
  for (const row of ['Customer Rate $5550.00','Rate per mile $1.70','Carrier rate: $1.90/mile','Detention $35/hour',
    'Late fee $500','Total: $1,234.567','Total: -$75.25','Total: $0.00','Total $1.234,78','Total $1,450.00 CAD',
    'Subtotal $143.00','Rate $2.50 per mile','Total $2,100 or $2,200','Invoice #1234\nTotal $613.50','Total 3714982']) {
    assert.equal(rate(row).cents,null,row);
  }
  assert.equal(rate('Load No. R-244\nTotal Rate $4,500.00').loadMismatch,true);
  assert.equal(rate('Rate Confirmation for TQL PO # R-245\nTotal Rate $4,500.00').loadMismatch,true);
  assert.equal(rate('Load #R-241\nTotal Rate $4,500.00','Load #R-245\nTotal Rate $4,500.00').cents,null);
  assert.equal(rate('Total Rate $4,500.00','Total Rate $4,250.00').cents,null);
  assert.equal(receipt('Receipt # A-234\nAmount paid $45.12','Receipt # B-232\nAmount paid $45.12').cents,null);
  assert.equal(receipt('Total cost $22.00\nTotal payments $21.00').cents,null);
  assert.equal(receipt('Bill of Lading\nTotal $220.00').cents,null);
});

test('uncertain OCR amount or identifier falls back to the actual document',async()=>{
  const result=invoiceReading([page('Load # R-246\nTotal $4,500.00','ocr',38)],'ratecon',{loadNumber:'R-241'});
  assert.equal(result.cents,null);
  assert.equal(result.loadMismatch,false);
  assert.equal(invoiceReading([page('Receipt # 543214\nAmount paid $215.00','ocr',62)],'lumper').receiptReference,null);
  assert.equal(invoiceReading([page('Amount paid $215.00','ocr',93)],'lumper').cents,21500);
  const c=new AbortController();
  c.abort();
  await assert.rejects(readInvoiceDocument(new Blob(['data']),'ratecon',{signal:c.signal}),{name:'AbortError'});
  assert.equal((await readInvoiceDocument(new Blob(),'ratecon')).cents,null);
});

test('a receipt within a signed POD never borrows a freight total and keeps its real page number',async()=>{
  const file=await pdfFile(['MASTER BILL OF LADING','Delivery receipt','Total $7,840.00'],
    ['RECEIPT','Receipt # KST1234567','Total Paid $147.15','Balance Due $0.00']);
  const reading=await readInvoiceDocument(file,'lumper',{embedded:true});
  assert.equal(reading.cents,14715);
  assert.equal(reading.page,2);
  assert.equal(reading.receiptReference,'KST1234567');
  const unrelated=page('Delivery receipt\nTotal $7,840.00');
  const payment=page('Receipt # KST2345\nElectronic Payment $117.21');
  assert.equal(invoiceReading([unrelated],'lumper',{embedded:true}).cents,null);
  assert.equal(invoiceReading([unrelated,payment,payment],'lumper',{embedded:true}).cents,null);
  assert.equal(rate('Rate $2.45\nper mile').cents,null);
  assert.equal(rate('Lumper charge:\n$123.45\nTotal $1,823.45').lumperIncluded,true);
});

test('photo OCR keeps a faint payment amount out of the draft even with clear labels',async()=>{
  const {terminateWebOcr}=await import('../../scripts/v110383/webOcr.js');
  const old=globalThis.window;
  const photo=confidence=>new File(['fixture'],confidence+'.png',{type:'image/png'});
  globalThis.window={Tesseract:{createWorker:async()=>({
    async setParameters(){},async terminate(){},
    async recognize(file) {
      const rows=['Electronic','Payment','$147.15'].map((word,i)=>[5,1,1,1,1,i+1,100*i,30,90,16,i===2?parseInt(file.name,10):99,word].join('\t'));
      return {data:{text:'Electronic Payment $147.15',confidence:95,tsv:['header',...rows].join('\n')}};
    },
  })}};
  try {
    const good=await readInvoiceDocument(photo(96),'lumper');
    assert.equal(good.cents,14715);
    assert.equal(good.source,'ocr');
    assert.equal((await readInvoiceDocument(photo(62),'lumper')).cents,null);
  } finally {
    await terminateWebOcr();
    if (old===undefined) delete globalThis.window;
    else globalThis.window=old;
  }
});
