// Client entry for the / page's islands (injected automatically by the router).
import { defineFine, bootFine } from '/fine.js';

defineFine('counter', {
  init(state) {
    return { inc() { state.count++; } };
  },
});

bootFine();