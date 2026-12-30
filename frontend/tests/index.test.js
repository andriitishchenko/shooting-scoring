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

test('the Ko-fi button opens the support page in a new tab and loads nothing from Ko-fi', () => {
    const link = html.match(/<a\b[^>]*href="https:\/\/ko-fi\.com\/W3R22DEK1W"[^>]*>[\s\S]*?<\/a>/);
    assert.ok(link, 'the Ko-fi link is on the home page');
    assert.match(link[0], /target="_blank" rel="noopener noreferrer"/);
    assert.match(link[0], /<svg\b[\s\S]*<\/svg>\s*Buy me a coffee/, 'the cup icon is before the text');
    assert.doesNotMatch(html, /src="https?:/, 'the Content-Security-Policy blocks outside files');
});
