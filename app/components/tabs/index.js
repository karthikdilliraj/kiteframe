// Tabs component: <k-tabs label="Account settings">…panels…</k-tabs>.
// Every direct child of the rendered slot becomes a panel. Without JavaScript
// all panels stay visible in document order, each with its own heading. The
// module at /components/tabs/tabs.js adds the tablist, roving tabindex,
// active-panel semantics and keyboard support; include it explicitly on pages
// that want the enhanced behaviour.
export default {
  partial: 'tabs.html',
  element: true,
  css: 'tabs.css',
  props: {
    'id?': 'string',
    'label?': 'string',
  },
};
