import assert from 'node:assert/strict';
import test from 'node:test';
import {suggestPodCorners} from '../../app/operator/podCornerSuggestion.js';

const sheet=[{x:.1,y:.1},{x:.9,y:.1},{x:.9,y:.88},{x:.1,y:.88}];
const frame=[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}];
function page(reason='capture-edges-uncertain', needsReview=true) {
  const fullPhoto=new Blob(['test original']);
  return {result:{displayFile:fullPhoto,metadata:{captureManifest:{
    perspective:{width:800,height:1000},boundary:{needsReview,captureGeometry:reason},
  }}},corners:frame,rotation:0};
}

test('BOL and POD show a padded proposal while the PDF source stays full until accepted', async()=>{
  for (const kind of ['bol','pod']) {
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

test('ready crops, receipts and mismatched capture geometry bypass the model',async()=>{
  for(const [purpose,p] of [
    ['pod',page('pod-confirmed-paper',false)],['maintenance',page()],[null,page()],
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
