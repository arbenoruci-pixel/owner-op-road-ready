'use client';
import React,{useEffect,useRef} from 'react';

export default function DiscardFolderScan({onKeep,onDiscard}) {
  const dialog=useRef(null);
  useEffect(()=>{
    const element=dialog.current;
    element.showModal();
    return ()=>element.close();
  },[]);
  return <dialog ref={dialog} aria-labelledby="discard-folder-scan" onCancel={event=>{event.preventDefault();onKeep();}} style={{maxWidth:'min(90vw,24rem)',border:'1px solid #cad3dc',borderRadius:16,padding:20}}>
    <h2 id="discard-folder-scan">Discard this scan?</h2><p>The selected pages have not been saved.</p>
    <div style={{display:'flex',gap:12}}><button type="button" autoFocus onClick={onKeep}>Keep scanning</button><button type="button" onClick={onDiscard}>Discard scan</button></div>
  </dialog>;
}
