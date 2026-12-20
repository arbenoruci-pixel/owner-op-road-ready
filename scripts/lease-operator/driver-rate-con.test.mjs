import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {currentRateConPdf} from '../../app/operator/driverRateCon.js';
import {loadSavedOriginal} from '../../app/operator/portalData.js';

const original=Buffer.from('%PDF-1.7\nfixture\n%%EOF');
const current={id:'revision-2',load_id:'current-load',kind:'ratecon',is_ready:true,is_current:true,
  file_name:'rate-confirmation.pdf',mime_type:'application/pdf',byte_size:original.length,
  storage_backend:'database',chunk_count:2,sha256:createHash('sha256').update(original).digest('hex')};

test('only the ready current rate PDF from this load can be the shortcut',()=>{
  const excluded=[{load_id:'next-load'},{kind:'pod'},{kind:'bol'},{is_ready:false},
    {is_current:false},{mime_type:'image/jpeg'}].map((fields,i)=>({...current,...fields,id:'excluded-'+i}));
  assert.equal(currentRateConPdf(null,current.load_id),undefined);
  assert.equal(currentRateConPdf(excluded,current.load_id),undefined);
  assert.equal(currentRateConPdf([...excluded,current],current.load_id),current);
  const revised={...current,id:'revision-3'};
  assert.equal(currentRateConPdf([{...current,is_current:false},revised],current.load_id),revised);
});

test('the driver receives the full original and damaged downloads cannot be offered',async()=>{
  const pieces=[original.subarray(0,8),original.subarray(8)];
  const client={rpc:async(name,args)=>{
    assert.equal(name,'rr_lease_download_chunk');
    assert.equal(args.p_document_id,current.id);
    return {data:pieces[args.p_index].toString('base64')};
  }};
  const blob=await loadSavedOriginal(client,current);
  assert.equal(blob.type,'application/pdf');
  assert.deepEqual(Buffer.from(await blob.arrayBuffer()),original);
  pieces[0]=Buffer.alloc(8);
  await assert.rejects(loadSavedOriginal(client,current),/downloaded file differs/);
  pieces[1]=Buffer.alloc(0);
  await assert.rejects(loadSavedOriginal(client,current),/downloaded size differs/);
});

test('the tappable price and Load Details use the same revision and verified save fallback',()=>{
  const source=name=>readFileSync(new URL('../../app/operator/'+name+'.jsx',import.meta.url),'utf8');
  const workspace=source('Step3Workspace'),card=source('TrainingLoadCard'),viewer=source('PilotRateconReview');
  assert.match(workspace,/currentRateConPdf\(docs.value,load.id\)/);
  assert.match(workspace,/ratecon.id\+':'\+ratecon.sha256/);
  assert.match(workspace,/<PilotRateconReview key=\{rateRevision\}.*driverPreview=\{driverPreview\}.*offerOriginal/);
  assert.match(workspace,/renderRatePrice=\{renderRateCon\}/);
  assert.match(workspace,/renderRateCon\(\{label:'Rate Con PDF'\}\)/);
  assert.match(card,/<LoadTripMetrics .*renderRatePrice=\{active && renderRatePrice\}/);
  const metrics=source('LoadTripMetrics');
  assert.doesNotMatch(metrics,/rateShortcut|rateConAction/);
  assert.match(metrics,/renderRatePrice\(\{[^]*?className:css.earnings[^]*?Open Rate Con PDF[^]*?\{amount\}/);
  assert.match(metrics,/className=\{css.detailsLink\} onClick=\{onDetails\}>Load details/);
  assert.match(metrics,/: <button type="button" className=\{css.earnings\} onClick=\{onDetails\}>[^]*?\{amount\}/);
  assert.match(viewer,/aria-label=\{ariaLabel\}[^]*?onClick=\{\(\) => setOpenedDoc\(doc\)\}/);
  assert.match(card,/<summary>Load Details<\/summary>[^]*?\{active && rateConAction\}/);
  assert.ok(viewer.indexOf('driverSharedDocuments(client')<viewer.indexOf('URL.createObjectURL(blob)'));
  assert.ok(viewer.indexOf('URL.createObjectURL(blob)')<viewer.indexOf('await renderer'));
  assert.match(viewer,/href=\{fileUrl\} download=\{doc.file_name/);
  assert.match(viewer,/URL.revokeObjectURL\(originalUrl\)/);
});
