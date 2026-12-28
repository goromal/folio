import { useTheme } from './ThemeProvider';
import { READER_FONTS, type ReaderFontId } from './fonts';
import styles from './ThemeControls.module.css';

export function ThemeControls() {
  const { theme, setTheme, fontSize, setFontSize, font, setFont } = useTheme();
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
    </div>
  );
}
