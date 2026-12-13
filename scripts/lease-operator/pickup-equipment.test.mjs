import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {pickupEquipmentInput,pickupEquipmentResponse,pickupEquipmentLabel} from '../../app/operator/pickupEquipment.js';
test('Reefer requires an explicit reading and supports freezing and negative Fahrenheit values',()=>{
  for(const [value,expected] of [['0',0],['-5.5',-5.5],['34',34],['55.0',55]])
    assert.deepEqual(pickupEquipmentInput('reefer',value),{equipment:'reefer',temperatureF:expected});
  for(const value of ['', ' ', 'N/A', '50 F', '1e2', 'NaN','-101','161','34.55'])
    assert.throws(()=>pickupEquipmentInput('reefer',value));
});
test('Dry Van cannot carry a stale reefer temperature',()=>{
  assert.deepEqual(pickupEquipmentInput('dry_van','-5.5'),{equipment:'dry_van',temperatureF:null});
  assert.throws(()=>pickupEquipmentInput('unknown','34'));
});
test('only verified server records display a saved reading',()=>{
  const scope={editable:true,routeVersion:'r1',driverVersion:'d1'};
  assert.equal(pickupEquipmentLabel(pickupEquipmentResponse({...scope,record:null}).record),'Not recorded');
  const record={id:'sample',equipment:'reefer',temperatureF:0,recordedAt:'2026-12-13T12:00:00Z'};
  assert.equal(pickupEquipmentLabel(pickupEquipmentResponse({...scope,record}).record),'Reefer · 0°F');
  assert.throws(()=>pickupEquipmentResponse({...scope,record:{...record,temperatureF:null}}));
  assert.throws(()=>pickupEquipmentResponse({...scope,record:{...record,equipment:'dry_van'}}));
});
test('pickup keeps its existing loading and document actions; trailer card is isolated',()=>{
  const wizard=readFileSync(new URL('../../app/operator/PickupWizard.jsx',import.meta.url),'utf8');
  const component=readFileSync(new URL('../../app/operator/PickupEquipment.jsx',import.meta.url),'utf8');
  assert.match(wizard,/PickupEquipment.*readOnly=\{office\|\|done\} hidden=\{step>2\}/);
  assert.match(wizard,/record\('handled'\)/);
  assert.match(wizard,/primary\('Finish',finishDocuments/);
  assert.match(component,/equipment==='reefer'&&/);
  assert.match(component,/rr_pickup_equipment_save/);
  assert.doesNotMatch(component,/rr_driver_terminal_step|submitPickup|queueStopMail|logbook/i);
});
