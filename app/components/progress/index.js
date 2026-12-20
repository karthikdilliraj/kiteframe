// Progress component: <k-include name="progress" k-with="{ label, value }">
// and its element form <k-progress label="Upload" value="{40}">.
// Omit `value` for an indeterminate progress bar. The native <progress>
// element carries the semantics; the wrapping <label> gives it a readable
// name and the numeric fallback text stays available without script support.
export default {
  partial: 'progress.html',
  element: true,
  css: 'progress.css',
  props: {
    label: 'string',
    'value?': 'number',
    'max?': 'number',
    'valueText?': 'string',
  },
};
