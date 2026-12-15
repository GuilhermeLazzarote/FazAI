// Proxy da IA: só responde a usuário LOGADO no FazAI (token do Supabase) com plano ativo.
// Modelo Opus (o da Mesa de Produção) só para quem tem a Mesa liberada. Cada chamada fica registrada em mesa_uso.
const SB_URL = process.env.SUPABASE_URL || 'https://oohdanesmqwmgdsnpvrk.supabase.co';
const SB_ANON = process.env.SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9vaGRhbmVzbXF3bWdkc25wdnJrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU1OTM0MzcsImV4cCI6MjA5MTE2OTQzN30.RjW-9ZNJUIvhSviq4AEllE-B75av9-xE5yEErngNU8Y'; // chave pública (anon), a mesma do app.html
const ADMIN_EMAIL = 'g.lazzarote@hotmail.com';
const MODELOS = /^claude-(opus|sonnet|haiku)-/;

const sbHeaders = token => ({ apikey: SB_ANON, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' });
async function usuario(token) {
  const r = await fetch(SB_URL + '/auth/v1/user', { headers: sbHeaders(token) });
  if (!r.ok) return null;
  return r.json();
}
async function perfil(token, id) {
  const r = await fetch(SB_URL + '/rest/v1/profiles?select=plan,plan_expires_at&id=eq.' + encodeURIComponent(id), { headers: sbHeaders(token) });
  if (!r.ok) return null;
  const a = await r.json();
  return a && a[0];
}
// O modelo da Mesa (Opus) só roda dentro de uma leitura registrada e até o teto de gasto dela. Devolve 'ok' ou o motivo da recusa.
async function iaPode(token, leitura) {
  const r = await fetch(SB_URL + '/rest/v1/rpc/mesa_ia_pode', { method: 'POST', headers: sbHeaders(token), body: JSON.stringify({ p_leitura: leitura }) });
  if (!r.ok) return 'Não deu para conferir a leitura. Tente de novo.';
  return await r.json();
}
async function registrarUso(token, modelo, tin, tout, leitura) {
  try {
    const linha = { modelo, tokens_in: tin || 0, tokens_out: tout || 0 };
    if (leitura) linha.leitura = leitura; // leitura cobrada a que este gasto pertence
    await fetch(SB_URL + '/rest/v1/mesa_uso', { method: 'POST', headers: Object.assign({ Prefer: 'return=minimal' }, sbHeaders(token)),
      body: JSON.stringify(linha) });
  } catch (e) {}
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
  const admin = String(u.email || '').toLowerCase() === ADMIN_EMAIL;
  if (!admin) {
    const p = await perfil(token, u.id).catch(() => null);
    const plano = (p && p.plan) || 'free';
    if (plano !== 'free' && p && p.plan_expires_at && new Date(p.plan_expires_at) < new Date())
      return res.status(402).json({ error: 'Seu plano venceu. Renove para continuar usando a IA.' });
  }

  const body = req.body || {};
  const lt = String(req.headers['x-leitura'] || '');
  const leitura = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(lt) ? lt : null;
  if (body.model && !MODELOS.test(String(body.model))) return res.status(400).json({ error: 'Modelo não permitido.' });
  if (/opus/.test(String(body.model || '')) && !admin) {
    const pode = await iaPode(token, leitura).catch(() => 'Não deu para conferir a leitura. Tente de novo.');
    if (pode !== 'ok') return res.status(403).json({ error: String(pode) });
  }
  if (+body.max_tokens > 32000) body.max_tokens = 32000;
  const stream = body.stream === true;
  if (!stream) delete body.stream;

  try {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      return res.status(response.status).json({ error: data?.error?.message || 'Erro na API' });
    }
    if (!stream) {
      const data = await response.json();
      await registrarUso(token, body.model, data?.usage?.input_tokens, data?.usage?.output_tokens, leitura);
      return res.status(200).json(data);
    }
    // resposta em fluxo: repassa os eventos como chegam (a conexão não fica muda em leitura longa) e soma os tokens
    res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
    const dec = new TextDecoder();
    let rabo = '', tin = 0, tout = 0;
    const leitor = response.body.getReader();
    try {
      for (;;) {
        const { done, value } = await leitor.read();
        if (done) break;
        res.write(value);
        const t = rabo + dec.decode(value, { stream: true });
        let m;
        const ri = /"input_tokens":(\d+)/g, ro = /"output_tokens":(\d+)/g;
        while ((m = ri.exec(t))) tin = Math.max(tin, +m[1]);
        while ((m = ro.exec(t))) tout = Math.max(tout, +m[1]);
        rabo = t.slice(-40);
      }
    } catch (e) {
      try { res.write('event: error\ndata: ' + JSON.stringify({ type: 'error', error: { type: 'api_error', message: 'Leitura interrompida: ' + e.message } }) + '\n\n'); } catch (e2) {}
    }
    await registrarUso(token, body.model, tin, tout, leitura);
    return res.end();
  } catch (err) {
    if (res.headersSent) { try { res.end(); } catch (e) {} return; }
    return res.status(500).json({ error: err.message });
  }
}
