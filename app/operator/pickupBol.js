import {base64Bytes} from './dotCache.js';
import {sha256} from './driverRecordUpload.js';
import {requestWithDeadline} from './operatorRequestDeadline.js';

export const MAX_BOL_BYTES = 2_900_000;
export const bolFileTypes = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
const extensions = {heic:'image/heic',heif:'image/heif',pdf:'application/pdf', jpg:'image/jpeg', jpeg:'image/jpeg', png:'image/png', webp:'image/webp'};

function sourceMime(file) {
  const ext = file.name.split('.').at(-1).toLowerCase();
  return file.type || (Object.hasOwn(extensions,ext) && extensions[ext]);
}

export function bolMime(file) {
  const mime = sourceMime(file);
  if (!bolFileTypes.includes(mime) || file.size < 1 || file.size > MAX_BOL_BYTES) {
    throw Error('Choose a PDF, JPEG, PNG or WebP up to 2.9 MB, or scan the BOL.');
  }
  return mime;
}

export function filePickupBol(client, loadId, stopKey, file, requestId, options) {
  return filePickupAttachment(client,loadId,stopKey,file,requestId,'bol',true,options);
}

export async function filePickupAttachment(client, loadId, stopKey, file, requestId, kind, legacy = false, {timeoutMs=45000}={}) {
  if (!['bol','seal','cargo'].includes(kind)) throw Error('Choose BOL, Seal or Cargo.');
  const mime = bolMime(file);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const digest = await sha256(bytes);
  const args={
    ...(!legacy && {p_kind:kind}),
    p_load_id:loadId, p_stop_key:stopKey, p_request_id:requestId, p_file_name:file.name,
    p_mime:mime, p_base64:base64Bytes(bytes), p_sha256:digest,
  };
  const {data, error} = await requestWithDeadline(signal=>{
    const query=client.rpc(legacy ? 'rr_pickup_bol_file' : 'rr_pickup_attachment_file',args);
    return typeof query.abortSignal==='function'?query.abortSignal(signal):query;
  },{timeoutMs,message:'Upload status is not confirmed. Your file is still selected. Retry to check the same upload.'});
  if (error?.code === '23505') throw Object.assign(Error('Already filed or linked to other paperwork. Check this photo and pickup.'),{code:error.code});
  const currentKind=data?.attachment_kind || (legacy?'bol':undefined);
  const acknowledgedKind=(legacy && !data?.attachment_kind) || currentKind===kind || data?.submitted_attachment_kind===kind;
  if (error || !data?.id || data.load_id !== loadId || !['bol','seal','cargo'].includes(currentKind)
    || data.kind !== (currentKind==='bol'?'bol':'supporting') || !acknowledgedKind || data.sha256 !== digest) {
    throw Object.assign(Error('Could not confirm the upload. Check your connection and retry.'),error?.code?{code:error.code}:{});
  }
  return data;
}

// Keep every original that fits. Work on one image at a time to limit mobile memory.
export async function preparePickupFiles(file) {
  return prepareFiles(file, false);
}

// Leave room in the pickup email for other BOL pages, cargo and seal.
// Preserve the entire frame. Never compress an existing PDF or a small photo.
export async function prepareWizardFiles(file) {
  return prepareFiles(file, true);
}

// Supplemental bills and PODs need a stable PDF for billing. Decode image
// orientation with the same full-frame canvas used for larger pickup images.
export function prepareSupplementPages(file) {
  return prepareFiles(file, false, true);
}

