// Select component: <k-include name="select" k-with="{ id, name, options }">
// and its element form <k-select id="plan" name="plan" options="{ plans }">.
// `options` is an array of { label, value, disabled? }. The initial `value`
// selects the matching option by string comparison, so 0 and '' work; omit it
// to let the browser select the first option. Compose inside <k-field>.
export default {
  partial: 'select.html',
  element: true,
  css: 'select.css',
  props: {
    'id?': 'string',
    'name?': 'string',
    options: 'array',
    'value?': 'any',
    'describedBy?': 'string',
    'invalid?': 'boolean',
    'required?': 'boolean',
    'disabled?': 'boolean',
  },
};
