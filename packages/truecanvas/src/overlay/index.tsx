'use client';

import { useEffect, useState } from 'react';
import { OVERLAY_DEFAULT_ENDPOINT, OVERLAY_DOM_MARKER } from './constants.js';

export { OVERLAY_DEFAULT_ENDPOINT, OVERLAY_DOM_MARKER };

export interface OverlayViolation {
  ruleId: string;
  file: string;
  line: number;
  column: number;
  message: string;
  severity: 'error' | 'warning';
  replacement: { package: string; export: string } | null;
}

export interface OverlayDiagnosticsPayload {
  updatedAt?: string;
  files?: Record<string, { violations?: unknown }>;
  violations?: unknown;
}

export interface ComplianceOverlayProps {
  /**
   * Direct diagnostics array (useful for controlled rendering or testing).
   * When omitted, the overlay subscribes to `endpoint` via Server-Sent Events in dev mode.
   */
  violations?: OverlayViolation[];
  /** SSE diagnostics endpoint served by `gravity-ui-lint watch --overlay-port <port>`. */
  endpoint?: string;
  /** Optional exact workspace-relative file path filter so a frame only displays its own diagnostics. */
  file?: string;
  /** Explicitly toggle the overlay on/off in development (always disabled in production). */
  enabled?: boolean;
}

/**
 * Checks production mode using a statically replaceable `process.env.NODE_ENV` access without
 * guarding on `typeof process !== 'undefined'`. Fails closed (returns `true`) whenever `NODE_ENV`
 * is `"production"`, unset, or unreadable so an unknown browser environment never activates the
 * dev overlay.
 */
export function isProductionEnvironment(): boolean {
  try {
    const env = process.env.NODE_ENV;
    return env !== 'development' && env !== 'test';
  } catch {
    return true;
  }
}

function normalizeWorkspacePath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
}

function isValidOverlayViolation(value: unknown): value is OverlayViolation {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  if (
    typeof v.ruleId !== 'string' ||
    typeof v.file !== 'string' ||
    typeof v.line !== 'number' ||
    typeof v.column !== 'number' ||
    typeof v.message !== 'string' ||
    (v.severity !== 'error' && v.severity !== 'warning')
  ) {
    return false;
  }
  if (v.replacement !== null && v.replacement !== undefined) {
    if (typeof v.replacement !== 'object') return false;
    const rep = v.replacement as Record<string, unknown>;
    if (typeof rep.package !== 'string' || typeof rep.export !== 'string') {
      return false;
    }
  }
  return true;
}

function extractPayloadViolations(
  payload: OverlayDiagnosticsPayload,
  fileFilter?: string,
): OverlayViolation[] {
  const normalizedFilter = fileFilter ? normalizeWorkspacePath(fileFilter) : null;
  const result: OverlayViolation[] = [];

  const collectFromList = (list: unknown[]): void => {
    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!isValidOverlayViolation(item)) continue;
      if (normalizedFilter && normalizeWorkspacePath(item.file) !== normalizedFilter) continue;
      result.push(item);
    }
  };

  if (Array.isArray(payload.violations)) {
    collectFromList(payload.violations);
  } else if (payload.files && typeof payload.files === 'object') {
    for (const entry of Object.values(payload.files)) {
      if (entry && Array.isArray(entry.violations)) {
        collectFromList(entry.violations);
      }
    }
  }

  return result;
}

interface LiveDiagnosticsState {
  endpoint: string;
  violations: OverlayViolation[];
}

export function ComplianceOverlay({
  violations,
  endpoint = OVERLAY_DEFAULT_ENDPOINT,
  file,
  enabled = true,
}: ComplianceOverlayProps) {
  const prod = isProductionEnvironment();
  const [liveState, setLiveState] = useState<LiveDiagnosticsState | null>(null);

  useEffect(() => {
    if (prod || !enabled || violations !== undefined) {
      return undefined;
    }
    if (typeof EventSource === 'undefined') {
      return undefined;
    }

    let source: EventSource;
    try {
      source = new EventSource(endpoint);
    } catch {
      // Ignore malformed endpoint URLs so dev overlay configuration never crashes the canvas
      return undefined;
    }
    const onMessage = (event: MessageEvent) => {
      try {
        const parsed = JSON.parse(String(event.data)) as OverlayDiagnosticsPayload;
        if (!parsed || typeof parsed !== 'object') return;
        setLiveState({
          endpoint,
          violations: extractPayloadViolations(parsed),
        });
      } catch {
        // Ignore malformed SSE payloads in dev mode
      }
    };
    source.addEventListener('diagnostics', onMessage as EventListener);
    source.onmessage = onMessage;
    return () => {
      source.close();
    };
  }, [prod, enabled, violations, endpoint]);

  // Guaranteed dev-only render guard; consumers should still keep this import out of production
  // entry points (mount only in `.canvas.tsx` or dev-only modules).
  if (prod || !enabled) {
    return null;
  }

  const rawViolations =
    violations !== undefined
      ? violations
      : liveState && liveState.endpoint === endpoint
        ? liveState.violations
        : [];

  const activeViolations = extractPayloadViolations({ violations: rawViolations }, file);

  if (activeViolations.length === 0) {
    return null;
  }

  const uniqueRuleIds = [...new Set(activeViolations.map((v) => v.ruleId))].sort();
  const countLabel =
    activeViolations.length === 1
      ? '1 compliance violation'
      : `${activeViolations.length} compliance violations`;

  return (
    <aside
      {...{ [OVERLAY_DOM_MARKER]: 'true' }}
      role="status"
      aria-live="polite"
      style={{
        position: 'fixed',
        right: 12,
        bottom: 12,
        zIndex: 99999,
        maxWidth: 420,
        padding: '10px 12px',
        borderRadius: 8,
        backgroundColor: 'var(--g-color-base-danger-light, #fde8e8)',
        color: 'var(--g-color-text-danger-heavy, #7f1d1d)',
        border: '1px solid var(--g-color-line-danger, #dc2626)',
        fontFamily: 'monospace',
        fontSize: 12,
        lineHeight: 1.4,
        boxShadow: '0 4px 12px rgba(0, 0, 0, 0.15)',
      }}
    >
      <div style={{ fontWeight: 700, marginBottom: 4 }}>{countLabel}</div>
      <div style={{ marginBottom: 4 }}>Rules: {uniqueRuleIds.join(', ')}</div>
      <ul style={{ margin: 0, paddingLeft: 16 }}>
        {activeViolations.slice(0, 5).map((v, idx) => (
          <li key={`${v.file}:${v.line}:${v.column}:${v.ruleId}:${idx}`}>
            {v.file}:{v.line} — {v.ruleId}
            {v.replacement ? ` (use ${v.replacement.export} from ${v.replacement.package})` : ''}
          </li>
        ))}
      </ul>
    </aside>
  );
}
