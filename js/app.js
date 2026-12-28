// ── Config ──────────────────────────────────────────────────
const SUPABASE_URL = 'https://vkegcorcdiuujtwwlrqd.supabase.co';
const ANON_KEY     = 'sb_publishable_vtdZvw10DWikrZYPpCu2HQ_OGihcKO_';
const CAMPOS = 'id_pro,geom,codigo,nombre,servicio,propietario,fiscalizador,proyectista,fecha_r,codi_alim,nom_alim,codi_sub,cod_trafo,serie,pot_inst,provincia,canton,parroquia';
const SKIP_FIELDS = ['geom','geometry','wkb_geometry','the_geom','shape','coord_x','coord_y'];
const PAGE_SIZE = 1000; // Supabase devuelve como máximo 1000 filas por consulta (por defecto)

// Descarga todas las filas de una tabla en páginas sucesivas.
// Avanza según las filas recibidas y se detiene con una página vacía,
// así funciona aunque el servidor tenga un límite menor a PAGE_SIZE.
async function fetchAllPages(table, campos, orderBy) {
  const all = [];
  let offset = 0;
  while (true) {
    const url = `${SUPABASE_URL}/rest/v1/${table}?select=${campos}` +
                `&order=${orderBy}.asc&limit=${PAGE_SIZE}&offset=${offset}`;
    const res = await fetch(url, {
      headers: { 'apikey': ANON_KEY, 'Authorization': `Bearer ${ANON_KEY}` }
    });
    if (!res.ok) throw new Error(`Supabase respondió ${res.status} (${table})`);
    const page = await res.json();
    if (!Array.isArray(page) || page.length === 0) break;
    all.push(...page);
    offset += page.length;
    const loaderTxt = document.querySelector('#loader span');
    if (table === 'proyectos' && loaderTxt) {
      loaderTxt.textContent = `Cargando proyectos… ${all.length.toLocaleString()}`;
    }
  }
  return all;
}

// ── State ────────────────────────────────────────────────────
let allRows = [];
let markerIndex = {};   // id_pro → leaflet layer
let currentScreen = 'map';

// ── Map setup ────────────────────────────────────────────────
const map = L.map('map', { zoomControl: true }).setView([-1.8, -78.2], 7);
const osm = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
  attribution: '© <a href="https://openstreetmap.org">OpenStreetMap</a>',
  maxZoom: 19
});
const sat = L.tileLayer(
  'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
  { attribution: '© Esri' }
);
osm.addTo(map);

// ── Capa área de servicio ────────────────────────────────────
const areaLayer = L.geoJSON(null, {
  style: {
    color: '#003d6b', weight: 2, opacity: .9,
    fillColor: '#0077c8', fillOpacity: .08,
    dashArray: '6 4'
  },
  onEachFeature: (f, lyr) => {
    const p = f.properties;
    lyr.bindPopup(
      `<div class="pup-title">🗺 ${escHtml(p.nombre || 'Área de servicio')}</div>
       <table class="pup-table">
         ${p.limites ? `<tr><td>Límites</td><td>${escHtml(p.limites)}</td></tr>` : ''}
         ${p.area    ? `<tr><td>Área</td><td>${Number(p.area).toLocaleString()} km²</td></tr>` : ''}
       </table>`,
      { maxWidth: 320 }
    );
    lyr.on('mouseover', function(){ this.setStyle({ fillOpacity: .18 }); });
    lyr.on('mouseout',  function(){ this.setStyle({ fillOpacity: .08 }); });
  }
});

fetch(`${SUPABASE_URL}/rest/v1/area_Eor?select=id,geom,nombre,limites,area`, {
  headers: { 'apikey': ANON_KEY, 'Authorization': `Bearer ${ANON_KEY}` }
})
.then(r => r.json())
.then(rows => {
  const geojson = {
    type: 'FeatureCollection',
    features: rows
      .filter(r => r.geom && r.geom.coordinates)
      .map(r => ({
        type: 'Feature',
        geometry: { type: r.geom.type, coordinates: r.geom.coordinates },
        properties: Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'geom'))
      }))
  };
  areaLayer.addData(geojson);
  areaLayer.addTo(map);
})
.catch(e => console.warn('area_Eor no cargó:', e));

// ── Capa límite parroquial (oculta por defecto; se descarga al activarla) ──
const limiteLayer = L.geoJSON(null, {
  style: { color: '#c0392b', weight: 1.6, opacity: .9, fillColor: '#c0392b', fillOpacity: .02 },
  onEachFeature: (f, lyr) => {
    const p = f.properties || {};
    lyr.on('click', e => {
      // Mientras se elige una ubicación en Administración, el clic debe ir solo al mapa
      if (document.body.classList.contains('admin-picking')) return;
      L.popup({ maxWidth: 300 }).setLatLng(e.latlng).setContent(
        `<div class="pup-title">📍 ${escHtml(p.parroquia || 'Parroquia')}</div>
         <table class="pup-table">
           <tr><td>Cantón</td><td>${escHtml(p.canton || '')}</td></tr>
           <tr><td>Provincia</td><td>${escHtml(p.provincia || '')}</td></tr>
           ${p.codigo_dpa ? `<tr><td>Código DPA</td><td>${escHtml(p.codigo_dpa)}</td></tr>` : ''}
         </table>`).openOn(map);
    });
    lyr.on('mouseover', function(){ this.setStyle({ fillOpacity: .15 }); });
    lyr.on('mouseout',  function(){ this.setStyle({ fillOpacity: .02 }); });
  }
});
let limiteCargada = false, limiteCargando = false;

