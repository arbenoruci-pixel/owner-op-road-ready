import test from 'node:test';
import assert from 'node:assert/strict';
import {checklist} from '../../app/operator/complianceCore.js';
import {fleetItems,eventItems,eventAttention,expirySeverity,activeAssets,serviceAttention,currentVehicleLinks,vehicleLinkVersionsInScope} from '../../app/operator/complianceFleetCore.js';
const today='2026-12-12';
const proof={id:'1',requirement:'asset_annual',asset_id:'truck',uploaded:true,decision:'verified',document_on:'2026-04-01',verified_on:'2026-04-02'};
test('fleet requirements stay out of driver checklist; never cross asset IDs',()=>{assert.equal(checklist({workspace_kind:'leased'},[],today).some(x=>x.scope),false);assert.equal(fleetItems('asset',[proof],today,[],'truck').find(x=>x.key==='asset_annual').status,'verified');assert.equal(fleetItems('asset',[proof],today,[],'trailer').find(x=>x.key==='asset_annual').status,'missing');assert.equal(fleetItems('company',[],today).some(x=>x.key==='company_ucr'),false);assert.equal(fleetItems('company',[],today,['company_ucr']).some(x=>x.key==='company_ucr'),true);});
test('roadside return only if requested; fifteen calendar day deadline',()=>{const event={id:'x',kind:'roadside',event_date:'2026-11-26',return_requested:false,safety_defect:true};let items=eventItems(event,[],today);assert.equal(items.length,2);assert.equal(eventAttention(event,items,today).deadline,'2026-12-11');assert.equal(eventAttention(event,items,today).overdue,true);assert.equal(eventAttention(event,items,today).safetyReview,true);assert.equal(eventItems({...event,return_requested:true},[],today).length,3);assert.equal(eventItems({id:'a',kind:'accident',reports_required:false},[],today).length,0);});
test('expiry thresholds, released assets and maintenance completion',()=>{assert.equal(expirySeverity('2026-12-12',today),'today');assert.equal(expirySeverity('2026-12-19',today),'urgent');assert.equal(expirySeverity('2027-01-11',today),'soon');assert.equal(expirySeverity('2027-02-10',today),'upcoming');assert.deepEqual(activeAssets([{id:'1',control_start:today},{id:'2',control_start:today}],[{asset_id:'1',control_end:today}],today).map(x=>x.id),['2']);assert.equal(serviceAttention([{id:'a',record_kind:'schedule',due_on:today},{id:'b',record_kind:'performed',completes_schedule_id:'a'}],today).length,0);});

test('vehicle links preserve correction chains and requested dates',()=>{
 const a={id:'a',driver_operator_id:'d1',asset_id:'truck',start_on:'2026-11-01',end_on:'2026-11-30'};
 const b={id:'b',driver_operator_id:'d1',asset_id:'truck2',start_on:'2026-12-01',end_on:'2026-12-02',supersedes_id:'a'};
 const c={id:'c',driver_operator_id:'d2',asset_id:'truck',start_on:'2026-11-15',end_on:'2026-11-16'};
 assert.deepEqual(currentVehicleLinks([a,b,c]).map(x=>x.id),['b','c']);
 assert.deepEqual(vehicleLinkVersionsInScope([a,b,c],'2026-11-01','2026-11-30','d1').map(x=>x.id),['a','b']);
 assert.deepEqual(vehicleLinkVersionsInScope([a,b,c],'2026-11-01','2026-11-30','d2').map(x=>x.id),['c']);
 assert.deepEqual(vehicleLinkVersionsInScope([a,b,c],'2026-10-01','2026-10-31'),[]);
});
