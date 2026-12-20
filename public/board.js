// Drag-and-drop board component — runs entirely in the browser after hydration.
//
// Handlers are delegated, so they evaluate against the component root scope
// ($event / $el + state + methods). Item identity is read from the DOM
// (data-item), the standard delegation pattern — not from loop variables.
//
// Drag feedback (dragging/over classes) is applied directly to the DOM and kept
// OUT of reactive state, so mid-drag re-renders never destroy the dragged node
// (which would cancel HTML5 drag). Only the final drop commits a reorder to
// reactive state, triggering one batched re-render.

import { defineFine, bootFine } from '/fine.js';

defineFine('board', {
  init(state) {
    let dragId = null;

    const idOf = (event) => Number(event.target.closest('[data-item]')?.dataset.item);
    const clearOver = () =>
      document.querySelectorAll('.card-item.over').forEach((el) => el.classList.remove('over'));
    const cleanup = () => {
      dragId = null;
      clearOver();
      document.querySelectorAll('.card-item.dragging').forEach((el) => el.classList.remove('dragging'));
    };

    return {
      startDrag(event) {
        const id = idOf(event);
        if (Number.isNaN(id)) return;
        dragId = id;
        event.dataTransfer.setData('text/plain', String(id));
        event.dataTransfer.effectAllowed = 'move';
        event.target.closest('[data-item]')?.classList.add('dragging');
      },
      over(event) {
        event.preventDefault(); // required to allow a drop
        event.dataTransfer.dropEffect = 'move';
        const id = idOf(event);
        clearOver();
        if (id !== dragId) event.target.closest('[data-item]')?.classList.add('over');
      },
      drop(event) {
        event.preventDefault();
        const id = idOf(event);
        const from = state.items.findIndex((item) => item.id === dragId);
        const to = state.items.findIndex((item) => item.id === id);
        if (from >= 0 && to >= 0 && from !== to) {
          const [moved] = state.items.splice(from, 1);
          state.items.splice(to, 0, moved); // reactive → schedules one re-render
        }
        cleanup();
      },
      end() {
        cleanup();
      },
      // Per-item handler scope: `item` comes from data-k-scope (the k-for loop
      // binding), so this reads item.id directly — no DOM dataset lookup needed.
      remove(id) {
        const idx = state.items.findIndex((item) => item.id === id);
        if (idx >= 0) state.items.splice(idx, 1); // reactive → reconciled re-render
      },
    };
  },
});

bootFine();