const photo = /\b(?:photo(?:graph)?s?|pic(?:ture)?s?|images?|snapshots?)\b/i;
const temperature = /\b(?:temp(?:erature)?s?|thermometer|reefer|set[ -]?point|pre[ -]?cool(?:ed|ing)?)\b|°\s*[fc]\b/i;
const arrival = /\b(?:arriv(?:al|ing|e)|check[ -]?in|pick[ -]?up|pre[ -]?cool(?:ed|ing)?|at (?:the )?shipper|(?:before|prior to) loading)\b/i;
const later = /\b(?:after (?:loading|pick[ -]?up|check[ -]?in)|once loaded|post[ -]?load(?:ing)?|before leaving|in transit|daily|each day|every day|delivery|receiver)\b/i;
const negative = /\b(?:no|never|without|do not|don['’]t|not (?:needed|required|necessary)|must not|prohibited)\b/i;
const otherPhoto = /\b(?:seal|cargo|pallets?|product|freight|doors?|BOL|POD)\b/i;

function requestsPhoto(value) {
  if (typeof value !== 'string') return false;
  // Keep timing, subject and photo together. A setpoint elsewhere on the load
  // must not turn a seal or freight picture into a temperature request.
  return value.split(/[;!?\n]|\.(?=\s|$)/).some(sentence => {
    const part = sentence.replace(/\s+/g, ' ').split(/\band (?=(?:daily|in transit|after loading)\b)/i)[0];
    return photo.test(part) && temperature.test(part) && arrival.test(part) &&
      !later.test(part) && !negative.test(part) && !otherPhoto.test(part);
  });
}

export function needsArrivalTemperaturePhoto(load, stop) {
  if (stop?.kind !== 'pickup' || !load) return false;
  if (requestsPhoto(stop.note) || requestsPhoto(stop.detail) || requestsPhoto(load.reefer_instructions)) return true;
  const rules = load.broker_rules || {};
  if ([rules.tracking, rules.reefer, rules.temperature, rules.pickup, rules.instructions].some(requestsPhoto)) return true;

  let pickup = 0;
  for (const step of Array.isArray(load.steps) ? load.steps : []) {
    if (!step || typeof step !== 'object') continue;
    const key = step.stopKey || step.stop_key;
    if (step.kind === 'pickup') pickup++;
    if (key && key !== stop.key || step.appliesTo === 'delivery' || step.kind === 'delivery' ||
        step.brokerRequirementReview || step.brokerRequirement?.actor === 'dispatch') continue;
    if (!key && step.kind === 'pickup' && pickup !== Number(stop.number || 1)) continue;
    if (requestsPhoto(step.detail) || requestsPhoto(step.title)) return true;
  }
  return false;
}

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
