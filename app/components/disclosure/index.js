// Disclosure component: <k-include name="disclosure" k-with="{ title, open? }">
// and its element form <k-disclosure title="x" open>…body…</k-disclosure>.
// Native <details>/<summary>: keyboard and screen-reader behaviour needs no
// client JavaScript. `open` is an optional initial state, not a binding.
export default {
  partial: 'disclosure.html',
  element: true,
  css: 'disclosure.css',
  props: { title: 'string', 'open?': 'boolean' },
};
