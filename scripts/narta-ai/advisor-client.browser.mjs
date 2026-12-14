// Synthetic browser regression for actual React advisor invalidation and races.
// No account, external requests, provider calls or application records.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {createRequire} from 'node:module';
import {chromium} from 'playwright';
const require=createRequire(import.meta.url);
const {transformSync}=require('next/dist/build/swc/index.js');
const root=process.cwd();
const component=transformSync(fs.readFileSync('app/operator/NartaCaseAdvisor.jsx','utf8'),{
 filename:'app/operator/NartaCaseAdvisor.jsx',jsc:{parser:{syntax:'ecmascript',jsx:true},target:'es2022',transform:{react:{runtime:'classic'}}},module:{type:'es6'}
}).code;
const html=`<!doctype html><div id="root"></div>
<script src="/react.js"></script><script src="/react-dom.js"></script>
<script type="importmap">{"imports":{"react":"/react-shim.js"}}</script>
<script type="module">
import Advisor from '/app/operator/NartaCaseAdvisor.jsx';
import {relatedAdviceEvidence,adviceContextIdentity} from '/lib/narta-ai/advisor-context.js';
const client={auth:{getSession:async()=>({data:{session:{access_token:'synthetic'}}})}};
const item={loadId:'load',operatorId:'driver',memoId:'memo',messageId:'message',loadStatus:'assigned',archived:false,category:'temperature',quote:'RC 50F BOL 55F',receivedAt:'2026-12-14T00:00:00Z'};
const related={...item,memoId:'related',messageId:'reply',quote:'Current broker reply',receivedAt:'2026-12-14T00:01:00Z'};
window.fixture={item,rows:[item,related],pending:[]};
window.fetch=async()=>new Promise((resolve,reject)=>fixture.pending.push({resolve,reject,contextKey:adviceContextIdentity(fixture.item,relatedAdviceEvidence(fixture.item,fixture.rows))}));
const app=ReactDOM.createRoot(document.getElementById('root'));
window.renderFixture=(patch={},rows)=>{fixture.item={...fixture.item,...patch};fixture.rows=rows||fixture.rows.map(x=>x.memoId==='memo'?fixture.item:x);ReactDOM.flushSync(()=>app.render(React.createElement(Advisor,{client,evidence:fixture.item,contextRows:fixture.rows,solution:null})));};
window.resolveAdvice=(index,label,wrong=false)=>{const pending=fixture.pending[index];pending.resolve(Response.json({advice:{risk:label,recommended:'Review',alternative:'Ask dispatch',proof:'Current evidence',draft:''},cached:true,contextKey:wrong?'different server context':pending.contextKey}));};
renderFixture();window.ready=true;
</script>`;
const server=http.createServer((req,res)=>{
 res.setHeader('Cache-Control','no-store');
 const url=new URL(req.url,'http://localhost').pathname;
 if(url==='/'){res.setHeader('Content-Type','text/html');res.end(html);return;}
 res.setHeader('Content-Type','text/javascript');
 if(url==='/react.js')res.end(fs.readFileSync('node_modules/react/umd/react.development.js'));
 else if(url==='/react-dom.js')res.end(fs.readFileSync('node_modules/react-dom/umd/react-dom.development.js'));
 else if(url==='/react-shim.js')res.end('export default window.React; export const {useState,useRef,useEffect}=window.React;');
 else if(url==='/app/operator/NartaCaseAdvisor.jsx')res.end(component);
 else if(url==='/app/operator/nartaDashboard.module.css')res.end('export default {};');
 else if(['/lib/narta-ai/advisor-context.js','/lib/narta-ai/advisor-policy.js'].includes(url))res.end(fs.readFileSync(path.join(root,url)));
 else{res.statusCode=404;res.end();}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const browser=await chromium.launch({headless:true});
try{
 const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto('http://127.0.0.1:'+server.address().port);await page.waitForFunction(()=>window.ready);
 const open=async()=>{if(!await page.locator('details').first().evaluate(x=>x.open))await page.getByText('Recommended solution',{exact:true}).click();};
 const request=async count=>{await open();await page.getByRole('button',{name:'Ask AI for case-specific advice'}).click();await page.waitForFunction(n=>fixture.pending.length===n,count);};
 await request(1);await page.evaluate(()=>resolveAdvice(0,'INITIAL ADVICE'));await page.getByText('INITIAL ADVICE').waitFor();
 await page.evaluate(()=>renderFixture({category:'delay'}));
 assert.equal(await page.getByText('INITIAL ADVICE').count(),0);
 await request(2);
 await page.evaluate(()=>renderFixture({},[fixture.item,{...fixture.rows[1],quote:'New written broker resolution'}]));
 await request(3);await page.evaluate(()=>resolveAdvice(2,'CURRENT ADVICE'));await page.getByText('CURRENT ADVICE').waitFor();
 await page.evaluate(()=>resolveAdvice(1,'STALE RESPONSE'));
 await page.waitForTimeout(50);assert.equal(await page.getByText('STALE RESPONSE').count(),0);
 assert.equal(await page.getByText('CURRENT ADVICE').count(),1);
 await page.evaluate(()=>renderFixture({},[...fixture.rows].reverse()));
 assert.equal(await page.getByText('CURRENT ADVICE').count(),1);
 assert.equal(await page.getByRole('button',{name:'AI analysis available'}).isDisabled(),true);
 await page.evaluate(()=>renderFixture({loadStatus:'picked_up'}));
 assert.equal(await page.getByText('CURRENT ADVICE').count(),0);
 await request(4);await page.evaluate(()=>resolveAdvice(3,'SERVER CHANGED',true));
 await page.getByRole('alert').waitFor();assert.equal(await page.getByText('SERVER CHANGED').count(),0);
 assert.match(await page.getByRole('alert').textContent(),/case evidence changed/);
 assert.equal(await page.getByRole('button',{name:'Ask AI for case-specific advice'}).isDisabled(),false);
 assert.deepEqual(errors,[]);
 console.log('PASS — actual React advisor clears selected/related changes, ignores stale responses, preserves identical context and rejects mismatched server context.');
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
