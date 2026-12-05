import assert from 'node:assert/strict';
import {copyFileSync,readFileSync,writeFileSync} from 'node:fs';

for(const [source,name] of [['confirmedDeliveryCore.js','confirmedDutyDeliveryCore.js'],['confirmedDeliveryRuntime.js','confirmedDutyDelivery.js']])
  copyFileSync(new URL('./'+source,import.meta.url),'lib/owner-op-cloud/'+name);

const ui='source/src/modules/cloud/';
const runtime="import {checkConfirmedDutyDelivery} from '../../../../lib/owner-op-cloud/confirmedDutyDelivery.js';";
function install(file,replacements) {
  let s=readFileSync(file,'utf8');
  if(s.includes(runtime)) return;
  for(const [before,after] of replacements) {
    assert.equal(s.split(before).length,2,'Confirmed duty delivery anchor changed: '+before);
    s=s.replace(before,()=>after);
  }
  writeFileSync(file,s);
}
install(ui+'AuthorizedLogbookRecoveryAgent.jsx',[
  ["import {useEffect} from 'react';", "import {useEffect} from 'react';\n"+runtime],
  ["const r=await checkAuthorizedLogbookRecovery();if(r.deferred)last=0;", "const r=await checkAuthorizedLogbookRecovery().catch(()=>null);if(r?.deferred)last=0;if(!r?.opening)await checkConfirmedDutyDelivery();"],
]);
install(ui+'AuthorizedLogbookRecoveryPage.jsx',[
  ["import React,{useEffect,useRef,useState} from 'react';","import React,{useEffect,useRef,useState} from 'react';\n"+runtime],
  ["function Recovery(){","function Recovery(){\n const confirmed=typeof window!=='undefined' && window.location.hash==='#confirmed-duty';"],
  ["setMessage('Restoring the authorized original days…');","setMessage(confirmed?'Checking the exact intervals confirmed by the driver…':'Restoring the authorized original days…');"],
  ["const result=await checkAuthorizedLogbookRecovery({restoreHere:true});","const result=confirmed?await checkConfirmedDutyDelivery({applyHere:true}):await checkAuthorizedLogbookRecovery({restoreHere:true});"],
  ["if(result.deferred){setMessage(", "if(result.deferred){if(confirmed){setMessage('Waiting for the active logbook to be ready. Confirmed intervals will be checked again automatically.');clearTimeout(timer);timer=setTimeout(run,12000);return;}setMessage("],
  ["?'Original logbook days are saved. Opening your logbook…':","?(confirmed?'Confirmed duty intervals saved on this phone. Opening the review…':'Original logbook days are saved. Opening your logbook…'):"],
  ["window.location.replace('/')","window.location.replace(confirmed?'/#review-log-gaps':'/')"],
  [">Restore original logbook</h1>",">{confirmed?'Confirming duty intervals':'Restore original logbook'}</h1>"],
]);
