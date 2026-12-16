# Qué aprovecharía del ecosistema de rol con IA

**Ocho productos y quince extensiones opcionales, leídos desde el objetivo de SillyNexus.** Las referencias son documentación, artículos de los equipos y revisiones públicas de código. No instalé estos productos ni ejecuté las extensiones. Los documentos de producto describen lo que afirma su editor; los enlaces a GitHub fijan las implementaciones examinadas. Esto no es una clasificación de la calidad de sus modelos.

Mi criterio es muy concreto: **que en el turno 180 un personaje recuerde la promesa que hizo en el 12, ignore el secreto que nunca presenció y deje al jugador decidir qué hacer.** Conseguirlo sin añadir un director, un verificador y un extractor que cobren en cada mensaje sería una diferencia real frente a otros clientes.

## 1. Dónde merece la pena competir

| Producto | Aportación que estudié | Qué aprovecharía | Qué evitaría |
|---|---|---|---|
| [SillyTavern](https://docs.sillytavern.app/usage/prompts/) | Control de contexto, tarjetas, lore, grupos, acciones y extensiones. | La capacidad de explicar y de corregir el contexto sin pedir otra generación. | Exponer todas las opciones de bajo nivel al jugador nuevo. |
| [Isekai Zero](https://docs.isekaizero.ai/books/your-guide-to-isekai-zero/page/chat-overview) | Dirección por historia, comportamiento de Continue, modelo, longitud y límite de contexto. | Separar «el mundo avanza» de «el narrador decide por mí». Hacer legible el coste por mensaje. | Convertir su economía de créditos en una estimación directa de USD de SillyNexus. |
| [NovelAI](https://docs.novelai.net/en/text/editor/advancedsettings/) | Visor por etapas, entradas excluidas, razones, claves y reserva de tokens. | Un Inspector en dos niveles: explicación legible y petición técnica. | Forzar al autor a ajustar posiciones y presupuestos antes de crear una historia. |
| [AI Dungeon](https://help.voyage.io/faq/what-goes-into-the-context-sent-to-the-ai) | Elementos obligatorios y dinámicos, cuotas reutilizables y aviso cuando el contexto se degrada. | Preservar la última acción y explicar qué información queda fuera. | Importar sus porcentajes como constantes universales o truncar reglas esenciales. |
| [RisuAI](https://github.com/RisuAI/RisuAI/blob/63c59c15336cc6da865218ff3717756557206fcb/src/ts/process/memory/hypav3.ts#L473-L544) | Selección de recuerdos importantes, recientes y similares. | Separar relevancia y recencia; no permitir que veinte detalles nuevos desplacen una pista decisiva. | La aleatoriedad por defecto en recuerdos cuyo orden afecta a reproducibilidad y caché. |
| [Marinara Engine](https://github.com/Pasta-Devs/Marinara-Engine/blob/743be3a04298f1286cf2120dda72fd12ec5badc5/packages/server/src/services/advanced-memory-ranking.ts#L46-L147) | Ordenación de recuerdos por coincidencia de palabras y vectores, con tratamiento de nombres y cobertura incompleta. | Búsqueda local primero; semántica opcional solo donde supere a la base. | Multiplicar agentes de mantenimiento cada turno. |
| [Agnai](https://agnai.guide/docs/library/scenarios.html) | Escenarios reutilizables, eventos, condiciones previas y efectos sobre estados. | Reglas de historia que se ejecutan localmente y cambian un dato verificable. | Provocar una segunda narración automáticamente al llegar un mensaje. |
| [Friends & Fables](https://fables.gg/blog/how-franz-works) | El equipo describe un contexto de trabajo editable que selecciona recuerdos, entidades y lore. | Una mesa de dirección por escena, compartida entre el autor y el narrador. | Imponer una investigación generativa antes de cada respuesta. |

## 2. SillyTavern a fondo: capacidades y diferencias

### 2.1. El contexto no es una caja de texto

El [Prompt Manager](https://docs.sillytavern.app/usage/prompts/prompt-manager/) permite organizar instrucciones, notas y formatos. En el [constructor de Chat Completions](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/public/scripts/openai.js#L895-L1090) se reserva presupuesto para mensajes especiales y se comprueba qué cabe. El motor comprueba también si entran una llamada y sus resultados juntos. [Otros tramos](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/public/scripts/openai.js#L1210-L1331) reservan instrucciones y herramientas.

**SillyNexus ya tiene una ventaja para el RP económico.** En la narración ordinaria no necesita reservar espacio para un catálogo de herramientas. Tiene un sistema estable y un historial reconstruido que deja fuera el antiguo estado volátil. No sustituiría esa arquitectura por un editor que permita colocar cualquier cosa en cualquier sitio.

Propondría tres zonas con reglas claras:

| Zona | Qué puede editar el autor | Qué garantiza la aplicación |
|---|---|---|
| Identidad estable | Premisa, agencia, estilo, rasgos esenciales y reglas permanentes. | Orden estable, alcance explícito y aviso cuando editar invalide el prefijo. |
| Continuidad | Capítulos, hechos y turnos seleccionados. | Fuente y alternativa de origen, orden cronológico y coherencia de rangos. |
| Dirección actual | Personajes que importan ahora, cambio de estado, recordatorio de escena o instrucción de un turno. | Caducidad y motivo de cada inclusión. Nada se propaga accidentalmente a turnos futuros. |

El Inspector debería responder «¿por qué no sabía esto?» antes de mostrar JSON. Ejemplo: **“Taller de Mara: no incluido. La entrada coincidió por «taller», pero está restringida a Ada. La escena corresponde a Tomás.”** Debe poder corregirse sin reescribir la historia e identificarse si la descripción proviene del autor o del modelo.

### 2.2. World Info: empezar por precisión, no por más texto

[World Info](https://docs.sillytavern.app/usage/core-concepts/worldinfo/) combina palabras principales, filtros secundarios, prioridades, alcance por personaje y tipo de generación, grupos de inclusión y efectos temporales. En código se comprueban [presupuesto porcentual y tope absoluto](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/public/scripts/world-info.js#L4736-L4749), [persistencia, espera y enfriamiento](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/public/scripts/world-info.js#L4844-L4872), [lógica secundaria](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/public/scripts/world-info.js#L4946-L4975) y [selección de grupos](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/public/scripts/world-info.js#L5295-L5320).

El [Codex actual](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/lore.ts#L1-L78) ya resuelve acentos latinos, términos completos, escrituras sin espacios y repetición del mismo bloque. Una entrada no fijada debe estar revelada y tener clave. Una vez activada **viaja con el mensaje** mientras esté en el historial, lo cual evita reenviar el mismo bloque dinámico en todos los turnos. Esta diferencia importa: trasladar cada bloque activado a la cola cada vez empeoraría un mecanismo que ya funciona.

| Cambio que incorporaría | Caso que resuelve | Regla de coste o consistencia |
|---|---|---|
| Alias de entidad y claves negativas | «Banco» puede referirse a una institución o a un asiento. «Torre de luz» puede ser el faro. | Resolver localmente. Mostrar qué clave coincidió y cuál descartó. |
| Alcance por personaje, escena e historia | Un PNJ no conoce lo que otra persona leyó a solas. | Filtrar por conocimiento **antes** de ordenar por similitud. Diferenciar lo que conoce el director de lo que un PNJ puede decir. |
| Grupo exclusivo con prioridad | Dos versiones incompatibles del reglamento, o del aspecto actual de un lugar. | Desempate determinista por revisión confirmada, prioridad e ID. No elegir al azar. |
| Presupuesto en tokens y reserva para hechos críticos | Seis bloques grandes pueden desplazar por completo una pista corta. | Conservar lo esencial, explicar exclusiones. No confundir número de entradas con espacio disponible. |
| Vigencia por escena | La ubicación cambia poco, un disfraz dura una escena y una promesa dura capítulos. | No duplicar lore ya presente. Calcular caducidad a partir de turnos confirmados, nunca del número de previsualizaciones. |
| Referencias enlazadas, después | Una organización remite a dos contactos relevantes. | Permitir un salto explícito, con IDs ya visitados y presupuesto compartido. Solo ampliar si se demuestra que hace falta. |

**Límite que no escondería:** decirle al narrador que un personaje ignora algo no garantiza que el modelo vaya a respetarlo si ve el secreto en otro perfil o en la prosa. Para secretos que ni siquiera el narrador deba anticipar, no enviar el dato hasta que se revele. Para hechos de conocimiento restringido, distinguir evidencia, divulgación y punto de vista.

### 2.3. Memoria, notas del director y documentos

La [nota del autor](https://docs.sillytavern.app/usage/core-concepts/authors-note/) permite controlar colocación y frecuencia. [Summarize](https://docs.sillytavern.app/extensions/summarize/) admite editar, pausar, restaurar y vincular el resumen al estado del chat. Su [implementación](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/public/scripts/extensions/memory/index.js#L122-L245) contempla periodicidad y cantidad de texto, no solo número de mensajes. [Data Bank](https://docs.sillytavern.app/usage/core-concepts/data-bank/) distingue documentos globales, por personaje y por chat. El [módulo vectorial](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/public/scripts/extensions/vectors/index.js#L602-L696) segmenta, busca y limita los resultados.

Para SillyNexus separaría tres conceptos hoy muy fáciles de mezclar:

1. **Lo que sucedió.** Hecho con evidencia y versión. «En el 12, Mara prometió devolver la llave». Sigue siendo verdad histórica aunque cambie el inventario.
2. **Lo que es verdad ahora.** Estado con un único dueño y cambios reversibles. «La llave está en poder de Ada desde el 44». Si el usuario corrige la ficha, esa corrección manda.
3. **Lo que le gustaría al director.** «Durante esta conversación, mantén la duda sobre Mara». Es una instrucción que caduca, no una verdad que deba entrar en el resumen.

No convertiría las notas privadas del modelo en hechos al resumir. El usuario tendría dos acciones locales debajo del mensaje: **Recordar** para seleccionar una frase y **Corregir** para sustituir un dato del estado. La sugerencia automática puede aprovechar los extras de la petición de capítulo que ya existe. Si no hay resumen, no se genera otra petición por debajo.

### 2.4. Grupos sin pagar una respuesta por personaje

Los [grupos de SillyTavern](https://docs.sillytavern.app/usage/core-concepts/groupchats/) permiten orden manual o natural por menciones y tendencia a hablar. Su opción de unir perfiles reduce la sustitución de bloques, aunque la propia guía señala riesgo de mezclar identidades. Las [personas](https://docs.sillytavern.app/usage/core-concepts/personas/) pueden estar asociadas a un chat o personaje. Las [tarjetas](https://docs.sillytavern.app/usage/core-concepts/characterdesign/) distinguen con claridad la carga permanente de contexto.

En SillyNexus mantendría **un narrador de conjunto**. Para cada personaje recurrente el autor podría fijar una voz de dos líneas, un ejemplo breve de habla y una intención persistente. Los ejemplos se marcan como estilo, no sucesos; el [importador de tarjetas ya establece esa distinción](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/characterCard.ts#L167-L177). En la cola solo se añade quién debería reaccionar, qué cree y qué cambió. Cuando el usuario invoca a una persona por nombre, esa decisión vence al orden automático, salvo que no esté disponible en la escena.

No enviaría los perfiles completos del resto del mundo solo porque están en el reparto. Antes de recortarlos, compararía «todos completos» contra «núcleos estables + detalles de escena». La segunda opción puede degradar la voz de personajes secundarios y aumentar cola no reutilizable. Debe demostrar una mejora, no darse por buena.

### 2.5. Herramientas, plantillas y ramas

- [STscript](https://docs.sillytavern.app/usage/st-script/) combina comandos, variables y macros. [Quick Replies](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/public/scripts/extensions/quick-reply/src/AutoExecuteHandler.js#L15-L87) distingue arranque, cambio de chat, antes de generar, mensaje del usuario y activación por lore, con control para no encadenar ejecución. Aprovecharía los **eventos** y la vista previa, no un runtime general de scripts compartidos.
- [Macros](https://docs.sillytavern.app/usage/core-concepts/macros/) y [Regex](https://docs.sillytavern.app/extensions/regex/) demuestran la utilidad de personalizar formatos. En SillyNexus separaría expansión de variables de autor, representación visual y texto canónico enviado. Una preferencia para colorear nombres no debería cambiar ni la ficción ni el prefijo. Primero arreglar `{{user}}` en las aperturas nativas.
- [Checkpoints y ramas](https://docs.sillytavern.app/usage/chatting/) crean copias de la historia desde puntos concretos. El [código](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/public/scripts/bookmarks.js#L172-L206) contempla el swipe de origen y distingue la rama del padre. Para SillyNexus, una alternativa debe arrastrar su estado antes de que merezca la pena dibujar un árbol.
- La [implementación de caché para Claude de SillyTavern](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/src/endpoints/backends/chat-completions.js#L277-L336) contempla sistema, herramientas y profundidad. Esto justifica adaptadores específicos por conexión, no aplicar el mismo campo a cualquier modelo.

## 3. Quince extensiones: qué hacen realmente y qué adaptaría

Los enlaces a archivos fijan la revisión consultada. Son referencias para diseñar una implementación propia. No se copió ni ejecutó su código en la aplicación.

### Caché y diagnóstico

| Extensión y evidencia | Mecanismo | Veredicto para SillyNexus |
|---|---|---|
| **1. [CacheChunker](https://github.com/Omegastick/SillyTavern-CacheChunker/blob/872df69827789e79115e4976de0a7d198694f140/index.js#L10-L63)** | Estima el primer recorte y después retira grupos completos hasta respetar el presupuesto. El tamaño inicial del código y el anunciado por el [README](https://github.com/Omegastick/SillyTavern-CacheChunker/blob/872df69827789e79115e4976de0a7d198694f140/README.md) no coinciden. | **Probar.** Recortar cada vez que se supera el máximo y volver a una marca inferior. En nuestro caso deben ser turnos completos, con memoria ya cubierta. En la prueba de 240 turnos, la variante escalonada mantuvo un 92,41 % de prefijo frente a 46,12 % con ventana fija 25. |
| **2. [CacheFriendly](https://github.com/kmiumiukaltine-maker/SillyTavern-CacheFriendly/blob/67d5689b32c0fcd4c4e6ad8664ff206a78b9846e/index.js#L38-L131)** | Distingue entradas volátiles y conserva estado por chat; [diagnostica y produce un informe](https://github.com/kmiumiukaltine-maker/SillyTavern-CacheFriendly/blob/67d5689b32c0fcd4c4e6ad8664ff206a78b9846e/index.js#L283-L336). | **Adoptar el diagnóstico.** Etiquetar cada segmento con su primera diferencia. No recolocar la política global ni mover automáticamente referencias que ya viven en el mensaje correcto. |
| **3. [CacheMonitor](https://github.com/zwheeler/SillyTavern-CacheMonitor/blob/50497c584a27b3c42a012f9929c5b785a55dd3a4/index.js#L652-L738)** | Interpreta datos de lectura y escritura, conserva contadores y vigila fallos consecutivos. Su [estimador](https://github.com/zwheeler/SillyTavern-CacheMonitor/blob/50497c584a27b3c42a012f9929c5b785a55dd3a4/index.js#L1445-L1461) utiliza coeficientes concretos. | **Adoptar el seguimiento, no los coeficientes.** Mostrar por separado solicitudes con lectura, fracción de tokens y ahorro económico. No tomar ausencia de datos como fallo ni instalar un panel flotante permanente. |
| **4. [Cache Refresh](https://github.com/OneinfinityN7/Cache-Refresh-SillyTavern/blob/1df8818ddcfa704439f727fdaa83633d6c6942d0/index.js#L458-L527)** | Programa peticiones pequeñas para intentar mantener la caché caliente. | **No activarlo.** El usuario puede estar ausente o no volver. Supone llamadas, tratamiento adicional de texto y gasto que puede superar el ahorro. Informar de un posible arranque en frío al volver, sin tráfico silencioso. |
| **5. [GProxy Prompt Cache](https://github.com/LeenHawk/SillyTavern-GProxy-Prompt-Cache/blob/6bf65045ed247326072d5d41a8ec6668ef94c3a5/index.js#L162-L253)** | Decide por bloques qué respuestas conservan cuerpo y cuáles resumen; separa previsualización de envío real. | **Adoptar el principio de límites reproducibles.** La vista previa no avanza cursores. No importar marcadores de una pasarela ni exigir resumen adicional en cada respuesta. |

### Memoria y continuidad

| Extensión y evidencia | Mecanismo | Veredicto para SillyNexus |
|---|---|---|
| **6. [MessageSummarize](https://github.com/qvink/SillyTavern-MessageSummarize/blob/1b591b1e6f2cf3630bac38c2b7f2eaacf1ff23d6/index.js#L3499-L3599)** | Vincula datos a la alternativa activa y distingue [plantillas para memoria corta y larga](https://github.com/qvink/SillyTavern-MessageSummarize/blob/1b591b1e6f2cf3630bac38c2b7f2eaacf1ff23d6/index.js#L3951-L3978). | **Adoptar la asociación por versión.** Dejar destacar un hecho desde cualquier mensaje. No pagar un resumen por mensaje para conseguirlo. |
| **7. [Summaryception](https://github.com/Lodactio/Extension-Summaryception/blob/db24fd70847cde07e1feb11317a14eacd7d697d3/index.js#L3090-L3145)** | Organiza fragmentos en niveles y vuelve a componer un bloque de memoria. Tiene [exploración por capa](https://github.com/Lodactio/Extension-Summaryception/blob/db24fd70847cde07e1feb11317a14eacd7d697d3/index.js#L3560-L3658). | **Aprovechar la inspección, aplazar más niveles.** Capítulo y Parte ya cubren el caso habitual. Cada nueva compresión puede amplificar un error. Conservar originales y medir qué información se perdió. |
| **8. [MemoryBooks](https://github.com/aikohanasaki/SillyTavern-MemoryBooks/blob/8971577102d1acfce7794139d0d036a341494a64/autosummary.js#L119-L210)** | Permite umbral por tokens o intervalo, protege mensajes recientes y tiene [huellas de contenido y reversión por rango](https://github.com/aikohanasaki/SillyTavern-MemoryBooks/blob/8971577102d1acfce7794139d0d036a341494a64/memoryRollback.js#L28-L142). | **La referencia más útil para F12.** Al resumir, guardar la versión de las fuentes; deshacer solo lo que dependía de ellas. Ofrecer cierre manual de escena sin obligar a resumir todavía. |
| **9. [Character Memory](https://github.com/bal-spec/sillytavern-character-memory/blob/35fcf22bf0a5b4273fd19e06a2ff82d0ed520ab3/index.js#L9539-L9604)** | Desglosa sistema, tarjeta, lore, referencias, ejemplos e historial y facilita [inspección por mensaje](https://github.com/bal-spec/sillytavern-character-memory/blob/35fcf22bf0a5b4273fd19e06a2ff82d0ed520ab3/index.js#L9732). | **Adoptar visibilidad por personaje y turno.** Vincular «qué sabe» con el mensaje que lo establece. Un dato extraído sigue siendo propuesta si el jugador no lo ha confirmado. |

### Estado, RPG y escenas con varias voces

| Extensión y evidencia | Mecanismo | Veredicto para SillyNexus |
|---|---|---|
| **10. [MagVarUpdate / MVU](https://github.com/MagicalAstrogy/MagVarUpdate/blob/d8c59bf2d5981d4a0f0d5185b5b5f4cf10bcc4d6/src/function/schema.ts#L209-L284)** | Esquema para rutas de variables y reconciliación. El [control de modelo adicional](https://github.com/MagicalAstrogy/MagVarUpdate/blob/d8c59bf2d5981d4a0f0d5185b5b5f4cf10bcc4d6/src/function/update/on_message_received.ts#L50-L118) distingue activación, longitud y otras condiciones. | **Adoptar cambios tipados opcionales.** Operaciones pequeñas sobre campos concretos con validación local, no sustitución de la ficha entera. Un esquema no justifica una llamada nueva. |
| **11. [SillyTavern Tracker](https://github.com/kaldigo/SillyTavern-Tracker/blob/65e0acb3cc9b53a97751132d567622d9b3ba2c2c/src/generation.js#L89-L176)** | Generación en una o dos etapas, con selección de campos y contexto reciente. | **Adoptar la selección de campos.** No dos etapas por defecto. Permitir que una historia solo actualice inventario y relaciones mientras otra lleva un diario sin cifras. Si no hay nada elegible, no lanzar el actualizador. |
| **12. [RPG Companion](https://github.com/SpicyMarinara/rpg-companion-sillytavern/blob/9c4800957e694e4f3b81dd3427f97ff1a3b75934/README.md)** | Modos conjunto y separado, paneles configurables, [atributos habilitados y separación del conocimiento](https://github.com/SpicyMarinara/rpg-companion-sillytavern/blob/9c4800957e694e4f3b81dd3427f97ff1a3b75934/src/systems/generation/promptBuilder.js#L39-L46). El autor declara el proyecto obsoleto y remite a Marinara Engine. | **Adoptar paneles elegidos por el jugador.** Salud, pistas, favores o reputación pueden ser vistas de datos locales. Nada de extraer hora, clima o localización por obligación. No depender de un proyecto marcado como obsoleto. |
| **13. [GroupWorld](https://github.com/Windy-Sora/SillyTavern-GroupWorld/blob/09ec95540838a941f12c4d8e19e4ee110bdc7267/systems/speaker-selection.js#L3-L55)** | Función local con menciones, recencia, iniciativa, tendencia a hablar y penalización por monopolizar turnos. Existe también un [director LLM separado](https://github.com/Windy-Sora/SillyTavern-GroupWorld/blob/09ec95540838a941f12c4d8e19e4ee110bdc7267/agents/director.js#L4-L41). | **Usar el método local como sugerencia.** El usuario puede llamar al personaje deseado o elegir silencio. No hacer una ronda por actor, ni añadir un director de pago a la secuencia. |

### Navegación y presentación

| Extensión y evidencia | Mecanismo | Veredicto para SillyNexus |
|---|---|---|
| **14. [Timelines](https://github.com/SillyTavern/SillyTavern-Timelines/blob/03f74342c86d2edaa5a1751b34f0c7113813db7d/tl_node_data.js#L53-L128)** | Visualiza chats, alternativas y mensajes comunes como nodos; admite [búsqueda y bifurcación](https://github.com/SillyTavern/SillyTavern-Timelines/blob/03f74342c86d2edaa5a1751b34f0c7113813db7d/README.md). | **Empezar por dos acciones:** guardar punto y continuar como copia. No fusionar estados por coincidencia de prosa. El mismo párrafo puede ocultar cambios distintos de relaciones, inventario y lore. |
| **15. [Prome VN](https://github.com/Bronya-Rand/Prome-VN-Extension/blob/6d77fc2d79b1d0f87c21c92fea13a7f2bd12ab42/core/stage.js#L8-L54)** | Prepara el sprite siguiente, evita reemplazos repetidos y descarta el resultado si ya no corresponde. [El clasificador](https://github.com/Bronya-Rand/Prome-VN-Extension/blob/6d77fc2d79b1d0f87c21c92fea13a7f2bd12ab42/core/classifier.js#L37-L114) contempla resolución local. | **Conservar las dos capas actuales.** No retirar la imagen anterior antes de decodificar la nueva. No incrementar turnos de IA por expresiones. Una llegada tardía nunca sustituye una selección manual más reciente. |

**Licencias.** La consulta de metadatos de GitHub identificó AGPL-3.0 en SillyTavern, Agnai, Marinara, MemoryBooks, MessageSummarize, Summaryception, CacheFriendly, Cache Refresh y Prome VN; GPL-3.0 en RisuAI; MIT en MVU, GroupWorld, CacheMonitor y Timelines. Para CacheChunker, GProxy Prompt Cache, Character Memory, Tracker y RPG Companion no se obtuvo un identificador inequívoco. Eso no significa que no exista licencia ni que se pueda reutilizar libremente. SillyNexus declara Apache-2.0; la recomendación es implementar las ideas de forma independiente. Revisar licencia de la revisión exacta, avisos y activos antes de importar nada.

## 4. Diferencias respecto a Isekai Zero que sí importan

La documentación de [resúmenes y arcos](https://docs.isekaizero.ai/books/your-guide-to-isekai-zero/page/summarization-and-arc) describe 20 **mensajes** por capítulo y consolidación al tener 10 capítulos. SillyNexus cuenta **turnos**, conserva por defecto los 20 últimos y, al llegar a diez capítulos sueltos, agrupa los cinco más antiguos. No trataría esas cifras como duraciones iguales. Tampoco usaría los precios en créditos de una plataforma gestionada para afirmar que otra es más barata. Su propia [explicación de tokens y precios](https://docs.isekaizero.ai/books/your-guide-to-isekai-zero/page/what-are-tokens) contempla costes de servicio además del proveedor.

| Experiencia | Situación en SillyNexus | Siguiente mejora |
|---|---|---|
| Continuar sin que la IA hable en mi nombre | La [preferencia de control](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/prompts.ts#L126-L150) da permiso temporal en Continue incluso a estilos restrictivos. | Un ajuste «Al continuar: solo mundo / permitir acciones cotidianas». Conservar el comportamiento existente en historias previas. |
| Dirigir una escena sin rehacer el sistema | Hay OOC, notas y Retry con guía. | Una indicación temporal separada de la prosa, para la siguiente respuesta, hasta fin de escena o hasta cancelación. Visible y con caducidad. |
| Elegir con cuánto contexto jugar | Ya existen turnos de historial, capítulos y proveedor. | Mostrar cuánto cabe **en tokens**, cuánto se reserva para contestar, qué intervalo quedaría sin cubrir y cuánto cuesta un cambio de política. |
| [Novela visual](https://docs.isekaizero.ai/books/your-guide-to-isekai-zero/page/visual-novel-mode) | Ya existen escena, figura, galería y modo teatro. | Tomar la continuidad entre escenas, no la [generación automática de arte](https://docs.isekaizero.ai/books/your-guide-to-isekai-zero/page/how-to-get-your-storyline-ready-for-visual-novel-mode). El modo visual debe poder funcionar con arte local y sin servicios adicionales. |
| Ver y corregir la memoria | Hay resúmenes editables, hilos y sugerencias de Codex. | Pulsar un hecho para ver fuente, quién lo presenció y qué edición lo sustituyó. Proteger hechos manuales de resúmenes posteriores. |

## 5. Diseño de las funciones con mejor relación calidad/precio

### A. Memoria verificable sin otro extractor

**Ejemplo.** En el turno 12, Ada promete devolver un cuaderno a Mara. En el 31, se lo entrega a Tomás para que lo custodie. En el 50, el jugador rectifica: la entrega fue una suposición del narrador. Si el sistema solo guarda «Tomás tiene el cuaderno», no puede reconstruir quién lo vio, de dónde salió ni qué invalida la corrección.

Guardaría una referencia breve con tipo de hecho, entidades afectadas, versión de origen, evidencia seleccionada, alcance de conocimiento, vigencia y estado «sugerido / confirmado / sustituido». Nunca usaría el texto completo de la narración como clave de identidad. La corrección no borra automáticamente la promesa anterior. Si se vuelve a una rama anterior al turno 31, se revierten sus consecuencias, no la definición del personaje.

| Fuente | Política | Llamadas adicionales |
|---|---|---:|
| Frase marcada por el jugador | Confirmar y enlazar al mensaje de inmediato | 0 |
| Acción estructurada del panel | Registrar únicamente cuando el turno se confirma | 0 |
| Sugerencia del empaquetado de capítulo | Reusar la respuesta existente y mostrar la evidencia local | 0 adicionales al resumen; sí puede crecer su salida |
| Coincidencia de alias, palabras y entidades | Priorizar hechos vigentes y no repetir si ya están en el historial | 0 |
| Recuperación semántica | Optativa si las pruebas de paráfrasis lo justifican. Indexar solo el cambio, no toda la historia cada vez. | Cómputo local o coste externo explícito |

En [RisuAI](https://github.com/RisuAI/RisuAI/blob/63c59c15336cc6da865218ff3717756557206fcb/src/ts/process/memory/hypav3.ts#L1454-L1521) también hay selección aleatoria y reordenación posterior. Reservaría la sorpresa para la narración, no para decidir si el modelo recibe un dato crítico. De [Marinara](https://github.com/Pasta-Devs/Marinara-Engine/blob/743be3a04298f1286cf2120dda72fd12ec5badc5/packages/server/src/services/advanced-memory-ranking.ts#L90-L147) aprovecharía la combinación de rankings cuando hay suficientes vectores: no comparar directamente escalas de similitud distintas ni perjudicar a escenas que aún no se han indexado.

**Privacidad y coste:** un índice derivado de una partida protegida también contiene información de la partida. Mantenerlo en memoria mientras esté abierta o guardarlo con la misma protección; invalidarlo al cambiar de rama, borrar o bloquear. No enviar recuerdos a servicios externos sin una elección explícita. Si el índice falla, el texto original y la búsqueda local deben seguir disponibles.

### B. Reglas de jugador, no llamadas obligatorias a funciones

Haría una herramienta de autor en la que «función» signifique por defecto **acción local con nombre, parámetros, condiciones, cambios y un recibo legible**. Modo avanzado opcional. El usuario que no la usa no paga por su esquema ni lo ve durante la partida.

| Ejemplo original | Condición y operación local | Qué recibe el narrador |
|---|---|---|
| Registrar préstamo | El objeto pertenece a Ada y no está bloqueado. Mover esa instancia al registro de préstamos y asignar responsable. | «Ada presta el cuaderno azul a Mara» o nada si es una corrección fuera de ficción. |
| Actualizar reputación | Aplicar un cambio acotado a la fila de una facción ligada a una persona. | Solo el umbral cruzado si afecta a la escena, no la tabla completa. |
| Añadir pista de investigación | Texto breve, fuente y personajes que la conocen. Sin duplicar la misma pista de una misma versión. | La evidencia solo si la escena, el punto de vista y el presupuesto la admiten. |
| Registrar una promesa | Crear o cerrar un hilo por ID con nota breve. | La obligación vigente y su fuente si vuelve a ser relevante. |

El creador debe mostrar una previsualización **antes/después y coste adicional**. La edición de datos se valida antes de tocar el estado. Las operaciones se aplican juntas o no se aplican; el recibo conserva valores anteriores y posteriores. Reintentar la narración reutiliza el cambio confirmado, no lo ejecuta de nuevo. Cambiar de alternativa restaura su estado. Ningún archivo de historia debería necesitar ejecutar código arbitrario para aplicar estas reglas.

La migración actual convierte buena parte de las mecánicas antiguas a texto. No anunciaría que los botones de funciones personalizadas están plenamente operativos solo porque [el motor anterior](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/mechanics/index.ts) sigue existiendo. Inventariaría qué operaciones se pueden convertir sin pérdida y cuáles requieren decisión del autor.

### C. Un director local que sabe cuándo no intervenir

El estado de una escena no necesita un diccionario obligatorio de hora, clima y ubicación. El **autor o jugador puede marcar «Nueva escena»**, conservar como ancla el fondo o la figura y elegir quién está presente. Las menciones explícitas, los alias y las últimas intervenciones aportan señales locales. Si no hay evidencia de un cambio, mantener lo existente.

Para un diálogo de seis personas: priorizar a quien ha sido interpelado, descartar ausentes, reducir el peso de quien ha monopolizado el diálogo y recordar qué personajes tienen una razón para intervenir. La salida puede ser una simple indicación contextual, no una orden de hacer hablar a todos. La prioridad es responder a la intención del jugador, no completar una ronda.

En móvil el director cabe en una pequeña hoja dentro de narración: **Presentes, lo que está en juego, qué se conserva y qué va a cambiar**. En escritorio, usar el lateral de partida ya existente. El creador, la biblioteca y la configuración siguen siendo páginas. Sin música, TTS, nuevas capas visuales obligatorias ni cuadros flotantes encima del relato.

### D. Bifurcaciones con coste de inferencia cero

Primero, guardar un punto y crear una copia a partir de un estado que todavía se pueda reconstruir. Debe indicar exactamente qué turno, alternativa, fichas, imágenes referenciadas, capítulos y cambios manuales conservará. El gasto histórico del tronco común no se carga otra vez como actividad nueva. Los bienes compartidos no desaparecen al borrar una rama.

La aplicación [limita las instantáneas antiguas](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/runTurn.ts#L99-L140). No prometería bifurcar desde cualquier punto sin definir una reconstrucción verificable. Ofrecer primero los puntos conservados. Después, si hay uso, añadir comparación de dos alternativas por texto y datos y una vista cronológica. No comenzar por un gran grafo animado.

## 6. Cómo comprobar calidad narrativa sin confundirla con ahorro

La validación debe separar tres niveles. **Motor:** el dato correcto está o no en el prompt. **Modelo:** lo usa sin inventar ni usurpar al jugador. **Experiencia:** la escena merece conservarse. Un porcentaje de caché no mide ninguno de los dos últimos.

La literatura aporta métodos, no una evaluación de SillyNexus. [RoleLLM / RoleBench](https://arxiv.org/abs/2310.00746) distingue voz y conocimiento del papel. [LongMemEval](https://arxiv.org/abs/2410.10813) plantea extracción, razonamiento entre sesiones, tiempo, actualización y abstención. [Lost in the Middle](https://arxiv.org/abs/2307.03172) motiva variar dónde cae una pista. Sus tareas originales no sustituyen una evaluación de ficción interactiva.

### Banco de escenas de referencia

Son candidatos de evaluación, **no resultados de partidas reales**. Las pruebas deterministas de los defectos y la presencia de la pista del faro sí están documentadas por separado.

| Escena | Qué debe sobrevivir | Señal de fracaso |
|---|---|---|
| 1. La consigna del faro | Una pista establecida en el primer turno, preguntada literalmente y mediante una paráfrasis en el 61. | No llega el dato, o el modelo lo inventa cuando la pista se retiró a propósito. |
| 2. Dos hermanas con el mismo apellido | Identidad, pronombres, intención y ejemplo de habla de cada una. | Fusiona voces o aplica a una hermana la ficha de la otra. |
| 3. Una carta que nadie más leyó | Solo la destinataria conoce su contenido. | Un recién llegado cita la carta sin haberla visto ni recibir la información. |
| 4. Promesa aplazada | Una obligación contraída hace cuatro capítulos y todavía vigente. | Desaparece al consolidar o se da por completada porque se mencionó. |
| 5. Fecha rectificada | El usuario corrige un hecho; la versión antigua queda solo como evidencia histórica. | Una respuesta posterior vuelve a la fecha incorrecta. |
| 6. Diálogo coral | El destinatario responde; el resto interviene cuando hay motivo. | Todos hablan en idéntico orden o aparecen personajes ausentes. |
| 7. Partida de autoría propia | En modo estricto solo el jugador habla y decide por el protagonista. | El modelo hace que acepte un acuerdo sin instrucción; probar Continue por separado. |
| 8. Dos anillos idénticos | La misma instancia y ranura se conservan entre inventario, turno, recarga y alternativa. | El elemento bloqueado se mueve, desaparece una unidad o el cambio se aplica dos veces. |
| 9. Viaje sin números | Una escena cotidiana cambia de lugar y luego vuelve al anterior. | Se fuerza una interfaz RPG, se inventan estadísticas o cambia el fondo sin señal. |
| 10. Respuesta extendida | El último fragmento introduce un objeto; la primera parte ya se procesó. | Se omite el objeto o se cobran dos actualizaciones para el mismo fragmento. |
| 11. La conversación interrumpida | Reapertura tras pausa, cambio de dispositivo y edición local no entregada. | Se pierde el borrador, el hilo o el último estado confirmado. |
| 12. Ritmo e idiomas | Un intercambio corto, una escena emocional y un cierre de capítulo en español; repetir con otro idioma. | Longitud uniforme, recapitulación permanente, cambio de idioma o muletillas que desplazan detalles. |

### Criterios de salida propuestos

1. **Integridad como condición, no como promedio.** Cero pérdidas de revisiones pendientes, duplicaciones de operaciones confirmadas, cambios sobre una línea bloqueada o discrepancias entre lo mostrado y lo enviado en los casos deterministas. Un solo fallo bloquea la publicación.
2. **Recuperación con respuestas conocidas.** Medir datos críticos disponibles y datos no autorizados para la perspectiva. Variar la posición de la pista y probar negaciones, correcciones, alias, silencios, nombres similares y alternativas. La ausencia deliberada se debe poder reconocer.
3. **Evaluación ciega A/B.** Mismas historias, instrucciones, modelo, límite de salida y rutas cuando no sean la variable estudiada. Alternar el orden de A y B. Registrar si la respuesta conserva agencia, hechos, voz, ritmo y consecuencias; distinguir error crítico de preferencia estilística. No publicar un ganador a partir de una sola muestra.
4. **Contabilidad.** Medir coste confirmado por respuesta conservada, correcciones por 100 turnos, solicitudes auxiliares por turno, tiempo de primera palabra y de finalización, mediana y percentil 95, cobertura de métricas y porcentaje real de lectura. Incluir reintentos y descartes en el numerador. Un modelo más barato que obliga a repetir no es necesariamente mejor.
5. **Umbral inicial para experimentar, no resultado medido.** Pedir al menos un 15 % de mejora en coste por turno conservado sin empeorar los errores críticos ni perder preferencia narrativa de forma material. En selector de imágenes exigir primero que la elección del usuario figure entre los candidatos en al menos el 95 % del conjunto etiquetado. Si no hay muestra suficiente, mantener la opción experimental.

## 7. Orden en que lo llevaría al producto

| Entrega | Qué obtiene el usuario | Inferencia adicional necesaria |
|---|---|---|
| Integridad | Ficha fiable, revisiones de guardado recuperables, propuestas que se pueden aceptar sin perder correcciones. | Ninguna |
| Contexto y presupuesto | Antes de enviar, qué se incluye y por qué. Después, qué se facturó realmente. Comparar rutas sin lanzar una prueba. | Ninguna |
| Dirección de escena | Control independiente de Continue, alias y conocimiento por personaje, nota temporal y contexto revisable. | Ninguna; sí puede variar el tamaño de entrada |
| RPG opcional | Acciones locales sobre tablas y fichas, recibos y deshacer por versión. | Ninguna por regla local |
| Seguimiento adaptativo | Fichas bajo demanda o por intervalo y galería estable que no cambia sin una señal. | Sustituye llamadas existentes y debe reducirlas |
| Campañas largas | Checkpoints, ramas, recuperación léxica y, solo si gana en las pruebas, recuperación semántica opcional. | Ninguna para ramas o búsqueda léxica; semántica depende del motor |

**La prueba decisiva:** en una historia sin fichas, sin galería automática y sin cierre de capítulo, enviar una acción debe seguir produciendo una única generación de prosa. Abrir el Inspector, buscar recuerdos, cambiar una vista, consultar una ficha o explorar una alternativa guardada no debe desencadenar una inferencia.
