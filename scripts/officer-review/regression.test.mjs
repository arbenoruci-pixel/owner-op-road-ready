import test from 'node:test';
import assert from 'node:assert/strict';
import {buildDotOfficerCheck} from '../../source/src/core/dot/dotOfficerCheckEngine.js';
import {routeStatusForLogDay} from '../../source/src/core/routes/shipmentCarryover.js';
import {createCertificationRecord} from '../../source/src/modules/logbook/certificationV110.js';
import {signedDayWindowFindings} from '../../source/src/modules/smart-import/officerSimulation.js';

const pickupDay='2026-07-01',middle='2026-07-02',day='2026-07-03';
const event=(id,status,startMin,endMin,fields={})=>({id,status,startMin,endMin,city:'Fixture City',state:'IL',...fields});
function routeFixture() {
  const leg={id:'first',status:'open',day:pickupDay,pickupDay,pickupEventId:'pickup',fromCity:'Alpha',
    fromState:'IL',toCity:'Bravo',toState:'IN',shippingDocs:'SYN-1',source:'pickup_event'};
  const next={...leg,id:'next',day,pickupDay:day,pickupEventId:'pickup-next',shippingDocs:'SYN-2',toCity:'Charlie'};
  return {leg,state:{activeDriverId:'a',activeDay:day,driver:{name:'Fixture Driver',truck:'101'},
    eventsByDay:{[pickupDay]:[event('pickup','ON',10,30,{note:'Pickup / Loading',shippingDocs:'SYN-1'})],
      [middle]:[event('rest','OFF',0,1440)],
      [day]:[event('unload','ON',80,100,{note:'Delivery / Unloading',shippingDocs:'SYN-1'}),
        event('pickup-next','ON',200,230,{note:'Pickup / Loading',shippingDocs:'SYN-2'})]},
    routeLegsByDay:{[pickupDay]:[leg],[day]:[next]},certifyStatus:{},signatureByDay:{}}};
}
const carryIssues=(state,date)=>buildDotOfficerCheck(state,date).sections.find(s=>s.id==='route').issues
  .filter(issue=>issue.id.startsWith('open_carry_')).map(issue=>issue.id);

test('form and DOT Check agree for an inferred or linked delivery, and still flag the genuine carry the day before',()=>{
  for (const linked of [false,true]) {
    const {state,leg}=routeFixture();
    if (linked) {leg.deliveryEventId='unload';leg.deliveryDay=day;leg.status='delivered';}
    const before=structuredClone(state);
    assert.equal(routeStatusForLogDay(leg,middle,state),'In transit');
    assert.deepEqual(carryIssues(state,middle),['open_carry_first']);
    assert.equal(routeStatusForLogDay(leg,day,state),'Done');
    assert.deepEqual(carryIssues(state,day),[]);
    assert.deepEqual(state,before);
  }
});

test('a superseded load, a completed legacy route and a same-day pickup are not open carry-ins',()=>{
  const {state,leg}=routeFixture();
  state.eventsByDay[day].shift();
  assert.equal(routeStatusForLogDay(leg,day,state),'Previous load');
  assert.deepEqual(carryIssues(state,day),[]);
  leg.pickupEventId='';leg.status='completed';
  assert.equal(routeStatusForLogDay(leg,day,state),'Done');
  assert.deepEqual(carryIssues(state,day),[]);
});

test('a signed day with an unsigned overnight partner shows the signed review even when the daily timeline accepts the split',()=>{
  const next='2026-07-04';
  const state={activeDriverId:'a',activeDay:day,teamDrivers:[{id:'a',name:'Fixture Driver'}],
    driver:{name:'Fixture Driver',truck:'101'},driverProfile:{name:'Fixture Driver'},homeTerminalTimeZone:'America/New_York',
    formByDay:{},eventsByDay:{[middle]:[event('reset','OFF',0,1440)],
      [day]:[event('off','OFF',0,421),event('on','ON',421,602),event('short','SB',602,756),
        event('on-2','ON',756,1008),event('last-drive','D',1008,1353),event('overnight','SB',1353,1440)],
      [next]:[event('overnight-2','SB',0,359),event('work','ON',359,600),event('end','OFF',600,1440)]},
    certifyStatus:{},signatureByDay:{}};
  function sign(date) {
    state.formByDay[date]={truck:'101',driver:'Fixture Driver'};
    state.signatureByDay[date]=createCertificationRecord(state,date,{driverName:'Fixture Driver',signatureDataUrl:'fixture',now:10});
    state.certifyStatus[date]='Certified';
  }
  sign(middle);sign(day);
  const before=structuredClone(state);
  const section=()=>buildDotOfficerCheck(state,day,signedDayWindowFindings(state,day,new Date('2026-07-11T12:00Z')))
    .sections.find(s=>s.id==='hos');
  const issue=section().issues.find(x=>x.fixAction==='SHOW_SIGNED_HOS_RANGE');
  assert.ok(issue);assert.equal(issue.eventId,'last-drive');
  assert.deepEqual([issue.startMin,issue.endMin],[1261,1353]);
  assert.deepEqual(state,before);
  sign(next);
  assert.equal(section().status,'OK');
});
