// Progressive-enhancement module for k-tabs. Include it explicitly:
//   <script type="module" src="/components/tabs/tabs.js"></script>
// It reads the already-rendered panel markup, so callers never duplicate labels:
// each panel's data-k-tab-label overrides its first heading, which is otherwise
// used as the tab label. Each root is an independent closure with stable IDs.
const roots = [...document.querySelectorAll('[data-k-tabs]')];

for (const [rootIndex, root] of roots.entries()) {
  if (root.hasAttribute('data-k-tabs-enhanced')) continue;
  const container = root.querySelector('.k-tabs-panels');
  if (!container) continue;
  const panels = [...container.children].filter((node) => node.nodeType === 1);
  if (panels.length === 0) continue;

  const rootId = root.id || `kite-tabs-${rootIndex}`;
  const idFor = (base) => {
    let candidate = base;
    let n = 1;
    while (document.getElementById(candidate)) candidate = `${base}-${n++}`;
    return candidate;
  };

  const tablist = document.createElement('div');
  tablist.className = 'k-tabs-list';
  tablist.setAttribute('role', 'tablist');
  tablist.setAttribute('aria-label', root.dataset.kTabsLabel || 'Tabs');

  const tabs = [];
  let active = 0;

  const labelFor = (panel, index) => {
    const explicit = panel.getAttribute('data-k-tab-label');
    if (explicit) return explicit.trim();
    const heading = panel.querySelector('h1, h2, h3, h4, h5, h6');
    const text = heading?.textContent.replace(/\s+/g, ' ').trim();
    return text || `Tab ${index + 1}`;
  };

  const select = (index, { focus = false } = {}) => {
    active = index;
    for (const [i, tab] of tabs.entries()) {
      const selected = i === index;
      tab.setAttribute('aria-selected', selected ? 'true' : 'false');
      tab.setAttribute('tabindex', selected ? '0' : '-1');
    }
    for (const [i, panel] of panels.entries()) {
      panel.toggleAttribute('hidden', i !== index);
    }
    if (focus) tabs[index].focus();
  };

  for (const [index, panel] of panels.entries()) {
    if (!panel.id) panel.id = idFor(`${rootId}-panel-${index + 1}`);
    const tab = document.createElement('button');
    tab.type = 'button';
    tab.className = 'k-tabs-tab';
    tab.id = idFor(`${rootId}-tab-${index + 1}`);
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', panel.id);
    tab.textContent = labelFor(panel, index);
    tab.addEventListener('click', () => select(index));
    panel.setAttribute('role', 'tabpanel');
    if (!panel.hasAttribute('tabindex')) panel.tabIndex = 0;
    if (!panel.hasAttribute('aria-labelledby')) panel.setAttribute('aria-labelledby', tab.id);
    tabs.push(tab);
    tablist.append(tab);
  }

  tablist.addEventListener('keydown', (event) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const tab = event.target.closest('[role="tab"]');
    if (!tab) return;
    const from = tabs.indexOf(tab);
    if (from < 0) return;
    let next;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = (from + 1) % tabs.length;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = (from - 1 + tabs.length) % tabs.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = tabs.length - 1;
    else return;
    event.preventDefault();
    select(next, { focus: true });
  });

  container.parentNode.insertBefore(tablist, container);
  root.setAttribute('data-k-tabs-enhanced', '');
  select(active);
}
