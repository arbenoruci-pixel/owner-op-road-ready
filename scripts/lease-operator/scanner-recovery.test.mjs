import assert from 'node:assert/strict';
import test from 'node:test';
import {readScannerCaptureMode,rememberScannerCaptureMode,restoredScannerDraft,scannerIntake,scannerPageWarnings} from '../../app/operator/scannerReview.js';

test('capture preference survives reopening and denied preference storage stays usable',()=>{
  const values=new Map(),storage={getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)};
  assert.equal(readScannerCaptureMode(storage),'auto');
  rememberScannerCaptureMode('manual',storage);
  assert.equal(readScannerCaptureMode(storage),'manual');
  assert.equal(rememberScannerCaptureMode('invalid',storage),'auto');
  assert.equal(readScannerCaptureMode(storage),'auto');
  const unavailable={getItem(){throw Error('blocked');},setItem(){throw Error('quota');}};
  assert.equal(readScannerCaptureMode(unavailable),'auto');
  assert.equal(rememberScannerCaptureMode('manual',unavailable),'manual');
});

test('scan recovery retains originals, edits, page order and exact pending upload bytes/id',async()=>{
  const original=new File(['original pixels'],'page.jpg',{type:'image/jpeg'});
  const preview=new File(['edited pixels'],'page-cropped.jpg',{type:'image/jpeg'});
  const pdf=new File(['exact rendered pdf'],'BOL.pdf',{type:'application/pdf'});
  const pages=[{original,preview,corners:[{x:.1,y:.2}],rotation:90,issue:'Check small print'}];
  const value={pages,waiting:[original],selected:99,replaceIndex:0,
    uploadBatch:{kind:'bol',parts:[{id:'durable-request',file:pdf,count:1}]}};
  const recovered=restoredScannerDraft(value);
  assert.equal(recovered.pages[0].original,original);
  assert.equal(recovered.pages[0].preview,preview);
  assert.deepEqual(recovered.pages[0].corners,pages[0].corners);
  assert.equal(recovered.pages[0].rotation,90);
  assert.equal(recovered.selected,0);
  assert.equal(recovered.replaceIndex,0);
  assert.equal(recovered.failedIndex,0);
  assert.equal(recovered.uploadBatch.parts[0].id,'durable-request');
  assert.equal(await recovered.uploadBatch.parts[0].file.text(),'exact rendered pdf');
});

test('a damaged original or upload recovery copy cannot silently remove pages',()=>{
  const file=new File(['page'],'page.jpg',{type:'image/jpeg'});
  assert.throws(()=>restoredScannerDraft({pages:[{original:file,preview:file},{original:null,preview:file}],waiting:[]}),/fully recovered/);
  assert.throws(()=>restoredScannerDraft({pages:[{original:file,preview:file}],waiting:[new Blob([])]}),/fully recovered/);
  assert.throws(()=>restoredScannerDraft({pages:[{original:file,preview:file}],waiting:[],uploadBatch:{parts:[{id:'old',file:null,count:1}]}}),/saved upload needs review/);
  assert.throws(()=>restoredScannerDraft({pages:[{original:file,preview:file}]}),/fully recovered/);
  assert.equal(restoredScannerDraft(null),null);
});

test('page guidance reflects measured uncertainty without asserting signature verification',()=>{
  assert.deepEqual(scannerPageWarnings({}),[]);
  const warnings=scannerPageWarnings({partialPage:true,smallPrintReview:true,issue:'Low resolution — move closer'});
  assert.equal(warnings.length,3);
  assert.match(warnings[0],/four corners/);
  assert.match(warnings[1],/small print/);
  assert.match(warnings[2],/Low resolution/);
  assert.equal(warnings.some(message=>/signature verified|readable confirmed/i.test(message)),false);
});

test('a failed retake keeps its page and retries exactly one photo before overflow, including after recovery',()=>{
  const photo=i=>new File([String(i)],i+'.jpg',{type:'image/jpeg'});
  const replacement=photo('replacement'),overflow=[photo('next'),photo('last')];
  for(const [count,limit] of [[1,8],[8,8],[30,30]]){
    const pages=Array.from({length:count},(_,i)=>({original:photo(i),preview:photo(i)}));
    const options={pages,waiting:count===1?[]:overflow,selected:count-1,failedIndex:null,
      replaceIndex:count-1,importing:false,continuousPod:limit===30,pageLimit:limit,maxBytes:1024};
    const first=scannerIntake([replacement],options);
    assert.deepEqual(first.batch,[replacement]);
    assert.deepEqual(first.pending,[replacement,...options.waiting]);
    assert.deepEqual(first.remaining,options.waiting);
    const restored=restoredScannerDraft({...options,waiting:first.pending,failedIndex:0});
    assert.equal(restored.replaceIndex,count-1);
    const retry=scannerIntake(restored.waiting,{...options,...restored});
    assert.deepEqual(retry,first);
    assert.equal(restored.pages.length,count);
    assert.equal(restored.pages[count-1].original,pages[count-1].original);
    // Reopening a camera before a photo was captured must not consume overflow.
    assert.equal(restoredScannerDraft(options).replaceIndex,null);
  }
});

test('ordinary scanner imports still append only the pages that fit and retain the remaining order',()=>{
  const files=[new Blob(['a']),new Blob(['b']),new Blob(['c'])];
  for(const continuousPod of [true,false]){
    const options={pages:[{original:new Blob(['x'])}],waiting:[],failedIndex:null,replaceIndex:null,
      importing:true,continuousPod,pageLimit:continuousPod?30:2,maxBytes:2};
    const plan=scannerIntake(files,options);
    assert.deepEqual(plan.batch,[files[0]]);
    assert.deepEqual(plan.pending,files);
    assert.deepEqual(plan.remaining,files.slice(1));
  }
});
