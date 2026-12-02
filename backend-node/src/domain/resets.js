import { fail } from "../errors.js";
import { randomInt } from "node:crypto";
import { hashToken, newToken, randomCode } from "../security/passwords.js";

const MAX_ENTRIES = 5000;
const PASSWORD_LENGTH = 6;

// A lane that has a password can ask the host for a reset. The request waits in
// memory (the server is one process). The host approves or denies it. After an
// approval the lane gets a new password and a new session. The lane collects
// them with its secret request id, one time. A request, and a result that
// nobody collected, end after `ttlMs`.
//
// Each request has a check code of 4 digits. The device shows it, and the host
// panel shows it next to the request. The host approves only when the two codes
// are the same. Thus a different person who knows the event code cannot get the
// new password with a request of their own.
export function createLaneResets({ sessions, hasher, throttle, ttlMs, now = Date.now }) {
  const entries = new Map(); // "CODE:lane" -> { idHash, checkCode, createdAt, status, decidedAt, result }
  const keyOf = (code, lane) => `${code}:${lane}`;

  function sweep() {
    const time = now();
    for (const [key, record] of entries)
      if (record.status !== "deciding" && time - (record.decidedAt ?? record.createdAt) > ttlMs) entries.delete(key);
    while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value);
  }

  return {
    get size() {
      return entries.size;
    },

    // The lane asks. The answer has the secret id that the lane needs to ask for the result.
    request(db, lane, address) {
      sweep();
      if (!db.get("SELECT 1 AS found FROM lanes WHERE lane = ?", lane))
        fail(409, "This lane has no password yet. Open the lane to get one.");
      // An approved password that the device did not collect stays. A new request
      // must not take it away. The host panel shows the new password.
      const old = entries.get(keyOf(db.code, lane));
      if (old?.status === "approved" || old?.status === "deciding")
        fail(409, "The host approved a reset for this lane. Ask the host for the new password.");
      throttle.reserve("reset", `${db.code}:${lane}`, address);
      const id = newToken();
      const checkCode = String(randomInt(10_000)).padStart(4, "0");
      entries.set(keyOf(db.code, lane), { idHash: hashToken(id), checkCode, createdAt: now(), status: "pending" });
      db.notify({ type: "lane_reset_requested", lane_number: lane });
      return { request_id: id, status: "pending", check_code: checkCode };
    },

    // The lane asks for the result. An answer with a decision comes one time.
    status(db, lane, requestId) {
      sweep();
      const key = keyOf(db.code, lane);
      const record = entries.get(key);
      if (!record || record.idHash !== hashToken(requestId)) return { status: "expired" };
      if (record.status === "pending" || record.status === "deciding")
        return { status: "pending", check_code: record.checkCode };
      entries.delete(key);
      if (record.status === "denied") return { status: "denied" };
      return { status: "approved", ...record.result, lane_number: lane };
    },

    // The requests that wait, for the host. `requests`: lane number -> time of the
    // request. `codes`: lane number -> check code.
    pending(db) {
      sweep();
      const requests = {};
      const codes = {};
      const prefix = `${db.code}:`;
      for (const [key, record] of entries)
        if (key.startsWith(prefix) && record.status !== "approved" && record.status !== "denied") {
          const lane = key.slice(prefix.length);
          requests[lane] = new Date(record.createdAt).toISOString();
          codes[lane] = record.checkCode;
        }
      return { requests, codes };
    },

    // The host approves. The lane gets a new password. The sessions of the lane end.
    // `checkCode` is the code that the host saw. A different code means that a new
    // request replaced the request that the host checked.
    async approve(db, lane, checkCode = null) {
      sweep();
      const key = keyOf(db.code, lane);
      const record = entries.get(key);
      if (!record || record.status !== "pending") fail(404, "There is no reset request for this lane.");
      if (checkCode !== null && checkCode !== record.checkCode)
        fail(409, "A new request replaced this request. Compare the code again.");
      record.status = "deciding"; // A second decision must not start while the hash runs.
      try {
        const password = randomCode(PASSWORD_LENGTH);
        const hash = await hasher.hash(password);
        record.result = db.tx(() => {
          if (entries.get(key) !== record) fail(409, "The request ended. Ask again.");
          const session_id = sessions.recreateLane(db, lane, password, hash);
          db.notify({ type: "refresh" });
          return { session_id, password };
        });
      } catch (error) {
        if (entries.get(key) === record) record.status = "pending";
        throw error;
      }
      record.status = "approved";
      record.decidedAt = now();
      return { message: `Reset of lane ${lane} approved` };
    },

    // The host denies. Nothing changes for the lane.
    deny(db, lane) {
      sweep();
      const record = entries.get(keyOf(db.code, lane));
      if (!record || record.status !== "pending") fail(404, "There is no reset request for this lane.");
      record.status = "denied";
      record.decidedAt = now();
      db.notify({ type: "refresh" });
      return { message: `Reset of lane ${lane} denied` };
    },

    // The host reset the lane. A request for it has no meaning now.
    clear(code, lane) {
      entries.delete(keyOf(code, lane));
    },
  };
}
