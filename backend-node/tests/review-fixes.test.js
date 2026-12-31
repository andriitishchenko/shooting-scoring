// Tests for the defects of the code review of 2026-11-30.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startApp, waitFor } from "./helpers.js";

test("an event file without data is removed and the code can be created again", async (t) => {
  const { request, dataDir } = await startApp(t);
  const file = path.join(dataDir, "EMPTY1.db");
  fs.writeFileSync(file, "");
  assert.equal((await request("GET", "/api/events/EMPTY1")).status, 404);
  assert.equal(fs.existsSync(file), false);
  const created = await request("POST", "/api/events/create", { code: "EMPTY1" });
  assert.equal(created.status, 200, JSON.stringify(created.data));
});

test("a host login without a stored host password is refused", async (t) => {
  const { request, createEvent, app } = await startApp(t);
  const { code } = await createEvent("NOHOST");
  app.pool.get(code).run("DELETE FROM credentials WHERE role = 'host'");
  assert.equal((await request("POST", `/api/sessions/${code}/host`, {})).status, 401);
});

test("a settings save that removes no viewer password keeps the viewer sessions", async (t) => {
  const { request, createEvent } = await startApp(t);
  const { code, host } = await createEvent("PUBLIC");
  const viewer = (await request("POST", `/api/sessions/${code}/viewer`, {})).data.session_id;
  const save = await request("PATCH", `/api/properties/${code}`, { lane_count: 30, viewer_password: "" }, host);
  assert.equal(save.status, 200);
  const again = await request("POST", `/api/sessions/${code}/viewer`, { session_id: viewer });
  assert.equal(again.data.session_id, viewer);

  // A real removal still ends the viewer sessions.
  await request("PATCH", `/api/properties/${code}`, { viewer_password: "viewer-password-1" }, host);
  const withPassword = (await request("POST", `/api/sessions/${code}/viewer`, { password: "viewer-password-1" })).data.session_id;
  await request("PATCH", `/api/properties/${code}`, { viewer_password: "" }, host);
  const after = await request("POST", `/api/sessions/${code}/viewer`, { session_id: withPassword });
  assert.notEqual(after.data.session_id, withPassword);
});

test("gender and shooting type are lowercase from the form and from the import", async (t) => {
  const { request, createEvent } = await startApp(t);
  const { code, host } = await createEvent("CASE01", 3);
  const csv = "name,lane,shift,gender,shooting_type\nAnna,1,A,Female,Recurve\n";
  assert.equal((await request("POST", `/api/participants/${code}/import`, { csv_content: csv }, host)).data.added, 1);
  await request("POST", `/api/participants/${code}`, { name: "Bea", lane_number: 1, shift: "B", gender: "FEMALE", shooting_type: "recurve" }, host);
  const people = (await request("GET", `/api/participants/${code}`)).data;
  assert.deepEqual(people.map((p) => [p.gender, p.shooting_type]), [["female", "recurve"], ["female", "recurve"]]);

  await request("PATCH", `/api/events/${code}`, { status: "started" }, host);
  const [distance] = (await request("GET", `/api/distances/${code}`)).data;
  await request("PATCH", `/api/distances/${code}/${distance.id}`, { status: "active" }, host);
  for (const p of people)
    await request("POST", `/api/results/${code}`, [{ participant_id: p.id, distance_id: distance.id, shot_number: 1, score: 9 }], host);
  assert.deepEqual(Object.keys((await request("GET", `/api/results/${code}/leaderboard`)).data), ["female_recurve"]);
});

test("a second import of the same file does not add the participants again", async (t) => {
  const { request, createEvent } = await startApp(t);
  const { code, host } = await createEvent("TWICE1");
  const csv = "name,lane,shift\nAnna,1,A\nBea,1,B\n";
  assert.equal((await request("POST", `/api/participants/${code}/import`, { csv_content: csv }, host)).data.added, 2);
  const again = (await request("POST", `/api/participants/${code}/import`, { csv_content: csv }, host)).data;
  assert.equal(again.added, 0);
  assert.equal(again.failed, 2);
  assert.match(again.errors[0], /already in the event/);
  assert.equal((await request("GET", `/api/participants/${code}`)).data.length, 2);
});

test("the import reads a file with semicolons", async (t) => {
  const { request, createEvent } = await startApp(t);
  const { code, host } = await createEvent("SEMI01");
  const csv = "name;lane;shift;gender\n\"Carter; John\";2;A;male\n";
  const answer = await request("POST", `/api/participants/${code}/import`, { csv_content: csv }, host);
  assert.equal(answer.data.added, 1, JSON.stringify(answer.data));
  assert.equal((await request("GET", `/api/participants/${code}`)).data[0].name, "Carter; John");
});

