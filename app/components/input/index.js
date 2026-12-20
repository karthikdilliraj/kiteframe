// Input component: <k-include name="input" k-with="{ id, name, value }">
// and its element form <k-input id="email" name="email" type="email">.
// A native <input> with SSR defaults. Compose it inside <k-field>: the field
// supplies the visible label and derives help/error IDs, so `describedBy`
// points at those IDs (e.g. "email-help email-error").
export default {
  partial: 'input.html',
  element: true,
  css: 'input.css',
  props: {
    'id?': 'string',
    'name?': 'string',
    'type?': ['text', 'email', 'password', 'search', 'url', 'tel', 'number', 'date'],
    'value?': 'any',
    'placeholder?': 'string',
    'describedBy?': 'string',
    'invalid?': 'boolean',
    'required?': 'boolean',
    'disabled?': 'boolean',
  },
};
