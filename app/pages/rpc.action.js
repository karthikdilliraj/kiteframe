// A "server method" the island calls over fetch. Actions may return any
// Response — returning JSON turns them into RPC endpoints; the router passes
// the Response through untouched (CSRF is checked first, like every action).
export const action = ({ form }) => {
  const name = (form.get('name') ?? '').trim();
  if (!name) {
    return new Response(JSON.stringify({ error: 'Name is required' }), {
      status: 422,
      headers: { 'content-type': 'application/json' },
    });
  }
  return new Response(JSON.stringify({
    reply: `Hello, ${name.toUpperCase()}! (from the server, ${new Date().toISOString()})`,
  }), { headers: { 'content-type': 'application/json' } });
};