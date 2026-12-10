import assert from 'node:assert/strict';
import test from 'node:test';
import {PDFDict, PDFDocument, PDFName, PDFRawStream} from 'pdf-lib';
import {prepareReviewedPod, uploadReviewedPod} from '../../app/operator/podUpload.js';
import {buildPodScanPdf} from '../../app/operator/podScanPdf.js';
import {MAX_PHOTO_PAGES, MAX_POD_PHOTO_PAGES, MAX_POD_SOURCE_BYTES, validateSelection} from '../v110328/scanIntake.js';

// 4 × 6 RGB JPEG. Add a comment byte to distinguish each prepared page.
const jpeg = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//2wBDAQ4ODhMREyYVFSZPNS01T09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT09PT0//wAARCAAGAAQDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AKUAD//Z',
  'base64',
);

function page(number) {
  const bytes = [jpeg.subarray(0, 2), Uint8Array.of(0xff, 0xfe, 0, 3, number), jpeg.subarray(2)];
  return {preview: new File(bytes, 'scan.jpg', {type: 'image/jpeg'}), width: 4, height: 6};
}

test('one photographed POD page becomes a PDF with a safe load-specific name', async () => {
  const pdf = await buildPodScanPdf([page(1)], '../DÉMO : 001/ ');
  assert.equal(pdf.type, 'application/pdf');
  assert.match(pdf.name, /^POD-DEMO-001-\d{4}-\d{2}-\d{2}\.pdf$/);
  assert.equal((await PDFDocument.load(await pdf.arrayBuffer())).getPageCount(), 1);
  const unassigned = await buildPodScanPdf([page(1)]);
  assert.match(unassigned.name, /^POD-\d{4}-\d{2}-\d{2}\.pdf$/);
});

test('the PDF embeds every prepared JPEG byte-for-byte in reviewed order', async () => {
  const inReviewOrder = Array.from({length: MAX_POD_PHOTO_PAGES}, (_, i) => page(MAX_POD_PHOTO_PAGES - i));
  const pdf = await buildPodScanPdf(inReviewOrder);
  const doc = await PDFDocument.load(await pdf.arrayBuffer());
  assert.equal(doc.getPageCount(), inReviewOrder.length);
  for (const [i, pdfPage] of doc.getPages().entries()) {
    const objects = pdfPage.node.Resources().lookup(PDFName.of('XObject'), PDFDict);
    const image = objects.lookup(PDFName.of('Im0'), PDFRawStream);
    assert.deepEqual(Buffer.from(image.getContents()), Buffer.from(await inReviewOrder[i].preview.arrayBuffer()));
  }
});

test('empty or over-limit scans cannot become an incomplete POD attachment', async () => {
  await assert.rejects(buildPodScanPdf([]), /Choose between 1 and/);
  const tooMany = Array.from({length: MAX_POD_PHOTO_PAGES + 1}, (_, i) => page(i));
  await assert.rejects(buildPodScanPdf(tooMany), /Choose between 1 and/);
});

test('a lost upload response retries the reviewed PDF and an edited scan builds the corrected pages', async () => {
  const cache = {current:null};
  const pages = [page(1), page(2)];
  const sent = [];
  let builds = 0;
  async function upload(review) {
    return uploadReviewedPod(cache, review, () => {
      builds++;
      return buildPodScanPdf(review, 'FIXTURE');
    }, async pdf => {
      sent.push(pdf);
      if (sent.length === 1) throw Error('Response lost');
      return pdf;
    });
  }
  await assert.rejects(upload(pages), /Response lost/);
  const retried = await upload(pages);
  assert.equal(retried, sent[0]);
  assert.equal(builds, 1);
  assert.equal((await PDFDocument.load(await retried.arrayBuffer())).getPageCount(), 2);

  const edited = await upload(pages.slice(1));
  assert.notEqual(edited, retried);
  assert.equal(builds, 2);
  assert.equal((await PDFDocument.load(await edited.arrayBuffer())).getPageCount(), 1);
});

test('a failed PDF export never sends a partial document', async () => {
  const cache = {current:null};
  let sends = 0;
  await assert.rejects(uploadReviewedPod(cache, [], () => buildPodScanPdf([]), () => { sends++; }));
  assert.equal(cache.current, null);
  assert.equal(sends, 0);
});

test('pickup BOL uses a distinct file name and keeps the scan pages in order', async () => {
  const pdf = await buildPodScanPdf([page(1), page(2)], '0123 · Pickup 2', 'bol');
  assert.match(pdf.name, /^BOL-0123-Pickup-2-\d{4}-\d{2}-\d{2}\.pdf$/);
  assert.equal((await PDFDocument.load(await pdf.arrayBuffer())).getPageCount(), 2);
  assert.ok(pdf.size <= 2900000);
});


test('17 iPhone photos can be selected together and all 17 pages are exported', async () => {
  const limits = {maxPages: MAX_POD_PHOTO_PAGES, maxBytes: MAX_POD_SOURCE_BYTES};
  const originals = Array.from({length:17}, () => ({type:'image/jpeg',size:5*1024*1024}));
  assert.doesNotThrow(() => validateSelection([], originals, limits));
  assert.doesNotThrow(() => validateSelection(originals.slice(0,8), originals.slice(8), limits));
  assert.throws(() => validateSelection([], originals), /Choose up to 8/);
  assert.throws(() => validateSelection([], Array.from({length:31}, () => originals[0]), limits), /Choose up to 30/);
  assert.throws(() => validateSelection([], Array.from({length:30}, () => ({type:'image/jpeg',size:6*1024*1024})), limits), /150 MB/);
  const pdf = await buildPodScanPdf(Array.from({length:17}, (_, i) => page(i+1)), 'TEST-17');
  assert.equal((await PDFDocument.load(await pdf.arrayBuffer())).getPageCount(),17);
  assert.ok(pdf.size <= 3*1024*1024);
});

