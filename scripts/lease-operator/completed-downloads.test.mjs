import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {PDFDocument} from 'pdf-lib';
import {completedPODs,loadCompletedFile,buildCompletedPODPacket} from '../../app/operator/completedDownloads.js';

const load={id:'load-fixture',load_number:'7314'};
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const entry=(id,extra={})=>({file:{id,kind:'pod',name:id+'.pdf',original:true,...extra},label:'Delivery '+id});
async function pdfFile(name,count=1){
  const pdf=await PDFDocument.create({updateMetadata:false});
  for(let i=1;i<=count;i++)pdf.addPage([612,792]).drawText(name+' / original page '+i,{x:50,y:700,size:16});
  return new File([await pdf.save()],name+'.pdf',{type:'application/pdf'});
}
async function fixtureClient(sources,{readHook}={}){
  const documents=[],bytes=new Map(),reads=[],filters=[];
  for(const [id,file] of sources){
    const content=Buffer.from(await file.arrayBuffer());
    bytes.set(id,content);
    documents.push({id,kind:'pod',load_id:load.id,is_ready:true,operator_visible:true,load_status:'delivered',
      file_name:file.name,mime_type:file.type,byte_size:content.length,sha256:sha(content),storage_backend:'database',chunk_count:1});
  }
  const client={
    from(table){
      assert.equal(table,'rr_lease_documents');
      const conditions=[];
      return {select(){return this;},eq(key,value){conditions.push([key,value]);return this;},
        neq(key,value){conditions.push([key,'not '+value]);return this;},async maybeSingle(){
          filters.push(conditions);
          return {data:documents.find(doc=>conditions.every(([key,value])=>key==='rr_lease_loads.status'
            ?doc.load_status!==value.slice(4):doc[key]===value))||null};
        }};
    },
    async rpc(name,args){
      assert.equal(name,'rr_lease_download_chunk');
      assert.equal(args.p_index,0);
      reads.push(args.p_document_id);
      await readHook?.(args.p_document_id);
      return {data:bytes.get(args.p_document_id).toString('base64')};
    },
  };
  return {client,documents,bytes,reads,filters};
}

test('download returns every verified original byte and rechecks scope, release visibility and checksum',async()=>{
  const source=await pdfFile('signed-three-page-receipt',3);
  const f=await fixtureClient([['one',source]]);
  for(const kind of ['pod','bol']){
    f.documents[0].kind=kind;
    const result=await loadCompletedFile(f.client,load.id,entry('one',{kind}).file,true);
    assert.equal(result.name,source.name);
    assert.equal(result.type,source.type);
    assert.deepEqual(Buffer.from(await result.arrayBuffer()),f.bytes.get('one'));
    assert.ok(f.filters.at(-1).some(([key,value])=>key==='load_id'&&value===load.id));
    assert.ok(f.filters.at(-1).some(([key,value])=>key==='operator_visible'&&value===true));
    assert.ok(f.filters.at(-1).some(([key,value])=>key==='rr_lease_loads.status'&&value==='not staging'));
  }
  f.documents[0].kind='pod';
  await assert.rejects(loadCompletedFile(f.client,'another-load',entry('one').file,true),/unavailable/);
  f.documents[0].operator_visible=false;
  await assert.rejects(loadCompletedFile(f.client,load.id,entry('one').file,true),/unavailable/);
  f.documents[0].operator_visible=true;f.documents[0].load_status='staging';
  await assert.rejects(loadCompletedFile(f.client,load.id,entry('one').file,true),/unavailable/);
  assert.equal(f.reads.length,2,'ineligible originals never reach the byte reader');
  f.documents[0].load_status='delivered';f.documents[0].sha256='0'.repeat(64);
  await assert.rejects(loadCompletedFile(f.client,load.id,entry('one').file,true),/verification|differs|match/i);
});

test('all PODs preserve stop order, include unassigned filings once and keep missing originals visible',()=>{
  const stops=[{kind:'pickup',number:1},{kind:'delivery',number:1},{kind:'delivery',number:2}];
  const first=entry('first').file,last=entry('last').file,missing=entry('missing',{original:false}).file;
  const files=[[entry('bol',{kind:'bol'}).file],[first],[last,first,missing]];
  const doc=(id,more={})=>({id,load_id:load.id,kind:'pod',is_ready:true,file_name:id+'.pdf',...more});
  const documents=[doc('last'),doc('unassigned'),doc('first'),doc('hidden',{is_ready:false}),
    doc('wrong-load',{load_id:'other'}),doc('bol',{kind:'bol'})];
  const entries=completedPODs(load,stops,files,documents);
  assert.deepEqual(entries.map(x=>[x.file.id,x.label,x.file.original]),[
    ['first','Delivery 1',true],['last','Delivery 2',true],['missing','Delivery 2',false],['unassigned','Stop unassigned',true],
  ]);
});

