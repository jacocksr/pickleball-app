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

function opponents(round) {
  return Array.from(round.matches).flatMap(m =>
    Array.from(m.a).flatMap(a => Array.from(m.b).map(b => [a.id,b.id].sort((a,b)=>a-b).join(':'))));
}
function key(a,b) { return JSON.stringify([String(a),String(b)].sort()); }
function accumulate(map, links) {
  links.forEach(pair => { const k=key(...pair.split(':')); map[k]=(map[k]||0)+1; });
}

test('four and eight players cover all partners and opponents across a complete rotation', () => {
  for (const n of [4,8]) for (let seed=1;seed<=12;seed++) {
    const P=session(n,seed)(), withPlayers=new Set(), againstPlayers=new Set();
    let prev;
    for(let i=0;i<n-1;i++){
      const round=P.nextRound();
      for(const pair of pairs(round)) {
        assert.ok(!withPlayers.has(pair),'partner repeated before full rotation');
        withPlayers.add(pair);
      }
      for(const pair of opponents(round)) againstPlayers.add(pair);
      if(prev)noPairRepeats(prev,round);
      prev=round;
    }
    assert.equal(withPlayers.size,n*(n-1)/2);
    assert.equal(againstPlayers.size,n*(n-1)/2);
  }
});

test('12–20 players: high partner diversity and all opponents, no omitted players', () => {
  for (const n of [12,16,20]) for (let seed=1;seed<=8;seed++) {
    const P=session(n,seed)(), withPlayers=new Set(), againstPlayers=new Set();
    let prev;
    for(let i=0;i<n-1;i++){
      const r=P.nextRound();
      assert.equal(new Set(allIds(r)).size,n);
      pairs(r).forEach(x=>withPlayers.add(x));
      opponents(r).forEach(x=>againstPlayers.add(x));
      if(prev)noPairRepeats(prev,r);
      prev=r;
    }
    assert.ok(withPlayers.size>=n*(n-1)/2-2,'near complete partner coverage');
    assert.equal(againstPlayers.size,n*(n-1)/2);
  }
});

test('session history counts hand-edited opponents and partners exactly once after advance, not re-deal', () => {
  const open=session(8,3);
  let P=open(), first=P.nextRound();
  const initial=JSON.stringify(P.state().rotation);
  P.redeal(); P.redeal();
  assert.equal(JSON.stringify(P.state().rotation),initial);
  const r=P.state().round;
  assert.ok(P.swap(r.matches[0].a[0].id,r.matches[1].b[0].id).ok);
  assert.ok(P.swap(r.matches[0].a[1].id,r.matches[0].b[1].id).ok);
  const partners={}, foes={};
  accumulate(partners,pairs(r));accumulate(foes,opponents(r));
  P=open();
  P.nextRound();
  assert.deepEqual({...P.state().rotation.partners},partners);
  assert.deepEqual({...P.state().rotation.opponents},foes);
  assert.ok(Object.keys(foes).every(k=>P.state().rotation.lastOpponents[k]));
  const snapshot=JSON.stringify(P.state().rotation);
  P.redeal();P=open();P.redeal();
  assert.equal(JSON.stringify(P.state().rotation),snapshot);
  // Explicit Next round with a changed attendance list records the finished
  // round instead of discarding it; unplayed re-deals still do not count.
  const finished=P.state().round;
  accumulate(partners,pairs(finished));accumulate(foes,opponents(finished));
  P.setHere(8,false);
  assert.ok(P.stale());
  P.nextRound();
  assert.deepEqual({...P.state().rotation.partners},partners);
  assert.deepEqual({...P.state().rotation.opponents},foes);
  P.clearToday();
  assert.deepEqual({...P.state().rotation.partners},{});
  assert.deepEqual({...P.state().rotation.opponents},{});
});

