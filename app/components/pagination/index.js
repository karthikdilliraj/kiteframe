// Pagination component: <k-include name="pagination" k-with="{ pages, prevUrl?, nextUrl? }">
// and its element form <k-pagination k-with="{ pages, prevUrl, nextUrl }">.
// All URLs are caller-provided. Omit prevUrl/nextUrl at the first/last edge:
// those steps render as inert edge labels instead of dead links. `pages` is an
// array of { label, url, current? }; the current item is a span with
// aria-current="page", never a self-link.
export default {
  partial: 'pagination.html',
  element: true,
  css: 'pagination.css',
  props: {
    pages: 'array',
    'prevUrl?': 'string',
    'nextUrl?': 'string',
    'prevLabel?': 'string',
    'nextLabel?': 'string',
    'label?': 'string',
  },
};
