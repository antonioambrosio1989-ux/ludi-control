import {createRoot} from "react-dom/client";
import PlayerResidualCleanupPanel from "../../components/admin/players/PlayerResidualCleanupPanel";
const mode=new URLSearchParams(location.search).get("mode");
const demo=mode==="async"?"async":mode==="demo"?true:undefined;
createRoot(document.getElementById("root")!).render(
 <main><h1>Ludi Control - Collaudo A4B</h1><p>Solo emulatori locali, dati sintetici.</p>
 <PlayerResidualCleanupPanel competitionId="league-one" autonomousDemo={demo}/></main>
);
