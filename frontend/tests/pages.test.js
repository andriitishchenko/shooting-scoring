// Unit tests for the host and viewer pages with fake timers and a fake API.
const assert = require('node:assert/strict');
const test = require('node:test');
const { browserContext, deferred, tick } = require('./helpers');

function fakeTimers(b) {
    const pending = new Map();
    let next = 0;
    b.context.setTimeout = (fn, ms) => { pending.set(++next, { fn, ms, interval: false }); return next; };
    b.context.setInterval = (fn, ms) => { pending.set(++next, { fn, ms, interval: true }); return next; };
    b.context.clearTimeout = b.context.clearInterval = id => pending.delete(id);
    return {
        pending,
        count: filter => [...pending.values()].filter(filter).length,
        async fire(filter = () => true) {
            for (const [id, timer] of [...pending]) {
                if (!filter(timer)) continue;
                if (!timer.interval) pending.delete(id);
                await timer.fn();
            }
            await tick();
        },
    };
}

function viewerContext(overrides = {}) {
    const b = browserContext();
    const calls = { event: 0, participants: 0 };
    b.context.api = {
        async getEvent() { calls.event++; return { status: 'created' }; },
        async getDistances() { return []; },
        async getParticipants() { calls.participants++; return []; },
        async getLeaderboard() { return {}; },
        async viewerLogin() { return { ok: true, session_id: 'viewer-token' }; },
        ...overrides,
    };
    const sockets = [];
    b.context.WSClient = class {
        constructor(code, session) { this.code = code; this.session = session; this.handlers = {}; this.stopped = false; sockets.push(this); }
        on(type, fn) { this.handlers[type] = fn; }
        connect() { this.connected = true; }
        disconnect() { this.stopped = true; }
    };
    b.load('ranking.js');
    b.load('actions.js');
    b.load('viewer.js');
    return { b, calls, sockets, timers: fakeTimers(b) };
}

test('viewer keeps one retry timer while the server is down', async () => {
    const { b, calls, timers } = viewerContext({ async getEvent() { throw new Error('down'); } });
    b.run(`currentCode = 'ABC123'`);
    await b.run('_loadAndRender()');
    await b.run('_loadAndRender()');
    await b.run('_loadAndRender()');
    assert.equal(timers.count(timer => timer.ms === 15000), 1);
    assert.equal(calls.event, 0);
});

test('viewer sends no request after exit, even when a retry was scheduled', async () => {
    let requests = 0;
    const { b, timers } = viewerContext({ async getEvent() { requests++; throw new Error('down'); } });
    b.run(`currentCode = 'ABC123'`);
    await b.run('_loadAndRender()');
    assert.equal(requests, 1);
    b.run('exitViewer(true)');
    await timers.fire();
    assert.equal(requests, 1);
    assert.equal(timers.pending.size, 0);
});

test('viewer entering twice keeps one refresh timer and one scroll timer', async () => {
    const { b, timers } = viewerContext();
    await b.run(`_enterViewer('ABC123', 'token')`);
    await b.run(`_enterViewer('ABC123', 'token')`);
    assert.equal(timers.count(timer => timer.interval), 2);
    b.run('exitViewer(true)');
    assert.equal(timers.pending.size, 0);
});

function hostContext(overrides = {}) {
    const b = browserContext();
    const calls = { participants: 0, leaderboard: 0, lanes: 0 };
    b.context.api = {
        async getEvent() { return { status: 'started' }; },
        async getDistances() { return []; },
        async getParticipants() { calls.participants++; return []; },
        async listLaneSessions() { calls.lanes++; return { lanes: [] }; },
        async getLeaderboard() { calls.leaderboard++; return {}; },
        async getProperties() { return { viewer_password_configured: false, client_allow_add_participant: 'false' }; },
        async createEvent() { return { session_id: 's', host_password: 'p' }; },
        async hostLogin() { return { session_id: 's' }; },
        async updateProperties() { return {}; },
        ...overrides,
    };
    b.load('ranking.js');
    b.load('actions.js');
    b.load('host.js');
    b.run(`currentCode = 'HOST01'; currentEventData = { status: 'started' };`);
    return { b, calls, timers: fakeTimers(b) };
}

test('many score updates cause one reload of the participants and the results', async () => {
    const { b, calls, timers } = hostContext();
    b.get('tab-results').classList.add('active');
    for (let i = 0; i < 20; i++) b.run('_scheduleReload(true)');
    assert.equal(timers.pending.size, 1);
    await timers.fire();
    assert.equal(calls.participants >= 1, true);
    assert.equal(calls.participants <= 2, true);
    assert.equal(calls.leaderboard, 1);
    assert.equal(timers.pending.size, 0);
});

test('a reload for a lane refresh does not load the results', async () => {
    const { b, calls, timers } = hostContext();
    b.get('tab-results').classList.add('active');
    b.run('_scheduleReload(false)');
    await timers.fire();
    assert.equal(calls.leaderboard, 0);
    assert.equal(calls.participants, 1);
});

test('an older participant response cannot replace a newer one', async () => {
    const first = deferred();
    let call = 0;
    const { b } = hostContext({
        async getParticipants() {
            const mine = ++call;
            if (mine === 1) await first.promise;
            return [{ id: mine, name: mine === 1 ? 'Old' : 'New', lane_number: 1, shift: 'A' }];
        },
    });
    const slow = b.run('loadParticipants()');
    await tick();
    await b.run('loadParticipants()');
    first.resolve();
    await slow;
    assert.deepEqual(b.run('allParticipants.map(p => p.name)'), ['New']);
    assert.match(b.get('participants-container').innerHTML, /New/);
    assert.doesNotMatch(b.get('participants-container').innerHTML, /Old/);
});

test('an older results response cannot replace a newer one', async () => {
    const first = deferred();
    let call = 0;
    const { b } = hostContext({
        async getLeaderboard() {
            const mine = ++call;
            if (mine === 1) await first.promise;
            return { unknown_unknown: [{ id: 1, name: mine === 1 ? 'Old' : 'New', lane_shift: '1A', total_score: 1, avg_score: 1, x_count: 0, ten_count: 0, distance_scores: [] }] };
        },
        async getParticipants() { return [{ id: 1, name: 'Whoever', lane_number: 1, shift: 'A' }]; },
    });
    const slow = b.run('loadResults()');
    await tick();
    await b.run('loadResults()');
    first.resolve();
    await slow;
    assert.match(b.get('results-container').innerHTML, /New/);
    assert.doesNotMatch(b.get('results-container').innerHTML, /Old/);
});

test('a network error at login does not offer to create a new event', async () => {
    let confirmed = 0, created = 0;
    const { b } = hostContext({
        async getEvent() { const error = new Error('Network down'); error.status = 0; throw error; },
        async createEvent() { created++; return {}; },
    });
    b.context.confirm = () => { confirmed++; return true; };
    b.get('code-input').value = 'ABC123';
    b.get('password-input').value = '';
    await b.run('hostEnter()');
    assert.equal(confirmed, 0);
    assert.equal(created, 0);
    assert.match(b.alerts.at(-1), /Network down/);
});

test('only a missing event offers to create a new event', async () => {
    let confirmed = 0, created = 0;
    const { b } = hostContext({
        async getEvent() { const error = new Error('Event not found'); error.status = 404; throw error; },
        async createEvent() { created++; return { session_id: 's', host_password: 'p' }; },
    });
    b.context.confirm = () => { confirmed++; return true; };
    b.get('code-input').value = 'ABC123';
    await b.run('hostEnter()');
    assert.equal(confirmed, 1);
    assert.equal(created, 1);
});

test('settings do not open with default values when they cannot be loaded', async () => {
    const { b } = hostContext({ async getProperties() { throw new Error('Network down'); } });
    b.get('settings-modal').classList.add('hidden');
    await b.run('openSettingsModal()');
    assert.equal(b.get('settings-modal').classList.contains('hidden'), true);
    assert.match(b.alerts.at(-1), /Network down/);
});

test('the QR code is made without a request to an outside service', () => {
    const { b } = hostContext();
    b.context.window.location.href = 'https://scores.example/host.html';
    b.get('qr-modal-body').childElementCount = 0;
    b.get('qr-modal').classList.add('hidden');
    b.context.confirm = () => { throw new Error('No question expected'); };
    b.context.qrcode = () => ({ addData() {}, make() {}, createSvgTag: () => '<svg></svg>' });
    b.run('showQR("viewer")');
    assert.equal(b.get('qr-modal-body').children.length, 1);
    assert.doesNotMatch(b.get('qr-modal-body').children[0].src, /^https?:/);
    assert.equal(b.get('qr-modal').classList.contains('hidden'), false);
});

