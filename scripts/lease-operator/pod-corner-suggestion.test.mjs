import assert from 'node:assert/strict';
import test from 'node:test';
import {readCapturedBoundary, reviewedDocCorners, reviewPhotoContour, suggestPodCorners} from '../../app/operator/podCornerSuggestion.js';

const sheet=[{x:.1,y:.1},{x:.9,y:.1},{x:.9,y:.88},{x:.1,y:.88}];
const frame=[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}];
test('shutter checks the saved exposure even between live updates, and protects uncertain or mismatched pages', async () => {
  const file = {name:'camera.jpg', size:16384, type:'image/jpeg', lastModified:457};
  const image = {width:700, height:900};
  const candidate = {corners:sheet};
  const shown = reviewedDocCorners(candidate,image.width,image.height);
  const capture = {version:1, file:{...file}, ...image, livePageCorners:shown};
  const fresh = async (metadata, geometric, model) =>
    readCapturedBoundary(file, metadata, image, () => geometric, async () => model);
  for (const livePageCorners of [shown, null]) {
    let called = false;
    const result = await readCapturedBoundary(file, {...capture, livePageCorners}, image,
      () => sheet, () => {called=true;});
    assert.deepEqual(result.confirmed,shown);
    assert.equal(called,false,'strong document perimeter works without model');
  }
  assert.deepEqual((await fresh(capture,null,candidate)).confirmed,shown);
  assert.equal((await fresh(capture,null,null)).confirmed,undefined,'previous page alone can never crop');
  const unseen = {...capture,livePageCorners:null};
  assert.deepEqual(await fresh(unseen,null,candidate),{suggested:shown});
  const moved = {...capture,livePageCorners:shown.map(p=>({...p,x:p.x+.06}))};
  assert.deepEqual(await fresh(moved,sheet,candidate),{confirmed:shown},'two independent measurements on the saved JPEG');
  assert.deepEqual(await fresh(moved,null,candidate),{suggested:shown},'uncorroborated new outline is only an editor suggestion');
  for (const details of [
    {...capture,file:{...file,lastModified:456}}, {...capture,width:image.height,height:image.width},
  ]) assert.deepEqual(await fresh(details,sheet,candidate),{});
});
function page(reason='capture-edges-uncertain', needsReview=true) {
  const fullPhoto=new Blob(['test original']);
  return {result:{displayFile:fullPhoto,metadata:{captureManifest:{
    perspective:{width:800,height:1000},boundary:{needsReview,captureGeometry:reason},
  }}},corners:frame,rotation:0};
}

test('BOL, POD and maintenance receipts show a padded proposal while the PDF source stays full until accepted', async()=>{
  for (const kind of ['bol','pod','maintenance']) {
    const before=page();
    const fullPhoto=before.result.displayFile;
    const after=await suggestPodCorners(before,kind,async file=>{
      assert.equal(file,fullPhoto);return {corners:sheet, confidence:.99};
    });
    const {boundary}=after.result.metadata.captureManifest;
    assert.equal(boundary.captureGeometry,'docaligner-review');
    assert.equal(boundary.needsReview,true);
    assert.ok(boundary.suggestedCorners[0].x < sheet[0].x);
    assert.ok(boundary.suggestedCorners[2].y > sheet[2].y);
    assert.equal(after.result.displayFile,fullPhoto);
    assert.deepEqual(after.corners,frame);
  }
});

test('ready crops, unspecified purposes and mismatched capture geometry bypass the model',async()=>{
  for(const [purpose,p] of [
    ['pod',page('pod-confirmed-paper',false)],['maintenance',page('live-page-confirmed',false)],[null,page()],
    ['bol',page('capture-file-mismatch')],['pod',page('capture-orientation-mismatch')],
  ]) {
    let calls=0;
    const result=await suggestPodCorners(p,purpose,async()=>{calls++;return {corners:sheet, confidence:.99};});
    assert.equal(calls,0);assert.equal(result,p);
  }
});

test('failure and implausible corners preserve any existing manually reviewable proposal',async()=>{
  for(const predict of [
    async()=>null, async()=>{throw Error('offline');},
    ...[sheet.slice(1),[sheet[0],sheet[2],sheet[1],sheet[3]],sheet.toReversed(),
      [{x:NaN,y:.2},...sheet.slice(1)],sheet.map(p=>({x:p.x/4,y:p.y/4}))]
      .map(corners=>async()=>({corners,confidence:.99})),
  ]) {
    const p=page();
    const prior=p.result.metadata.captureManifest.boundary;
    prior.suggestedCorners=frame;
    await suggestPodCorners(p,'pod',predict);
    assert.equal(p.result.metadata.captureManifest.boundary,prior);
    assert.deepEqual(prior.suggestedCorners,frame);
  }
});

test('a diagonal sheet with a clipped tip stays a full exposure with an editable suggestion',async()=>{
  const contour={clipped:true,corners:[
    {x:.53,y:.12},{x:.98,y:.37},{x:.5,y:.87},{x:0,y:.52},
  ]};
  const image={width:633,height:844};
  const file={name:'example.jpg',size:89543,type:'image/jpeg',lastModified:576};
  const proposal=reviewedDocCorners(contour,image.width,image.height);
  assert.ok(proposal);
  const capture={version:1,file:{...file},...image,livePageCorners:proposal};
  const unexpected=()=>assert.fail('measured partial page must take precedence over a model');
  assert.deepEqual(await readCapturedBoundary(file,capture,image,()=>contour,unexpected),
    {suggested:proposal,clipped:true});
  const imported=reviewPhotoContour(image,{corners:sheet,review:false,reason:'pod-confirmed-paper'},contour);
  assert.deepEqual(imported,{corners:frame,suggestedCorners:proposal,review:true,reason:'partial-page-review'});
  for(const purpose of ['bol','pod']) {
    const p=page(imported.reason), original=p.result.displayFile;
    p.result.metadata.captureManifest.boundary.suggestedCorners=proposal;
    assert.equal((await suggestPodCorners(p,purpose,unexpected)).result.displayFile,original);
    assert.deepEqual(p.corners,frame);
  }
  const complete={corners:sheet};
  const ready={corners:sheet,review:false,reason:'pod-confirmed-paper'};
  assert.equal(reviewPhotoContour(image,ready,complete),ready);
  const unrelated=reviewPhotoContour(image,{corners:frame,review:false},complete);
  assert.equal(unrelated.reason,'paper-contour-review');
  assert.deepEqual(unrelated.corners,frame);
});
