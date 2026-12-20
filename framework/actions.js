// Action helpers — the one missing ergonomic for form handling.
//
// Actions return a string (303 redirect location) or a Response today. For
// validation failures, returning a redirect forces error plumbing through
// query params. `fail()` instead re-renders the route's page IN PLACE with
// your data merged over the loader result, at any status you choose:
//
//   import { fail } from 'kiteframe/framework/actions';
//
//   export const action = ({ form }) => {
//     if (!form.get('title')?.trim()) {
//       return fail(422, { errors: { title: 'required' }, values: { title: form.get('title') } });
//     }
//     return '/todos';
//   };
//
// The router catches the ActionFailure, skips the page cache, runs the loader
// normally, and renders the page with `errors`/`values` in its data — the
// template can show them with k-if/k-text/k-bind.

export class ActionFailure {
  constructor(status, data) {
    this.status = status;
    this.data = data;
  }
}

export function fail(status = 422, data = {}) {
  return new ActionFailure(status, data);
}