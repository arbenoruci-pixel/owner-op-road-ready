import {copyFile, mkdir, readFile} from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const source = new URL('node_modules/onnxruntime-web/', root);
const {version} = JSON.parse(await readFile(new URL('package.json', source), 'utf8'));
if (version !== '1.21.0') throw new Error('Unexpected DocAligner WebAssembly runtime version.');
const target = new URL('public/operator/doc-aligner/ort-1.21.0/', root);
await mkdir(target, {recursive:true});
for (const file of ['ort.wasm.min.mjs','ort-wasm-simd-threaded.mjs','ort-wasm-simd-threaded.wasm']) {
  await copyFile(new URL('dist/'+file, source), new URL(file, target));
}