function cargarLimiteParroquial() {
  if (limiteCargada || limiteCargando) return;
  limiteCargando = true;
  fetch(`${SUPABASE_URL}/rest/v1/limite_parroquial_web?select=id,provincia,canton,parroquia,codigo_dpa,geom`, {
    headers: { 'apikey': ANON_KEY, 'Authorization': `Bearer ${ANON_KEY}` }
  })
  .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
  .then(rows => {
    limiteLayer.addData({
      type: 'FeatureCollection',
      features: rows.filter(r => r.geom && r.geom.coordinates).map(r => ({
        type: 'Feature',
        geometry: r.geom,
        properties: { provincia: r.provincia, canton: r.canton, parroquia: r.parroquia, codigo_dpa: r.codigo_dpa }
      }))
    });
    limiteCargada = true;
  })
  .catch(e => {
    console.warn('Límite parroquial no cargó:', e);
    map.removeLayer(limiteLayer);           // la casilla se desmarca; se puede reintentar
    const t = document.getElementById('err-toast');
    if (t) { t.textContent = 'No se pudo cargar el límite parroquial.'; t.style.display = 'block'; setTimeout(() => { t.style.display = 'none'; }, 4000); }
  })
  .finally(() => { limiteCargando = false; });
}
map.on('overlayadd', e => { if (e.layer === limiteLayer) { cargarLimiteParroquial(); limiteLayer.bringToBack(); } });

// ── Control de capas ─────────────────────────────────────────
L.control.layers(
  { 'Mapa base': osm, 'Satélite': sat },
  { 'Área de servicio': areaLayer, 'Límite parroquial': limiteLayer },
  { position: 'topright' }
).addTo(map);

// ── Ubicarme: ir a una coordenada (UTM 17S o geográficas) con pin y destello ──
const LOC_PIN_SVG = '<svg viewBox="0 0 28 40" width="28" height="40" aria-hidden="true">' +
  '<path d="M14 1C7 1 1.5 6.4 1.5 13.2 1.5 22.5 14 39 14 39s12.5-16.5 12.5-25.8C26.5 6.4 21 1 14 1z" fill="#1d6fd8" stroke="#fff" stroke-width="2"/>' +
  '<circle cx="14" cy="13.2" r="4.8" fill="#fff"/></svg>';
let locMarker = null;
let locModo = 'utm';
try { locModo = localStorage.getItem('sigeor_loc_modo') === 'geo' ? 'geo' : 'utm'; } catch (e) {}

// Lee un número aceptando coma decimal ("-3,5") y signo menos tipográfico
function locNum(s) {
  const t = String(s == null ? '' : s).trim().replace(/[−–]/g, '-').replace(',', '.');
  return t === '' ? NaN : Number(t);
}

// Si el usuario pega "a; b" o "a b" o "a, b" en el primer campo, lo reparte en los dos campos
function locRepartir(v1, v2) {
  if (String(v2).trim() !== '') return [v1, v2];
  const m = String(v1).trim().match(/^(-?[\d.,]+)\s*(?:;|\s|,\s)\s*(-?[\d.,]+)$/);
  return m ? [m[1], m[2]] : [v1, v2];
}

function locLeer() {
  let [v1, v2] = locRepartir(document.getElementById('loc-a').value, document.getElementById('loc-b').value);
  const a = locNum(v1), b = locNum(v2);
  if (!isFinite(a) || !isFinite(b)) return { err: 'Escribe los dos valores numéricos.' };
  if (locModo === 'utm') {
    if (a < 100000 || a > 900000 || b < 9000000 || b > 10200000)
      return { err: 'Fuera de rango para UTM 17S (Este 100 000–900 000, Norte 9 000 000–10 200 000).' };
    const g = utm17SToWgs84(a, b);
    return { lat: g.lat, lng: g.lng };
  }
  let lat = a, lng = b, nota = '';
  // Para Ecuador, longitudes cercanas a -80 y latitudes cercanas a 0: si vienen invertidas se corrige
  if (Math.abs(lat) > 60 && Math.abs(lng) < 10) { lat = b; lng = a; nota = 'Se invirtió el orden (latitud, longitud).'; }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180)
    return { err: 'Latitud entre −90 y 90 y longitud entre −180 y 180.' };
  return { lat, lng, nota };
}

function locQuitar() {
  if (locMarker) { map.removeLayer(locMarker); locMarker = null; }
  document.getElementById('loc-msg').textContent = '';
}

function locIr() {
  const msg = document.getElementById('loc-msg');
  const r = locLeer();
  if (r.err) { msg.textContent = '⚠ ' + r.err; msg.className = 'loc-msg err'; return; }
  const u = wgs84ToUtm17S(r.lng, r.lat);
  msg.className = 'loc-msg';
  msg.textContent = r.nota || '';
  if (locMarker) map.removeLayer(locMarker);
  const icon = L.divIcon({
    className: 'loc-pin-wrap',
    html: '<div class="loc-pin"><span class="loc-pulse"></span><span class="loc-pulse d2"></span><span class="loc-pin-ico">' + LOC_PIN_SVG + '</span></div>',
    iconSize: [34, 44], iconAnchor: [17, 44], popupAnchor: [0, -40]
  });
  locMarker = L.marker([r.lat, r.lng], { icon, zIndexOffset: 3000, keyboard: false, title: 'Ubicación indicada' }).addTo(map);
  locMarker.bindPopup(
    '<b>Ubicación indicada</b><br>' +
    'Lat: ' + r.lat.toFixed(6) + '<br>Lon: ' + r.lng.toFixed(6) + '<br>' +
    'UTM 17S: ' + Math.round(u.x) + ' ; ' + Math.round(u.y) +
    '<br><a href="#" onclick="locQuitar();return false;">Quitar pin</a>');
  map.setView([r.lat, r.lng], Math.max(map.getZoom(), 17), { animate: true });
}

