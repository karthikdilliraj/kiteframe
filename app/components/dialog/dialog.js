// Progressive-enhancement module for k-dialog. Include it explicitly:
//   <script type="module" src="/components/dialog/dialog.js"></script>
// It keeps the SSR <dialog> content exactly where it is, closes the inline
// fallback, and opens the same node with showModal(). Escape handling, the
// modal focus trap and background inertness come from the native dialog.
const roots = [...document.querySelectorAll('[data-k-dialog]')];

for (const [index, root] of roots.entries()) {
  if (root.hasAttribute('data-k-dialog-enhanced')) continue;
  const dialog = root.querySelector('dialog.k-dialog-panel');
  const trigger = root.querySelector('[data-k-dialog-open]');
  const close = root.querySelector('[data-k-dialog-close]');
  if (!dialog || !trigger || !close) continue;
  if (typeof dialog.showModal !== 'function' || typeof dialog.close !== 'function') continue;

  if (!dialog.id) {
    let id = `kite-dialog-${index}`;
    let n = 1;
    while (document.getElementById(id)) id = `kite-dialog-${index}-${n++}`;
    dialog.id = id;
  }
  trigger.setAttribute('aria-controls', dialog.id);
  const title = dialog.querySelector('.k-dialog-title');
  if (title) {
    if (!title.id) title.id = `${dialog.id}-title`;
    if (!dialog.hasAttribute('aria-labelledby')) dialog.setAttribute('aria-labelledby', title.id);
  }

  let openedFromTrigger = false;
  trigger.addEventListener('click', () => {
    if (dialog.open) return;
    openedFromTrigger = true;
    dialog.showModal();
  });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (openedFromTrigger) trigger.focus();
    openedFromTrigger = false;
  });

  if (dialog.open) dialog.close(); // drop the SSR inline state, keep the content
  root.setAttribute('data-k-dialog-enhanced', '');
}
