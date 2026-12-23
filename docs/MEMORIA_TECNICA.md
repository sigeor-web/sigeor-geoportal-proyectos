# Memoria técnica – Geoportal de Proyectos Eléctricos Particulares (SIGEOR)

CNEL EP – Unidad de Negocio El Oro · Área SIG
Documento de respaldo para reconstruir el sistema si se pierde información. Actualizado: 23-dic-2026.

> Este documento **no contiene contraseñas ni claves privadas**. La clave pública (`sb_publishable_…`) ya está en `js/app.js`. Las contraseñas de usuarios viven solo en Supabase Auth.

---

## 1. Resumen y arquitectura

Visor web estático (sin servidor propio) para consultar, ubicar y administrar los proyectos eléctricos particulares.

| Capa | Servicio | Detalle |
|---|---|---|
| Código | GitHub | `sigeor-web/sigeor-geoportal-proyectos`, rama `main` |
| Publicación | **Cloudflare Workers (static assets)** | https://sigeor-geoportal-proyectos.sigeor2025.workers.dev/ — despliega solo al unir a `main` |
| Respaldo de publicación | GitHub Pages | (no usable en el trabajo: GitHub bloqueado) |
| Datos | **Supabase** (Postgres + PostGIS + Auth) | proyecto `sigeor`, ref `vkegcorcdiuujtwwlrqd`, URL `https://vkegcorcdiuujtwwlrqd.supabase.co` |
| Mantenimiento | GitHub Actions | `.github/workflows/keepalive.yml`: consulta cada 5 días para que Supabase no se pause |

Frontend: HTML + CSS + JS clásico (sin build). Librerías por CDN: Leaflet 1.9.4, Leaflet.markercluster, Chart.js.

Flujo: el navegador lee con la clave pública (`anon`) por la API REST de Supabase; las escrituras usan el **token JWT del administrador** que inicia sesión. La seguridad está en **RLS de la base**, no en el botón oculto.

## 2. Estructura del repositorio

```
index.html          Estructura, modales de Administración, memorando, tabla de atributos
css/estilos.css     Estilos (panel izquierdo, pin con destello, tabla redimensionable, memorando)
js/app.js           Mapa, capas, buscador, dashboard, tabla de atributos (≈830 líneas)
js/admin.js         Login, CRUD, coordenadas, duplicados, parroquia, memorando (≈1110 líneas)
img/                Logos para el memorando (República del Ecuador, pie CNEL EP, El nuevo Ecuador)
docs/               Esta memoria
.github/workflows/keepalive.yml
```

`app.js` y `admin.js` son scripts clásicos que comparten el ámbito global (`admin.js` usa `escHtml`, `wgs84ToUtm17S`, `map`, `SUPABASE_URL`, `ANON_KEY` de `app.js`). Orden de carga: `app.js` y luego `admin.js`.

## 3. Base de datos (Supabase)

### 3.1 Tablas usadas por el geoportal
- `proyectos` (~954 filas, RLS activa): `id_pro` (identity GENERATED ALWAYS), `geom` (punto 4326), `codigo`, `servicio`, `nombre`, `propietario`, `fiscalizador`, `proyectista`, `fecha_r`, `fecha_i`, `coord_x`, `coord_y` (UTM 17S), `lon`, `lat`, `pot_inst` (kVA), `cod_trafo`, `serie`, `marca`, `reporte`, `cantidad`, `observaciones`, `codi_alim`, `codi_sub`, `nom_alim`, `trafo_duplicado`, `codigo_ref`, `prov`/`cant`/`parr` (códigos DPA), y **`provincia`, `canton`, `parroquia` (nombres, texto)**.
- `alimentadores` (~87, RLS): catálogo para autocompletar `codi_alim`, `codi_sub`, `nom_alim`.
- `area_Eor` (1, RLS): polígono del área de concesión.
- `LimiteParroquialEor` (~101, RLS): parroquias (`nm3`=provincia, `nm4`=cantón, `txt`=parroquia, `fuente`=código DPA, `geom`).
- `administradores` (`user_id uuid`, `creado_en`): quién puede escribir.
- `respaldo_parroquia_20261222` (596 filas): respaldo privado previo al llenado automático de parroquias.
- Otras tablas del proyecto (red, maniobras, equipos) existen pero no las usa este geoportal.

