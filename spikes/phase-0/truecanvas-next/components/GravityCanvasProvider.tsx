"use client";
import { useEffect, useState, type ReactNode } from 'react';
import { ThemeProvider } from '@gravity-ui/uikit';

export interface GravityCanvasProviderProps {
  children?: ReactNode;
  scoped?: boolean;
}

export function GravityCanvasProvider({ children, scoped = false }: GravityCanvasProviderProps) {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof document === 'undefined') return 'light';
    return document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
  });

  useEffect(() => {
    const sync = () => {
      const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'dark' : 'light';
      setTheme(next);
    };
    sync();
    const mo = new MutationObserver(sync);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    return () => mo.disconnect();
  }, []);

  return (
    <ThemeProvider theme={theme} scoped={scoped}>
      {children}
    </ThemeProvider>
  );
}
