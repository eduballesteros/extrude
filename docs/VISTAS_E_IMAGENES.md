# Altura por capa, capturas e imágenes con IA

Funciones del visor que ajustan el modelo y producen imágenes a partir de vistas guardadas.
La generación de imágenes **no edita el DWG/DXF ni la geometría del proyecto**.

## Altura por capa (panel Capas)

```
altura escrita → pendiente (navegador) → Aplicar → YAML actualizado → reconversión
→ el resultado anterior se sustituye solo si termina bien → modelo nuevo en el visor
```

- **Altura efectiva**: la del modelo cargado (`extras.objects.height` de cada nodo de capa).
- **Guardada**: fijada en el YAML del proyecto. Vive en un bloque gestionado al principio de
  `layers:` (entre `# >>> extrude-visor` y `# <<< extrude-visor`): una regla por capa que encaja
  exactamente con su nombre y fija `height`. La regla original no se toca; quitar la altura borra
  su entrada. Si `layers:` está escrito como una lista en bloque que permite insertar esas
  marcas, el resto del archivo (comentarios, orden) se conserva (`layer_heights.py`).
- **Pendiente**: lo escrito y no aplicado; se guarda por proyecto en `localStorage`.
- La reconversión usa el plano guardado con el trabajo (`input.dwg|dxf`) y las mismas opciones
  (teselas, compresión). Se genera en `out.next/` y se releva con `out/` bajo el candado del
  proyecto; si falla, no cambia nada.
- **Se pierden** las revisiones confirmadas (materiales, ediciones con IA): parten de la
  geometría anterior. El visor lo avisa y pide un segundo clic.
- Un modelo abierto desde un GLB o un ejemplo no tiene plano: el panel lo explica.

| Método y ruta | Función |
|---|---|
| `GET /api/jobs/<id>/layers-config` | Altura por capa según el YAML, si es repetible y por qué no |
| `POST /api/jobs/<id>/reconvert` | `{heights: {capa: m \| null}}` → 202 y estado en `/status` |
| `GET /api/jobs/<id>/result` | Resultado de la última conversión (para «Reabrir el último proyecto») |

**YAML en línea y reserialización.** Si no se puede insertar el bloque gestionado (por ejemplo,
`layers: [{match: EDIF, kind: building, height: 9}]`), se reescribe el YAML completo y se añade
un comentario al principio indicándolo. Se pierden los comentarios originales y el formato.
Actualmente esta ruta tampoco conserva las marcas de los ajustes: la altura aplicada puede
no aparecer como «Guardada» y quitarla desde el panel no recupera la regla original. Antes de
aplicar ajustes, usa una lista en bloque bajo `layers:` y guarda una copia del YAML. Si ya se
reescribió, recupera la configuración anterior o elimina manualmente la regla prioritaria
añadida antes de volver a convertir.

## Selección de capa y lupa de medida

- Pulsar el nombre de una capa la resalta: copias ligeras de sus mallas (misma geometría y
  matriz) con un tinte, sin tocar materiales. Vale para mallas fusionadas, bloques instanciados,
  líneas y teselas. Con la capa oculta no se dibuja; si la capa desaparece tras reconvertir, la
  selección se quita y se avisa. Los resaltados no salen en capturas ni miniaturas.
- La lupa (`scene/loupe.ts`) copia el fotograma recién dibujado alrededor del cursor en píxeles
  reales del lienzo y marca el punto que se usará. `snapHit` ajusta a vértice (12 px), borde
  (7 px) o superficie; lo usan por igual la lupa y el clic.

## Capturas y biblioteca

- **HD** (1920 × 1080) y **4K** (3840 × 2160) son cajas: la captura es el mayor tamaño de la
  proporción de la vista que cabe en ellas. Se renderiza la vista guardada a ese tamaño real y
  el visor vuelve a su estado antes del siguiente fotograma.
- `ImageLibrary` (`viewer/src/library/images.ts`) es la única lista de imágenes; el panel de
  vistas y la biblioteca del menú principal pintan desde ella.
- Almacenamiento: IndexedDB `extrude-viewer` v2, almacén `images` (Blob + metadatos, índice por
  proyecto = nombre del modelo). Nada se sobrescribe: cada captura o generación es un registro
  nuevo. Nombres: `proyecto_vista_tipo_ANCHOxALTO_fecha.ext`, con tipo `captura`, `ia`,
  `prueba` y sufijo `-ampliada`.
- Si IndexedDB falla, la biblioteca sigue en memoria y lo avisa. Un registro sin archivo se
  muestra como «archivo no disponible».

## Generación de imágenes