test('combined POD PDF keeps every page in route order and embeds exact original sources',async()=>{
  const first=await pdfFile('first-delivery',2),second=await pdfFile('second-delivery',3);
  const image=new File([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64')],
    'receiving-photo.png',{type:'image/png'});
  const f=await fixtureClient([['one',first],['two',second],['photo',image]]);
  const entries=[entry('two'),entry('one'),{...entry('photo'),label:'Stop unassigned'}];
  const result=await buildCompletedPODPacket(f.client,load,entries,true);
  assert.equal(result.file.name,'Load-7314-All-PODs.pdf');
  assert.equal(result.documentCount,3);assert.equal(result.pageCount,6);
  assert.deepEqual(f.reads,['two','one','photo']);
  const {getDocument}=await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task=getDocument({data:await result.file.arrayBuffer(),isEvalSupported:false,useSystemFonts:true});
  try{
    const pdf=await task.promise;
    assert.equal(pdf.numPages,6);
    const expected=['second-delivery','second-delivery','second-delivery','first-delivery','first-delivery'];
    for(const [index,name] of expected.entries()){
      const page=await pdf.getPage(index+1);
      const text=(await page.getTextContent()).items.map(item=>item.str).join(' ');
      assert.match(text,new RegExp(name));page.cleanup();
    }
    const attachments=Object.values(await pdf.getAttachments());
    assert.equal(attachments.length,3);
    for(const [index,source] of [second,first,image].entries()){
      const attachment=attachments.find(item=>item.filename===String(index+1).padStart(2,'0')+'-'+source.name);
      assert.ok(attachment,'exact original remains attached');
      assert.deepEqual(attachment.content,new Uint8Array(await source.arrayBuffer()));
    }
  }finally{await task.destroy();}
});

test('interactive fields use saved appearances in the merged copy while keeping the source untouched',async()=>{
  const pdf=await PDFDocument.create({updateMetadata:false});
  const page=pdf.addPage(),form=pdf.getForm(),field=form.createTextField('Receiver');
  field.setText('Fixture receiver signature');field.addToPage(page,{x:40,y:600,width:300,height:40});
  const original=new File([await pdf.save()],'form-receipt.pdf',{type:'application/pdf'});
  const f=await fixtureClient([['one',original]]);
  const result=await buildCompletedPODPacket(f.client,load,[entry('one')],true);
  const combined=await PDFDocument.load(await result.file.arrayBuffer());
  assert.equal(combined.getForm().getFields().length,0);
  const preserved=await PDFDocument.load(await original.arrayBuffer());
  assert.equal(preserved.getForm().getTextField('Receiver').getText(),'Fixture receiver signature');
});

test('unavailable, duplicate, corrupt, unrelated and unreadable PODs never yield a partial packet',async()=>{
  const source=await pdfFile('first',2),bad=new File(['not a PDF'],'damaged.pdf',{type:'application/pdf'});
  const f=await fixtureClient([['one',source],['two',bad]]);
  await assert.rejects(buildCompletedPODPacket(f.client,load,[],true),/No PODs/);
  await assert.rejects(buildCompletedPODPacket(f.client,load,[entry('one'),entry('missing',{original:false})],true),/unavailable/);
  await assert.rejects(buildCompletedPODPacket(f.client,load,[entry('one'),entry('one')],true),/twice/);
  assert.equal(f.reads.length,0);
  await assert.rejects(buildCompletedPODPacket(f.client,load,[entry('one'),entry('two')],true),/Could not combine.*damaged/);
  f.documents[1].load_id='other';
  await assert.rejects(buildCompletedPODPacket(f.client,load,[entry('one'),entry('two')],true),/Could not download/);
  f.documents[1].load_id=load.id;f.documents[1].sha256='0'.repeat(64);
  await assert.rejects(buildCompletedPODPacket(f.client,load,[entry('one'),entry('two')],true),/Could not download/);
});

test('cancelled or stale preparations stop before export and before subsequent originals are requested',async()=>{
  const job=new AbortController();job.abort();
  await assert.rejects(buildCompletedPODPacket(null,load,[],true,{signal:job.signal}),{name:'AbortError'});
  const active=new AbortController();
  const f=await fixtureClient([['one',await pdfFile('one')],['two',await pdfFile('two')]],{readHook:()=>active.abort()});
  await assert.rejects(buildCompletedPODPacket(f.client,load,[entry('one'),entry('two')],true,{signal:active.signal}),{name:'AbortError'});
  assert.deepEqual(f.reads,['one']);
});
