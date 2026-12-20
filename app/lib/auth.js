// app/lib/auth.js — the demo's auth layer: built-in signed-cookie sessions
// backed by the sqlite users table, passwords via Bun.password.
import { getUserByEmail, getUserById } from './db.js';

export const authenticate = async (db, email, password) => {
  const user = getUserByEmail(db, String(email ?? '').trim().toLowerCase());
  if (!user) return null;
  if (!(await Bun.password.verify(String(password ?? ''), user.password_hash))) return null;
  return user;
};

// Fresh user record per request (auth.getUser), rendered without the hash.
export const userFromSession = (db, session) => {
  const row = getUserById(db, Number(session.sub));
  return row ? { id: row.id, name: row.name, email: row.email, role: row.role } : null;
};
