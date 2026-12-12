# Auditoría de diseño y funcionamiento — diciembre 2026

Revisión completa de `main` (a0ed7b3) en cuatro áreas: servidor e IA, pipeline de geometría,
visor y UX, y calidad/CI/despliegue. Cada hallazgo se verificó en el código; los marcados
**[R]** se reprodujeron con un script o en la app real.

**Estado general:** la base es sólida. ~700 tests del pipeline en verde (91 % de cobertura),
344 del visor, `tsc`/`eslint`/`ruff`/`mypy` limpios, contenedores endurecidos (no root,
`read_only`, `cap_drop`), sin path traversal ni SSRF, liberación correcta de recursos Three.js y
0 vulnerabilidades npm en producción del visor. Los problemas están en **retención de datos,
robustez ante planos «sucios», concurrencia del servidor, accesibilidad y experiencia de
instalación**.

---

## 1. Prioridad inmediata (pérdida de trabajo o conversión que falla)

| # | Área | Hallazgo | Dónde | Propuesta |
|---|---|---|---|---|
| 1 | Servidor | **Se borran proyectos sin aviso a partir del 11.º** en Docker local e instalador Windows (solo se salvan los del modo compartido). El «más antiguo» se mide por el `mtime` de la carpeta, así que un proyecto en uso diario puede ser el primero en caer. | `server.py:126` (`MAX_JOBS = 10`), `server.py:381-409` | No podar proyectos con plano o revisiones confirmadas; podar solo fallidos/abandonados. `--keep-jobs` configurable, borrado explícito y «fijar proyecto». Sin `--jobs-dir` la ruta por defecto es `/tmp`: usar un directorio de datos. |
| 2 | Geometría | **[R] Huecos que se solapan o tocan el contorno abortan toda la conversión** (`GEOSException`). Muy habitual: dos estancias que comparten muro dentro del contorno. | `topology.py:331-333` (falla en `:285`) | Unir huecos y restarlos (`unary_union` + `difference`) o `make_valid`; aislar fallos por huella/capa con aviso. |
| 3 | Geometría | **[R] Una LINE de longitud cero en capa `line` tumba la exportación** (`np.vstack([])`). | `dxf_reader.py:327-329`, `gltf_export.py:390-401` | Devolver `None` si no hay posiciones; descartar polilíneas con < 2 puntos distintos. |
| 4 | Geometría | **[R] Una coordenada NaN/inf aborta la conversión.** | `dxf_reader.py:242` (falla en `topology.py:271`) | Rechazar features no finitas o > 1e8 en `_Walker._emit`, contarlas como fallidas con aviso. |
| 5 | Instalación | **Una clave de IA añadida tras instalar no llega a la app**: si Extrude ya está en marcha, el lanzador solo abre el navegador y no recrea el contenedor. | `windows/Extrude.ps1:89-93` | Ejecutar siempre `docker compose up -d` (idempotente, recrea si cambió `.env`). |
| 6 | Visor | **Navegación con teclado rota con un modelo cargado**: `Tab` activa el modo zen en vez de mover el foco, `Espacio` no activa botones, `N`/`1-9` actúan detrás de los diálogos. | `main.ts:648-700` | Ignorar atajos si el foco está en botón/enlace o dentro de `[aria-modal]`; mover «Paneles» a otra tecla. |

## 2. Prioridad alta

### Servidor e IA
- **Candado global único retenido en operaciones largas** (export Draco/Meshopt hasta 900 s, materialización, ediciones): bloquea descargas y estados de *todos* los proyectos. `project_state.py:38`, `server.py:1065-1069`. → Candado por proyecto y comprimir fuera del candado sobre la revisión inmutable.
- **Conversión sin aislar**: sin timeout global ni cancelación; un DXF patológico bloquea la cola y un OOM mata el proceso (y las generaciones IA ya facturadas). `server.py:517-521`. → `convert()` en subproceso con timeout, límite de memoria y `POST /api/jobs/<id>/cancel`.
- **Los procesos externos (LibreDWG, gltf-transform) heredan las claves de API** al procesar archivos no confiables. `converters/base.py:117-119`, `node_tools.py:67-74`. → `env` mínimo y `setrlimit`.
- **DWG convertido a DXF dos veces** en cada subida y en cada reconversión (el paso más lento). `server.py:656-670`, `convert.py:100`. → Convertir una vez y cachear el DXF (y, mejor, la lectura) en el directorio del trabajo.
- **Cancelar una imagen libera el hueco con la llamada al proveedor aún viva**; repetir cancelar/generar crea llamadas facturadas sin límite. Carrera: una cancelación tardía acaba en `done`. `image_gen.py:1184-1186`, `:1070`, `:1098-1117`.
- **Reiniciar el contenedor pierde trabajos en curso y deja basura**: estado solo en memoria, relevo de `out/` no recuperable si se corta entre dos `rename`, medios huérfanos y `log.jsonl` sin límite; un vídeo Veo ya facturado se pierde. → Escaneo de recuperación al arrancar y persistir `job.json` / operación Veo.

