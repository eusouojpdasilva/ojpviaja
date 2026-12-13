// Rota fina: lógica em functions/_lib/membros.js (webhooks/herospark)
import { handleMembros } from "../../../_lib/membros.js";

export async function onRequest(context) {
  return handleMembros(context, "webhooks/herospark");
}
