import '@fontsource-variable/literata/wght.css';
import '@fontsource-variable/literata/wght-italic.css';
import '@fontsource-variable/eb-garamond/wght.css';
import '@fontsource-variable/eb-garamond/wght-italic.css';
import '@fontsource-variable/atkinson-hyperlegible-next/wght.css';
import '@fontsource-variable/atkinson-hyperlegible-next/wght-italic.css';

/** Typefaces offered for book text. The faces are bundled (no third-party font host)
 * and the browser only downloads the one in use. `scale` evens out apparent size:
 * Garamond's lowercase is much smaller than the others at the same px. */
export const READER_FONTS = [
  { id: 'literata', label: 'Literata', stack: "'Literata Variable', Georgia, serif", scale: 1 },
  { id: 'garamond', label: 'EB Garamond', stack: "'EB Garamond Variable', Garamond, Georgia, serif", scale: 1.14 },
  { id: 'atkinson', label: 'Atkinson Hyperlegible', stack: "'Atkinson Hyperlegible Next Variable', system-ui, sans-serif", scale: 1 },
  { id: 'system', label: 'System sans', stack: 'system-ui, -apple-system, sans-serif', scale: 1 },
] as const;

export type ReaderFontId = (typeof READER_FONTS)[number]['id'];

/** Look up a stored id, falling back to the default for unknown or missing values. */
export function readerFont(id: string | null) {
  return READER_FONTS.find((f) => f.id === id) ?? READER_FONTS[0];
}