function locCambiarModo(m) {
  locModo = m;
  try { localStorage.setItem('sigeor_loc_modo', m); } catch (e) {}
  const utm = m === 'utm';
  document.getElementById('loc-la').textContent = utm ? 'Este (X)' : 'Latitud';
  document.getElementById('loc-lb').textContent = utm ? 'Norte (Y)' : 'Longitud';
  document.getElementById('loc-a').placeholder = utm ? '601637' : '-3.2581';
  document.getElementById('loc-b').placeholder = utm ? '9614968' : '-79.9553';
  document.getElementById('loc-hint').textContent = utm ? 'UTM WGS84 zona 17 Sur' : 'Grados decimales (WGS84)';
  document.getElementById('loc-m-utm').classList.toggle('on', utm);
  document.getElementById('loc-m-geo').classList.toggle('on', !utm);
  document.getElementById('loc-msg').textContent = '';
}

const LocControl = L.Control.extend({
  options: { position: 'bottomleft' },
  onAdd() {
    const d = L.DomUtil.create('div', 'loc-ctl leaflet-bar');
    d.innerHTML =
      '<button type="button" class="loc-toggle" id="loc-toggle" title="Ir a una coordenada">📍 Ubicarme</button>' +
      '<div class="loc-panel" id="loc-panel" hidden>' +
        '<div class="loc-modes">' +
          '<button type="button" id="loc-m-utm" class="on" onclick="locCambiarModo(\'utm\')">UTM</button>' +
          '<button type="button" id="loc-m-geo" onclick="locCambiarModo(\'geo\')">Geográficas</button>' +
        '</div>' +
        '<label><span id="loc-la">Este (X)</span><input id="loc-a" type="text" inputmode="decimal" autocomplete="off"></label>' +
        '<label><span id="loc-lb">Norte (Y)</span><input id="loc-b" type="text" inputmode="decimal" autocomplete="off"></label>' +
        '<div class="loc-hint" id="loc-hint"></div>' +
        '<div class="loc-btns"><button type="button" class="loc-go" onclick="locIr()">Ir ↵</button>' +
        '<button type="button" onclick="locQuitar()">Quitar</button></div>' +
        '<div class="loc-msg" id="loc-msg" role="status"></div>' +
      '</div>';
    L.DomEvent.disableClickPropagation(d);
    L.DomEvent.disableScrollPropagation(d);
    d.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.key === 'Enter' && (e.target.id === 'loc-a' || e.target.id === 'loc-b')) { e.preventDefault(); locIr(); }
    });
    d.querySelector('#loc-toggle').addEventListener('click', () => {
      const p = d.querySelector('#loc-panel');
      p.hidden = !p.hidden;
      if (!p.hidden) setTimeout(() => d.querySelector('#loc-a').focus(), 0);
    });
    return d;
  }
});
new LocControl().addTo(map);
locCambiarModo(locModo);

const cluster = L.markerClusterGroup({
  chunkedLoading: true, spiderfyOnMaxZoom: true,
  // Mantener los puntos aunque queden fuera de la vista: si el popup obliga a
  // desplazar el mapa (pantallas pequeñas), el punto no se quita y el popup no se cierra.
  removeOutsideVisibleBounds: false
});

function circleStyle() {
  return { radius: 6, fillColor: '#00a651', color: '#003d6b',
           weight: 1.5, opacity: 1, fillOpacity: .85 };
}

// Conversión WGS84 → UTM zona 17S (Ecuador)
function wgs84ToUtm17S(lng, lat) {
  const a = 6378137, f = 1/298.257223563;
  const b = a*(1-f), e2 = 1-(b*b)/(a*a), e = Math.sqrt(e2);
  const k0 = 0.9996, lon0 = -81 * Math.PI/180; // zona 17, meridiano central
  const phi = lat * Math.PI/180;
  const lam = lng * Math.PI/180;
  const N = a / Math.sqrt(1 - e2*Math.sin(phi)**2);
  const T = Math.tan(phi)**2;
  const C = (e2/(1-e2)) * Math.cos(phi)**2;
  const A = Math.cos(phi)*(lam - lon0);
  const e4 = e2*e2, e6 = e4*e2;
  const M = a*((1 - e2/4 - 3*e4/64 - 5*e6/256)*phi
    - (3*e2/8 + 3*e4/32 + 45*e6/1024)*Math.sin(2*phi)
    + (15*e4/256 + 45*e6/1024)*Math.sin(4*phi)
    - (35*e6/3072)*Math.sin(6*phi));
  const x = k0*N*(A + (1-T+C)*A**3/6 + (5-18*T+T**2+72*C-58*(e2/(1-e2)))*A**5/120) + 500000;
  const y0 = lat < 0 ? 10000000 : 0;
  const y = k0*(M + N*Math.tan(phi)*(A**2/2 + (5-T+9*C+4*C**2)*A**4/24
    + (61-58*T+T**2+600*C-330*(e2/(1-e2)))*A**6/720)) + y0;
  return { x: Math.round(x), y: Math.round(y) };
}

// Orden y etiquetas del popup de proyectos
const POPUP_ORDER = [
  { key: 'codigo',      label: 'Código'         },
  { key: 'servicio',    label: 'Servicio'        },
  { key: 'pot_inst',    label: 'Pot. Instalada'  },
  { key: 'cod_trafo',   label: 'Cód. Transformador' },
  { key: 'serie',       label: 'N° Serie Transf.' },
  { key: 'codi_sub',    label: 'Subestación'     },
  { key: 'nom_alim',    label: 'Alimentador'     },
  { key: 'parroquia',   label: 'Parroquia'       },
  { key: 'canton',      label: 'Cantón'          },
  { key: 'provincia',   label: 'Provincia'       },
  { key: 'fiscalizador',label: 'Fiscalizador'    },
  { key: 'proyectista', label: 'Proyectista'     },
];

