import {loadCompletedOriginal} from './completedStopHistory.js';

// Keep route order, including filed originals whose stop is still unassigned.
// Unavailable originals stay in this list so a packet can never omit them silently.
export function completedPODs(load,stops,stopFiles,documents){
  const entries=[],seen=new Set();
  for(const [index,stop] of stops.entries()){
    if(stop.kind!=='delivery')continue;
    for(const file of stopFiles[index]||[]){
      if(!file.id||seen.has(file.id))continue;
      seen.add(file.id);if(file.serverId)seen.add(file.serverId);
      entries.push({file,label:'Delivery '+stop.number});
    }
  }
  for(const doc of documents||[]){
    if(doc.load_id!==load.id||doc.kind!=='pod'||!doc.is_ready||seen.has(doc.id))continue;
    seen.add(doc.id);
    entries.push({file:{id:doc.id,kind:'pod',name:doc.file_name,original:true},label:'Stop unassigned'});
  }
  return entries;
}

export async function loadCompletedFile(client,loadId,file,driverPreview,{signal}={}){
  signal?.throwIfAborted();
  const original=await loadCompletedOriginal(client,loadId,file,driverPreview);
  signal?.throwIfAborted();
  if(!original.blob?.size)throw Error('This original is empty. Check the document and try again.');
  // This wraps the checksum-verified bytes; no rendering, scan correction or PDF rewrite.
  return new File([original.blob],original.name||file.name||file.kind.toUpperCase(),{type:original.blob.type});
}

function safeName(name){
  return String(name||'POD').split(/[\\/]/).at(-1).replace(/[\x00-\x1f\x7f]/g,'_').slice(0,180)||'POD';
}

async function imagePage(packet,file,bytes,signal){
  let photo;
  if(file.type==='image/png')photo=await packet.embedPng(bytes);
  else{
    // Browser decoding applies a camera photo's EXIF orientation. PNG keeps
    // its full decoded detail; the exact source image is attached separately.
    if(!['image/jpeg','image/webp'].includes(file.type))
      throw Error('This image format cannot be combined. Download its original separately.');
    const image=new Image(),canvas=document.createElement('canvas'),url=URL.createObjectURL(file);
    try{
      image.src=url;
      await image.decode();
      signal?.throwIfAborted();
      const width=image.naturalWidth,height=image.naturalHeight;
      if(!width||!height||width*height>100000000)throw Error('This image is too large to combine. Download its original separately.');
      canvas.width=width;canvas.height=height;
      const ctx=canvas.getContext('2d');
      if(!ctx)throw Error('Could not open this POD image.');
      ctx.drawImage(image,0,0,width,height);
      const png=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if(!png)throw Error('Could not prepare this POD image.');
      photo=await packet.embedPng(await png.arrayBuffer());
    }finally{URL.revokeObjectURL(url);canvas.width=canvas.height=1;}
  }
  signal?.throwIfAborted();
  const fit=photo.scaleToFit(592,772);
  packet.addPage([612,792]).drawImage(photo,{x:(612-fit.width)/2,y:(792-fit.height)/2,...fit});
}

// Read-only export: all originals are authorized and checksum-verified by the
// existing loader. No partial packet is returned if any original fails.
export async function buildCompletedPODPacket(client,load,entries,driverPreview,{signal}={}){
  signal?.throwIfAborted();
  if(!load?.id||!entries?.length)throw Error('No PODs are on file for this load.');
  if(entries.some(({file})=>!file?.id||file.kind!=='pod'||!file.original))
    throw Error('A POD original is unavailable. Check the documents before downloading all PODs.');
  if(new Set(entries.map(({file})=>file.id)).size!==entries.length)
    throw Error('A POD appears twice. Refresh the load and try again.');
  const {PDFDocument}=await import('pdf-lib');
  const packet=await PDFDocument.create({updateMetadata:false});
  for(const [index,{file,label}] of entries.entries()){
    signal?.throwIfAborted();
    let original;
    try{original=await loadCompletedFile(client,load.id,file,driverPreview,{signal});}
    catch(error){
      if(error.name==='AbortError')throw error;
      throw Error('Could not download '+label+' · '+(file.name||'POD')+'. Check your connection and document access.');
    }
    const bytes=await original.arrayBuffer();
    signal?.throwIfAborted();
    try{
      if(original.type==='application/pdf'){
        const source=await PDFDocument.load(bytes,{updateMetadata:false});
        if(!source.getPageCount())throw Error('The PDF has no pages.');
        const form=source.getForm();
        if(form.getFields().length){
          // Keep existing appearances, including drawn signature widgets.
          // Missing appearances require the original rather than a partial PDF.
          if(form.getFields().some(field=>field.acroField.getWidgets().some(widget=>!widget.getNormalAppearance())))
            throw Error('The PDF contains fields without a saved appearance.');
          form.flatten({updateFieldAppearances:false});
        }
        for(const page of await packet.copyPages(source,source.getPageIndices()))packet.addPage(page);
      }else await imagePage(packet,original,bytes,signal);
      signal?.throwIfAborted();
      // A merged PDF has new bytes. Preserve each signed source independently
      // without claiming that the merged copy keeps its digital signature.
      await packet.attach(bytes,String(index+1).padStart(2,'0')+'-'+safeName(original.name),{
        mimeType:original.type,description:label+' · Original POD',
      });
    }catch(error){
      if(error.name==='AbortError')throw error;
      throw Error('Could not combine '+label+' · '+original.name+'. Download its original separately.');
    }
  }
  const bytes=await packet.save();
  signal?.throwIfAborted();
  return {file:new File([bytes],'Load-'+safeName(load.load_number||load.id)+'-All-PODs.pdf',{type:'application/pdf'}),
    documentCount:entries.length,pageCount:packet.getPageCount()};
}
