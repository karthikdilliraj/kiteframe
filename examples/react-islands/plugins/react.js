// Auto-discovered by the live router and static export. The adapter is
// opt-in and resolves react/react-dom from this app's node_modules only when a
// k-react island renders.
import { reactIslands } from '../../../framework/react.js';
import { Counter } from '../components/Counter.tsx';

export default reactIslands({ components: { Counter } });
