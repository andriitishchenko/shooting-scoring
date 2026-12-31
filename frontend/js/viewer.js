// VIEWER — follows changes live through a WebSocket and refreshes every 2 minutes as a backup
'use strict';

let currentCode     = null;
let refreshInterval = null;
let scrollInterval  = null;
let eventObj        = null;
let distancesInfo   = [];
let _pendingCode    = null;
let retryTimer      = null;
let reloginTimer    = null;
let renderTimer     = null;
let socket          = null;
let startTimer      = null;
// The host turns the automatic scroll on or off in the event settings. The
// hidden switch on the screen changes it until the host changes the setting again.
let _adminAutoScroll = true;
let _localAutoScroll = null;
// The epoch of the event of a manual entry. `_enterViewer` saves it together with
// the code, only after the login. A login again keeps the saved epoch (null here).
let _entryEpoch      = null;
// The tap on the area of the hidden controls shows them for some seconds (a touch screen has no pointer).
let controlsTimer    = null;
// With a viewer password, the reads of participants and results need the viewer session.
api.readSession = () => AppStorage.getViewerSession(currentCode);

function _clearTimers() {
    clearInterval(refreshInterval);
    clearInterval(scrollInterval);
    clearTimeout(retryTimer);
    clearTimeout(renderTimer);
    clearTimeout(reloginTimer);
    clearTimeout(startTimer);
    refreshInterval = scrollInterval = retryTimer = renderTimer = reloginTimer = startTimer = null;
    if (socket) socket.disconnect();
    socket = null;
}

// The server sends a message for each change. Many messages come together,
// so the viewer loads the data one time for all of them.
function _scheduleRender() {
    if (renderTimer) return;
    renderTimer = setTimeout(() => { renderTimer = null; _loadAndRender(); }, 500);
}

// Follow the changes live. The two-minute refresh stays as a backup.
function _connectLive(code, sessionId) {
    socket = new WSClient(code, sessionId);
    for (const type of ['result_update', 'event_status', 'distance_update', 'refresh', 'authenticated'])
        socket.on(type, _scheduleRender);
    // The host ended the viewer sessions. Read the event now: the new epoch makes the screen exit.
    socket.on('viewer_sessions_ended', () => _loadAndRender());
    socket.on('session_rejected', () => {
        // The password changed. The old socket stops. The results stay on the screen
        // and the refresh goes on while the viewer logs in again.
        if (socket) socket.disconnect();
        socket = null;
        return _relogin(code);
    });
    socket.connect();
}

// Log in again after the server ended the session. Without a password on the
// viewer, the login works at once. With a new password, ask for it. When the
// network fails, try again after a delay that grows to 30 seconds.
async function _relogin(code, delay = 3000) {
    clearTimeout(reloginTimer);
    reloginTimer = null;
    if (currentCode !== code) return;
    try {
        // Without a viewer password, the login always works. Thus check first
        // that the event exists and that the host did not end the viewer sessions.
        const event = await api.getEvent(code);
        if (currentCode !== code || !_applyEvent(event, code)) return;
        const res = await api.viewerLogin(code, '', AppStorage.getViewerSession(code));
        if (currentCode !== code) return;
        if (res.ok) { await _enterViewer(code, res.session_id); return; }
    } catch (err) {
        if (currentCode !== code) return;
        if (_eventGone(err)) { exitViewer(true, code); return; }
        if (err.status === 401 || /password/i.test(err.message || '')) {
            _clearTimers();
            _pendingCode = code;
            _showPasswordScreen();
            return;
        }
    }
    reloginTimer = setTimeout(() => _relogin(code, Math.min(delay * 2, 30000)), delay);
}

window.addEventListener('DOMContentLoaded', () => {
    const params  = new URLSearchParams(window.location.search);
    const urlCode = params.get('code');
    if (urlCode) {
        params.delete('code');
        history.replaceState(null, '', window.location.pathname + (params.toString() ? '?' + params : ''));
        document.getElementById('code-input').value = urlCode.toUpperCase();
        viewerEnter();
        return;
    }
    const savedCode = AppStorage.getEventCode('viewer');
    // A saved code is sufficient. The session can be missing after a 401 while the
    // network was down. The login gives a new session.
    if (savedCode) {
        document.getElementById('code-input').value = savedCode;
        viewerEnter({ auto: true });
    }
});

