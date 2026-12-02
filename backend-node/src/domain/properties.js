const readEvent = (db) =>
  db.get("SELECT allow_lane_add AS allowed, lane_count AS lanes, viewer_autoscroll AS autoscroll FROM event");
// The highest lane of a participant. The lane screen of the client shows at least this many lanes.
const highestLane = (db) => db.get("SELECT coalesce(max(lane), 0) AS lane FROM participants").lane;

export function getProperties(db) {
  const event = readEvent(db);
  return {
    host_password_configured: true,
    viewer_password_configured: Boolean(db.get("SELECT 1 AS found FROM credentials WHERE role = 'viewer'")),
    client_allow_add_participant: Boolean(event.allowed),
    lane_count: event.lanes,
    viewer_autoscroll: Boolean(event.autoscroll),
  };
}

export const getPublicProperties = (db) => {
  const event = readEvent(db);
  return { client_allow_add_participant: Boolean(event.allowed), lane_count: event.lanes, highest_lane: highestLane(db) };
};

// Change the passwords and the settings. `hashes` has the new password hashes.
// A new password ends the other sessions of that role. The session that sent the
// request (`current`) stays.
export function updateProperties(db, sessions, update, hashes, current) {
  return db.tx(() => {
    for (const role of ["host", "viewer"]) {
      const value = update[`${role}_password`];
      if (value === null) continue;
      // Removing a password that does not exist changes nothing. The sessions stay.
      const { changes } =
        value === ""
          ? db.run("DELETE FROM credentials WHERE role = ?", role)
          : db.run(
              "INSERT INTO credentials (role, hash) VALUES (?, ?) ON CONFLICT (role) DO UPDATE SET hash = excluded.hash",
              role,
              hashes[role],
            );
      if (changes) sessions.revoke(db, "role = ? AND token_hash != ?", role, current);
    }
    if (update.client_allow_add_participant !== null)
      db.run("UPDATE event SET allow_lane_add = ? WHERE id = 1", update.client_allow_add_participant ? 1 : 0);
    if (update.lane_count !== null) db.run("UPDATE event SET lane_count = ? WHERE id = 1", update.lane_count);
    if (update.viewer_autoscroll !== null)
      db.run("UPDATE event SET viewer_autoscroll = ? WHERE id = 1", update.viewer_autoscroll ? 1 : 0);
    db.notify({ type: "refresh" });
    return { message: "Properties updated" };
  });
}
