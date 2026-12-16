---
goal: 'Registro de observaciones comparativas y decisiones de diseño UI (Isekai Zero vs SillyNexus v0.12.1)'
version: '1.0'
date_created: '2026-12-16'
last_updated: '2026-12-16'
owner: 'SillyNexus'
status: 'Phase 1 & 2 Complete'
tags: ['design', 'ui', 'accesibilidad', 'roleplay', 'observaciones']
---

# Observaciones de interfaz y decisiones de diseño (SillyNexus)

Registro estructurado según `plan/design-ui-isekai-zero-1.md` (`GOAL-001`, `GOAL-002`, `SEC-001`, `CON-001`).

- **Base SillyNexus:** commit `5087200178c75dcceb475c34e032fb4a5d476d57` (v0.12.1).
- **Fuentes de referencia observadas (16/12/2026):** sesiones locales de inspección DOM/CSS/layout sobre interfaz pública y autenticada del propio autor en escritorio (`2515×1316` CSS px, zoom 100 %, 233 estados en 25 rutas) y móvil emulado (`440×956` CSS px, zoom 100 %, 86 estados en 13 rutas), más documentación oficial enlazada en `design-ui-isekai-zero-1.md`. No se adjuntan capturas ajenas, credenciales, conversaciones privadas ni código propietario (`SEC-001`, `CON-001`).
- **Nota de cobertura por ancho:** el tamaño intermedio **`768×1024`** no se recorrió directamente en la referencia y se marca explícitamente como «sin evidencia» conforme a `REQ-001` y `TEST-001`.

---

## Referencia (Isekai Zero — comportamiento observado)

Arquitectura técnica observada: SPA construida sobre **React Native Web** (layout 100 % flex, tipografía `Roboto` + iconos vectoriales, paleta oscura azul noche `rgb(2, 9, 32)` / `rgb(17, 18, 60)` con acentos violeta/ámbar, transiciones ligeras `opacity 0.2s linear` y `0.25s ease`). Accesibilidad semántica limitada en escritorio (escaso uso de `role="dialog"` y nombres accesibles en controles táctiles).

