import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {register} from 'node:module';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {pickupFiles,pickupDraft,rememberPickup,selectedPacket} from '../../app/operator/pickupWizard.js';
import {oneTapDeliverySelection} from '../../app/operator/deliveryWizard.js';

globalThis.React=React;
register(new URL('../test-jsx-loader.mjs',import.meta.url));
register(new URL('./step3.css-loader.mjs',import.meta.url));
const {default:StopWizardSteps}=await import('../../app/operator/StopWizardSteps.jsx');
const {PickupActions,FileGallery}=await import('../../app/operator/WizardDocuments.jsx');
const {bolNotice}=await import('../../app/operator/PickupBolNotice.jsx');
const source=name=>readFileSync(new URL('../../app/operator/'+name,import.meta.url),'utf8');
const render=(step,compact=true)=>renderToStaticMarkup(React.createElement(StopWizardSteps,{
 label:'Pickup',step,compact,place:'Example shipper',loadNumber:'TEST-1',
 completedSteps:[true,false,false,false],onStep:()=>{},blocked:false,
}));

test('driver sees three stages and legacy internal step four is displayed as step three',()=>{
 const docs=render(2);
 assert.match(docs,/Step 2 of 3/);
 assert.match(docs,/Check-in/);
 assert.match(docs,/Documents/);
 assert.match(docs,/Finish/);
 assert.doesNotMatch(docs,/Review/);
 assert.equal((docs.match(/<button /g)||[]).length,3);
 assert.match(render(4),/Step 3 of 3/);
 assert.match(render(3),/Step 3 of 3/);
 assert.match(render(2,false),/Step 2 of 4/);
});
test('cargo and seal can be added before the BOL without losing saved files',()=>{
 const bol={id:'b',load_id:'load',kind:'bol',is_ready:true,sha256:'b',byte_size:100};
 const cargo={id:'c',load_id:'load',kind:'supporting',attachment_kind:'cargo',is_ready:true,sha256:'c',byte_size:100};
 const seal={...cargo,id:'s',attachment_kind:'seal',sha256:'s'};
 let rows=pickupFiles('load',[cargo,seal]);
 assert.equal(rows.length,2);
 assert.match(selectedPacket(rows,new Set()).issue,/BOL/);
 rows=pickupFiles('load',[...rows,bol]);
 assert.deepEqual(selectedPacket(rows,new Set()).files.map(f=>f.id),['b','c','s']);
 assert.deepEqual(selectedPacket(rows,new Set(['c'])).files.map(f=>f.id),['b','s']);
});
test('selection survives a new session, including previously removed photos',()=>{
 const values=new Map();
 const store=()=>({getItem:k=>values.get(k)||null,setItem:(k,v)=>values.set(k,v),removeItem:k=>values.delete(k)});
 const local=Object.getOwnPropertyDescriptor(globalThis,'localStorage'),session=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
 try{
   Object.defineProperty(globalThis,'localStorage',{configurable:true,value:store()});
   Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{getItem:()=>null,setItem:()=>{},removeItem:()=>{}}});
   rememberPickup('rr:load:pickup:driver',2,new Set(['photo-2']),'stamp');
   assert.deepEqual(pickupDraft('rr:load:pickup:driver'),{version:2,step:2,exclude:['photo-2'],reviewKey:'stamp'});
   rememberPickup('rr:load:pickup:driver',null,new Set());
   assert.deepEqual(pickupDraft('rr:load:pickup:driver'),{step:2,exclude:[]});
 }finally{
   for(const [key,descriptor] of [['localStorage',local],['sessionStorage',session]]){
     if(descriptor)Object.defineProperty(globalThis,key,descriptor);else delete globalThis[key];
   }
 }
});
test('driver pickup has a dedicated camera, repeatable multi-select and BOL fallback',()=>{
 const actions=props=>renderToStaticMarkup(React.createElement(PickupActions,{picker:{current:null},...props}));
 const html=actions({});
 assert.equal((html.match(/<button /g)||[]).length,3);
 assert.equal((html.match(/<svg /g)||[]).length,3);
 assert.match(html,process.env.NEXT_PUBLIC_OPERATOR_POD_SCANNER==='false'?/Add BOL/:/Scan BOL/);
 assert.match(html,/>Add photo<\/button>/);
 assert.match(html,/>Import photos<\/button>/);
 assert.match(html,/Cargo, seal/);
 const inputs=html.match(/<input [^>]*>/g);
 assert.equal(inputs.length,3);
 const camera=inputs.find(input=>input.includes('Take pickup photo'));
 const library=inputs.find(input=>input.includes('Choose pickup photos'));
 assert.match(camera,/capture="environment"/);
 assert.doesNotMatch(camera,/multiple/);
 assert.match(library,/multiple/);
 assert.doesNotMatch(library,/capture=/);
 assert.equal((html.match(/<input [^>]*multiple/g)||[]).length,2);
 assert.match(html,/accept="image\/\*"/);
 assert.match(html,/application\/pdf/);
 assert.equal((actions({disabled:true}).match(/<button [^>]*disabled/g)||[]).length,3);
 assert.equal((actions({uploading:true}).match(/<button [^>]*disabled/g)||[]).length,1);
});
test('driver warnings use this BOL only, including its pending phone-to-server ID change',()=>{
 const item={id:'server',hash:'original'},row={documentId:'server',sha256:'original',status:'review',fields:['po_number','weight']};
 const alert=bolNotice([item],[row]);
 assert.ok(alert.flag);
 assert.match(alert.lines.join(' '),/PO number, weight/);
 assert.ok(bolNotice([{...item,id:'phone',pending:true}],[row]).flag);
 assert.ok(!bolNotice([item],[{...row,sha256:'wrong'}]).flag);
 assert.ok(!bolNotice([item],[{...row,documentId:'other'}]).flag);
 assert.ok(bolNotice([item],[{...row,status:'reading'}]).refresh);
 for(const status of ['missing_rate','unclear','unavailable','budget']){
   const notice=bolNotice([item],[{...row,status}]);
   assert.match(notice.lines.join(' '),/manually/);
   assert.ok(!notice.flag);
 }
});
test('driver can review both previous photo types together without changing the saved packet',()=>{
 const docs=['cargo','seal','cargo'].map((attachment_kind,i)=>({id:String(i),kind:'supporting',attachment_kind,
   load_id:'load',file_name:i+'.jpg',is_ready:true,mime_type:'image/jpeg',sha256:String(i)}));
 const html=renderToStaticMarkup(React.createElement(FileGallery,{kind:'photo',compact:true,docs,client:{},
   excluded:new Set(['2']),onToggle:()=>{}}));
 assert.match(html,/Preview Photo 1/);
 assert.match(html,/Preview Photo 2/);
 assert.doesNotMatch(html,/Preview (Cargo|Seal|Photo 3)/);
 assert.match(html,/Undo/);
 assert.deepEqual(docs.map(doc=>doc.attachment_kind),['cargo','seal','cargo']);
});
test('two driver galleries keep one-tap Finish and existing recovery guards',()=>{
 const f=source('PickupWizardFiles.jsx'),pickup=source('PickupWizard.jsx'),delivery=source('DeliveryWizard.jsx');
 const driver=f.split(': grouped ? <>')[1].split('</> : <>')[0];
 assert.match(driver,/<PickupActions [^>]*picker=\{bol\} scan=\{openScanner\}/);
 assert.doesNotMatch(driver,/<FileSources|category="(cargo|seal)"/);
 assert.match(driver,/<DocumentCard category="bol" required>[\s\S]*?sectionGallery\('bol',paperFiles\)[\s\S]*?<\/DocumentCard>/);
 assert.match(driver,/<DocumentCard category="photo">[\s\S]*?sectionGallery\('photo',photos\)[\s\S]*?<\/DocumentCard>/);
 assert.match(f,/photos=grouped\?relevant\.filter\(doc=>\['cargo','seal'\]\.includes\(doc\.attachment_kind\)\)/);
 assert.match(f,/purpose="bol" continuousBol/);
 assert.match(pickup,/primary\(driverAction,finishDocuments,/);
 assert.match(pickup,/primary\('Finish',finishDocuments/);
 assert.match(pickup,/await send\(true\)/);
 assert.match(pickup,/await verifyRecoveredDocuments\(\)/);
 assert.match(pickup,/receiptComplete && !approval && canFinish/);
 assert.match(delivery,/<DocumentCard category="pod" required>[\s\S]*?\{gallery\}[\s\S]*?<\/DocumentCard>/);
 assert.match(delivery,/primary\(finishText,\s*finishDocuments,/);
 assert.match(delivery,/noSend\?'Finish delivery':'Finish & send'/);
 assert.match(delivery,/await sendAndFinish\(confirmUnloaded\)/);
 assert.match(delivery,/await verifyRecoveryComplete\(\)/);
 assert.match(delivery,/oneTapDeliverySelection/);
});
test('already submitted delivery originals are not sent twice',()=>{
 const pod=id=>({id,kind:'pod',is_ready:true,operator_visible:true,byte_size:100,file_name:id+'.pdf'});
 const selected=oneTapDeliverySelection([pod('sent'),pod('new')],new Set(),new Set(['sent']));
 assert.deepEqual(selected.pending.map(d=>d.id),['new']);
});

test('large pickup galleries keep photos on the load while the one-email limit applies only to the selection',()=>{
 const bol={id:'bol',load_id:'load',kind:'bol',is_ready:true,sha256:'bol',byte_size:100};
 const photos=Array.from({length:36},(_,i)=>({id:String(i),load_id:'load',kind:'supporting',
   attachment_kind:'cargo',is_ready:true,sha256:'photo-'+i,byte_size:100}));
 const docs=pickupFiles('load',[bol,...photos]);
 const all=selectedPacket(docs,new Set());
 assert.equal(all.files.length,37);
 assert.match(all.issue,/25.*18 MB/);
 const selected=selectedPacket(docs,new Set(photos.slice(24).map(d=>d.id)));
 assert.equal(selected.files.length,25);
 assert.equal(selected.issue,'');
 assert.equal(docs.length,37);
});
