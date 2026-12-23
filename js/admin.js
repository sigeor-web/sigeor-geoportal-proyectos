// ════════════════════════════════════════════════════════════════
// Administración del geoportal — CRUD de proyectos (solo administradores)
//
// SEGURIDAD: este archivo es público (GitHub Pages), así que ocultar el botón
// no protege nada por sí solo. Quien realmente decide quién puede escribir es
// la base de datos: las políticas RLS de Supabase solo permiten insertar,
// modificar o eliminar en `proyectos` a los usuarios registrados en la tabla
// `public.administradores`. Aquí solo se inicia sesión (Supabase Auth) y se
// arma la interfaz; si alguien no autorizado intentara escribir, Supabase lo
// rechaza.
// ════════════════════════════════════════════════════════════════
'use strict';

const ADMIN_SESSION_KEY = 'sigeor_admin_session';
let adminSession = null;     // { access_token, refresh_token, expires_at, email }
let adminOk = false;         // sesión válida Y usuario registrado como administrador
let adminEditId = null;      // id_pro del proyecto en edición (null = proyecto nuevo)
let adminEliminarId = null;  // id_pro pendiente de confirmar eliminación
let adminOriginal = null;    // valores originales del formulario (solo se envía lo que cambió)
let adminAlims = [];         // alimentadores [{ cod_alim, alimentador, codi_sub }]
let adminAlimsListos = false;
let adminParroquias = [];     // [{ provincia, canton, parroquia, codigo_dpa }] de la capa de límite parroquial
let adminGeoOriginal = { dpa: '' };
let adminGeoSeq = 0;
let adminPicking = false;    // esperando un clic en el mapa para tomar la ubicación
let adminPuntoLyr = null;    // marcador de vista previa de la ubicación
let adminToastTimer = null;

const admEl = id => document.getElementById(id);

// ── Conversión UTM zona 17S (WGS84) → longitud / latitud ─────────
// (la conversión inversa, lon/lat → UTM, es wgs84ToUtm17S en app.js)
function utm17SToWgs84(x, y) {
  const a = 6378137, f = 1 / 298.257223563, k0 = 0.9996;
  const e2 = f * (2 - f), ep2 = e2 / (1 - e2);
  const lon0 = -81 * Math.PI / 180;
  const xx = x - 500000;
  const M = (y - 10000000) / k0;                       // hemisferio sur
  const mu = M / (a * (1 - e2 / 4 - 3 * e2 * e2 / 64 - 5 * e2 ** 3 / 256));
  const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
  const phi1 = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu)
    + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu)
    + (151 * e1 ** 3 / 96) * Math.sin(6 * mu)
    + (1097 * e1 ** 4 / 512) * Math.sin(8 * mu);
  const s1 = Math.sin(phi1), c1 = Math.cos(phi1), t1 = Math.tan(phi1);
  const N1 = a / Math.sqrt(1 - e2 * s1 * s1);
  const T1 = t1 * t1;
  const C1 = ep2 * c1 * c1;
  const R1 = a * (1 - e2) / Math.pow(1 - e2 * s1 * s1, 1.5);
  const D = xx / (N1 * k0);
  const lat = phi1 - (N1 * t1 / R1) * (D * D / 2
    - (5 + 3 * T1 + 10 * C1 - 4 * C1 * C1 - 9 * ep2) * D ** 4 / 24
    + (61 + 90 * T1 + 298 * C1 + 45 * T1 * T1 - 252 * ep2 - 3 * C1 * C1) * D ** 6 / 720);
  const lng = lon0 + (D - (1 + 2 * T1 + C1) * D ** 3 / 6
    + (5 - 2 * C1 + 28 * T1 - 3 * C1 * C1 + 8 * ep2 + 24 * T1 * T1) * D ** 5 / 120) / c1;
  return { lng: lng * 180 / Math.PI, lat: lat * 180 / Math.PI };
}

// ── Avisos ───────────────────────────────────────────────────────
function adminToast(msg, tipo) {
  const t = admEl('err-toast');
  t.style.background = tipo === 'err' ? '#c0392b' : tipo === 'info' ? '#003d6b' : '#27ae60';
  t.textContent = msg;
  t.style.display = 'block';
  clearTimeout(adminToastTimer);
  adminToastTimer = setTimeout(() => { t.style.display = 'none'; t.style.background = ''; }, tipo === 'err' ? 6000 : 3500);
}

// ── Sesión (Supabase Auth) ───────────────────────────────────────
function adminHeaders(token, extra) {
  return Object.assign({ 'apikey': ANON_KEY, 'Authorization': `Bearer ${token}` }, extra || {});
}

async function adminAuthRequest(grant, body) {
  const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=${grant}`, {
    method: 'POST',
    headers: { 'apikey': ANON_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const e = new Error(data.error_description || data.msg || data.message || `Error ${res.status}`);
    e.status = res.status;
    throw e;
  }
  return data;
}

function adminGuardarSesion(data, emailAlt) {
  adminSession = {
    access_token: data.access_token,
    refresh_token: data.refresh_token,
    expires_at: data.expires_at || (Math.floor(Date.now() / 1000) + (data.expires_in || 3600)),
    email: (data.user && data.user.email) || emailAlt || ''
  };
  try { localStorage.setItem(ADMIN_SESSION_KEY, JSON.stringify(adminSession)); } catch (e) {}
}

function adminBorrarSesion() {
  adminSession = null;
  adminOk = false;
  try { localStorage.removeItem(ADMIN_SESSION_KEY); } catch (e) {}
}

// Devuelve un token vigente; si está por vencer lo renueva con el refresh_token
async function adminToken() {
  if (!adminSession) throw new Error('Sesión no iniciada.');
  if (adminSession.expires_at - Math.floor(Date.now() / 1000) < 60) {
    try {
      const data = await adminAuthRequest('refresh_token', { refresh_token: adminSession.refresh_token });
      adminGuardarSesion(data, adminSession.email);
    } catch (e) {
      adminCerrarSesion(true);
      throw new Error('La sesión expiró. Vuelve a ingresar.');
    }
  }
  return adminSession.access_token;
}

// ¿El usuario de la sesión está registrado en public.administradores?
async function adminVerificarRol() {
  const token = await adminToken();
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/es_admin`, {
    method: 'POST',
    headers: adminHeaders(token, { 'Content-Type': 'application/json' }),
    body: '{}'
  });
  if (!res.ok) return false;
  return (await res.json()) === true;
}

async function adminEnviarLogin(ev) {
  ev.preventDefault();
  const email = admEl('adm-email').value.trim();
  const passEl = admEl('adm-pass');
  const err = admEl('adm-login-err');
  const btn = admEl('adm-login-btn');
  err.textContent = '';
  btn.disabled = true;
  btn.textContent = 'Ingresando…';
  try {
    const data = await adminAuthRequest('password', { email, password: passEl.value });
    adminGuardarSesion(data, email);
    const ok = await adminVerificarRol();
    if (!ok) {
      adminCerrarSesion(true);
      throw new Error('Tu usuario no está autorizado como administrador.');
    }
    adminOk = true;
    passEl.value = '';
    adminCerrarModal('adm-login');
    adminActualizarUI();
    adminToast('Sesión de administrador iniciada', 'ok');
  } catch (e) {
    err.textContent = e.status === 400 ? 'Correo o contraseña incorrectos.' : e.message;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Ingresar';
  }
}