test("the import refuses a quote that has no end and names the row", async (t) => {
  const { request, createEvent } = await startApp(t);
  const { code, host } = await createEvent("QUOTE1");
  const csv = "name,lane,shift\nAnna,1,A\n\"Bob,1,B\nEve,3,C\n";
  const answer = await request("POST", `/api/participants/${code}/import`, { csv_content: csv }, host);
  assert.equal(answer.status, 400);
  assert.match(answer.data.detail, /row 3 has no closing quote/);
  assert.equal((await request("GET", `/api/participants/${code}`)).data.length, 0);
});

test("a login keeps the cached leaderboard", async (t) => {
  const { request, createEvent, app } = await startApp(t);
  const { code } = await createEvent("CACHE1");
  const db = app.pool.get(code);
  await request("GET", `/api/results/${code}/leaderboard`);
  const revision = db.revision;
  await request("POST", `/api/sessions/${code}/viewer`, {});
  await request("POST", `/api/sessions/${code}/lane/2`, {});
  assert.equal(db.revision, revision);
});

test("a viewer password closes the participants and the results for a request without a session", async (t) => {
  const { request, createEvent } = await startApp(t);
  const { code, host } = await createEvent("CLOSED", 3);
  await request("POST", `/api/participants/${code}`, { name: "Anna", lane_number: 1, shift: "A", personal_number: "77" }, host);
  const reads = [`/api/participants/${code}`, `/api/results/${code}/leaderboard`, `/api/results/${code}/state/1`, `/api/results/${code}/detail/1/1`];
  // Without a viewer password, the reads are public.
  for (const url of reads) assert.equal((await request("GET", url)).status, 200, url);

  await request("PATCH", `/api/properties/${code}`, { viewer_password: "viewer-password-1" }, host);
  for (const url of reads) {
    const answer = await request("GET", url);
    assert.equal(answer.status, 401, url);
    assert.equal(JSON.stringify(answer.data).includes("77"), false);
    assert.equal((await request("GET", url, undefined, "wrong-token-value-123")).status, 401, url);
  }
  // A session of the host, a viewer, or a lane opens the reads.
  const viewer = (await request("POST", `/api/sessions/${code}/viewer`, { password: "viewer-password-1" })).data.session_id;
  const lane = (await request("POST", `/api/sessions/${code}/lane/1`, {})).data.session_id;
  for (const session of [host, viewer])
    for (const url of reads) assert.equal((await request("GET", url, undefined, session)).status, 200, url);
  // A lane reads only its own lane. Any person can open a new lane without a password.
  const own = [`/api/participants/${code}?lane_number=1`, `/api/results/${code}/state/1`, `/api/results/${code}/detail/1/1`];
  for (const url of own) assert.equal((await request("GET", url, undefined, lane)).status, 200, url);
  const stranger = (await request("POST", `/api/sessions/${code}/lane/999`, {})).data.session_id;
  for (const url of [...reads, `/api/participants/${code}?lane_number=1`]) {
    const answer = await request("GET", url, undefined, stranger);
    assert.equal(answer.status, 403, url);
    assert.equal(JSON.stringify(answer.data).includes("Anna"), false);
  }
  assert.equal((await request("GET", `/api/participants/${code}`, undefined, lane)).status, 403);
  // The event, the distances, and the public settings stay public. The client needs them before a lane login.
  for (const url of [`/api/events/${code}`, `/api/distances/${code}`, `/api/properties/${code}/public`])
    assert.equal((await request("GET", url)).status, 200, url);
  // A session of a different event does not open the reads.
  const other = await createEvent("OTHER1");
  assert.equal((await request("GET", reads[0], undefined, other.host)).status, 401);
});

test("a lane login does not get a session when the lane was reset during the password check", async (t) => {
  const { createSessions } = await import("../src/domain/sessions.js");
  const { request, createEvent, app } = await startApp(t);
  const { code } = await createEvent("RACE01");
  const first = (await request("POST", `/api/sessions/${code}/lane/1`, {})).data;
  const db = app.pool.get(code);
  // The password check waits until the test lets it go. Meanwhile the lane gets a new password.
  let release;
  const hasher = { verify: () => new Promise((resolve) => (release = () => resolve(true))), hash: async () => "x" };
  const throttle = { begin: async () => () => {} };
  const sessions = createSessions({ hasher, throttle, sessionDays: 1 });
  const login = sessions.loginLane(db, 1, { password: first.password }, "127.0.0.1");
  await waitFor(() => release, "the password check runs");
  db.tx(() => sessions.recreateLane(db, 1, "NEWPWD", "scrypt$1$2$3"));
  release();
  await assert.rejects(login, (error) => error.status === 409);
});