test('BOL, POD and receipt PDFs keep the native page dimensions when JPEG quality alone fits the PDF budget', async t => {
  const width=3024, height=4032;
  globalThis.Image=class {
    naturalWidth=width;
    naturalHeight=height;
    set src(value) { queueMicrotask(()=>this.onload()); }
  };
  let encodedSize;
  globalThis.document={createElement:()=>({
    getContext:()=>({drawImage(){}}),
    toBlob(done) {
      encodedSize=[this.width,this.height];
      done(new Blob([jpeg],{type:'image/jpeg'}));
    },
  })};
  t.after(()=>{delete globalThis.Image;delete globalThis.document;});
  const preview=new Blob([new Uint8Array(3_200_000)],{type:'image/jpeg'});
  for (const purpose of ['bol','pod','maintenance']) {
    const pdf=await buildPodScanPdf([{width,height,preview}],'FINE-PRINT',purpose);
    const doc=await PDFDocument.load(await pdf.arrayBuffer());
    const objects=doc.getPage(0).node.Resources().lookup(PDFName.of('XObject'),PDFDict);
    const image=objects.lookup(PDFName.of('Im0'),PDFRawStream);
    assert.deepEqual(encodedSize,[width,height]);
    assert.equal(image.dict.lookup(PDFName.of('Height')).asNumber(),height);
    assert.equal(image.dict.lookup(PDFName.of('Width')).asNumber(),width);
  }
});

test('dense 17- and 30-page scans adapt to encoder output, keeping every reviewed page', async t => {
  const width = 1800, height = 2400;
  const originals = new Map();
  t.mock.method(URL, 'createObjectURL', blob => String(originals.get(blob)));
  t.mock.method(URL, 'revokeObjectURL', () => {});
  globalThis.Image = class {
    naturalWidth = width;
    naturalHeight = height;
    set src(value) { this.pageNumber = Number(value); queueMicrotask(() => this.onload()); }
  };
  // Model a dense scan on a device whose JPEG encoder has a quality floor.
  // Even at the old 1200-pixel preset it emits 216,000 bytes per page.
  globalThis.document = {createElement:() => ({
    getContext() { return {drawImage:image => { this.pageNumber = image.pageNumber; }}; },
    toBlob(done, type, quality) {
      const size = Math.ceil(this.width * this.height * Math.max(.20, quality * .28));
      done(new Blob([Uint8Array.of(this.pageNumber), new Uint8Array(size)], {type}));
    },
  })};
  t.after(() => { delete globalThis.Image; delete globalThis.document; });

  for (const count of [17, MAX_POD_PHOTO_PAGES]) {
    const scans = Array.from({length:count}, (_, index) => {
      const preview = new Blob([new Uint8Array(400000)], {type:'image/jpeg'});
      originals.set(preview, count - index);
      return {width, height, preview};
    });
    const pdf = await buildPodScanPdf(scans);
    assert.ok(pdf.size <= 3 * 1024 * 1024);
    const result = await PDFDocument.load(await pdf.arrayBuffer());
    assert.equal(result.getPageCount(), count);
    for (const [index, sheet] of result.getPages().entries()) {
      const objects = sheet.node.Resources().lookup(PDFName.of('XObject'), PDFDict);
      assert.equal(objects.lookup(PDFName.of('Im0'), PDFRawStream).getContents()[0], count - index);
    }
  }
});

test('BOL and maintenance retain their existing eight-page limit', async () => {
  const pages = Array.from({length:9}, (_,i) => page(i+1));
  await assert.rejects(buildPodScanPdf(pages,'TEST','bol'), /Choose between 1 and 8/);
  await assert.rejects(buildPodScanPdf(pages,'TEST','maintenance'), /Choose between 1 and 8/);
});

test('review prepares local bytes once and a tap joins the same export', async () => {
  const cache = {current:null};
  const pages = [page(1)];
  const pdf = await buildPodScanPdf(pages);
  let finish, sends = 0;
  const prepared = prepareReviewedPod(cache, pages, () => new Promise(resolve => { finish = resolve; }));
  await Promise.resolve();
  const upload = uploadReviewedPod(cache, pages, () => assert.fail('duplicate PDF build'), file => {
    sends++;
    assert.equal(file, pdf);
  });
  assert.equal(sends, 0);
  finish(pdf);
  await Promise.all([prepared, upload]);
  assert.equal(sends, 1);
});

test('a retake cancels outdated preparation and cannot clear the corrected PDF', async () => {
  const cache = {current:null};
  const stale = prepareReviewedPod(cache, [page(1)], signal => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(Error('retaken')), {once:true});
  }));
  await Promise.resolve();
  const updated = [page(2)];
  const fresh = prepareReviewedPod(cache, updated, () => buildPodScanPdf(updated));
  await assert.rejects(stale, /retaken/);
  const pdf = await fresh;
  await uploadReviewedPod(cache, updated, () => assert.fail('lost fresh PDF'), file => assert.equal(file,pdf));
});

test('the PDF can embed reviewed photo blobs without buffering each JPEG on the main thread', async () => {
  const reviewed = page(1);
  reviewed.preview.arrayBuffer = () => assert.fail('unnecessary JPEG byte copy');
  const pdf = await buildPodScanPdf([reviewed]);
  assert.equal((await PDFDocument.load(await pdf.arrayBuffer())).getPageCount(), 1);
});