async function prepareFiles(file, forMail, supplement = false) {
  const mime = sourceMime(file);
  const rasterize = supplement && mime !== 'application/pdf';
  const budget = rasterize ? MAX_BOL_BYTES-8192 : forMail && mime !== 'application/pdf' ? 550_000 : MAX_BOL_BYTES;
  if (!rasterize && bolFileTypes.includes(mime) && file.size > 0 && file.size <= budget) return [file];
  if (mime === 'application/pdf' && file.size > MAX_BOL_BYTES) return splitPickupPdf(file, supplement);
  if (!file.size || !['image/jpeg','image/png','image/webp','image/heic','image/heif'].includes(mime)) {
    throw Error('Choose a PDF or a supported photo.');
  }
  const url = URL.createObjectURL(file);
  const image = new Image();
  const canvas = document.createElement('canvas');
  try {
    await new Promise((resolve,reject) => {
      image.onload = resolve;
      image.onerror = () => reject(Error('This device could not open the photo. Choose JPEG or use the camera.'));
      image.src = url;
    });
    const longest = Math.max(image.naturalWidth,image.naturalHeight);
    const attempts = forMail
      ? [[2200,.88],[2000,.84],[1800,.8],[1600,.76],[1600,.69]]
      : [[3400,.91],[2800,.86],[2400,.8],[1900,.78]];
    for (const [edge, quality] of attempts) {
      const ratio = Math.min(1,edge/longest);
      canvas.width = Math.max(1,Math.round(image.naturalWidth*ratio));
      canvas.height = Math.max(1,Math.round(image.naturalHeight*ratio));
      const ctx = canvas.getContext('2d',{alpha:false});
      if (!ctx) break;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(image,0,0,canvas.width,canvas.height);
      const jpeg = await new Promise(resolve => canvas.toBlob(resolve,'image/jpeg',quality));
      const last = quality === attempts.at(-1)[1];
      // On dense pages, prioritize legibility and let Review show the actual size.
      if (jpeg?.size && jpeg.type === 'image/jpeg' && jpeg.size <= (last && !rasterize ? MAX_BOL_BYTES : budget)) {
        if (forMail && bolFileTypes.includes(mime) && file.size <= jpeg.size) return [file];
        return [new File([jpeg],file.name.replace(/\.[^.]*$/,'').slice(0,246)+'.jpg',{type:jpeg.type})];
      }
    }
    throw Error('Choose a smaller photo or use the scanner.');
  } finally {
    URL.revokeObjectURL(url);
    canvas.width = canvas.height = 1;
  }
}

async function splitPickupPdf(file, supplement) {
  const {PDFDocument,PDFName} = await import('pdf-lib');
  const hint = 'Use Scan BOL or choose a smaller PDF (2.9 MB per file).';
  let source, digest;
  try {
    const bytes = await file.arrayBuffer();
    if (supplement) digest = await sha256(bytes);
    source = await PDFDocument.load(bytes,{updateMetadata:false});
  } catch { throw Error('Could not read the PDF. '+hint); }
  // Rewriting a signed or interactive PDF could invalidate signatures or drop fields.
  if (source.catalog.has(PDFName.of('AcroForm')) || source.catalog.has(PDFName.of('Perms'))) {
    throw Error('Keep this form intact. Choose a PDF up to 2.9 MB.');
  }
  const parts = [];
  async function addRange(indices) {
    // A lost receipt may outlive this screen. Exclude timestamps from the
    // derivative, and distinguish even identical pages in a single document.
    const target = await PDFDocument.create({updateMetadata:!supplement});
    if (supplement) target.setSubject('Source '+digest+' pages '+(indices[0]+1)+'-'+(indices.at(-1)+1));
    const pages = await target.copyPages(source,indices);
    for (const page of pages) target.addPage(page);
    const bytes = await target.save();
    if (bytes.length <= MAX_BOL_BYTES) {
      const suffix = '-p'+(indices[0]+1)+(indices.length>1 ? '-'+(indices.at(-1)+1) : '')+'.pdf';
      parts.push(new File([bytes],file.name.replace(/\.pdf$/i,'').slice(0,220)+suffix,{type:'application/pdf'}));
      return;
    }
    if (indices.length < 2) throw Error('Page '+(indices[0]+1)+' is too large. '+hint);
    const mid = Math.ceil(indices.length / 2);
    await addRange(indices.slice(0,mid));
    await addRange(indices.slice(mid));
  }
  if (!source.getPageCount()) throw Error('The PDF has no pages.');
  await addRange(source.getPageIndices());
  return parts;
}

// Split a dense reviewed batch by page before sacrificing legibility. Preserve
// page order and surface all errors unrelated to the per-file transport size.
export async function buildPickupScanParts(pages, label, build) {
  try {
    const file = await build(pages,label,'bol');
    return [{file,count:pages.length}];
  } catch (error) {
    if (pages.length < 2 || !error.message?.includes('The complete BOL exceeds')) throw error;
    const mid = Math.ceil(pages.length/2);
    const left = await buildPickupScanParts(pages.slice(0,mid),label,build);
    const right = await buildPickupScanParts(pages.slice(mid),label,build);
    return [...left,...right];
  }
}