// The server says that the event does not exist (for example, a cleanup deleted
// its database). A network error, a timeout, or a server error is not this.
function _eventGone(err) {
    return err?.status === 404 && /event not found/i.test(err.message || '');
}

// An error that can go away: no answer from the server, a timeout, too many
// requests, or a server error. Then the screen tries again and keeps its data.
function _transient(err) {
    return !err?.status || err.status === 429 || err.status >= 500;
}

const _epochOf = event => (Number.isInteger(event?.viewer_epoch) ? event.viewer_epoch : 0);

// Use the viewer settings of the event `code`. Return false when the host ended
// the viewer sessions after this screen entered: then the screen exits.
function _applyEvent(event, code) {
    const epoch = _epochOf(event);
    const saved = AppStorage.getViewerEpoch(code);
    if (saved === null) AppStorage.saveViewerEpoch(code, epoch); // a screen of an older version
    else if (saved !== epoch) { exitViewer(true, code); return false; }
    _applySettings(event);
    return true;
}

function _applySettings(event) {
    const admin = event?.viewer_autoscroll !== false;
    if (admin !== _adminAutoScroll) {
        _adminAutoScroll = admin;
        _localAutoScroll = null;
        // After the entry, start or stop the scroll now. During the entry, `_enterViewer` starts it.
        if (refreshInterval) startAutoScroll();
        else _showAutoScroll(_autoScrollOn());
    }
}

// ── Entry ──────────────────────────────────────────────────────────────────
// `auto`: the page opens again with the saved code (for example, after a power
// cut). Then the screen shows no alerts. When the event does not exist or the
// host ended the viewer sessions, the screen forgets the code. When the network
// fails, the screen tries again and keeps the saved data.
async function viewerEnter({ auto = false } = {}) {
    clearTimeout(startTimer);
    startTimer = null;
    _entryEpoch = null;
    const code = document.getElementById('code-input').value.trim().toUpperCase();
    if (code.length !== CONFIG.CODE_LENGTH) { if (!auto) alert('Invalid code'); return; }
    const retry = () => { startTimer = setTimeout(() => { startTimer = null; viewerEnter({ auto: true }); }, 10000); };

    try { eventObj = await api.getEvent(code); }
    catch (err) {
        if (auto && _eventGone(err)) exitViewer(true, code);
        else if (auto && _transient(err)) retry();
        else alert('Event not found: ' + err.message);
        return;
    }
    // A saved entry must have the epoch of the event. A manual entry starts a new
    // epoch. It does not change the saved data before the login works: a
    // cancelled entry must not change the saved entry of a different event.
    if (auto) { if (!_applyEvent(eventObj, code)) return; }
    else { _entryEpoch = _epochOf(eventObj); _applySettings(eventObj); }

    const savedSid = AppStorage.getViewerSession(code);
    try {
        const res = await api.viewerLogin(code, '', savedSid);
        if (res.ok) { await _enterViewer(code, res.session_id); return; }
    } catch (err) {
        if (err.message && err.message.toLowerCase().includes('password')) {
            _pendingCode = code;
            _showPasswordScreen();
            return;
        }
        if (auto && _eventGone(err)) exitViewer(true, code);
        else if (auto && _transient(err)) retry();
        else alert('Error: ' + err.message);
    }
}

function _showPasswordScreen() {
    document.getElementById('code-screen').classList.add('hidden');
    document.getElementById('results-screen').classList.add('hidden');
    document.getElementById('viewer-pw-screen').classList.remove('hidden');
    document.getElementById('viewer-pw-input').value = '';
    document.getElementById('viewer-pw-error').classList.add('hidden');
    setTimeout(() => document.getElementById('viewer-pw-input').focus(), 100);
    document.getElementById('viewer-pw-input').onkeydown = e => {
        if (e.key === 'Enter') submitViewerPassword();
    };
}

