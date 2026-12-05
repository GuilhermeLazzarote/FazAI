// Proxy da IA: só responde a usuário LOGADO no FazAI (token do Supabase) com plano ativo.
// Antes qualquer pessoa podia chamar /api/claude e gastar a chave da API.
const SB_URL = process.env.SUPABASE_URL || 'https://oohdanesmqwmgdsnpvrk.supabase.co';
const SB_ANON = process.env.SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9vaGRhbmVzbXF3bWdkc25wdnJrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU1OTM0MzcsImV4cCI6MjA5MTE2OTQzN30.RjW-9ZNJUIvhSviq4AEllE-B75av9-xE5yEErngNU8Y'; // chave pública (anon), a mesma do app.html
const ADMIN_EMAIL = 'g.lazzarote@hotmail.com';
const MODELOS = /^claude-(opus|sonnet|haiku)-/;

async function usuario(token) {
  const r = await fetch(SB_URL + '/auth/v1/user', { headers: { apikey: SB_ANON, Authorization: 'Bearer ' + token } });
  if (!r.ok) return null;
  return r.json();
}
async function perfil(token, id) {
  const r = await fetch(SB_URL + '/rest/v1/profiles?select=plan,plan_expires_at&id=eq.' + encodeURIComponent(id), { headers: { apikey: SB_ANON, Authorization: 'Bearer ' + token } });
  if (!r.ok) return null;
  const a = await r.json();
  return a && a[0];
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  const apiKey = process.env.CLAUDE_API_KEY;
  if (!apiKey) return res.status(500).json({ error: 'API key não configurada.' });

  const auth = String(req.headers['authorization'] || '');
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!token) return res.status(401).json({ error: 'Faça login no FazAI para usar a IA.' });
  let u;
  try { u = await usuario(token); } catch (e) { u = null; }
  if (!u || !u.id) return res.status(401).json({ error: 'Sessão expirada. Entre de novo no FazAI.' });
  if (String(u.email || '').toLowerCase() !== ADMIN_EMAIL) {
    const p = await perfil(token, u.id).catch(() => null);
    const plano = (p && p.plan) || 'free';
    if (plano !== 'free' && p && p.plan_expires_at && new Date(p.plan_expires_at) < new Date())
      return res.status(402).json({ error: 'Seu plano venceu. Renove para continuar usando a IA.' });
  }

  const body = req.body || {};
  if (body.model && !MODELOS.test(String(body.model))) return res.status(400).json({ error: 'Modelo não permitido.' });
  if (+body.max_tokens > 32000) body.max_tokens = 32000;
  delete body.stream;

  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok) return res.status(response.status).json({ error: data?.error?.message || 'Erro na API' });
    return res.status(200).json(data);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
