import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';

const path='source/src/modules/cloud/AccountSyncGateV110455.jsx';
let source=readFileSync(path,'utf8');
function patch(before,after){
  assert.equal(source.split(before).length,2,'Saved records link anchor changed: '+before);
  source=source.replace(before,()=>after);
}
if(!source.includes('function openSavedRecordsLink()')){
  patch("import React, { useEffect, useRef, useState } from 'react';","import React, { useEffect, useRef, useState } from 'react';\nimport {RecoverySyncReturn} from './RecoveryLink.jsx';");
  patch('    const openDetails = () => setDetails(true);',`    const openDetails = () => setDetails(true);
    function openSavedRecordsLink() {
      if(window.location.pathname!=='/' || window.location.hash!=='#saved-records') return;
      setDetails('recovery');
      window.history.replaceState(window.history.state,'',window.location.pathname+window.location.search);
    }
    window.addEventListener('hashchange',openSavedRecordsLink);
    openSavedRecordsLink();`);
  patch("      window.removeEventListener('road-ready-open-sync-status', openDetails);",
    "      window.removeEventListener('hashchange',openSavedRecordsLink);\n      window.removeEventListener('road-ready-open-sync-status', openDetails);");
  patch('    {!opening?<>\n    {details ? <aside',`    {details && status.phase!=='account_mismatch' && (!opening || details==='recovery') ? <aside`);
  patch('    </aside> : null}\n    </>:null}',`      {details==='recovery' && !opening && <RecoverySyncReturn/>}
    </aside> : null}`);
  writeFileSync(path,source);
}