async function submitViewerPassword() {
    const code  = _pendingCode;
    // The server removes the spaces around a new password. A phone keyboard can add one.
    const pw    = document.getElementById('viewer-pw-input').value.trim();
    const errEl = document.getElementById('viewer-pw-error');
    errEl.classList.add('hidden');
    try {
        const res = await api.viewerLogin(code, pw);
        if (res.ok) { await _enterViewer(code, res.session_id); }
    } catch (err) {
        errEl.textContent = err.status === 401 ? 'Invalid password. Try again.' : err.message;
        errEl.classList.remove('hidden');
        document.getElementById('viewer-pw-input').value = '';
        document.getElementById('viewer-pw-input').focus();
    }
}

async function _enterViewer(code, sessionId) {
    AppStorage.saveEventCode(code, 'viewer');
    AppStorage.saveViewerSession(sessionId, code);
    if (_entryEpoch !== null) AppStorage.saveViewerEpoch(code, _entryEpoch);
    _entryEpoch = null;
    currentCode  = code;
    _pendingCode = null;

    document.getElementById('code-screen').classList.add('hidden');
    document.getElementById('viewer-pw-screen').classList.add('hidden');
    document.getElementById('results-screen').classList.remove('hidden');

    _clearTimers();
    await _loadAndRender();
    if (currentCode !== code) return;
    // A second entry can finish its load first. Stop its timer and its socket before you start new ones.
    clearInterval(refreshInterval);
    if (socket) socket.disconnect();
    refreshInterval = setInterval(() => _loadAndRender(), 2 * 60 * 1000);
    _connectLive(code, sessionId);
    startAutoScroll();
}

// Exit and forget the event `code`. Another window of this browser can show a
// different event and save its code. Then keep the saved code of that window.
function exitViewer(silent = false, code = currentCode) {
    if (!silent && !confirm('Exit viewer?')) return;
    _clearTimers();
    const saved = AppStorage.getEventCode('viewer');
    const own = code || saved;
    // The user exits: end the session on the server too. A failure does not stop
    // the exit. A silent exit comes after the event or the session ended.
    if (!silent) api.logout(own, AppStorage.getViewerSession(own)).catch(() => {});
    AppStorage.clearViewerSession(own);
    if (saved === own) AppStorage.clearEventCode('viewer');
    if (code) AppStorage.clearViewerEpoch(code);
    currentCode = null;
    _pendingCode = null;
    _entryEpoch = null;
    clearTimeout(controlsTimer);
    controlsTimer = null;
    document.querySelector('.viewer-controls')?.classList.remove('is-shown');
    _localAutoScroll = null;
    document.getElementById('code-input').value = '';
    document.getElementById('results-screen').classList.add('hidden');
    document.getElementById('viewer-pw-screen').classList.add('hidden');
    document.getElementById('code-screen').classList.remove('hidden');
}

// ── Load + route ─────────────────────────────────────────────────────────
// Two loads can run at the same time. The screen ignores an answer that is older than the
// data on the screen. It does not wait for the newest load, because on a slow network
// a new load can start before each answer.
let _loadRequest  = 0;
let _shownRequest = 0;
async function _loadAndRender() {
    if (!currentCode) return;
    const code = currentCode;
    const request = ++_loadRequest;
    const isOld = () => currentCode !== code || request < _shownRequest;
    try {
        const [event, distances] = await Promise.all([
            api.getEvent(code),
            api.getDistances(code),
        ]);
        if (isOld() || !_applyEvent(event, code)) return;

        // Pre-competition: the participant roster by lane + shift. Then: the ranked leaderboard.
        const created = event.status === 'created';
        const data = await (created ? api.getParticipants(code) : api.getLeaderboard(code));
        if (isOld()) return;
        _shownRequest = request;
        eventObj = event;
        distancesInfo = distances;
        if (created) renderParticipantRoster(data);
        else renderLeaderboard(data);
    } catch (err) {
        if (isOld()) return;
        console.error('Viewer error:', err);
        // The event does not exist any more. Forget it. Other errors keep the saved data.
        if (_eventGone(err)) { exitViewer(true); return; }
        // The session ended (for example, the host set a viewer password). Log in again.
        // Forget the session first. Otherwise the login gives the same session again.
        if (err.status === 401) {
            _clearTimers();
            AppStorage.clearViewerSession(code);
            return _relogin(code);
        }
        clearTimeout(retryTimer);
        retryTimer = setTimeout(() => { retryTimer = null; _loadAndRender(); }, 15000);
    }
}

