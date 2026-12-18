'use client';

import {useRef,useState} from 'react';
import {addLoadSupplement} from './loadSupplement.js';
import css from './step3.module.css';

const options = {photo:'Photo',pod:'POD',document:'Document'};

export default function LoadSupplements({client,load,onSaved}) {
  const inputs=useRef({});
  const lock=useRef(false);
  const [pending,setPending]=useState([]);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const [message,setMessage]=useState('');
  function select(category,input) {
    if (!input.files?.length || lock.current) return;
    setPending(Array.from(input.files,file=>({category,file})));
    input.value='';
    setError('');
    setMessage('');
  }
  async function save() {
    if (lock.current || !pending.length) return;
    lock.current=true;
    setSaving(true);
    setError('');
    let saved=0;
    try {
      for (const {category,file} of pending) {
        setMessage('Saving '+(saved+1)+' of '+pending.length+'… Keep this screen open.');
        await addLoadSupplement(client,load.id,category,file);
        saved++;
      }
      setMessage('Saved to load #'+load.load_number+'.');
    } catch (e) {
      setMessage(saved ? saved+' saved.' : '');
      setError(e.message || 'Could not confirm this upload. Retry the selected file.');
    } finally {
      setPending(pending.slice(saved));
      lock.current=false;
      setSaving(false);
      if (saved) onSaved?.();
    }
  }
  return <details className={css.uploadControl}>
    <summary>＋ Add photo, POD or document</summary>
    <div className={css.form}>
      <small>Files stay with this load for the office. An additional POD keeps the original in place. Use Return product to notify the broker.</small>
      {Object.keys(options).map(category=><input key={category} ref={el=>{inputs.current[category]=el;}}
        type="file" hidden multiple accept={category==='photo'?'image/*':'image/*,application/pdf,.pdf'}
        onChange={event=>select(category,event.currentTarget)}/>)}
      {pending.length ? <div className={css.form}>
        <div className={css.podSelection}>
          <strong>{options[pending[0].category]} · #{load.load_number}</strong>
          {pending.map(({file},i)=><small key={i}>{file.name}</small>)}
        </div>
        <button className={css.primary} type="button" disabled={saving} onClick={save}>{saving?'Saving…':error?'Retry':'Save to load'}</button>
        <button type="button" disabled={saving} onClick={()=>{setPending([]);setError('');setMessage('');}}>Cancel</button>
      </div> : <div className={css.podSources}>
        {Object.entries(options).map(([category,label])=><button type="button" key={category}
          onClick={()=>inputs.current[category].click()}>{label}</button>)}
      </div>}
      {message && <small role="status">{message}</small>}
      {error && <p role="alert">{error}</p>}
    </div>
  </details>;
}
