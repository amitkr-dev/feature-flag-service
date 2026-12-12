export function redactSensitiveUrl(url: string): string {
  return url.replace(/([?&]apiKey=)[^&]*/gi, '$1[REDACTED]');
}
