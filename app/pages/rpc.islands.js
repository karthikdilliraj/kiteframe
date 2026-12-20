// Client island for /rpc — the client → server → client round trip.
// State starts from the server payload; call() POSTs to the page's action
// (CSRF header, like any sessioned fetch) and writes the JSON reply back into
// reactive state — the DOM updates without a reload.
import { defineFine, bootFine } from '/fine.js';

defineFine('rpc', {
  init(state) {
    return {
      async call() {
        const res = await fetch('/rpc', {
          method: 'POST',
          headers: {
            'x-kite-csrf': state.csrfToken ?? '',
            'content-type': 'application/x-www-form-urlencoded',
          },
          body: new URLSearchParams({ name: state.name }),
        });
        const data = await res.json();
        if (data.error) { state.error = data.error; state.reply = null; }
        else { state.reply = data.reply; state.error = null; }
      },
    };
  },
});

bootFine();