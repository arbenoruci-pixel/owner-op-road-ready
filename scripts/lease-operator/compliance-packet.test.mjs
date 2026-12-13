import test from 'node:test';
import assert from 'node:assert/strict';
import {auditRange,dateRelation,planPacket,ucrReceiptRelation} from '../../app/operator/compliancePacketCore.js';
const base={source:'wallet',id:'one',file_name:'../a.pdf',byte_size:20,sha256:'a'.repeat(64),categories:['receipts'],references:['a'],date_scope:'unconfirmed'};
test('bounded scope and uncertainty never silently disappear',()=>{assert.equal(auditRange('2026-01-01','2026-12-12','2026-12-12'),true);assert.equal(auditRange('2025-01-01','2026-12-12','2026-12-12'),false);assert.equal(dateRelation([null],'2026-12-01','2026-12-05'),'unconfirmed');assert.equal(dateRelation(['2026-11-29','2026-12-07'],'2026-12-01','2026-12-05'),'overlap');});
test('source link deduplication preserves all categories and references',()=>{const p=planPacket([base,{...base,categories:['settlements'],references:['b']}],40);assert.equal(p.manifest.length,1);assert.deepEqual(p.manifest[0].categories,['receipts','settlements']);assert.deepEqual(p.manifest[0].references,['a','b']);assert.ok(!p.manifest[0].path.split('/').includes('..'));});
test('no silent omission of large originals and no fake valid checksums',()=>{const p=planPacket([base,{...base,id:'two',byte_size:30},{...base,id:'three',byte_size:50}],40);assert.equal(p.parts.length,2);assert.equal(p.oversize.length,1);assert.equal(p.manifest.length,3);assert.equal(p.manifest[2].part,null);assert.throws(()=>planPacket([{...base,sha256:''}]));assert.throws(()=>planPacket([base,{...base,sha256:'b'.repeat(64)}]));});
test('audit manifest excludes internal review metadata',()=>{const p=planPacket([{...base,note:'private',decision:'rejected',row:{object_path:'secret'}}]);assert.equal(p.manifest[0].note,undefined);assert.equal(p.manifest[0].decision,undefined);assert.equal(p.manifest[0].row,undefined);});

test('requested UCR proof is year-specific, carrier-scoped and independent of review state',()=>{
 const doc={operator_id:'owner',category:'permit',slot_key:'permit.ucr.2027',is_ready:true,issued_on:'2026-11-19',expires_on:'2027-12-31'};
 assert.equal(ucrReceiptRelation(doc,'owner','2026-11-01','2026-12-01'),'registration_reference');
 assert.equal(ucrReceiptRelation(doc,'owner','2027-02-01','2027-03-01'),'registration_reference');
 assert.equal(ucrReceiptRelation(doc,'owner','2026-01-01','2026-10-01'),'outside');
 assert.equal(ucrReceiptRelation({...doc,decision:'rejected'},'owner','2027-01-01','2027-12-31'),'registration_reference');
 assert.equal(ucrReceiptRelation({...doc,expires_on:null},'owner','2027-01-01','2027-12-31'),'unconfirmed');
 assert.equal(ucrReceiptRelation(doc,'other','2027-01-01','2027-12-31'),null);
 assert.equal(ucrReceiptRelation({...doc,is_ready:false},'owner','2027-01-01','2027-12-31'),null);
 assert.equal(ucrReceiptRelation({...doc,slot_key:'permit.ifta.2027'},'owner','2027-01-01','2027-12-31'),null);
});
