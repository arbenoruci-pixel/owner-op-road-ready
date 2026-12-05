import test from 'node:test';
import assert from 'node:assert/strict';
import {runOfficerSimulation} from './officerSimulation.js';
import {createCertificationRecord} from '../../source/src/modules/logbook/certificationV110.js';

const first='2026-07-01', previous='2026-06-30';
const settings={truck:'228',driverId:'a',quarter:'2026-Q3',today:'2026-07-11',asOf:new Date('2027-01-02T20:00:00Z'),cycle:'70/8',standardRulesConfirmed:true};
const event=(status,startMin,endMin,extra={})=>({status,startMin,endMin,...extra});
function fixture(entries,zone='America/New_York'){
  const b={activeDriverId:'a',teamDrivers:[{id:'a',name:'Driver A'}],driverProfile:{name:'Driver A'},driver:{truck:'228'},homeTerminalTimeZone:zone,
    eventsByDay:{},formByDay:{},signatureByDay:{},certifyStatus:{},routeLegsByDay:{},inspectionByDay:{},manualMilesByDay:{}};
  for(const [date,rows,truck='228'] of entries){
    b.driver.truck=truck;b.formByDay[date]={truck,driver:'Driver A'};b.eventsByDay[date]=rows;
    b.signatureByDay[date]=createCertificationRecord(b,date,{driverName:'Driver A',signatureDataUrl:'synthetic',now:10});
    b.certifyStatus[date]='Certified';
  }
  return b;
}
const checks=(s,p={})=>runOfficerSimulation({state:s,...settings,...p});
const codes=(r,c)=>r.findings.filter(f=>f.code===c);
const rest=[event('SB',0,1440)];

