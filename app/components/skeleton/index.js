// Skeleton component: <k-include name="skeleton" k-with="{ shape, size }">
// and its element form <k-skeleton shape="text" size="md" width="60%">.
// Purely decorative: aria-hidden, no controls, no live region. The caller
// decides when it renders and when real content replaces it; to announce
// loading, wrap it in a labelled aria-busy region (see the docs).
export default {
  partial: 'skeleton.html',
  element: true,
  css: 'skeleton.css',
  props: {
    'shape?': ['text', 'block', 'circle'],
    'size?': ['sm', 'md', 'lg'],
    'width?': 'string',
    'height?': 'string',
  },
};
