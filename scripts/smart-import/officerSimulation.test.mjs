import test from 'node:test';
import assert from 'node:assert/strict';
import {runOfficerSimulation,signedDayAuditFindings,signedDayWindowFindings,additionalSignedWindowRanges,officerSignedFingerprint} from './officerSimulation.js';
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
test('a verified midnight continuation covers only the prefix and never supplies signed HOS rest',()=>{
  for(const status of ['SB','OFF','ON']) {
    const state=fixture([[previous,[event(status,1140,1440)]],[first,[event('ON',300,1150),event('D',1150,1170),event('OFF',1170,1440)]]]);
    const before=structuredClone(state),audit=checks(state);
    assert.deepEqual(audit.findings,[]);
    assert.equal(audit.checkedDays,1);
    assert.equal(audit.coverage.reviewDays,0);
    assert.ok(audit.limits.some(text=>text.includes('shift starts')));
    assert.deepEqual(signedDayAuditFindings(state,first,settings.asOf),[]);
    assert.deepEqual(state,before);
  }
});
test('October 6 starts with the signed October 5 OFF continuation before nine saved transitions at 11:25–24:00',()=>{
  const date='2026-10-06',prior='2026-10-05';
  const rows=[event('ON',685,700),event('D',700,900),event('ON',900,915),event('D',915,1115),
    event('OFF',1115,1215),event('ON',1215,1236),event('D',1236,1353),event('ON',1353,1368),event('D',1368,1440)];
  const state=fixture([[prior,[event('OFF',0,1440)]],[date,rows]]),before=structuredClone(state);
  const audit=checks(state,{quarter:'2026-Q4',today:'2026-10-07'});
  assert.equal(audit.coverage.signedDays,2);
  assert.equal(audit.checkedDays,2);
  assert.deepEqual(audit.findings,[]);
  assert.deepEqual(signedDayAuditFindings(state,date,settings.asOf),[]);
  assert.deepEqual(state,before);
  delete state.signatureByDay[prior];
  assert.deepEqual(signedDayAuditFindings(state,date,settings.asOf)[0].gaps,[{startMin:0,endMin:685}]);
});
test('an empty signed day can continue verified midnight coverage once without forwarding it to another day',()=>{
  const next='2026-07-02';
  const state=fixture([[previous,rest],[first,[]],[next,[]]]);
  const audit=checks(state);
  assert.equal(audit.checkedDays,1);
  const [record]=codes(audit,'records');
  assert.equal(record.date,next);
  assert.deepEqual(record.gaps,[{startMin:0,endMin:1440}]);
  assert.deepEqual(state.signatureByDay[first].certifiedContent.events,[]);
});
test('a missing or incompatible prior signature cannot hide a one-minute leading gap',()=>{
  for (const mode of ['missing','unsigned','stale','tampered','driver','truck','timezone','driving','short','display','overlap']) {
    const state=fixture([[previous,rest,mode==='truck'?'333':'228'],[first,[event('ON',1,1440)]]]);
    const prior=state.signatureByDay[previous],content=prior.certifiedContent;
    if(mode==='missing') delete state.signatureByDay[previous];
    if(mode==='unsigned') state.certifyStatus[previous]='Needs signature';
    if(mode==='stale') prior.needsRecertification=true;
    if(mode==='driver') content.form.driver='Driver B';
    if(mode==='timezone') content.homeTimezone='America/Chicago';
    if(mode==='driving') content.events[0].status='D';
    if(mode==='short') content.events[0].endMin=1439;
    if(mode==='display') content.events[0].displayOnly=true;
    if(mode==='overlap') content.events.push(event('ON',100,1440));
    prior.certifiedFingerprint=officerSignedFingerprint(content);
    if(mode==='tampered') content.events[0].note='edited';
    const [record]=codes(checks(state),'records');
    assert.deepEqual(record.gaps,[{startMin:0,endMin:1}],mode);
    assert.deepEqual([record.startMin,record.endMin],[0,1],mode);
    assert.equal(record.id,'a|228|2026-07-01|records|',mode);
    assert.match(record.detail,/00:00–00:01 \(1 min\)/,mode);
    assert.equal(signedDayAuditFindings(state,first,settings.asOf)[0].detail,record.detail,mode);
  }
});
test('daily and quarter preserve exact internal and trailing gaps in the signed snapshot even when the live day is complete',()=>{
  const state=fixture([[previous,rest],[first,[event('ON',25,90),event('D',115,1439)]]]);
  state.eventsByDay[first]=[event('OFF',0,1440)];
  const before=structuredClone(state),audit=checks(state),records=codes(audit,'records');
  assert.equal(records.length,1);
  assert.equal(audit.coverage.reviewDays,1);
  assert.equal(audit.checkedDays,0);
  const [record]=records;
  assert.deepEqual(record.gaps,[{startMin:90,endMin:115},{startMin:1439,endMin:1440}]);
  assert.deepEqual([record.startMin,record.endMin],[null,null]);
  assert.equal(record.severity,'review');
  assert.equal(record.title,'Unrecorded time in signed log');
  assert.match(record.detail,/01:30–01:55 \(25 min\), 23:59–24:00 \(1 min\) · America\/New_York/);
  const daily=signedDayAuditFindings(state,first,settings.asOf);
  assert.equal(daily.length,1);
  assert.equal(daily[0].detail,record.detail);
  assert.deepEqual(daily[0].gaps,record.gaps);
  assert.deepEqual(signedDayWindowFindings(state,first,settings.asOf),[]);
  assert.deepEqual(additionalSignedWindowRanges(daily,[],[]),[]);
  assert.deepEqual(state,before);
});
test('daily signed review distinguishes unverifiable evidence from gaps and skips unsigned and unfinished days',()=>{
  const state=fixture([[first,[event('SB',0,1439)]]]);
  assert.deepEqual(signedDayAuditFindings(state,first,new Date('2026-07-01T15:00Z')),[]);
  const signature=state.signatureByDay[first];
  signature.certifiedContent.events[0].note='tampered';
  const [review]=signedDayAuditFindings(state,first,settings.asOf);
  assert.deepEqual(review.gaps,[]);
  assert.match(review.detail,/could not be verified/);
  assert.deepEqual([review.startMin,review.endMin],[null,null]);
  signature.signed=false;
  assert.deepEqual(signedDayAuditFindings(state,first,settings.asOf),[]);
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
  assert.match(codes(checks(special),'records')[0].detail,/Personal conveyance · 00:00–12:01/);
  const evening=fixture([[first,[event('ON',512,1281),event('OFF',1281,1440,{specialMode:'PERSONAL_CONVEYANCE'})]]]);
  const [review]=signedDayAuditFindings(evening,first,settings.asOf);
  assert.match(review.detail,/Personal conveyance · 21:21–24:00/);
  assert.deepEqual(review.gaps,[]);
  const autumn=fixture([['2026-10-31',rest],['2026-11-01',[event('D',0,721),event('OFF',721,1440)]]]);
  assert.equal(codes(checks(autumn,{quarter:'2026-Q4',today:'2026-11-03'}),'records').length,1);
  assert.match(signedDayAuditFindings(autumn,'2026-11-01',settings.asOf)[0].detail,/Clock change in America\/New_York/);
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

function splitDuty({extraDrive=0,morning='OFF',night=359}={}) {
  const rows=[event(morning,0,421),event('ON',421,437),event('D',437,466),event('ON',466,529),
    event('D',529,602),event('SB',602,756),event('ON',756,771),event('D',771,978),
    event('OFF',978,1008),event('D',1008,1353+extraDrive),event('SB',1353+extraDrive,1440)];
  return [[previous,[event('OFF',0,1440)]],[first,rows],
    ['2026-07-02',[event('SB',0,night+extraDrive),event('ON',night+extraDrive,600),event('OFF',600,1440)]]];
}

test('qualified overnight rest clears the 21:01–22:33 window from the quarter and the daily signed review',()=>{
  for (const morning of ['SB','OFF']) {
    const state=fixture(splitDuty({morning})), before=structuredClone(state);
    assert.deepEqual(codes(checks(state),'window'),[]);
    assert.deepEqual(signedDayWindowFindings(state,first,settings.asOf),[]);
    assert.deepEqual(state,before);
  }
});

test('pending, missing, unsigned or disconnected rest does not clear signed driving; daily shows the identical time',()=>{
  const next='2026-07-02';
  for (const mode of ['short','missing','unsigned','gap','timezone','changed']) {
    const entries=splitDuty({night:mode==='short'?358:359});
    if(mode==='missing') entries.pop();
    if(mode==='gap') entries[2][1][0].startMin=1;
    const state=fixture(entries);
    if(mode==='unsigned') state.certifyStatus[next]='Needs signature';
    if(mode==='changed') state.signatureByDay[next].certifiedContent.events[0].endMin++;
    if(mode==='timezone') {
      state.homeTerminalTimeZone='America/Chicago';
      delete state.signatureByDay[next];
      state.signatureByDay[next]=createCertificationRecord(state,next,{driverName:'Driver A',signatureDataUrl:'fixture',now:11});
    }
    const quarter=codes(checks(state),'window').filter(f=>f.date===first);
    const daily=signedDayWindowFindings(state,first,settings.asOf);
    assert.deepEqual(quarter.map(f=>[f.startMin,f.endMin]),[[1261,1353]],mode);
    assert.deepEqual(daily.map(f=>[f.code,f.startMin,f.endMin]),[['window',1261,1353]],mode);
    const events=[{id:'other',status:'D',startMin:1200,endMin:1261},{id:'review',status:'D',startMin:1261,endMin:1353}];
    const [warning]=additionalSignedWindowRanges(daily,[],events);
    assert.equal(warning.eventId,'review');assert.equal(warning.signedEvidence,true);
    assert.deepEqual(additionalSignedWindowRanges(daily,[{type:'window14',startMin:1250,endMin:1353}],events),[]);
    assert.deepEqual(additionalSignedWindowRanges(daily,[{type:'window14',startMin:1300,endMin:1310}],events)
      .map(r=>[r.startMin,r.endMin]),[[1261,1300],[1310,1353]]);
  }
});

test('a real one-minute 11-hour excess survives a completed 14-hour split',()=>{
  const state=fixture(splitDuty({extraDrive:7}));
  assert.deepEqual(codes(checks(state),'window'),[]);
  assert.deepEqual(codes(checks(state),'drive').map(f=>[f.startMin,f.endMin]),[[1359,1360]]);
});
