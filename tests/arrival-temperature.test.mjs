import test from 'node:test';
import assert from 'node:assert/strict';
import {needsArrivalTemperaturePhoto as show} from '../app/operator/arrivalTemperature.js';
const stop = {kind:'pickup',key:'pickup:1',number:1};

test('recognizes the original broker requirement and abbreviated dispatch instructions', () => {
  for (const text of [
    'DRIVER MUST SEND PICTURE OF THE REEFER TEMPERATURE TO THE BROKER PRIOR TO PICK UP.',
    'Frozen food · −10°F continuous. Send photo BEFORE pickup (−1°F or colder at check-in) and daily in transit.',
    'Pre-cool to −10°F continuous. Before pickup send temperature photo. Box must be −1°F or colder to check in.',
    'Photograph set point on arrival.', 'Reefer temp pic before loading.'
  ]) assert.equal(show({reefer_instructions:text},stop), true, text);
});

test('temperature alone and unrelated photo requests do not prompt the driver', () => {
  for (const text of [
    'Precool the trailer to -10°F before check-in.', 'Reefer temp photo daily while in transit.',
    'Before pickup do not send a reefer temp picture.', 'No temperature photos required at pickup.',
    'Temperature pic not required on arrival.', 'At pickup send a picture of the reefer seal.',
    'Photos of cargo and pallets at pickup. Maintain −10°F.', 'Send a temperature photo after loading at pickup.',
    'Precool before pickup and send daily reefer pics.', 'At pickup send the reefer photo before leaving.',
    'Reefer photo upon arrival at the receiver.', null
  ]) assert.equal(show({reefer_instructions:text},stop), false, text);
});

test('respects pickup number, stop key, delivery scope and driver instructions', () => {
  const detail = 'Send temperature photo on arrival.';
  const load = {steps:[{kind:'pickup',detail:'Call first.'},{kind:'pickup',detail}]};
  assert.equal(show(load,stop),false);
  assert.equal(show(load,{...stop,number:2}),true);
  assert.equal(show({steps:[{stopKey:'pickup:2',detail}]},stop),false);
  assert.equal(show({steps:[{kind:'delivery',detail}]},stop),false);
  assert.equal(show({steps:[{title:'Dispatch instructions',detail}]},stop),true);
  assert.equal(show({broker_rules:{tracking:detail}},stop),true);
  assert.equal(show({},{...stop,note:detail}),true);
  assert.equal(show({reefer_instructions:detail},{kind:'delivery'}),false);
  assert.equal(show(null,stop),false);
});

import {isArrivalPhoto,arrivalTemperatureHint,tagArrivalPhoto} from '../app/operator/arrivalTemperature.js';
import {pickupFiles,selectedPacket} from '../app/operator/pickupWizard.js';
import {randomUUID} from 'node:crypto';

test('setpoint and arrival limit remain separate, no default temperature',()=>{
  const load={reefer_instructions:'Frozen food · −10°F continuous. Send photo BEFORE pickup (−1°F or colder at check-in) and daily in transit.'};
  assert.equal(arrivalTemperatureHint(load,stop),'Set −10°F continuous · Box −1°F or colder at check-in');
  assert.equal(arrivalTemperatureHint({},{...stop,note:'Reefer temperature photo before pickup.'}),'');
});

test('tagged supporting photo survives conversion, stays off BOL packet and never satisfies BOL',async()=>{
  for(const type of ['image/jpeg','image/png','image/heic','image/webp','image/heif','']){
    const orig=new File(['photo bytes'],'camera.jpg',{type,lastModified:123});
    const file=tagArrivalPhoto(orig,randomUUID());
    assert.equal(await file.text(),await orig.text());
    assert.equal(file.lastModified,123);
    const doc={id:'temperature',load_id:'a',kind:'supporting',attachment_kind:'cargo',is_ready:true,file_name:file.name};
    assert.ok(isArrivalPhoto(doc));
    assert.ok(isArrivalPhoto({...doc,file_name:file.name.replace(/\.[a-z]+$/,'.jpg')}));
    const bol={...doc,id:'bol',file_name:'bol.pdf',kind:'bol',attachment_kind:'bol'};
    const cargo={...doc,id:'cargo',file_name:'reefer-1.jpg'};
    const docs=pickupFiles('a',[doc,bol,cargo]);
    assert.equal(docs.length,3);
    assert.equal(selectedPacket([doc],new Set()).hasBol,false);
    assert.deepEqual(selectedPacket(docs,new Set()).files.map(x=>x.id),['bol','cargo']);
    assert.equal(isArrivalPhoto({...doc,kind:'bol'}),false);
  }
  assert.throws(()=>tagArrivalPhoto(new File(['PDF'],'photo.pdf',{type:'application/pdf'}),randomUUID()),/photo/);
  assert.throws(()=>tagArrivalPhoto(new File([],'empty.jpg'),randomUUID()),/photo/);
});
