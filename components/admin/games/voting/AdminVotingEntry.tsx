"use client";
import Link from "next/link";
import AppShell from "@/components/ui/AppShell";
import { useAdminGamesGames } from "@/src/hooks/useAdminGamesGames";
import AdminVotingListScreen from "./AdminVotingListScreen";
export default function AdminVotingEntry() {
  const { games, isLoading, error } = useAdminGamesGames();
  const voting = games.filter(item => item.gameType === "votazioni");
  if (!isLoading && !error && voting.length === 1) return <AdminVotingListScreen gameId={voting[0].id} />;
  return <AppShell><main className="space-y-4 pb-20">
    <h1 className="text-2xl font-black uppercase">Elenco votazioni</h1>
    {isLoading ? <p>Caricamento votazioni...</p> : error ? <p role="alert">{error}</p> : voting.length === 0 ? <p>Nessun gioco di votazione configurato.</p> : voting.map(item => <Link className="block rounded-xl border p-4 font-bold" key={item.id} href={`/admin/games/giochi/${encodeURIComponent(item.id)}/votazioni`}>{item.name}</Link>)}
    <Link href="/admin/votazioni/catalogo" className="block text-sm font-bold">Gestisci catalogo votazioni</Link>
  </main></AppShell>;
}
