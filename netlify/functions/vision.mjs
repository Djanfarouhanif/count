// Fonction serverless Netlify — photos ajoutées au Vision Board (stockées à part des données du budget).
//   GET    /api/vision?id=…  -> l'image
//   PUT    /api/vision?id=…  -> enregistre l'image (JPEG réduit par le téléphone, 5 Mo max)
//   DELETE /api/vision?id=…  -> la supprime
import { getStore } from "@netlify/blobs";

export default async (req) => {
  const id = new URL(req.url).searchParams.get("id") || "";
  if (!/^[a-z0-9]{4,40}$/i.test(id)) return Response.json({ error: "id invalide" }, { status: 400 });
  const store = getStore("vision");

  if (req.method === "GET") {
    const r = await store.getWithMetadata(id, { type: "arrayBuffer" });
    if (!r) return new Response("Introuvable", { status: 404 });
    return new Response(r.data, { headers: {
      "Content-Type": (r.metadata && r.metadata.type) || "image/jpeg",
      "Cache-Control": "public, max-age=31536000, immutable" } });
  }
  if (req.method === "PUT") {
    const buf = await req.arrayBuffer();
    if (!buf.byteLength || buf.byteLength > 5_000_000) return Response.json({ error: "taille invalide" }, { status: 413 });
    await store.set(id, buf, { metadata: { type: req.headers.get("content-type") || "image/jpeg" } });
    return Response.json({ ok: true });
  }
  if (req.method === "DELETE") {
    await store.delete(id);
    return Response.json({ ok: true });
  }
  return Response.json({ error: "méthode non autorisée" }, { status: 405 });
};
