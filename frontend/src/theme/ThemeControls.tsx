import { useTheme } from './ThemeProvider';
import { READER_FONTS, type ReaderFontId } from './fonts';
import styles from './ThemeControls.module.css';

export function ThemeControls() {
  const {
    theme, setTheme, fontSize, setFontSize, font, setFont, singlePage, setSinglePage,
  } = useTheme();
  const pagesLabel = singlePage ? 'Show two pages side by side' : 'Show one page at a time';
  return (
    <div className={styles.controls}>
      <button
        aria-label="Toggle dark mode"
        onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}
      >
        {theme === 'dark' ? '☀' : '☾'}
      </button>
      <select
        className={styles.fontPicker}
        aria-label="Reading font"
        value={font}
        onChange={(e) => setFont(e.target.value as ReaderFontId)}
      >
        {READER_FONTS.map((f) => (
          <option key={f.id} value={f.id}>{f.label}</option>
        ))}
      </select>
      <button aria-label="Decrease text size" onClick={() => setFontSize(Math.max(12, fontSize - 2))}>
        A−
      </button>
      <button aria-label="Increase text size" onClick={() => setFontSize(Math.min(32, fontSize + 2))}>
        A+
      </button>
      {/* The icon shows the current layout; hidden where two pages never fit. */}
      <button
        className={styles.pages}
        aria-label={pagesLabel}
        title={pagesLabel}
        onClick={() => setSinglePage(!singlePage)}
      >
        <svg width="20" height="16" viewBox="0 0 20 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
          {singlePage ? (
            <><rect x="5" y="1" width="10" height="14" rx="1.5" /><path d="M7.5 5h5M7.5 8h5M7.5 11h3" /></>
          ) : (
            <><rect x="1" y="1" width="18" height="14" rx="1.5" /><path d="M10 1v14M3.5 5h4M3.5 8h4M12.5 5h4M12.5 8h4" /></>
          )}
        </svg>
      </button>
    </div>
  );
}
