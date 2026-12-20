// A small, dependency-free HTML parser.
// Produces a tree of nodes: { type: 'root' | 'element' | 'text' | 'comment' | 'doctype' }.
// Handles quoted/unquoted/boolean attributes, void elements, self-closing tags,
// comments, doctypes, common optional end tags, raw-text and RCDATA elements,
// and HTML character references.

import { HTML_ENTITIES } from './html-entities.js';

export const VOID_ELEMENTS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

const RAW_TEXT_ELEMENTS = new Set(['script', 'style']);
const RCDATA_ELEMENTS = new Set(['textarea', 'title']);
const NUMERIC_REPLACEMENTS = {
  0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e,
  0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021, 0x88: 0x02c6,
  0x89: 0x2030, 0x8a: 0x0160, 0x8b: 0x2039, 0x8c: 0x0152,
  0x8e: 0x017d, 0x91: 0x2018, 0x92: 0x2019, 0x93: 0x201c,
  0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014,
  0x98: 0x02dc, 0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a,
  0x9c: 0x0153, 0x9e: 0x017e, 0x9f: 0x0178,
};
const CHARACTER_REFERENCE = /&(#(?:[xX][\da-fA-F]+|\d+);?|[a-zA-Z][a-zA-Z\d]{0,30};?)/g;

export function decodeEntities(text, inAttribute = false) {
  return text.replace(CHARACTER_REFERENCE, (match, body, offset) => {
    if (body[0] === '#') {
      const hex = body[1] === 'x' || body[1] === 'X';
      const code = parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10);
      if (code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '\uFFFD';
      return String.fromCodePoint(NUMERIC_REPLACEMENTS[code] ?? code);
    }
    for (let length = body.length; length > 0; length--) {
      const name = body.slice(0, length);
      if (!Object.hasOwn(HTML_ENTITIES, name)) continue;
      const next = text[offset + 1 + length];
      if (inAttribute && !name.endsWith(';') && next && /[a-zA-Z\d=]/.test(next)) return match;
      return HTML_ENTITIES[name] + body.slice(length);
    }
    return match;
  });
}

const P_CLOSERS = new Set([
  'address', 'article', 'aside', 'blockquote', 'details', 'dialog', 'div', 'dl',
  'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4',
  'h5', 'h6', 'header', 'hgroup', 'hr', 'li', 'main', 'menu', 'nav', 'ol', 'p',
  'pre', 'search', 'section', 'table', 'ul', 'dt', 'dd',
]);
const P_BOUNDARIES = ['button', 'template', 'table', 'td', 'th', 'svg', 'math'];
const OPTIONAL_END = {
  li: [['li'], ['ul', 'ol', 'menu', 'template']],
  dt: [['dt', 'dd'], ['dl', 'template']],
  dd: [['dt', 'dd'], ['dl', 'template']],
  rt: [['rt', 'rp'], ['ruby', 'template']],
  rp: [['rt', 'rp'], ['ruby', 'template']],
  option: [['option'], ['select', 'datalist', 'optgroup', 'template']],
  optgroup: [['option', 'optgroup'], ['select', 'datalist', 'template']],
  td: [['td', 'th'], ['tr', 'table', 'template']],
  th: [['td', 'th'], ['tr', 'table', 'template']],
  tr: [['tr'], ['table', 'thead', 'tbody', 'tfoot', 'template']],
  thead: [['thead', 'tbody', 'tfoot'], ['table', 'template']],
  tbody: [['thead', 'tbody', 'tfoot'], ['table', 'template']],
  tfoot: [['thead', 'tbody', 'tfoot'], ['table', 'template']],
};

function closeOptional(stack, tags, boundaries) {
  for (let i = stack.length - 1; i > 0; i--) {
    const tag = stack[i].tag;
    if (boundaries.includes(tag)) break;
    if (tags.includes(tag)) {
      stack.length = i;
      return;
    }
  }
}

const TAG_OPEN = /<([a-zA-Z][a-zA-Z0-9-]*)/y;

export function parse(html) {
  const root = { type: 'root', children: [] };
  const stack = [root];
  const top = () => stack[stack.length - 1];
  const pushText = (value, raw = false) => {
    if (!value) return;
    top().children.push({ type: 'text', value: raw ? value : decodeEntities(value), raw });
  };

  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) { pushText(html.slice(i)); break; }
    if (lt > i) pushText(html.slice(i, lt));

    // Comments
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      const stop = end === -1 ? html.length : end;
      top().children.push({ type: 'comment', value: html.slice(lt + 4, stop) });
      i = end === -1 ? html.length : end + 3;
      continue;
    }

    // Doctype / declarations
    if (html.startsWith('<!', lt)) {
      const end = html.indexOf('>', lt);
      const stop = end === -1 ? html.length : end + 1;
      top().children.push({ type: 'doctype', value: html.slice(lt, stop) });
      i = stop;
      continue;
    }

    // Closing tags
    if (html.startsWith('</', lt)) {
      const end = html.indexOf('>', lt);
      const stop = end === -1 ? html.length : end;
      const name = html.slice(lt + 2, stop).trim().toLowerCase();
      for (let s = stack.length - 1; s > 0; s--) {
        if (stack[s].tag === name) { stack.length = s; break; }
      }
      i = end === -1 ? html.length : end + 1;
      continue;
    }

    // Opening tags
    TAG_OPEN.lastIndex = lt;
    const match = TAG_OPEN.exec(html);
    if (!match) { pushText('<'); i = lt + 1; continue; }

    const tag = match[1].toLowerCase();
    let j = lt + match[0].length;
    const attrs = [];
    let selfClosing = false;

    while (j < html.length) {
      while (j < html.length && /\s/.test(html[j])) j++;
      if (j >= html.length) break;
      if (html[j] === '>') { j++; break; }
      if (html.startsWith('/>', j)) { selfClosing = true; j += 2; break; }

      const nameStart = j;
      while (j < html.length && !/[\s=/>]/.test(html[j])) j++;
      const attrName = html.slice(nameStart, j);
      if (!attrName) { j++; continue; }

      while (j < html.length && /\s/.test(html[j])) j++;
      let value = '';
      if (html[j] === '=') {
        j++;
        while (j < html.length && /\s/.test(html[j])) j++;
        const quote = html[j];
        if (quote === '"' || quote === "'") {
          j++;
          const valueStart = j;
          while (j < html.length && html[j] !== quote) j++;
          value = html.slice(valueStart, j);
          j++; // closing quote
        } else {
          const valueStart = j;
          while (j < html.length && !/[\s>]/.test(html[j])) j++;
          value = html.slice(valueStart, j);
        }
      }
      attrs.push({ name: attrName, value: decodeEntities(value, true) });
    }

    if (P_CLOSERS.has(tag)) closeOptional(stack, ['p'], P_BOUNDARIES);
    if (Object.hasOwn(OPTIONAL_END, tag)) {
      const [optionalTags, boundaries] = OPTIONAL_END[tag];
      // An optgroup closes both its current option and any previous optgroup.
      if (tag === 'optgroup') closeOptional(stack, ['option'], ['select', 'datalist', 'optgroup', 'template']);
      closeOptional(stack, optionalTags, boundaries);
    }
    const node = {
      type: 'element',
      tag,
      attrs,
      children: [],
      void: VOID_ELEMENTS.has(tag),
      selfClosing,
    };
    top().children.push(node);
    i = j;

    // Raw-text and RCDATA elements stop at the matching end tag. RCDATA
    // also decodes entities so server output and DOM text have the same value.
    const rawText = RAW_TEXT_ELEMENTS.has(tag);
    if (rawText || RCDATA_ELEMENTS.has(tag)) {
      const closeRe = new RegExp(`</${tag}\\s*>`, 'i');
      const rest = html.slice(i);
      const close = closeRe.exec(rest);
      const raw = close ? rest.slice(0, close.index) : rest;
      if (raw) node.children.push({ type: 'text', value: rawText ? raw : decodeEntities(raw), raw: rawText });
      i = close ? i + close.index + close[0].length : html.length;
      continue;
    }

    if (!node.void && !selfClosing) stack.push(node);
  }

  return root;
}

// Shape-specialized deep clone of a parse tree — the server-side analogue of
// lit-html's native importNode(). Much faster than structuredClone because it
// only handles our closed node shape (strings, booleans, arrays, plain objects;
// no cycles, no builtins).
//
// ⚠️ MUST stay in sync with the node shapes produced by parse() above. If the
// parser gains a field or node type, update this function too — the round-trip
// test in test/parser.test.js guards the current shape.
export function cloneNode(node) {
  switch (node.type) {
    case 'root':
      return { type: 'root', children: node.children.map(cloneNode) };
    case 'element':
      return {
        type: 'element',
        tag: node.tag,
        attrs: node.attrs.map((attr) => ({ name: attr.name, value: attr.value })),
        children: node.children.map(cloneNode),
        void: node.void,
        selfClosing: node.selfClosing,
      };
    case 'text':
      return { type: 'text', value: node.value, raw: node.raw };
    case 'comment':
    case 'doctype':
      return { type: node.type, value: node.value };
    default:
      throw new Error(`Cannot clone node of type "${node.type}"`);
  }
}