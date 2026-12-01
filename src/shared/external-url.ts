export function safeExternalUrl(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048 || /[\u0000-\u001f\u007f\\]/.test(value)) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && url.hostname.includes('.') && !url.username && !url.password && !url.port) return url.href;
  } catch { /* malformed or relative URL */ }
  return undefined;
}