| Superficie | Tamaño objetivo | Evidencia y fuente (2026-12-16) | Estado inicial → Acción → Resultado observado |
|---|---|---|---|
| Biblioteca | 360×800 | Observación directa (`440×956`, `/chats`, `/`) | Tarjetas en 1 columna con portada vertical, extracto reciente y barra inferior flotante tipo píldora (5 iconos). Un toque abre la partida. |
| Biblioteca | 768×1024 | Sin evidencia | Sin evidencia en ancho intermedio. |
| Biblioteca | 1440×900 | Observación directa (`2515×1316`, `/chats`) | Barra lateral izquierda fija (`Home · Explore · Creation · Chats · Profile`), buscador superior y grid de 2 columnas con portada, extracto, fecha y botón directo `▶` + historial. |
| Creación | 360×800 | Observación directa (`440×956`, `/storylines/new/edit`, `/characters/new/edit`) | Cabecera fija `Cancel · Título · Guardar`, pestañas horizontales (`Story · Media · Casts · Advanced · Publish`), campos en 1 columna y toggle `Advanced Mode`. |
| Creación | 768×1024 | Sin evidencia | Sin evidencia en ancho intermedio. |
| Creación | 1440×900 | Observación directa (`2515×1316`, `/storylines/new/edit`, `/storylines/new/functions`, `/characters/new/edit`) | Columna centrada con pestañas superiores; en `Advanced Mode` avisa explícitamente de que la descripción visible para el usuario no se envía a la IA; en `Functions` ofrece presets (`5e Lite`, `5e Advanced`, `Dating Sim`, `Survival`), estado (`Default Off / On / Required`) y **Token Summary** en vivo. En personajes incluye pestaña `Sheets` (`Stats / Inventory / Skills / Custom` + `Paste schema`). |
| Narración | 360×800 | Observación directa (`440×956`, `/chats/:id`) | Cabecera mínima de 1 fila (`← Título · 🔍 · 👁 · ⚙`). Cuerpo a ancho completo con acordeón `Thought for X.Xs`, tarjetas inline de `stats updated` y `supporting rolls`, barra `Continue / Retry / Erase` y compositor inferior con 4 botones rápidos (`"`, `*`, `/`, expandir). |
| Narración | 768×1024 | Sin evidencia | Sin evidencia en ancho intermedio. |
| Narración | 1440×900 | Observación directa (`2515×1316`, `/chats/:id`) | Layout en 3 columnas cuando Settings está abierto: retrato/escena a la izquierda, columna de lectura centrada con diálogos en ámbar/naranja y panel de ajustes acoplado a la derecha (`Show settings by default`). |
| Teatro | 360×800 | Observación directa (`440×956`, `/chats/:id` + botón ojo `👁`) | Fondo y figura tras el texto con opacidad ajustable desde `UI/UX`; botón ojo en cabecera conmuta visibilidad del texto sobre la escena. |
| Teatro | 768×1024 | Sin evidencia | Sin evidencia en ancho intermedio. |
| Teatro | 1440×900 | Observación directa (`2515×1316`, `/chats/:id`) | Panel vertical de escena/personaje a la izquierda con rótulo del hablante abajo y slider `Background Image Opacity` en `UI/UX`. |
| Modelos y ajustes | 360×800 | Observación directa (`440×956`, `/chats/:id/settings`, `/chats/:id/llms`) | Pantalla completa de ajustes con pestañas `Overview · History · Adaptation · Gallery · UI/UX`, tarjeta de modelo con coste de entrada/salida, `Estimated Context` vs `Context Limit`, toggle `AI Control Behavior` separado de `Continue Behavior`, y pestaña `UI/UX` con presets de color de lectura y vista previa en vivo. |
| Modelos y ajustes | 768×1024 | Sin evidencia | Sin evidencia en ancho intermedio. |
| Modelos y ajustes | 1440×900 | Observación directa (`2515×1316`, `/chats/:id`, `/storylines/llm-picker`) | Ajustes acoplados a la derecha en partida (`Overview · History · Adaptation · Gallery · UI/UX`); selector de LLMs con filtros de nivel (`All · Standard · Free`) y chips de proveedor. |
| Fichas e inventario | 360×800 | Observación directa (`440×956`, `/chats/:id`, `/chats/:id/codex`) | Actualizaciones de ficha aparecen como tarjetas compactas plegables dentro del hilo (`Alex · stats updated`) y registros persistentes viven en Codex con badge `LIVE` y contador exacto de tokens (`85 tokens`, `172 tokens`). |
| Fichas e inventario | 768×1024 | Sin evidencia | Sin evidencia en ancho intermedio. |
| Fichas e inventario | 1440×900 | Observación directa (`2515×1316`, `/chats/:id`, `/chats/:id/codex`, `/characters/new/edit`) | Tarjetas inline de deltas de stats + Codex con contador de tokens por entrada y distinción explícita entre entrada solo lectura (índice) y `LIVE` (siempre completa en contexto). |
| Menús y acciones | 360×800 | Observación directa (`440×956`, `/chats/:id`, clic en mensaje e `Info`) | Tocar un mensaje abre acciones; tocar el pie de estadísticas abre modal **`Usage Details`** con pestañas por llamada (`(LLM) Message`, `(LLM) Media Picker`), tabla limpia con proveedor, modelo, `Finish Reason`, `Total Elapsed`, `TPS`, `Prompt/Output/Reasoning/Cached (%)` y `Total Tokens`. |
| Menús y acciones | 768×1024 | Sin evidencia | Sin evidencia en ancho intermedio. |
| Menús y acciones | 1440×900 | Observación directa (`2515×1316`, `/chats/:id`) | Mismo modal estructurado `Usage Details` por llamada y barra directa `Continue / Retry / Erase` sobre el compositor; baja cobertura de foco por teclado. |

---

## SillyNexus (línea base v0.12.1 — commit `5087200`)