function adminCerrarSesion(silencioso) {
  const token = adminSession && adminSession.access_token;
  // scope=local: cierra solo esta sesión (no las de otros dispositivos del mismo usuario)
  if (token) fetch(`${SUPABASE_URL}/auth/v1/logout?scope=local`, { method: 'POST', headers: adminHeaders(token) }).catch(() => {});
  adminBorrarSesion();
  adminCerrarModal('adm-confirm');
  adminCerrarForm();
  adminActualizarUI();
  if (silencioso !== true) adminToast('Sesión cerrada', 'info');
}

// ── Interfaz: botón, menú y modales ──────────────────────────────
function adminAbrirModal(id) { admEl(id).classList.add('open'); }
function adminCerrarModal(id) { admEl(id).classList.remove('open'); }

function abrirAdmin() {
  if (!adminOk) {
    adminAbrirModal('adm-login');
    setTimeout(() => admEl('adm-email').focus(), 50);
    return;
  }
  const m = admEl('admin-menu');
  if (m.style.display === 'block') { m.style.display = 'none'; return; }
  const r = admEl('btn-admin').getBoundingClientRect();
  m.style.left = Math.max(8, Math.min(r.left, window.innerWidth - 226)) + 'px';
  m.style.display = 'block';
}

function adminActualizarUI() {
  const b = admEl('btn-admin');
  b.classList.toggle('admin-on', adminOk);
  b.querySelector('.admin-ico').textContent = adminOk ? '🔓' : '🔐';
  b.title = adminOk ? 'Administración — sesión iniciada' : 'Administración (solo usuarios autorizados)';
  document.body.classList.toggle('admin-activo', adminOk);
  admEl('am-email').textContent = adminSession ? adminSession.email : '';
  if (!adminOk) admEl('admin-menu').style.display = 'none';
  const hint = document.querySelector('.ap-hint');
  if (hint) hint.textContent = adminOk ? 'Clic: ubicar en el mapa · Doble clic: editar' : 'Clic en una fila para ubicarla en el mapa';
  map.closePopup(); // los popups se arman al abrirlos: así se muestran (u ocultan) los botones
}

document.addEventListener('click', e => {
  const m = admEl('admin-menu');
  if (m.style.display === 'block' && !m.contains(e.target) && !admEl('btn-admin').contains(e.target)) {
    m.style.display = 'none';
  }
});

document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  if (adminPicking) { adminCancelarPick(); return; }
  if (admEl('adm-coords').classList.contains('open')) { adminCerrarModal('adm-coords'); return; }
  if (admEl('adm-memo').classList.contains('open')) { adminCerrarModal('adm-memo'); return; }
  if (admEl('adm-confirm').classList.contains('open')) { adminCerrarModal('adm-confirm'); return; }
  if (admEl('adm-form').classList.contains('open')) { adminCerrarForm(); return; }
  if (admEl('adm-login').classList.contains('open')) adminCerrarModal('adm-login');
});

// Botones Editar / Eliminar dentro del popup de cada proyecto (los usa buildPopup en app.js)
function adminPopupHtml(id) {
  if (!adminOk || id == null) return '';
  const n = Number(id);
  return `<div class="pup-admin">` +
    `<button type="button" onclick="adminEditar(${n})">✏️ Editar</button>` +
    `<button type="button" class="pa-del" onclick="adminPedirEliminar(${n})">🗑 Eliminar</button>` +
    `<button type="button" class="pa-memo" onclick="adminImprimir(${n})">🖨 Memorando</button></div>`;
}

// ── Formulario ───────────────────────────────────────────────────
const ADMIN_MESES = ['ENERO', 'FEBRERO', 'MARZO', 'ABRIL', 'MAYO', 'JUNIO', 'JULIO',
                     'AGOSTO', 'SEPTIEMBRE', 'OCTUBRE', 'NOVIEMBRE', 'DICIEMBRE'];

// tipo: text | int | num | date | select | area · req: obligatorio · lista: sugerencias
const ADMIN_FORM = [
  { sec: 'Proyecto' },
  { k: 'codigo',       label: 'Código del proyecto', tipo: 'int', req: true },
  { k: 'nombre',       label: 'Nombre del proyecto', tipo: 'text', req: true, full: true },
  { k: 'servicio',     label: 'Servicio', tipo: 'select', opciones: ['Monofasico', 'Trifasico'] },
  { k: 'propietario',  label: 'Propietario', tipo: 'text' },
  { k: 'fiscalizador', label: 'Fiscalizador', tipo: 'text', lista: true },
  { k: 'proyectista',  label: 'Proyectista', tipo: 'text', lista: true },
  { k: 'fecha_r',      label: 'Fecha (fecha_r)', tipo: 'date' },
  { k: 'fecha_i',      label: 'Fecha de ingreso (fecha_i)', tipo: 'date' },
  { k: 'reporte',      label: 'Reporte (mes)', tipo: 'text' },
  { sec: 'Transformador' },
  { k: 'cod_trafo',    label: 'Cód. transformador', tipo: 'text' },
  { k: 'serie',        label: 'N° de serie', tipo: 'text' },
  { k: 'marca',        label: 'Marca', tipo: 'text' },
  { k: 'pot_inst',     label: 'Potencia instalada (kVA)', tipo: 'num' },
  { k: 'cantidad',     label: 'Cantidad', tipo: 'int' },
  { sec: 'Red eléctrica' },
  { k: 'codi_alim',    label: 'Cód. alimentador', tipo: 'text', lista: 'alim' },
  { k: 'nom_alim',     label: 'Alimentador', tipo: 'text' },
  { k: 'codi_sub',     label: 'Cód. subestación', tipo: 'text' },
  { sec: 'Ubicación' },
  { geo: true },
  { coords: true },
  { sec: 'Observaciones' },
  { k: 'observaciones', label: 'Observaciones', tipo: 'area', full: true },
];

