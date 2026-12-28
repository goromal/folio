import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { readerFont, type ReaderFontId } from './fonts';

type Theme = 'light' | 'dark';

interface ThemeCtx {
  theme: Theme;
  setTheme: (t: Theme) => void;
  fontSize: number;
  setFontSize: (n: number) => void;
  font: ReaderFontId;
  setFont: (f: ReaderFontId) => void;
  /** Show one page at a time even where two fit side by side. */
  singlePage: boolean;
  setSinglePage: (on: boolean) => void;
}

const Ctx = createContext<ThemeCtx | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(
    () => (localStorage.getItem('folio-theme') as Theme) || 'light',
  );
  const [fontSize, setFontSize] = useState<number>(
    () => Number(localStorage.getItem('folio-fs')) || 18,
  );
  const [font, setFont] = useState<ReaderFontId>(
    () => readerFont(localStorage.getItem('folio-font')).id,
  );
  const [singlePage, setSinglePage] = useState<boolean>(
    () => localStorage.getItem('folio-single-page') === 'true',
  );

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('folio-theme', theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.style.setProperty('--reader-fs', `${fontSize}px`);
    localStorage.setItem('folio-fs', String(fontSize));
  }, [fontSize]);

  useEffect(() => {
    const { stack, scale } = readerFont(font);
    document.documentElement.style.setProperty('--reader-font', stack);
    document.documentElement.style.setProperty('--reader-font-scale', String(scale));
    localStorage.setItem('folio-font', font);
  }, [font]);

  useEffect(() => {
    localStorage.setItem('folio-single-page', String(singlePage));
  }, [singlePage]);

  return (
    <Ctx.Provider value={{
      theme, setTheme, fontSize, setFontSize, font, setFont, singlePage, setSinglePage,
    }}>
      {children}
    </Ctx.Provider>
  );
}

export function useTheme(): ThemeCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error('useTheme must be used within ThemeProvider');
  return c;
}
