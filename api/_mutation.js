class ConflictError extends Error {
  constructor() {
    super("conflict, retry");
    this.name = "ConflictError";
    this.statusCode = 409;
  }
}

/* A change that leaves the state as it was is not written: most polls only look at the clock. */
async function mutate(store, id, apply) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const current = await store.get(id);
    if (!current) return { found: false };
    const expectedRev = current.rev || 0;
    const before = JSON.stringify(current);
    const next = JSON.parse(before);
    const out = await apply(next);
    if (!out.ok || JSON.stringify(next) === before) return { found: true, out, state: next };
    if (await store.cas(id, next, expectedRev)) return { found: true, out, state: next };
  }
  throw new ConflictError();
}

module.exports = { mutate, ConflictError };
