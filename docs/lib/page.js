// Shared docs page loader: every page exposes its own pathname so the single
// nav partial can mark the exact current link at render time. The marker ships
// in the static export too, so the nav stays correct without client JavaScript.
export const page = (title) => ({ request }) => ({
  title,
  path: new URL(request.url).pathname,
});
