// Shared production/training boundary. Historical real cancellations and TONU
// remain visible in their proper views; practice freight never counts as revenue.
const testPrefixes=['TEST-','QA-','RR-POD-TEST-','RR-POD-LIVE-QA-'];

export function isTestLoad(load){
  const number=String(load?.load_number??load?.loadNumber??'').trim().toUpperCase();
  return load?.broker_rules?.testOnly===true||load?.broker_rules?.testOnly==='true'||
    testPrefixes.some(prefix=>number.startsWith(prefix));
}

export function isRetiredTestLoad(load){
  return isTestLoad(load)&&(Boolean(load.cancelled_at)||['cancelled','closed','delivered'].includes(load.status));
}

// Exclude retired practice loads before the history count and page range.
export function realLoadHistory(query){
  for(const prefix of testPrefixes)query=query.not('load_number','ilike',prefix+'%');
  return query.or('broker_rules->>testOnly.is.null,broker_rules->>testOnly.neq.true');
}
