import test from 'node:test';
import assert from 'node:assert/strict';
import {RULES,assess,checklist,yearDue,auditIndex,closedQuarter,archiveCoverage,recentQuarterCoverage,validServiceHistory,parseArchiveGaps,automaticQuarterTimeline} from '../../app/operator/complianceCore.js';
const c=RULES.find(r=>r.key==='cdl');
const evidence={id:'a',requirement:'cdl',uploaded:true,decision:'verified',document_on:'2026-01-01',verified_on:'2026-01-02',due_on:'2026-12-31'};
test('expiry, pending and interrupted upload never become verified',()=>{assert.equal(assess(c,[evidence],'2026-12-12').status,'expiring');assert.equal(assess(c,[evidence],'2027-01-01').status,'expired');assert.equal(assess(c,[{...evidence,decision:null}],'2026-12-12').status,'pending');assert.equal(assess(c,[{...evidence,uploaded:false}],'2026-12-12').status,'incomplete');assert.equal(assess(c,[{...evidence,due_on:null}],'2026-12-12').status,'review');});
test('renewal never erases prior valid original',()=>{const fresh={...evidence,id:'b',decision:null};assert.equal(assess(c,[evidence,fresh],'2026-12-12').current.id,'a');assert.equal(assess(c,[evidence,fresh],'2026-12-12').pending,true);});
test('annual calendar arithmetic and conditional requirements',()=>{assert.equal(yearDue('2024-02-29'),'2025-02-28');assert.equal(checklist({workspace_kind:'carrier'},[],'2026-12-12').some(x=>x.key==='lease'),false);assert.equal(checklist({workspace_kind:'leased'},[],'2026-12-12').some(x=>x.key==='lease'),true);assert.equal(checklist({workspace_kind:'leased'},[],'2026-12-12',['previous7']).some(x=>x.key==='previous7'),true);});
test('audit preserves rejected originals; no private notes in index',()=>{const rows=auditIndex([{...evidence,decision:'rejected',note:'internal'},{...evidence,id:'b',uploaded:false}],['cdl'],'2026-01-01','2026-12-31');assert.equal(rows.length,1);assert.equal(rows[0].id,'a');assert.equal('note' in rows[0],false);assert.equal('decision' in rows[0],false);});
test('quarter coverage does not accept stale or partial archives',()=>{const q=closedQuarter('2026-12-12');assert.deepEqual(q,{start:'2026-07-01',end:'2026-09-30'});assert.equal(closedQuarter('2026-01-01').start,'2025-10-01');const a={...evidence,requirement:'hos_archive',document_on:'2026-10-01',verified_on:'2026-10-02',coverage_checked:true,coverage_start:q.start,coverage_end:'2026-08-31'};const rule=RULES.find(r=>r.key==='hos_archive');assert.equal(assess(rule,[a],'2026-12-12').status,'review');assert.equal(archiveCoverage([a],'2026-12-12').missing,30);assert.equal(assess(rule,[a,{...a,coverage_start:'2026-09-01',coverage_end:q.end}],'2026-12-12',{reviewed_from:'2026-04-01',reviewed_through:'2026-09-30',periods:[{start_on:'2026-07-01',end_on:'2026-09-30'}]}).status,'verified');});

test('manual import reports both previous quarters without inventing coverage',()=>{const a={coverage_start:'2026-07-01',coverage_end:'2026-09-30'};const [latest,previous]=recentQuarterCoverage([a],'2026-12-12');assert.equal(latest.missing,0);assert.equal(previous.start,'2026-04-01');assert.equal(previous.end,'2026-06-30');assert.equal(previous.missing,91);});

test('confirmed service dates, genuine gaps and unreviewed dates remain distinct',()=>{
 const today='2026-12-12',h={reviewed_from:'2026-04-01',reviewed_through:'2026-09-30',periods:[{start_on:'2026-08-01',end_on:'2026-09-30'}]};
 assert.equal(validServiceHistory(h),true);assert.equal(validServiceHistory({...h,periods:[...h.periods,...h.periods]}),false);
 const a={...evidence,requirement:'hos_archive',document_on:'2026-10-01',verified_on:'2026-10-02',coverage_checked:true,coverage_start:'2026-08-01',coverage_end:'2026-09-30',coverage_gaps:['2026-08-15']};
 const r=RULES.find(x=>x.key==='hos_archive');
 let s=assess(r,[a],today,h);assert.equal(s.archive.missing,1);assert.deepEqual(s.archive.missing_days,['2026-08-15']);assert.equal(s.archive.outside,31);assert.equal(s.quarters[1].missing,0);assert.equal(s.status,'review');
 assert.equal(assess(r,[{...a,coverage_gaps:[]}],today,h).status,'verified');
 assert.equal(assess(r,[{...a,coverage_checked:false,coverage_gaps:[]}],today,h).archive.missing,61);
 assert.equal(assess(r,[{...a,coverage_gaps:[]}],today,null).archive.unknown,92);
 assert.deepEqual(parseArchiveGaps('2026-08-15, 2026-08-15','2026-08-01','2026-09-30'),['2026-08-15']);assert.throws(()=>parseArchiveGaps('2026-10-01','2026-08-01','2026-09-30'));
});

test('automatic owner archive shows partial and absent quarters and preserves versions',()=>{
 const rows=[{id:'old',quarter_start:'2026-07-01',quarter_end:'2026-09-30',source_revision:1,captured_at:'2026-10-01',day_count:1,absent_days:['2026-07-02']},{id:'new',quarter_start:'2026-07-01',quarter_end:'2026-09-30',source_revision:2,captured_at:'2026-10-02',day_count:92,absent_days:[]}];
 const q=automaticQuarterTimeline(rows,'2026-12-12');
 assert.equal(q.length,2);assert.equal(q[0].latest.id,'new');assert.equal(q[0].status,'saved');assert.equal(q[0].versions.length,2);assert.equal(q[1].status,'missing');
 assert.equal(automaticQuarterTimeline([rows[0]],'2026-12-12')[0].status,'partial');
 assert.equal(automaticQuarterTimeline([{...rows[1],absent_days:undefined}],'2026-12-12')[0].status,'partial');
});
