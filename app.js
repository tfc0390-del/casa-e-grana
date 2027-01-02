const APP_VERSION = '2027.01.02-b2';
let _detectedRemoteVersion = null;
let sb = null;
let _authSub = null;
let _passwordRecoveryActive =
  /type=recovery/i.test(window.location.hash || '') ||
  /type=recovery/i.test(window.location.search || '');

const NEUTRAL_RECOVERY_MSG =
  'Se este e-mail estiver cadastrado, enviaremos um link seguro para redefinir sua senha. Verifique sua caixa de entrada e a pasta de spam.';

function todaySaoPaulo(refDate = new Date()) {
  const dObj = refDate instanceof Date ? refDate : new Date(refDate);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(dObj);
  const y = parts.find((p) => p.type === 'year').value;
  const m = parts.find((p) => p.type === 'month').value;
  const d = parts.find((p) => p.type === 'day').value;
  return `${y}-${m}-${d}`;
}

const state = {
  user: null,
  hoje: todaySaoPaulo(),
  faturaFileName: '',
  contas: [],
  categorias: [],
  recorrencias: [],
  faturas: [],
  conciliacoes: [],
  lancamentosCache: [],
  estoqueCache: [],
  concSaldoRef: null,
  localEstoque: 'TODOS',
  analiseTipo: 'DESPESA',
  notaItens: []
};

async function forcarAtualizacaoVersao(targetVer) {
  const v = targetVer || _detectedRemoteVersion || String(Date.now());
  try {
    if ('caches' in window) {
      const names = await caches.keys();
      await Promise.all(names.map((n) => caches.delete(n)));
    }
  } catch (_) {}
  const url = new URL(window.location.href);
  url.searchParams.set('v', v);
  window.location.replace(url.toString());
}

async function checkAppVersion() {
  try {
    const resp = await fetch(`./version.json?ts=${Date.now()}`, { cache: 'no-store' });
    if (!resp.ok) return;
    const data = await resp.json();
    const remoteVer = data && data.version ? String(data.version) : null;
    if (remoteVer && remoteVer !== APP_VERSION) {
      _detectedRemoteVersion = remoteVer;
      const b = document.getElementById('updateBanner');
      const m = document.getElementById('updateBannerMsg');
      if (m) m.textContent = `Nova versão disponível (${remoteVer} — atual ${APP_VERSION}). Atualizando...`;
      if (b) b.classList.add('show');
      const guardKey = `cg_reloaded_${remoteVer}`;
      if (!sessionStorage.getItem(guardKey)) {
        sessionStorage.setItem(guardKey, '1');
        setTimeout(() => forcarAtualizacaoVersao(remoteVer), 600);
      }
    }
  } catch (_) {}
}

function initVersionWatcher() {
  const badge = document.getElementById('appVersionBadge');
  if (badge) badge.textContent = `v${APP_VERSION}`;
  checkAppVersion();
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkAppVersion();
  });
  setInterval(checkAppVersion, 5 * 60 * 1000);
}

const brl = (v) => Number(v || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
const fmtDate = (iso) => {
  if (!iso) return '-';
  const [y, m, d] = String(iso).slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
};
const norm = (s = '') =>
  String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ç/gi, 'c')
    .toUpperCase()
    .trim();

const escHtml = (s = '') =>
  String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const localLabel = (l) => ({
  GELADEIRA: 'Geladeira',
  FREEZER: 'Freezer',
  DESPENSA: 'Despensa',
  HIGIENE_LIMPEZA: 'Higiene / Limpeza'
}[l] || l);

const finalidadeLabel = (f) => ({
  CONTA_PRINCIPAL_PAGADORA: 'Conta principal pagadora',
  RECEBIMENTO_SALARIO: 'Recebimento de salario',
  OUTRAS_RENDAS: 'Outras rendas',
  RESERVA_PROTECAO: 'Reserva / protecao',
  BENEFICIO: 'Beneficio (Vale)',
  TERCEIRO: 'Conta de terceiro',
  CARTAO_CREDITO: 'Cartao de credito'
}[f] || f);

function showErrorBanner(msg) {
  const b = document.getElementById('errorBanner');
  if (b) {
    document.getElementById('errorBannerMsg').textContent = `Erro Supabase: ${msg}`;
    b.classList.add('show');
  }
  toast(msg, true);
}

function hideErrorBanner() {
  const b = document.getElementById('errorBanner');
  if (b) b.classList.remove('show');
}

function toast(msg, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = `toast show ${isError ? 'error' : ''}`;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { el.className = 'toast'; }, 4200);
}

// Wrapper obrigatorio: erros do Supabase SEMPRE visiveis, nunca tela vazia silenciosa
async function sbExec(promise, context = '') {
  const { data, error } = await promise;
  if (error) {
    const msg = `${context ? `${context}: ` : ''}${error.message || JSON.stringify(error)}`;
    showErrorBanner(msg);
    throw new Error(msg);
  }
  return data;
}

function addMonths(isoDate, n) {
  const [y, m, d] = isoDate.split('-').map(Number);
  const tm = (m - 1) + n;
  const ty = y + Math.floor(tm / 12);
  const nm = ((tm % 12) + 12) % 12;
  const last = new Date(ty, nm + 1, 0).getDate();
  return `${ty}-${String(nm + 1).padStart(2, '0')}-${String(Math.min(d || 1, last)).padStart(2, '0')}`;
}

function calcPrimeiroVencCartao(dataCompra, diaFech, diaVenc) {
  if (!dataCompra || !diaFech || !diaVenc) return dataCompra;
  const [y, m, d] = dataCompra.split('-').map(Number);
  let add = d > Number(diaFech) ? 1 : 0;
  if (Number(diaVenc) <= Number(diaFech)) add += 1;
  const base = addMonths(`${y}-${String(m).padStart(2, '0')}-01`, add);
  const [vy, vm] = base.split('-').map(Number);
  const last = new Date(vy, vm, 0).getDate();
  return `${vy}-${String(vm).padStart(2, '0')}-${String(Math.min(Number(diaVenc), last)).padStart(2, '0')}`;
}

function splitParcelasExatas(valorTotal, qtd) {
  const totalCents = Math.round(Number(valorTotal || 0) * 100);
  const base = Math.floor(totalCents / qtd);
  const resto = totalCents - (base * qtd);
  const arr = [];
  for (let i = 1; i <= qtd; i++) {
    arr.push(+((i === qtd ? base + resto : base) / 100).toFixed(2));
  }
  return arr;
}

function getSelectedMonth() {
  return document.getElementById('globalMonth').value || state.hoje.slice(0, 7);
}

function guessLocal(nome) {
  const n = norm(nome);
  if (['PAPEL', 'SABONETE', 'SHAMPOO', 'DETERGENTE', 'SABAO', 'AMACIANTE', 'DESINFETANTE', 'CREME DENTAL', 'DESODORANTE'].some((k) => n.includes(k))) return 'HIGIENE_LIMPEZA';
  if (['CONGELAD', 'FRANGO', 'CARNE', 'PATINHO', 'ACEM', 'LINGUICA', 'PEIXE', 'SORVETE', 'HAMBURGUER', 'POLPA'].some((k) => n.includes(k))) return 'FREEZER';
  if (['LEITE', 'QUEIJO', 'OVO', 'TOMATE', 'ALFACE', 'BANANA', 'MACA', 'SUCO', 'REFRIGERANTE', 'COCA', 'MANTEIGA', 'IOGURTE', 'PRESUNTO'].some((k) => n.includes(k))) return 'GELADEIRA';
  return 'DESPENSA';
}

// === AUTH / SUPABASE CLIENT ===
function initSupabaseClient() {
  const url = (window.CASA_GRANA_CONFIG?.SUPABASE_URL || localStorage.getItem('cg_sb_url') || '').trim();
  const key = (window.CASA_GRANA_CONFIG?.SUPABASE_ANON_KEY || localStorage.getItem('cg_sb_key') || '').trim();
  if (!url || !key) {
    document.getElementById('cfgBox').style.display = 'block';
    return null;
  }
  document.getElementById('cfgUrl').value = url;
  document.getElementById('cfgKey').value = key;
  if (_authSub && typeof _authSub.unsubscribe === 'function') {
    try { _authSub.unsubscribe(); } catch (_) {}
  }
  sb = window.supabase.createClient(url, key);
  const { data } = sb.auth.onAuthStateChange((event) => {
    if (event === 'PASSWORD_RECOVERY') {
      _passwordRecoveryActive = true;
      mostrarTelaDefinirNovaSenha();
    } else if (event === 'SIGNED_OUT') {
      state.user = null;
      if (!_passwordRecoveryActive) {
        document.getElementById('appShell').style.display = 'none';
        document.getElementById('authScreen').style.display = 'flex';
        voltarParaLogin();
      }
    }
  });
  _authSub = data?.subscription || null;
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
  toast('Supabase conectado! Faça login ou crie sua conta.');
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
  if (data.session) onAuthenticated(data.user);
  else toast('Conta criada! Verifique seu e-mail e depois clique em Entrar.');
}

async function fazerLogout() {
  _passwordRecoveryActive = false;
  if (sb) await sb.auth.signOut();
  state.user = null;
  document.getElementById('appShell').style.display = 'none';
  document.getElementById('authScreen').style.display = 'flex';
  voltarParaLogin();
}

function abrirRecuperacaoSenha() {
  const loginEmail = (document.getElementById('authEmail')?.value || '').trim();
  const recInput = document.getElementById('recoverEmail');
  if (recInput && loginEmail) recInput.value = loginEmail;
  const msgBox = document.getElementById('recoverMsgBox');
  if (msgBox) {
    msgBox.style.display = 'none';
    msgBox.textContent = '';
  }
  document.getElementById('loginForm').style.display = 'none';
  document.getElementById('resetPassBox').style.display = 'none';
  document.getElementById('recoverBox').style.display = 'block';
}

function voltarParaLogin() {
  document.getElementById('recoverBox').style.display = 'none';
  document.getElementById('resetPassBox').style.display = 'none';
  document.getElementById('loginForm').style.display = 'block';
}

function mostrarTelaDefinirNovaSenha() {
  document.getElementById('appShell').style.display = 'none';
  document.getElementById('authScreen').style.display = 'flex';
  document.getElementById('loginForm').style.display = 'none';
  document.getElementById('recoverBox').style.display = 'none';
  document.getElementById('resetPassBox').style.display = 'block';
  document.getElementById('newPassInput').value = '';
  document.getElementById('newPassConfirm').value = '';
}

async function solicitarRecuperacaoSenha() {
  if (!sb && !initSupabaseClient()) {
    return toast('Configure a URL e Anon Key do Supabase primeiro.', true);
  }
  const email = (document.getElementById('recoverEmail')?.value || '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return toast('Informe um endereço de e-mail válido.', true);
  }
  const btn = document.getElementById('btnRecoverSend');
  const msgBox = document.getElementById('recoverMsgBox');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Enviando...';
  }
  try {
    const redirectTo = `${window.location.origin}${window.location.pathname}`;
    const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo });
    if (error && /failed to fetch|networkerror/i.test(error.message || '')) {
      toast('Falha de conexão com o servidor. Verifique sua internet e tente novamente.', true);
      return;
    }
    if (msgBox) {
      msgBox.textContent = NEUTRAL_RECOVERY_MSG;
      msgBox.style.display = 'block';
    }
    toast(NEUTRAL_RECOVERY_MSG);
  } catch (err) {
    if (/failed to fetch|networkerror/i.test(err?.message || '')) {
      toast('Falha de conexão com o servidor. Verifique sua internet e tente novamente.', true);
    } else {
      if (msgBox) {
        msgBox.textContent = NEUTRAL_RECOVERY_MSG;
        msgBox.style.display = 'block';
      }
      toast(NEUTRAL_RECOVERY_MSG);
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Enviar Link';
    }
  }
}

async function confirmarNovaSenha() {
  if (!sb && !initSupabaseClient()) return toast('Supabase não inicializado.', true);
  const p1 = document.getElementById('newPassInput').value;
  const p2 = document.getElementById('newPassConfirm').value;
  if (!p1 || p1.length < 6) return toast('A nova senha deve ter pelo menos 6 caracteres.', true);
  if (p1 !== p2) return toast('A confirmação da senha não confere.', true);

  const btn = document.getElementById('btnSaveNewPass');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'Salvando...';
  }
  try {
    const { data, error } = await sb.auth.updateUser({ password: p1 });
    if (error) return toast(error.message || 'Não foi possível atualizar a senha.', true);
    _passwordRecoveryActive = false;
    if (window.history && window.history.replaceState) {
      const cleanUrl = window.location.pathname + window.location.search.replace(/[?&](?:token_hash|type|code)=[^&]*/g, '').replace(/^&/, '?').replace(/\?$/, '');
      window.history.replaceState(null, '', cleanUrl || window.location.pathname);
    }
    toast('Senha redefinida com sucesso!');
    voltarParaLogin();
    if (data && data.user) {
      await onAuthenticated(data.user);
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = 'Salvar Nova Senha';
    }
  }
}

async function cancelarRedefinicaoSenha() {
  _passwordRecoveryActive = false;
  if (window.history && window.history.replaceState) {
    window.history.replaceState(null, '', window.location.pathname);
  }
  if (sb) {
    try { await sb.auth.signOut(); } catch (_) {}
  }
  voltarParaLogin();
}

async function onAuthenticated(user) {
  state.user = user;
  hideErrorBanner();
  document.getElementById('authScreen').style.display = 'none';
  document.getElementById('appShell').style.display = 'block';
  document.getElementById('userEmailLabel').textContent = user.email;

  const gm = document.getElementById('globalMonth');
  if (!gm.value) gm.value = state.hoje.slice(0, 7);

  try {
    await loadBaseData();
    await loadDashboard();
  } catch (_) {}
}

function openModal(id) { document.getElementById(id).classList.add('open'); }
function closeModal(id) { document.getElementById(id).classList.remove('open'); }

