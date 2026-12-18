---
goal: 'Log of comparative observations and UI design decisions (Isekai Zero vs SillyNexus v0.12.1)'
version: '1.0'
date_created: '2026-12-16'
last_updated: '2026-12-16'
owner: 'SillyNexus'
status: 'Phase 1 & 2 Complete'
tags: ['design', 'ui', 'accessibility', 'roleplay', 'observations']
---

# Interface observations and design decisions (SillyNexus)

Structured log following `docs/research/v0.12.1/interface-study.md` (`GOAL-001`, `GOAL-002`, `SEC-001`, `CON-001`).

- **SillyNexus baseline:** commit `5087200178c75dcceb475c34e032fb4a5d476d57` (v0.12.1).
- **Reference sources observed (2026-12-16):** local DOM/CSS/layout inspection sessions on the public interface and on the author's own authenticated interface on desktop (`2515×1316` CSS px, 100% zoom, 233 states across 25 routes) and on an emulated mobile device (`440×956` CSS px, 100% zoom, 86 states across 13 routes), plus official documentation linked in `interface-study.md`. No third-party captures, credentials, private conversations or proprietary code are attached (`SEC-001`, `CON-001`).
- **Width coverage note:** the intermediate size **`768×1024`** was not walked through directly on the reference and is explicitly marked "no evidence" in accordance with `REQ-001` and `TEST-001`.

---

## Reference (Isekai Zero — observed behavior)

Observed technical architecture: SPA built on **React Native Web** (100% flex layout, `Roboto` typography + vector icons, dark midnight-blue palette `rgb(2, 9, 32)` / `rgb(17, 18, 60)` with violet/amber accents, light transitions `opacity 0.2s linear` and `0.25s ease`). Limited semantic accessibility on desktop (sparse use of `role="dialog"` and accessible names on touch controls).

