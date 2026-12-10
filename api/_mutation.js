class ConflictError extends Error {
  constructor() {
    super("conflict, retry");
    this.name = "ConflictError";
    this.statusCode = 409;
  }
}

async function mutate(store, id, apply) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const current = await store.get(id);
    if (!current) return { found: false };
    const expectedRev = current.rev || 0;
    const next = JSON.parse(JSON.stringify(current));
    const out = await apply(next);
    if (!out.ok) return { found: true, out, state: next };
    if (await store.cas(id, next, expectedRev)) return { found: true, out, state: next };
  }
  throw new ConflictError();
}

module.exports = { mutate, ConflictError };
