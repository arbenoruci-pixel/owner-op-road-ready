import test from 'node:test';
import assert from 'node:assert/strict';
import {savedDayCheck,scanSnapshot,validRange,observationRows,scanArrivals} from '../../app/operator/complianceCoverage.js';
const complete={day:'2026-12-01',certification:'Certified',events:[{start:0,end:480,status:'SB'},{start:480,end:960,status:'D'},{start:960,end:1440,status:'OFF'}]};
test('a full saved day is inspected without modifying originals',()=>{const before=JSON.stringify(complete);assert.deepEqual(savedDayCheck(complete),[]);assert.equal(JSON.stringify(complete),before);});
test('a display-only segment never fills missing raw coverage',()=>{const x={...complete,events:[{start:0,end:480,status:'OFF',synthetic:true},{start:480,end:1440,status:'ON'}]};assert.ok(savedDayCheck(x).includes('raw_coverage_gap'));});
test('overlap, reconstructed data and unsigned days remain observations',()=>{const x={...complete,certification:'Needs Recertification',events:[{start:0,end:900,status:'OFF'},{start:800,end:1440,status:'D',estimated:true}]};assert.deepEqual(savedDayCheck(x),['certification_needs_review','raw_coverage_overlap','reconstructed_event_needs_evidence']);});
test('absent days remain unknown, current day and long windows rejected',()=>{const x=scanSnapshot({revision:1,days:[complete]},'2026-12-01','2026-12-02','2026-12-03');assert.equal(x.checked,1);assert.deepEqual(x.findings,[{day:'2026-12-02',code:'missing_day_record',revision:1}]);assert.equal(validRange('2026-12-01','2026-12-03','2026-12-03'),false);assert.equal(validRange('2025-01-01','2026-12-01','2026-12-03'),false);assert.equal(scanSnapshot(null,'2026-12-01','2026-12-02','2026-12-03').available,false);assert.equal(observationRows('x',x.findings)[0].source_revision,1);});

test('arrival cross-check is read-only, timezone-confirmed and excludes stale/unaccepted evidence',()=>{
 const snap={revision:5,updated_at:'2026-01-03T00:00:00Z',days:[{day:'2026-01-01',events:[{start:0,end:1440,status:'OFF'}]}]};
 const a={id:'a',load_number:'REAL-1',kind:'pickup',status:'accepted',owner_reported:true,arrived_at:'2026-01-01T16:00:00Z'};
 const before=JSON.stringify(snap);
 const result=scanArrivals(snap,[a,{...a,id:'b',status:'pending'},{...a,id:'c',owner_reported:false},{...a,id:'d',arrived_at:'2026-01-03T16:00:00Z'}],'2026-01-01','2026-01-04','2026-01-05',{confirmedChicago:true});
 assert.equal(result.checked,1);assert.equal(result.skipped,3);assert.equal(result.findings[0].code,'arrival_rest_status_review');assert.equal(result.findings[0].source_ref,'a');assert.equal(JSON.stringify(snap),before);
 assert.equal(scanArrivals(snap,[a],'2026-01-01','2026-01-01','2026-01-02').findings.length,0);
 assert.equal(scanArrivals({...snap,days:[{day:'2026-01-01',events:[{start:590,end:1440,status:'OFF'}]}]},[a],'2026-01-01','2026-01-01','2026-01-02',{confirmedChicago:true}).findings.length,0);
 assert.equal(scanArrivals({...snap,days:[]},[a],'2026-01-01','2026-01-01','2026-01-02',{confirmedChicago:true}).findings[0].code,'arrival_no_raw_event');
});
