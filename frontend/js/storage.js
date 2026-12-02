// Store browser data in localStorage.
class AppStorage {
    static set(key, value) {
        try { localStorage.setItem(key, JSON.stringify(value)); return true; }
        catch (e) { console.error('AppStorage.set error:', e); return false; }
    }

    static get(key, defaultValue = null) {
        try {
            const item = localStorage.getItem(key);
            return item !== null ? JSON.parse(item) : defaultValue;
        } catch (e) {
            console.error('AppStorage.get error:', e);
            return defaultValue;
        }
    }

    static remove(key) {
        try { localStorage.removeItem(key); }
        catch (e) { console.error('AppStorage.remove error:', e); }
    }

    // ── Event code ──────────────────────────────────────────────────────────
    static saveEventCode(code, role = 'host')  { this.set(`${role}_code`, code); }
    static getEventCode(role = 'host')          { return this.get(`${role}_code`); }
    static clearEventCode(role = 'host')        { this.remove(`${role}_code`); }

    // ── Host session ────────────────────────────────────────────────────────
    static saveHostSession(sessionId)   { this.set('host_session_id', sessionId); }
    static getHostSession()             { return this.get('host_session_id'); }
    static clearHostSession()           { this.remove('host_session_id'); }

    // ── Host password (shown in the header) ────────────────────────────────
    // The password stays only in this tab (sessionStorage). It goes away when the
    // tab closes, when the user exits, and when the session ends. Older versions kept
    // it in localStorage. Each call removes that old copy.
    static saveHostPassword(pw) {
        this.remove('host_password');
        try { sessionStorage.setItem('host_password', JSON.stringify(pw)); }
        catch (e) { /* No sessionStorage: the header does not show the password. */ }
    }
    static getHostPassword() {
        this.remove('host_password');
        try {
            const item = sessionStorage.getItem('host_password');
            return item !== null ? JSON.parse(item) : '';
        } catch (e) { return ''; }
    }
    static clearHostPassword() {
        this.remove('host_password');
        try { sessionStorage.removeItem('host_password'); } catch (e) { /* nothing to remove */ }
    }

    // ── Viewer session ──────────────────────────────────────────────────────
    static saveViewerSession(sessionId) { this.set('viewer_session_id', sessionId); }
    static getViewerSession()           { return this.get('viewer_session_id'); }
    static clearViewerSession()         { this.remove('viewer_session_id'); }

    // ── Practice list (the practice page works without a server) ───────────
    // The saved list is `{ shots, results: [{ shot, score, is_x }] }`. Return null
    // when nothing is saved or the saved data is not valid.
    static savePractice(session)        { return this.set('practice_session', session); }
    static clearPractice()              { this.remove('practice_session'); }
    static getPractice() {
        const saved = this.get('practice_session');
        if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return null;
        const { shots, results } = saved;
        if (!Number.isInteger(shots) || shots < 1 || shots > 300 || !Array.isArray(results)) return null;
        const used = new Set();
        for (const item of results) {
            if (!item || typeof item !== 'object') return null;
            const { shot, score, is_x } = item;
            if (!Number.isInteger(shot) || shot < 1 || shot > shots || used.has(shot)) return null;
            if (!Number.isInteger(score) || score < 0 || score > 10 || typeof is_x !== 'boolean') return null;
            if (is_x && score !== 10) return null;
            used.add(shot);
        }
        return { shots, results: results.map(({ shot, score, is_x }) => ({ shot, score, is_x })) };
    }

    // ── Viewer epoch (the host ends all viewer sessions with a new epoch) ───
    // One value for each event code. Two windows of one browser can show two
    // events, and the epoch of one event must not change the other.
    // Return null when nothing is saved or the saved value is not a number.
    static _viewerEpochs() {
        const all = this.get('viewer_epochs');
        return all && typeof all === 'object' && !Array.isArray(all) ? all : {};
    }
    static saveViewerEpoch(code, epoch) {
        const all = this._viewerEpochs();
        all[code] = epoch;
        this.set('viewer_epochs', all);
    }
    static getViewerEpoch(code) {
        const epoch = Object.prototype.hasOwnProperty.call(this._viewerEpochs(), code) ? this._viewerEpochs()[code] : null;
        return Number.isInteger(epoch) && epoch >= 0 ? epoch : null;
    }
    static clearViewerEpoch(code) {
        const all = this._viewerEpochs();
        delete all[code];
        this.set('viewer_epochs', all);
    }

    // ── Client lane ─────────────────────────────────────────────────────────
    static saveLane(lane)               { this.set('client_lane', lane); }
    static getLane()                    { return this.get('client_lane'); }
    static clearLane()                  { this.remove('client_lane'); }