| Superficie | Tamaño | Estado base observado en v0.12.1 | Brecha principal detectada |
|---|---|---|---|
| Biblioteca | 360×800 | Página independiente (`StoriesPanel.tsx`), 1 columna, sin overflow horizontal. | Separar mejor navegación principal y resumen visual de historia. |
| Biblioteca | 768×1024 | Grid fluido responsivo en página completa. | Coherente; mantener estructura actual. |
| Biblioteca | 1440×900 | Página de tarjetas con estado de cifrado/local y búsqueda. | Coherente; conservar separación página vs lector (`CON-002`). |
| Creación | 360×800 | `StorylineCreator.tsx` con 6 pestañas (`Story · Architect · Media · Casts · Advanced · Save`). | En `Advanced` solo hay 2 switches básicos (`Sheets` y `Menus`); faltan **Paquetes de Expansión** con presets e impacto en tokens. |
| Creación | 768×1024 | Mismo flujo adaptativo de 6 pestañas. | Igual: integrar Paquetes de Expansión y estimación real (`F16`). |
| Creación | 1440×900 | Editor amplio con barra de progreso VN y `Token Summary` en `Save`. | `Token Summary` solo suma 5 campos de autor (`F16`); faltan toggles por paquete de expansión. |
| Narración | 360×800 | `Composer.tsx` ya dispone de `❞`, `✳`, `/`, `⤢`, `Continue`, `Impersonate`, `Retry`, `OOC`, `Erase`. | Botones de formato pequeños en móvil (`<44px`, `F27`); falta ocultar `Impersonate` si el paquete está apagado. |
| Narración | 768×1024 | Lector centrado (`70ch`) + escena colapsable. | Sin overflow horizontal; conservar ancho de lectura. |
| Narración | 1440×900 | Lector centrado + `CharacterPanel` fijo opcional a la izquierda (`>=1200px`). | Faltan colores de lectura personalizables con vista previa en `UI/UX`. |
| Teatro | 360×800 | `Scene.tsx` + `TheaterMode.css` con 1 fondo + 1 figura y slider de opacidad de fondo móvil. | Conservar arquitectura actual (`CON-002`). |
| Teatro | 768×1024 | Modo `reader` y `theater` con capas locales sin llamadas extra. | Conservar. |
| Teatro | 1440×900 | Modo `reader` clásico y `theater` inmersivo con degradado y vista previa. | Conservar. |
| Modelos y ajustes | 360×800 | `StorySettings.tsx` en `Drawer` a pantalla completa con 6 pestañas (`Overview · Visuals · Gallery · UI/UX · History · Connection`). | Sistemas dispersos en acordeones; falta pestaña unificada de **Paquetes de Expansión** y personalización de colores de lectura en `UI/UX`. |
| Modelos y ajustes | 768×1024 | `Drawer` lateral con las 6 pestañas. | Igual: centralizar activación/desactivación de capacidades por historia en Paquetes de Expansión. |
| Modelos y ajustes | 1440×900 | `Drawer` amplio con `ModelPicker`, `ProviderPicker` e Inspector. | Igual + añadir presets de lectura con vista previa en vivo en `UI/UX`. |
| Fichas e inventario | 360×800 | `CharacterPanel.tsx` como overlay (`role="dialog" aria-modal="true"`), pero **sin `tabIndex={-1}` ni trampa de foco `Tab`** (`F15`). | **Defecto confirmado (`F15`):** el foco se queda en el disparador y `Tab` sale al lector detrás del diálogo. |
| Fichas e inventario | 768×1024 | `CharacterPanel` en variante `overlay` (`<1200px`). | Mismo fallo de contención de foco `F15`. |
| Fichas e inventario | 1440×900 | `CharacterPanel` fijo a la izquierda (`variant="fixed"`), sin atrapar foco. | Correcto en fijo; al abrir/cerrar no inicia llamadas extra ni borra borrador. |
| Menús y acciones | 360×800 | `TurnView.tsx` muestra `<details className="turn-metrics">` en texto plano inline. | Difícil comparar múltiples rondas (Narración vs Media vs Sheet AI) y ver caché % de un vistazo. |
| Menús y acciones | 768×1024 | Mismo bloque `<details>` desplegable bajo cada turno. | Un modal estructurado **Usage Details** con pestañas por llamada mejora claridad sin saturar el lector. |
| Menús y acciones | 1440×900 | Mismo bloque `<details>` + menú contextual de mensaje (`⋯`). | Adaptar modal **Usage Details** con foco atrapado y teclado (`Escape`). |

---

## Decisiones (TASK-003 — 7 superficies)

