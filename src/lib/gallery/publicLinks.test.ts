import { describe, expect, it, vi } from "vitest";
vi.mock("server-only",()=>({}));
vi.mock("@/src/lib/firebaseAdmin",()=>({adminDb:{}}));
import {buildGalleryMatchSlug,galleryRouteCompetition,uniqueGalleryPaths} from "./publicLinks";
describe("Fotogallery canonical links",()=>{
  it("preserves home-away order",()=>{
    const mkd={shortName:"MKD",name:"Milton Keynes"}, bla={shortName:"BLA",name:"Blackpool"};
    expect(buildGalleryMatchSlug(mkd,bla)).toBe("mkd-bla");
    expect(buildGalleryMatchSlug(bla,mkd)).toBe("bla-mkd");
  });
  it("matches public normalization",()=>expect(buildGalleryMatchSlug({name:"Étoile d’Or"},{shortName:" A.C. "})).toBe("etoiledor-ac"));
  it("rejects missing codes",()=>expect(buildGalleryMatchSlug({},{shortName:"BLA"})).toBeUndefined());
  it("uses real final tournament identifiers",()=>{
    expect(galleryRouteCompetition("regular","league-one")).toBe("league-one");
    expect(galleryRouteCompetition("final","league-one","conferenceLeague")).toBe("conference-league");
    expect(galleryRouteCompetition("final","championship","championsLeague")).toBe("champions-league");
    expect(galleryRouteCompetition("final","premier-league","europaLeague")).toBe("europa-league");
    expect(galleryRouteCompetition("final","premier-league","ludiFootballLeagueCup")).toBe("ludi-football-league-cup");
    expect(galleryRouteCompetition("final","league-one","unknown")).toBeUndefined();
  });
  it("keeps existing links when a distinct return match or final is added",()=>{
    const first={id:"a",path:"/fotogallery/league-one/mkd-bla"};
    const result=uniqueGalleryPaths([first,{id:"b",path:"/fotogallery/league-one/bla-mkd"},{id:"c",path:"/fotogallery/conference-league/mkd-bla"}]);
    expect(result.size).toBe(3);expect(result.get("a")).toBe(first.path);
  });
  it("fails closed for ambiguous paths instead of creating suffixes",()=>{
    const result=uniqueGalleryPaths([{id:"a",path:"/fotogallery/league-one/mkd-bla"},{id:"b",path:"/fotogallery/league-one/mkd-bla"},{id:"c",path:"/fotogallery/league-one/bla-mkd"}]);
    expect([...result]).toEqual([["c","/fotogallery/league-one/bla-mkd"]]);
  });
});
