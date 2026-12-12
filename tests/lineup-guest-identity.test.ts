import { describe, expect, it } from "vitest";
import { summarizeIdentityReports } from "../src/services/player/lineupIdentityReportHistory";
import { normalizeIdentityPart, resolveLineupIdentity } from "../src/services/player/lineupGuestIdentity";

const old = { id: "old", competitionId: "championship", birthYear: null };
const known = { id: "known", competitionId: "championship", birthYear: 1998 };
const foreign = { id: "foreign", competitionId: "premier", birthYear: 1998 };
const resolve = (choice?: unknown, year: number | null = null, candidates = [old, known, foreign]) =>
  resolveLineupIdentity(candidates, "championship", year, choice, 2026);

describe("Risoluzione esplicita omonimi WhatsApp", () => {
  it("normalizza accenti, maiuscole e spazi", () => {
    expect(normalizeIdentityPart("  GIÙSEPPE   MARIA ")).toBe("giuseppe maria");
  });
  it("richiede scelta anche se l'anno coincide", () => {
    expect(resolve(undefined, 1998)).toEqual({kind: "choose"});
  });
  it("richiede scelta anche con un solo omonimo senza anno", () => {
    expect(resolve(undefined, null, [old])).toEqual({kind: "choose"});
  });
  it("consente riuso esplicito senza anno e non lo aggiorna", () => {
    expect(resolve({kind: "existing", playerId: "old"}, 1999)).toEqual({kind: "existing", playerId: "old", birthYear: null});
  });
  it("consente un nuovo omonimo con anno distinto anche quando il precedente non ha anno", () => {
    expect(resolve({kind: "new", birthYear: 1999})).toEqual({kind: "new", birthYear: 1999});
  });
  it("blocca un nuovo profilo con anno uguale nella stessa competizione", () => {
    expect(() => resolve({kind: "new", birthYear: 1998})).toThrow("Esiste già");
  });
  it("blocca anno mancante, futuro, decimale o non numerico", () => {
    for (const birthYear of [null, 2027, 1999.5, "1999", 1899]) expect(() => resolve({kind: "new", birthYear})).toThrow();
  });
  it("rifiuta un ID non candidato, anche dopo eliminazione", () => {
    expect(() => resolve({kind: "existing", playerId: "missing"})).toThrow();
  });
  it("ignora gli altri campionati e rifiuta i loro ID", () => {
    expect(resolve(undefined, null, [foreign])).toEqual({kind: "new", birthYear: null});
    expect(() => resolve({kind: "existing", playerId: "foreign"})).toThrow("non è più disponibile");
    expect(resolve({kind: "new", birthYear: 1998}, null, [foreign])).toEqual({kind: "new", birthYear: 1998});
  });
  it("rifiuta una scelta incompatibile con un anno già noto", () => {
    expect(() => resolve({kind: "existing", playerId: "known"}, 1999)).toThrow("non coincide");
  });
  it("mantiene il percorso originario senza omonimi", () => {
    expect(resolve(undefined, null, [])).toEqual({kind: "new", birthYear: null});
  });
});

it("rifiuta un ID esterno anche quando è l'unico omonimo", () => {
  expect(() => resolveLineupIdentity([foreign], "championship", null, {kind:"existing", playerId:"foreign"}, 2026)).toThrow("non è più disponibile");
});
it("conta soltanto evidenze pubblicate, per ID e senza autoreti o duplicati", () => {
  const row = {status:"published",data:{homePresentPlayerIds:["old"],goals:[{scorerPlayerId:"old",type:"action"},{scorerPlayerId:"old",type:"ownGoal"},{scorerPlayerId:"known",type:"action"}]}};
  expect(summarizeIdentityReports("old", [{id:"m",data:row},{id:"m",data:row},{id:"draft",data:{...row,status:"draft"}},{id:"w",data:{...row,data:{...row.data,status:"walkover"}}}])).toEqual({appearances:1,goals:1});
});
