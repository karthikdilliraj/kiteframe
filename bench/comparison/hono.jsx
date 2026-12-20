/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { getCookie, verify } from '../../framework/auth.js';
import { csrfMatches, csrfToken } from '../../framework/csrf.js';
import { getUser, loadFortunes, secret, toggleDigest } from './data.js';

function Fortunes({ fortunes }) {
  return <html lang="en"><head><meta charset="utf-8" /><title>Fortunes</title></head><body><table><caption>Fortunes</caption><thead><tr><th scope="col">ID</th><th scope="col">Message</th></tr></thead><tbody>{fortunes.map(({ id, message }) => <tr><td>{id}</td><td>{message}</td></tr>)}</tbody></table></body></html>;
}

function Account({ user, token }) {
  return <html lang="en"><head><meta charset="utf-8" /><title>Account</title></head><body><h1>{user.name}</h1><p>{user.digest ? 'Digest on' : 'Digest off'}</p><form method="post" action="/account"><input type="hidden" name="_csrf" value={token} /><button type="submit" name="intent" value="toggle">Toggle digest</button></form></body></html>;
}

export function createHonoApp() {
  const app = new Hono();
  app.get('/fortunes', (c) => c.html('<!doctype html>' + <Fortunes fortunes={loadFortunes()} />));

  app.use('/account', async (c, next) => {
    const cookie = getCookie(c.req.raw);
    const session = verify(cookie, secret);
    const user = session ? getUser(session) : null;
    if (!user) return c.redirect('/login?next=%2Faccount', 303);
    c.set('account', { cookie, user });
    await next();
  });
  app.get('/account', (c) => {
    const { user, cookie } = c.get('account');
    return c.html('<!doctype html>' + <Account user={user} token={csrfToken(cookie, secret)} />);
  });
  app.post('/account', async (c) => {
    const { user, cookie } = c.get('account');
    const form = new URLSearchParams(await c.req.text());
    if (!csrfMatches(cookie, secret, form.get('_csrf'))) {
      return c.text('CSRF token missing or invalid', 403);
    }
    if (form.get('intent') === 'toggle') toggleDigest(user.id);
    return c.redirect('/account', 303);
  });
  return app;
}
