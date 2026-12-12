'use client';

import {useRef} from 'react';
import {Icon,savedLabel,usePickupPages} from './PickupFileUI.jsx';
import PickupThumbnail from './PickupThumbnail.jsx';
import ui from './pickupWizardFiles.module.css';

export const fileLabels = {pod:'POD', bol:'BOL', cargo:'Cargo', seal:'Seal'};

export function DocumentCard({category,required=false,children}){
  const paper=category==='bol'||category==='pod';
  return <section className={ui.documentCard} data-document-card={category} aria-label={paper?fileLabels[category]:fileLabels[category]+' photos'}>
    <header className={ui.documentCardHeader}>
      <strong><Icon name={category}/>{fileLabels[category]}{paper?'':' photos'}</strong>
      <small data-required={required||undefined}>{required?'Required':'As required'}</small>
    </header>
    {paper&&<p>{category==='bol'?'Scan all pages of the Bill of Lading.':'Scan all pages of the signed Proof of Delivery.'}</p>}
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
  return <>
    {scan && process.env.NEXT_PUBLIC_OPERATOR_POD_SCANNER!=='false' &&
      <button type="button" className={ui.smartScan} disabled={disabled || uploading} onClick={scan}>
        <Icon name="scan"/>{compact?'Smart Scan '+fileLabels[category]:'Smart Scan'}
      </button>}
    <div className={paper ? ui.paperSources : ui.photoSources} data-photo-kind={paper?undefined:category}
      role="group" aria-label={fileLabels[category]}>
      {!paper && !compact && <strong><Icon name={category}/>{fileLabels[category]}</strong>}
      <button type="button" disabled={disabled} aria-label={paper ? undefined : 'Add '+category+' photo'}
        onClick={()=>camera.current.click()}>
        <Icon name="camera"/>Take Photo
      </button>
      <button type="button" disabled={disabled} aria-label={paper ? undefined : 'Choose '+category+' photos'}
        onClick={()=>picker.current.click()}>
        <Icon name={paper?'folder':'gallery'}/>{paper ? 'Import File' : compact?'Import':'Import Photo'}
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
  const {pageCounts,onPageCount}=usePickupPages();
  const ids = new Set(docs.map(doc=>doc.id));
  const removed = [...excluded].filter(id=>ids.has(id));
  const saved = docs.filter(doc=>!excluded.has(doc.id));
  const numbers = {pod:0,bol:0,cargo:0,seal:0};

  if (!docs.length && !onSample) return null;
  return <section className={ui.gallery} aria-label={compact&&fileLabels[kind]?'Saved '+fileLabels[kind]+' files':pod?'Saved delivery files':'Saved pickup files'}>
    <div className={ui.count}>
      {!!docs.length && <strong role="status">✓ {savedLabel(saved,pageCounts)}{compact&&saved.some(doc=>doc.pendingSync) ? ' on this phone · Sync pending' : ''}</strong>}
      {onSample && <button className={ui.example} type="button" disabled={disabled || uploading} onClick={onSample}>
        {pod?'Use sample POD':kind==='bol'?'Use sample BOL':kind==='all'?'Use sample files':'Use sample photos'}
      </button>}
    </div>
    {onToggle && removed.length>0 && <div className={ui.undo}>
      <small role="status">{removed.length} removed from {pod?'delivery':'email'}</small>
      <button type="button" disabled={disabled} onClick={()=>onToggle(removed.at(-1))}>Undo</button>
    </div>}
    {!!saved.length && <div className={ui.thumbs}>{saved.map(doc=>{
      const category = doc.attachment_kind || doc.kind;
      const label = fileLabels[category]+' '+(++numbers[category]);
      return <div key={doc.id} className={ui.document} data-pickup-saved={pod?undefined:category} data-delivery-saved={pod?category:undefined}>
        <button type="button" className={ui.view} aria-label={'Preview '+label} title={doc.file_name}
          disabled={disabled || uploading} onClick={()=>onPreview(doc)}>
          <PickupThumbnail client={client} doc={doc} file={doc.file || recent?.get(doc.id)} onPageCount={onPageCount}/>
          <span className={ui.fileName}>{label}{pageCounts.get(doc.id)>1 && <small>{pageCounts.get(doc.id)} pages</small>}{compact&&<small className={ui.savedState} data-pending={doc.pendingSync||undefined}>{doc.pendingSync?'Saved on phone · Sync pending':'✓ Saved'}</small>}</span>
          <Icon name="preview"/>
        </button>
        {onToggle && <button type="button" className={ui.remove} disabled={disabled}
          aria-label={'Remove '+label} title={pod?'Remove from delivery':'Remove from email'} onClick={()=>onToggle(doc.id)}><Icon name="remove"/></button>}
        {onCategoryChange && (compact?<details className={ui.categoryDetails}><summary>Change type</summary>
          <label className={ui.category}><select aria-label={'File type for '+doc.file_name} value={category} disabled={disabled || uploading}
            onChange={event=>onCategoryChange(doc,event.target.value)}>
            <option value="bol">BOL</option><option value="cargo">Cargo photo</option><option value="seal">Seal photo</option>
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
