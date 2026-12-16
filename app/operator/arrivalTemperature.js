export {needsArrivalTemperaturePhoto} from '../../supabase/functions/_shared/reefer-request.js';

// The existing pickup API stores supporting photos as cargo. The reserved
// filename survives WebKit recovery and JPEG resizing without editing the bytes.
const tagged = /^Reefer-temperature-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\.(?:jpe?g|png|webp|heic|heif)$/i;
export const arrivalPhotoName = name => tagged.test(name || '');
export const isArrivalPhoto = doc => doc?.kind==='supporting' && arrivalPhotoName(doc.file_name);
export function tagArrivalPhoto(file,id) {
  const match=/^image\/(jpe?g|png|webp|heic|heif)$/i.exec(file?.type || '') ||
    (!file?.type && /\.(jpe?g|png|webp|heic|heif)$/i.exec(file?.name || ''));
  if (!match || !file.size) throw Error('Choose a photo of the reefer display.');
  const format=match[1].toLowerCase().replace('jpeg','jpg');
  const name='Reefer-temperature-'+id+'.'+format;
  if (!arrivalPhotoName(name)) throw Error('Could not label this photo. Try again.');
  return new File([file],name,{type:format==='jpg'?'image/jpeg':'image/'+format,lastModified:file.lastModified});
}

// Quote the actual check-in limit when supplied, keeping it separate from the setpoint.
export function arrivalTemperatureHint(load,stop) {
  const text=[stop?.note,stop?.detail,load?.reefer_instructions].filter(s=>typeof s==='string').join(' ');
  const set=text.match(/(?:pre[ -]?cool(?:ed)? (?:to |at )?|set[ -]?point(?: of| at| is)?[ :]+|^|[·,]\s*)([+−-]?\d{1,3}(?:\.\d+)?\s*°\s*[FC])\s+(?:continuous|cont\b)/i);
  const box=text.match(/(?:box (?:temperature|temp) (?:must be |needs to be )?)?([+−-]?\d{1,3}(?:\.\d+)?\s*°\s*[FC]\s+or (?:colder|lower))\s+(?:at|to|before|prior to)\s+check[ -]?in/i);
  return [set && ('Set '+set[1]+' continuous'),box && ('Box '+box[1]+' at check-in')].filter(Boolean).join(' · ');
}
