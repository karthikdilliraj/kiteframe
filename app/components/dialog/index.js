// Dialog component: <k-dialog id="confirm" title="Delete it?" trigger="Open">
// …content…</k-dialog>, or <k-include name="dialog" k-with="{ id, title, trigger }">.
// SSR emits an open native <dialog>, so the content is visible and usable inline
// without JavaScript. The module at /components/dialog/dialog.js then closes it,
// reveals the trigger and uses showModal()/close(); Escape, focus trapping and
// focus return are the browser's job, not custom code.
export default {
  partial: 'dialog.html',
  element: true,
  css: 'dialog.css',
  props: {
    id: 'string',
    title: 'string',
    trigger: 'string',
    'closeLabel?': 'string',
  },
};
