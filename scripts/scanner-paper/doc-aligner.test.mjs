import assert from 'node:assert/strict';
import test from 'node:test';
import {prepareInput, decodeHeatmaps, projectPadded} from '../../public/operator/doc-aligner/predict-v1.mjs';

test('LC100 preprocessing stretches the full image and switches RGB to BGR',()=>{
  const image={width:2,height:1,data:Uint8ClampedArray.from([255,0,7,255,0,160,255,255])};
  const data=prepareInput(image);
  assert.equal(data.length,3*256*256);
  assert.ok(Math.abs(data[0]-7/255)<1e-7);
  assert.equal(data[2*256*256],1);
  assert.equal(data[255],1);
  assert.ok(Math.abs(data[256*256+255]-160/255)<1e-7);
  assert.ok(Math.abs(prepareInput(image,.06)[0]-48/255)<1e-7);
});

const side=128, plane=side*side;
function page(){
  const data=new Float32Array(plane*4);
  [[16,8],[98,9],[100,118],[17,120]].forEach(([x,y],i)=>{
    for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++)data[plane*i+(y+dy)*side+x+dx]=.9;
  });
  return {dims:[1,4,side,side],data};
}

test('four localized heatmap islands yield normalized clockwise corners; ambiguous peaks abstain',()=>{
  const map=page(), result=decodeHeatmaps(map);
  assert.deepEqual(result.corners[0],{x:16.5/128,y:8.5/128});
  assert.equal(result.peaks.length,4);
  map.data.fill(0,plane,2*plane);
  assert.equal(decodeHeatmaps(map),null);
  const ambiguous=page();
  for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++)ambiguous.data[(90+dy)*side+80+dx]=.95;
  assert.equal(decodeHeatmaps(ambiguous),null);
});

test('padded rescue rejects low confidence, distant and out-of-frame edges',()=>{
  const padded={confidence:.85,corners:[{x:.052,y:.09},{x:.87,y:.12},{x:.84,y:.86},{x:.09,y:.88}]};
  assert.equal(projectPadded(padded).corners[0].x,0);
  assert.equal(projectPadded({...padded,confidence:.59}),null);
  assert.equal(projectPadded({...padded,corners:padded.corners.map(p=>({x:.1+.8*p.x,y:.1+.8*p.y}))}),null);
  assert.equal(projectPadded({...padded,corners:[{x:.01,y:.11},...padded.corners.slice(1)]}),null);
});
