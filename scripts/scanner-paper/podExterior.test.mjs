import test from 'node:test';
import assert from 'node:assert/strict';
import {cleanPodExterior} from '../../app/operator/podExterior.js';

const n=120, size=240, ink=[76,36,102], background=[170,45,124], paper=[220,217,210];
function setup(wall=background) {
  const image={width:size,height:size,data:new Uint8ClampedArray(size*size*4)};
  const bounds=()=>[new Int16Array(n).fill(n),new Int16Array(n).fill(-1)];
  const [leftByRow,rightByRow]=bounds(),[topByColumn,bottomByColumn]=bounds();
  function rect(x0,y0,x1,y1, rgb) {
    for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++)image.data.set([...rgb,255],4*(y*size+x));
  }
  rect(0,0,size,size,wall);
  for(let i=20;i<100;i++)leftByRow[i]=topByColumn[i]=20,rightByRow[i]=bottomByColumn[i]=99;
  rect(40,40,200,200,paper);
  rect(50,45,120,56,background);  // Stamp matching the cloth color on the sheet.
  rect(52,145,185,147,ink);
  rect(20,90,40,118,paper);       // A pale corner protruding beyond the fitted sheet.
  rect(20,95,22,114,ink);
  rect(3,4,31,33,paper);          // A separate scrap on the desk.
  rect(12,12,23,23,background);   // An isolated mark on that scrap matching the cloth.
  const sum=paper.reduce((a,b)=>a+b,0);
  const outline={sourceWidth:size,sourceHeight:size,width:n,height:n,
    leftByRow,rightByRow,topByColumn,bottomByColumn,paperR:paper[0]/sum,paperG:paper[1]/sum,threshold:.04};
  return {image,outline};
}

test('clean only connected exterior color, preserving the original and all ink',()=>{
  const {image,outline}=setup(), before=image.data.slice();
  const result=cleanPodExterior(image,outline);
  assert.notEqual(result,image);
  const at=(source,x,y)=>[...source.data.slice(4*(y*size+x),4*(y*size+x)+3)];
  assert.deepEqual(at(result,4,90),[255,255,255]);
  assert.deepEqual(at(result,37,70),background,'protect uncertain few pixels by the paper edge');
  for(const [x0,y0,x1,y1] of [[40,40,200,200],[20,90,40,118],[3,4,31,33]]) {
    for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++)assert.deepEqual(at(result,x,y),at(image,x,y));
  }
  assert.deepEqual(image.data,before);
});

test('ambiguous backdrop and missing or wrong-capture outline keep original pixels',()=>{
  const {image,outline}=setup([189,192,194]);
  assert.equal(cleanPodExterior(image,outline),image);
  assert.equal(cleanPodExterior(image,null),image);
  assert.equal(cleanPodExterior(image,{...outline,sourceWidth:size+1}),image);
});