function buildPopup(props, coords) {
  const title = props.nombre ? `<div class="pup-title">${escHtml(props.nombre)}</div>` : '';
  const rows = POPUP_ORDER
    .filter(({key}) => props[key] != null && props[key] !== '')
    .map(({key, label}) => {
      let val = props[key];
      if (key === 'pot_inst') val = `${val} kVA`;
      return `<tr><td>${label}</td><td>${escHtml(val)}</td></tr>`;
    }).join('');
  let utmRow = '';
  if (coords) {
    const utm = wgs84ToUtm17S(coords[0], coords[1]);
    utmRow = `<tr><td>UTM Este</td><td>${utm.x.toLocaleString()}</td></tr>
              <tr><td>UTM Norte</td><td>${utm.y.toLocaleString()}</td></tr>
              <tr><td>Zona</td><td>17S</td></tr>`;
  }
  // Botones Editar/Eliminar: solo aparecen con una sesión de administrador (js/admin.js)
  const adm = (typeof adminPopupHtml === 'function') ? adminPopupHtml(props.id_pro) : '';
  return `${title}<div class="pup-scroll">
    <table class="pup-table">${rows}${utmRow}</table></div>${adm}`;
}

// ── Screen switcher ──────────────────────────────────────────
function showScreen(name) {
  currentScreen = name;
  document.querySelectorAll('.nav-tab[data-screen]').forEach(t => {
    t.classList.toggle('active', t.dataset.screen === name);
  });
  const mapEl  = document.getElementById('screen-map');
  const dashEl = document.getElementById('screen-dashboard');
  const mapDiv = document.getElementById('map');
  if (name === 'map') {
    dashEl.style.display = 'none';
    mapEl.classList.add('active');
    mapDiv.style.display = 'block';
    map.invalidateSize();
  } else {
    mapEl.classList.remove('active');
    mapDiv.style.display = 'none';
    dashEl.style.display = 'block';
    toggleTabla(false); // la tabla vive sobre el mapa
  }
  // hide search dropdown on switch
  closeDrop();
}

// ── Search ───────────────────────────────────────────────────
let searchResults = [];
let selIdx = -1;

function onSearch(q) {
  q = q.trim();
  const drop = document.getElementById('search-dropdown');
  if (q.length < 2 || allRows.length === 0) { drop.style.display = 'none'; return; }

  const lq = q.toLowerCase().replace(/\s+/g, ' ');
  searchResults = allRows.filter(r => {
    const cod  = String(r.codigo  || '').toLowerCase().trim();
    const nom  = String(r.nombre  || '').toLowerCase().trim();
    const srv  = String(r.servicio|| '').toLowerCase().trim();
    const prop = String(r.propietario||'').toLowerCase().trim();
    const ser  = String(r.serie       ||'').toLowerCase().trim();
    const id   = String(r.id_pro  || '');
    return cod.includes(lq) || nom.includes(lq) ||
           srv.includes(lq) || prop.includes(lq) || ser.includes(lq) || id === lq;
  })
  // primero los que coinciden por código exacto al inicio
  .sort((a, b) => {
    const ac = String(a.codigo||'').toLowerCase().startsWith(lq) ? 0 : 1;
    const bc = String(b.codigo||'').toLowerCase().startsWith(lq) ? 0 : 1;
    return ac - bc;
  })
  .slice(0, 15);

  selIdx = -1;
  if (searchResults.length === 0) {
    drop.innerHTML = '<div class="sd-empty">Sin resultados para <strong>' + escHtml(q) + '</strong></div>';
  } else {
    drop.innerHTML = searchResults.map((r, i) => {
      const sinCoord = !r.geom || !r.geom.coordinates;
      return `
      <div class="sd-item" data-idx="${i}" onclick="selectResult(${i})"
           style="${sinCoord ? 'opacity:.6' : ''}">
        <div class="sd-name">${escHtml(r.codigo ?? '—')} &nbsp;<span style="font-weight:400;color:#555">${escHtml(r.nombre)}</span></div>
        <div class="sd-meta">${escHtml(r.servicio)}${r.cod_trafo ? ' · T: ' + escHtml(r.cod_trafo) : ''}${r.serie ? ' · S/N: ' + escHtml(r.serie) : ''}${r.pot_inst != null ? ' · ' + escHtml(r.pot_inst) + ' kVA' : ''}${r.codi_alim ? ' · ' + escHtml(r.codi_alim) : ''}${sinCoord ? ' · <em>sin coords</em>' : ''}</div>
      </div>`;
    }).join('');
  }
  drop.style.display = 'block';
}

function selectResult(i) {
  const r = searchResults[i];
  if (!r) return;
  closeDrop();
  document.getElementById('search-input').value = r.codigo || r.nombre || '';
  ubicarProyecto(r);
}

// Centra el mapa en un proyecto y abre su popup
function ubicarProyecto(r) {
  if (currentScreen !== 'map') showScreen('map');

  if (!r.geom || !r.geom.coordinates) {
    const toast = document.getElementById('err-toast');
    toast.style.background = '#e67e22';
    toast.textContent = `"${r.codigo || r.nombre}" no tiene coordenadas registradas`;
    toast.style.display = 'block';
    setTimeout(() => { toast.style.display = 'none'; toast.style.background = ''; }, 3500);
    return;
  }

  const latlng = L.latLng(r.geom.coordinates[1], r.geom.coordinates[0]);
  const lyr = markerIndex[r.id_pro];
  if (lyr) {
    // zoomToShowLayer acerca o despliega el grupo hasta que el punto sea visible.
    // Si ya está en zoom 16 o más, solo se centra (sin cambiar zoom) para no
    // volver a agrupar los puntos superpuestos que el grupo acaba de desplegar.
    cluster.zoomToShowLayer(lyr, () => {
      if (map.getZoom() < 16) map.setView(lyr.getLatLng(), 16, { animate: false });
      else map.panTo(lyr.getLatLng(), { animate: false });
      lyr.openPopup();
    });
  } else {
    map.setView(latlng, 16);
  }
}

