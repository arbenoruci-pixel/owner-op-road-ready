import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const wizard=readFileSync(new URL('../../app/operator/PickupWizard.jsx',import.meta.url),'utf8');
const section=(start,end)=>{
  const from=wizard.indexOf(start),to=wizard.indexOf(end,from+1);
  assert.ok(from>=0&&to>from,'missing pickup section '+start);
  return wizard.slice(from,to);
};

test('a saved driver packet can finish while the gallery refreshes, with scoped originals and recipient',()=>{
  const ready=section('const localPacketReady=','const packetReviewKey=');
  assert.match(wizard,/const driver=compact&&!demo/);
  assert.match(ready,/driver && step===2 && !done && !reopened && !!handled/);
  assert.match(ready,/workflowFor\(client\) && canSend && !partial && packet\.hasBol/);
  assert.match(ready,/mail\.loadNumber===load\.load_number && packet\.files\.every/);
  assert.match(ready,/doc\.workflowRequestId===doc\.localId && doc\.load_id===load\.id && doc\.stopKey===stop\.key/);
  assert.match(ready,/doc\.file instanceof Blob .*doc\.sha256/);
  assert.match(ready,/stop\.bolFiles.*\.every/);
  const address=section('void address.then','Promise.all([');
  assert.match(address,/version!==check\.current/);
  assert.match(address,/queuedStopMail/);
  assert.doesNotMatch(address,/setDocs|queueStopMail\(|submitPickup|finish\(/);
});

test('the driver approves one visible selection and recipient, retaining recovery and broker clearance gates',()=>{
  const action=section('async function finishDocuments','function nextOrFinish');
  assert.match(action,/blocked .* !filesReady .* !packet\.hasBol/);
  assert.match(action,/recoveryError \|\| pendingFiles/);
  assert.match(action,/receiptComplete && !approval && canFinish/);
  assert.match(action,/canSend && !sent && !queued && !packet\.issue && !\(driver&&partial\)/);
  assert.match(action,/await send\(true\);return;/);
  const submit=section('async function send(','async function finishDocuments');
  assert.ok(submit.indexOf('await verifyRecoveredDocuments()')<submit.indexOf('await queueStopMail('));
  assert.match(submit,/finishBasis:!done&&!reopened&&!approval&&canFinish&&packet\.hasBol&&handled/);
  const files=section('{driver ? <>','</> : compact ? <>');
  assert.match(files,/Email to \{mail\.recipient\}/);
  assert.equal(files.match(/primary\(driverAction,finishDocuments/g)?.length,1);
  assert.match(files,/!packet\.hasBol\|\|checking\|\|!!recoveryError\|\|pendingFiles>0/);
  assert.match(wizard,/Send for broker approval/);
  assert.match(wizard,/Review pickup email/);
});

test('optional document inspection stays separate from driver locks, office retains its review',()=>{
  const details=section('<summary>More details</summary>','</details> : <button');
  assert.match(details,/\{brokerTeam\}/);
  assert.match(details,/StopDocumentCheck/);
  assert.doesNotMatch(details,/onBusy=/);
  assert.match(wizard,/onBusy=\{office\?setCheckingDocument:undefined\}/);
  assert.match(wizard,/primary\('Review pickup',\(\)=>go\(3\)/);
  assert.match(wizard,/onBusy=\{setUploading\} onPendingChange=\{pendingChanged\}/);
});
