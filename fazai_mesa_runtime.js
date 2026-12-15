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

  let ultimaLeitura = null; // passos seguintes à leitura (montar o .PJC) seguem ligados a ela
  const porSinal = new WeakMap(); // sinal de cancelamento da leitura -> id da leitura cobrada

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
      const cab = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.access_token };
      const lt = (signal && porSinal.get(signal)) || ultimaLeitura; if (lt) cab['X-Leitura'] = lt; /* liga o gasto de IA à leitura cobrada */
      r = await fetch('/api/claude', { method: 'POST', signal, headers: cab,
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

  /* ---------------- cobrança por leitura ---------------- */
  // Cada leitura (decisões, holerite, cartão de ponto) é registrada no servidor: o valor é mostrado ANTES de ler,
  // só a leitura concluída é cobrada e tudo aparece no extrato do mês. O preço e o limite de páginas ficam no banco.
  async function rpc(nome, args) {
    const s = await sessao();
    let r;
    try { r = await fetch(SB_URL + '/rest/v1/rpc/' + nome, { method: 'POST', headers: { apikey: SB_KEY, Authorization: 'Bearer ' + s.access_token, 'Content-Type': 'application/json' }, body: JSON.stringify(args || {}) }); }
    catch (e) { throw erro('network', 'Sem conexão para registrar a leitura. Tente de novo.'); }
    if (!r.ok) { let m = ''; try { m = (await r.json()).message || ''; } catch (e) {} throw erro('cobranca', m || ('Não deu para registrar a leitura (' + r.status + ').')); }
    return r.json().catch(() => null);
  }
  const brl = v => 'R$ ' + (+v || 0).toFixed(2).replace('.', ',').replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  const escH = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const NOME = { decisoes: 'Decisões (parecer)', holerite: 'Holerite', ponto: 'Cartão de ponto', conferencia: 'Conferência de cálculo' };
  const nomeLeitura = (tipo, modo) => NOME[tipo] + (modo === 'imagem' ? (tipo === 'ponto' ? ' escaneado ou manuscrito' : ' escaneado') : '');
  const CSS_JANELA = 'position:fixed;inset:0;z-index:99998;background:rgba(10,16,34,.55);display:flex;align-items:center;justify-content:center;padding:16px;font:400 15px/1.5 "IBM Plex Sans",Arial,sans-serif';
  const CSS_CARTAO = 'background:#fff;color:#16213E;border-radius:12px;max-width:560px;width:100%;max-height:90vh;overflow:auto;padding:22px 24px;box-shadow:0 30px 60px -20px rgba(0,0,0,.6)';
  const CSS_BT = 'font:600 14px IBM Plex Sans,Arial,sans-serif;padding:10px 16px;border-radius:8px;border:1px solid #c9cfdd;background:#fff;color:#16213E;cursor:pointer';
  const CSS_BT1 = CSS_BT + ';background:#F15A22;border-color:#F15A22;color:#fff';

  function perguntar(cot, info, processo) {
    return new Promise(ok => {
      const f = document.createElement('div'); f.style.cssText = CSS_JANELA; f.setAttribute('role', 'dialog'); f.setAttribute('aria-modal', 'true'); f.setAttribute('aria-label', 'Confirmar leitura');
      const esc = info.imagens ? ', ' + info.imagens + ' escaneada' + (info.imagens > 1 ? 's' : '') : '';
      const linhas = [];
      if (cot.conferencia) linhas.push(['Conferência ou impugnação: análise das decisões, leitura do cálculo (.PJC ou PDF) e confronto', cot.base]);
      else if (cot.avulsa) linhas.push(['Caso novo (sem caso vinculado, esta leitura é cobrada sozinha)', cot.base]);
      else if (+cot.base > 0 && cot.repetida) linhas.push(['Nova leitura de ' + NOME[info.tipo].toLowerCase() + ' no mesmo caso: conta como novo caso', cot.base]);
      else if (+cot.base > 0) linhas.push(['Caso: uma leitura de decisões, uma de holerite e uma de cartão de ponto', cot.base]);
      else linhas.push(['Já incluída no valor do caso', 0]);
      if (+cot.acrescimo > 0) linhas.push([nomeLeitura(info.tipo, 'imagem') + ' (acréscimo)', cot.acrescimo]);
      f.innerHTML = '<div style="' + CSS_CARTAO + '"><h2 style="margin:0 0 4px;font:700 20px \'Bricolage Grotesque\',\'IBM Plex Sans\',Arial,sans-serif">Confirmar leitura</h2>' +
        '<p style="margin:0 0 14px;color:#4a5572">' + escH(nomeLeitura(info.tipo, cot.modo)) + ' · ' + info.paginas + ' página' + (info.paginas > 1 ? 's' : '') + esc + (processo ? '<br>Processo ' + escH(processo) : '') + '</p>' +
        '<table style="width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums">' +
        linhas.map(l => '<tr><td style="padding:7px 0;border-top:1px solid #e3e7f0">' + escH(l[0]) + '</td><td style="padding:7px 0 7px 12px;border-top:1px solid #e3e7f0;text-align:right;white-space:nowrap">' + brl(l[1]) + '</td></tr>').join('') +
        '<tr><td style="padding:9px 0;border-top:2px solid #16213E;font-weight:700">Valor desta leitura</td><td style="padding:9px 0 9px 12px;border-top:2px solid #16213E;text-align:right;font-weight:700;white-space:nowrap">' + brl(cot.valor) + '</td></tr></table>' +
        (cot.bloqueada ? '<p style="margin:12px 0 0;padding:10px 12px;border-radius:8px;background:#fdebe4;color:#8a2d0c;font-weight:600">Limite de crédito atingido: ' + brl(cot.conta.em_aberto) + ' em aberto, limite de ' + brl(cot.conta.limite) + '. Regularize o pagamento para voltar a ler.</p>' :
          (cot.conta && !FazAISite.admin ? '<p style="margin:12px 0 0;font-size:13px;color:#4a5572">Sua conta: ' + brl(Math.max(0, cot.conta.em_aberto)) + ' em aberto de ' + brl(cot.conta.limite) + ' de limite.</p>' : '')) +
        '<p style="margin:12px 0 0;font-size:13px;color:#4a5572">Só a leitura concluída é cobrada: se falhar ou você parar, não entra no extrato. Fechar a página no meio da leitura conta como leitura feita. ' + (cot.conferencia ? 'Os passos seguintes da conferência deste caso, nas próximas 12 horas, já estão incluídos.' : 'Ler de novo o mesmo tipo de documento no mesmo caso é cobrado como novo caso.') + ' Limite de ' + cot.limite + ' páginas por leitura.</p>' +
        (FazAISite.admin ? '<label style="display:flex;gap:8px;align-items:center;margin-top:12px;font-size:13px"><input type="checkbox" data-nao> Não perguntar de novo nesta sessão (só administrador)</label>' : '') +
        '<div style="display:flex;gap:10px;justify-content:flex-end;margin-top:18px;flex-wrap:wrap"><button type="button" data-n style="' + CSS_BT + '">Cancelar</button>' + (cot.bloqueada ? '' : '<button type="button" data-s style="' + CSS_BT1 + '">' + (+cot.valor > 0 ? 'Ler por ' + brl(cot.valor) : 'Ler') + '</button>') + '</div></div>';
      const fim = v => { if (v && FazAISite.admin) { const c = f.querySelector('[data-nao]'); if (c && c.checked) { try { sessionStorage.setItem('fazai:semPergunta', '1'); } catch (e) {} } } document.removeEventListener('keydown', tecla); f.remove(); ok(v); };
      const tecla = e => { if (e.key === 'Escape') fim(false); };
      const sim = f.querySelector('[data-s]'); f.querySelector('[data-n]').onclick = () => fim(false); if (sim) sim.onclick = () => fim(true);
      document.addEventListener('keydown', tecla); document.body.appendChild(f); (sim || f.querySelector('[data-n]')).focus();
    });
  }

  let filaDlg = Promise.resolve();
  async function abrirLeitura(info) {
    const vez = filaDlg; let solta; filaDlg = new Promise(r => { solta = r; });
    await vez; // duas leituras disparadas juntas: uma pergunta por vez, e a segunda já enxerga a primeira
    try {
      let processo = '';
      if (info.caso) { try { const c = await lerDoc('casos', info.caso); processo = (c && c.processo) || ''; } catch (e) {} }
      const args = { p_caso: info.caso || null, p_processo: processo || null, p_tipo: info.tipo, p_paginas: info.paginas, p_paginas_img: info.imagens || 0, p_arquivos: String(info.arquivos || '').slice(0, 300) };
      const cot = await rpc('mesa_leitura_abrir', Object.assign({ p_cotar: true }, args));
      let semPergunta = false; try { semPergunta = FazAISite.admin && sessionStorage.getItem('fazai:semPergunta') === '1'; } catch (e) {}
      if (!semPergunta && !cot.reaproveita && !(await perguntar(cot, info, processo))) return null;
      if (info.signal && info.signal.aborted) return null;
      const r = await rpc('mesa_leitura_abrir', Object.assign({ p_cotar: false }, args));
      if (info.signal) porSinal.set(info.signal, r.id);
      ultimaLeitura = r.id;
      return r.id;
    } finally { solta(); }
  }
  async function fecharLeitura(id, status) {
    for (let i = 0; i < 3; i++) {
      try { return await rpc('mesa_leitura_fechar', { p_id: id, p_status: status }); }
      catch (e) { if (i === 2) { console.warn('[FazAI] leitura ' + id + ' não foi fechada: ' + e.message); return null; } await new Promise(r => setTimeout(r, 2000 * (i + 1))); }
    }
  }

  /* extrato do mês: o que foi lido, em qual caso e quanto vale; o administrador vê todos os usuários e o gasto de IA */
  const ST = { auto: 'Cobrada (página fechada no meio)', concluida: 'Cobrada', aberta: 'Em andamento', falhou: 'Falhou (não cobrada)', cancelada: 'Interrompida (não cobrada)' };
  function tabelaExtrato(linhas, adm) {
    const dt = s => { const d = new Date(s); return d.toLocaleDateString('pt-BR') + ' ' + d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }); };
    const td = 'padding:6px 8px;border-top:1px solid #e3e7f0;vertical-align:top', th = 'padding:6px 8px;text-align:left;background:#16213E;color:#fff;font-weight:600;white-space:nowrap';
    let total = 0, custo = 0, n = 0;
    const corpo = linhas.map(l => {
      const cob = l.status === 'concluida'; if (cob) { total += +l.valor || 0; n++; } custo += +l.custo_ia || 0;
      return '<tr' + (cob ? '' : ' style="color:#7a8499"') + '><td style="' + td + ';white-space:nowrap">' + dt(l.aberta_em) + '</td>' + (adm ? '<td style="' + td + '">' + escH(l.email || '') + '</td>' : '') +
        '<td style="' + td + '">' + escH(l.processo || (l.caso ? 'caso ' + l.caso : 'sem caso')) + '</td><td style="' + td + '">' + escH(nomeLeitura(l.tipo, l.modo)) + '</td>' +
        '<td style="' + td + ';text-align:right">' + l.paginas + '</td><td style="' + td + '">' + ST[l.auto && l.status === 'concluida' ? 'auto' : l.status] + '</td><td style="' + td + ';text-align:right;white-space:nowrap">' + (cob ? brl(l.valor) : '—') + '</td>' +
        (adm ? '<td style="' + td + ';text-align:right;white-space:nowrap">' + (l.custo_ia != null ? brl(l.custo_ia) : '—') + '</td>' : '') + '</tr>';
    }).join('');
    return { total, custo, n, html: '<table style="width:100%;border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums"><thead><tr><th style="' + th + '">Data</th>' + (adm ? '<th style="' + th + '">Usuário</th>' : '') +
      '<th style="' + th + '">Processo</th><th style="' + th + '">Leitura</th><th style="' + th + ';text-align:right">Pág.</th><th style="' + th + '">Situação</th><th style="' + th + ';text-align:right">Valor</th>' + (adm ? '<th style="' + th + ';text-align:right">Gasto de IA</th>' : '') + '</tr></thead><tbody>' +
      (corpo || '<tr><td colspan="8" style="' + td + '">Nenhuma leitura neste mês.</td></tr>') + '</tbody></table>' };
  }
  /* administrador: situação de cada conta, lançamento de pagamento recebido e limite de crédito */
  function painelContas(contas) {
    const td = 'padding:6px 8px;border-top:1px solid #e3e7f0', th = 'padding:6px 8px;text-align:left;background:#16213E;color:#fff;font-weight:600;white-space:nowrap', dir = ';text-align:right;white-space:nowrap';
    const cp = 'font:inherit;padding:8px;border:1px solid #c9cfdd;border-radius:8px';
    return '<h3 style="margin:26px 0 8px;font:700 17px \'Bricolage Grotesque\',\'IBM Plex Sans\',Arial,sans-serif">Contas</h3>' +
      '<table style="width:100%;border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums"><thead><tr><th style="' + th + '">Usuário</th><th style="' + th + dir + '">Cobrado</th><th style="' + th + dir + '">Pago</th><th style="' + th + dir + '">Em aberto</th><th style="' + th + dir + '">Limite</th><th style="' + th + dir + '">Não cobradas</th><th style="' + th + dir + '">IA gasta nelas</th></tr></thead><tbody>' +
      (contas.map(c => '<tr><td style="' + td + '">' + escH(c.email) + '</td><td style="' + td + dir + '">' + brl(c.cobrado) + '</td><td style="' + td + dir + '">' + brl(c.pago) + '</td><td style="' + td + dir + (c.em_aberto > 0 ? ';font-weight:700' : '') + '">' + brl(Math.max(0, c.em_aberto)) + '</td><td style="' + td + dir + '">' + brl(c.limite) + '</td><td style="' + td + dir + '">' + c.nao_cobradas + '</td><td style="' + td + dir + '">' + brl(c.ia_nao_cobrada) + '</td></tr>').join('') || '<tr><td colspan="7" style="' + td + '">Nenhuma conta com uso ainda.</td></tr>') + '</tbody></table>' +
      '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin-top:14px"><input data-c-email type="email" placeholder="e-mail do usuário" aria-label="E-mail do usuário" style="' + cp + ';flex:1;min-width:200px"><input data-c-valor inputmode="decimal" placeholder="valor (R$)" aria-label="Valor em reais" style="' + cp + ';width:120px">' +
      '<button type="button" data-c-pagar style="' + CSS_BT + '">Lançar pagamento recebido</button><button type="button" data-c-limite style="' + CSS_BT + '">Definir limite de crédito</button></div><p data-c-msg role="status" style="margin:8px 0 0;font-size:13px;color:#4a5572">O limite padrão vale para quem não tem limite próprio. Limite zero obriga a pagar antes de ler.</p>';
  }
  function ligarContas(box, recarregar) {
    const msg = box.querySelector('[data-c-msg]'), ler = () => ({ email: box.querySelector('[data-c-email]').value.trim(), valor: parseFloat(box.querySelector('[data-c-valor]').value.replace(/\./g, '').replace(',', '.')) });
    const agir = async (fn, args, feito) => { const v = ler(); if (!v.email || !(v.valor >= 0) || (fn === 'mesa_pagamento_registrar' && !v.valor)) { msg.textContent = 'Informe o e-mail e o valor.'; return; }
      try { await rpc(fn, args(v)); msg.textContent = feito(v); setTimeout(recarregar, 900); } catch (e) { msg.textContent = e.message; } };
    box.querySelector('[data-c-pagar]').onclick = () => agir('mesa_pagamento_registrar', v => ({ p_email: v.email, p_valor: v.valor, p_obs: 'lançado no extrato' }), v => 'Pagamento de ' + brl(v.valor) + ' lançado para ' + v.email + '.');
    box.querySelector('[data-c-limite]').onclick = () => agir('mesa_limite_definir', v => ({ p_email: v.email, p_limite: v.valor }), v => 'Limite de ' + v.email + ' agora é ' + brl(v.valor) + '.');
  }
  async function abrirExtrato() {
    const f = document.createElement('div'); f.style.cssText = CSS_JANELA;
    f.setAttribute('role', 'dialog'); f.setAttribute('aria-modal', 'true'); f.setAttribute('aria-label', 'Extrato de leituras');
    const hoje = new Date(), mesAtual = hoje.getFullYear() + '-' + String(hoje.getMonth() + 1).padStart(2, '0');
    f.innerHTML = '<div style="' + CSS_CARTAO + ';max-width:980px"><div style="display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap"><h2 style="margin:0;font:700 20px \'Bricolage Grotesque\',\'IBM Plex Sans\',Arial,sans-serif">Extrato de leituras</h2>' +
      '<span style="display:flex;gap:8px;align-items:center;flex-wrap:wrap"><input type="month" data-mes value="' + mesAtual + '" aria-label="Mês" style="font:inherit;padding:7px 8px;border:1px solid #c9cfdd;border-radius:8px"><button type="button" data-imp style="' + CSS_BT + '">Imprimir ou salvar em PDF</button><button type="button" data-x style="' + CSS_BT + '">Fechar</button></span></div>' +
      '<div data-resumo style="margin:14px 0 10px"></div><div data-tab style="overflow:auto"></div></div>';
    const fechar = () => { document.removeEventListener('keydown', tecla); f.remove(); }, tecla = e => { if (e.key === 'Escape') fechar(); };
    document.addEventListener('keydown', tecla); f.querySelector('[data-x]').onclick = fechar; document.body.appendChild(f);
    let ultimo = null;
    const carregar = async () => {
      const m = f.querySelector('[data-mes]').value || mesAtual, a = +m.slice(0, 4), b = +m.slice(5, 7);
      const res = f.querySelector('[data-resumo]'), tab = f.querySelector('[data-tab]'); res.textContent = 'Carregando…'; tab.innerHTML = '';
      try {
        const ex = await rpc('mesa_extrato', { p_ini: new Date(a, b - 1, 1).toISOString(), p_fim: new Date(a, b, 1).toISOString() }) || {};
        const t = tabelaExtrato(ex.leituras || [], FazAISite.admin); ultimo = { m, t };
        const c = ex.conta || {};
        res.innerHTML = '<b style="font-size:17px">Total do mês: ' + brl(t.total) + '</b> · ' + t.n + ' leitura' + (t.n === 1 ? '' : 's') + ' cobrada' + (t.n === 1 ? '' : 's') +
          (FazAISite.admin ? ' · gasto de IA estimado ' + brl(t.custo) + ' · diferença ' + brl(t.total - t.custo)
            : '<br>Conta: ' + brl(c.cobrado) + ' cobrados no total · ' + brl(c.pago) + ' pagos · <b>' + brl(Math.max(0, c.em_aberto)) + ' em aberto</b> · limite de ' + brl(c.limite));
        tab.innerHTML = t.html + (FazAISite.admin ? painelContas(ex.contas || []) : '');
        if (FazAISite.admin) ligarContas(tab, carregar);
      } catch (e) { res.textContent = 'Não deu para carregar o extrato: ' + e.message; }
    };
    f.querySelector('[data-mes]').onchange = carregar;
    f.querySelector('[data-imp]').onclick = () => {
      if (!ultimo) return; const w = window.open('', '_blank'); if (!w) return;
      w.document.write('<!doctype html><meta charset="utf-8"><title>Extrato FazAI ' + ultimo.m + '</title><body style="font:14px Arial,sans-serif;color:#16213E;margin:24px"><h1 style="font-size:20px;margin:0 0 4px">FazAI Tech · Extrato de leituras</h1><p style="margin:0 0 14px">Mês ' + ultimo.m.slice(5) + '/' + ultimo.m.slice(0, 4) + ' · Total: <b>' + brl(ultimo.t.total) + '</b> · ' + ultimo.t.n + ' leitura(s) cobrada(s)</p>' + ultimo.t.html + '</body>');
      w.document.close(); w.focus(); setTimeout(() => w.print(), 300);
    };
    carregar();
  }
  window.FazAISite = { admin: false, abrir: abrirLeitura, fechar: fecharLeitura, extrato: abrirExtrato,
    ligar: (signal, id) => { if (signal && id) porSinal.set(signal, id); if (id) ultimaLeitura = id; } };
  rpc('fazai_admin').then(v => { FazAISite.admin = v === true; }).catch(() => {});
  function botaoExtrato() {
    if (document.getElementById('fazaiExtrato') || !document.body) return;
    const b = document.createElement('button'); b.id = 'fazaiExtrato'; b.type = 'button'; b.textContent = 'Extrato';
    b.style.cssText = 'position:fixed;right:16px;bottom:16px;z-index:9990;font:600 13px "IBM Plex Sans",Arial,sans-serif;padding:9px 14px;border-radius:99px;border:1px solid #16213E;background:#16213E;color:#fff;cursor:pointer;box-shadow:0 8px 20px -8px rgba(0,0,0,.5)';
    b.onclick = abrirExtrato; document.body.appendChild(b);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', botaoExtrato); else setTimeout(botaoExtrato, 0);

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
