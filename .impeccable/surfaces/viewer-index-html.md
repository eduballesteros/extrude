---
version: 1
slug: "viewer-index-html"
primary_target: "viewer/index.html"
related_targets: ["viewer/guia.html"]
---

# Surface brief: Extrude viewer (workspace, welcome, dialogs, guide)

Mode: Operate. Audience: arquitectos, urbanistas y estudiantes, en escritorio con ratón, sesiones largas.
Task: convertir, revisar, ajustar, estudiar el sol, guardar vistas, exportar y generar imágenes.
Constraints: mantener toda la funcionalidad, atajos y área del visor; temas claro y oscuro siguiendo al sistema; UI en español.

## Direction contract

THESIS: Extrude se sienta junto a Rhino 8 y SketchUp: una herramienta CAD de escritorio, densa, neutra y precisa donde el modelo manda. Rechaza la web-app de tarjetas redondeadas, degradados, píldoras y tipografía display.
OWN-WORLD: grises neutros sin tinte (claro: marco #e9e9e9, paneles #f6f6f6, bordes #cfcfcf; oscuro: #1d1e20/#26272a/#3a3b3f), un único azul de selección/acción (#1a73e8 claro, #4d90f0 oscuro), estados semánticos rojo/ámbar/verde solo con significado. Segoe UI Variable / system UI a 12 px, cifras tabulares en Cascadia/Consolas solo para medidas. Radio 3 px, bordes de 1 px, sin sombras salvo menús y diálogos. Iconos lineales de 16 px de un trazo.
STORY: el usuario reconoce al instante dónde está cada cosa (barra de herramientas arriba, capas a la izquierda, propiedades a la derecha, barra de estado abajo), trabaja sin distracciones y exporta.
FIRST VIEWPORT: barra superior de 40 px con nombre de archivo, grupo segmentado de vista/herramientas y acciones (Render IA primaria azul, Exportar); panel izquierdo 260 px con pestañas Vistas/Capas/Materiales y filas tipo tabla de 26 px; visor 3D a sangre con etiqueta de vista arriba a la izquierda y cubo de vistas; inspector derecho 300 px con secciones plegables de cabecera en banda; barra de estado inferior con FPS/tris/draws.
FORM: canon (estándar de la categoría elegido por el usuario tras una tirada y una re-tirada); seed: a66dc0f5e35768a3.
Signature: barras de sección plegables tipo «tray» de SketchUp y filas de capas en tabla estilo Rhino, con el azul reservado a selección y acción principal.
FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
