import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import test from 'node:test';
import {PDFDocument} from 'pdf-lib';
import {normalizeInput} from '../../packages/smart-reader-core/src/input.js';
import {localFreightPages} from '../../lib/reader-ai/localFreightPages.js';

// Next emits this URL as a build asset. Resolve the same worker under Node.
registerHooks({resolve(specifier,context,next) {
  if (specifier.endsWith('/reader-ai/pdfjs-dist/legacy/build/pdf.worker.min.mjs')) {
    return next('pdfjs-dist/legacy/build/pdf.worker.min.mjs',context);
  }
  return next(specifier,context);
}});

async function pdf(lines) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([600,800]);
  lines.forEach((text,i)=>page.drawText(text,{x:30,y:720-32*i,size:14}));
  doc.addPage([600,800]).drawText('BOL NUMBER 999999');
  return new Blob([await doc.save()],{type:'application/pdf'});
}
const image = new Blob([Uint8Array.of(255,216,255,225)],{type:'image/jpeg'});

test('native first page only, with normalized boxes and no OCR',async()=>{
  const file = await pdf(['BILL OF LADING','BOL NUMBER 553311','SHIP FROM TEST FACTORY','SHIP TO TEST DOCK']);
  const pages = await localFreightPages(file,{documentId:'sample'});
  const input = normalizeInput({documentId:'sample',pages});
  assert.equal(input.pages.length,1);
  const [obs] = input.pages[0].observations;
  assert.equal(obs.source,'pdf-text-layer');
  assert.equal(obs.lines.length,4);
  assert.ok(obs.lines.every(line=>line.box && line.confidence===1));
  assert.equal(obs.lines[1].text,'BOL NUMBER 553311');
});

function phone(t,{hang=false}={}) {
  const calls = {canvases:[],closed:0,read:0,terminated:0};
  let started;
  calls.started = new Promise(resolve=>{started=resolve;});
  const mock = (name,value)=>{
    const previous = Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{value,configurable:true});
    t.after(()=>previous ? Object.defineProperty(globalThis,name,previous) : delete globalThis[name]);
  };
  mock('createImageBitmap',async()=>({width:3000,height:4000,close(){calls.closed++;}}));
  mock('document',{createElement(){
    const canvas = {
      getContext:()=>({canvas,fillRect(){},drawImage(){},save(){},restore(){},transform(){},setTransform(){},getTransform(){return {a:1,b:0,c:0,d:1,e:0,f:0};}}),
      toBlob(done) {
        calls.size = [canvas.width,canvas.height];
        done(new Blob(['sample'],{type:'image/png'}));
      }
    };
    calls.canvases.push(canvas);
    return canvas;
  }});
  mock('window',{requestAnimationFrame:setImmediate,cancelAnimationFrame:clearImmediate,Tesseract:{createWorker:async()=>({
    setParameters:async()=>{},terminate:async()=>{calls.terminated++;},
    recognize:async(file,_,output)=>{
      assert.equal(file.type,'image/png');
      assert.equal(output.tsv,true);
      calls.read++;
      started();
      if (hang) return new Promise(()=>{});
      const [w,h] = calls.size;
      return {data:{text:'BOL 112233',tsv:[
        'level\tpage_num\tblock_num\tpar_num\tline_num\tword_num\tleft\ttop\twidth\theight\tconf\ttext',
        '1\t1\t0\t0\t0\t0\t0\t0\t'+w+'\t'+h+'\t-1\t',
        '5\t1\t1\t1\t1\t1\t40\t80\t44\t26\t94\tBOL',
        '5\t1\t1\t1\t1\t2\t90\t80\t84\t26\t96\t112233',
      ].join('\n')}};
    },
  })}});
  return calls;
}

test('photo and image-only PDF each use one bounded phone pass and release pixels',async t=>{
  const blank = await pdf([]);
  const calls = phone(t);
  for (const file of [image,blank]) {
    const pages = await localFreightPages(file);
    const [obs] = normalizeInput({documentId:'sample',pages}).pages[0].observations;
    assert.equal(obs.source,'existing-phone-ocr');
    assert.equal(obs.lines[0].text,'BOL 112233');
    assert.equal(obs.lines[0].confidence,.95);
    assert.equal(obs.lines[0].box.x,40/calls.size[0]);
    assert.ok(Math.max(...calls.size)<=2048);
    assert.ok(calls.size[0]*calls.size[1]<2_805_000);
  }
  assert.equal(calls.read,2);
  assert.equal(calls.closed,1);
  assert.equal(calls.terminated,2);
  assert.ok(calls.canvases.every(canvas=>canvas.width===1 && canvas.height===1));
});

test('unsupported, oversized and cancelled originals never start recognition',async t=>{
  const calls = phone(t);
  assert.deepEqual(await localFreightPages(new Blob(['not an image'],{type:'image/jpeg'})),[]);
  assert.deepEqual(await localFreightPages(new Blob(Array(26).fill(new Blob([new Uint8Array(1024*1024)])))),[]);
  await assert.rejects(localFreightPages(image,{signal:AbortSignal.abort()}),{name:'AbortError'});
  assert.equal(calls.read,0);
});

for (const reason of ['AbortError','TimeoutError']) {
  test(reason+' stops a pending pass and frees its worker',{timeout:3000},async t=>{
    const calls = phone(t,{hang:true});
    const controller = new AbortController();
    const pending = localFreightPages(image,{signal:controller.signal,timeoutMs:500});
    await calls.started;
    if (reason==='AbortError') controller.abort();
    await assert.rejects(pending,{name:reason});
    await new Promise(resolve=>setImmediate(resolve));
    assert.ok(calls.terminated>0);
    assert.equal(calls.closed,1);
  });
}
