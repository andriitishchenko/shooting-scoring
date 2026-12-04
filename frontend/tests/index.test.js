// The home page.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

test('the Scoring button opens the separate Scoring service', () => {
    const link = html.match(/<a\b[^>]*href="([^"]*)"[^>]*>\s*Scoring\b/);
    assert.ok(link, 'the Scoring link is on the home page');
    assert.equal(link[1], 'https://sf.dmn.quest');
});
