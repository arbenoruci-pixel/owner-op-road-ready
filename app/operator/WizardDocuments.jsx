'use client';

import {useRef,useState} from 'react';
import {Icon,savedLabel,usePickupPages} from './PickupFileUI.jsx';
import PickupThumbnail from './PickupThumbnail.jsx';
import ui from './pickupWizardFiles.module.css';

export const fileLabels = {pod:'POD', bol:'BOL', photo:'Photo', cargo:'Cargo', seal:'Seal', temperature:'Reefer temperature'};

// The pickup API uses 'cargo' for a supporting upload. Keep existing file IDs
// and stored types intact when showing all supporting photos together.
export function PickupActions({disabled,uploading,choose,scan,picker}) {
  const camera=useRef(null),photos=useRef(null);
  const canScan=process.env.NEXT_PUBLIC_OPERATOR_POD_SCANNER!=='false';
  function pick(event,category) {
    const files=Array.from(event.currentTarget.files || []);
    event.currentTarget.value='';
    if (files.length) choose(files,category);
  }
  return <div className={ui.pickupActions} role="group" aria-label="Add pickup documents">
    <button type="button" disabled={disabled||uploading} onClick={canScan?scan:()=>picker.current.click()}>
      <Icon name="scan"/>{canScan?'Scan BOL':'Add BOL'}
    </button>
    <div className={ui.photoHeading}>Cargo, seal &amp; other photos</div>
    <button type="button" disabled={disabled} onClick={()=>camera.current.click()}>
      <Icon name="camera"/>Add photo
    </button>
    <button type="button" disabled={disabled} onClick={()=>photos.current.click()}>
      <Icon name="gallery"/>Import photos
    </button>
    <small className={ui.photoHelp}>You can select multiple photos at once.</small>
    <input hidden type="file" ref={camera} accept="image/*" capture="environment" aria-label="Take pickup photo"
      onChange={event=>pick(event,'cargo')}/>
    <input hidden type="file" ref={photos} multiple accept="image/*" aria-label="Choose pickup photos"
      onChange={event=>pick(event,'cargo')}/>
    <input hidden type="file" ref={picker} multiple accept="image/*,application/pdf,.pdf" aria-label="Choose pickup BOL file"
      onChange={event=>pick(event,'bol')}/>
  </div>;
}

export function DocumentCard({category,required=false,children}){
  const heading=category==='photo'?'Photos':category==='bol'?'Bill of lading':category==='pod'?'Signed POD':fileLabels[category]+' photos';
  return <section className={ui.documentCard} data-document-card={category} aria-label={category==='photo'?'Photos':fileLabels[category]}>
    <header className={ui.documentCardHeader}>
      <strong>{category==='pod'&&<Icon name={category}/>}{heading}</strong>
      {required&&<small data-required>Required</small>}
    </header>
    {children}
  </section>;
}

export function FileSources({category, disabled, choose, picker, scan, uploading, compact=false}) {
  const camera = useRef(null);
  const paper = category==='bol' || category==='pod';
  function pick(event) {
    const files = Array.from(event.currentTarget.files || []);
    event.currentTarget.value = '';
    choose(files,category);
  }
  const canScan=scan && process.env.NEXT_PUBLIC_OPERATOR_POD_SCANNER!=='false';
  return <>
    {canScan && <button type="button" className={ui.smartScan} disabled={disabled || uploading} onClick={scan}
      aria-label={compact?'Smart Scan '+fileLabels[category]:undefined}>
      <Icon name="scan"/>{compact?'Scan':'Smart Scan'}
    </button>}
    <div className={paper ? ui.paperSources : ui.photoSources} data-photo-kind={paper?undefined:category}
      role="group" aria-label={fileLabels[category]}>
      {!paper && !compact && <strong><Icon name={category}/>{fileLabels[category]}</strong>}
      <button type="button" disabled={disabled} aria-label={paper ? 'Take Photo' : 'Add '+category+' photo'}
        onClick={()=>camera.current.click()}>
        <Icon name="camera"/>{category==='temperature'?'Take photo':compact?(paper?'Photo':<span>Photo</span>):'Take Photo'}
      </button>
      <button type="button" disabled={disabled} aria-label={paper ? 'Import File' : 'Choose '+category+' photos'}
        onClick={()=>picker.current.click()}>
        <Icon name={paper?'folder':'gallery'}/>{category==='temperature'?'Photo library':compact?(paper?'Import':<span>Import</span>):paper?'Import File':'Import Photo'}
      </button>
      <input type="file" hidden ref={camera} accept="image/*" capture="environment"
        aria-label={'Take '+fileLabels[category]+' photo'} onChange={pick}/>
      <input type="file" hidden ref={picker} multiple accept={paper ? 'image/*,application/pdf,.pdf' : 'image/*'}
        aria-label={category==='pod' ? 'Choose POD files' : 'Choose pickup '+fileLabels[category]+' file'} onChange={pick}/>
    </div>
  </>;
}