La entrada son capturas de vistas (hasta 4, reducidas a 2048 px de lado) y el prompt libre del
usuario, que se envía tal cual; la frase de fidelidad es opcional y visible.

Con varias vistas elegidas, por defecto se genera **una imagen por vista** con el mismo prompt:
una solicitud por vista, en serie, cada una guardada junto a la captura de su vista (la leyenda de
capas se ajusta a cada una). Si se desmarca «Una imagen por vista», todas las capturas van como
referencias de una sola imagen, que encuadra la primera. Si una solicitud de la tanda falla, las ya
generadas quedan guardadas y reintentar pide solo las que faltan.

### Configuración del servidor

```bash
cd pipeline
uv sync --extra ai                 # SDK de OpenAI y Anthropic
export OPENAI_API_KEY=…            # OpenAI (GPT Image, images.edit)
export GEMINI_API_KEY=…            # Google Gemini (imagen, vídeo y «Mejorar con Gemini»)
export ANTHROPIC_API_KEY=…         # opcional: «Mejorar con Claude»
uv run extrude serve
uv run extrude serve --ai-simulated   # + proveedor «Simulado»: PNG de prueba, sin red ni coste
```

| Variable | Por defecto | Uso |
|---|---|---|
| `OPENAI_API_KEY` | — | Activa OpenAI |
| `EXTRUDE_OPENAI_IMAGE_MODEL` | `gpt-image-2` | Modelo propuesto primero |
| `GEMINI_API_KEY` | — | Activa Gemini |
| `EXTRUDE_GEMINI_IMAGE_MODEL` | `gemini-nano-banana-3` | Modelo propuesto primero (alternativa de calidad: `gemini-3-pro-image`; los `-preview` antiguos se retiraron el 25-06-2026) |
| `EXTRUDE_GEMINI_VIDEO_MODEL` | `gemini-omni-1.2-flash` | Modelo de vídeo propuesto primero |
| `EXTRUDE_GEMINI_VIDEO_RESOLUTION` | `720p` | Resolución del vídeo IA: `360p`, `720p`, `1080p` o `4k` (también fija el coste orientativo que muestra el visor) |
| `ANTHROPIC_API_KEY` | — | Activa la sugerencia de prompt |
| `EXTRUDE_PROMPT_MODEL` | `claude-fable-5-2` | Modelo de Claude que analiza las vistas |
| `EXTRUDE_GEMINI_PROMPT_MODEL` | `gemini-3.8-flash` | Modelo de Gemini para «Mejorar con Gemini» |
| `EXTRUDE_AI_SIMULATED` | — | `1` equivale a `--ai-simulated` |

Las claves solo existen en el servidor y solo viajan en la cabecera hacia su proveedor.

### Resoluciones

| Proveedor | Qué se pide | Nativo |
|---|---|---|
| OpenAI `gpt-image-2*` | `ANCHOxALTO` libre, lados múltiplos de 16, relación 1:3 a 3:1 | HD y 4K si el modelo lo admite; si no, el proveedor rechaza y se muestra |
| OpenAI `gpt-image-1`, `1.5` | 1024×1024, 1536×1024 o 1024×1536 | No llega a HD ni 4K: se indica «no nativo» |
| Gemini | `aspectRatio` más próximo + `imageSize` 1K / 2K / 4K | Las dimensiones exactas las decide el modelo |
| Simulado | Tamaño exacto pedido | Imagen de prueba, no IA |

Siempre se guarda y se muestra la **resolución real del archivo recibido** (leída de su
cabecera en el servidor y de la imagen en el navegador). Si es menor que la pedida se marca.
La ampliación a 4K es una interpolación en el navegador: se guarda aparte y se etiqueta
«Ampliada», nunca como nativa.

### API

| Método y ruta | Función |
|---|---|
| `GET /api/images/providers` | Proveedores, modelos, límites y disponibilidad (sin claves) |
| `POST /api/images/plan` | Qué se pediría para estándar, HD y 4K con esa vista; sin coste |
| `POST /api/images/suggest` | Claude propone un prompt a partir de las vistas; no genera |
| `POST /api/images/generate` | 202: una llamada al proveedor en segundo plano |
| `GET /api/images/jobs/<id>[/file]` | Estado / archivo recibido |
| `POST /api/images/jobs/<id>/cancel` | Deja de esperar y descarta el resultado |

- Una pulsación = como mucho una llamada; sin reintentos automáticos (`max_retries=0`).
  `requestId` hace idempotente el envío: un doble clic o un reenvío tras un corte de red
  devuelve el mismo trabajo. Un reintento del usuario tras un fallo es una solicitud nueva.