### Geometría
- **[R] Terreno triangulado en coordenadas UTM absolutas**: Qhull descarta hasta el 55 % de los puntos de curvas y la interpolación se desvía hasta 15 cm. `terrain.py:46-48`, `meshes3d.py:235`. → Restar el centroide antes de `Delaunay`/interpoladores.
- **[R] Una entidad lejana (p. ej. basura en 0,0) desplaza el origen** a cientos de km: pérdida de precisión float32 (2 cm), modelo invisible al encuadrar y plano base gigante, sin aviso. `convert.py:207-219`. → Bbox robusto / clúster dominante y aviso con capa y handle.
- **[R] 3DFACE/MESH con sentido mezclado no se ven desde un lado** (materiales de una cara). `meshes3d.py:218-224`, `gltf_export.py:224-228`. → `doubleSided` u orientar caras horizontales hacia +Z.
- **[R] Contornos de LINE con 6 mm de ruido en Z no forman huella** (configuración por defecto). `topology.py:89-94`. → Poligonizar en XY y repartir por cota después.

### Visor y UX
- **Diálogos modales sin gestión de foco**; **Escape cierra el modal de abajo** (Biblioteca) y deja visible el de arriba (Generar) [R]. `generateDialog.ts:172/201`, `imageLibrary.ts:362/761`. → Pila de modales única o `<dialog>.showModal()`.
- **Re-render completo en cada cambio**: marcar una vista deja el foco en `<body>` [R]. `generateDialog.ts` (28 `render()`), `editSection.ts`, `materialsPanel.ts`. → Actualizaciones parciales o, al menos, restaurar foco y scroll.
- **Servidor caído sin aviso** hasta que falla la conversión; la tarjeta dice «se convierten en tu equipo». `main.ts:499-505`. → Consultar `/api/health` al abrir y mostrar estado.
- **Panel «Calidad de la conversión» siempre abierto** aunque haya 0 avisos; a 1024 px tapa casi todo el modelo. `qualitySummary.ts:184`.
- **Móvil/tablet estrecha rota**: barra superior solapada y paneles que solo se cierran con `Tab`. `styles.css:2457-2500`.

### Instalación y CI
- **Instalar y actualizar compila todo en el PC del usuario** (LibreDWG, npm, uv): minutos, depende de redes externas y deja imágenes huérfanas de GB. `Instalar.ps1:82`, `Actualizar.ps1:26`. → Publicar imágenes en GHCR desde CI por etiqueta y que «Actualizar» haga `pull` + `up -d` + `image prune`.
- **CI prueba Python 3.13 y la imagen usa 3.12.** `check.yml` vs `Dockerfile.api`. → Matriz 3.12/3.13.
- **Funciones nuevas sin documentar ni en CHANGELOG** (vídeo Veo, lámina A3, variantes, mapa semántico, máscara, caminos por bordes) ni variables `EXTRUDE_*` nuevas; versión 1.0.1 sin etiqueta.

## 3. Prioridad media

**Servidor:** bucle O(A·K·N) en el planificador IA (`ai_planner.py:445-449`, indexar por id) · cada consulta de estado decodifica el GLB entero para leer la revisión (`materials_service.py:105-107`) · archivos servidos cargándose enteros en memoria, sin `ETag`/`Range` y con `no-store` incluso en teselas inmutables (`server.py:1886`) · disco sin límite por proyecto (revisiones, teselas, exportaciones) · `/tmp` en tmpfs de 512 MB insuficiente para DWG grandes (`compose.yaml`) · `/api/projects` limitado a 12 sin paginación · el motivo de rechazo del proveedor IA no llega al usuario (`image_gen.py:633-638`, `video_gen.py:580-585`) · dos reconversiones simultáneas se pisan (`server.py:1640-1664`).

**Geometría:** MLINE omitidas y XREF no enlazadas vacías sin aviso (`dxf_reader.py:290-322`) · `_snap_endpoints` cuadrático (~35 s con 200 000 segmentos, `topology.py:274-280`) · uniones en T que no llegan fusionan edificios (`topology.py:236-272`) · terreno con 1 M de puntos: 12,6 s y ~2 GB, Delaunay tres veces (`terrain.py:46-51`) · `range_under` recorre todo el TIN por huella y se calcula dos veces (`terrain.py:90`) · DXF vacío o aleatorio «convierte bien» · bloques 3D y capas `line` no se apoyan en el terreno (`build.py:244-260`) · alturas del plano sin validar (NaN, «M» = 1000) (`heights.py:65-79`) · `$INSUNITS = 0` asume metros sin heurística · carga siempre con `recover` (~75 % más lenta que `readfile`).

