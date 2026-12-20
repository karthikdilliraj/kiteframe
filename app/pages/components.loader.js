export const loader = ({ query }) => ({
  title: 'Components',
  theme: query?.theme === 'dark' ? 'dark' : null,
  planOptions: [
    { label: 'Free', value: 'free' },
    { label: 'Pro', value: 'pro' },
    { label: 'Enterprise (contact sales)', value: 'enterprise', disabled: true },
  ],
  billingOptions: [
    { label: 'Monthly', value: 'monthly' },
    { label: 'Yearly (save 20%)', value: 'yearly' },
    { label: 'Legacy plan', value: 'legacy', disabled: true },
  ],
  crumbs: {
    label: 'Component sections',
    items: [
      { label: 'Home', url: '/' },
      { label: 'Components', url: '/components' },
      { label: 'Showcase', current: true },
    ],
  },
  pagination: {
    label: 'Example pages',
    prevUrl: '/components?page=1',
    nextUrl: '/components?page=3',
    pages: [
      { label: '1', url: '/components?page=1' },
      { label: '2', url: '/components?page=2', current: true },
      { label: '3', url: '/components?page=3' },
    ],
  },
  firstPage: {
    label: 'First page',
    nextUrl: '/components?page=2',
    pages: [
      { label: '1', url: '/components?page=1', current: true },
      { label: '2', url: '/components?page=2' },
    ],
  },
  lastPage: {
    label: 'Last page',
    prevUrl: '/components?page=1',
    pages: [
      { label: '1', url: '/components?page=1' },
      { label: '2', url: '/components?page=2', current: true },
    ],
  },
  tableRows: [
    { region: 'North', q1: '12,400', q2: '14,100', trend: '+13%' },
    { region: 'South', q1: '9,850', q2: '10,200', trend: '+3.5%' },
    { region: 'East', q1: '8,950', q2: '9,300', trend: '+4%' },
  ],
  tableTotal: { q1: '31,200', q2: '33,600', trend: '+7.7%' },
  cardRows: [
    { team: 'Design', open: '2' },
    { team: 'Platform', open: '4' },
  ],
});
