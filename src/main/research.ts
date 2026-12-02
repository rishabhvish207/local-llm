import { randomUUID } from 'node:crypto';
import { application } from '../shared/branding';
import type { TextAttachment } from '../shared/desktop';
import { researchSource } from '../shared/research-source';

const wikipediaApi = 'https://en.wikipedia.org/w/api.php';
const sourceLimit = 4;

export async function searchWikipedia(input: unknown, version: string): Promise<TextAttachment[]> {
  if (typeof input !== 'string' || input.trim().length < 2 || input.length > 140 || /[\u0000-\u001f]/.test(input)) {
    throw new Error('Enter a Wikipedia query of 2 to 140 characters.');
  }
  const request = new URL(wikipediaApi);
  request.search = new URLSearchParams({
    action: 'query', format: 'json', formatversion: '2', generator: 'search', gsrsearch: input.trim(),
    gsrnamespace: '0', gsrlimit: String(sourceLimit), prop: 'extracts|info', inprop: 'url', exintro: '1',
    explaintext: '1', exchars: '900', exlimit: String(sourceLimit),
  }).toString();

  let raw: unknown;
  try {
    const response = await fetch(request, { redirect: 'error', signal: AbortSignal.timeout(12_000), headers: {
      Accept: 'application/json', 'User-Agent': application.name + '/' + version + ' (' + application.repository + ')',
    } });
    if (!response.ok || !response.body) throw new Error('Wikipedia did not return sources.');
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let json = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      json += value;
      if (json.length > 65_536) {
        await reader.cancel();
        throw new Error('Wikipedia returned too much data.');
      }
    }
    raw = JSON.parse(json);
  } catch {
    throw new Error('Wikipedia is unavailable. Check your internet connection and retry. Local chat is still available.');
  }

  if (!raw || typeof raw !== 'object' || 'error' in raw) throw new Error('Wikipedia could not complete this search.');
  const result = raw as { query?: { pages?: unknown } };
  if (!Array.isArray(result.query?.pages)) return [];
  const retrievedAt = Date.now();
  const sources: Array<{ rank: number; file: TextAttachment }> = [];
  for (const item of result.query.pages.slice(0, sourceLimit)) {
    const page = item as { ns?: unknown; index?: unknown; title?: unknown; extract?: unknown; fullurl?: unknown } | null;
    if (page?.ns !== 0 || typeof page.title !== 'string' || typeof page.extract !== 'string') continue;
    const source = researchSource({ url: page.fullurl, retrievedAt });
    const name = page.title.replace(/[/\\:\u0000-\u001f]/g, '_').trim().slice(0, 230);
    const text = page.extract.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').trim().slice(0, 1200);
    if (!source || !name || name === '.' || name === '..' || !text) continue;
    const rank = typeof page.index === 'number' ? page.index : sourceLimit + 1;
    sources.push({ rank, file: { id: randomUUID(), name, bytes: Buffer.byteLength(text), text, source } });
  }
  return sources.sort((a, b) => a.rank - b.rank).map(({ file }) => file);
}
