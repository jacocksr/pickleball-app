/* Doubles Elo for approved pickup results. Rating is derived, so edits and removals replay
   the same history on every device rather than applying a second adjustment. */
const clubDay = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
const initial = 1000, step = 24;

export function leagueStandings(games, activePlayers, reportId = null) {
  const history = [];
  const players = new Map();
  function player(p) {
    if (!players.has(p.id)) players.set(p.id, { id: p.id, rating: initial, wins: 0, losses: 0, days: new Set(), partners: new Set() });
    return players.get(p.id);
  }
  let ratedGames = 0;
  for (const g of games.slice().sort((a, b) => a.ts - b.ts || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    if (g.a.length !== 2 || g.b.length !== 2 || new Set(g.a.concat(g.b).map(p => p.id)).size !== 4) continue;
    const a = g.a.map(player), b = g.b.map(player), day = clubDay.format(g.ts);
    const expected = 1 / (1 + Math.pow(10, (b[0].rating + b[1].rating - a[0].rating - a[1].rating) / 800));
    const delta = step * ((g.winner === 'a' ? 1 : 0) - expected);
    for (const [team, won, change] of [[a, g.winner === 'a', delta], [b, g.winner === 'b', -delta]]) {
      team.forEach((p, i) => {
        const before = p.id === reportId ? Math.round(p.rating) : null;
        p.rating += change;
        if (won) p.wins++; else p.losses++;
        p.days.add(day);
        p.partners.add(team[1 - i].id);
        if (before !== null) {
          const side = team === a ? 'a' : 'b', other = side === 'a' ? 'b' : 'a';
          const elo = Math.round(p.rating);
          history.push({ ts: g.ts, won, scored: g['score_' + side], conceded: g['score_' + other], elo, change: elo - before });
        }
      });
    }
    ratedGames++;
  }
  const rows = Array.from(players.values()).filter(p => activePlayers.has(p.id)).map(p => ({
    id: p.id, name: activePlayers.get(p.id), elo: Math.round(p.rating), wins: p.wins, losses: p.losses,
    games: p.wins + p.losses, sessions: p.days.size, partners: p.partners.size,
    provisional: p.wins + p.losses < 10 || p.days.size < 3 || p.partners.size < 3
  }));
  if (reportId !== null) return { name: activePlayers.get(reportId), startingElo: initial, player: rows.find(p => p.id === reportId) || null, history };
  rows.sort((a, b) => Number(a.provisional) - Number(b.provisional) || b.elo - a.elo || a.name.localeCompare(b.name) || a.id - b.id);
  return { ratedGames, rows };
}
