// Breadcrumbs component: <k-include name="breadcrumbs" k-with="{ items }">
// and its element form <k-breadcrumbs k-with="{ items }">.
// `items` is an array of { label, url?, current? }. Every URL is supplied by
// the caller; the current crumb is a non-link <span aria-current="page">.
// An optional `current` string appends the page label after the linked trail.
export default {
  partial: 'breadcrumbs.html',
  element: true,
  css: 'breadcrumbs.css',
  props: {
    items: 'array',
    'current?': 'string',
    'label?': 'string',
  },
};
