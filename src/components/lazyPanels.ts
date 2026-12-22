import { lazy } from 'react';
import type { ComponentType } from 'react';

// Drawer panels, the home workspaces and the first-run wizard are loaded on demand, so the story view starts with a smaller bundle.
// `preloadPanels` fetches them once the app is idle; opening a drawer then waits for nothing.
const loaders = {
  SettingsPanel: () => import('./SettingsPanel.tsx').then((m) => m.SettingsPanel),
  StorySettings: () => import('./StorySettings.tsx').then((m) => m.StorySettings),
  ModelPicker: () => import('./ModelPicker.tsx').then((m) => m.ModelPicker),
  InspectorPanel: () => import('./InspectorPanel.tsx').then((m) => m.InspectorPanel),
  SheetsPanel: () => import('./SheetsPanel.tsx').then((m) => m.SheetsPanel),
  ReconcileDialog: () => import('./StoryMaintenance.tsx').then((m) => m.ReconcileDialog),
  UpdateStoryDialog: () => import('./StoryMaintenance.tsx').then((m) => m.UpdateStoryDialog),
  GalleryPanel: () => import('./GalleryPanel.tsx').then((m) => m.GalleryPanel),
  PromptsPanel: () => import('./PromptsPanel.tsx').then((m) => m.PromptsPanel),
  CodexPanel: () => import('./CodexPanel.tsx').then((m) => m.CodexPanel),
  MemoryPanel: () => import('./MemoryPanel.tsx').then((m) => m.MemoryPanel),
  ConnectWizard: () => import('./ConnectWizard.tsx').then((m) => m.ConnectWizard),
  StoryStudio: () => import('./StoryStudio.tsx').then((m) => m.StoryStudio),
  StorylineCreator: () => import('./StorylineCreator.tsx').then((m) => m.StorylineCreator),
  CharacterLibraryPage: () => import('./CharacterLibrary.tsx').then((m) => m.CharacterLibraryPage),
  HomeModels: () => import('./HomeModels.tsx').then((m) => m.HomeModels),
  ChangelogPage: () => import('./ChangelogPage.tsx').then((m) => m.ChangelogPage),
};

function lazyNamed<T extends ComponentType<any>>(load: () => Promise<T>) {
  return lazy(async () => ({ default: await load() }));
}

export const SettingsPanel = lazyNamed(loaders.SettingsPanel);
export const StorySettings = lazyNamed(loaders.StorySettings);
export const ModelPicker = lazyNamed(loaders.ModelPicker);
export const InspectorPanel = lazyNamed(loaders.InspectorPanel);
export const SheetsPanel = lazyNamed(loaders.SheetsPanel);
export const ReconcileDialog = lazyNamed(loaders.ReconcileDialog);
export const UpdateStoryDialog = lazyNamed(loaders.UpdateStoryDialog);
export const GalleryPanel = lazyNamed(loaders.GalleryPanel);
export const PromptsPanel = lazyNamed(loaders.PromptsPanel);
export const CodexPanel = lazyNamed(loaders.CodexPanel);
export const MemoryPanel = lazyNamed(loaders.MemoryPanel);
export const ConnectWizard = lazyNamed(loaders.ConnectWizard);
export const StoryStudio = lazyNamed(loaders.StoryStudio);
export const StorylineCreator = lazyNamed(loaders.StorylineCreator);
export const CharacterLibraryPage = lazyNamed(loaders.CharacterLibraryPage);
export const HomeModels = lazyNamed(loaders.HomeModels);
export const ChangelogPage = lazyNamed(loaders.ChangelogPage);

let preloaded = false;
/** Fetches every panel in the background, once, when the browser is idle. A failure is retried on first use. */
export function preloadPanels(): void {
  if (preloaded || typeof window === 'undefined') return;
  preloaded = true;
  const run = () => {
    for (const load of Object.values(loaders)) void load().catch(() => {});
    void import('../core/argon2.ts').catch(() => {});
  };
  if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: 4000 });
  else setTimeout(run, 1500);
}
