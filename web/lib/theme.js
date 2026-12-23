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
export function toggleTheme() {
  const next = isDark() ? 'light' : 'dark';
  applyTheme(next);
  return next;
}

// The colour palette is fixed (Navy / Teal / Sky Blue / Beige / White) — no accent picker.
// Clear any accent saved by the old picker so it can't override the palette.
export function clearSavedAccent() {
  try { localStorage.removeItem('arundhati-accent'); } catch (e) {}
  if (typeof document !== 'undefined') document.documentElement.style.removeProperty('--primary');
}
