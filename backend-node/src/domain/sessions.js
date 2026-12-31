import { fail } from "../errors.js";
import { hashToken, newToken, randomCode } from "../security/passwords.js";

// The newest sessions that a role (or a lane) keeps. Each viewer device has its own
// session, so the limit for viewers is high. A low limit would end the sessions of
// real viewers, and they would log in again and end the sessions of each other.
const MAX_SESSIONS = { host: 20, lane: 20, viewer: 5000 };
const LANE_PASSWORD_LENGTH = 6;

// Logins, sessions, and lanes. A session is a random token. The database keeps
// only its hash. A login does not end the other sessions of the same role.
export function createSessions({ hasher, throttle, sessionDays, now = Date.now }) {
  const lifetime = sessionDays * 86_400_000;

  // Find the session of a token. Return `null` when the token is unknown or old.
  function authenticate(db, token) {
    if (typeof token !== "string" || token.length < 16 || token.length > 128) return null;
    const hash = hashToken(token);
    const row = db.get("SELECT role, lane, expires_at FROM sessions WHERE token_hash = ?", hash);
    if (!row || row.expires_at <= now()) return null;
    return { role: row.role, lane: row.lane, tokenHash: hash };
  }

  // Make a session. Delete the old sessions and keep the newest ones.
  function issue(db, role, lane = null) {
    const token = newToken();
    const time = now();
    db.runMeta("DELETE FROM sessions WHERE expires_at <= ?", time);
    db.runMeta(
      "INSERT INTO sessions (token_hash, role, lane, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
      hashToken(token),
      role,
      lane,
      time,
      time + lifetime,
    );
    const old = db.all(
      "SELECT token_hash FROM sessions WHERE role = ? AND lane IS ? ORDER BY created_at DESC, token_hash LIMIT -1 OFFSET ?",
      role,
      lane,
      MAX_SESSIONS[role] ?? 20,
    );
    for (const { token_hash } of old) db.runMeta("DELETE FROM sessions WHERE token_hash = ?", token_hash);
    db.revokeSessions(old.map((row) => row.token_hash));
    return token;
  }

  // Delete sessions. The sockets of these sessions close after the commit.
  function revoke(db, where, ...values) {
    const hashes = db.all(`SELECT token_hash FROM sessions WHERE ${where}`, ...values).map((row) => row.token_hash);
    db.runMeta(`DELETE FROM sessions WHERE ${where}`, ...values);
    db.revokeSessions(hashes);
  }

  function requireRole(auth, token, role) {
    if (!token) fail(401, "Session ID required");
    if (auth?.role !== role) fail(401, "Invalid or expired session");
  }

  // A viewer password closes the participants and the results. Then a read needs a
  // session of the event (host, viewer, or lane). Without a viewer password, the reads are public.
  // Any person with the event code can open a new lane without a password. Thus a lane
  // session reads only its own lane. `laneOf()` gives the lane of the read, or
  // `undefined` for a read of all lanes.
  function requireReader(db, auth, laneOf = () => undefined) {
    if (!credential(db, "viewer")) return;
    if (!auth) fail(401, "Viewer session required");
    if (auth.role === "lane" && laneOf() !== auth.lane) fail(403, "A lane session can read only its own lane");
  }

  const credential = (db, role) => db.get("SELECT hash FROM credentials WHERE role = ?", role)?.hash ?? null;
  const renew = (db, hash) =>
    db.runMeta("UPDATE sessions SET expires_at = ? WHERE token_hash = ?", now() + lifetime, hash);

  // Check a password with the limits. The attempt counts before the check.
  // The account key has the event code. The failures of one event do not lock another event.
  async function checkPassword(db, role, lane, address, password, stored, message) {
    // An empty password is never correct. A viewer page sends one to find out if the event
    // has a password. Thus it is not a failed attempt.
    if (!password) fail(401, message);
    const id = `${db.code}:${lane}`;
    const finish = await throttle.begin(role, id, address);
    let matches;
    try {
      matches = await hasher.verify(password, stored);
    } catch (error) {
      finish("not checked");
      throw error;
    }
    finish(matches ? "correct" : "wrong");
    if (!matches) fail(401, message);
  }

  // The login of the host or of a viewer.
  async function login(db, role, { password, session_id }, address) {
    const answer = (token, stored) =>
      role === "viewer" ? { ok: true, has_password: Boolean(stored), session_id: token } : { ok: true, session_id: token };
    const stored = credential(db, role);
    // Each event has a host password. Without it, the event data is not complete.
    if (role === "host" && !stored) fail(401, "Invalid admin password");
    const known = authenticate(db, session_id);
    if (known?.role === role) {
      db.tx(() => renew(db, known.tokenHash));
      return answer(session_id, stored);
    }
    if (stored)
      await checkPassword(db, role, "-", address, password ?? "", stored, `Invalid ${role === "host" ? "admin" : "viewer"} password`);
    return db.tx(() => {
      if (credential(db, role) !== stored) fail(401, "The password changed. Try again.");
      return answer(issue(db, role), stored);
    });
  }

  // The login of a lane. A new lane gets a password. The user sees it one time.
  async function loginLane(db, lane, { password, session_id }, address) {
    const known = authenticate(db, session_id);
    if (known?.role === "lane" && known.lane === lane) {
      db.tx(() => renew(db, known.tokenHash));
      return { status: "ok", session_id, lane_number: lane };
    }
    const row = db.get("SELECT password_hash FROM lanes WHERE lane = ?", lane);
    if (!row) {
      const generated = randomCode(LANE_PASSWORD_LENGTH);
      const hash = await hasher.hash(generated);
      return db.tx(() => {
        if (db.get("SELECT 1 AS found FROM lanes WHERE lane = ?", lane))
          return { status: "password_required", lane_number: lane };
        db.runMeta(
          "INSERT INTO lanes (lane, password_hash, created_at, password) VALUES (?, ?, ?, ?)",
          lane,
          hash,
          new Date().toISOString(),
          generated,
        );
        // The host page shows the new lane and its password. The message has no password.
        db.notify({ type: "lane_created", lane_number: lane }, { role: "host" });
        return { status: "created", session_id: issue(db, "lane", lane), password: generated, lane_number: lane };
      });
    }
    if (!password) return { status: "password_required", lane_number: lane };
    await checkPassword(db, "lane", String(lane), address, password.toUpperCase(), row.password_hash, "Invalid lane password");
    return db.tx(() => {
      // The check above used this hash. A reset during the check makes a new hash.
      if (db.get("SELECT password_hash FROM lanes WHERE lane = ?", lane)?.password_hash !== row.password_hash)
        fail(409, "The lane session was reset. Try again.");
      return { status: "ok", session_id: issue(db, "lane", lane), lane_number: lane };
    });
  }

  // End the session of the request (the "Exit" button). A token that is not
  // known changes nothing. The socket of the session closes after the commit.
  function logout(db, auth) {
    if (auth) db.tx(() => revoke(db, "token_hash = ?", auth.tokenHash));
    return { ok: true };
  }

  // The lanes and their passwords, for the host.
  function listLanes(db) {
    const rows = db.all("SELECT lane, password FROM lanes ORDER BY lane");
    return {
      lanes: rows.map((row) => row.lane),
      passwords: Object.fromEntries(rows.map((row) => [row.lane, row.password])),
    };
  }

  // Delete the password and the sessions of a lane. The next login makes a new password.
  function resetLane(db, lane) {
    return db.tx(() => {
      // The message goes first. Then the sockets of the lane close.
      db.notify({ type: "lane_session_reset", lane_number: lane });
      revoke(db, "role = 'lane' AND lane = ?", lane);
      db.runMeta("DELETE FROM lanes WHERE lane = ?", lane);
      return { message: `Session for lane ${lane} reset` };
    });
  }

  // End the sessions of all viewer screens. The new `viewer_epoch` stays in the
  // event. A viewer screen that was offline sees it at its next read and exits.
  // Without a viewer password, a login is open, so the end of the sessions
  // alone does not stop a screen.
  function endViewers(db) {
    return db.tx(() => {
      db.run("UPDATE event SET viewer_epoch = viewer_epoch + 1 WHERE id = 1");
      const { viewer_epoch } = db.get("SELECT viewer_epoch FROM event");
      // Count only the sessions that did not expire. The old rows stay until the next login.
      const { count } = db.get("SELECT count(*) AS count FROM sessions WHERE role = 'viewer' AND expires_at > ?", now());
      // The message goes first. Then the sockets of the viewers close.
      db.notify({ type: "viewer_sessions_ended", viewer_epoch });
      revoke(db, "role = 'viewer'");
      return { message: "Viewer sessions ended", ended: count, viewer_epoch };
    });
  }

  // Give a lane a new password, and a session for the device that asked. The old sessions end.
  // Call it inside a transaction.
  function recreateLane(db, lane, password, hash) {
    db.notify({ type: "lane_session_reset", lane_number: lane });
    revoke(db, "role = 'lane' AND lane = ?", lane);
    db.runMeta("DELETE FROM lanes WHERE lane = ?", lane);
    db.runMeta(
      "INSERT INTO lanes (lane, password_hash, created_at, password) VALUES (?, ?, ?, ?)",
      lane,
      hash,
      new Date().toISOString(),
      password,
    );
    return issue(db, "lane", lane);
  }

  return { authenticate, requireRole, requireReader, login, loginLane, logout, listLanes, resetLane, recreateLane, endViewers, revoke };
}