test('the QR code reports a missing generator and does not open an empty window', () => {
    const { b } = hostContext();
    b.context.window.location.href = 'https://scores.example/host.html';
    b.get('qr-modal-body').childElementCount = 0;
    b.get('qr-modal').classList.add('hidden');
    b.run('showQR("viewer")');
    assert.match(b.alerts.at(-1), /QR generator/);
    assert.equal(b.get('qr-modal').classList.contains('hidden'), true);
});

// The server sends and accepts the allow-add flag as a boolean.
test('host settings read and write the allow-add flag as a boolean', async () => {
    const saved = [];
    const { b } = hostContext({
        async getProperties() { return { viewer_password_configured: true, client_allow_add_participant: false, lane_count: 12 }; },
        async updateProperties(code, update) { saved.push(update); return {}; },
    });
    await b.run('openSettingsModal()');
    assert.equal(b.get('setting-lane-count').value, 12);
    assert.equal(b.get('setting-allow-add').checked, false);
    assert.equal(b.get('setting-viewer-public').checked, false);
    b.get('setting-allow-add').checked = true;
    b.get('setting-host-pw').value = '';
    b.get('setting-viewer-pw').value = '';
    await b.run('saveSettings()');
    assert.deepEqual(JSON.parse(JSON.stringify(saved)), [{ client_allow_add_participant: true, lane_count: 12 }]);
    b.get('setting-allow-add').checked = false;
    await b.run('saveSettings()');
    assert.deepEqual(JSON.parse(JSON.stringify(saved.at(-1))), { client_allow_add_participant: false, lane_count: 12 });
    b.get('setting-lane-count').value = '40';
    await b.run('saveSettings()');
    assert.equal(saved.at(-1).lane_count, 40);
    const count = saved.length;
    for (const bad of ['0', '1000', '2.5', '']) {
        b.get('setting-lane-count').value = bad;
        await b.run('saveSettings()');
        assert.match(b.get('settings-error').textContent, /from 1 to 999/);
    }
    assert.equal(saved.length, count);
});

test('a settings save in public mode does not send a removal of the viewer password', async () => {
    const saved = [];
    const { b } = hostContext({
        async getProperties() { return { viewer_password_configured: false, client_allow_add_participant: true, lane_count: 28 }; },
        async updateProperties(code, update) { saved.push(JSON.parse(JSON.stringify(update))); return {}; },
    });
    await b.run('openSettingsModal()');
    assert.equal(b.get('setting-viewer-public').checked, true);
    b.get('setting-lane-count').value = '30';
    await b.run('saveSettings()');
    assert.deepEqual(saved.at(-1), { client_allow_add_participant: true, lane_count: 30 });
});

test('a settings save removes a viewer password that exists when public mode is selected', async () => {
    const saved = [];
    const { b } = hostContext({
        async getProperties() { return { viewer_password_configured: true, client_allow_add_participant: true, lane_count: 28 }; },
        async updateProperties(code, update) { saved.push(JSON.parse(JSON.stringify(update))); return {}; },
    });
    await b.run('openSettingsModal()');
    b.get('setting-viewer-public').checked = true;
    await b.run('saveSettings()');
    assert.equal(saved.at(-1).viewer_password, '');
    await b.run('saveSettings()');
    assert.equal('viewer_password' in saved.at(-1), false);
});

test('a double submit of the host participant form adds one participant', async () => {
    let added = 0, finish;
    const { b } = hostContext({
        async addParticipant() { added++; await new Promise(resolve => { finish = resolve; }); return { id: 1 }; },
    });
    b.get('p-name').value = 'Anna';
    b.get('p-lane').value = '60';
    b.get('p-shift').value = 'a';
    const event = { preventDefault() {} };
    b.context.__event = event;
    const first = b.run('submitParticipant(__event)');
    const second = b.run('submitParticipant(__event)');
    await second;
    finish();
    await first;
    assert.equal(added, 1);
    assert.equal(b.get('submit-participant-btn').disabled, false);
});

test('quick clicks on the shot count send each step in order', async () => {
    const sent = [];
    const { b } = hostContext({
        async updateDistance(code, id, data) { await new Promise(resolve => setTimeout(resolve, 5)); sent.push(data.shots_count); return {}; },
    });
    b.run(`currentDistances = [{ id: 7, status: 'pending', shots_count: 30 }];`);
    await Promise.all([b.run('changeShots(7, 1)'), b.run('changeShots(7, 1)'), b.run('changeShots(7, 1)')]);
    assert.deepEqual(sent, [31, 32, 33]);
    assert.equal(b.run('currentDistances[0].shots_count'), 33);
});

test('the lane session of one event does not replace the session of another event', () => {
    const { b } = hostContext();
    b.storage.saveEventCode('EVENTA', 'client');
    b.storage.saveLaneSession(3, 'token-a');
    b.storage.saveEventCode('EVENTB', 'client');
    b.storage.saveLaneSession(3, 'token-b');
    assert.equal(b.storage.getLaneSession(3), 'token-b');
    b.storage.saveEventCode('EVENTA', 'client');
    assert.equal(b.storage.getLaneSession(3), 'token-a');
    b.storage.clearLaneSession(3);
    assert.equal(b.storage.getLaneSession(3), null);
    assert.equal(b.storage.getLaneSession(3, 'EVENTB'), 'token-b');
});

function hostSocket(b) {
    b.context.WSClient = class {
        constructor(code, session) { this.code = code; this.session = session; this.handlers = {}; this.stopped = false; globalThis.__host_ws = this; }
        on(type, fn) { this.handlers[type] = fn; }
        connect() {}
        disconnect() { this.stopped = true; }
    };
    b.storage.saveHostSession('token', 'HOST01');
    b.run('_connectWS()');
    return b.run('wsClient');
}

test('the host page returns to the login screen when the socket rejects its session', () => {
    const { b } = hostContext();
    const socket = hostSocket(b);
    assert.deepEqual(Object.keys(socket.handlers).sort(), ['authenticated', 'distance_update', 'event_status', 'lane_created', 'lane_reset_requested', 'lane_session_reset', 'refresh', 'result_update', 'session_rejected']);
    b.get('admin-screen').classList.remove('hidden');
    b.get('code-screen').classList.add('hidden');
    socket.handlers.session_rejected({ type: 'session_rejected' });
    assert.equal(socket.stopped, true);
    assert.equal(b.storage.getHostSession('HOST01'), null);
    assert.equal(b.get('admin-screen').classList.contains('hidden'), true);
    assert.equal(b.get('code-screen').classList.contains('hidden'), false);
    assert.equal(b.get('code-input').value, 'HOST01');
    assert.equal(b.alerts.length, 1);
    assert.match(b.alerts[0], /session ended/);
});

test('the host page loads the open results table again after a reconnect', async () => {
    const { b, calls, timers } = hostContext();
    const socket = hostSocket(b);
    b.get('tab-results').classList.add('active');
    socket.handlers.authenticated({ type: 'authenticated' });
    await timers.fire();
    assert.equal(calls.leaderboard, 1);
    assert.equal(calls.participants >= 1, true);
});

test('the viewer follows live updates from the socket and keeps polling as a backup', async () => {
    const { b, calls, sockets, timers } = viewerContext();
    await b.run(`_enterViewer('ABC123', 'viewer-token')`);
    const [socket] = sockets;
    assert.equal(socket.code, 'ABC123');
    assert.equal(socket.session, 'viewer-token');
    assert.equal(socket.connected, true);
    assert.equal(timers.count(timer => timer.interval && timer.ms === 120000), 1);
    const before = calls.participants;
    for (let i = 0; i < 10; i++) socket.handlers.result_update({ type: 'result_update' });
    socket.handlers.event_status({ type: 'event_status' });
    socket.handlers.distance_update({ type: 'distance_update' });
    assert.equal(timers.count(timer => !timer.interval && timer.ms === 500), 1);
    await timers.fire(timer => timer.ms === 500);
    assert.equal(calls.participants, before + 1);
});

test('the viewer closes the socket on exit and asks for a password when the session ends', async () => {
    let logins = 0;
    const { b, sockets, timers } = viewerContext({ async viewerLogin() { logins++; return { ok: true, session_id: 'again' }; } });
    await b.run(`_enterViewer('ABC123', 'viewer-token')`);
    const [socket] = sockets;
    await socket.handlers.session_rejected({ type: 'session_rejected' });
    assert.equal(socket.stopped, true);
    assert.equal(logins, 1);
    assert.equal(sockets.length, 2);
    b.run('exitViewer(true)');
    assert.equal(sockets[1].stopped, true);
    assert.equal(timers.pending.size, 0);
});

