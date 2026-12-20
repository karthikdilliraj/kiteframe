import { registerMagic, store } from '/fine.js';

registerMagic('$theme', () => ({ label: 'Default', accent: '#4f6df5' }));
Object.assign(store, { theme: 'default' });