function adminConstruirForm() {
  const body = admEl('adm-form-body');
  if (body.dataset.listo) return;
  let html = '<div class="adm-grid">';
  for (const c of ADMIN_FORM) {
    if (c.sec) { html += `<div class="adm-sec">${c.sec}</div>`; continue; }
    if (c.geo) {
      html += `<div class="adm-field full"><label for="g-provincia">Provincia</label><select id="g-provincia"></select></div>` +
              `<div class="adm-field full"><label for="g-canton">Cantón</label><select id="g-canton"></select></div>` +
              `<div class="adm-field full"><label for="g-parroquia">Parroquia</label><select id="g-parroquia"></select></div>` +
              `<div class="adm-field full adm-coordbar"><button type="button" class="adm-btn" onclick="adminDetectarDesdeCampos(true)">🔍 Detectar por la ubicación</button>` +
              `<span class="adm-hint" id="h-geo"></span></div>`;
      continue;
    }
    if (c.coords) {
      html += `<div class="adm-field"><label for="f-ux">UTM Este (X)</label>` +
                `<input id="f-ux" type="text" inputmode="decimal" autocomplete="off" placeholder="ej. 615692"></div>` +
              `<div class="adm-field"><label for="f-uy">UTM Norte (Y)</label>` +
                `<input id="f-uy" type="text" inputmode="decimal" autocomplete="off" placeholder="ej. 9633376"></div>` +
              `<div class="adm-field full adm-coordbar">` +
                `<button type="button" class="adm-btn" onclick="adminTomarDelMapa()">📍 Tomar ubicación del mapa</button>` +
                `<span class="adm-hint" id="h-coords">WGS84 · zona 17S. Déjalas vacías si el proyecto no tiene ubicación.</span></div>`;
      continue;
    }
    const id = 'f-' + c.k;
    let input;
    if (c.tipo === 'select') {
      input = `<select id="${id}"><option value=""></option>${c.opciones.map(o => `<option>${o}</option>`).join('')}</select>`;
    } else if (c.tipo === 'area') {
      input = `<textarea id="${id}" rows="2"></textarea>`;
    } else if (c.tipo === 'date') {
      input = `<input id="${id}" type="date">`;
    } else if (c.tipo === 'int') {
      input = `<input id="${id}" type="text" inputmode="numeric" autocomplete="off">`;
    } else if (c.tipo === 'num') {
      input = `<input id="${id}" type="text" inputmode="decimal" autocomplete="off">`;
    } else {
      const lst = c.lista === 'alim' ? ' list="dl-alim"' : c.lista ? ` list="dl-${c.k}"` : '';
      input = `<input id="${id}" type="text" autocomplete="off"${lst}>`;
    }
    html += `<div class="adm-field${c.full ? ' full' : ''}"><label for="${id}">${c.label}` +
            `${c.req ? ' <span class="req">*</span>' : ''}</label>${input}<div class="adm-hint" id="h-${c.k}"></div></div>`;
  }
  html += '</div><datalist id="dl-fiscalizador"></datalist><datalist id="dl-proyectista"></datalist><datalist id="dl-alim"></datalist>';
  body.innerHTML = html;
  body.dataset.listo = '1';

  admEl('g-provincia').addEventListener('change', () => adminLlenarGeo({ provincia: admEl('g-provincia').value }));
  admEl('g-canton').addEventListener('change', () => adminLlenarGeo({ provincia: admEl('g-provincia').value, canton: admEl('g-canton').value }));
  admEl('f-codigo').addEventListener('input', adminValidarCodigo);
  admEl('f-codigo').addEventListener('change', () => adminValidarDup('codigo', true));
  admEl('f-cod_trafo').addEventListener('input', adminValidarTrafo);
  admEl('f-cod_trafo').addEventListener('change', () => adminValidarDup('cod_trafo', true));
  admEl('f-codi_alim').addEventListener('input', adminAutocompletarAlim);
  admEl('f-fecha_r').addEventListener('change', adminAutoReporte);
  ['f-ux', 'f-uy'].forEach(id => admEl(id).addEventListener('change', adminVistaPreviaCoords));
}

async function adminCargarAlims() {
  if (adminAlimsListos) return;
  try {
    adminAlims = await fetchAllPages('alimentadores', 'cod_alim,alimentador,codi_sub', 'cod_alim');
    adminAlimsListos = true;
  } catch (e) {
    console.warn('alimentadores no cargó (sin autocompletado):', e);
  }
}

function adminLlenarListas() {
  const uniq = k => [...new Set(allRows.map(r => r[k]).filter(Boolean))]
    .sort((a, b) => String(a).localeCompare(String(b), 'es'));
  const opts = arr => arr.map(v => `<option value="${escHtml(v)}"></option>`).join('');
  admEl('dl-fiscalizador').innerHTML = opts(uniq('fiscalizador'));
  admEl('dl-proyectista').innerHTML = opts(uniq('proyectista'));
  admEl('dl-alim').innerHTML = adminAlims
    .map(a => `<option value="${escHtml(a.cod_alim)}">${escHtml(a.alimentador)}</option>`).join('');
}

// Fechas: el campo guarda texto. Los registros nuevos usan AAAA-MM-DD; los antiguos pueden venir como D/M/AAAA.
function adminFechaISO(v) {
  if (v == null || v === '') return '';
  const s = String(v).trim();
  let m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (m && +m[2] >= 1 && +m[2] <= 12 && +m[1] >= 1 && +m[1] <= 31) {
    return `${m[3]}-${String(m[2]).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}`;
  }
  return ''; // formato desconocido: el campo queda vacío y, si no se toca, el valor original se conserva
}

function adminLeerValor(c) {
  const t = admEl('f-' + c.k).value.trim();
  if (t === '') return { v: null };
  if (c.tipo === 'int') {
    if (!/^-?\d+$/.test(t)) return { err: `${c.label}: debe ser un número entero.` };
    return { v: parseInt(t, 10) };
  }
  if (c.tipo === 'num') {
    const n = Number(t.replace(',', '.'));
    if (!isFinite(n)) return { err: `${c.label}: número no válido.` };
    return { v: n };
  }
  return { v: t };
}

function adminLeerCoords() {
  const sx = admEl('f-ux').value.trim().replace(',', '.');
  const sy = admEl('f-uy').value.trim().replace(',', '.');
  if (sx === '' && sy === '') return { x: null, y: null };
  if (sx === '' || sy === '') return { err: 'Completa UTM Este y UTM Norte (o deja ambos vacíos).' };
  const x = Math.round(Number(sx)), y = Math.round(Number(sy));
  if (!isFinite(x) || !isFinite(y)) return { err: 'Las coordenadas UTM deben ser números.' };
  if (x < 100000 || x > 900000 || y < 9000000 || y > 10200000) {
    return { err: 'Coordenadas fuera de rango para la zona 17S (Este 100 000–900 000, Norte 9 000 000–10 200 000).' };
  }
  return { x, y };
}

// ── Advertencia de duplicados (código de proyecto y código de transformador) ──
let adminDupAck = false;           // el usuario ya vio la advertencia y confirma guardar igual
const adminDupSeq = { codigo: 0, cod_trafo: 0 };
const adminDupActivo = { codigo: false, cod_trafo: false };

function adminNormTrafo(v) { return String(v == null ? '' : v).trim().toUpperCase(); }

function adminMostrarDup(k, matches, etiqueta) {
  const h = admEl('h-' + k), inp = admEl('f-' + k);
  const hay = matches.length > 0;
  adminDupActivo[k] = hay;
  inp.classList.toggle('adm-warn-input', hay);
  h.classList.toggle('warn', hay);
  if (!hay) { h.textContent = ''; return; }
  const lista = matches.slice(0, 3).map(r =>
    `ID ${r.id_pro}${r.codigo != null ? ' · cód. ' + r.codigo : ''}${r.nombre ? ' · ' + r.nombre : ''}`).join(' | ');
  h.textContent = `⚠ ${etiqueta} ya está registrado en ${matches.length === 1 ? '1 proyecto' : matches.length + ' proyectos'}: ${lista}${matches.length > 3 ? ' …' : ''}`;
}

function adminDupLocal(k, valor) {
  return k === 'codigo'
    ? allRows.filter(r => r.codigo === valor && r.id_pro !== adminEditId)
    : allRows.filter(r => adminNormTrafo(r.cod_trafo) === valor && r.id_pro !== adminEditId);
}

