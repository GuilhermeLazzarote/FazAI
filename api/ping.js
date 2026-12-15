// Mantém o banco acordado: o plano gratuito do Supabase pausa o projeto sem uso. Chamado uma vez por dia pelo agendador da Vercel.
const SB_URL = process.env.SUPABASE_URL || 'https://oohdanesmqwmgdsnpvrk.supabase.co';
const SB_ANON = process.env.SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9vaGRhbmVzbXF3bWdkc25wdnJrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU1OTM0MzcsImV4cCI6MjA5MTE2OTQzN30.RjW-9ZNJUIvhSviq4AEllE-B75av9-xE5yEErngNU8Y'; // chave pública (anon)
export default async function handler(req, res) {
  try {
    const r = await fetch(SB_URL + '/rest/v1/mesa_release?select=id&limit=1', { headers: { apikey: SB_ANON, Authorization: 'Bearer ' + SB_ANON } });
    return res.status(200).json({ ok: r.ok, banco: r.status });
  } catch (e) { return res.status(200).json({ ok: false, erro: String(e.message || e) }); }
}
