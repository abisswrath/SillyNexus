---
goal: 'Study the Isekai Zero interface as a reference for SillyNexus'
version: '1.0'
date_created: '2026-12-16'
last_updated: '2026-12-16'
owner: 'SillyNexus'
status: 'Planned'
tags: ['design', 'ui', 'accessibility', 'roleplay']
---

# Introduction

![Status: Planned](https://img.shields.io/badge/status-Planned-blue)

**Future plan for visual inspiration in SillyNexus.** The goal is to understand what makes it easy to create a story, enter a scene and get back to writing without losing the thread. Isekai Zero is the interaction reference; SillyNexus keeps its identity, its code and its assets. This document does not presuppose that the screens have already been observed, nor does it authorize a full redesign.

**Where to start:** open the character panel in the middle of a response, check the inventory and return to the draft. Compare what stays visible, what moves, where focus lands and whether the reading position is restored. This is the first walkthrough because it brings together narration, controls, motion and mobile use.

## 1. Requirements & Constraints

- **REQ-001**: Study the seven surfaces in the matrix below. Distinguish what was observed directly, what the product documents and what is only a hypothesis.
- **REQ-002**: Record the visual hierarchy and the full sequence of each interaction, not only its final state. Compare at 360 × 800, 768 × 1024 and 1440 × 900 CSS pixels, at 100% zoom.
- **SEC-001**: Use public pages, official documentation or authorized and anonymized material of your own. Do not publish third-party captures, account data, private conversations, credentials, network traffic files or local machine paths. If a view is not available, mark it as "no evidence" and continue with the others.
- **CON-001**: Do not carry over proprietary code, stylesheets, illustrations, icons or text. Translate the observations into behavioral requirements and solve them with the project's own components and assets.
- **CON-002**: Keep page-based navigation outside the playthrough and reserve the side panel for narration. Keep the current background and figure layers, with no music, TTS or new AI calls when opening, closing or animating a view.
- **CON-003**: Do not change encryption, sync, prompts, providers or the Sheet AI frequency as part of this work. Keep the cost per message low and the settings independent of the header.
- **GUD-001**: In the creator, prioritize completing and saving the draft. In the reader, prioritize the text, player agency and returning to the reading position.
- **PAT-001**: Start from the colors, typefaces and timings in `:root` in `src/styles.css:1–12`. Reuse `Drawer` and `handleTablistKeyDown` from `src/components/common.tsx:64–132` where appropriate.

### Observation matrix

| Surface | Walkthrough in SillyNexus | What to compare with the reference | Starting point in v0.12.1 |
|---|---|---|---|
| Library | Find a story, open it and go back | Cover hierarchy, title, save state and primary action; empty list and long title | `src/components/StoriesPanel.tsx:84` · `StoriesPanel` |
| Creation | Write a premise, link a character, switch tabs and review the draft | Progress, required versus optional fields, preview, data retention and errors | `src/components/StorylineCreator.tsx:104` · `StorylineCreator`; `src/components/CharacterLibrary.tsx:427` · `CharacterLibraryPage` |
| Narration | Write, receive progressive text, stop and resume | Reading width, message hierarchy, keyboard, scrolling and draft visibility | `src/components/Composer.tsx:63` · `Composer`; `src/components/TurnView.tsx:116` · `TurnView` |
| Theater | Hide and restore the text; change figure and background | Framing, contrast, time until the new image is shown, and continuity under slow loading | `src/components/Scene.tsx:138` · `Scene`; `src/components/TheaterMode.css:4` |
| Models and settings | Compare routes, cancel and go back | Which values are inherited, which apply on confirmation, and how unknown cost is distinguished from zero | `src/components/ModelPicker.tsx:159` · `ModelPicker`; `src/components/StorySettings.tsx:338` · `StorySettings` |
| Sheets and inventory | Open a character, check equipment, review a change and close | Distinguish current data, proposal and confirmed change; focus and reader position | `src/components/CharacterPanel.tsx:80` · `CharacterPanel`; `src/components/SheetsPanel.tsx` |
| Menus and actions | Open a message's actions, cancel and go back to writing | Frequent versus destructive action, touch discoverability, outside dismissal and Escape | `src/components/TurnView.tsx:116` · `TurnView`; `src/components/common.tsx:89` · `Drawer` |

## 2. Implementation Steps

### Implementation Phase 1

- **GOAL-001**: Document a comparison per surface and size. Output: 21 rows in `docs/research/v0.12.1/interface-findings.md`, including rows without evidence. The two tasks can run in parallel.

| Task | Description | Completed | Date |
|------|-------------|-----------|------|
| TASK-001 | In the "Reference" section of `docs/research/v0.12.1/interface-findings.md`, record for each row the Isekai Zero source and date, viewport, initial state, action, result and evidence type. In authorized views, use the browser's Elements panel, Computed styles and Animations panel to measure spacing, typography, contrast, duration and easing curve. Do not infer timings from a static capture. | | |
| TASK-002 | In the "SillyNexus" section of the same file, repeat the walkthroughs on the revision indicated in DEP-001, using a synthetic playthrough. Record the number of actions, the focused element, the reading position, the draft content and the state before and after. Identify each row by surface and width. | | |

### Implementation Phase 2

- **GOAL-002**: After TASK-001 and TASK-002, turn the differences into the project's own design decisions. Output: seven decisions and a complete interaction sheet for the initial walkthrough.

| Task | Description | Completed | Date |
|------|-------------|-----------|------|
| TASK-003 | Add "Decisions" to `docs/research/v0.12.1/interface-findings.md`. For each surface, record the player problem, evidence, useful pattern, local component, interaction cost and decision: keep, adapt or defer. Defer if evidence is missing; do not replace a local solution that already fulfills the same function. | | |
| TASK-004 | Specify the opening and closing of `CharacterPanel` in "Motion and focus" of `docs/research/v0.12.1/interface-findings.md`: trigger, fixed element, scrolling, duration, interruption, initial focus, Tab, Escape and return to the trigger. Also define the final state without animation and the difference between a fixed side panel and a modal. | | |

### Implementation Phase 3

- **GOAL-003**: Only after TASK-003, TASK-004 and approval of the first prototype's scope, compare an original implementation against the starting version. Do not extend it to other surfaces without a dedicated decision for each one.

| Task | Description | Completed | Date |
|------|-------------|-----------|------|
| TASK-005 | If the decision is to adapt, limit the first prototype to `CharacterPanel` in `src/components/CharacterPanel.tsx`, `src/components/ProtagonistPanel.css` and the shared focus management in `src/components/common.tsx`. Keep the fixed side panel and make only the mobile overlay contain focus. Do not modify the inventory logic. | | |
| TASK-006 | Extend `tests/browser/sheets.pw.ts` with the open, consult and close walkthrough during a simulated response. Verify TEST-002 and TEST-003 without calling a real provider. Write the cases before or during TASK-005. | | |
| TASK-007 | After TASK-005 and TASK-006, compare SillyNexus before and after at the three sizes and record the TEST-001 through TEST-004 results in `docs/research/v0.12.1/interface-findings.md`. Keep the previous design if content is lost or the number of actions needed to return to the draft increases. | | |

## 3. Alternatives

- **ALT-001**: Reproduce the screens pixel by pixel. Discarded because it does not show that the interactions work better, and it does not necessarily respect the product's identity.
- **ALT-002**: Redesign all pages at once. Discarded because it would make it harder to isolate regressions in reading, editing and navigation.

## 4. Dependencies

- **DEP-001**: [SillyNexus v0.12.1](https://github.com/abisswrath/SillyNexus/tree/5087200178c75dcceb475c34e032fb4a5d476d57) is the baseline for the line references. When resuming the work, record the current commit and locate the components again by name.
- **DEP-002**: To verify SillyNexus, use Node.js 24 or later, the project dependencies and the local Playwright environment from `tests/browser/server.ts`. To study the reference, the authorized sources available are sufficient.

## 5. Files

- **FILE-001**: `docs/research/v0.12.1/interface-findings.md` will be the future log of measurements and decisions. It does not contain or require any private material.
- **FILE-002**: `src/components/CharacterPanel.tsx`, `src/components/ProtagonistPanel.css` and `src/components/common.tsx` delimit the possible first prototype. The other components in the matrix are study references.
- **FILE-003**: `tests/browser/sheets.pw.ts`, `tests/browser/phone-scene.pw.ts` and `tests/browser/streaming.pw.ts` cover the panel, scene and progressive response.

## 6. Testing

- **TEST-001**: Verify that there are 21 unique combinations of surface and width, seven decisions, and one source or "no evidence" note per row. Do not present hypotheses as measurements.
- **TEST-002**: In overlay mode, focus enters the panel, Tab and Shift+Tab stay inside it, and Escape returns focus to the trigger. In fixed mode, it is possible to navigate to the reader. No viewport shows horizontal page scrolling.
- **TEST-003**: With a simulated response in progress, opening and closing the inventory starts no additional request to `/api/generate`, does not alter the draft and does not lose fragments. With reading paused, the same visible paragraph is preserved. Repeat with reduced motion.
- **TEST-004**: Run `npm run test:browser:parallel -- sheets.pw.ts phone-scene.pw.ts streaming.pw.ts` with the repository's local test doubles. Compare the results with the baseline and record any pre-existing failure separately.

## 7. Risks & Assumptions

- **RISK-001**: Reference views may vary by version or device. Record the date and provenance, and do not infer an interaction that could not be observed.
- **RISK-002**: A transition can hide an application wait. Measure separately the reaction to the click, the visual duration and the moment when typing becomes possible again.
- **ASSUMPTION-001**: The fidelity sought is that of the walkthrough and of ease of use. The design values and the final implementation belong to SillyNexus.

## 8. Related Specifications / Further Reading

- [Product and code audit](product-audit.md): prioritize F02, F06, F10, F15 and F27 before attributing functional problems to appearance.
- [Cost and cache](context-costs.md): separate inference spending from the interface latency.
- [Roleplay comparison](roleplay-comparison.md): product references, protagonist agency and scene presentation.
- [v0.12.1 file map](source-inventory.csv): locate related components, tests and findings.
- Isekai Zero: [conversation view](https://docs.isekaizero.ai/books/your-guide-to-isekai-zero/page/chat-overview) and [visual novel mode](https://docs.isekaizero.ai/books/your-guide-to-isekai-zero/page/visual-novel-mode).
- W3C: [modal dialog behavior](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/).
