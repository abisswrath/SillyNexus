import type { PlayStyle } from './types.ts';

const PREFIX = 'sillynexus.draft.v1:';

/** What is being written in each story and not sent yet. It outlives the reader, which goes away when the Library opens. */
export interface Drafts {
  read(storyId: string): string;
  /** `readable`: the story has no password, so its text may stay in this browser and come back after a reload. */
  write(storyId: string, text: string, readable: boolean): void;
  /** For a story that was locked: nothing of it stays, not even here. */
  forget(storyId: string): void;
  /** Deletes from this browser the text of stories that are gone or have a password now. */
  keepOnly(readableIds: Iterable<string>): void;
  clear(): void;
}

export function createDrafts(storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>): Drafts {
  const here = new Map<string, string>();
  const stored = () => Array.from({ length: storage.length }, (_, i) => storage.key(i) ?? '').filter((key) => key.startsWith(PREFIX));
  return {
    read: (id) => here.get(id) ?? storage.getItem(PREFIX + id) ?? '',
    write(id, text, readable) {
      here.set(id, text);
      if (!readable) return;
      // An older text must not come back as the last one when this one does not fit.
      storage.removeItem(PREFIX + id);
      try { if (text) storage.setItem(PREFIX + id, text); } catch { /* The browser is full. It is still kept until the page closes. */ }
    },
    forget(id) {
      here.delete(id);
      storage.removeItem(PREFIX + id);
    },
    keepOnly(ids) {
      const keep = new Set(ids);
      for (const key of stored()) if (!keep.has(key.slice(PREFIX.length))) storage.removeItem(key);
    },
    clear() {
      here.clear();
      for (const key of stored()) storage.removeItem(key);
    },
  };
}

/** What was typed in New story. That form goes away with the Library, and this brings it back. It never holds a password. */
export interface NewStoryDraft { title: string; premise: string; opening: string; hero: string; media: boolean; style?: PlayStyle; open: boolean }

let newStory: NewStoryDraft | undefined;
export const newStoryDraft = () => newStory;
export const forgetNewStory = () => { newStory = undefined; };
export function keepNewStory(draft: NewStoryDraft): void {
  newStory = [draft.title, draft.premise, draft.opening, draft.hero].some((text) => text.trim()) ? draft : undefined;
}
