---
name: Extrude
description: De plano a modelo 3D. Herramienta CAD de escritorio en el navegador, en la línea de Rhino 8 y SketchUp.
colors:
  accent: "#1a6fd6"
  accent-muted: "#e2ecfa"
  accent-sel: "#cddff7"
  on-accent: "#ffffff"
  bg-app: "#e6e6e6"
  bg-panel: "#f7f7f7"
  bg-panel-hover: "#ebebeb"
  bg-input: "#ffffff"
  bg-raised: "#eeeeee"
  bg-sunken: "#dcdcdc"
  border-subtle: "#d3d3d3"
  border-focus: "#b5b5b5"
  text-primary: "#1b1b1b"
  text-secondary: "#4f4f4f"
  text-tertiary: "#666666"
  danger: "#c62828"
  warning: "#9a5b00"
  success: "#2e7d32"
  sun: "#e8900c"
  accent-dark: "#5b9cf5"
  accent-muted-dark: "rgb(91 156 245 / 15%)"
  accent-sel-dark: "#22406b"
  on-accent-dark: "#0b1424"
  bg-app-dark: "#1a1b1d"
  bg-panel-dark: "#252629"
  bg-panel-hover-dark: "#2e2f33"
  bg-input-dark: "#1d1e21"
  bg-raised-dark: "#2b2c30"
  border-subtle-dark: "#37383d"
  border-focus-dark: "#4a4b52"
  text-primary-dark: "#e6e6e6"
  text-secondary-dark: "#b3b3b8"
  text-tertiary-dark: "#9a9aa1"
  danger-dark: "#f07070"
  warning-dark: "#e3a740"
  success-dark: "#62c27d"
  sun-dark: "#f0a020"
typography:
  display:
    fontFamily: "'Segoe UI Variable Display', 'Segoe UI', -apple-system, BlinkMacSystemFont, system-ui, sans-serif"
    fontSize: "22px"
    fontWeight: 600
    lineHeight: 1.15
    letterSpacing: "-0.01em"
  title:
    fontFamily: "'Segoe UI Variable Text', 'Segoe UI', -apple-system, BlinkMacSystemFont, system-ui, Roboto, 'Helvetica Neue', sans-serif"
    fontSize: "12px"
    fontWeight: 600
    lineHeight: 1.45
  body:
    fontFamily: "'Segoe UI Variable Text', 'Segoe UI', -apple-system, BlinkMacSystemFont, system-ui, Roboto, 'Helvetica Neue', sans-serif"
    fontSize: "12px"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: "'Segoe UI Variable Text', 'Segoe UI', -apple-system, BlinkMacSystemFont, system-ui, Roboto, 'Helvetica Neue', sans-serif"
    fontSize: "11px"
    fontWeight: 600
    lineHeight: 1.45
  mono:
    fontFamily: "'Cascadia Mono', Consolas, ui-monospace, 'SF Mono', Menlo, monospace"
    fontSize: "11px"
    fontWeight: 400
    fontFeature: "tnum"
  guide-headline:
    fontFamily: "'Segoe UI Variable Display', 'Segoe UI', -apple-system, BlinkMacSystemFont, system-ui, sans-serif"
    fontSize: "clamp(26px, 3.4vw, 36px)"
    fontWeight: 600
    lineHeight: 1.15
    letterSpacing: "-0.015em"
  guide-body:
    fontFamily: "'Segoe UI Variable Text', 'Segoe UI', -apple-system, BlinkMacSystemFont, system-ui, Roboto, 'Helvetica Neue', sans-serif"
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.6
rounded:
  xs: "2px"
  sm: "3px"
  lg: "4px"
  xl: "6px"
