'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { AlarmController } = require('../lib/alarm-controller');

function makeLog(sink) {
  return { info() {}, debug() {}, warn: (m) => sink.push(['warn', m]), error: (m) => sink.push(['error', m]) };
}

class FakeBackend extends EventEmitter {
  constructor(responses) {
    super();
    this.socketConnected = false;
    this.responses = responses;
  }
  async listProfiles() {
    const next = this.responses.shift();
    if (next instanceof Error) throw next;
    return next;
  }
  start() {}
  stop() {}
}

const opts = (log, mapping = {}) => ({ mapping, unmappedMode: 'away', triggerOnEntryDelay: false, log });

test('maps Protect 7.4 default profiles (Away, Night) without configuration', async () => {
  const logs = [];
  const c = new AlarmController(new FakeBackend([[{ id: 'a', title: 'Away', state: 'disarmed' }, { id: 'n', title: 'Night', state: 'disarmed' }]]), opts(makeLog(logs)));
  await c.refresh();
  c.stop();
  assert.deepEqual(c.validTargets, [1, 2, 3]); // Away, Night, Off
});

test('maps French profile names', async () => {
  const c = new AlarmController(new FakeBackend([[{ id: 'a', title: 'Absence', state: 'disarmed' }, { id: 'h', title: 'Domicile', state: 'disarmed' }, { id: 'n', title: 'Nuit', state: 'disarmed' }]]), opts(makeLog([])));
  await c.refresh();
  c.stop();
  assert.deepEqual(c.validTargets, [0, 1, 2, 3]);
});

test('explicit mapping wins over name matching', async () => {
  const c = new AlarmController(new FakeBackend([[{ id: 'x', title: 'Perimeter', state: 'disarmed' }, { id: 'a', title: 'Away', state: 'disarmed' }]]), opts(makeLog([]), { night: 'Perimeter' }));
  await c.refresh();
  c.stop();
  assert.deepEqual(c.validTargets, [1, 2, 3]);
});

test('reports a startup read failure as an error, not only in debug', async () => {
  const logs = [];
  const c = new AlarmController(new FakeBackend([new Error('HTTP 400 API_ERROR')]), opts(makeLog(logs)));
  await c.refresh();
  c.stop();
  assert.ok(logs.some(([lvl, m]) => lvl === 'error' && m.includes('Alarm Security')));
});

test('warns once about an unknown profile state and treats it as disarmed', async () => {
  const logs = [];
  const profiles = () => [{ id: 'a', title: 'Away', state: 'idle' }];
  const c = new AlarmController(new FakeBackend([profiles(), profiles()]), opts(makeLog(logs)));
  await c.refresh();
  await c.refresh();
  c.stop();
  assert.equal(logs.filter(([lvl, m]) => lvl === 'warn' && m.includes('unknown state')).length, 1);
  assert.equal(c.state.current, 3);
});
