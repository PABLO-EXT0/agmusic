function normalizeErrorText(message: string): string {
  const trimmed = message.trim();
  if (!trimmed) {
    return 'Unknown error';
  }
  if (
    trimmed.includes('not a bot') ||
    trimmed.includes('Sign in to confirm') ||
    trimmed.includes('LOGIN_REQUIRED')
  ) {
    return 'YouTube requested sign-in (bot check). Sign in to YouTube Music in Settings for reliable playback & downloads.';
  }
  return trimmed;
}

/** Converts an unknown thrown value into a concise user-facing error message. */
export function toErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    return normalizeErrorText(err.message);
  }
  if (typeof err === 'string') {
    return normalizeErrorText(err);
  }
  if (typeof err === 'object' && err !== null) {
    const record = err as Record<string, unknown>;
    if (typeof record.message === 'string' && record.message.trim()) {
      return normalizeErrorText(record.message);
    }
    if (typeof record.error === 'string' && record.error.trim()) {
      return normalizeErrorText(record.error);
    }
    try {
      return JSON.stringify(err);
    } catch {
      return 'Unexpected error';
    }
  }
  return normalizeErrorText(String(err));
}

/** Builds a stable composite key for plugin-scoped media items. */
export function mediaKey(pluginId: string, id: string): string {
  return `${pluginId}:${id}`;
}
