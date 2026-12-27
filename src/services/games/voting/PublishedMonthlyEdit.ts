import type { VotingCandidate } from "../../../types/GamesVoting";
const identityFields = ["id","label","playerId","teamId","teamName","description"] as const;
const mediaFields = ["imageUrl","videoUrl","coverUrl"] as const;
export function mergePublishedMonthlyCandidates(
  current: readonly VotingCandidate[],
  incoming: readonly VotingCandidate[],
  primary: "imageUrl" | "videoUrl",
) {
  if (current.length !== incoming.length) throw Error("PUBLISHED_CANDIDATES_LOCKED");
  // Same ordered IDs and same immutable candidate metadata. Copy only media.
  return current.map((candidate,index) => {
    const next = incoming[index];
    if (!next || identityFields.some(field => (candidate[field] ?? "") !== (next[field] ?? ""))) throw Error("PUBLISHED_CANDIDATES_LOCKED");
    if (!next[primary]?.trim()) throw Error("CANDIDATE_MEDIA_REQUIRED");
    const result = {...candidate};
    for (const field of mediaFields) {
      const value = next[field]?.trim();
      if (value && value !== candidate[field]) {
        let url: URL;
        try { url = new URL(value); } catch { throw Error("INVALID_MEDIA_URL"); }
        if (url.protocol !== "https:" || url.username || url.password) throw Error("INVALID_MEDIA_URL");
      }
      if (value) result[field] = value;
      else delete result[field];
    }
    return result;
  });
}
export function amendedMonthlyWindow(currentOpen: number,currentClose:number,nextOpen:number,now:number) {
  if (!Number.isSafeInteger(nextOpen) || nextOpen <= 0) throw Error("INVALID_VOTING_WINDOW");
  if (nextOpen === currentOpen) return { opensAtMs:currentOpen,closesAtMs:currentClose };
  if (now >= currentClose) throw Error("VOTING_ALREADY_ENDED");
  const closesAtMs=nextOpen+3*24*60*60*1000;
  if (!Number.isSafeInteger(closesAtMs) || closesAtMs<=now) throw Error("INVALID_VOTING_WINDOW");
  return { opensAtMs:nextOpen,closesAtMs };
}
