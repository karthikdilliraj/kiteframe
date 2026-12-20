// A hostile-but-valid string: script terminator, comment markers, HTML
// entities, quotes, a backslash and JS line separators must all round-trip
// through the JSON payload and React text without breaking the page.
const hostile = '</script><script>window.__pwned = true</script><!-- & " \' \u2028 \u2029 \\ -->';

export const loader = () => ({
  title: 'React islands on Kiteframe',
  initial: 3,
  second: 10,
  fineStart: 1,
  hostile,
  // Deliberately present in loader data but NOT passed through k-with: it
  // must never appear in a React island payload or the page HTML.
  serverOnly: 'loader-only-secret',
});
