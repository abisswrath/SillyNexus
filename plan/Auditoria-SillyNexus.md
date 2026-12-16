# SillyNexus 0.12.1 · Auditoría de producto y código

**Decisión: proteger la partida antes de añadir más automatización.** En una historia sin contraseña, una edición guardada en el dispositivo desapareció después de fallar su subida y llegar una versión posterior desde otro dispositivo. También pude revertir una corrección manual de la ficha al aceptar una propuesta sobre otro campo. Son fallos de continuidad que un modelo narrativo mejor no puede compensar.

La mejor parte del producto es que se puede **jugar sin pedir permiso al modelo para cada cambio de estado**. Mantendría una petición narrativa sin herramientas, fichas de texto opcionales, menús locales, modos de agencia del protagonista y las capas actuales de fondo y figura. La oportunidad frente a SillyTavern es que el jugador no tenga que aprender a configurar extensiones para conseguir una campaña coherente y barata.

**Primera medida para quien ya juega:** si falla la sincronización de una historia sin contraseña, conserva una exportación local antes de volver a sincronizar o de modificarla desde otro dispositivo. El JSON legible contiene la propia historia: guárdalo en un lugar privado. Una respuesta 503 por sí sola no borró nada. No reproduje esta pérdida en las bóvedas cifradas.

| Pregunta | Resultado útil |
|---|---|
| ¿Dónde ahorraría primero? | En las llamadas auxiliares. Con fichas, imágenes y memoria, la simulación de 60 turnos pasó de 182 a 94 solicitudes. El ahorro proyectado fue del 31,5 al 36,1 % según la reutilización supuesta. La calidad de ambas configuraciones aún debe compararse jugando. |
| ¿Basta con conseguir más caché? | No. En 240 turnos, el historial íntegro tuvo un 98,73 % de prefijo común, pero con capítulos el coste proyectado fue un 26,64 % menor en el escenario de alta reutilización. Prefijo idéntico no significa lectura facturada. |
| ¿Qué copiaría como idea de producto? | El motivo de inclusión de NovelAI, las prioridades de World Info, la reversión de MemoryBooks, el control de Continue de Isekai Zero y la selección local de voces de GroupWorld. No instalaría un agente adicional por función. |
| ¿Se puede confiar en los indicadores? | No siempre. El creador estimó 1.014 tokens; aplicando la misma aproximación a los mensajes de la primera petición resultaron 5.919. Un único intento de Sheet AI cancelado contó dos veces como desconocido. |
| ¿Está todo probado? | No. 1.097 pruebas de Vitest pasaron en la ejecución completa final. En Playwright: 118 pasaron y 9 fallaron. Tres de los fallos de navegación se aislaron con recorridos independientes que sí restauraron las historias. |

**Material de apoyo:** [Costes, rutas y experimentos](Coste-y-cache.md) · [Comparativa de productos, extensiones y evaluación de RP](Comparativa-RP.md) · [Mapa de los 435 archivos](Mapa-SillyNexus.csv) · [Plan futuro de estudio de la interfaz de Isekai Zero](design-ui-isekai-zero-1.md).

## Alcance y nivel de certeza

