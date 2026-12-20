const items = {
  1: { name: 'Kite', desc: 'The zero-dependency SSR engine.' },
  2: { name: 'Kiteframe', desc: 'The file-based framework layer.' },
};

export const loader = ({ params }) => {
  const item = items[params.id];
  if (!item) return null; // → 404
  return { title: item.name, name: item.name, desc: item.desc };
};