// Consulta a la base (por si otra persona cargó datos después de abrir el geoportal)
async function adminDupRemoto(k, valor) {
  const q = k === 'codigo'
    ? `codigo=eq.${valor}`
    : `cod_trafo=ilike.${encodeURIComponent(valor)}`;   // coincidencia sin distinguir mayúsculas; se afina abajo
  const res = await fetch(`${SUPABASE_URL}/rest/v1/proyectos?${q}&select=id_pro,codigo,nombre,cod_trafo&limit=10`, {
    headers: { 'apikey': ANON_KEY, 'Authorization': `Bearer ${ANON_KEY}` }
  });
  if (!res.ok) throw new Error('sin respuesta');
  const rows = await res.json();
  return rows.filter(r => r.id_pro !== adminEditId &&
    (k === 'codigo' || adminNormTrafo(r.cod_trafo) === valor));
}

function adminValidarDup(k, remoto) {
  const etiqueta = k === 'codigo' ? 'Este código de proyecto' : 'Este código de transformador';
  const raw = admEl('f-' + k).value.trim();
  const seq = ++adminDupSeq[k];
  adminDupAck = false;
  let valor = null;
  if (k === 'codigo') { if (/^\d+$/.test(raw)) valor = parseInt(raw, 10); }
  else if (raw) valor = adminNormTrafo(raw);
  if (valor === null) { adminMostrarDup(k, [], etiqueta); return; }
  adminMostrarDup(k, adminDupLocal(k, valor), etiqueta);
  if (!remoto) return;
  adminDupRemoto(k, valor).then(m => {
    if (seq === adminDupSeq[k]) adminMostrarDup(k, m, etiqueta);
  }).catch(() => {});
}

function adminValidarCodigo() { adminValidarDup('codigo', false); }
function adminValidarTrafo() { adminValidarDup('cod_trafo', false); }

// ── Provincia / cantón / parroquia (nombres) ─────────────────────
async function adminCargarParroquias() {
  if (adminParroquias.length) return;
  try {
    adminParroquias = await fetchAllPages('limite_parroquial_web', 'provincia,canton,parroquia,codigo_dpa', 'codigo_dpa');
  } catch (e) {
    console.warn('parroquias no cargaron:', e);
  }
}

// sel: { provincia?, canton?, dpa? }; con dpa se deducen los otros dos
function adminLlenarGeo(sel) {
  sel = sel || {};
  if (sel.dpa) {
    const x = adminParroquias.find(a => a.codigo_dpa === sel.dpa);
    if (x) { sel.provincia = x.provincia; sel.canton = x.canton; }
  }
  const uniq = arr => [...new Set(arr)].sort((a, b) => String(a).localeCompare(String(b), 'es'));
  const opts = (vals, actual, vacio) => `<option value="">${vacio}</option>` +
    vals.map(v => `<option value="${escHtml(v)}"${v === actual ? ' selected' : ''}>${escHtml(v)}</option>`).join('');
  const provs = uniq(adminParroquias.map(a => a.provincia));
  const cants = uniq(adminParroquias.filter(a => a.provincia === sel.provincia).map(a => a.canton));
  admEl('g-provincia').innerHTML = opts(provs, sel.provincia, '— Provincia —');
  admEl('g-canton').innerHTML = opts(cants, sel.canton, '— Cantón —');
  const pars = adminParroquias.filter(a => a.provincia === sel.provincia && a.canton === sel.canton)
    .sort((a, b) => a.parroquia.localeCompare(b.parroquia, 'es'));
  admEl('g-parroquia').innerHTML = '<option value="">— Parroquia —</option>' +
    pars.map(a => `<option value="${escHtml(a.codigo_dpa)}"${a.codigo_dpa === sel.dpa ? ' selected' : ''}>${escHtml(a.parroquia)}</option>`).join('');
}

// Busca en el servidor la parroquia donde cae la ubicación escrita en los campos UTM
async function adminDetectarDesdeCampos(manual) {
  const h = admEl('h-geo');
  const c = adminLeerCoords();
  if (c.err || c.x === null) { if (manual) h.textContent = 'Primero ingresa las coordenadas.'; return; }
  const p = utm17SToWgs84(c.x, c.y);
  const seq = ++adminGeoSeq;
  h.textContent = 'Buscando parroquia…';
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/parroquia_en_punto`, {
      method: 'POST',
      headers: { 'apikey': ANON_KEY, 'Authorization': `Bearer ${ANON_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ lng: p.lng, lat: p.lat })
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const rows = await res.json();
    if (seq !== adminGeoSeq) return;
    if (!rows.length) { h.textContent = '⚠ La ubicación no cae en ninguna parroquia cargada: elígela a mano.'; return; }
    adminLlenarGeo({ dpa: rows[0].codigo_dpa });
    h.textContent = `✔ Detectado por la ubicación: ${rows[0].parroquia}, ${rows[0].canton}. Confirma o corrige.`;
  } catch (e) {
    if (seq === adminGeoSeq) h.textContent = 'No se pudo detectar la parroquia; elígela a mano.';
  }
}

function adminAutocompletarAlim() {
  const h = admEl('h-codi_alim');
  h.textContent = '';
  const cod = admEl('f-codi_alim').value.trim();
  if (!cod) return;
  const a = adminAlims.find(x => x.cod_alim && x.cod_alim.trim() === cod);
  if (!a) { h.textContent = adminAlims.length ? 'Código no encontrado en la tabla de alimentadores.' : ''; return; }
  admEl('f-nom_alim').value = a.alimentador || '';
  if (a.codi_sub) admEl('f-codi_sub').value = a.codi_sub;
  h.textContent = '✔ ' + (a.alimentador || '');
}

function adminAutoReporte() {
  const f = admEl('f-fecha_r').value; // AAAA-MM-DD
  const rep = admEl('f-reporte');
  if (!f) return;
  if (rep.value.trim() !== '' && rep.dataset.auto !== rep.value) return; // lo escribió el usuario
  const mes = ADMIN_MESES[parseInt(f.slice(5, 7), 10) - 1];
  if (mes) { rep.value = mes; rep.dataset.auto = mes; }
}

// Vista previa de la ubicación en el mapa: pin con destello (arrastrable)
const ADMIN_PIN_SVG = '<svg viewBox="0 0 28 40" width="28" height="40" aria-hidden="true">' +
  '<path d="M14 1C6.8 1 1 6.8 1 14c0 9.6 13 25 13 25s13-15.4 13-25C27 6.8 21.2 1 14 1z" fill="#d63031" stroke="#fff" stroke-width="2"/>' +
  '<circle cx="14" cy="14" r="5" fill="#fff"/></svg>';

// Centra el punto en la parte del mapa que NO tapa el panel del formulario
function adminCentrar(lat, lng, zoomMin) {
  if (zoomMin && map.getZoom() < zoomMin) map.setView([lat, lng], zoomMin, { animate: false });
  const size = map.getSize();
  const pan = admEl('adm-form');
  let cx = size.x / 2, cy = size.y / 2;
  if (pan.classList.contains('open')) {
    const r = pan.getBoundingClientRect(), m = map.getContainer().getBoundingClientRect();
    if (r.width < m.width * 0.9) {                       // panel a la izquierda
      const libre = size.x - (r.right - m.left);
      cx = (r.right - m.left) + libre / 2;
    } else {                                             // panel abajo (teléfono)
      cy = Math.max(0, r.top - m.top) / 2;
    }
  }
  const pt = map.latLngToContainerPoint([lat, lng]);
  map.panBy([pt.x - cx, pt.y - cy], { animate: true, duration: 0.4 });
}

