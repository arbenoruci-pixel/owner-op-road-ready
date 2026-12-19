import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
import {addLoadSupplement} from '../../app/operator/loadSupplement.js';
import {prepareSupplementPages} from '../../app/operator/pickupBol.js';

const asPdf=bytes=>new File([bytes],'bill.pdf',{type:'application/pdf'});
const photo=type=>new File([Buffer.from(images[type],'base64')],'proof.'+type,{type:'image/'+type});
const images={
  jpeg:'/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAASAAwDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAj/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFgEBAQEAAAAAAAAAAAAAAAAAAAIE/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AqQBTOAA//9k=',
  png:'iVBORw0KGgoAAAANSUhEUgAAAAwAAAASCAIAAADgy6hbAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAGElEQVQokWP4+P8/QcQwqohhNAgY6BsEAGaaece/kDEBAAAAAElFTkSuQmCC',
  webp:'UklGRjYAAABXRUJQVlA4ICoAAADQAgCdASoMABIAPm0qkUWkIqGYBABABsSzgGFAFpIAAP76zmx1pEEAAAA=',
};
async function repeatedPages(){
  const pdf=await PDFDocument.create();
  for(let i=0;i<2;i++){
    const stream=pdf.context.stream(new Uint8Array(1550000));
    pdf.addPage().node.set(pdf.context.obj('Fixture'),pdf.context.register(stream));
  }
  return asPdf(await pdf.save());
}

function server(lost=0){
  const calls=[],saved=new Map();
  return {calls,saved,rpc(name,args){
    assert.equal(name,'rr_add_load_supplement');
    const bytes=Buffer.from(args.p_base64,'base64');
    assert.equal(args.p_sha256,createHash('sha256').update(bytes).digest('hex'));
    calls.push({...args,bytes});
    const key=[args.p_load_id,args.p_category,args.p_sha256].join('/');
    if(!saved.has(key)) saved.set(key,'id-'+saved.size);
    if(calls.length===lost)return {error:{code:'500'}};
    return {data:{id:saved.get(key),category:args.p_category,load_id:args.p_load_id,sha256:args.p_sha256}};
  }};
}

test('lost receipt on second part keeps first receipt, distinct equal pages and exact retry bytes',async()=>{
  const client=server(2),file=await repeatedPages(),progress=[];
  const send=()=>addLoadSupplement(client,'load','document',file,(done,total)=>progress.push([done,total]));
  await assert.rejects(send,/not confirmed/);
  assert.deepEqual(progress,[[1,2]]);
  assert.deepEqual(await send(),['id-0','id-1']);
  assert.deepEqual(client.calls.map(r=>r.p_file_name),['bill-p1.pdf','bill-p2.pdf','bill-p2.pdf']);
  assert.equal(client.saved.size,2);
  assert.equal(client.calls[1].p_sha256,client.calls[2].p_sha256);
  assert.deepEqual(progress.at(-1),[2,2]);
});

test('new selection of the same split PDF has stable digests across clock changes',async t=>{
  t.mock.timers.enable({apis:['Date'],now:1000000000000});
  const file=await repeatedPages();
  const first=await prepareSupplementPages(file);
  t.mock.timers.tick(60000);
  const second=await prepareSupplementPages(asPdf(file));
  assert.equal(first.length,2);
  for(const [i,part] of first.entries())assert.deepEqual(await part.arrayBuffer(),await second[i].arrayBuffer());
});

test('double tap uses one in-flight write, then allows fresh saves with new category or load',async()=>{
  const file=asPdf('%PDF-example'),client=server();
  const upload=(load,kind)=>addLoadSupplement(client,load,kind,file);
  await Promise.all([upload('one','pod'),upload('one','pod')]);
  assert.equal(client.calls.length,1);
  await upload('two','document');
  assert.equal(client.calls.length,2);
  assert.equal(client.calls[1].p_load_id,'two');
  assert.equal(client.calls[1].p_category,'document');
  assert.equal(client.calls[1].bytes.toString(),'%PDF-example');
});

test('photos and return photos keep their original upload path',async()=>{
  const client=server();
  for(const category of ['photo','return_photo']){
    await addLoadSupplement(client,'load',category,photo('jpeg'));
    await assert.rejects(addLoadSupplement(client,'load',category,asPdf('x')),/Choose a photo/);
    assert.equal(client.calls.at(-1).p_category,category);
    assert.equal(client.calls.at(-1).p_base64,images.jpeg);
  }
  assert.equal(client.calls.length,2);
});

test('document images become one PDF plus a photo, conversion failure never starts upload',async t=>{
  const before={Image:globalThis.Image,document:globalThis.document};
  t.after(()=>{for(const [k,v] of Object.entries(before))if(v===undefined)delete globalThis[k];else globalThis[k]=v;});
  let fail=false;
  globalThis.Image=class{naturalWidth=12;naturalHeight=18;set src(_){if(fail)this.onerror();else this.onload();}};
  globalThis.document={createElement:()=>({
    getContext(){return {fillRect(){},drawImage(){}};},
    toBlob(resolve){resolve(photo('jpeg'));},
  })};
  for(const kind of ['pod','document'])for(const format of Object.keys(images)){
    const file=photo(format),client=server(2);
    await assert.rejects(addLoadSupplement(client,'load',kind,file),/not confirmed/);
    assert.deepEqual(await addLoadSupplement(client,'load',kind,file),['id-1']);
    assert.deepEqual(client.calls.map(r=>r.p_category),['photo',kind,kind]);
    assert.equal(client.calls[0].p_base64,images[format]);
    assert.equal(client.calls[1].p_mime,'application/pdf');
    assert.equal(client.calls[1].p_file_name,'proof.pdf');
    assert.equal(client.calls[1].p_sha256,client.calls[2].p_sha256);
    const pdf=await PDFDocument.load(client.calls[1].bytes);
    assert.equal(pdf.getPageCount(),1);
    assert.ok(pdf.getPage(0).getHeight()>pdf.getPage(0).getWidth());
  }
  fail=true;
  const client=server();
  await assert.rejects(addLoadSupplement(client,'load','pod',photo('jpeg')),/could not open/);
  assert.equal(client.calls.length,0);
});
