import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const read = file => fs.readFileSync(file, 'utf8');
const readJson = file => JSON.parse(read(file));
const writeJson = (file, data) => fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n');

const previous = readJson('release-version.json');
assert.equal(previous.version, '110.4.136');
assert.match(previous.sourceCommit, /^[0-9a-f]{40}$/);
const version = '110.4.137';
const build = 'v1104137-owner-folders-' + previous.sourceCommit.slice(0, 12);
const stamp = new Date().toISOString();
const metadata = {
  version, build, force: false, releasedAt: stamp, updatedAt: stamp,
  label: 'Completed load folders and Smart Scan',
  notes: [
    'See completed and active loads together and scan a POD from its folder.',
    'Check the load and document type when scanning into a folder.',
    'Prepare an invoice once every delivery is complete and the required originals have been accepted.',
  ],
};

for (const file of ['release-version.json', 'public/app-version.json']) {
  const current = readJson(file);
  assert.equal(current.sourceCommit, previous.sourceCommit);
  writeJson(file, { ...current, ...metadata });
}
for (const file of ['package.json', 'package-lock.json']) {
  const manifest = readJson(file);
  manifest.version = version;
  if (manifest.packages?.['']) manifest.packages[''].version = version;
  writeJson(file, manifest);
}
const moduleLock = readJson('module-locks.v1.json');
writeJson('module-locks.v1.json', { ...moduleLock, release: version });

// These materialized files embed the release in the app, cloud backup metadata,
// or existing regression checks. Preserve each file outside those exact tokens.
for (const file of [
  'source/src/core/update/appUpdate.js', 'public/sw.js',
  'source/src/modules/home/DriverDashboard.jsx', 'lib/owner-op-cloud/cloudMirrorV110450.js',
  'scripts/test-duty-graph-continuity.mjs', 'scripts/test-editor-grips-v110355.mjs',
  'scripts/verify-log-integrity-v1051.mjs', 'scripts/test-document-continuity-integration-v110375.mjs',
]) {
  const source = read(file);
  assert.ok(source.includes(previous.version), 'Missing previous release marker in ' + file);
  fs.writeFileSync(file, source.replaceAll(previous.build, build).replaceAll(previous.version, version));
}

const runtime = read('source/src/core/update/appUpdate.js');
const worker = read('public/sw.js');
assert.ok(runtime.includes(`FALLBACK_APP_VERSION = '${version}'`) && runtime.includes(`FALLBACK_APP_BUILD = '${build}'`));
assert.ok(worker.includes(`OWNER_OP_SW_VERSION = '${version}'`) && worker.includes(`OWNER_OP_SW_BUILD = '${build}'`));
assert.ok(read('source/src/modules/home/DriverDashboard.jsx').includes('v' + version));
const { default: config } = await import(pathToFileURL(path.resolve('next.config.mjs')).href);
const home = (await config.headers()).find(rule => rule.source === '/');
const headers = Object.fromEntries(home.headers.map(({ key, value }) => [key.toLowerCase(), value]));
assert.equal(headers['x-owner-op-app-version'], version);
assert.equal(headers['x-owner-op-app-build'], build);
assert.equal(await config.generateBuildId(), build);
writeJson('public/release-proof.json', {
  version, build, generatedAt: stamp, sourceCommit: previous.sourceCommit,
  sources: {
    releaseVersion: readJson('release-version.json').version,
    packageVersion: readJson('package.json').version,
    runtimeVersion: version, visibleHomeVersion: version, serviceWorkerVersion: version,
    responseHeaderVersion: headers['x-owner-op-app-version'],
  },
  expectedRootHeader: { 'x-owner-op-app-version': version, 'x-owner-op-app-build': build },
});
