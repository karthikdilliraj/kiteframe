// Radio group component: <k-include name="radio-group" k-with="{ name, legend, options }">
// and its element form <k-radio-group name="plan" legend="Billing period" options="{ plans }">.
// Renders a native <fieldset>/<legend> and one labeled <input type="radio"> per
// option. All radios share `name`; `value` selects at most one by string
// comparison (0 and '' included). Required radios keep native validation.
export default {
  partial: 'radio-group.html',
  element: true,
  css: 'radio-group.css',
  props: {
    name: 'string',
    legend: 'string',
    options: 'array',
    'id?': 'string',
    'value?': 'any',
    'describedBy?': 'string',
    'invalid?': 'boolean',
    'required?': 'boolean',
    'disabled?': 'boolean',
  },
};
