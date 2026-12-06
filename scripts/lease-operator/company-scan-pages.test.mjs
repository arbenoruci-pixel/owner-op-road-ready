import assert from 'node:assert/strict';
import test from 'node:test';
import {PDFDocument,PDFName,PDFRawStream,degrees} from 'pdf-lib';
import {buildScanCopy} from '../../app/operator/companyScanPages.js';
// 4 × 6 RGB JPEG. Add a comment byte to distinguish each prepared page.
const jpeg = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAGAAQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AKUAD//Z',
  'base64',
);

function page(number) {
  const bytes = [jpeg.subarray(0, 2), Uint8Array.of(0xff, 0xfe, 0, 3, number), jpeg.subarray(2)];
  return {preview: new File(bytes, 'scan.jpg', {type: 'image/jpeg'}), width: 4, height: 6};
}

async function packet(count){
  const pdf=await PDFDocument.create();
  for(let i=0;i<count;i++){
    const p=pdf.addPage([600+i,780]);
    p.drawText('Keep text '+i);
    p.setRotation(degrees((i%4)*90));
  }
  return new File([await pdf.save()],'Scans.pdf',{type:'application/pdf'});
}
function streams(pdf,index){
  return pdf.getPage(index).node.Contents().asArray().map(ref=>Array.from(pdf.context.lookup(ref,PDFRawStream).contents));
}

test('replaces selected pages of a large packet, keeping all other content streams, order and rotation',async()=>{
  const file=await packet(17);
  const input=await PDFDocument.load(await file.arrayBuffer());
  const edits=new Map([[14,page(15)],[3,page(4)]]);
  const next=await buildScanCopy(file,17,edits);
  assert.equal(next.name,'Scans.pdf');
  const pdf=await PDFDocument.load(await next.arrayBuffer());
  assert.equal(pdf.getPageCount(),17);
  for(let i=0;i<17;i++){
    if(edits.has(i)){
      const obj=pdf.getPage(i).node.Resources().lookup(PDFName.of('XObject'));
      assert.equal(obj.entries().length,1);
      const content=pdf.context.lookup(obj.entries()[0][1],PDFRawStream).contents;
      assert.deepEqual(Buffer.from(content),Buffer.from(await edits.get(i).preview.arrayBuffer()));
    }else{
      assert.deepEqual(streams(pdf,i),streams(input,i));
      assert.deepEqual(pdf.getPage(i).getSize(),input.getPage(i).getSize());
      assert.equal(pdf.getPage(i).getRotation().angle,input.getPage(i).getRotation().angle);
    }
  }
});

test('converts a single photo into a corrected one-page PDF',async()=>{
  const file=new File([jpeg],'Receipt.jpeg',{type:'image/jpeg'});
  const next=await buildScanCopy(file,1,new Map([[0,page(1)]]));
  assert.equal(next.name,'Receipt.pdf');
  assert.equal((await PDFDocument.load(await next.arrayBuffer())).getPageCount(),1);
});

test('refuses incomplete page sets, invalid edits, and missing corrected bytes',async()=>{
  const file=await packet(3);
  await assert.rejects(buildScanCopy(file,2,new Map([[0,page(1)]])),/Page count/);
  for(const key of [-1,1.5,3])await assert.rejects(buildScanCopy(file,3,new Map([[key,page(1)]])),/Page count/);
  await assert.rejects(buildScanCopy(file,3,new Map([[1,{}]])),/Check page 2/);
  await assert.rejects(buildScanCopy(file,3,new Map()),/Page count/);
});
