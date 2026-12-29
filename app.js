let sb = null;
const state = {
  user: null,
  contas: [],
  categorias: [],
  lancamentos: [],
  localEstoque: 'TODOS',
  notaItens: []
};

const brl = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtDate = (iso) => {
  if (!iso) return '-';
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
};
const norm = (s = '') => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().trim();
const localLabel = (l) => ({ GELADEIRA: 'Geladeira', FREEZER: 'Freezer', DESPENSA: 'Despensa', HIGIENE_LIMPEZA: 'Higiene / Limpeza' }[l] || l);

function toast(msg, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = `toast show ${isError ? 'error' : ''}`;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.className = 'toast'; }, 3600);
}

function addMonths(isoDate, n) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, (m - 1) + n, d || 1);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
}

function getSelectedMonth() {
  return document.getElementById('globalMonth').value || new Date().toISOString().slice(0, 7);
}

function guessLocal(nome) {
  const n = norm(nome);
  if (['PAPEL', 'SABONETE', 'SHAMPOO', 'DETERGENTE', 'SABAO', 'AMACIANTE', 'DESINFETANTE', 'CREME DENTAL', 'DESODORANTE'].some(k => n.includes(k))) return 'HIGIENE_LIMPEZA';
  if (['CONGELAD', 'FRANGO', 'CARNE', 'PATINHO', 'ACEM', 'LINGUICA', 'PEIXE', 'SORVETE', 'HAMBURGUER', 'POLPA'].some(k => n.includes(k))) return 'FREEZER';
  if (['LEITE', 'QUEIJO', 'OVO', 'TOMATE', 'ALFACE', 'BANANA', 'MACA', 'SUCO', 'REFRIGERANTE', 'COCA', 'MANTEIGA', 'IOGURTE', 'PRESUNTO'].some(k => n.includes(k))) return 'GELADEIRA';
  return 'DESPENSA';
}

function initSupabaseClient() {
  const url = (window.CASA_GRANA_CONFIG?.SUPABASE_URL || localStorage.getItem('cg_sb_url') || '').trim();
  const key = (window.CASA_GRANA_CONFIG?.SUPABASE_ANON_KEY || localStorage.getItem('cg_sb_key') || '').trim();
  if (!url || !key) {
    document.getElementById('cfgBox').style.display = 'block';
    return null;
  }
  document.getElementById('cfgUrl').value = url;
  document.getElementById('cfgKey').value = key;
  sb = window.supabase.createClient(url, key);
  return sb;
}

function toggleCfgBox() {
  const el = document.getElementById('cfgBox');
  el.style.display = el.style.display === 'none' ? 'block' : 'none';
}

function salvarConfigSupabase() {
  const url = document.getElementById('cfgUrl').value.trim();
  const key = document.getElementById('cfgKey').value.trim();
  if (!url.startsWith('https://') || key.length < 20) {
    return toast('Informe uma URL https:// e a Anon Key do Supabase.', true);
  }
  localStorage.setItem('cg_sb_url', url);
  localStorage.setItem('cg_sb_key', key);
  initSupabaseClient();
  document.getElementById('cfgBox').style.display = 'none';
  toast('Supabase conectado! Agora faça login ou crie sua conta.');
}

async function fazerLogin() {
  if (!sb && !initSupabaseClient()) return toast('Configure a URL e Anon Key do Supabase primeiro.', true);
  const email = document.getElementById('authEmail').value.trim();
  const password = document.getElementById('authPass').value;
  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  if (error) return toast(error.message, true);
  onAuthenticated(data.user);
}

async function criarConta() {
  if (!sb && !initSupabaseClient()) return toast('Configure a URL e Anon Key do Supabase primeiro.', true);
  const email = document.getElementById('authEmail').value.trim();
  const password = document.getElementById('authPass').value;
  if (!email || password.length < 6) return toast('Informe e-mail válido e senha com 6+ caracteres.', true);
  const { data, error } = await sb.auth.signUp({ email, password });
  if (error) return toast(error.message, true);
  if (data.session) {
    onAuthenticated(data.user);
  } else {
    toast('Conta criada! Verifique seu e-mail para confirmar e depois clique em Entrar.');
  }
}

async function fazerLogout() {
  if (sb) await sb.auth.signOut();
  state.user = null;
  document.getElementById('appShell').style.display = 'none';
  document.getElementById('authScreen').style.display = 'flex';
}

