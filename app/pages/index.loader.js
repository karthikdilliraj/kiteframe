export const loader = ({ query }) => ({
  title: 'Home',
  greeting: query.name ? `Hello, ${query.name}!` : 'Hello!',
  count: 0,
  clicks: 0,
  rows: Array.from({ length: 5000 }, (_, i) => i),
});