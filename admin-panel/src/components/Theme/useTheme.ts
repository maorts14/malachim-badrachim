import { useEffect, useSyncExternalStore } from 'react';

export type ThemeChoice = 'light' | 'dark';

const themeEvent = 'dashboard-theme-change';

function readTheme(): ThemeChoice {
  return localStorage.getItem('theme') === 'dark' ? 'dark' : 'light';
}

function subscribe(listener: () => void) {
  window.addEventListener(themeEvent, listener);
  window.addEventListener('storage', listener);
  return () => {
    window.removeEventListener(themeEvent, listener);
    window.removeEventListener('storage', listener);
  };
}

export function setTheme(theme: ThemeChoice) {
  localStorage.setItem('theme', theme);
  window.dispatchEvent(new Event(themeEvent));
}

export function useTheme(): ThemeChoice {
  const theme = useSyncExternalStore(subscribe, readTheme);
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
  }, [theme]);
  return theme;
}