| Surface | Target size | Evidence and source (2026-12-16) | Initial state → Action → Observed result |
|---|---|---|---|
| Library | 360×800 | Direct observation (`440×956`, `/chats`, `/`) | Cards in 1 column with vertical cover, recent excerpt and a floating pill-shaped bottom bar (5 icons). One tap opens the playthrough. |
| Library | 768×1024 | No evidence | No evidence at the intermediate width. |
| Library | 1440×900 | Direct observation (`2515×1316`, `/chats`) | Fixed left sidebar (`Home · Explore · Creation · Chats · Profile`), top search and a 2-column grid with cover, excerpt, date, a direct `▶` button and history. |
| Creation | 360×800 | Direct observation (`440×956`, `/storylines/new/edit`, `/characters/new/edit`) | Fixed header `Cancel · Title · Save`, horizontal tabs (`Story · Media · Casts · Advanced · Publish`), fields in 1 column and an `Advanced Mode` toggle. |
| Creation | 768×1024 | No evidence | No evidence at the intermediate width. |
| Creation | 1440×900 | Direct observation (`2515×1316`, `/storylines/new/edit`, `/storylines/new/functions`, `/characters/new/edit`) | Centered column with top tabs; in `Advanced Mode` it explicitly warns that the description visible to the user is not sent to the AI; in `Functions` it offers presets (`5e Lite`, `5e Advanced`, `Dating Sim`, `Survival`), a status (`Default Off / On / Required`) and a live **Token Summary**. For characters it includes a `Sheets` tab (`Stats / Inventory / Skills / Custom` + `Paste schema`). |
| Narration | 360×800 | Direct observation (`440×956`, `/chats/:id`) | Minimal 1-row header (`← Title · 🔍 · 👁 · ⚙`). Full-width body with a `Thought for X.Xs` accordion, inline `stats updated` and `supporting rolls` cards, a `Continue / Retry / Erase` bar and a bottom composer with 4 quick buttons (`"`, `*`, `/`, expand). |
| Narration | 768×1024 | No evidence | No evidence at the intermediate width. |
| Narration | 1440×900 | Direct observation (`2515×1316`, `/chats/:id`) | 3-column layout when Settings is open: portrait/scene on the left, a centered reading column with dialogue in amber/orange, and a settings panel docked on the right (`Show settings by default`). |
| Theater | 360×800 | Direct observation (`440×956`, `/chats/:id` + eye button `👁`) | Background and figure behind the text, with opacity adjustable from `UI/UX`; the eye button in the header toggles text visibility over the scene. |
| Theater | 768×1024 | No evidence | No evidence at the intermediate width. |
| Theater | 1440×900 | Direct observation (`2515×1316`, `/chats/:id`) | Vertical scene/character panel on the left, with the speaker label below and a `Background Image Opacity` slider in `UI/UX`. |
| Models and settings | 360×800 | Direct observation (`440×956`, `/chats/:id/settings`, `/chats/:id/llms`) | Full-screen settings with tabs `Overview · History · Adaptation · Gallery · UI/UX`, a model card with input/output cost, `Estimated Context` vs `Context Limit`, an `AI Control Behavior` toggle separate from `Continue Behavior`, and a `UI/UX` tab with reading-color presets and a live preview. |
| Models and settings | 768×1024 | No evidence | No evidence at the intermediate width. |
| Models and settings | 1440×900 | Direct observation (`2515×1316`, `/chats/:id`, `/storylines/llm-picker`) | Settings docked on the right during a playthrough (`Overview · History · Adaptation · Gallery · UI/UX`); LLM picker with tier filters (`All · Standard · Free`) and provider chips. |
| Sheets and inventory | 360×800 | Direct observation (`440×956`, `/chats/:id`, `/chats/:id/codex`) | Sheet updates appear as compact collapsible cards inside the thread (`Alex · stats updated`), and persistent entries live in Codex with a `LIVE` badge and an exact token counter (`85 tokens`, `172 tokens`). |
| Sheets and inventory | 768×1024 | No evidence | No evidence at the intermediate width. |
| Sheets and inventory | 1440×900 | Direct observation (`2515×1316`, `/chats/:id`, `/chats/:id/codex`, `/characters/new/edit`) | Inline stat-delta cards plus Codex with a token counter per entry and an explicit distinction between read-only entries (index) and `LIVE` entries (always fully in context). |
| Menus and actions | 360×800 | Direct observation (`440×956`, `/chats/:id`, click on a message and on `Info`) | Tapping a message opens actions; tapping the statistics footer opens a **`Usage Details`** modal with tabs per call (`(LLM) Message`, `(LLM) Media Picker`), a clean table with provider, model, `Finish Reason`, `Total Elapsed`, `TPS`, `Prompt/Output/Reasoning/Cached (%)` and `Total Tokens`. |
| Menus and actions | 768×1024 | No evidence | No evidence at the intermediate width. |
| Menus and actions | 1440×900 | Direct observation (`2515×1316`, `/chats/:id`) | The same structured `Usage Details` modal per call and a direct `Continue / Retry / Erase` bar above the composer; low keyboard focus coverage. |

---

## SillyNexus (baseline v0.12.1 — commit `5087200`)

