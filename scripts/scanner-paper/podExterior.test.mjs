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

test('follow a bowed paper edge while protecting a matching stamp on the rim',()=>{
  const {image,outline}=setup();
  const {leftByRow,rightByRow,topByColumn}=outline;
  const pixel=(x,y)=>4*(y*size+x);
  const top=x=>20+Math.round(16*Math.sin(Math.PI*(x-20)/79));
  // Two raised corners give the empty space between them a misleading row span.
  for(let y=20;y<38;y++) {
    leftByRow[y]=n;
    rightByRow[y]=-1;
  }
  for(let x=20;x<100;x++) {
    const edge=top(x);
    topByColumn[x]=edge;
    for(let y=20;y<edge;y++) for(let dy=0;dy<2;dy++) for(let dx=0;dx<2;dx++) {
      image.data.set([...background,255],pixel(2*x+dx,2*y+dy));
    }
    for(let y=edge;y<38;y++) {
      leftByRow[y]=Math.min(leftByRow[y],x);
      rightByRow[y]=Math.max(rightByRow[y],x);
    }
  }
  // Touching the true rim makes hue or connectivity alone unsafe for this mark.
  for(let x=50;x<65;x++) for(let y=top(x)*2;y<top(x)*2+8;y++) {
    image.data.set([...background,255],pixel(2*x,y));
  }
  const result=cleanPodExterior(image,outline);
  const rgb=(x,y)=>[...result.data.slice(pixel(x,y),pixel(x,y)+3)];
  assert.deepEqual(rgb(110,48),[255,255,255]);
  for(let x=50;x<65;x++) assert.deepEqual(rgb(2*x,top(x)*2),background);
});

test('different fabric tones form one white surface while attached dark and blue tabs keep their ink', () => {
  const {image, outline} = setup();
  const offset = (x, y) => 4 * (y * size + x);
  function fill(x0, y0, x1, y1, rgb) {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) image.data.set([...rgb, 255], offset(x, y));
  }
  fill(45, 5, 185, 13, [28, 19, 26]);
  fill(90, 13, 106, 24, [135, 114, 127]);
  fill(75, 25, 87, 42, [17, 43, 140]);
  fill(118, 27, 132, 42, [24, 24, 24]);
  // ImageData exposes width and height via prototype getters in the browser.
  const nativeShape = Object.assign(Object.create({get width() { return size; }, get height() { return size; }}), {data: image.data});
  const {data, width, height} = cleanPodExterior(nativeShape, outline);
  assert.equal(width, size);
  assert.equal(height, size);
  for (const [x0, y0, x1, y1] of [[45,5,185,13], [94,13,106,24]]) {
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
      assert.deepEqual([...data.slice(offset(x, y), offset(x, y) + 3)], [255, 255, 255]);
    }
  }
  for (const [x0, y0, x1] of [[75, 25, 87], [118, 27, 132]]) {
    for (let y = y0; y < 42; y++) for (let x = x0; x < x1; x++) {
      const i = offset(x, y);
      assert.deepEqual(data.slice(i, i + 3), image.data.slice(i, i + 3));
    }
  }
});

test('a warm side margin and red form caption survive an inward gap in both traced axes', () => {
  const {image, outline} = setup();
  for (let y = 64; y < 86; y++) outline.leftByRow[y] = 37;
  // The detector missed this entire warm, shadowed paper strip in both axes.
  for (let x = 20; x < 37; x++) outline.bottomByColumn[x] = 63;
  for (let y = 128; y < 172; y++) for (let x = 40; x < 74; x++) {
    const redCaption = y % 8 < 3 && x % 6 < 3;
    image.data.set(redCaption ? [140,45,53,255] : [166,146,99,255], 4*(y*size+x));
  }
  const {data} = cleanPodExterior(image, outline);
  for (let y = 128; y < 172; y++) {
    const from = 4*(y*size+40), to = 4*(y*size+74);
    assert.deepEqual(data.subarray(from,to), image.data.subarray(from,to));
  }
});

test('keep footer fine print where the traced sheet edge cuts inward near its bottom', () => {
  const {image, outline} = setup();
  // A warm shadow across the lower-left footer breaks both contour projections.
  for (let y = 82; y < 100; y++) outline.leftByRow[y] = 68;
  for (let x = 20; x < 68; x++) outline.bottomByColumn[x] = 81;
  for (let y = 164; y < 200; y++) for (let x = 40; x < 136; x++) {
    const i = 4 * (y * size + x);
    image.data.set([151, 121, 111, 255], i);
    if (y >= 188 && y < 197 && x >= 64 && x < 124 && (y % 5 === 0 || x % 6 === 0)) {
      image.data.set([39, 30, 29, 255], i); // Fine horizontal and vertical printed strokes.
    }
  }
  const {data} = cleanPodExterior(image, outline);
  for (let y = 188; y < 197; y++) {
    const start = 4 * (y * size + 64), end = 4 * (y * size + 124);
    assert.deepEqual(data.subarray(start, end), image.data.subarray(start, end));
  }
});