function switchTab(name) {
  document.querySelectorAll('.tab-section').forEach((s) => s.classList.remove('active'));
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('active'));
  document.getElementById(`tab-${name}`).classList.add('active');
  document.querySelector(`.nav-btn[data-tab="${name}"]`).classList.add('active');
  if (name === 'resumo') loadDashboard();
  if (name === 'financeiro') loadFinanceiro();
  if (name === 'cadastros') loadCadastros();
  if (name === 'analise') loadAnalise();
  if (name === 'estoque') loadEstoque();
  if (name === 'lista') loadListaCompras();
}

function buildContasOptgroupHtml(includeAll = false, onlyType = null) {
  const ativas = state.contas.filter((c) => c.ativo);
  const contas = ativas.filter((c) => c.tipo === 'CONTA');
  const cartoes = ativas.filter((c) => c.tipo === 'CARTAO');
  if (onlyType === 'CONTA') return contas.map((c) => `<option value="${c.id}">${escHtml(c.nome)}</option>`).join('');
  if (onlyType === 'CARTAO') return cartoes.map((c) => `<option value="${c.id}">${escHtml(c.nome)}</option>`).join('');
  let html = includeAll ? '<option value="">Todas as contas e cartões</option>' : '';
  if (contas.length) html += `<optgroup label="Contas">${contas.map((c) => `<option value="${c.id}">${escHtml(c.nome)}</option>`).join('')}</optgroup>`;
  if (cartoes.length) html += `<optgroup label="Cartões de Crédito">${cartoes.map((c) => `<option value="${c.id}">${escHtml(c.nome)}</option>`).join('')}</optgroup>`;
  return html;
}

function syncContaCartaoSelect(formaElId, selectElId, labelElId, selectedId = null) {
  const forma = document.getElementById(formaElId).value;
  const sel = document.getElementById(selectElId);
  const lbl = labelElId ? document.getElementById(labelElId) : null;
  const needCard = forma === 'CREDITO';
  sel.innerHTML = buildContasOptgroupHtml(false, needCard ? 'CARTAO' : 'CONTA');
  if (lbl) lbl.textContent = needCard ? 'Cartão de Crédito *' : 'Conta *';
  if (selectedId) {
    sel.value = String(selectedId);
  } else if (!needCard) {
    const princ = state.contas.find((c) => c.ativo && c.tipo === 'CONTA' && c.finalidade === 'CONTA_PRINCIPAL_PAGADORA');
    if (princ) sel.value = String(princ.id);
  }
}

function refreshAllAccountSelects() {
  const curFilter = document.getElementById('finContaFilter').value;
  document.getElementById('finContaFilter').innerHTML = buildContasOptgroupHtml(true);
  if (curFilter) document.getElementById('finContaFilter').value = curFilter;

  syncContaCartaoSelect('listaForma', 'listaContaFinalizar', 'listaContaLabel');
  syncContaCartaoSelect('notaForma', 'notaConta', 'notaContaLabel');
  syncContaCartaoSelect('faturaForma', 'faturaConta', 'faturaContaLabel');
  const contasOpts = buildContasOptgroupHtml(false, 'CONTA');
  document.getElementById('mcContaPag').innerHTML = `<option value="">Nenhuma</option>${contasOpts}`;
  document.getElementById('mpfContaOrigem').innerHTML = contasOpts;
  document.getElementById('fatCartaoFilter').innerHTML = `<option value="">Todos os cartões</option>${buildContasOptgroupHtml(false, 'CARTAO')}`;
}

async function loadBaseData() {
  const [contas, categorias] = await Promise.all([
    sbExec(sb.from('contas').select('*').order('ativo', { ascending: false }).order('tipo').order('id'), 'Carregar contas'),
    sbExec(sb.from('categorias').select('*').order('ativo', { ascending: false }).order('tipo').order('grupo').order('nome'), 'Carregar categorias')
  ]);
  state.contas = contas || [];
  state.categorias = categorias || [];
  refreshAllAccountSelects();
  renderModalCategorias();
}

function renderModalCategorias(selectedId = null) {
  const tipo = document.getElementById('mlTipo').value;
  document.getElementById('mlCategoria').innerHTML = '<option value="">Sem categoria</option>' +
    state.categorias
      .filter((c) => c.ativo && c.tipo === tipo)
      .map((c) => `<option value="${c.id}">${escHtml(c.nome)} (${escHtml(c.grupo)})</option>`)
      .join('');
  if (selectedId) document.getElementById('mlCategoria').value = String(selectedId);
}

// === RESUMO (via RPC get_dashboard_resumo -> sem limite de 1000 linhas!) ===
async function loadDashboard() {
  const mes = getSelectedMonth();
  const d = await sbExec(sb.rpc('get_dashboard_resumo', { p_mes: mes }), 'Carregar resumo');
  state.hoje = d.hoje || state.hoje;
  state.contas = d.contas || [];
  refreshAllAccountSelects();

  const sg = d.saldo_geral;
  const diffProj = +(Number(sg.total_contas_projetado) - Number(sg.total_contas)).toFixed(2);
  const revQtd = Number(d.revisar_forma_qtd || 0);
  const badgeRev = document.getElementById('badgeRevisarForma');
  if (badgeRev) {
    badgeRev.textContent = String(revQtd);
    badgeRev.style.display = revQtd > 0 ? 'inline-block' : 'none';
  }

  document.getElementById('kpiCards').innerHTML = `
    <div class="card">
      <div class="card-title">Total em Contas Hoje</div>
      <div class="kpi-value ${sg.total_contas >= 0 ? 'text-green' : 'text-red'}">${brl(sg.total_contas)}</div>
      <div class="kpi-sub">Projetado: ${brl(sg.total_contas_projetado)}${diffProj !== 0 ? ` (${diffProj > 0 ? '+' : ''}${brl(diffProj)})` : ''}</div>
    </div>
    <div class="card">
      <div class="card-title">Fatura Atual do Cartão</div>
      <div class="kpi-value text-amber">${brl(sg.fatura_atual)}</div>
      <div class="kpi-sub">Próximo vencimento (ciclo atual) &bull; Limite disp: ${brl(sg.limite_disponivel)}</div>
    </div>
    <div class="card saldo-hero">
      <div class="card-title">Saldo após a Fatura Atual</div>
      <div class="kpi-value ${sg.saldo_apos_fatura_atual >= 0 ? 'text-green' : 'text-red'}">${brl(sg.saldo_apos_fatura_atual)}</div>
      <div class="kpi-sub">Contas Hoje (${brl(sg.total_contas)}) - Fatura Atual (${brl(sg.fatura_atual)})</div>
    </div>
    <div class="card">
      <div class="card-title">Comprometido Futuro (Parcelas)</div>
      <div class="kpi-value text-blue">${brl(sg.comprometido_futuro)}</div>
      <div class="kpi-sub">Informativo (não subtrai do saldo de hoje) &bull; Mês ${mes}: ${brl(d.resumo_mes.saldo)}</div>
    </div>
  `;

  const contasGeral = state.contas.filter((c) => c.ativo && c.tipo === 'CONTA' && c.entra_saldo_geral);
  document.getElementById('contasGeralList').innerHTML = contasGeral.length
    ? contasGeral.map((c) => {
        const temProj = Math.abs(Number(c.saldo_projetado) - Number(c.saldo_atual)) > 0.009;
        return `
          <div class="list-row" style="cursor:pointer;" onclick="openContaModal(${c.id})">
            <div>
              <strong>${escHtml(c.nome)}</strong>
              <span class="badge badge-blue" style="margin-left:4px;">${escHtml(c.subtipo)}</span>
              ${!c.saldo_inicial_data ? '<span class="badge badge-amber" style="margin-left:4px;">Sem data saldo ini.</span>' : ''}
              <div style="font-size:0.74rem; color:var(--muted);">${escHtml(c.banco || '-')} &bull; ${escHtml(finalidadeLabel(c.finalidade))}${temProj ? ` &bull; Projetado: ${brl(c.saldo_projetado)}` : ''}</div>
            </div>
            <strong class="${Number(c.saldo_atual) >= 0 ? 'text-green' : 'text-red'}">${brl(c.saldo_atual)}</strong>
          </div>
        `;
      }).join('')
    : '<p style="color:var(--muted); font-size:0.84rem;">Nenhuma conta marcada no saldo geral.</p>';

  const cartoes = state.contas.filter((c) => c.ativo && c.tipo === 'CARTAO');
  document.getElementById('cartoesList').innerHTML = cartoes.length
    ? cartoes.map((c) => `
        <div class="list-row">
          <div style="cursor:pointer;" onclick="openContaModal(${c.id})">
            <strong>${escHtml(c.nome)}</strong> <span class="badge badge-blue">Ciclo ${escHtml(c.ciclo_atual || '-')}</span>
            <div style="font-size:0.74rem; color:var(--muted);">
              Fatura atual: <strong>${brl(c.fatura_atual)}</strong> | Comprometido futuro: ${brl(c.parcelas_futuras)}<br/>
              Limite ${brl(c.limite)} | Disp: ${brl(c.limite_disponivel)} | Fecha ${c.dia_fechamento || '-'} / Vence ${c.dia_vencimento || '-'}
            </div>
          </div>
          <div style="display:flex; flex-direction:column; align-items:flex-end; gap:4px;">
            <strong class="text-amber">${brl(c.fatura_atual)}</strong>
            ${Number(c.fatura_atual) > 0 && c.fatura_atual_id ? `<button class="btn btn-sm btn-green" onclick="abrirPagarFaturaPorId(${c.fatura_atual_id})">Pagar Fatura</button>` : ''}
          </div>
        </div>
      `).join('')
    : '<p style="color:var(--muted); font-size:0.84rem;">Nenhum cartão cadastrado.</p>';

  const separadas = state.contas.filter((c) => c.ativo && c.tipo === 'CONTA' && !c.entra_saldo_geral);
  document.getElementById('contasSeparadasList').innerHTML = separadas.length
    ? separadas.map((c) => `
        <div class="list-row" style="cursor:pointer;" onclick="openContaModal(${c.id})">
          <div>
            <strong>${escHtml(c.nome)}</strong>
            <span class="badge ${c.eh_terceiro ? 'badge-purple' : 'badge-amber'}" style="margin-left:4px;">${c.eh_terceiro ? `TERCEIRO (${escHtml(c.titular)})` : escHtml(c.subtipo)}</span>
            <div style="font-size:0.74rem; color:var(--muted);">Fora do Saldo Geral &bull; Projetado: ${brl(c.saldo_projetado)}</div>
          </div>
          <strong class="${Number(c.saldo_atual) >= 0 ? 'text-blue' : 'text-red'}">${brl(c.saldo_atual)}</strong>
        </div>
      `).join('')
    : '<p style="color:var(--muted); font-size:0.84rem;">Nenhuma conta separada.</p>';

  const timeline = d.timeline || [];
  const maxV = Math.max(100, ...timeline.flatMap((t) => [Number(t.receitas), Number(t.despesas)]));
  document.getElementById('timelineChart').innerHTML = timeline.map((t) => `
    <div class="t-col ${t.futuro ? 'futuro' : ''}" title="${t.mes}: +${brl(t.receitas)} | -${brl(t.despesas)}">
      <div class="t-bars">
        <div class="t-bar rec" style="height:${Math.max(3, Math.round((Number(t.receitas) / maxV) * 110))}px"></div>
        <div class="t-bar desp" style="height:${Math.max(3, Math.round((Number(t.despesas) / maxV) * 110))}px"></div>
      </div>
      <div class="t-label">${t.mes.slice(5, 7)}/${t.mes.slice(2, 4)}</div>
    </div>
  `).join('');

  const top = d.top_categorias || [];
  document.getElementById('topCategorias').innerHTML = top.length
    ? top.map((c) => `<div class="list-row"><span>${escHtml(c.categoria)}</span><strong class="text-red">${brl(c.total)}</strong></div>`).join('')
    : '<p style="color:var(--muted); font-size:0.85rem;">Nenhuma despesa nesta competência.</p>';

  const alertas = d.estoque_alertas || [];
  document.getElementById('alertasCasa').innerHTML = alertas.length
    ? alertas.map((a) => `<div class="list-row"><div><strong>${escHtml(a.nome)}</strong><div style="font-size:0.74rem; color:var(--muted);">${localLabel(a.local_estoque)} | Restam ${a.quantidade_atual} ${a.unidade}</div></div><span class="badge ${a.quantidade_atual <= 0 ? 'badge-red' : 'badge-amber'}">${a.quantidade_atual <= 0 ? 'Acabou' : 'Baixo'}</span></div>`).join('')
    : '<p style="color:var(--muted); font-size:0.85rem;">Casa abastecida!</p>';
}

// === EXTRATO / FINANCEIRO (com filtro server-side + paginacao completa) ===
function statusBadgeClass(st) {
  if (st === 'PAGO') return 'btn-green';
  if (st === 'EM_FATURA') return 'btn-amber';
  if (st === 'CANCELADO') return 'btn-ghost';
  return 'btn-amber';
}

