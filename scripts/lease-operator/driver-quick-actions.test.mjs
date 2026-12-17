import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const read=name=>readFileSync(new URL('../../app/operator/'+name+'.jsx',import.meta.url),'utf8');
const actions=read('HandlingActions'), pickup=read('PickupWizard'), delivery=read('DeliveryWizard');

test('two explicit handling choices, one foreground scan and no implicit email',()=>{
  assert.match(actions,/Waiting for \{paper\}/);
  assert.match(actions,/onHandled\(false\)/);
  assert.match(actions,/onHandled\(scan\)/);
  assert.equal(actions.match(/data-primary-stop-action/g)?.length,1);
  assert.match(actions,/!hasDocument && process\.env\.NEXT_PUBLIC_OPERATOR_POD_SCANNER!=='false'/);
  assert.doesNotMatch(actions,/queueStopMail|sendAndFinish|onUpload|useEffect/);
});

for(const [kind,wizard,handler,launch] of [
  ['pickup',pickup,'confirmLoaded','go(2,scan)'],
  ['delivery',delivery,'confirmUnload','setLaunchScan(scan)']
]){
  test(kind+' saves handling exactly once before opening the camera or waiting for paperwork',()=>{
    const start=wizard.indexOf('function '+handler+'(scan)');
    assert.ok(start>0);
    const fn=wizard.slice(start,wizard.indexOf('\n  }',start));
    assert.ok(fn.includes('return act('));
    assert.equal(fn.match(/await record\('handled'\)/g)?.length,1);
    assert.ok(fn.indexOf(launch)>fn.indexOf("await record('handled')"));
    assert.doesNotMatch(fn,/queueStopMail|sendAndFinish|finishDocuments|record\('complete'\)/);
    assert.ok(wizard.includes('onHandled={'+handler+'}'));
    assert.ok(wizard.includes(' + office copy'));
    assert.ok(wizard.includes('Finish & send'));
  });
}

test('waiting and receipt states lead to the next required action',()=>{
  assert.match(pickup,/Waiting for BOL/);
  assert.match(pickup,/!handled&&!done\|\|packet\.hasBol/);
  assert.match(delivery,/Waiting for signed POD/);
  assert.match(delivery,/primary\('Scan signed POD',openScanner\)/);
  assert.match(delivery,/oneTap\.chosen\.length>0&&lumper\.ready&&/);
  assert.match(delivery,/Unloaded · Finish & send/);
});
