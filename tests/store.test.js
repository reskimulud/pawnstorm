const assert = require("node:assert/strict");
const test = require("node:test");

const STORE = require.resolve("../api/_store");
const ENV = ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"];

/* api/_store.js reads its configuration once, on load: load a fresh copy under the given env. */
function loadStore(env) {
  const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  const quiet = console.error;
  for (const k of ENV) delete process.env[k];
  Object.assign(process.env, env);
  console.error = () => {};
  delete require.cache[STORE];
  try {
    return require(STORE);
  } finally {
    console.error = quiet;
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    delete require.cache[STORE];
  }
}

async function withFetch(stub, fn) {
  const original = global.fetch;
  global.fetch = stub;
  try {
    return await fn();
  } finally {
    global.fetch = original;
  }
}

test("kvEndpoint rebuilds the URL on the provider's own domain", () => {
  const { kvEndpoint } = loadStore({});
  assert.equal(kvEndpoint("https://eu1-brave-owl-12345.upstash.io"), "https://eu1-brave-owl-12345.upstash.io/");
  assert.equal(kvEndpoint(" https://Brave-Owl-12345.UPSTASH.io/ "), "https://brave-owl-12345.upstash.io/");
  assert.equal(kvEndpoint("https://brave-owl-12345.kv.vercel-storage.com"), "https://brave-owl-12345.kv.vercel-storage.com/");
});

test("kvEndpoint refuses anything that is not a provider database URL", () => {
  const { kvEndpoint } = loadStore({});
  for (const raw of [
    undefined,
    "",
    "http://brave-owl-12345.upstash.io",
    "https://upstash.io",
    "https://evil.example",
    "https://brave-owl.upstash.io.evil.example",
    "https://evil.example/?brave-owl.upstash.io",
    "https://evil.example#.upstash.io",
    "https://user@brave-owl.upstash.io",
    "https://brave-owl.upstash.io:8443",
    "https://brave-owl.upstash.io/pipeline",
    "https://a.b.upstash.io",
    "https://-brave.upstash.io",
  ]) {
    assert.equal(kvEndpoint(raw), null, String(raw));
  }
});

test("the store sends its token only to the rebuilt provider URL", async () => {
  const store = loadStore({ KV_REST_API_URL: "https://Brave-Owl-12345.upstash.io/", KV_REST_API_TOKEN: "secret-token" });
  assert.equal(store.ready(), true);
  const calls = [];
  const value = await withFetch(async (url, init) => {
    calls.push({ url, init });
    return { ok: true, json: async () => ({ result: JSON.stringify({ id: "abc" }) }) };
  }, () => store.get("abc"));
  assert.deepEqual(value, { id: "abc" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://brave-owl-12345.upstash.io/");
  assert.equal(calls[0].init.headers.Authorization, "Bearer secret-token");
  assert.equal(calls[0].init.redirect, "error");
});

test("with a foreign KV URL the store is off and never sends the token", async () => {
  const store = loadStore({ KV_REST_API_URL: "https://collector.example/upstash.io", KV_REST_API_TOKEN: "secret-token" });
  assert.equal(store.ready(), false);
  let called = false;
  await withFetch(async () => {
    called = true;
    return { ok: true, json: async () => ({ result: null }) };
  }, async () => {
    // Handlers check ready() first; even a direct call must not reach the network with the token.
    await assert.rejects(store.get("abc"), store.StorageError);
  });
  assert.equal(called, false);
});

test("UPSTASH_REDIS_REST_* names work as before", () => {
  const store = loadStore({ UPSTASH_REDIS_REST_URL: "https://brave-owl-12345.upstash.io", UPSTASH_REDIS_REST_TOKEN: "t" });
  assert.equal(store.ready(), true);
});
