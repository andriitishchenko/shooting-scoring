import { fail } from "../errors.js";

const WINDOW_MS = 15 * 60 * 1000;
const KEY_LIMIT = 10;
const MAX_ENTRIES = 20_000;
const MAX_WAITING = 100;

// Limit failed logins. The state is in memory, because the server is one process.
// A login attempt is counted before the slow password check starts. Parallel
// requests cannot pass the limit together. A correct password refunds the attempt.
// A check that still runs is not a failure. When only running checks reach the limit,
// the next attempt waits for their result. The lock starts only after real failures.
export function createLoginThrottle({ addressLimit = 100, now = Date.now } = {}) {
  const entries = new Map(); // key -> { count, running, started, lockedUntil }. `count` includes `running`.
  let waiting = [];

  function sweep(time) {
    for (const [key, entry] of entries)
      if (entry.lockedUntil <= time && time - entry.started >= WINDOW_MS) entries.delete(key);
    while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value);
  }
  // Get the entry of a key. After the window, only the checks that still run count.
  function current(key, time) {
    let entry = entries.get(key);
    if (!entry) {
      entry = { count: 0, running: 0, started: time, lockedUntil: 0 };
      entries.set(key, entry);
    } else if (time - entry.started >= WINDOW_MS) {
      entry.count = entry.running;
      entry.started = time;
    }
    return entry;
  }
  function lockAtLimit(entry, limit, time) {
    if (entry.count - entry.running >= limit) entry.lockedUntil = time + WINDOW_MS;
  }
  function touch(key, limit, time) {
    const entry = current(key, time);
    entry.count++;
    lockAtLimit(entry, limit, time);
  }
  function refuseLocked(keys, time) {
    for (const [key] of keys) {
      const entry = entries.get(key);
      if (entry && entry.lockedUntil > time)
        fail(429, "Too many failed login attempts. Try again later.", {
          "Retry-After": String(Math.max(1, Math.ceil((entry.lockedUntil - time) / 1000))),
        });
    }
  }
  const keysFor = (role, id, address) => [
    [`${role}:${id}:${address}`, KEY_LIMIT],
    [`*:*:${address}`, addressLimit],
  ];

  return {
    get size() {
      return entries.size;
    },
    // Throw status 429 when the address is locked. Count this attempt as a failure at once.
    reserve(role, id, address) {
      const time = now();
      if (entries.size > MAX_ENTRIES / 2) sweep(time);
      const keys = keysFor(role, id, address);
      refuseLocked(keys, time);
      for (const [key, limit] of keys) touch(key, limit, time);
    },
    // Start a password check. Throw status 429 when the address is locked. Wait when the
    // checks that still run can reach the limit. Return a function that takes the result:
    // "correct", "wrong", or "not checked" (the server was busy). Call it one time.
    async begin(role, id, address) {
      const keys = keysFor(role, id, address);
      let taken;
      for (;;) {
        const time = now();
        if (entries.size > MAX_ENTRIES / 2) sweep(time);
        refuseLocked(keys, time);
        taken = keys.map(([key, limit]) => ({ key, limit, entry: current(key, time) }));
        if (!taken.some(({ entry, limit }) => entry.running && entry.count >= limit)) break;
        if (waiting.length >= MAX_WAITING)
          fail(503, "The server is busy. Try again in a few seconds.", { "Retry-After": "5" });
        await new Promise((resolve) => waiting.push(resolve));
      }
      for (const { entry } of taken) {
        entry.count++;
        entry.running++;
      }
      return (result) => {
        const time = now();
        taken.forEach(({ key, entry, limit }, index) => {
          entry.running--;
          if (result === "wrong") return lockAtLimit(entry, limit, time);
          // A correct password removes the failures of the account, but not of the address.
          entry.count = result === "correct" && index === 0 ? entry.running : entry.count - 1;
          if (entry.count - entry.running < limit) entry.lockedUntil = 0;
          if (!entry.count && entries.get(key) === entry) entries.delete(key);
        });
        const ready = waiting;
        waiting = [];
        for (const resolve of ready) resolve();
      };
    },
  };
}

// Allow at most `max` events in `windowMs` for each key. `max` 0 turns the limit off.
export function createRateLimiter({ max, windowMs = 60 * 60 * 1000, now = Date.now }) {
  const taken = new Map();
  return {
    // Reserve a slot. Return a function that gives the slot back.
    take(key, message = "Too many requests. Try again later.") {
      if (!max) return () => {};
      const time = now();
      const recent = (taken.get(key) ?? []).filter((moment) => time - moment < windowMs);
      if (recent.length >= max)
        fail(429, message, {
          "Retry-After": String(Math.max(1, Math.ceil((recent[0] + windowMs - time) / 1000))),
        });
      recent.push(time);
      taken.set(key, recent);
      if (taken.size > 10_000) taken.delete(taken.keys().next().value);
      return () => {
        const list = taken.get(key) ?? [];
        const index = list.indexOf(time);
        if (index >= 0) list.splice(index, 1);
        if (!list.length) taken.delete(key);
      };
    },
  };
}
