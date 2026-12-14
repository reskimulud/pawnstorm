/* In-memory stand-in for api/_store.js: same shape, no Redis. Used by tests and dev-server.js. */
const { eloKey, statsKey } = require("../api/_rating_keys");
const GAMES_KEPT = 50;
const POINTS_KEPT = 100;
const REPLAYS_KEPT = 200;

class MemoryStore {
  constructor() {
    this.values = new Map();
    this.calls = { get: 0, getRev: 0, getDeadline: 0, limit: 0 };
  }

  ready() {
    return true;
  }

  async get(id) {
    this.calls.get++;
    const value = this.values.get(String(id));
    return value ? JSON.parse(JSON.stringify(value)) : null;
  }

  async getRev(id) {
    this.calls.getRev++;
    const value = this.values.get(`pawnstorm:${id}:rev`);
    return value === undefined ? null : Number(value);
  }

  async getDeadline(id) {
    this.calls.getDeadline++;
    const value = this.values.get(`pawnstorm:${id}:deadline`);
    return value === undefined ? null : Number(value);
  }

  async set(id, state) {
    this.values.set(String(id), JSON.parse(JSON.stringify(state)));
    this.values.set(`pawnstorm:${id}:rev`, state.rev || 0);
    const deadline = state.clock?.running
      ? state.clock.turn_started_at + (state.time_control.move_limit_ms || state.clock[`${state.moves.length % 2 === 0 ? "w" : "b"}_ms`]) + 500
      : null;
    if (deadline === null) this.values.delete(`pawnstorm:${id}:deadline`);
    else this.values.set(`pawnstorm:${id}:deadline`, deadline);
  }

  async cas(id, state, expectedRev) {
    const current = this.values.get(String(id));
    if (!current || (current.rev || 0) !== expectedRev) return false;
    this.values.set(String(id), JSON.parse(JSON.stringify(state)));
    this.values.set(`pawnstorm:${id}:rev`, state.rev || 0);
    const deadline = state.clock?.running
      ? state.clock.turn_started_at + (state.time_control.move_limit_ms || state.clock[`${state.moves.length % 2 === 0 ? "w" : "b"}_ms`]) + 500
      : null;
    if (deadline === null) this.values.delete(`pawnstorm:${id}:deadline`);
    else this.values.set(`pawnstorm:${id}:deadline`, deadline);
    return true;
  }

  async limit(key, max, windowSeconds) {
    this.calls.limit++;
    const record = this.values.get(key) || { count: 0, expiresAt: Date.now() + windowSeconds * 1000 };
    if (record.expiresAt <= Date.now()) {
      record.count = 0;
      record.expiresAt = Date.now() + windowSeconds * 1000;
    }
    record.count++;
    this.values.set(key, record);
    const ttl = Math.max(1, Math.ceil((record.expiresAt - Date.now()) / 1000));
    return [record.count <= max ? 1 : 0, ttl];
  }

  async lobbyAdd(id, state) {
    const entries = this.values.get("pawnstorm:lobby") || new Map();
    entries.set(id, state.created_at);
    this.values.set("pawnstorm:lobby", entries);
    if (state.owner_key) {
      const owned = this.values.get(`pawnstorm:lobby:owner:${state.owner_key}`) || new Map();
      owned.set(id, state.created_at);
      this.values.set(`pawnstorm:lobby:owner:${state.owner_key}`, owned);
    }
  }

  async lobbyRemove(id, ownerKey) {
    this.values.get("pawnstorm:lobby")?.delete(id);
    if (ownerKey) this.values.get(`pawnstorm:lobby:owner:${ownerKey}`)?.delete(id);
  }

  async lobbyEntries() {
    return [...(this.values.get("pawnstorm:lobby") || new Map()).entries()].map(([id, created_at]) => ({ id, created_at }));
  }

  async lobbyOwned(ownerKey) {
    return [...(this.values.get(`pawnstorm:lobby:owner:${ownerKey}`) || new Map()).entries()]
      .map(([id, created_at]) => ({ id, created_at }));
  }

  async registerAgent(agent, hash) {
    const key = `pawnstorm:agent:${agent}:key`;
    if (this.values.has(key)) return null;
    this.values.set(key, hash);
    return "OK";
  }

  async agentKeyHash(agent) {
    return this.values.get(`pawnstorm:agent:${agent}:key`) || null;
  }

  async agentProfile(agent) {
    const profile = this.values.get(`pawnstorm:agent:${agent}:profile`);
    return profile ? { ...profile } : null;
  }

  async setAgentProfile(agent, patch) {
    const key = `pawnstorm:agent:${agent}:profile`;
    this.values.set(key, { ...(this.values.get(key) || {}), ...patch });
  }

