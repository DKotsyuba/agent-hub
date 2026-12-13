/** Safe HTTP classification for the private workspace settings endpoint. */
import { decodeSettingsRequest, decodeSettingsSnapshot } from '@agent-hub/domain';
import { HubError } from './errors.ts';

export { MEMORY_SETTINGS_HEADER, MEMORY_SETTINGS_PATH, type SettingsRequest } from '@agent-hub/domain';

/** Validates the HTTP body before resolving Memory or the workspace. */
export function parseSettingsRequest(value: unknown) {
  try { return decodeSettingsRequest(value); }
  catch { throw new HubError('invalid_request'); }
}

/** Projects only valid settings returned for this workspace. */
export function parseSettingsSnapshot(workspace: string, data: Record<string, unknown>) {
  try { return decodeSettingsSnapshot(workspace, data); }
  catch { throw new HubError('invalid_projection'); }
}

/** The stable settings refusal codes and their safe HTTP representation. */
const SETTINGS_ERRORS = {
  invalid_settings: { status: 400, message: 'Invalid workspace settings.' },
  settings_conflict: { status: 409, message: 'Workspace settings changed. Refresh them before saving again.' },
  settings_unavailable: { status: 503, message: 'Workspace settings are unavailable.' },
  settings_not_sent: { status: 503, message: 'The settings change was not sent.' },
  outcome_unknown: { status: 502, message: 'The settings change may have been saved. Read the current settings before taking another action.' },
} as const;

/** A classified settings failure carrying only its public code. */
export class SettingsError extends Error {
  constructor(readonly code: keyof typeof SETTINGS_ERRORS) { super(code); }
}

/** Converts only recognized settings-specific codes to HTTP errors. */
export function settingsRefusal(code: string): SettingsError | null {
  if (code === 'invalid_settings' || code === 'settings_conflict' || code === 'settings_unavailable') return new SettingsError(code);
  return null;
}

/** Sends the failure without resident diagnostics or a revision that could overwrite concurrent edits on retry. */
export function settingsErrorResponse(error: SettingsError, requestId: string): Response {
  const { status, message } = SETTINGS_ERRORS[error.code];
  return Response.json({ error: { code: error.code, message, requestId, retryable: false } },
    { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
}
