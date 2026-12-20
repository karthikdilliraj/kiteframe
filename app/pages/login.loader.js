export const loader = ({ query }) => ({
  title: 'Sign in',
  error: query.error === '1',
  next: query.next ?? '/',
});