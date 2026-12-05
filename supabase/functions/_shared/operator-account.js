import {project} from './operator-outlook.js';

export async function ensureInvitedAccount(email,serviceHeaders,request) {
  // Create only an invited, unconfirmed identity. Access still requires verifying the email.
  const user = await request(project + '/auth/v1/admin/users', {
    method: 'POST',
    headers: serviceHeaders,
    body: JSON.stringify({ email, email_confirm: false }),
  });
  if (!user.ok) {
    const reason = await user.json().catch(() => ({}));
    const duplicate =
      [409, 422].includes(user.status) &&
      [reason.error_code, reason.code].some(
        (code) => code === 'email_exists' || code === 'user_already_exists'
      );
    if (!duplicate) throw new Error('provisioning');
  }
}
