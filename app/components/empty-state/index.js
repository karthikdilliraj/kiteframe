// Empty-state component: <k-include name="empty-state" k-with="{ title, message }">
// and its element form <k-empty-state title="x" message="y">…action…</k-empty-state>.
// Children render into the optional action slot.
export default {
  partial: 'empty-state.html',
  element: true,
  css: 'empty-state.css',
  props: { title: 'string', message: 'string' },
};
