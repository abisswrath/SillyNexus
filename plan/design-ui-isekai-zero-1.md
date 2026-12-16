---
goal: 'Estudiar la interfaz de Isekai Zero como referencia para SillyNexus'
version: '1.0'
date_created: '2026-12-16'
last_updated: '2026-12-16'
owner: 'SillyNexus'
status: 'Planned'
tags: ['design', 'ui', 'accesibilidad', 'roleplay']
---

# Introduction

![Status: Planned](https://img.shields.io/badge/status-Planned-blue)

**Plan futuro de inspiración visual para SillyNexus.** El objetivo es entender qué facilita crear una historia, entrar en una escena y volver a escribir sin perder el hilo. Isekai Zero es la referencia de interacción; SillyNexus conserva su identidad, su código y sus recursos. Este documento no presupone que ya se hayan observado las pantallas ni autoriza un rediseño completo.

**Por dónde empezar:** abrir el panel de personaje a mitad de una respuesta, consultar la mochila y volver al borrador. Comparar qué permanece visible, qué se desplaza, dónde queda el foco y si se recupera la posición de lectura. Es el primer recorrido porque reúne narración, controles, movimiento y uso móvil.

## 1. Requirements & Constraints

- **REQ-001**: Estudiar las siete superficies de la matriz siguiente. Distinguir lo observado directamente, lo documentado por el producto y lo que solo es una hipótesis.
- **REQ-002**: Registrar la jerarquía visual y la secuencia completa de cada interacción, no solo su estado final. Comparar a 360 × 800, 768 × 1024 y 1440 × 900 píxeles CSS, con zoom del 100 %.
- **SEC-001**: Usar páginas públicas, documentación oficial o material propio autorizado y anonimizado. No publicar capturas ajenas, datos de cuenta, conversaciones privadas, credenciales, archivos de tráfico ni rutas del equipo. Si una vista no está disponible, marcarla como «sin evidencia» y continuar con las demás.
- **CON-001**: No trasladar código, hojas de estilo, ilustraciones, iconos ni textos propietarios. Traducir las observaciones a requisitos de comportamiento y resolverlos con componentes y recursos propios.
- **CON-002**: Mantener la navegación por páginas fuera de la partida y reservar el lateral para narración. Conservar las capas actuales de fondo y figura, sin música, TTS ni nuevas llamadas de IA por abrir, cerrar o animar una vista.
- **CON-003**: No cambiar con este trabajo el cifrado, la sincronización, los prompts, los proveedores ni la frecuencia de Sheet AI. Mantener el coste bajo cada mensaje y los ajustes independientes de la cabecera.
- **GUD-001**: En el creador, priorizar completar y guardar el borrador. En el lector, priorizar el texto, la agencia del jugador y el regreso al punto de lectura.
- **PAT-001**: Partir de los colores, tipografías y tiempos de `:root` en `src/styles.css:1–12`. Reutilizar `Drawer` y `handleTablistKeyDown` de `src/components/common.tsx:64–132` donde corresponda.

### Matriz de observación

| Superficie | Recorrido en SillyNexus | Qué contrastar con la referencia | Punto de partida en v0.12.1 |
|---|---|---|---|
| Biblioteca | Buscar una historia, abrirla y volver | Jerarquía de portada, título, estado de guardado y acción principal; lista vacía y título largo | `src/components/StoriesPanel.tsx:84` · `StoriesPanel` |
| Creación | Escribir una premisa, vincular una persona, cambiar de pestaña y revisar el borrador | Progreso, campos obligatorios frente a opcionales, previsualización, conservación de datos y errores | `src/components/StorylineCreator.tsx:104` · `StorylineCreator`; `src/components/CharacterLibrary.tsx:427` · `CharacterLibraryPage` |
| Narración | Escribir, recibir texto progresivo, detener y retomar | Ancho de lectura, jerarquía del mensaje, teclado, desplazamiento y visibilidad del borrador | `src/components/Composer.tsx:63` · `Composer`; `src/components/TurnView.tsx:116` · `TurnView` |
| Teatro | Ocultar y recuperar el texto; cambiar de figura y de fondo | Encuadre, contraste, tiempo hasta mostrar la nueva imagen y continuidad ante carga lenta | `src/components/Scene.tsx:138` · `Scene`; `src/components/TheaterMode.css:4` |
| Modelos y ajustes | Comparar rutas, cancelar y volver | Qué valores se heredan, cuáles se aplican al confirmar y cómo se distingue coste desconocido de cero | `src/components/ModelPicker.tsx:159` · `ModelPicker`; `src/components/StorySettings.tsx:338` · `StorySettings` |
| Fichas e inventario | Abrir personaje, consultar equipo, revisar un cambio y cerrar | Diferenciar dato actual, propuesta y cambio confirmado; foco y posición del lector | `src/components/CharacterPanel.tsx:80` · `CharacterPanel`; `src/components/SheetsPanel.tsx` |
| Menús y acciones | Abrir acciones de un mensaje, cancelar y volver a escribir | Acción frecuente frente a destructiva, descubrimiento táctil, cierre exterior y Escape | `src/components/TurnView.tsx:116` · `TurnView`; `src/components/common.tsx:89` · `Drawer` |

## 2. Implementation Steps

### Implementation Phase 1

- **GOAL-001**: Documentar una comparación por superficie y tamaño. Salida: 21 filas en `plan/ui-observaciones-1.md`, incluidas las filas sin evidencia. Las dos tareas se pueden ejecutar en paralelo.

| Task | Description | Completed | Date |
|------|-------------|-----------|------|
| TASK-001 | En la sección «Referencia» de `plan/ui-observaciones-1.md`, registrar por fila la fuente y fecha, ventana, estado inicial, acción, resultado y tipo de evidencia de Isekai Zero. En vistas autorizadas usar Elementos, estilos calculados y Animaciones del navegador para medir espaciado, tipografía, contraste, duración y curva. No deducir tiempos de una captura estática. | | |
| TASK-002 | En la sección «SillyNexus» del mismo archivo, repetir los recorridos sobre la revisión indicada en DEP-001, con una partida sintética. Anotar número de acciones, elemento con foco, posición de lectura, contenido del borrador y estado antes y después. Identificar cada fila por superficie y ancho. | | |

### Implementation Phase 2

- **GOAL-002**: Tras TASK-001 y TASK-002, convertir las diferencias en decisiones de diseño propias. Salida: siete decisiones y una ficha de interacción completa para el recorrido inicial.

| Task | Description | Completed | Date |
|------|-------------|-----------|------|
| TASK-003 | Añadir «Decisiones» a `plan/ui-observaciones-1.md`. Para cada superficie registrar problema del jugador, evidencia, patrón útil, componente local, coste de interacción y decisión: conservar, adaptar o aplazar. Aplazar si falta evidencia; no sustituir una solución local que ya cumpla la misma función. | | |
| TASK-004 | Especificar en «Movimiento y foco» de `plan/ui-observaciones-1.md` la apertura y cierre de `CharacterPanel`: disparador, elemento fijo, desplazamiento, duración, interrupción, foco inicial, Tab, Escape y retorno al disparador. Definir también el estado final sin animación y la diferencia entre lateral fijo y modal. | | |

### Implementation Phase 3

- **GOAL-003**: Solo tras TASK-003, TASK-004 y aprobación del alcance del primer prototipo, comparar una implementación original con la versión de partida. No extenderla a otras superficies sin una decisión propia para cada una.

| Task | Description | Completed | Date |
|------|-------------|-----------|------|
| TASK-005 | Si la decisión es adaptar, limitar el primer prototipo a `CharacterPanel` en `src/components/CharacterPanel.tsx`, `src/components/ProtagonistPanel.css` y la gestión de foco compartida de `src/components/common.tsx`. Conservar el lateral fijo y hacer que solo la superposición móvil contenga el foco. No modificar la lógica de inventario. | | |
| TASK-006 | Ampliar `tests/browser/sheets.pw.ts` con el recorrido de apertura, consulta y cierre durante una respuesta simulada. Comprobar TEST-002 y TEST-003 sin llamar a un proveedor real. Redactar los casos antes o durante TASK-005. | | |
| TASK-007 | Tras TASK-005 y TASK-006, comparar el antes y el después de SillyNexus en los tres tamaños y registrar resultados de TEST-001 a TEST-004 en `plan/ui-observaciones-1.md`. Conservar el diseño anterior si se pierde contenido o aumenta el número de acciones para volver al borrador. | | |

## 3. Alternatives

- **ALT-001**: Reproducir pantallas píxel a píxel. Se descarta porque no demuestra que las interacciones funcionen mejor ni respeta necesariamente la identidad del producto.
- **ALT-002**: Rediseñar todas las páginas de una vez. Se descarta porque dificultaría aislar regresiones en lectura, edición y navegación.

## 4. Dependencies

- **DEP-001**: [SillyNexus v0.12.1](https://github.com/abisswrath/SillyNexus/tree/5087200178c75dcceb475c34e032fb4a5d476d57) es la base de las referencias de línea. Al retomar el trabajo, registrar el commit vigente y localizar de nuevo los componentes por nombre.
- **DEP-002**: Para comprobar SillyNexus, Node.js 24 o superior, dependencias del proyecto y el entorno local de Playwright de `tests/browser/server.ts`. Para estudiar la referencia basta con las fuentes autorizadas disponibles.

## 5. Files

- **FILE-001**: `plan/ui-observaciones-1.md` será el registro futuro de medidas y decisiones. No contiene ni requiere material privado.
- **FILE-002**: `src/components/CharacterPanel.tsx`, `src/components/ProtagonistPanel.css` y `src/components/common.tsx` delimitan el posible primer prototipo. El resto de componentes de la matriz son referencias de estudio.
- **FILE-003**: `tests/browser/sheets.pw.ts`, `tests/browser/phone-scene.pw.ts` y `tests/browser/streaming.pw.ts` cubren panel, escena y respuesta progresiva.

## 6. Testing

- **TEST-001**: Comprobar que existen 21 combinaciones únicas de superficie y ancho, siete decisiones y una fuente o indicación «sin evidencia» por fila. No presentar hipótesis como mediciones.
- **TEST-002**: En modo superpuesto, el foco entra en el panel, Tab y Mayús+Tab permanecen dentro y Escape lo devuelve al disparador. En modo fijo se puede navegar al lector. Ninguna ventana presenta desplazamiento horizontal de la página.
- **TEST-003**: Con una respuesta simulada en curso, abrir y cerrar la mochila no inicia ninguna petición adicional a `/api/generate`, no altera el borrador ni pierde fragmentos. Con lectura pausada se conserva el mismo párrafo visible. Repetir con movimiento reducido.
- **TEST-004**: Ejecutar `npm run test:browser:parallel -- sheets.pw.ts phone-scene.pw.ts streaming.pw.ts` con los dobles locales del repositorio. Comparar los resultados con la base y registrar por separado cualquier fallo anterior.

## 7. Risks & Assumptions

- **RISK-001**: Las vistas de referencia pueden variar por versión o dispositivo. Registrar fecha y procedencia, y no inferir una interacción que no se haya podido observar.
- **RISK-002**: Una transición puede ocultar una espera de la aplicación. Medir por separado la reacción al clic, la duración visual y el momento en que vuelve a ser posible escribir.
- **ASSUMPTION-001**: La fidelidad buscada es la del recorrido y la facilidad de uso. Los valores de diseño y la implementación final son propios de SillyNexus.

## 8. Related Specifications / Further Reading

- [Auditoría de producto y código](Auditoria-SillyNexus.md): priorizar F02, F06, F10, F15 y F27 antes de atribuir problemas funcionales a la apariencia.
- [Coste y caché](Coste-y-cache.md): separar gasto de inferencia y latencia de la interfaz.
- [Comparativa de RP](Comparativa-RP.md): referencias de producto, agencia del protagonista y presentación de escenas.
- [Mapa de los archivos de v0.12.1](Mapa-SillyNexus.csv): localizar componentes, pruebas y hallazgos relacionados.
- Isekai Zero: [vista de conversación](https://docs.isekaizero.ai/books/your-guide-to-isekai-zero/page/chat-overview) y [modo novela visual](https://docs.isekaizero.ai/books/your-guide-to-isekai-zero/page/visual-novel-mode).
- W3C: [comportamiento de los diálogos modales](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/).
