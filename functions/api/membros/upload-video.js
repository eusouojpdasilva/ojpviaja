// Endpoint temporario de upload de videos das aulas para o R2 privado.
// Protegido por segredo em variavel de ambiente; remover apos o uso.
export async function onRequest(context) {
  const { request, env } = context;
  const secret = env.UPLOAD_VIDEO_SECRET;
  if (!secret || request.headers.get("x-upload-secret") !== secret) {
    return new Response("unauthorized", { status: 401 });
  }
  const url = new URL(request.url);
  const action = url.searchParams.get("action");
  const key = url.searchParams.get("key") || "";
  if (!/^curso-muse\/aula\d{2}\.mp4$/.test(key)) {
    return new Response("bad key", { status: 400 });
  }
  const bucket = env.MEMBROS_VIDEOS;
  try {
    if (action === "create") {
      const mp = await bucket.createMultipartUpload(key, { httpMetadata: { contentType: "video/mp4" } });
      return Response.json({ uploadId: mp.uploadId });
    }
    const uploadId = url.searchParams.get("uploadId");
    const mp = bucket.resumeMultipartUpload(key, uploadId);
    if (action === "part") {
      const n = parseInt(url.searchParams.get("partNumber"), 10);
      const part = await mp.uploadPart(n, request.body);
      return Response.json({ partNumber: part.partNumber, etag: part.etag });
    }
    if (action === "complete") {
      const parts = await request.json();
      await mp.complete(parts);
      const head = await bucket.head(key);
      return Response.json({ ok: true, size: head ? head.size : null });
    }
    if (action === "abort") {
      await mp.abort();
      return Response.json({ ok: true });
    }
    return new Response("bad action", { status: 400 });
  } catch (e) {
    return Response.json({ error: String(e && e.message || e) }, { status: 500 });
  }
}