function searchKeydown(e) {
  const drop = document.getElementById('search-dropdown');
  const items = drop.querySelectorAll('.sd-item');
  if (e.key === 'ArrowDown') {
    selIdx = Math.min(selIdx + 1, items.length - 1);
    highlightDrop(items);
  } else if (e.key === 'ArrowUp') {
    selIdx = Math.max(selIdx - 1, 0);
    highlightDrop(items);
  } else if (e.key === 'Enter' && selIdx >= 0) {
    selectResult(selIdx);
  } else if (e.key === 'Escape') {
    closeDrop();
  }
}

function highlightDrop(items) {
  items.forEach((el, i) => el.style.background = i === selIdx ? '#e8f0ff' : '');
  if (items[selIdx]) items[selIdx].scrollIntoView({ block: 'nearest' });
}

// ── Tabla de atributos ───────────────────────────────────────
const TABLA_COLS = [
  { key: 'codigo',       label: 'Código'        },
  { key: 'nombre',       label: 'Nombre'        },
  { key: 'servicio',     label: 'Servicio'      },
  { key: 'cod_trafo',    label: 'Cód. Transf.'  },
  { key: 'serie',        label: 'N° Serie'      },
  { key: 'pot_inst',     label: 'Pot. (kVA)', num: true },
  { key: 'codi_sub',     label: 'Subestación'   },
  { key: 'codi_alim',    label: 'Cód. Alim.'    },
  { key: 'nom_alim',     label: 'Alimentador'   },
  { key: 'propietario',  label: 'Propietario'   },
  { key: 'fiscalizador', label: 'Fiscalizador'  },
  { key: 'proyectista',  label: 'Proyectista'   },
  { key: 'fecha_r',      label: 'Fecha'         },
  { key: 'provincia',    label: 'Provincia'     },
  { key: 'canton',       label: 'Cantón'        },
  { key: 'parroquia',    label: 'Parroquia'     },
];
// Proyecto incompleto = le falta provincia, cantón o parroquia
const TABLA_GEO = ['provincia', 'canton', 'parroquia'];
const esIncompleto = r => TABLA_GEO.some(k => r[k] == null || String(r[k]).trim() === '');
let tablaAbierta = false;
let tablaFiltrada = [];
let tablaOrden = { key: null, dir: 1 };
let tablaSelId = null;
let tablaTimer = null;
// Posición del panel: 'izq' (mitad izquierda) o 'abajo'. Se recuerda en el navegador.
let tablaPos = 'izq';
try { tablaPos = localStorage.getItem('sigeor_tabla_pos') || 'izq'; } catch (e) {}
aplicarPosTabla();

function aplicarPosTabla() {
  document.body.classList.toggle('tabla-izq', tablaPos === 'izq');
  document.getElementById('btn-tabla-pos').textContent =
    tablaPos === 'izq' ? '⬇ Mostrar abajo' : '⬅ Mostrar a la izquierda';
}

// ── Redimensionar / minimizar la tabla arrastrando su borde ──
let apSize = { h: null, w: null, min: false };
try { apSize = Object.assign(apSize, JSON.parse(localStorage.getItem('sigeor_tabla_size') || '{}')); } catch (e) {}
function aplicarTamTabla() {
  const r = document.documentElement.style;
  if (apSize.h) r.setProperty('--ap-h', apSize.h + 'px'); else r.removeProperty('--ap-h');
  if (apSize.w) r.setProperty('--ap-w', apSize.w + 'px'); else r.removeProperty('--ap-w');
  document.body.classList.toggle('ap-min', !!apSize.min);
}
function guardarTamTabla() { try { localStorage.setItem('sigeor_tabla_size', JSON.stringify(apSize)); } catch (e) {} }
function refrescarMapaTabla() { map.invalidateSize(); }
(function () {
  const asa = document.getElementById('ap-resize');
  let arrastrando = false;
  asa.addEventListener('pointerdown', e => {
    arrastrando = true; asa.setPointerCapture(e.pointerId);
    document.body.classList.add('ap-dragging'); e.preventDefault();
  });
  asa.addEventListener('pointermove', e => {
    if (!arrastrando) return;
    const izq = document.body.classList.contains('tabla-izq') && window.innerWidth > 800;
    if (izq) {
      const w = e.clientX;
      if (w < 110) apSize.min = true;
      else { apSize.min = false; apSize.w = Math.min(w, window.innerWidth - 120); }
    } else {
      const hgt = window.innerHeight - e.clientY;
      if (hgt < 90) apSize.min = true;
      else { apSize.min = false; apSize.h = Math.min(hgt, window.innerHeight - 110); }
    }
    aplicarTamTabla(); refrescarMapaTabla();
  });
  const fin = () => {
    if (!arrastrando) return;
    arrastrando = false; document.body.classList.remove('ap-dragging');
    guardarTamTabla(); setTimeout(refrescarMapaTabla, 50);
  };
  asa.addEventListener('pointerup', fin); asa.addEventListener('pointercancel', fin);
  asa.addEventListener('dblclick', () => {
    apSize.min = !apSize.min; aplicarTamTabla(); guardarTamTabla(); setTimeout(refrescarMapaTabla, 50);
  });
})();
apSize.min = false;   // siempre abre desplegada; el tamaño elegido sí se recuerda
aplicarTamTabla();

function cambiarPosTabla() {
  tablaPos = tablaPos === 'izq' ? 'abajo' : 'izq';
  apSize.min = false; aplicarTamTabla();
  try { localStorage.setItem('sigeor_tabla_pos', tablaPos); } catch (e) {}
  aplicarPosTabla();
  setTimeout(() => map.invalidateSize(), 50);
}

