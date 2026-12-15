import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createRateMailIntake,RATE_PDF_LIMIT} from '../../supabase/functions/_shared/rate-mail-intake.js';
import {runIntakeLearning} from '../../supabase/functions/_shared/intake-learning.js';
import {verifiedRateOriginal} from '../../app/operator/rateMailOriginal.js';

// Synthetic one-page PDFs with valid offsets. No real shipment data.
function pdf(length){
  let s='%PDF-1.7\n';
  const offsets=[];
  const object=value=>{offsets.push(s.length);s+=offsets.length+' 0 obj\n'+value+'\nendobj\n';};
  object('<< /Type /Catalog /Pages 2 0 R >>');
  object('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  object('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>');
  const xref='xref\n0 4\n0000000000 65535 f \n'+offsets.map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+
    'trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n';
  const eof='\n%%EOF\n';
  const at=length-xref.length-10-eof.length;
  const data=s+'%'+' '.repeat(at-s.length-2)+'\n'+xref+String(at).padStart(10,'0')+eof;
  return Buffer.from(data);
}
const metadata=(n)=>({id:'candidate',messageId:'mail',attachmentId:'file',name:'Rate confirmation.pdf',size:n});
const original=(bytes,file)=>({'@odata.type':'#microsoft.graph.fileAttachment',id:file.attachmentId,
  name:file.name,size:file.size,isInline:false,contentType:'application/pdf',contentBytes:bytes.toString('base64')});
function server(raw,copy){
  const calls=[];
  const intake=createRateMailIntake({token:'offline',request:async(url,options)=>{
    assert.equal(options.method,'GET');assert.equal(options.redirect,'error');
    assert.equal(options.headers.Prefer,'IdType="ImmutableId"');
    calls.push(url);
    const path='https://graph.microsoft.com/v1.0/me/messages/mail/attachments/file';
    if(url===path+'/$value')return raw instanceof Response?raw:new Response(raw);
    assert.equal(url,path);
    return copy instanceof Response?copy:Response.json(copy);
  }});
  return {intake,calls};
}
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const headersFor=bytes=>({headers:new Headers({'X-MyLoad-Rate-SHA256':digest(bytes)})});

test('Outlook metadata overhead can be reconciled without changing the PDF or its reported size',async()=>{
  for(const [actual,reported] of [[264088,264474],[333734,334108]]){
    const bytes=pdf(actual),file=metadata(reported);
    const {intake,calls}=server(bytes,original(bytes,file));
    const result=await intake.read(file);
    assert.deepEqual(Buffer.from(result.bytes),bytes);
    assert.equal(result.hash,digest(bytes));assert.equal(file.size,reported);
    assert.equal(calls.length,2);
    assert.equal(await verifiedRateOriginal(new Blob([result.bytes]),file.size,headersFor(bytes)),true);
  }
});

test('scheduled preflight records only verified hashes and gives failed candidates a safe diagnostic',async()=>{
  const bytes=pdf(4096),file=metadata(4450);
  for(const changed of [false,true]){
    const copy=original(bytes,file);
    if(changed)copy.id='another-file';
    const {intake}=server(bytes,copy),saved=[];
    await runIntakeLearning({intake,lease:'lease',adapter:{},call:async(name,args)=>{
      if(name==='rr_firstline_window')return null;
      if(name==='rr_firstline_pending')return [];
      if(name==='rr_rate_preflight_pending')return [file];
      if(name==='rr_rate_preflight_record'){saved.push(args);return true;}
      throw Error('unexpected RPC');
    }});
    assert.deepEqual(saved,[{p_lease:'lease',p_id:'candidate',p_sha:changed?null:digest(bytes),
      p_error:changed?'rate_mail_changed':null}]);
  }
});

test('partial HTTP bodies and invalid PDF trailers never qualify for the size exception',async()=>{
  const bytes=pdf(4096),file=metadata(4500);
  for(const raw of [new Response(bytes,{status:206}),new Response(bytes,{headers:{'content-range':'bytes 0-4095/4500'}}),
    new Response(bytes,{headers:{'content-length':'4500'}}),bytes.subarray(0,-9),
    Buffer.from(bytes.toString().replace(/startxref\n\d+/, 'startxref\n0000000001')),
    Buffer.from('%PDF-1.7\ninvalid\n%%EOF')]){
    const {intake,calls}=server(raw,original(bytes,file));
    await assert.rejects(intake.read(file),/rate_mail_(incomplete|invalid_pdf)/);
    assert.equal(calls.length,1);
  }
});

test('an old complete revision, a changed original or a different attachment must never be silently imported',async()=>{
  const bytes=pdf(99999),file=metadata(100500);
  const altered=Buffer.from(bytes);altered[60000]=0;
  for(const change of [{contentBytes:Buffer.concat([bytes,Buffer.from('revision 2')]).toString('base64')},
    {contentBytes:altered.toString('base64')},{id:'other'},{size:file.size+1},{name:'Another.pdf'},
    {isInline:true},{contentType:'text/html'},{contentBytes:null}]){
    const {intake}=server(bytes,{...original(bytes,file),...change});
    await assert.rejects(intake.read(file),/rate_mail_changed/);
  }
  await assert.rejects(server(bytes,new Response('',{status:429})).intake.read(file),/graph_throttled/);
});

test('both reads are bounded and an exact-size file still uses one provider request',async()=>{
  const bytes=pdf(4096);
  const {intake,calls}=server(bytes,null);
  await assert.rejects(intake.read(metadata(RATE_PDF_LIMIT+1)),/rate_mail_size/);
  await assert.rejects(intake.read({...metadata(4100),messageId:'..'}),/invalid_mail_identity/);
  assert.equal(calls.length,0);
  assert.equal((await intake.read(metadata(4096))).hash,digest(bytes));
  assert.equal(calls.length,1);
  await assert.rejects(intake.read(metadata(4095)),/rate_mail_size/);
  await assert.rejects(server(bytes,new Response('X'.repeat(100000))).intake.read(metadata(4500)),/rate_mail_size/);
});

test('browser requires the verified digest for a mismatch and rejects corrupted bytes',async()=>{
  const bytes=pdf(4096),blob=new Blob([bytes]),headers=headersFor(bytes);
  assert.equal(await verifiedRateOriginal(blob,4096),true);
  assert.equal(await verifiedRateOriginal(blob,4450),false);
  assert.equal(await verifiedRateOriginal(blob,4095,headers),false);
  assert.equal(await verifiedRateOriginal(blob,4450,headers),true);
  bytes[20]^=1;
  assert.equal(await verifiedRateOriginal(new Blob([bytes]),4450,headers),false);
  assert.equal(await verifiedRateOriginal(new Blob([bytes]),4096,headers),false);
  assert.equal(await verifiedRateOriginal(new Blob([]),4450,headers),false);
});
