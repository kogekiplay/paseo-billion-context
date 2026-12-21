#!/usr/bin/env node
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { createServer } from "node:http";

// Each test runs its own executable copy next to its control and event files.
const file = name => new URL(name, import.meta.url);
const mode = () => readFileSync(file("mode"), "utf8");
const instanceId = randomUUID();
let inFlight = 0;
function log(event) {
  appendFileSync(file("events"), JSON.stringify({ at: Date.now(), pid: process.pid, event, inFlight }) + "\n");
}
process.on("SIGTERM", () => {
  log("term");
  process.exit(0);
});
setInterval(() => {
  if (process.ppid !== Number(process.env.BILI_PARENT_PID)) process.exit(1);
}, 500).unref();

function stream(socket, frame) {
  inFlight++;
  const timer = setInterval(() => socket.write(frame), 20);
  socket.on("error", () => {});
  socket.once("close", () => {
    clearInterval(timer);
    inFlight--;
  });
}

const server = createServer((req, res) => {
  const current = mode();
  switch (req.url) {
    case "/__bili/health":
      log("health");
      if (current === "timeout") return log("timeout");
      if (current === "starting") {
        res.statusCode = 503;
        return res.end(JSON.stringify({ ok: false, starting: true }));
      }
      const body = JSON.stringify({
        ok: true, version: "test", instanceId: current === "other-instance" ? "other" : instanceId,
        pid: current === "mismatch" ? 2147483647 : process.pid,
      });
      if (current === "slow") return setTimeout(() => res.end(body), 4200);
      return res.end(body);
    case "/windows":
      return res.end(process.env.BILI_LAUNCHER_MODEL_WINDOWS);
    case "/__bili/status":
      log("status");
      return res.end(JSON.stringify({ inFlight }));
    case "/sse":
      res.setHeader("Content-Type", "text/event-stream");
      return stream(res, "data: tick\n\n");
    case "/http":
      return stream(res, "tick\n");
    case "/crash":
      res.end("ok", () => process.exit(1));
      return;
    case "/block":
      res.end("ok", () => {
        log("blocked");
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(current));
        log("resumed");
      });
      return;
    default:
      res.writeHead(404).end();
  }
});
server.on("upgrade", (req, socket) => {
  const accept = createHash("sha1")
    .update(req.headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
    .digest("base64");
  socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
    "Sec-WebSocket-Accept: " + accept + "\r\n\r\n");
  stream(socket, Buffer.from([0x81, 4, ...Buffer.from("tick")]));
});
log("spawn");
if (mode() === "storm") process.exit(1);
const listen = () => server.listen(Number(process.argv[process.argv.indexOf("--port") + 1]), "127.0.0.1");
if (mode() === "refused") setTimeout(listen, 5500);
else listen();
