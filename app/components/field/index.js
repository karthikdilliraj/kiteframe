// Field component: <k-include name="field" k-with="{ id, label, help?, error? }">
// and its element form <k-field id="email" label="Email">…control…</k-field>.
// The slotted native control keeps its own name/value/form semantics. Help and
// error elements get IDs derived from `id`, so the caller wires them with
// aria-describedby="<id>-help <id>-error" in the example.
export default {
  partial: 'field.html',
  element: true,
  css: 'field.css',
  props: {
    id: 'string',
    label: 'string',
    'help?': 'string',
    'error?': 'string',
    'required?': 'boolean',
  },
};
