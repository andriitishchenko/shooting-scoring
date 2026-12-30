import { test } from "node:test";
import assert from "node:assert/strict";
import { startApp } from "./helpers.js";

async function setup(t) {
  const ctx = await startApp(t);
  const event = await ctx.createEvent("DIST01", 9);
  const url = (suffix = "") => `/api/distances/${event.code}${suffix}`;
  return { ...ctx, event, url, host: event.host };
}

test("the host adds, renames, and deletes a pending distance", async (t) => {
  const { request, url, host } = await setup(t);
  const added = await request("POST", url(), { title: "  Second  ", shots_count: 12 }, host);
  assert.equal(added.status, 200);
  assert.deepEqual(added.data, { id: 2, title: "Second", shots_count: 12, sort_order: 1, status: "pending" });
  const renamed = await request("PATCH", url("/2"), { title: "Final", shots_count: 18 }, host);
  assert.equal(renamed.data.title, "Final");
  assert.equal(renamed.data.shots_count, 18);
  assert.equal((await request("DELETE", url("/2"), undefined, host)).data.message, "Distance deleted");
  assert.equal((await request("GET", url())).data.length, 1);
});

test("a new distance gets the next sort order and the shot count of the event", async (t) => {
  const { request, url, host } = await setup(t);
  await request("POST", url(), { title: "B" }, host);
  await request("POST", url(), { title: "C", shots_count: 30 }, host);
  const list = (await request("GET", url())).data;
  assert.deepEqual(list.map((d) => [d.sort_order, d.shots_count]), [[0, 9], [1, 9], [2, 30]]);
});

for (const [name, body] of [
  ["no title", { shots_count: 6 }],
  ["a blank title", { title: "   " }],
  ["a long title", { title: "x".repeat(61) }],
  ["a number title", { title: 12 }],
  ["zero shots", { title: "A", shots_count: 0 }],
  ["too many shots", { title: "A", shots_count: 301 }],
  ["text shots", { title: "A", shots_count: "5" }],
]) {
  test(`adding a distance is rejected for ${name}`, async (t) => {
    const { request, url, host } = await setup(t);
    assert.equal((await request("POST", url(), body, host)).status, 422);
  });
}

test("changing distances needs the host", async (t) => {
  const { request, url } = await setup(t);
  assert.equal((await request("POST", url(), { title: "A" })).status, 401);
  assert.equal((await request("PATCH", url("/1"), { title: "A" }, "wrong-token-value-123")).status, 401);
  assert.equal((await request("DELETE", url("/1"))).status, 401);
});

test("a distance has the right errors for a missing id", async (t) => {
  const { request, url, host } = await setup(t);
  assert.equal((await request("PATCH", url("/99"), { title: "A" }, host)).data.detail, "Distance not found");
  assert.equal((await request("DELETE", url("/99"), undefined, host)).status, 404);
  assert.equal((await request("PATCH", url("/abc"), { title: "A" }, host)).status, 422);
  assert.equal((await request("PATCH", url("/0"), { title: "A" }, host)).status, 422);
});

test("a distance can start only after the event starts, and only one is active", async (t) => {
  const { request, url, host, event } = await setup(t);
  await request("POST", url(), { title: "B" }, host);
  assert.equal((await request("PATCH", url("/1"), { status: "active" }, host)).data.detail, "Start the event first");
  await request("PATCH", `/api/events/${event.code}`, { status: "started" }, host);
  assert.equal((await request("PATCH", url("/1"), { status: "active" }, host)).data.status, "active");
  assert.equal((await request("PATCH", url("/2"), { status: "active" }, host)).data.status, "active");
  const list = (await request("GET", url())).data;
  assert.deepEqual(list.map((d) => d.status), ["finished", "active"]);
});