| Surface | Size | Baseline state observed in v0.12.1 | Main gap detected |
|---|---|---|---|
| Library | 360×800 | Standalone page (`StoriesPanel.tsx`), 1 column, no horizontal overflow. | Better separate main navigation from the story's visual summary. |
| Library | 768×1024 | Fluid responsive grid on a full page. | Consistent; keep the current structure. |
| Library | 1440×900 | Card page with encryption/local status and search. | Consistent; keep the page vs reader separation (`CON-002`). |
| Creation | 360×800 | `StorylineCreator.tsx` with 6 tabs (`Story · Architect · Media · Casts · Advanced · Save`). | In `Advanced` there are only 2 basic switches (`Sheets` and `Menus`); **Expansion Packs** with presets and token impact are missing. |
| Creation | 768×1024 | Same adaptive flow with 6 tabs. | Same: integrate Expansion Packs and a real estimate (`F16`). |
| Creation | 1440×900 | Wide editor with a VN progress bar and `Token Summary` in `Save`. | `Token Summary` only adds up 5 author fields (`F16`); per-expansion-pack toggles are missing. |
| Narration | 360×800 | `Composer.tsx` already has `❞`, `✳`, `/`, `⤢`, `Continue`, `Impersonate`, `Retry`, `OOC`, `Erase`. | Small formatting buttons on mobile (`<44px`, `F27`); `Impersonate` is not hidden when its pack is off. |
| Narration | 768×1024 | Centered reader (`70ch`) + collapsible scene. | No horizontal overflow; keep the reading width. |
| Narration | 1440×900 | Centered reader + optional fixed `CharacterPanel` on the left (`>=1200px`). | Customizable reading colors with a preview in `UI/UX` are missing. |
| Theater | 360×800 | `Scene.tsx` + `TheaterMode.css` with 1 background + 1 figure and a mobile background opacity slider. | Keep the current architecture (`CON-002`). |
| Theater | 768×1024 | `reader` and `theater` modes with local layers and no extra calls. | Keep. |
| Theater | 1440×900 | Classic `reader` mode and immersive `theater` mode with gradient and preview. | Keep. |
| Models and settings | 360×800 | `StorySettings.tsx` in a full-screen `Drawer` with 6 tabs (`Overview · Visuals · Gallery · UI/UX · History · Connection`). | Systems are scattered across accordions; a unified **Expansion Packs** tab and reading-color customization in `UI/UX` are missing. |
| Models and settings | 768×1024 | Side `Drawer` with the 6 tabs. | Same: centralize enabling and disabling capabilities per story in Expansion Packs. |
| Models and settings | 1440×900 | Wide `Drawer` with `ModelPicker`, `ProviderPicker` and Inspector. | Same, plus reading presets with a live preview in `UI/UX`. |
| Sheets and inventory | 360×800 | `CharacterPanel.tsx` as an overlay (`role="dialog" aria-modal="true"`), but **without `tabIndex={-1}` or a `Tab` focus trap** (`F15`). | **Confirmed defect (`F15`):** focus stays on the trigger and `Tab` moves to the reader behind the dialog. |
| Sheets and inventory | 768×1024 | `CharacterPanel` in the `overlay` variant (`<1200px`). | Same focus-containment failure `F15`. |
| Sheets and inventory | 1440×900 | `CharacterPanel` fixed on the left (`variant="fixed"`), without trapping focus. | Correct in fixed mode; opening and closing starts no extra calls and does not clear the draft. |
| Menus and actions | 360×800 | `TurnView.tsx` shows `<details className="turn-metrics">` as plain inline text. | Hard to compare multiple rounds (Narration vs Media vs Sheet AI) and to see cache % at a glance. |
| Menus and actions | 768×1024 | Same expandable `<details>` block under each turn. | A structured **Usage Details** modal with tabs per call improves clarity without overloading the reader. |
| Menus and actions | 1440×900 | Same `<details>` block + message context menu (`⋯`). | Adapt the **Usage Details** modal with trapped focus and keyboard support (`Escape`). |

---

## Decisions (TASK-003 — 7 surfaces)