function adminMarcarPunto(lat, lng, opts) {
  if (adminPuntoLyr) { map.removeLayer(adminPuntoLyr); adminPuntoLyr = null; }
  if (lat == null) return;
  const icon = L.divIcon({
    className: 'adm-pin-wrap',
    html: '<div class="adm-pin"><span class="adm-pulse"></span><span class="adm-pulse d2"></span>' +
          '<span class="adm-pin-ico">' + ADMIN_PIN_SVG + '</span></div>',
    iconSize: [34, 44], iconAnchor: [17, 44]
  });
  adminPuntoLyr = L.marker([lat, lng], { icon, draggable: true, zIndexOffset: 2000, keyboard: false, title: 'Arrastra para ajustar la ubicación' }).addTo(map);
  adminPuntoLyr.on('dragend', () => {
    const q = adminPuntoLyr.getLatLng();
    const u = wgs84ToUtm17S(q.lng, q.lat);
    admEl('f-ux').value = u.x;
    admEl('f-uy').value = u.y;
    adminDetectarDesdeCampos(false);
  });
  if (opts && opts.centrar) adminCentrar(lat, lng, 16);
}

function adminVistaPreviaCoords() {
  const c = adminLeerCoords();
  if (c.err || c.x === null) { adminMarcarPunto(null); return; }
  const p = utm17SToWgs84(c.x, c.y);
  adminMarcarPunto(p.lat, p.lng, { centrar: true });
  adminDetectarDesdeCampos(false);
}

function adminTomarDelMapa() {
  if (currentScreen !== 'map') showScreen('map');
  adminPicking = true;
  document.body.classList.add('admin-picking');
  map.on('click', adminAlClicMapa);
}

function adminAlClicMapa(e) {
  map.off('click', adminAlClicMapa);
  const u = wgs84ToUtm17S(e.latlng.lng, e.latlng.lat);
  admEl('f-ux').value = u.x;
  admEl('f-uy').value = u.y;
  adminMarcarPunto(e.latlng.lat, e.latlng.lng);
  adminFinPick();
  adminDetectarDesdeCampos(false);
}

function adminCancelarPick() {
  map.off('click', adminAlClicMapa);
  adminFinPick();
}

function adminFinPick() {
  adminPicking = false;
  document.body.classList.remove('admin-picking');
}

// Abre el formulario (rec = registro completo para editar, o null para uno nuevo)
async function adminAbrirForm(titulo, rec) {
  adminConstruirForm();
  await adminCargarAlims();
  await adminCargarParroquias();
  adminLlenarListas();
  admEl('adm-form-title').textContent = titulo;
  admEl('adm-form-el').reset();
  admEl('adm-form-err').textContent = '';
  ADMIN_FORM.forEach(c => { if (c.k) admEl('h-' + c.k).textContent = ''; });
  admEl('f-reporte').dataset.auto = '';
  admEl('adm-del-btn').style.display = adminEditId == null ? 'none' : '';
  admEl('adm-memo-btn').style.display = adminEditId == null ? 'none' : '';

  adminOriginal = {};
  for (const c of ADMIN_FORM) {
    if (!c.k) continue;
    const el = admEl('f-' + c.k);
    let val = rec ? rec[c.k] : null;
    if (c.tipo === 'date') val = adminFechaISO(val);
    if (val == null) val = '';
    if (c.tipo === 'select' && val !== '' && ![...el.options].some(o => o.value === String(val))) {
      el.add(new Option(String(val), String(val)));  // valor histórico que no está en la lista
    }
    el.value = String(val);
    adminOriginal[c.k] = adminLeerValor(c).v;
  }

  // Coordenadas: se muestran las del punto del mapa (geom) en UTM
  admEl('f-ux').value = '';
  admEl('f-uy').value = '';
  adminOriginal.ux = null;
  adminOriginal.uy = null;
  adminMarcarPunto(null);
  if (rec && rec.geom && rec.geom.coordinates) {
    const [lng, lat] = rec.geom.coordinates;
    const u = wgs84ToUtm17S(lng, lat);
    admEl('f-ux').value = u.x;
    admEl('f-uy').value = u.y;
    adminOriginal.ux = u.x;
    adminOriginal.uy = u.y;
    adminMarcarPunto(lat, lng);
  }
  // Provincia / cantón / parroquia del registro (por nombre); si falta, se propone según la ubicación
  adminGeoOriginal = { dpa: '' };
  let selGeo = {};
  if (rec) {
    const porCod = adminParroquias.find(a => a.codigo_dpa === rec.parr);
    const porNom = rec.parroquia && adminParroquias.find(a => a.parroquia === rec.parroquia && (!rec.provincia || a.provincia === rec.provincia));
    const hit = porNom || porCod;
    if (hit && rec.parroquia) { selGeo = { dpa: hit.codigo_dpa }; adminGeoOriginal = { dpa: hit.codigo_dpa }; }
  }
  adminLlenarGeo(selGeo);
  admEl('h-geo').textContent = '';
  if (!selGeo.dpa && admEl('f-ux').value) adminDetectarDesdeCampos(false);
  adminValidarCodigo();
  adminValidarTrafo();
  adminAbrirModal('adm-form');
  if (adminPuntoLyr) { const q = adminPuntoLyr.getLatLng(); adminCentrar(q.lat, q.lng, 16); }
  admEl('f-codigo').focus();
}

function adminCerrarForm() {
  adminCerrarModal('adm-form');
  adminMarcarPunto(null);
  adminEditId = null;
}

async function adminNuevo() {
  if (!adminOk) return abrirAdmin();
  admEl('admin-menu').style.display = 'none';
  adminEditId = null;
  await adminAbrirForm('➕ Nuevo proyecto', null);
}

// ── Nuevo proyecto escribiendo las coordenadas ───────────────────
function adminAbrirCoords() {
  if (!adminOk) return abrirAdmin();
  admEl('admin-menu').style.display = 'none';
  admEl('ac-err').textContent = '';
  admEl('ac-a').value = '';
  admEl('ac-b').value = '';
  adminCambiarFmtCoords();
  adminAbrirModal('adm-coords');
  setTimeout(() => admEl('ac-a').focus(), 50);
}

function adminCambiarFmtCoords() {
  const utm = admEl('ac-fmt').value === 'utm';
  admEl('ac-la').textContent = utm ? 'UTM Este (X)' : 'Latitud (ej. -3.3164)';
  admEl('ac-lb').textContent = utm ? 'UTM Norte (Y)' : 'Longitud (ej. -79.9586)';
  admEl('ac-a').placeholder = utm ? 'ej. 615692' : 'ej. -3.3164';
  admEl('ac-b').placeholder = utm ? 'ej. 9633376' : 'ej. -79.9586';
}

