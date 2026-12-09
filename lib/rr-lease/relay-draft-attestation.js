import {createHash,createHmac} from 'node:crypto';

export const relayDraftDomain='rr-relay-draft-costs-v1';

// This key authorizes only the exact scoped draft-cost commit. Its value stays
// in encrypted server configuration and the database's private key table.
export function signRelayDraft({actorId,requestHash,pdf,keyValue,now=Date.now()}) {
  let key;
  try { key=JSON.parse(keyValue); } catch { throw Error('Draft signing is unavailable.'); }
  if (!key || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(key.keyId || '') ||
    typeof key.secretHex!=='string' || !/^[a-f0-9]{64}$/i.test(key.secretHex) ||
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(actorId || '') ||
    !/^[a-f0-9]{64}$/.test(requestHash || '') || !(pdf instanceof Uint8Array))
    throw Error('Draft signing is unavailable.');
  const keyId=key.keyId,expiresAt=Math.floor(now/1000)+120;
  const pdfHash=createHash('sha256').update(pdf).digest('hex');
  const message=[relayDraftDomain,keyId,actorId.toLowerCase(),requestHash,pdfHash,expiresAt].join('\n');
  const signature=createHmac('sha256',Buffer.from(key.secretHex,'hex')).update(message).digest('hex');
  return {keyId,expiresAt,signature};
}
