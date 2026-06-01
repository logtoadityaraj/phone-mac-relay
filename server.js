// Phone -> Mac relay server
// ---------------------------------------------------------------------------
// A tiny, stateless (no database) WebSocket relay.
//
//   * One Mac client  (role=mac)   receives audio + status text.
//   * Many phone clients (role=phone) send audio + status text and watch the
//     Mac's online/offline status live.
//
// Protocol (all JSON unless noted):
//   phone -> server : {type:"status_text", text:"..."}              forwarded to mac
//   phone -> server : {type:"audio", mime:"audio/mp4", data:"<b64>"} forwarded to mac
//   server -> phone : {type:"status", online:true|false}            on connect + on change
//   server -> phone : {type:"status_text", text:"..."}              echoes latest text
//   server -> mac   : {type:"status_text", text:"..."}              live + on reconnect
//   server -> mac   : {type:"audio", mime, data}                    live
//
// HTTP:
//   GET /health -> 200 "ok"
//
// Binds 0.0.0.0, port from process.env.PORT (default 8080). No config needed.
// ---------------------------------------------------------------------------

import http from "node:http";
import { WebSocketServer } from "ws";

const PORT = process.env.PORT || 8080;

// ---- In-memory state (resets on restart; that's fine) ----------------------
let macSocket = null;                 // the single connected Mac (last one wins)
const phones = new Set();             // all connected phone sockets
let latestStatusText = "";            // remembered so we can re-send to the Mac

// ---- Plain HTTP server: health check + friendly root -----------------------
const server = http.createServer((req, res) => {
  if (req.url === "/health") {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end("ok");
    return;
  }
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("phone-mac relay is running");
});

// ---- WebSocket server attached to the same HTTP server ---------------------
const wss = new WebSocketServer({ server, maxPayload: 25 * 1024 * 1024 });

function macIsOnline() {
  return macSocket !== null && macSocket.readyState === macSocket.OPEN;
}

function send(socket, obj) {
  if (socket && socket.readyState === socket.OPEN) {
    socket.send(JSON.stringify(obj));
  }
}

// Tell every phone whether the Mac is currently online.
function broadcastStatus() {
  const online = macIsOnline();
  for (const phone of phones) {
    send(phone, { type: "status", online });
  }
}

function roleFromRequest(req) {
  try {
    const url = new URL(req.url, "http://localhost");
    const role = url.searchParams.get("role");
    if (role === "mac" || role === "phone") return role;
  } catch (_) {}
  return null; // may still arrive via a handshake message
}

wss.on("connection", (socket, req) => {
  socket.isAlive = true;
  socket.role = roleFromRequest(req);

  socket.on("pong", () => { socket.isAlive = true; });

  // If role wasn't in the query string, the first JSON message may declare it.
  const register = (role) => {
    if (socket.role) return;            // already registered via query param
    if (role !== "mac" && role !== "phone") return;
    socket.role = role;
    onRegistered(socket);
  };

  function onRegistered(sock) {
    if (sock.role === "mac") {
      // Last Mac wins: drop a previous stale Mac connection.
      if (macSocket && macSocket !== sock) {
        try { macSocket.close(); } catch (_) {}
      }
      macSocket = sock;
      console.log("[mac] connected");
      // Replay the remembered status text so the menu bar is correct on reconnect.
      if (latestStatusText) send(sock, { type: "status_text", text: latestStatusText });
      broadcastStatus();
    } else if (sock.role === "phone") {
      phones.add(sock);
      console.log(`[phone] connected (${phones.size} total)`);
      // Bring this phone up to date immediately.
      send(sock, { type: "status", online: macIsOnline() });
      if (latestStatusText) send(sock, { type: "status_text", text: latestStatusText });
    }
  }

  // Register now if the role came in via ?role=
  if (socket.role) onRegistered(socket);

  socket.on("message", (data, isBinary) => {
    // Binary frames from a phone are treated as raw audio (rare path; the web
    // client uses base64 JSON, but we support binary forwarding too).
    if (isBinary) {
      if (socket.role === "phone" && macIsOnline()) {
        // Forward as base64 JSON so the Mac has one consistent path.
        send(macSocket, {
          type: "audio",
          mime: "audio/mp4",
          data: Buffer.from(data).toString("base64"),
        });
      }
      return;
    }

    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch (_) {
      return; // ignore non-JSON text
    }

    // Handshake message form: {type:"hello", role:"mac"|"phone"}
    if (msg.type === "hello" && !socket.role) {
      register(msg.role);
      return;
    }

    if (socket.role === "phone") {
      if (msg.type === "status_text" && typeof msg.text === "string") {
        latestStatusText = msg.text.slice(0, 280);
        send(macSocket, { type: "status_text", text: latestStatusText });
        // Echo to all phones so every phone shows the current status text.
        for (const phone of phones) send(phone, { type: "status_text", text: latestStatusText });
      } else if (msg.type === "audio" && typeof msg.data === "string") {
        send(macSocket, {
          type: "audio",
          mime: typeof msg.mime === "string" ? msg.mime : "audio/mp4",
          data: msg.data,
        });
      }
    }
  });

  socket.on("close", () => {
    if (socket.role === "phone") {
      phones.delete(socket);
      console.log(`[phone] disconnected (${phones.size} total)`);
    } else if (socket.role === "mac" && socket === macSocket) {
      macSocket = null;
      console.log("[mac] disconnected");
      broadcastStatus();
    }
  });

  socket.on("error", () => { /* close handler does the cleanup */ });
});

// ---- Heartbeat: drop dead connections so status stays accurate -------------
const heartbeat = setInterval(() => {
  for (const socket of wss.clients) {
    if (socket.isAlive === false) {
      socket.terminate();
      continue;
    }
    socket.isAlive = false;
    try { socket.ping(); } catch (_) {}
  }
}, 30000);

wss.on("close", () => clearInterval(heartbeat));

server.listen(PORT, "0.0.0.0", () => {
  console.log(`relay listening on 0.0.0.0:${PORT}`);
});