async function loadFinanceiro() {
  const escopo = document.getElementById('finEscopo').value;
  const mes = getSelectedMonth();
  const campo = document.getElementById('finCampoData').value === 'vencimento' ? 'data_vencimento' : 'data_compra';
  const conta = document.getElementById('finContaFilter').value;
  const forma = document.getElementById('finFormaFilter').value;
  const status = document.getElementById('finStatusFilter').value;
  const tipo = document.getElementById('finTipoFilter').value;
  const q = norm(document.getElementById('finSearch').value);

  const [y, m] = mes.split('-').map(Number);
  const lastDay = new Date(y, m, 0).getDate();

  let allRows = [];
  let from = 0;
  const pageSize = 500;
  while (true) {
    let query = sb.from('lancamentos').select('*, lancamento_itens(*)').order(campo, { ascending: false }).order('id', { ascending: false }).range(from, from + pageSize - 1);
    if (escopo === 'MES') {
      query = query.gte(campo, `${mes}-01`).lte(campo, `${mes}-${String(lastDay).padStart(2, '0')}`);
    } else if (escopo === 'ANO') {
      query = query.gte(campo, `${y}-01-01`).lte(campo, `${y}-12-31`);
    }
    if (conta) query = query.eq('conta_id', Number(conta));
    if (forma) query = query.eq('forma_pagamento', forma);
    if (document.getElementById('finRevisarForma')?.checked) query = query.eq('forma_pagamento_revisar', true);
    if (status) query = query.eq('status', status);
    else query = query.neq('status', 'CANCELADO');
    if (tipo) query = query.eq('tipo', tipo);
    if (q) query = query.ilike('descricao', `%${q}%`);

    const page = await sbExec(query, 'Carregar extrato');
    allRows = allRows.concat(page || []);
    if (!page || page.length < pageSize || allRows.length >= 2000) break;
    from += pageSize;
  }

  state.lancamentosCache = allRows;
  const catMap = new Map(state.categorias.map((c) => [c.id, c.nome]));
  const contaMap = new Map(state.contas.map((c) => [c.id, c.nome]));

  const box = document.getElementById('lancamentosList');
  if (!allRows.length) {
    box.innerHTML = '<div class="card"><p style="color:var(--muted);">Nenhum lançamento encontrado.</p></div>';
    return;
  }

  box.innerHTML = allRows.map((r) => {
    const itens = r.lancamento_itens || [];
    const isCancel = r.status === 'CANCELADO';
    return `
      <div class="lanc-card" style="${isCancel ? 'opacity:0.55;' : ''}">
        <div class="lanc-header">
          <div>
            <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
              <strong style="${isCancel ? 'text-decoration:line-through;' : ''}">${escHtml(r.descricao)}</strong>
              <span class="badge badge-blue">${escHtml(r.forma_pagamento)}</span>
              ${r.forma_pagamento_revisar ? '<span class="badge badge-amber">REVISAR FORMA</span>' : ''}
              ${r.qtd_parcelas > 1 ? `<span class="badge badge-purple">${escHtml(r.parcela_label)}</span>` : ''}
              ${r.eh_transferencia ? `<span class="badge badge-muted">TRANSF.${r.transferencia_id ? ' LIGADA' : ''}</span>` : ''}
              ${itens.length ? `<button class="badge badge-green" style="border:none; cursor:pointer;" onclick="document.getElementById('ci-${r.id}').classList.toggle('open')">${itens.length} itens &#9662;</button>` : ''}
            </div>
            <div style="font-size:0.75rem; color:var(--muted); margin-top:3px;">
              Compra: ${fmtDate(r.data_compra || r.data)} | Venc: ${fmtDate(r.data_vencimento)}${r.data_pagamento ? ` | Pag: ${fmtDate(r.data_pagamento)}` : ''} | ${escHtml(catMap.get(r.categoria_id) || 'SEM CATEGORIA')} | ${escHtml(contaMap.get(r.conta_id) || '-')}
            </div>
          </div>
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <strong class="${r.tipo === 'RECEITA' ? 'text-green' : 'text-red'}">${r.tipo === 'RECEITA' ? '+' : '-'}${brl(r.valor_parcela)}</strong>
            <button class="btn btn-sm ${statusBadgeClass(r.status)}" onclick="toggleStatusLanc(${r.id}, '${r.status}', '${r.forma_pagamento}', ${r.fatura_id || 'null'}, ${Boolean(r.eh_transferencia)})">${escHtml(r.status)}</button>
            <button class="btn btn-sm btn-ghost" onclick="openEditarLancamentoModal(${r.id})">Editar</button>
            <button class="btn btn-sm btn-red" onclick="openExcluirModal(${r.id})">X</button>
          </div>
        </div>
        ${itens.length ? `<div class="lanc-items-box" id="ci-${r.id}"><div class="item-chip-list">${itens.map((it) => `<div class="item-chip"><span><strong>${escHtml(it.nome_item)}</strong> (${it.quantidade} ${escHtml(it.unidade)})<br><small style="color:var(--muted);">${localLabel(it.local_estoque)}</small></span><strong>${brl(it.valor_total)}</strong></div>`).join('')}</div></div>` : ''}
      </div>
    `;
  }).join('');
}

async function toggleStatusLanc(id, atual, forma, faturaId = null, ehTransf = false) {
  if (!ehTransf && forma === 'CREDITO' && atual !== 'PAGO') {
    toast('Compras no cartão são quitadas pelo pagamento da fatura.');
    if (faturaId) return abrirPagarFaturaPorId(faturaId);
    return abrirAbaFaturas();
  }
  const novo = atual === 'PAGO' ? (forma === 'CREDITO' ? 'EM_FATURA' : 'PENDENTE') : 'PAGO';
  await sbExec(
    sb.from('lancamentos').update({ status: novo, data_pagamento: novo === 'PAGO' ? state.hoje : null }).eq('id', id),
    'Alterar status'
  );
  await loadDashboard();
  await loadFinanceiro();
}

// === MODAL NOVO / EDITAR LANCAMENTO ===
function openNovoLancamentoModal() {
  document.getElementById('mlId').value = '';
  document.getElementById('mlTitle').textContent = 'Novo Lançamento';
  document.getElementById('mlTipo').value = 'DESPESA';
  document.getElementById('mlForma').value = 'DEBITO';
  document.getElementById('mlDataCompra').value = state.hoje;
  document.getElementById('mlVenc').value = state.hoje;
  document.getElementById('mlDataPag').value = state.hoje;
  document.getElementById('mlValor').value = '';
  document.getElementById('mlValorLabel').textContent = 'Valor Total (R$) *';
  document.getElementById('mlParcelas').value = 1;
  document.getElementById('mlParcelasWrap').style.display = 'block';
  document.getElementById('mlHistoricoBox').style.display = 'none';
  document.getElementById('mlDesc').value = '';
  document.getElementById('mlObs').value = '';
  renderModalCategorias();
  onChangeModalForma();
  renderParcelasPreview();
  openModal('modalLancamento');
}

async function openEditarLancamentoModal(id) {
  const r = state.lancamentosCache.find((x) => x.id === id);
  if (!r) return;
  document.getElementById('mlId').value = r.id;
  document.getElementById('mlTitle').textContent = `Editar (${r.codigo})`;
  document.getElementById('mlTipo').value = r.tipo;
  renderModalCategorias(r.categoria_id);

  const fpSel = document.getElementById('mlForma');
  if (r.forma_pagamento === 'TRANSFERENCIA' && ![...fpSel.options].some((o) => o.value === 'TRANSFERENCIA')) {
    fpSel.insertAdjacentHTML('beforeend', '<option value="TRANSFERENCIA">TRANSFERENCIA</option>');
  }
  fpSel.value = r.forma_pagamento;
  syncContaCartaoSelect('mlForma', 'mlConta', 'mlContaLabel', r.conta_id);

  document.getElementById('mlDataCompra').value = r.data_compra || r.data;
  document.getElementById('mlVenc').value = r.data_vencimento;
  document.getElementById('mlDataPag').value = r.data_pagamento || '';
  document.getElementById('mlValor').value = r.valor_parcela;
  document.getElementById('mlValorLabel').textContent = r.qtd_parcelas > 1 ? `Valor Parcela (${r.parcela_label}) *` : 'Valor (R$) *';
  document.getElementById('mlParcelasWrap').style.display = 'none';
  document.getElementById('mlParcelasPreview').style.display = 'none';
  document.getElementById('mlStatus').disabled = false;
  document.getElementById('mlStatus').value = r.status;
  document.getElementById('mlDesc').value = r.descricao;
  document.getElementById('mlObs').value = r.obs || '';
  onChangeModalStatus();

  const histBox = document.getElementById('mlHistoricoBox');
  histBox.style.display = 'block';
  document.getElementById('mlHistoricoList').innerHTML = '<p style="color:var(--muted);font-size:0.78rem;">Carregando histórico...</p>';
  openModal('modalLancamento');

  try {
    const hist = await sbExec(
      sb.from('lancamento_historico').select('*').eq('lancamento_id', id).order('created_at', { ascending: false }).limit(20),
      'Histórico'
    );
    document.getElementById('mlHistoricoList').innerHTML = (hist && hist.length)
      ? hist.map((h) => {
          const antes = h.antes_json || {};
          const depois = h.depois_json || {};
          return `
            <div class="hist-item">
              <div><strong>${escHtml(h.acao)}</strong> &bull; ${new Date(h.created_at).toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' })}</div>
              <div style="color:var(--muted); margin-top:3px;">
                Antes: ${escHtml(antes.descricao || '-')} | ${brl(antes.valor_parcela)} | ${escHtml(antes.status || '-')}<br/>
                Depois: ${escHtml(depois.descricao || '-')} | ${brl(depois.valor_parcela)} | ${escHtml(depois.status || '-')}
              </div>
            </div>
          `;
        }).join('')
      : '<p style="color:var(--muted); font-size:0.78rem;">Nenhuma alteração registrada ainda.</p>';
  } catch (_) {}
}

function onChangeModalForma() {
  const isEdit = Boolean(document.getElementById('mlId').value);
  const forma = document.getElementById('mlForma').value;
  syncContaCartaoSelect('mlForma', 'mlConta', 'mlContaLabel');
  const stEl = document.getElementById('mlStatus');
  if (forma === 'CREDITO') {
    if (stEl.value !== 'CANCELADO') stEl.value = 'EM_FATURA';
    stEl.disabled = !isEdit;
    onChangeModalDatasOuConta();
  } else if (!isEdit) {
    stEl.disabled = false;
    const dt = document.getElementById('mlDataCompra').value || state.hoje;
    stEl.value = ['DEBITO', 'PIX', 'DINHEIRO', 'AJUSTE'].includes(forma)
      ? (dt > state.hoje ? 'PENDENTE' : 'PAGO')
      : 'PENDENTE';
    onChangeModalDatasOuConta();
  } else {
    stEl.disabled = false;
    if (stEl.value === 'EM_FATURA') {
      const dt = document.getElementById('mlDataCompra').value || state.hoje;
      stEl.value = (dt <= state.hoje && ['DEBITO', 'PIX', 'DINHEIRO', 'AJUSTE'].includes(forma)) ? 'PAGO' : 'PENDENTE';
    }
  }
  onChangeModalStatus();
}

function onChangeModalDatasOuConta() {
  const isEdit = Boolean(document.getElementById('mlId').value);
  const forma = document.getElementById('mlForma').value;
  const dt = document.getElementById('mlDataCompra').value || state.hoje;
  if (forma === 'CREDITO') {
    const card = state.contas.find((c) => c.id === Number(document.getElementById('mlConta').value));
    if (card && card.dia_fechamento && card.dia_vencimento) {
      document.getElementById('mlVenc').value = calcPrimeiroVencCartao(dt, card.dia_fechamento, card.dia_vencimento);
    } else if (!isEdit) {
      document.getElementById('mlVenc').value = dt;
    }
    if (document.getElementById('mlStatus').value !== 'CANCELADO') {
      document.getElementById('mlStatus').value = 'EM_FATURA';
    }
  } else if (!isEdit) {
    document.getElementById('mlVenc').value = dt;
    if (['DEBITO', 'PIX', 'DINHEIRO'].includes(forma)) {
      document.getElementById('mlStatus').value = dt > state.hoje ? 'PENDENTE' : 'PAGO';
      document.getElementById('mlDataPag').value = dt <= state.hoje ? dt : '';
    }
  }
  onChangeModalStatus();
}

function onChangeModalStatus() {
  const st = document.getElementById('mlStatus').value;
  const wrap = document.getElementById('mlDataPagWrap');
  if (st === 'PAGO') {
    wrap.style.display = 'block';
    if (!document.getElementById('mlDataPag').value) document.getElementById('mlDataPag').value = document.getElementById('mlDataCompra').value || state.hoje;
  } else {
    wrap.style.display = 'none';
    document.getElementById('mlDataPag').value = '';
  }
}

function renderParcelasPreview() {
  const el = document.getElementById('mlParcelasPreview');
  if (document.getElementById('mlId').value) { el.style.display = 'none'; return; }
  const val = Number(document.getElementById('mlValor').value || 0);
  const qtd = Math.max(1, Number(document.getElementById('mlParcelas').value || 1));
  if (val > 0 && qtd > 1) {
    const arr = splitParcelasExatas(val, qtd);
    const soma = arr.reduce((a, b) => a + b, 0);
    const txt = qtd <= 4 ? arr.map((v, i) => `${i + 1}/${qtd}: ${brl(v)}`).join(' + ') : `${qtd - 1}x de ${brl(arr[0])} + última: ${brl(arr[qtd - 1])}`;
    el.textContent = `Parcelamento exato: ${txt} = ${brl(soma)}`;
    el.style.display = 'block';
  } else {
    el.style.display = 'none';
  }
}

async function salvarLancamentoModal() {
  const id = document.getElementById('mlId').value;
  const desc = norm(document.getElementById('mlDesc').value);
  const val = Number(document.getElementById('mlValor').value || 0);
  if (!desc || val <= 0) return toast('Informe descrição e valor > 0.', true);

  if (id) {
    const st = document.getElementById('mlStatus').value;
    const old = state.lancamentosCache.find((x) => String(x.id) === String(id));
    await sbExec(
      sb.from('lancamentos').update({
        tipo: document.getElementById('mlTipo').value,
        forma_pagamento: document.getElementById('mlForma').value,
        conta_id: Number(document.getElementById('mlConta').value),
        categoria_id: Number(document.getElementById('mlCategoria').value) || null,
        data_compra: document.getElementById('mlDataCompra').value,
        data: document.getElementById('mlDataCompra').value,
        data_vencimento: document.getElementById('mlVenc').value,
        data_pagamento: st === 'PAGO' ? (document.getElementById('mlDataPag').value || state.hoje) : null,
        valor_parcela: val,
        valor_total: old && old.qtd_parcelas > 1 ? old.valor_total : val,
        status: st,
        descricao: desc,
        obs: norm(document.getElementById('mlObs').value)
      }).eq('id', Number(id)),
      'Editar lançamento'
    );
    toast('Lançamento atualizado e registrado no histórico!');
  } else {
    await sbExec(
      sb.rpc('criar_lancamento_parcelado', {
        p_tipo: document.getElementById('mlTipo').value,
        p_descricao: desc,
        p_valor_total: val,
        p_forma_pagamento: document.getElementById('mlForma').value,
        p_conta_id: Number(document.getElementById('mlConta').value),
        p_categoria_id: Number(document.getElementById('mlCategoria').value) || null,
        p_data_compra: document.getElementById('mlDataCompra').value,
        p_data_vencimento: document.getElementById('mlVenc').value,
        p_qtd_parcelas: Number(document.getElementById('mlParcelas').value || 1),
        p_status: document.getElementById('mlStatus').value,
        p_data_pagamento: document.getElementById('mlStatus').value === 'PAGO' ? document.getElementById('mlDataPag').value : null,
        p_obs: norm(document.getElementById('mlObs').value)
      }),
      'Criar lançamento'
    );
    toast('Salvo na nuvem!');
  }
  closeModal('modalLancamento');
  await loadDashboard();
  if (document.getElementById('tab-financeiro').classList.contains('active')) await loadFinanceiro();
}

// === TRANSFERENCIA ===
function openTransferenciaModal() {
  document.getElementById('trOrigem').innerHTML = buildContasOptgroupHtml(false, 'CONTA');
  document.getElementById('trDestino').innerHTML = buildContasOptgroupHtml(false);
  const sal = state.contas.find((c) => c.ativo && c.subtipo === 'SALARIO');
  const cc = state.contas.find((c) => c.ativo && c.finalidade === 'CONTA_PRINCIPAL_PAGADORA');
  if (sal) document.getElementById('trOrigem').value = String(sal.id);
  if (cc) document.getElementById('trDestino').value = String(cc.id);
  document.getElementById('trValor').value = '';
  document.getElementById('trData').value = state.hoje;
  document.getElementById('trDesc').value = '';
  document.getElementById('trObs').value = '';
  openModal('modalTransferencia');
}

async function salvarTransferencia() {
  await sbExec(
    sb.rpc('criar_transferencia', {
      p_conta_origem_id: Number(document.getElementById('trOrigem').value),
      p_conta_destino_id: Number(document.getElementById('trDestino').value),
      p_valor: Number(document.getElementById('trValor').value || 0),
      p_data: document.getElementById('trData').value,
      p_descricao: norm(document.getElementById('trDesc').value),
      p_obs: norm(document.getElementById('trObs').value)
    }),
    'Criar transferência'
  );
  closeModal('modalTransferencia');
  toast('Transferência criada com 2 pernas ligadas!');
  await loadDashboard();
  if (document.getElementById('tab-financeiro').classList.contains('active')) await loadFinanceiro();
}

// === EXCLUSAO COM IMPACTO ===
async function openExcluirModal(id) {
  const imp = await sbExec(sb.rpc('get_impacto_exclusao', { p_lancamento_id: id }), 'Calcular impacto');
  document.getElementById('exLancId').value = id;
  const l = imp.lancamento;
  let efeitoHtml = '';
  if (Number(imp.efeito_saldo_hoje) !== 0) {
    efeitoHtml = `<div><strong>Efeito no Saldo Hoje (${escHtml(imp.conta_nome)}):</strong> <span class="${imp.efeito_saldo_hoje >= 0 ? 'text-green' : 'text-red'}">${imp.efeito_saldo_hoje >= 0 ? '+' : ''}${brl(imp.efeito_saldo_hoje)}</span></div>`;
  } else if (Number(imp.efeito_gastos_cartao) !== 0) {
    efeitoHtml = `<div><strong>Efeito nos Gastos no Cartão (${escHtml(imp.conta_nome)}):</strong> <span class="text-amber">${imp.efeito_gastos_cartao >= 0 ? '+' : ''}${brl(imp.efeito_gastos_cartao)}</span></div>`;
  } else {
    efeitoHtml = '<div style="color:var(--muted);">Sem efeito no saldo de hoje.</div>';
  }
  document.getElementById('exImpactoBody').innerHTML = `
    <div style="margin-bottom:6px;"><strong>${escHtml(l.descricao)}</strong> (${brl(l.valor_parcela)} &bull; ${escHtml(l.status)})</div>
    <div style="font-size:0.78rem; color:var(--muted); margin-bottom:8px;">Compra: ${fmtDate(l.data_compra)} | Venc: ${fmtDate(l.data_vencimento)} | ${escHtml(imp.conta_nome)}</div>
    ${efeitoHtml}
    ${imp.par_transferencia ? `<div style="margin-top:8px; color:var(--amber);">Transferência ligada a: <strong>${escHtml(imp.par_transferencia.conta_nome)}</strong> (${imp.par_transferencia.tipo} ${brl(imp.par_transferencia.valor)})</div>` : ''}
  `;
  document.getElementById('exParWrap').style.display = imp.par_transferencia ? 'flex' : 'none';
  document.getElementById('exExcluirPar').checked = true;
  openModal('modalExcluir');
}

async function confirmarExclusaoLanc() {
  const id = Number(document.getElementById('exLancId').value);
  const exPar = document.getElementById('exExcluirPar').checked;
  await sbExec(sb.rpc('excluir_lancamento_com_par', { p_lancamento_id: id, p_excluir_par: exPar }), 'Excluir lançamento');
  closeModal('modalExcluir');
  toast('Lançamento excluído (histórico preservado).');
  await loadDashboard();
  if (document.getElementById('tab-financeiro').classList.contains('active')) await loadFinanceiro();
}

// === CADASTROS (CONTAS, FATURAS, CONCILIACAO, CATEGORIAS, RECORRENTES) ===
function selectCadMode(mode, btn) {
  document.querySelectorAll('#cadPills .pill').forEach((p) => p.classList.remove('active'));
  if (btn) btn.classList.add('active');
  else document.querySelector(`#cadPills .pill[data-cad="${mode}"]`)?.classList.add('active');
  ['contas', 'faturas', 'conciliacao', 'categorias', 'recorrentes'].forEach((m) => {
    const el = document.getElementById(`cad-${m}`);
    if (el) el.style.display = m === mode ? 'block' : 'none';
  });
  if (mode === 'faturas') loadFaturas();
  else if (mode === 'conciliacao') loadConciliacoes();
  else loadCadastros();
}

async function loadConciliacoes() {
  const sel = document.getElementById('concConta');
  if (sel) {
    const contas = state.contas.filter((c) => c.tipo === 'CONTA' && c.ativo);
    const cur = sel.value;
    sel.innerHTML = contas.map((c) => `<option value="${c.id}">${escHtml(c.nome)} (${brl(c.saldo_atual)})</option>`).join('');
    if (cur && contas.some((c) => String(c.id) === cur)) sel.value = cur;
  }
  const dtEl = document.getElementById('concData');
  if (dtEl && !dtEl.value) dtEl.value = state.hoje;
  atualizarPreviewConciliacao();

  const rows = await sbExec(sb.rpc('get_conciliacoes_conta', { p_conta_id: null }), 'Carregar conciliações') || [];
  state.conciliacoes = rows;
  const box = document.getElementById('concHistoricoList');
  if (!box) return;
  if (!rows.length) {
    box.innerHTML = '<p style="color:var(--muted); font-size:0.84rem;">Nenhuma conciliação registrada ainda.</p>';
    return;
  }
  const stBadge = (s) => s === 'CONCILIADA' ? 'badge-green' : (s === 'AJUSTADA' ? 'badge-blue' : 'badge-amber');
  box.innerHTML = rows.map((r) => `
    <div class="hist-item">
      <div style="display:flex; justify-content:space-between; gap:8px; flex-wrap:wrap;">
        <strong>${escHtml(r.conta_nome)} &bull; ${fmtDate(r.data_referencia)}</strong>
        <span class="badge ${stBadge(r.status)}">${escHtml(r.status)}</span>
      </div>
      <div style="font-size:0.78rem; margin-top:4px;">
        Real banco: <strong>${brl(r.saldo_real_banco)}</strong> | Sistema: <strong>${brl(r.saldo_sistema)}</strong> |
        Diferença: <strong class="${Number(r.diferenca) === 0 ? 'text-green' : 'text-amber'}">${Number(r.diferenca) >= 0 ? '+' : ''}${brl(r.diferenca)}</strong>
      </div>
      ${r.motivo ? `<div style="font-size:0.74rem; color:var(--muted); margin-top:2px;">Motivo: ${escHtml(r.motivo)}</div>` : ''}
    </div>
  `).join('');
}

async function atualizarPreviewConciliacao() {
  const box = document.getElementById('concPreviewBox');
  if (!box) return;
  const cid = Number(document.getElementById('concConta')?.value || 0);
  const conta = state.contas.find((c) => c.id === cid);
  const dtRef = document.getElementById('concData')?.value || state.hoje;
  const rawReal = document.getElementById('concSaldoReal')?.value;
  if (!conta) {
    box.innerHTML = '<span style="color:var(--muted);">Selecione uma conta.</span>';
    return;
  }
  let saldoSis = Number(conta.saldo_atual || 0);
  const cacheKey = `${cid}:${dtRef}`;
  if (state.concSaldoRef && state.concSaldoRef.key === cacheKey) {
    saldoSis = state.concSaldoRef.saldo;
  } else if (sb) {
    try {
      const s = await sbExec(sb.rpc('calcular_saldo_conta_em', { p_conta_id: cid, p_data_referencia: dtRef }), 'Calcular saldo na data');
      saldoSis = Number(s?.saldo_sistema ?? saldoSis);
      state.concSaldoRef = { key: cacheKey, saldo: saldoSis };
    } catch (_) {}
  }
  const refLbl = fmtDate(dtRef);
  if (rawReal === '' || rawReal === null || rawReal === undefined) {
    box.innerHTML = `<div>Saldo no sistema em <strong>${refLbl}</strong> (${escHtml(conta.nome)}): <strong>${brl(saldoSis)}</strong>. Informe o saldo real do banco para calcular a diferença.</div>`;
    return;
  }
  const saldoReal = Number(rawReal);
  const diff = +(saldoReal - saldoSis).toFixed(2);
  box.innerHTML = `
    <div>Saldo no sistema (${refLbl}): <strong>${brl(saldoSis)}</strong> | Saldo real informado: <strong>${brl(saldoReal)}</strong></div>
    <div style="margin-top:4px;">Diferença calculada: <strong class="${Math.abs(diff) < 0.01 ? 'text-green' : 'text-amber'}">${diff >= 0 ? '+' : ''}${brl(diff)}</strong>
      ${Math.abs(diff) < 0.01 ? ' (Conta fechada!)' : ' (Sem alterar lançamentos antigos)'}
    </div>
  `;
}

async function registrarConciliacao(aplicarAjuste) {
  const conta_id = Number(document.getElementById('concConta').value);
  const data_referencia = document.getElementById('concData').value || state.hoje;
  const rawReal = document.getElementById('concSaldoReal').value;
  const motivo = norm(document.getElementById('concMotivo').value);
  if (rawReal === '') return toast('Informe o saldo real do banco.', true);
  if (aplicarAjuste && motivo.length < 3) {
    return toast('Informe o motivo obrigatório (mínimo 3 caracteres) para lançar AJUSTE.', true);
  }
  const res = await sbExec(sb.rpc('registrar_conciliacao_conta', {
    p_conta_id: conta_id,
    p_data_referencia: data_referencia,
    p_saldo_real_banco: Number(rawReal),
    p_aplicar_ajuste: Boolean(aplicarAjuste),
    p_motivo: motivo
  }), 'Conciliar conta');
  const saldoFechado = res.saldo_sistema_depois ?? res.saldo_pos_conciliacao ?? Number(rawReal);
  toast(res.status === 'AJUSTADA'
    ? `Ajuste lançado! Saldo fechado em ${brl(saldoFechado)}.`
    : (res.status === 'CONCILIADA' ? 'Conta conciliada sem diferença!' : `Divergência de ${brl(res.diferenca)} registrada (sem ajuste).`));
  state.concSaldoRef = null;
  document.getElementById('concMotivo').value = '';
  await loadDashboard();
  await loadConciliacoes();
}

function abrirAbaFaturas() {
  switchTab('cadastros');
  selectCadMode('faturas');
}

async function loadFaturas() {
  const cid = document.getElementById('fatCartaoFilter')?.value || '';
  const rows = await sbExec(sb.rpc('get_faturas_cartao', { p_cartao_id: cid ? Number(cid) : null }), 'Carregar faturas') || [];
  state.faturas = rows;
  const box = document.getElementById('faturasList');
  if (!rows.length) {
    box.innerHTML = '<p style="color:var(--muted); font-size:0.84rem;">Nenhuma fatura registrada.</p>';
    return;
  }
  const stBadge = (s) => s === 'PAGA' ? 'badge-green' : (s === 'PAGA_PARCIAL' ? 'badge-blue' : (s === 'FECHADA' ? 'badge-red' : 'badge-amber'));
  box.innerHTML = rows.map((f) => `
    <div class="lanc-card">
      <div class="lanc-header">
        <div>
          <div style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
            <strong>${escHtml(f.cartao_nome)} &bull; Ciclo ${escHtml(f.ciclo)}</strong>
            ${f.eh_fatura_atual ? '<span class="badge badge-amber">FATURA ATUAL</span>' : ''}
            <span class="badge ${stBadge(f.status)}">${escHtml(f.status)}</span>
            <button class="badge badge-blue" style="border:none; cursor:pointer;" onclick="document.getElementById('fat-det-${f.id}').classList.toggle('open')">${(f.itens || []).length} itens &#9662;</button>
          </div>
          <div style="font-size:0.75rem; color:var(--muted); margin-top:3px;">
            Fech: ${fmtDate(f.data_fechamento)} | Venc: ${fmtDate(f.data_vencimento)} | Total: <strong>${brl(f.valor_total)}</strong> | Pago: ${brl(f.valor_pago)} | Restante: <strong class="${Number(f.valor_restante) > 0 ? 'text-amber' : 'text-green'}">${brl(f.valor_restante)}</strong>
          </div>
        </div>
        <div>
          ${Number(f.valor_restante) > 0 ? `<button class="btn btn-sm btn-green" onclick="openPagarFaturaModal(${f.id})">Pagar Fatura</button>` : '<span class="badge badge-green">Quitada</span>'}
        </div>
      </div>
      <div class="lanc-items-box" id="fat-det-${f.id}">
        ${(f.pagamentos || []).length ? `<div style="margin-bottom:8px;"><div style="font-size:0.74rem; color:var(--green); margin-bottom:4px;">Pagamentos (transferências):</div>${f.pagamentos.map((p) => `<div class="item-chip"><span>${fmtDate(p.data_pagamento)} &bull; De ${escHtml(p.conta_origem_nome || '-')}</span><strong class="text-green">${brl(p.valor)}</strong></div>`).join('')}</div>` : ''}
        <div class="item-chip-list">
          ${(f.itens || []).map((it) => `<div class="item-chip"><span><strong>${escHtml(it.descricao)}</strong> (${escHtml(it.parcela_label)})<br><small style="color:var(--muted);">${fmtDate(it.data_compra)} | ${escHtml(it.categoria_nome)} | ${escHtml(it.status)}</small></span><strong class="${it.tipo === 'RECEITA' ? 'text-green' : 'text-red'}">${it.tipo === 'RECEITA' ? '-' : ''}${brl(it.valor_parcela)}</strong></div>`).join('')}
        </div>
      </div>
    </div>
  `).join('');
}

async function abrirPagarFaturaPorId(faturaId) {
  await loadFaturas();
  openPagarFaturaModal(faturaId);
}

function openPagarFaturaModal(faturaId) {
  const f = state.faturas.find((x) => x.id === faturaId);
  if (!f) return;
  document.getElementById('mpfFaturaId').value = f.id;
  document.getElementById('mpfRestanteMax').value = f.valor_restante;
  document.getElementById('mpfTitle').textContent = `Pagar Fatura ${f.cartao_nome} (${f.ciclo})`;
  document.getElementById('mpfResumo').innerHTML = `
    <div><strong>Total:</strong> ${brl(f.valor_total)} | <strong>Já pago:</strong> ${brl(f.valor_pago)} | <strong>Restante:</strong> <span class="text-amber">${brl(f.valor_restante)}</span></div>
    <div style="font-size:0.78rem; color:var(--muted); margin-top:4px;">Vencimento: ${fmtDate(f.data_vencimento)} &bull; Cria transferência conta &rarr; cartão sem aumentar o gasto do mês.</div>
  `;
  document.getElementById('mpfContaOrigem').innerHTML = buildContasOptgroupHtml(false, 'CONTA');
  if (f.conta_pagamento_padrao_id) document.getElementById('mpfContaOrigem').value = String(f.conta_pagamento_padrao_id);
  document.getElementById('mpfValor').value = Number(f.valor_restante).toFixed(2);
  document.getElementById('mpfData').value = state.hoje;
  document.getElementById('mpfObs').value = '';
  atualizarPreviewRestanteFatura();
  openModal('modalPagarFatura');
}

function atualizarPreviewRestanteFatura() {
  const max = Number(document.getElementById('mpfRestanteMax').value || 0);
  const val = Number(document.getElementById('mpfValor').value || 0);
  const rest = +(max - val).toFixed(2);
  const el = document.getElementById('mpfPreviewRestante');
  if (val <= 0) el.textContent = 'Informe um valor maior que zero.';
  else if (val > max + 0.001) el.textContent = `Valor excede o restante (${brl(max)}).`;
  else if (rest === 0) el.textContent = 'Pagamento integral: fatura quitada e itens baixados para PAGO.';
  else el.textContent = `Pagamento parcial: restará ${brl(rest)} em aberto.`;
}

async function confirmarPagarFatura() {
  const id = Number(document.getElementById('mpfFaturaId').value);
  const res = await sbExec(sb.rpc('pagar_fatura', {
    p_fatura_id: id,
    p_conta_origem_id: Number(document.getElementById('mpfContaOrigem').value),
    p_valor: Number(document.getElementById('mpfValor').value || 0),
    p_data_pagamento: document.getElementById('mpfData').value,
    p_obs: norm(document.getElementById('mpfObs').value)
  }), 'Pagar fatura');
  closeModal('modalPagarFatura');
  toast(`Pagamento de ${brl(res.valor_pago_agora)} registrado! Restante: ${brl(res.fatura.valor_restante)}.`);
  await loadDashboard();
  if (document.getElementById('cad-faturas').style.display !== 'none') await loadFaturas();
}

async function loadCadastros() {
  await loadBaseData();
  const dash = await sbExec(sb.rpc('get_dashboard_resumo', { p_mes: getSelectedMonth() }), 'Saldos contas');
  state.contas = dash.contas || state.contas;
  const recs = await sbExec(sb.from('recorrencias').select('*').order('ativo', { ascending: false }).order('dia_vencimento'), 'Carregar recorrências');
  state.recorrencias = recs || [];
  refreshAllAccountSelects();

  const contas = state.contas;
  document.getElementById('cadContasList').innerHTML = contas.map((c) => {
    const isCard = c.tipo === 'CARTAO';
    const pagNome = c.conta_pagamento_padrao_id ? (contas.find((x) => x.id === c.conta_pagamento_padrao_id)?.nome || '-') : '-';
    return `
      <div class="list-row" style="${!c.ativo ? 'opacity:0.55;' : ''}">
        <div>
          <strong>${escHtml(c.nome)}</strong>
          <span class="badge ${isCard ? 'badge-amber' : 'badge-blue'}">${escHtml(c.tipo)} &bull; ${escHtml(c.subtipo)}</span>
          ${!isCard && c.entra_saldo_geral ? '<span class="badge badge-green">Saldo Geral</span>' : ''}
          ${!isCard && !c.entra_saldo_geral ? '<span class="badge badge-muted">Separada</span>' : ''}
          ${c.eh_terceiro ? `<span class="badge badge-purple">Terceiro: ${escHtml(c.titular)}</span>` : ''}
          ${!c.ativo ? '<span class="badge badge-red">INATIVA</span>' : ''}
          <div style="font-size:0.75rem; color:var(--muted); margin-top:3px;">
            ${isCard
              ? `Banco: ${escHtml(c.banco || '-')} | Limite: ${brl(c.limite)} | Fecha ${c.dia_fechamento || '-'} / Vence ${c.dia_vencimento || '-'} | Padrão: ${escHtml(pagNome)} | Anuidade: ${brl(c.anuidade)}`
              : `Banco: ${escHtml(c.banco || '-')} | Papel: ${escHtml(finalidadeLabel(c.finalidade))} | Saldo Inicial: <strong>${brl(c.saldo_inicial)}</strong> ${c.saldo_inicial_data ? `em ${fmtDate(c.saldo_inicial_data)}` : '<span class="text-amber">(SEM DATA - CONFERIR)</span>'} | Hoje: <strong>${brl(c.saldo_atual)}</strong>`
            }
          </div>
        </div>
        <button class="btn btn-sm btn-ghost" onclick="openContaModal(${c.id})">Editar</button>
      </div>
    `;
  }).join('');

  document.getElementById('cadCategoriasBody').innerHTML = state.categorias.map((c) => `
    <tr style="${!c.ativo ? 'opacity:0.5;' : ''}">
      <td>${escHtml(c.codigo)}</td>
      <td><strong>${escHtml(c.nome)}</strong></td>
      <td><span class="badge ${c.tipo === 'RECEITA' ? 'badge-green' : 'badge-red'}">${escHtml(c.tipo)}</span></td>
      <td>${escHtml(c.grupo)}</td>
      <td>${c.ativo ? 'ATIVA' : 'INATIVA'}</td>
      <td><button class="btn btn-sm btn-ghost" onclick="openCategoriaModal(${c.id})">Editar</button></td>
    </tr>
  `).join('');

  const contaMap = new Map(state.contas.map((c) => [c.id, c.nome]));
  const catMap = new Map(state.categorias.map((c) => [c.id, c.nome]));
  document.getElementById('cadRecorrentesList').innerHTML = state.recorrencias.length
    ? state.recorrencias.map((r) => `
        <div class="list-row" style="${!r.ativo ? 'opacity:0.55;' : ''}">
          <div>
            <strong>${escHtml(r.descricao)}</strong>
            <span class="badge ${r.tipo === 'RECEITA' ? 'badge-green' : 'badge-red'}">${escHtml(r.tipo)}</span>
            <span class="badge badge-blue">${escHtml(r.forma_pagamento)}</span>
            <div style="font-size:0.75rem; color:var(--muted);">Dia ${r.dia_vencimento} | ${escHtml(contaMap.get(r.conta_id) || '-')} | ${escHtml(catMap.get(r.categoria_id) || 'SEM CAT')}</div>
          </div>
          <div style="display:flex; align-items:center; gap:8px;">
            <strong>${brl(r.valor)}</strong>
            <button class="btn btn-sm btn-ghost" onclick="openRecorrenciaModal(${r.id})">Editar</button>
          </div>
        </div>
      `).join('')
    : '<p style="color:var(--muted); font-size:0.84rem;">Nenhuma recorrência cadastrada.</p>';
}

function openContaModal(id = null, tipoDefault = 'CONTA') {
  const c = id ? state.contas.find((x) => x.id === id) : null;
  document.getElementById('mcId').value = c ? c.id : '';
  document.getElementById('mcTitulo').textContent = c ? `Editar ${c.nome}` : (tipoDefault === 'CARTAO' ? 'Novo Cartão' : 'Nova Conta');
  document.getElementById('mcNome').value = c ? c.nome : '';
  document.getElementById('mcTipo').value = c ? c.tipo : tipoDefault;
  document.getElementById('mcBanco').value = c ? (c.banco || '') : '';
  document.getElementById('mcSubtipo').value = c ? (c.subtipo || 'CORRENTE') : 'CORRENTE';
  document.getElementById('mcTitular').value = c ? (c.titular || 'PROPRIO') : 'PROPRIO';
  document.getElementById('mcFinalidade').value = c ? (c.finalidade || 'OUTRAS_RENDAS') : 'OUTRAS_RENDAS';
  document.getElementById('mcSaldo').value = c ? (c.saldo_inicial || 0) : 0;
  document.getElementById('mcSaldoData').value = c && c.saldo_inicial_data ? c.saldo_inicial_data : '';
  document.getElementById('mcLimite').value = c ? (c.limite || 0) : 0;
  document.getElementById('mcFech').value = c && c.dia_fechamento ? c.dia_fechamento : '';
  document.getElementById('mcVenc').value = c && c.dia_vencimento ? c.dia_vencimento : '';
  document.getElementById('mcContaPag').value = c && c.conta_pagamento_padrao_id ? String(c.conta_pagamento_padrao_id) : '';
  document.getElementById('mcAnuidade').value = c ? (c.anuidade || 0) : 0;
  document.getElementById('mcEntraGeral').checked = c ? Boolean(c.entra_saldo_geral) : (tipoDefault !== 'CARTAO');
  document.getElementById('mcTerceiro').checked = c ? Boolean(c.eh_terceiro) : false;
  document.getElementById('mcAtivo').checked = c ? Boolean(c.ativo) : true;
  document.getElementById('mcObs').value = c ? (c.obs || '') : '';
  onChangeContaTipoModal();
  openModal('modalConta');
}

function onChangeContaTipoModal() {
  const isCard = document.getElementById('mcTipo').value === 'CARTAO';
  ['mcSubtipoWrap', 'mcFinalidadeWrap', 'mcSaldoWrap', 'mcSaldoDataWrap', 'mcEntraGeralWrap'].forEach((id) => {
    document.getElementById(id).style.display = isCard ? 'none' : 'block';
  });
  ['mcLimiteWrap', 'mcFechWrap', 'mcVencWrap', 'mcContaPagWrap', 'mcAnuidadeWrap'].forEach((id) => {
    document.getElementById(id).style.display = isCard ? 'block' : 'none';
  });
}

async function salvarContaModal() {
  const id = document.getElementById('mcId').value;
  const isCard = document.getElementById('mcTipo').value === 'CARTAO';
  const nome = norm(document.getElementById('mcNome').value);
  if (!nome) return toast('Informe o nome.', true);

  const payload = {
    nome,
    tipo: isCard ? 'CARTAO' : 'CONTA',
    banco: norm(document.getElementById('mcBanco').value),
    subtipo: isCard ? 'CARTAO_CREDITO' : document.getElementById('mcSubtipo').value,
    titular: norm(document.getElementById('mcTitular').value || 'PROPRIO'),
    finalidade: isCard ? 'CARTAO_CREDITO' : document.getElementById('mcFinalidade').value,
    saldo_inicial: Number(document.getElementById('mcSaldo').value || 0),
    saldo_inicial_data: document.getElementById('mcSaldoData').value || null,
    limite: Number(document.getElementById('mcLimite').value || 0),
    dia_fechamento: document.getElementById('mcFech').value ? Number(document.getElementById('mcFech').value) : null,
    dia_vencimento: document.getElementById('mcVenc').value ? Number(document.getElementById('mcVenc').value) : null,
    conta_pagamento_padrao_id: document.getElementById('mcContaPag').value ? Number(document.getElementById('mcContaPag').value) : null,
    anuidade: Number(document.getElementById('mcAnuidade').value || 0),
    entra_saldo_geral: isCard ? false : document.getElementById('mcEntraGeral').checked,
    eh_terceiro: document.getElementById('mcTerceiro').checked,
    ativo: document.getElementById('mcAtivo').checked,
    obs: norm(document.getElementById('mcObs').value)
  };

  if (id) {
    await sbExec(sb.from('contas').update(payload).eq('id', Number(id)), 'Atualizar conta');
  } else {
    payload.codigo = `CTA-${Date.now().toString().slice(-6)}`;
    await sbExec(sb.from('contas').insert(payload), 'Criar conta');
  }
  closeModal('modalConta');
  toast('Cadastro salvo!');
  await loadDashboard();
  if (document.getElementById('tab-cadastros').classList.contains('active')) await loadCadastros();
}

function openCategoriaModal(id = null) {
  const c = id ? state.categorias.find((x) => x.id === id) : null;
  document.getElementById('mcatId').value = c ? c.id : '';
  document.getElementById('mcatTitle').textContent = c ? `Editar ${c.nome}` : 'Nova Categoria';
  document.getElementById('mcatNome').value = c ? c.nome : '';
  document.getElementById('mcatTipo').value = c ? c.tipo : 'DESPESA';
  document.getElementById('mcatGrupo').value = c ? c.grupo : 'OUTROS';
  document.getElementById('mcatAtivo').checked = c ? Boolean(c.ativo) : true;
  document.getElementById('mcatObs').value = c ? (c.obs || '') : '';
  openModal('modalCategoria');
}

async function salvarCategoriaModal() {
  const id = document.getElementById('mcatId').value;
  const nome = norm(document.getElementById('mcatNome').value);
  if (!nome) return toast('Informe o nome.', true);
  const payload = {
    nome,
    tipo: document.getElementById('mcatTipo').value,
    grupo: norm(document.getElementById('mcatGrupo').value || 'OUTROS'),
    ativo: document.getElementById('mcatAtivo').checked,
    obs: norm(document.getElementById('mcatObs').value)
  };
  if (id) {
    await sbExec(sb.from('categorias').update(payload).eq('id', Number(id)), 'Atualizar categoria');
  } else {
    payload.codigo = `CAT-${Date.now().toString().slice(-6)}`;
    await sbExec(sb.from('categorias').insert(payload), 'Criar categoria');
  }
  closeModal('modalCategoria');
  toast('Categoria salva!');
  await loadCadastros();
}

function renderRecCategorias(selectedId = null) {
  const tipo = document.getElementById('mrecTipo').value;
  document.getElementById('mrecCategoria').innerHTML = '<option value="">Sem categoria</option>' +
    state.categorias.filter((c) => c.ativo && c.tipo === tipo).map((c) => `<option value="${c.id}">${escHtml(c.nome)}</option>`).join('');
  if (selectedId) document.getElementById('mrecCategoria').value = String(selectedId);
}

function openRecorrenciaModal(id = null) {
  const r = id ? state.recorrencias.find((x) => x.id === id) : null;
  document.getElementById('mrecId').value = r ? r.id : '';
  document.getElementById('mrecTitle').textContent = r ? `Editar ${r.descricao}` : 'Nova Recorrência';
  document.getElementById('mrecDesc').value = r ? r.descricao : '';
  document.getElementById('mrecTipo').value = r ? r.tipo : 'DESPESA';
  renderRecCategorias(r ? r.categoria_id : null);
  document.getElementById('mrecForma').value = r ? r.forma_pagamento : 'DEBITO';
  syncContaCartaoSelect('mrecForma', 'mrecConta', 'mrecContaLabel', r ? r.conta_id : null);
  document.getElementById('mrecValor').value = r ? r.valor : '';
  document.getElementById('mrecDia').value = r ? r.dia_vencimento : 10;
  document.getElementById('mrecInicio').value = r ? r.data_inicio : state.hoje;
  document.getElementById('mrecFim').value = r && r.data_fim ? r.data_fim : '';
  document.getElementById('mrecAtivo').checked = r ? Boolean(r.ativo) : true;
  document.getElementById('mrecObs').value = r ? (r.obs || '') : '';
  openModal('modalRecorrencia');
}

async function salvarRecorrenciaModal() {
  const id = document.getElementById('mrecId').value;
  const payload = {
    descricao: norm(document.getElementById('mrecDesc').value),
    tipo: document.getElementById('mrecTipo').value,
    forma_pagamento: document.getElementById('mrecForma').value,
    conta_id: Number(document.getElementById('mrecConta').value),
    categoria_id: Number(document.getElementById('mrecCategoria').value) || null,
    valor: Number(document.getElementById('mrecValor').value || 0),
    dia_vencimento: Number(document.getElementById('mrecDia').value || 1),
    data_inicio: document.getElementById('mrecInicio').value || state.hoje,
    data_fim: document.getElementById('mrecFim').value || null,
    ativo: document.getElementById('mrecAtivo').checked,
    obs: norm(document.getElementById('mrecObs').value)
  };
  if (id) await sbExec(sb.from('recorrencias').update(payload).eq('id', Number(id)), 'Atualizar recorrência');
  else await sbExec(sb.from('recorrencias').insert(payload), 'Criar recorrência');
  closeModal('modalRecorrencia');
  toast('Recorrência salva!');
  await loadCadastros();
}

async function gerarRecorrentes() {
  const res = await sbExec(sb.rpc('gerar_recorrentes_meses', { p_meses_a_frente: 3 }), 'Gerar recorrentes');
  toast(`${res.criados} lançamento(s) recorrente(s) gerado(s)!`);
  await loadDashboard();
}

// === ANALISE ===
function selectAnaliseTipo(tipo, btn) {
  state.analiseTipo = tipo;
  document.querySelectorAll('#analisePills .pill').forEach((p) => p.classList.remove('active'));
  btn.classList.add('active');
  loadAnalise();
}

async function loadAnalise() {
  const ano = getSelectedMonth().slice(0, 4);
  document.getElementById('analiseAnoBadge').textContent = ano;
  const d = await sbExec(sb.rpc('get_analise_anual', { p_ano: ano, p_tipo: state.analiseTipo }), 'Carregar análise');

  const grupos = d.grupos || [];
  const totalGeral = grupos.reduce((a, g) => a + Number(g.total), 0) || 1;
  const maxGrupo = Math.max(1, ...grupos.map((g) => Number(g.total)));
  document.getElementById('analiseGruposChart').innerHTML = grupos.length
    ? grupos.map((g) => {
        const pct = ((Number(g.total) / totalGeral) * 100).toFixed(1);
        const w = Math.max(3, Math.round((Number(g.total) / maxGrupo) * 100));
        return `<div style="margin-bottom:10px;"><div style="display:flex;justify-content:space-between;font-size:0.82rem;margin-bottom:4px;"><strong>${escHtml(g.grupo)}</strong><span>${brl(g.total)} <small style="color:var(--muted);">(${pct}%)</small></span></div><div style="height:10px;background:var(--bg-elev);border-radius:999px;overflow:hidden;"><div style="height:100%;width:${w}%;background:${g.grupo==='REVISAR'?'var(--amber)':(state.analiseTipo==='RECEITA'?'var(--green)':'var(--blue)')};"></div></div></div>`;
      }).join('')
    : '<p style="color:var(--muted);">Sem dados para este ano.</p>';

  // Monta matriz a partir de d.linhas
  const catMap = new Map();
  const mesesTotais = {};
  for (let m = 1; m <= 12; m++) mesesTotais[String(m).padStart(2, '0')] = 0;
  for (const r of (d.linhas || [])) {
    const key = `${r.grupo}|${r.categoria}`;
    if (!catMap.has(key)) {
      const meses = {};
      for (let m = 1; m <= 12; m++) meses[String(m).padStart(2, '0')] = 0;
      catMap.set(key, { grupo: r.grupo, categoria: r.categoria, meses, total: 0 });
    }
    const obj = catMap.get(key);
    obj.meses[r.mes_num] = +(obj.meses[r.mes_num] + Number(r.total)).toFixed(2);
    obj.total = +(obj.total + Number(r.total)).toFixed(2);
    mesesTotais[r.mes_num] = +(mesesTotais[r.mes_num] + Number(r.total)).toFixed(2);
  }
  const matriz = [...catMap.values()].sort((a, b) => b.total - a.total);
  const mesesLbl = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const headerHtml = `<thead><tr><th>Grupo / Categoria</th>${mesesLbl.map((m) => `<th style="text-align:right;">${m}</th>`).join('')}<th style="text-align:right;">Total</th></tr></thead>`;
  const bodyRows = matriz.map((row) => {
    const cells = [];
    for (let m = 1; m <= 12; m++) {
      const v = row.meses[String(m).padStart(2, '0')] || 0;
      cells.push(`<td style="text-align:right;opacity:${v > 0 ? 1 : 0.4};">${v > 0 ? v.toFixed(0) : '-'}</td>`);
    }
    return `<tr><td><span class="badge badge-blue" style="margin-right:4px;">${escHtml(row.grupo)}</span><strong>${escHtml(row.categoria)}</strong></td>${cells.join('')}<td style="text-align:right;font-weight:700;">${brl(row.total)}</td></tr>`;
  }).join('');
  document.getElementById('analiseMatrizTable').innerHTML = `${headerHtml}<tbody>${bodyRows}</tbody>`;

  const pend = d.pendentes_classificacao || [];
  document.getElementById('classificarCount').textContent = `${pend.length} itens`;
  const catOptsDesp = state.categorias.filter((c) => c.ativo && c.tipo === 'DESPESA').map((c) => `<option value="${c.id}">${escHtml(c.grupo)} > ${escHtml(c.nome)}</option>`).join('');
  const catOptsRec = state.categorias.filter((c) => c.ativo && c.tipo === 'RECEITA').map((c) => `<option value="${c.id}">${escHtml(c.grupo)} > ${escHtml(c.nome)}</option>`).join('');
  document.getElementById('classificarBody').innerHTML = pend.length
    ? pend.map((p) => {
        const isRec = p.tipo === 'RECEITA';
        const opts = isRec ? catOptsRec : catOptsDesp;
        return `<tr><td>${fmtDate(p.data_compra)}</td><td><strong>${escHtml(p.descricao)}</strong> <span class="badge ${isRec ? 'badge-green' : 'badge-red'}">${escHtml(p.tipo)}</span></td><td><small style="color:var(--muted);">${escHtml(p.conta_nome || '-')}</small></td><td class="${isRec ? 'text-green' : 'text-red'}" style="font-weight:700;">${isRec ? '+' : '-'}${brl(p.valor_parcela)}</td><td><select id="cat-sel-${p.id}"><option value="${p.categoria_id || ''}" selected>${escHtml(p.categoria_nome || 'SEM CATEGORIA')}</option>${opts}</select></td><td><button class="btn btn-sm btn-green" onclick="reclassificarItem(${p.id})">Salvar</button></td></tr>`;
      }).join('')
    : '<tr><td colspan="6" style="color:var(--green);">Tudo classificado!</td></tr>';
}

async function reclassificarItem(id) {
  const catId = Number(document.getElementById(`cat-sel-${id}`).value);
  await sbExec(sb.from('lancamentos').update({ categoria_id: catId }).eq('id', id), 'Reclassificar');
  toast('Reclassificado!');
  loadAnalise();
  loadDashboard();
}

// === ESTOQUE ===
function selectLocal(local, btn) {
  state.localEstoque = local;
  document.querySelectorAll('#localPills .pill').forEach((p) => p.classList.remove('active'));
  btn.classList.add('active');
  loadEstoque();
}

async function loadEstoque() {
  let query = sb.from('estoque_produtos').select('*').eq('ativo', true).order('quantidade_atual').order('nome');
  if (state.localEstoque !== 'TODOS') query = query.eq('local_estoque', state.localEstoque);
  const data = await sbExec(query, 'Carregar estoque');
  state.estoqueCache = data || [];
  const q = norm(document.getElementById('estoqueSearch').value);
  const rows = state.estoqueCache.filter((p) => !q || norm(p.nome).includes(q));
  const grid = document.getElementById('estoqueGrid');
  if (!rows.length) {
    grid.innerHTML = '<div class="card" style="grid-column:1/-1;"><p style="color:var(--muted);">Nenhum item aqui ainda.</p></div>';
    return;
  }
  grid.innerHTML = rows.map((p) => `
    <div class="stock-card ${p.quantidade_atual <= 0 ? 'empty' : (p.quantidade_atual <= p.quantidade_minima ? 'low' : '')}">
      <div style="display:flex; justify-content:space-between; gap:8px;">
        <div><strong>${escHtml(p.nome)}</strong><div style="font-size:0.74rem; color:var(--muted);">${localLabel(p.local_estoque)} | Unit: ${brl(p.ultimo_preco)}</div></div>
        <span class="badge ${p.quantidade_atual <= 0 ? 'badge-red' : (p.quantidade_atual <= p.quantidade_minima ? 'badge-amber' : 'badge-green')}">${p.quantidade_atual} ${escHtml(p.unidade)}</span>
      </div>
      ${p.data_validade ? `<div style="font-size:0.74rem; color:var(--amber);">Validade: ${fmtDate(p.data_validade)}</div>` : ''}
      <div class="stock-actions">
        <button class="btn btn-sm btn-ghost" onclick="movEstoque(${p.id}, -1)">-1</button>
        <button class="btn btn-sm btn-ghost" onclick="movEstoque(${p.id}, 1)">+1</button>
        <button class="btn btn-sm btn-red" onclick="movEstoque(${p.id}, 0)">Acabou</button>
        <button class="btn btn-sm btn-ghost" style="flex:0.5;" onclick="openEstoqueModal(${p.id})">Editar</button>
      </div>
    </div>
  `).join('');
}

async function syncAutoListaEstoqueCloud(prod, novaQtd) {
  if (novaQtd <= Number(prod.quantidade_minima)) {
    const ex = await sbExec(sb.from('lista_compras').select('id').eq('produto_id', prod.id).eq('comprado', false), 'Verificar lista');
    if (!ex || !ex.length) {
      const qtdRepor = Math.max(1, +(Number(prod.quantidade_minima) - novaQtd + 1).toFixed(2));
      await sbExec(sb.from('lista_compras').insert({
        produto_id: prod.id,
        nome_item: prod.nome,
        local_estoque: prod.local_estoque,
        quantidade: qtdRepor,
        unidade: prod.unidade,
        preco_estimado: prod.ultimo_preco || 0,
        automatico: true
      }), 'Adicionar lista');
    }
  } else {
    await sbExec(
      sb.from('lista_compras').delete().eq('produto_id', prod.id).eq('automatico', true).eq('comprado', false),
      'Limpar reposicao automatica'
    );
  }
}

async function movEstoque(id, delta) {
  const prod = state.estoqueCache.find((x) => x.id === id);
  if (!prod) return;
  const atual = Number(prod.quantidade_atual || 0);
  const nova = delta === 0 ? 0 : Math.max(0, +(atual + delta).toFixed(3));
  const qtdMov = delta === 0 ? atual : Math.abs(delta);
  await sbExec(sb.from('estoque_produtos').update({ quantidade_atual: nova, updated_at: new Date().toISOString() }).eq('id', id), 'Atualizar estoque');
  await sbExec(sb.from('estoque_movimentacoes').insert({
    produto_id: id, tipo: delta > 0 ? 'ENTRADA' : 'SAIDA', quantidade: qtdMov, unidade: prod.unidade,
    valor_unitario: prod.ultimo_preco || 0, valor_total: +(qtdMov * (prod.ultimo_preco || 0)).toFixed(2), data: state.hoje,
    obs: delta === 0 ? 'MARCADO COMO ACABOU' : 'MOVIMENTO RAPIDO'
  }), 'Registrar movimentação estoque');
  await syncAutoListaEstoqueCloud(prod, nova);
  toast(delta === 0 ? 'Enviado para Lista de Mercado!' : 'Estoque atualizado!');
  loadEstoque();
}

function openEstoqueModal(prodId = null) {
  const prod = prodId ? state.estoqueCache.find((x) => x.id === prodId) : null;
  document.getElementById('meId').value = prod ? prod.id : '';
  document.getElementById('meNome').value = prod ? prod.nome : '';
  document.getElementById('meLocal').value = prod ? prod.local_estoque : (state.localEstoque !== 'TODOS' ? state.localEstoque : 'DESPENSA');
  document.getElementById('meUn').value = prod ? prod.unidade : 'UN';
  document.getElementById('meQtd').value = prod ? prod.quantidade_atual : 1;
  document.getElementById('meMin').value = prod ? prod.quantidade_minima : 1;
  document.getElementById('mePreco').value = prod ? prod.ultimo_preco : 0;
  document.getElementById('meValidade').value = prod && prod.data_validade ? prod.data_validade : '';
  openModal('modalEstoque');
}

async function salvarEstoqueModal() {
  const id = document.getElementById('meId').value;
  const nome = norm(document.getElementById('meNome').value);
  if (!nome) return toast('Informe o produto.', true);
  const payload = {
    nome,
    local_estoque: document.getElementById('meLocal').value,
    unidade: document.getElementById('meUn').value,
    quantidade_atual: Number(document.getElementById('meQtd').value) || 0,
    quantidade_minima: Number(document.getElementById('meMin').value) || 1,
    ultimo_preco: Number(document.getElementById('mePreco').value) || 0,
    data_validade: document.getElementById('meValidade').value || null,
    updated_at: new Date().toISOString()
  };
  let saved;
  if (id) {
    saved = await sbExec(sb.from('estoque_produtos').update(payload).eq('id', Number(id)).select('*').single(), 'Atualizar estoque');
  } else {
    saved = await sbExec(sb.from('estoque_produtos').insert(payload).select('*').single(), 'Salvar estoque');
  }
  if (saved) await syncAutoListaEstoqueCloud(saved, Number(saved.quantidade_atual || 0));
  closeModal('modalEstoque');
  toast('Item salvo!');
  loadEstoque();
}

// === LISTA DE MERCADO (com forma_pagamento obrigatoria) ===
async function loadListaCompras() {
  const rows = await sbExec(sb.from('lista_compras').select('*').order('comprado').order('nome_item'), 'Carregar lista') || [];
  const est = rows.reduce((a, r) => a + Number(r.quantidade) * Number(r.preco_estimado || 0), 0);
  const estMarcados = +rows.filter((r) => r.comprado).reduce((a, r) => a + Number(r.quantidade) * Number(r.preco_estimado || 0), 0).toFixed(2);
  document.getElementById('listaResumo').textContent = `${rows.length} itens | Est: ${brl(est)}`;
  const totInput = document.getElementById('listaValorTotal');
  if (totInput && estMarcados > 0) totInput.value = estMarcados.toFixed(2);
  document.getElementById('listaItems').innerHTML = rows.length
    ? rows.map((r) => `
      <div class="list-row">
        <label style="display:flex; align-items:center; gap:10px; flex:1;">
          <input type="checkbox" ${r.comprado ? 'checked' : ''} onchange="toggleLista(${r.id}, this.checked)" style="width:18px;height:18px;" />
          <span style="${r.comprado ? 'text-decoration:line-through;color:var(--muted);' : ''}"><strong>${escHtml(r.nome_item)}</strong> (${r.quantidade} ${escHtml(r.unidade)})<div style="font-size:0.74rem;color:var(--muted);">${localLabel(r.local_estoque)} | ${brl(r.preco_estimado * r.quantidade)}</div></span>
        </label>
        <button class="btn btn-sm btn-red" onclick="delLista(${r.id})">X</button>
      </div>
    `).join('')
    : '<p style="color:var(--muted);font-size:0.85rem;">Lista vazia.</p>';
}

async function addListaItem() {
  const nome = norm(document.getElementById('listaNome').value);
  if (!nome) return;
  await sbExec(sb.from('lista_compras').insert({
    nome_item: nome,
    local_estoque: document.getElementById('listaLocal').value,
    quantidade: Number(document.getElementById('listaQtd').value) || 1,
    preco_estimado: Number(document.getElementById('listaPreco').value) || 0
  }), 'Adicionar item lista');
  document.getElementById('listaNome').value = '';
  loadListaCompras();
}

async function toggleLista(id, val) {
  await sbExec(sb.from('lista_compras').update({ comprado: val }).eq('id', id), 'Atualizar lista');
  loadListaCompras();
}

async function delLista(id) {
  await sbExec(sb.from('lista_compras').delete().eq('id', id), 'Remover item lista');
  loadListaCompras();
}

async function finalizarListaCompras() {
  const marcados = await sbExec(sb.from('lista_compras').select('*').eq('comprado', true), 'Ler carrinho');
  if (!marcados || !marcados.length) return toast('Marque os itens no carrinho primeiro.', true);
  const somaEst = +marcados.reduce((a, m) => a + Number(m.quantidade) * Number(m.preco_estimado || 0), 0).toFixed(2);
  const informado = Number(document.getElementById('listaValorTotal')?.value || 0);
  const total = informado > 0 ? +informado.toFixed(2) : somaEst;
  if (total <= 0) return toast('Informe o Total Pago no Caixa (R$) ou o preço estimado dos itens marcados.', true);
  const estab = norm(document.getElementById('listaEstabelecimento').value || 'SUPERMERCADO');
  const res = await salvarCompraComItens({
    descricao: `COMPRA MERCADO - ${estab}`,
    estabelecimento: estab,
    data: state.hoje,
    forma_pagamento: document.getElementById('listaForma').value,
    conta_id: Number(document.getElementById('listaContaFinalizar').value),
    total,
    valor_desconto: 0,
    origem: 'LISTA_COMPRAS',
    itens: marcados.map((m) => ({
      nome_item: m.nome_item, quantidade: Number(m.quantidade), unidade: m.unidade,
      valor_unitario: Number(m.preco_estimado || 0), valor_total: +(Number(m.quantidade) * Number(m.preco_estimado || 0)).toFixed(2),
      local_estoque: m.local_estoque
    }))
  });
  if (!res || !res.duplicado) {
    await sbExec(sb.from('lista_compras').delete().eq('comprado', true), 'Limpar carrinho');
    const totInput = document.getElementById('listaValorTotal');
    if (totInput) totInput.value = '';
  }
  toast(res && res.duplicado ? 'Compra já registrada anteriormente (0 duplicados).' : 'Compra lançada e estoque abastecido!');
  loadListaCompras();
  loadDashboard();
}

// === NOTA FISCAL E CONCILIACAO DE FATURA/EXTRATO ===
function selectImportMode(mode, btn) {
  document.querySelectorAll('#importPills .pill').forEach((p) => p.classList.remove('active'));
  btn.classList.add('active');
  ['nota', 'fatura'].forEach((m) => {
    document.getElementById(`imp-${m}`).style.display = m === mode ? 'block' : 'none';
  });
  if (mode === 'fatura') syncContaCartaoSelect('faturaForma', 'faturaConta', 'faturaContaLabel');
}

function parseBrNumberCloud(raw) {
  if (raw === null || raw === undefined) return 0;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  let s = String(raw).trim();
  if (!s) return 0;
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  if (/-$/.test(s)) {
    neg = true;
    s = s.slice(0, -1);
  }
  s = s.replace(/[R$\s]/gi, '');
  if (s.startsWith('-')) {
    neg = true;
    s = s.slice(1);
  } else if (s.startsWith('+')) {
    s = s.slice(1);
  }
  if (!s) return 0;
  if (s.includes(',') && s.includes('.')) {
    if (s.lastIndexOf(',') > s.lastIndexOf('.')) {
      s = s.replace(/\./g, '').replace(',', '.');
    } else {
      s = s.replace(/,/g, '');
    }
  } else if (s.includes(',')) {
    s = s.replace(',', '.');
  }
  const n = Number.parseFloat(s);
  if (!Number.isFinite(n)) return 0;
  return neg ? -Math.abs(n) : n;
}

function splitCsvColsCloud(line, sep) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === sep && !inQuotes) {
      out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur.trim());
  return out;
}

function parseExplicitTipoTokenCloud(raw) {
  const t = norm(raw || '');
  if (['RECEITA', 'CREDITO', 'ENTRADA', 'C', 'CR'].includes(t)) return 'RECEITA';
  if (['DESPESA', 'DEBITO', 'SAIDA', 'D', 'DB'].includes(t)) return 'DESPESA';
  return null;
}

function detectCsvSepCloud(line = '') {
  let inQ = false;
  const cnt = { ';': 0, '\t': 0, ',': 0 };
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQ && line[i + 1] === '"') i++;
      else inQ = !inQ;
    } else if (!inQ && cnt[ch] !== undefined) {
      cnt[ch]++;
    }
  }
  if (cnt[';'] > 0 && cnt[';'] >= cnt[',']) return ';';
  if (cnt['\t'] > 0 && cnt['\t'] >= cnt[',']) return '\t';
  return ',';
}