| Surface | Player problem | Useful pattern observed | Local component in SillyNexus | Interaction cost | Decision |
|---|---|---|---|---|---|
| **1. Library** | Quick scanning across stories and direct access. | Cards with cover and clear context. | `src/components/StoriesPanel.tsx` | 0 extra calls | **Keep** the standalone page (`CON-002`) and polish only when library improvements are tackled. |
| **2. Creation** | Turning capabilities on or off (memory, codex, sheets, menus, functions) without touching 6 screens. | 1-click presets + per-system toggles + a live **Token Summary**. | `src/components/StorylineCreator.tsx`, `src/components/ExpansionPacksPanel.tsx` | 0 extra calls | **Adapt:** introduce **Expansion Packs** with presets and token/call impact. |
| **3. Narration** | Touch comfort on mobile and a clean bar without buttons for disabled systems. | Ergonomic touch composer + customizable reading. | `src/components/Composer.tsx`, `src/styles.css` | 0 extra calls | **Adapt:** `44px` touch areas on mobile (`F27`) and show `Impersonate` only if its pack is active. |
| **4. Theater** | Keep visual continuity without adding latency or new calls. | Configurable background opacity and a text toggle. | `src/components/Scene.tsx`, `src/components/TheaterMode.css` | 0 extra calls | **Keep** the current solution (`CON-002`); it already resolves 1 background + 1 figure locally. |
| **5. Models and settings** | Enable/disable systems per story and customize reading colors with immediate feedback. | **Packs/Capabilities** tab with clear toggles + **UI/UX** tab with presets and a live preview. | `src/components/StorySettings.tsx`, `src/core/packs.ts`, `src/core/readingTheme.ts` | 0 extra calls | **Adapt:** add a `Packs` tab in `StorySettings` and a reading-color customizer in `UI / UX`. |
| **6. Sheets and inventory** | On mobile/tablet `<1200px`, focus escapes the character panel (`F15`). | Strict modal dialog containment when overlaid, and a free side panel on wide desktops. | `src/components/CharacterPanel.tsx`, `src/components/common.tsx` | 0 extra calls | **Adapt (immediate priority):** reuse the shared `useFocusTrap` in `variant="overlay"`, add `tabIndex={-1}`, and keep `variant="fixed"` free of a focus trap. |
| **7. Menus and actions** | In turns with Narration + Visual selector + Sheet AI, it is hard to tell which call consumed each token or cache. | Structured **`Usage Details`** modal with tabs per call and readable cache %. | `src/components/TurnView.tsx`, `src/components/UsageDetailsModal.tsx` | 0 extra calls | **Adapt:** add a `Details` button in the turn footer that opens an accessible modal with tabs per call. |

---

## Motion and focus — `CharacterPanel` specification (TASK-004)

| Aspect | Fixed variant (`variant="fixed"`, `>=1200px` outside Theater) | Overlay variant (`variant="overlay"`, mobile `<1200px` or Theater) |
|---|---|---|
| **Trigger** | `Character` button in `Composer.tsx` (`aria-expanded`). | Same `Character` button (or the HUD pill on mobile). |
| **Fixed element / scrolling** | Fixed left column next to the reader; it does not block the reader's scrolling or writing. | Fixed semi-transparent scrim (`position: fixed; inset: 0; z-index: 50`) with a sliding sheet over the reader. The reader's scroll stays intact behind it. |
| **Duration and easing** | Optional layout transition with `--dur-base` (`280ms`, `--ease-out`). | Entry with `fade-in` (`--dur-base` / `280ms`, `--ease-out`). |
| **Reduced-motion state** | Instant change without transition (`prefers-reduced-motion: reduce` / `motion="reduced"`). | Instant appearance at the final position, without animated movement. |
| **Interruption** | Pressing the collapse button or `Character` closes it immediately, without cancelling a response in progress or touching the draft. | Clicking the scrim, the close button or `Escape` unmounts it immediately, without altering the draft or firing requests. |
| **Initial focus** | Stays where the user was (does not hijack focus from the reader). | On mount, focus moves immediately into the `<aside tabIndex={-1} role="dialog" aria-modal="true">`. |
| **`Tab` / `Shift+Tab` navigation** | Free movement among panel, reader and composer. | Strictly contained within the panel's visible controls through the shared `useFocusTrap` in `src/components/common.tsx`. |
| **Closing with `Escape` and return** | Does not intercept `Escape` globally. | `Escape` closes the panel and returns focus exactly to the previous trigger element (`prev?.focus()`). |
