// Table component: <k-include name="table" k-with="{ caption, rows }">
// and its element form <k-table caption="…" label="…">…sections…</k-table>.
// The component owns only the native <table>, its <caption> and a scrollable
// wrapper. Callers own the row markup: <thead>/<tbody>/<tfoot>, <th scope> and
// <tr>/<td> arrive through the children slot untouched. No sorting, paging or
// client-side data-grid behaviour is added.
export default {
  partial: 'table.html',
  element: true,
  css: 'table.css',
  props: {
    caption: 'string',
    'label?': 'string',
  },
};
