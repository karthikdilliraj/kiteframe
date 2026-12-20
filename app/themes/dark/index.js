export default {
  name: 'dark',
  css: ['style.css'],
  layout: '../default/layout.html',
  components: ['card', 'button', 'badge', 'alert', 'field', 'input', 'textarea', 'select', 'checkbox', 'radio-group', 'empty-state', 'pagination', 'disclosure', 'breadcrumbs', 'progress', 'tabs', 'dialog', 'table', 'skeleton'],
  partials: { nav: 'partials/nav.html', footer: '../default/partials/footer.html' },
  magics: { $theme: () => ({ label: 'Dark', accent: '#9db4ff' }) },
  store: { theme: 'dark' },
  runtime: 'runtime.js',
  head() { return '<meta name="theme-color" content="#101423">'; },
};