spacing:
  xs: "4px"
  sm: "6px"
  md: "8px"
  lg: "10px"
  xl: "16px"
  row-h: "26px"
  statusbar-h: "24px"
  topbar-h: "40px"
  left-w: "260px"
  right-w: "300px"
  label-w: "88px"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.on-accent}"
    rounded: "{rounded.sm}"
    padding: "0 10px"
    height: "{spacing.row-h}"
  button-secondary:
    backgroundColor: "{colors.bg-input}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.sm}"
    padding: "0 10px"
    height: "{spacing.row-h}"
  button-secondary-hover:
    backgroundColor: "{colors.bg-panel-hover}"
  button-ghost:
    textColor: "{colors.text-secondary}"
    rounded: "{rounded.sm}"
    padding: "0 10px"
    height: "{spacing.row-h}"
  button-ghost-hover:
    backgroundColor: "{colors.bg-panel-hover}"
    textColor: "{colors.text-primary}"
  button-ghost-active:
    backgroundColor: "{colors.accent-muted}"
    textColor: "{colors.accent}"
  input:
    backgroundColor: "{colors.bg-input}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.sm}"
    padding: "0 8px"
    height: "{spacing.row-h}"
  segmented-item-active:
    backgroundColor: "{colors.accent-muted}"
    textColor: "{colors.accent}"
  tab:
    textColor: "{colors.text-secondary}"
    typography: "{typography.body}"
    height: "27px"
  tab-active:
    backgroundColor: "{colors.bg-panel}"
    textColor: "{colors.text-primary}"
    typography: "{typography.title}"
  section-header:
    backgroundColor: "{colors.bg-raised}"
    textColor: "{colors.text-primary}"
    typography: "{typography.title}"
    padding: "0 10px 0 6px"
    height: "28px"
  list-header:
    backgroundColor: "{colors.bg-raised}"
    textColor: "{colors.text-secondary}"
    typography: "{typography.label}"
    height: "{spacing.row-h}"
  layer-row:
    typography: "{typography.body}"
    padding: "0 6px 0 4px"
    height: "{spacing.row-h}"
  layer-row-selected:
    backgroundColor: "{colors.accent-muted}"
  statusbar:
    backgroundColor: "{colors.bg-panel}"
    textColor: "{colors.text-tertiary}"
    typography: "{typography.mono}"
    height: "{spacing.statusbar-h}"
  view-label:
    textColor: "{colors.text-secondary}"
    rounded: "{rounded.sm}"
    padding: "0 8px"
    height: "22px"
  menu:
    backgroundColor: "{colors.bg-panel}"
    rounded: "{rounded.lg}"
    padding: "4px"
  dialog:
    backgroundColor: "{colors.bg-panel}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.xl}"
---

# Design System: Extrude

## Overview

**Creative North Star: "El banco de trabajo CAD"**

Extrude se sienta junto a Rhino 8 y SketchUp: una herramienta de escritorio densa, neutra y precisa donde el modelo manda. La interfaz es un marco gris sin tinte alrededor de un visor 3D a sangre; todo lo demás (barra superior, panel de capas y vistas, inspector, barra de estado) se pliega a la disciplina de una aplicación de categoría: filas de 26 px, texto del sistema a 12 px, bordes de 1 px y radios de 2 a 4 px. El usuario debe reconocer al instante dónde está cada cosa porque está donde la ponen los programas CAD que ya conoce.

El sistema existe en dos temas de igual calidad que siguen al sistema operativo. El color no decora: el único azul marca la selección y la acción principal, y rojo, ámbar y verde solo aparecen con significado (error, aviso, éxito). La profundidad es plana; solo flota lo que flota (menús, diálogos, avisos). Esta identidad sustituye por completo a la anterior del porfolio (fondo salvia, azul pizarra, Space Grotesk/Inter), descartada por el usuario.

Rechazos confirmados: la web-app de tarjetas redondeadas, degradados, píldoras y tipografía display decorativa.

**Key Characteristics:**
- Grises neutros sin tinte; un solo azul de selección y acción.
- Fuente del sistema a 12 px; monoespaciada tabular solo para medidas y código.
- Filas de 26 px, bordes de 1 px, radios de 2-4 px (6 px solo en diálogos).
- Plano por defecto; sombra solo en lo que flota.
- Barras de sección plegables en banda (tipo «tray» de SketchUp) y filas de capas en tabla (tipo Rhino).

