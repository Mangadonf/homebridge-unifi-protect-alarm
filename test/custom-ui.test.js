'use strict';
// Plugin settings page in the Homebridge UI (homebridge-ui/public): Settings and Support tabs.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const publicDir = path.join(root, 'homebridge-ui', 'public');
const html = fs.readFileSync(path.join(publicDir, 'index.html'), 'utf8');
const uiJs = fs.readFileSync(path.join(publicDir, 'ui.js'), 'utf8');

test('config.schema.json turns the custom UI on and keeps the schema form', () => {
  const schema = JSON.parse(fs.readFileSync(path.join(root, 'config.schema.json'), 'utf8'));
  assert.equal(schema.customUi, true);
  assert.equal(schema.customUiPath, undefined, 'default homebridge-ui folder');
  assert.ok(schema.schema && schema.layout, 'the Settings tab shows the standard form');
});

test('the custom UI ships in the npm package, without a server script', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.ok(pkg.files.includes('homebridge-ui'));
  assert.equal(fs.existsSync(path.join(root, 'homebridge-ui', 'server.js')), false);
  assert.equal(pkg.dependencies['@homebridge/plugin-ui-utils'], undefined);
});

test('index.html loads only its own script and has no inline handler', () => {
  const scripts = [...html.matchAll(/<script\b([^>]*)>/gi)].map((m) => m[1]);
  assert.deepEqual(scripts.map((a) => a.trim()), ['src="ui.js"']);
  assert.doesNotMatch(html, /\son[a-z]+\s*=/i, 'no inline event handler');
  assert.doesNotMatch(html, /javascript:/i);
  assert.doesNotMatch(html, /<(iframe|object|embed|form)\b/i);
});

test('the logo ships with the page, so no image is fetched from the internet', () => {
  assert.match(html, /<img src="logo.png"/);
  assert.ok(fs.statSync(path.join(publicDir, 'logo.png')).size < 100 * 1024);
  assert.doesNotMatch(html, /src="(https?:)?\/\//i);
});

test('every link opens in a new tab without opener and points to https', () => {
  const links = [...html.matchAll(/<a\b([^>]*)>/gi)].map((m) => m[1]);
  assert.ok(links.length >= 4);
  for (const attrs of links) {
    assert.match(attrs, /href="https:\/\/[^"]+"/, attrs);
    assert.match(attrs, /target="_blank"/, attrs);
    assert.match(attrs, /rel="noopener noreferrer"/, attrs);
  }
});

test('ui.js builds no HTML and makes no request', () => {
  assert.doesNotMatch(uiJs, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(|new Function|fetch\(|XMLHttpRequest|WebSocket|import\(/);
});

// Minimal DOM and homebridge object, enough to run ui.js.
function loadUi(plugin = { installedVersion: '0.6.0-beta.4' }, options = {}) {
  const elements = {};
  const el = (id) => {
    const classes = new Set();
    const attrs = {};
    const listeners = {};
    return (elements[id] = {
      hidden: true,
      classList: {
        toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
        contains: (c) => classes.has(c),
      },
      setAttribute: (k, v) => { attrs[k] = v; },
      getAttribute: (k) => attrs[k],
      addEventListener: (type, fn) => { listeners[type] = fn; },
      click: () => listeners.click(),
    });
  };
  ['menuWrapper', 'menuSettings', 'menuSupport', 'pageSupport', 'pluginVersion'].forEach(el);
  const calls = [];
  const updates = [];
  let ready;
  const homebridge = {
    plugin,
    addEventListener: (type, fn) => { if (type === 'ready') ready = fn; },
    showSchemaForm: () => calls.push('show'),
    hideSchemaForm: () => calls.push('hide'),
    showSpinner: () => calls.push('spinner'),
    hideSpinner: () => calls.push('/spinner'),
    getPluginConfig: async () => {
      if (options.failConfig) throw new Error('offline');
      return options.config ?? [{ platform: 'UniFiProtectAlarm', host: 'h', apiKey: 'k' }];
    },
    updatePluginConfig: async (config) => { updates.push(config); calls.push('update'); return config; },
  };
  const document = { getElementById: (id) => elements[id] || null };
  vm.runInNewContext(uiJs, { homebridge, document });
  return { elements, calls, updates, ready: () => ready() };
}

test('opens on Settings, with the standard form shown', async () => {
  const { elements, calls, updates, ready } = loadUi();
  assert.deepEqual(calls, [], 'nothing happens before the UI is ready');
  await ready();
  assert.equal(elements.menuWrapper.hidden, false);
  assert.equal(elements.pageSupport.hidden, true);
  assert.deepEqual(calls, ['show']);
  assert.deepEqual(updates, [], 'an existing configuration is left alone');
  assert.equal(elements.menuSettings.getAttribute('aria-pressed'), 'true');
  assert.ok(elements.menuSettings.classList.contains('btn-primary'));
  assert.ok(elements.menuSupport.classList.contains('btn-outline-primary'));
});

test('Support hides the form and shows the guide; Settings brings the form back', () => {
  const { elements, calls, ready } = loadUi();
  ready();
  elements.menuSupport.click();
  assert.equal(elements.pageSupport.hidden, false);
  assert.equal(calls.at(-1), 'hide');
  assert.equal(elements.menuSupport.getAttribute('aria-pressed'), 'true');
  assert.equal(elements.menuSettings.getAttribute('aria-pressed'), 'false');
  elements.menuSettings.click();
  assert.equal(elements.pageSupport.hidden, true);
  assert.equal(calls.at(-1), 'show');
  assert.ok(elements.menuSettings.classList.contains('btn-primary'));
});

test('shows the installed version as text, and ignores anything that is not a version', () => {
  const ok = loadUi();
  ok.ready();
  assert.equal(ok.elements.pluginVersion.textContent, 'v0.6.0-beta.4');
  assert.equal(ok.elements.pluginVersion.hidden, false);
  for (const plugin of [null, {}, { installedVersion: '<img src=x onerror=alert(1)>' }]) {
    const bad = loadUi(plugin);
    bad.ready();
    assert.equal(bad.elements.pluginVersion.hidden, true);
    assert.equal(bad.elements.pluginVersion.textContent, undefined);
  }
});

test('first use: creates an empty block so that the form appears, without saving', async () => {
  const { calls, updates, ready } = loadUi(undefined, { config: [] });
  await ready();
  assert.equal(JSON.stringify(updates), JSON.stringify([[{ platform: 'UniFiProtectAlarm', name: 'UniFi Protect Alarm' }]]));
  assert.deepEqual(calls, ['show', 'update', 'spinner', '/spinner']);
  assert.doesNotMatch(uiJs, /savePluginConfig/, 'only the user saves');
  const schema = JSON.parse(fs.readFileSync(path.join(root, 'config.schema.json'), 'utf8'));
  assert.match(uiJs, new RegExp(`'${schema.pluginAlias}'`));
});

test('a failed config read leaves the tabs working', async () => {
  const { elements, calls, ready } = loadUi(undefined, { failConfig: true });
  await ready();
  assert.equal(elements.menuWrapper.hidden, false);
  assert.deepEqual(calls, ['show']);
});
