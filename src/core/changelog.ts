export type ChangelogCategory = 'feature' | 'improvement' | 'security' | 'fix' | 'setup';

export interface ChangelogItem {
  category: ChangelogCategory;
  title: string;
  detail: string;
  /** Optional area tags shown as subtle pills (e.g. "Story Architect", "MCP", "Vault"). */
  tags?: string[];
}

export interface ChangelogRelease {
  version: string;
  headline: string;
  summary: string;
  status: 'current' | 'released';
  highlights: string[];
  items: ChangelogItem[];
}

export const CATEGORY_META: Record<ChangelogCategory, { label: string; tone: string }> = {
  feature: { label: 'Feature', tone: 'feature' },
  improvement: { label: 'Improvement', tone: 'improvement' },
  security: { label: 'Security', tone: 'security' },
  fix: { label: 'Fix', tone: 'fix' },
  setup: { label: 'Setup & Tooling', tone: 'setup' },
};

export const CHANGELOG_RELEASES: readonly ChangelogRelease[] = [
  {
    version: '0.22.1',
    headline: 'A Codex without limits',
    summary: 'Every entry a message mentions is sent, and a Codex can have as many entries, trigger words and text as you want. What fits now depends only on your model.',
    status: 'current',
    highlights: [
      'Send every Codex entry a message mentions, not only six',
      'Write as many entries and trigger words as you want, as long as you want',
      'Get a proposal for every entry worth keeping when a chapter closes',
    ],
    items: [
      {
        category: 'improvement', title: 'Every entry a message mentions',
        detail: 'Only the first six were sent, and nothing told you about the rest. Every entry sent costs tokens and stays in the story, so a very common trigger word can be expensive. You are still warned before a story outgrows its model.',
        tags: ['Codex'],
      },
      {
        category: 'improvement', title: 'A Codex of any size',
        detail: 'A story could have 500 entries, and an entry 20 trigger words. Cards with a larger lorebook lost the rest, and packages were refused. SillyNexus also refused requests of more than 2 MB, about 500,000 tokens; now it takes up to 32 MB.',
        tags: ['Codex', 'Import'],
      },
      {
        category: 'improvement', title: 'More Codex written by the AI',
        detail: 'Chapters propose every entry worth keeping, not three at most, and nothing enters your Codex without your click. If you changed that prompt, yours stays as it is. The Story Architect and Create Storyline no longer stop at 40 entries at a time, nor Narrator Tools at 20,000 characters in a LIVE entry.',
        tags: ['Memory', 'Story Architect', 'Narrator Tools'],
      },
      {
        category: 'improvement', title: 'A large Codex stays quick',
        detail: 'On a PC slowed to a phone’s speed, Story settings open in 0.6 seconds with 300 entries instead of 1.6, and in 0.7 with 1,000.',
        tags: ['Codex', 'Performance'],
      },
      {
        category: 'fix', title: 'The base prompt matches your story',
        detail: 'Its examples were always in the past tense, while a story is told in the present by default. They now follow the tense of your story. It also cited a plot guideline that does not exist. Nothing else in it has changed, and a prompt you edited stays as it is.',
        tags: ['Prompts'],
      },
    ],
  },
  {
    version: '0.22.0',
    headline: 'Smooth long stories, and what you play is kept',
    summary: 'The whole app was reviewed, and this version fixes what was found: replies lost with the connection, slow long stories, changes lost with Undo or between devices, and cards that arrived without their lorebook.',
    status: 'released',
    highlights: [
      'Get the rest of a reply after your phone sleeps or changes networks',
      'Keep what arrived when a reply stops halfway, and extend it',
      'Undo without losing the characters and sheets you added, and put the turn back',
      'Open long stories at the end, and let new ones summarize their older chapters',
      'Use the phone’s Back button to close what is open, not the app',
      'See your library at once on a new device',
      'Import SillyTavern cards with their lorebook',
    ],
    items: [
      {
        category: 'feature', title: 'A reply survives a lost connection',
        detail: 'If your phone sleeps or changes networks, SillyNexus goes on receiving the reply for up to five minutes and you get the rest when you are back. It is paid for once. The screen stays on while a reply is being written, if your browser allows it.',
        tags: ['Reader', 'Mobile'],
      },
      {
        category: 'feature', title: 'Keep what arrived',
        detail: 'If you stop a reply or it fails halfway, you can keep the part you got. It is marked Reply cut, and Extend goes on from there. Replies that the provider cuts get the same mark.',
        tags: ['Reader'],
      },
      {
        category: 'fix', title: 'Undo, Retry and Delete only take back the reply',
        detail: 'They no longer remove characters and sheets you added since, or bring back the ones you deleted. Sheet changes are no longer lost or counted twice. After Undo, Put it back returns the turn.',
        tags: ['Reader', 'Sheets'],
      },
      {
        category: 'improvement', title: 'What you type waits for you',
        detail: 'Each story keeps its unsent message when you visit the Library or reload, and Create Storyline keeps its text. In stories with a password, it is kept only until you lock them or reload.',
        tags: ['Reader'],
      },
      {
        category: 'fix', title: 'Touching the story no longer costs you the reply',
        detail: 'A reply was lost if you changed the character panel while it was being written, or pressed Send while Impersonate was thinking.',
        tags: ['Reader'],
      },
      {
        category: 'improvement', title: 'Long stories stay smooth',
        detail: 'They open at the end. Measured with 600 replies on a PC slowed to a phone’s speed, the story opens in 0.9 seconds instead of 2.4, and text arrives twice as smoothly.',
        tags: ['Reader', 'Performance'],
      },
      {
        category: 'improvement', title: 'New stories summarize their older chapters',
        detail: 'They do it by themselves, so they keep fitting in the model. Your existing stories do not change: turn it on in Memory → Chapter summaries. You are also warned before a story outgrows its model, and refused or far too short summaries are not used.',
        tags: ['Memory'],
      },
      {
        category: 'improvement', title: 'Some long games cost less',
        detail: 'An existing story with the default settings costs the same. With a history limit of 20 turns, a test story was charged about 2,900 tokens per reply at full price instead of 8,300. Extend and OOC with Narrator Tools are much cheaper too. If you pin a Codex entry in the middle of a story, the next reply costs more and the following ones less. New stories write chapters by themselves: in a test they cost 14% more after 40 turns and 29% less after 200.',
        tags: ['Costs'],
      },
      {
        category: 'fix', title: 'The model’s thinking stays out of the story',
        detail: 'It could end up in the text, the sheets and the chapters when it arrived mixed with the reply. Words like “the” or “captain” no longer bring in a character’s profile, and the coach no longer believes that every story takes place at a harbor at dusk.',
        tags: ['Reader', 'Dynamic Cast'],
      },
      {
        category: 'improvement', title: 'The phone’s Back button',
        detail: 'It closes what is open and then returns to the Library. It used to leave the app.',
        tags: ['Mobile'],
      },
      {
        category: 'improvement', title: 'Your library at once on a new device',
        detail: 'You can open any story while the rest arrives. With 6 stories and 48 images, a new phone said “Start your first story” for 14 seconds.',
        tags: ['Library', 'Sync'],
      },
      {
        category: 'improvement', title: 'Easier on a phone',
        detail: 'It stays signed in when SillyNexus restarts and downloads less than a third to open. A model that runs on your PC works from it once you have used it on the PC. iPhones no longer zoom in when you tap a field.',
        tags: ['Mobile'],
      },
      {
        category: 'fix', title: 'One Character Library on all your devices',
        detail: 'Characters you add or edit on one device no longer replace those from another. The library holds 1,000 characters instead of 200, no longer cuts long texts and keeps two characters with the same name apart.',
        tags: ['Character Library', 'Sync'],
      },
      {
        category: 'fix', title: 'Backups of Master Vault stories',
        detail: 'Exporting one now shows its password. It was only in the vault, so once you deleted the story its backup could not be opened.',
        tags: ['Vault', 'Export'],
      },
      {
        category: 'fix', title: 'Disabling the Master Vault keeps your characters',
        detail: 'Their key was only in it, so the whole Character Library was lost without a warning, and a new vault could not use it. They now stay, without a password. If it already happened to you, Characters offers to start a new library.',
        tags: ['Character Library', 'Vault'],
      },
      {
        category: 'fix', title: 'Deleting a story without a connection',
        detail: 'It no longer erases what you played later on another device. That story stays and comes back. The dialog now says that deleting also removes the story from your server and your other devices.',
        tags: ['Sync'],
      },
      {
        category: 'improvement', title: 'What your server really has',
        detail: 'The library says whether your server has the latest version of each story, and Reload names what was replaced. An image that cannot be sent no longer holds back your turns.',
        tags: ['Library', 'Sync'],
      },
      {
        category: 'fix', title: 'SillyTavern cards bring their lorebook',
        detail: 'In cards exported by SillyTavern itself, every entry was left out. Before saving, the app lists what a card has that is not used. Lorebooks on their own, chats and .charx cards are recognized, with advice on what to import instead.',
        tags: ['Import'],
      },
      {
        category: 'fix', title: 'What you export can be imported again',
        detail: 'Up to 256 MB. Large stories could be saved to a file that was then refused.',
        tags: ['Import', 'Export'],
      },
      {
        category: 'improvement', title: 'Create Storyline',
        detail: 'Keywords accept commas and spaces, a template or an AI draft asks before it replaces your text, and a draft you paid for is kept even if it was cut. The Architect says what it really changed. {{user}} and {{char}} work the same everywhere.',
        tags: ['Create Storyline', 'Story Architect'],
      },
      {
        category: 'fix', title: 'Updates that fail put your version back',
        detail: 'The message says why. Unzipping a new version over the old one works again: since 0.11.0 it went on showing the old interface.',
        tags: ['Updates'],
      },
      {
        category: 'fix', title: 'Slow images and a full disk',
        detail: 'Images and updates are no longer cut off after 30 seconds, and you see why the provider refused an image. A full disk or a read-only folder is explained, and stories are safely on the disk before the old version is replaced.',
        tags: ['Media', 'Server'],
      },
      {
        category: 'security', title: 'MCP programs start only from your PC',
        detail: 'Without a passphrase, other devices could start them. Saved tokens are now forgotten when a server’s address changes. On Linux and macOS only your user can read what SillyNexus saves.',
        tags: ['MCP', 'Server'],
      },
      {
        category: 'fix', title: 'Notices no longer cover the Send button',
        detail: 'On a computer, notices in a story appeared over it for 4 to 12 seconds. They now sit beside the text, above the message box.',
        tags: ['Reader'],
      },
      {
        category: 'improvement', title: 'Small shares of an OpenCode limit',
        detail: 'A reply shows 0.03% of the 5-hour limit instead of <0.1%. The connection no longer repeats your email when the workspace is named after it.',
        tags: ['OpenCode', 'Costs'],
      },
    ],
  },
  {
    version: '0.21.0',
    headline: 'Your OpenCode subscription, connected',
    summary: 'Sign in with your OpenCode account to play with Go or Go Plus, without an API key. See what each reply uses of your limits. Top-P and Min-P work again with every provider.',
    status: 'released',
    highlights: [
      'Sign in with OpenCode and choose the workspace that has your subscription',
      'See the limit closest to running out at the top of the screen',
      'See how much of the 5-hour limit each reply used',
      'Know when OpenCode starts to charge your balance, and why it refuses something',
      'Fixed: setting Top-P or Min-P made every reply fail',
    ],
    items: [
      {
        category: 'feature', title: 'Sign in with your OpenCode account',
        detail: 'Settings → Connection, or the first setup. Approve it on OpenCode’s page and choose the workspace that has Go or Go Plus. OpenCode calls SillyNexus an unknown app, because it only knows its own programs by name. API keys still work.',
        tags: ['OpenCode', 'Connection'],
      },
      {
        category: 'security', title: 'The sign-in stays on your computer',
        detail: 'It is saved on the computer that runs SillyNexus, is only sent to OpenCode and never reaches the browser. Without a passphrase, only that computer can connect or disconnect an account.',
        tags: ['OpenCode'],
      },
      {
        category: 'feature', title: 'Your limits in sight',
        detail: 'The limit closest to running out is at the top of the screen and is checked after each reply. Each reply shows how much of the 5-hour limit it used. If OpenCode goes on by charging your balance, you are told when it starts.',
        tags: ['OpenCode', 'Costs'],
      },
      {
        category: 'improvement', title: 'Refusals that say what to do',
        detail: 'A used-up limit tells you which one it is and when it resets, with a link to OpenCode’s own page. So do a paused or unpaid subscription, an empty balance and a model your workspace does not allow.',
        tags: ['OpenCode'],
      },
      {
        category: 'improvement', title: 'Models and prices explained',
        detail: 'The list names the models your workspace does not allow and the permission they need, such as DeepSeek V4 Pro. It also shows how much use a month each plan covers and the hours when DeepSeek costs twice as much, in your own time.',
        tags: ['OpenCode', 'Models'],
      },
      {
        category: 'fix', title: 'Requests the way each OpenCode model takes them',
        detail: 'Some models take no temperature or no order to stop calling functions, and SillyNexus sent both. Chapters, sheets and pictures now belong to the conversation of their story, as OpenCode asks.',
        tags: ['OpenCode'],
      },
      {
        category: 'fix', title: 'Top-P and Min-P work again',
        detail: 'Since 0.17.0, setting either of them made every reply fail, with any provider.',
        tags: ['Play style'],
      },
    ],
  },
  {
    version: '0.20.0',
    headline: 'Playthroughs, bulk import, OpenCode and a tidier library',
    summary: 'Keep several runs of a story inside it and switch between them. Import many stories in one go. Find them by last played, name or size. Connect with an OpenCode key.',
    status: 'released',
    highlights: [
      'Start a story again, or branch from a message, without another copy in your library',
      'Turn duplicated stories into playthroughs of one',
      'Mix story packages, JSON stories, character cards and encrypted exports',
      'See what each file holds, and why one cannot be imported, before saving anything',
      'One failure does not stop the rest, and you can stop and go on without duplicates',
      'See the stories you have played first, and sort the whole library both ways',
      'Use OpenCode Go or OpenCode pay as you go, without changing your stories',
    ],
    items: [
      {
        category: 'feature', title: 'Several playthroughs in one story',
        detail: 'Story settings → Overview → Playthroughs… starts the story again from its opening and keeps the run you were on. Each one has its own turns, characters, sheets, Codex, memory and settings. They share the cover, the password and the images.',
        tags: ['Playthroughs', 'Library'],
      },
      {
        category: 'improvement', title: 'New playthrough from here',
        detail: 'Branching from a message no longer adds another story with its own password and a copy of every image. The branch lives in the same story.',
        tags: ['Playthroughs'],
      },
      {
        category: 'feature', title: 'Bring in another story',
        detail: 'If you already have a story twice, move one into the other as a playthrough. Its images are reused, and the separate copy leaves your library once everything is saved.',
        tags: ['Playthroughs', 'Library'],
      },
      {
        category: 'fix', title: 'Nothing is lost between devices and tabs',
        detail: 'In stories without a password, two tabs could erase each other, and Reload dropped what you had played here if another device saved first. A tab now follows the other one, and turns played at the same time stay as a playthrough. The same goes for changes made without a connection or while a reply is being written, and for adding a password on a device that is behind.',
        tags: ['Playthroughs', 'Sync'],
      },
      {
        category: 'fix', title: 'Long stories remember how they began',
        detail: 'The state before the first turn used to be discarded after 20 turns. It is now kept, so starting again is exact.',
        tags: ['Playthroughs'],
      },
      {
        category: 'security', title: 'Outdated pages cannot overwrite newer stories',
        detail: 'A page left open from before this update can no longer read stored stories, because it would save them without their playthroughs. Reload it to continue.',
        tags: ['Sync'],
      },
      {
        category: 'feature', title: 'Bulk import',
        detail: 'Library → Import stories… now accepts several files, and dropping a folder opens it. The list shows titles, characters, images and problems. Untick what you do not want; stories already in your library start unticked.',
        tags: ['Library', 'Import'],
      },
      {
        category: 'feature', title: 'One set of options for the whole list',
        detail: 'Protection, app global policy, saved protagonist and Character Library apply to every story. With the Master Vault, each one still gets its own key. Encrypted exports keep their password.',
        tags: ['Library', 'Vault'],
      },
      {
        category: 'improvement', title: 'Stop, go on and try again',
        detail: 'Stories are saved one by one. A damaged image only affects its own story, and Import the rest… never repeats what is already saved.',
        tags: ['Import'],
      },
      {
        category: 'fix', title: 'Dropped files are no longer ignored',
        detail: 'Dropping several files used to import only the first one without telling you.',
        tags: ['Import'],
      },
      {
        category: 'feature', title: 'The stories you are playing come first',
        detail: 'Continue playing lists the stories you have played, the latest on top. Only a new reply counts: importing, editing or opening a story does not move it, and stories you have not played yet are left out.',
        tags: ['Library'],
      },
      {
        category: 'feature', title: 'Sort all your stories, both ways',
        detail: 'All stories is now one list, with and without a password. Sort it by last played, name, story size in tokens, tokens used, turns or date created. Each card shows when it was played and how big it is. The numbers of protected stories stay on this device.',
        tags: ['Library'],
      },
      {
        category: 'improvement', title: 'Lighter saves with a large library',
        detail: 'Saving a story used to read every story on the device again, twice. Now only its own entry is updated.',
        tags: ['Library', 'Performance'],
      },
      {
        category: 'feature', title: 'OpenCode, with its Go subscription or pay as you go',
        detail: 'Settings → Connection → Provider. One key works for both plans. You see real prices for every model, what each reply cost and how much of the subscription limits is used. OpenCode designed Go for coding agents and may limit other uses; the app says so before you use it.',
        tags: ['OpenCode', 'Cost'],
      },
      {
        category: 'improvement', title: 'Change service without touching your stories',
        detail: 'While OpenCode is connected, models, providers and reasoning chosen elsewhere step aside and your default model does the work. Every story gets its own choices back when you switch back. Each service also remembers its default model, so you can change when a Go limit is reached.',
        tags: ['OpenCode'],
      },
      {
        category: 'improvement', title: 'One step less when choosing a model',
        detail: 'Services without a choice of provider no longer show a second page with a single option.',
        tags: ['Models'],
      },
    ],
  },
  {
    version: '0.19.0',
    headline: 'Functions that work in real play',
    summary: 'The narrator edits sheets reliably, faster and with clear feedback. Tested by playing a long RPG story with a real thinking model.',
    status: 'released',
    highlights: [
      'One bad row no longer cancels the rest, and the narrator can correct it',
      'The narrator keeps its reasoning after a function call on NanoGPT',
      'Retry+ saves sheet changes again instead of losing them',
      'Sheet AI, Reconcile and chapters work with slow thinking models',
    ],
    items: [
      {
        category: 'fix', title: 'Sheet edits are saved row by row',
        detail: 'A locked, ambiguous or misspelled row used to cancel the whole batch, and only one batch was allowed. Each row is now saved on its own. The narrator gets the exact reason and the current value, and corrects it as often as it needs.',
        tags: ['Sheets', 'Narrator Tools'],
      },
      {
        category: 'improvement', title: 'Three clear functions instead of one crowded one',
        detail: 'update_sheets edits rows, create_character_sheet starts a record and read_character_sheet looks at someone off scene. In our tests the narrator now calls before writing instead of planning a change and forgetting it.',
        tags: ['Sheets', 'Narrator Tools'],
      },
      {
        category: 'fix', title: 'No more thinking everything twice',
        detail: 'NanoGPT ignores the field in which the app returned the reasoning after a function call, so the model planned the scene again from zero. It now receives it. In a test fight, the second request went from about four minutes to between 33 and 89 seconds.',
        tags: ['NanoGPT', 'Cost'],
      },
      {
        category: 'fix', title: 'Retry+ no longer loses sheet changes',
        detail: 'Rewriting a reply undid its sheet and LIVE changes without telling the narrator. It now knows which ones, saves again those that still happen, and keeps the dice and who is in the scene.',
        tags: ['Retry+', 'Sheets'],
      },
      {
        category: 'fix', title: 'Good replies are not discarded as repeated text',
        detail: 'Quoting the same sheet row several times while thinking looked like a stuck model, so a paid reply was thrown away. Only real loops are stopped now.',
        tags: ['Reliability'],
      },
      {
        category: 'fix', title: 'Background work survives slow models',
        detail: 'Sheet AI, Reconcile, chapter summaries and the image picker waited in silence until the connection was cut. They now stream, and Sheet AI waits up to five minutes. Reconcile keeps the parts already read if one fails.',
        tags: ['Sheets', 'Memory', 'Visuals'],
      },
      {
        category: 'fix', title: 'Keys with a spending limit work until the limit',
        detail: 'Without an output limit, the provider reserved the price of the longest possible answer and refused requests with money left. The app now asks for less, and explains the limit in plain words when it does not fit.',
        tags: ['NanoGPT', 'Cost'],
      },
      {
        category: 'improvement', title: 'Characters in the scene keep their voice',
        detail: 'Someone present keeps their profile in context even if nobody says their name. Scene lists with loose formatting are understood, and the narrator is reminded of its notes after using functions.',
        tags: ['Dynamic Cast', 'Notes'],
      },
      {
        category: 'improvement', title: 'Update a story without losing your edits',
        detail: 'When the app cannot tell your edits from the old template, it asks what to keep: writing, characters, rules, Codex, settings or images. Renamed characters and entries are recognized.',
        tags: ['Import', 'Authoring'],
      },
      {
        category: 'fix', title: 'One lost image no longer blocks syncing',
        detail: 'A story without a password never reached the server if a single image was missing on the device. The story and its other images are now sent, and it can still be exported.',
        tags: ['Sync'],
      },
      {
        category: 'improvement', title: 'Cards and results that are easy to read',
        detail: 'Combat values written in one line appear as rows with their bars, and loot is listed item by item. Mechanical outcomes shows each change before and after, and why something was not saved.',
        tags: ['Menus', 'Reader'],
      },
    ],
  },
  {
    version: '0.18.1',
    headline: 'Direct sheet edits and scene presence',
    summary: 'Choose who updates your sheets and keep the right NPCs in context, even when they stay silent.',
    status: 'released',
    highlights: [
      'Edit several characters in one batch without a separate Sheet AI request',
      'Track who is present independently of mentions and profile lookups',
      'Compare the scene cast, sheets sent and sheets edited in Inspect request',
    ],
    items: [
      {
        category: 'feature', title: 'Let the narrator edit sheets directly',
        detail: 'In Systems → Character sheets, choose Narrator edits sheets directly. A tool-capable narrator sends confirmed changes in one batch before writing. An edit adds one narrator request, not a Sheet AI request. The separate “When the narrator calls Sheet AI” option sends only the affected sheets to the auxiliary model.',
        tags: ['Sheets', 'Narrator Tools'],
      },
      {
        category: 'improvement', title: 'See the final values before narration',
        detail: 'Both tools return the changed visible rows while keeping the rest of the conversation intact. Enable Create sheets for other characters to let the narrator start records for recurring NPCs in the same batch. Stopping before the reply finishes discards staged changes.',
        tags: ['Sheets', 'Continuity'],
      },
      {
        category: 'fix', title: 'Keep silent NPCs in the scene, not the author of a letter',
        detail: 'With Narrator’s notes on, Auto follows the last valid scene cast. A new face needs no profile or sheet. With notes off or before the first report, Auto still uses mentions. Overview → Inspect request shows missing or invalid reports. Undo and switching alternatives restore the corresponding cast and sheet changes.',
        tags: ['Sheets', 'Notes', 'Inspector'],
      },
    ],
  },
  {
    version: '0.18.0',
    headline: 'Structured sheets, Narrator Tools and story updates',
    summary: 'Track gameplay by field, recover missed changes and install a revised story without losing your place.',
    status: 'released',
    highlights: [
      'Stats, inventory and abilities with separate skills, spells and special actions',
      'Review missed changes across the whole playthrough with Reconcile',
      'Optional dice, Codex and Sheet AI calls before narration',
      'Update an open story from a JSON or ZIP package',
    ],
    items: [
      {
        category: 'feature', title: 'Edit one field at a time',
        detail: 'Open a character sheet and choose Edit sheet. Set a gauge maximum, an item quantity, a spell rank or an action cost without rewriting the rest. Old notes and unsupported lines stay under Unfiled text and no longer enter sheet prompts. Authors can use sheetRecords in v3 packages.',
        tags: ['Sheets', 'Authoring'],
      },
      {
        category: 'feature', title: 'Catch up on missed events',
        detail: 'Systems → Character sheets → Reconcile compares current records with the opening and every selected reply, even inside earlier chapters. Check the request count before starting, compare the changed rows and apply or discard the proposal. Undo corrections under Changes.',
        tags: ['Sheets', 'Continuity'],
      },
      {
        category: 'feature', title: 'Resolve checks and look up lore before writing',
        detail: 'Enable Narrator Tools under Packs for dice and Codex calls. Add a Call when cue for on-demand lore, or combine Pinned and LIVE for an editable ledger. Separately, choose When the narrator calls Sheet AI instead of scheduled updates. These options need a tool-capable narrator and can add paid requests.',
        tags: ['Narrator Tools', 'Codex'],
      },
      {
        category: 'feature', title: 'Install a new edition without restarting',
        detail: 'Overview → Update from package previews a story JSON or ZIP. Your turns, alternatives, chapters and protection stay in place. When a previous edition is known, the comparison protects local edits and played sheet values.',
        tags: ['Story packages'],
      },
      {
        category: 'improvement', title: 'See the calls behind each reply',
        detail: 'Inspect request now points directly to Telemetry. Usage details separates the narrator and Sheet AI. Within a turn, tool results and available reasoning are passed back without rebuilding the original prompt. Mixed prose and calls are rejected.',
        tags: ['Telemetry', 'Cache'],
      },
      {
        category: 'fix', title: 'World-only Continue no longer requests protagonist actions',
        detail: 'The default Continue request follows Writing → Chat settings → Continue behavior. Your custom Continue text is never replaced.',
        tags: ['Play style'],
      },
    ],
  },
  {
    version: '0.17.1',
    headline: 'Open, editable prompt disclosures on every Play style control',
    summary:
      'No more guessing what a slider sends. Every Play style slider, selector and switch now shows its exact injected prompt open and editable right below the control, with per-option overrides and one-click reset.',
    status: 'released',
    highlights: [
      'Open, collapsible Prompt sent editor with live token count under Narrative framing, Anti-Slop, Prose clarity, Narrative flavor, World friction, Tonal stability and all 5 Craft & reasoning switches',
      'Edits save per individual option (play.stylePrompts, v3) so sliding to another level shows that level’s own prompt without conflicts',
      'Works per story, in global Settings → Play Style, and in v3 story packages with one-click Reset to default',
    ],
    items: [
      {
        category: 'improvement',
        title: 'Inspect and edit the exact prompt behind every slider and switch',
        detail:
          'Every slider, selector and switch in Play style → Fine-tune displays an open, collapsible Prompt sent box showing the exact built-in instruction and estimated token count for the active step. Edit any level directly to customize it, or click Reset to default to restore the built-in wording.',
        tags: ['Play Style', 'Prompts'],
      },
      {
        category: 'feature',
        title: 'Per-option play.stylePrompts overrides in stories, Settings and v3 packages',
        detail:
          'Overrides are keyed per option (for example prose:0 or friction:2) and supported in story saves, global default play styles and v3 story packages, documented in SKILL.md and validated by story.schema.json.',
        tags: ['Authoring', 'Play Style'],
      },
    ],
  },
  {
    version: '0.17.0',
    headline: 'World friction, reasoning discipline, Core memories & Fate d20',
    summary:
      'Brings the strongest modular techniques from top community presets natively into SillyNexus—friction, anti-overthinking, compact core, pre-prose planning, self-repairing replies, Core memories, local Fate d20 rolls and Scene pivots—with zero cache breakage.',
    status: 'released',
    highlights: [
      'World friction slider (Forgiving to Harsh), Tonal stability (anti-melodrama) and Earned romance / Profiles-as-floor switches',
      'Concise reasoning, Minimal turn reminder, Compact system core (~290 tokens, saving ~790 cached tokens), native non-English idiom rules and Top-P / Min-P samplers',
      'Pre-prose <plan> option in Notes, automatic self-repair of unclosed reply tags, pinned Core memories and secrets/texture-aware chapter summaries',
      'Local RNG Fate d20 rolls, zero-LLM Plot nudge in /, and Scene pivots tab inside Impersonate',
    ],
    items: [
      {
        category: 'feature',
        title: 'World friction, tonal stability & craft switches',
        detail:
          'Under Play style → Fine-tune, set World friction (0–3), Tonal stability (Adaptive, Lighthearted anti-melodrama, Steady tension), Earned romance & conditional intimacy, and Profiles as a starting floor. Non-English stories automatically request native idioms and dialogue punctuation.',
        tags: ['Play Style', 'Narration'],
      },
      {
        category: 'feature',
        title: 'Reasoning discipline, Compact core & sampler hygiene',
        detail:
          'Enable Concise reasoning (keeps thinking bulleted and forbids drafting prose inside reasoning), Minimal turn reminder, or Compact system core (~290 tokens for untouched default System prompts). Configure optional Top-P and Min-P globally or per story, with Min-P automatically omitted on strict OpenAI endpoints.',
        tags: ['Reasoning', 'Samplers'],
      },
      {
        category: 'feature',
        title: 'Pre-prose <plan>, self-repairing markup & Core memories',
        detail:
          'Switch Director planning placement to Before & after (<plan> + <notes>) so low-reasoning models plan each beat in a hidden block stripped from history. Replies self-repair unclosed <plan>, <notes>, <hidden> and <t> tags before saving. Pin up to 16 permanent Core memories in Memory, and upgraded chapter summary defaults keep who knows which secrets and relationship texture.',
        tags: ['Memory', 'Notes'],
      },
      {
        category: 'feature',
        title: 'Local Fate d20 rolls, Plot nudge & Scene pivots',
        detail:
          'Arm a cache-safe local d20 Fate roll from / commands (or toggle the Fate d20 button in Chat settings) to decide risky actions without LLM-hallucinated luck. Trigger a zero-LLM Plot nudge from /, or switch Impersonate to the Scene pivots tab for 3 bracketed world-steering directions.',
        tags: ['Composer', 'Impersonate'],
      },
    ],
  },
  {
    version: '0.16.1',
    headline: 'Authoring guide and importer alignment with runtime limits',
    summary:
      'Aligns SKILL.md, story.schema.json and package import warnings with SillyNexus’s exact runtime caps, sheet parser limits and {{user}} expansion scope.',
    status: 'released',
    highlights: [
      'Non-blocking import warnings for menu descriptions over 120 chars, sheet lines over 300 chars and section rules over 40 chars',
      'Documented every silent runtime cap (Codex 6/turn, <notes> 2,000 chars, Sheet AI WORLD/PROFILES/batch caps, Character Library 280-char preview)',
      'Clarified auto-appended Sheet AI format rules in prompts.sheetUpdate and exact {{user}} expansion scope',
    ],
    items: [
      {
        category: 'improvement',
        title: 'Warn on truncated menu descriptions and uneditable sheet lines at import',
        detail:
          'Importing a story package now warns when play.menus.uses[*] or play.menus.custom[].use exceeds 120 characters, when an AI-updated cast[].sheet has a line over 300 characters, or when a sheetOptions section rule exceeds 40 characters—without breaking compatibility with earlier packages.',
        tags: ['Authoring', 'Importer'],
      },
      {
        category: 'improvement',
        title: 'Complete runtime-cap and {{user}} documentation in SKILL.md',
        detail:
          'Updated public/story-authoring/SKILL.md and story.schema.json so external AIs know every exact runtime cap (6 Codex triggers/turn, 2,000-char notes, 8,000-char Sheet AI WORLD, 5 × 1,200-char PROFILES, 280-char Character Library summary preview), Heading:/Label:/line limits in text sheets, not to repeat auto-appended prompts.sheetUpdate formatting, and that {{user}} expands only in Codex entries and authored openings.',
        tags: ['Authoring', 'Docs'],
      },
    ],
  },
  {
    version: '0.16.0',
    headline: 'Narrative framing, Anti-Slop slider and prose clarity',
    summary:
      'Control how the narrator frames your fiction, how strongly clichés are suppressed, and how simple or literary the prose reads—with real public-domain previews and zero extra API calls.',
    status: 'released',
    highlights: [
      'Narrative framing selector defaulting to Uncensored collaborative fiction (plus World simulation, Serialized novel, Classic roleplay and Unframed)',
      '4-step Anti-Slop slider (Off, Light positive craft, Balanced default, Strict) with transparent Custom prompts override',
      'Prose clarity slider (Easy & plain to Literary) and Narrative flavor selector, each previewed with real public-domain literature excerpts',
      'Balanced default prompts that keep stakes and momentum high without assistant deference, saving ~133 tokens per turn',
    ],
    items: [
      {
        category: 'feature',
        title: 'Choose how the narrator frames the story',
        detail:
          'Under Play style → Fine-tune (globally or per story), pick Uncensored collaborative fiction, World simulation, Serialized novel, Classic roleplay or Unframed. Neutralized System and Narrative preferences defaults drop helpful-assistant and roleplay-bot phrasing while keeping stories gripping, consequential and alive. Novel and World simulation automatically add a short protagonist-control safeguard in own/player modes.',
        tags: ['Play Style', 'Narration'],
      },
      {
        category: 'feature',
        title: 'Tune cliché suppression with the Anti-Slop slider',
        detail:
          'Slide between Off (0 tokens), Light positive craft (no phrase blacklist, ideal for smaller/open models sensitive to negative lists), Balanced (new default, cutting cliché-list tokens in half) and Strict (the full list). Editing Custom prompts → Writing to avoid overrides the slider cleanly, with a one-click Use slider button to hand control back.',
        tags: ['Play Style', 'Prompts'],
      },
      {
        category: 'feature',
        title: 'Dial vocabulary simplicity and narrative flavor independently',
        detail:
          'Use the Prose clarity & vocabulary slider (Easy & plain, Direct & grounded, Natural, Literary & vivid) together with Narrative flavor (Story-led, Expressive / Light Novel, Cinematic & punchy, Gritty & restrained). Every option displays a verbatim public-domain passage from Project Gutenberg so you can read the style before sending a turn. Easy & plain also keeps Impersonate suggestions simple and everyday.',
        tags: ['Play Style', 'Impersonate'],
      },
      {
        category: 'improvement',
        title: 'Story packages v3 and Story Architect support',
        detail:
          'Version 3 packages and Story Architect now support play.framing, play.antiSlop, play.prose and play.flavor, documented in SKILL.md and validated by story.schema.json. Existing stories keep edited prompts untouched; only unchanged defaults upgrade automatically.',
        tags: ['Authoring', 'Story Architect'],
      },
    ],
  },
  {
    version: '0.15.1',
    headline: 'Menu templates and sheet updates',
    summary:
      'Keep the scene and the edits that make sense. A formatting mistake in a menu or sheet update does not rewrite the narration.',
    status: 'released',
    highlights: [
      'Short examples for the menu templates you enable',
      'Valid sheet changes survive an unreadable line',
      'Updated totals keep your sheet layout, item tags and notes',
    ],
    items: [
      {
        category: 'improvement',
        title: 'Give the narrator the right card format',
        detail:
          'Choose templates in Story settings → Systems → Menus. A custom card uses its own name and inherits the layout you choose. Sheet AI receives the definitions for cards in the passage, not the entire catalogue. This adds no model calls.',
        tags: ['Menus', 'Narration'],
      },
      {
        category: 'fix',
        title: 'Keep valid edits without repeating them',
        detail:
          'If a reply includes a valid inventory change and an unreadable health value, the inventory change still applies. If no changes can be read, Try again requests a sheet update only.',
        tags: ['Sheet AI', 'Reader'],
      },
      {
        category: 'fix',
        title: 'Preserve the details around a value',
        detail:
          'Updating HP from 8/10 to 6 keeps the maximum: 6/10. Sheet AI respects hidden fields and locked sections. Edits and undo keep the original headings and spacing, including when you edit another line by hand.',
        tags: ['Sheets', 'Undo'],
      },
    ],
  },
  {
    version: '0.15.0',
    headline: 'Dynamic Cast and story packages v3',
    summary:
      'Give supporting characters more depth without sending every biography on every turn. New stories start with Dynamic Cast on. To try it in an existing story, open Story settings → Packs.',
    status: 'released',
    highlights: [
      'A short roster with voice, motives and dialogue examples available on demand',
      'Field rules for character profiles, sheet sections and individual lines',
      'A preview of which characters will reach the narrator and why',
      'Story packages with all nine packs and separate System and Storyteller edits',
    ],
    items: [
      {
        category: 'feature',
        title: 'Choose when a character’s details travel',
        detail:
          'In Protagonist & cast, open Context for the narrator. Keep a profile fixed, load it on a name, alias or keyword, keep it for a chapter, switch it manually or make it dormant. Details can stay with a turn or travel only while relevant. A new mention can bring a profile back after a summary.',
        tags: ['Dynamic Cast', 'Expansion Packs'],
      },
      {
        category: 'feature',
        title: 'Prepare a possible arrival without putting anyone on stage',
        detail:
          'Private notes can request profiles for the next reply without an extra model call. Choose up to five characters per turn or opt individual characters out. A plan does not mark anyone present, activate a sheet or discover Codex entries.',
        tags: ['Narrator notes', 'Dynamic Cast'],
      },
      {
        category: 'improvement',
        title: 'Send selected fields and current sheet values',
        detail:
          'Give a profile extra fields such as voice samples. Choose when each field, sheet section or individual line is sent. The newest message carries current sheet values. Reuse these settings in the Character Library and Create Storyline.',
        tags: ['Character Library', 'Sheets', 'Creator'],
      },
      {
        category: 'improvement',
        title: 'See why each profile was selected',
        detail:
          'Type a message and choose Overview → Inspect request → Character context. Compare fixed, historical, new and temporary details. Token and price estimates are separate from the usage your provider reports.',
        tags: ['Request inspector', 'Prompt cache'],
      },
      {
        category: 'feature',
        title: 'Create and review v3 story packages',
        detail:
          'Writing resources has an updated guide, schema and example for working with another AI. Configure all nine packs, local narrative rules and starting sheets. Review System and Storyteller prompts before importing without changing play style. The optional narrator guide explains active packs separately.',
        tags: ['Story packages', 'Story Architect', 'Writing'],
      },
      {
        category: 'improvement',
        title: 'Undo a reply’s sheet changes in one step',
        detail:
          'Choose Undo or Undo all below a reply, or open All sheets → Changes to undo a single line. If Sheet AI fails, Try again updates sheets without rewriting the narration.',
        tags: ['Reader', 'Sheet AI'],
      },
    ],
  },
  {
    version: '0.14.0',
    headline: 'A redesigned reader, library and story settings',
    summary:
      'Keep your character, the current scene and your next move in view. The new library and story settings put related actions together, and new branches keep the protection of the original story.',
    status: 'released',
    highlights: [
      'Full-height character sheet, aligned narration and input, and room for the complete illustration',
      'A cover library with Continue reading, title search and navigation within reach on phones',
      'Writing and Systems sections for story settings, with telemetry in Request inspector',
      'Protected story branches and a way to check older copies',
    ],
    items: [
      {
        category: 'improvement',
        title: 'Keep the character sheet beside the story',
        detail:
          'In Reader on wide screens, filter the left panel by stats, gear or skills. The narration, shortcuts and input share a column. The artwork fits alongside it without cropping. On smaller screens or in Theater, Character opens a drawer.',
        tags: ['Reader', 'Character Panel', 'Theater'],
      },
      {
        category: 'improvement',
        title: 'Resume a story from the library',
        detail:
          'Search by title or use Continue reading. The navigation sits on the left on desktop and along the bottom on phones. Create Storyline shows the premise and opening side by side when there is room.',
        tags: ['Library', 'Creator', 'Mobile'],
      },
      {
        category: 'improvement',
        title: 'Separate writing choices from game systems',
        detail:
          'Writing groups play style, global policy, prompts and chat settings. Systems groups character sheets and menus. Choose Overview → Inspect request to see spending, telemetry and message logs, even when the header meter is hidden.',
        tags: ['Story Settings', 'Request inspector'],
      },
      {
        category: 'fix',
        title: 'Keep the last line and the reveal button in reach',
        detail:
          'Show full reply stays still while text appears. On phones, hold the picture button beside Send to see the scene. Auto-scroll follows changes in text size, keyboard height and orientation without pulling you away from earlier turns.',
        tags: ['Reader', 'Mobile', 'Composer'],
      },
      {
        category: 'fix',
        title: 'Keep sheet and menu switches in sync',
        detail:
          'Systems and Packs now reflect the same choices. In manual mode, write a sheet at any time or wait for a reply before asking Sheet AI to update it.',
        tags: ['Sheets', 'Menus', 'Expansion Packs'],
      },
      {
        category: 'fix',
        title: 'Keep keyboard focus in the active panel',
        detail:
          'Tab and Shift+Tab skip controls inside collapsed sections. Switching tabs keeps focus on the chosen tab while content loads. Escape returns from Quick commands to its button.',
        tags: ['Accessibility', 'Keyboard'],
      },
      {
        category: 'security',
        title: 'Protect branches of encrypted stories',
        detail:
          'A new branch needs its own password or stays linked to the unlocked Master Vault. Existing copies are unchanged. If an older branch says Ready · No password, open Library → More and choose Encrypt with password… or Encrypt into Master Vault.',
        tags: ['Branching', 'Master Vault'],
      },
    ],
  },
  {
    version: '0.13.0',
    headline: 'Per-story Expansion Packs, Codex v2 overhaul, sheer immersive reader & audit integrity hardening',
    summary:
      'Introduces modular per-story Expansion Packs with one-click presets, a major Codex v2 overhaul (negative keywords, one-shot events, unlockables, hidden GM notes, spoilers and Player view), a sheer immersive reader with Hold-to-Peek Scene, Clear-stage-on-generate, transparent Reasoning, Reading Colors and Usage Details modal, plus comprehensive P0/P1 sync, sheet, swipe, cache and accessibility fixes.',
    status: 'released',
    highlights: [
      '8 per-story Expansion Packs with live token/call estimates, 4 one-click presets and zero data loss when disabled',
      'Codex v2: negative keywords, Read once, Unlockable (???), Hidden (AI only), Spoiler shield, {{user}}, category tabs, Player view & built-in guide',
      'Sheer translucent narration backdrop, Hold-to-Peek Scene button, Clear stage while generating, transparent Reasoning tabs, Reading Colors presets & Usage Details modal',
      'Zero-inference RP controls: World-only Continue, Temporary scene direction and Branch story from here',
      'Audit hardening (F01–F25): durable local sync pending revisions, 8s Sheet AI deadlock fix, 3-way review merge, focus trap on mobile CharacterPanel & cache read aliases',
    ],
    items: [
      {
        category: 'feature',
        title: 'Per-story Expansion Packs & one-click story presets',
        detail:
          'Toggle Memory, Codex, Character Sheets, Game Menus, Visual Scene/Media Picker, Director Notes, Local Functions and Impersonate independently per story in Story Settings → Packs and Storyline Creator → Advanced. Disabled packs cost 0 prompt tokens and 0 extra calls while preserving saved data.',
        tags: ['Expansion Packs', 'Story Settings', 'Creator'],
      },
      {
        category: 'feature',
        title: 'Codex v2 with advanced triggers, visibility flags & Player view',
        detail:
          'Added negative keywords, one-shot Read once entries, Unlockable (???) discoveries, Hidden AI-only GM notes, Spoiler shields, locked-row teaser hints, {{user}} resolution, achievement category, category filter tabs, per-entry token badges, Player/Author view toggle and a built-in guide.',
        tags: ['Codex', 'Lorebook'],
      },
      {
        category: 'feature',
        title: 'Sheer immersive reader, Hold-to-Peek Scene, Clear Stage, Reading Colors & Usage Details',
        detail:
          'Made the narration veil sheer and customizable (Narration backdrop tint), added a bottom-right Hold-to-Peek Scene button to hide UI while pressed, added Clear stage while generating, made Reasoning tabs transparent, added Reading Colors presets with live preview in UI / UX, and added a multi-call Usage Details modal on turns.',
        tags: ['UI / UX', 'Reader', 'Theater'],
      },
      {
        category: 'feature',
        title: 'Independent Continue behavior, Temporary Scene Direction & zero-inference Branching',
        detail:
          'Added World & NPCs only Continue mode, volatile Temporary Scene Direction (Next reply only or Until cleared) from the composer quick menu, and Branch story from here in turn actions at zero inference cost.',
        tags: ['Roleplay', 'Composer', 'Branching'],
      },
      {
        category: 'fix',
        title: 'P0/P1 integrity, Sheet AI, swipe, cache & accessibility hardening (F01–F25)',
        detail:
          'Added durable pending sync tracking against 503 + remote overwrite/tombstone loss (F01), removed the 8s Sheet AI send deadlock (F02), reconciled review proposals 3-way without premature history logs (F03), fixed parenthetical stat diffs and locked duplicate inventory actions (F04–F05), fixed Extend/Swipe Sheet AI & lore tracking (F07–F08), retained newest history logs & protagonist (F09), validated chapter content on Part freeze (F12), fixed Sheet AI accounting & DeepSeek/NanoGPT cache aliases (F13/F17/F25), added shared modal focus trapping on mobile CharacterPanel (F15), and fixed {{user}} openings, notes-only history leaks and partial Part errors (F20–F22).',
        tags: ['Integrity', 'Sync', 'Sheets', 'Accessibility'],
      },
    ],
  },
  {
    version: '0.12.1',
    headline: 'Reasoning token counter & parenthetical stat support',
    summary:
      'Displays token count instead of word count in the Reasoning disclosure across narrator turns and Story Architect, and ensures space-separated attributes with parenthetical modifiers (like "Strength 12 (+1 melee)") render with working +/- steppers in the Character Panel.',
    status: 'released',
    highlights: [
      'Reasoning tab now shows exact provider-reported reasoning tokens (or ~estimate while streaming) instead of word count',
      'Story Architect thinking/reasoning disclosures also track and display token counts',
      'Space-separated stats with parenthetical modifiers (e.g. "Strength 12 (+1 melee)") now parse cleanly in the Character Panel',
    ],
    items: [
      {
        category: 'improvement',
        title: 'Show tokens instead of words in Reasoning disclosures',
        detail:
          'Replaced the word counter in both the reader Reasoning tab (TurnView) and Story Architect thinking/reasoning disclosures with provider-reported reasoning tokens (falling back to ~estimate during live streaming or when a provider omits reasoning_tokens).',
        tags: ['Reader', 'Reasoning', 'Story Architect'],
      },
      {
        category: 'fix',
        title: 'Recognize parenthetical stat modifiers without colons in Character Panel',
        detail:
          'Updated line parsing so attributes written like "Strength 12 (+1 melee)" parse as structured stats instead of plain text, keeping their value aligned and enabling +/- point spending buttons.',
        tags: ['Character Panel', 'Sheets'],
      },
    ],
  },
  {
    version: '0.12.0',
    headline: 'Full-codebase audit hardening, prompt-cache diagnostics, streaming bundle export & UI performance',
    summary:
      'Addresses findings from a 100% line-by-line audit across persistence, narrative engine, prompt caching, server security, authoring schemas, and UI rendering — plus streaming encrypted bundle exports and a 25-turn soak/contract test suite.',
    status: 'released',
    highlights: [
      'Master Vault conflict-backup recovery UI, key rotation with new recovery key, and removal of unsafe offline keyring auto-pruning',
      'Separated Last exchange vs Last background exchange in Inspector, narration-only cache ratio, and OpenRouter/OpenAI cache affinity keys',
      'Unified fail-closed SSRF/DNS-pinning guard (netGuard), Windows atomic writes with retry, and hardened MCP / web-browser egress',
      'O(1) streaming performance via memoized TurnView/Markdown and idle-free Narration reveal, plus streaming Blob vault bundle exports',
    ],
    items: [
      {
        category: 'security',
        title: 'Unified fail-closed SSRF guard, DNS pinning & MCP/browser hardening',
        detail:
          'Added server/netGuard.ts with strict IPv4/IPv6 CIDR validation (blocking loopback, ULA, NAT64, 6to4, Teredo without false-blocking public domains like ffmpeg.org), pinned socket DNS lookups, CRLF-safe MCP header filtering, own-port SSRF blocks, and Playwright WebSocket/ServiceWorker/quota caps.',
        tags: ['Security', 'Server', 'MCP'],
      },
      {
        category: 'fix',
        title: 'Master Vault conflict recovery, safe keyring lifecycle & 412 Character Library merge',
        detail:
          'Removed blind offline keyring auto-pruning in StoriesPanel, added conflict-backup recovery dialogs in MasterVaultPanel, rotated data/recovery keys on Master Vault password change, serialized cross-tab writes, decoupled IndexedDB autosave from background uploads, and added 412 decrypt-and-merge sync to Character Library.',
        tags: ['Vault', 'Master Vault', 'Sync'],
      },
      {
        category: 'improvement',
        title: 'Clearer prompt-cache diagnostics & sticky provider cache affinity',
        detail:
          'Separated silent background calls (Sheet AI and chapter summaries) into Last background exchange in the Request Inspector with accurate purpose labels, excluded Media Picker rounds from narration cache ratios, and added session_id (OpenRouter) / prompt_cache_key (OpenAI) affinity keys.',
        tags: ['Prompt Cache', 'Inspector'],
      },
      {
        category: 'fix',
        title: 'Sheet AI, Protagonist Panel & multi-level chapter precision fixes',
        detail:
          'Fixed Inventory stacking so item descriptions containing numbers (like "restores 25 HP") are never mutated, anchored stat point spenders against parenthetical bonuses, enforced locked equipment slots, preserved user sheet deletions/metadata in mergeManualEdits, stripped hidden <notes> from verbatim memory ranges, and compacted 5-chapter Arcs mid-batch.',
        tags: ['Sheets', 'Memory', 'Engine'],
      },
      {
        category: 'fix',
        title: 'Authoring schema parity, Story Architect, ZIP64 & Model Browser fixes',
        detail:
          'Aligned story.schema.json + storyValidator.generated.js with modern and legacy play.menus and play.sheets.every (2–5), fixed Story Studio sheetsEnabled/language propagation, Story Architect customMechanics schema and tool-history closure, accent-insensitive lorebook matching, fenced code blocks in Markdown, and parameter-size preservation (0.5b/1.5b) in Model Browser grouping.',
        tags: ['Authoring', 'Story Architect', 'Models'],
      },
      {
        category: 'improvement',
        title: 'O(1) token streaming performance, streaming bundle exports & soak CI tests',
        detail:
          'Memoized TurnView and Markdown with stable action references so historical turns never re-render while streaming, removed idle 60 Hz reveal ticks, added chunked Blob vault exports (serializeBundleBlob), hardened async unmount/abort guards across 23 UI panels, deleted unused DiceRoller.tsx, and added a 25-turn soak + schema-contract test suite.',
        tags: ['Performance', 'UI / UX', 'Testing'],
      },
    ],
  },
  {
    version: '0.11.3',
    headline: '36 MB Vault v2 story limit, snapshot bloat elimination & compact save-error banner',
    summary:
      'Raises encrypted Vault v2 story capacity 9× (from 4 MB to 36 MB plaintext / 50 MB envelope), stops large codex and cast entries from multiplying across undo snapshots and retries, and replaces the oversized save-error banner with a compact dismissible bar with direct Retry.',
    status: 'released',
    highlights: [
      'Vault v2 story text limit raised from 4 MB → 36 MB (matching the server\'s 50 MB ceiling)',
      'Snapshots omit unchanged codex entries and prune non-latest swipe/sheet caches (~70–88% smaller saves on large stories)',
      'Compact save-error banner with direct Retry save and Hide (✕) controls on desktop and mobile',
    ],
    items: [
      {
        category: 'fix',
        title: 'Raised encrypted Vault v2 story ceiling from 4 MB to 36 MB',
        detail:
          'Removed the legacy Vault v1 4 MB text bottleneck on v2 vaults (where images already live in separate encrypted blobs). Encrypted stories now support up to 36 MB of story JSON inside the 50 MB v2 envelope, matching the server limit.',
        tags: ['Vault', 'Storage'],
      },
      {
        category: 'improvement',
        title: 'Eliminated per-turn codex & swipe snapshot bloat',
        detail:
          'Modern v0.11+ snapshots no longer clone unchanged codex lorebooks 20+ times across undo history or duplicate sheet lists across non-latest retries and Sheet AI updates. Older bloated saves shrink automatically on the next turn while always preserving at least the 5 newest undo/retry snapshots.',
        tags: ['Storage', 'Performance'],
      },
      {
        category: 'fix',
        title: 'Compact, dismissible save-error banner with direct Retry',
        detail:
          'Tightened the save-error banner layout (especially on phones) and added Retry save and Hide (✕) buttons so a save error never traps the viewport.',
        tags: ['UI / UX', 'Mobile'],
      },
    ],
  },
  {
    version: '0.11.2',
    headline: 'Character Panel & menu redesign, Impersonate, protagonist reconciliation, unlimited sheets & model browser cleanup',
    summary:
      'Overhauls the Character Panel, Sheets viewer, mobile left sidebar, and 17 game menus; adds the 3-option Impersonate composer menu, per-story protagonist import reconciliation, unlimited sheet length, editable memory reserve with realistic compression budgets, cleaner model version collapsing, and Master Vault ghost cleanup.',
    status: 'released',
    highlights: [
      'Redesigned .cp-* Character Panel, mobile left sidebar (no floating phone HUD), readable Sheets viewer & 17 distinct game menus',
      'Impersonate button with 3 editable protagonist suggestions using a compact dedicated prompt (last 3 turns only)',
      'Protagonist conflict reconciliation on import (keeps replaced story details in per-story Notes without touching your saved protagonist)',
      'Removed the 8,000-char sheet limit, added editable verbatim reserve & realistic chapter word budgets, hid older model subversions behind a toggle, and fixed Master Vault ghost counts',
    ],
    items: [
      {
        category: 'fix',
        title: 'Redesigned Character Panel, Sheets viewer, mobile sidebar & 17 distinct game menus',
        detail:
          'Eliminated the CSS class collision with ProviderPicker via an isolated .cp-* namespace, fixed giant SVGs in SheetsPanel with explicit 16px icons and structured sections, moved mobile character stats into a smooth-scrolling left sidebar with section tabs (hiding the floating phone HUD), split consecutive game menus into distinct themed cards, and fixed Theater Mode and mobile All sheets overlay layering.',
        tags: ['UI / UX', 'Mobile', 'Menus', 'Sheets'],
      },
      {
        category: 'feature',
        title: 'Impersonate composer menu with 3 editable protagonist options',
        detail:
          'Click Impersonate beside Continue to stream 3 distinct protagonist action/dialogue directions using a dedicated high-craft prompt fed only the last 3 turns and protagonist/scene context (fast and low-cost, without adding a turn). Pick one to drop into the composer for editing, click New ideas to re-roll, or close to keep your draft intact.',
        tags: ['Composer', 'Cost & Cache'],
      },
      {
        category: 'feature',
        title: 'Protagonist conflict reconciliation when importing stories',
        detail:
          'When an imported story already defines a protagonist and you opt into your Saved protagonist, you can reconcile fields per story (with live Preview & customize), archive replaced story details in Notes only for that story, and keep the story sheet renamed with the old name as an alias while leaving your saved server protagonist untouched.',
        tags: ['Import', 'Protagonist'],
      },
      {
        category: 'improvement',
        title: 'Unlimited character sheet length & realistic memory compression',
        detail:
          'Removed the 8,000-character sheet cap across editors, presets, Story Studio/Creator, Story Architect, and story schema validation. Memory settings now expose an editable verbatim turn reserve (5–100, default 20), realistic compression budgets (300/700/1,500 words per 20 turns), and an optional custom word cap.',
        tags: ['Sheets', 'Memory'],
      },
      {
        category: 'improvement',
        title: 'Cleaner Model Browser hiding older subversions by default',
        detail:
          'Automatically collapses older dated snapshots and minor subversions inside the same model family (such as non-latest 4.1-flash/pro builds and older DeepSeek v3.x snapshots) while preserving distinct variants, favorites, and your selected model, with a one-click Show all versions toggle.',
        tags: ['Models'],
      },
      {
        category: 'fix',
        title: 'Master Vault ghost pruning & direct Home Library navigation',
        detail:
          'Master Vault now counts only existing linked stories in the library and safely prunes orphaned ghost keys once synced. The top-left back button now returns directly to the full Home Library without locking encrypted stories in RAM, and no-art stories center the reading column over a subtle ambient sky.',
        tags: ['Master Vault', 'Navigation'],
      },
    ],
  },
  {
    version: '0.11.1',
    headline: 'Unlimited scene sheets, full Sheet AI settings & 0%-cache cost pre-calculation',
    summary:
      'Removes the total character cap on loaded in-scene character sheets, adds full Sheet AI model/provider/temperature configuration, and shows a live next-call token and 0%-cache USD cost pre-calculation in Settings and the Inspector.',
    status: 'released',
    highlights: [
      'No 6,000-character cap on in-scene sheets (all matching sheets load in full)',
      'Full Sheet AI settings: model browser + direct model ID, provider routing, reasoning, temperature and output limit',
      'Live next-call token & USD cost pre-calculation at 0% prompt cache using live provider or model rates',
      'Ignores hidden narrator <notes> for scene sheet detection and stacks unnumbered + Item inventory additions',
    ],
    items: [
      {
        category: 'improvement',
        title: 'Unlimited in-scene character sheets & cleaner inventory stacking',
        detail:
          'Removed the 6,000-character non-protagonist scene cap and the 10-sheet Sheet AI prompt cap so every matching character sheet loads in full without truncation or omission. Scene detection now inspects only visible narration (ignoring hidden <notes>), and unnumbered "+ Item" additions stack onto existing inventory lines.',
        tags: ['Sheets', 'Inspector'],
      },
      {
        category: 'feature',
        title: 'Full Sheet AI configuration & live 0%-cache cost pre-calculation',
        detail:
          'Added direct Model ID input, "Use narration model" reset, editable temperature (default 0.2), and live provider/model pricing lookup for the Sheet AI. Both Story settings → Character sheets and the Inspector now show the next call\'s estimated tokens and USD cost baseline at 0% prompt cache (plus output-limit ceiling).',
        tags: ['Sheets', 'Cost & Cache'],
      },
    ],
  },
  {
    version: '0.11.0',
    headline: 'Game-style menus, free-text sheets, Protagonist Panel & multi-level memory',
    summary:
      'Brings 17 game-style system menus, free-text character sheets tracked by a cheap background Sheet AI (replacing narrator tool-calling/dice), an interactive Protagonist Side Panel, automatic multi-level chapter/Part memory with Open Threads and Codex suggestions, plus security, sync and performance hardening.',
    status: 'released',
    highlights: [
      '17 game-style system menus, 4 tones, and custom templates rendered inline in narration',
      'Free-text character sheets updated by a cheap background Sheet AI — 100% tool-free narration & full KV prompt caching',
      'Interactive Protagonist Side Panel: spend points, equip/unequip, mark to sell, drop items with Undo & pending pills',
      'Automatic or manual chapter summaries with 5-chapter Parts (Arcs), Open Threads and zero-extra-call Codex suggestions',
      'Server SSRF/quota/health hardening, faster passwordless sync with orphan GC, and sync conflict protection',
    ],
    items: [
      {
        category: 'feature',
        title: 'Game-style system menus & unified line grammar',
        detail:
          'Tagged blockquotes like > [status], > [quest], > [inventory], > [combat], > [shop], > [message], and 11 more render as RPG cards with color bars, rarity badges, checklists and icons. Supports 4 tone modifiers (warning, urgent, rare, success) and user-defined custom menu templates in Story Settings → Menus.',
        tags: ['Reader', 'Menus'],
      },
      {
        category: 'feature',
        title: 'Free-text character sheets & background Sheet AI',
        detail:
          'Narration stays a single tool-free request with 95%+ KV cache reuse. After each reply, a cheap background model updates free-text character sheets with ! lock protection, quantity/currency math, concurrent edit merging, mass-delete review guards, per-line Undo, and automatic conversion of legacy mechanics.',
        tags: ['Sheets', 'Cost & Cache'],
      },
      {
        category: 'feature',
        title: 'Interactive Protagonist Side Panel',
        detail:
          'Manage points, equipment, items to sell and drops directly from a collapsible left panel (drawer on tablet/Theater, full-screen on phone). Changes batch into undoable pills, reconcile automatically if the Sheet AI edits the base sheet, and flow into your next turn either narrated or already settled.',
        tags: ['Reader', 'Sheets'],
      },
      {
        category: 'feature',
        title: 'Multi-level memory: Parts (Arcs), Open Threads & Codex suggestions',
        detail:
          'Switch chapter summaries between Automatic and Manual. Every 10 loose chapters fold the oldest 5 into a Part (reversible via Split). Summaries also maintain numbered Open Threads and propose up to 3 unpinned keyword Codex entries per chapter at zero extra API requests.',
        tags: ['Memory', 'Codex'],
      },
      {
        category: 'security',
        title: 'Backend SSRF, health endpoint, quota & sync hardening',
        detail:
          'Fixed proxy-aware direct-local checks and added DNS private-IP SSRF checks on remote endpoints and HTTP MCP servers, minimized unauthenticated /api/health output, enforced Character Library media quotas, added mtime metadata caching and orphan media GC to plain stories, and fixed in-flight sync races and conflict handling.',
        tags: ['Security', 'Sync', 'Performance'],
      },
    ],
  },
  {
    version: '0.10.1',
    headline: 'Docker deployment and automated GHCR images',
    summary:
      'Pre-built multi-architecture Docker images are now published to GitHub Container Registry on every release, with single-volume persistence for stories and saved API keys.',
    status: 'released',
    highlights: [
      'Pre-built linux/amd64 and linux/arm64 images on ghcr.io/abisswrath/sillynexus',
      'Ready-to-use docker-compose.yml that pulls updates without building from source',
      'Single /data volume keeps stories, media, and Settings API keys (/data/.env.local)',
      'Non-root container, built-in /api/health check, and Docker-aware update notice',
    ],
    items: [
      {
        category: 'setup',
        title: 'Pre-built Docker images on every release',
        detail:
          'Multi-architecture images (linux/amd64 and linux/arm64) are built, smoke-tested, and published automatically to ghcr.io/abisswrath/sillynexus whenever a release is published. Linux and self-hosted setups can update with docker compose pull && docker compose up -d.',
        tags: ['Docker', 'Linux'],
      },
      {
        category: 'improvement',
        title: 'Persistent config & graceful shutdown for containers',
        detail:
          'Added SILLYNEXUS_ENV_FILE and SILLYNEXUS_TLS_DIR so API keys saved from Settings and optional LAN certificates live inside the mounted /data volume across container recreations. SIGTERM closes idle keep-alive sockets immediately for fast container stops.',
        tags: ['Docker', 'Server'],
      },
      {
        category: 'improvement',
        title: 'Docker-aware update guidance',
        detail:
          'When running inside the Docker image, Settings → Updates notifies you about new releases and shows the Docker update command instead of referencing the Windows launcher.',
        tags: ['Docker', 'Updates'],
      },
    ],
  },
  {
    version: '0.10.0',
    headline: 'Narrator\'s notes and a Retry+ that keeps the scene',
    summary:
      'The narrator can keep a short private plan between replies, Retry+ rewrites the scene you are looking at instead of starting over, and your message and the reply each have their own menu.',
    status: 'released',
    highlights: [
      'Narrator\'s notes: a private plan after each reply, hidden while you read',
      'Retry+ gets the reply on screen and changes only what you ask for',
      'One Retry button: plain with the box empty, Retry+ with text in it',
      'Edit, retry and delete your message and the reply separately',
    ],
    items: [
      {
        category: 'feature',
        title: 'Narrator\'s notes',
        detail:
          'After each reply the narrator can leave itself a few lines: where the story is heading, what people want and what is still open. Only the newest notes go back, the plan follows what you do, and characters do not know it. Edit a reply to read or change them. On in new stories; in existing ones turn them on in Settings → Chat settings. Replies get about 100 words longer, which you pay for.',
        tags: ['Story', 'Prompts'],
      },
      {
        category: 'improvement',
        title: 'Retry+ rewrites the same scene',
        detail:
          'The narrator now gets your last message, the reply on screen and your guidance, and changes only what you ask for. Before, it got the guidance alone and started over. In the composer it is the Retry button with text in the box; the text stays if the request fails or you stop it.',
        tags: ['Story'],
      },
      {
        category: 'improvement',
        title: 'Your message and the reply have their own menus',
        detail:
          'Edit, retry and delete each one on its own: for example, edit what you wrote and retry to get a reply for the new text. Erase removes the reply first and your message next.',
        tags: ['Reader'],
      },
      {
        category: 'fix',
        title: 'Scrolling stays where you leave it',
        detail:
          'The animation that follows a new reply never quite finished, so it could pull the text back down afterwards and kept working in the background. It now ends.',
        tags: ['Reader'],
      },
    ],
  },
  {
    version: '0.9.0',
    headline: 'App global policy and your own reply length',
    summary:
      'One encrypted text of your own that any story can carry, two new ways to choose how long replies are, and a system prompt without its three contradictions.',
    status: 'released',
    highlights: [
      'App global policy: write it once, attach it to any story, new or existing',
      'Sent exactly as written at the very end of the system message',
      'AI decides: the model fits each reply to the moment',
      'Own range: type the paragraphs you want, such as 3-6 or 2-8',
    ],
    items: [
      {
        category: 'feature',
        title: 'App global policy',
        detail:
          'One text of your own, encrypted with its own password in Library → Writing resources. Attach it when you create or import a story, or later in its settings. It replaces the Extra storyteller prompt; text saved there opens with the same password. Stories without it send nothing extra. In a story without a password the attached copy is readable, and the app says so first.',
        tags: ['Prompts', 'Encryption'],
      },
      {
        category: 'improvement',
        title: 'Policy edits reach your stories',
        detail:
          'A story with the policy takes your changes the next time you play it with the policy unlocked, and keeps playing with the version it has otherwise. The inspector and the logs show only its length, and readable exports leave it out.',
        tags: ['Prompts'],
      },
      {
        category: 'feature',
        title: 'AI decides and Own range for narration length',
        detail:
          'AI decides lets the model fit each reply to what is happening. Own range takes the paragraphs you type, such as 3-6, 2-8 or a single number. Both are available wherever a play style is chosen, and story packages accept them.',
        tags: ['Play Style'],
      },
      {
        category: 'fix',
        title: 'Clearer system prompt',
        detail:
          'It no longer asks about a mode tag that does not exist, allows OOC answers where it forbade anything outside the story, and allows the blockquotes of System notices where it forbade all Markdown. Stories with the unedited earlier prompt get the new one; edited prompts stay as they are.',
        tags: ['Prompts'],
      },
    ],
  },
  {
    version: '0.8.1',
    headline: 'Sync, vault, mechanics, Story Architect & UI hardening',
    summary:
      'Comprehensive audit and end-to-end verification pass hardening passwordless server sync, encrypted ↔ passwordless migrations, Custom Functions persistence, Story Architect batch schemas, nested modal handling, and everyday UX details.',
    status: 'released',
    highlights: [
      'Direct-local admin separation on passwordless servers + delete-tombstone 409 anti-resurrection',
      'Verified media completeness before Encrypted ↔ Passwordless migration & Master Vault conflict backups',
      'Custom Function receipts survive reloads, NPC renames keep character tables linked, and dice=off enforced',
      'Explicit Story Architect customMechanics schemas, storeId alias remapping & Reasoning: off support',
      'Nested modal focus/submit isolation, clean bookplate monograms & auto-closing Edit last input',
    ],
    items: [
      {
        category: 'security',
        title: 'Direct-local admin separation & server storage hardening',
        detail:
          'When running without a server login passphrase (SILLYNEXUS_NO_AUTH=on), host-level admin endpoints (/api/remote, /api/server-key, /api/update) now require direct localhost access instead of allowing proxied remote clients. Added IPv6 [::1] Host/Origin matching, symlink rejection on plain media storage, total media quotas, delete-tombstone 409 guards, and a 10-minute grace window on Character Library blob GC.',
        tags: ['Server', 'Security', 'Sync'],
      },
      {
        category: 'fix',
        title: 'Reliable multi-device plain sync & verified vault migrations',
        detail:
          'Hardened passwordless story sync with pendingDeletes, clearGen/editGen race guards, and strict media+story upload checks. Encrypted ↔ Passwordless migration now aborts before deleting the source copy if any story blob or media asset is missing, and Master Vault password rotation uses cross-tab locking plus .conflict backups.',
        tags: ['Sync', 'Vault', 'Migration'],
      },
      {
        category: 'fix',
        title: 'Custom Functions receipt persistence, NPC rename tracking & dice guards',
        detail:
          'Custom Function receipts now survive full save/reload and Encrypted ↔ Passwordless migrations cleanly. Distinct reason parameters are no longer deduplicated, character_table rows stay matched by sheetId when NPCs are renamed, roll-bearing custom functions respect dice="off", and Journal/Custom Store prompt budgets are tracked independently.',
        tags: ['Mechanics', 'Custom Functions'],
      },
      {
        category: 'improvement',
        title: 'Story Architect schema reliability & Reasoning: off support',
        detail:
          'Expanded apply_story_edits with explicit customStores and customFunctions schemas (while also accepting top-level core fields and JSON-Schema parameter maps), remapped author storeId aliases to generated cs_* IDs, preserved codex keywords/pinned state on partial updates, fixed Reasoning: off override, and improved composer spacing and smart scroll.',
        tags: ['Story Architect', 'MCP'],
      },
      {
        category: 'fix',
        title: 'Nested modal isolation & UI polish',
        detail:
          'Added a global dialog stack for Escape/Tab focus trapping and stopped nested Master Vault unlock forms from accidentally submitting parent New Story or Import forms passwordless. Filtered multi-story package imports per story, auto-closed the Story settings drawer on History → Edit last input, and stripped leading punctuation from cover monograms.',
        tags: ['UI', 'Accessibility'],
      },
    ],
  },
  {
    version: '0.8.0',
    headline: 'Passwordless by default, multi-device server sync, local-model header & refined UI motion',
    summary:
      'Makes both story encryption and server login passwords completely optional (off by default) with full multi-device server sync and two-way migration, automatically removes dollar signs from the title bar for free local models with decoupled header toggles, and polishes UI animations across Create Storyline, Story Architect, and menus.',
    status: 'released',
    highlights: [
      'Passwordless stories & characters by default, synced across devices via server',
      'Two-way migration: Remove password from encrypted stories (or all vault stories at once)',
      'Passwordless hosting for private Tailscale & home Wi-Fi networks (First Start + Settings)',
      'Zero $ in the header for local models + independent Cost and Context header toggles',
      'Refined Story Creator readiness bar, step dots & smooth animations across menus and drawers',
    ],
    items: [
      {
        category: 'feature',
        title: 'Passwordless stories & Character Library synced on the server',
        detail:
          'New and imported stories now default to No password and sync automatically with your SillyNexus server (/api/plain-stories and /api/plain-characters), including covers, backgrounds, and sprites. Open on PC, tablet, or phone and keep playing with zero password prompts. Optional AES-256-GCM encryption and Master Vault remain available anytime, with an Encrypt new stories by default toggle in Settings.',
        tags: ['Library', 'Sync', 'Characters'],
      },
      {
        category: 'feature',
        title: 'Two-way migration between encrypted and passwordless stories',
        detail:
          'Convert any encrypted story to passwordless via Library → More → Remove password… (decrypts story text and every image, saves and syncs it, then cleans up the encrypted vault copy), or convert all linked Master Vault stories in one click. Encrypting any passwordless story remains available in the opposite direction.',
        tags: ['Migration', 'Vault'],
      },
      {
        category: 'feature',
        title: 'Passwordless hosting for Tailscale & home Wi-Fi (First Start & Settings)',
        detail:
          'Choose whether to require a server login password during first start (Connect your AI) or switch between No password (instant open) and Require access passphrase anytime in Settings → Sync & Devices — including over private Tailscale tailnets and trusted home Wi-Fi (SILLYNEXUS_NO_AUTH=on). Local stdio MCP commands stay restricted to this computer.',
        tags: ['Remote Access', 'Tailscale'],
      },
      {
        category: 'improvement',
        title: 'No $$$ in the title bar on local models + decoupled Cost and Context toggles',
        detail:
          'Local endpoints (Ollama, LM Studio, llama.cpp, KoboldCpp, LAN hosts) that report no USD cost automatically hide all dollar figures from the title bar while keeping context tokens and cache % visible. Show cost ($) in header and Show context & cache in header are now independent toggles in Story Settings → Interface and Settings, while per-message cost stays inside the expandable tab below each reply.',
        tags: ['Header', 'Local Models', 'UI'],
      },
      {
        category: 'improvement',
        title: 'Refined Story Creator, Story Architect & menu animations',
        detail:
          'Added a live readiness meter and completion indicators on the Create Storyline step tabs, plus smooth ease-out transitions across Home views, Story Creator panels, Settings tabs, Architect messages and quick-prompt cards, segmented choices, pop-up menus, disclosures, and the gameplay sidebar Drawer (respecting reduced motion).',
        tags: ['UI', 'Animations', 'Story Creator'],
      },
    ],
  },
  {
    version: '0.7.0',
    headline: 'A Story Architect you can watch think',
    summary:
      'The Story Architect streams its replies and reasoning live, shows the reasoning folded above each reply, renders real Markdown, and picks its model with the same browser as narration.',
    status: 'released',
    highlights: [
      'Replies and reasoning stream live',
      'Reasoning folds above each reply',
      'Choose the Architect model with the model browser',
      'Replies render real Markdown',
    ],
    items: [
      {
        category: 'feature',
        title: 'Live replies and reasoning',
        detail: 'The Story Architect streams its answer and its reasoning as the model writes them. While it thinks or calls a tool, a status line says so. The reasoning then folds above the reply with a word count, like narration, and keeps every round of a turn that used tools.',
        tags: ['Story Architect'],
      },
      {
        category: 'feature',
        title: 'Choose the Architect model with the model browser',
        detail: 'The free-text model and provider fields are replaced by the same model browser narration uses, with filters, favorites and provider routes. Use default model goes back to the model in Settings.',
        tags: ['Story Architect', 'Models'],
      },
      {
        category: 'improvement',
        title: 'Replies render Markdown',
        detail: 'Architect replies show headings, lists, bold, italics and chips like the reader, instead of the raw ** and # marks.',
        tags: ['Story Architect'],
      },
    ],
  },
  {
    version: '0.6.2',
    headline: 'Local MCP commands stay on this computer',
    summary:
      'Devices that reach SillyNexus through tailscale serve or another proxy can no longer add stdio MCP commands or build local MCP servers; 0.6.0 treated those requests as local. The repository also has a new contributing guide.',
    status: 'released',
    highlights: [
      'Proxied requests (Tailscale, cloudflared) count as remote for MCP',
      'Remote HTTP MCP servers still work from every device',
      'SILLYNEXUS_ALLOW_REMOTE_MCP remains the explicit opt-in',
      'A new contributing guide',
    ],
    items: [
      {
        category: 'setup',
        title: 'A contributing guide',
        detail: 'The repository has a new CONTRIBUTING.md with the project principles, setup, checks, code guidelines and how to report bugs and security issues.',
        tags: ['Docs'],
      },
      {
        category: 'security',
        title: 'Local MCP commands are only set up on this computer',
        detail: 'tailscale serve and cloudflared connect to SillyNexus from 127.0.0.1, so 0.6.0 took every device signed in through them for this computer and let it add stdio MCP commands or build Node.js MCP scripts that run here. Requests carrying the forwarding headers these proxies add now count as remote. Open SillyNexus at localhost on the computer to manage local MCP commands; servers already set up keep working from your other devices.',
        tags: ['MCP', 'Remote access'],
      },
    ],
  },
  {
    version: '0.6.1',
    headline: 'Public npm registry for every dependency',
    summary:
      'Installs and updates now download every dependency from the public npm registry with SHA-512 checks, instead of a private mirror that 0.6.0 had recorded for the new MCP packages.',
    status: 'released',
    highlights: [
      'All 196 locked packages resolve to registry.npmjs.org',
      'SHA-512 integrity for every package (was SHA-1 for 105)',
      'Project .npmrc pins the public registry',
    ],
    items: [
      {
        category: 'security',
        title: 'Dependencies download from the public npm registry',
        detail: '0.6.0 recorded 90 packages from a private npm mirror, so installs and updates depended on a server outside the project. Every entry now points to registry.npmjs.org. Each file was checked against the hashes npm publishes before the switch; versions are unchanged.',
        tags: ['Setup', 'Updates'],
      },
      {
        category: 'security',
        title: 'Stronger package integrity checks',
        detail: 'Every locked package is now verified with SHA-512. 105 packages were only checked with SHA-1 before.',
        tags: ['Setup'],
      },
      {
        category: 'setup',
        title: 'Project .npmrc pins the public registry',
        detail: 'npm uses registry.npmjs.org in this project even on a machine whose global npm points elsewhere, so the lockfile cannot pick up a private mirror again.',
        tags: ['Setup'],
      },
      {
        category: 'setup',
        title: 'Parallel browser tests no longer collide on Windows',
        detail: 'Each shard of npm run test:browser:parallel compiles tests into its own cache. A shared cache could fail with EPERM and make a whole shard fail at once.',
        tags: ['Tests'],
      },
    ],
  },
  {
    version: '0.6.0',
    headline: 'Story Architect Agent, MCP Hub, Internal Browser & Ordered Workspace',
    summary:
      'Adds a batch-optimized AI Story Architect with MCP server integration (including autonomous local MCP scaffolding) and an internal SSRF-safe web browser, reorganizes Home into dedicated top-level pages (reserving sidebars strictly for active gameplay), and ships 7 live-play fixes plus 27 exhaustive audit fixes.',
    status: 'released',
    highlights: [
      'AI Story Architect Agent with live draft patching & prompt-cache preservation',
      'MCP Hub (stdio + Streamable HTTP) + Local MCP Server Builder',
      'SSRF-hardened Internal Web Browser & CSP-safe image importer',
      'Dedicated top-bar Settings & Changelog pages — sidebar only during narration',
      'Runaway reasoning guard, conditional Custom Functions & 27 audit fixes',
    ],
    items: [
      {
        category: 'feature',
        title: 'AI Story Architect Agent inside Create Storyline',
        detail:
          'Conversational batch-oriented agent that understands every SillyNexus field, patches your live draft atomically (premise, cast, lorebook, openings, art prompts, custom mechanics), imports reusable characters from Character Library, reads existing stories (silently via unlocked Master Vault or local-only password dialog), and adjusts default app settings when explicitly permitted.',
        tags: ['Story Architect', 'Create Storyline'],
      },
      {
        category: 'feature',
        title: 'MCP Hub & Autonomous Local MCP Server Builder',
        detail:
          'Connect local stdio or remote Streamable HTTP MCP servers with progressive lazy tool discovery, parallel batch tool calls, and resource reading. Both you and the Story Architect (with explicit local code-review and secret-entry approval before running) can scaffold zero-dependency local Node.js stdio MCP servers to bridge external story/art galleries.',
        tags: ['MCP', 'Story Architect'],
      },
      {
        category: 'feature',
        title: 'Internal Web Browser & Artwork Importer',
        detail:
          'Search the web (DuckDuckGo + Bing RSS), browse pages with fast HTML @eN snapshots or optional headless Chromium JS rendering, preview page images via same-origin CSP-safe proxy, and import any image straight into Cover, Backgrounds, or Foregrounds in one click.',
        tags: ['Browser', 'Media'],
      },
      {
        category: 'feature',
        title: 'Ordered Top-Bar Navigation & Detailed Changelog',
        detail:
          'Moved Settings and a new searchable Changelog into dedicated full-page top-bar workspaces outside gameplay. Settings is cleanly organized into categorized sections (Connection, Play Style, Sync & Devices, Updates & Privacy) instead of a cramped drawer. Slide-over sidebars now appear only while reading/playing a story.',
        tags: ['Navigation', 'Settings', 'Changelog'],
      },
      {
        category: 'feature',
        title: 'Conditional Custom Function Actions & Wider Receipts',
        detail:
          'Custom Functions now support per-action when gating ("always", "roll_pass", "roll_fail") so a single custom dice function can branch outcomes cleanly. text_append mechanical receipts widened to 160 characters for clearer narration feedback.',
        tags: ['Custom Functions', 'Mechanics'],
      },
      {
        category: 'improvement',
        title: 'High-Water-Mark History Compaction & Persistent MCP Image Cache',
        detail:
          'Story Architect keeps its static system prefix untouched and compacts older tool outputs only when uncompacted payloads pass 40 KB, preserving ~95%+ KV prompt caching across multi-turn sessions. Images fetched through MCP persist in an LRU cache across turns.',
        tags: ['Prompt Caching', 'Story Architect'],
      },
      {
        category: 'improvement',
        title: 'Journal, Memory Summary & Mechanics Prompt Refinements',
        detail:
          'Raised update_journal situation cap from 600 to 1,000 characters and made quests[].title optional when updating by existing id. Chapter summary defaults now leave max output tokens unconstrained, raise the summary timeout to 5 minutes, expose {{language}}, and document the 4/round (8/turn) mechanics call cap.',
        tags: ['Memory', 'Sheets', 'Prompts'],
      },
      {
        category: 'improvement',
        title: 'Bounded In-Story Telemetry Storage',
        detail:
          'Per-story telemetry logs now keep full message payloads for the 20 newest turns (under 4 MB) inside Story JSON while preserving all numeric metrics and tool receipts for older turns, preventing vault sync 413 overflows while disk JSONL retains complete logs.',
        tags: ['Telemetry', 'Vault'],
      },
      {
        category: 'security',
        title: 'IPv6 Hex SSRF Protection & DNS-Pinned Web Sockets',
        detail:
          'Hardened SSRF checks in both server/webBrowser.ts and server/app.ts to block WHATWG hex IPv4-mapped IPv6 forms (such as [::ffff:7f00:1] and [::ffff:a9fe:a9fe]), NAT64, ULA, CGNAT, and multicast ranges, and pinned outbound HTTP/HTTPS requests to the validated DNS IP to eliminate DNS-rebinding TOCTOU windows.',
        tags: ['Security', 'SSRF'],
      },
      {
        category: 'security',
        title: 'Loopback Guard, 0o600 Secrets & Log Redaction for MCP',
        detail:
          'Creating or scaffolding stdio MCP servers is now restricted to loopback clients by default (opt-in via SILLYNEXUS_ALLOW_REMOTE_MCP). MCP config writes atomically with 0o600 permissions, stderr/error logs automatically redact bearer tokens, custom headers, and env secrets, and scaffolded handlers pass vm.Script syntax validation before writing to disk.',
        tags: ['Security', 'MCP'],
      },
      {
        category: 'security',
        title: 'Bounded Upstream Reads & NFC ZIP Collision Defense',
        detail:
          'Added strict byte caps on /api/generate-image responses (14 MB), Test Lab capture buffers (4 MB), and updater downloads (with 3-minute timeout and stream cancellation); streamed /api/telemetry/:id downloads via createReadStream; and rejected NFC-equivalent duplicate filenames in ZIP story packages.',
        tags: ['Security', 'Stability'],
      },
      {
        category: 'fix',
        title: 'Runaway Guard Now Monitors Reasoning / Thinking Streams',
        detail:
          'Wired RunawayGuard to inspect live reasoning/thinking tokens as well as content deltas so models trapped in infinite thinking loops are stopped promptly instead of burning minutes and credits.',
        tags: ['Streaming', 'Cost Safety'],
      },
      {
        category: 'fix',
        title: 'UI State Persistence, Cast Linking & Race Condition Fixes',
        detail:
          'Kept StoryArchitectPanel mounted across Create Storyline tab switches so chat, undo history, browser pages, and permissions persist; fixed Character Library batch import race; auto-linked customMechanics sheets to matching cast IDs; cleared stale provider/reasoning when Architect patches the default model; and fixed ImportPackageDialog busy reset on errors.',
        tags: ['UI', 'Create Storyline'],
      },
    ],
  },
  {
    version: '0.5.0',
    headline: 'Better-Paced Stories, Story Language & SillyTavern Cards',
    summary:
      'Rewrote the default narration prompts for tighter pacing and protagonist agency, added per-story language and once-per-trigger codex keywords, SillyTavern V1–V3 card import, mobile PWA installability, and faster lazy-loaded startup.',
    status: 'released',
    highlights: [
      'Rewritten narration & writing-to-avoid default prompts',
      'Story language selector & once-per-trigger keyword codex',
      'SillyTavern PNG/JSON character card import (V1–V3)',
      'Installable PWA on phones & desktops + lazy-loaded panels',
    ],
    items: [
      {
        category: 'improvement',
        title: 'Better-Paced Default Narration & Writing-to-Avoid Prompt',
        detail:
          'Scenes linger on important beats, breeze past routine, stop at meaningful protagonist decisions, and avoid reusing prior lines or stock AI fiction clichés. Stories on unmodified defaults upgrade automatically while edited prompts stay untouched.',
        tags: ['Prompts', 'Narration'],
      },
      {
        category: 'improvement',
        title: 'Clearer Protagonist Control & Story Language',
        detail:
          'Each protagonist control mode now clearly defines who decides and writes the protagonist and takes precedence over general prose rules. Added Story language under Play style.',
        tags: ['Play Style'],
      },
      {
        category: 'feature',
        title: 'SillyTavern Character Card Importer (V1–V3)',
        detail:
          'Import PNG or JSON SillyTavern character cards directly as stories, including alternate greetings and embedded character lorebooks.',
        tags: ['Import', 'Characters'],
      },
      {
        category: 'improvement',
        title: 'Keyword Codex Entries Sent Once & Unpinned Fallback Fix',
        detail:
          'Keyword-triggered codex entries inject once alongside the turn that mentions them instead of re-sending on every turn, and unrevealed secrets stay hidden. Create Storyline lorebook entries without keywords now save as pinned.',
        tags: ['Codex', 'Prompt Caching'],
      },
      {
        category: 'feature',
        title: 'Installable PWA & On-Demand Panel Loading',
        detail:
          'Add SillyNexus to your phone or desktop home screen. Drawer panels, Character Library, Create Storyline, and Argon2 load on demand for a smaller initial bundle.',
        tags: ['PWA', 'Performance'],
      },
      {
        category: 'fix',
        title: 'Mobile Scene Scroll Position & Cleaner Settings Checks',
        detail:
          'Returning from View scene on phones preserves your reading scroll position, and Settings no longer queries remote-access setup on servers that do not expose it.',
        tags: ['Mobile', 'Fix'],
      },
      {
        category: 'setup',
        title: 'Vite 8, Vitest 5, TypeScript 7 & Parallel Browser Suite',
        detail:
          'Upgraded the build and test toolchain and added npm run test:browser:parallel for sharded Playwright runs.',
        tags: ['Toolchain'],
      },
    ],
  },
  {
    version: '0.4.0',
    headline: 'Master Vault, Character Library, Story Studio & Custom Functions',
    summary:
      'Introduced the single-password encrypted Master Vault, reusable encrypted Character Library, Create Storyline & Story Studio, opt-in Custom Functions & Custom Tables, Theater Visual Novel layout, and model-first provider routing.',
    status: 'released',
    highlights: [
      'Master Vault single-password encrypted keyring (Argon2id + AES-256-GCM)',
      'Reusable Encrypted Character Library & Create Storyline workspace',
      'Opt-in Custom Functions, Custom Tables & 0-token sandbox tester',
      'Theater Visual Novel mode, Protagonist HUD & model-first routing',
    ],
    items: [
      {
        category: 'feature',
        title: 'Master Vault Encrypted Keyring',
        detail:
          'Unlock once per session to open linked stories in one click, auto-protect new and imported stories with unique 256-bit per-story keys, rotate the master password, or lock the entire vault from RAM.',
        tags: ['Vault', 'Encryption'],
      },
      {
        category: 'feature',
        title: 'Encrypted Character Library',
        detail:
          'Store reusable characters, player personas, and sprite/background bundles encrypted inside your vault and link them into any storyline with one click.',
        tags: ['Characters', 'Vault'],
      },
      {
        category: 'feature',
        title: 'Custom Functions & Custom Tables Creator',
        detail:
          '100% opt-in declarative DM functions with typed parameters, multi-step atomic actions across standalone tables, character-attached tables, text blocks, character sheets, and dice, plus starter presets and a 0-token live test sandbox.',
        tags: ['Custom Functions', 'Sheets'],
      },
      {
        category: 'feature',
        title: 'Story Studio, Create Storyline & Manual BYOK Art Generation',
        detail:
          'Zero-token starter blueprints, 1-shot AI drafting, tabbed Create Storyline workspace (Story, Media, Casts, Advanced, Save), and optional on-demand /api/generate-image support.',
        tags: ['Create Storyline', 'Media'],
      },
      {
        category: 'improvement',
        title: 'Theater VN Layout, Model-First Routing & USD Pricing',
        detail:
          'Added Theater VN layout with glassmorphic reading column, Protagonist HUD, inline mechanical outcome chips, isolated Composer rendering, USD cost formatting, and model-first route/tier selection.',
        tags: ['UI', 'Models'],
      },
      {
        category: 'security',
        title: 'Server & Archive Hardening',
        detail:
          'Added symlink-safe lstat file reads, selective login RateLimiter eviction, atomic fsynced .env.local writes, remote SSRF checks, stricter ZIP validation, and vault sync flush hardening.',
        tags: ['Security'],
      },
    ],
  },
  {
    version: '0.3.0',
    headline: 'Play From Your Phone & Other Devices',
    summary:
      'Added guided multi-device setup directly from Settings with HTTPS LAN certificates, Tailscale Serve integration, QR codes, and encrypted cross-device library sync.',
    status: 'released',
    highlights: [
      'Guided phone & tablet setup with QR codes',
      'Local HTTPS certificates for Wi-Fi LAN play',
      'One-step Tailscale Serve integration',
    ],
    items: [
      {
        category: 'feature',
        title: 'Guided Remote Access & QR Code Pairing',
        detail:
          'Configure an access passphrase, enable Wi-Fi LAN HTTPS and/or Tailscale Serve from Settings without editing config files, and scan QR codes to open SillyNexus on your phone.',
        tags: ['Remote Access', 'Mobile'],
      },
      {
        category: 'setup',
        title: 'Automatic Local HTTPS & Tailscale Detection',
        detail:
          'Filters out virtual adapters (WSL, Hyper-V, VPNs), generates self-signed LAN HTTPS certificates so WebCrypto encryption works on phones, and adds SILLYNEXUS_LAN / SILLYNEXUS_TAILSCALE_HOST configuration.',
        tags: ['Setup', 'HTTPS'],
      },
    ],
  },
  {
    version: '0.2.0',
    headline: 'Play Styles, Any AI Provider & Self-Update',
    summary:
      'Added five customizable play-style presets including "You write your character", support for NanoGPT, OpenRouter, and local/custom OpenAI-compatible servers, and built-in GitHub release updates.',
    status: 'released',
    highlights: [
      '5 play-style presets + tense & protagonist control options',
      'Connect Wizard for NanoGPT, OpenRouter, Ollama, LM Studio & custom endpoints',
      'Built-in GitHub release check and one-click Windows self-updater',
    ],
    items: [
      {
        category: 'feature',
        title: 'Play Style Presets & Co-Written Control',
        detail:
          'Added Director, Classic roleplay, Text adventure, Co-written novel, and First person presets, plus present/past tense and "You write your character" mode.',
        tags: ['Play Style'],
      },
      {
        category: 'feature',
        title: 'Universal OpenAI-Compatible Provider Support',
        detail:
          'Added first-run Connect your AI wizard with NanoGPT, OpenRouter, local servers (Ollama, LM Studio, KoboldCpp, llama.cpp), and scoped server-side custom keys.',
        tags: ['Providers', 'Models'],
      },
      {
        category: 'feature',
        title: 'Release Checker & Self-Updater',
        detail:
          'Automatic GitHub release checks through the local server with library update notice and one-click Install and restart on Windows launcher installations.',
        tags: ['Updates'],
      },
    ],
  },
  {
    version: '0.1.0',
    headline: 'Initial Local-First Story Theatre',
    summary:
      'First shared release of SillyNexus: end-to-end client-side encrypted story theatre with layered Visual Novel scenes, streaming narration, character sheets, chapter summaries, and prompt cost inspection.',
    status: 'released',
    highlights: [
      'Client-side Argon2id + AES-256-GCM story encryption with recovery keys',
      'Streaming reader with layered background + character foreground scenes',
      'Character sheets, DM functions, chapter compression & Request Inspector',
    ],
    items: [
      {
        category: 'feature',
        title: 'Narration-First Theatre & Layered Scenes',
        detail:
          'Streaming replies with gradual reveal, readable reasoning, Continue, OOC directions, Undo, Retry with guidance, alternatives, 1 background + 1 transparent foreground scene composition, and optional AI media picker.',
        tags: ['Play', 'Media'],
      },
      {
        category: 'feature',
        title: 'Encrypted Story Vault & Portable Story Packages',
        detail:
          'Per-story Argon2id + AES-256-GCM encryption, recovery keys, encrypted exports, .zip/.json Story Packages with multiple openings, cast, codex, and prompts, plus password-protected protagonist and extra prompt presets.',
        tags: ['Vault', 'Packages'],
      },
      {
        category: 'feature',
        title: 'Sheets, Dice, Chapter Summaries & Request Inspector',
        detail:
          'Optional character sheets with DM functions and Mechanical outcomes per turn, manual chapter compression for long stories, exact provider-reported token/cost meters, and a full Request Inspector.',
        tags: ['Mechanics', 'Inspector'],
      },
      {
        category: 'setup',
        title: 'One-Click Windows Launcher',
        detail:
          'Start SillyNexus.bat handles Node.js setup, dependency installation, desktop shortcut creation, and optional remote access.',
        tags: ['Setup'],
      },
    ],
  },
];

export const LATEST_CHANGELOG_VERSION = CHANGELOG_RELEASES[0]!.version;

/** Pure filter helper for the Changelog page: filters releases & items by search query and optional category. */
export function filterChangelog(
  releases: readonly ChangelogRelease[],
  query: string,
  category: ChangelogCategory | 'all' = 'all',
): ChangelogRelease[] {
  const q = query.trim().toLowerCase();
  const out: ChangelogRelease[] = [];
  for (const rel of releases) {
    const releaseMatchesQuery =
      !q ||
      rel.version.toLowerCase().includes(q) ||
      rel.headline.toLowerCase().includes(q) ||
      rel.summary.toLowerCase().includes(q) ||
      rel.highlights.some((h) => h.toLowerCase().includes(q));
    const items = rel.items.filter((item) => {
      if (category !== 'all' && item.category !== category) return false;
      if (!q || releaseMatchesQuery) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        item.detail.toLowerCase().includes(q) ||
        (item.tags?.some((t) => t.toLowerCase().includes(q)) ?? false)
      );
    });
    if (items.length > 0) {
      out.push({ ...rel, items });
    }
  }
  return out;
}