## Colors

Paleta de aplicación de escritorio: escala de grises neutros sin tinte, un azul de sistema y tres colores semánticos. Cada token tiene valor claro y oscuro (sufijo `-dark` en el frontmatter, `[data-theme='dark']` en `viewer/src/styles.css`).

### Primary
- **Azul de selección** (`accent`, `accent-dark`): selección (capa, vista, cara del cubo, pestaña/segmento activo vía `accent-muted`), foco (`--ring`, borde de campo enfocado) y relleno de la única acción primaria. El valor claro se desvía del contrato (#1a73e8) por contraste: el blanco sobre #1a6fd6 da unos 4,9:1, mientras que #1a73e8 queda justo en el límite de 4,5:1. El oscuro (#5b9cf5, frente a #4d90f0 del contrato) se lee como texto sobre los paneles #252629 y, cuando es relleno, lleva texto oscuro (`on-accent-dark`, #0b1424), no blanco.
- **Azul tenue** (`accent-muted`): fondo de fila seleccionada, segmento activo, pestaña activa del contador y hover de menú.
- **Azul de selección de texto** (`accent-sel`): `::selection`.

### Neutral
- **Marco** (`bg-app`): fondo de la aplicación y del visor sin modelo.
- **Panel** (`bg-panel`): barra superior, paneles laterales, barra de estado, menús y diálogos.
- **Banda** (`bg-raised`): cabeceras de sección, barras de pestañas, cabeceras de lista, pies de panel y lateral de la ventana de inicio.
- **Hover** (`bg-panel-hover`) y **hundido** (`bg-sunken`): estado de paso y contadores.
- **Campo** (`bg-input`): campos, segmentados y botones secundarios.
- **Bordes** (`border-subtle` para divisiones de estructura, `border-focus` para el contorno de controles).
- **Texto** en tres niveles (`text-primary`, `text-secondary`, `text-tertiary`).

### Semánticos
- **Peligro** (`danger`), **aviso** (`warning`), **éxito** (`success`): errores, campos inválidos, avisos, FPS bajos, estados de guardado. **Sol** (`sun`): solo el sol del estudio solar.

### Named Rules
**The One Blue Rule.** El azul se reserva para la selección y para una sola acción primaria por superficie: Render IA en la barra superior. Exportar y cualquier otra acción son secundarias o fantasma. Si dos botones azules conviven en una vista, uno sobra.

**The Meaning-Only Rule.** Rojo, ámbar y verde solo aparecen cuando comunican un estado. Nunca como acento, categoría o decoración.

## Typography

**Display Font:** Segoe UI Variable Display (con Segoe UI, -apple-system, system-ui)
**Body Font:** Segoe UI Variable Text (con Segoe UI, -apple-system, system-ui, Roboto)
**Label/Mono Font:** Cascadia Mono (con Consolas, ui-monospace, SF Mono, Menlo)

**Character:** la fuente del sistema, como las aplicaciones de escritorio nativas; nada se anuncia por su tipografía. La monoespaciada tabular es el instrumento de medida.

### Hierarchy
- **Display** (600, 22px, 1.15): solo el título «Extrude» de la ventana de inicio.
- **Title** (600, 12px): cabeceras de sección, pestaña activa, nombre del modelo, títulos de grupo. La jerarquía se hace con peso y banda, no con tamaño.
- **Body** (400, 12px, 1.45): toda la interfaz del espacio de trabajo.
- **Label** (600 u 400, 11px): cabeceras de lista, pistas de menú, versiones, notas de pie.
- **Mono** (11px, cifras tabulares): barra de estado, unidades, cubo de vistas, contadores.
- **Guía** (`guide-body` 14px/1.6, `guide-headline` clamp 26-36px): solo en `guia.html`, página de ayuda con scroll normal.

### Named Rules
**The Instrument Rule.** La monoespaciada se usa solo para medidas, unidades, extensiones de archivo e identificadores de código. Las etiquetas y el texto corrido van siempre en la fuente del sistema.

**The es-ES Rule.** Toda cifra mostrada usa el formato es-ES (coma decimal, punto de millares), vía `toLocaleString('es-ES')`; las columnas numéricas se alinean a la derecha con cifras tabulares.

## Layout

Disposición fija de aplicación CAD: barra superior de 40 px (`topbar-h`) con nombre de archivo, grupo segmentado de vista/herramientas y acciones a la derecha; panel izquierdo de 260 px (`left-w`) con pestañas Vistas/Capas/Materiales; visor 3D a sangre entre ambos paneles, con la etiqueta de vista arriba a la izquierda («Perspectiva · nombre de vista», pulsable para alternar proyección) y el cubo de vistas arriba a la derecha; inspector derecho de 300 px (`right-w`); barra de estado de 24 px abajo con FPS, triángulos y draws.

La unidad de ritmo es la fila de 26 px (`row-h`): botones, campos, segmentados, filas de capa y cabeceras de lista comparten esa altura. Los rellenos internos siguen 4/6/8/10 px; los grupos de panel usan 10 px laterales y 6 px entre controles. Formularios del inspector: etiqueta de 88 px (`label-w`) y control.

Adaptación:
- **≤1240 px:** paneles a 248/280 px; los botones de la barra pierden la etiqueta y quedan como iconos, salvo el primario (Render IA), que conserva su texto.
- **≤820 px:** la barra superior pasa a dos filas (`--topbar-h: 72px`; filas de 36 y 34 px): archivo y acciones arriba, grupo de vista/herramientas debajo con scroll horizontal. Los paneles se superponen al visor con sombra y se ocultan con Tab; la ventana de inicio pasa a una columna.
- El modo zen oculta paneles y etiqueta de vista.

## Elevation & Depth

Plano por defecto: la profundidad se expresa con tonos (marco, panel, banda) y bordes de 1 px. Solo lo que flota sobre el trabajo lleva sombra: menús, diálogos, ventana de inicio, avisos, tarjeta de inspección y, en pantalla estrecha, los paneles superpuestos.

### Shadow Vocabulary
- **Flotante** (`--shadow`; claro `0 8px 24px -4px rgb(0 0 0 / 18%), 0 2px 6px rgb(0 0 0 / 8%)`, oscuro `0 10px 28px -4px rgb(0 0 0 / 60%), 0 2px 6px rgb(0 0 0 / 35%)`): menús, diálogos, avisos.
- **Mando** (`--e1`; `0 1px 2px rgb(0 0 0 / 14%)`): solo el pulgar de deslizadores e interruptores.

### Named Rules
**The Only-What-Floats Rule.** Paneles, filas, botones y secciones no llevan sombra. Si no flota sobre el visor o la interfaz, es plano.

## Shapes

Esquinas cortas y bordes de 1 px. `rounded.xs` (2px) para elementos pequeños (kbd, contadores, muestras de color, botones de fila); `rounded.sm` (3px) para botones, campos, segmentados y pestañas (solo esquinas superiores); `rounded.lg` (4px) para menús, avisos y la ventana de inicio; `rounded.xl` (6px) solo para las tarjetas de diálogo. La selección se marca con fondo `accent-muted` y un filo interior de 2 px a la izquierda en azul, no con bordes redondeados ni contornos.

**The Short-Corner Rule.** Nada pasa de 6 px de radio. No hay píldoras: el token heredado `--pill` vale 3px.

## Components

### Buttons
Contenidos y de escritorio: 26 px de alto, 12 px de texto, sin sombra.
- **Shape:** esquinas cortas (3px).
- **Primary:** relleno `accent`, texto `on-accent`, peso 600. Una por superficie (Render IA). Hover: el azul se mezcla un 12 % hacia el texto.
- **Secondary:** fondo de campo con borde `border-focus`; hover a `bg-panel-hover`. Exportar y las acciones de diálogo.
- **Ghost:** sin borde ni fondo, texto secundario; hover con fondo de panel; activo (herramienta armada) con `accent-muted` y texto azul.
- **Peligro / armado:** texto `danger` con borde al 40 %.
- **Tamaños:** `btn-sm` 24 px; botones de icono cuadrados; iconos lineales de 16 px de un trazo.

### Inputs / Fields
- **Style:** fondo `bg-input`, borde `border-focus`, 3px, 26 px de alto. Unidad en mono dentro del campo.
- **Focus:** borde azul más anillo de 1 px azul (`box-shadow: 0 0 0 1px`).
- **Error:** borde y anillo `danger`.

### Segmented Control
Grupo con borde de campo sin separación entre opciones; la opción activa toma `accent-muted`, texto azul y peso 600.

### Navigation
- **Pestañas del panel:** banda `bg-raised` de 32 px; pestaña activa con fondo de panel, borde de 1 px y peso 600, unida al cuerpo. Contador en mono 11 px, azul solo en la pestaña activa.
- **Menús:** panel con borde, 4px, sombra flotante; ítems de 28 px, hover `accent-muted` e icono azul.

### Collapsible Sections (firma)
Cabecera en banda `bg-raised` de 28 px, título 12/600, chevron que gira −90° al plegar, dato lateral en 11 px tabular; cuerpo con 10 px de relleno. Es la «tray» de SketchUp del inspector.

### Layer Table (firma)
Lista de capas como tabla de una línea: cabecera Capa / Altura / Tris en banda de 26 px, columnas numéricas a la derecha (64 y 40 px) con cifras tabulares. Cada fila: ojo, muestra de color, nombre (botón que selecciona), altura, triángulos compactos y aislar (visible al pasar o enfocar). Una segunda línea de edición de altura aparece solo en las capas que se pueden reconvertir. Fila seleccionada: `accent-muted` con filo azul de 2 px; capa oculta al 40 % de opacidad.

### Status Bar
24 px, fondo de panel, mono 11 px en `text-tertiary`, valores en `text-primary` 600 separados por filetes de 1 px; FPS bajos en `warning`.

### View Label y View Cube
Etiqueta de vista arriba a la izquierda, 22 px, panel al 85 % sobre el visor, borde solo en hover. Cubo de vistas con caras de panel, rótulos mono 7,5 px y hover azul; aguja norte azul.

### Dialogs y ventana de inicio
Diálogos: tarjeta de panel con borde, 6px, sombra flotante sobre `--overlay`; cabecera con filete inferior. Ventana de inicio: tarjeta de 920 px con lateral en banda (marca, título display, guía, atajos) y cuerpo con zona de arrastre y ejemplos; una columna en ≤820 px.

## Do's and Don'ts

### Do:
- **Do** mantener la fila de 26 px (`row-h`) como unidad de altura de controles y filas.
- **Do** reservar `accent` para la selección y para una sola acción primaria (Render IA); todo lo demás es secundario o fantasma.
- **Do** dar a cada color su valor claro y oscuro, y usar texto oscuro (`on-accent-dark`) sobre el azul de relleno en tema oscuro.
- **Do** formatear toda cifra en es-ES y alinear columnas numéricas a la derecha con cifras tabulares.
- **Do** usar la monoespaciada solo para medidas, unidades, extensiones y código.
- **Do** expresar jerarquía con bandas `bg-raised`, peso 600 y filetes de 1 px.

### Don't:
- **Don't** usar tarjetas redondeadas, degradados, píldoras ni tipografía display fuera del título de inicio y la guía.
- **Don't** poner sombra en paneles, filas o botones: solo en lo que flota.
- **Don't** usar rojo, ámbar o verde sin un significado de estado.
- **Don't** volver a la identidad del porfolio (fondo salvia #e2e3de, azul pizarra #476185, Space Grotesk/Inter).
- **Don't** superar 6 px de radio.
