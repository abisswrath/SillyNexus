# SillyNexus 0.12.1 · Product and code audit

**Decision: protect the playthrough before adding more automation.** In a story without a password, an edit saved on the device disappeared after its upload failed and a later version arrived from another device. I could also revert a manual sheet correction by accepting a proposal for another field. These are continuity failures that a better narrative model cannot compensate for.

The best part of the product is that you can **play without asking the model for permission for every state change**. I would keep a narrative request without tools, optional text sheets, local menus, protagonist agency modes and the current background and figure layers. The opportunity relative to SillyTavern is that the player does not have to learn to configure extensions in order to get a coherent and inexpensive campaign.

**First step for anyone already playing:** if syncing a story without a password fails, keep a local export before syncing again or editing it from another device. The readable JSON contains the story itself: store it in a private place. A 503 response by itself did not delete anything. I did not reproduce this loss in the encrypted vaults.

| Question | Useful result |
|---|---|
| Where would I save first? | In the auxiliary calls. With sheets, images and memory, the 60-turn simulation went from 182 to 94 requests. The projected saving was 31.5 to 36.1% depending on the assumed reuse. The quality of both configurations still has to be compared by playing. |
| Is getting more cache enough? | No. Over 240 turns, the full history had a 98.73% common prefix, but with chapters the projected cost was 26.64% lower in the high-reuse scenario. An identical prefix does not mean a billed read. |
| What would I borrow as a product idea? | NovelAI's inclusion rationale, World Info's priorities, MemoryBooks' rollback, Isekai Zero's Continue control and GroupWorld's local voice selection. I would not install an extra agent per feature. |
| Can the indicators be trusted? | Not always. The creator estimated 1,014 tokens; applying the same approximation to the first request's messages came to 5,919. A single cancelled Sheet AI attempt was counted twice as unknown. |
| Is everything tested? | No. 1,097 Vitest tests passed in the final full run. In Playwright: 118 passed and 9 failed. Three of the navigation failures were isolated with independent walkthroughs that did restore the stories. |

**Supporting material:** [Costs, routes and experiments](context-costs.md) · [Product, extension and roleplay evaluation comparison](roleplay-comparison.md) · [Map of the 435 files](source-inventory.csv) · [Future study plan for the Isekai Zero interface](interface-study.md).

## Scope and level of certainty

