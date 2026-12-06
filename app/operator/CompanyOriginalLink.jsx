'use client';

import React,{useRef,useState} from 'react';
import {usePortalClient} from './PortalSession.jsx';
import {loadOriginal} from './portalData.js';
import {docFields,OriginalLink} from './Step3Workspace.jsx';
import CompanyDocumentViewer,{companyDocument,namedOriginal} from './CompanyDocumentViewer.jsx';
import css from './companyDocument.module.css';

// The independent review still exposes the source bytes for verification.
// Only linked load documents get a separate editable office copy.
export default function CompanyOriginalLink({id,label}){
  const client=usePortalClient(),opener=useRef(null),lock=useRef(false);
  const [opened,setOpened]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  async function scan(){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{
      const {data:doc,error}=await client.from('rr_lease_documents').select(docFields)
        .eq('id',id).eq('is_ready',true).single();
      if(error||!doc||doc.id!==id)throw Error('Could not open the selected document.');
      if(doc.is_current===false)throw Error('Open the current version from the load to scan it.');
      const file=namedOriginal(await loadOriginal(client,doc),doc.file_name);
      const view=await companyDocument(client,doc,file);
      if(!view.source)throw Error('Choose a PDF or photo linked to this load.');
      if(opener.current)setOpened(view);
    }catch(err){setError(err.message||'Could not open the document. Try again.');}
    finally{lock.current=false;setBusy(false);}
  }
  return <div className={css.original}>
    <OriginalLink id={id} label={label}/>
    {id&&process.env.NEXT_PUBLIC_OPERATOR_POD_SCANNER==='true'&&
      <button type="button" ref={opener} aria-haspopup="dialog" disabled={busy} onClick={scan}>{busy?'Opening…':'View & scan'}</button>}
    {error&&<p role="alert">{error}</p>}
    {opened&&<CompanyDocumentViewer {...opened} onClose={()=>{
      setOpened(null);requestAnimationFrame(()=>opener.current?.focus({preventScroll:true}));
    }}/>}
  </div>;
}