async function onAuthenticated(user) {
  state.user = user;
  document.getElementById('authScreen').style.display = 'none';
  document.getElementById('appShell').style.display = 'block';
  document.getElementById('userEmailLabel').textContent = user.email;

  const gm = document.getElementById('globalMonth');
  if (!gm.value) gm.value = new Date().toISOString().slice(0, 7);

  await loadBaseData();
  await loadDashboard();
}

function openModal(id) { document.getElementById(id).classList.add('open'); }
function closeModal(id) { document.getElementById(id).classList.remove('open'); }

function switchTab(name) {
  document.querySelectorAll('.tab-section').forEach(s => s.classList.remove('active'));
  document.querySelectorAll('.nav-btn').forEach(b => b.classList.remove('active'));
  document.getElementById(`tab-${name}`).classList.add('active');
  document.querySelector(`.nav-btn[data-tab="${name}"]`).classList.add('active');
  if (name === 'resumo') loadDashboard();
  if (name === 'financeiro') loadFinanceiro();
  if (name === 'estoque') loadEstoque();
  if (name === 'lista') loadListaCompras();
}

async function loadBaseData() {
  const [{ data: contas }, { data: categorias }] = await Promise.all([
    sb.from('contas').select('*').eq('ativo', true).order('id'),
    sb.from('categorias').select('*').eq('ativo', true).order('tipo').order('nome')
  ]);
  state.contas = contas || [];
  state.categorias = categorias || [];

  const opts = state.contas.map(c => `<option value="${c.id}">${c.nome}</option>`).join('');
  document.getElementById('finContaFilter').innerHTML = `<option value="">Todas</option>${opts}`;
  document.getElementById('mlConta').innerHTML = opts;
  document.getElementById('listaContaFinalizar').innerHTML = opts;
  document.getElementById('notaConta').innerHTML = opts;
  renderModalCategorias();
}

function renderModalCategorias() {
  const tipo = document.getElementById('mlTipo').value;
  document.getElementById('mlCategoria').innerHTML = state.categorias
    .filter(c => c.tipo === tipo)
    .map(c => `<option value="${c.id}">${c.nome}</option>`)
    .join('');
}

