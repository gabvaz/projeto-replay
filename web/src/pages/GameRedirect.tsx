import { Navigate, useParams } from "react-router";
import { ALL_COURTS } from "../../../src/game";
import { paths } from "../routes";

/** /jogo/:arena/:quadra/:dia/:horas (link do grupo, com prévia feita no servidor) → a quadra já filtrada. */
export function GameRedirect() {
  const { arena = "", court = "", date = "", hours = "" } = useParams();
  const page = court === ALL_COURTS ? paths.arena(arena) : paths.court(arena, court);
  return <Navigate to={`${page}?${new URLSearchParams({ d: date, h: hours })}`} replace />;
}
