import { toggleDigest } from '../../data.js';

export function action({ form, ctx }) {
  if (form.get('intent') === 'toggle') toggleDigest(ctx.user.id);
  return '/account';
}
