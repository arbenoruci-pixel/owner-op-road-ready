import assert from 'node:assert/strict';
import test from 'node:test';
import {readScannerCaptureMode,rememberScannerCaptureMode,restoredScannerDraft,scannerPageWarnings} from '../../app/operator/scannerReview.js';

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
