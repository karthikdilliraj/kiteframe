// The schema matches the original demo database so startup can adopt it in place.
export const schema = {
  models: {
    users: {
      fields: {
        id: { type: 'integer', required: true, primaryKey: true },
        email: { type: 'text', required: true, unique: true },
        name: { type: 'text', required: true },
        password_hash: { type: 'text', required: true },
        role: { type: 'text', required: true, default: 'user' },
      },
    },
    todos: {
      fields: {
        id: { type: 'integer', required: true, primaryKey: true },
        user_id: { type: 'integer', required: true },
        title: { type: 'text', required: true },
        done: { type: 'integer', required: true, default: 0 },
      },
    },
  },
};

export const getUserByEmail = (db, email) => db.query('SELECT * FROM users WHERE email = ?').get(email);
export const getUserById = (db, id) => db.query('SELECT * FROM users WHERE id = ?').get(id);

export function seedDemo(db) {
  const seeded = db.transaction(() => {
    const count = db.query('SELECT COUNT(*) AS n FROM users').get().n;
    if (count !== 0) return false;

    const insertUser = db.query('INSERT INTO users (email, name, password_hash, role) VALUES (?, ?, ?, ?)');
    const ada = insertUser.run('ada@kite.dev', 'Ada', Bun.password.hashSync('kite123'), 'admin').lastInsertRowid;
    const bob = insertUser.run('bob@kite.dev', 'Bob', Bun.password.hashSync('kite123'), 'user').lastInsertRowid;
    const insertTodo = db.query('INSERT INTO todos (user_id, title, done) VALUES (?, ?, ?)');
    insertTodo.run(ada, 'Review the logged-out flow (guards + CSRF)', 1);
    insertTodo.run(ada, 'Make a todo as ada — bob never sees it', 0);
    insertTodo.run(bob, 'Try ?theme=dark', 1);
    insertTodo.run(bob, 'Peek at the streamed /stream page', 0);
    return true;
  }).immediate();

  if (seeded) {
    console.log('[demo] seeded accounts (password "kite123"): ada@kite.dev (admin), bob@kite.dev (user)');
  }
}
