// Textarea component: <k-include name="textarea" k-with="{ id, name, value }">
// and its element form <k-textarea id="notes" name="notes" rows="{3}">.
// Initial content is escaped text, never parsed markup. Compose it inside
// <k-field> and pass `describedBy` the field's help/error IDs.
export default {
  partial: 'textarea.html',
  element: true,
  css: 'textarea.css',
  props: {
    'id?': 'string',
    'name?': 'string',
    'value?': 'any',
    'placeholder?': 'string',
    'rows?': 'number',
    'describedBy?': 'string',
    'invalid?': 'boolean',
    'required?': 'boolean',
    'disabled?': 'boolean',
  },
};
