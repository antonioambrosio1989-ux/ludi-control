import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
const read = p => readFileSync(new URL("../" + p, import.meta.url), "utf8");
test("dashboard: accessi unici a classifica, fotogallery e votazioni", () => {
  const s = read("components/admin/AdminDashboard.tsx");
  for (const route of ["classifica", "fotogallery", "votazioni"]) {
    assert.equal(s.split('href: "/admin/' + route + '"').length, 2);
    assert.ok(existsSync(new URL("../app/admin/" + route + "/page.tsx", import.meta.url)));
  }
});
test("separazione amministrativa senza dividere il catalogo permanente", () => {
  const s = read("components/admin/games/AdminGamesScreen.tsx");
  assert.match(s, /games.filter\(\(game\) => \(game.gameType === "votazioni"\) === isVoting\)/);
  assert.match(s, /useAdminGamesCatalogController\(\{\s*games,/);
  assert.match(s, /AdminFreeGameAccessSection games=\{sectionGames\}/);
  assert.match(s, /!isVoting && <AdminGamesSeasonSection/);
  assert.match(read("app/admin/votazioni/page.tsx"), /section="voting"/);
});
test("posizione e limiti frecce riferiti al catalogo globale", () => {
  const s = read("components/admin/games/AdminGamesCatalogSection.tsx");
  assert.match(s, /visibleOrderedGames.map/);
  assert.match(s, /orderedGames\[0\]\?\.id === game.id/);
  assert.match(s, /orderedGames\[orderedGames.length - 1\]\?\.id === game.id/);
  assert.match(s, /orderedGames.findIndex/);
});
test("route pregresse e guardia admin conservate, ritorno a votazioni", () => {
  assert.match(read("app/admin/layout.tsx"), /<AdminGuard>/);
  assert.match(read("components/admin/games/voting/AdminVotingListScreen.tsx"), /router.push\("\/admin\/votazioni"\)/);
  assert.match(read("components/control/ControlSidebar.tsx"), /if \(legacyVoting\) return href === "\/admin\/votazioni"/);
  for (const path of ["page.tsx", "[pollId]/page.tsx", "[pollId]/demo/page.tsx"]) {
    assert.ok(existsSync(new URL("../app/admin/games/giochi/[gameId]/votazioni/" + path, import.meta.url)));
  }
});