test('the viewer tries to log in again after a network error, and keeps the results', async () => {
    let logins = 0;
    const { b, sockets, timers } = viewerContext({
        async viewerLogin() { logins++; if (logins < 3) throw new Error('Failed to fetch'); return { ok: true, session_id: 'again' }; },
    });
    await b.run(`_enterViewer('ABC123', 'viewer-token')`);
    const [socket] = sockets;
    await socket.handlers.session_rejected({ type: 'session_rejected' });
    assert.equal(socket.stopped, true);
    assert.equal(logins, 1);
    assert.equal(b.get('results-screen').classList.contains('hidden'), false);
    assert.equal(timers.count(timer => !timer.interval && timer.ms === 3000), 1);
    await timers.fire(timer => timer.ms === 3000);
    assert.equal(logins, 2);
    assert.equal(timers.count(timer => !timer.interval && timer.ms === 6000), 1);
    await timers.fire(timer => timer.ms === 6000);
    assert.equal(logins, 3);
    assert.equal(sockets.length, 2);
    b.run('exitViewer(true)');
    assert.equal(timers.pending.size, 0);
});

test('the viewer asks for the new password when the login is refused, and stops trying when the user leaves', async () => {
    const { b, sockets, timers } = viewerContext({
        async viewerLogin() { const error = new Error('Invalid viewer password'); error.status = 401; throw error; },
    });
    await b.run(`_enterViewer('ABC123', 'viewer-token')`);
    await sockets[0].handlers.session_rejected({ type: 'session_rejected' });
    assert.equal(b.get('viewer-pw-screen').classList.contains('hidden'), false);
    assert.equal(timers.count(timer => !timer.interval && timer.ms === 3000), 0);

    const second = viewerContext({ async viewerLogin() { throw new Error('Failed to fetch'); } });
    await second.b.run(`_enterViewer('ABC123', 'viewer-token')`);
    await second.sockets[0].handlers.session_rejected({ type: 'session_rejected' });
    second.b.run('exitViewer(true)');
    assert.equal(second.timers.pending.size, 0);
});

test('the host can set the shots of a distance up to 300, and a long distance is not cut to 200', async () => {
    const saved = [];
    const { b } = hostContext({ async updateDistance(code, id, data) { saved.push(data.shots_count); return {}; } });
    b.run(`currentDistances = [{ id: 7, title: 'D', shots_count: 250, status: 'pending' }, { id: 8, title: 'E', shots_count: 300, status: 'pending' }]`);
    await b.run('changeShots(7, 1)');
    await b.run('changeShots(8, 1)');
    assert.deepEqual(saved, [251]);
});

test('the host page follows the event and distance changes of another admin device', async () => {
    let events = 0, distances = 0;
    const { b, timers } = hostContext({
        async getEvent() { events++; return { status: 'started' }; },
        async getDistances() { distances++; return []; },
    });
    const socket = hostSocket(b);
    for (let i = 0; i < 5; i++) socket.handlers.event_status({ type: 'event_status', status: 'started' });
    socket.handlers.distance_update({ type: 'distance_update', distance_id: 1, status: 'active' });
    assert.equal(timers.count(timer => !timer.interval && timer.ms === 300), 1);
    await timers.fire(timer => timer.ms === 300);
    assert.equal(events, 1);
    assert.equal(distances, 1);
});

const tied = () => ({ male_recurve: [
    { id: 1, name: 'Plain', lane_shift: '1A', total_score: 27, ten_count: 2, x_count: 0, avg_score: 9, distance_scores: [] },
    { id: 2, name: 'More tens', lane_shift: '2A', total_score: 27, ten_count: 3, x_count: 0, avg_score: 9, distance_scores: [] },
    { id: 3, name: 'Same as plain', lane_shift: '3A', total_score: 27, ten_count: 2, x_count: 0, avg_score: 9, distance_scores: [] },
    { id: 4, name: 'More X', lane_shift: '4A', total_score: 27, ten_count: 2, x_count: 1, avg_score: 9, distance_scores: [] },
] });

test('the viewer ranks equal points by 10s, then by X, and shows shared ranks', () => {
    const { b } = viewerContext();
    b.run(`eventObj = { status: 'started' }; distancesInfo = [];`);
    b.context.grouped = tied();
    b.run('renderLeaderboard(grouped)');
    const rows = [];
    const walk = element => { if (/leaderboard-row/.test(element.className)) rows.push(element); element.children.forEach(walk); };
    walk(b.get('leaderboard'));
    const read = row => [/lb-rank">(\d*)</.exec(row.innerHTML)[1], /lb-name">([^<]*)/.exec(row.innerHTML)[1].trim()];
    assert.deepEqual(rows.map(read), [['1', 'More tens'], ['2', 'More X'], ['3', 'Plain'], ['3', 'Same as plain']]);
    assert.equal(rows[2].classList.contains('top-3'), true);
});

