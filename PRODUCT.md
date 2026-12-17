# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

- **Arquitectos y estudios de arquitectura** que parten de un plano DWG/DXF y necesitan volumetría,
  soleamiento e imágenes de presentación para clientes y concursos.
- **Urbanistas y técnicos** que revisan una manzana, un barrio o una ciudad: alturas, terreno,
  sombras y calidad del plano (alturas supuestas, capas pendientes, edificios que flotan o se
  entierran).
- **Estudiantes de arquitectura y urbanismo** que preparan maquetas, estudios y entregas.

Trabajan en escritorio (pantalla de portátil o monitor de estudio), con ratón y a menudo con
costumbres de AutoCAD. Sesiones largas de trabajo, alternando revisar, ajustar y exportar.

## Product Purpose

Extrude convierte planos urbanos 2D (DWG/DXF) en un modelo 3D navegable en el navegador, con
terreno, sol real según fecha y lugar, materiales, vistas guardadas, capturas HD/4K, renders y
vídeos con IA, láminas A3 y exportación a Blender. Éxito: pasar del plano a una imagen o a un
estudio defendible sin abrir un programa de 3D.

## Positioning

Lee el plano tal como lo dibuja un arquitecto (capas, textos «4P» o «B+3», cotas) y deduce el 3D
de forma revisable: muestra qué es supuesto y qué está pendiente, y la IA genera imágenes ancladas
a la geometría real (mapa semántico de capas, cámara y sol reales, indicador de fidelidad).

## Operating Context

- Entrada: arrastrar un DWG/DXF al visor o abrir un ejemplo/proyecto reciente.
- Flujo: convertir → revisar calidad → ajustar alturas, tipos de capa y materiales → estudio solar
  y mediciones → guardar vistas → capturas, Render IA, vídeo, lámina A3 → exportar GLB/Blender.
- Navegación tipo AutoCAD (rueda desplaza, Mayús+rueda orbita), con alternativa Órbita.
- Se usa en local (Windows, instalador sin Docker, modo `--static`) o desde un servidor con login.
- Interfaz en español.

## Capabilities and Constraints

- Frontend: Vite + TypeScript sin framework, Three.js; UI construida en TS (`viewer/src/ui/*`) y
  estilada con `viewer/src/styles.css`, `features.css` y `guide/guide.css`.
- Superficies: bienvenida/proyectos, espacio de trabajo (barra superior, panel izquierdo de capas
  y vistas, inspector derecho, visor 3D, cubo de vistas), diálogos (Render IA, biblioteca de
  imágenes, vídeo, claves IA, revisión del proyecto, edición con IA) y guía (`guia.html`).
- Tema claro y oscuro.
- La IA (Gemini/OpenAI/Gemini Omni) requiere claves del usuario.

## Brand Commitments

- Nombre: Extrude. Lema: «De plano a modelo 3D».
- Tono: español claro, directo y técnico, sin exageraciones.
- La identidad visual anterior (estilo del porfolio eduballesteros.es) queda descartada por
  decisión del usuario (2026-12-13): Extrude tendrá una identidad propia.
- Preferencia firme del usuario (2026-12-13): Extrude debe parecer una **herramienta profesional
  con el estilo de las aplicaciones de su categoría**, no un mundo visual metafórico. Referencias
  de acabado: **Rhino 8 y SketchUp**. Tema: seguir al sistema (claro y oscuro de igual calidad).

## Evidence on Hand

- Ejemplos incluidos (`samples/`, p. ej. «Manzana 2D»), documentación en `docs/` y `README.md`.
- No hay testimonios, clientes ni métricas publicadas: no inventarlos.

## Product Principles

1. El modelo manda: la interfaz cede el máximo espacio y atención a la vista 3D.
2. Lo supuesto se ve: toda deducción automática (alturas, capas, apoyos) es visible y corregible.
3. Fiel a la geometría: cualquier imagen o vídeo generado debe poder compararse con el 3D real.
4. Hábitos de oficio: respetar las costumbres de CAD y del estudio de arquitectura.
5. Del plano a la entrega: cada paso termina en algo exportable y presentable.