// Both wizards show the same controls. Their callers own file storage and sending.
export function FileGallery({kind,docs,client,recent,excluded,onToggle,onCategoryChange,disabled,uploading,onPreview,onSample,compact=false}) {
  const pod=kind==='pod';
  const [editing,setEditing]=useState(false);
  const {pageCounts,onPageCount}=usePickupPages();
  const ids = new Set(docs.map(doc=>doc.id));
  const removed = [...excluded].filter(id=>ids.has(id));
  const saved = docs.filter(doc=>!excluded.has(doc.id));
  const pending=saved.filter(doc=>doc.pendingSync).length;
  const canEdit=compact && (onToggle||onCategoryChange) && saved.length>0;
  const grid=compact && !(canEdit && editing);
  const selectionLabel=!pending?'✓ '+saved.length+' saved':
    pending===saved.length?saved.length+' on phone · Sync pending':(saved.length-pending)+' saved · '+pending+' pending';
  const numbers = {pod:0,bol:0,cargo:0,seal:0,photo:0};

  if (!docs.length && !onSample) return null;
  return <section className={ui.gallery} aria-label={compact&&fileLabels[kind]?'Saved '+fileLabels[kind]+' files':pod?'Saved delivery files':'Saved pickup files'}>
    {(!compact||onSample)&&<div className={ui.count}>
      {!!docs.length && <strong role="status">✓ {savedLabel(saved,pageCounts)}</strong>}
      {onSample && <button className={ui.example} type="button" disabled={disabled || uploading} onClick={onSample}>
        {pod?'Use sample POD':kind==='bol'?'Use sample BOL':kind==='all'?'Use sample files':'Use sample photos'}
      </button>}
    </div>}
    {compact && saved.length>0 && <div className={ui.selection}>
      <small role="status" data-pending={pending||undefined}>
        {selectionLabel}
      </small>
      {canEdit && <button type="button" disabled={disabled || uploading} aria-expanded={editing}
        aria-label={(editing?'Done editing ':'Edit ')+fileLabels[kind]+' files'} onClick={()=>setEditing(open=>!open)}>
        {editing?'Done':'Edit'}
      </button>}
    </div>}
    {onToggle && removed.length>0 && <div className={ui.undo}>
      <small role="status">{removed.length} removed from {pod?'delivery':'email'}</small>
      <button type="button" disabled={disabled} onClick={()=>onToggle(removed.at(-1))}>Undo</button>
    </div>}
    {!!saved.length && <div className={ui.thumbs} data-grid={grid||undefined}>{saved.map(doc=>{
      const category = doc.attachment_kind || doc.kind;
      const displayKind = kind==='photo'?'photo':category;
      const label = fileLabels[displayKind]+' '+(++numbers[displayKind]);
      return <div key={doc.id} className={ui.document} data-pickup-saved={pod?undefined:category} data-delivery-saved={pod?category:undefined}>
        <button type="button" className={ui.view} aria-label={'Preview '+label} title={doc.file_name}
          aria-description={compact?((pageCounts.get(doc.id)>1?pageCounts.get(doc.id)+' pages · ':'')+(doc.pendingSync?'Sync pending':'Saved')):undefined}
          disabled={disabled || uploading} onClick={()=>onPreview(doc)}>
          <PickupThumbnail client={client} doc={doc} file={doc.file || recent?.get(doc.id)} onPageCount={onPageCount}/>
          {grid?<span className={ui.tileLabel} data-pending={doc.pendingSync||undefined}>{numbers[displayKind]}{pageCounts.get(doc.id)>1&&<small>{pageCounts.get(doc.id)} pp</small>}</span>:
          <span className={ui.fileName}>{label}{pageCounts.get(doc.id)>1 && <small>{pageCounts.get(doc.id)} pages</small>}{compact&&<small className={ui.savedState} data-pending={doc.pendingSync||undefined}>{doc.pendingSync?'Sync pending':'✓ Saved'}</small>}</span>}
          {!compact&&<Icon name="preview"/>}
        </button>
        {!grid && onToggle && <button type="button" className={ui.remove} disabled={disabled}
          aria-label={'Remove '+label} title={pod?'Remove from delivery':'Remove from email'} onClick={()=>onToggle(doc.id)}><Icon name="remove"/></button>}
        {!grid && onCategoryChange && (compact?<details className={ui.categoryDetails}><summary aria-label={'Change type for '+label} title="Change type">⋯</summary>
          <label className={ui.category}><select aria-label={'File type for '+doc.file_name} value={displayKind} disabled={disabled || uploading}
            onChange={event=>onCategoryChange(doc,event.target.value==='photo'?'cargo':event.target.value)}>
            <option value="bol">BOL</option><option value="photo">Photo</option>
          </select></label>
        </details>:<label className={ui.category}>Type
          <select aria-label={'File type for '+doc.file_name} value={category} disabled={disabled || uploading}
            onChange={event=>onCategoryChange(doc,event.target.value)}>
            <option value="bol">BOL</option><option value="cargo">Cargo photo</option><option value="seal">Seal photo</option>
          </select>
        </label>)}
      </div>;
    })}</div>}
  </section>;
}
