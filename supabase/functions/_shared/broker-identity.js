export function brokerScope(email){
  const value=String(email??'').trim().toLowerCase();
  if(!/^[a-z0-9.!#$%&'*+/=?^_~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(value))return '';
  const domain=value.split('@').at(-1);
  return /^(?:gmail\.com|outlook\.com|hotmail\.com|live\.com|yahoo\.com|aol\.com|icloud\.com|msn\.com|proton(?:mail)?\.com)$/.test(domain)?value:domain;
}
export function senderMatches(email,assignedEmail){
  const scope=brokerScope(assignedEmail),candidate=String(email??'').trim().toLowerCase();
  return Boolean(scope&&brokerScope(candidate)===scope);
}
export function validLoadNumber(value){return typeof value==='string'&&/^[A-Za-z0-9][A-Za-z0-9._/-]{1,59}$/.test(value);}
export function subjectMatches(subject,loadNumber){
  if(!validLoadNumber(loadNumber))return false;
  const escaped=loadNumber.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&');
  return new RegExp('(?:^|[^A-Za-z0-9._/-])'+escaped+'(?=$|[^A-Za-z0-9._/-])','i').test(String(subject??''));
}