**Visor:** render IA escondido tras Biblioteca → Generar, sin CTA en estado vacío · errores técnicos con rutas internas y una frase de «trabajo recuperable» añadida a todo error (`convert/session.ts:34`) · revisión de la configuración en tres sitios distintos (uno dentro de *Exportar*) · Materiales abre con la IA aunque no haya proveedor y campos truncados · Generar avisa de la clave que falta solo en el paso 3 · sliders y buscador sin nombre accesible, pestañas sin patrón WAI-ARIA completo · contraste de bordes 1,58:1 y `--highlight` usado como texto (2,28:1) · 21 controles de menos de 24 px · CSS con 70 selectores duplicados y 18 tamaños de fuente · `generateDialog.ts` (1648 líneas) mezcla estado, red y render.

**Calidad/despliegue:** con Docker local la edición IA con OpenAI nunca está disponible (`EXTRUDE_OPENAI_MODEL` no llega; usar `env_file`) · `tools/` usa paquetes `@gltf-transform/*` sin declararlos · `trimesh` en dependencias de ejecución pero solo se usa en tests · `deploy/*.py` sin lint ni tipos en CI, sin Dependabot ni audit · cobertura baja en `cli.py` (67 %), `ai_providers.py`, `arch_ops.py`, `http_server.py` (~78 %) · tests del pipeline 122 s de reloj frente a 46 s de CPU (usar `pytest-xdist`) · chunk principal del visor > 1000 kB · sourcemaps publicados en producción (5 MB) · documentos con rutas personales versionados · `ARCHITECTURE.md` desactualizado.

## 4. Prioridad baja
Texto de excepciones internas devuelto al cliente · `Content-Length` no numérico da 500 · temporal fijo `model.master.partial` en escrituras concurrentes · sesiones del modo compartido solo en memoria · FPS «0» en naranja en reposo · nombre del modelo `.glb` en vez del plano original · visor 3D «lavado» (modelo blanco sobre suelo blanco) · pantalla de inicio no cabe a 1440×900 · healthcheck ausente en `web` de `deploy/compose.yaml` · un test del visor falla sin `pipeline/.venv` en vez de omitirse · sin desinstalador ni copia de seguridad de proyectos en Windows.

## 5. Refactors recomendados
1. **Partir `server.py` (2085 líneas)** en `jobs.py`, `projects.py`, `http_common.py` y un enrutador declarativo.
2. **`MediaJobService` genérico** para imagen y vídeo (resuelve cancelación, persistencia y streaming de una vez).
3. **Un único traductor de errores HTTP → `ProviderError`** (hoy triplicado).
4. **Partir `ai_planner.py`** (contexto, esquema, validación, servicio) y **`build.py`** (`_extrude_layer`, `_check_ground`).
5. **Objeto `Project` con candado propio** que concentre carga, revisión y relevo de `out/`.
6. **Visor:** dividir `generateDialog.ts` en pasos con un store pequeño; capa común de modales.

## 6. Mejoras de alto valor para el arquitecto
1. **Renders y vídeos guardados en el servidor por proyecto** (prompt, modelo, cámara, revisión), no solo en el navegador.
2. **Gestión de proyectos**: conservar, borrar, fijar, renombrar y ver uso de disco.
3. **Informe de entidades sospechosas** con capa y handle (lejanas, XREF, MLINE, líneas cero, NaN) y **unidades inferidas**.
4. **Caché de lectura** para que ajustar capas tarde segundos, no minutos; **cancelar conversiones** con progreso real.
5. **Botón «Render IA» directo** en la barra superior, creando vista desde la cámara si no hay ninguna.
6. **Bloques 3D (árboles, coches) apoyados en el terreno** conservando la instanciación.
7. **Actualizar con un clic sin compilar** (imágenes publicadas).

## 7. Plan propuesto
1. **Sprint 1 (robustez, ~2-3 días):** puntos 1-6 de la sección 1 + recuperación al arrancar + subprocesos sin claves.
2. **Sprint 2 (rendimiento):** candado por proyecto, caché DWG→DXF/lectura, terreno en coordenadas locales, `_snap_endpoints` y `range_under`.
3. **Sprint 3 (UX/accesibilidad):** modales, re-render, estado del servidor, panel de calidad, botón Render IA, contraste.
4. **Sprint 4 (distribución):** imágenes en GHCR, CI 3.12, CHANGELOG y documentación.

---

### Cambio aplicado durante la auditoría
- **Navegación estilo AutoCAD** (por defecto): rueda pulsada desplaza, Mayús + rueda orbita, girar
  la rueda acerca hacia el cursor y doble clic de rueda encuadra todo; el izquierdo solo
  selecciona. Alternativa «Órbita» para trackpad en Inspector → Cámara → Ratón. Además, encuadrar
  ya no se desvía por la inercia de la órbita.
