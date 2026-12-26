'use client';
const THEME_KEY = 'arundhati-theme';

export function getTheme() {
  if (typeof document === 'undefined') return 'light';
  return document.documentElement.dataset.theme || 'light';
}
export function isDark() { return getTheme() === 'dark'; }
export function applyTheme(t) {
  if (typeof document !== 'undefined') document.documentElement.dataset.theme = t;
  try { localStorage.setItem(THEME_KEY, t); } catch (e) {}
}
// The new theme grows as a circle from the button that was pressed (browsers without view transitions just switch).
export function toggleTheme(e, done) {
  const next = isDark() ? 'light' : 'dark', root = document.documentElement;
  const run = () => { applyTheme(next); done(next); };
  // inside a modal dialog the page is frozen behind it, so switch plainly there
  if (!document.startViewTransition || matchMedia('(prefers-reduced-motion: reduce)').matches || document.querySelector('dialog[open]')) return run();
  const r = e.currentTarget.getBoundingClientRect();
  root.style.setProperty('--tx', `${r.x + r.width / 2}px`);
  root.style.setProperty('--ty', `${r.y + r.height / 2}px`);
  document.startViewTransition(run);
}

// ---------- accent colour ----------
const ACCENT_KEY = 'arundhati-accent';
export const DEFAULT_ACCENT = '#D83131'; // same as --primary in globals.css
// Preset palette — exact codes chosen by the user.
export const ACCENTS = [
  '#D83131', // Red (default)
  '#D97706', // Amber Orange
  '#0D9488', // Teal
  '#2563EB', // Blue
  '#4F46E5', // Indigo
  '#7C3AED', // Purple
  '#C2185B', // Rose Pink
  '#E11D74', // Hot Pink
  '#059669', // Emerald Green
  '#475569', // Slate Grey
];

export function getAccent() {
  try { return localStorage.getItem(ACCENT_KEY) || DEFAULT_ACCENT; } catch (e) { return DEFAULT_ACCENT; }
}
// Sets --primary on <html>; the derived tints (--primary-2/-soft, --bg) are
// color-mixed from it in globals.css, so one property recolours everything.
export function applyAccent(hex) {
  if (typeof document === 'undefined') return;
  try {
    if (hex && hex !== DEFAULT_ACCENT) { document.documentElement.style.setProperty('--primary', hex); localStorage.setItem(ACCENT_KEY, hex); }
    else { document.documentElement.style.removeProperty('--primary'); localStorage.removeItem(ACCENT_KEY); }
  } catch (e) {}
}