// ── Pre-competition roster ─────────────────────────────────────────────────
function renderParticipantRoster(participants) {
    const container = document.getElementById('leaderboard');

    if (!participants?.length) {
        container.innerHTML = `
            <div class="empty-state">
                <h3>Waiting for participants…</h3>
                <p>Competition has not started yet.</p>
            </div>`;
        return;
    }

    // Sort: lane_number asc, shift asc
    const sorted = [...participants].sort((a, b) =>
        a.lane_number !== b.lane_number
            ? a.lane_number - b.lane_number
            : a.shift.localeCompare(b.shift)
    );

    // Group by lane
    const byLane = {};
    sorted.forEach(p => { (byLane[p.lane_number] = byLane[p.lane_number] || []).push(p); });

    container.innerHTML = '';

    const banner = document.createElement('div');
    banner.className   = 'roster-banner';
    banner.textContent = '⏳ Pre-Competition — Participant List';
    container.appendChild(banner);

    Object.entries(byLane).forEach(([lane, ps]) => {
        const group = document.createElement('div');
        group.className = 'leaderboard-group';

        const titleEl = document.createElement('div');
        titleEl.className   = 'group-title roster-group-title';
        titleEl.textContent = `Lane ${lane}`;
        group.appendChild(titleEl);

        ps.forEach(p => {
            const row = document.createElement('div');
            row.className = 'leaderboard-row roster-row';

            const meta = [p.gender, p.age_category, p.shooting_type, p.group_type]
                .filter(Boolean).join(' · ');

            row.innerHTML = `
                <span class="lb-lane roster-lane-shift">${p.lane_number}${_esc(p.shift)}</span>
                <span class="lb-name roster-name">
                    ${_esc(p.name)}
                    ${meta ? `<span class="roster-meta">${_esc(meta)}</span>` : ''}
                </span>
                ${p.personal_number ? `<span class="roster-num">#${_esc(p.personal_number)}</span>` : ''}`;
            group.appendChild(row);
        });

        container.appendChild(group);
    });
}