test("a distance state cannot go back", async (t) => {
  const { request, url, host, event } = await setup(t);
  await request("PATCH", `/api/events/${event.code}`, { status: "started" }, host);
  assert.equal((await request("PATCH", url("/1"), { status: "finished" }, host)).data.detail, "Only active distance can be finished");
  await request("PATCH", url("/1"), { status: "active" }, host);
  assert.equal((await request("PATCH", url("/1"), { status: "pending" }, host)).data.detail, "Started distances cannot return to pending");
  assert.equal((await request("PATCH", url("/1"), { status: "finished" }, host)).data.status, "finished");
  assert.equal((await request("PATCH", url("/1"), { status: "active" }, host)).data.detail, "Finished distance cannot be reactivated");
  assert.equal((await request("PATCH", url("/1"), { status: "finished" }, host)).status, 200);
});

test("only a pending distance can be edited or deleted", async (t) => {
  const { request, url, host, event } = await setup(t);
  await request("POST", url(), { title: "B" }, host);
  await request("PATCH", `/api/events/${event.code}`, { status: "started" }, host);
  await request("PATCH", url("/1"), { status: "active" }, host);
  assert.equal((await request("PATCH", url("/1"), { title: "New" }, host)).data.detail, "Can only edit title of pending distances");
  assert.equal((await request("PATCH", url("/1"), { shots_count: 3 }, host)).data.detail, "Can only edit shots of pending distances");
  assert.equal((await request("DELETE", url("/1"), undefined, host)).data.detail, "Cannot delete active or finished distance");
  assert.equal((await request("PATCH", url("/2"), { title: "Edited" }, host)).status, 200);
});

test("the last distance cannot be deleted", async (t) => {
  const { request, url, host } = await setup(t);
  assert.equal((await request("DELETE", url("/1"), undefined, host)).data.detail, "Cannot delete the last distance");
});

test("a rejected compound change rolls back all changes", async (t) => {
  const { request, url, host, event } = await setup(t);
  await request("POST", url(), { title: "B" }, host);
  await request("PATCH", `/api/events/${event.code}`, { status: "started" }, host);
  await request("PATCH", url("/1"), { status: "active" }, host);
  const rejected = await request("PATCH", url("/2"), { status: "active", title: "Changed" }, host);
  assert.equal(rejected.status, 403);
  const list = (await request("GET", url())).data;
  assert.deepEqual(list.map((d) => [d.title, d.status]), [["Distance 1", "active"], ["B", "pending"]]);
});

test("a finished event allows no change of distances", async (t) => {
  const { request, url, host, event } = await setup(t);
  await request("POST", url(), { title: "B" }, host);
  await request("PATCH", `/api/events/${event.code}`, { status: "started" }, host);
  await request("PATCH", `/api/events/${event.code}`, { status: "finished" }, host);
  assert.equal((await request("POST", url(), { title: "C" }, host)).data.detail, "Event is finished");
  assert.equal((await request("PATCH", url("/2"), { title: "C" }, host)).status, 403);
  assert.equal((await request("DELETE", url("/2"), undefined, host)).status, 403);
});

test("a distance with scores cannot be deleted", async (t) => {
  const { request, url, host, event } = await setup(t);
  await request("POST", `/api/participants/${event.code}`, { name: "A", lane_number: 1, shift: "A" }, host);
  await request("PATCH", `/api/events/${event.code}`, { status: "started" }, host);
  await request("PATCH", url("/1"), { status: "active" }, host);
  await request("PUT", `/api/results/${event.code}/participant/1/distance/1`, { shots: [{ shot_number: 1, score: 5 }] }, host);
  assert.equal((await request("DELETE", url("/1"), undefined, host)).status, 403);
  assert.equal((await request("GET", `/api/results/${event.code}/state/1`)).data.distances[0].total_score, 5);
});

// Two participants on a distance of 6 shots. The first has all shots, the second has two.
async function incomplete(t) {
  const ctx = await setup(t);
  const { request, url, host, event } = ctx;
  await request("POST", url(), { title: "B", shots_count: 3 }, host);
  for (const [name, lane_number] of [["Anna", 1], ["Bob", 2]])
    await request("POST", `/api/participants/${event.code}`, { name, lane_number, shift: "A" }, host);
  await request("PATCH", `/api/events/${event.code}`, { status: "started" }, host);
  await request("PATCH", url("/1"), { status: "active" }, host);
  const { shots_count } = (await request("GET", url())).data[0];
  const enter = (id, count) =>
    request("PUT", `/api/results/${event.code}/participant/${id}/distance/1`, {
      shots: Array.from({ length: count }, (_, i) => ({ shot_number: i + 1, score: 9 })),
    }, host);
  await enter(1, shots_count);
  await enter(2, 2);
  const detail = async (id, distance = 1) =>
    (await request("GET", `/api/results/${event.code}/detail/${id}/${distance}`)).data.series.flatMap((s) => s.shots).map((s) => s.score);
  const statuses = async () => (await request("GET", url())).data.map((d) => d.status);
  return { ...ctx, shots_count, enter, detail, statuses };
}

