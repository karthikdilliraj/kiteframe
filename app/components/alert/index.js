// Alert component: <k-include name="alert" k-with="{ title, message, tone? }">
// and its element form <k-alert title="x" message="y">.
// Static alerts are not live regions; pass `live` only for feedback that
// appears in response to an action after the page has loaded.
export default {
  partial: 'alert.html',
  element: true,
  css: 'alert.css',
  props: {
    'title?': 'string',
    message: 'string',
    'tone?': ['neutral', 'info', 'success', 'warning', 'danger'],
    'live?': 'boolean',
  },
};