// ── Leaderboard (started / finished) ──────────────────────────────────────
function renderLeaderboard(grouped) {
    const container = document.getElementById('leaderboard');

    if (!grouped || !Object.keys(grouped).length) {
        container.innerHTML = `
            <div class="empty-state">
                <h3>No results yet</h3>
                <p>Waiting for participants to submit scores…</p>
            </div>`;
        return;
    }

    const showRank    = eventObj && eventObj.status !== 'created';
    const activeDists = distancesInfo.filter(d => d.status === 'active' || d.status === 'finished');
    const hasMulti    = activeDists.length > 1;

    container.innerHTML = '';

    Object.entries(grouped)
        .sort(([a], [b]) => a.localeCompare(b))
        .forEach(([groupKey, entries]) => {
            if (!entries?.length) return;
            const ranked = rankEntries(entries);

            const groupDiv = document.createElement('div');
            groupDiv.className = 'leaderboard-group';

            const titleEl = document.createElement('div');
            titleEl.className   = 'group-title';
            titleEl.textContent = _formatGroupTitle(groupKey.split('_'));
            groupDiv.appendChild(titleEl);

            ranked.forEach(({ entry, rank }) => {
                const row = document.createElement('div');
                row.className = 'leaderboard-row';
                if (showRank && rank <= 3) row.classList.add('top-3');

                let distHtml = '';
                if (hasMulti) {
                    const parts = activeDists.map(d => {
                        const ds = (entry.distance_scores || []).find(s => s.distance_id === d.id);
                        if (!ds) return `<span class="lb-dist-item"><span class="lb-dist-label">${_esc(d.title)}</span><span class="lb-dist-val">—</span></span>`;
                        const taken = ds.shots_taken ?? 0;
                        const score = ds.score !== null ? ds.score : '—';
                        return `<span class="lb-dist-item"><span class="lb-dist-label">${_esc(d.title)}</span><span class="lb-dist-val">${score}<sup class="lb-dist-shots">${taken}/${d.shots_count}</sup></span></span>`;
                    }).join('');
                    if (parts) distHtml = `<span class="lb-dist-breakdown">${parts}</span>`;
                }

                let shotsHtml = '';
                if (!hasMulti && activeDists.length === 1) {
                    const ds = (entry.distance_scores || [])[0];
                    if (ds) {
                        shotsHtml = `<span class="lb-shots">${ds.shots_taken ?? 0}/${activeDists[0].shots_count}</span>`;
                    }
                }

                row.innerHTML = `
                    <span class="lb-rank">${showRank ? rank : ''}</span>
                    <span class="lb-lane">${_esc(entry.lane_shift)}</span>
                    <span class="lb-name">${_esc(entry.name)}${distHtml}</span>
                    <span class="lb-xten"><span class="x-count">X${entry.x_count}</span><span class="ten-count"> 10·${entry.ten_count}</span></span>
                    <span class="lb-score">${entry.total_score}${shotsHtml}</span>`;

                groupDiv.appendChild(row);
            });

            container.appendChild(groupDiv);
        });
}

// ── Helpers ────────────────────────────────────────────────────────────────
function _esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function _formatGroupTitle(arr) {
    const m = { male: 'MEN', female: 'WOMEN', unknown: 'UNSPECIFIED', compound: 'COMPOUND BOW', barebow: 'BAREBOW', recurve: 'RECURVE' };
    return arr.filter(i => i !== 'unknown').map(i => m[i] || i).join(' - ') || m.unknown;
}

function _autoScrollOn() {
    return _localAutoScroll ?? _adminAutoScroll;
}

// The hidden switch on the page. It shows the state of the scroll.
function _showAutoScroll(on) {
    const el = document.getElementById('autoscroll-toggle');
    if (!el) return;
    el.setAttribute('aria-checked', String(on));
    el.classList.toggle('is-on', on);
}

// A tap in the top right corner shows the hidden controls for 5 seconds. A touch
// screen has no pointer, so it cannot show them with the hover.
function showViewerControls(element) {
    element.classList.add('is-shown');
    clearTimeout(controlsTimer);
    controlsTimer = setTimeout(() => { controlsTimer = null; element.classList.remove('is-shown'); }, 5000);
}

// The switch changes the scroll on this screen until the host changes the setting or the page opens again.
function toggleAutoScroll() {
    const on = !_autoScrollOn();
    _localAutoScroll = on;
    clearInterval(scrollInterval);
    scrollInterval = null;
    _showAutoScroll(on);
    if (on && currentCode) startAutoScroll();
}

function startAutoScroll() {
    const on = _autoScrollOn();
    _showAutoScroll(on);
    clearInterval(scrollInterval);
    scrollInterval = null;
    if (!on) return;
    let pos = window.scrollY || 0; // continue from the place where the user is
    scrollInterval = setInterval(() => {
        pos += 0.5;
        const max = document.documentElement.scrollHeight - window.innerHeight;
        if (max <= 0) return;
        if (pos >= max) pos = 0;
        window.scrollTo(0, pos);
    }, 1000 / 60);
}

// ============================================================
// ACTIONS (the page has no inline handlers; see actions.js)
// ============================================================
registerActions({
    viewerEnter: () => viewerEnter(),
    submitViewerPassword: () => submitViewerPassword(),
    exitViewer: () => exitViewer(),
    toggleAutoScroll: () => toggleAutoScroll(),
    showViewerControls: element => showViewerControls(element),
});
