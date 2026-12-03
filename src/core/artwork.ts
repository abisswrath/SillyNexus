export type ArtworkRole = 'cover' | 'character' | 'background' | 'foreground';

/** Width:height of the reader/gallery frames, not a crop to apply to source files. */
export const ART_FRAMES = { scene: [2, 3], portrait: [3, 4] } as const;
const [sceneWidth, sceneHeight] = ART_FRAMES.scene;
const widestPortrait = 4 / 5; // Previously authored 4:5 artwork remains supported.

export function artworkAspectWarning(role: ArtworkRole, width: number, height: number): string | null {
  if (role === 'foreground') return null;
  // Allow integer-pixel rounding at either end (e.g. both 666 and 667 px for 1000 px high).
  if (width < height && width >= Math.floor(height * sceneWidth / sceneHeight) && width <= Math.ceil(height * widestPortrait)) return null;
  const frame = role === 'character' ? ART_FRAMES.portrait : ART_FRAMES.scene;
  return `${width}×${height}; the ${frame.join(':')} ${role === 'character' ? 'portrait' : role} frame may crop this image.`;
}