async function adminEnviarCoords(ev) {
  ev.preventDefault();
  const err = admEl('ac-err');
  err.textContent = '';
  const a = Number(admEl('ac-a').value.trim().replace(',', '.'));
  const b = Number(admEl('ac-b').value.trim().replace(',', '.'));
  if (!isFinite(a) || !isFinite(b)) { err.textContent = 'Ingresa números válidos.'; return; }
  let x, y;
  if (admEl('ac-fmt').value === 'utm') {
    x = Math.round(a); y = Math.round(b);
  } else {
    if (a < -90 || a > 90 || b < -180 || b > 180) { err.textContent = 'Latitud o longitud fuera de rango.'; return; }
    const u = wgs84ToUtm17S(b, a);   // (lng, lat)
    x = u.x; y = u.y;
  }
  if (x < 100000 || x > 900000 || y < 9000000 || y > 10200000) {
    err.textContent = 'Coordenadas fuera de rango para la zona 17S (Este 100 000–900 000, Norte 9 000 000–10 200 000).';
    return;
  }
  adminCerrarModal('adm-coords');
  if (currentScreen !== 'map') showScreen('map');
  const p = utm17SToWgs84(x, y);
  map.setView([p.lat, p.lng], Math.max(map.getZoom(), 17));
  adminEditId = null;
  await adminAbrirForm('➕ Nuevo proyecto', null);
  admEl('f-ux').value = x;
  admEl('f-uy').value = y;
  adminMarcarPunto(p.lat, p.lng, { centrar: true });
  adminDetectarDesdeCampos(false);
}

async function adminEditar(id) {
  if (!adminOk) return;
  map.closePopup();
  adminEditId = Number(id);
  try {
    // El mapa solo carga algunas columnas: se trae el registro completo para editarlo
    const res = await fetch(`${SUPABASE_URL}/rest/v1/proyectos?id_pro=eq.${Number(id)}&select=*`, {
      headers: adminHeaders(ANON_KEY)
    });
    const rows = await adminLeerRespuesta(res);
    if (!rows.length) throw new Error('El proyecto ya no existe.');
    await adminAbrirForm(`✏️ Editar proyecto (ID ${id})`, rows[0]);
  } catch (e) {
    adminEditId = null;
    adminToast(e.message, 'err');
  }
}

// ── Operaciones contra Supabase ──────────────────────────────────
async function adminLeerRespuesta(res) {
  if (res.ok) return res.status === 204 ? [] : await res.json();
  let d = {};
  try { d = await res.json(); } catch (e) {}
  if (res.status === 401) throw new Error('La sesión no es válida o expiró. Cierra sesión y vuelve a ingresar.');
  if (res.status === 403 || d.code === '42501') throw new Error('Sin permiso: tu usuario no está autorizado como administrador.');
  throw new Error(d.message || `Error ${res.status}`);
}

// id_pro lo asigna la base automáticamente (columna autonumérica): nunca se envía
async function adminInsertar(payload) {
  const token = await adminToken();
  const res = await fetch(`${SUPABASE_URL}/rest/v1/proyectos?select=${CAMPOS}`, {
    method: 'POST',
    headers: adminHeaders(token, { 'Content-Type': 'application/json', 'Prefer': 'return=representation' }),
    body: JSON.stringify(payload)
  });
  const data = await adminLeerRespuesta(res);
  if (!data.length) throw new Error('El servidor no devolvió el proyecto creado.');
  return data[0];
}

async function adminActualizar(id, payload) {
  const token = await adminToken();
  const res = await fetch(`${SUPABASE_URL}/rest/v1/proyectos?id_pro=eq.${Number(id)}&select=${CAMPOS}`, {
    method: 'PATCH',
    headers: adminHeaders(token, { 'Content-Type': 'application/json', 'Prefer': 'return=representation' }),
    body: JSON.stringify(payload)
  });
  const data = await adminLeerRespuesta(res);
  if (!data.length) throw new Error('No se actualizó ningún registro (no existe o no tienes permiso).');
  return data[0];
}

async function adminGuardar(ev) {
  ev.preventDefault();
  const err = admEl('adm-form-err');
  const btn = admEl('adm-save-btn');
  err.textContent = '';
  if (!adminOk) { err.textContent = 'Inicia sesión como administrador.'; return; }

  // 1) Leer y validar
  const valores = {};
  const errores = [];
  for (const c of ADMIN_FORM) {
    if (!c.k) continue;
    const r = adminLeerValor(c);
    if (r.err) { errores.push(r.err); continue; }
    if (c.req && r.v === null) errores.push(`${c.label}: es obligatorio.`);
    valores[c.k] = r.v;
  }
  const coords = adminLeerCoords();
  if (coords.err) errores.push(coords.err);
  if (errores.length) { err.textContent = errores[0]; return; }
  if ((adminDupActivo.codigo || adminDupActivo.cod_trafo) && !adminDupAck) {
    adminDupAck = true;
    err.textContent = '⚠ Hay códigos repetidos (revisa las advertencias en amarillo). Si es correcto, pulsa Guardar otra vez para confirmar.';
    return;
  }

  // 2) Armar lo que se envía (en edición, solo lo que cambió)
  const nuevo = adminEditId == null;
  const payload = {};
  for (const c of ADMIN_FORM) {
    if (!c.k) continue;
    const v = valores[c.k];
    if (nuevo ? v !== null : v !== adminOriginal[c.k]) payload[c.k] = v;
  }
  const dpa = admEl('g-parroquia').value;
  if (dpa && (nuevo || dpa !== adminGeoOriginal.dpa)) {
    const par = adminParroquias.find(a => a.codigo_dpa === dpa);
    if (par) Object.assign(payload, {
      provincia: par.provincia, canton: par.canton, parroquia: par.parroquia,
      prov: dpa.slice(0, 2), cant: dpa.slice(0, 4), parr: dpa
    });
  }
  const cambioCoords = nuevo ? coords.x !== null
                             : (coords.x !== adminOriginal.ux || coords.y !== adminOriginal.uy);
  if (cambioCoords) {
    if (coords.x === null) {
      Object.assign(payload, { geom: null, lon: null, lat: null, coord_x: null, coord_y: null });
    } else {
      const { lng, lat } = utm17SToWgs84(coords.x, coords.y);
      Object.assign(payload, {
        geom: `SRID=4326;POINT(${lng.toFixed(10)} ${lat.toFixed(10)})`,
        lon: lng, lat: lat, coord_x: coords.x, coord_y: coords.y
      });
    }
  }
  if (!nuevo && Object.keys(payload).length === 0) { err.textContent = 'No hay cambios para guardar.'; return; }

  // 3) Enviar
  btn.disabled = true;
  btn.textContent = 'Guardando…';
  try {
    const fila = nuevo ? await adminInsertar(payload) : await adminActualizar(adminEditId, payload);
    adminCerrarForm();
    actualizarProyectosLocal({ upsert: fila });
    adminToast(nuevo ? `Proyecto creado (ID ${fila.id_pro})` : 'Cambios guardados', 'ok');
    if (fila.geom && fila.geom.coordinates) ubicarProyecto(fila);
  } catch (e) {
    err.textContent = e.message;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Guardar';
  }
}

// ── Eliminar ─────────────────────────────────────────────────────
function adminEliminarDesdeForm() { adminPedirEliminar(adminEditId); }

