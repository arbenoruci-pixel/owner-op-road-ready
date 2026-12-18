import {base64Bytes} from './dotCache.js';
import {sha256} from './driverRecordUpload.js';
import {requestWithDeadline} from './operatorRequestDeadline.js';
import {bolMime,preparePickupFiles,prepareWizardFiles} from './pickupBol.js';

// Supporting files never take the place of a reviewed POD or run Finish again.
// The explicit return report, separate from staging its images, notifies the broker.
export async function addLoadSupplement(client, loadId, category, file) {
  if (!loadId || !['photo','pod','document','return_photo'].includes(category)) throw Error('Check the load and document type.');
  const photo = category==='photo' || category==='return_photo';
  if (photo && (file.type==='application/pdf' || /\.pdf$/i.test(file.name))) throw Error('Choose a photo.');
  const parts = await (category==='return_photo' ? prepareWizardFiles : preparePickupFiles)(file);
  const ids = [];
  for (const part of parts) {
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
    ids.push(data.id);
  }
  return ids;
}