[Revisión fijada: `5087200178c75dcceb475c34e032fb4a5d476d57`](https://github.com/abisswrath/SillyNexus/tree/5087200178c75dcceb475c34e032fb4a5d476d57), etiqueta `v0.12.1`, coincidente con `main` al comprobarla. No modifiqué la aplicación, sus pruebas, su historial ni sus opciones de conexión.

| Área | Archivos medidos | Líneas físicas | Qué se hizo |
|---|---:|---:|---|
| `src` | 172 | 57.766 | Grafo desde `main.tsx`, inspección de flujos de narración, UI, persistencia, autoría, memoria y proveedores. Incluye CSS, utilidades de desarrollo y código generado. |
| `server` | 24 | 7.113 | Grafo desde `index.ts`, contratos de almacenamiento, telemetría, catálogo, transporte y funcionamiento local. |
| `scripts` | 6 | 743 | Generación de material, laboratorio y ejecución de navegador. |
| `tests` | 151 | 27.051 | 106 archivos de Vitest, 39 de Playwright y 6 auxiliares de código. |
| **Total de código inventariado** | **353** | **92.673** | Los otros 82 archivos versionados, incluidos configuración, ejemplos y recursos, están clasificados en el mapa. |

El mapa identifica responsabilidades, dependencias de entrada y puntos que conviene comprobar. **No equivale a una lectura manual de las 92.673 líneas ni a cobertura de ramas.** El análisis usa lectura completa automatizada de los archivos inventariados, revisión manual dirigida y reproducción de flujos de alto impacto. Una importación directa en un test no demuestra que ejercite todas las ramas; cero importaciones no significa que el código no se ejecute. Por ejemplo, el validador generado aporta 3.589 líneas y se debe revisar a partir de su esquema.

Los identificadores F01–F29 agrupan **1 bloqueo, 14 problemas importantes, 11 mejoras de fiabilidad y 3 de mantenimiento o acabado**. No son 29 fallos independientes de producción. Indico cuándo se trata de comportamiento intencional, discrepancia de documentación o riesgo no medido. Los ficheros de evidencia y `Reproducir.txt` pertenecen al paquete de diagnóstico `SillyNexus-0.12.1-auditoria.zip`, separado de estos documentos.

- **Navegador:** Edge automatizado, interfaz compilada, datos desechables, origen `127.0.0.1` y respuestas de generación simuladas. El móvil es una ventana emulada, no un teléfono físico.
- **Motor:** funciones reales de la revisión, entradas sintéticas y transporte controlado. **Servidor:** proceso real desechable y cliente de prueba; se indica dónde se simula una respuesta.
- **Código:** lectura de la ruta sin asegurar que se manifieste en todos los entornos. **Proyección:** hipótesis económica y no importe cobrado. No se hicieron inferencias de pago. Las consultas externas fueron a fuentes públicas y catálogos.

## P0 · Bloqueo de publicación

### F01. El servidor puede sustituir una edición pendiente sin conservar copia

**Servidor + controlador.** [Guardado y cola local](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/localStories.ts#L596-L645) · [reconciliación](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/localStories.ts#L475-L555) · [contrato del servidor](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/server/plainLibrary.ts#L239-L301) · `resultados-integridad.json`.

Creé una base común, guardé una variante A en el primer cliente, simulé un 503 en su subida y escribí o borré la revisión remota desde un segundo cliente HTTP. El servidor y su almacén eran reales; el almacenamiento del dispositivo usó el backend en memoria del proyecto. El cambio sintético fue un título para poder rastrear las revisiones sin copiar una partida real. Se reemplaza el registro completo.

| Condición de control | Estado del dispositivo tras sincronizar | Copias de A en el almacén de prueba |
|---|---|---:|
| 503 y nadie más escribe | A vuelve a subirse; remoto A | 1 |
| 503 y una edición B posterior | Local B, remoto B; sin aviso de versión nueva | 0 |
| 503, B posterior, cerrar A, sincronizar y reabrir | Local B, remoto B | 0 |
| 503 y un borrado remoto posterior | Se cierra y desaparece la copia local | 0 |
| Servidor modificado antes de subir A; devuelve 409 real | Local A, remoto B; conflicto visible | 1 |

**Causa.** El indicador de cambios pendientes se limpia al escribir localmente. Un 409 sí marca conflicto, un fallo transitorio no registra una obligación de entrega duradera. Al sincronizar, una revisión con fecha posterior o su marca de borrado puede ganar sin comparar ambas ramas con la última base confirmada. La etiqueta `both` solo indica que el ID existe en ambos sitios.

**Corrección.** Guardar historia y revisión pendiente juntas en IndexedDB. Un ACK solo libera la revisión que confirma, nunca una edición posterior. Si ambos lados se apartan de la base, conservar A y B, incluyendo imágenes, y ofrecer una decisión explícita. Si B es un borrado, ofrecer recuperar A como copia; no resucitar automáticamente una historia eliminada. El almacén de bóvedas ya tiene conceptos de base, copia de conflicto y verificación que sirven de referencia; no mezclar formatos ni mecanismos de protección.

**Aceptación:** repetir las cinco filas con IndexedDB real y reapertura del navegador; simular ACK tardío de A después de A2, dos pestañas, reloj desalineado y cambio de conexión. Ningún dato sin confirmar debe quedar sin copia recuperable.

## P1 · Integridad de la partida y coste

### F02. El envío rápido espera a la ficha y la ficha espera al envío

**Navegador.** [Final de Sheet AI](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/App.tsx#L588-L624) · [inicio de narración](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/App.tsx#L1008-L1043) · `resultados-ui.json → wait`.

Al enviar el turno 3 mientras terminaba la ficha del 2, liberé la respuesta simulada a los **48 ms**. La petición narrativa salió a los **8.035 ms**, con `20/20`, no `19/20`. El siguiente lote leyó los turnos 2 y 3 pese a que el 2 ya se había enviado. No es una medición de latencia del proveedor.

`run` reserva `busyRef` antes de esperar `sheetPromiseRef`. El trabajo de ficha no termina hasta que `busyRef` se libera. El temporizador rompe la espera circular pero no garantiza un estado actualizado. Además, el cronómetro del turno se reinicia después de la espera. **Separar** la reserva que evita dobles envíos de la fase en que la narración ya tiene una base inmutable. Dar salida al resultado de ficha antes de fijar esa base. Si se elige *Send now*, indicar qué versión se usó, sin relanzar rangos ya en curso.

**Aceptación:** una ficha lista antes del límite llega al siguiente prompt sin agotar los 8 s. Doble clic genera una sola narración; omitir la espera, cancelar y cambiar de historia no duplican lotes. Medir desde el clic hasta el primer texto y hasta la confirmación por separado.

### F03. Una propuesta de inventario deshace una corrección de salud

**Navegador, con lectura del servidor después de cada paso.** [Registro en segundo plano](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/App.tsx#L637-L686) · [Aplicar y Descartar](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/App.tsx#L729-L779) · [conciliación ya disponible](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/sheets.ts#L674-L736).

La propuesta eliminaba ocho objetos y no tocaba la salud. Antes de decidir, la mochila seguía intacta **pero ya había ocho entradas de historial**. Corregí manualmente HP de 20 a 17 y comprobé que se guardó.

| Decisión | Resultado observado | Resultado deseable |
|---|---|---|
| Aplicar | HP vuelve a 20; 16 entradas para 8 IDs distintos | HP 17, 8 eliminaciones confirmadas una sola vez |
| Descartar | HP 17 y mochila intacta, pero quedan 8 entradas | HP 17, mochila intacta, cero eliminaciones confirmadas |

La propuesta se guarda como lista completa y se instala después sin volver a conciliar. Guardar **base, operaciones y revisión objetivo**. Al aceptar, comparar base, presente y propuesta; para el mismo campo pedir elección, y para campos independientes conservar ambos trabajos. Persistir únicamente cambios efectivos. Al descartar, retirar la propuesta sin crear historial. Mostrar el diff completo, no solo [sus 12 primeras filas](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/TurnView.tsx#L325-L340). Repetir con una ficha eliminada y con una creación manual posterior a la propuesta.

### F04. El panel suma un punto que no llega al narrador

**Motor + navegador.** [Aplicar el cambio](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/panelActions.ts#L63-L80) · [calcular la diferencia](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/panelActions.ts#L163-L183) · [construir el turno](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/App.tsx#L1046-L1065).

`Strength 12 (+1 melee)` se ve como `13 (+1 melee)` pero hay cero cambios pendientes visibles y se envía 12. Con `Strength: 12 (+1 melee)` también falla; con `Strength 12` funciona. El cálculo de diferencia toma el último número, el bono. Reutilizar el mismo analizador del valor principal en edición, diferencia y vista. Verificar el indicador de cambio, puntos restantes, cuerpo enviado, guardado, deshacer y reintentar; no basta comprobar el texto tras el clic.

### F05. Dos objetos del mismo nombre pierden la identidad

**Motor.** [Desequipar](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/panelActions.ts#L82-L116) · [comparar equipo y cantidades](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/panelActions.ts#L184-L240) · `resultados-casos.json → double, locked, minus`.

Con dos anillos iguales el motor movió el de la ranura izquierda bloqueada, aunque la derecha estaba libre. La diferencia resultó vacía. En otro caso, equipar el segundo anillo produjo una nota de descarte. Tirar dos unidades de una pila de cuatro dejó dos, pero la nota no transmite la cantidad. El primer caso prueba el error de reproducción, no que se haya guardado ese movimiento aislado.

Referenciar ranura y ocurrencia o ID estable; validar bloqueo de línea y sección en el motor, no solo en el botón. Calcular deltas por cantidad. Si una acción antigua ya no es inequívoca, pedir confirmación. El total entre mochila y equipo debe conservarse salvo gasto explícito.

### F06. Editar mientras se genera puede costar una respuesta

**Navegador.** [Controles](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/CharacterPanel.tsx#L380-L418) · [protección de revisión](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/App.tsx#L837-L855) · `resultados-ui.json → edits`.

El botón de sumar Espíritu seguía activo. El sistema preservó la edición y el borrador, avisó de que no aplicaba la respuesta y quedó solo la apertura. **No quitar la comprobación de revisión.** Como cambio mínimo bloquear mutaciones durante la fase inmutable, no la lectura. Mejor: preparar acciones para el siguiente turno sin tocar la base ya enviada. Permitir rescatar la respuesta descartada como alternativa, nunca sobrescribir silenciosamente. No se observó un cobro real.

### F07. Extender una respuesta ya leída deja un hueco en Sheet AI

**Motor + integración por código.** [Extend](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/actions.ts#L217-L250) · [plan de pendientes](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/sheetAi.ts#L54-L104) · [después de la acción](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/App.tsx#L1190-L1203).

La ampliación entregó una cinta azul. Si el turno original ya se leyó, el plan marca cero pendientes y la petición de ficha del turno siguiente tampoco contiene el regalo. `extensionText` y `extensionOnly` existen; el cursor solo cuenta turnos. Registrar segmento leído por turno y versión. Si ya se leyó el original, procesar únicamente el añadido; de lo contrario procesar el conjunto una vez. Distinguir **Extend**, que añade texto al mismo turno, de **Continue**, que crea otro.

### F08. Cambiar de alternativa devuelve el texto, pero no necesariamente su contexto

**Motor.** [Construcción de alternativa](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/runTurn.ts#L300-L313) · [Retry y selección](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/actions.ts#L134-L215).

Tras cambiar una entrada del Codex, reintentar y volver a la primera alternativa, volvió la narración antigua con el bloque de lore del reintento. En otro caso, volver a una alternativa con `sheetUpdate.status = failed` adelantó `readToTurn` de 0 a 1 y dejó de haber una actualización automática pendiente. Una instantánea no acredita éxito.

Guardar con la versión su lore exacto, métricas de petición y cursor procesado. Restaurar el cursor según el resultado, no según exista una lista de fichas. Probar A → B → A, recarga, fallo, propuesta pendiente, apertura y edición de Codex. Cambiar de versión no debería requerir gastar otra llamada.

### F09. Lo que deja crear la interfaz no siempre sobrevive a la recarga

**Motor + guardado y lectura por el backend de prueba.** [Recorte por el principio](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/storage.ts#L61-L66) · [reparto](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/storage.ts#L209-L229) · [fichas, historial y acciones](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/storage.ts#L778-L850) · `resultados-contratos.json`.

| Entrada límite | Tras guardar y leer |
|---|---|
| Reparto de 41 con la protagonista en último lugar | 40, sin protagonista y una ficha con vínculo huérfano |
| 201 fichas | 200; falta la última |
| 101 acciones válidas de atributo | 100; la previsión de fuerza pasa de 102 a 101 |
| 205 cambios confirmados | Se conservan 1–200 en vez de los últimos 200. Deshacer el 205 funciona antes de guardar y falla al leer. |

Son datos construidos en el límite, no una estimación de frecuencia real. Una lectura recortada no implica que el JSON original en disco ya se haya truncado: el riesgo se consolida al guardar otra vez. Unificar validación al crear, editar, importar y reabrir. Evitar aceptar contenido que después se descarta. Para historiales rotativos conservar lo reciente y la procedencia necesaria; para personajes y acciones no recortar sin decisión del jugador.

### F10. Vincular un personaje a mano no equivale a importarlo por Architect

**Navegador.** [Lo que ofrece la biblioteca](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/CharacterLibrary.tsx#L312-L342) · [vínculo manual](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/StorylineCreator.tsx#L308-L328) · [vía Architect](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/StorylineCreator.tsx#L389-L410) · [vía reparto en partida](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/CastWing.tsx#L104-L124).

Creé una persona con HP 7/11, un cuaderno azul y 4.342 caracteres de descripción. Confirmé el contenido en el servidor. Al enlazarla desde *Casts*, la ficha quedó vacía y las notas se cortaron a 4.000; desapareció la pista final. Al activar fichas manualmente y guardar, apareció la plantilla de HP 20/20, 15 monedas y una mochila, no la ficha original. La biblioteca conservaba el original.

Crear una sola conversión de personaje reutilizable y usarla en los tres caminos. Para textos largos, ofrecer trasladar el excedente al Codex o editarlo antes de confirmar, como ya hace el [importador de tarjetas](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/characterCard.ts#L153-L179). Conservar ficha y vínculo sin activar una inferencia de pago si el jugador ha desactivado el seguimiento.

### F11. El aviso de sincronización del personaje se anticipa al servidor

**Navegador.** [Cola de subida](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/characterLibrary.ts#L504-L547) · [aviso](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/CharacterLibrary.tsx#L504-L509).

Un 503 simulado dejó cero personajes en el servidor, pero apareció «synced to server». El guardado local sí tuvo lugar. La pantalla usa el estado de conexión y el controlador no exige el resultado positivo del PUT en cola. Mostrar «Guardado aquí», «Pendiente», «Sincronizado» o «Reintentar» por revisión. Confirmar también las imágenes y comprobar que una respuesta tardía no marque como enviada una revisión más nueva.

### F12. Una Parte puede sustituir capítulos editados durante su creación

**Motor.** [Verificación al consolidar](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/chapters.ts#L721-L759) · `resultados-casos.json → arc`.

Modifiqué un resumen conservando el mismo ID y entregué una Parte calculada con los textos anteriores. La edición ya no estaba en la historia resultante. Los bloques nuevos comparan sus entradas; la Parte comprueba solo que los IDs existan. Comparar el grupo ordenado y la revisión de cada título, texto y rango. Si cambia alguno, conservar los capítulos del usuario y ofrecer recalcular **solo** la Parte. No gastar automáticamente otra llamada.

### F13. Un intento de ficha cancelado puede contar dos veces, y un timeout ninguna

**Motor + ruta de integración.** [Cancelar y agotar el plazo](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/sheetAi.ts#L481-L522) · [registro de historia y sesión](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/spend.ts#L83-L143) · [llamador](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/App.tsx#L613-L622).

Sin datos finales de uso, la cancelación devuelve una petición nula y además `inFlight`; registrar ambos produce dos intentos desconocidos en sesión e historia. El timeout devuelve la petición nula sin esa marca y no cumple la condición del llamador. **No hay evidencia de doble cobro del proveedor.** Unificar el registro por ID de intento: no enviado, enviado sin precio, confirmado, interrumpido con datos parciales. Preservar el precio si llega antes del error. Una petición realmente iniciada se cuenta una vez.

### F14. El Architect puede anunciar un cambio inexistente e ignorar estado moderno

**Motor con respuestas de herramienta simuladas.** [Esquema de lectura](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/storyArchitect.ts#L413-L439) · [resumen](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/storyArchitect.ts#L890-L939) · [última ronda](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/storyArchitect.ts#L1445-L1489).

Pedí todas las secciones admitidas de una historia con ficha, menú propio y capítulo. El resultado daba el número de capítulos, pero no la salud, el menú ni el resumen. `mechanics` mira el formato previo, no `story.sheets` ni `story.play.menus`. En una última ronda con una solicitud de edición y sin prosa, el resultado fue éxito con «I updated the story draft» pese a **cero ediciones ejecutadas**.

Exponer secciones acotadas para fichas, menús, capítulos, hilos y referencias, solo al solicitarlas y con los permisos vigentes. En la ronda final no declarar cambios sin confirmación de `setDraft`; informar de límite alcanzado y operaciones no ejecutadas. Mantener historial válido y dar opción de continuar a petición del usuario.

### F15. Navegación por teclado y nombres accesibles

**Navegador.** [Panel de protagonista](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/CharacterPanel.tsx#L102-L114) · [marcado del modal](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/CharacterPanel.tsx#L703-L713) · [checkbox de persona](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/CharacterLibrary.tsx#L264-L271).

A 360 px el modal declaraba `aria-modal`, pero el foco quedó en *Character*. Tab saltó a *Continue*; desde el último control fue a *Narration*, aún con el diálogo abierto. Escape sí devolvió el foco. En la biblioteca, el árbol accesible mostró el control de persona como `checkbox` sin nombre. La descripción se anunciaba con el ejemplo entero en lugar de una etiqueta estable.

Reutilizar la [gestión de foco de Drawer](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/common.tsx#L88-L132) en la variante móvil, nunca atrapar foco en el lateral fijo. Probar Tab, Mayús+Tab, Escape, reapertura y salto a todas las fichas. Asociar etiquetas con los controles. Referencias: [diálogo modal](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/), [orden de foco](https://www.w3.org/WAI/WCAG22/Understanding/focus-order.html) y [nombre, función, valor](https://www.w3.org/WAI/WCAG22/Understanding/name-role-value.html).

## P2 · Coste, continuidad y expectativas

| ID y evidencia | Problema e impacto | Cambio y prueba de aceptación |
|---|---|---|
| **F16 · Presupuesto y previsualización** · navegador y código | [Creator](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/StorylineCreator.tsx#L493-L500) suma cinco campos de autor. Su total de 1.014 no incluye el sistema completo, notas, menús, plantillas o fichas. La primera acción corta dio 5.919 con la misma regla de caracteres/4. El [Inspector](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/InspectorPanel.tsx#L349-L399) construye una petición sin reproducir las acciones pendientes como `App.run`. | Separar «contenido de autor» y «petición prevista». Usar el mismo preparador puro para vista previa y envío. Verificar igualdad de segmentos antes de ocultar la política y distinguir siempre estimación de uso recibido. |
| **F17 · Caché y gasto ambiguos** · motor | En una pareja con caché desconocida en narración y 500 de 600 tokens del selector en caché, la ficha de turno dio desconocido, la entrada de telemetría 83,3 % y su agregado desconocido. [El registro sustituye el conjunto](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/telemetryLog.ts#L145-L157); [el agregado excluye el selector](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/telemetryLog.ts#L264-L277). El [Architect](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/storyArchitect.ts#L1420-L1431) acumuló cero USD y 0 % con solo tokens de entrada y salida. | Misma métrica por finalidad y cobertura de datos en cabecera, turno e Inspector. Los campos alternativos de caché no se suman dos veces. Sin muestras emparejadas mostrar «sin dato». Mantener una cuenta de intentos sin precio. |
| **F18 · Un turno no es un presupuesto** · motor | El [planificador](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/sheetAi.ts#L66-L90) limita el primer lote por caracteres, pero calcula el total dividiendo solo por cinco turnos. Cinco respuestas de 22.000 caracteres anuncian un lote y necesitan cinco para ponerse al día, no cinco envíos inmediatos. Una sola de 45.000 entra entera. [Impersonate](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/impersonate.ts#L291-L319) llegó a 69.430 caracteres aun limitándose a tres turnos. | Prever los lotes recorriendo la misma partición que al enviar, incluidos separadores. Para un turno gigante pedir dividir o resumir con coste visible. No recortar a ciegas ni alterar su texto guardado. |
| **F19 · Referencias con cantidad limitada, pero sin presupuesto global** · motor | [Codex](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/lore.ts#L63-L78) incluyó seis bloques por 114.078 caracteres, dejando fuera el séptimo breve. [Fichas de escena](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/sheets.ts#L784-L821) envía candidatos completos. Si se edita una entrada fijada, [la base anterior y la corrección](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/prompts.ts#L67-L112) pueden coexistir a propósito para conservar caché. | Presupuesto por bloque, alcance y prioridad con desempate estable. Permitir sustituir de inmediato un hecho contradictorio aunque cueste un fallo de caché. Señalar exclusiones. No se midió si el modelo preferiría la versión antigua. |
| **F20 · Marcador de usuario literal** · navegador y motor | El [chip del creador](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/StorylineCreator.tsx#L784-L800) ofrece `{{user}}`. La apertura mostró `Welcome, {{user}}.` y el caso de motor lo conservó en sistema e historial. El importador de tarjetas, en cambio, lo traduce a «you». | Definir una expansión por campo y perspectiva, con vista previa e identidad elegida. No reescribir turnos históricos ni aplicar macros de nuevo a la prosa generada. |
| **F21 · Una respuesta formada solo por notas revela la pista** · motor | El [fallback deliberado](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/notes.ts#L20-L32) prefiere mostrar las notas a dejar la respuesta vacía. La pista privada acabó como mensaje de asistente en el siguiente historial. Es un riesgo narrativo, no una afirmación sobre cifrado. | Distinguir «sin prosa visible», mantener el borrador y ofrecer reintento explícito sin revelar el plan ni pagar otra llamada automáticamente. Probar etiqueta parcial, solo notas y prosa con notas. |
| **F22 · Empaquetado parcial mal explicado** · motor, código y navegador | El décimo capítulo se completó; falló la undécima llamada, la Parte. [El motor devuelve `arcError`](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/chapters.ts#L550-L584) y `error` quedó vacío. [La UI comprueba `error`](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/App.tsx#L1337-L1366). Además, un fallo de lote manual se rotula [automático](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/App.tsx#L2217-L2227). | Comunicar resultado, alcance, pendientes y gasto por operación. Mostrar «10 capítulos guardados; no se pudo crear la Parte». El reintento no debe resumir otra vez lo ya completado. |
| **F23 · Contratos de autoría divergentes** · código y motor | El [README](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/README.md#L26-L28) enumera 17 menús, pero 7 se resuelven como genéricos desconocidos: `relationship`, `craft`, `diary`, `calendar`, `lore`, `map`, `dialogue`. `combat`, `level` y `system` sí son alias. La [guía de autoría](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/public/story-authoring/SKILL.md#L37-L76) prohíbe y admite `cast[].sheet` en distintos pasajes. | Derivar ejemplos de [IDs y alias](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/menus.ts#L66-L107). Sustituir el «95 %+» general por condiciones reproducibles. Validar ejemplos de la guía contra el importador y separar funciones históricas, fichas y menús. |
| **F24 · La suite de navegador no está verde** · ejecución | Nueve casos fallan. Hay expectativas antiguas y al menos un mensaje de producto incorrecto. Una espera fija de [80 ms](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/tests/character-library.test.ts#L264-L278) también coincidió con un fallo intermitente de Vitest. | Ver el desglose siguiente. Esperar resultados observables, no tiempos arbitrarios. No solucionar las pruebas eliminando aserciones ni aumentando sin más los plazos. |
| **F25 · Coste histórico con modelo local** · código | [La condición](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/App.tsx#L2063-L2067) puede reactivar dólares por gasto anterior o por un valor numérico de cero aunque ahora la conexión sea local. | Si se mantiene el criterio de no mostrar dólares en cabecera local, basarlo en la conexión actual. Conservar el coste histórico bajo cada mensaje y en el Inspector. Probar transición remoto → local → remoto con gasto previo y sin él. |
| **F26 · Metadatos públicos de autoría** · historial, solo agregados | Entre `v0.8.1` y esta revisión hay **7 de 30** commits posteriores con dirección de autor distinta del patrón GitHub `noreply`; **8 de 31** incluyendo la etiqueta inicial. Que una dirección no sea `noreply` no demuestra por sí solo que sea personal. | Antes de publicar comprobar autor, committer, trailers y atribución web con la [configuración de GitHub](https://docs.github.com/en/account-and-profile/how-tos/email-preferences/setting-your-commit-email-address). No se incluyen identidades ni se reescribió nada. |

## P3 · Rendimiento y acabado

**F27 · Coherencia visual y táctil.** El panel no desbordó horizontalmente a 1.440 ni a 360 px. Los controles de puntos midieron 26 × 26 en escritorio y 38 × 38 en móvil; [el CSS móvil](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/ProtagonistPanel.css#L884-L917) fija algunas pestañas en 40 px. Preferir 44 px en interacciones frecuentes sin aumentar el símbolo. No es por sí solo un fallo del [mínimo de WCAG 2.2 AA](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html). En 24 CSS del grafo web aparecen 417 literales hexadecimales, 115 en `ModelPicker.css`. Son coincidencias, no 417 defectos: separar colores semánticos de los de ilustración y marca.

**F28 · Tiempo de apertura frente a coste en reposo.** El HTML compilado referencia 22 recursos JS/CSS, 1.220.422 bytes sin comprimir y 351.790 con gzip local. Los 50 JS/CSS de `dist` totalizan 1.761.642 y 521.600 bytes respectivamente. No es una medición de transferencia real. [La precarga](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/lazyPanels.ts#L45-L55) pide todos los paneles al quedar libre. [El lector](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/App.tsx#L2245-L2269) recorre todos los turnos; `TurnView` ya usa `memo`. Medir con 50, 250 y 1.000 turnos antes de virtualizar. Priorizar precarga por destino y render por bloques que conserven búsqueda, posición y lectura asistida.

**F29 · Límites de responsabilidad.** `App.tsx` (2.321 líneas), `vaultController.ts` (2.021), `storyArchitect.ts` (1.539) y `sheets.ts` (1.196) no son defectos por su tamaño. La razón para extraer responsabilidades son los contratos divergentes: preparar turno, publicar, conciliar y registrar gastos. `CustomFunctionsPanel.tsx` y su CSS no están en los grafos examinados. No borrar el motor previo: sigue habiendo conversión de [mecánicas antiguas](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/sheets.ts#L1000-L1042), lectura de recibos y pruebas de compatibilidad. Mantener cualquier nueva regla local fuera del catálogo del narrador.

## Qué significan los nueve fallos de navegador

| Casos | Evidencia y diagnóstico |
|---|---|
| 2 · Balanced, escritorio y móvil | [Se esperan 450 palabras](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/tests/browser/chapters.pw.ts#L104-L115) con 30 turnos. Se observan 1.050, coherentes con 35 por turno. La siguiente expectativa de 75 para 5 tampoco corresponde al contrato actual: serían 175. |
| 2 · Compresión alta | [La prueba exige 30 palabras](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/tests/browser/chapters.pw.ts#L171-L177) para 5 turnos; el [valor vigente](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/defaults.ts#L558-L573) es 15 por turno, o 75. La aserción posterior aún busca «Previous chapter» donde ahora existe memoria acumulada. |
| 2 · Fallo del tercer bloque manual | [Ya se comprobaron los dos anteriores y los dos pendientes](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/tests/browser/chapters.pw.ts#L197-L211). Falla el texto del marcador tras cerrar el panel. Aquí sí corregiría el producto, no solo el test: la operación fue manual. |
| 3 · Importar y restaurar | [Dos importaciones](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/tests/browser/import.pw.ts#L90-L105) y [la galería de 60 MB](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/tests/browser/vault-media.pw.ts#L111-L127) buscan un botón `Close` una vez en la biblioteca. La biblioteca es una página, no el antiguo panel. En el flujo actual hay que volver a la historia abierta mediante [Return to…](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/StoriesPanel.tsx#L703-L719) antes de bloquearla. |

**Comprobación independiente de la navegación vigente.** Exporté, volví al lector, bloqueé, eliminé únicamente la historia sintética, importé y reabrí a 1.440 y 390 px. También restauré en escritorio un archivo de **80.060.588 bytes con 40/40 fondos decodificados**. En los tres recorridos había cero botones `Close` en ese punto. Es evidencia de que el flujo actual funciona en esos casos, no una aprobación de las nueve pruebas ni una repetición íntegra de la sincronización multidispositivo de la suite.

La suite original repartida en cuatro procesos produjo **25/33, 37/37, 27/27 y 29/30**. El resultado oficial del navegador sigue siendo fallido. En la revisión previa del mismo commit, `npm run check` completó tipos, 106/106 archivos, 1.097/1.097 casos y build tras la incidencia temporal de biblioteca. No se ejecutó un despliegue, una actualización del equipo, un servicio VPN ni un proveedor de inferencia externo.

## Auditoría técnica de la interfaz

**Veredicto de integridad: no pasa todavía.** La separación entre biblioteca y lector, el modo teatro y las fichas se reconocen como partes del mismo producto. Pero una interfaz que anuncia entrega sin confirmación, muestra una fuerza distinta de la enviada y presenta propuestas como hechos no es fiable. Corregiría esa discrepancia antes de dar más protagonismo a las animaciones.

| Dimensión | Puntos | Fundamento |
|---|---:|---|
| Accesibilidad | 2/4 | Hay controles semánticos, pestañas con flechas y cierre con Escape; faltan contención de foco y nombres accesibles en las rutas indicadas. |
| Rendimiento | 2/4 | Separación de módulos y optimización de imágenes; espera circular demostrada y precarga demasiado general para darla por óptima. |
| Adaptación | 3/4 | Sin desbordamiento en las dos ventanas; áreas táctiles mejorables. |
| Tematización | 2/4 | Existen variables compartidas y reducción de movimiento; el selector de modelos mantiene muchos valores propios. |
| Integridad de implementación | 2/4 | Hay un lenguaje visual reconocible, pero las rutas de edición, entrega y previsualización no coinciden. |
| **Total** | **11/20** | **Aceptable con trabajo importante.** Evaluación técnica acotada, no una certificación WCAG ni una nota global de calidad narrativa. |

El examen se basó en CSS, componentes, foco, árbol accesible y medidas de navegador, no en un detector automático de diseño ni en una medición exhaustiva de contraste. Orden de intervención de interfaz: `/impeccable harden` para F02/F03/F11/F15, `/impeccable clarify` para F16/F22, `/impeccable adapt` para F27, `/impeccable optimize` para F28. Repetir `/impeccable audit` sobre los recorridos corregidos y cerrar con `/impeccable polish`.

## Orden de entrega recomendado

1. **Que no se pierda trabajo.** F01, F03, F09–F12. Primero las pruebas de regresión con dos versiones, reinicio y fallos parciales. No migrar formatos sin lectura de ida y vuelta.
2. **Un turno, una versión coherente.** F02 y F04–F08. Una reserva de envío, una base inmutable, resultados asociados a historia, turno y alternativa. Conservar el borrador y el control explícito del jugador.
3. **Coste que se pueda explicar.** F13–F19 y F25. Una cuenta por intento, presupuesto compartido, desglose de caché por finalidad y comparación por coste de un turno que el usuario conserva, no por precio de entrada aislado.
4. **Calidad de RP sin llamadas obligatorias.** Resolver F20–F22; después, hechos con fuentes y alias, dirección de escena temporal, reglas locales opcionales y selector visual por cambio. Probar la calidad antes de cambiar los valores iniciales.
5. **Publicar solo con contratos alineados.** F23, F24 y F26 son requisitos transversales. No convertir un fallo rojo en verde ocultando una operación perdida. Documentar cambios de comportamiento, comprobar metadatos y dejar para después las extracciones que no reduzcan un riesgo real.
