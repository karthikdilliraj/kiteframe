// Client island for /todos — live multi-device sync over WebSocket.
// The server pushes the user's fresh todo list on every mutation; assigning
// reactive state re-renders the k-for list without a reload.
import { defineFine, bootFine } from '/fine.js';

defineFine('live-todos', {
  init(state) {
    const ws = new WebSocket(`ws://${location.host}/live`);
    ws.onmessage = (event) => {
      try {
        const msg = JSON.parse(event.data);
        if (msg.type === 'todos' && Array.isArray(msg.todos)) {
          state.todos = msg.todos;
          state.left = msg.todos.filter((t) => !t.done).length;
        }
      } catch { /* ignore malformed frames */ }
    };
    return { liveSocket: ws };
  },
});

bootFine();