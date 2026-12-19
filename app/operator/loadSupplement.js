import {base64Bytes} from './dotCache.js';
import {sha256} from './driverRecordUpload.js';
import {requestWithDeadline} from './operatorRequestDeadline.js';
import {bolMime,preparePickupFiles,prepareWizardFiles,prepareSupplementPages} from './pickupBol.js';

// Pending bytes and receipts belong to one selection. Removal or leaving the
// screen releases the File. A new selection can always begin a new upload.
const pending = new WeakMap();

async function prepareDocument(file,category) {
  const pages=await prepareSupplementPages(file);
  if (bolMime(pages[0])==='application/pdf') return pages.map(part=>({part,category}));
  const jpeg=pages[0];
  const {PDFDocument}=await import('pdf-lib');
  const pdf=await PDFDocument.create({updateMetadata:false});
  const image=await pdf.embedJpg(await jpeg.arrayBuffer());
  const {width,height}=image.scaleToFit(792,792);
  pdf.addPage([width,height]).drawImage(image,{x:0,y:0,width,height});
  const name=file.name.replace(/\.[^.]*$/,'').slice(0,240)+'.pdf';
  const copy=new File([await pdf.save()],name,{type:'application/pdf'});
  bolMime(copy); // Fail before the first write if the PDF won't fit.
  // Keep the original as an office photo whenever transport allows it. Only
  // the PDF copy is eligible for the supplementary billing document list.
  let original=jpeg;
  try {if (bolMime(file).startsWith('image/')) original=file;} catch { /* large photo or HEIC */ }
  return [{part:original,category:'photo'},{part:copy,category}];
}

// Supporting files never take the place of a reviewed POD or run Finish again.
// The explicit return report, separate from staging its images, notifies the broker.
export async function addLoadSupplement(client, loadId, category, file, onProgress) {
  if (!loadId || !['photo','pod','document','return_photo'].includes(category)) throw Error('Check the load and document type.');
  if (category==='photo' || category==='return_photo') {
    if (file.type==='application/pdf' || /\.pdf$/i.test(file.name)) throw Error('Choose a photo.');
    const parts=await (category==='return_photo' ? prepareWizardFiles : preparePickupFiles)(file);
    const ids=[];
    for (const part of parts) ids.push(await savePart(client,loadId,category,part));
    return ids;
  }

  let job=pending.get(file);
  if (!job || job.client!==client || job.loadId!==loadId || job.category!==category) {
    job={client,loadId,category,ids:[]};
    pending.set(file,job);
  }
  if (job.active) return job.active;
  job.active=(async()=>{
    if (!job.parts) job.parts=await prepareDocument(file,category);
    const parts=job.parts;
    if (job.ids.length) onProgress?.(job.ids.length,parts.length);
    while (job.ids.length<parts.length) {
      const row=parts[job.ids.length];
      const id=await savePart(client,loadId,row.category,row.part);
      job.ids.push(id);
      onProgress?.(job.ids.length,parts.length);
    }
    if (pending.get(file)===job) pending.delete(file);
    return job.ids.filter((_,i)=>parts[i].category===category);
  })();
  try {return await job.active;} finally {job.active=null;}
}

async function savePart(client,loadId,category,part) {
  const photo = category==='photo' || category==='return_photo';
  const mime=bolMime(part);
  if (photo && !mime.startsWith('image/')) throw Error('Choose a photo.');
  const bytes = new Uint8Array(await part.arrayBuffer());
  const digest = await sha256(bytes);
  const args = {p_load_id:loadId,p_category:category,p_file_name:part.name,
    p_mime:mime,p_base64:base64Bytes(bytes),p_sha256:digest};
  const {data,error} = await requestWithDeadline(signal=>{
    const query=(client.networkClient||client).rpc('rr_add_load_supplement',args);
    return typeof query.abortSignal==='function'?query.abortSignal(signal):query;
  },{message:'Upload not confirmed. Check the connection and retry the same file.'});
  if (error?.code==='23505') throw Error('This file is already attached to other paperwork. Check the original.');
  if (error?.code==='42501') throw Error('This load is unavailable. Refresh and check the assignment.');
  if (error?.code==='55000') throw Error('Wait for Finish to sync, then retry.');
  if (error?.code==='22023') throw Error('Check the file name and format. Choose a PDF, JPEG, PNG or WebP.');
  if (error || !data?.id || data.load_id!==loadId || data.category!==category || data.sha256!==digest)
    throw Error('Upload not confirmed. Check the connection and retry the same file.');
  return data.id;
}