test('the host results rank equal points by 10s, then by X, and show shared ranks', () => {
    const { b } = hostContext();
    b.context.grouped = tied();
    b.run('renderResults(grouped)');
    const html = b.get('results-container').innerHTML;
    const ranks = [...html.matchAll(/result-rank rank-(\d+)">(\d+)<\/span><\/td>\s*<td><strong>([^<]*)/g)].map(m => [m[2], m[3]]);
    assert.deepEqual(ranks, [['1', 'More tens'], ['2', 'More X'], ['3', 'Plain'], ['3', 'Same as plain']]);
});

test('the host export uses the same ranking', async () => {
    let blob;
    const { b } = hostContext({
        async getParticipants() { return tied().male_recurve.map(e => ({ id: e.id, name: e.name, lane_number: e.id, shift: 'A' })); },
        async getLeaderboard() { return tied(); },
    });
    b.context.URL = { createObjectURL: value => { blob = value; return 'blob:x'; }, revokeObjectURL() {} };
    await b.run('exportCSV()');
    const lines = (await blob.text()).replace('\uFEFF', '').trim().split('\n').slice(1);
    const rankOf = name => lines.find(line => line.includes(`"${name}"`)).split(',')[0];
    assert.deepEqual(['More tens', 'More X', 'Plain', 'Same as plain'].map(rankOf), ['1', '2', '3', '3']);
});

test('the host export uses semicolons and a decimal comma for a language with a decimal comma', async () => {
    const exportWith = async language => {
        let blob;
        const { b } = hostContext({
            async getParticipants() { return [{ id: 1, name: 'Müller; Anna', lane_number: 1, shift: 'A' }]; },
            async getLeaderboard() { return { female_recurve: [{ id: 1, name: 'Müller; Anna', total_score: 19, avg_score: 9.5, x_count: 1, ten_count: 1, distance_scores: [] }] }; },
        });
        b.context.navigator.language = language;
        b.context.URL = { createObjectURL: value => { blob = value; return 'blob:x'; }, revokeObjectURL() {} };
        await b.run('exportCSV()');
        return (await blob.text()).replace('\uFEFF', '').trim().split('\n');
    };
    const german = await exportWith('de-DE');
    assert.match(german[0], /^Rank;Name;Lane;Shift;.*;Total;Avg;X;10$/);
    assert.equal(german[1], '1;"Müller; Anna";1;"A";"";"";"";"";"";19;9,50;1;1');
    const english = await exportWith('en-US');
    assert.match(english[0], /^Rank,Name,Lane,Shift,.*,Total,Avg,X,10$/);
    assert.equal(english[1], '1,"Müller; Anna",1,"A","","","","","",19,9.50,1,1');
});

test('the host sees the lane password next to the lane, and only for lanes that have one', () => {
    const { b } = hostContext();
    b.run(`currentEventData = { status: 'created' };`);
    b.context.people = [{ id: 1, name: 'Anna', lane_number: 1, shift: 'A' }];
    b.run('renderParticipants(people, [1, 3], { 1: "ABC123" })');
    const html = b.get('participants-container').innerHTML;
    const lane1 = html.slice(html.indexOf('Lane 1'), html.indexOf('Lane 3'));
    const lane3 = html.slice(html.indexOf('Lane 3'));
    assert.match(lane1, /class="lane-password"[^>]*>ABC123</);
    assert.match(lane1, /class="lane-password" tabindex="0"/, 'a touch screen can focus the blurred password');
    assert.doesNotMatch(lane3, /lane-password/);
    b.run('renderParticipants(people, [1], undefined)');
    assert.doesNotMatch(b.get('participants-container').innerHTML, /lane-password/);
});

test('the host page text for a lane password cannot run code', () => {
    const { b } = hostContext();
    b.run(`currentEventData = { status: 'created' };`);
    b.context.people = [{ id: 1, name: 'Anna', lane_number: 1, shift: 'A' }];
    b.run('renderParticipants(people, [1], { 1: "<img src=x onerror=alert(1)>" })');
    assert.doesNotMatch(b.get('participants-container').innerHTML, /<img/);
});

test('the host loads the lane passwords with the lanes', async () => {
    const { b } = hostContext({
        async getParticipants() { return [{ id: 1, name: 'Anna', lane_number: 2, shift: 'A' }]; },
        async listLaneSessions() { return { lanes: [2], passwords: { 2: 'ZXCV12' } }; },
    });
    await b.run('loadParticipants()');
    assert.match(b.get('participants-container').innerHTML, /class="lane-password"[^>]*>ZXCV12</);
});

// Run each action that the host templates write, the way the browser would.
function templateActions(html) {
    const found = [];
    for (const tag of html.matchAll(/<(button|input|span|div)\b[^>]*>/g)) {
        const text = tag[0];
        const data = Object.fromEntries([...text.matchAll(/data-([a-z-]+)="([^"]*)"/g)].map(match => [match[1], match[2].replace(/&quot;/g, '"')]));
        for (const kind of ['click', 'dblclick', 'blur', 'enter', 'change', 'submit', 'backdrop']) if (data[kind]) found.push({ kind, name: data[kind], data });
    }
    return found;
}

test('every action that the host templates write runs without an error', async () => {
    const errors = [];
    const { b } = hostContext({
        async getParticipants() { return [{ id: 1, name: 'Anna', lane_number: 1, shift: 'A' }]; },
        async updateDistance() { return {}; },
        async deleteDistance() { return {}; },
        async deleteParticipant() { return {}; },
        async resetLaneSession() { return {}; },
    });
    b.context.console.error = (...args) => errors.push(args);
    b.context.confirm = () => true;
    b.run(`currentEventData = { status: 'started' };
        currentDistances = [
            { id: 1, title: 'Pending', status: 'pending', shots_count: 6 },
            { id: 2, title: 'Active', status: 'active', shots_count: 6 },
            { id: 3, title: 'Other', status: 'pending', shots_count: 6 },
        ];
        renderDistances();`);
    const distances = templateActions(b.get('distances-list').innerHTML);
    b.run(`currentEventData = { status: 'created' }; renderParticipants([{ id: 1, name: 'Anna', lane_number: 1, shift: 'A' }], [1], { 1: 'ABC123' });`);
    const people = templateActions(b.get('participants-container').innerHTML);
    const all = [...distances, ...people];
    assert.ok(all.length >= 10, 'The templates write actions');
    assert.deepEqual([...new Set(all.map(item => item.kind))].sort(), ['blur', 'click', 'dblclick', 'enter']);
    for (const { name, data } of all) {
        let blurred = false;
        const element = { dataset: { args: data.args }, value: 'New title', blur() { blurred = true; } };
        b.context.__element = element;
        b.run(`_runAction(${JSON.stringify(name)}, __element, { target: __element })`);
        if (name === 'blurElement') assert.equal(blurred, true, 'Enter takes the focus away');
    }
    await tick();
    assert.deepEqual(errors, []);
});

test('the viewer shows the real reason when the password check does not run', async () => {
    const reasons = [
        [401, 'Invalid viewer password', /Invalid password/],
        [429, 'Too many failed login attempts. Try again later. Wait 15 minutes.', /Wait 15 minutes/],
        [0, 'The request timed out. Try again.', /timed out/],
    ];
    for (const [status, message, expected] of reasons) {
        const { b } = viewerContext({ async viewerLogin() { const error = new Error(message); error.status = status; throw error; } });
        b.run(`_pendingCode = 'ABC123'`);
        await b.run('submitViewerPassword()');
        assert.match(b.get('viewer-pw-error').textContent, expected, String(status));
        assert.equal(b.get('viewer-pw-error').classList.contains('hidden'), false);
    }
});

test('the lane password has a double click action with the password as its argument', () => {
    const { b } = hostContext();
    b.run(`currentEventData = { status: 'created' };`);
    b.context.people = [{ id: 1, name: 'Anna', lane_number: 1, shift: 'A' }];
    b.run('renderParticipants(people, [1], { 1: "ABC123" })');
    const tag = /<span class="lane-password"[^>]*>/.exec(b.get('participants-container').innerHTML)[0];
    assert.match(tag, /data-dblclick="copyLanePassword"/);
    assert.match(tag, /title="Double-click to copy"/);
    const args = /data-args="([^"]*)"/.exec(tag)[1].replace(/&quot;/g, '"');
    assert.deepEqual(JSON.parse(args), ['ABC123']);
});

function clipboardContext({ clipboard = true, execCommand = true } = {}) {
    const { b, timers } = hostContext();
    const copied = [];
    b.context.window.isSecureContext = clipboard;
    b.context.navigator = clipboard ? { clipboard: { writeText: async text => { copied.push(text); } } } : {};
    b.context.document.execCommand = command => { copied.push(`exec:${command}`); return execCommand; };
    return { b, timers, copied };
}

test('a double click copies the lane password and shows that it was copied', async () => {
    const { b, timers, copied } = clipboardContext();
    const element = { textContent: 'ABC123' };
    b.context.__el = element;
    b.run('copyLanePassword("ABC123", __el)');
    await tick();
    assert.deepEqual(copied, ['ABC123']);
    assert.equal(element.textContent, '✓ Copied');
    await timers.fire(timer => timer.ms === 1500);
    assert.equal(element.textContent, 'ABC123');
});

test('the lane password is copied without the clipboard interface too', async () => {
    const { b, timers, copied } = clipboardContext({ clipboard: false });
    const element = { textContent: 'XYZ789' };
    b.context.__el = element;
    b.run('copyLanePassword("XYZ789", __el)');
    await tick();
    assert.deepEqual(copied, ['exec:copy']);
    assert.equal(element.textContent, '✓ Copied');
    await timers.fire(timer => timer.ms === 1500);
    assert.equal(element.textContent, 'XYZ789');
});

test('a failed copy tells the user to copy by hand and keeps the password on screen', async () => {
    const { b } = clipboardContext({ clipboard: false, execCommand: false });
    const element = { textContent: 'XYZ789' };
    b.context.__el = element;
    b.run('copyLanePassword("XYZ789", __el)');
    await tick();
    assert.equal(element.textContent, 'XYZ789');
    assert.match(b.alerts.at(-1), /copy it by hand/i);
});

test('two quick double clicks do not leave the label wrong', async () => {
    const { b, timers } = clipboardContext();
    const element = { textContent: 'ABC123' };
    b.context.__el = element;
    b.run('copyLanePassword("ABC123", __el)');
    await tick();
    b.run('copyLanePassword("ABC123", __el)');
    await tick();
    await timers.fire(timer => timer.ms === 1500);
    assert.equal(element.textContent, 'ABC123');
});

// ── The switch for the automatic scroll of the viewer page ──────────────────
function scrollContext(overrides = {}) {
    const ctx = viewerContext(overrides);
    const scrolls = [];
    ctx.b.context.window.scrollY = 0;
    ctx.b.context.window.scrollTo = (x, y) => { scrolls.push(y); ctx.b.context.window.scrollY = y; };
    ctx.b.context.document.documentElement.scrollHeight = 5000;
    ctx.b.context.window.innerHeight = 1000;
    return { ...ctx, scrolls, scrollTimers: () => ctx.timers.count(timer => timer.interval && timer.ms < 100) };
}
const switchState = b => [b.get('autoscroll-toggle').getAttribute?.('aria-checked') ?? b.get('autoscroll-toggle').attributes?.['aria-checked'], b.get('autoscroll-toggle').classList.contains('is-on')];

test('the viewer page scrolls by itself at the start, and the switch shows it', async () => {
    const { b, timers, scrolls, scrollTimers } = scrollContext();
    await b.run(`_enterViewer('ABC123', 'token')`);
    assert.equal(scrollTimers(), 1);
    assert.deepEqual(switchState(b), ['true', true]);
    await timers.fire(timer => timer.interval && timer.ms < 100);
    assert.ok(scrolls.length >= 1 && scrolls[0] > 0);
});

test('the switch turns the automatic scroll off, so that the user can scroll by hand', async () => {
    const { b, timers, scrolls, scrollTimers } = scrollContext();
    await b.run(`_enterViewer('ABC123', 'token')`);
    b.run('toggleAutoScroll()');
    assert.equal(scrollTimers(), 0);
    assert.deepEqual(switchState(b), ['false', false]);
    assert.equal(b.values.has('viewer_autoscroll'), false, 'the screen does not save the choice');
    const before = scrolls.length;
    b.context.window.scrollY = 1234; // The user scrolls to a position.
    await timers.fire(timer => timer.interval && timer.ms < 100);
    assert.equal(scrolls.length, before, 'The page does not move the scroll position');
    assert.equal(b.context.window.scrollY, 1234);
});

test('the switch turns the scroll on again, and it continues from the position of the user', async () => {
    const { b, timers, scrolls, scrollTimers } = scrollContext();
    await b.run(`_enterViewer('ABC123', 'token')`);
    b.run('toggleAutoScroll()');
    b.context.window.scrollY = 1200;
    b.run('toggleAutoScroll()');
    assert.equal(scrollTimers(), 1);
    assert.deepEqual(switchState(b), ['true', true]);
    await timers.fire(timer => timer.interval && timer.ms < 100);
    assert.ok(Math.abs(scrolls.at(-1) - 1200.5) < 1, `The scroll continued at ${scrolls.at(-1)}`);
});

test('quick switching never leaves two scroll timers', async () => {
    const { b, scrollTimers } = scrollContext();
    await b.run(`_enterViewer('ABC123', 'token')`);
    for (let i = 0; i < 7; i++) b.run('toggleAutoScroll()');
    assert.equal(scrollTimers(), 0);
    b.run('toggleAutoScroll()');
    assert.equal(scrollTimers(), 1);
});

test('a page of an event with the auto-scroll setting off does not scroll, and the switch shows it', async () => {
    const { b, scrolls, scrollTimers, timers } = scrollContext({
        async getEvent() { return { status: 'created', viewer_autoscroll: false, viewer_epoch: 0 }; },
    });
    await b.run(`_enterViewer('ABC123', 'token')`);
    assert.equal(scrollTimers(), 0);
    assert.deepEqual(switchState(b), ['false', false]);
    await timers.fire(timer => timer.interval && timer.ms < 100);
    assert.deepEqual(scrolls, []);
});

test('a change of the auto-scroll setting in the admin applies at once and replaces the choice on the screen', async () => {
    let autoscroll = true;
    const { b, scrollTimers } = scrollContext({
        async getEvent() { return { status: 'created', viewer_autoscroll: autoscroll, viewer_epoch: 0 }; },
    });
    await b.run(`_enterViewer('ABC123', 'token')`);
    assert.equal(scrollTimers(), 1);
    autoscroll = false;
    await b.run('_loadAndRender()');
    assert.equal(scrollTimers(), 0);
    assert.deepEqual(switchState(b), ['false', false]);
    b.run('toggleAutoScroll()'); // A person on the screen turns the scroll on.
    assert.equal(scrollTimers(), 1);
    await b.run('_loadAndRender()'); // The setting did not change. The choice stays.
    assert.equal(scrollTimers(), 1);
    autoscroll = true;
    await b.run('_loadAndRender()');
    autoscroll = false;
    await b.run('_loadAndRender()'); // The admin turns it off again. The admin wins.
    assert.equal(scrollTimers(), 0);
    assert.deepEqual(switchState(b), ['false', false]);
});

test('the switch works without a login, and it starts no scroll', () => {
    const { b, scrollTimers } = scrollContext();
    b.run('toggleAutoScroll()');
    assert.deepEqual(switchState(b), ['false', false]);
    b.run('toggleAutoScroll()');
    assert.deepEqual(switchState(b), ['true', true]);
    assert.equal(scrollTimers(), 0);
});

test('the viewer page has the switch with the right attributes', () => {
    const fs = require('node:fs');
    const html = fs.readFileSync(require('node:path').join(__dirname, '../viewer.html'), 'utf8');
    const tag = /<button[^>]*id="autoscroll-toggle"[^>]*>/.exec(html)?.[0];
    assert.ok(tag, 'the page has the switch');
    assert.match(tag, /role="switch"/);
    assert.match(tag, /aria-checked="true"/);
    assert.match(tag, /data-click="toggleAutoScroll"/);
    assert.ok(html.indexOf('id="autoscroll-toggle"') > html.indexOf('id="results-screen"'), 'the switch is on the leaderboard screen');
    // The Exit button and the switch are in the area of the hidden controls.
    const controls = /<div class="viewer-controls"[^>]*>([\s\S]*?)<\/div>/.exec(html)?.[1] ?? '';
    assert.match(controls, /data-click="exitViewer"/);
    assert.match(controls, /id="autoscroll-toggle"/);
    const css = fs.readFileSync(require('node:path').join(__dirname, '../css/viewer.css'), 'utf8');
    assert.match(css, /\.viewer-controls \.viewer-exit-btn,\s*\.viewer-controls \.viewer-scroll-switch \{[^}]*opacity: 0;[^}]*pointer-events: none;/);
    assert.match(css, /\.viewer-controls:hover \.viewer-exit-btn/);
});

