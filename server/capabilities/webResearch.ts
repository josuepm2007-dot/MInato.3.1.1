import { safeFetch } from '../netGuard.ts';
import type { AnalyzedUploadRecord, StoredDocumentItem } from '../types.ts';

export interface DocumentSearchHit {
  docId: string;
  filename: string;
  score: number;
  snippet: string;
  lineStart: number;
  lineEnd: number;
  sourceKind: 'upload' | 'stored_document';
}

export interface DocumentSearchSummary {
  queryTokens: string[];
  searchedDocs: number;
  hits: DocumentSearchHit[];
}

export interface WebResearchFetchResult {
  ok: boolean;
  url: string;
  status?: number;
  contentType?: string;
  title?: string;
  excerpt: string;
  fetchedAt: string;
  truncated?: boolean;
  error?: string;
}

const STOP_WORDS = new Set([
  'para',
  'como',
  'este',
  'esta',
  'esto',
  'esos',
  'esas',
  'pero',
  'sobre',
  'entre',
  'desde',
  'hasta',
  'donde',
  'cuando',
  'cual',
  'with',
  'from',
  'that',
  'this',
  'what',
  'when',
  'where',
  'which',
  'have',
  'will',
  'into',
  'about',
  'your',
]);

export function tokenizeResearchQuery(text: string): string[] {
  const normalized = String(text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  const rawTokens = normalized.match(/[a-z0-9_.-]{3,}/g) || [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tok of rawTokens) {
    if (STOP_WORDS.has(tok) || seen.has(tok)) continue;
    seen.add(tok);
    out.push(tok);
    if (out.length >= 24) break;
  }
  return out;
}

export function searchDocumentRecords(
  query: string,
  uploadedRecords: AnalyzedUploadRecord[],
  docRecords: StoredDocumentItem[],
  options?: { maxHits?: number; maxSnippetChars?: number }
): DocumentSearchSummary {
  const maxHits = Math.max(1, options?.maxHits ?? 8);
  const maxSnippetChars = Math.max(120, options?.maxSnippetChars ?? 750);
  const queryTokens = tokenizeResearchQuery(query);

  const sources: Array<{
    id: string;
    filename: string;
    text: string;
    sourceKind: 'upload' | 'stored_document';
  }> = [];

  for (const u of uploadedRecords) {
    const text = u.extractedText || u.extractedPreview || '';
    sources.push({
      id: u.id,
      filename: u.filename,
      text,
      sourceKind: 'upload',
    });
  }
  for (const d of docRecords) {
    const text = d.extractedText || d.extractedPreview || '';
    sources.push({
      id: d.id,
      filename: d.filename,
      text,
      sourceKind: 'stored_document',
    });
  }

  const hits: DocumentSearchHit[] = [];
  for (const src of sources) {
    const cleanText = String(src.text || '').trim();
    if (!cleanText) continue;

    const lines = cleanText.split(/\r?\n/);
    const windowSize = 6;
    let bestWindow: {
      score: number;
      lineStart: number;
      lineEnd: number;
      snippet: string;
    } | null = null;

    if (lines.length <= windowSize || queryTokens.length === 0) {
      const snippet = cleanText.slice(0, maxSnippetChars);
      hits.push({
        docId: src.id,
        filename: src.filename,
        score: queryTokens.length === 0 ? 1 : 0.5,
        snippet,
        lineStart: 1,
        lineEnd: Math.min(lines.length, windowSize),
        sourceKind: src.sourceKind,
      });
      continue;
    }

    const foundWindows: Array<{
      score: number;
      lineStart: number;
      lineEnd: number;
      snippet: string;
    }> = [];

    for (let i = 0; i < lines.length; i += 3) {
      const end = Math.min(lines.length, i + windowSize);
      const chunk = lines.slice(i, end).join('\n').trim();
      if (!chunk) continue;
      const chunkLower = chunk
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      const filenameLower = src.filename.toLowerCase();
      let score = 0;
      for (const tok of queryTokens) {
        if (chunkLower.includes(tok)) score += 2;
        if (filenameLower.includes(tok)) score += 0.5;
      }
      if (score > 0) {
        foundWindows.push({
          score,
          lineStart: i + 1,
          lineEnd: end,
          snippet: chunk.slice(0, maxSnippetChars),
        });
      }
      if (!bestWindow || score > bestWindow.score) {
        bestWindow = {
          score,
          lineStart: i + 1,
          lineEnd: end,
          snippet: chunk.slice(0, maxSnippetChars),
        };
      }
    }

    foundWindows.sort((a, b) => b.score - a.score);
    const chosen = foundWindows.slice(0, 2);
    if (chosen.length === 0 && bestWindow) {
      chosen.push(bestWindow);
    }

    for (const win of chosen) {
      hits.push({
        docId: src.id,
        filename: src.filename,
        score: Number(win.score.toFixed(2)),
        snippet: win.snippet,
        lineStart: win.lineStart,
        lineEnd: win.lineEnd,
        sourceKind: src.sourceKind,
      });
    }
  }

  hits.sort((a, b) => b.score - a.score);
  return {
    queryTokens,
    searchedDocs: sources.length,
    hits: hits.slice(0, maxHits),
  };
}

export function extractResearchUrls(text: string, maxUrls = 2): string[] {
  const matches = String(text || '').match(/https:\/\/[^\s"'<>()[\]]+/gi) || [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of matches) {
    const cleaned = raw.replace(/[.,;:!?]+$/, '');
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol !== 'https:') continue;
      const normalized = parsed.toString();
      if (seen.has(normalized)) continue;
      seen.add(normalized);
      out.push(normalized);
      if (out.length >= maxUrls) break;
    } catch {
      continue;
    }
  }
  return out;
}

