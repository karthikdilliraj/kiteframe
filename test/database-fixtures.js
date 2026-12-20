// Shared portable schema fixture used by SQLite, PostgreSQL and MongoDB tests.
// No defaults, optional unique fields, single-column primary-key indexes or
// SQL-only constraints: every adapter genuinely supports these models.
export const portableBaseline = {
  models: {
    accounts: {
      fields: {
        id: { type: 'integer', primaryKey: true, required: true },
        email: { type: 'text', required: true, unique: true },
        name: { type: 'text', required: true },
        active: { type: 'boolean', required: true },
        rating: { type: 'real' },
        avatar: { type: 'blob' },
      },
      indexes: {
        accounts_by_active: { fields: ['active', 'id'] },
      },
    },
    notes: {
      fields: {
        slug: { type: 'text', primaryKey: true, required: true },
        account_id: { type: 'integer', required: true },
        title: { type: 'text', required: true },
        pinned: { type: 'boolean', required: true },
        score: { type: 'real' },
        raw: { type: 'blob' },
      },
      indexes: {
        notes_by_pin: { fields: ['pinned', 'slug'] },
        notes_by_account: { fields: ['account_id'] },
      },
    },
  },
};

export const portableTarget = structuredClone(portableBaseline);
portableTarget.models.notes.fields.summary = { type: 'text' };
portableTarget.models.notes.indexes.notes_by_summary = { fields: ['summary'] };

export const sqliteMigrations = [
  { id: '001_add_summary', statements: ['ALTER TABLE notes ADD COLUMN summary TEXT'] },
  {
    id: '002_fill_summary',
    statements: [
      { sql: 'UPDATE notes SET summary = ? WHERE summary IS NULL', params: ['imported'] },
      'CREATE INDEX notes_by_summary ON notes(summary)',
    ],
  },
];

export const postgresMigrations = [
  { id: '001_add_summary', statements: ['ALTER TABLE notes ADD COLUMN summary TEXT'] },
  {
    id: '002_fill_summary',
    statements: [
      { sql: 'UPDATE notes SET summary = $1 WHERE summary IS NULL', params: ['imported'] },
      'CREATE INDEX notes_by_summary ON notes(summary)',
    ],
  },
];

// MongoDB validator shape for the portable target, shared by contract and real
// integration tests. A native Mongo migration must update the collection
// validator explicitly because MongoDB has no schema-rename DDL.
export const mongoTargetValidator = {
  $jsonSchema: {
    bsonType: 'object',
    required: ['_id', 'account_id', 'title', 'pinned'],
    additionalProperties: false,
    properties: {
      _id: { bsonType: 'string' },
      account_id: { bsonType: ['int', 'long', 'double'], multipleOf: 1 },
      title: { bsonType: 'string' },
      pinned: { bsonType: 'bool' },
      score: { bsonType: ['double', 'int', 'long', 'null'] },
      raw: { bsonType: ['binData', 'null'] },
      summary: { bsonType: ['string', 'null'] },
    },
  },
};

export const mongoMigrations = [
  {
    id: '001_add_summary',
    steps: [
      async (db) => {
        await db.command({
          collMod: 'notes',
          validator: mongoTargetValidator,
          validationLevel: 'strict',
          validationAction: 'error',
        });
        await db.collection('notes').updateMany(
          { summary: { $exists: false } },
          { $set: { summary: 'imported' } },
        );
      },
    ],
  },
  {
    id: '002_index_summary',
    steps: [async (db) => db.collection('notes').createIndex({ summary: 1 }, { name: 'notes_by_summary' })],
  },
];