function escHtml(v) {
  return String(v ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function toggleTabla(abrir) {
  abrir = (abrir === undefined) ? !tablaAbierta : abrir;
  if (abrir && currentScreen !== 'map') showScreen('map');
  tablaAbierta = abrir;
  document.body.classList.toggle('tabla-abierta', abrir);
  document.getElementById('btn-tabla').classList.toggle('active', abrir);
  if (abrir) {
    if (!document.querySelector('#ap-table thead tr')) construirCabeceraTabla();
    renderTabla();
  }
  setTimeout(() => map.invalidateSize(), 50);
}

function construirCabeceraTabla() {
  const thead = document.querySelector('#ap-table thead');
  thead.innerHTML =
    '<tr>' + TABLA_COLS.map(c =>
      `<th data-key="${c.key}" onclick="ordenarTabla('${c.key}')" title="Ordenar">${c.label} <span class="ap-sort"></span></th>`
    ).join('') + '</tr>' +
    '<tr class="ap-col-filters">' + TABLA_COLS.map(c =>
      `<th><input type="text" data-key="${c.key}" placeholder="Filtrar…" oninput="onTablaFilter()"></th>`
    ).join('') + '</tr>';
}

function onTablaFilter() {
  clearTimeout(tablaTimer);
  tablaTimer = setTimeout(renderTabla, 150);
}

function limpiarFiltrosTabla() {
  document.getElementById('ap-filter').value = '';
  const inc = document.getElementById('ap-incompletos'); if (inc) inc.checked = false;
  document.querySelectorAll('.ap-col-filters input').forEach(i => i.value = '');
  renderTabla();
}

function ordenarTabla(key) {
  tablaOrden = (tablaOrden.key === key) ? { key, dir: -tablaOrden.dir } : { key, dir: 1 };
  renderTabla();
}

function renderTabla() {
  const norm = v => String(v ?? '').toLowerCase().trim();
  const global = norm(document.getElementById('ap-filter').value);
  const colF = [...document.querySelectorAll('.ap-col-filters input')]
    .map(i => ({ key: i.dataset.key, q: norm(i.value) }))
    .filter(f => f.q);

  const soloInc = document.getElementById('ap-incompletos').checked;
  document.getElementById('ap-inc-n').textContent = allRows.filter(esIncompleto).length.toLocaleString();
  tablaFiltrada = allRows.filter(r =>
    (!soloInc || esIncompleto(r)) &&
    (!global || TABLA_COLS.some(c => norm(r[c.key]).includes(global))) &&
    colF.every(f => norm(r[f.key]).includes(f.q))
  );

  if (tablaOrden.key) {
    const { key, dir } = tablaOrden;
    const num = TABLA_COLS.find(c => c.key === key)?.num;
    tablaFiltrada.sort((a, b) => {
      const va = a[key], vb = b[key];
      if (va == null || va === '') return 1;
      if (vb == null || vb === '') return -1;
      if (num || (typeof va === 'number' && typeof vb === 'number')) return (va - vb) * dir;
      return String(va).localeCompare(String(vb), 'es', { numeric: true }) * dir;
    });
  }
  document.querySelectorAll('#ap-table th[data-key] .ap-sort').forEach(s => {
    const k = s.parentElement.dataset.key;
    s.textContent = tablaOrden.key === k ? (tablaOrden.dir > 0 ? '▲' : '▼') : '';
  });

  document.getElementById('ap-count').textContent =
    `${tablaFiltrada.length.toLocaleString()} de ${allRows.length.toLocaleString()}`;

  const tbody = document.querySelector('#ap-table tbody');
  if (tablaFiltrada.length === 0) {
    tbody.innerHTML = `<tr><td colspan="${TABLA_COLS.length}" class="ap-empty">Sin resultados</td></tr>`;
    return;
  }
  tbody.innerHTML = tablaFiltrada.map((r, i) => {
    const sinCoord = !r.geom || !r.geom.coordinates;
    const cls = [sinCoord ? 'ap-nocoord' : '', r.id_pro === tablaSelId ? 'ap-sel' : ''].join(' ').trim();
    return `<tr data-i="${i}" class="${cls}" title="${sinCoord ? 'Sin coordenadas' : 'Ubicar en el mapa'}">` +
      TABLA_COLS.map(c => {
        const vacio = TABLA_GEO.includes(c.key) && (r[c.key] == null || String(r[c.key]).trim() === '');
        return `<td${vacio ? ' class="ap-vacio" title="Sin dato"' : ''}>${escHtml(r[c.key])}</td>`;
      }).join('') + '</tr>';
  }).join('');
}

document.querySelector('#ap-table tbody').addEventListener('click', e => {
  const tr = e.target.closest('tr[data-i]');
  if (!tr) return;
  const r = tablaFiltrada[+tr.dataset.i];
  if (!r) return;
  tablaSelId = r.id_pro;
  document.querySelectorAll('#ap-table tbody tr.ap-sel').forEach(x => x.classList.remove('ap-sel'));
  tr.classList.add('ap-sel');
  ubicarProyecto(r);
});

function closeDrop() {
  document.getElementById('search-dropdown').style.display = 'none';
}
document.addEventListener('click', e => {
  if (!document.getElementById('search-wrap').contains(e.target)) closeDrop();
});

// ── Dashboard builder ────────────────────────────────────────
let chartsBuilt = false;
let alimentadoresLookup = {}; // cod_alim → nombre completo
let allRowsForDash = null;    // proyectos en espera si lookup aún no llegó
let alimLookupDone = false;   // true cuando la consulta de alimentadores terminó (con o sin datos)

// Construye el dashboard solo cuando ambas consultas terminaron
function tryBuildDashboard() {
  if (alimLookupDone && allRowsForDash) buildDashboard(allRowsForDash);
}

// Fetch tabla alimentadores para lookup de nombres
fetchAllPages('alimentadores', 'cod_alim,alimentador', 'cod_alim')
  .then(data => {
    data.forEach(r => { if (r.cod_alim) alimentadoresLookup[r.cod_alim.trim()] = r.alimentador || r.cod_alim; });
  })
  .catch(e => console.warn('alimentadores no cargó:', e))
  .finally(() => { alimLookupDone = true; tryBuildDashboard(); });

function nombreAlim(r) {
  const cod = (r.codi_alim || '').trim();
  if (alimentadoresLookup[cod]) return alimentadoresLookup[cod];
  return r.nom_alim ? `${cod} · ${r.nom_alim}` : (cod || '');
}

const DASH_CHARTS = ['chart-servicio', 'chart-anio', 'chart-proyectista', 'chart-subestacion'];

function buildDashboard(rows, force) {
  if (chartsBuilt && !force) return;
  chartsBuilt = true;
  // Al reconstruir (tras crear, editar o eliminar) se destruyen los gráficos anteriores
  DASH_CHARTS.forEach(id => { const c = Chart.getChart(id); if (c) c.destroy(); });

  const servicios    = groupBy(rows, 'servicio');
  const proyectistas = groupBy(rows, 'proyectista');
  const subestaciones= groupBy(rows, 'codi_sub');
  const alimentadores= groupBy(rows, r => nombreAlim(r));
  const anios        = groupBy(rows, r => {
    if (!r.fecha_r) return '';
    // formato D/M/YYYY o DD/MM/YYYY → tomar últimos 4 caracteres
    const parts = r.fecha_r.trim().split('/');
    if (parts.length === 3 && parts[2].length === 4) return parts[2];
    // fallback: intentar slice(0,4) para formato YYYY-MM-DD
    return r.fecha_r.slice(0,4);
  });
  const sinGeo       = rows.filter(r => !r.geom || !r.geom.coordinates).length;

  // ── KPIs ────────────────────────────────────────────────────
  const kpis = [
    { label: 'Total proyectos',    val: rows.length.toLocaleString(),              sub: 'en la base',           color: '#00a651' },
    { label: 'Proyectistas',       val: Object.keys(proyectistas).length,          sub: 'profesionales únicos', color: '#003d6b' },
    { label: 'Subestaciones',      val: Object.keys(subestaciones).filter(Boolean).length, sub: 'con proyectos', color: '#0077c8' },
    { label: 'Alimentadores',      val: Object.keys(alimentadores).filter(Boolean).length, sub: 'con proyectos', color: '#e67e22' },
    { label: 'Servicios únicos',   val: Object.keys(servicios).length,             sub: 'tipos de servicio',    color: '#8e44ad' },
    { label: 'Con georreferencia', val: (rows.length - sinGeo).toLocaleString(),   sub: `${sinGeo} sin coords`, color: '#27ae60' },
  ];
  document.getElementById('kpi-row').innerHTML = kpis.map(k => `
    <div class="kpi-card" style="border-left-color:${k.color}">
      <div class="kpi-label">${k.label}</div>
      <div class="kpi-val">${k.val}</div>
      <div class="kpi-sub">${k.sub}</div>
    </div>`).join('');

  // ── Chart: por servicio ──────────────────────────────────────
  const srvSorted = Object.entries(servicios).sort((a,b) => b[1]-a[1]).slice(0,12);
  new Chart(document.getElementById('chart-servicio'), {
    type: 'bar',
    data: {
      labels: srvSorted.map(([k]) => k || 'Sin servicio'),
      datasets: [{ label: 'Proyectos', data: srvSorted.map(([,v]) => v),
        backgroundColor: '#00a651', borderRadius: 4 }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: { x: { ticks: { font: { size: 10 }, maxRotation: 45 } },
                y: { beginAtZero: true, ticks: { precision: 0 } } }
    }
  });

  // ── Chart: por año ───────────────────────────────────────────
  const anioSorted = Object.entries(anios)
    .filter(([k]) => /^\d{4}$/.test(k))
    .sort(([a],[b]) => a.localeCompare(b));
  new Chart(document.getElementById('chart-anio'), {
    type: 'line',
    data: {
      labels: anioSorted.map(([k]) => k),
      datasets: [{
        label: 'Proyectos', data: anioSorted.map(([,v]) => v),
        borderColor: '#003d6b', backgroundColor: 'rgba(0,61,107,.12)',
        fill: true, tension: 0.3, pointRadius: 4, pointBackgroundColor: '#003d6b'
      }]
    },
    options: {
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: { y: { beginAtZero: true, ticks: { precision: 0 } } }
    }
  });

  // ── Chart: Top 10 Proyectistas (horizontal bar) ──────────────
  const proySorted = Object.entries(proyectistas)
    .filter(([k]) => k)
    .sort((a,b) => b[1]-a[1]).slice(0,10);
  new Chart(document.getElementById('chart-proyectista'), {
    type: 'bar',
    data: {
      labels: proySorted.map(([k]) => k),
      datasets: [{ label: 'Proyectos', data: proySorted.map(([,v]) => v),
        backgroundColor: '#0077c8', borderRadius: 4 }]
    },
    options: {
      indexAxis: 'y',
      responsive: true, maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { beginAtZero: true, ticks: { precision: 0 } },
        y: { ticks: { font: { size: 10 } } }
      }
    }
  });

  // ── Chart: Top 10 Subestaciones (horizontal bar) ─────────────
  const subSorted = Object.entries(subestaciones)
    .filter(([k]) => k)
    .sort((a,b) => b[1]-a[1]).slice(0,10);
  if (subSorted.length > 0) {
    new Chart(document.getElementById('chart-subestacion'), {
      type: 'bar',
      data: {
        labels: subSorted.map(([k]) => k),
        datasets: [{ label: 'Proyectos', data: subSorted.map(([,v]) => v),
          backgroundColor: '#e67e22', borderRadius: 4 }]
      },
      options: {
        indexAxis: 'y',
        responsive: true, maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: { beginAtZero: true, ticks: { precision: 0 } },
          y: { ticks: { font: { size: 10 } } }
        }
      }
    });
  } else {
    document.getElementById('chart-subestacion').closest('.chart-card')
      .querySelector('.chart-title').insertAdjacentHTML('afterend',
        '<p style="color:#999;font-size:12px;margin-top:8px;">Campo "subestacion" no encontrado en los datos.</p>');
  }

  // ── Table: Top 20 Alimentadores ──────────────────────────────
  const alimSorted = Object.entries(alimentadores)
    .filter(([k]) => k)
    .sort((a,b) => b[1]-a[1]).slice(0,20);
  const maxA = alimSorted[0]?.[1] || 1;
  if (alimSorted.length > 0) {
    document.querySelector('#tbl-alimentador tbody').innerHTML =
      alimSorted.map(([k,v],i) => `<tr>
        <td>${i+1}</td>
        <td><span class="bar-mini" style="width:${Math.round(v/maxA*100)}px"></span>${escHtml(k)}</td>
        <td>${v}</td>
      </tr>`).join('');
  } else {
    document.querySelector('#tbl-alimentador tbody').innerHTML =
      '<tr><td colspan="3" style="text-align:center;color:#999;padding:14px">Campo "alimentador" no encontrado en los datos.</td></tr>';
  }

  // ── Table: Top 15 Fiscalizadores ─────────────────────────────
  const fiscSorted = Object.entries(groupBy(rows,'fiscalizador'))
    .filter(([k]) => k).sort((a,b) => b[1]-a[1]).slice(0,15);
  const maxF = fiscSorted[0]?.[1] || 1;
  document.querySelector('#tbl-fiscalizador tbody').innerHTML =
    fiscSorted.map(([k,v],i) => `<tr>
      <td>${i+1}</td>
      <td><span class="bar-mini" style="width:${Math.round(v/maxF*100)}px"></span>${escHtml(k || '(sin dato)')}</td>
      <td>${v}</td>
    </tr>`).join('');
}

function groupBy(rows, keyFn) {
  const out = {};
  rows.forEach(r => {
    const k = typeof keyFn === 'function' ? keyFn(r) : (r[keyFn] || '');
    out[k] = (out[k] || 0) + 1;
  });
  return out;
}

// ── Fetch & render ───────────────────────────────────────────
const CAMPOS_BASE = 'id_pro,geom,codigo,nombre,servicio,propietario,fiscalizador,proyectista,fecha_r,codi_alim,nom_alim,codi_sub';

function fetchProyectos(campos) {
  return fetchAllPages('proyectos', campos, 'id_pro').catch(err => {
    // Si falla con los campos opcionales, reintenta sin ellos
    if (campos !== CAMPOS_BASE) {
      console.warn(`Campos opcionales no disponibles (${err.message}), reintentando sin cod_trafo/serie/pot_inst`);
      return fetchProyectos(CAMPOS_BASE);
    }
    throw err;
  });
}

// Dibuja (o vuelve a dibujar) los proyectos en el mapa, la tabla y el dashboard.
function renderProyectos(rows, { ajustarVista = false } = {}) {
  allRows = rows;

  const el = document.getElementById('count');
  el.textContent = `${rows.length.toLocaleString()} proyectos`;
  el.style.display = 'block';

  cluster.clearLayers();
  markerIndex = {};

  // Build GeoJSON sin crs
  const geojson = {
    type: 'FeatureCollection',
    features: rows
      .filter(r => r.geom && r.geom.coordinates)
      .map(r => ({
        type: 'Feature',
        geometry: { type: r.geom.type, coordinates: r.geom.coordinates },
        properties: Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'geom'))
      }))
  };

  const layer = L.geoJSON(geojson, {
    pointToLayer: (f, ll) => {
      const m = L.circleMarker(ll, circleStyle());
      markerIndex[f.properties.id_pro] = m;
      return m;
    },
    onEachFeature: (f, lyr) => {
      // El contenido se arma al abrir el popup, así refleja si hay sesión de administrador
      if (f.properties) lyr.bindPopup(() => buildPopup(f.properties, f.geometry && f.geometry.coordinates), { maxWidth: 300 });
    }
  });

  cluster.addLayer(layer);
  if (!map.hasLayer(cluster)) map.addLayer(cluster);
  if (ajustarVista && rows.length > 0) map.fitBounds(cluster.getBounds(), { padding: [40, 40] });

  if (tablaAbierta) renderTabla();

  // Dashboard: se construye cuando llegaron proyectos y alimentadores; si ya existe, se reconstruye
  allRowsForDash = rows;
  if (chartsBuilt) buildDashboard(rows, true); else tryBuildDashboard();
}

// Sincroniza en memoria un cambio hecho desde Administración y redibuja todo
function actualizarProyectosLocal({ upsert, eliminarId } = {}) {
  let rows = allRows.slice();
  if (eliminarId != null) rows = rows.filter(r => r.id_pro !== eliminarId);
  if (upsert) {
    const i = rows.findIndex(r => r.id_pro === upsert.id_pro);
    if (i >= 0) rows[i] = upsert; else rows.push(upsert);
    rows.sort((a, b) => a.id_pro - b.id_pro);
  }
  renderProyectos(rows);
}

fetchProyectos(CAMPOS)
.then(rows => {
  document.getElementById('loader').style.display = 'none';
  renderProyectos(rows, { ajustarVista: true });
})
.catch(err => {
  document.getElementById('loader').style.display = 'none';
  const toast = document.getElementById('err-toast');
  toast.textContent = `Error: ${err.message}`;
  toast.style.display = 'block';
  console.error(err);
});