function parseLinhasFaturaCloud(texto, filename = '', isCartao = undefined) {
  const raw = String(texto || '');
  const itens = [];
  // OFX simples (<STMTTRN>)
  if (/<STMTTRN>/i.test(raw)) {
    const blocks = raw.split(/<STMTTRN>/i).slice(1);
    for (const b of blocks) {
      const dtM = b.match(/<DTPOSTED>(\d{4})(\d{2})(\d{2})/i);
      const valM = b.match(/<TRNAMT>([-+\d.,]+)/i);
      const trnType = ((b.match(/<TRNTYPE>([^\r\n<]+)/i) || [])[1] || '').trim().toUpperCase();
      const memoM = b.match(/<MEMO>([^\r\n<]+)/i) || b.match(/<NAME>([^\r\n<]+)/i);
      if (dtM && valM && memoM) {
        const num = parseBrNumberCloud(valM[1]);
        if (Math.abs(num) > 0) {
          const isDebitType = ['DEBIT', 'POS', 'ATM', 'FEE', 'SRVCHG', 'CHECK'].includes(trnType);
          itens.push({
            data_compra: `${dtM[1]}-${dtM[2]}-${dtM[3]}`,
            descricao: norm(memoM[1]),
            valor: +Math.abs(num).toFixed(2),
            tipo: (num < 0 || isDebitType) ? 'DESPESA' : 'RECEITA'
          });
        }
      }
    }
    return itens;
  }

  const isFaturaFile = isCartao !== undefined ? Boolean(isCartao) : Boolean(filename && /fatura|cartao/i.test(filename));
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const sep = detectCsvSepCloud(line);
    const cols = splitCsvColsCloud(line, sep);
    if (cols.length < 3) continue;
    if (i === 0 && /^(?:data|date)\b/i.test(cols[0])) continue;

    let dateIdx = -1;
    let dt = null;
    for (let j = 0; j < cols.length; j++) {
      const mBr = cols[j].match(/^(\d{2})[\/.-](\d{2})[\/.-](\d{2,4})$/);
      const mIso = cols[j].match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (mBr) {
        const yr = mBr[3].length === 2 ? `20${mBr[3]}` : mBr[3];
        dt = `${yr}-${mBr[2]}-${mBr[1]}`;
        dateIdx = j;
        break;
      }
      if (mIso) {
        dt = cols[j];
        dateIdx = j;
        break;
      }
    }
    if (!dt) continue;

    let valIdx = -1;
    for (let j = cols.length - 1; j >= 0; j--) {
      if (j === dateIdx) continue;
      const c = cols[j];
      if (/^\(?[-+]?(?:R\$\s*)?[-+]?\d{1,3}(?:[.,]\d{3})*(?:[.,]\d{1,2})?-?\)?$/i.test(c) || /^[-+]?(?:R\$\s*)?[-+]?\d+(?:[.,]\d{1,2})?$/i.test(c)) {
        valIdx = j;
        break;
      }
    }
    if (valIdx < 0) continue;

    let explicitTipo = null;
    let tipoIdx = -1;
    for (let j = 0; j < cols.length; j++) {
      if (j === dateIdx || j === valIdx) continue;
      const maybeTipo = parseExplicitTipoTokenCloud(cols[j]);
      if (maybeTipo && cols.length >= 4) {
        explicitTipo = maybeTipo;
        tipoIdx = j;
        break;
      }
    }

    const val = parseBrNumberCloud(cols[valIdx]);
    const desc = norm(cols.filter((c, idx) => idx !== dateIdx && idx !== valIdx && idx !== tipoIdx && c.trim() !== '').join(' '));
    if (dt && desc && Number.isFinite(val) && Math.abs(val) > 0) {
      const tipo = explicitTipo || (isFaturaFile ? (val < 0 ? 'RECEITA' : 'DESPESA') : (val < 0 ? 'DESPESA' : 'RECEITA'));
      itens.push({
        data_compra: dt,
        descricao: desc,
        valor: +Math.abs(val).toFixed(2),
        tipo
      });
    }
  }
  return itens;
}

