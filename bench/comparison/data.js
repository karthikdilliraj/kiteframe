import { Database } from 'bun:sqlite';

export const secret = 'local-benchmark-fixture-only';

const db = new Database(':memory:');
db.exec(`
  CREATE TABLE fortunes (id INTEGER PRIMARY KEY, message TEXT NOT NULL);
  CREATE TABLE account (id INTEGER PRIMARY KEY, name TEXT NOT NULL, digest INTEGER NOT NULL);
  INSERT INTO account VALUES (1, 'Ada & Co', 0);
`);

const insert = db.query('INSERT INTO fortunes (message) VALUES (?)');
for (const message of [
  'The simplest answer can be the hardest to find.',
  'A small experiment beats a large assumption.',
  'Make the easy path the reliable path.',
  'Give each idea a fair test.',
  'Uncertainty is a reason to measure.',
  'Find the cost before paying it.',
  'A fast guess can still be wrong.',
  'Keep the useful parts small.',
  'Read the result before running again.',
  'A quiet server can still be busy.',
  'Input can include <b>markup</b> & symbols.',
  '寿司とお茶',
]) insert.run(message);

const allFortunes = db.query('SELECT id, message FROM fortunes');
const accountById = db.query('SELECT id, name, digest FROM account WHERE id = ?');
const toggleById = db.query('UPDATE account SET digest = 1 - digest WHERE id = ?');

export function loadFortunes() {
  const fortunes = allFortunes.all();
  fortunes.push({ id: 0, message: 'A fortune added at request time.' });
  fortunes.sort((a, b) => a.message.localeCompare(b.message));
  return fortunes;
}

export function getUser(session) {
  return accountById.get(session.sub);
}

export function toggleDigest(id) {
  toggleById.run(id);
}