// A double tap on "Enter" starts two entries at the same time.
test('viewer entering twice at the same time keeps one live socket and one refresh timer', async () => {
    const gate = deferred();
    const { b, sockets, timers } = viewerContext({
        async getEvent() { await gate.promise; return { status: 'created' }; },
    });
    const first = b.run(`_enterViewer('ABC123', 'token')`);
    const second = b.run(`_enterViewer('ABC123', 'token')`);
    gate.resolve();
    await Promise.all([first, second]);
    assert.equal(sockets.filter(socket => !socket.stopped).length, 1);
    assert.equal(timers.count(timer => timer.interval && timer.ms === 2 * 60 * 1000), 1);
    b.run('exitViewer(true)');
    assert.equal(sockets.filter(socket => !socket.stopped).length, 0);
    assert.equal(timers.pending.size, 0);
});

// A second tap during the "Copied" message must not keep the message on the badge.
test('a fast second tap on the event code badge shows the code again after the message', async () => {
    const { b, timers } = hostContext();
    b.get('event-code-display').textContent = 'Code: HOST01';
    b.run(`copyToClipboard('HOST01', 'event-code-display', 'Code copied!')`);
    b.run(`copyToClipboard('HOST01', 'event-code-display', 'Code copied!')`);
    assert.equal(b.get('event-code-display').textContent, '✓ Code copied!');
    await timers.fire();
    assert.equal(b.get('event-code-display').textContent, 'Code: HOST01');
});

test('a fast second click on a copy link button shows the label again after the message', async () => {
    const { b, timers } = hostContext();
    b.context.window.location.href = 'https://scores.example/host.html';
    b.get('btn-copy-viewer').textContent = 'Copy viewer link';
    b.run(`copyLink('viewer')`);
    b.run(`copyLink('viewer')`);
    assert.equal(b.get('btn-copy-viewer').textContent, '✓ Copied!');
    await timers.fire();
    assert.equal(b.get('btn-copy-viewer').textContent, 'Copy viewer link');
    assert.equal(b.get('btn-copy-viewer').classList.contains('copied'), false);
});

// ── The end of the viewer sessions and a deleted event ──────────────────────
// The saved data of a viewer screen, and whether the screen shows the code entry.
const viewerSaved = b => ({
    code: b.storage.getEventCode('viewer'),
    session: b.storage.getViewerSession(),
    epoch: b.storage.getViewerEpoch('ABC123'),
    codeScreen: !b.get('code-screen').classList.contains('hidden'),
});
const httpError = (status, message) => Object.assign(new Error(message), { status });

test('a manual entry saves the epoch of the event', async () => {
    const { b } = viewerContext({ async getEvent() { return { status: 'created', viewer_epoch: 4 }; } });
    b.get('code-input').value = 'abc123';
    await b.run('viewerEnter()');
    assert.deepEqual(viewerSaved(b), { code: 'ABC123', session: 'viewer-token', epoch: 4, codeScreen: false });
    b.run('exitViewer(true)');
});

test('the viewer exits and forgets the event when the host ends the viewer sessions', async () => {
    let epoch = 0;
    const { b, sockets, timers } = viewerContext({ async getEvent() { return { status: 'created', viewer_epoch: epoch }; } });
    b.get('code-input').value = 'ABC123';
    await b.run('viewerEnter()');
    const [socket] = sockets;
    epoch = 1;
    await socket.handlers.viewer_sessions_ended({ type: 'viewer_sessions_ended', viewer_epoch: 1 });
    assert.deepEqual(viewerSaved(b), { code: null, session: null, epoch: null, codeScreen: true });
    assert.equal(b.get('code-input').value, '');
    assert.equal(socket.stopped, true);
    assert.equal(timers.pending.size, 0);
});

