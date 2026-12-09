import test from 'node:test';
import assert from 'node:assert/strict';
import {PDFDocument,StandardFonts} from 'pdf-lib';
import {readCompanyRateFiles} from '../../app/operator/companyRatePacket.js';
import {tqlRatePages,tqlCdiPages} from './tql-rate-fixture.mjs';

async function sourceFile(pages,name){
  const pdf=await PDFDocument.create({updateMetadata:false});
  const font=await pdf.embedFont(StandardFonts.Helvetica);
  for(const page of pages){
    const sheet=pdf.addPage([612,792]);
    for(const [i,line] of page.observations[0].lines.entries()){
      const {text,box}=line;
      const size=box?Math.min(11,box.width*612/font.widthOfTextAtSize(text,1)):11;
      sheet.drawText(text,{x:box?box.x*612:40,y:box?(1-box.y)*792-size:750-i*18,size,font});
    }
  }
  return new File([await pdf.save()],name,{type:'application/pdf'});
}
const originals=async()=>[
  await sourceFile(tqlRatePages(),'carrier-rate.pdf'),
  await sourceFile(tqlCdiPages(),'driver-instructions.pdf'),
];

test('one file remains the exact original and can be a partial TQL document',async()=>{
  for(const file of await originals()){
    const result=await readCompanyRateFiles([file]);
    assert.equal(result.file,file);
    assert.deepEqual(result.sourceNames,[file.name]);
    assert.equal(result.reading.identifiedRate,true);
    assert.equal(result.reading.loadNumber,'78123456');
    assert.deepEqual(new Uint8Array(await result.file.arrayBuffer()),new Uint8Array(await file.arrayBuffer()));
  }
});

test('TQL pair combines in either selected order, preserves all pages and embeds both original files',async()=>{
  const sources=await originals();
  const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
  for(const files of [sources,[...sources].reverse()]){
    const result=await readCompanyRateFiles(files);
    assert.deepEqual(result.sourceNames,files.map(file=>file.name));
    assert.equal(result.reading.loadNumber,'78123456');
    assert.equal(result.reading.gross,'1450.00');
    assert.equal(result.reading.invalidDocument,false);
    assert.equal(result.reading.deliveryAt,'');
    assert.match(result.reading.deliveryWindow,/NEED TO SET/);
    assert.ok(result.reading.pickup&&result.reading.delivery);
    const task=getDocument({data:await result.file.arrayBuffer(),isEvalSupported:false,useSystemFonts:true});
    try{
      const pdf=await task.promise;
      assert.equal(pdf.numPages,result.pages.length);
      const embedded=Object.values(await pdf.getAttachments());
      assert.equal(embedded.length,2);
      for(const [i,file] of files.entries()){
        const original=embedded.find(attachment=>attachment.filename===String(i+1).padStart(2,'0')+'-'+file.name);
        assert.ok(original,'original filename is retained');
        assert.deepEqual(original.content,new Uint8Array(await file.arrayBuffer()));
      }
      const first=await pdf.getPage(1);
      const firstText=(await first.getTextContent()).items.map(item=>item.str).join(' ');
      assert.match(firstText,files[0].name.startsWith('carrier')?/RATE CONFIRMATION/i:/DRIVER\s*\/\s*CARRIER INFORMATION SHEET/i);
      first.cleanup();
    }finally{await task.destroy();}
  }
});

test('mismatched loads and duplicate documents never become an assignable packet',async()=>{
  const [rate,cdi]=await originals();
  const other=await sourceFile(tqlCdiPages({po:'78129999'}),'other-driver-instructions.pdf');
  await assert.rejects(readCompanyRateFiles([rate,other]),/different TQL PO/);
  await assert.rejects(readCompanyRateFiles([rate,rate]),/duplicate or revised/);
  await assert.rejects(readCompanyRateFiles([cdi,cdi]),/duplicate or revised/);
  const unrelated=await sourceFile([{observations:[{lines:[{text:'RATE CONFIRMATION'},{text:'Broker: Fixture Brokerage'},{text:'Load # 78123456'}]}]}],'unrelated.pdf');
  await assert.rejects(readCompanyRateFiles([rate,unrelated]),/could not be matched/);
});

test('file count, size and cancellation gates run before any packet is created',async()=>{
  await assert.rejects(readCompanyRateFiles([]),/Choose one PDF/);
  await assert.rejects(readCompanyRateFiles([{},{},{}]),/Choose one PDF/);
  await assert.rejects(readCompanyRateFiles([{size:12582913}]),/12 MB/);
  await assert.rejects(readCompanyRateFiles([new File(['%PDF-1.7'],'truncated.pdf')]),/incomplete/);
  const job=new AbortController();job.abort();
  await assert.rejects(readCompanyRateFiles([],{signal:job.signal}),{name:'AbortError'});
});
