const invitationId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const portal = 'https://owner-op-road-ready.vercel.app';

// This is a membership reference, never an authentication token. The recipient
// must sign in with the verified invited email before the existing RPC can accept it.
export function companyInvitationUrl(id) {
  if (typeof id !== 'string' || !invitationId.test(id)) throw new Error('Invitation unavailable. Refresh the team list.');
  return portal + '/operator?company=1&invite=' + id.toLowerCase();
}
