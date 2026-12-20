// Checkbox component: <k-include name="checkbox" k-with="{ name, label, value }">
// and its element form <k-checkbox name="digest" label="Weekly digest" value="weekly" checked>.
// A native checkbox wrapped in its own <label>. `value` defaults to "on" and
// `checked` only sets the initial state; an unchecked box is naturally omitted
// from form submission.
export default {
  partial: 'checkbox.html',
  element: true,
  css: 'checkbox.css',
  props: {
    'id?': 'string',
    'name?': 'string',
    label: 'string',
    'value?': 'any',
    'checked?': 'boolean',
    'describedBy?': 'string',
    'invalid?': 'boolean',
    'required?': 'boolean',
    'disabled?': 'boolean',
  },
};
