// Rota fina: lógica em functions/_lib/membros.js (cursos)
import { handleMembros } from "../../../_lib/membros.js";

export async function onRequest(context) {
  return handleMembros(context, "cursos");
}
