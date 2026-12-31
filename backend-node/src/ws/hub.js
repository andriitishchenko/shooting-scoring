import { WebSocketServer, WebSocket } from "ws";
import { HttpError } from "../errors.js";
import { DatabasePool } from "../db/pool.js";

export const CLOSE_REVOKED = 4001;
export const CLOSE_AUTH_TIMEOUT = 4002; // The client reconnects. It is not a rejected session (1008).
const MAX_BUFFERED = 1024 * 1024;

// The WebSocket clients of all events. A change in an event goes to the clients
// of that event. The server is one process, so the hub sends the message
// directly after the commit.
export function createHub({ log }) {
  const rooms = new Map(); // code -> Set<{ socket, tokenHash }>

  const hub = {
    get size() {
      let total = 0;
      for (const room of rooms.values()) total += room.size;
      return total;
    },
    join(code, client) {
      if (!rooms.has(code)) rooms.set(code, new Set());
      rooms.get(code).add(client);
    },
    leave(code, client) {
      const room = rooms.get(code);
      if (!room) return;
      room.delete(client);
      if (!room.size) rooms.delete(code);
    },
    // Send a message to the clients of an event. With `audience.lane`, a lane
    // session gets the message only for its own lane. Any person can open a lane,
    // so a lane must not see the data of the other lanes (see `requireReader`).
    // With `audience.role`, only the sessions of that role get the message.
    publish(code, message, audience = null) {
      const room = rooms.get(code);
      if (!room) return;
      const payload = JSON.stringify(message);
      for (const { socket, role, lane } of room) {
        if (socket.readyState !== WebSocket.OPEN) continue;
        if (audience?.role !== undefined && role !== audience.role) continue;
        if (audience?.lane !== undefined && role === "lane" && lane !== audience.lane) continue;
        // A slow client must not make the server keep a large queue.
        if (socket.bufferedAmount > MAX_BUFFERED) socket.terminate();
        else socket.send(payload, (error) => error && log.debug("Could not send a message", error));
      }
    },
    // Close the sockets of sessions that ended.
    revoke(code, tokenHashes) {
      const hashes = new Set(tokenHashes);
      for (const client of [...(rooms.get(code) ?? [])])
        if (hashes.has(client.tokenHash)) client.socket.close(CLOSE_REVOKED, "Session ended");
    },
    // The sockets of an event. Used by tests and by diagnostics.
    sockets(code) {
      return [...(rooms.get(code) ?? [])].map((client) => client.socket);
    },
  };
  return hub;
}

// Accept WebSocket connections at `/ws/<code>`. The first message from the client
// must be `{ type: "authenticate", session_id }`. The server does not read other messages.
// `addressOf(request)` gives the client address. One address can open at most
// `config.maxSocketsPerAddress` sockets. Any person can get a lane session, so
// without this limit one address could take all `config.maxSockets` places.
export function attachWebSockets(server, { hub, pool, sessions, config, log, addressOf = (request) => request.socket.remoteAddress }) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4096, perMessageDeflate: false });
  const perAddress = new Map(); // address -> number of open sockets

  const heartbeat = setInterval(() => {
    for (const socket of wss.clients) {
      if (socket.isAlive === false) socket.terminate();
      else {
        socket.isAlive = false;
        socket.ping();
      }
    }
  }, config.heartbeatMs);
  heartbeat.unref();

  server.on("upgrade", (request, socket, head) => {
    socket.on("error", () => {});
    let code = null;
    try {
      const match = new URL(request.url, "http://localhost").pathname.match(/^\/ws\/([^/]+)$/);
      if (match) code = decodeURIComponent(match[1]);
    } catch {
      // The URL is not valid.
    }
    if (!code || !DatabasePool.validCode(code)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    // All sockets count, also those that did not authenticate yet.
    if (wss.clients.size >= config.maxSockets) {
      socket.end("HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const address = String(addressOf(request) ?? "unknown");
    const count = perAddress.get(address) ?? 0;
    if (count >= config.maxSocketsPerAddress) {
      socket.end("HTTP/1.1 429 Too Many Requests\r\nRetry-After: 30\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    // The count includes the handshake. The TCP socket closes in all cases, also after a failed handshake.
    perAddress.set(address, count + 1);
    socket.once("close", () => {
      const left = (perAddress.get(address) ?? 1) - 1;
      if (left > 0) perAddress.set(address, left);
      else perAddress.delete(address);
    });
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit("connection", ws, code));
  });

  wss.on("connection", (socket, code) => {
    let client = null;
    socket.isAlive = true;
    socket.on("pong", () => (socket.isAlive = true));
    socket.on("error", () => {});
    const timer = setTimeout(() => socket.close(CLOSE_AUTH_TIMEOUT, "Authentication timeout"), config.authTimeoutMs);
    socket.on("close", () => {
      clearTimeout(timer);
      if (client) hub.leave(code, client);
    });
    socket.once("message", (raw, binary) => {
      clearTimeout(timer);
      try {
        const data = binary ? null : JSON.parse(raw.toString());
        if (!data || Array.isArray(data) || data.type !== "authenticate" || typeof data.session_id !== "string")
          return socket.close(1008);
        const auth = sessions.authenticate(pool.get(code), data.session_id);
        if (!auth) return socket.close(1008);
        if (socket.readyState !== WebSocket.OPEN) return;
        client = { socket, tokenHash: auth.tokenHash, role: auth.role, lane: auth.lane };
        hub.join(code, client);
        socket.send(JSON.stringify({ type: "authenticated", role: auth.role }));
      } catch (error) {
        const rejected = error instanceof HttpError || error instanceof SyntaxError;
        if (!rejected) log.error("WebSocket authentication failed", error);
        socket.close(rejected ? 1008 : 1011);
      }
    });
  });

  // Close all sockets with code 1001. Wait a short time for the clients to answer.
  return async function close(graceMs = 500) {
    clearInterval(heartbeat);
    for (const socket of wss.clients) socket.close(1001, "Server stopping");
    const end = Date.now() + graceMs;
    while (wss.clients.size && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 10));
    for (const socket of wss.clients) socket.terminate();
    wss.close();
  };
}
