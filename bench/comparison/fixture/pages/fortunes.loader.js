import { loadFortunes } from '../../data.js';

export const loader = () => ({ fortunes: loadFortunes() });
