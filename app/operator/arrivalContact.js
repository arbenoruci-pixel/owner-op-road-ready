// Only the dedicated dispatch field opts a stop into automatic arrival mail.
export function arrivalContact(value, label) {
  const address=String(value??'').trim().toLowerCase();
  if(!address)return '';
  const [local,domain,...extra]=address.split('@');
  if(address.length>254 || extra.length || !domain ||
    !/^[a-z0-9._%+-]{1,64}$/.test(local) || local.startsWith('.') || local.endsWith('.') || local.includes('..') ||
    !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain))
    throw Error('Enter one valid arrival email for '+label+' or leave it blank.');
  return address;
}
