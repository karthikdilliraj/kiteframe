// Logout is an action too (a POST — so CSRF applies like everywhere else).
import { endSession } from '../../framework/auth.js';

export const action = () => new Response(null, {
  status: 303,
  headers: { location: '/', 'set-cookie': endSession() },
});