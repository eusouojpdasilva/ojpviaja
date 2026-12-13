// Rota fina: lógica em functions/_lib/membros.js (auth/verify)
import { handleMembros } from "../../../_lib/membros.js";

export async function onRequest(context) {
  return handleMembros(context, "auth/verify");
}
