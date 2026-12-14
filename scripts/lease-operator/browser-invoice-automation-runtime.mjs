// Actual settings component, synthetic RPC state, loopback-only browser.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import {createRequire} from 'node:module';
import {chromium} from 'playwright';

const require=createRequire(import.meta.url);
const {transformSync}=require('next/dist/build/swc/index.js');
const html=`<!doctype html><html><body><div id="root"></div>
<script src="/react.js"></script><script src="/react-dom.js"></script>
<script type="importmap">{"imports":{"react":"/react-shim.js"}}</script>
<script type="module">
import Automation from '/InvoiceAutomation.jsx';
window.fixture={calls:[],enabled:false,mode:'normal',opened:[],release:null};
const status=()=>({owner:true,enabled:fixture.enabled,future_only:true,recipient:'ffg@firstlinefundinggroup.com',loads:[
 {load_id:'fixture-new',load_number:'F-701',status:'ready',blocking_reasons:[]},
 {load_id:'fixture-submitted',load_number:'F-702',status:'submitted',blocking_reasons:[]}
]});
const client={rpc:async(name,args)=>{
 fixture.calls.push({name,args});
 if(name==='rr_company_auto_invoice_set'){
  if(typeof args?.p_enabled!=='boolean')throw Error('invalid_fixture_write');
  if(fixture.mode==='pending')await new Promise(resolve=>fixture.release=resolve);
  fixture.enabled=args.p_enabled;
  if(fixture.mode==='ambiguous')throw Error('Synthetic response lost after write');
  if(fixture.mode==='rpc-error')return {data:null,error:{message:'Synthetic RPC failure'}};
 }else if(name!=='rr_company_auto_invoice_status')throw Error('unexpected_rpc');
 const value=status();
 if(fixture.mode==='malformed')value.future_only=false;
 return {data:value,error:null};
}};
ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(Automation,{client,openInvoice:id=>fixture.opened.push(id)}));
window.ready=true;
</script></body></html>`;
const server=http.createServer((req,res)=>{
 const path=new URL(req.url,'http://localhost').pathname;
 res.setHeader('Cache-Control','no-store');
 if(path==='/'){res.setHeader('Content-Type','text/html');res.end(html);return;}
 res.setHeader('Content-Type','text/javascript');
 if(path==='/react.js')res.end(fs.readFileSync('node_modules/react/umd/react.development.js'));
 else if(path==='/react-dom.js')res.end(fs.readFileSync('node_modules/react-dom/umd/react-dom.development.js'));
 else if(path==='/react-shim.js')res.end('export default window.React; export const {useState,useRef}=window.React;');
 else if(path==='/nartaDashboard.module.css')res.end('export default {};');
 else if(path==='/InvoiceAutomation.jsx')res.end(transformSync(fs.readFileSync('app/operator/InvoiceAutomation.jsx','utf8'),{
  filename:path,jsc:{parser:{syntax:'ecmascript',jsx:true},target:'es2022',transform:{react:{runtime:'classic'}}},module:{type:'es6'},
 }).code);
 else{res.statusCode=404;res.end('unexpected_module');}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const origin='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({headless:true});
try{
 const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[],external=[];
 page.on('pageerror',error=>errors.push(error.message));
 await page.route('**/*',route=>{
  if(new URL(route.request().url()).origin===origin)return route.continue();
  external.push(route.request().url());return route.abort();
 });
 await page.goto(origin);await page.waitForFunction(()=>window.ready);
 const summary=page.locator('summary');await summary.waitFor();
 assert.deepEqual(await page.evaluate(()=>fixture.calls),[],'collapsed settings are read only and lazy');
 await summary.click();
 const toggle=page.getByRole('checkbox',{name:'Automatically send reviewed invoices to FirstLine',exact:true});
 await toggle.waitFor();assert.equal(await toggle.isChecked(),false);
 assert.deepEqual(await page.evaluate(()=>fixture.calls.map(row=>row.name)),['rr_company_auto_invoice_status']);
 const text=await page.locator('body').innerText();
 assert.match(text,/Applies to deliveries completed after enabling/);
 assert.match(text,/Existing invoices are excluded/);
 assert.match(text,/Submitted · awaiting FirstLine receipt/);
 assert.doesNotMatch(text,/\bPaid\b/);
 await page.getByRole('button',{name:'Review invoice',exact:true}).first().click();
 assert.deepEqual(await page.evaluate(()=>fixture.opened),['fixture-new']);

 await page.evaluate(()=>fixture.mode='pending');
 await toggle.click();await page.waitForFunction(()=>typeof fixture.release==='function');
 assert.equal(await toggle.isDisabled(),true,'a pending change cannot be submitted twice');
 assert.equal(await page.getByRole('button',{name:'Checking…',exact:true}).isDisabled(),true);
 assert.equal(await page.evaluate(()=>fixture.calls.filter(row=>row.name==='rr_company_auto_invoice_set').length),1);
 await page.evaluate(()=>{fixture.mode='normal';fixture.release();});
 await page.waitForFunction(()=>document.querySelector('input[type=checkbox]')?.checked===true);
 assert.match(await summary.innerText(),/ON/);
 assert.equal(await page.evaluate(()=>fixture.enabled),true);
 await toggle.click();await page.waitForFunction(()=>document.querySelector('input[type=checkbox]')?.checked===false&&!document.querySelector('input[type=checkbox]')?.disabled);
 assert.equal(await page.evaluate(()=>fixture.enabled),false);
 assert.match(await summary.innerText(),/OFF/);

 await page.evaluate(()=>fixture.mode='ambiguous');
 await toggle.click();await page.getByRole('alert').waitFor();
 assert.equal(await toggle.count(),0,'a lost write response clears the unverified setting');
 assert.doesNotMatch(await summary.innerText(),/\b(?:ON|OFF)\b/);
 assert.equal(await page.evaluate(()=>fixture.enabled),true,'the server may have committed an ambiguous write');
 const writes=await page.evaluate(()=>fixture.calls.filter(row=>row.name==='rr_company_auto_invoice_set').length);
 await page.evaluate(()=>fixture.mode='normal');
 await page.getByRole('button',{name:'Refresh invoice automation',exact:true}).click();
 await toggle.waitFor();assert.equal(await toggle.isChecked(),true,'explicit readback recovers the actual committed state');
 assert.equal(await page.evaluate(()=>fixture.calls.filter(row=>row.name==='rr_company_auto_invoice_set').length),writes,'refresh cannot retry a mutation');

 await page.evaluate(()=>fixture.mode='rpc-error');
 await toggle.click();await page.getByRole('alert').waitFor();
 assert.equal(await toggle.count(),0);assert.doesNotMatch(await summary.innerText(),/\b(?:ON|OFF)\b/);
 await page.evaluate(()=>fixture.mode='malformed');
 await page.getByRole('button',{name:'Refresh invoice automation',exact:true}).click();
 await page.waitForFunction(()=>!document.querySelector('button')?.disabled);
 assert.equal(await toggle.count(),0,'a response without the future-only guarantee cannot show a usable toggle');
 await page.evaluate(()=>fixture.mode='normal');
 await page.getByRole('button',{name:'Refresh invoice automation',exact:true}).click();
 await toggle.waitFor();assert.equal(await toggle.isChecked(),false);
 assert.deepEqual(errors,[]);assert.deepEqual(external,[]);
 console.log('PASS invoice automation: lazy read, ON persistence, OFF pause, locked pending write, ambiguous response readback, RPC/shape errors, future-only and submitted-not-paid labels; no external requests.');
}finally{await browser.close();await new Promise(resolve=>server.close(resolve));}