function adminPedirEliminar(id) {
  if (!adminOk || id == null) return;
  map.closePopup();
  const r = allRows.find(x => x.id_pro === Number(id));
  adminEliminarId = Number(id);
  admEl('adm-confirm-txt').innerHTML =
    `¿Eliminar definitivamente el proyecto <strong>${escHtml(r ? (r.codigo ?? r.id_pro) : id)}</strong>` +
    `${r && r.nombre ? ' — ' + escHtml(r.nombre) : ''}?<br><small>Esta acción no se puede deshacer.</small>`;
  admEl('adm-confirm-err').textContent = '';
  adminAbrirModal('adm-confirm');
}

async function adminEliminarConfirmado() {
  const id = adminEliminarId;
  const err = admEl('adm-confirm-err');
  const btn = admEl('adm-confirm-btn');
  if (id == null) return;
  err.textContent = '';
  btn.disabled = true;
  try {
    const token = await adminToken();
    const res = await fetch(`${SUPABASE_URL}/rest/v1/proyectos?id_pro=eq.${id}&select=id_pro`, {
      method: 'DELETE',
      headers: adminHeaders(token, { 'Prefer': 'return=representation' })
    });
    const data = await adminLeerRespuesta(res);
    if (!data.length) throw new Error('No se eliminó ningún registro (no existe o no tienes permiso).');
    adminCerrarModal('adm-confirm');
    adminCerrarForm();
    adminEliminarId = null;
    actualizarProyectosLocal({ eliminarId: id });
    adminToast('Proyecto eliminado', 'ok');
  } catch (e) {
    err.textContent = e.message;
  } finally {
    btn.disabled = false;
  }
}

// Vuelve a leer todos los proyectos desde la base (por ejemplo, tras cargar datos desde QGIS)
async function adminRecargar() {
  admEl('admin-menu').style.display = 'none';
  adminToast('Recargando datos…', 'info');
  try {
    const rows = await fetchProyectos(CAMPOS);
    renderProyectos(rows);
    adminToast(`Datos actualizados (${rows.length.toLocaleString()} proyectos)`, 'ok');
  } catch (e) {
    adminToast('No se pudo recargar: ' + e.message, 'err');
  }
}

// ════════════════════════════════════════════════════════════════
// Memorando de ingreso al SIG (para copiar a Quipux o imprimir)
// ════════════════════════════════════════════════════════════════
const ADMIN_MEMO_FIRMANTE = 'Ing. Oswaldo Guillermo Alba Ramos, Mgs';
const ADMIN_MEMO_FIRMANTE_CARGO = 'ASISTENTE ADMINISTRATIVO - EOR, ENCARGADO SIG';
const ADMIN_MESES_ES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio',
                        'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
let adminMemoRec = null;

