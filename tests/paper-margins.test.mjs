import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanPaperMargins } from '../app/operator/paperMargins.js';

function sheet(width = 800, height = 1100) {
  return { width, height, data: new Uint8ClampedArray(width * height * 4).fill(255) };
}

function mark({ width, data }, x, y, color = [15, 23, 75, 255]) {
  data.set(color, 4 * (y * width + x));
}

function backdrop(page) {
  const { width, height } = page;
  const size = Math.min(width, height);
  const top = x => Math.floor(size * (.01 + .028 * Math.sin(Math.PI * x / width)));
  const side = y => Math.floor(size * (.007 + .008 * Math.sin(Math.PI * y / height)));
  for (let x = 0; x < width; x++) {
    for (let y = 0; y < top(x); y++) mark(page, x, y, [25, 50 + x%24, 93, 255]);
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < side(y); x++) mark(page, x, y, [60, 31, 19, 255]);
  }
  return { top, side };
}

test('a printed frame, edge text, signature and barcode stay byte-identical', () => {
  const page = sheet();
  for (let x = 0; x < page.width; x++) {
    for (let y = 0; y < 8; y++) mark(page, x, y);
    if (x%10 < 7) for (let y = 1030; y < 1100; y++) mark(page, x, y);
  }
  for (let y = 0; y < page.height; y++) {
    for (let x = 0; x < 10; x++) mark(page, x, y);
    mark(page, 799 - Math.floor(10 + 10*Math.sin(y/8)), y);
  }
  const original = page.data.slice();
  assert.equal(cleanPaperMargins(page), page);
  assert.deepEqual(page.data, original);
});

test('one curved band alone is ambiguous and untouched', () => {
  const page = sheet();
  backdrop(page);
  page.data.fill(255, 4 * 50 * page.width);
  const before = page.data.slice();
  cleanPaperMargins(page);
  assert.deepEqual(page.data, before);
});

test('curved background is removed while isolated marks a pixel from the paper edge survive', () => {
  const page = sheet();
  const { top, side } = backdrop(page);
  const ink = [];
  for (let x = 325; x < 333; x++) {
    for (let y = top(x)+1; y < top(x)+8; y++) ink.push([x, y]);
  }
  for (let y = 131; y < 143; y++) ink.push([side(y)+1, y]);
  for (let x = 397; x <= 402; x++) {
    for (let y = top(x); y < top(x)+7; y++) ink.push([x, y]);
  }
  for (let x = 250; x < 400; x++) ink.push([x, 1090 + Math.floor(7 * Math.sin(x/5))]);
  for (const [x,y] of ink) mark(page,x,y);
  const original = page.data.slice();
  assert.equal(cleanPaperMargins(page), page);
  assert.equal(page.width, 800);
  assert.equal(page.height, 1100);
  let removed = 0, total = 0, touchedInside = 0;
  for (let y = 0; y < page.height; y++) {
    for (let x = 0; x < page.width; x++) {
      const i = (y * page.width + x) * 4;
      if (y < top(x) || x < side(y)) {
        total++;
        if (page.data[i] === 255) removed++;
      } else if (original[i] !== page.data[i]) touchedInside++;
    }
  }
  assert.equal(touchedInside, 0);
  assert.ok(removed/total > .95, 'most of the external border should disappear');
});

test('incomplete, transparent and undersized scans are ignored', () => {
  for (const page of [sheet(320, 410), sheet()]) {
    backdrop(page);
    if (page.width > 400) page.data[3] = 0;
    const before = page.data.slice();
    cleanPaperMargins(page);
    assert.deepEqual(page.data, before);
  }
  assert.doesNotThrow(() => cleanPaperMargins({width: 800, height: 1100, data: new Uint8ClampedArray(2)}));
});

test('an 8 MP scan fits a generous CPU budget', t => {
  const page = sheet(2500, 3200);
  backdrop(page);
  const start = performance.now();
  cleanPaperMargins(page);
  const ms = performance.now() - start;
  t.diagnostic(`border cleanup took ${ms.toFixed(1)} ms`);
  assert.equal(page.data[4 * 1300], 255);
  assert.ok(ms < 500);
});
