// app/lib/todos.js — per-user todo queries against data.db.

export const todosFor = (db, userId) =>
  db.query('SELECT id, title, done FROM todos WHERE user_id = ? ORDER BY id')
    .all(userId)
    .map((r) => ({ id: r.id, title: r.title, done: !!r.done }));

export const remaining = (db, userId) =>
  db.query('SELECT COUNT(*) AS n FROM todos WHERE user_id = ? AND done = 0').get(userId).n;

export const addTodo = (db, userId, title) => {
  if (userId && title) db.query('INSERT INTO todos (user_id, title) VALUES (?, ?)').run(userId, title);
};

export const toggleTodo = (db, id, userId) =>
  db.query('UPDATE todos SET done = NOT done WHERE id = ? AND user_id = ?').run(id, userId);

export const deleteTodo = (db, id, userId) =>
  db.query('DELETE FROM todos WHERE id = ? AND user_id = ?').run(id, userId);
