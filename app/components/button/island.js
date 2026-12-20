// Client island for the button component. Loaded automatically by the router
// (before the page entry); defineFine() registration happens before bootFine().
import { defineFine } from '/fine.js';

defineFine('k-button', {
  init(state) {
    return { bump() { state.clicks += 1; } };
  },
});