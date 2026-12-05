/** Dark shadcn palettes supported by the web shell. */
export const palettes = ['neutral', 'zinc', 'stone'] as const;

/** A supported dark palette identifier. */
export type Palette = typeof palettes[number];

/** Reads the saved palette, falling back to Neutral for unavailable or old storage. */
export function savedPalette(storage?: Pick<Storage, 'getItem'>): Palette {
  try {
    const value = (storage ?? localStorage).getItem('agent-hub-palette');
    return value === 'zinc' || value === 'stone' ? value : 'neutral';
  } catch { return 'neutral'; }
}

/** Applies a palette to the document and persists it when storage is available. */
export function applyPalette(palette: Palette) {
  document.documentElement.dataset.palette = palette;
  try { localStorage.setItem('agent-hub-palette', palette); } catch { /* The document retains the choice. */ }
}