test('two adjacent signed days carry both the shift and driver clock; an exact boundary is permitted',()=>{
  const s=fixture([[previous,[event('OFF',0,1080),event('D',1080,1440)]],[first,[event('D',0,120),event('ON',120,150),event('D',150,331),event('OFF',331,1440)]]]);
  const r=checks(s);assert.equal(r.checkedDays,1);assert.equal(r.coverage.lookbackDays,1);
  assert.equal(codes(r,'drive')[0].startMin,330);assert.equal(codes(r,'drive')[0].endMin,331);assert.equal(codes(r,'drive')[0].severity,'violation');
  assert.equal(codes(r,'interruption').length,0);
  const under=fixture([[previous,rest],[first,[event('D',0,480),event('ON',480,500),event('OFF',500,510),event('D',510,690),event('ON',690,1440)]]]);
  assert.deepEqual(checks(under).findings,[]);
});
test('ordinary rules must be confirmed; missing data, duty itself beyond 14h, and miles do not establish a violation',()=>{
  const s=fixture([[previous,rest],[first,[event('ON',0,850),event('D',850,866),event('OFF',866,1440)]]]);
  const r=checks(s,{standardRulesConfirmed:false});assert.equal(codes(r,'window')[0].severity,'review');assert.equal(codes(r,'window')[0].startMin,850);
  assert.equal(codes(checks(s),'window')[0].severity,'violation');
  const idle=fixture([[previous,rest],[first,[event('ON',0,1440)]]]);idle.manualMilesByDay[first]=2000;
  assert.deepEqual(checks(idle).findings,[]);
});
test('30 minutes can cross status or midnight; exactly 8h is allowed, then the following driving minute is flagged',()=>{
  const s=fixture([[previous,[event('OFF',0,950),event('D',950,1430),event('ON',1430,1440)]],[first,[event('SB',0,19),event('D',19,20),event('OFF',20,1440)]]]);
  const out=codes(checks(s),'interruption');assert.equal(out.length,1);assert.equal(out[0].startMin,19);
  const enough=fixture([[previous,[event('OFF',0,950),event('D',950,1430),event('ON',1430,1440)]],[first,[event('SB',0,20),event('D',20,21),event('OFF',21,1440)]]]);
  assert.equal(codes(checks(enough),'interruption').length,0);
});
test('an unexplained gap does not invent a reset or a continuous shift; recorded break clocks still use firm lower bounds',()=>{
  const s=fixture([[previous,rest],[first,[event('D',0,460),event('D',510,560),event('OFF',560,1440)]]]);
  const r=checks(s);assert.equal(codes(r,'records').length,1);assert.equal(codes(r,'interruption').length,0);
  assert.equal(r.coverage.reviewDays,1);assert.ok(r.limits.some(t=>t.includes('shift starts')));
});
test('exclude changed signatures, forged contents, other drivers and unverified unit mappings',()=>{
  const s=fixture([[previous,rest],[first,[event('D',0,721),event('OFF',721,1440)]]]);
  s.signatureByDay[first].certifiedContent.events[0].note='tampered';assert.equal(checks(s).findings.filter(f=>f.severity==='violation').length,0);
  const moved=fixture([[previous,rest],[first,[event('D',0,721),event('OFF',721,1440)]]]);moved.formByDay[first].truck='333';
  assert.equal(checks(moved).findings.filter(f=>f.severity==='violation').length,0);
  moved.formByDay[first].truck='228';moved.signatureByDay[first].needsRecertification=true;
  assert.equal(codes(checks(moved),'records').length,1);assert.equal(checks(moved).findings.filter(f=>f.severity==='violation').length,0);
  const foreign={...s,teamDrivers:[{id:'b',name:'Driver B'}],teamLogbooksByDriverId:{b:s}};
  assert.equal(checks(foreign,{driverId:'b'}).findings.filter(f=>f.severity==='violation').length,0);
});
test('cycle selects the correct 7 or 8-day window, includes previous trucks and recognizes 34 continuous hours off',()=>{
  const entries=[];
  for(let i=25;i<=30;i++)entries.push(['2026-06-'+i,[event('ON',0,600),event('OFF',600,1440)],'999']);
  const s=fixture([...entries,[first,[event('D',0,1),event('OFF',1,1440)]]]);
  assert.equal(codes(checks(s,{cycle:'60/7'}),'cycle').length,1);assert.equal(codes(checks(s,{cycle:'70/8'}),'cycle').length,0);
  entries[5]=[previous,rest,'999'];
  const reset=fixture([...entries,[first,[event('D',0,1),event('OFF',1,1440)]]]);
  assert.equal(codes(checks(reset,{cycle:'60/7'}),'cycle').length,0);
});
test('split sleeper, annotated exceptions, special modes and DST wall-clock transition require evidence review',()=>{
  const s=fixture([[previous,rest],[first,[event('D',0,450),event('SB',450,630),event('D',630,900),event('OFF',900,1440)]]]);
  assert.equal(codes(checks(s),'drive')[0].severity,'review');
  const adverse=fixture([[previous,rest],[first,[event('D',0,721,{note:'Adverse driving conditions'}),event('OFF',721,1440)]]]);
  assert.ok(checks(adverse).findings.every(f=>f.severity==='review'));
  const special=fixture([[previous,rest],[first,[event('D',0,721,{specialMode:'PC'}),event('OFF',721,1440)]]]);
  assert.equal(codes(checks(special),'records').length,1);assert.equal(checks(special).findings.filter(f=>f.severity==='violation').length,0);
  const autumn=fixture([['2026-10-31',rest],['2026-11-01',[event('D',0,721),event('OFF',721,1440)]]]);
  assert.equal(codes(checks(autumn,{quarter:'2026-Q4',today:'2026-11-03'}),'records').length,1);
});
test('unfinished dates, unsigned days and days on a different truck cannot create findings for this truck',()=>{
  const s=fixture([[previous,rest],[first,[event('D',0,721),event('OFF',721,1440)],'333']]);
  const snapshot=JSON.stringify(s);
  assert.deepEqual(checks(s).findings,[]);assert.equal(checks(s,{today:first}).scopeDays,0);
  assert.equal(JSON.stringify(s),snapshot);
});
test('a short all-OFF split can be paired with a following quarter sleeper; later duty is outside findings',()=>{
  const quarterEnd='2026-09-30', next='2026-10-01';
  const s=fixture([[quarterEnd,[event('OFF',0,240),event('ON',240,600),event('OFF',600,780),event('D',780,1320),event('ON',1320,1440)]],
    ['2026-09-29',rest],[next,[event('SB',0,420),event('D',420,1140),event('OFF',1140,1440)]]]);
  const r=checks(s,{today:'2026-10-03'});
  assert.equal(codes(r,'window')[0].severity,'review');
  assert.ok(codes(r,'window')[0].detail.includes('split-sleeper'));
  assert.ok(r.findings.every(f=>f.date<=quarterEnd));
});
test('the current driver day in the home terminal is never counted as a completed day',()=>{
  const s=fixture([[previous,rest],[first,[event('D',0,721),event('OFF',721,1440)]]],'America/Los_Angeles');
  const r=checks(s,{today:'2026-07-02',asOf:new Date('2026-07-02T05:15:00Z')});
  assert.equal(r.scopeDays,0);
  assert.equal(r.checkedDays,0);
});
