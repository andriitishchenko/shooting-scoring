import { fail } from "../errors.js";

const MAX_NAMES = 10;

// Save a score of 0 for each shot that is not entered. Without `participantId`, do this
// for all the participants of the event. The shots that are entered do not change.
export function fillMissing(db, distance, participantId = null) {
  db.run(
    `WITH RECURSIVE shots (shot) AS (SELECT 1 UNION ALL SELECT shot + 1 FROM shots WHERE shot < ?)
     INSERT OR IGNORE INTO results (participant_id, distance_id, shot, score, is_x)
     SELECT p.id, ?, s.shot, 0, 0 FROM participants p CROSS JOIN shots s WHERE ? IS NULL OR p.id = ?`,
    distance.shots_count,
    distance.id,
    participantId,
    participantId,
  );
}

// The host closes an active distance. When shots are not entered, the host must agree
// first: the answer is status 409 with the names. `agreed` is the id of the distance that
// the host agreed to. Then each missing shot gets a score of 0. Another admin device can
// start a different distance meanwhile. The agreement does not apply to that distance.
// Call it inside a transaction.
export function closeDistance(db, distance, agreed) {
  const missing = db.all(
    `SELECT p.name, p.lane, p.shift, COUNT(r.shot) AS taken
     FROM participants p LEFT JOIN results r ON r.participant_id = p.id AND r.distance_id = ?
     GROUP BY p.id HAVING taken < ? ORDER BY p.lane, p.shift, p.id`,
    distance.id,
    distance.shots_count,
  );
  if (missing.length && agreed !== distance.id) {
    const names = missing
      .slice(0, MAX_NAMES)
      .map((p) => `${p.lane}${p.shift} ${p.name}: ${p.taken}/${distance.shots_count}`);
    if (missing.length > MAX_NAMES) names.push(`and ${missing.length - MAX_NAMES} more`);
    fail(409, `Not all results are entered for "${distance.title}".\n${names.join("\n")}`);
  }
  if (missing.length) fillMissing(db, distance);
  db.run("UPDATE distances SET status = 'finished' WHERE id = ?", distance.id);
}
