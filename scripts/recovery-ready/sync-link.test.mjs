import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import React from 'react';
import {syncReturnIssue} from '../log-review-location/recoveryHandoff.js';
import {renderToStaticMarkup} from 'react-dom/server';

const require=createRequire(import.meta.url);
const babel=require('next/dist/compiled/babel/core'),preset=require.resolve('next/dist/compiled/babel/preset-react');
const source=file=>readFileSync('source/src/modules/cloud/'+file,'utf8');
const gate=source('AccountSyncGateV110455.jsx');

test('only the exact same-tab link opens Saved records and consumes its fragment',()=>{
  const body=gate.match(/    function openSavedRecordsLink\(\) \{[\s\S]*?\n    \}/)?.[0];
  assert.ok(body);
  const open=new Function('window','setDetails',body+'\nopenSavedRecordsLink();');
  for(const [pathname,hash,expected] of [['/','#saved-records',true],['/','#review-log-gaps',false],['/','#saved-records-more',false],['/cloud','#saved-records',false]]){
    const modes=[],urls=[],state={retained:true},host={location:{pathname,hash,search:'?source=app'},
      history:{state,replaceState(prior,_title,url){assert.equal(prior,state);urls.push(url);}}};
    open(host,value=>modes.push(value));
    assert.deepEqual(modes,expected?['recovery']:[]);
    assert.deepEqual(urls,expected?['/?source=app']:[]);
  }
  assert.ok(gate.includes("window.addEventListener('hashchange',openSavedRecordsLink);\n    openSavedRecordsLink();"));
  assert.ok(gate.includes("window.removeEventListener('hashchange',openSavedRecordsLink);"));
});

test('the sync panel can open during bootstrap and account mismatch still protects records',()=>{
  const rule=gate.match(/\{(details && [^\n]+?) \? <aside className="rr-sync-details"/)?.[1];
  assert.ok(rule);
  const visible=new Function('details','status','opening','return '+rule);
  for(const opening of [true,false]){
    assert.ok(visible('recovery',{phase:'syncing'},opening));
    assert.equal(visible('recovery',{phase:'account_mismatch'},opening),false);
    assert.equal(visible(false,{phase:'syncing'},opening),false);
  }
  assert.equal(visible(true,{phase:'syncing'},true),false);
  assert.ok(visible(true,{phase:'syncing'},false));
  assert.ok(gate.includes("details==='recovery' && !opening && <RecoverySyncReturn/>"));
  assert.ok(!gate.includes('href="/logbook-recovery#confirmed-duty"'));
});

test('return button checks the live editor on each activation and again after saving',async()=>{
  const file=source('RecoveryLink.jsx');
  const part=file.slice(file.indexOf('export function RecoverySyncReturn'),file.indexOf('export default function'));
  assert.ok(part.includes('<button type="button" ref={control} onClick={open}'));
  assert.doesNotMatch(part,/href=/);
  const run=part.match(/  async function open\(\) \{[\s\S]*?\n  \}/)[0];
  const open=new Function('window','checking','control','setMessage','syncReturnIssue','currentBookSaved','router','destination',run+'\nreturn open;');
  let book,afterSave,saveCount=0;
  const msgs=[],paths=[],action=open({__rrAccountState:()=>book},{current:false},{current:{isConnected:true}},v=>msgs.push(v),syncReturnIssue,
    async()=>{saveCount++;if(afterSave) book=afterSave;return true;},{push:v=>paths.push(v)},'/logbook-recovery#confirmed-duty');
  await action();assert.match(msgs.at(-1),/po hapet/);assert.equal(saveCount,0);
  for(const extra of [{view:'dot'},{currentStatus:'D'},{manualDrivingSession:{active:true}},{gpsTrip:{status:'active'}},{selectMode:true},{sheet:'edit'},{activeDriverId:'other'}]){
    book={...extra};await action();assert.ok(msgs.at(-1));assert.equal(saveCount,0);
  }
  book={currentStatus:'OFF'};afterSave={sheet:'edit'};await action();assert.equal(saveCount,1);assert.deepEqual(paths,[]);
  book={currentStatus:'OFF'};afterSave=null;await action();assert.equal(saveCount,2);
  assert.deepEqual(paths,['/logbook-recovery#confirmed-duty']);
});

test('both correction screens link to sync for pending records and to log review for other stops',()=>{
  const device=source('RecoveryDeviceGate.jsx'),page=source('AuthorizedLogbookRecoveryPage.jsx');
  const component=device.slice(device.indexOf('const syncReasons='),device.indexOf('export default function RecoveryDeviceGate'))
    .replace('export function','function');
  const compiled=babel.transformSync(component,{babelrc:false,configFile:false,presets:[preset]}).code;
  // A client-router Link can append the new fragment to a cached home fragment.
  // Render the actual native anchor without supplying a router component.
  const returnLink=new Function('React',compiled+'\nreturn RecoveryReturnLink;')(React);
  for(const reason of ['handoff','records_pending','archive_pending','account_conflict','journal','owner','wrong_device',undefined]){
    const sync=['handoff','records_pending','archive_pending','account_conflict'].includes(reason);
    const html=renderToStaticMarkup(React.createElement(returnLink,{reason}));
    assert.ok(html.includes(sync?'href="/#saved-records"':'href="/#review-log-gaps"'),reason);
    assert.ok(html.includes(sync?'Hape statusin e sinkronizimit':'Hape kontrollin e logbook-ut'),reason);
    assert.doesNotMatch(html,/target=/);
  }
  assert.ok(page.includes('<RecoveryReturnLink reason={status.reason}/>'));
  assert.ok(device.includes('<RecoveryReturnLink reason={reason}/>'));
});