### 3.2 Funciones y vista (SQL)
```sql
create or replace function public.es_admin() returns boolean
language sql stable set search_path to 'public' as $$
  select exists (select 1 from public.administradores where user_id = (select auth.uid()));
$$;

create or replace function public.parroquia_en_punto(lng double precision, lat double precision)
returns table(provincia text, canton text, parroquia text, codigo_dpa text)
language sql stable set search_path to 'public' as $$
  select l.nm3::text, l.nm4::text, l.txt::text, l.fuente::text
  from public."LimiteParroquialEor" l
  where st_intersects(l.geom, st_setsrid(st_makepoint(lng, lat), 4326))
  order by l.id limit 1;
$$;
grant execute on function public.parroquia_en_punto(double precision,double precision) to anon, authenticated;

create view public.limite_parroquial_web with (security_invoker = true) as
select id, nm3 as provincia, nm4 as canton, txt as parroquia, fuente as codigo_dpa,
       (st_asgeojson(st_simplifypreservetopology(geom, 0.0003), 5))::jsonb as geom
from "LimiteParroquialEor";
grant select on public.limite_parroquial_web to anon, authenticated;
```

### 3.3 Políticas RLS (estado actual)
| Tabla | Política | Operación | Quién |
|---|---|---|---|
| `proyectos` | `lectura_publica` | SELECT | público (`true`) |
| `proyectos` | `admin_inserta_proyectos` | INSERT | `authenticated` con `es_admin()` |
| `proyectos` | `admin_actualiza_proyectos` | UPDATE | `authenticated` con `es_admin()` (using y check) |
| `proyectos` | `admin_elimina_proyectos` | DELETE | `authenticated` con `es_admin()` |
| `LimiteParroquialEor` | `lectura_publica` | SELECT | público |
| `administradores` | `admin_ve_su_registro` | SELECT | `authenticated`, `user_id = auth.uid()` |

Privilegios: a `anon` se le quitaron INSERT/UPDATE/DELETE sobre `proyectos`. `authenticated` los conserva y **solo pasan si `es_admin()`**. (Nota: `anon` conserva TRUNCATE por defecto de Supabase; PostgREST no lo expone, pero puede revocarse: `revoke truncate on public.proyectos from anon, authenticated;`.)

### 3.4 Migraciones aplicadas por este trabajo
`admin_crud_proyectos` (18-dic) · `limite_parroquial_lectura_publica` (21-dic) · `proyectos_provincia_parroquia` (22-dic: columnas `provincia`/`parroquia`, función `parroquia_en_punto`, respaldo y llenado de 596 proyectos; 358 quedaron sin parroquia por revisar a mano: 4 sin geometría, 1 fuera de toda parroquia, el resto dudosos).

### 3.5 Autenticación y administradores
- Registro público **desactivado** (Authentication → Sign In / Providers → "Allow new users to sign up" = OFF). Los usuarios se crean a mano (Authentication → Users → Add user, con "Auto confirm").
- Para dar o quitar permiso de administrador (el correo del administrador actual está en la lista de `administradores`):
```sql
insert into public.administradores (user_id)
select id from auth.users where email = 'CORREO@dominio.com';

delete from public.administradores
where user_id = (select id from auth.users where email = 'CORREO@dominio.com');
```
- Una cuenta usada por otra aplicación **no es administradora** de este geoportal y no se modificó su clave.
- Recomendado: activar "Leaked password protection" en Supabase Auth.

## 4. Funcionalidades implementadas (PR #7 a #13)

| PR | Función | Dónde está |
|---|---|---|
| #7 | Botón **Administración**, login con Supabase Auth, CRUD de `proyectos` con RLS | `admin.js` (`adminEnviarLogin`, `adminGuardar`, `adminEditar`, `adminEliminarConfirmado`) |
| #8 | **Nuevo por coordenadas**: UTM 17S (EPSG:32717) o lat/lon; ubica el punto y abre el formulario | `adminAbrirCoords`, `adminEnviarCoords`, `utm17SToWgs84` |
| #9 | Formulario en **panel izquierdo**; **pin con destello**; **advertencia de duplicados** de `codigo` y `cod_trafo` | `adminMarcarPunto`, `adminValidarDup`, CSS `.adm-*` |
| #10 | Capa **Límite parroquial** (oculta por defecto, carga al activarla) | `app.js` (vista `limite_parroquial_web`) |
| #11 | Selectores **Provincia/Cantón/Parroquia**, detección por coordenada (RPC `parroquia_en_punto`), filtro **"Sin parroquia / incompletos"** | `adminCargarParroquias`, `adminDetectarDesdeCampos`, `esIncompleto` |
| #12 | **Memorando de ingreso al SIG**: botón "🖨 Memorando" junto a Editar/Eliminar; copiar PARA, ASUNTO y cuerpo para **Quipux**; imprimir/PDF A4 | `adminImprimir`, `adminMemo*`, `adminCopiar` |
| #13 | **Tabla de atributos** redimensionable/minimizable arrastrando el borde | `ap-resize` en `index.html`, bloque "Redimensionar" en `app.js` |

