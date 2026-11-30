'use client';

import { useEffect, useRef, useState, type ComponentType, type ReactNode } from 'react';

export type GravityCanvasTheme = 'light' | 'dark';

export const TRUECANVAS_DARK_MODE_CONFIG = {
  strategy: 'attribute',
  attribute: 'data-theme',
  value: 'dark',
  lightValue: 'light',
} as const;

export interface TruecanvasThemeOptions {
  /** HTML attribute toggled by Truecanvas darkMode (default: "data-theme"). */
  attribute?: string;
  /** Attribute value representing dark theme (default: "dark"). */
  darkValue?: string;
  /** Attribute value representing light theme (default: "light"). */
  lightValue?: string;
  /** Fallback theme during SSR and initial hydration before effect sync (default: "light"). */
  defaultTheme?: GravityCanvasTheme;
  /** Optional callback invoked whenever the resolved theme changes. */
  onThemeChange?: (theme: GravityCanvasTheme) => void;
}

export interface GravityThemeProviderProps {
  theme: GravityCanvasTheme;
  scoped?: boolean;
  children?: ReactNode;
}

export interface GravityCanvasProviderProps extends TruecanvasThemeOptions {
  /**
   * ThemeProvider component exported by the consumer's design-system package
   * (e.g. `import { ThemeProvider } from '@example/ui'`).
   */
  ThemeProvider: ComponentType<GravityThemeProviderProps>;
  /**
   * Set to `true` when wrapping individual Vite canvas frames (Path b in ADR 0006);
   * leave `false` when mounting once in a Next.js App Router root layout (Path a).
   */
  scoped?: boolean;
  children?: ReactNode;
}

export function readDocumentTheme(
  target?: Pick<Element, 'getAttribute'> | null,
  options: Pick<
    TruecanvasThemeOptions,
    'attribute' | 'darkValue' | 'lightValue' | 'defaultTheme'
  > = {},
): GravityCanvasTheme {
  const attribute = options.attribute ?? TRUECANVAS_DARK_MODE_CONFIG.attribute;
  const darkValue = options.darkValue ?? TRUECANVAS_DARK_MODE_CONFIG.value;
  const lightValue = options.lightValue ?? TRUECANVAS_DARK_MODE_CONFIG.lightValue;
  const defaultTheme = options.defaultTheme ?? 'light';

  const el =
    target !== undefined
      ? target
      : typeof document !== 'undefined'
        ? document.documentElement
        : null;

  if (!el) return defaultTheme;

  const raw = el.getAttribute(attribute);
  if (raw === darkValue) return 'dark';
  if (raw === lightValue) return 'light';
  return defaultTheme;
}

export function useTruecanvasTheme(options: TruecanvasThemeOptions = {}): GravityCanvasTheme {
  const attribute = options.attribute ?? TRUECANVAS_DARK_MODE_CONFIG.attribute;
  const darkValue = options.darkValue ?? TRUECANVAS_DARK_MODE_CONFIG.value;
  const lightValue = options.lightValue ?? TRUECANVAS_DARK_MODE_CONFIG.lightValue;
  const defaultTheme = options.defaultTheme ?? 'light';
  const onThemeChange = options.onThemeChange;

  // Use identical initial state on SSR and first client render to avoid React hydration mismatches;
  // synchronize to document.documentElement inside useEffect immediately after mount.
  const [theme, setTheme] = useState<GravityCanvasTheme>(defaultTheme);
  const lastNotifiedRef = useRef<GravityCanvasTheme>(defaultTheme);

  useEffect(() => {
    if (typeof document === 'undefined' || !document.documentElement) {
      return undefined;
    }

    const sync = () => {
      const next = readDocumentTheme(document.documentElement, {
        attribute,
        darkValue,
        lightValue,
        defaultTheme,
      });
      setTheme(next);
      if (lastNotifiedRef.current !== next) {
        lastNotifiedRef.current = next;
        onThemeChange?.(next);
      }
    };

    // Attach MutationObserver BEFORE the initial sync so synchronous mutations triggered by
    // `onThemeChange` during mount are never missed.
    let observer: MutationObserver | null = null;
    if (typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(sync);
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: [attribute],
      });
    }

    try {
      sync();
    } catch (err) {
      observer?.disconnect();
      throw err;
    }

    return observer ? () => observer.disconnect() : undefined;
  }, [attribute, darkValue, lightValue, defaultTheme, onThemeChange]);

  return theme;
}

export function GravityCanvasProvider({
  ThemeProvider,
  scoped = false,
  attribute,
  darkValue,
  lightValue,
  defaultTheme,
  onThemeChange,
  children,
}: GravityCanvasProviderProps) {
  if (
    typeof ThemeProvider !== 'function' &&
    (typeof ThemeProvider !== 'object' || ThemeProvider === null)
  ) {
    throw new Error(
      'GravityCanvasProvider requires a "ThemeProvider" component prop exported from your design-system package.',
    );
  }

  const theme = useTruecanvasTheme({
    attribute,
    darkValue,
    lightValue,
    defaultTheme,
    onThemeChange,
  });

  return (
    <ThemeProvider theme={theme} scoped={scoped}>
      {children}
    </ThemeProvider>
  );
}
