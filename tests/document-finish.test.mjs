import test from 'node:test';
import assert from 'node:assert/strict';
import {finishDocumentPaper} from '../app/operator/documentFinish.js';

const width=720,height=960;
const offset=(x,y)=>4*(y*width+x);
function sheet(sample){
  const data=new Uint8ClampedArray(width*height*4).fill(255);
  for(let y=0;y<height;y++) for(let x=0;x<width;x++){
    const i=offset(x,y);
    data[i]=data[i+1]=data[i+2]=sample(x,y);
  }
  return {width,height,data};
}

test('faint sharp strokes get darker while gaps, ink color and dimensions survive',()=>{
  const src=sheet((x,y)=>{
    const u=x%16,v=y%28;
    return u<10 && v<15 && (u<2 || u>=8 || v<2 || v===7 || v>=13) ? 176 : 255;
  });
  const pen=offset(356,510);
  src.data.set([128,155,240,255],pen);
  const {image,soft}=finishDocumentPaper(src);
  assert.equal(soft,false);
  assert.equal(image.width,width);
  assert.equal(image.height,height);
  assert.ok(image.data[offset(320,508)]<176);
  assert.equal(image.data[offset(325,508)],255);
  const [r,g,b,a]=image.data.slice(pen,pen+4);
  assert.ok(b>g && g>r && b>200 && a===255);
});

test('soft focus warns even with uncertain page corners and preserves the full original',()=>{
  const src=sheet((x,y)=>180+36*Math.sin(x*Math.PI/10)+36*Math.cos(y*Math.PI/11));
  const before=src.data.slice();
  const raw=finishDocumentPaper(src,{confirmed:false});
  assert.equal(raw.soft,true);
  assert.deepEqual(raw.image.data,before);
  assert.equal(finishDocumentPaper(src).soft,true);
});

test('blank paper is not mistaken for blurry lettering or darkened',()=>{
  const {image,soft}=finishDocumentPaper(sheet(()=>255));
  assert.equal(soft,false);
  assert.ok(image.data.every(channel=>channel===255));
});
