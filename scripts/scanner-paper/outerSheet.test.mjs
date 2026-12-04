import test from 'node:test';
import assert from 'node:assert/strict';
import {closeBoundaryPlane, isPaperQuad, padPaperQuad} from './paperQuality.js';
import {detectOuterSheet} from './outerSheet.js';

const analyze = image => detectOuterSheet(image,{isPaperQuad,closePlane:closeBoundaryPlane});
const cross = (a,b,p) => (b.x-a.x)*(p.y-a.y)-(b.y-a.y)*(p.x-a.x);
const quad = [[.14,.10],[.84,.14],[.90,.88],[.075,.86]].map(([x,y])=>({x,y}));

function form({surround=[30,76,148], sheet=[228,224,205], pattern='text', backgroundOnly=false, silhouette=quad}={}) {
  const width=287, height=371, data=new Uint8ClampedArray(width*height*4);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const p={x:x/(width-1),y:y/(height-1)},noise=((x*11+y*7+x*y)%29)/29;
    const inside=!backgroundOnly && (silhouette==='ellipse'
      ? ((p.x-.5)/.44)**2+((p.y-.5)/.44)**2<1
      : silhouette.every((a,i)=>cross(a,silhouette[(i+1)%4],p)>=0));
    const tone=inside ? sheet : surround;
    const shade=inside ? .77+.22*p.x : .65+.27*noise;
    let rgb=tone.map(v=>v*shade);
    if(inside&&p.x>.20&&p.x<.78&&p.y>.185&&p.y<.82) {
      if(pattern==='text' && y%18<3 && x%28<7+3*(Math.floor(x/28)%4))rgb=[42,37,34];
      if(pattern==='solid' && y%18<3)rgb=[42,37,34];
      if(pattern==='weave' && x%9<3 && y%8<2)rgb=[73,71,68];
      if(pattern==='checker' && ((x>>2)+(y>>2))%2)rgb=[73,71,68];
      if(pattern==='grain' && ((x*7+y*11)%23===0))rgb=[106,101,99];
      if(pattern==='single logo' && p.x>.4 && p.x<.58 && p.y>.4 && p.y<.51)rgb=[40,35,34];
    }
    data.set([...rgb,255],(y*width+x)*4);
  }
  return {width,height,data};
}

test('printed paper on differently colored textured surfaces encloses the full outlined form',()=>{
  for(const surround of [[24,99,165],[28,117,66],[120,37,108],[164,72,30]]){
    const image=form({surround}), original=image.data.slice(), d=analyze(image);
    assert.ok(d?.found,'find paper on '+surround);
    assert.ok(isPaperQuad(d.corners,image.width,image.height));
    const padded=padPaperQuad(d.corners);
    for(const point of quad)assert.ok(padded.every((a,i)=>cross(a,padded[(i+1)%4],point)>-1e-6),'keep all four source corners');
    assert.ok(d.metrics.exteriorSupport.every(n=>n>=.55));
    assert.equal(d.outerSheet.leftByRow.length,d.outerSheet.height);
    assert.equal(d.outerSheet.topByColumn.length,d.outerSheet.width);
    assert.deepEqual(image.data,original);
  }
});

test('abstain on blank paper, plain surfaces, scattered grain, single mark and long stripes',()=>{
  for(const pattern of ['blank','grain','solid','single logo','weave','checker'])assert.equal(analyze(form({pattern})),null,pattern);
  assert.equal(analyze(form({backgroundOnly:true})),null);
});

test('abstain when paper/background colors cannot be distinguished or candidate is transparent',()=>{
  assert.equal(analyze(form({surround:[170,170,166]})),null);
  const image=form();
  for(let i=3;i<image.data.length;i+=4)image.data[i]=0;
  assert.equal(analyze(image),null);
});

test('a printed circle, incomplete sheet, or strongly acute sheet cannot pass by its bounding rectangle',()=>{
  assert.equal(analyze(form({silhouette:'ellipse'})),null);
  for(const vertices of [
    [[-.2,.1],[.85,.1],[.85,.86],[-.2,.86]],
    [[.04,.12],[.45,.12],[.97,.87],[.04,.87]]
  ]) {
    const silhouette=vertices.map(([x,y])=>({x,y}));
    assert.equal(analyze(form({silhouette})),null);
  }
});

test('missing, empty and degenerate frames abstain before measuring colors',()=>{
  for(const image of [undefined,{}, {width:1,height:200,data:new Uint8Array(800)},
    {width:300,height:300,data:new Uint8Array(0)}]) assert.equal(analyze(image),null);
});