[Pinned revision: `5087200178c75dcceb475c34e032fb4a5d476d57`](https://github.com/abisswrath/SillyNexus/tree/5087200178c75dcceb475c34e032fb4a5d476d57), tag `v0.12.1`, matching `main` when checked. I did not modify the application, its tests, its history or its connection options.

| Area | Files measured | Physical lines | What was done |
|---|---:|---:|---|
| `src` | 172 | 57,766 | Dependency graph from `main.tsx`, inspection of narration flows, UI, persistence, authoring, memory and providers. Includes CSS, development utilities and generated code. |
| `server` | 24 | 7,113 | Dependency graph from `index.ts`, storage contracts, telemetry, catalog, transport and local operation. |
| `scripts` | 6 | 743 | Material generation, lab and browser execution. |
| `tests` | 151 | 27,051 | 106 Vitest files, 39 Playwright files and 6 code helpers. |
| **Total inventoried code** | **353** | **92,673** | The other 82 tracked files, including configuration, examples and assets, are classified in the map. |

The map identifies responsibilities, input dependencies and points worth checking. **It is not equivalent to a manual reading of the 92,673 lines, nor to branch coverage.** The analysis uses a fully automated read of the inventoried files, targeted manual review and reproduction of high-impact flows. A direct import in a test does not prove that it exercises every branch; zero imports does not mean the code does not run. For example, the generated validator adds 3,589 lines and should be reviewed starting from its schema.

The identifiers F01–F29 group **1 blocker, 14 important problems, 11 reliability improvements and 3 maintenance or polish items**. They are not 29 independent production failures. I indicate when something is intended behavior, a documentation discrepancy or an unmeasured risk. The evidence files and `Reproducir.txt` belong to the diagnostic package `SillyNexus-0.12.1-auditoria.zip`, separate from these documents.

- **Browser:** automated Edge, compiled interface, disposable data, origin `127.0.0.1` and simulated generation responses. The mobile view is an emulated viewport, not a physical phone.
- **Engine:** real functions from the revision, synthetic inputs and controlled transport. **Server:** a real disposable process and a test client; it is noted where a response is simulated.
- **Code:** reading of the path without ensuring it manifests in every environment. **Projection:** an economic hypothesis, not a billed amount. No payment inferences were made. External lookups went to public sources and catalogs.

## P0 · Publication blocker

### F01. The server can replace a pending edit without keeping a copy

**Server + controller.** [Save and local queue](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/localStories.ts#L596-L645) · [reconciliation](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/localStories.ts#L475-L555) · [server contract](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/server/plainLibrary.ts#L239-L301) · `resultados-integridad.json`.

I created a common base, saved a variant A on the first client, simulated a 503 on its upload, and wrote or deleted the remote revision from a second HTTP client. The server and its store were real; device storage used the project's in-memory backend. The synthetic change was a title, so that revisions could be tracked without copying a real playthrough. The full record is replaced.

| Control condition | Device state after syncing | Copies of A in the test store |
|---|---|---:|
| 503 and nobody else writes | A is uploaded again; remote A | 1 |
| 503 and a later edit B | Local B, remote B; no new-version notice | 0 |
| 503, later B, close A, sync and reopen | Local B, remote B | 0 |
| 503 and a later remote deletion | The story closes and the local copy disappears | 0 |
| Server modified before uploading A; returns a real 409 | Local A, remote B; visible conflict | 1 |

**Cause.** The pending-changes indicator is cleared when writing locally. A 409 does mark a conflict; a transient failure does not record a durable delivery obligation. When syncing, a revision with a later date or its deletion marker can win without comparing both branches against the last confirmed base. The `both` label only indicates that the ID exists in both places.

**Correction.** Save the story and the pending revision together in IndexedDB. An ACK only releases the revision it confirms, never a later edit. If both sides depart from the base, keep A and B, including images, and offer an explicit decision. If B is a deletion, offer to restore A as a copy; do not automatically resurrect a deleted story. The vault store already has concepts of base, conflict copy and verification that serve as a reference; do not mix formats or protection mechanisms.

**Acceptance:** repeat the five rows with real IndexedDB and browser reopening; simulate a late ACK of A after A2, two tabs, a misaligned clock and a connection change. No unconfirmed data may be left without a recoverable copy.

## P1 · Playthrough integrity and cost

### F02. Quick send waits for the sheet, and the sheet waits for the send

**Browser.** [End of Sheet AI](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/App.tsx#L588-L624) · [start of narration](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/App.tsx#L1008-L1043) · `resultados-ui.json → wait`.

When sending turn 3 while the sheet for turn 2 was finishing, I released the simulated response at **48 ms**. The narrative request went out at **8,035 ms**, with `20/20`, not `19/20`. The next batch read turns 2 and 3 even though turn 2 had already been sent. This is not a measurement of provider latency.

`run` reserves `busyRef` before waiting for `sheetPromiseRef`. The sheet work does not finish until `busyRef` is released. The timer breaks the circular wait but does not guarantee an up-to-date state. In addition, the turn timer restarts after the wait. **Separate** the reservation that prevents double sends from the phase in which narration already has an immutable base. Make the sheet result available before fixing that base. If *Send now* is chosen, indicate which version was used, without relaunching ranges already in progress.

**Acceptance:** a sheet ready before the limit reaches the next prompt without using up the 8 s. A double click generates a single narration; skipping the wait, cancelling and switching stories do not duplicate batches. Measure from the click to the first text and to the confirmation separately.

### F03. An inventory proposal undoes a health correction

**Browser, with a server read after each step.** [Background registration](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/App.tsx#L637-L686) · [Apply and Discard](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/App.tsx#L729-L779) · [reconciliation already available](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/sheets.ts#L674-L736).

The proposal removed eight objects and did not touch health. Before deciding, the inventory was still intact **but already had eight history entries**. I manually corrected HP from 20 to 17 and checked that it was saved.

| Decision | Observed result | Desired result |
|---|---|---|
| Apply | HP returns to 20; 16 entries for 8 distinct IDs | HP 17, 8 removals confirmed only once |
| Discard | HP 17 and inventory intact, but 8 entries remain | HP 17, inventory intact, zero confirmed removals |

The proposal is stored as a complete list and installed later without reconciling again. Store **base, operations and target revision**. On accept, compare the base, the current state and the proposal; for the same field, ask for a choice, and for independent fields keep both changes. Persist only effective changes. On discard, remove the proposal without creating history. Show the full diff, not only [its first 12 rows](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/TurnView.tsx#L325-L340). Repeat with a deleted sheet and with a manual creation made after the proposal.

### F04. The panel adds a point that never reaches the narrator

**Engine + browser.** [Apply the change](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/panelActions.ts#L63-L80) · [calculate the difference](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/panelActions.ts#L163-L183) · [build the turn](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/App.tsx#L1046-L1065).

`Strength 12 (+1 melee)` is displayed as `13 (+1 melee)`, but there are zero visible pending changes and 12 is sent. With `Strength: 12 (+1 melee)` it also fails; with `Strength 12` it works. The difference calculation takes the last number, the bonus. Reuse the same parser for the main value in editing, difference and display. Verify the change indicator, remaining points, sent body, saving, undo and retry; checking the text after the click is not enough.

### F05. Two objects with the same name lose their identity

**Engine.** [Unequip](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/panelActions.ts#L82-L116) · [compare equipment and quantities](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/panelActions.ts#L184-L240) · `resultados-casos.json → double, locked, minus`.

With two identical rings, the engine moved the one in the locked left slot, even though the right slot was free. The difference came out empty. In another case, equipping the second ring produced a discard note. Dropping two units from a stack of four left two, but the note does not convey the quantity. The first case demonstrates the reproduction error, not that this isolated move was saved.

Reference the slot and occurrence or a stable ID; validate line and section locking in the engine, not only in the button. Calculate deltas per quantity. If an old action is no longer unambiguous, ask for confirmation. The total between inventory and equipment must be preserved unless it is explicitly spent.

### F06. Editing while generating can cost a response

**Browser.** [Controls](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/CharacterPanel.tsx#L380-L418) · [revision protection](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/App.tsx#L837-L855) · `resultados-ui.json → edits`.

The button to add Spirit remained active. The system preserved the edit and the draft, warned that it would not apply the response, and only the opening remained. **Do not remove the revision check.** As a minimal change, block mutations during the immutable phase, not the reading. Better: prepare actions for the next turn without touching the base already sent. Allow the discarded response to be rescued as an alternative, never silently overwrite. No real charge was observed.

### F07. Extending an already-read response leaves a gap in Sheet AI

**Engine + code integration.** [Extend](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/actions.ts#L217-L250) · [pending plan](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/sheetAi.ts#L54-L104) · [after the action](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/App.tsx#L1190-L1203).

The extension delivered a blue ribbon. If the original turn was already read, the plan marks zero pending items and the next turn's sheet request also does not contain the gift. `extensionText` and `extensionOnly` exist; the cursor only counts turns. Record the segment read per turn and version. If the original was already read, process only the addition; otherwise process the whole set once. Distinguish **Extend**, which adds text to the same turn, from **Continue**, which creates another one.

### F08. Switching alternatives restores the text, but not necessarily its context

**Engine.** [Alternative construction](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/runTurn.ts#L300-L313) · [Retry and selection](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/actions.ts#L134-L215).

After changing a Codex entry, retrying and returning to the first alternative, the old narration came back with the retry's lore block. In another case, returning to an alternative with `sheetUpdate.status = failed` advanced `readToTurn` from 0 to 1, and there was no longer any automatic update pending. A snapshot does not prove success.

Store with each version its exact lore, request metrics and processed cursor. Restore the cursor according to the result, not according to whether a list of sheets exists. Test A → B → A, reload, failure, pending proposal, opening and editing of the Codex. Switching versions should not require spending another call.

### F09. What the interface lets you create does not always survive a reload

**Engine + saving and reading through the test backend.** [Trimming from the start](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/storage.ts#L61-L66) · [cast](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/storage.ts#L209-L229) · [sheets, history and actions](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/storage.ts#L778-L850) · `resultados-contratos.json`.

| Boundary input | After saving and reading |
|---|---|
| Cast of 41 with the protagonist last | 40, without the protagonist and with a sheet whose link is orphaned |
| 201 sheets | 200; the last one is missing |
| 101 valid attribute actions | 100; the strength forecast changes from 102 to 101 |
| 205 confirmed changes | 1–200 are kept instead of the last 200. Undoing 205 works before saving and fails on reading. |

These are data constructed at the boundary, not an estimate of real frequency. A trimmed read does not mean the original JSON on disk has already been truncated: the risk is consolidated when it is saved again. Unify validation on creating, editing, importing and reopening. Avoid accepting content that is later discarded. For rotating histories, keep the recent entries and the necessary provenance; for characters and actions, do not trim without a decision by the player.

### F10. Linking a character by hand is not equivalent to importing it through Architect

**Browser.** [What the library offers](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/CharacterLibrary.tsx#L312-L342) · [manual link](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/StorylineCreator.tsx#L308-L328) · [via Architect](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/StorylineCreator.tsx#L389-L410) · [via the playthrough cast](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/CastWing.tsx#L104-L124).

I created a character with HP 7/11, a blue notebook and 4,342 characters of description. I confirmed the content on the server. When linking it from *Casts*, the sheet came out empty and the notes were cut at 4,000; the final clue disappeared. When sheets were activated manually and saved, the template with HP 20/20, 15 coins and an inventory appeared, not the original sheet. The library kept the original.

Create a single reusable character conversion and use it in all three paths. For long texts, offer to move the excess to the Codex or edit it before confirming, as the [card importer](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/characterCard.ts#L153-L179) already does. Keep the sheet and link without triggering a paid inference if the player has turned off tracking.

### F11. The character's sync notice gets ahead of the server

**Browser.** [Upload queue](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/characterLibrary.ts#L504-L547) · [notice](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/CharacterLibrary.tsx#L504-L509).

A simulated 503 left zero characters on the server, but "synced to server" appeared. The local save did take place. The screen uses the connection state, and the controller does not require the positive result of the queued PUT. Show "Saved here", "Pending", "Synced" or "Retry" per revision. Also confirm images, and check that a late response does not mark a newer revision as sent.

### F12. A Part can replace chapters edited during its creation

**Engine.** [Verification when consolidating](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/chapters.ts#L721-L759) · `resultados-casos.json → arc`.

I edited a summary while keeping the same ID, and delivered a Part calculated with the previous texts. The edit was no longer in the resulting story. The new blocks compare their entries; the Part only checks that the IDs exist. Compare the ordered group and the revision of each title, text and range. If any of them changes, keep the user's chapters and offer to recalculate **only** the Part. Do not automatically spend another call.

### F13. A cancelled sheet attempt can be counted twice, and a timeout not at all

**Engine + integration path.** [Cancel and time out](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/sheetAi.ts#L481-L522) · [story and session logging](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/spend.ts#L83-L143) · [caller](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/App.tsx#L613-L622).

Without final usage data, the cancellation returns a null request and also `inFlight`; recording both produces two unknown attempts in the session and in the history. The timeout returns the null request without that flag and does not meet the caller's condition. **There is no evidence of a double charge by the provider.** Unify the record by attempt ID: not sent, sent without a price, confirmed, interrupted with partial data. Preserve the price if it arrives before the error. A request that was actually started is counted once.

### F14. The Architect can announce a nonexistent change and ignore modern state

**Engine with simulated tool responses.** [Read schema](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/storyArchitect.ts#L413-L439) · [summary](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/storyArchitect.ts#L890-L939) · [last round](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/storyArchitect.ts#L1445-L1489).

I requested all the supported sections of a story with a sheet, its own menu and a chapter. The result gave the number of chapters, but not the health, the menu or the summary. `mechanics` looks at the previous format, not `story.sheets` or `story.play.menus`. In a final round with an edit request and no prose, the result was a success with "I updated the story draft" despite **zero edits executed**.

Expose bounded sections for sheets, menus, chapters, threads and references, only when requested and under the current permissions. In the final round, do not declare changes without confirmation from `setDraft`; report that the limit was reached and which operations were not executed. Keep a valid history and offer the option to continue at the user's request.

### F15. Keyboard navigation and accessible names

**Browser.** [Protagonist panel](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/CharacterPanel.tsx#L102-L114) · [modal markup](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/CharacterPanel.tsx#L703-L713) · [character checkbox](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/CharacterLibrary.tsx#L264-L271).

At 360 px the modal declared `aria-modal`, but focus stayed on *Character*. Tab jumped to *Continue*; from the last control it went to *Narration*, even with the dialog open. Escape did return focus. In the library, the accessibility tree showed the character control as an unnamed `checkbox`. The description was announced with the entire example instead of a stable label.

Reuse the [Drawer focus management](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/common.tsx#L88-L132) in the mobile variant; never trap focus in the fixed side panel. Test Tab, Shift+Tab, Escape, reopening and jumping to every sheet. Associate labels with the controls. References: [modal dialog](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/), [focus order](https://www.w3.org/WAI/WCAG22/Understanding/focus-order.html) and [name, role, value](https://www.w3.org/WAI/WCAG22/Understanding/name-role-value.html).

## P2 · Cost, continuity and expectations

| ID and evidence | Problem and impact | Change and acceptance test |
|---|---|---|
| **F16 · Budget and preview** · browser and code | [Creator](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/StorylineCreator.tsx#L493-L500) adds up five author fields. Its total of 1,014 does not include the full system, notes, menus, templates or sheets. A short first action came to 5,919 with the same characters/4 rule. The [Inspector](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/InspectorPanel.tsx#L349-L399) builds a request without reproducing the pending actions as `App.run` does. | Separate "author content" and "planned request". Use the same pure preparer for preview and sending. Verify segment equality before hiding the policy, and always distinguish an estimate from received usage. |
| **F17 · Ambiguous cache and spending** · engine | In a pair with unknown cache on narration and 500 of 600 selector tokens in cache, the turn card showed unknown, the telemetry entry 83.3% and its aggregate unknown. [The log replaces the set](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/telemetryLog.ts#L145-L157); [the aggregate excludes the selector](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/telemetryLog.ts#L264-L277). The [Architect](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/storyArchitect.ts#L1420-L1431) accumulated zero USD and 0% with only input and output tokens. | The same metric per purpose and data coverage in the header, turn and Inspector. Alternative cache fields are not summed twice. Without paired samples, show "no data". Keep a count of attempts without a price. |
| **F18 · A turn is not a budget** · engine | The [planner](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/sheetAi.ts#L66-L90) limits the first batch by characters, but computes the total by dividing only by five turns. Five responses of 22,000 characters announce one batch and need five to catch up, not five immediate sends. A single one of 45,000 goes in whole. [Impersonate](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/impersonate.ts#L291-L319) reached 69,430 characters even though it was limited to three turns. | Forecast the batches by walking the same partition used when sending, including separators. For a giant turn, ask to split or summarize, with a visible cost. Do not trim blindly or alter its saved text. |
| **F19 · References with a limited count but no global budget** · engine | [Codex](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/lore.ts#L63-L78) included six blocks totaling 114,078 characters, leaving out the short seventh. [Scene sheets](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/sheets.ts#L784-L821) send complete candidates. If a pinned entry is edited, [the previous base and the correction](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/prompts.ts#L67-L112) can coexist on purpose to preserve cache. | A budget per block, scope and priority with stable tie-breaking. Allow an immediate replacement of a contradictory fact, even if it costs a cache miss. Flag exclusions. It was not measured whether the model would prefer the old version. |
| **F20 · Literal user placeholder** · browser and engine | The [creator chip](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/StorylineCreator.tsx#L784-L800) offers `{{user}}`. The opening showed `Welcome, {{user}}.` and the engine case kept it in the system prompt and history. The card importer, by contrast, translates it to "you". | Define one expansion per field and perspective, with a preview and the chosen identity. Do not rewrite historical turns or reapply macros to the generated prose. |
| **F21 · A response made only of notes reveals the clue** · engine | The [deliberate fallback](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/notes.ts#L20-L32) prefers to show the notes rather than leave the response empty. The private clue ended up as an assistant message in the next history. This is a narrative risk, not a claim about encryption. | Distinguish "no visible prose", keep the draft and offer an explicit retry without revealing the plan or automatically spending another call. Test a partial tag, notes only, and prose with notes. |
| **F22 · Partial packaging poorly explained** · engine, code and browser | The tenth chapter was completed; the eleventh call, the Part, failed. [The engine returns `arcError`](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/chapters.ts#L550-L584) and `error` was left empty. [The UI checks `error`](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/App.tsx#L1337-L1366). In addition, a manual batch failure is labeled [automatic](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/App.tsx#L2217-L2227). | Communicate the result, scope, pending items and spending per operation. Show "10 chapters saved; the Part could not be created." The retry must not summarize again what was already completed. |
| **F23 · Divergent authoring contracts** · code and engine | The [README](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/README.md#L26-L28) lists 17 menus, but 7 resolve as unknown generics: `relationship`, `craft`, `diary`, `calendar`, `lore`, `map`, `dialogue`. `combat`, `level` and `system` are aliases. The [authoring guide](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/public/story-authoring/SKILL.md#L37-L76) both prohibits and allows `cast[].sheet` in different passages. | Derive examples from [IDs and aliases](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/menus.ts#L66-L107). Replace the general "95%+" with reproducible conditions. Validate the guide's examples against the importer, and separate historical functions, sheets and menus. |
| **F24 · The browser suite is not green** · execution | Nine cases fail. There are outdated expectations and at least one incorrect product message. A fixed wait of [80 ms](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/tests/character-library.test.ts#L264-L278) also coincided with an intermittent Vitest failure. | See the breakdown below. Wait for observable results, not arbitrary times. Do not fix the tests by removing assertions or simply increasing the deadlines. |
| **F25 · Historical cost with a local model** · code | [The condition](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/App.tsx#L2063-L2067) can bring back dollar amounts from earlier spending, or from a numeric value of zero, even though the connection is now local. | If the rule of not showing dollars in the local header is kept, base it on the current connection. Keep the historical cost under each message and in the Inspector. Test a remote → local → remote transition with and without prior spending. |
| **F26 · Public authorship metadata** · history, aggregates only | Between `v0.8.1` and this revision there are **7 of 30** later commits with an author address that differs from the GitHub `noreply` pattern; **8 of 31** including the initial tag. An address that is not `noreply` does not by itself prove that it is personal. | Before publishing, check author, committer, trailers and web attribution with the [GitHub configuration](https://docs.github.com/en/account-and-profile/how-tos/email-preferences/setting-your-commit-email-address). No identities are included and nothing was rewritten. |

## P3 · Performance and polish

**F27 · Visual and touch consistency.** The panel did not overflow horizontally at 1,440 or at 360 px. The dot controls measured 26 × 26 on desktop and 38 × 38 on mobile; [the mobile CSS](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/ProtagonistPanel.css#L884-L917) sets some tabs at 40 px. Prefer 44 px for frequent interactions without enlarging the symbol. By itself, this is not a failure of the [WCAG 2.2 AA minimum](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html). In 24 CSS files of the web graph there are 417 hexadecimal literals, 115 of them in `ModelPicker.css`. These are matches, not 417 defects: separate semantic colors from illustration and brand colors.

**F28 · Opening time versus idle cost.** The compiled HTML references 22 JS/CSS resources, 1,220,422 bytes uncompressed and 351,790 with local gzip. The 50 JS/CSS files in `dist` total 1,761,642 and 521,600 bytes, respectively. This is not a real transfer measurement. [The preload](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/lazyPanels.ts#L45-L55) requests all panels once the browser is idle. [The reader](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/App.tsx#L2245-L2269) iterates over all turns; `TurnView` already uses `memo`. Measure with 50, 250 and 1,000 turns before virtualizing. Prioritize preloading by destination and block-based rendering that preserves search, position and assisted reading.

**F29 · Responsibility boundaries.** `App.tsx` (2,321 lines), `vaultController.ts` (2,021), `storyArchitect.ts` (1,539) and `sheets.ts` (1,196) are not defects because of their size. The reason to extract responsibilities is the divergent contracts: preparing a turn, publishing, reconciling and recording spending. `CustomFunctionsPanel.tsx` and its CSS are not in the graphs examined. Do not delete the previous engine: there is still conversion of [legacy mechanics](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/sheets.ts#L1000-L1042), receipt reading and compatibility tests. Keep any new local rule outside the narrator's catalog.

## What the nine browser failures mean

| Cases | Evidence and diagnosis |
|---|---|
| 2 · Balanced, desktop and mobile | [450 words are expected](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/tests/browser/chapters.pw.ts#L104-L115) with 30 turns. 1,050 are observed, consistent with 35 per turn. The next expectation of 75 for 5 also does not match the current contract: it would be 175. |
| 2 · High compression | [The test requires 30 words](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/tests/browser/chapters.pw.ts#L171-L177) for 5 turns; the [current value](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/core/defaults.ts#L558-L573) is 15 per turn, or 75. The later assertion still looks for "Previous chapter" where accumulated memory now exists. |
| 2 · Third manual block failure | [The two previous ones and the two pending ones were already checked](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/tests/browser/chapters.pw.ts#L197-L211). The marker text fails after the panel is closed. Here I would correct the product, not only the test: the operation was manual. |
| 3 · Import and restore | [Two imports](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/tests/browser/import.pw.ts#L90-L105) and [the 60 MB gallery](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/tests/browser/vault-media.pw.ts#L111-L127) look for a `Close` button once in the library. The library is a page, not the old panel. In the current flow, you must return to the open story via [Return to…](https://github.com/abisswrath/SillyNexus/blob/5087200178c75dcceb475c34e032fb4a5d476d57/src/components/StoriesPanel.tsx#L703-L719) before locking it. |

**Independent check of the current navigation.** I exported, returned to the reader, locked, deleted only the synthetic story, imported and reopened at 1,440 and 390 px. I also restored, on desktop, a file of **80,060,588 bytes with 40/40 backgrounds decoded**. In the three walkthroughs there were zero `Close` buttons at that point. This is evidence that the current flow works in those cases, not an approval of the nine tests, nor a full repetition of the suite's multi-device sync.

The original suite, split across four processes, produced **25/33, 37/37, 27/27 and 29/30**. The official browser result remains failed. In the previous review of the same commit, `npm run check` completed types, 106/106 files, 1,097/1,097 cases and build after the temporary library incident. No deployment, device update, VPN service or external inference provider was used.

## Technical interface audit

**Integrity verdict: does not pass yet.** The separation between library and reader, the theater mode and the sheets are recognized as parts of the same product. But an interface that announces delivery without confirmation, shows a strength different from the one sent, and presents proposals as facts is not reliable. I would correct that discrepancy before giving animations more prominence.

| Dimension | Points | Basis |
|---|---:|---|
| Accessibility | 2/4 | There are semantic controls, arrow-key tabs and closing with Escape; focus containment and accessible names are missing on the paths indicated. |
| Performance | 2/4 | Module separation and image optimization; a circular wait was demonstrated, and preloading is too general to be considered optimal. |
| Adaptation | 3/4 | No overflow in the two viewports; touch areas can be improved. |
| Theming | 2/4 | Shared variables and reduced motion exist; the model picker keeps many of its own values. |
| Implementation integrity | 2/4 | There is a recognizable visual language, but the editing, delivery and preview paths do not match. |
| **Total** | **11/20** | **Acceptable, with significant work remaining.** Bounded technical assessment, not a WCAG certification or an overall narrative-quality grade. |

The review was based on CSS, components, focus, the accessibility tree and browser measurements, not on an automatic layout detector or an exhaustive contrast measurement. Interface intervention order: `/impeccable harden` for F02/F03/F11/F15, `/impeccable clarify` for F16/F22, `/impeccable adapt` for F27, `/impeccable optimize` for F28. Repeat `/impeccable audit` on the corrected walkthroughs and finish with `/impeccable polish`.

## Recommended delivery order

1. **No work gets lost.** F01, F03, F09–F12. First, regression tests with two versions, restarts and partial failures. Do not migrate formats without a round-trip read.
2. **One turn, one coherent version.** F02 and F04–F08. A send reservation, an immutable base, results associated with story, turn and alternative. Keep the draft and the player's explicit control.
3. **Cost that can be explained.** F13–F19 and F25. One count per attempt, a shared budget, a cache breakdown by purpose, and comparison by the cost of a turn that the user keeps, not by an isolated input price.
4. **RP quality without mandatory calls.** Resolve F20–F22; then facts with sources and aliases, temporary scene direction, optional local rules and a visual selector per change. Test quality before changing the initial values.
5. **Publish only with aligned contracts.** F23, F24 and F26 are cross-cutting requirements. Do not turn a red failure green by hiding a lost operation. Document behavior changes, check metadata and defer extractions that do not reduce a real risk.