for (const [name, path, body] of [
  ["the stop of a distance", (ctx) => ctx.url("/1"), { status: "finished" }],
  ["the start of the next distance", (ctx) => ctx.url("/2"), { status: "active" }],
  ["the end of the event", (ctx) => `/api/events/${ctx.event.code}`, { status: "finished" }],
]) {
  test(`${name} needs an agreement when results are not entered`, async (t) => {
    const ctx = await incomplete(t);
    const { request, host, shots_count, detail, statuses } = ctx;
    const refused = await request("PATCH", path(ctx), body, host);
    assert.equal(refused.status, 409);
    assert.equal(refused.data.detail, `Not all results are entered for "Distance 1".\n2A Bob: 2/${shots_count}`);
    assert.deepEqual(await statuses(), ["active", "pending"]);
    assert.deepEqual((await detail(2)).slice(0, 3), [9, 9, null]);

    assert.equal((await request("PATCH", path(ctx), { ...body, fill_missing: 1 }, host)).status, 200);
    assert.equal((await statuses())[0], "finished");
    assert.deepEqual(await detail(1), Array(shots_count).fill(9));
    assert.deepEqual(await detail(2), [9, 9, ...Array(shots_count - 2).fill(0)]);
    assert.deepEqual(await detail(2, 2), [null, null, null]);
  });

  test(`${name} needs no agreement when all results are entered`, async (t) => {
    const ctx = await incomplete(t);
    await ctx.enter(2, ctx.shots_count);
    assert.equal((await ctx.request("PATCH", path(ctx), body, ctx.host)).status, 200);
    assert.equal((await ctx.statuses())[0], "finished");
  });
}

test("the start of a distance with an agreement does not fill that distance", async (t) => {
  const { request, url, host, detail } = await incomplete(t);
  await request("PATCH", url("/2"), { status: "active", fill_missing: 1 }, host);
  assert.equal((await request("PATCH", url("/2"), { status: "active", fill_missing: 1 }, host)).status, 200);
  assert.deepEqual(await detail(1, 2), [null, null, null]);
});

test("the list of missing results has at most ten names", async (t) => {
  const { request, url, host, event } = await setup(t);
  for (let lane = 1; lane <= 12; lane++)
    await request("POST", `/api/participants/${event.code}`, { name: `P${lane}`, lane_number: lane, shift: "A" }, host);
  await request("PATCH", `/api/events/${event.code}`, { status: "started" }, host);
  await request("PATCH", url("/1"), { status: "active" }, host);
  const lines = (await request("PATCH", url("/1"), { status: "finished" }, host)).data.detail.split("\n");
  assert.equal(lines.length, 12);
  assert.equal(lines.at(-1), "and 2 more");
});

test("an agreement for one distance does not fill a different distance", async (t) => {
  const { request, url, host, event, detail, statuses } = await incomplete(t);
  await request("POST", url(), { title: "C", shots_count: 3 }, host);
  // Another admin device closes distance 1 and starts distance 2. The agreement was for distance 1.
  await request("PATCH", url("/2"), { status: "active", fill_missing: 1 }, host);
  const next = await request("PATCH", url("/3"), { status: "active", fill_missing: 1 }, host);
  assert.equal(next.status, 409);
  assert.match(next.data.detail, /^Not all results are entered for "B"/);
  assert.equal((await request("PATCH", `/api/events/${event.code}`, { status: "finished", fill_missing: 1 }, host)).status, 409);
  assert.deepEqual(await statuses(), ["finished", "active", "pending"]);
  assert.deepEqual(await detail(1, 2), [null, null, null]);
});