// "EL ORO" → "El Oro", "LA CUCA" → "La Cuca", "SAN JUAN DE X" → "San Juan de X"
function adminTitulo(s) {
  if (s == null || String(s).trim() === '') return '';
  const peq = new Set(['de', 'del', 'la', 'las', 'el', 'los', 'y', 'e']);
  return String(s).trim().toLowerCase().split(/\s+/).map((w, i) =>
    (i > 0 && peq.has(w)) ? w : w.replace(/^(\(?)(\p{L})/u, (m, a, b) => a + b.toUpperCase())).join(' ');
}

function adminFechaMemo(iso) {              // "2026-12-23" → "23 de diciembre de 2026"
  const m = String(iso || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return '';
  return `${parseInt(m[3], 10)} de ${ADMIN_MESES_ES[parseInt(m[2], 10) - 1]} de ${m[1]}`;
}

function adminHoyISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Filas de la tabla del memorando, en el mismo orden del formato oficial
function adminMemoFilas(r) {
  let coord = '';
  if (r.coord_x != null && r.coord_y != null) coord = `${r.coord_x};${r.coord_y}`;
  else if (r.geom && r.geom.coordinates) { const u = wgs84ToUtm17S(r.geom.coordinates[0], r.geom.coordinates[1]); coord = `${u.x};${u.y}`; }
  const v = x => (x == null ? '' : String(x));
  return [
    ['Tramite - Caso', v(r.codigo)],
    ['Servicio', v(r.servicio)],
    ['Nombre', v(r.nombre)],
    ['Capacidad Instalada KVA', v(r.pot_inst)],
    ['Código CNEL', v(r.cod_trafo)],
    ['Serie', v(r.serie)],
    ['Marca', v(r.marca)],
    ['Proyectista', v(r.proyectista)],
    ['Provincia', adminTitulo(r.provincia)],
    ['Cantón', adminTitulo(r.canton)],
    ['Parroquia', adminTitulo(r.parroquia)],
    ['Coordenadas', coord],
    ['Alimentador', v(r.nom_alim)],
  ];
}

// Cuerpo del memorando (lo que se pega en Quipux): HTML con estilos en línea para que conserve bordes
function adminMemoCuerpoHtml(r, paraImpresion) {
  const celda = 'border:1px solid #000;padding:2px 5px;vertical-align:top;';
  const filas = adminMemoFilas(r).map(([k, val]) =>
    `<tr><td style="${celda}width:32%">${escHtml(k)}</td><td style="${celda}">${escHtml(val)}</td></tr>`).join('');
  return `<p>De mi consideración:</p>` +
    `<p style="text-align:justify">Una vez descargada y revisada la información proveniente del proyecto eléctrico particular cuyo caso es ${escHtml(r.codigo)}. ` +
    `Informo que este cumple con los parámetros necesarios para su registro a la BD SIG UN EOR.</p>` +
    `<table style="border-collapse:collapse;width:100%;border:1px solid #000" border="1" cellpadding="3" cellspacing="0">${filas}</table>` +
    `<p>Por tanto, el área SIG certifica el ingreso de información correspondiente al trámite mencionado.</p>` +
    `<p>Con sentimientos de distinguida consideración.</p>` +
    `<p>Atentamente,</p>`;
}

function adminMemoCuerpoTexto(r) {
  return 'De mi consideración:\n\n' +
    `Una vez descargada y revisada la información proveniente del proyecto eléctrico particular cuyo caso es ${r.codigo}. ` +
    'Informo que este cumple con los parámetros necesarios para su registro a la BD SIG UN EOR.\n\n' +
    adminMemoFilas(r).map(([k, val]) => `${k}\t${val}`).join('\n') +
    '\n\nPor tanto, el área SIG certifica el ingreso de información correspondiente al trámite mencionado.\n\n' +
    'Con sentimientos de distinguida consideración.\n\nAtentamente,';
}

async function adminImprimir(id) {
  if (!adminOk) return;
  map.closePopup();
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/proyectos?id_pro=eq.${Number(id)}&select=*`, { headers: adminHeaders(ANON_KEY) });
    const rows = await adminLeerRespuesta(res);
    if (!rows.length) throw new Error('El proyecto ya no existe.');
    adminMemoRec = rows[0];
  } catch (e) { adminToast(e.message, 'err'); return; }
  const r = adminMemoRec;
  admEl('m-nro').value = '';
  admEl('m-fecha').value = adminHoyISO();
  admEl('m-para').value = r.fiscalizador || '';
  admEl('m-cargo').value = '';
  admEl('m-asunto').value = `Aprobación e ingreso del proyecto eléctrico caso ${r.codigo ?? ''}`;
  admEl('m-firmante').value = ADMIN_MEMO_FIRMANTE;
  admEl('m-firmacargo').value = ADMIN_MEMO_FIRMANTE_CARGO;
  admEl('memo-preview').innerHTML = adminMemoCuerpoHtml(r);
  const faltan = adminMemoFilas(r).filter(([k, val]) => val === '' && !['Marca'].includes(k)).map(([k]) => k);
  admEl('memo-aviso').textContent = faltan.length ? '⚠ Faltan datos en el proyecto: ' + faltan.join(', ') + '. Complétalos con Editar antes de usar el memorando.' : '';
  admEl('memo-aviso').style.display = faltan.length ? 'block' : 'none';
  adminAbrirModal('adm-memo');
}

function adminMemoDesdeForm() { if (adminEditId != null) adminImprimir(adminEditId); }

// Copia al portapapeles con formato (HTML + texto); si el navegador no lo permite, usa selección manual
async function adminCopiar(html, texto, aviso) {
  try {
    if (navigator.clipboard && window.ClipboardItem) {
      await navigator.clipboard.write([new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([texto], { type: 'text/plain' })
      })]);
    } else if (navigator.clipboard && !html) {
      await navigator.clipboard.writeText(texto);
    } else { throw new Error('sin portapapeles enriquecido'); }
    adminToast(aviso, 'ok');
  } catch (e) {
    try {
      const d = document.createElement('div');
      d.contentEditable = 'true';
      d.style.cssText = 'position:fixed;left:-9999px;top:0;white-space:pre-wrap';
      if (html) d.innerHTML = html; else d.textContent = texto;
      document.body.appendChild(d);
      const sel = window.getSelection(); const rg = document.createRange();
      rg.selectNodeContents(d); sel.removeAllRanges(); sel.addRange(rg);
      const ok = document.execCommand('copy');
      sel.removeAllRanges(); document.body.removeChild(d);
      adminToast(ok ? aviso : 'No se pudo copiar automáticamente.', ok ? 'ok' : 'err');
    } catch (e2) { adminToast('No se pudo copiar automáticamente.', 'err'); }
  }
}

function adminMemoCopiarPara() {
  const t = [admEl('m-para').value.trim(), admEl('m-cargo').value.trim()].filter(Boolean).join(' - ');
  adminCopiar('', t, 'PARA copiado');
}
function adminMemoCopiarAsunto() { adminCopiar('', admEl('m-asunto').value.trim(), 'ASUNTO copiado'); }
function adminMemoCopiarCuerpo() {
  if (!adminMemoRec) return;
  adminCopiar(adminMemoCuerpoHtml(adminMemoRec), adminMemoCuerpoTexto(adminMemoRec), 'Cuerpo copiado: pégalo en Quipux');
}

// Impresión / PDF: documento A4 con el formato del memorando (sin firma electrónica: la firma se hace en Quipux)
function adminMemoImprimir() {
  const r = adminMemoRec; if (!r) return;
  const base = new URL('img/', location.href).href;
  const nro = admEl('m-nro').value.trim();
  const fecha = adminFechaMemo(admEl('m-fecha').value);
  const para = admEl('m-para').value.trim(), cargo = admEl('m-cargo').value.trim();
  const doc = `<!doctype html><html lang="es"><head><meta charset="utf-8"><title>Memorando ${escHtml(r.codigo)}</title>
<style>
@page{size:A4;margin:14mm 22mm 30mm 22mm}
*{box-sizing:border-box}
body{font-family:"Times New Roman",Times,serif;font-size:12pt;color:#000;margin:0}
.logo{height:24mm;display:block}
.der{text-align:right;font-weight:bold;margin:0}
.bloque{margin:10mm 0 0}
.fila{display:flex;margin:5mm 0}.fila b.k{width:24mm;flex:none}
p{margin:0 0 5mm;text-align:justify}.der{text-align:right}
table{border-collapse:collapse;width:100%;margin:5mm 0 8mm}
td{border:1px solid #000;padding:1px 4px;vertical-align:top}td:first-child{width:32%}
.firma{margin-top:8mm}
.borrador{margin:0 0 2mm;font:italic 8.5pt Arial,sans-serif;color:#666;text-align:left}
.pie{position:fixed;bottom:0;left:0;right:0}.pie .fila2{display:flex;justify-content:space-between;align-items:flex-end}
.pie img{height:14mm}.pie img.ne{height:13mm}
</style></head><body>
<img class="logo" src="${base}logo-republica-ecuador.png" alt="República del Ecuador">
<p class="der" style="margin-top:6mm">Memorando Nro. ${nro ? escHtml(nro) : '(pendiente: lo asigna Quipux)'}</p>
<p class="der">Machala, ${escHtml(fecha)}</p>
<div class="bloque">
<div class="fila"><b class="k">PARA:</b><div>${escHtml(para)}${cargo ? `<br><b>${escHtml(cargo)}</b>` : ''}</div></div>
<div class="fila"><b class="k">ASUNTO:</b><div>${escHtml(admEl('m-asunto').value.trim())}</div></div>
</div>
${adminMemoCuerpoHtml(r, true).replace(/ style="[^"]*"/g, '')}
<div class="firma"><b>${escHtml(admEl('m-firmante').value.trim())}</b><br><b>${escHtml(admEl('m-firmacargo').value.trim())}</b></div>
<div class="pie"><div class="borrador">Documento generado desde el Geoportal SIGEOR · pendiente de firma electrónica en Quipux</div>
<div class="fila2"><img src="${base}pie-cnel-eor.png" alt="CNEL EP - Unidad de Negocio El Oro"><img class="ne" src="${base}logo-nuevo-ecuador.png" alt="El nuevo Ecuador"></div></div>
</body></html>`;
  const f = document.createElement('iframe');
  f.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(f);
  f.srcdoc = doc;
  f.onload = () => {
    const w = f.contentWindow;
    const imgs = [...w.document.images];
    Promise.all(imgs.map(i => i.complete ? 0 : new Promise(res => { i.onload = i.onerror = res; }))).then(() => {
      w.focus(); w.print();
      setTimeout(() => f.remove(), 60000);
    });
  };
}

// ── Tabla de atributos: doble clic en una fila = editar ──────────
document.querySelector('#ap-table tbody').addEventListener('dblclick', e => {
  if (!adminOk) return;
  const tr = e.target.closest('tr[data-i]');
  if (!tr) return;
  const r = tablaFiltrada[+tr.dataset.i];
  if (r) adminEditar(r.id_pro);
});

// ── Restaurar la sesión guardada en este navegador ───────────────
(async function adminRestaurar() {
  try {
    const s = localStorage.getItem(ADMIN_SESSION_KEY);
    if (!s) return;
    adminSession = JSON.parse(s);
  } catch (e) { adminSession = null; return; }
  try {
    adminOk = await adminVerificarRol();
    if (!adminOk) adminBorrarSesion();
  } catch (e) {
    adminOk = false; // sin red: se conserva la sesión pero no se activan las herramientas
  }
  adminActualizarUI();
})();
