// Login IS an action: verify credentials, sign a session cookie, PRG redirect.
// Wrong credentials fail() in place — the page re-renders with the error and
// the entered email, no redirect dance.
import { fail } from '../../framework/actions.js';
import { beginSession } from '../../framework/auth.js';
import { safeRedirect } from '../../framework/security.js';
import { authenticate } from '../lib/auth.js';

export const action = async ({ form, ctx }) => {
  const user = await authenticate(ctx.db, form.get('email'), form.get('password'));
  if (!user) {
    return fail(422, { error: true, values: { email: form.get('email') ?? '' } });
  }
  const { header } = beginSession({ id: user.id, role: user.role }, { secret: ctx.sessionSecret });
  return new Response(null, {
    status: 303,
    headers: { location: safeRedirect(form.get('next')), 'set-cookie': header },
  });
};