    // ── Client lane session ──────────────────────────────────────────────────
    // The key has the event code, so lane 3 of one event does not replace the
    // session of lane 3 of another event. The default code is the code of the client page.
    static _laneKey(lane, code)         { return `lane_session_${code}_${lane}`; }
    static saveLaneSession(lane, sid, code = this.getEventCode('client')) {
        this.set(this._laneKey(lane, code), sid);
        this.remove(`lane_session_${lane}`);
    }
    static getLaneSession(lane, code = this.getEventCode('client')) {
        const sid = this.get(this._laneKey(lane, code));
        // An older version kept one session for each lane number, without the code.
        return sid ?? this.get(`lane_session_${lane}`);
    }
    static clearLaneSession(lane, code = this.getEventCode('client')) {
        this.remove(this._laneKey(lane, code));
        this.remove(`lane_session_${lane}`);
    }

    // ── Participant state cache ──────────────────────────────────────────────
    // The key has the event code. Participant ids of two events can be the same.
    static _stateKey(pid, code = this.getEventCode('client')) { return `pstate_${code}_${pid}`; }
    static saveParticipantState(pid, state, code) { this.set(this._stateKey(pid, code), state); }
    static getParticipantState(pid, code)         { return this.get(this._stateKey(pid, code)); }
    static _pendingResultKey(code, pid, did) { return `pending_results_${code}_${pid}_${did}`; }
    static savePendingResults(code, pid, did, lane, sessionId, shots) {
        const saved = this.set(this._pendingResultKey(code, pid, did), {
            code, participant_id: pid, distance_id: did, lane_number: lane,
            session_id: sessionId, shots
        });
        if (!saved) throw new Error('Could not save scores on this device. Free browser storage and try again.');
    }
    static getPendingResults(code, lane) {
        try {
            const prefix = `pending_results_${code}_`;
            const rows = [];
            for (let i = 0; i < localStorage.length; i++) {
                const key = localStorage.key(i);
                if (!key?.startsWith(prefix)) continue;
                const value = this.get(key);
                if (value && (lane === undefined || value.lane_number === lane)) rows.push(value);
            }
            return rows;
        } catch (e) {
            console.error('AppStorage.getPendingResults error:', e);
            return [];
        }
    }
    static getPendingResult(code, pid, did) {
        return this.get(this._pendingResultKey(code, pid, did));
    }
    static clearPendingResults(code, pid, did) {
        this.remove(this._pendingResultKey(code, pid, did));
    }
    static archivePendingResults(record, reason = 'session_changed') {
        const prefix = `recovery_results_${record.code}_${record.participant_id}_${record.distance_id}_`;
        const shots = JSON.stringify(record.shots);
        for (let i = 0; i < localStorage.length; i++) {
            const existing = localStorage.key(i);
            if (existing?.startsWith(prefix) && JSON.stringify(this.get(existing)?.shots) === shots) {
                this.clearPendingResults(record.code, record.participant_id, record.distance_id);
                return;
            }
        }
        let key, attempt = 0;
        do { key = `${prefix}${Date.now()}${attempt ? '_' + attempt : ''}`; attempt++; }
        while (localStorage.getItem(key) !== null);
        const { session_id, ...recovery } = record;
        this.set(key, { ...recovery, reason });
        if (!this.get(key)) throw new Error('Could not keep the unsent scores on this device.');
        this.clearPendingResults(record.code, record.participant_id, record.distance_id);
    }
    static getRecoveryResults() {
        const rows = [];
        for (let i = 0; i < localStorage.length; i++) {
            const key = localStorage.key(i);
            if (key?.startsWith('recovery_results_')) {
                const value = this.get(key);
                if (value) rows.push(value);
            }
        }
        return rows;
    }
    // A request for a new lane password that waits for the host.
    static _resetKey(code, lane) { return `reset_request_${code}_${lane}`; }
    static saveResetRequest(code, lane, id) { this.set(this._resetKey(code, lane), id); }
    static getResetRequest(code, lane) { return this.get(this._resetKey(code, lane)); }
    static clearResetRequest(code, lane) { this.remove(this._resetKey(code, lane)); }
    static clearAllParticipantStates() {
        try {
            const keys = [];
            for (let i = 0; i < localStorage.length; i++) {
                const k = localStorage.key(i);
                if (k && (k.startsWith('pstate_') || k.startsWith('results_'))) keys.push(k);
            }
            keys.forEach(k => localStorage.removeItem(k));
        } catch (e) { console.error('clearAllParticipantStates error:', e); }
    }
}
