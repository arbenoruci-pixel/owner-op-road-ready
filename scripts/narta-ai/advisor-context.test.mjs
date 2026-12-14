import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {adviceEvidenceKey} from '../../lib/narta-ai/advisor-server.js';
import {ADVISOR_POLICY_VERSION} from '../../lib/narta-ai/advisor-policy.js';
import {adviceContextIdentity,relatedAdviceEvidence} from '../../lib/narta-ai/advisor-context.js';
const item={loadId:'load',operatorId:'driver',memoId:'memo',messageId:'message',loadStatus:'assigned',archived:false,category:'temperature',quote:'RC 50F BOL 55F',receivedAt:'2026-12-14T00:00:00Z'};
const resolution={...item,memoId:'resolved',messageId:'reply',quote:'Broker confirmed the current setpoint',receivedAt:'2026-12-14T00:01:00Z'};
const identity=(x,rows=[x,resolution])=>adviceContextIdentity(x,relatedAdviceEvidence(x,rows));
test('client identity invalidates selected fields and current related context, preserving identical refreshes',()=>{
 const initial=identity(item);
 assert.equal(identity({...item},[{...resolution},{...item}]),initial);
 for(const patch of [{loadId:'other'},{operatorId:'new-driver'},{loadStatus:'picked_up'},{category:'delay'},{quote:'Corrected source'},{receivedAt:'2026-12-14T00:02:00Z'}])assert.notEqual(identity({...item,...patch}),initial);
 assert.notEqual(identity(item,[item,{...resolution,quote:'New resolution'}]),initial);
 assert.notEqual(identity(item,[item,{...resolution,archived:true}]),initial);
 assert.equal(identity(item,[item,resolution,{...resolution,loadId:'other-load'}]),initial);
});
test('shared context preserves existing durable cache keys and includes six latest active same-driver records',()=>{
 const related=relatedAdviceEvidence(item,[item,resolution]);
 const source=x=>({loadId:x.loadId,operatorId:x.operatorId,memoId:x.memoId,messageId:x.messageId,loadStatus:x.loadStatus,
 category:String(x.category||'').slice(0,80),quote:String(x.quote||'').slice(0,1500),receivedAt:String(x.receivedAt||'').slice(0,80)});
 const oldKey=createHash('sha256').update(JSON.stringify({actor:'owner',model:'model',policy:ADVISOR_POLICY_VERSION,selected:source(item),related:related.map(source)})).digest('hex');
 assert.equal(adviceEvidenceKey({actor:'owner',model:'model',item,related}),oldKey);
 const rows=Array.from({length:9},(_,i)=>({...resolution,memoId:'memo-'+i,messageId:'message-'+i,receivedAt:'2026-12-14T00:0'+i+':00Z'}));
 rows.push({...resolution,messageId:'no-date',receivedAt:null},{...resolution,operatorId:'other-driver'}, {...resolution,archived:true});
 assert.deepEqual(relatedAdviceEvidence(item,rows).map(x=>x.messageId),['message-8','message-7','message-6','message-5','message-4','message-3']);
});
