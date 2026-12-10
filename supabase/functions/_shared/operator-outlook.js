const clientId = 'f1aab600-4f70-425f-a3e4-c9e9b18bdc06';
const microsoft = 'https://login.microsoftonline.com/consumers/oauth2/v2.0/';
const graph = 'https://graph.microsoft.com/v1.0/';
const scopes = 'offline_access https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.Send';
// Broader draft access is requested only by the explicit drafts connection.
export const draftScopes = scopes + ' https://graph.microsoft.com/Mail.ReadWrite';
export const portal = 'https://owner-op-road-ready.vercel.app';
export const project = 'https://ghwkcgczuwctzxsxmqzx.supabase.co';
export const callback = project + '/functions/v1/rr-outlook-sender/callback';
export const authorize = microsoft + 'authorize';
export { clientId, scopes };

export async function rpc(name, body, { getEnv, request }) {
  const key = getEnv('SUPABASE_SERVICE_ROLE_KEY');
  if (!key || getEnv('SUPABASE_URL')?.replace(/\/$/, '') !== project) throw Error('configuration');
  const response = await request(project + '/rest/v1/rpc/' + name, {
    method: 'POST',
    headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw Error('sender_store');
  return await response.json();
}

export async function exchange(fields, { getEnv, request }, { drafts = false } = {}) {
  const secret = getEnv('RR_OPERATOR_MAIL_CLIENT_SECRET');
  if (!secret) throw Error('configuration');
  const response = await request(microsoft + 'token', {
    method: 'POST',
    body: new URLSearchParams({ ...fields, client_id: clientId, client_secret: secret, scope: drafts ? draftScopes : scopes }),
  });
  if (!response.ok) throw Error('microsoft_token');
  const token = await response.json();
  // Microsoft may qualify Graph scopes. An omitted scope means the requested scopes were granted (RFC 6749 §5.1).
  const grants = typeof token.scope === 'string' ? token.scope.trim().toLowerCase().split(/\s+/) : [];
  const canSend = token.scope === undefined || grants.includes('mail.send') || grants.includes('https://graph.microsoft.com/mail.send');
  if (typeof token.access_token !== 'string' || !token.access_token || !canSend)
    throw Error('mail_scope');
  if (drafts && token.scope !== undefined && !grants.some(scope =>
      scope === 'mail.readwrite' || scope === 'https://graph.microsoft.com/mail.readwrite'))
    throw Error('draft_scope');
  return token;
}

export async function mailbox(access, request) {
  const r = await request(graph + 'me?$select=id,mail,userPrincipalName', {
    headers: { Authorization: 'Bearer ' + access },
  });
  if (!r.ok) throw Error('mail_identity');
  return r.json();
}

// Called only after the existing membership, rate limit and provisioning checks.
export async function sendPilotCode(email, deps, invite = null) {
  if (!deps.getEnv('RR_OPERATOR_MAIL_CLIENT_SECRET')) return false;
  const grant = invite
    ? await rpc('rr_company_admin_invite_mail_grant',{p_owner:invite.ownerId,p_email:email,p_invite:invite.id},deps)
    : await rpc('rr_operator_mail_token', { p_email: email }, deps);
  if (!grant) return false;
  const token = await exchange({ grant_type: 'refresh_token', refresh_token: grant.refresh }, deps);
  if (invite) {
    const me = await mailbox(token.access_token, deps.request);
    if (me.id !== grant.subject || ![me.mail,me.userPrincipalName].some(address=>address?.toLowerCase()===grant.sender.toLowerCase())) throw Error('mail_identity');
  }
  if (token.refresh_token && token.refresh_token !== grant.refresh) {
    // A concurrent refresh may have saved a newer grant. Either access token is valid for this request.
    await rpc(
      'rr_operator_mail_save',
      {
        p_sender: grant.sender,
        p_subject: grant.subject,
        p_refresh: token.refresh_token,
        p_revision: grant.revision,
      },
      deps
    );
  }
  const key = deps.getEnv('SUPABASE_SERVICE_ROLE_KEY');
  const link = await deps.request(
    project + '/auth/v1/admin/generate_link?redirect_to=' + encodeURIComponent(portal + '/operator'),
    {
      method: 'POST',
      headers: { apikey: key, Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'magiclink', email }),
    }
  );
  if (!link.ok) throw Error('code_generation');
  const issued = await link.json();
  if (
    issued.email?.toLowerCase() !== email ||
    !/^\d{6,10}$/.test(issued.email_otp) ||
    !/^[a-zA-Z0-9_-]{32,256}$/.test(issued.hashed_token)
  )
    throw Error('code_generation');
  const confirm = portal + '/operator/confirm' + (invite ? '?companyInvite='+invite.id : '');
  const body = invite ? [
    'You have been invited to manage Company Control in MyLoad. Company admins can manage dispatch, documents and payments.',
    'Sign in with this email address and review the invitation: '+confirm+'#token_hash='+issued.hashed_token,
    'Or enter code '+issued.email_otp+' at '+confirm+'. If the sign-in code expires, request a fresh one at '+portal+'/operator?company=1&invite='+invite.id+'.',
    'If you did not expect this invitation, you can ignore it.',
  ].join('\n\n') :
    'Your RoadReady sign-in code is ' +
    issued.email_otp +
    '.\n\nEnter the code at ' +
    confirm +
    ' using this email address, or open My Loads here:\n' +
    confirm +
    '#token_hash=' +
    issued.hashed_token +
    '\n\nUse the latest code once. If you did not request it, you can ignore this email.';
  const sent = await deps.request(graph + 'me/sendMail', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token.access_token, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: {
        subject: invite ? 'Invitation to MyLoad Company Control' : 'Your RoadReady sign-in code',
        body: { contentType: 'Text', content: body },
        toRecipients: [{ emailAddress: { address: email } }],
      },
      saveToSentItems: false,
    }),
  });
  if (sent.status !== 202) throw Error('mail_delivery');
  return true;
}