async function loadDashboard() {
  const mes = getSelectedMonth();
  const ano = mes.slice(0, 4);
  const { data: lancs } = await sb
    .from('lancamentos')
    .select('*, lancamento_itens(*)')
    .order('data_vencimento', { ascending: false });
  state.lancamentos = lancs || [];

  const contasCalc = state.contas.map(c => {
    const daConta = state.lancamentos.filter(l => l.conta_id === c.id);
    if (c.tipo === 'CONTA') {
      const rec = daConta.filter(l => l.tipo === 'RECEITA' && l.status === 'PAGO').reduce((a, l) => a + Number(l.valor_parcela), 0);
      const desp = daConta.filter(l => l.tipo === 'DESPESA' && l.status === 'PAGO').reduce((a, l) => a + Number(l.valor_parcela), 0);
      return { ...c, saldo_atual: Number(c.saldo_inicial || 0) + rec - desp };
    }
    const pends = daConta.filter(l => l.status === 'PENDENTE');
    const vencs = pends.map(l => l.data_vencimento).filter(Boolean).sort();
    const prox = vencs[0] || null;
    let fatAtual = 0;
    let parcFut = 0;
    if (prox) {
      const fDesp = pends.filter(l => l.tipo === 'DESPESA' && l.data_vencimento === prox).reduce((a, l) => a + Number(l.valor_parcela), 0);
      const fRec = pends.filter(l => l.tipo === 'RECEITA' && l.data_vencimento === prox).reduce((a, l) => a + Number(l.valor_parcela), 0);
      fatAtual = +(fDesp - fRec).toFixed(2);
      parcFut = +pends.filter(l => l.tipo === 'DESPESA' && l.data_vencimento > prox).reduce((a, l) => a + Number(l.valor_parcela), 0).toFixed(2);
    }
    const usado = +(fatAtual + parcFut).toFixed(2);
    return { ...c, fatura_atual: fatAtual, parcelas_futuras: parcFut, limite_usado: usado, limite_disponivel: Math.max(0, Number(c.limite || 0) - usado) };
  });

  const totalCaixa = contasCalc.filter(c => c.tipo === 'CONTA').reduce((a, c) => a + c.saldo_atual, 0);
  const limTot = contasCalc.filter(c => c.tipo === 'CARTAO').reduce((a, c) => a + Number(c.limite || 0), 0);
  const limUsado = contasCalc.filter(c => c.tipo === 'CARTAO').reduce((a, c) => a + c.limite_usado, 0);
  const fatAtualTot = contasCalc.filter(c => c.tipo === 'CARTAO').reduce((a, c) => a + (c.fatura_atual || 0), 0);
  const parcFutTot = contasCalc.filter(c => c.tipo === 'CARTAO').reduce((a, c) => a + (c.parcelas_futuras || 0), 0);

  const reais = state.lancamentos.filter(l => !l.eh_transferencia);
  const doMes = reais.filter(l => (l.data_vencimento || '').startsWith(mes));
  const recMes = doMes.filter(l => l.tipo === 'RECEITA').reduce((a, l) => a + Number(l.valor_parcela), 0);
  const despMes = doMes.filter(l => l.tipo === 'DESPESA').reduce((a, l) => a + Number(l.valor_parcela), 0);

  const doAno = reais.filter(l => (l.data_vencimento || '').startsWith(ano));
  const recAno = doAno.filter(l => l.tipo === 'RECEITA').reduce((a, l) => a + Number(l.valor_parcela), 0);
  const despAno = doAno.filter(l => l.tipo === 'DESPESA').reduce((a, l) => a + Number(l.valor_parcela), 0);

  document.getElementById('kpiCards').innerHTML = `
    <div class="card"><div class="card-title">Total em Caixa</div><div class="kpi-value ${totalCaixa >= 0 ? 'text-green' : 'text-red'}">${brl(totalCaixa)}</div><div class="kpi-sub">Contas ativas</div></div>
    <div class="card"><div class="card-title">Fatura Atual (Cartão)</div><div class="kpi-value text-amber">${brl(fatAtualTot)}</div><div class="kpi-sub">Futuras: ${brl(parcFutTot)} | Disp: ${brl(Math.max(0, limTot - limUsado))}</div></div>
    <div class="card"><div class="card-title">Saldo ${mes}</div><div class="kpi-value ${recMes - despMes >= 0 ? 'text-green' : 'text-red'}">${brl(recMes - despMes)}</div><div class="kpi-sub">+${brl(recMes)} | -${brl(despMes)}</div></div>
    <div class="card"><div class="card-title">Acumulado ${ano}</div><div class="kpi-value text-blue">${brl(recAno - despAno)}</div><div class="kpi-sub">+${brl(recAno)} | -${brl(despAno)}</div></div>
  `;

  // Timeline 12 meses
  const timeline = [];
  for (let off = -5; off <= 6; off++) {
    const ym = addMonths(`${mes}-01`, off).slice(0, 7);
    const ms = state.lancamentos.filter(l => (l.data_vencimento || '').startsWith(ym));
    timeline.push({
      mes: ym,
      futuro: off > 0,
      rec: ms.filter(l => l.tipo === 'RECEITA').reduce((a, l) => a + Number(l.valor_parcela), 0),
      desp: ms.filter(l => l.tipo === 'DESPESA').reduce((a, l) => a + Number(l.valor_parcela), 0)
    });
  }
  const maxV = Math.max(100, ...timeline.flatMap(t => [t.rec, t.desp]));
  document.getElementById('timelineChart').innerHTML = timeline.map(t => `
    <div class="t-col ${t.futuro ? 'futuro' : ''}">
      <div class="t-bars">
        <div class="t-bar rec" style="height:${Math.max(3, Math.round((t.rec / maxV) * 110))}px"></div>
        <div class="t-bar desp" style="height:${Math.max(3, Math.round((t.desp / maxV) * 110))}px"></div>
      </div>
      <div class="t-label">${t.mes.slice(5, 7)}/${t.mes.slice(2, 4)}</div>
    </div>
  `).join('');

  document.getElementById('contasList').innerHTML = contasCalc.map(c => `
    <div class="list-row">
      <div><strong>${c.nome}</strong><div style="font-size:0.74rem; color:var(--muted);">${c.tipo}</div></div>
      <strong class="${c.tipo === 'CARTAO' ? 'text-amber' : 'text-green'}">${brl(c.tipo === 'CARTAO' ? c.limite_usado : c.saldo_atual)}</strong>
    </div>
  `).join('');

  // Top categorias
  const catMap = new Map(state.categorias.map(c => [c.id, c.nome]));
  const sums = {};
  doMes.filter(l => l.tipo === 'DESPESA').forEach(l => {
    const cn = catMap.get(l.categoria_id) || 'OUTROS';
    sums[cn] = (sums[cn] || 0) + Number(l.valor_parcela);
  });
  const top = Object.entries(sums).sort((a, b) => b[1] - a[1]).slice(0, 6);
  document.getElementById('topCategorias').innerHTML = top.length
    ? top.map(([k, v]) => `<div class="list-row"><span>${k}</span><strong class="text-red">${brl(v)}</strong></div>`).join('')
    : '<p style="color:var(--muted); font-size:0.85rem;">Nenhuma despesa neste mês ainda.</p>';

  // Alertas estoque
  const { data: prods } = await sb.from('estoque_produtos').select('*').eq('ativo', true);
  const alertas = (prods || []).filter(p => Number(p.quantidade_atual) <= Number(p.quantidade_minima)).slice(0, 8);
  document.getElementById('alertasCasa').innerHTML = alertas.length
    ? alertas.map(a => `<div class="list-row"><div><strong>${a.nome}</strong><div style="font-size:0.74rem; color:var(--muted);">${localLabel(a.local_estoque)} | Restam ${a.quantidade_atual} ${a.unidade}</div></div><span class="badge ${a.quantidade_atual <= 0 ? 'badge-red' : 'badge-amber'}">${a.quantidade_atual <= 0 ? 'Acabou' : 'Baixo'}</span></div>`).join('')
    : '<p style="color:var(--muted); font-size:0.85rem;">Casa abastecida!</p>';
}

