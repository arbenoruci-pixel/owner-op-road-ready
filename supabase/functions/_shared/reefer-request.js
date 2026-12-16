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