| Superficie | Problema del jugador | Patrón útil observado | Componente local en SillyNexus | Coste de interacción | Decisión |
|---|---|---|---|---|---|
| **1. Biblioteca** | Escaneo rápido entre historias y acceso directo. | Tarjetas con portada y contexto claro. | `src/components/StoriesPanel.tsx` | 0 llamadas extra | **Conservar** página independiente (`CON-002`) y pulir solo cuando se aborden mejoras de biblioteca. |
| **2. Creación** | Activar o apagar capacidades (memoria, codex, fichas, menús, funciones) sin tocar 6 pantallas. | Presets de 1 clic + toggles por sistema + **Token Summary** en vivo. | `src/components/StorylineCreator.tsx`, `src/components/ExpansionPacksPanel.tsx` | 0 llamadas extra | **Adaptar:** introducir **Paquetes de Expansión** con presets e impacto en tokens/llamadas. |
| **3. Narración** | Comodidad táctil en móvil y barra limpia sin botones de sistemas desactivados. | Compositor táctil ergonómico + lectura personalizable. | `src/components/Composer.tsx`, `src/styles.css` | 0 llamadas extra | **Adaptar:** áreas táctiles `44px` en móvil (`F27`) y mostrar `Impersonate` solo si su paquete está activo. |
| **4. Teatro** | Mantener continuidad visual sin añadir latencia ni llamadas nuevas. | Opacidad de fondo configurable y conmutador de texto. | `src/components/Scene.tsx`, `src/components/TheaterMode.css` | 0 llamadas extra | **Conservar** la solución actual (`CON-002`); ya resuelve 1 fondo + 1 figura localmente. |
| **5. Modelos y ajustes** | Activar/desactivar sistemas por historia y personalizar colores de lectura con feedback inmediato. | Pestaña de **Paquetes/Capacidades** con toggles claros + pestaña **UI/UX** con presets y vista previa en vivo. | `src/components/StorySettings.tsx`, `src/core/packs.ts`, `src/core/readingTheme.ts` | 0 llamadas extra | **Adaptar:** añadir pestaña `Packs` en `StorySettings` y personalizador de colores de lectura en `UI / UX`. |
| **6. Fichas e inventario** | En móvil/tablet `<1200px`, el foco se escapa del panel de personaje (`F15`). | Contención estricta de diálogo modal al superponerse y panel lateral libre en escritorio ancho. | `src/components/CharacterPanel.tsx`, `src/components/common.tsx` | 0 llamadas extra | **Adaptar (prioridad inmediata):** reutilizar `useFocusTrap` compartido en `variant="overlay"`, añadir `tabIndex={-1}` y mantener libre `variant="fixed"`. |
| **7. Menús y acciones** | En turnos con Narración + Selector visual + Sheet AI, cuesta distinguir qué llamada consumió cada token o caché. | Modal **`Usage Details`** estructurado con pestañas por llamada y caché % legible. | `src/components/TurnView.tsx`, `src/components/UsageDetailsModal.tsx` | 0 llamadas extra | **Adaptar:** añadir botón `Details` en el pie de turno que abre modal accesible con pestañas por llamada. |

---

## Movimiento y foco — Especificación de `CharacterPanel` (TASK-004)

| Aspecto | Variante fija (`variant="fixed"`, `>=1200px` fuera de Teatro) | Variante superpuesta (`variant="overlay"`, móvil `<1200px` o Teatro) |
|---|---|---|
| **Disparador** | Botón `Character` en `Composer.tsx` (`aria-expanded`). | Mismo botón `Character` (o píldora HUD en móvil). |
| **Elemento fijo / desplazamiento** | Columna izquierda fija junto al lector; no bloquea el desplazamiento ni la escritura del lector. | Scrim semitransparente fijo (`position: fixed; inset: 0; z-index: 50`) con hoja deslizante sobre el lector. El scroll del lector permanece intacto detrás. |
| **Duración y curva** | Transición opcional del layout con `--dur-base` (`280ms`, `--ease-out`). | Entrada con `fade-in` (`--dur-base` / `280ms`, `--ease-out`). |
| **Estado con movimiento reducido** | Cambio instantáneo sin transición (`prefers-reduced-motion: reduce` / `motion="reduced"`). | Aparición instantánea en posición final, sin desplazamiento animado. |
| **Interrupción** | Pulsar el botón de colapsar o `Character` cierra de inmediato sin cancelar una respuesta en curso ni tocar el borrador. | Clic en scrim, botón cerrar o `Escape` desmonta inmediatamente sin alterar el borrador ni disparar peticiones. |
| **Foco inicial** | Permanece donde estaba el usuario (no secuestra foco al lector). | Al montar, el foco entra inmediatamente al `<aside tabIndex={-1} role="dialog" aria-modal="true">`. |
| **Navegación `Tab` / `Shift+Tab`** | Libre entre panel, lector y compositor. | Contenida estrictamente dentro de los controles visibles del panel mediante `useFocusTrap` compartido en `src/components/common.tsx`. |
| **Cierre con `Escape` y retorno** | No intercepta `Escape` globalmente. | `Escape` cierra el panel y devuelve el foco exactamente al elemento disparador previo (`prev?.focus()`). |
