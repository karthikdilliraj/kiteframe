// Badge component: <k-include name="badge" k-with="{ label, tone? }">
// and its element form <k-badge label="x" tone="info">.
// A compact inline label; tones are monochrome and documented in the demo.
export default {
  partial: 'badge.html',
  element: true,
  css: 'badge.css',
  props: { label: 'string', 'tone?': ['neutral', 'info', 'success', 'warning', 'danger'] },
};