test('ranked mode avoids stacked matches and remembers variety; no ratings required for new players', () => {
  const open=session(4,2), ratings={1:1700,2:1600,3:1000,4:900};
  let P=open();
  assert.equal(P.ranked(),false);
  P.setRanked(true);
  const distinct=new Set();
  for(let i=0;i<12;i++){
    const round=P.nextRound(false,ratings), m=round.matches[0];
    assert.equal(round.ranked,true);
    const gap=Math.abs(m.a.reduce((s,p)=>s+ratings[p.id],0)-m.b.reduce((s,p)=>s+ratings[p.id],0))/2;
    assert.ok(gap<=100,'two high-rated players must not be stacked against two low-rated players');
    pairs(round).forEach(x=>distinct.add(x));
  }
  assert.ok(distinct.size>=4,'balanced mode still mixes partners');
  P=open();
  assert.equal(P.ranked(),true);
  P.setRanked(false);
  assert.equal(P.nextRound().ranked,false);
  P.setRanked(true);
  assert.equal(new Set(allIds(P.nextRound(false,{1:1200}))).size,4);
});

test('ranked mode balances courts significantly while retaining every player and fair waiting/singles', () => {
  const n=18, ratings=Object.fromEntries(Array.from({length:n},(_,i)=>[i+1,800+i*45]));
  function run(ranked){
    const P=session(n,27)();P.setRanked(ranked);
    let gap=0, courts=0;
    for(let i=0;i<12;i++){
      let r=P.nextRound(false,ratings);
      assert.equal(new Set(allIds(r)).size,n);
      for(const m of r.matches.filter(m=>m.type==='doubles')){
        gap+=Math.abs(m.a.reduce((s,p)=>s+ratings[p.id],0)-m.b.reduce((s,p)=>s+ratings[p.id],0))/2;courts++;
      }
    }
    const counts=Array.from({length:n},(_,i)=>P.state().rotation.singles[i+1]||0);
    assert.ok(Math.max(...counts)-Math.min(...counts)<=1);
    return gap/courts;
  }
  const normal=run(false), balanced=run(true);
  assert.ok(balanced<normal*0.5,JSON.stringify({normal,balanced}));
});

test('restart begins a fresh six-player cycle, preserves preferences and logged data, and persists', () => {
  const open = session(6, 17);
  let P = open();
  P.setRanked(true);
  const ratings = {1:1700,2:1600,3:1100,4:1050,5:950,6:900};
  for(let i=0;i<8;i++) P.nextRound(false, ratings);
  assert.ok(Object.keys(P.state().rotation.partners).length > 0);
  const old = P.state().round;
  old.matches[0].winner = 'a';
  const logged = {id: old.matches[0].id, winner:'a', score_a:11, score_b:7};
  P.state().games.push(logged);
  const lineup = JSON.stringify(P.state().here);
  const next = P.restartRotation(ratings);
  assert.notEqual(next.id,old.id);
  assert.equal(next.ranked,true);
  assert.equal(JSON.stringify(P.state().here),lineup);
  assert.equal(new Set(allIds(next)).size,6);
  assert.ok(Object.values(P.state().rotation).every(x=>Object.keys(x).length===0));
  assert.equal(JSON.stringify(P.state().games),JSON.stringify([logged]));
  P = open();
  assert.equal(P.state().round.id,next.id);
  assert.ok(Object.values(P.state().rotation).every(x=>Object.keys(x).length===0));
  assert.equal(JSON.stringify(P.state().games),JSON.stringify([logged]));
  P.nextRound(false, ratings);
  const partners={}, foes={};
  accumulate(partners,pairs(next)); accumulate(foes,opponents(next));
  assert.deepEqual({...P.state().rotation.partners},partners);
  assert.deepEqual({...P.state().rotation.opponents},foes);
});

test('restart of an unplayed limited-court round does not charge extra waits or drop roster', () => {
  const P=session(7)();
  P.setCourts(1);
  P.nextRound();
  P.nextRound();
  const snapshot=P.state().snap;
  P.restartRotation();
  assert.equal(P.courts(),1);
  assert.equal(JSON.stringify(P.state().snap),JSON.stringify(snapshot));
  assert.equal(Object.values(P.state().sits).reduce((sum,n)=>sum+n,0),6);
  assert.equal(P.here().length,7);
  assert.ok(Object.values(P.state().rotation).every(x=>Object.keys(x).length===0));
  for(let id=3;id<=7;id++)P.setHere(id,false);
  const before=JSON.stringify(P.state());
  assert.equal(P.restartRotation(),null);
  assert.equal(JSON.stringify(P.state()),before);
});
