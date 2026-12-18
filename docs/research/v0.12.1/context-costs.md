# How much does it cost to keep a good game going?

**My first test would be to change only the auxiliary model, not to trim the story.** In the synthetic 60-turn RPG profile, sheets, images and memory account for two thirds of the projected spending with high prefix reuse. If the sheet updater keeps its accuracy on a cheaper route, the player can save without losing a single update. Afterwards I would test updating less often, with an exception for important changes.

**What is real:** the request builders of [SillyNexus v0.12.1](https://github.com/abisswrath/SillyNexus/tree/5087200178c75dcceb475c34e032fb4a5d476d57), the local send states and the prices from the public catalog consulted. **What is simulated:** the responses, the number of output tokens, the effective reuse and all campaign amounts. No payment inference was made. It was not measured whether a given model narrates better than another.

## 1. What leaves the application

| Decision | Verified implementation | Consequence |
|---|---|---|
| Narration | [System, history and tail](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/prompts.ts#L172-L201), [literal history](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/prompts.ts#L253-L276) and [last message](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/prompts.ts#L340-L365). No function catalog is offered in the normal turn. | Keep. Stable instructions go first; state and reminder change at the end. When the next turn arrives, the previous message is rebuilt without its volatile tail, so the common prefix does not reach the end of the previous request. |
| Cast, Codex and notes | Current profiles enter the system. The pinned reference may use the base plus a correction. Keyword lore is stored with the message. Only the latest recoverable notes are resent, with [search and length limits](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/notes.ts#L10-L16). | Do not deduplicate by title if the content changes. Notes are not permanent memory. Editing a profile may justify invalidating the prefix so as not to sustain two contradictory identities. |
| Initial values | [Initial configuration](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/defaults.ts#L685-L717): NanoGPT, `z-ai/glm-5.3-flash-uncensored`, Astorias, low reasoning, unlimited history and requested usage. [Inheritance per story](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/prompts.ts#L288-L331). | “Default model”, “my story” and “Auto” are not equivalent. In an inherited story I saw `provider: astorias`; when Auto was chosen explicitly, the property disappeared. I do not infer the reader's personal configuration. |
| Sheets | [Engine configuration](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/sheets.ts#L878-L902): if enabled, `updates: every`; `every: 3` is only used in interval mode. The [request](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/sheetAi.ts#L148-L206) includes the passage and relevant sheets. | Having the number 3 stored does not mean updating every three. Do not confuse the state added to the narration with the later call that tries to update it. A manual sheet also takes up input if it is sent. |
| Images | [The creator ties the selector to the gallery](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/StorylineCreator.tsx#L451-L462). The engine offers [tags and keys, not pixels](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/mediaPicker.ts#L19-L89), and [waits for the selection after the prose](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/runTurn.ts#L234-L282). | It is not image generation. Prose may be visible before the turn finishes. The default catalog lives in the stable part of the selector: reordering it on every request may cost more than keeping it. |
| Memory | [Blocks and reserve](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/chapters.ts#L97-L117), [Part once ten loose chapters are reached](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/chapters.ts#L550-L584). [Studio](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/storyStudio.ts#L478-L498) and [packages](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/storyImport.ts#L497-L525) enable automatic memory for a new game, except for applicable preferences. | With a reserve of 20 and chapters of 20, the first close arrives at 40, not 20. Summarizing at 60 benefits the next turn, not the 60 already played. At 240 there are 11 summaries and one Part; six loose chapters remain and five are inside the Part. |

## 2. Public prices versus observed cost

Captured on **16 December 2026, 10:29:56 UTC**, according to the `updated_at` field of the catalog. The keyless discovery responses and the [application's normalizer](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/providers.ts#L173-L238). The data are expressed in USD per **million** tokens. Fixed routes may carry observed effective rates, not guaranteed ones; the Auto values in this table are each model's public reference prices. The links are dynamic; the four normalized captures belong to the diagnostic package described in the [audit](product-audit.md).

| Model and route | New input | Cache read | Output | Use in the calculation |
|---|---:|---:|---:|---|
| [GLM 5.3 Flash Uncensored](https://api.nano-gpt.com/api/models/z-ai%2Fglm-5.3-flash-uncensored/providers) · Astorias | 0.0525 | 0.0294 | 0.294 | Inherited narration |
| Same model · Arnict | 0.0250005 | 0.0100002 | 0.105 | Comparison candidate; published region US |
| Same model · Entrim | 0.02625 | 0.0105 | 0.11025 | Comparison candidate; published region EU |
| Same model · Auto | 0.20 | 0.07 | 0.80 | Reference; does not represent a subscription |
| [GLM 5.3 Flash regular](https://api.nano-gpt.com/api/models/z-ai%2Fglm-5.3-flash/providers) · Auto | 0.10 | 0.025 | 0.30 | Candidate for auxiliary calls |
| Regular Flash · Pareto | 0.0354375 | 0.0070875 | 0.118125 | Cheap candidate for warm conversations; region not specified |
| Regular Flash · Greenference | 0.02625 | 0.02625 | 0.0735 | Same input price with or without a cache read |
| [DeepSeek V4.1 Flash Uncensored](https://api.nano-gpt.com/api/models/deepseek%2Fdeepseek-v4.1-flash-uncensored/providers) · Auto | 0.33 | 0.009 | 1.32 | Sheets and visual selector of the NanoGPT profile |
| [GLM 5.3 Uncensored](https://api.nano-gpt.com/api/models/z-ai%2Fglm-5.3-uncensored/providers) · Auto | 0.55 | 0.30 | 1.40 | Summaries and Parts of the NanoGPT profile |

**Two details change the decision.** The cold input of the updater, advertised as cheap, cost in this capture about 6.3 times the input of Astorias for narration. Its cache read, by contrast, was very cheap. And obtaining a cache read at Greenference did not lower the published input rate. The isolated cache indicator cannot choose the cheapest route.

### Comparison at equal load

A purely arithmetic example: **1,000 requests**, each with 10,000 input tokens and 350 billable output tokens. In the warm column it is assumed that 9,000 of the 10,000 are charged as cache reads. It is not the historical percentage of any route, nor the 90% prefix of the later campaigns.

| Model / route | 1,000 cold | 1,000 with 9,000 cache-read per request | Practical reading |
|---|---:|---:|---|
| Flash Uncensored · Astorias | 0.6279 USD | 0.4200 USD | Comparison point of the application |
| Flash Uncensored · Arnict | 0.2868 USD | 0.1518 USD | 63.9% less in the warm example, not a guarantee of quality |
| Flash Uncensored · Entrim | 0.3011 USD | 0.1593 USD | 62.1% less; review latency before choosing |
| Flash Uncensored · Auto | 2.2800 USD | 1.1100 USD | May not be the marginal price if there is a subscription |
| Regular Flash · Auto | 1.1050 USD | 0.4300 USD | It is another model, not a simple route option |
| Regular Flash · Pareto | 0.3957 USD | 0.1406 USD | Large advantage with a lot of repeated context |
| Regular Flash · Greenference | 0.2882 USD | 0.2882 USD | More interesting than Pareto in this cold example |

According to the Flash Uncensored catalog, Arnict, Astorias and Entrim reported respectively **1,990, 2,101 and 5,631 ms** to the first token, and historical cache-read rates of **83.47%, 87.96% and 98.65%**. These are aggregate statistics from the provider, not measurements by SillyNexus. The higher rate does not coincide with the lowest theoretical cost or with the fastest first word. I would not switch all users' route based on this snapshot.

**Product decision:** show “expected cost of 100 turns like yours”, with price, currency, unit, date, data coverage and a cold/warm range. Compare within the user's region preferences, data handling, availability and model. Distinguish list price, effective price, price observed in the session itself and subscription plan. Do not send payment tests or switch models silently.

## 3. Reproducible method and limits

1. `runTurn` was traversed with reproducible data from `tests/fixtures.ts`. The English texts are deliberately repetitive: an action of 100 UTF-16 units, prose of 820, notes of 120 when activated. The regular sheet measures 1,500 units. The simulated summaries measure 2,800. This campaign serves to isolate structural changes; it does not represent the real distribution of a novel.
2. Message contents were counted in body order, stopping at the first change of role, model or content. There are two series: UTF-16 units and an independent BPE reference with the public `o200k_base` vocabulary, a checked SHA-256 and three vectors from the [OpenAI Cookbook](https://developers.openai.com/cookbook/examples/how_to_count_tokens_with_tiktoken). Each content is tokenized separately. **It is not the GLM or DeepSeek tokenizer.** It does not include the provider's conversation template, its role markers or internal transformations.
3. “Common prefix” is the sum of the initial tokens identical to the previous narrative request, divided by the narrative input of turns 2 to N. It is weighted by size. The first turn is charged cold. It is not compared against all the entries stored by the provider. The billed cache-read rate could differ in both directions.
4. In the campaign tables, cold, medium and high apply the cache-read rate to **0%, 50% and 90% of the common prefix**, not to the whole input. The rest is valued as regular input. Per call, 350 billable narrator output tokens, 90 for the sheet, 30 for the selector and 650 for the summary are included, including any reasoning within the assumption. These are hypothetical budgets, independent of the length of the texts used to build the history.
5. In those tables the auxiliary calls are valued without a cache discount, as a conservative reference. The image experiment varies that assumption separately. Cache writes with a surcharge, retries, errors, subscription credits, minimums, taxes, new illustrations, Architect or Impersonate are not counted. If a route charges for writes or retention, they must be included according to its contract without double-counting the input.
6. For sheets, the real planner and builder are used; the cursor advances by simulating success without modifying the sheet. For memory, packaging runs with preset summaries; the selector receives a simulated response. The counters represent **planned or simulated** requests, with no inference traffic. The amounts estimate the isolated effect of each variable, not the accuracy of the sheets or the ability to follow a plot.

**Language control.** The same idea written in three languages gave these pairs “app length/4 → reference BPE”: English 37 → 33, Spanish 34 → 38, Japanese 15 → 55. These are three sentences, not universal factors. The [current estimator](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/prompts.ts#L421-L427) is useful for orientation, not for claiming that something fits in a context. Label the estimate and calibrate it per real model with observed usage. If the limit is not known, say so.

## 4. Literal history, windows and chapters

The windows of 20 or 25 are sliding limits on literal turns. The staggered **20–30 is experimental**: it lets the history grow from 20 to 30 and returns to 20 in a single trim. It keeps no summaries here. “Chapters” does keep memory, with groups of 20 and a reserve of 20. **They are not equivalent in continuity.**

| Turns | Strategy | Narrative input BPE | Common prefix | Maximum per narrative request | Total requests | Cold USD | Medium USD | High USD |
|---:|---|---:|---:|---:|---:|---:|---:|---:|
| 60 | Full | 648,271 | 96.41% | 17,295 | 60 | 0.04021 | 0.03304 | 0.02730 |
| 60 | Fixed 20 | 476,671 | 60.41% | 8,715 | 60 | 0.03120 | 0.02790 | 0.02527 |
| 60 | Fixed 25 | 517,371 | 60.36% | 9,815 | 60 | 0.03334 | 0.02976 | 0.02690 |
| 60 | Staggered 20–30 | 517,591 | 93.04% | 10,915 | 60 | 0.03335 | 0.02783 | 0.02342 |
| 60 | Chapters | 573,951 | 95.08% | 13,579 | 62 | 0.04392 | 0.03767 | 0.03266 |
| 240 | Full | 7,345,031 | 98.73% | 56,894 | 240 | 0.41031 | 0.32661 | 0.25964 |
| 240 | Fixed 20 | 2,045,231 | 50.33% | 8,715 | 240 | 0.13207 | 0.12021 | 0.11072 |
| 240 | Fixed 25 | 2,283,931 | 46.12% | 9,815 | 240 | 0.14460 | 0.13246 | 0.12274 |
| 240 | Staggered 20–30 | 2,287,231 | 92.41% | 10,915 | 240 | 0.14478 | 0.12041 | 0.10092 |
| 240 | Chapters | 3,190,811 | 95.43% | 18,932 | 252 | 0.25368 | 0.21856 | 0.19046 |

**The cleanest comparison is fixed 25 versus staggered.** At 240 turns the input volume differs by only 0.14%. Changing when history is evicted raises the common prefix from 46.12% to 92.41%. In cold conditions there is hardly any cost difference; at high reuse it falls by 17.78%. The price is that the maximum per request rises and whole blocks are forgotten at once.

**The more important comparison is the memory one.** At 60 turns the high-reuse cost of chapters exceeds the full history by 19.64%. At 240 it is 26.64% lower, with a smaller context peak. The additional input from summaries was 10,541 and 91,910 reference BPE tokens, respectively. The break-even point depends on the size of the story, the summary, the prices of each model and when the session ends. There is no universal number of turns.

**Do not set a limit of 20 over a reserve of 20 + a block of 20.** At 39 turns there is still no eligible chapter, and only the last 20 would be sent. The previous 19 would be temporarily out. The application already offers a warning for this case. To keep continuity, use history without a turn limit while there is room, or at least 39 with those settings and occasional packaging. If the summary is slow or fails, that figure alone is not enough either. The model's token budget still governs.

### What happened to a clue written in Spanish

`BRUMA-731` was introduced in the first response and asked in two independent branches after turn 60: “What was the lighthouse's watchword?” and “What word did we agree on at the light tower?”. No final response was generated. The test measures whether the information reaches the model, not whether it would use it well.

| Policy | First request without the clue | Present in the 59 requests after the first | Literal question | Paraphrase |
|---|---:|---:|---|---|
| Full | Never | 59 | Yes | Yes |
| Fixed 20 | 22 | 20 | No | No |
| Staggered 20–30 | 32 | 30 | No | No |
| Summary that keeps the clue | Never | 59 | Yes | Yes |
| Summary that omits it | 41 | 39 | No | No |
| Omission + Codex with `faro` | 41 | 39 | Yes | No |
| Omission + Codex with `faro` and `torre de luz` | 41 | 39 | Yes | Yes |

Conservation or omission in the summary was forced deliberately; the probability of error is not estimated. The control entry, neither revealed nor pinned, did not appear. **Before paying for embeddings, I would take advantage of editable aliases, confirmed facts and links to the original turn.** The app can already resolve this second phrasing without further inference. The next step is to find unanticipated paraphrases and verify that the clue was available to that character, not only to the narrator.

## 5. The RPG profile and its hidden costs

A 1,500-character sheet, notes, menus, automatic chapters and a selector deliberately enabled with the minimal visual catalog. Enabling the selector in the simulation does not mean that every new story without art enables it. The policy of one selection every five turns is an **experimental approximation** of a scene change; there is no validated scene detector.

| Turns | Sheets / selector | Narrator | Sheets | Selector | Memory | Total | Cold USD | High USD |
|---:|---|---:|---:|---:|---:|---:|---:|---:|
| 60 | Every turn / every turn | 60 | 60 | 60 | 2 | 182 | 0.09010 | 0.07859 |
| 60 | Every 3 / every turn | 60 | 20 | 60 | 2 | 142 | 0.07272 | 0.06121 |
| 60 | Every 3 / every 5 | 60 | 20 | 12 | 2 | 94 | 0.06172 | 0.05021 |
| 240 | Every turn / every turn | 240 | 240 | 240 | 12 | 732 | 0.43839 | 0.37417 |
| 240 | Every 3 / every turn | 240 | 80 | 240 | 12 | 572 | 0.36885 | 0.30463 |
| 240 | Every 3 / every 5 | 240 | 80 | 48 | 12 | 380 | 0.32488 | 0.26066 |

With the same synthetic narration, the first high-reuse scenario at 60 turns is split into **0.02660 USD** for text, **0.03063** for sheets, **0.01374** for selection and **0.00762** for memory. Auxiliary requests account for **66.15%**. In the long session they represent 63.86%. Reducing the number of requests by 48% does not reduce the dollars by 48%: the requests have different prices and sizes.

### Savings without reducing frequency

Hypothetical rate substitution with the **same** input, first only for sheets and then also for the selector. The narrator and the summaries are kept. Here Flash refers to `z-ai/glm-5.3-flash` regular on Auto.

| 60 turns, high narrative reuse | Original auxiliary calls | Sheets only with Flash | Sheets and selector with Flash | Both with Flash and double auxiliary output |
|---|---:|---:|---:|---:|
| Update and selector on every turn | 0.07859 USD | 0.05670 USD | 0.04695 USD | 0.04911 USD |
| Update every 3 and selector every 5 | 0.05021 USD | 0.04080 USD | 0.03885 USD | 0.03950 USD |

This is the hypothesis of greatest value to test: up to **roughly 40% less without changing the frequency** in the first row. If the new provider reasons more, fails at formatting, interprets the inventory worse or generates more retries, the result may change a lot. There is no evidence here to replace the default model automatically.

**Long sheets.** In another series without summaries, I kept 60 turns, 20 updates and 60 selections. Going from one sheet of 1,500 characters to two of 8,000 characters raised the high projection from 0.05585 to 0.08925 USD. The common prefix fell from 93.36% to 71.91% even though its cumulative absolute length was the same. The loss comes from the larger tail. The solution would be to project the relevant NPC sections, without trimming the saved sheet or deleting the protagonist's facts.

## 6. The visual selector deserves its own cache policy

In the first series, going from no assets to 200 backgrounds and 200 figures raised the content from 2,652 to 30,105 UTF-16 units, and from 572 to 6,925 reference tokens. A second series uses three-digit identifiers, keeps 820 characters of prose and measures prefixes **between selector requests**, not relative to the narration. The images are not sent. The experiment changes the list of labels; it does not classify real scenes.

| Selector over 60 turns | Calls | Input BPE | Cumulative prefix BPE | Cold USD | 90% of prefix read | 100% of prefix read |
|---|---:|---:|---:|---:|---:|---:|
| 200 + 200 stable | 60 | 415,620 | 397,306 | 0.13953 | 0.02475 | 0.01200 |
| 10 + 10 stable | 60 | 50,820 | 38,586 | 0.01915 | 0.00800 | 0.00676 |
| 10 + 10 renewed every 10 turns | 60 | 50,820 | 36,781 | 0.01915 | 0.00852 | 0.00734 |
| 10 + 10 rotated every turn | 60 | 50,820 | 17,287 | 0.01915 | 0.01415 | 0.01360 |
| One selection every 10 turns with 10 + 10 | 6 | 5,082 | 1,465 | 0.00191 | 0.00149 | 0.00144 |

**Surprise:** under the extreme assumption of charging the whole prefix as a read, the full stable list comes out somewhat cheaper than a short list that changes constantly. With a minimum cache threshold, a short list might not be eligible at all. That is why I would choose candidates **per scene**, not per sentence:

1. Keep the visible image and the options to keep it or not show a figure. Always respect the manual selection.
2. Prepare locally a set ordered by stable IDs: characters alluded to, aliases, last figure, known location and author labels. Do not create a weather or time tracking service.
3. If nothing relevant changes, do not call. If there is an unambiguous match, use the author's rule. If there are several, query the selector with that stable set. If it fails, keep the scene and the narration.
4. Before enabling it by default, measure how many times the human choice was actually among the candidates, unjustified image changes, latency and the full cost. Allow choosing the full catalog.

## 7. What the cache actually does on each connection

| Route | Verified fact | Recommendation |
|---|---|---|
| [NanoGPT: cache](https://docs.nano-gpt.com/api-reference/miscellaneous/prompt-caching) and [selection](https://docs.nano-gpt.com/api-reference/miscellaneous/provider-selection) | Implicit caching works on compatible routes without an extra parameter. `caching: true` restricts routing to capable providers; it does not by itself annotate a prefix, does not guarantee a hit, and is not equivalent to choosing Claude with explicit caching. Explicit provider selection is pay-per-use and excludes subscription coverage for that request. | Separate Auto, fixed route and preference for cache capability. Do not blindly combine with price ordering. Route affinity is not the lifetime of the input. Expose incompatibilities before sending. |
| [OpenRouter](https://openrouter.ai/docs/guides/best-practices/prompt-caching) | SillyNexus already sends `session_id` per story in narration. The platform documents conversation affinity, conditioned by the route and the read price. SillyNexus's fixed route restricts the provider and disables automatic switching. | Do not promise a hit merely because `session_id` exists. Separate input cost from full-response cost. Do not use an exact-response cache for creative Retry. |
| [OpenAI](https://developers.openai.com/api/docs/guides/prompt-caching/) | The narration body sent directly to `api.openai.com` adds `prompt_cache_key`. The identical prefix still matters. | Keep the key stable within a game. Record `cached_tokens` when received and distinguish the models that charge for writes. |
| [Claude](https://platform.claude.com/docs/en/build-with-claude/prompt-caching) | The Messages API documents `cache_control` and durations of 5 minutes or 1 hour. Gateways do not always generate the markers automatically. | Enable it only through an adapter tested for the specific route. Choose the end of a stable block and budget the write. Do not add arbitrary fields to the rest of the models. |
| [Gemini](https://ai.google.dev/gemini-api/docs/caching) | Support, threshold and cost depend on family and interface. A compatible API may not expose the native metrics. | Read the contract the app actually receives. Do not apply another family's threshold or assume that no cache arrived because no counter was published. |
| [llama.cpp](https://github.com/ggml-org/llama.cpp/blob/7b923e60af99239b876f33c192b736623ab573cf/tools/server/README.md#L608) and other local servers | The local benefit is usually avoided prefill work, not a saved dollar. The llama.cpp documentation distinguishes [reused tokens and preparation times](https://github.com/ggml-org/llama.cpp/blob/7b923e60af99239b876f33c192b736623ab573cf/tools/server/README.md#L1558-L1585). | Show time to first word, preparation and speed if known. Hide costs in the local header without deleting message histories. |

The [current server](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/server/app.ts#L404-L407) accepts `session_id` and `prompt_cache_key` but does not incorporate `caching` or `cache_control` as ordinary top-level fields. A switch in React would not be enough. The adaptation affects types, server validation, body construction, transport tests and response normalization.

### Confusing these five data points produces expensive decisions

| Data point | What it demonstrates | What it does not demonstrate |
|---|---|---|
| System hash | Model, system and tool catalog match according to [the current function](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/prompts.ts#L391-L424). | It does not cover the whole conversation, the route or the endpoint. Switching from Astorias to Auto kept the hash, and `firstDiff` did indicate `provider`. Changing the global policy did modify the hash. |
| Local common prefix | There is a repeated portion of input. | It does not confirm that the cache is still alive, that it is billed at a discount or that the server tokenizes the same way. |
| Catalog capability and history | It is a hint about the route. | It is not the result of this story. |
| Reported reads and writes | If the datum is positive there is evidence of reuse or creation. | Aliases of the same field must not be added together, nor must the same definition of total input be assumed across all APIs. |
| Provider amount and currency | They are useful for reconciling spending if the source and unit are unambiguous. | A calculated price is not a receipt. If charges are missing, present the known minimum and an unknown amount. |

The [normalization](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/usage.ts#L27-L52) recognizes `cache_read_input_tokens`, `cache_creation_input_tokens` and OpenAI-style nested fields. With synthetic responses that **only** provided `prompt_cache_hit_tokens` or `x_nanogpt_pricing.cacheReadInputTokens`, it was left without data. It cannot be concluded that all real calls to those services are measured wrongly: some also return the fields already supported. Add aliases per adapter, with documented priority, a test that distinguishes a real zero, and prevention of double counting. In streaming, check the last event, even if the prose has already finished.

## 8. Designing a context policy that can be explained

**One common preparer to create, preview and send.** Each segment produces text, origin, version, inclusion status and reason. Define the input budget after reserving output, applicable reasoning and format margin. Use the lowest known limit of the model and route. If the datum is missing, show uncertainty. Do not fragment mandatory instructions to pretend they fit.

| Order | Content | If it does not fit |
|---|---|---|
| Stable | Author and protagonist rules, style, world core, essential profiles and global policy in its contractual position | Warn and allow editing. Do not silently truncate an essential rule. |
| Consolidated memory | Parts and chapters with sources, relevant open thread | Compact into blocks when it is worthwhile or the context requires it. Do not regenerate every turn. |
| History | Complete action and response pairs, with the lore version they received | Remove complete groups already covered. Keep the literal reserve. If that is not possible, show the range that would become unavailable. |
| Current tail | Facts retrieved per scene, confirmed changes, sheet projection, temporary instruction, reminder and recent notes | Reduce the optional items first, leave a trace of the exclusion and do not remove the player's input. |

The system should not recompose every message to replace an image or update health. Nor should it keep a serious contradiction to save on a cache miss. The plan must decide when a change is a **correction of the canon** and when it is a **change that occurred in the fiction**.

## 9. The provider test still missing before choosing initial values

I would use the laboratory with synthetic stories. I would first compare routes of the same model and vary only one parameter at a time. To test auxiliary calls I would use GLM 5.3 Flash regular as the candidate. No call of this phase has been made.

1. Repeat cold opening, consecutive turns, pauses and resumption. Record the requested route and the effective route if it appears. Do not keep the cache warm by sending traffic when the player is not present.
2. Introduce sheet changes, profile edits, lore activation, Retry, Extend, alternative switching, chapter and Part. Distinguish expected prefix losses from accidental invalidations.
3. Save minimal metrics: purpose, attempt ID, version, input, read, write, output and reasoning if distinguished, confirmed or unknown USD, first visible text, end, retry and whether the response was kept. Full text only in a deliberately enabled laboratory.
4. Compare **total spending per turn that the user keeps**, including discards and support tasks, together with continuity, voice, manual corrections and latency. If costs are missing, do not declare a winner. Use the explicitly authorized budget as the limit and stop before exceeding it.

**What I would enable today:** for free-form RP, sheets disabled or manual, and menus only if they add something; in RPG, test an interval of 3 with on-demand updating and watch that the sheet stays current. In this version, per F02, wait for an important sheet to be applied before sending. Keep summaries for long campaigns and review the important clues. The staggered windows, the scene triggers and the route advisor are proposals, not controls already available.
