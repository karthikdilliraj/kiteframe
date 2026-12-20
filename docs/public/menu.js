// Mobile docs drawer: the native <dialog> opens from the left and reuses the
// server-rendered navigation. Without JavaScript the <details> fallback keeps
// the same links reachable inline.
const drawer = document.querySelector('#menu-drawer');

if (typeof drawer?.showModal === 'function') {
  const trigger = document.querySelector('.menu-trigger');
  const fallback = document.querySelector('#menu-fallback');
  const slot = drawer.querySelector('.menu-nav-slot');
  const nav = fallback?.querySelector('nav');
  const mobile = matchMedia('(max-width: 59.9375rem)');

  if (trigger && fallback && slot && nav) {
    slot.append(nav);
    fallback.hidden = true;
    trigger.hidden = false;

    trigger.addEventListener('click', () => {
      if (!drawer.open) drawer.showModal();
    });

    // Clicks on the backdrop land on the dialog element itself.
    drawer.addEventListener('click', (event) => {
      if (event.target === drawer) drawer.close();
    });

    // Escape is handled natively; return focus to the trigger on close.
    drawer.addEventListener('close', () => {
      if (mobile.matches) trigger.focus();
    });

    // Crossing back to the desktop rail closes the drawer; leaving it open
    // would trap focus in an invisible dialog.
    mobile.addEventListener('change', () => {
      if (!mobile.matches && drawer.open) drawer.close();
    });
  }
}