test('a viewer that was offline when the host ended the sessions exits at the next refresh', async () => {
    let epoch = 2;
    const { b, timers } = viewerContext({ async getEvent() { return { status: 'created', viewer_epoch: epoch }; } });
    b.get('code-input').value = 'ABC123';
    await b.run('viewerEnter()');
    epoch = 3;
    await timers.fire(timer => timer.interval && timer.ms === 2 * 60 * 1000);
    assert.deepEqual(viewerSaved(b), { code: null, session: null, epoch: null, codeScreen: true });
    assert.equal(timers.pending.size, 0);
});

test('the viewer does not log in again after the host ended the sessions', async () => {
    let epoch = 0, logins = 0;
    const { b, sockets } = viewerContext({
        async getEvent() { return { status: 'created', viewer_epoch: epoch }; },
        async viewerLogin() { logins++; return { ok: true, session_id: 'again' }; },
    });
    b.get('code-input').value = 'ABC123';
    await b.run('viewerEnter()');
    assert.equal(logins, 1);
    epoch = 1;
    // The server closed the socket of the ended session. Without a viewer password, a login would work.
    await sockets[0].handlers.session_rejected({ type: 'session_rejected' });
    assert.equal(logins, 1);
    assert.deepEqual(viewerSaved(b), { code: null, session: null, epoch: null, codeScreen: true });
});

test('the viewer exits and forgets the event when the server deleted it', async () => {
    let gone = false;
    const { b, timers } = viewerContext({
        async getEvent() { if (gone) throw httpError(404, 'Event not found'); return { status: 'created', viewer_epoch: 0 }; },
    });
    b.get('code-input').value = 'ABC123';
    await b.run('viewerEnter()');
    gone = true;
    await b.run('_loadAndRender()');
    assert.deepEqual(viewerSaved(b), { code: null, session: null, epoch: null, codeScreen: true });
    assert.equal(timers.pending.size, 0);
});

test('the viewer exits when the event is deleted while it logs in again', async () => {
    let gone = false;
    const { b, sockets, timers } = viewerContext({
        async getEvent() { if (gone) throw httpError(404, 'Event not found'); return { status: 'created', viewer_epoch: 0 }; },
    });
    b.get('code-input').value = 'ABC123';
    await b.run('viewerEnter()');
    gone = true;
    await sockets[0].handlers.session_rejected({ type: 'session_rejected' });
    assert.deepEqual(viewerSaved(b), { code: null, session: null, epoch: null, codeScreen: true });
    assert.equal(timers.pending.size, 0);
});

for (const [name, error] of [
    ['a network error', new Error('Failed to fetch')],
    ['a timeout', httpError(0, 'The request timed out. Try again.')],
    ['a server error', httpError(503, 'Request failed (503).')],
    ['a 404 without the event message (for example, a proxy page)', httpError(404, 'Not Found')],
]) {
    test(`the viewer keeps its saved data after ${name}`, async () => {
        let fail = false;
        const { b, timers } = viewerContext({
            async getEvent() { if (fail) throw error; return { status: 'created', viewer_epoch: 0 }; },
        });
        b.get('code-input').value = 'ABC123';
        await b.run('viewerEnter()');
        fail = true;
        await b.run('_loadAndRender()');
        assert.deepEqual(viewerSaved(b), { code: 'ABC123', session: 'viewer-token', epoch: 0, codeScreen: false });
        assert.equal(timers.count(timer => timer.ms === 15000), 1);
        b.run('exitViewer(true)');
    });
}

test('a screen that opens again with a saved code tries again after a network error, without an alert', async () => {
    let down = true, events = 0;
    const { b, timers } = viewerContext({
        async getEvent() { events++; if (down) throw new Error('Failed to fetch'); return { status: 'created', viewer_epoch: 0 }; },
    });
    b.storage.saveEventCode('ABC123', 'viewer');
    b.storage.saveViewerSession('viewer-token');
    b.storage.saveViewerEpoch('ABC123', 0);
    b.get('code-input').value = 'ABC123';
    await b.run('viewerEnter({ auto: true })');
    assert.deepEqual(b.alerts, []);
    assert.equal(timers.count(timer => !timer.interval && timer.ms === 10000), 1);
    assert.deepEqual(viewerSaved(b), { code: 'ABC123', session: 'viewer-token', epoch: 0, codeScreen: true });
    down = false;
    await timers.fire(timer => !timer.interval && timer.ms === 10000);
    assert.equal(events, 3); // the failed try, the entry, and the first load
    assert.equal(b.get('results-screen').classList.contains('hidden'), false);
    b.run('exitViewer(true)');
});

test('the retry of a saved code stops when the user leaves', async () => {
    let events = 0;
    const { b, timers } = viewerContext({ async getEvent() { events++; throw new Error('Failed to fetch'); } });
    b.storage.saveEventCode('ABC123', 'viewer');
    b.get('code-input').value = 'ABC123';
    await b.run('viewerEnter({ auto: true })');
    b.run('exitViewer(true)');
    await timers.fire();
    assert.equal(events, 1);
    assert.equal(timers.pending.size, 0);
});

test('a screen that opens again forgets a saved code of a deleted event, without an alert', async () => {
    const { b } = viewerContext({ async getEvent() { throw httpError(404, 'Event not found'); } });
    b.storage.saveEventCode('ABC123', 'viewer');
    b.storage.saveViewerSession('viewer-token');
    b.storage.saveViewerEpoch('ABC123', 0);
    b.get('code-input').value = 'ABC123';
    await b.run('viewerEnter({ auto: true })');
    assert.deepEqual(b.alerts, []);
    assert.deepEqual(viewerSaved(b), { code: null, session: null, epoch: null, codeScreen: true });
});

test('a screen that was off when the host ended the sessions forgets the code when it opens again', async () => {
    let logins = 0;
    const { b } = viewerContext({
        async getEvent() { return { status: 'created', viewer_epoch: 5 }; },
        async viewerLogin() { logins++; return { ok: true, session_id: 'new' }; },
    });
    b.storage.saveEventCode('ABC123', 'viewer');
    b.storage.saveViewerSession('viewer-token');
    b.storage.saveViewerEpoch('ABC123', 4);
    b.get('code-input').value = 'ABC123';
    await b.run('viewerEnter({ auto: true })');
    assert.equal(logins, 0);
    assert.deepEqual(viewerSaved(b), { code: null, session: null, epoch: null, codeScreen: true });
});

test('a screen of an older version without a saved epoch takes the epoch of the event', async () => {
    const { b } = viewerContext({ async getEvent() { return { status: 'created', viewer_epoch: 7 }; } });
    b.storage.saveEventCode('ABC123', 'viewer');
    b.storage.saveViewerSession('viewer-token');
    b.get('code-input').value = 'ABC123';
    await b.run('viewerEnter({ auto: true })');
    assert.deepEqual(viewerSaved(b), { code: 'ABC123', session: 'viewer-token', epoch: 7, codeScreen: false });
    b.run('exitViewer(true)');
});

test('the host ends all viewer sessions from the settings after a confirmation', async () => {
    let ended = 0;
    const { b } = hostContext({ async endViewerSessions() { ended++; return { ended: 2 }; } });
    b.context.confirm = () => false;
    await b.run('endViewerSessions()');
    assert.equal(ended, 0);
    b.context.confirm = () => true;
    await b.run('endViewerSessions()');
    assert.equal(ended, 1);
    assert.match(b.alerts.at(-1), /Viewer sessions ended: 2/);
});

test('the host settings show and save the auto-scroll setting of the viewer screens', async () => {
    const saved = [];
    const { b } = hostContext({
        async getProperties() { return { viewer_password_configured: false, client_allow_add_participant: true, lane_count: 28, viewer_autoscroll: false }; },
        async updateProperties(code, update) { saved.push(JSON.parse(JSON.stringify(update))); return {}; },
    });
    await b.run('openSettingsModal()');
    assert.equal(b.get('setting-viewer-autoscroll').checked, false);
    // A save without a change does not send the value. It cannot undo the change of a different admin device.
    await b.run('saveSettings()');
    assert.equal('viewer_autoscroll' in saved.at(-1), false);
    b.get('setting-viewer-autoscroll').checked = true;
    await b.run('saveSettings()');
    assert.equal(saved.at(-1).viewer_autoscroll, true);
    await b.run('saveSettings()');
    assert.equal('viewer_autoscroll' in saved.at(-1), false, 'the saved value is the new start value');
});

