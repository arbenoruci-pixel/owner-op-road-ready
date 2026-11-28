import test from 'node:test';
import assert from 'node:assert/strict';
import {register,createRequire} from 'node:module';
import React from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
register(new URL('../test-jsx-loader.mjs',import.meta.url));register(new URL('./ui-loader.mjs',import.meta.url));
const {default:Folders}=await import('../../source/src/modules/owneros/SmartLoadFolders.jsx');
const require=createRequire(import.meta.url),renderer=process.env.TEST_RENDERER?require(process.env.TEST_RENDERER):null;
const props={loads:[{loadNo:'ACTIVE-1',status:'booked'},{loadNo:'DONE-1',status:'delivered'}],documents:[{id:'p1',clientDocumentId:'p1',type:'pod',loadNo:'DONE-1',title:'generic.jpg'}],state:{}};
test('folder list exposes active and completed trips immediately with one search',()=>{
 const html=renderToStaticMarkup(React.createElement(Folders,props));
 assert.match(html,/Active/);assert.match(html,/Completed/);assert.match(html,/ACTIVE-1/);assert.match(html,/DONE-1/);assert.match(html,/Load, BOL, broker or destination/);assert.doesNotMatch(html,/Choose week/);
 assert.match(html,/<small>Completed · /);
 assert.match(html,/<summary>New load<\/summary>/);
 assert.match(html,/>Scan rate confirmation<\/button>/);
});
test('completed folders distinguish pending originals from their missing POD',()=>{
 const previous=globalThis.sessionStorage;
 globalThis.sessionStorage={getItem:()=>'load:DONE-1',removeItem(){}};
 try{
  const pending={id:'original-1',type:'other',loadNo:'DONE-1',folderScanReview:{folderId:'load:DONE-1',requestedType:'pod'}};
  const html=renderToStaticMarkup(React.createElement(Folders,{...props,documents:[pending]}));
  assert.match(html,/aria-label="Documents needing review"/);
  assert.match(html,/POD · Needs review · DONE-1/);
  assert.match(html,/Missing: Ratecon, Pickup BOL, POD/);
  assert.match(html,/0 \/ 3 document types saved/);
 }finally{if(previous===undefined)delete globalThis.sessionStorage;else globalThis.sessionStorage=previous;}
});
test('completed folder opens its POD directly and adds fuel to the chosen folder',{skip:!renderer},async()=>{
 globalThis.window={addEventListener(){},removeEventListener(){}};globalThis.sessionStorage={getItem(){return '';},removeItem(){},setItem(){}};
 const stored={id:'saved-done-1',loadNo:'DONE-1',status:'delivered'};
 let tree,context;await renderer.act(async()=>{tree=renderer.create(React.createElement(Folders,{...props,businessStore:{loads:[stored]},onScan:c=>context=c}));});
 const label=node=>node.children.map(c=>typeof c==='string'?c:typeof c==='object'?label(c):'').join('');
 const button=pattern=>tree.root.findAllByType('button').find(b=>pattern.test(label(b)));
 await renderer.act(async()=>button(/^Completed/).props.onClick());
 await renderer.act(async()=>button(/Load DONE-1/).props.onClick());
 assert.match(JSON.stringify(tree.toJSON()),/Missing: Ratecon/);assert.match(JSON.stringify(tree.toJSON()),/Fuel receipts/);
 await renderer.act(async()=>button(/^✓POD/).props.onClick());assert.equal(globalThis.__openedDocument.id,'p1');
 await renderer.act(async()=>button(/^Scan POD$/).props.onClick());
 assert.deepEqual(context,{kind:'pod',folderId:'load:DONE-1',folderLoadId:'saved-done-1',loadNo:'DONE-1',shipmentReference:'',date:''});
 await renderer.act(async()=>button(/^Share documents$/).props.onClick());
 const share=tree.root.find(node=>node.props['aria-label']==='Share load documents');assert.equal(share.props.role,'region');
 await renderer.act(async()=>button(/Add fuel receipt/).props.onClick());assert.equal(context.loadNo,'DONE-1');assert.equal(context.kind,'fuel_receipt');
 await renderer.act(async()=>tree.unmount());
});

test('searching a reviewed BOL opens the canonical folder with its saved Ratecon',{skip:!renderer},async()=>{
 globalThis.window={addEventListener(){},removeEventListener(){}};globalThis.sessionStorage={getItem(){return '';},removeItem(){},setItem(){}};
 const load={loadNo:'31450-11788',status:'completed'},shipment={loadNo:'SH045061',shipmentReference:'SH045061',shipmentFiling:true,status:'completed'};
 const documents=[{id:'rate',type:'rate_confirmation',loadNo:load.loadNo},{id:'pod',type:'pod',shipmentReference:'SH045061'}];
 let tree,context;await renderer.act(async()=>{tree=renderer.create(React.createElement(Folders,{loads:[load],documents,state:{testCandidates:[shipment]},businessStore:{loads:[load],evidenceAliases:[{from:'SH045061',to:load.loadNo}]},onScan:c=>context=c}));});
 const label=node=>node.children.map(c=>typeof c==='string'?c:typeof c==='object'?label(c):'').join('');
 await renderer.act(async()=>tree.root.findByProps({type:'search'}).props.onChange({target:{value:'SH045061'}}));
 const cards=tree.root.findAllByProps({className:'rr-smart-card'});assert.equal(cards.length,1);assert.match(label(cards[0]),/Load 31450-11788/);
 await renderer.act(async()=>cards[0].props.onClick());
 const rate=tree.root.findByProps({'aria-label':'Ratecon'});assert.match(label(rate),/Saved/);assert.doesNotMatch(label(rate),/Missing/);
 const add=tree.root.findAllByType('button').find(b=>label(b)==='+ Add document');await renderer.act(async()=>add.props.onClick());
 assert.equal(context.loadNo,'31450-11788');assert.equal(context.shipmentReference,'');
 await renderer.act(async()=>tree.unmount());
});

test('an exact folder event opens a completed load while the inbox is already mounted',{skip:!renderer},async()=>{globalThis.window=new EventTarget();globalThis.sessionStorage={getItem(){return '';},removeItem(){},setItem(){}};let tree;await renderer.act(async()=>{tree=renderer.create(React.createElement(Folders,props));});await renderer.act(async()=>window.dispatchEvent(new CustomEvent('road-ready-open-load-folder',{detail:'load:DONE-1'})));assert.equal(tree.root.findAllByType('h2').some(h=>h.children.includes('DONE-1')),true);await renderer.act(async()=>tree.unmount());});
