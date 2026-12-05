// Generate fixtures with compare-doc-aligner.py, then run this script from the
// repository root with the fixture directory as its argument.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import path from 'node:path';
import {pathToFileURL} from 'node:url';

const playwrightModule = process.env.PLAYWRIGHT_MODULE;
const {chromium} = await import(playwrightModule ? pathToFileURL(playwrightModule).href : 'playwright');
const fixtureDir = path.resolve(process.argv[2]);
const cases = JSON.parse(await readFile(path.join(fixtureDir, 'labels.json'), 'utf8'));
const fixtureNames = new Set(cases.map(row => row.file));
// SCANNER_SOURCE_ROOT can point to an equivalent fully materialized release tree.
const scannerSource = path.resolve(process.env.SCANNER_SOURCE_ROOT || 'source');
const mime = {
  '.js': 'application/javascript', '.mjs': 'application/javascript', '.jpg': 'image/jpeg',
  '.png': 'image/png', '.wasm': 'application/wasm', '.json': 'application/json',
};

function localFile(name) {
  if (name.includes('..') || name.includes('\\')) throw Error('Invalid asset path');
  if (name.startsWith('fixture/')) {
    const filename = name.slice('fixture/'.length);
    if (!fixtureNames.has(filename) || filename !== path.basename(filename)) throw Error('Unknown fixture');
    return path.join(fixtureDir, filename);
  }
  if (name.startsWith('source/')) return path.join(scannerSource, name.slice('source/'.length));
  if (/^(app\/operator|scripts|lib|packages|node_modules)\//.test(name)) return path.resolve(name);
  return path.join('public', name);
}

const server = createServer(async (req, res) => {
  try {
    const name = decodeURIComponent(new URL(req.url, 'http://localhost').pathname).slice(1);
    if (!name) {
      res.writeHead(200, {'Content-Type': 'text/html'});
      res.end('<!doctype html><title>Local scanner comparison</title>');
      return;
    }
    const bytes = await readFile(localFile(name));
    res.writeHead(200, {'Content-Type': mime[path.extname(name)] || 'application/octet-stream'});
    res.end(bytes);
  } catch {
    res.writeHead(404);
    res.end();
  }
});

// Execute in the actual browser, including the application's worker and WASM runtime.
async function comparePage({row, baselineOnly, camera}) {
  const {processPodPage} = await import('/app/operator/podPageClient.js');
  const blob = await (await fetch('/fixture/' + row.file)).blob();
  const file = new File([blob], row.file, {type: blob.type});
  const bitmap = await createImageBitmap(file);
  const {width, height} = bitmap;
  bitmap.close();

  // Simulate a camera exposure whose live preview had no outline.
  const capture = camera ? {
    version: 1, width, height, detection: {found: false, confidence: 0},
    file: {name: file.name, type: file.type, size: file.size, lastModified: file.lastModified},
  } : null;

  const modes = baselineOnly ? ['legacy'] : ['legacy', row.purpose];
  const outcomes = [];
  for (const mode of modes) {
    const start = performance.now();
    const out = await processPodPage(file, camera ? 'camera' : 'photo-intake', capture, mode === 'legacy' ? null : mode);
    const boundary = out.result.metadata.captureManifest.boundary;
    const outline = boundary.needsReview ? boundary.suggestedCorners : out.corners;
    const points = outline?.map(point => ({...point}));
    // Undo display rotation so every measurement uses the labelled photo coordinates.
    if (points) {
      for (let angle = 0; angle < out.rotation; angle += 90) {
        for (const point of points) [point.x, point.y] = [point.y, 1 - point.x];
        points.push(points.shift());
      }
    }
    let maxCornerErrorPx = null;
    let criticalInside = null;
    if (row.annotated && points) {
      const distances = points.map((point, index) => Math.hypot(
        (point.x - row.corners[index].x) * (width - 1),
        (point.y - row.corners[index].y) * (height - 1),
      ));
      maxCornerErrorPx = Math.round(Math.max(...distances));
    }
    if (points && row.critical.length) {
      criticalInside = row.critical.every(probe => points.every((start, index) => {
        const end = points[(index + 1) % points.length];
        return (end.x - start.x) * (probe.y - start.y) - (end.y - start.y) * (probe.x - start.x) >= 0;
      }));
    }
    outcomes.push({
      mode, width, height, reason: boundary.captureGeometry, review: boundary.needsReview,
      hasOutline: Boolean(points), maxCornerErrorPx, criticalInside, ms: Math.round(performance.now() - start),
    });
  }
  return outcomes;
}

await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({executablePath: process.env.TEST_CHROMIUM_PATH || undefined, headless: true});
  const page = await browser.newPage();
  page.on('pageerror', error => console.error(error.message));
  page.on('console', msg => { if (msg.type() === 'error') console.error(msg.text()); });
  await page.goto('http://127.0.0.1:' + server.address().port);
  const baselineOnly = process.env.BASELINE_ONLY === '1';
  const camera = process.env.CAMERA_NO_OUTLINE === '1';
  const syntheticPurposes = new Set();
  const recovered = new Set();
  for (const row of cases) {
    const results = await page.evaluate(comparePage, {row, baselineOnly, camera});
    const [old, fresh] = results;
    console.log(JSON.stringify({case: row.file, source: row.source, results}));
    if (baselineOnly) continue;
    if (!old.review) assert.equal(fresh.reason, old.reason, 'Existing confident choice changed');
    if (!row.annotated && fresh.reason === 'docaligner-review') {
      assert.ok(fresh.review, 'Ambiguous scene was automatically cropped');
    }
    if (row.source !== 'synthetic') continue;
    syntheticPurposes.add(row.purpose);
    const tolerance = 0.05 * Math.min(fresh.width, fresh.height);
    if (old.review && !old.hasOutline && fresh.reason === 'docaligner-review' && fresh.criticalInside &&
        fresh.maxCornerErrorPx !== null && fresh.maxCornerErrorPx <= tolerance) {
      recovered.add(row.purpose);
    }
  }
  for (const purpose of syntheticPurposes) {
    assert.ok(recovered.has(purpose), purpose + ': no accurate proposal for a formerly missed labelled page');
  }
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
