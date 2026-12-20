// Serializes a (patched) node tree back to an HTML string.
// Text and attribute values are escaped; raw-text nodes (script/style) pass
// through untouched. Any leftover k-* directive attributes are stripped so
// the browser receives clean, final DOM markup.

export function escapeText(value) {
  if (!/[&<>]/.test(value)) return value;
  return value.replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export const escapeAttr = (value) => escapeText(value).replace(/"/g, '&quot;');

export function serialize(node, options = {}) {
  switch (node.type) {
    case 'root':
      return node.children.map((c) => serialize(c, options)).join('');
    case 'text':
      return node.raw ? node.value : escapeText(node.value);
    case 'comment':
      return `<!--${node.value}-->`;
    case 'doctype':
      return node.value;
    case 'element': {
      const attrs = node.attrs
        .filter((attr) => options.keepDirectives || !attr.name.toLowerCase().startsWith('k-'))
        .map((attr) => (attr.value === '' ? ` ${attr.name}` : ` ${attr.name}="${escapeAttr(attr.value)}"`))
        .join('');
      if (node.void) return `<${node.tag}${attrs}>`;
      return `<${node.tag}${attrs}>${node.children.map((c) => serialize(c, options)).join('')}</${node.tag}>`;
    }
    default:
      throw new Error(`Cannot serialize node of type "${node.type}"`);
  }
}