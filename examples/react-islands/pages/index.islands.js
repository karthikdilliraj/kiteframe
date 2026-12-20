// Client entry for / — auto-injected because the page uses React and Fine islands.
import { bootFine, defineFine } from 'kiteframe/fine';
import { bootReact, defineReactIsland } from 'kiteframe/react/client';
import { Counter } from '../components/Counter.tsx';

defineFine('fine-count', {
  init(state) {
    return { inc() { state.count++; } };
  },
});

defineReactIsland('Counter', Counter);

bootFine();
bootReact();
