import {brokerDialNumber, brokerPhoneContacts, stepPhones} from './stopGuide.js';

const clean = value => typeof value === 'number' && Number.isFinite(value) ? String(value) : typeof value === 'string' ? value.trim() : '';
const region = /\b(?:A[LKRSZ]|C[AOT]|D[CE]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[ATI]|W[AIVY]|PR|AB|BC|MB|NB|NL|NS|NT|NU|ON|PE|QC|SK|YT)\b/i;
const postal = new RegExp(region.source + '[,\\s]+([0-9]{5}(?:-[0-9]{4})?|[A-Z]\\d[A-Z]\\s?\\d[A-Z]\\d)\\b','gi');
const house = /^(?:\d+[A-Z]?(?:[-/]\d+[A-Z]?)?|[NSEW]\d+(?:\s?[NSEW]\d+)?)\s+(?=[\w.'-]*[A-Za-z])/i;

function streetAddress(value, place) {
  let address = clean(value).replace(/^\s*(?:(?:pickup|delivery|shipper|receiver)\s+)?address\s*:\s*/i,'');
  if (!address) return '';
  if (place && address.toLowerCase().startsWith(place.toLowerCase()) && /[\s,;|·:-]/.test(address[place.length] || '')) {
    address = address.slice(place.length).replace(/^[\s,;|·:-]+/,'');
  }
  address = address.replace(/\s+[–—/-]\s+/g,', ').replace(/\s*[\r\n|;·]+\s*/g,', ').replace(/\s+/g,' ').trim();
  const matches = [...address.matchAll(postal)];
  if (matches.length > 1) return ''; // Two postal addresses require dispatch to identify this stop.
  if (matches.length) address = address.slice(0,matches[0].index + matches[0][0].length);
  else {
    address = address.replace(/,?\s+(?:USA|US|United States|Canada)\.?$/i,'').trim();
    if (!(new RegExp(region.source + '$','i')).test(address)) return '';
  }
  const parts = address.split(/\s*,\s*/).filter(Boolean);
  // A facility may itself start with a number. Use the street nearest to the locality.
  const first = parts.findLastIndex(part => house.test(part) && !/\b(?:logistics|LLC|Inc\.?|warehouse|storage|distribution center)\s*$/i.test(part));
  if (first < 0) return '';
  return parts.slice(first).join(', ');
}

export function sourceKind(step) {
  const value = clean(step?.kind || step?.type || clean(step?.title).split(/[·|]/)[0]);
  if (/^pick[ -]?up(?:\s*#?\s*\d+)?$/i.test(value)) return 'pickup';
  if (/^(?:final\s+)?(?:delivery|drop(?:[ -]?off)?)(?:\s*#?\s*\d+)?$/i.test(value)) return 'delivery';
  return '';
}

function referenceRows(stop, source, instructions) {
  const rows = [];
  const add = (label,value) => {
    for (const entry of Array.isArray(value) ? value : [value]) {
      const val = clean(entry);
      // Accept a list only when every entry is a complete identifier.
      // Keep commas in free-form descriptions and quantities intact.
      if (['Pickup number','PO number'].includes(label) && val.includes(',')) {
        const parts = val.split(',').map(item=>item.trim());
        if (parts.every(item=>/^(?=[A-Z0-9-]*\d)[A-Z0-9](?:[A-Z0-9-]*[A-Z0-9])?$/i.test(item))) {
          for (const part of parts) add(label,part);
          continue;
        }
      }
      if (val && !rows.some(row => row.label === label && row.value === val)) rows.push({label,value:val});
    }
  };
  const primary = stop.kind === 'pickup' ? 'Pickup number' : 'Delivery number';
  const parse = (input, preserveLeading=false) => {
    const text = clean(input);
    let count = 0;
    const pattern = /\b(?:(P\.?O\.?|purchase order|P\/?U|pick[ -]?up|delivery|B\.?O\.?L\.?|appointment|customer ref(?:erence)?|ref(?:erence)?)\s*(?:number\b|no\b\.?|nr\b\.?|#|:)\s*[:#]?\s*|(P\.?O\.?|P\/?U)\s+)([A-Z0-9][A-Z0-9_./-]*)/gi;
    for (const match of text.matchAll(pattern)) {
      const kind = match[1] || match[2];
      const token = match[3];
      const value = token.replace(/[./-]+$/,'');
      if (!/\d/.test(value) && !(match[1] && /^[A-Z]{2,}$/.test(value) && !/^(?:NONE|TBD|PENDING|UNKNOWN)$/.test(value))) continue;
      const key = kind.replace(/[./ -]/g,'').toLowerCase();
      const labels = {po:'PO number',purchaseorder:'PO number',pu:'Pickup number',pickup:'Pickup number',delivery:'Delivery number',bol:'BOL number',appointment:'Appointment number'};
      const label = labels[key] || 'Reference';
      if (label !== primary && ['Delivery number','Pickup number'].includes(label)) continue;
      if (!count && preserveLeading) add(primary,text.slice(0,match.index).replace(/[|·/,;\s]+$/,''));
      add(label,value); count++;
      // A single PO label may introduce several comma-separated identifiers.
      if (label === 'PO number') {
        const continuation = text.slice(match.index + match[0].length).match(/^(?:\s*,\s*(?=[A-Z0-9-]*\d)[A-Z0-9][A-Z0-9-]*(?=\s*(?:$|[,.|;/])))+/i);
        if (continuation) for (const extra of continuation[0].split(',')) add(label,extra);
      }
    }
    return count;
  };
  if (!parse(stop.reference,true)) add(primary,stop.reference);
  add(primary,stop.kind === 'pickup' ? source.pickupNumber : source.deliveryNumber);
  add('PO number', source.poNumber);
  add('PO number', source.poNumbers);
  add('BOL number', source.bolNumber);
  for (const text of instructions) parse(text);
  return rows;
}

function applicableNotes(load, stop, sameKind) {
  const notes = [clean(stop.note)];
  for (const step of Array.isArray(load.steps) ? load.steps : []) {
    if (!step || sourceKind(step)) continue;
    const target = clean(step.title).match(/^(?:at\s+)?(pickup|delivery|drop)\b(?:\s*#?\s*(\d+))?/i);
    const role = target?.[1].toLowerCase() === 'drop' ? 'delivery' : target?.[1].toLowerCase();
    const key = step.stopKey || step.stop_key;
    if (key ? key === stop.key : (role || step.appliesTo) === stop.kind && (target?.[2] ? Number(target[2]) === stop.number : sameKind === 1)) {
      notes.push([step.title, step.detail].filter(Boolean).join(': '));
    }
  }
  return notes.filter(Boolean);
}

function facilityCalls(stop, source, localNotes, loadSteps, sameKind) {
  const pickup = stop.kind === 'pickup';
  const role = pickup ? /\b(?:shipper|shipping(?:\s+(?:office|desk|department))?)\b/i : /\b(?:receiver|consignee|receiving(?:\s+(?:office|desk|department))?)\b/i;
  const other = pickup ? /\b(?:broker|dispatch|carrier|driver|receiver|consignee|receiving|lumper|after[ -]hours)\b/i : /\b(?:broker|dispatch|carrier|driver|shipper|shipping|lumper|after[ -]hours)\b/i;
  const known = [source.facilityPhone,source.contactPhone,source.phone,pickup ? source.shipperPhone : source.receiverPhone].map(brokerDialNumber).filter(Boolean);
  for (const line of localNotes.flatMap(note => note.split(/[\r\n;]+/))) {
    const match = /^\s*(?:shipper|shipping|receiver|receiving|consignee|facility)(?:\s+(?:phone|tel(?:ephone)?|contact))?\s*:\s*(.+)$/i.exec(line);
    if (match && !other.test(line)) {
      const number = brokerDialNumber(match[1].trim().replace(/\.$/,''));
      if (number) known.push(number);
    }
  }
  // General directions qualify only if they explicitly refer to this role. A generic
  // instruction with a phone number applies only when it belongs to this particular stop.
  const general = loadSteps.filter(s => s && !sourceKind(s) && !s.stopKey && !s.stop_key && !s.appliesTo &&
    !/^(?:at\s+)?(?:pickup|delivery|drop)\b/i.test(clean(s.title))).map(s => [s.title,s.detail].filter(Boolean).join(': '));
  const found = new Map();
  for (const [i,note] of [...localNotes,...general].entries()) {
    for (const clause of note.split(/[\r\n;]+|(?<=[.!?])\s+(?=[A-Z])|,?\s+(?:and|then)\s+(?=(?:call|contact|dial|text)\b)/)) {
      const action = /\b(?:call|phone|dial|contact)\s+(.+)/i.exec(clause);
      if (!action || /\b(?:do\s+not|don't|don’t|never|no|must\s+not)\b/i.test(clause) || other.test(action[1])) continue;
      const namesThisFacility = stop.place && action[1].toLowerCase().includes(stop.place.toLowerCase());
      const explicitlyNamed = role.test(action[1]) || namesThisFacility;
      const local = i < localNotes.length;
      if (!local && sameKind > 1 && !namesThisFacility) continue;
      if (!explicitlyNamed && !(local && /^(?:the\s+)?(?:(?:facility|warehouse|dock|gate|ahead|before|upon|on arrival|when)\b|(?:at\s+)?[+(]?\d)/i.test(action[1]))) continue;
      const numbers = stepPhones({label:'',body:clause},{}).filter(n=>n.href.startsWith('tel:'));
      if (numbers.length === 1) found.set(numbers[0].href,{...numbers[0],detail:clause.trim()});
      else if (!numbers.length && new Set(known.map(n => n.href)).size === 1) found.set(known[0].href,{...known[0],detail:clause.trim()});
    }
  }
  return [...found.values()];
}

// Only raise this for an explicit seal rule at this delivery. This is
// independent of any broker clearance required before leaving the site.
export function sealApprovalRequired(stop) {
  if (stop.kind!=='delivery' || stop.doneAt || stop.terminalProgress?.handledAt) return false;
  return String(stop.note||stop.detail||'').split(/[.;!\n]/).some(line=>
    /\b(?:written (?:consent|approval|permission|authorization)|(?:get|obtain|require[sd]?) (?:broker )?(?:approval|consent|permission))\b/i.test(line) &&
    /\b(?:seal (?:break|removal)|(?:break(?:ing)?|cut(?:ting)?|open(?:ing)?|remov(?:e|ing)) (?:the )?seal)\b/i.test(line) &&
    !/\b(?:no (?:written )?(?:approval|consent|permission)|not required)\b/i.test(line));
}

export function stopPresentation(load, stop, stops = []) {
  const steps = Array.isArray(load.steps) ? load.steps : [];
  const sources = steps.filter(s => sourceKind(s) === stop.kind);
  const source = {...stop,...sources[(stop.number || 1)-1]};
  const sameKind = stops.filter(s => s.kind === stop.kind).length || sources.length || 1;
  const endpoint = stop.kind === 'pickup' ? stop.number === 1 : stop.number === sameKind;
  const place = clean(stop.place || source.place || source.company);
  const structured = [source.street,source.city, [source.state,source.zip].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const fallback = endpoint ? load[stop.kind + '_address'] : '';
  const detail = clean(source.detail);
  const addressDetail = house.test(detail) || (place && detail.toLowerCase().startsWith(place.toLowerCase())) ? detail : '';
  const candidates = [source.street ? structured : '',stop.address,source.address,addressDetail,fallback];
  const address = candidates.map(value => streetAddress(value,place)).find(Boolean) || '';
  const notes = applicableNotes(load,stop,sameKind);
  const calls = facilityCalls(stop,source,notes,steps,sameKind);
  const brokers = calls.length ? brokerPhoneContacts(load).known : [];
  // A tracking call repeated in the stop note is still a broker call. A
  // different, explicitly specified extension can reach a separate desk.
  const facility = calls.filter(call => !brokers.some(phone =>
    call.href===phone.href || (!call.href.includes(';') || !phone.href.includes(';')) &&
      call.href.split(';')[0]===phone.href.split(';')[0]));
  return {address, mapsHref:address ? 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(address) : '',
    rawAddress:clean(stop.address || source.address || structured || fallback),place,
    references:referenceRows(stop,source,notes),facilityCalls:facility};
}
