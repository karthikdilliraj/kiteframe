import { registerMagic, store } from '/fine.js';

registerMagic('$theme', () => ({ label: 'Dark', accent: '#9db4ff' }));
Object.assign(store, { theme: 'dark' });