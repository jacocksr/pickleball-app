const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const script = readFileSync(join(__dirname, '../public/store.js'), 'utf8');
function session(n, seed = 1) {
  const players = Array.from({ length: n }, (_, i) => ({ id: i + 1, name: 'Player ' + (i + 1) }));
  let data = JSON.stringify({ players, here: Object.fromEntries(players.map(p => [p.id, true])) });
  return function open() {
    const math = Object.create(Math);
    math.random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    const window = { crypto: require('node:crypto').webcrypto };
    vm.runInNewContext(script, {
      Math: math, window, localStorage: { getItem: () => data, setItem: (_, value) => { data = value; } }
    });
    return window.PB.store;
  };
}
function singles(round) {
  const match = round.matches.find(m => m.type === 'singles');
  return match ? [match.a[0].id, match.b[0].id] : [];
}
function pairs(round) {
  return Array.from(round.matches).flatMap(m => [m.a, m.b])
    .filter(side => side.length === 2)
    .map(side => [side[0].id, side[1].id].sort((a, b) => a - b).join(':'));
}
function allIds(round) {
  return Array.from(round.matches).flatMap(m => Array.from(m.a).concat(Array.from(m.b)))
    .concat(Array.from(round.waiting)).map(p => p.id);
}
function noPairRepeats(prev, round) {
  assert.ok(pairs(round).every(pair => !pairs(prev).includes(pair)));
}

test('ten players: two doubles and one singles, fresh partners and five-round singles cycles', () => {
  for (let seed = 1; seed <= 12; seed++) {
    const store = session(10, seed)();
    let prev;
    for (let cycle = 0; cycle < 3; cycle++) {
      const played = new Set();
      for (let turn = 0; turn < 5; turn++) {
        const round = store.nextRound();
        assert.equal(round.matches.length, 3);
        assert.equal(new Set(allIds(round)).size, 10);
        if (prev) {
          noPairRepeats(prev, round);
          assert.ok(singles(round).every(id => !singles(prev).includes(id)));
        }
        for (const player of singles(round)) {
          assert.ok(!played.has(player));
          played.add(player);
        }
        prev = round;
      }
      assert.equal(played.size, 10);
    }
  }
});

test('eleven players: a bye does not block singles coverage or leave a player waiting twice', () => {
  const store = session(11)();
  const turns = new Map();
  let prev;
  for (let i = 0; i < 30; i++) {
    const round = store.nextRound();
    assert.equal(round.waiting.length, 1);
    if (prev) {
      noPairRepeats(prev, round);
      assert.notEqual(round.waiting[0].id, prev.waiting[0].id);
    }
    for (const id of singles(round)) turns.set(id, (turns.get(id) || 0) + 1);
    const counts = Array.from({ length: 11 }, (_, j) => turns.get(j + 1) || 0);
    assert.ok(Math.max(...counts) - Math.min(...counts) <= 1);
    prev = round;
  }
});

test('manual lineup, unscored next round, re-deal, reload, and reset count turns correctly', () => {
  const open = session(10);
  let store = open();
  const first = store.nextRound();
  const sub = first.matches[0].a[0].id;
  assert.equal(store.swap(singles(first)[0], sub).ok, true);
  const completed = singles(first);
  assert.ok(completed.includes(sub));
  store = open();
  let round = store.nextRound();
  for (let i = 0; i < 8; i++) {
    assert.ok(singles(round).every(id => !completed.includes(id)));
    noPairRepeats(first, round);
    assert.deepEqual({ ...store.state().rotation.singles },
      Object.fromEntries(completed.map(id => [id, 1])));
    round = store.redeal();
  }
  store = open();
  assert.deepEqual(Array.from(store.state().rotation.lastSingles), completed);
  store.clearToday();
  assert.equal(store.state().round, null);
  assert.equal(Object.keys(store.state().rotation.singles).length, 0);
  assert.equal(Object.keys(store.state().rotation.lastPartners).length, 0);
});

test('lineup changes, short courts and 2 vs 1 keep valid matches and waiting priority', () => {
  const store = session(7)();
  store.setCourts(1);
  const first = store.nextRound();
  assert.equal(first.matches.length, 1);
  assert.equal(first.waiting.length, 3);
  const second = store.nextRound();
  assert.ok(Array.from(first.waiting).every(p => second.waiting.every(q => p.id !== q.id)));
  noPairRepeats(first, second);

  store.setCourts(0);
  store.setTwoOne(true);
  const third = store.redeal();
  assert.equal(third.waiting.length, 0);
  assert.equal(third.matches[1].type, 'twoone');
  const fourth = store.nextRound();
  noPairRepeats(third, fourth);
  assert.equal(Object.keys(store.state().rotation.singles).length, 0);
  store.setHere(7, false);
  const fifth = store.redeal();
  assert.equal(new Set(allIds(fifth)).size, 6);
  assert.ok(!allIds(fifth).includes(7));
  assert.equal(singles(fifth).length, 2);
});

test('three players: the previous waiter plays, and the 2 vs 1 pair can change', () => {
  const store = session(3)();
  let prev = store.nextRound();
  for (let i = 0; i < 12; i++) {
    const round = store.nextRound();
    assert.ok(singles(round).includes(prev.waiting[0].id));
    prev = round;
  }
  store.setTwoOne(true);
  const round = store.redeal();
  const next = store.nextRound();
  assert.equal(next.matches[0].type, 'twoone');
  noPairRepeats(round, next);
});
