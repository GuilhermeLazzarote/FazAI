// Ponte da Mesa de Produção com o site: banco (Supabase, por usuário), IA (/api/claude), download e usuário.
// A Mesa chama window.claude.use('db'|'sample'|'downloads'|'user'); aqui cada um é ligado ao que o site tem.
(function () {
  const SB_URL = 'https://oohdanesmqwmgdsnpvrk.supabase.co';
  const SB_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Im9vaGRhbmVzbXF3bWdkc25wdnJrIiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzU1OTM0MzcsImV4cCI6MjA5MTE2OTQzN30.RjW-9ZNJUIvhSviq4AEllE-B75av9-xE5yEErngNU8Y';
  const sb = window.__fazaiSb || supabase.createClient(SB_URL, SB_KEY);
  const erro = (code, msg) => Object.assign(new Error(msg || code), { code });

  async function sessao() {
    const { data } = await sb.auth.getSession();
    if (!data || !data.session) { setTimeout(() => { location.href = '/mesa.html'; }, 1500); throw erro('not_granted', 'Sua sessão terminou. Entre de novo.'); }
    return data.session;
  }

  /* ---------------- banco ---------------- */
  const enc = encodeURIComponent;
  async function rest(method, query, body, prefer) {
    const s = await sessao();
    const h = { apikey: SB_KEY, Authorization: 'Bearer ' + s.access_token, 'Content-Type': 'application/json' };
    if (prefer) h.Prefer = prefer;
    const r = await fetch(SB_URL + '/rest/v1/mesa_docs' + query, { method, headers: h, body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) { const t = await r.text().catch(() => ''); throw erro(r.status === 401 || r.status === 403 ? 'not_granted' : 'db_error', 'Banco (' + r.status + '): ' + t.slice(0, 200)); }
    if (r.status === 204) return null;
    return r.json().catch(() => null);
  }
  const copia = v => JSON.parse(JSON.stringify(v === undefined ? null : v));
  const snapDoc = (id, data) => ({ id, exists: data != null, data: () => (data == null ? undefined : copia(data)) });
  const snapCol = m => { const docs = [...m.entries()].map(([id, d]) => snapDoc(id, d)); return { docs, size: docs.length, empty: !docs.length, forEach: f => docs.forEach(f) }; };

  const ouvDoc = new Map();   // 'col/id' -> Set(fn)
  const ouvCol = new Map();   // col -> {fns:Set, cache:Map|null, assin:string}
  const depois = f => Promise.resolve().then(f);
  function avisar(col, id, data) {
    const fs = ouvDoc.get(col + '/' + id);
    if (fs) fs.forEach(fn => depois(() => fn(snapDoc(id, data))));
    const c = ouvCol.get(col);
    if (c && c.cache) { if (data == null) c.cache.delete(id); else c.cache.set(id, copia(data)); c.assin = ''; c.fns.forEach(fn => depois(() => fn(snapCol(c.cache)))); }
  }
  async function lerCol(col) {
    const linhas = await rest('GET', '?select=id,data&col=eq.' + enc(col) + '&order=updated_at.asc');
    const m = new Map(); (linhas || []).forEach(l => m.set(l.id, l.data)); return m;
  }
  async function lerDoc(col, id) {
    const l = await rest('GET', '?select=data&col=eq.' + enc(col) + '&id=eq.' + enc(id) + '&limit=1');
    return l && l[0] ? l[0].data : null;
  }
  async function gravarDoc(col, id, data) {
    const d = copia(data);
    await rest('POST', '?on_conflict=owner,col,id', { col, id, data: d, updated_at: new Date().toISOString() }, 'resolution=merge-duplicates,return=minimal');
    avisar(col, id, d);
  }
  function refDoc(col, id) {
    return {
      id,
      get: async () => snapDoc(id, await lerDoc(col, id)),
      set: async data => { await gravarDoc(col, id, data); },
      update: async parte => { const a = await lerDoc(col, id); if (a == null) throw erro('not_found', 'Documento não encontrado: ' + col + '/' + id); await gravarDoc(col, id, Object.assign({}, a, copia(parte))); },
      delete: async () => { await rest('DELETE', '?col=eq.' + enc(col) + '&id=eq.' + enc(id), null, 'return=minimal'); avisar(col, id, null); },
      onSnapshot: (fn, falha) => {
        const k = col + '/' + id; if (!ouvDoc.has(k)) ouvDoc.set(k, new Set()); ouvDoc.get(k).add(fn);
        lerDoc(col, id).then(d => fn(snapDoc(id, d)), e => falha && falha(e));
        return () => { const s = ouvDoc.get(k); if (s) s.delete(fn); };
      }
    };
  }
  const novoId = () => { const a = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'; const u = crypto.getRandomValues(new Uint8Array(20)); return [...u].map(x => a[x % a.length]).join(''); };
  function refCol(col) {
    return {
      doc: id => refDoc(col, id || novoId()),
      add: async data => { const id = novoId(); await gravarDoc(col, id, data); return refDoc(col, id); },
      get: async () => snapCol(await lerCol(col)),
      onSnapshot: (fn, falha) => {
        let c = ouvCol.get(col); if (!c) { c = { fns: new Set(), cache: null, assin: '' }; ouvCol.set(col, c); }
        c.fns.add(fn);
        if (c.cache) depois(() => fn(snapCol(c.cache)));
        else lerCol(col).then(m => { c.cache = m; c.assin = JSON.stringify([...m]); c.fns.forEach(f => f(snapCol(m))); }, e => falha && falha(e));
        return () => c.fns.delete(fn);
      }
    };
  }
  const db = {
    collection: refCol,
    doc: caminho => { const p = String(caminho).split('/'); return refDoc(p[0], p.slice(1).join('/')); }
  };
  /* outra aba ou outro computador da mesma conta: confere as listas abertas a cada 2 minutos e só avisa se mudou */
  setInterval(() => {
    if (document.hidden) return;
    ouvCol.forEach((c, col) => { if (!c.cache || !c.fns.size) return; lerCol(col).then(m => { const a = JSON.stringify([...m]); if (!c.assin) { c.assin = JSON.stringify([...c.cache]); } if (a !== c.assin) { c.cache = m; c.assin = a; c.fns.forEach(f => f(snapCol(m))); } }).catch(() => {}); });
  }, 120000);

  /* ---------------- IA ---------------- */
  const MODELOS = { default: ['claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5'], quick: ['claude-haiku-5-5', 'claude-haiku-4-5-20251001', 'claude-sonnet-5'] };
  const escolhido = {};
  const SISTEMA = 'Responda SOMENTE com um único JSON válido: sem texto antes ou depois, sem comentários e sem cercas de código.';
  const b64 = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = () => no(r.error); r.readAsDataURL(blob); });
  const dorme = (ms, signal) => new Promise((ok, no) => { const t = setTimeout(ok, ms); if (signal) signal.addEventListener('abort', () => { clearTimeout(t); no(erro('cancelled', 'Cancelado')); }, { once: true }); });

  function extrairJson(txt) {
    let t = String(txt || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
    try { return JSON.parse(t); } catch (e) {}
    const i = t.search(/[\[{]/); if (i < 0) throw erro('invalid_json', 'A IA não devolveu um JSON.');
    const f = Math.max(t.lastIndexOf('}'), t.lastIndexOf(']'));
    try { return JSON.parse(t.slice(i, f + 1)); } catch (e) { throw erro('invalid_json', 'A IA devolveu um JSON incompleto.'); }
  }

  /* aviso de progresso: mostra que a IA está escrevendo (a consolidação de um caso leva minutos e a tela parecia travada) */
  const ativas = new Set(); let caixa = null, relogio = null;
  function pintar() {
    if (!ativas.size) { if (caixa) caixa.remove(); caixa = null; clearInterval(relogio); relogio = null; return; }
    if (!caixa) {
      caixa = document.createElement('div');
      caixa.style.cssText = 'position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:99999;background:#16213E;color:#fff;font:500 14px/1.4 "IBM Plex Sans",Arial,sans-serif;padding:11px 18px;border-radius:10px;box-shadow:0 12px 30px -10px rgba(0,0,0,.5);max-width:92vw;text-align:center;font-variant-numeric:tabular-nums';
      caixa.setAttribute('role', 'status'); document.body.appendChild(caixa);
    }
    let maior = 0, car = 0; ativas.forEach(c => { maior = Math.max(maior, Date.now() - c.t0); car += c.n; });
    const seg = Math.floor(maior / 1000), mm = Math.floor(seg / 60), ss = String(seg % 60).padStart(2, '0');
    caixa.textContent = (ativas.size > 1 ? ativas.size + ' leituras em andamento' : 'IA trabalhando') + ' · ' + (car ? 'já escreveu ' + (car / 1000).toFixed(1).replace('.', ',') + ' mil caracteres' : 'lendo o documento') + ' · ' + mm + ':' + ss + (seg > 240 ? ' · perto do limite de 5 min por leitura' : '');
  }
  function entrou() { const c = { t0: Date.now(), n: 0 }; ativas.add(c); if (!relogio) relogio = setInterval(pintar, 1000); pintar(); return c; }
  function saiu(c) { ativas.delete(c); pintar(); }

  async function umaChamada(modelo, conteudo, signal) {
    const s = await sessao();
    let r;
    try {
      r = await fetch('/api/claude', { method: 'POST', signal, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.access_token },
        body: JSON.stringify({ model: modelo, max_tokens: 32000, stream: true, system: SISTEMA, messages: [{ role: 'user', content: conteudo }] }) });
    } catch (e) { if (signal && signal.aborted) throw erro('cancelled', 'Cancelado'); throw erro('network', 'Sem conexão com o servidor da IA.'); }
    if (!r.ok) {
      let m = ''; try { m = (await r.json()).error || ''; } catch (e) {}
      if (typeof m !== 'string') m = JSON.stringify(m);
      if (r.status === 401 || r.status === 402 || r.status === 403) throw erro('not_granted', m || 'Sem acesso à IA.');
      if (r.status === 429 || r.status === 529 || /overloaded|rate/i.test(m)) throw erro('rate_limited', m || 'Muitas leituras ao mesmo tempo.');
      if (r.status === 404 || /model/i.test(m)) throw erro('modelo', m);
      if (r.status === 413) throw erro('too_large', 'O envio ficou grande demais para o servidor. Envie menos páginas por vez.');
      throw erro('api_error', m || ('Erro ' + r.status + ' na IA.'));
    }
    const leitor = r.body.getReader(), dec = new TextDecoder();
    let buf = '', texto = '', parada = '';
    const marca = entrou();
    try {
      for (;;) {
        const { done, value } = await leitor.read(); if (done) break;
        buf += dec.decode(value, { stream: true });
        let k;
        while ((k = buf.indexOf('\n')) >= 0) {
          const linha = buf.slice(0, k).trim(); buf = buf.slice(k + 1);
          if (!linha.startsWith('data:')) continue;
          let ev; try { ev = JSON.parse(linha.slice(5)); } catch (e) { continue; }
          if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta') { texto += ev.delta.text; marca.n = texto.length; }
          else if (ev.type === 'message_delta' && ev.delta && ev.delta.stop_reason) parada = ev.delta.stop_reason;
          else if (ev.type === 'error') { const m = (ev.error && ev.error.message) || 'Erro na IA.'; throw erro(/overloaded|rate/i.test(m + (ev.error && ev.error.type || '')) ? 'rate_limited' : 'api_error', m); }
        }
      }
    } catch (e) { if (signal && signal.aborted) throw erro('cancelled', 'Cancelado'); if (e && e.code) throw e; throw erro('network', 'A leitura foi interrompida no meio (tempo do servidor ou conexão).'); }
    finally { saiu(marca); }
    if (parada === 'max_tokens') throw erro('invalid_json', 'Resposta cortada: documento longo demais para uma leitura só.');
    if (!parada) throw erro('network', 'A leitura foi interrompida no meio (tempo do servidor ou conexão).');
    return extrairJson(texto);
  }

  const sample = {
    limits: async () => ({ images: { maxCount: 3, maxInputBytes: 900 * 1024 } }),
    json: async (prompt, opts) => {
      opts = opts || {};
      const tier = opts.modelTier === 'quick' ? 'quick' : 'default';
      const conteudo = [];
      for (const img of (opts.images || [])) conteudo.push({ type: 'image', source: { type: 'base64', media_type: img.type || 'image/jpeg', data: await b64(img) } });
      conteudo.push({ type: 'text', text: String(prompt) });
      const lista = escolhido[tier] ? [escolhido[tier]] : MODELOS[tier];
      let ult;
      for (const modelo of lista) {
        for (let tent = 0; tent < 3; tent++) {
          if (opts.signal && opts.signal.aborted) throw erro('cancelled', 'Cancelado');
          try { const r = await umaChamada(modelo, conteudo, opts.signal); escolhido[tier] = modelo; return r; }
          catch (e) { ult = e; if (e.code === 'rate_limited' && tent < 2) { await dorme(8000 * (tent + 1), opts.signal); continue; } break; }
        }
        if (!ult || ult.code !== 'modelo') break;
      }
      throw ult;
    }
  };

  /* ---------------- download e usuário ---------------- */
  const downloads = {
    save: async ({ filename, data }) => {
      const blob = data instanceof Blob ? data : new Blob([data]);
      const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename || 'arquivo';
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    }
  };
  const user = {
    id: async () => (await sessao()).user.id,
    profiles: async ids => { const s = await sessao(), o = {}; (ids || []).forEach(i => { if (i === s.user.id) o[i] = { name: (s.user.user_metadata && (s.user.user_metadata.name || s.user.user_metadata.full_name)) || s.user.email }; }); return o; }
  };

  const partes = { db, sample, downloads, user };
  window.claude = { use: async nome => { if (!partes[nome]) throw erro('not_granted', 'Recurso indisponível: ' + nome); return partes[nome]; } };
  window.__fazaiSair = async () => { await sb.auth.signOut(); location.href = '/mesa.html'; };
})();