async function lerArquivoFaturaCloud() {
  const input = document.getElementById('faturaFileCloud');
  if (!input.files.length) return;
  state.faturaFileName = input.files[0].name || '';
  const text = await input.files[0].text();
  document.getElementById('faturaTextoCloud').value = text;
  toast('Arquivo carregado! Clique em "1. Analisar e Conciliar".');
}

async function conciliarFaturaCloud(aplicar = false) {
  const isCartao = document.getElementById('faturaForma').value === 'CREDITO';
  const itens = parseLinhasFaturaCloud(document.getElementById('faturaTextoCloud').value, state.faturaFileName || '', isCartao);
  if (!itens.length) return toast('Nenhum item válido encontrado (use DD/MM/AAAA;DESCRICAO;VALOR ou OFX).', true);
  const res = await sbExec(sb.rpc('conciliar_importacao', {
    p_conta_id: Number(document.getElementById('faturaConta').value),
    p_forma_pagamento: document.getElementById('faturaForma').value,
    p_itens: itens,
    p_aplicar: aplicar,
    p_origem: 'FATURA_IMPORT'
  }), 'Conciliar fatura');
  const r = res.resumo;
  document.getElementById('btnAplicarConciliacao').style.display = !res.aplicado && r.novos > 0 ? 'inline-flex' : 'none';
  const box = document.getElementById('conciliacaoReport');
  box.style.display = 'block';
  box.innerHTML = `
    <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:10px;">
      <span class="badge badge-green">Casados (ignorados): ${r.casados}</span>
      <span class="badge badge-blue">${res.aplicado ? 'Criados' : 'Novos a criar'}: ${res.aplicado ? r.criados : r.novos}</span>
      <span class="badge badge-amber">Divergentes (revisão): ${r.divergentes}</span>
    </div>
    ${(res.novos || []).length ? `<div style="margin-bottom:8px;"><strong style="font-size:0.8rem;">${res.aplicado ? 'Criados agora:' : 'Novos que serão criados:'}</strong>${res.novos.map((n) => `<div class="hist-item">${fmtDate(n.data_compra)} &bull; <span class="badge ${n.tipo === 'RECEITA' ? 'badge-green' : 'badge-red'}">${escHtml(n.tipo || 'DESPESA')}</span> <strong>${escHtml(n.descricao)}</strong> &bull; ${n.tipo === 'RECEITA' ? '+' : '-'}${brl(n.valor)}</div>`).join('')}</div>` : ''}
    ${(res.casados || []).length ? `<div style="margin-bottom:8px;"><strong style="font-size:0.8rem; color:var(--green);">Casados (já existiam — 0 duplicidade):</strong>${res.casados.slice(0, 15).map((c) => `<div class="hist-item">${fmtDate(c.data_compra)} &bull; ${escHtml(c.descricao)} &bull; ${brl(c.valor)} <small style="color:var(--muted);">= ${escHtml(c.existente_codigo)}</small></div>`).join('')}</div>` : ''}
    ${(res.divergentes || []).length ? `<div><strong style="font-size:0.8rem; color:var(--amber);">Divergentes (revisão manual):</strong>${res.divergentes.map((dv) => `<div class="hist-item">${fmtDate(dv.data_compra)} &bull; <strong>${escHtml(dv.descricao)}</strong> (${brl(dv.valor)})<br/><small style="color:var(--amber);">${escHtml(dv.motivo)} — Existente: ${fmtDate(dv.existente_data)} ${escHtml(dv.existente_descricao)} (${brl(dv.existente_valor)})</small></div>`).join('')}</div>` : ''}
  `;
  if (aplicar) {
    toast(`Conciliação concluída: ${r.criados} criado(s), ${r.casados} casado(s), ${r.divergentes} divergente(s).`);
    await loadDashboard();
  }
}