export function stripHtmlToReadableText(html: string): { title?: string; text: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch
    ? titleMatch[1].replace(/\s+/g, ' ').trim().slice(0, 160)
    : undefined;

  const text = html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
    .replace(/<noscript\b[^<]*(?:(?!<\/noscript>)<[^<]*)*<\/noscript>/gi, ' ')
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article|blockquote|br)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { title, text };
}

export async function webFetchForResearch(
  rawUrl: string,
  options?: { timeoutMs?: number; maxChars?: number; signal?: AbortSignal }
): Promise<WebResearchFetchResult> {
  const timeoutMs = Math.max(1_500, Math.min(20_000, options?.timeoutMs ?? 8_000));
  const maxChars = Math.max(400, Math.min(12_000, options?.maxChars ?? 3_500));
  const fetchedAt = new Date().toISOString();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = () => controller.abort();
  options?.signal?.addEventListener('abort', onExternalAbort, { once: true });

  try {
    const res = await safeFetch(
      rawUrl,
      {
        method: 'GET',
        headers: {
          Accept: 'text/html, text/plain, application/json, text/markdown;q=0.9',
          'User-Agent': 'Minato-AI-Studio-Research/3.1 (+read-only)',
        },
        signal: controller.signal,
      },
      {
        allowLocal: false,
        allowRedirects: false,
      }
    );

    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    const rawBody = (await res.text()).slice(0, 160_000);
    if (!res.ok) {
      return {
        ok: false,
        url: rawUrl,
        status: res.status,
        contentType,
        excerpt: '',
        fetchedAt,
        error: `HTTP ${res.status} al consultar ${rawUrl}`,
      };
    }

    if (contentType.includes('text/html') || /<html[\s>]/i.test(rawBody.slice(0, 400))) {
      const stripped = stripHtmlToReadableText(rawBody);
      return {
        ok: true,
        url: rawUrl,
        status: res.status,
        contentType,
        title: stripped.title,
        excerpt: stripped.text.slice(0, maxChars),
        fetchedAt,
        truncated: stripped.text.length > maxChars,
      };
    }

    return {
      ok: true,
      url: rawUrl,
      status: res.status,
      contentType,
      excerpt: rawBody.slice(0, maxChars).trim(),
      fetchedAt,
      truncated: rawBody.length > maxChars,
    };
  } catch (err: unknown) {
    return {
      ok: false,
      url: rawUrl,
      excerpt: '',
      fetchedAt,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timer);
    options?.signal?.removeEventListener('abort', onExternalAbort);
  }
}
