// Card component: <k-include name="card" k-with="{ title, body }">
// and its element form <k-card title="x" body="y"> with a children slot.
export default {
  partial: 'card.html',
  element: true,
  css: 'card.css',
  props: { title: 'string', body: 'string' },
};