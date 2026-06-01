// Quick local test for the relay. No phone/Mac needed.
//
//   node server.js                       # terminal 1: start the relay
//   node test-client.js mac               # terminal 2: pretend to be the Mac
//   node test-client.js phone             # terminal 3: pretend to be the phone
//
// In the phone terminal you can type:
//   text Hello there      -> sends a status_text
//   audio                 -> sends a tiny fake audio blob
// Watch the mac terminal receive them, and watch online/offline status flip
// when you start/stop the mac client.

import WebSocket from "ws";

const role = process.argv[2] === "mac" ? "mac" : "phone";
const URL = process.env.RELAY || "ws://localhost:8080";

const ws = new WebSocket(`${URL}/?role=${role}`);

ws.on("open", () => console.log(`[${role}] connected to ${URL}`));
ws.on("close", () => { console.log(`[${role}] closed`); process.exit(0); });
ws.on("error", (e) => console.error(`[${role}] error`, e.message));

ws.on("message", (data) => {
  let msg;
  try { msg = JSON.parse(data.toString()); } catch { return; }
  if (msg.type === "audio") {
    console.log(`[${role}] <- audio (${msg.mime}, ${msg.data.length} b64 chars)`);
  } else {
    console.log(`[${role}] <-`, msg);
  }
});

if (role === "phone") {
  console.log('Type:  "text <message>"  or  "audio"  then Enter.');
  process.stdin.on("data", (buf) => {
    const line = buf.toString().trim();
    if (line.startsWith("text ")) {
      ws.send(JSON.stringify({ type: "status_text", text: line.slice(5) }));
    } else if (line === "audio") {
      const fake = Buffer.from("fake-audio-bytes").toString("base64");
      ws.send(JSON.stringify({ type: "audio", mime: "audio/mp4", data: fake }));
      console.log("[phone] -> sent fake audio");
    }
  });
}
