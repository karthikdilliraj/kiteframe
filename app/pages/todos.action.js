import { addTodo, toggleTodo, deleteTodo, todosFor } from '../lib/todos.js';

export const action = ({ form, ctx }) => {
  if (!ctx.user) return '/login'; // guards already redirect, but never trust input alone
  const intent = form.get('intent');
  if (intent === 'add') addTodo(ctx.db, ctx.user.id, (form.get('title') ?? '').trim());
  else if (intent === 'toggle') toggleTodo(ctx.db, Number(form.get('id')), ctx.user.id);
  else if (intent === 'delete') deleteTodo(ctx.db, Number(form.get('id')), ctx.user.id);
  // Push the fresh list to every socket of THIS user — other tabs and devices
  // re-render live instead of waiting for a reload.
  ctx.hub?.sendTo(ctx.user.id, { type: 'todos', todos: todosFor(ctx.db, ctx.user.id) });
  return '/todos'; // PRG
};
