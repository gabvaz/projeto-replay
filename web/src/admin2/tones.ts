import type { EquipmentStatus, VenueStatus } from "../admin/api";

/*
 * Cores de status do painel novo. Vermelho só pra problema (offline, atraso, falha);
 * no painel atual "Ativa" e "Instalado" usavam o tom `lime`, que no tema é o vermelho REC.
 */
export const VENUE_TONE: Record<VenueStatus, "ready" | "blue" | "amber" | "zinc"> = {
  active: "ready",
  onboarding: "blue",
  paused: "amber",
  churned: "zinc",
};

export const EQUIPMENT_TONE: Record<EquipmentStatus, "ready" | "zinc" | "amber" | "red"> = {
  installed: "ready",
  stock: "zinc",
  maintenance: "amber",
  lost: "red",
  retired: "zinc",
};