- Dos generaciones a la vez por servidor; en modo compartido cuentan en el límite de consultas
  de IA por usuario y hora, y cada trabajo solo lo ve quien lo pidió.
- Cancelar no detiene al proveedor: puede terminar y facturar.
- Registro en `<jobs>/_images/log.jsonl`: proveedor, modelo, estado y dimensiones; sin prompt ni
  imágenes. El servidor conserva las 30 últimas imágenes; la copia duradera es la del navegador.

## Limitaciones

- **Fidelidad geométrica:** ningún proveedor garantiza conservar volumetría, huecos ni encuadre.
  El visor lo advierte y ofrece la comparación con la captura original.
- **Proveedores reales no probados:** OpenAI, Gemini y Claude se han probado contra servidores
  locales que imitan sus API (forma de la petición, errores, una sola llamada), no con llamadas
  reales. Los límites de tamaño de `gpt-image-2` no están en su referencia pública.
- **Persistencia:** vistas e imágenes viven en el navegador (IndexedDB), no en el servidor ni
  en la cuenta del usuario. «Reabrir el último proyecto» recuerda solo el último.
- **Altura por capa:** fija una altura única para toda la capa y descarta las revisiones
  confirmadas del proyecto.

## Fotos reales y vuelo de dron

- **Referencias de arquitectura (experimental)**: en Vídeo IA y Vuelo de dron puedes activar
  el checkbox y elegir hasta 4 renders o capturas adicionales. No son fotogramas: se envían
  después del inicial/final, con instrucciones en inglés sobre su función. Cada llamada lleva
  como máximo 6 imágenes. Está desactivado por defecto: Google no confirma esta combinación;
  puede rechazarla o interpretar las imágenes de otra forma. No hay reintento automático.
- **Borrador 360p**: se elige por solicitud; el presupuesto usa 0,023 $/s. Sin marcarlo se usa
  `EXTRUDE_GEMINI_VIDEO_RESOLUTION` (720p por defecto). `/api/videos/providers` publica los
  precios por resolución (`usdPerSecondByResolution`): 360p, 720p, 1080p y 4k.
- **Audio**: «Solo ambiente» conserva el comportamiento anterior; «Sin sonido» retira las
  pistas de audio del MP4 final y de cada tramo sin recodificar. Los MP4 fragmentados no admiten
  esta retirada: el trabajo termina con error y no se repite ninguna llamada facturable.
- **Vídeos en Biblioteca**: IA, vuelos y recorridos se conservan por proyecto con reproducir,
  descargar y borrar, en el almacén `videos` de IndexedDB v3. La migración conserva vistas e
  imágenes. Son archivos locales a este navegador; si falla el almacenamiento se avisa para
  descargarlos antes de cerrar. «Vaciar biblioteca» también elimina los vídeos.
- **Recorrido 3D**: captura manual (`captureStream(0)` y `requestFrame()` tras dibujar cada
  fotograma). El grabador se pausa mientras se calcula el siguiente fotograma y prefiere MP4
  cuando MediaRecorder lo admite; en otros navegadores exporta WebM. Los tiempos dependen del
  planificador del navegador: no es un codificador offline con marcas de tiempo exactas.
- **Usar vistas del recorrido**: en Vuelo de dron, marca las vistas en el orden deseado y pulsa
  el botón. Usa el render IA no simulado más reciente de cada vista, o su última captura si
  no hay render. Avisa si faltan imágenes o se supera el máximo de 6 fotogramas.

- **Importar fotos** (Biblioteca): añade JPG, PNG o WebP (hasta 40 MB) como «Foto real», en su
  propio grupo. Se guardan solo en este navegador y sirven de fotograma para cualquier vídeo IA.
- **Vuelo de dron IA** (Biblioteca → Vídeo): de 2 a 6 fotogramas clave en orden (fotos, renders o
  capturas). Cada pareja consecutiva es un tramo de 4–10 s generado por Gemini Omni; el servidor
  los genera uno tras otro, sin reintentos, y los une en un solo MP4 sin recodificar
  (`pipeline/src/extrude/mp4_concat.py`). Si no se pueden unir, o si un tramo falla, los tramos ya
  generados se guardan en la biblioteca y se descargan por separado.
- **Trayectorias**: libre, órbita, aproximación, travelling lateral, ascenso cenital y sobrevuelo
  bajo. Las instrucciones internas van en inglés (Google evalúa Omni en inglés) y piden una sola
  toma, sin diálogo; tus indicaciones se envían tal cual.
- **Presupuesto**: antes de generar, el visor muestra tramos × segundos y el coste orientativo
  (≈ 0,07 $/s a 720p). Con el nivel 1 de Google hay un límite de 40 vídeos al día.
