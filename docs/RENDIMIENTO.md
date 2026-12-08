# Planos pesados

## Geometría y edición

Solo las huellas `vegetation` drapeadas y cubiertas por el TIN se simplifican, preservando
topología y patios. La tolerancia horizontal es `min(0.6 m, sqrt(área_m²) × 0.05)`: una copa
de unos 16 m de diámetro admite hasta 60 cm de diferencia de contorno; las pequeñas usan
una tolerancia proporcionalmente menor. Las copas son símbolos del plano, no levantamientos
de precisión de su follaje. Viales, edificios, agua y copias ya instanciadas no cambian.

Después se aplica el mismo drapeado exacto: se corta contra los triángulos del terreno y se
interpolan sus cotas. Así se reducen segmentos y paredes sin aproximar pendientes, valles o
crestas. Fuera del TIN se conserva el contorno original: la extrapolación por vecino más
cercano puede tener discontinuidades. `ground_check` mide el contacto sobre la geometría
generada y usa su contorno simplificado para localizar los pies de las paredes.

Se descartó aplanar más copas: con apenas 10 cm de altura, tolerar hasta un metro de relieve
puede producir huecos o enterramientos visibles. Se conserva el criterio de instanciación
existente; simplificar bloques planos por copia también impediría compartir algunos prototipos
con distintas escalas. Los IDs siguen derivándose de la procedencia DXF.

El cliente del visor añade `compress=meshopt`. `convert.py` escribe `model.master.glb` antes de
comprimir; `master.editable_base` y `ProjectState` usan ese maestro. `materialize.py` recibe
atributos sin comprimir. Las pruebas cubren editar altura, materializar, previsualizar y
deshacer manteniendo IDs e instancias. La CLI conserva su opción explícita `--compress`.

## Visor

- `RenderDemand` compara matrices de cámara y proyección y consume invalidaciones de estado,
  carga, ayudas y puntero de medida. También atiende cambios diferidos del cielo y luces de
  área. Se conserva el pulso de actualización de navegación para inercia, vuelo y transiciones;
  en reposo no se llama a `renderer.render`, ni se actualizan sombras, regla o lupa.
- Las sombras se regeneran al cambiar sol, geometría, capas, suelo, luces o encuadre del mapa
  de sombras. Mover el cursor de medida no vuelve a dibujar el mapa. Las capturas fuerzan
  su actualización mediante `prepareFrame`.
- `spatialIndex.ts` construye una jerarquía de AABB con hojas de hasta 32 triángulos contiguos.
  Se aprovecha la agrupación por objeto del exportador. Cada rayo descarta cajas y consulta
  solo los rangos candidatos mediante el raycast nativo de three.js. No se reordenan índices,
  atributos, grupos ni caras. Se restaura `drawRange` incluso ante excepciones. El Mesh auxiliar
  de `InstancedMesh` comparte el índice del prototipo y conserva `instanceId`.
- `firstVisibleHit` sigue filtrando impactos de capas ocultas, sin terminar prematuramente en
  una superficie invisible. Las geometrías comparten un índice y lo liberan al disponerlas.
  Mallas externas con triángulos desordenados pueden acelerar menos; las geometrías con morphs
  conservan el raycast nativo.
- Pixel ratio máximo 2. Se conservan antialias y profundidad logarítmica: quitar esta última
  exige comprobar visualmente terrenos de kilómetros con capas separadas por centímetros.

## Medición del plano real

Plano `BASE 3D_ 8-12 sin spline.dwg`, 1.144.759 bytes. Se usaron LibreDWG y la configuración
del trabajo original en Docker, sin copiar el DWG al repositorio. Salidas locales ignoradas
por Git en `out/rendimiento-pesado/`.

| Métrica | Antes | Después |
|---|---:|---:|
| GLB distribuido | 173.701.376 bytes | 9.197.976 bytes, meshopt |
| GLB sin comprimir | 173.701.376 bytes | 39.847.128 bytes |
| Vértices totales de las primitivas | 3.686.175 | 847.059 |
| Triángulos de las primitivas | 2.192.300 | 489.610 |
| Vértices de `3_VEGETACIÓN` | 3.481.077 | 681.610 (≈5,1× menos) |
| Prototipo `3_VEGETACIÓN/ÁRBOL 2` | 1.425 vértices | 1.425 vértices |
| Nodos / primitivas | 12 / 12 | 12 / 12 |

La entrega ocupa un 94,7 % menos. El maestro editable ocupa un 77,1 % menos. Se compararon
los conjuntos completos de IDs de `objects.json`: son iguales. El diagnóstico de la capa
principal conserva 3.342 objetos comprobados, ninguno flotante, enterrado ni sin verificar;
un caso de intersección permanece y los huecos parciales bajan de dos a uno. Son incidencias
del apoyo del plano que siguen visibles en el informe. Maestro y meshopt pasan el validador
Khronos con cero errores y cero avisos.

La última comparación de construcción reutilizó el resultado del lector en memoria, para
aislar geometría y exportación: construir 37,14 s, instanciar 2,16 s, exportar 4,25 s y
comprimir 2,12 s. **No es una medición de conversión completa**: la lectura del DXF sigue
siendo costosa (44–68 s en las ejecuciones sin caché). Los tiempos dependen de la carga del
equipo y Docker; no se atribuye al cambio una mejora de lectura.

Picking medido en Node sobre 25 rayos verticales repartidos por la extensión del modelo,
con calentamiento y comparación de todos los impactos (objeto, instancia, cara y distancia):

| Modelo | Raycast nativo | Con índice | Construir índice |
|---|---:|---:|---:|
| Original | 4.773,6 ms | 15,8 ms | 366,1 ms |
| Maestro nuevo | 838,3 ms | 17,2 ms | 99,8 ms |

Son consultas CPU, no una medición de FPS en la RTX 3060. Las pruebas del bucle comprueban
que 120 pulsos de actualización en reposo no añaden dibujos ni ajustes de sombras, y que
cámara, proyección, estado, cielo y sol animado reactivan el dibujo. Queda pendiente comprobar
visualmente en la GPU el coste durante navegación y la apariencia del contorno simplificado.

## Verificación

- `just check`: 652 pruebas Python y 325 del visor, sin omisiones; ruff, mypy, TypeScript,
  ESLint y Prettier correctos.
- `npm.cmd run build --prefix viewer`: correcto.
- `just convert-samples`: las cinco conversiones correctas; sus GLB pasan el validador con
  cero errores y cero avisos. También se validaron ambos GLB del plano real.
- `git diff --check`: correcto. Cambios sin commit ni push.

En Windows se ejecutó `just check` con `UV_CACHE_DIR` dentro de `out/`, `UV_NO_SYNC=1` para
usar las dependencias ya instaladas y `EXTRUDE_DWG2DXF_PATH` apuntando a una ruta inexistente:
el sandbox no permite consultar el ejecutable LibreDWG instalado fuera del repositorio.
Las pruebas usan DXF sintéticos; LibreDWG se ejercitó realmente en Docker con el DWG privado.

Los scripts de los experimentos quedaron en `out/rendimiento-herramientas/`. Para repetir la
medición CPU del raycast desde la raíz, con el maestro local:

```powershell
node out/rendimiento-herramientas/bvh.mjs out/rendimiento-pesado/model.master.glb
```
