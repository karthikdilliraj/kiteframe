// The caller opens and explicitly initializes the adapter before registration.
export function database(adapter) {
  return {
    name: 'database',
    serverContext: { db: adapter.client },
    close: () => adapter.close(),
  };
}
