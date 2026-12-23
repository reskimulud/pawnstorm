/* Runs api/_store.js against a real Redis: a fetch that answers like the Upstash REST API, and a
 * count of the commands Upstash would bill. Used by tests/kv-budget.test.js. */
const net = require("node:net");

/* One RESP2 reply starting at offset: { value, next }, or null when it has not fully arrived. */
function parseReply(buffer, offset = 0) {
  const end = buffer.indexOf("\r\n", offset);
  if (end < 0) return null;
  const line = buffer.toString("utf8", offset + 1, end);
  let next = end + 2;
  switch (String.fromCharCode(buffer[offset])) {
    case "+": return { value: line, next };
    case ":": return { value: Number(line), next };
    case "-": return { value: new Error(line), next };
    case "$": {
      const size = Number(line);
      if (size < 0) return { value: null, next };
      if (buffer.length < next + size + 2) return null;
      return { value: buffer.toString("utf8", next, next + size), next: next + size + 2 };
    }
    case "*": {
      const size = Number(line);
      if (size < 0) return { value: null, next };
      const items = [];
      for (let i = 0; i < size; i++) {
        const item = parseReply(buffer, next);
        if (!item) return null;
        items.push(item.value);
        next = item.next;
      }
      return { value: items, next };
    }
    default: throw new Error(`Unexpected Redis reply: ${line}`);
  }
}

/* Commands this helper sends for its own bookkeeping. */
const UNCOUNTED = new Set(["info", "hello", "client", "ping"]);

async function connectRedis(url) {
  const { hostname, port } = new URL(url);
  const socket = net.connect({ host: hostname, port: Number(port) || 6379 });
  const waiting = [];
  let pending = Buffer.alloc(0);
  const fail = (error) => { while (waiting.length) waiting.shift().reject(error); };
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  socket.on("error", fail);
  socket.on("close", () => fail(new Error("Redis closed the connection")));
  socket.on("data", (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    while (pending.length) {
      const reply = parseReply(pending);
      if (!reply) return;
      pending = pending.subarray(reply.next);
      const { resolve, reject } = waiting.shift();
      if (reply.value instanceof Error) reject(reply.value);
      else resolve(reply.value);
    }
  });

  const command = (...args) => new Promise((resolve, reject) => {
    waiting.push({ resolve, reject });
    const parts = args.map((arg) => {
      const text = String(arg);
      return `$${Buffer.byteLength(text)}\r\n${text}\r\n`;
    });
    socket.write(`*${args.length}\r\n${parts.join("")}`);
  });

  return {
    command,
    /* Upstash bills EVAL as one command plus one for each redis.call inside it, which is how
     * commandstats counts them too. */
    async billed() {
      const info = await command("INFO", "commandstats");
      let total = 0;
      for (const [, name, calls] of info.matchAll(/^cmdstat_([^:|]+)[^:]*:calls=(\d+)/gm)) {
        if (!UNCOUNTED.has(name)) total += Number(calls);
      }
      return total;
    },
    async fetch(_url, init) {
      const result = await command(...JSON.parse(init.body));
      return { ok: true, json: async () => ({ result }) };
    },
    close: () => socket.destroy(),
  };
}

module.exports = { connectRedis };