async function loadFinanceiro() {
  const escopo = document.getElementById('finEscopo').value;
  const mes = getSelectedMonth();
  const conta = document.getElementById('finContaFilter').value;
  const tipo = document.getElementById('finTipoFilter').value;
  const q = norm(document.getElementById('finSearch').value);
  const catMap = new Map(state.categorias.map(c => [c.id, c.nome]));
  const contaMap = new Map(state.contas.map(c => [c.id, c.nome]));

  const rows = state.lancamentos.filter(l => {
    if (escopo === 'MES' && !(l.data_vencimento || '').startsWith(mes)) return false;
    if (escopo === 'ANO' && !(l.data_vencimento || '').startsWith(mes.slice(0, 4))) return false;
    if (conta && String(l.conta_id) !== conta) return false;
    if (tipo && l.tipo !== tipo) return false;
    if (q && !norm(l.descricao).includes(q)) return false;
    return true;
  });

  const box = document.getElementById('lancamentosList');
  if (!rows.length) {
    box.innerHTML = '<div class="card"><p style="color:var(--muted);">Nenhum lançamento encontrado.</p></div>';
    return;
  }
  box.innerHTML = rows.map(r => {
    const itens = r.lancamento_itens || [];
    return `
      <div class="lanc-card">
        <div class="lanc-header">
          <div>
            <strong>${r.descricao}</strong>
            ${r.qtd_parcelas > 1 ? `<span class="badge badge-blue">${r.parcela_label}</span>` : ''}
            ${itens.length ? `<button class="badge badge-green" style="border:none; cursor:pointer;" onclick="document.getElementById('ci-${r.id}').classList.toggle('open')">${itens.length} itens &#9662;</button>` : ''}
            <div style="font-size:0.75rem; color:var(--muted); margin-top:2px;">${fmtDate(r.data_vencimento)} | ${catMap.get(r.categoria_id) || '-'} | ${contaMap.get(r.conta_id) || '-'}</div>
          </div>
          <div style="display:flex; align-items:center; gap:6px;">
            <strong class="${r.tipo === 'RECEITA' ? 'text-green' : 'text-red'}">${r.tipo === 'RECEITA' ? '+' : '-'}${brl(r.valor_parcela)}</strong>
            <button class="btn btn-sm ${r.status === 'PAGO' ? 'btn-green' : 'btn-amber'}" onclick="toggleStatusLanc(${r.id}, '${r.status}')">${r.status}</button>
            <button class="btn btn-sm btn-red" onclick="deleteLanc(${r.id})">X</button>
          </div>
        </div>
        ${itens.length ? `<div class="lanc-items-box" id="ci-${r.id}"><div class="item-chip-list">${itens.map(it => `<div class="item-chip"><span><strong>${it.nome_item}</strong> (${it.quantidade} ${it.unidade})<br><small style="color:var(--muted);">${localLabel(it.local_estoque)}</small></span><strong>${brl(it.valor_total)}</strong></div>`).join('')}</div></div>` : ''}
      </div>
    `;
  }).join('');
}

async function toggleStatusLanc(id, atual) {
  const novo = atual === 'PAGO' ? 'PENDENTE' : 'PAGO';
  await sb.from('lancamentos').update({ status: novo, data_pagamento: novo === 'PAGO' ? new Date().toISOString().slice(0, 10) : null }).eq('id', id);
  await loadDashboard();
  loadFinanceiro();
}

async function deleteLanc(id) {
  if (!confirm('Excluir lançamento?')) return;
  await sb.from('lancamentos').delete().eq('id', id);
  await loadDashboard();
  loadFinanceiro();
}

function openNovoLancamentoModal() {
  const t = new Date().toISOString().slice(0, 10);
  document.getElementById('mlData').value = t;
  document.getElementById('mlVenc').value = t;
  document.getElementById('mlValor').value = '';
  document.getElementById('mlParcelas').value = 1;
  document.getElementById('mlDesc').value = '';
  openModal('modalLancamento');
}

async function salvarNovoLancamento() {
  const val = Number(document.getElementById('mlValor').value || 0);
  const desc = norm(document.getElementById('mlDesc').value);
  if (!desc || val <= 0) return toast('Informe descrição e valor.', true);

  const parcelas = Math.max(1, Number(document.getElementById('mlParcelas').value) || 1);
  const valP = +(val / parcelas).toFixed(2);
  const dt = document.getElementById('mlData').value;
  const venc = document.getElementById('mlVenc').value || dt;
  const st = document.getElementById('mlStatus').value;
  const baseCod = `FIN-${Date.now().toString().slice(-6)}`;

  const rows = [];
  for (let p = 1; p <= parcelas; p++) {
    const v = p === 1 ? venc : addMonths(venc, p - 1);
    const s = p === 1 ? st : 'PENDENTE';
    rows.push({
      codigo: parcelas === 1 ? baseCod : `${baseCod}-${p}`,
      id_origem: baseCod,
      data: dt,
      tipo: document.getElementById('mlTipo').value,
      categoria_id: Number(document.getElementById('mlCategoria').value) || null,
      descricao: desc,
      valor_total: val,
      qtd_parcelas: parcelas,
      valor_parcela: valP,
      parcela_num: p,
      parcela_label: `${p}/${parcelas}`,
      conta_id: Number(document.getElementById('mlConta').value) || null,
      data_vencimento: v,
      status: s,
      data_pagamento: s === 'PAGO' ? v : null
    });
  }
  const { error } = await sb.from('lancamentos').insert(rows);
  if (error) return toast(error.message, true);
  closeModal('modalLancamento');
  toast('Salvo na nuvem!');
  await loadDashboard();
  loadFinanceiro();
}

// === ESTOQUE ===
function selectLocal(local, btn) {
  state.localEstoque = local;
  document.querySelectorAll('#localPills .pill').forEach(p => p.classList.remove('active'));
  btn.classList.add('active');
  loadEstoque();
}

async function loadEstoque() {
  let query = sb.from('estoque_produtos').select('*').eq('ativo', true).order('quantidade_atual').order('nome');
  if (state.localEstoque !== 'TODOS') query = query.eq('local_estoque', state.localEstoque);
  const { data } = await query;
  const q = norm(document.getElementById('estoqueSearch').value);
  const rows = (data || []).filter(p => !q || norm(p.nome).includes(q));
  const grid = document.getElementById('estoqueGrid');
  if (!rows.length) {
    grid.innerHTML = '<div class="card" style="grid-column:1/-1;"><p style="color:var(--muted);">Nenhum item aqui ainda.</p></div>';
    return;
  }
  grid.innerHTML = rows.map(p => `
    <div class="stock-card ${p.quantidade_atual <= 0 ? 'empty' : (p.quantidade_atual <= p.quantidade_minima ? 'low' : '')}">
      <div style="display:flex; justify-content:space-between;">
        <div><strong>${p.nome}</strong><div style="font-size:0.74rem; color:var(--muted);">${localLabel(p.local_estoque)} | Unit: ${brl(p.ultimo_preco)}</div></div>
        <span class="badge ${p.quantidade_atual <= 0 ? 'badge-red' : 'badge-green'}">${p.quantidade_atual} ${p.unidade}</span>
      </div>
      <div class="stock-actions">
        <button class="btn btn-sm btn-ghost" onclick="movEstoque(${p.id}, ${p.quantidade_atual}, ${p.quantidade_minima}, '${p.nome}', '${p.local_estoque}', '${p.unidade}', ${p.ultimo_preco}, -1)">-1</button>
        <button class="btn btn-sm btn-ghost" onclick="movEstoque(${p.id}, ${p.quantidade_atual}, ${p.quantidade_minima}, '${p.nome}', '${p.local_estoque}', '${p.unidade}', ${p.ultimo_preco}, 1)">+1</button>
        <button class="btn btn-sm btn-red" onclick="movEstoque(${p.id}, ${p.quantidade_atual}, ${p.quantidade_minima}, '${p.nome}', '${p.local_estoque}', '${p.unidade}', ${p.ultimo_preco}, 0)">Acabou</button>
      </div>
    </div>
  `).join('');
}

async function movEstoque(id, atual, min, nome, local, un, preco, delta) {
  const nova = delta === 0 ? 0 : Math.max(0, +(Number(atual) + delta).toFixed(3));
  await sb.from('estoque_produtos').update({ quantidade_atual: nova, updated_at: new Date().toISOString() }).eq('id', id);
  if (nova <= Number(min)) {
    const { data: ex } = await sb.from('lista_compras').select('id').eq('produto_id', id).eq('comprado', false);
    if (!ex || !ex.length) {
      await sb.from('lista_compras').insert({ produto_id: id, nome_item: nome, local_estoque: local, quantidade: 1, unidade: un, preco_estimado: preco || 0, automatico: true });
    }
  }
  toast(delta === 0 ? 'Enviado para Lista de Mercado!' : 'Estoque atualizado!');
  loadEstoque();
}

function openEstoqueModal() {
  document.getElementById('meId').value = '';
  document.getElementById('meNome').value = '';
  document.getElementById('meQtd').value = 1;
  document.getElementById('meMin').value = 1;
  document.getElementById('mePreco').value = 0;
  openModal('modalEstoque');
}

async function salvarEstoqueModal() {
  const nome = norm(document.getElementById('meNome').value);
  if (!nome) return toast('Informe o produto.', true);
  await sb.from('estoque_produtos').insert({
    nome,
    local_estoque: document.getElementById('meLocal').value,
    unidade: document.getElementById('meUn').value,
    quantidade_atual: Number(document.getElementById('meQtd').value) || 0,
    quantidade_minima: Number(document.getElementById('meMin').value) || 1,
    ultimo_preco: Number(document.getElementById('mePreco').value) || 0,
    data_validade: document.getElementById('meValidade').value || null
  });
  closeModal('modalEstoque');
  toast('Item salvo!');
  loadEstoque();
}

// === LISTA DE MERCADO ===
async function loadListaCompras() {
  const { data } = await sb.from('lista_compras').select('*').order('comprado').order('nome_item');
  const rows = data || [];
  const est = rows.reduce((a, r) => a + Number(r.quantidade) * Number(r.preco_estimado || 0), 0);
  document.getElementById('listaResumo').textContent = `${rows.length} itens | Est: ${brl(est)}`;
  document.getElementById('listaItems').innerHTML = rows.length
    ? rows.map(r => `
      <div class="list-row">
        <label style="display:flex; align-items:center; gap:10px; flex:1;">
          <input type="checkbox" ${r.comprado ? 'checked' : ''} onchange="toggleLista(${r.id}, this.checked)" style="width:18px;height:18px;" />
          <span style="${r.comprado ? 'text-decoration:line-through;color:var(--muted);' : ''}"><strong>${r.nome_item}</strong> (${r.quantidade} ${r.unidade})<div style="font-size:0.74rem;color:var(--muted);">${localLabel(r.local_estoque)} | ${brl(r.preco_estimado * r.quantidade)}</div></span>
        </label>
        <button class="btn btn-sm btn-red" onclick="delLista(${r.id})">X</button>
      </div>
    `).join('')
    : '<p style="color:var(--muted);font-size:0.85rem;">Lista vazia.</p>';
}

async function addListaItem() {
  const nome = norm(document.getElementById('listaNome').value);
  if (!nome) return;
  await sb.from('lista_compras').insert({
    nome_item: nome,
    local_estoque: document.getElementById('listaLocal').value,
    quantidade: Number(document.getElementById('listaQtd').value) || 1,
    preco_estimado: Number(document.getElementById('listaPreco').value) || 0
  });
  document.getElementById('listaNome').value = '';
  loadListaCompras();
}

async function toggleLista(id, val) {
  await sb.from('lista_compras').update({ comprado: val }).eq('id', id);
  loadListaCompras();
}

async function delLista(id) {
  await sb.from('lista_compras').delete().eq('id', id);
  loadListaCompras();
}

async function finalizarListaCompras() {
  const { data: marcados } = await sb.from('lista_compras').select('*').eq('comprado', true);
  if (!marcados || !marcados.length) return toast('Marque os itens no carrinho primeiro.', true);
  const total = +marcados.reduce((a, m) => a + Number(m.quantidade) * Number(m.preco_estimado || 0), 0).toFixed(2);
  await salvarCompraComItens({
    descricao: `COMPRA MERCADO - ${norm(document.getElementById('listaEstabelecimento').value)}`,
    data: new Date().toISOString().slice(0, 10),
    conta_id: Number(document.getElementById('listaContaFinalizar').value),
    total,
    itens: marcados.map(m => ({
      nome_item: m.nome_item, quantidade: Number(m.quantidade), unidade: m.unidade,
      valor_unitario: Number(m.preco_estimado || 0), valor_total: +(Number(m.quantidade) * Number(m.preco_estimado || 0)).toFixed(2),
      local_estoque: m.local_estoque
    }))
  });
  await sb.from('lista_compras').delete().eq('comprado', true);
  toast('Compra lançada e estoque abastecido!');
  loadListaCompras();
  loadDashboard();
}

// === OCR DE NOTA FISCAL NO IPHONE (TESSERACT.JS NO BROWSER) ===
function parseCupomClient(texto) {
  const lines = String(texto || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const itens = [];
  for (const line of lines) {
    const m = line.match(/^(?:\d+\s+)?([A-Za-zÀ-ÿ0-9\s./%-]{3,}?)\s+(\d+(?:[.,]\d{1,3})?)\s*(UN|KG|G|L|ML|PCT|CX|DZ)?\s*[xX*]\s*(\d+[.,]\d{2})(?:\s+(\d+[.,]\d{2}))?$/);
    if (m) {
      const qtd = Number(m[2].replace(',', '.')) || 1;
      const unit = Number(m[4].replace(',', '.')) || 0;
      const tot = m[5] ? Number(m[5].replace(',', '.')) : +(qtd * unit).toFixed(2);
      const nome = norm(m[1]);
      itens.push({ nome_item: nome, quantidade: qtd, unidade: (m[3] || 'UN').toUpperCase(), valor_unitario: unit, valor_total: tot, local_estoque: guessLocal(nome) });
      continue;
    }
    const m2 = line.match(/^([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ0-9\s./%-]{2,}?)\s+R?\$?\s*(\d+[.,]\d{2})$/);
    if (m2 && !/TOTAL|TROCO|DESCONTO|SUBTOTAL/i.test(m2[1])) {
      const val = Number(m2[2].replace(',', '.'));
      const nome = norm(m2[1]);
      if (val > 0) itens.push({ nome_item: nome, quantidade: 1, unidade: 'UN', valor_unitario: val, valor_total: val, local_estoque: guessLocal(nome) });
    }
  }
  return itens;
}

async function lerFotoNoNavegador() {
  const input = document.getElementById('notaFileInput');
  if (!input.files.length) return;
  toast('Lendo nota fiscal no seu celular (aguarde alguns segundos)...');
  const { data: { text } } = await window.Tesseract.recognize(input.files[0], 'por');
  document.getElementById('notaTextoLivre').value = text;
  extrairTextoNota();
}

function extrairTextoNota() {
  const txt = document.getElementById('notaTextoLivre').value;
  state.notaItens = parseCupomClient(txt);
  document.getElementById('notaPreviewArea').style.display = 'block';
  document.getElementById('notaDesc').value = 'COMPRA DO MES - SUPERMERCADO';
  document.getElementById('notaData').value = new Date().toISOString().slice(0, 10);
  const tot = state.notaItens.reduce((a, i) => a + i.valor_total, 0);
  document.getElementById('notaTotal').value = tot.toFixed(2);
  drawNotaRows();
  toast(`${state.notaItens.length} itens encontrados para conferência.`);
}

function drawNotaRows() {
  document.getElementById('notaItemsBody').innerHTML = state.notaItens.map((it, idx) => `
    <tr>
      <td><input class="input" value="${it.nome_item}" onchange="state.notaItens[${idx}].nome_item=norm(this.value)" /></td>
      <td style="width:65px;"><input class="input" type="number" step="0.1" value="${it.quantidade}" onchange="state.notaItens[${idx}].quantidade=Number(this.value)" /></td>
      <td style="width:60px;"><input class="input" value="${it.unidade}" onchange="state.notaItens[${idx}].unidade=norm(this.value)" /></td>
      <td style="width:82px;"><input class="input" type="number" step="0.01" value="${it.valor_unitario}" onchange="state.notaItens[${idx}].valor_unitario=Number(this.value)" /></td>
      <td style="width:82px;"><input class="input" type="number" step="0.01" value="${it.valor_total}" onchange="state.notaItens[${idx}].valor_total=Number(this.value)" /></td>
      <td><select onchange="state.notaItens[${idx}].local_estoque=this.value">
        <option value="DESPENSA" ${it.local_estoque==='DESPENSA'?'selected':''}>Despensa</option>
        <option value="GELADEIRA" ${it.local_estoque==='GELADEIRA'?'selected':''}>Geladeira</option>
        <option value="FREEZER" ${it.local_estoque==='FREEZER'?'selected':''}>Freezer</option>
        <option value="HIGIENE_LIMPEZA" ${it.local_estoque==='HIGIENE_LIMPEZA'?'selected':''}>Higiene</option>
      </select></td>
      <td><button class="btn btn-sm btn-red" onclick="state.notaItens.splice(${idx},1);drawNotaRows()">X</button></td>
    </tr>
  `).join('');
}

function addNotaRow() {
  state.notaItens.push({ nome_item: '', quantidade: 1, unidade: 'UN', valor_unitario: 0, valor_total: 0, local_estoque: 'DESPENSA' });
  drawNotaRows();
}

async function salvarCompraComItens({ descricao, data, conta_id, total, itens }) {
  const catM = state.categorias.find(c => c.nome === 'SUPERMERCADO');
  const cod = `FIN-${Date.now().toString().slice(-6)}`;
  const { data: lanc, error } = await sb.from('lancamentos').insert({
    codigo: cod, id_origem: cod, data, tipo: 'DESPESA', categoria_id: catM ? catM.id : null,
    descricao: norm(descricao), valor_total: total, qtd_parcelas: 1, valor_parcela: total,
    parcela_num: 1, parcela_label: '1/1', conta_id, rel_estoque: true, data_vencimento: data,
    status: 'PAGO', data_pagamento: data, origem_importacao: 'NOTA_FISCAL'
  }).select().single();
  if (error) throw error;

  for (const it of itens) {
    if (!it.nome_item) continue;
    const { data: ex } = await sb.from('estoque_produtos').select('*').eq('nome', norm(it.nome_item)).limit(1);
    let prodId;
    if (ex && ex.length) {
      prodId = ex[0].id;
      await sb.from('estoque_produtos').update({
        quantidade_atual: Number(ex[0].quantidade_atual) + Number(it.quantidade),
        ultimo_preco: Number(it.valor_unitario || 0),
        ultima_compra: data,
        local_estoque: it.local_estoque
      }).eq('id', prodId);
    } else {
      const { data: novo } = await sb.from('estoque_produtos').insert({
        nome: norm(it.nome_item), local_estoque: it.local_estoque, unidade: it.unidade || 'UN',
        quantidade_atual: Number(it.quantidade), quantidade_minima: 1,
        ultimo_preco: Number(it.valor_unitario || 0), ultima_compra: data
      }).select().single();
      prodId = novo.id;
    }
    await sb.from('lancamento_itens').insert({
      lancamento_id: lanc.id, produto_id: prodId, nome_item: norm(it.nome_item),
      quantidade: Number(it.quantidade), unidade: it.unidade || 'UN',
      valor_unitario: Number(it.valor_unitario || 0), valor_total: Number(it.valor_total || 0),
      local_estoque: it.local_estoque
    });
  }
}

async function confirmarNotaCloud() {
  try {
    await salvarCompraComItens({
      descricao: document.getElementById('notaDesc').value,
      data: document.getElementById('notaData').value,
      conta_id: Number(document.getElementById('notaConta').value),
      total: Number(document.getElementById('notaTotal').value),
      itens: state.notaItens
    });
    document.getElementById('notaPreviewArea').style.display = 'none';
    toast('Compra lançada na nuvem e estoque atualizado!');
    await loadDashboard();
  } catch (e) {
    toast(e.message, true);
  }
}

document.getElementById('globalMonth').addEventListener('change', () => {
  loadDashboard();
  if (document.getElementById('tab-financeiro').classList.contains('active')) loadFinanceiro();
});

// Boot inicial
(async () => {
  if (initSupabaseClient()) {
    const { data: { session } } = await sb.auth.getSession();
    if (session && session.user) onAuthenticated(session.user);
  }
})();
