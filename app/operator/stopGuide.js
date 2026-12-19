import {arrivalBodyWithPods, arrivalMessage, stopArrivalTime} from '../../supabase/functions/_shared/arrival-message.js';
export {stopArrivalTime};

// Keep broker-provided wording, separating individual instructions only at clear boundaries.
const emailAddress = /^[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}$/i;
const emailInText = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const phoneInText = /(?<![\dA-Za-z])(?:\+?1[ .-]?)?(?:\([2-9]\d{2}\)[ .-]?|[2-9]\d{2}[ .-]?)[2-9]\d{2}[ .-]?\d{4}(?:\s*(?:ext(?:ension)?\.?|x)\s*(\d{1,8}))?(?!\d)/gi;
const stopTitle = /^(?:final\s+)?(?:pick[ -]?up|delivery|drop(?:[ -]?off)?)(?:\s*#?\s*\d+)?$/i;
const text = value => typeof value === 'string' ? value.trim() : '';

// The original can be hidden from a driver. Only server receipt, not
// permission to open its file, decides whether it can complete a legacy drop.
export function isFiledPod(pod) {
  return Boolean(pod && (pod.id || pod.attachedAt) && !pod.rejected && !pod.pending &&
    !pod.localOnly && !pod.pendingSync && pod.is_current!==false && pod.is_ready!==false &&
    !pod.addendum && !['REJECTED','CORRECTION_REVIEW'].includes(pod.review_status));
}

export function stopStillOpen(stop, route, status) {
  if (stop.doneAt) return false;
  if (stop.terminalWorkflow) return true;
  if (stop.pods?.some(isFiledPod)) return false;
  if (status !== 'picked_up' || stop.kind !== 'pickup') return true;
  return route.filter(candidate => candidate.kind === 'pickup').length > 1;
}

function sentences(value) {
  const result = [];
  for (const line of text(value).split(/\r?\n/)) {
    for (const part of line.trim().split(/(?<=[.!?;])\s+(?=[A-Z0-9])/)) {
      if (!part) continue;
      if (result.length && /\b(?:ext|no|mr|mrs|ms|st|dr|ave|blvd|inc|co|est)\.$/i.test(result.at(-1))) {
        result[result.length - 1] += ' ' + part;
      } else {
        result.push(part);
      }
    }
  }
  return result;
}

function instructionScope(step, stop) {
  const title = text(step.title);
  const kind = text(step.kind || step.type || title.split(/[·|]/)[0]);
  if (step.brokerRequirementReview || step.brokerRequirement?.actor==='dispatch') return null;
  if (/^broker contact$/i.test(title) || step.brokerEmail || step.brokerPhone) return null;
  if (step.appliesTo && ['pickup', 'delivery'].includes(step.appliesTo) && step.appliesTo !== stop.kind) return null;
  if (stopTitle.test(kind)) return null; // The route RPC already selected this stop's note.
  if (step.stopKey || step.stop_key) return (step.stopKey || step.stop_key) === stop.key ? 'At this stop' : null;
  const target = /^(?:at\s+)?(pickup|delivery|drop)\b\s*(?:#?\s*(\d+))?/i.exec(title);
  if (target) {
    if ((target[1].toLowerCase() === 'pickup' ? 'pickup' : 'delivery') !== stop.kind) return null;
    if (target[2] && Number(target[2]) !== Number(stop.number)) return null;
    return target[2] ? 'At this stop' : (stop.kind === 'pickup' ? 'Pickup instruction' : 'Delivery instruction');
  }
  return 'Load instruction';
}

export function stopGuideItems(load, stop) {
  const items = [];
  const seen = new Set();
  function add(label, value) {
    for (const body of sentences(value)) {
      if (seen.has(body)) continue;
      items.push({label, body});
      seen.add(body);
    }
  }
  if (stop.note !== stop.address) add('At this stop', stop.note);
  for (const step of Array.isArray(load.steps) ? load.steps : []) {
    if (!step || typeof step !== 'object') continue;
    const scope = instructionScope(step, stop);
    if (scope) add(text(step.title) || scope, step.detail || step.title);
  }
  add('Reefer instructions', load.reefer_instructions);
  for (const [key, label] of [['tracking', 'Load tracking'], ['detention', 'Detention'], ['layover', 'Layover'], ['lumper', 'Lumper'], ['podDeadline', 'POD deadline']]) {
    if (key === 'podDeadline' && stop.kind !== 'delivery') continue;
    add(label, load.broker_rules?.[key]);
  }
  return items;
}

function unique(values) {
  return [...new Set(values.filter(Boolean))];
}

export function requestsBrokerBol(item) {
  const instruction = [item.label, item.body].map(text).join(' ');
  return /\b(?:B\.?O\.?L\.?s?|bills? of lading)\b/i.test(instruction) &&
    /\b(?:send|email|e-mail|forward|provide|submit|share)\b/i.test(instruction) &&
    /\bbroker\b/i.test(instruction) &&
    !/\b(?:do not|don't|don’t|never|must not|cannot)\b/i.test(instruction);
}

// A load-level assignment takes precedence over optional contacts in its instructions.
const otherContact = /\b(?:accounting|billing|invoic(?:e|ing)|payables|claims|receiving|after[ -]?hours|weekends?|nights?|backup|alternate|emergency|after\s+\d{1,2}(?:[:.]\d{2})?\s*[ap]\.?m\.?)\b/i;

export function brokerEmail(load) {
  const rules = load.broker_rules || {};
  if (Object.hasOwn(rules, 'brokerEmail')) {
    const assigned = text(rules.brokerEmail).toLowerCase();
    return emailAddress.test(assigned) ? assigned : '';
  }
  const contactSteps = Array.isArray(load.steps) ? load.steps.filter(s => /^broker contact$/i.test(text(s?.title))) : [];
  const structured = unique([rules.broker_email, rules.brokerContact?.email, ...contactSteps.map(s => s.brokerEmail)]
    .map(value => text(value).toLowerCase()).filter(value => emailAddress.test(value)));
  if (structured.length) return structured.length === 1 ? structured[0] : '';
  const candidates = [];
  for (const step of Array.isArray(load.steps) ? load.steps : []) {
    if (!step || typeof step !== 'object' || otherContact.test(text(step.title))) continue;
    for (const line of sentences(text(step.title) + '. ' + text(step.detail))) {
      // Match only a source-labelled broker/booking contact; never infer from an email domain.
      const contact = /\b(?:broker(?:\s+(?:contact|email))?|booking\s+(?:contact|email))\s*:\s*(.+)/i.exec(line);
      if (!contact || otherContact.test(line)) continue;
      candidates.push(...(contact[1].match(emailInText) || []).map(value => value.toLowerCase()));
    }
    if (/^(?:broker|booking) (?:contact|email)$/i.test(text(step.title)) && !otherContact.test(text(step.detail))) {
      candidates.push(...(text(step.detail).match(emailInText) || []).map(value => value.toLowerCase()));
    }
  }
  const matches = unique(candidates);
  return matches.length === 1 ? matches[0] : '';
}

// The route exposes stop-specific notes. Only a standalone, explicitly labelled
// address for this role can prefill the facility recipient.
export function facilityEmail(stop) {
  const label = stop.kind === 'pickup' ? /^shipper e-?mail\s*:\s*/i : /^receiver e-?mail\s*:\s*/i;
  const addresses = text(stop.note).split(/\r?\n/).map(line => line.trim())
    .filter(line => label.test(line)).map(line => line.replace(label, '').trim().toLowerCase());
  const matches = [...new Set(addresses)];
  return matches.length === 1 && emailAddress.test(matches[0]) ? matches[0] : '';
}

function phoneLink(raw, extension) {
  const dial = raw.replace(/\s*(?:ext(?:ension)?\.?|x)\s*\d+$/i, '').replace(/\D/g, '');
  const national = dial.length === 11 && dial[0] === '1' ? dial.slice(1) : dial;
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(national)) return null;
  return {label: raw.trim(), href: 'tel:+1' + national + (extension ? ';ext=' + extension : '')};
}

export function brokerDialNumber(value) {
  const raw = text(value);
  const match = [...raw.matchAll(phoneInText)][0];
  if (!match || match[0] !== raw) return null;
  return phoneLink(raw, match[1]);
}

// Some rate confirmations put a representative's contact line before the
// routine tracking instructions. A number inside a call instruction, by
// itself, doesn't identify the broker.
function trackingBrokerPhone(load) {
  const tracking = text(load.broker_rules?.tracking);
  if (!tracking || otherContact.test(tracking) ||
      /\b(?:shipper|shipping|receiver|consignee|facility|warehouse|dock|gate|lumper|fax|text|sms)\b/i.test(tracking)) return null;
  const matches = [...tracking.matchAll(phoneInText)];
  if (matches.length !== 1) return null;
  const [match] = matches;
  const contact = tracking.slice(0,match.index).trim().replace(/\s*[:–-]$/,'').toLowerCase();
  const tail = tracking.slice(match.index + match[0].length);
  // Accept a standalone contact or an introduction to recurring check calls.
  if (!/^\s*[.;]?$/.test(tail)) {
    const instruction = /^(?:[.;]\s+|\r?\n)\s*(?:please\s+)?call\s+(.+?)\.?$/i.exec(tail)?.[1];
    if (!instruction) return null;
    const routine = instruction.replace(/\s+(?:by|at)\s+\d{1,2}(?::\d{2})?\s*[ap]m(?:\s+[ecmp][ds]?t)?$/i,'');
    if (!/^(?:daily|(?:on|upon)\s+arrival\s*(?:and|&|\/)\s*departure(?:\s+at\s+(?:each|every)\s+stop)?(?:\s+and\s+daily)?)$/i.test(routine)) return null;
  }
  if (!/^broker\s+(?:phone|tel(?:ephone)?)$/.test(contact)) {
    const name = /^([a-z]{2,})[ \t]+([a-z]{2,})$/.exec(contact);
    if (!name) return null;
    const [,first,last] = name;
    const local = brokerEmail(load).split('@')[0];
    if (!['','.','_','-'].some(sep => local===first[0]+sep+last || local===first+sep+last)) return null;
  }
  return phoneLink(match[0],match[1]);
}

export function brokerPhoneContacts(load) {
  const rules = load.broker_rules || {};
  const contacts = (Array.isArray(load.steps) ? load.steps : []).filter(step => /^broker contact$/i.test(text(step?.title)));
  // The edited office value (including an intentional clear) supersedes
  // historical PDF contacts. Keep those contacts for facility-number exclusion.
  const raw = [rules.brokerPhone, rules.broker_phone, rules.brokerContact?.phone, ...contacts.map(step => step.brokerPhone)].filter(value => text(value));
  const numbers = raw.map(brokerDialNumber).filter(Boolean);
  const tracking = trackingBrokerPhone(load);
  if (Object.hasOwn(rules,'brokerPhone') &&
      (rules.brokerPhone===null || contacts.some(s=>Object.hasOwn(s,'officePhone')&&s.officePhone===rules.brokerPhone))) {
    const assigned=brokerDialNumber(rules.brokerPhone);
    return {assigned, conflict:Boolean(text(rules.brokerPhone)&&!assigned), known:tracking?[...numbers,tracking]:numbers};
  }
  const distinct = new Set(numbers.map(number => number.href));
  const conflict = numbers.length !== raw.length || distinct.size > 1;
  return {assigned:conflict ? null : numbers[0] || tracking, conflict, known:tracking ? [...numbers,tracking] : numbers};
}

export function brokerCallOptions(load, stop) {
  const {assigned,conflict} = brokerPhoneContacts(load);
  if (conflict) return {};
  if (assigned) return {assigned};
  if (Object.hasOwn(load.broker_rules||{},'brokerPhone')) return {};
  // A stop may name a broker desk only for a particular event. Keep that
  // instruction with the number and never promote it to the assigned contact.
  const broker = text(load.broker_name).toLowerCase();
  const firstWord = broker.split(/\s+/)[0];
  const names = ['the broker', 'broker', broker];
  if (firstWord.length >= 4 && !['logistics','transport','freight','truck','global','north','south','east','west'].includes(firstWord)) names.push(firstWord);
  const directions = [];
  for (const item of stopGuideItems(load,stop)) {
    // Bind the dialed number to the named broker within the same clause.
    for (const clause of item.body.split(/[,;]|\band\s+(?=(?:call|contact|dial|text)\b)/i)) {
      const action = /(?:^|[.!?]\s+)(?:please\s+)?(?:call|contact|dial)\s+(.+)/i.exec(clause.trim());
      if (!action || !names.some(name => name && (action[1].toLowerCase()+' ').startsWith(name+' '))) continue;
      const matches = [...action[1].matchAll(phoneInText)];
      if (matches.length === 1) {
        const phone = phoneLink(matches[0][0],matches[0][1]);
        if (phone) directions.push({phone,detail:item.body});
      }
    }
  }
  return {directions};
}

export function stepPhones(item, load, channel = 'call') {
  const sms = channel === 'sms';
  const action = sms ? /\b(?:text|sms)\b/i : /\b(?:call|phone|telephone|contact|tel|dial)\b/i;
  const prohibited = sms ? /\b(?:do not|don't|don’t|never|no)\s+(?:send\s+)?(?:a\s+)?(?:text|sms)\b/i
    : /\b(?:do not|don't|don’t|never|no)\s+(?:contact|phone|call|dial)\b/i;
  // Separate directions with distinct recipients, retaining shared forms such as “Call or text 312…”.
  const clauses = item.body.split(/[,;]\s*(?:and\s+|or\s+)?(?=(?:do not |don't |never )?(?:call|text|sms|dial|phone)\b)|(?<=\d)\s+(?:and|or)\s+(?=(?:call|text|sms|dial|phone)\b)/i);
  const actions = clauses.filter(part => action.test(part) && !prohibited.test(part));
  if (!actions.length && !/\b(?:call|phone|contact|dial|text|sms)\b/i.test(item.body) && action.test(item.label) && !prohibited.test(item.label)) actions.push(item.body);
  if (!actions.length) return [];
  const asChannel = links => sms ? links.filter(link => !link.href.includes(';')).map(link => ({...link, href:link.href.replace('tel:', 'sms:')})) : links;
  const found = actions.flatMap(part => [...part.matchAll(phoneInText)]
    .filter(m => !/\b(?:load|po|p\.o\.|order|ref(?:erence)?|pick[ -]?up|conf(?:irmation)?)\s*(?:number|no\.?|#|:)?\s*$/i.test(part.slice(0, m.index)))
    .map(m => phoneLink(m[0], m[1])).filter(Boolean));
  if (found.length) return asChannel(found);
  const namesBroker = sms ? /\b(?:text|sms)(?:\s+message)?\s+(?:to\s+)?(?:the\s+)?broker\b/i : /\b(?:call|contact|phone|dial)\s+(?:the\s+)?broker\b/i;
  if (!actions.some(part => namesBroker.test(item.label + ' ' + part))) return [];
  const rules = load?.broker_rules;
  if (Object.hasOwn(rules||{},'brokerPhone')) {
    const selected=brokerPhoneContacts(load).assigned;
    return selected?asChannel([selected]):[];
  }
  const contactSteps = Array.isArray(load?.steps) ? load.steps.filter(s => /^broker contact$/i.test(text(s?.title))) : [];
  const numbers = unique([rules?.brokerPhone, rules?.broker_phone, rules?.brokerContact?.phone, ...contactSteps.map(s => s.brokerPhone)].map(text));
  if (numbers.length !== 1) return [];
  const number = numbers[0];
  if (!number || !/^[+()0-9. xetnsio-]+$/i.test(number)) return [];
  const phone = phoneLink(number, number.match(/(?:ext(?:ension)?\.?|x)\s*(\d+)$/i)?.[1]);
  return phone ? asChannel([phone]) : [];
}

export function arrivalEmail(load, stop, label, arrivedAt, address = brokerEmail(load)) {
  const recipient = text(address);
  if (!arrivedAt || !emailAddress.test(recipient)) return null;
  const {subject, body} = arrivalMessage(load.load_number, stop, label, arrivedAt);
  return addressedDraft(recipient,subject,body);
}

function addressedDraft(recipient, subject, body) {
  return {recipient, subject, body, href:'mailto:' + encodeURIComponent(recipient).replace('%40', '@') +
    '?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body)};
}

export function arrivalDraftWithPods(draft, pods) {
  if (!draft || !pods.length) return draft;
  return addressedDraft(draft.recipient,draft.subject,arrivalBodyWithPods(draft.body,pods));
}

// Store only a cursor and an instruction fingerprint on this device.
export function guideStorageKey(loadId, stopKey, items) {
  let hash = 2166136261;
  for (const char of JSON.stringify(items)) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return 'rr:stop-guide:' + loadId + ':' + stopKey + ':' + (hash >>> 0).toString(16);
}

// The queue sets finishHeld=false only for a live Finish whose entire dependency
// chain is clear. A cached finishPending flag alone cannot move the driver on.
export function syncingFinish(stop) {
  return stop.finishPending===true && stop.finishHeld===false && !stop.doneAt &&
    !stop.arrivalNeedsReview && !stop.pickupReopened &&
    !(stop.pods?.length && stop.pods.every(pod=>pod.rejected));
}

// Navigation only. Keep every pending stop in the timeline until the server
// confirms completion, including the last stop when there is nowhere to advance.
export function driverStopFocus(stops,status,reportedAt,{queued=false,driverPreview=false}={}) {
  const open=stops.filter(stop=>stopStillOpen(stop,stops,status) || (stop.finishPending && !stop.doneAt));
  const syncing=queued || driverPreview ? [] : open.filter(syncingFinish);
  const remaining=open.filter(stop=>!syncing.includes(stop));
  const nextDelivery=queued ? null : nextAfterCompletedDelivery(stops,remaining,reportedAt,syncing);
  const expected=nextDelivery || remaining[0] || syncing.at(-1);
  let atStop=null, latestArrival=-Infinity;
  if(!nextDelivery)for(const stop of remaining){
    const time=Date.parse(reportedAt(stop));
    if(time>=latestArrival){latestArrival=time;atStop=stop;}
  }
  return {expected,atStop,nextDelivery,syncing};
}

// Only move the card focus. Earlier arrivals remain open for missing paperwork,
// and the driver's actual arrival at the next receiver still needs confirmation.
export function nextAfterCompletedDelivery(stops,openStops,reportedAt,syncing=[]) {
  const index=stops.findLastIndex(s=>s.kind==='delivery'&&(s.doneAt||syncing.includes(s))&&s.arrivedAt);
  if(index<1)return null;
  const prior=openStops.filter(s=>stops.indexOf(s)<index);
  const arrived=Date.parse(stops[index].arrivedAt);
  if(!prior.length||!prior.every(s=>s.kind==='delivery'&&!s.arrivalNeedsReview&&
    !s.finishPending&&Date.parse(reportedAt(s))<arrived))return null;
  const next=openStops.find(s=>stops.indexOf(s)>index);
  if(!next||next.kind!=='delivery'||next.arrivalNeedsReview||
     openStops.some(s=>stops.indexOf(s)>index&&reportedAt(s)))return null;
  return next;
}
