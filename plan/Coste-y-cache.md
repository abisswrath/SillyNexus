# ¿Cuánto cuesta mantener una buena partida?

**Mi primera prueba sería cambiar solo el modelo auxiliar, no recortar el relato.** En el perfil RPG sintético de 60 turnos, las fichas, imágenes y memoria representan dos tercios del gasto proyectado con alta reutilización del prefijo. Si el actualizador de fichas conserva su precisión con una ruta menos cara, el jugador puede ahorrar sin perder ni una sola actualización. Después probaría actualizar menos veces, con una excepción para los cambios importantes.

**Qué es real:** los constructores de petición de [SillyNexus v0.12.1](https://github.com/abisswrath/SillyNexus/tree/5087200178c75dcceb475c34e032fb4a5d476d57), los estados de envío locales y los precios del catálogo público consultado. **Qué es simulado:** las respuestas, la cantidad de tokens de salida, la reutilización efectiva y todos los importes de campaña. No se hizo una inferencia de pago. No se midió si un modelo concreto narra mejor que otro.

## 1. Qué sale de la aplicación

| Decisión | Implementación comprobada | Consecuencia |
|---|---|---|
| Narración | [Sistema, historial y cola](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/prompts.ts#L172-L201), [historial literal](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/prompts.ts#L253-L276) y [último mensaje](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/prompts.ts#L340-L365). No se ofrece catálogo de funciones en el turno normal. | Conservar. Las instrucciones estables van delante; estado y recordatorio cambian al final. Al llegar el siguiente turno se reconstruye el mensaje anterior sin su cola volátil, por lo que el prefijo común no llega hasta el final de la petición previa. |
| Reparto, Codex y notas | Los perfiles actuales entran en el sistema. La referencia fijada puede usar base más corrección. La lore por palabra clave se guarda con el mensaje. Solo se reenvían las últimas notas recuperables, con [límites de búsqueda y longitud](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/notes.ts#L10-L16). | No deduplicar por título si el contenido cambia. Las notas no son memoria permanente. Editar un perfil puede justificar invalidar el prefijo para no sostener dos identidades contradictorias. |
| Valores iniciales | [Configuración inicial](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/defaults.ts#L685-L717): NanoGPT, `z-ai/glm-5.3-flash-uncensored`, Astorias, razonamiento bajo, historial sin límite y uso solicitado. [Herencia por historia](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/prompts.ts#L288-L331). | «Modelo por defecto», «mi historia» y «Auto» no son equivalentes. En una historia heredada vi `provider: astorias`; al elegir Auto explícitamente, la propiedad desapareció. No infiero la configuración personal del lector. |
| Fichas | [Configuración del motor](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/sheets.ts#L878-L902): si se habilita, `updates: every`; `every: 3` solo se usa en modo intervalo. La [petición](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/sheetAi.ts#L148-L206) incluye pasaje y fichas relevantes. | Tener el número 3 guardado no implica actualizar cada tres. No confundir el estado añadido a la narración con la llamada posterior que intenta actualizarlo. Una ficha manual también ocupa entrada si se envía. |
| Imágenes | [El creador condiciona el selector a la galería](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/StorylineCreator.tsx#L451-L462). El motor ofrece [etiquetas y claves, no píxeles](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/mediaPicker.ts#L19-L89), y [espera la selección después de la prosa](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/runTurn.ts#L234-L282). | No es generación de una imagen. Puede haber prosa visible antes de finalizar el turno. El catálogo por defecto vive en la parte estable del selector: reordenarlo en cada petición puede salir más caro que conservarlo. |
| Memoria | [Bloques y reserva](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/chapters.ts#L97-L117), [Parte al llegar a diez capítulos sueltos](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/chapters.ts#L550-L584). [Studio](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/storyStudio.ts#L478-L498) y [paquetes](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/storyImport.ts#L497-L525) activan memoria automática de partida nueva salvo preferencias aplicables. | Con 20 de reserva y capítulos de 20, el primer cierre llega a 40, no a 20. Resumir a 60 beneficia al siguiente turno, no a los 60 ya jugados. A 240 hay 11 resúmenes y una Parte; quedan seis capítulos sueltos y cinco dentro de la Parte. |

## 2. Precios públicos frente a coste observado

Captura del **16 de diciembre de 2026, 10:29:56 UTC**, según el campo `updated_at` del catálogo. Se usaron las respuestas de descubrimiento sin clave y el [normalizador de la aplicación](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/providers.ts#L173-L238). Los datos se expresan en USD por **millón** de tokens. Las rutas fijas pueden traer tarifas efectivas observadas, no garantizadas; los valores Auto de esta tabla son las referencias públicas de cada modelo. Los enlaces son dinámicos; las cuatro capturas normalizadas pertenecen al paquete de diagnóstico descrito en la [auditoría](Auditoria-SillyNexus.md).

| Modelo y ruta | Entrada nueva | Lectura | Salida | Uso en el cálculo |
|---|---:|---:|---:|---|
| [GLM 5.3 Flash Uncensored](https://api.nano-gpt.com/api/models/z-ai%2Fglm-5.3-flash-uncensored/providers) · Astorias | 0,0525 | 0,0294 | 0,294 | Narración heredada |
| Mismo modelo · Arnict | 0,0250005 | 0,0100002 | 0,105 | Candidato de comparación; región publicada US |
| Mismo modelo · Entrim | 0,02625 | 0,0105 | 0,11025 | Candidato de comparación; región publicada EU |
| Mismo modelo · Auto | 0,20 | 0,07 | 0,80 | Referencia, no representa una suscripción |
| [GLM 5.3 Flash normal](https://api.nano-gpt.com/api/models/z-ai%2Fglm-5.3-flash/providers) · Auto | 0,10 | 0,025 | 0,30 | Candidato para auxiliares |
| Flash normal · Pareto | 0,0354375 | 0,0070875 | 0,118125 | Candidato barato para conversaciones calientes; región sin precisar |
| Flash normal · Greenference | 0,02625 | 0,02625 | 0,0735 | Mismo precio de entrada con o sin lectura |
| [DeepSeek V4.1 Flash Uncensored](https://api.nano-gpt.com/api/models/deepseek%2Fdeepseek-v4.1-flash-uncensored/providers) · Auto | 0,33 | 0,009 | 1,32 | Fichas y selector visual del perfil NanoGPT |
| [GLM 5.3 Uncensored](https://api.nano-gpt.com/api/models/z-ai%2Fglm-5.3-uncensored/providers) · Auto | 0,55 | 0,30 | 1,40 | Resúmenes y Partes del perfil NanoGPT |

**Dos detalles cambian la decisión.** La entrada fría del actualizador anunciado como barato costaba en esta captura unas 6,3 veces la entrada de Astorias para narración. Su lectura, en cambio, era muy barata. Y conseguir una lectura en Greenference no reducía la tarifa de entrada publicada. El indicador de caché aislado no puede escoger la ruta más económica.

### Comparación a igualdad de carga

Ejemplo puramente aritmético: **1.000 solicitudes**, cada una con 10.000 tokens de entrada y 350 de salida facturable. En la columna caliente se supone que 9.000 de los 10.000 se cobran como lecturas. No es el porcentaje histórico de ninguna ruta ni el 90 % del prefijo de las campañas posteriores.

| Modelo / ruta | 1.000 en frío | 1.000 con 9.000 leídos por petición | Lectura práctica |
|---|---:|---:|---|
| Flash Uncensored · Astorias | 0,6279 USD | 0,4200 USD | Punto de comparación de la aplicación |
| Flash Uncensored · Arnict | 0,2868 USD | 0,1518 USD | Un 63,9 % menos en el ejemplo caliente, no una garantía de calidad |
| Flash Uncensored · Entrim | 0,3011 USD | 0,1593 USD | Un 62,1 % menos; revisar latencia antes de elegir |
| Flash Uncensored · Auto | 2,2800 USD | 1,1100 USD | Puede no ser el precio marginal si hay suscripción |
| Flash normal · Auto | 1,1050 USD | 0,4300 USD | Es otro modelo, no una simple opción de ruta |
| Flash normal · Pareto | 0,3957 USD | 0,1406 USD | Ventaja grande con mucho contexto repetido |
| Flash normal · Greenference | 0,2882 USD | 0,2882 USD | Más interesante en este ejemplo frío que Pareto |

Según el catálogo de Flash Uncensored, Arnict, Astorias y Entrim comunicaban respectivamente **1.990, 2.101 y 5.631 ms** hasta el primer token, y tasas históricas de lectura de **83,47 %, 87,96 % y 98,65 %**. Son estadísticas agregadas del proveedor, no mediciones de SillyNexus. La mayor tasa no coincide con el menor coste teórico ni con la primera palabra más rápida. No cambiaría a todos los usuarios de ruta basándome en esta foto.

**Decisión de producto:** mostrar «coste esperado de 100 turnos como los tuyos», con precio, moneda, unidad, fecha, cobertura de datos y un intervalo frío/caliente. Comparar dentro de las preferencias de región, tratamiento de datos, disponibilidad y modelo del usuario. Distinguir precio de lista, efectivo, observado en la propia sesión y plan de suscripción. No enviar pruebas de pago ni cambiar de modelo en silencio.

## 3. Método reproducible y límites

1. Se recorrió `runTurn` con datos reproducibles de `tests/fixtures.ts`. Los textos ingleses son intencionadamente repetitivos: acción de 100 unidades UTF-16, prosa de 820, notas de 120 cuando se activan. La ficha normal mide 1.500 unidades. Los resúmenes simulados miden 2.800. Esta campaña sirve para aislar cambios de estructura; no representa la distribución real de una novela.
2. Se contaron los contenidos de mensajes en el orden del cuerpo, deteniéndose en el primer cambio de rol, modelo o contenido. Hay dos series: unidades UTF-16 y una referencia BPE independiente con el vocabulario público `o200k_base`, SHA-256 comprobado y tres vectores del [Cookbook de OpenAI](https://developers.openai.com/cookbook/examples/how_to_count_tokens_with_tiktoken). Se tokeniza cada contenido por separado. **No es el tokenizador de GLM ni de DeepSeek.** No incluye la plantilla de conversación del proveedor, sus marcadores de rol o transformaciones internas.
3. «Prefijo común» es la suma de los tokens iniciales iguales a la petición narrativa anterior dividida por la entrada narrativa de los turnos 2 a N. Pondera por tamaño. El primer turno se cobra en frío. No compara con todas las entradas almacenadas por el proveedor. La tasa de lectura facturada podría ser distinta en ambos sentidos.
4. En las tablas de campaña, frío, medio y alto atribuyen tarifa de lectura al **0 %, 50 % y 90 % del prefijo común**, no de toda la entrada. El resto se valora como entrada normal. Se incluyen por llamada 350 tokens facturables de salida de narrador, 90 de ficha, 30 de selector y 650 de resumen, incluido cualquier razonamiento dentro del supuesto. Son presupuestos hipotéticos independientes de la longitud de los textos utilizados para construir el historial.
5. En esas tablas los auxiliares se valoran sin descuento de caché, como referencia conservadora. El experimento de imágenes varía esa hipótesis por separado. No se contabilizan escrituras con recargo, reintentos, errores, créditos de suscripción, mínimos, impuestos, ilustraciones nuevas, Architect ni Impersonate. Si una ruta cobra por escritura o retención, hay que incluirlos según su contrato sin duplicar la entrada.
6. Para las fichas se usa el planificador y el constructor reales; se avanza el cursor simulando éxito sin modificar la ficha. Para memoria se ejecuta el empaquetado con resúmenes prefijados; el selector recibe una respuesta simulada. Los contadores representan solicitudes **planificadas o simuladas**, sin tráfico de inferencia. Los importes estiman el efecto aislado de cada variable, no la precisión de las fichas ni la capacidad de seguir una trama.

**Control por idioma.** Una misma idea redactada en tres idiomas dio estas parejas «longitud/4 de la app → BPE de referencia»: inglés 37 → 33, español 34 → 38, japonés 15 → 55. Son tres frases, no factores universales. El [estimador actual](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/prompts.ts#L421-L427) es útil para orientación, no para afirmar que se cabe en un contexto. Etiquetar la estimación y calibrarla por modelo real con uso observado. Si no se conoce el límite, decirlo.

## 4. Historial literal, ventanas y capítulos

Las ventanas de 20 o 25 son límites deslizantes de turnos literales. El escalonado **20–30 es experimental**: deja crecer de 20 a 30 y vuelve a 20 en un solo recorte. Aquí no guarda resúmenes. «Capítulos» sí guarda memoria, con grupos de 20 y reserva de 20. **No son equivalentes en continuidad.**

| Turnos | Estrategia | Entrada narrativa BPE | Prefijo común | Máximo por petición narrativa | Solicitudes totales | Frío USD | Medio USD | Alto USD |
|---:|---|---:|---:|---:|---:|---:|---:|---:|
| 60 | Completo | 648.271 | 96,41 % | 17.295 | 60 | 0,04021 | 0,03304 | 0,02730 |
| 60 | Fija 20 | 476.671 | 60,41 % | 8.715 | 60 | 0,03120 | 0,02790 | 0,02527 |
| 60 | Fija 25 | 517.371 | 60,36 % | 9.815 | 60 | 0,03334 | 0,02976 | 0,02690 |
| 60 | Escalonada 20–30 | 517.591 | 93,04 % | 10.915 | 60 | 0,03335 | 0,02783 | 0,02342 |
| 60 | Capítulos | 573.951 | 95,08 % | 13.579 | 62 | 0,04392 | 0,03767 | 0,03266 |
| 240 | Completo | 7.345.031 | 98,73 % | 56.894 | 240 | 0,41031 | 0,32661 | 0,25964 |
| 240 | Fija 20 | 2.045.231 | 50,33 % | 8.715 | 240 | 0,13207 | 0,12021 | 0,11072 |
| 240 | Fija 25 | 2.283.931 | 46,12 % | 9.815 | 240 | 0,14460 | 0,13246 | 0,12274 |
| 240 | Escalonada 20–30 | 2.287.231 | 92,41 % | 10.915 | 240 | 0,14478 | 0,12041 | 0,10092 |
| 240 | Capítulos | 3.190.811 | 95,43 % | 18.932 | 252 | 0,25368 | 0,21856 | 0,19046 |

**La comparación más limpia es fija 25 contra escalonada.** A 240 turnos el volumen de entrada difiere en solo un 0,14 %. Cambiar cuándo se expulsa historial eleva el prefijo común del 46,12 al 92,41 %. En frío apenas hay diferencia de coste; en alta reutilización baja un 17,78 %. El precio es que el máximo por petición sube y se olvidan bloques enteros a la vez.

**La comparación más importante es la de memoria.** En 60 turnos el coste alto de capítulos supera en un 19,64 % al historial completo. En 240 resulta un 26,64 % inferior, con menor pico de contexto. La entrada adicional de resúmenes fue de 10.541 y 91.910 tokens BPE de referencia respectivamente. El punto de equilibrio depende del tamaño del relato, del resumen, de los precios de cada modelo y de cuándo acaba la sesión. No existe una cifra universal de turnos.

**No poner 20 de límite sobre 20 de reserva + 20 de bloque.** A los 39 turnos todavía no hay capítulo elegible y solo se enviarían los últimos 20. Los 19 anteriores estarían temporalmente fuera. La aplicación ya ofrece una advertencia para este caso. Para mantener continuidad usar historial sin límite de turnos mientras haya margen, o al menos 39 con esos ajustes y empaquetado puntual. Si el resumen tarda o falla, esa cifra por sí sola tampoco basta. El presupuesto de tokens del modelo sigue mandando.

### Qué ocurrió con una pista en castellano

Se introdujo `BRUMA-731` en la primera respuesta y se preguntó en dos ramas independientes después del turno 60: «¿Cuál era la consigna del faro?» y «¿Qué palabra acordamos en la torre de luz?». No se generó una respuesta final. La prueba mide si la información llega al modelo, no si la utilizaría bien.

| Política | Primera petición sin pista | Presente en los 59 envíos posteriores al primero | Pregunta literal | Paráfrasis |
|---|---:|---:|---|---|
| Completo | Nunca | 59 | Sí | Sí |
| Fija 20 | 22 | 20 | No | No |
| Escalonada 20–30 | 32 | 30 | No | No |
| Resumen que conserva la pista | Nunca | 59 | Sí | Sí |
| Resumen que la omite | 41 | 39 | No | No |
| Omisión + Codex con `faro` | 41 | 39 | Sí | No |
| Omisión + Codex con `faro` y `torre de luz` | 41 | 39 | Sí | Sí |

Se forzó deliberadamente la conservación o la omisión en el resumen; no se estima la probabilidad de error. La entrada de control no revelada y no fijada no apareció. **Antes de pagar embeddings, aprovecharía alias editables, hechos confirmados y vínculos al turno original.** La app ya puede resolver esta segunda formulación sin otra inferencia. El siguiente salto es encontrar paráfrasis no anticipadas y verificar que la pista estaba disponible para ese personaje, no solo para el narrador.

## 5. El perfil RPG y sus costes ocultos

Una ficha de 1.500 caracteres, notas, menús, capítulos automáticos y selector activado deliberadamente con el catálogo visual mínimo. Activar el selector en la simulación no significa que todas las historias nuevas sin arte lo activen. La política de una selección cada cinco turnos es una **aproximación experimental** a un cambio de escena; no hay un detector de escenas validado.

| Turnos | Fichas / selector | Narrador | Fichas | Selector | Memoria | Total | Frío USD | Alto USD |
|---:|---|---:|---:|---:|---:|---:|---:|---:|
| 60 | Cada turno / cada turno | 60 | 60 | 60 | 2 | 182 | 0,09010 | 0,07859 |
| 60 | Cada 3 / cada turno | 60 | 20 | 60 | 2 | 142 | 0,07272 | 0,06121 |
| 60 | Cada 3 / cada 5 | 60 | 20 | 12 | 2 | 94 | 0,06172 | 0,05021 |
| 240 | Cada turno / cada turno | 240 | 240 | 240 | 12 | 732 | 0,43839 | 0,37417 |
| 240 | Cada 3 / cada turno | 240 | 80 | 240 | 12 | 572 | 0,36885 | 0,30463 |
| 240 | Cada 3 / cada 5 | 240 | 80 | 48 | 12 | 380 | 0,32488 | 0,26066 |

Con la misma narración sintética, el primer escenario alto de 60 turnos se reparte en **0,02660 USD** de texto, **0,03063** de fichas, **0,01374** de selección y **0,00762** de memoria. Los auxiliares suponen el **66,15 %**. En la sesión larga representan un 63,86 %. Reducir el número de solicitudes un 48 % no reduce los dólares un 48 %: las solicitudes tienen precios y tamaños distintos.

### Ahorro sin reducir frecuencia

Sustitución hipotética de tarifas con la **misma** entrada, primero solo en fichas y luego también en selección. El narrador y los resúmenes se mantienen. Flash se refiere aquí a `z-ai/glm-5.3-flash` normal en Auto.

| 60 turnos, alta reutilización narrativa | Auxiliares originales | Solo fichas con Flash | Fichas y selector con Flash | Ambos con Flash y el doble de salida auxiliar |
|---|---:|---:|---:|---:|
| Actualización y selector en cada turno | 0,07859 USD | 0,05670 USD | 0,04695 USD | 0,04911 USD |
| Actualización cada 3 y selector cada 5 | 0,05021 USD | 0,04080 USD | 0,03885 USD | 0,03950 USD |

Esta es la hipótesis de mayor valor para probar: hasta **aproximadamente un 40 % menos sin cambiar la frecuencia** en la primera fila. Si el nuevo proveedor hace más razonamiento, falla al formatear, interpreta peor el inventario o genera más reintentos, el resultado puede cambiar mucho. No hay evidencia aquí para sustituir el modelo por defecto automáticamente.

**Fichas largas.** En otra serie sin resúmenes, mantuve 60 turnos, 20 actualizaciones y 60 selecciones. Pasar de una ficha de 1.500 a dos de 8.000 caracteres elevó la proyección alta de 0,05585 a 0,08925 USD. El prefijo común cayó de 93,36 a 71,91 % pese a que su longitud absoluta acumulada era la misma. La pérdida procede de la cola más grande. La solución sería proyectar secciones pertinentes de PNJ, no recortar la ficha guardada ni eliminar los hechos de la protagonista.

## 6. El selector visual merece su propia política de caché

En la primera serie, pasar de ningún recurso a 200 fondos y 200 figuras elevó el contenido de 2.652 a 30.105 unidades UTF-16; de 572 a 6.925 tokens de referencia. Una segunda serie usa identificadores con tres cifras, conserva 820 caracteres de prosa y mide prefijos **entre peticiones del selector**, no respecto a la narración. No se mandan las imágenes. El experimento cambia la lista de etiquetas, no clasifica escenas reales.

| Selector durante 60 turnos | Llamadas | Entrada BPE | Prefijo acumulado BPE | Frío USD | 90 % del prefijo leído | 100 % del prefijo leído |
|---|---:|---:|---:|---:|---:|---:|
| 200 + 200 estables | 60 | 415.620 | 397.306 | 0,13953 | 0,02475 | 0,01200 |
| 10 + 10 estables | 60 | 50.820 | 38.586 | 0,01915 | 0,00800 | 0,00676 |
| 10 + 10 renovados cada 10 turnos | 60 | 50.820 | 36.781 | 0,01915 | 0,00852 | 0,00734 |
| 10 + 10 rotados cada turno | 60 | 50.820 | 17.287 | 0,01915 | 0,01415 | 0,01360 |
| Una selección cada 10 turnos con 10 + 10 | 6 | 5.082 | 1.465 | 0,00191 | 0,00149 | 0,00144 |

**Sorpresa:** bajo el supuesto extremo de cobrar todo el prefijo como lectura, la lista completa estable sale algo más barata que una lista corta que cambia constantemente. Con un umbral mínimo de caché, una lista corta podría no ser elegible en absoluto. Por eso elegiría candidatos **por escena**, no por frase:

1. Conservar la imagen visible y las opciones de mantenerla o no mostrar figura. Respetar siempre la selección manual.
2. Preparar localmente un conjunto ordenado por IDs estables: personajes aludidos, alias, última figura, ubicación conocida y etiquetas del autor. No crear un servicio de seguimiento de clima u hora.
3. Si nada relevante cambia, no llamar. Si hay una coincidencia inequívoca, usar la regla del autor. Si hay varias, consultar el selector con ese conjunto estable. Si falla, conservar la escena y la narración.
4. Antes de activarlo por defecto, medir cuántas veces la elección humana estaba realmente entre los candidatos, los cambios de imagen injustificados, la latencia y el coste completo. Permitir elegir catálogo completo.

## 7. Qué hace realmente la caché en cada conexión

| Ruta | Hecho comprobado | Recomendación |
|---|---|---|
| [NanoGPT: caché](https://docs.nano-gpt.com/api-reference/miscellaneous/prompt-caching) y [selección](https://docs.nano-gpt.com/api-reference/miscellaneous/provider-selection) | La caché implícita funciona en rutas compatibles sin parámetro extra. `caching: true` restringe el enrutamiento a proveedores capaces; no anota por sí solo un prefijo, no garantiza acierto ni equivale a elegir Claude con caché explícita. La selección explícita de proveedor es de pago por uso y excluye cobertura de suscripción para esa petición. | Separar Auto, ruta fija y preferencia por capacidad de caché. No combinar ciegamente con ordenación por precio. La afinidad de ruta no es el tiempo de vida de la entrada. Exponer incompatibilidades antes de enviar. |
| [OpenRouter](https://openrouter.ai/docs/guides/best-practices/prompt-caching) | SillyNexus ya manda `session_id` por historia en narración. La plataforma documenta afinidad por conversación, condicionada por la ruta y el precio de lectura. La ruta fija de SillyNexus restringe el proveedor y desactiva el cambio automático. | No prometer un hit por existir `session_id`. Separar coste de entrada del de respuesta completa. No usar una caché de respuestas exactas para Retry creativo. |
| [OpenAI](https://developers.openai.com/api/docs/guides/prompt-caching/) | El cuerpo de narración directo a `api.openai.com` añade `prompt_cache_key`. El prefijo idéntico sigue importando. | Mantener estable la clave dentro de una partida. Registrar `cached_tokens` cuando se reciba y distinguir los modelos que cobran escrituras. |
| [Claude](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) | La API Messages documenta `cache_control` y duraciones de 5 minutos o 1 hora. Las pasarelas no siempre generan los marcadores automáticamente. | Solo habilitarlo mediante adaptador probado para la ruta concreta. Elegir el final de un bloque estable y presupuestar la escritura. No añadir campos arbitrarios al resto de modelos. |
| [Gemini](https://ai.google.dev/gemini-api/docs/caching) | El soporte, umbral y coste dependen de familia e interfaz. Una API compatible puede no exponer las métricas nativas. | Leer el contrato que recibe realmente la app. No aplicar el umbral de otra familia ni suponer que no llegó caché porque no se publicó un contador. |
| [llama.cpp](https://github.com/ggml-org/llama.cpp/blob/7b923e60af99239b876f33c192b736623ab573cf/tools/server/README.md#L608) y otros servidores locales | El beneficio local suele ser trabajo de prellenado evitado, no un dólar ahorrado. La documentación de llama.cpp distingue [tokens reutilizados y tiempos de preparación](https://github.com/ggml-org/llama.cpp/blob/7b923e60af99239b876f33c192b736623ab573cf/tools/server/README.md#L1558-L1585). | Mostrar tiempo hasta la primera palabra, preparación y velocidad si se conoce. Ocultar costes en la cabecera local sin borrar históricos de mensajes. |

El [servidor actual](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/server/app.ts#L404-L407) admite `session_id` y `prompt_cache_key` pero no incorpora `caching` o `cache_control` como campos superiores normales. No bastaría un interruptor en React. La adaptación afecta tipos, validación del servidor, construcción del cuerpo, pruebas del transporte y normalización de la respuesta.

### Confundir estos cinco datos produce decisiones caras

| Dato | Qué demuestra | Qué no demuestra |
|---|---|---|
| Hash del sistema | Coinciden modelo, sistema y catálogo de herramientas según [la función actual](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/prompts.ts#L391-L424). | No cubre toda la conversación, la ruta ni el endpoint. Pasar de Astorias a Auto mantuvo el hash y `firstDiff` sí indicó `provider`. Cambiar la política global sí modificó el hash. |
| Prefijo común local | Hay una porción de entrada repetida. | No confirma que la caché siga viva, que se facture con descuento o que el servidor tokenice igual. |
| Capacidad e histórico del catálogo | Es una pista sobre la ruta. | No es el resultado de esta historia. |
| Lecturas y escrituras informadas | Si el dato es positivo hay evidencia de reutilización o creación. | No hay que sumar alias de un mismo campo ni asumir la misma definición del total de entrada en todas las APIs. |
| Importe y moneda del proveedor | Sirven para conciliar gasto si el origen y la unidad son inequívocos. | Un precio calculado no es un recibo. Si faltan cargos, presentar mínimo conocido y cantidad desconocida. |

La [normalización](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/usage.ts#L27-L52) reconoce `cache_read_input_tokens`, `cache_creation_input_tokens` y campos anidados de estilo OpenAI. Con respuestas sintéticas que **solo** aportaban `prompt_cache_hit_tokens` o `x_nanogpt_pricing.cacheReadInputTokens`, quedó sin dato. No se puede concluir que todas las llamadas reales a esos servicios estén mal medidas: algunos devuelven también los campos ya soportados. Incorporar alias por adaptador, con prioridad documentada, prueba de cero real y prevención de doble suma. En streaming comprobar el último evento, incluso si la prosa ya terminó.

## 8. Diseño de una política de contexto que se pueda explicar

**Un preparador común para crear, previsualizar y enviar.** Cada segmento produce texto, origen, versión, estado de inclusión y motivo. Definir presupuesto de entrada tras reservar salida, razonamiento aplicable y margen del formato. Usar el menor límite conocido del modelo y ruta. Si falta el dato, mostrar incertidumbre. No fragmentar instrucciones obligatorias para fingir que caben.

| Orden | Contenido | Si no cabe |
|---|---|---|
| Estable | Reglas de autor y protagonista, estilo, núcleo de mundo, perfiles esenciales y política global en su posición contractual | Avisar y permitir editar. No truncar silenciosamente una regla esencial. |
| Memoria consolidada | Partes y capítulos con fuentes, hilo abierto relevante | Compactar en bloques cuando compense o lo exija el contexto. No regenerar por cada turno. |
| Historial | Parejas completas de acción y respuesta, con la versión de lore que recibieron | Retirar grupos completos ya cubiertos. Mantener la reserva literal. Si no se puede, mostrar el intervalo que dejaría de estar disponible. |
| Cola actual | Hechos recuperados por escena, cambios confirmados, proyección de fichas, instrucción temporal, recordatorio y notas recientes | Reducir primero lo opcional, dejar rastro de exclusión y no quitar la entrada del jugador. |

El sistema no debería recomponer todos los mensajes para sustituir una imagen o actualizar la salud. Tampoco debería conservar una contradicción grave por ahorrar un fallo de caché. El plan debe decidir cuándo un cambio es una **corrección del canon** y cuándo es un **cambio ocurrido en la ficción**.

## 9. Prueba de proveedor que falta antes de elegir valores iniciales

Usaría el laboratorio con historias sintéticas. Compararía primero rutas del mismo modelo y variaría solo un parámetro a la vez. Para contrastar auxiliares usaría GLM 5.3 Flash normal como candidato. Ninguna llamada de esta fase se ha hecho.

1. Repetir apertura en frío, turnos consecutivos, pausas y reanudación. Registrar ruta solicitada y efectiva si aparece. No mantener caliente la caché enviando tráfico cuando el jugador no está.
2. Introducir cambios de ficha, edición de perfil, activación de lore, Retry, Extend, cambio de alternativa, capítulo y Parte. Distinguir pérdidas esperadas de prefijo de invalidaciones accidentales.
3. Guardar métricas mínimas: finalidad, ID de intento, versión, entrada, lectura, escritura, salida y razonamiento si se distinguen, USD confirmado o desconocido, primer texto visible, fin, reintento y si la respuesta se conservó. Texto íntegro solo en laboratorio deliberadamente activado.
4. Comparar **gasto total por turno que el usuario conserva**, incluyendo descartes y tareas de apoyo, junto con continuidad, voz, correcciones manuales y latencia. Si faltan costes, no declarar ganador. Usar el presupuesto explícitamente autorizado como límite y detener antes de superarlo.

**Qué activaría hoy:** para RP libre, fichas desactivadas o manuales y menús solo si aportan algo; en RPG, probar intervalo de 3 con actualización bajo demanda y vigilar que la ficha siga al día. En esta versión, por F02, esperar a que se aplique una ficha importante antes de enviar. Mantener resúmenes para campañas largas y revisar las pistas importantes. Las ventanas escalonadas, los disparadores de escena y el asesor de rutas son propuestas, no controles ya disponibles.
