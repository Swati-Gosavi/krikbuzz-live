// Minimal RFC 6455 server: enough for server -> client fan-out, plus ping/pong/close.
import { createHash } from 'node:crypto';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_BUFFERED = 4 * 1024 * 1024; // drop clients that cannot keep up
const MAX_INCOMING = 4096;

export function frame(text, opcode = 0x1) {
  const body = Buffer.from(text);
  let head;
  if (body.length < 126) head = Buffer.from([0x80 | opcode, body.length]);
  else if (body.length < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | opcode; head[1] = 126; head.writeUInt16BE(body.length, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode; head[1] = 127; head.writeBigUInt64BE(BigInt(body.length), 2);
  }
  return Buffer.concat([head, body]);
}

export function createHub() {
  const rooms = new Map(); // matchId -> Set of sockets
  const room = (id) => rooms.get(id) || rooms.set(id, new Set()).get(id);

  function send(socket, data) {
    if (socket.destroyed) return;
    if (socket.writableLength > MAX_BUFFERED) return socket.destroy(); // it will reconnect with ?since=
    socket.write(data);
  }

  function handleIncoming(socket, chunk) {
    let buf = Buffer.concat([socket.pending, chunk]);
    while (buf.length >= 2) {
      const opcode = buf[0] & 0x0f;
      let len = buf[1] & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (buf.length < 4) break;
        len = buf.readUInt16BE(2); offset = 4;
      }
      // browsers must mask; anything large is not something we expect
      if (len === 127 || len > MAX_INCOMING || !(buf[1] & 0x80)) return socket.destroy();
      if (buf.length < offset + 4 + len) break;
      const mask = buf.subarray(offset, offset + 4);
      const body = Buffer.from(buf.subarray(offset + 4, offset + 4 + len));
      for (let i = 0; i < body.length; i++) body[i] ^= mask[i % 4];
      if (opcode === 0x8) return socket.end(frame('', 0x8));
      if (opcode === 0x9) send(socket, frame(body, 0xa));
      buf = buf.subarray(offset + 4 + len);
    }
    socket.pending = buf;
  }

  const heartbeat = setInterval(() => {
    for (const set of rooms.values()) for (const s of set) send(s, frame('', 0x9));
  }, 25000);
  heartbeat.unref();

  return {
    /** Complete the handshake, replay missed messages, then join the live room. */
    accept(req, socket, matchId, replay) {
      const key = req.headers['sec-websocket-key'];
      if (!key) return socket.destroy();
      const accept = createHash('sha1').update(key + GUID).digest('base64');
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n' +
        `Connection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
      socket.setNoDelay(true);
      socket.pending = Buffer.alloc(0);
      const set = room(matchId);
      // Replay and join happen in one synchronous block, so no ball can slip in between.
      for (const message of replay()) socket.write(frame(JSON.stringify(message)));
      set.add(socket);
      socket.on('data', (chunk) => handleIncoming(socket, chunk));
      socket.on('error', () => socket.destroy());
      socket.on('close', () => set.delete(socket));
    },
    broadcast(matchId, message) {
      const data = frame(JSON.stringify(message)); // encode once, write to everyone
      for (const socket of room(matchId)) send(socket, data);
    },
    count: (matchId) => room(matchId).size,
    close() {
      clearInterval(heartbeat);
      for (const set of rooms.values()) for (const s of set) s.destroy();
    },
  };
}
