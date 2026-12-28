import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, beforeEach } from 'vitest';
import { ThemeProvider, useTheme } from './ThemeProvider';

beforeEach(() => localStorage.clear());

function Probe() {
  const { theme, setTheme, fontSize, setFontSize, font, setFont } = useTheme();
  return (
    <div>
      <span data-testid="theme">{theme}</span>
      <span data-testid="fs">{fontSize}</span>
      <span data-testid="font">{font}</span>
      <button onClick={() => setFont('garamond')}>garamond</button>
      <button onClick={() => setTheme('dark')}>dark</button>
      <button onClick={() => setFontSize(22)}>bigger</button>
    </div>
  );
}

test('toggling theme sets data-theme and persists', async () => {
  render(<ThemeProvider><Probe /></ThemeProvider>);
  await userEvent.click(screen.getByText('dark'));
  expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  expect(localStorage.getItem('folio-theme')).toBe('dark');
});

test('font size updates --reader-fs and persists', async () => {
  render(<ThemeProvider><Probe /></ThemeProvider>);
  await userEvent.click(screen.getByText('bigger'));
  expect(document.documentElement.style.getPropertyValue('--reader-fs')).toBe('22px');
  expect(localStorage.getItem('folio-fs')).toBe('22');
});

test('reader font updates --reader-font and persists', async () => {
  render(<ThemeProvider><Probe /></ThemeProvider>);
  expect(screen.getByTestId('font')).toHaveTextContent('literata');
  await userEvent.click(screen.getByText('garamond'));
  expect(document.documentElement.style.getPropertyValue('--reader-font')).toContain('EB Garamond');
  expect(localStorage.getItem('folio-font')).toBe('garamond');
});

test('an unknown stored font falls back to the default', () => {
  localStorage.setItem('folio-font', 'comic-sans');
  render(<ThemeProvider><Probe /></ThemeProvider>);
  expect(screen.getByTestId('font')).toHaveTextContent('literata');
});

test('useTheme throws outside provider', () => {
  const orig = console.error;
  console.error = () => {};
  expect(() => render(<Probe />)).toThrow();
  console.error = orig;
});
