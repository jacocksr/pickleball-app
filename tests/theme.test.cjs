const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../public/theme.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
const colors = { light: '#f3f9f4', dark: '#102018' };

function loadTheme({ saved, systemDark, standalone }) {
  let theme;
  let color;
  let onSystemChange;
  const system = {
    matches: systemDark,
    addEventListener(_name, fn) { onSystemChange = fn; },
  };
  const window = { navigator: { standalone }, matchMedia: () => system };
  vm.runInNewContext(source, {
    window,
    matchMedia: window.matchMedia,
    localStorage: { getItem: () => saved, setItem: (_key, value) => { saved = value; } },
    document: {
      documentElement: { setAttribute: (_name, value) => { theme = value; } },
      querySelector: () => ({ setAttribute: (_name, value) => { color = value; } }),
    },
  });
  return {
    get state() { return [theme, color]; },
    set: window.PickleTheme.set,
    setSystemDark(value) { system.matches = value; onSystemChange(); },
  };
}

test('Home Screen launch leaves status bar styling to iOS', () => {
  assert.doesNotMatch(html, /apple-mobile-web-app-status-bar-style/i);
  assert.match(html, /viewport-fit=cover/);
});

for (const standalone of [false, true]) {
  test(`status bar follows the app theme (standalone=${standalone})`, () => {
    const app = loadTheme({ saved: 'light', systemDark: true, standalone });
    assert.deepEqual(app.state, ['light', colors.light]);
    app.set('dark');
    assert.deepEqual(app.state, ['dark', colors.dark]);
    app.set('auto');
    assert.deepEqual(app.state, ['dark', colors.dark]);
    app.setSystemDark(false);
    assert.deepEqual(app.state, ['light', colors.light]);
    app.set('dark');
    app.setSystemDark(false);
    assert.deepEqual(app.state, ['dark', colors.dark]);
  });
}