Funciones previas del visor: buscador, dashboard con gráficos, popups con campos del proyecto, conversión UTM, catálogo de alimentadores, gráfico por `fecha_r`, agrupación de puntos.

### Detalles de comportamiento a recordar
- **Nunca enviar `id_pro` en INSERT** (identity GENERATED ALWAYS).
- Un PATCH o DELETE bloqueado por RLS devuelve arreglo vacío, no error: el cliente lo verifica.
- Escrituras: cabeceras `apikey: ANON_KEY` + `Authorization: Bearer <access_token del usuario>`.
- `localStorage`: `sigeor_admin_session` (sesión), `sigeor_tabla_pos`, `sigeor_tabla_size`.
- Al guardar se llenan `provincia/canton/parroquia` (nombres) y `prov/cant/parr` (códigos).
- Z-index: overlays 3000, aviso de error 3200, tabla 1000. `Esc` cierra el modal abierto.

### Memorando (Quipux)
- Tabla: Trámite-Caso=`codigo`, Servicio, Nombre, Capacidad kVA=`pot_inst`, Código CNEL=`cod_trafo`, Serie, Marca, Proyectista, Provincia/Cantón/Parroquia (formato "El Oro"), Coordenadas=`coord_x;coord_y`, Alimentador=`nom_alim`.
- PARA = `fiscalizador` como está en la base. ASUNTO = "Aprobación e ingreso del proyecto eléctrico caso {codigo}".
- El número de memorando lo asigna Quipux: campo opcional, **no se guarda en la base**. El impreso no lleva firma electrónica ni QR.
- Firmante por defecto: constantes `ADMIN_MEMO_FIRMANTE*` en `admin.js`.

## 5. Cómo reconstruir desde cero

1. **Código:** clonar el repo (o restaurar desde cualquier copia local/ZIP).
2. **Supabase:** restaurar tablas desde respaldo; ejecutar el SQL de 3.2 y las políticas de 3.3. Verificar RLS activa en `proyectos` y `LimiteParroquialEor`.
3. **Administrador:** crear el usuario en Authentication → Users y registrarlo con el `insert` de 3.5. Desactivar el registro público.
4. **Claves:** si cambia el proyecto, actualizar `SUPABASE_URL` y `ANON_KEY` en `js/app.js` y en `keepalive.yml`.
5. **Cloudflare:** Workers & Pages → crear aplicación → conectar el repo de GitHub, rama `main`, **sin comando de build**, directorio `/`. Si dice "proyecto desconectado de tu cuenta de Git", reconectar en Configuración → Compilaciones.
6. **Probar localmente:** VS Code con Live Server (o `py -m http.server`); no abrir `index.html` con doble clic.
7. **Pruebas de seguridad mínimas:** sin sesión, `POST/PATCH/DELETE` a `proyectos` debe fallar; con un usuario no listado en `administradores`, también.

## 6. Flujo de trabajo con Git
- Nunca subir directo a `main`: una rama por cambio, Pull Request y unir. Cloudflare despliega al unir.
- Ramas históricas: `admin-crud`, `admin-coordenadas`, `admin-panel-izq`, `capa-limite-parroquial`, `parroquia-auto`, `memorando-quipux`, `tabla-redimensionable`.

## 7. Pendientes y mejoras sugeridas
- Revisar a mano los **358 proyectos sin parroquia** (tabla → "Sin parroquia / incompletos" → doble clic en la fila).
- Probar en Quipux que la tabla pegada conserve los bordes.
- Avisos de seguridad previos de Supabase no resueltos: protección contra contraseñas filtradas desactivada, PostGIS en `public`, funciones `SECURITY DEFINER` ejecutables por `anon`, RLS de `spatial_ref_sys`.
- Respaldo periódico de `proyectos` (GeoPackage desde QGIS o `pg_dump`); el repositorio respalda el código, no los datos.