// ── Code review fixes ────────────────────────────────────────────────────────
for (const [name, login] of [
    ['a password prompt that the user leaves', async () => { throw httpError(401, 'Invalid viewer password'); }],
    ['a network error at the login', async () => { throw new Error('Failed to fetch'); }],
]) {
    test(`a manual entry of a different event does not change the saved entry after ${name}`, async () => {
        const { b } = viewerContext({
            async getEvent(code) { return { status: 'created', viewer_epoch: code === 'BBB222' ? 0 : 3 }; },
            viewerLogin: login,
        });
        b.storage.saveEventCode('AAA111', 'viewer');
        b.storage.saveViewerSession('session-a');
        b.storage.saveViewerEpoch('AAA111', 3);
        b.get('code-input').value = 'BBB222';
        await b.run('viewerEnter()');
        assert.equal(b.storage.getViewerEpoch('AAA111'), 3);
        assert.equal(b.storage.getViewerEpoch('BBB222'), null);
        assert.equal(b.storage.getEventCode('viewer'), 'AAA111');
    });
}

test('a password entry after a manual entry saves the epoch of the new event', async () => {
    let password = null;
    const { b } = viewerContext({
        async getEvent() { return { status: 'created', viewer_epoch: 6 }; },
        async viewerLogin(code, pw) { if (!pw) throw httpError(401, 'Invalid viewer password'); password = pw; return { ok: true, session_id: 'with-password' }; },
    });
    b.storage.saveViewerEpoch('ABC123', 1);
    b.get('code-input').value = 'ABC123';
    await b.run('viewerEnter()');
    assert.equal(b.storage.getViewerEpoch('ABC123'), 1, 'nothing changes before the login');
    b.get('viewer-pw-input').value = 'viewer-password-1';
    await b.run('submitViewerPassword()');
    assert.equal(password, 'viewer-password-1');
    assert.deepEqual(viewerSaved(b), { code: 'ABC123', session: 'with-password', epoch: 6, codeScreen: false });
    b.run('exitViewer(true)');
});

test('a login again after a session change keeps the saved epoch', async () => {
    let epoch = 2;
    const { b, sockets } = viewerContext({ async getEvent() { return { status: 'created', viewer_epoch: epoch }; } });
    b.get('code-input').value = 'ABC123';
    await b.run('viewerEnter()');
    await sockets[0].handlers.session_rejected({ type: 'session_rejected' });
    assert.equal(b.storage.getViewerEpoch('ABC123'), 2);
    epoch = 3;
    await b.run('_loadAndRender()');
    assert.equal(viewerSaved(b).codeScreen, true, 'the old epoch still makes the screen exit');
});

test('the page opens a saved code also when the saved session is missing', async () => {
    const { b } = viewerContext({ async getEvent() { return { status: 'created', viewer_epoch: 0 }; } });
    b.storage.saveEventCode('ABC123', 'viewer');
    b.storage.saveViewerEpoch('ABC123', 0);
    for (const fn of b.windowListeners.DOMContentLoaded ?? []) fn();
    await tick();
    await tick();
    assert.deepEqual(viewerSaved(b), { code: 'ABC123', session: 'viewer-token', epoch: 0, codeScreen: false });
    b.run('exitViewer(true)');
});

for (const [name, error, retries] of [
    ['a 429', httpError(429, 'Too many requests.'), true],
    ['a 422', httpError(422, 'Invalid event code'), false],
    ['a 403', httpError(403, 'Forbidden'), false],
]) {
    test(`an automatic entry ${retries ? 'tries again' : 'stops and shows the error'} after ${name}`, async () => {
        const { b, timers } = viewerContext({ async getEvent() { throw error; } });
        b.storage.saveEventCode('ABC123', 'viewer');
        b.get('code-input').value = 'ABC123';
        await b.run('viewerEnter({ auto: true })');
        assert.equal(timers.count(timer => !timer.interval && timer.ms === 10000), retries ? 1 : 0);
        assert.equal(b.alerts.length, retries ? 0 : 1);
        assert.equal(b.storage.getEventCode('viewer'), 'ABC123');
        b.run('exitViewer(true)');
    });
}

test('a tap in the corner shows the hidden controls for 5 seconds', async () => {
    const { b, timers } = viewerContext();
    const area = b.get('viewer-controls-area');
    b.run('showViewerControls')(area);
    assert.equal(area.classList.contains('is-shown'), true);
    b.run('showViewerControls')(area); // A second tap starts the 5 seconds again.
    assert.equal(timers.count(timer => !timer.interval && timer.ms === 5000), 1);
    await timers.fire(timer => timer.ms === 5000);
    assert.equal(area.classList.contains('is-shown'), false);
    const fs = require('node:fs');
    const html = fs.readFileSync(require('node:path').join(__dirname, '../viewer.html'), 'utf8');
    assert.match(html, /<div class="viewer-controls" data-click="showViewerControls">/);
    const css = fs.readFileSync(require('node:path').join(__dirname, '../css/viewer.css'), 'utf8');
    assert.match(css, /\.viewer-controls\.is-shown \.viewer-exit-btn/);
});

test('two windows of one browser with two events do not make each other exit', async () => {
    let epoch = 1;
    const { b } = viewerContext({ async getEvent() { return { status: 'created', viewer_epoch: epoch }; } });
    b.get('code-input').value = 'ABC123';
    await b.run('viewerEnter()');
    // A second window enters a different event (epoch 0). It shares localStorage.
    b.storage.saveEventCode('XYZ999', 'viewer');
    b.storage.saveViewerSession('session-xyz');
    b.storage.saveViewerEpoch('XYZ999', 0);
    await b.run('_loadAndRender()');
    assert.equal(b.get('results-screen').classList.contains('hidden'), false, 'this window stays');
    // The host of ABC123 ends its viewer sessions. This window exits. The data of the other window stays.
    epoch = 2;
    await b.run('_loadAndRender()');
    assert.equal(b.get('code-screen').classList.contains('hidden'), false);
    assert.equal(b.storage.getEventCode('viewer'), 'XYZ999');
    assert.equal(b.storage.getViewerSession(), 'session-xyz');
    assert.equal(b.storage.getViewerEpoch('XYZ999'), 0);
    assert.equal(b.storage.getViewerEpoch('ABC123'), null);
});

test('the saved epochs ignore damaged data', () => {
    const { b } = viewerContext();
    b.values.set('viewer_epochs', '{broken');
    assert.equal(b.storage.getViewerEpoch('ABC123'), null);
    b.values.set('viewer_epochs', JSON.stringify({ ABC123: -1, XYZ999: 'x' }));
    assert.equal(b.storage.getViewerEpoch('ABC123'), null);
    assert.equal(b.storage.getViewerEpoch('XYZ999'), null);
    assert.equal(b.storage.getViewerEpoch('toString'), null);
    b.storage.saveViewerEpoch('ABC123', 2);
    assert.equal(b.storage.getViewerEpoch('ABC123'), 2);
});

test('the "Start" and "Finish" buttons follow the status of each event that opens on the page', async () => {
    let status = 'started';
    const { b } = hostContext({ async getEvent() { return { status }; } });
    const hidden = () => ['start-btn', 'finish-btn'].map(id => b.get(id).classList.contains('hidden'));
    await b.run('loadEventData()');
    assert.deepEqual(hidden(), [true, false]);
    status = 'created';
    await b.run('loadEventData()');
    assert.deepEqual(hidden(), [false, true]);
    status = 'finished';
    await b.run('loadEventData()');
    assert.deepEqual(hidden(), [true, true]);
});

const boardOf = name => ({ male_recurve: [{ id: 1, name, lane_shift: '1A', total_score: 9, ten_count: 0, x_count: 0, avg_score: 9, distance_scores: [] }] });
const shownText = element => [element.textContent, element.innerHTML, ...element.children.map(shownText)].join(' ');

test('an older answer cannot replace a newer leaderboard on the viewer screen', async () => {
    const holds = [deferred(), deferred()];
    let call = 0;
    const { b } = viewerContext({
        async getEvent() { return { status: 'started' }; },
        async getLeaderboard() { const mine = call++; await holds[mine].promise; return boardOf(mine ? 'Newer' : 'Older'); },
    });
    b.run(`currentCode = 'ABC123'`);
    const older = b.run('_loadAndRender()');
    await tick();
    const newer = b.run('_loadAndRender()');
    await tick();
    holds[1].resolve(); await newer;
    holds[0].resolve(); await older;
    assert.match(shownText(b.get('leaderboard')), /Newer/);
    assert.doesNotMatch(shownText(b.get('leaderboard')), /Older/);
});

