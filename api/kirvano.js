// Webhook da Kirvano. Dois usos:
//  1) produto de CRÉDITO da Mesa (tabela mesa_produtos): a compra aprovada vira saldo na conta do comprador; reembolso/chargeback estorna;
//  2) produtos de assinatura antigos (starter/pro/office): mudam o plano do perfil.
// Sem dependências: fala com o Supabase por REST usando a chave de serviço. Todo webhook recebido fica em mesa_webhook_log.
const SB_URL = process.env.SUPABASE_URL || 'https://oohdanesmqwmgdsnpvrk.supabase.co';
const SB_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY; // service_role (não a anon)
const KIRVANO_TOKEN = process.env.KIRVANO_TOKEN;

const PLANOS = {
  'c8343685-8080-4783-8ae3-473a9215ba58': 'starter',
  '921de17f-e968-48e6-975f-644b3e283e4e': 'pro',
  '91341bf2-4f37-45ef-8ea2-eb4abda2ac49': 'office',
  ...(process.env.KIRVANO_PRODUCT_STARTER ? { [process.env.KIRVANO_PRODUCT_STARTER]: 'starter' } : {}),
  ...(process.env.KIRVANO_PRODUCT_PRO ? { [process.env.KIRVANO_PRODUCT_PRO]: 'pro' } : {}),
  ...(process.env.KIRVANO_PRODUCT_OFFICE ? { [process.env.KIRVANO_PRODUCT_OFFICE]: 'office' } : {}),
};

const cab = extra => Object.assign({ apikey: SB_SERVICE_KEY, Authorization: 'Bearer ' + SB_SERVICE_KEY, 'Content-Type': 'application/json' }, extra || {});
async function sb(metodo, caminho, corpo, prefer) {
  const r = await fetch(SB_URL + '/rest/v1/' + caminho, { method: metodo, headers: cab(prefer ? { Prefer: prefer } : null), body: corpo ? JSON.stringify(corpo) : undefined });
  const t = await r.text();
  if (!r.ok) throw new Error('Supabase ' + r.status + ': ' + t.slice(0, 200));
  return t ? JSON.parse(t) : null;
}
const registrar = (evento, corpo, resultado) => sb('POST', 'mesa_webhook_log', { evento: String(evento || '').slice(0, 80), corpo, resultado: String(resultado).slice(0, 300) }, 'return=minimal').catch(() => {});

// A Kirvano manda o evento em maiúsculas (SALE_APPROVED…); o código antigo esperava "purchase.approved". Aceita os dois jeitos.
const tipoDe = ev => {
  const e = String(ev || '').toUpperCase();
  if (/REFUND|CHARGEBACK|REEMBOLS|ESTORN/.test(e)) return 'estorno';
  if (/CANCEL|EXPIRED|OVERDUE/.test(e)) return 'cancelou';
  if (/APPROVED|ACTIVATED|PAID|RENEW/.test(e)) return 'aprovou';
  return 'outro';
};
const produtosDe = b => {
  const ids = new Set();
  const poe = v => { if (v) ids.add(String(v)); };
  poe(b?.product?.id); poe(b?.subscription?.product_id); poe(b?.plan?.id);
  (Array.isArray(b?.products) ? b.products : []).forEach(p => { poe(p?.id); poe(p?.offer_id); poe(p?.product_id); });
  return [...ids];
};

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();
  if (!SB_SERVICE_KEY) return res.status(500).json({ error: 'SUPABASE_SERVICE_KEY não configurada.' });
  const token = req.headers['x-kirvano-token'] || req.headers['security-token'] || req.headers['authorization'];
  if (KIRVANO_TOKEN && token !== KIRVANO_TOKEN) return res.status(401).json({ error: 'Unauthorized' });

  const b = req.body || {};
  const evento = b.event || b.type || '';
  const tipo = tipoDe(evento);
  const email = String(b?.customer?.email || b?.buyer?.email || '').toLowerCase().trim();
  const venda = String(b?.sale_id || b?.purchase?.id || b?.checkout_id || b?.subscription?.id || b?.id || '');
  const ids = produtosDe(b);

  try {
    // ---- crédito da Mesa ----
    const lista = ids.length ? await sb('GET', 'mesa_produtos?select=product_id,credito&product_id=in.(' + ids.map(i => '"' + i.replace(/"/g, '') + '"').join(',') + ')') : [];
    if (lista && lista.length && (tipo === 'aprovou' || tipo === 'estorno')) {
      if (!email || !venda) { await registrar(evento, b, 'crédito: sem e-mail ou sem número da venda'); return res.status(200).json({ ok: false, note: 'sem_email_ou_venda' }); }
      const saida = [];
      for (const p of lista) {
        const valor = tipo === 'estorno' ? -Math.abs(+p.credito) : +p.credito;
        const r = await sb('POST', 'rpc/mesa_credito_lancar', { p_email: email, p_valor: valor, p_ref: 'kirvano:' + venda + ':' + p.product_id + (tipo === 'estorno' ? ':estorno' : ''), p_obs: 'Kirvano ' + evento });
        saida.push(p.product_id + '=' + r);
      }
      await registrar(evento, b, 'crédito ' + email + ': ' + saida.join(', '));
      return res.status(200).json({ ok: true, credito: saida });
    }

    // ---- assinaturas antigas ----
    const plano = ids.map(i => PLANOS[i]).find(Boolean);
    if (plano && email && tipo === 'aprovou') {
      const vence = new Date(Date.now() + 35 * 864e5).toISOString();
      const perfis = await sb('GET', 'profiles?select=id&email=eq.' + encodeURIComponent(email) + '&limit=1');
      if (!perfis || !perfis.length) {
        await sb('POST', 'pending_plans?on_conflict=email', { email, plan: plano, plan_expires_at: vence, kirvano_subscription_id: venda, created_at: new Date().toISOString() }, 'resolution=merge-duplicates,return=minimal');
        await registrar(evento, b, 'plano ' + plano + ' pendente para ' + email);
        return res.status(200).json({ ok: true, note: 'pending' });
      }
      await sb('PATCH', 'profiles?id=eq.' + perfis[0].id, { plan: plano, plan_expires_at: vence, kirvano_subscription_id: venda, updated_at: new Date().toISOString() }, 'return=minimal');
      await registrar(evento, b, 'plano ' + plano + ' ativado para ' + email);
      return res.status(200).json({ ok: true, plan: plano });
    }
    if (plano && email && tipo === 'cancelou') {
      await sb('PATCH', 'profiles?email=eq.' + encodeURIComponent(email), { plan: 'free', plan_expires_at: null, kirvano_subscription_id: null, updated_at: new Date().toISOString() }, 'return=minimal');
      await registrar(evento, b, 'plano cancelado para ' + email);
      return res.status(200).json({ ok: true, plan: 'free' });
    }

    await registrar(evento, b, 'ignorado: tipo ' + tipo + ', produtos ' + (ids.join(',') || 'nenhum'));
    return res.status(200).json({ ok: true, note: 'ignorado' }); // 200 para a Kirvano não reenviar
  } catch (err) {
    await registrar(evento, b, 'ERRO: ' + err.message);
    return res.status(500).json({ error: err.message });
  }
}
