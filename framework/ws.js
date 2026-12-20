// WebSocket pub/sub hub — a tiny zero-dependency convenience on top of Bun's
// WebSocket handlers. Connections are tagged with an identity (normally the
// user id from the server's `identify` hook) so messages route per user,
// not just per socket.
export function hub() {
  const clients = new Map(); // ws → identity
  return {
    get size() { return clients.size; },
    add(ws, identity = null) { clients.set(ws, identity); },
    remove(ws) { clients.delete(ws); },
    send(ws, data) {
      try { ws.send(typeof data === 'string' ? data : JSON.stringify(data)); return true; }
      catch { clients.delete(ws); return false; } // dead socket: forget it
    },
    sendTo(identity, data) {
      for (const [ws, id] of clients) if (id === identity) this.send(ws, data);
    },
    broadcast(data) {
      for (const [ws] of clients) this.send(ws, data);
    },
  };
}