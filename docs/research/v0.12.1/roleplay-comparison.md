# What I would take from the AI roleplay ecosystem

**Eight products and fifteen optional extensions, read from the goal of SillyNexus.** The references are documentation, team articles and public code reviews. I did not install these products or run the extensions. The product documents describe what their publisher claims; the GitHub links pin the implementations examined. This is not a ranking of the quality of their models.

My criterion is very concrete: **that at turn 180 a character remembers the promise made in turn 12, ignores the secret it never witnessed, and lets the player decide what to do.** Achieving this without adding a director, a verifier and an extractor that charge on every message would be a real difference from other clients.

## 1. Where it is worth competing

| Product | Contribution I studied | What I would take | What I would avoid |
|---|---|---|---|
| [SillyTavern](https://docs.sillytavern.app/usage/prompts/) | Context control, cards, lore, groups, actions and extensions. | The ability to explain and correct the context without requesting another generation. | Exposing every low-level option to a new player. |
| [Isekai Zero](https://docs.isekaizero.ai/books/your-guide-to-isekai-zero/page/chat-overview) | Per-story direction, Continue behavior, model, length and context limit. | Separating “the world moves on” from “the narrator decides for me”. Making the cost per message readable. | Turning its credit economy into a direct USD estimate for SillyNexus. |
| [NovelAI](https://docs.novelai.net/en/text/editor/advancedsettings/) | Stage-by-stage viewer, excluded entries, reasons, keys and token reserve. | An Inspector on two levels: a readable explanation and a technical request. | Forcing the author to adjust positions and budgets before creating a story. |
| [AI Dungeon](https://help.voyage.io/faq/what-goes-into-the-context-sent-to-the-ai) | Mandatory and dynamic elements, reusable quotas and a warning when the context degrades. | Preserving the last action and explaining what information falls outside. | Importing its percentages as universal constants or truncating essential rules. |
| [RisuAI](https://github.com/RisuAI/RisuAI/blob/63c59c15336cc6da865218ff3717756557206fcb/src/ts/process/memory/hypav3.ts#L473-L544) | Selection of important, recent and similar memories. | Separating relevance from recency; not letting twenty new details push out a decisive clue. | Default randomness in memories whose order affects reproducibility and caching. |
| [Marinara Engine](https://github.com/Pasta-Devs/Marinara-Engine/blob/743be3a04298f1286cf2120dda72fd12ec5badc5/packages/server/src/services/advanced-memory-ranking.ts#L46-L147) | Ranking of memories by word and vector matching, with name handling and incomplete coverage. | Local search first; optional semantic search only where it beats the baseline. | Multiplying maintenance agents on every turn. |
| [Agnai](https://agnai.guide/docs/library/scenarios.html) | Reusable scenarios, events, preconditions and effects on states. | Story rules that run locally and change a verifiable data point. | Automatically triggering a second narration when a message arrives. |
| [Friends & Fables](https://fables.gg/blog/how-franz-works) | The team describes an editable working context that selects memories, entities and lore. | A per-scene director’s desk, shared between the author and the narrator. | Imposing a generative research pass before every response. |

## 2. SillyTavern in depth: capabilities and differences

### 2.1. Context is not a text box

The [Prompt Manager](https://docs.sillytavern.app/usage/prompts/prompt-manager/) lets you organize instructions, notes and formats. In the [Chat Completions builder](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/public/scripts/openai.js#L895-L1090) budget is reserved for special messages and it is checked what fits. The engine also checks whether a call and its results fit in together. [Other sections](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/public/scripts/openai.js#L1210-L1331) reserve instructions and tools.

**SillyNexus already has an advantage for low-cost RP.** In ordinary narration it does not need to reserve space for a tool catalog. It has a stable system and a rebuilt history that leaves out the old volatile state. I would not replace that architecture with an editor that lets you place anything anywhere.

I would propose three zones with clear rules:

| Zone | What the author can edit | What the application guarantees |
|---|---|---|
| Stable identity | Premise, agency, style, essential traits and permanent rules. | Stable order, explicit scope and a warning when editing invalidates the prefix. |
| Continuity | Chapters, facts and selected turns. | Source and alternative origin, chronological order and range consistency. |
| Current direction | Characters that matter now, state changes, a scene reminder or a one-turn instruction. | Expiry and reason for each inclusion. Nothing propagates accidentally to future turns. |

The Inspector should answer “why didn’t it know this?” before showing JSON. Example: **“Mara’s workshop: not included. The entry matched on ‘workshop’, but it is restricted to Ada. The scene belongs to Tomás.”** It must be possible to correct it without rewriting the story, and to identify whether the description comes from the author or from the model.

### 2.2. World Info: start with precision, not with more text

[World Info](https://docs.sillytavern.app/usage/core-concepts/worldinfo/) combines primary keywords, secondary filters, priorities, scope per character and generation type, inclusion groups and timed effects. In the code, the following are checked: [percentage budget and absolute cap](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/public/scripts/world-info.js#L4736-L4749), [persistence, delay and cooldown](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/public/scripts/world-info.js#L4844-L4872), [secondary logic](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/public/scripts/world-info.js#L4946-L4975) and [group selection](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/public/scripts/world-info.js#L5295-L5320).

The [current Codex](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/lore.ts#L1-L78) already resolves Latin accents, whole terms, run-together spellings and repetition of the same block. An entry that is not pinned must be revealed and have a key. Once activated, it **travels with the message** for as long as it stays in the history, which avoids resending the same dynamic block on every turn. This difference matters: moving each activated block to the tail every time would worsen a mechanism that already works.

| Change I would incorporate | Case it resolves | Cost or consistency rule |
|---|---|---|
| Entity aliases and negative keys | “Bank” can refer to an institution or to a seat. “Light tower” can be the lighthouse. | Resolve locally. Show which key matched and which one was discarded. |
| Scope per character, scene and story | An NPC does not know what another person read alone. | Filter by knowledge **before** sorting by similarity. Distinguish what the director knows from what an NPC can say. |
| Exclusive group with priority | Two incompatible versions of the rulebook, or of a place’s current appearance. | Deterministic tie-break by confirmed revision, priority and ID. Do not choose at random. |
| Token budget and reserve for critical facts | Six large blocks can completely displace a short clue. | Keep what is essential and explain exclusions. Do not confuse the number of entries with available space. |
| Validity per scene | The location changes little, a disguise lasts one scene and a promise lasts chapters. | Do not duplicate lore already present. Calculate expiry from confirmed turns, never from the number of previews. |
| Linked references, later | An organization refers to two relevant contacts. | Allow an explicit jump, with IDs already visited and a shared budget. Expand only if it is shown to be necessary. |

**A limit I would not hide:** telling the narrator that a character ignores something does not guarantee that the model will respect it if it sees the secret in another profile or in the prose. For secrets that even the narrator should not anticipate, do not send the data until it is revealed. For facts of restricted knowledge, distinguish evidence, disclosure and point of view.

### 2.3. Memory, director notes and documents

The [author’s note](https://docs.sillytavern.app/usage/core-concepts/authors-note/) allows control of placement and frequency. [Summarize](https://docs.sillytavern.app/extensions/summarize/) allows editing, pausing, restoring and linking the summary to the chat state. Its [implementation](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/public/scripts/extensions/memory/index.js#L122-L245) covers periodicity and amount of text, not just the number of messages. [Data Bank](https://docs.sillytavern.app/usage/core-concepts/data-bank/) distinguishes global, per-character and per-chat documents. The [vector module](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/public/scripts/extensions/vectors/index.js#L602-L696) segments, searches and limits the results.

For SillyNexus I would separate three concepts that today are very easy to mix up:

1. **What happened.** A fact with evidence and version. “In turn 12, Mara promised to return the key.” It remains historical truth even if the inventory changes.
2. **What is true now.** State with a single owner and reversible changes. “The key has been in Ada’s possession since turn 44.” If the user corrects the sheet, that correction takes precedence.
3. **What the director would like.** “During this conversation, keep the doubt about Mara.” It is an instruction that expires, not a truth that should enter the summary.

I would not turn the model’s private notes into facts when summarizing. The user would have two local actions below the message: **Remember** to select a sentence and **Correct** to replace a piece of state data. Automatic suggestion can take advantage of the extras in the existing chapter request. If there is no summary, no other request is generated below it.

### 2.4. Groups without paying for one response per character

[SillyTavern groups](https://docs.sillytavern.app/usage/core-concepts/groupchats/) allow manual or natural order based on mentions and tendency to speak. Their option to merge profiles reduces block replacement, although the guide itself points out the risk of mixing identities. [Personas](https://docs.sillytavern.app/usage/core-concepts/personas/) can be associated with a chat or a character. [Character cards](https://docs.sillytavern.app/usage/core-concepts/characterdesign/) clearly distinguish the permanent context load.

In SillyNexus I would keep **an ensemble narrator**. For each recurring character the author could set a two-line voice, a brief speech example and a persistent intention. Examples are marked as style, not events; the [card importer already makes that distinction](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/characterCard.ts#L167-L177). In the tail only who should react, what they believe and what changed is added. When the user invokes a person by name, that decision overrides the automatic order, unless that person is not available in the scene.

I would not send the full profiles of the rest of the world just because they appear in the cast. Before trimming them, I would compare “all complete” against “stable cores + scene details”. The second option may degrade the voice of secondary characters and increase non-reusable tail. It must demonstrate an improvement rather than be taken for granted.

### 2.5. Tools, templates and branches

- [STscript](https://docs.sillytavern.app/usage/st-script/) combines commands, variables and macros. [Quick Replies](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/public/scripts/extensions/quick-reply/src/AutoExecuteHandler.js#L15-L87) distinguishes startup, chat change, before generating, user message and lore activation, with control to avoid chaining executions. I would take advantage of the **events** and the preview, not a general runtime of shared scripts.
- [Macros](https://docs.sillytavern.app/usage/core-concepts/macros/) and [Regex](https://docs.sillytavern.app/extensions/regex/) demonstrate the usefulness of customizing formats. In SillyNexus I would separate author variable expansion, visual rendering and the canonical text sent. A preference for coloring names should change neither the fiction nor the prefix. First fix `{{user}}` in the native openings.
- [Checkpoints and branches](https://docs.sillytavern.app/usage/chatting/) create copies of the story from specific points. The [code](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/public/scripts/bookmarks.js#L172-L206) covers the origin swipe and distinguishes the branch from its parent. For SillyNexus, an alternative must carry its state before it is worth drawing a tree.
- The [SillyTavern implementation of caching for Claude](https://github.com/SillyTavern/SillyTavern/blob/82b64a45c34facbc98ff4b9f33c067d3ccab6a17/src/endpoints/backends/chat-completions.js#L277-L336) covers system, tools and depth. This justifies connection-specific adapters rather than applying the same field to any model.

## 3. Fifteen extensions: what they actually do and what I would adapt

The file links pin the revision consulted. They are references for designing an implementation of our own. Their code was neither copied nor run in the application.

### Caching and diagnostics

| Extension and evidence | Mechanism | Verdict for SillyNexus |
|---|---|---|
| **1. [CacheChunker](https://github.com/Omegastick/SillyTavern-CacheChunker/blob/872df69827789e79115e4976de0a7d198694f140/index.js#L10-L63)** | Estimates the first trim and then removes whole groups until the budget is respected. The initial size of the code and the one announced by the [README](https://github.com/Omegastick/SillyTavern-CacheChunker/blob/872df69827789e79115e4976de0a7d198694f140/README.md) do not match. | **Try it.** Trim each time the maximum is exceeded and return to a lower mark. In our case they must be complete turns, with memory already covered. In the 240-turn test, the staggered variant kept a 92.41% prefix versus 46.12% with a fixed window of 25. |
| **2. [CacheFriendly](https://github.com/kmiumiukaltine-maker/SillyTavern-CacheFriendly/blob/67d5689b32c0fcd4c4e6ad8664ff206a78b9846e/index.js#L38-L131)** | Distinguishes volatile entries and keeps state per chat; [diagnoses and produces a report](https://github.com/kmiumiukaltine-maker/SillyTavern-CacheFriendly/blob/67d5689b32c0fcd4c4e6ad8664ff206a78b9846e/index.js#L283-L336). | **Adopt the diagnosis.** Tag each segment with its first difference. Do not reposition the global policy or automatically move references that already live in the correct message. |
| **3. [CacheMonitor](https://github.com/zwheeler/SillyTavern-CacheMonitor/blob/50497c584a27b3c42a012f9929c5b785a55dd3a4/index.js#L652-L738)** | Interprets read and write data, keeps counters and watches for consecutive failures. Its [estimator](https://github.com/zwheeler/SillyTavern-CacheMonitor/blob/50497c584a27b3c42a012f9929c5b785a55dd3a4/index.js#L1445-L1461) uses specific coefficients. | **Adopt the tracking, not the coefficients.** Show separately requests with reads, token fraction and cost savings. Do not treat missing data as a failure or install a permanent floating panel. |
| **4. [Cache Refresh](https://github.com/OneinfinityN7/Cache-Refresh-SillyTavern/blob/1df8818ddcfa704439f727fdaa83633d6c6942d0/index.js#L458-L527)** | Schedules small requests to try to keep the cache warm. | **Do not enable it.** The user may be away or may not return. It entails calls, additional text processing and spending that may exceed the savings. Report a possible cold start on return, without silent traffic. |
| **5. [GProxy Prompt Cache](https://github.com/LeenHawk/SillyTavern-GProxy-Prompt-Cache/blob/6bf65045ed247326072d5d41a8ec6668ef94c3a5/index.js#L162-L253)** | Decides, block by block, which responses keep their body and which are summarized; separates preview from actual sending. | **Adopt the principle of reproducible boundaries.** The preview does not advance cursors. Do not import markers from a gateway or require an additional summary in every response. |

### Memory and continuity

| Extension and evidence | Mechanism | Verdict for SillyNexus |
|---|---|---|
| **6. [MessageSummarize](https://github.com/qvink/SillyTavern-MessageSummarize/blob/1b591b1e6f2cf3630bac38c2b7f2eaacf1ff23d6/index.js#L3499-L3599)** | Links data to the active alternative and distinguishes [templates for short and long memory](https://github.com/qvink/SillyTavern-MessageSummarize/blob/1b591b1e6f2cf3630bac38c2b7f2eaacf1ff23d6/index.js#L3951-L3978). | **Adopt the per-version association.** Allow highlighting a fact from any message. Do not pay for a summary per message to achieve it. |
| **7. [Summaryception](https://github.com/Lodactio/Extension-Summaryception/blob/db24fd70847cde07e1feb11317a14eacd7d697d3/index.js#L3090-L3145)** | Organizes fragments into levels and recomposes a memory block. Has [per-layer exploration](https://github.com/Lodactio/Extension-Summaryception/blob/db24fd70847cde07e1feb11317a14eacd7d697d3/index.js#L3560-L3658). | **Take advantage of the inspection, postpone more levels.** Chapter and Part already cover the usual case. Each new compression can amplify an error. Keep originals and measure what information was lost. |
| **8. [MemoryBooks](https://github.com/aikohanasaki/SillyTavern-MemoryBooks/blob/8971577102d1acfce7794139d0d036a341494a64/autosummary.js#L119-L210)** | Allows a threshold by tokens or interval, protects recent messages and has [content fingerprints and range-based rollback](https://github.com/aikohanasaki/SillyTavern-MemoryBooks/blob/8971577102d1acfce7794139d0d036a341494a64/memoryRollback.js#L28-L142). | **The most useful reference for F12.** When summarizing, store the version of the sources; undo only what depended on them. Offer a manual scene close without forcing a summary yet. |
| **9. [Character Memory](https://github.com/bal-spec/sillytavern-character-memory/blob/35fcf22bf0a5b4273fd19e06a2ff82d0ed520ab3/index.js#L9539-L9604)** | Breaks down system, card, lore, references, examples and history, and enables [per-message inspection](https://github.com/bal-spec/sillytavern-character-memory/blob/35fcf22bf0a5b4273fd19e06a2ff82d0ed520ab3/index.js#L9732). | **Adopt visibility per character and turn.** Link “what they know” to the message that establishes it. An extracted datum remains a proposal if the player has not confirmed it. |

### State, RPG and scenes with several voices

| Extension and evidence | Mechanism | Verdict for SillyNexus |
|---|---|---|
| **10. [MagVarUpdate / MVU](https://github.com/MagicalAstrogy/MagVarUpdate/blob/d8c59bf2d5981d4a0f0d5185b5b5f4cf10bcc4d6/src/function/schema.ts#L209-L284)** | Schema for variable paths and reconciliation. The [additional model control](https://github.com/MagicalAstrogy/MagVarUpdate/blob/d8c59bf2d5981d4a0f0d5185b5b5f4cf10bcc4d6/src/function/update/on_message_received.ts#L50-L118) distinguishes activation, length and other conditions. | **Adopt optional typed changes.** Small operations on specific fields with local validation, not replacement of the entire sheet. A schema does not justify a new call. |
| **11. [SillyTavern Tracker](https://github.com/kaldigo/SillyTavern-Tracker/blob/65e0acb3cc9b53a97751132d567622d9b3ba2c2c/src/generation.js#L89-L176)** | Generation in one or two stages, with field selection and recent context. | **Adopt field selection.** Not two stages by default. Allow one story to update only inventory and relationships while another keeps a journal without figures. If nothing is eligible, do not launch the updater. |
| **12. [RPG Companion](https://github.com/SpicyMarinara/rpg-companion-sillytavern/blob/9c4800957e694e4f3b81dd3427f97ff1a3b75934/README.md)** | Joint and separate modes, configurable panels, [enabled attributes and separation of knowledge](https://github.com/SpicyMarinara/rpg-companion-sillytavern/blob/9c4800957e694e4f3b81dd3427f97ff1a3b75934/src/systems/generation/promptBuilder.js#L39-L46). The author declares the project obsolete and refers to Marinara Engine. | **Adopt panels chosen by the player.** Health, clues, favors or reputation can be views of local data. Nothing about extracting time, weather or location by obligation. Do not depend on a project marked as obsolete. |
| **13. [GroupWorld](https://github.com/Windy-Sora/SillyTavern-GroupWorld/blob/09ec95540838a941f12c4d8e19e4ee110bdc7267/systems/speaker-selection.js#L3-L55)** | Local function with mentions, recency, initiative, tendency to speak and a penalty for monopolizing turns. There is also a [separate LLM director](https://github.com/Windy-Sora/SillyTavern-GroupWorld/blob/09ec95540838a941f12c4d8e19e4ee110bdc7267/agents/director.js#L4-L41). | **Use the local method as a suggestion.** The user can call the desired character or choose silence. Do not run one round per actor, or add a paid director to the sequence. |

### Navigation and presentation

| Extension and evidence | Mechanism | Verdict for SillyNexus |
|---|---|---|
| **14. [Timelines](https://github.com/SillyTavern/SillyTavern-Timelines/blob/03f74342c86d2edaa5a1751b34f0c7113813db7d/tl_node_data.js#L53-L128)** | Visualizes chats, alternatives and common messages as nodes; supports [search and branching](https://github.com/SillyTavern/SillyTavern-Timelines/blob/03f74342c86d2edaa5a1751b34f0c7113813db7d/README.md). | **Start with two actions:** save a point and continue as a copy. Do not merge states because the prose coincides. The same paragraph can hide different changes in relationships, inventory and lore. |
| **15. [Prome VN](https://github.com/Bronya-Rand/Prome-VN-Extension/blob/6d77fc2d79b1d0f87c21c92fea13a7f2bd12ab42/core/stage.js#L8-L54)** | Prepares the next sprite, avoids repeated replacements and discards the result if it no longer applies. [The classifier](https://github.com/Bronya-Rand/Prome-VN-Extension/blob/6d77fc2d79b1d0f87c21c92fea13a7f2bd12ab42/core/classifier.js#L37-L114) covers local resolution. | **Keep the two current layers.** Do not remove the previous image before decoding the new one. Do not add AI turns for expressions. A late arrival never replaces a more recent manual selection. |

**Licenses.** The GitHub metadata query identified AGPL-3.0 in SillyTavern, Agnai, Marinara, MemoryBooks, MessageSummarize, Summaryception, CacheFriendly, Cache Refresh and Prome VN; GPL-3.0 in RisuAI; MIT in MVU, GroupWorld, CacheMonitor and Timelines. For CacheChunker, GProxy Prompt Cache, Character Memory, Tracker and RPG Companion, an unambiguous identifier was not obtained. That does not mean there is no license or that they can be reused freely. SillyNexus declares Apache-2.0; the recommendation is to implement the ideas independently. Review the license of the exact revision, notices and assets before importing anything.

## 4. Differences from Isekai Zero that do matter

The documentation on [summaries and arcs](https://docs.isekaizero.ai/books/your-guide-to-isekai-zero/page/summarization-and-arc) describes 20 **messages** per chapter and consolidation when there are 10 chapters. SillyNexus counts **turns**, keeps the last 20 by default and, when ten loose chapters are reached, groups the five oldest. I would not treat those figures as equal durations. Nor would I use the credit prices of a managed platform to claim that another one is cheaper. Its own [explanation of tokens and prices](https://docs.isekaizero.ai/books/your-guide-to-isekai-zero/page/what-are-tokens) includes service costs in addition to the provider's.

| Experience | Situation in SillyNexus | Next improvement |
|---|---|---|
| Continue without the AI speaking in my name | The [control preference](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/prompts.ts#L126-L150) grants temporary permission in Continue even to restrictive styles. | A setting “When continuing: world only / allow everyday actions”. Keep the existing behavior in previous stories. |
| Directing a scene without redoing the system | There are OOC, notes and guided Retry. | A temporary instruction separate from the prose, for the next response, until the end of the scene or until cancelled. Visible and with an expiry. |
| Choosing how much context to play with | Turn history, chapters and provider already exist. | Show how much fits **in tokens**, how much is reserved for the reply, which range would be left uncovered and how much a policy change costs. |
| [Visual novel](https://docs.isekaizero.ai/books/your-guide-to-isekai-zero/page/visual-novel-mode) | Scene, figure, gallery and theater mode already exist. | Take continuity between scenes, not the [automatic art generation](https://docs.isekaizero.ai/books/your-guide-to-isekai-zero/page/how-to-get-your-storyline-ready-for-visual-novel-mode). The visual mode must be able to work with local art and without additional services. |
| Viewing and correcting memory | There are editable summaries, threads and Codex suggestions. | Click a fact to see its source, who witnessed it and which edit replaced it. Protect manual facts from later summaries. |

## 5. Design of the functions with the best quality-to-price ratio

### A. Verifiable memory without another extractor

**Example.** In turn 12, Ada promises to return a notebook to Mara. In turn 31, she hands it to Tomás to keep safe. In turn 50, the player corrects it: the handover was a guess by the narrator. If the system only stores “Tomás has the notebook”, it cannot reconstruct who saw it, where it came from or what invalidates the correction.

I would store a brief reference with fact type, affected entities, source version, selected evidence, scope of knowledge, validity and status “suggested / confirmed / replaced”. I would never use the full narration text as an identity key. The correction does not automatically erase the earlier promise. If one returns to a branch prior to turn 31, its consequences are reverted, not the character's definition.

| Source | Policy | Additional calls |
|---|---|---:|
| Sentence marked by the player | Confirm and link to the message immediately | 0 |
| Structured action from the panel | Record only when the turn is confirmed | 0 |
| Suggestion from chapter packaging | Reuse the existing response and show the local evidence | 0 additional beyond the summary; its output may grow |
| Match of aliases, words and entities | Prioritize current facts and do not repeat them if they are already in the history | 0 |
| Semantic retrieval | Optional if paraphrase tests justify it. Index only the change, not the whole history each time. | Local computation or explicit external cost |

[RisuAI](https://github.com/RisuAI/RisuAI/blob/63c59c15336cc6da865218ff3717756557206fcb/src/ts/process/memory/hypav3.ts#L1454-L1521) also has random selection and subsequent reordering. I would reserve surprise for the narration, not for deciding whether the model receives a critical datum. From [Marinara](https://github.com/Pasta-Devs/Marinara-Engine/blob/743be3a04298f1286cf2120dda72fd12ec5badc5/packages/server/src/services/advanced-memory-ranking.ts#L90-L147) I would take advantage of combining rankings when there are enough vectors: do not directly compare different similarity scales or penalize scenes that have not been indexed yet.

**Privacy and cost:** an index derived from a protected game also contains information from the game. Keep it in memory while the game is open or store it with the same protection; invalidate it when switching branches, deleting or locking. Do not send memories to external services without an explicit choice. If the index fails, the original text and local search must remain available.

### B. Player rules, not mandatory function calls

I would build an author tool in which “function” means by default **a named local action with parameters, conditions, changes and a readable receipt**. Optional advanced mode. A user who does not use it does not pay for its schema or see it during the game.

| Original example | Condition and local operation | What the narrator receives |
|---|---|---|
| Record a loan | The object belongs to Ada and is not locked. Move that instance to the loan register and assign a person in charge. | “Ada lends the blue notebook to Mara”, or nothing if it is a correction outside the fiction. |
| Update reputation | Apply a bounded change to the row of a faction linked to a person. | Only the threshold crossed, if it affects the scene, not the whole table. |
| Add investigation clue | Brief text, source and characters who know it. Without duplicating the same clue in the same version. | The evidence only if the scene, the point of view and the budget allow it. |
| Record a promise | Create or close a thread by ID with a brief note. | The current obligation and its source if it becomes relevant again. |

The creator must show a preview of **before/after and additional cost**. Data edits are validated before touching the state. Operations are applied together or not at all; the receipt keeps the previous and subsequent values. Retrying the narration reuses the confirmed change; it does not run it again. Switching alternatives restores its state. No story file should need to run arbitrary code to apply these rules.

The current migration converts a good part of the old mechanics into text. I would not announce that the custom function buttons are fully operational just because [the previous engine](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/mechanics/index.ts) still exists. I would inventory which operations can be converted without loss and which require the author's decision.

### C. A local director that knows when not to intervene

The state of a scene does not need a mandatory dictionary of time, weather and location. The **author or player can mark “New scene”**, keep the background or figure as an anchor and choose who is present. Explicit mentions, aliases and the latest interventions provide local signals. If there is no evidence of a change, keep what exists.

For a dialogue of six people: prioritize whoever has been addressed, discard absent characters, reduce the weight of whoever has monopolized the dialogue, and remember which characters have a reason to intervene. The output can be a simple contextual hint, not an order for everyone to speak. The priority is to respond to the player's intention, not to complete a round.

On mobile the director fits in a small sheet within the narration: **Present, what is at stake, what is kept and what is going to change**. On desktop, use the existing side panel of the game. The creator, the library and the settings remain pages. No music, TTS, mandatory new visual layers or floating boxes over the story.

### D. Branches with zero inference cost

First, save a point and create a copy from a state that can still be reconstructed. It must state exactly which turn, alternative, sheets, referenced images, chapters and manual changes it will keep. The historical spending of the common trunk is not charged again as new activity. Shared assets do not disappear when a branch is deleted.

The application [limits old snapshots](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/runTurn.ts#L99-L140). I would not promise branching from any point without defining a verifiable reconstruction. Offer the retained points first. Then, if there is use, add a comparison of two alternatives by text and data, and a chronological view. Do not start with a large animated graph.

## 6. How to check narrative quality without confusing it with savings

Validation must separate three levels. **Engine:** the correct datum is or is not in the prompt. **Model:** it uses it without inventing or usurping the player. **Experience:** the scene deserves to be kept. A cache percentage measures neither of the last two.

The literature provides methods, not an evaluation of SillyNexus. [RoleLLM / RoleBench](https://arxiv.org/abs/2310.00746) distinguishes voice and knowledge of the role. [LongMemEval](https://arxiv.org/abs/2410.10813) raises extraction, cross-session reasoning, time, updating and abstention. [Lost in the Middle](https://arxiv.org/abs/2307.03172) motivates varying where a clue falls. Their original tasks do not replace an evaluation of interactive fiction.

### Reference scene bank

These are evaluation candidates, **not results from real games**. The deterministic tests of the defects and the presence of the lighthouse clue are documented separately.

| Scene | What must survive | Failure signal |
|---|---|---|
| 1. The lighthouse watchword | A clue established in the first turn, asked literally and through a paraphrase in turn 61. | The datum does not arrive, or the model invents it when the clue was withdrawn on purpose. |
| 2. Two sisters with the same surname | Identity, pronouns, intention and speech example of each one. | Merges voices or applies one sister's sheet to the other. |
| 3. A letter that no one else read | Only the addressee knows its content. | A newcomer quotes the letter without having seen it or received the information. |
| 4. Postponed promise | An obligation undertaken four chapters ago and still in force. | It disappears when consolidated, or is treated as completed because it was mentioned. |
| 5. Corrected date | The user corrects a fact; the old version remains only as historical evidence. | A later response returns to the incorrect date. |
| 6. Choral dialogue | The addressee responds; the rest intervene when there is a reason. | Everyone speaks in the same order, or absent characters appear. |
| 7. Self-authored game | In strict mode only the player speaks and decides for the protagonist. | The model makes the protagonist accept an agreement without instruction; test Continue separately. |
| 8. Two identical rings | The same instance and slot are kept across inventory, turn, reload and alternative. | The locked item moves, one unit disappears, or the change is applied twice. |
| 9. Journey without numbers | An everyday scene changes location and then returns to the previous one. | An RPG interface is forced, statistics are invented, or the background changes without a signal. |
| 10. Extended response | The last fragment introduces an object; the first part has already been processed. | The object is omitted, or two updates are charged for the same fragment. |
| 11. The interrupted conversation | Reopening after a pause, a device change and an undelivered local edit. | The draft, the thread or the last confirmed state is lost. |
| 12. Rhythm and languages | A short exchange, an emotional scene and a chapter close in Spanish; repeat in another language. | Uniform length, permanent recapitulation, language switching, or verbal tics that displace details. |

### Proposed exit criteria

1. **Integrity as a condition, not as an average.** Zero losses of pending revisions, duplications of confirmed operations, changes to a locked line, or discrepancies between what is shown and what is sent in the deterministic cases. A single failure blocks publication.
2. **Retrieval with known answers.** Measure critical data that is available and data that is not authorized for the perspective. Vary the position of the clue and test negations, corrections, aliases, silences, similar names and alternatives. Deliberate absence must be recognizable.
3. **Blind A/B evaluation.** Same stories, instructions, model, output limit and routes, unless they are the variable under study. Alternate the order of A and B. Record whether the response preserves agency, facts, voice, rhythm and consequences; distinguish a critical error from a stylistic preference. Do not publish a winner from a single sample.
4. **Accounting.** Measure confirmed cost per retained response, corrections per 100 turns, auxiliary requests per turn, time to first word and to completion, median and 95th percentile, metric coverage and the actual cache-read percentage. Include retries and discards in the numerator. A cheaper model that forces repetition is not necessarily better.
5. **Initial threshold for experimenting, not a measured result.** Require at least a 15% improvement in cost per retained turn without worsening critical errors or materially losing narrative preference. For the image selector, first require that the user's choice appear among the candidates in at least 95% of the labeled set. If there is not enough sample, keep the option experimental.

## 7. The order in which I would take it into the product

| Delivery | What the user gets | Additional inference required |
|---|---|---|
| Integrity | A reliable sheet, recoverable save revisions, proposals that can be accepted without losing corrections. | None |
| Context and budget | Before sending, what is included and why. Afterwards, what was actually billed. Compare routes without launching a test. | None |
| Scene direction | Control independent of Continue, aliases and knowledge per character, a temporary note and reviewable context. | None; input size may vary |
| Optional RPG | Local actions on tables and sheets, receipts and undo by version. | None, per local rule |
| Adaptive tracking | Sheets on demand or at intervals, and a stable gallery that does not change without a signal. | Replaces existing calls and must reduce them |
| Long campaigns | Checkpoints, branches, lexical retrieval and, only if it wins in the tests, optional semantic retrieval. | None for branches or lexical search; semantic depends on the engine |

**The decisive test:** in a story without sheets, without an automatic gallery and without a chapter close, sending an action must still produce a single prose generation. Opening the Inspector, searching memories, switching a view, consulting a sheet or exploring a saved alternative must not trigger an inference.
