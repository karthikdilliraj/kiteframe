// Button component: <k-include name="button" k-with="{ label, kind? }">
// and its element form <k-button label="x">. Ships a client island (k-button),
// styles and a typed-prop schema the router validates on both forms.
export default {
  partial: 'button.html',
  element: true,
  island: { name: 'k-button', file: 'island.js' },
  css: 'button.css',
  props: { label: 'string', 'kind?': ['primary', 'ghost'] },
};