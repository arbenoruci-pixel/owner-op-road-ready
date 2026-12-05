import assert from 'node:assert/strict';
import fs from 'node:fs';

// Use the same installed PDF.js version as MyLoad. Both the lazy reader and
// its version-matched worker are served by RoadReady's own deployment.
const path = 'source/src/modules/scan/pdfTextV102.js';
const source = fs.readFileSync(path,'utf8');
const cdn = "const PDFJS_MODULE_URL = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs';";
const worker = "const PDFJS_WORKER_URL = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs';";
const loader = /function runtimeImport\(url\) \{[\s\S]*?\n\}\n\n/;
const remote = 'pdfJsPromise = runtimeImport(PDFJS_MODULE_URL)';
const bundled = "pdfJsPromise = import('pdfjs-dist/build/pdf.min.mjs')";
const bundledWorker = "const PDFJS_WORKER_URL = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).href;";
if (!source.includes(bundled) || !source.includes(bundledWorker)) {
  assert.ok([cdn,worker,remote].every(text => source.includes(text)) && loader.test(source),'Expected main PDF.js reader');
  fs.writeFileSync(path,source.replace(cdn+'\n','').replace(worker,bundledWorker).replace(loader,'').replace(remote,bundled));
}
