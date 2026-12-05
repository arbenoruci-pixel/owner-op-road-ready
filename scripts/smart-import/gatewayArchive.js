'use client';

const maxSize = 4 * 1024 * 1024;
const denied = 'Open the same signed-in RoadReady owner account to read its gateway originals.';
const validSha = (sha) => typeof sha === 'string' && /^[a-f0-9]{64}$/.test(sha);
const activeAccount = () => typeof window === 'undefined' ? '' : window.localStorage.getItem('owner-op-account-data-owner-v1');
async function defaultClient() {
  return (await import('../../../../lib/owner-op-cloud/client.js')).cloudClient();
}
async function ownerCheck(accountId,client,localAccount) {
  if (!accountId || localAccount()!==accountId || !client) throw Error(denied);
  const {data,error} = await client.auth.getSession();
  if (error || data?.session?.user?.id!==accountId || localAccount()!==accountId) throw Error(denied);
}
function sourceFrom(row) {
  if (!row || !row.id || !validSha(row.sha256) || !Number.isSafeInteger(row.byte_size) || row.byte_size<1 || row.byte_size>maxSize ||
      typeof row.original_name!=='string' || !/\.csv$/i.test(row.original_name) || /[/\\\x00-\x1f]/.test(row.original_name)) {
    throw Error('The gateway original has incomplete metadata. Refresh the list.');
  }
  return {id:row.id,fileName:row.original_name,sourceLabel:row.source_label,provenance:row.provenance,
    periodStart:row.period_start??null,periodEnd:row.period_end??null,reportedAt:row.reported_at??null,
    byteSize:row.byte_size,sha256:row.sha256};
}
export async function listGatewaySources({accountId}, {getClient=defaultClient,activeAccount:localAccount=activeAccount}={}) {
  const client = await getClient();
  await ownerCheck(accountId,client,localAccount);
  const {data,error} = await client.rpc('rr_owner_gateway_sources');
  if (error || !Array.isArray(data)) throw Error('Could not retrieve the private source list. Check the connection and try again.');
  await ownerCheck(accountId,client,localAccount);
  return data.map(sourceFrom);
}
export async function readGatewaySourceFile({accountId,source}, {getClient=defaultClient,activeAccount:localAccount=activeAccount}={}) {
  const client = await getClient();
  await ownerCheck(accountId,client,localAccount);
  if (!source?.id || !validSha(source.sha256)) throw Error('Select an original from the private source list.');
  const {data,error} = await client.rpc('rr_owner_gateway_source_original',{p_id:source.id});
  if (error || !Array.isArray(data) || data.length!==1) throw Error('This original could not be retrieved from the current account.');
  const row=data[0], actual=sourceFrom(row);
  if (actual.id!==source.id || actual.sha256!==source.sha256 || actual.byteSize!==source.byteSize || actual.fileName!==source.fileName ||
      typeof row.original_base64!=='string' || row.original_base64.length>5700000) throw Error('The archived original does not match its listing.');
  const bytes=Uint8Array.from(atob(row.original_base64), character=>character.charCodeAt(0));
  const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
  if (bytes.length!==actual.byteSize || digest!==actual.sha256) throw Error('The original failed its file integrity check.');
  await ownerCheck(accountId,client,localAccount);
  return new File([bytes],actual.fileName,{type:'text/csv'});
}
