import type { ResearchSource } from './desktop';
import { safeExternalUrl } from './external-url';

export function researchSource(value: unknown): ResearchSource | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { url, retrievedAt } = value as Partial<ResearchSource>;
  const href = safeExternalUrl(url);
  if (!href || typeof retrievedAt !== 'number' || !Number.isSafeInteger(retrievedAt) || retrievedAt <= 0 || retrievedAt > 8.64e15) return undefined;
  const page = new URL(href);
  if (page.hostname !== 'en.wikipedia.org' || page.search || page.hash || !page.pathname.startsWith('/wiki/') || page.pathname.length <= 6) return undefined;
  return { url: href, retrievedAt };
}
