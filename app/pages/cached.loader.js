let renders = 0;

export const loader = () => ({
  title: 'Cached',
  at: new Date().toISOString(),
  renders: ++renders,
});