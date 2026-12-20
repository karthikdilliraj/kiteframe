export default {
  name: 'default',
  css: ['style.css'],
  layout: 'layout.html',
  components: ['card', 'button', 'badge', 'alert', 'field', 'input', 'textarea', 'select', 'checkbox', 'radio-group', 'empty-state', 'pagination', 'disclosure', 'breadcrumbs', 'progress', 'tabs', 'dialog', 'table', 'skeleton'],
  partials: { nav: 'partials/nav.html', footer: 'partials/footer.html' },
  magics: { $theme: () => ({ label: 'Default', accent: '#4f6df5' }) },
  store: { theme: 'default' },
  runtime: 'runtime.js',
  head() { return '<meta name="theme-color" content="#4f6df5">'; },
};