function parseCupomClient(texto) {
  const raw = String(texto || '');
  const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const itens = [];
  let valorDesconto = 0;
  let valorTotalNota = 0;
  const dateM = raw.match(/(\d{2})\/(\d{2})\/(\d{4})/);
  const data = dateM ? `${dateM[3]}-${dateM[2]}-${dateM[1]}` : state.hoje;

  for (const line of lines) {
    const up = norm(line);
    if (/(VALOR\s*A\s*PAGAR|VALOR\s*TOTAL|TOTAL\s*R\$|TOTAL\s*A\s*PAGAR)/.test(up)) {
      const nums = line.match(/\d+[.,]\d{2}/g);
      if (nums && nums.length) valorTotalNota = Number(nums[nums.length - 1].replace(',', '.')) || 0;
    }
    if (/DESCONTO/.test(up)) {
      const nums = line.match(/\d+[.,]\d{2}/g);
      if (nums && nums.length) valorDesconto = Number(nums[nums.length - 1].replace(',', '.')) || 0;
    }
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
    if (m2 && !/TOTAL|TROCO|DESCONTO|SUBTOTAL|VALOR A PAGAR/i.test(m2[1])) {
      const val = Number(m2[2].replace(',', '.'));
      const nome = norm(m2[1]);
      if (val > 0) itens.push({ nome_item: nome, quantidade: 1, unidade: 'UN', valor_unitario: val, valor_total: val, local_estoque: guessLocal(nome) });
    }
  }
  const compactDigits = raw.replace(/[\s.-]/g, '');
  const nfce_chave = (compactDigits.match(/(\d{44})/) || [])[1] || '';
  const cnpjM = raw.match(/CNPJ[:\s]*(\d{2}\.?\d{3}\.?\d{3}\/?\d{4}-?\d{2})/i);
  const nfce_cnpj = cnpjM ? cnpjM[1].replace(/\D/g, '') : '';
  const numM = raw.match(/(?:EXTRATO|NFC-?E|COO|NUMERO|NO\.?|N[°º])[:\s#]*(\d{3,12})/i);
  const nfce_numero = numM ? numM[1] : '';
  const soma = +itens.reduce((a, i) => a + i.valor_total, 0).toFixed(2);
  return {
    data,
    itens,
    valor_desconto: +valorDesconto.toFixed(2),
    valor_total: valorTotalNota || +Math.max(0, soma - valorDesconto).toFixed(2),
    nfce_chave,
    nfce_cnpj,
    nfce_numero
  };
}

function recalcNotaCloudTotal() {
  const soma = state.notaItens.reduce((a, i) => a + (Number(i.valor_total) || 0), 0);
  const desc = Math.max(0, Number(document.getElementById('notaDesconto')?.value || 0));
  if (soma > 0) document.getElementById('notaTotal').value = Math.max(0, soma - desc).toFixed(2);
}

async function lerFotoNoNavegador() {
  const input = document.getElementById('notaFileInput');
  if (!input.files.length) return;
  toast('Lendo nota fiscal no seu celular...');
  const { data: { text } } = await window.Tesseract.recognize(input.files[0], 'por');
  document.getElementById('notaTextoLivre').value = text;
  extrairTextoNota();
}

function extrairTextoNota() {
  const txt = document.getElementById('notaTextoLivre').value;
  const parsed = parseCupomClient(txt);
  state.notaItens = parsed.itens;
  document.getElementById('notaPreviewArea').style.display = 'block';
  document.getElementById('notaDesc').value = 'COMPRA DO MES - SUPERMERCADO';
  document.getElementById('notaData').value = parsed.data || state.hoje;
  document.getElementById('notaDesconto').value = Number(parsed.valor_desconto || 0).toFixed(2);
  document.getElementById('notaTotal').value = Number(parsed.valor_total || 0).toFixed(2);
  document.getElementById('notaNfceChave').value = parsed.nfce_chave || '';
  document.getElementById('notaNfceCnpj').value = parsed.nfce_cnpj || '';
  document.getElementById('notaNfceNumero').value = parsed.nfce_numero || '';
  syncContaCartaoSelect('notaForma', 'notaConta', 'notaContaLabel');
  drawNotaRows();
  toast(`${state.notaItens.length} itens encontrados.`);
}

function drawNotaRows() {
  document.getElementById('notaItemsBody').innerHTML = state.notaItens.map((it, idx) => `
    <tr>
      <td><input class="input" value="${escHtml(it.nome_item)}" onchange="state.notaItens[${idx}].nome_item=norm(this.value)" /></td>
      <td style="width:65px;"><input class="input" type="number" step="0.1" value="${it.quantidade}" onchange="state.notaItens[${idx}].quantidade=Number(this.value)" /></td>
      <td style="width:60px;"><input class="input" value="${escHtml(it.unidade)}" onchange="state.notaItens[${idx}].unidade=norm(this.value)" /></td>
      <td style="width:82px;"><input class="input" type="number" step="0.01" value="${it.valor_unitario}" onchange="state.notaItens[${idx}].valor_unitario=Number(this.value)" /></td>
      <td style="width:82px;"><input class="input" type="number" step="0.01" value="${it.valor_total}" onchange="state.notaItens[${idx}].valor_total=Number(this.value);recalcNotaCloudTotal()" /></td>
      <td><select onchange="state.notaItens[${idx}].local_estoque=this.value">
        <option value="DESPENSA" ${it.local_estoque==='DESPENSA'?'selected':''}>Despensa</option>
        <option value="GELADEIRA" ${it.local_estoque==='GELADEIRA'?'selected':''}>Geladeira</option>
        <option value="FREEZER" ${it.local_estoque==='FREEZER'?'selected':''}>Freezer</option>
        <option value="HIGIENE_LIMPEZA" ${it.local_estoque==='HIGIENE_LIMPEZA'?'selected':''}>Higiene</option>
      </select></td>
      <td><button class="btn btn-sm btn-red" onclick="state.notaItens.splice(${idx},1);drawNotaRows();recalcNotaCloudTotal()">X</button></td>
    </tr>
  `).join('');
}

function addNotaRow() {
  state.notaItens.push({ nome_item: '', quantidade: 1, unidade: 'UN', valor_unitario: 0, valor_total: 0, local_estoque: 'DESPENSA' });
  drawNotaRows();
}

async function salvarCompraComItens({
  descricao, estabelecimento = 'SUPERMERCADO', data, forma_pagamento, conta_id,
  total = 0, valor_desconto = 0, nfce_chave = null, nfce_cnpj = null, nfce_numero = null,
  chave_idempotencia = null, origem = 'NOTA_FISCAL', itens = []
}) {
  const catM = state.categorias.find((c) => c.nome === 'SUPERMERCADO');
  return sbExec(
    sb.rpc('salvar_compra_com_itens', {
      p_descricao: norm(descricao),
      p_data_compra: data,
      p_forma_pagamento: forma_pagamento,
      p_conta_id: conta_id,
      p_valor_total: Number(total || 0),
      p_valor_desconto: Number(valor_desconto || 0),
      p_categoria_id: catM ? catM.id : null,
      p_estabelecimento: norm(estabelecimento),
      p_nfce_chave: nfce_chave || null,
      p_nfce_cnpj: nfce_cnpj || null,
      p_nfce_numero: nfce_numero || null,
      p_chave_idempotencia: chave_idempotencia || null,
      p_origem_importacao: origem,
      p_itens: itens
    }),
    'Salvar compra transacional'
  );
}

async function confirmarNotaCloud() {
  const res = await salvarCompraComItens({
    descricao: document.getElementById('notaDesc').value,
    estabelecimento: 'SUPERMERCADO',
    data: document.getElementById('notaData').value,
    forma_pagamento: document.getElementById('notaForma').value,
    conta_id: Number(document.getElementById('notaConta').value),
    total: Number(document.getElementById('notaTotal').value || 0),
    valor_desconto: Number(document.getElementById('notaDesconto')?.value || 0),
    nfce_chave: document.getElementById('notaNfceChave')?.value || null,
    nfce_cnpj: document.getElementById('notaNfceCnpj')?.value || null,
    nfce_numero: document.getElementById('notaNfceNumero')?.value || null,
    origem: 'NOTA_FISCAL',
    itens: state.notaItens
  });
  document.getElementById('notaPreviewArea').style.display = 'none';
  if (res && res.duplicado) {
    toast(`Nota já importada anteriormente (${res.codigo}) — 0 lançamentos novos!`);
  } else {
    toast(`Compra salva (${res.forma_pagamento} • ${res.status}): ${brl(res.valor_total)} e ${res.qtd_itens} itens!`);
  }
  await loadDashboard();
}

document.getElementById('globalMonth').addEventListener('change', () => {
  loadDashboard();
  if (document.getElementById('tab-financeiro').classList.contains('active')) loadFinanceiro();
  if (document.getElementById('tab-analise').classList.contains('active')) loadAnalise();
});

// Boot inicial
initVersionWatcher();
(async () => {
  if (initSupabaseClient()) {
    const params = new URLSearchParams(window.location.search || '');
    const tokenHash = params.get('token_hash');
    const urlType = params.get('type');
    if (tokenHash && urlType === 'recovery') {
      _passwordRecoveryActive = true;
      const { error } = await sb.auth.verifyOtp({ token_hash: tokenHash, type: 'recovery' });
      if (error) {
        _passwordRecoveryActive = false;
        toast('Link de recuperação inválido ou expirado. Solicite um novo link.', true);
        voltarParaLogin();
      } else {
        mostrarTelaDefinirNovaSenha();
      }
      return;
    }
    const { data: { session } } = await sb.auth.getSession();
    if (_passwordRecoveryActive) {
      if (session) {
        mostrarTelaDefinirNovaSenha();
      } else {
        _passwordRecoveryActive = false;
        toast('Sessão de recuperação expirada. Solicite um novo link.', true);
        voltarParaLogin();
      }
      return;
    }
    if (session && session.user) onAuthenticated(session.user);
  }
})();