test('the viewer screen shows an answer also when a newer load is on its way', async () => {
    const hold = deferred();
    let call = 0;
    const { b } = viewerContext({
        async getEvent() { return { status: 'started' }; },
        async getLeaderboard() { if (call++) await hold.promise; return boardOf('First'); },
    });
    b.run(`currentCode = 'ABC123'`);
    const first = b.run('_loadAndRender()');
    const second = b.run('_loadAndRender()');
    await first;
    assert.match(shownText(b.get('leaderboard')), /First/);
    hold.resolve(); await second;
});

test('the host results show a group with a special key, scored or not', async () => {
    const entry = { id: 1, name: 'Scored', lane_shift: '1A', total_score: 9, ten_count: 0, x_count: 0, avg_score: 9, distance_scores: [] };
    const special = { gender: '_', shooting_type: 'proto__', shift: 'A', lane_number: 1 };
    for (const board of [{}, JSON.parse(`{"__proto__":[${JSON.stringify(entry)}]}`)]) {
        const { b } = hostContext({
            async getLeaderboard() { return board; },
            async getParticipants() { return [{ id: 1, name: 'Scored', ...special }, { id: 2, name: 'Unscored', ...special }]; },
        });
        b.get('filter-gender').value = b.get('filter-type').value = '';
        await b.run('loadResults()');
        assert.match(b.get('results-container').innerHTML, /Scored/);
        assert.match(b.get('results-container').innerHTML, /Unscored/);
    }
});

test('a reload of the distances keeps the title that the user types', () => {
    const { b } = hostContext();
    const field = value => Object.assign(b.document.createElement('input'), {
        className: 'dist-title-input', dataset: { distId: '5' }, value, defaultValue: 'Old', selectionStart: 2, selectionEnd: 3,
        removed: [], removeAttribute(name) { this.removed.push(name); },
        focus() { this.focused = true; }, setSelectionRange(...range) { this.range = range; },
    });
    for (const [typed, expected] of [['New ti', 'New ti'], ['Old', 'From server']]) {
        const before = field(typed), after = field('From server');
        b.document.activeElement = before;
        b.document.querySelector = selector => (selector === '.dist-title-input[data-dist-id="5"]' ? after : null);
        b.run(`currentDistances = [{ id: 5, title: 'From server', status: 'pending', shots_count: 3 }]; renderDistances();`);
        assert.deepEqual(before.removed, ['data-blur']);
        assert.equal(after.value, expected);
        assert.equal(after.focused, true);
        assert.deepEqual(after.range, [2, 3]);
    }
});

test('a reload during quick clicks on the shot count shows and keeps the last count', async () => {
    const hold = deferred();
    const sent = [];
    const { b } = hostContext({
        async getDistances() { return [{ id: 5, title: 'A', status: 'pending', shots_count: 3 }]; },
        async updateDistance(code, id, data) { sent.push(data.shots_count); await hold.promise; },
    });
    await b.run('loadDistances()');
    const first = b.run('changeShots(5, 1)');
    await b.run('loadDistances()');
    assert.match(b.get('distances-list').innerHTML, /id="shots-val-5">4</);
    hold.resolve(); await first;
    await b.run('changeShots(5, 1)');
    assert.deepEqual(sent, [4, 5]);
});

// ── Small screens and texts of the host page ────────────────────────────────
test('a group without a gender and a bow type has a title', () => {
    const { b: host } = hostContext();
    assert.equal(host.run(`formatGroupTitle(['unknown', 'unknown'])`), 'UNSPECIFIED');
    assert.equal(host.run(`formatGroupTitle(['male', 'unknown'])`), 'MEN');
    const { b: viewer } = viewerContext();
    assert.equal(viewer.run(`_formatGroupTitle(['unknown', 'unknown'])`), 'UNSPECIFIED');
    assert.equal(viewer.run(`_formatGroupTitle(['unknown', 'recurve'])`), 'RECURVE');
});

test('a new distance does not get the title of a distance that exists', async () => {
    const titles = [];
    const { b } = hostContext({ async addDistance(code, data) { titles.push(data.title); } });
    for (const list of [[], ['Distance 1'], ['Distance 2'], ['Distance 3', 'Distance 4'], ['18 m', '30 m']]) {
        b.context.__list = list.map((title, index) => ({ id: index + 1, title, status: 'pending', shots_count: 3 }));
        b.run('currentDistances = __list');
        await b.run('addDistance()');
    }
    assert.deepEqual(titles, ['Distance 1', 'Distance 2', 'Distance 3', 'Distance 5', 'Distance 3']);
});

test('a settings save without public access and without a password shows an error and sends nothing', async () => {
    let saves = 0;
    const { b } = hostContext({ async updateProperties() { saves++; return {}; } });
    b.get('settings-error').className = 'hidden';
    await b.run('openSettingsModal()');
    b.get('setting-viewer-public').checked = false;
    await b.run('saveSettings()');
    assert.equal(saves, 0);
    assert.match(b.get('settings-error').textContent, /Enter a viewer password/);
    assert.equal(b.get('settings-error').classList.contains('hidden'), false);
    b.get('setting-viewer-pw').value = 'made-up-password';
    await b.run('saveSettings()');
    assert.equal(saves, 1);
});

test('a refused copy of the code or of a link shows no "Copied"', async () => {
    const { b } = clipboardContext({ clipboard: false, execCommand: false });
    b.context.window.location.href = 'https://scores.example/host.html';
    b.get('event-code-display').textContent = 'Code: HOST01';
    b.run(`copyToClipboard('HOST01', 'event-code-display', 'Code copied!')`);
    assert.equal(b.get('event-code-display').textContent, 'Code: HOST01');
    assert.match(b.alerts.at(-1), /Copy it by hand: HOST01/);
    b.get('btn-copy-viewer').textContent = 'Copy viewer link';
    b.run(`copyLink('viewer')`);
    assert.equal(b.get('btn-copy-viewer').textContent, 'Copy viewer link');
    assert.match(b.alerts.at(-1), /https:\/\/scores\.example\/viewer\.html\?code=HOST01/);
});

test('the badges copy on a click, and not on a touchstart event', () => {
    const { b, copied } = clipboardContext({ clipboard: false });
    for (const start of b.windowListeners.DOMContentLoaded) start();
    const badge = b.get('event-code-display');
    assert.equal(badge.listeners.touchstart, undefined);
    badge.click();
    assert.deepEqual(copied, ['exec:copy']);
});

test('the Escape key closes the QR window', () => {
    const { b } = hostContext();
    for (const start of b.windowListeners.DOMContentLoaded) start();
    for (const id of ['settings-modal', 'participant-modal', 'detail-modal']) b.get(id).className = 'modal hidden';
    b.get('qr-modal').className = 'modal';
    b.document.listeners.keydown.forEach(listener => listener({ key: 'Escape' }));
    assert.equal(b.get('qr-modal').classList.contains('hidden'), true);
});

test('a new lane loads the lanes of the host page again', async () => {
    const { b, calls, timers } = hostContext();
    hostSocket(b).handlers.lane_created({ type: 'lane_created', lane_number: 4 });
    await timers.fire();
    assert.equal(calls.lanes, 1);
});

test('the import refuses a file that is not in UTF-8 and reads a UTF-8 file with a mark', async () => {
    const sent = [];
    const { b } = hostContext({ async importParticipantsCSV(code, text) { sent.push(text); return { added: 0, failed: 0, errors: [] }; } });
    b.run(`currentEventData = { status: 'created' }`);
    const importBytes = bytes => {
        b.context.__event = { target: { value: 'x', files: [{ arrayBuffer: async () => new Uint8Array(bytes).buffer }] } };
        return b.run('importCSV(__event)');
    };
    // "José" in Windows-1252: the last byte is not valid UTF-8.
    await importBytes([...Buffer.from('name,lane,shift\nJos', 'latin1'), 0xe9, ...Buffer.from(',1,A\n')]);
    assert.deepEqual(sent, []);
    assert.match(b.alerts.at(-1), /not in UTF-8.*CSV UTF-8/);
    await importBytes([0xef, 0xbb, 0xbf, ...Buffer.from('name,lane,shift\nJosé,1,A\n')]);
    assert.deepEqual(sent, ['name,lane,shift\nJosé,1,A\n']);
});
