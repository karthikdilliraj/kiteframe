import { todosFor, remaining } from '../lib/todos.js';

export const loader = ({ ctx }) => ({
  title: 'Todos',
  todos: todosFor(ctx.db, ctx.user.id),   // rows belong to the signed-in user only
  left: remaining(ctx.db, ctx.user.id),
});