export async function officeAccessToken(call, deps) {
  const office = 'nartaexpress@hotmail.com';
  const grant = await call('rr_office_pod_sender_grant', {});
  if (grant?.sender !== office || !grant.subject || !grant.refresh || !grant.revision) throw Error('Office unavailable');
  const token = await exchange({grant_type:'refresh_token', refresh_token:grant.refresh}, deps);
  const me = await mailbox(token.access_token, deps.request);
  if (me.id !== grant.subject || ![me.mail, me.userPrincipalName].some(address => address?.toLowerCase() === office)) {
    throw Error('Office identity changed');
  }
  if (token.refresh_token && token.refresh_token !== grant.refresh) {
    const saved = await call('rr_operator_mail_save', {
      p_sender:office, p_subject:grant.subject, p_refresh:token.refresh_token, p_revision:grant.revision,
    });
    if (!saved) {
      // Another mailer may already have rotated this same grant. Never overwrite its newer revision.
      const current = await call('rr_office_pod_sender_grant', {});
      if (current?.sender !== office || current.subject !== grant.subject || !current.refresh ||
          !current.revision || current.revision === grant.revision) {
        throw Error('Office grant changed');
      }
    }
  }
  return token.access_token;
}

// The consent record is written only after the explicit drafts OAuth flow.
// Existing send-only grants never silently request a broader permission.
export async function officeDraftAccessToken(call, deps) {
  const office = 'nartaexpress@hotmail.com';
  const grant = await call('rr_office_invoice_draft_grant', {});
  if (grant?.drafts !== true || grant.sender !== office || !grant.subject || !grant.refresh || !grant.revision)
    throw Error('draft_connection');
  let token;
  try { token = await exchange({grant_type:'refresh_token',refresh_token:grant.refresh},deps,{drafts:true}); }
  catch (error) {
    if (['microsoft_token','mail_scope','draft_scope'].includes(error.message)) throw Error('draft_connection');
    throw error;
  }
  const me = await mailbox(token.access_token,deps.request);
  if (me.id !== grant.subject || ![me.mail,me.userPrincipalName].some(address => address?.toLowerCase() === office))
    throw Error('draft_connection');
  if (token.refresh_token && token.refresh_token !== grant.refresh) {
    const saved = await call('rr_operator_mail_save', {
      p_sender:office,p_subject:grant.subject,p_refresh:token.refresh_token,p_revision:grant.revision,
    });
    if (!saved) {
      const current = await call('rr_office_invoice_draft_grant', {});
      if (current?.drafts !== true || current.sender !== office || current.subject !== grant.subject ||
          !current.refresh || !current.revision || current.revision === grant.revision)
        throw Error('draft_connection');
    }
  }
  return token.access_token;
}
