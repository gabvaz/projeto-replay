import { SponsorsManager, type Sponsor, type SponsorApi } from "../../shared/sponsors";
import { Card, PageHeader } from "../../shared/ui";
import { get, portalFetch } from "../api";

const api: SponsorApi = {
  key: ["portal", "sponsors"],
  list: () => get<{ sponsors: Sponsor[] }>("/sponsors"),
  create: (body) => portalFetch("/sponsors", "POST", body),
  image: (id, body) => portalFetch(`/sponsors/${id}/image`, "PUT", body),
  patch: (id, body) => portalFetch(`/sponsors/${id}`, "PATCH", body),
  layout: (items, format) => portalFetch("/sponsors/layout", "PUT", { items, format }),
  remove: (id) => portalFetch(`/sponsors/${id}`, "DELETE"),
};

/** Portal da arena: os patrocinadores dela, gravados nos replays. */
export function SponsorsPage() {
  return (
    <>
      <PageHeader title="Patrocinadores" subtitle="Logos que aparecem nos replays da sua arena, no lugar que você escolher" />
      <Card>
        <SponsorsManager api={api} />
      </Card>
    </>
  );
}
