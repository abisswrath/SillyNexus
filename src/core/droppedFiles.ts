const STORY_FILE = /\.(zip|json|png)$/i;

async function walk(entry: FileSystemEntry): Promise<File[]> {
  if (entry.name.startsWith('.') || entry.name === '__MACOSX') return [];
  if (entry.isFile) {
    if (!STORY_FILE.test(entry.name)) return [];
    return [await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject))];
  }
  const reader = (entry as FileSystemDirectoryEntry).createReader();
  const children: FileSystemEntry[] = [];
  // readEntries returns a folder in batches and ends with an empty one.
  for (;;) {
    const batch = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
    if (!batch.length) break;
    children.push(...batch);
  }
  children.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  const out: File[] = [];
  for (const child of children) out.push(...await walk(child));
  return out;
}

/**
 * The files of a drop. Dropped folders are opened and give only the files that can hold a story.
 * Call it directly from the drop event: the browser empties the list as soon as the handler returns.
 */
export function droppedFiles(data: DataTransfer): Promise<File[]> {
  const loose = [...data.files];
  const found = [...data.items].filter((i) => i.kind === 'file').map((i) => {
    const entry = i.webkitGetAsEntry?.() ?? null;
    return entry?.isDirectory ? entry : i.getAsFile();
  });
  if (!found.some((x) => x && !(x instanceof File))) return Promise.resolve(loose);
  return (async () => {
    const out: File[] = [];
    for (const x of found) {
      if (x instanceof File) out.push(x);
      else if (x) out.push(...await walk(x));
    }
    return out;
  })();
}
