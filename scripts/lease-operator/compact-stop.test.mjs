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
test('driver gallery sits in each category, with one-tap Finish and existing recovery guards',()=>{
 const f=source('PickupWizardFiles.jsx'),pickup=source('PickupWizard.jsx'),delivery=source('DeliveryWizard.jsx');
 for(const kind of ['bol','cargo','seal']){
   const pattern=new RegExp('<DocumentCard category="'+kind+'"[\\s\\S]*?sectionGallery\\(\\x27'+kind+'\\x27\\)[\\s\\S]*?</DocumentCard>');
   assert.match(f,pattern);
 }
 assert.match(pickup,/primary\('Finish',finishDocuments/);
 assert.match(pickup,/await send\(true\)/);
 assert.match(pickup,/await verifyRecoveredDocuments\(\)/);
 assert.match(pickup,/receiptComplete && !approval && canFinish/);
 assert.match(delivery,/<DocumentCard category="pod" required>[\s\S]*?\{gallery\}[\s\S]*?<\/DocumentCard>/);
 assert.match(delivery,/primary\('Finish',finishDocuments/);
 assert.match(delivery,/await sendAndFinish\(\)/);
 assert.match(delivery,/await verifyRecoveryComplete\(\)/);
 assert.match(delivery,/oneTapDeliverySelection/);
});
test('already submitted delivery originals are not sent twice',()=>{
 const pod=id=>({id,kind:'pod',is_ready:true,operator_visible:true,byte_size:100,file_name:id+'.pdf'});
 const selected=oneTapDeliverySelection([pod('sent'),pod('new')],new Set(),new Set(['sent']));
 assert.deepEqual(selected.pending.map(d=>d.id),['new']);
});
