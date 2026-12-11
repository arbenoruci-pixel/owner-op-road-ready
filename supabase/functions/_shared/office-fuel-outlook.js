// The existing confidential client already has these permissions for this
// mailbox. The separate fuel opt-in and active worker lease gate this refresh.
import {clientId, mailbox} from './operator-outlook.js';

const sender = 'nartaexpress@hotmail.com';
const scope = 'offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.ReadWrite';

export async function officeFuelAccessToken(call, deps, leaseId) {
  if (!leaseId) throw Error('fuel_connection');
  const readGrant = () => call('rr_office_fuel_read_grant', {p_lease_id: leaseId});
  const grant = await readGrant();
  if (grant?.sender !== sender || !grant.subject || !grant.revision || !grant.refresh)
    throw Error('fuel_connection');

  const secret = deps.getEnv('RR_OPERATOR_MAIL_CLIENT_SECRET');
  if (!secret) throw Error('configuration');
  const response = await deps.request('https://login.microsoftonline.com/consumers/oauth2/v2.0/token', {
    method: 'POST',
    redirect: 'error',
    body: new URLSearchParams({
      client_id: clientId,
      client_secret: secret,
      grant_type: 'refresh_token',
      refresh_token: grant.refresh,
      scope,
    }),
  });
  if (!response.ok) throw Error('fuel_connection');
  const token = await response.json();
  const grants = typeof token.scope === 'string' ? token.scope.toLowerCase().split(/\s+/) : [];
  if (typeof token.access_token !== 'string' || !token.access_token ||
      (token.scope !== undefined && !grants.some(item => /^(?:https:\/\/graph\.microsoft\.com\/)?mail\.read(?:write)?$/.test(item))))
    throw Error('fuel_connection');

  const identity = await mailbox(token.access_token, deps.request);
  if (identity.id !== grant.subject || ![identity.mail, identity.userPrincipalName].some(value =>
    typeof value === 'string' && value.toLowerCase() === sender))
    throw Error('fuel_connection');

  if (token.refresh_token && token.refresh_token !== grant.refresh) {
    const saved = await call('rr_operator_mail_save', {
      p_sender: sender, p_subject: grant.subject, p_refresh: token.refresh_token, p_revision: grant.revision,
    });
    // If another worker won the rotation, use its revision without overwriting it.
    if (!saved) {
      const current = await readGrant();
      if (current?.subject !== grant.subject || current.sender !== sender || !current.refresh ||
          !current.revision || current.revision === grant.revision)
        throw Error('fuel_connection');
    }
  }
  return token.access_token;
}
