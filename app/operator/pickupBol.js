import {base64Bytes} from './dotCache.js';
import {sha256} from './driverRecordUpload.js';

export const MAX_BOL_BYTES = 2_900_000;
export const bolFileTypes = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
const extensions = {pdf:'application/pdf', jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', webp:'image/webp'};

export function bolMime(file) {
  const ext = file.name.split('.').at(-1).toLowerCase();
  const mime = file.type || (Object.hasOwn(extensions,ext) && extensions[ext]);
  if (!bolFileTypes.includes(mime) || file.size < 1 || file.size > MAX_BOL_BYTES) {
    throw Error('Choose a PDF, JPEG, PNG or WebP up to 2.9 MB, or scan the BOL.');
  }
  return mime;
}

export async function filePickupBol(client, loadId, stopKey, file, requestId) {
  const mime = bolMime(file);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const digest = await sha256(bytes);
  const {data, error} = await client.rpc('rr_pickup_bol_file', {
    p_load_id:loadId, p_stop_key:stopKey, p_request_id:requestId, p_file_name:file.name,
    p_mime:mime, p_base64:base64Bytes(bytes), p_sha256:digest,
  });
  if (error || !data?.id || data.load_id !== loadId || data.kind !== 'bol' || data.sha256 !== digest) {
    throw Error('Could not confirm this BOL was saved. Check the pickup and retry with the same file.');
  }
  return data;
}