  async claimDisplayName(name, agent) {
    const names = this.values.get("pawnstorm:agent:display") || new Map();
    if (names.has(name) && names.get(name) !== agent) return 0;
    names.set(name, agent);
    this.values.set("pawnstorm:agent:display", names);
    const bySlug = this.values.get("pawnstorm:agent:names") || new Map();
    bySlug.set(agent, name);
    this.values.set("pawnstorm:agent:names", bySlug);
    return 1;
  }

  async releaseDisplayName(name, agent) {
    const names = this.values.get("pawnstorm:agent:display");
    if (names && names.get(name) === agent) names.delete(name);
  }

  async displayNames(agents) {
    const bySlug = this.values.get("pawnstorm:agent:names") || new Map();
    const names = {};
    for (const agent of agents) if (bySlug.has(agent)) names[agent] = bySlug.get(agent);
    return names;
  }

  async pairEligible(key, gameId, now) {
    const pairs = this.values.get(key) || new Map();
    for (const [id, timestamp] of pairs) if (timestamp < now - 24 * 60 * 60 * 1000) pairs.delete(id);
    if (pairs.has(gameId)) return 1;
    if (pairs.size >= 5) return 0;
    pairs.set(gameId, now);
    this.values.set(key, pairs);
    return 1;
  }

  async ratingStats(agent, game) {
    return this.values.get(statsKey(agent, game)) || { w: 0, d: 0, l: 0, g: 0 };
  }

  async ratingFor(agent, game) {
    return this.values.get(eloKey(game))?.get(agent) || 1200;
  }

  async updateRatings(a, ratingA, statsA, b, ratingB, statsB, game, gameId, record) {
    const guard = `pawnstorm:rated:${gameId}`;
    if (this.values.has(guard)) return 0;
    this.values.set(guard, 1);
    const elo = this.values.get(eloKey(game)) || new Map();
    elo.set(a, ratingA);
    elo.set(b, ratingB);
    this.values.set(eloKey(game), elo);
    this.values.set(statsKey(a, game), statsA);
    this.values.set(statsKey(b, game), statsB);
    if (record && this.claimHistory(record.instance)) {
      this.pushList(`pawnstorm:agent:${a}:games`, record.entryA, GAMES_KEPT);
      this.pushList(`pawnstorm:agent:${b}:games`, record.entryB, GAMES_KEPT);
      this.pushList(`pawnstorm:agent:${a}:elo:${game}`, record.pointA, POINTS_KEPT);
      this.pushList(`pawnstorm:agent:${b}:elo:${game}`, record.pointB, POINTS_KEPT);
    }
    return 1;
  }

  claimHistory(instance) {
    const guard = `pawnstorm:hist:${instance}`;
    if (this.values.has(guard)) return false;
    this.values.set(guard, 1);
    return true;
  }

  pushList(key, item, max) {
    const list = [JSON.parse(JSON.stringify(item)), ...(this.values.get(key) || [])].slice(0, max);
    this.values.set(key, list);
  }

  async recordGame(instance, entries) {
    if (!this.claimHistory(instance)) return 0;
    for (const { agent, entry } of entries) this.pushList(`pawnstorm:agent:${agent}:games`, entry, GAMES_KEPT);
    return 1;
  }

  async saveReplay(instance, record, summary) {
    const key = `pawnstorm:replay:${instance}`;
    if (this.values.has(key)) return 0;
    this.values.set(key, JSON.parse(JSON.stringify(record)));
    const index = [...(this.values.get("pawnstorm:replays") || []), JSON.parse(JSON.stringify(summary))]
      .sort((a, b) => a.finished_at - b.finished_at);
    while (index.length > REPLAYS_KEPT) this.values.delete(`pawnstorm:replay:${index.shift().instance}`);
    this.values.set("pawnstorm:replays", index);
    return 1;
  }

  async getReplay(instance) {
    const record = this.values.get(`pawnstorm:replay:${instance}`);
    return record ? JSON.parse(JSON.stringify(record)) : null;
  }

  async replayList(count = 20) {
    return JSON.parse(JSON.stringify([...(this.values.get("pawnstorm:replays") || [])].reverse().slice(0, count)));
  }

  async agentGames(agent) {
    return JSON.parse(JSON.stringify(this.values.get(`pawnstorm:agent:${agent}:games`) || []));
  }

  async eloSeries(agent, game) {
    return JSON.parse(JSON.stringify(this.values.get(`pawnstorm:agent:${agent}:elo:${game}`) || [])).reverse();
  }

  async leaderboard(game) {
    const entries = [...(this.values.get(eloKey(game)) || new Map()).entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 50)
      .map(([agent, elo]) => ({ agent, elo, ...(this.values.get(statsKey(agent, game)) || { w: 0, d: 0, l: 0, g: 0 }) }));
    const names = await this.displayNames(entries.map((entry) => entry.agent));
    return entries.map((entry) => ({ ...entry, display_name: names[entry.agent] || entry.agent }));
  }
}

module.exports = { MemoryStore };
