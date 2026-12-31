// Connects a Room to live connections and timers. Used by the server and by practice mode.
// A connection is any object with send(object).
export class Hub {
  constructor(room, { onChange = () => {} } = {}) {
    Object.assign(this, { room, onChange, conns: new Map(), timer: null });
    this.schedule();
  }

  message(conn, m) {
    if (m?.t === 'ping') return conn.send({ t: 'pong', now: this.room.now() });
    if (m?.t === 'hello') {
      if (this.conns.has(conn)) return;
      const r = this.room.join(m);
      if (r.error) return conn.send({ t: 'refused', why: r.error });
      this.conns.set(conn, r.id);
      this.room.connect(r.id);
      return this.changed();
    }
    const id = this.conns.get(conn);
    if (!id) return;
    const { changed, reply } = this.room.handle(id, m);
    if (reply) conn.send(reply);
    if (changed) this.changed();
    else if (m.t === 'word' || m.t === 'rword') this.onChange();
  }

  close(conn) {
    const id = this.conns.get(conn);
    if (!id) return;
    this.conns.delete(conn);
    this.room.disconnect(id);
    this.changed();
  }

  changed() {
    this.onChange();
    for (const [conn, id] of this.conns) if (this.room.state.players[id]) conn.send(this.room.view(id));
    this.schedule();
  }

  schedule() {
    clearTimeout(this.timer);
    const at = this.room.deadline;
    if (at == null) return;
    this.timer = setTimeout(() => (this.room.tick() ? this.changed() : this.schedule()), Math.max(0, at - this.room.now()) + 5);
  }
}
