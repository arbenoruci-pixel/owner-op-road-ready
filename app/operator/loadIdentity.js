// Shared production/training boundary. Historical real cancellations and TONU
// remain visible in their proper views; practice freight never counts as revenue.
export function isTestLoad(load){
  return load?.broker_rules?.testOnly===true||load?.broker_rules?.testOnly==='true'||
    /^(?:TEST-|QA-|RR-POD-TEST-|RR-POD-LIVE-QA-)/i.test(String(load?.load_number??load?.loadNumber??'').trim());
}

export function isRetiredTestLoad(load){
  return isTestLoad(load)&&(Boolean(load.cancelled_at)||['cancelled','closed','delivered'].includes(load.status));
}
