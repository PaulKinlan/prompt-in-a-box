import { int, num, obj, oneOf, opt } from '@earendil-works/pi-schema';
import { defineTool } from './define';
import { pageAccessGate, extractReadableMarkdown, countWords, resolveUrl } from '../page-reader';
import { sanitizeUntrustedText, wrapUntrustedBrowserData } from '../security/untrusted';

/**
 * Tab content extraction tool: reads rendered page content, metadata, headings,
 * and converts to structured Reader-Mode Markdown with untrusted fencing.
 */
export const tabRead = defineTool({
  description:
    'Read the rendered content of a tab (defaults to active tab if tabId is omitted): extracts title, description, headings, readable markdown, body text, and links.',
  parameters: obj({
    tabId: opt(num({ description: 'Tab ID to read. Defaults to the active tab if omitted.' })),
    id: opt(num({ description: 'Alias for tabId.' })),
    maxChars: opt(
      int({
        exclusiveMinimum: 0,
        maximum: 200_000,
        description: 'Cap text/markdown length. Default 30 000.',
      }),
    ),
    maxLength: opt(
      int({
        exclusiveMinimum: 0,
        maximum: 200_000,
        description: 'Alias for maxChars.',
      }),
    ),
    format: opt(
      oneOf(['markdown', 'text', 'both'] as const, {
        description: "Preferred content format: 'markdown' (default), 'text', or 'both'.",
      }),
    ),
  }),
  execute: async ({ tabId, id, maxChars, maxLength, format }) => {
    const resolvedTabId = tabId ?? id;
    const selectedFormat = format ?? 'markdown';
    const emptyBodyFields =
      selectedFormat === 'markdown'
        ? { markdown: '' }
        : selectedFormat === 'text'
        ? { content: '' }
        : { markdown: '', content: '' };

    const gate = await pageAccessGate(resolvedTabId, 'read tab content');
    if (!gate.ok) {
      return {
        id: gate.tab?.id,
        tabId: gate.tab?.id,
        title: sanitizeUntrustedText(gate.tab?.title || ''),
        url: sanitizeUntrustedText(gate.url || ''),
        description: '',
        metaDescription: '',
        headings: [],
        ...emptyBodyFields,
        excerpt: '',
        error: gate.error,
        blocked: true,
      };
    }

    const targetTabId = gate.tab.id!;
    const charCap = maxChars ?? maxLength ?? 30_000;

    // Discarded background tabs have no live DOM in memory; fast return metadata
    if (gate.tab.discarded) {
      return {
        id: targetTabId,
        tabId: targetTabId,
        title: sanitizeUntrustedText(gate.tab.title || ''),
        url: sanitizeUntrustedText(gate.url || ''),
        description: '',
        metaDescription: '',
        headings: [],
        ...emptyBodyFields,
        excerpt: '',
        discarded: true,
      };
    }

    const SCRIPT_TIMEOUT_MS = 4000;

    try {
      const injectionPromise = chrome.scripting.executeScript({
        target: { tabId: targetTabId },
        world: 'ISOLATED',
        args: [charCap],
        func: (cap: number) => {
          const doc = document;
          const metaDesc =
            doc.querySelector('meta[name="description"]')?.getAttribute('content') ||
            doc.querySelector('meta[property="og:description"]')?.getAttribute('content') ||
            doc.querySelector('meta[name="twitter:description"]')?.getAttribute('content') ||
            '';

          // Extract <head> metadata before cloning mainEl so it is never lost
          const canonical =
            doc.querySelector('link[rel="canonical"]')?.getAttribute('href')?.trim() || '';
          const byline =
            doc.querySelector('meta[name="author"]')?.getAttribute('content')?.trim() ||
            doc.querySelector('meta[property="article:author"]')?.getAttribute('content')?.trim() ||
            doc.querySelector('meta[name="twitter:creator"]')?.getAttribute('content')?.trim() ||
            '';
          const published =
            doc.querySelector('meta[property="article:published_time"]')?.getAttribute('content')?.trim() ||
            doc.querySelector('meta[name="publication_date"]')?.getAttribute('content')?.trim() ||
            doc.querySelector('meta[name="publish-date"]')?.getAttribute('content')?.trim() ||
            doc.querySelector('meta[name="date"]')?.getAttribute('content')?.trim() ||
            doc.querySelector('time[datetime]')?.getAttribute('datetime')?.trim() ||
            '';

          // Extract up to 25 visible headings
          const headingEls = Array.from(doc.querySelectorAll('h1, h2, h3')).slice(0, 25);
          const headings = headingEls
            .map((el) => ({
              level: el.tagName.toLowerCase(),
              text: (el.textContent || '').trim().replace(/\s+/g, ' '),
            }))
            .filter((h) => h.text.length > 0);

          const mainEl = doc.querySelector('main, article, [role="main"]') || doc.body || doc.documentElement;

          // FAST PATH: For summary inspection (cap <= 2000), avoid heavy DOM clone & 300KB HTML serialization
          if (cap <= 2000) {
            const rawText = (((mainEl as HTMLElement).innerText || doc.body?.innerText || '') as string)
              .replace(/\s+/g, ' ')
              .trim()
              .slice(0, cap * 2);
            return {
              title: doc.title || '',
              url: location.href,
              metaDescription: metaDesc,
              canonical,
              byline,
              published,
              headings,
              innerText: rawText,
              html: '',
              fast: true,
            };
          }

          // Full extraction path for deep reading
          const clone = mainEl.cloneNode(true) as HTMLElement;
          clone.querySelectorAll('script, style, noscript, svg, canvas, iframe').forEach((n) => n.remove());

          return {
            title: doc.title || '',
            url: location.href,
            metaDescription: metaDesc,
            canonical,
            byline,
            published,
            headings,
            innerText: (doc.body?.innerText || '').slice(0, 100_000),
            html: clone.outerHTML.slice(0, 300_000),
            fast: false,
          };
        },
      });

      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(
          () => reject(new Error(`Script injection timed out after ${SCRIPT_TIMEOUT_MS}ms`)),
          SCRIPT_TIMEOUT_MS,
        );
      });

      let injectionResult: Awaited<typeof injectionPromise>[number] | undefined;
      try {
        [injectionResult] = await Promise.race([injectionPromise, timeoutPromise]);
      } finally {
        if (timeoutId !== undefined) clearTimeout(timeoutId);
      }

      const raw = injectionResult?.result;
      if (!raw) {
        return {
          id: targetTabId,
          tabId: targetTabId,
          title: sanitizeUntrustedText(gate.tab.title || ''),
          url: sanitizeUntrustedText(gate.url || ''),
          description: '',
          metaDescription: '',
          headings: [],
          ...emptyBodyFields,
          excerpt: '',
          error: 'Failed to extract content from tab: script returned empty result',
        };
      }

      const pageUrl = raw.url || gate.url;
      const safeHeadings = (raw.headings || []).map((h) => ({
        level: h.level,
        text: sanitizeUntrustedText(h.text),
      }));

      if (raw.fast) {
        const resolvedCanonical = raw.canonical ? resolveUrl(raw.canonical, pageUrl) : pageUrl;
        const safeUrl = sanitizeUntrustedText(pageUrl);
        const safeCanonical = sanitizeUntrustedText(resolvedCanonical);
        const safeTitle = sanitizeUntrustedText(raw.title || gate.tab.title || 'Untitled');
        const safeDesc = sanitizeUntrustedText(raw.metaDescription || '');
        const safeByline = raw.byline ? sanitizeUntrustedText(raw.byline) : null;
        const safePublished = raw.published ? sanitizeUntrustedText(raw.published) : null;
        const safeExcerpt = sanitizeUntrustedText((raw.innerText || raw.metaDescription || '').slice(0, 600));
        const rawBody = (raw.innerText || '').slice(0, charCap);
        const fencedBody = rawBody ? wrapUntrustedBrowserData('tab_read', rawBody) : '';

        const output: Record<string, unknown> = {
          id: targetTabId,
          tabId: targetTabId,
          url: safeUrl,
          canonicalUrl: safeCanonical,
          title: safeTitle,
          description: safeDesc || safeExcerpt.slice(0, 200),
          metaDescription: safeDesc || null,
          meta: {
            description: safeDesc,
            canonical: safeCanonical,
            byline: safeByline,
            published: safePublished,
          },
          headings: safeHeadings,
          wordCount: countWords(raw.innerText),
          excerpt: safeExcerpt,
          links: [],
          untrusted: true,
        };

        if (selectedFormat === 'markdown' || selectedFormat === 'both') {
          output.markdown = fencedBody;
        }
        if (selectedFormat === 'text' || selectedFormat === 'both') {
          output.content = fencedBody;
        }

        return output;
      }

      const readable = extractReadableMarkdown(raw.html, {
        url: pageUrl,
        title: raw.title || gate.tab.title,
        maxBytes: charCap * 2,
      });

      const resolvedCanonical = raw.canonical
        ? resolveUrl(raw.canonical, pageUrl)
        : readable.canonicalUrl || pageUrl;
      const resolvedByline = raw.byline || readable.byline || null;
      const resolvedPublished = raw.published || readable.published || null;

      const safeUrl = sanitizeUntrustedText(pageUrl);
      const safeCanonical = sanitizeUntrustedText(resolvedCanonical);
      const safeTitle = sanitizeUntrustedText(readable.title || raw.title || gate.tab.title || 'Untitled');
      const safeDesc = sanitizeUntrustedText(raw.metaDescription || '');
      const safeByline = resolvedByline ? sanitizeUntrustedText(resolvedByline) : null;
      const safePublished = resolvedPublished ? sanitizeUntrustedText(resolvedPublished) : null;
      const safeExcerpt = sanitizeUntrustedText(
        (raw.innerText || readable.markdown || '').replace(/\s+/g, ' ').trim().slice(0, 600),
      );
      const safeLinks = readable.links.slice(0, 30).map((l) => ({
        text: sanitizeUntrustedText(l.text),
        href: sanitizeUntrustedText(l.href),
      }));

      const output: Record<string, unknown> = {
        id: targetTabId,
        tabId: targetTabId,
        url: safeUrl,
        canonicalUrl: safeCanonical,
        title: safeTitle,
        description: safeDesc,
        metaDescription: safeDesc || null,
        meta: {
          description: safeDesc,
          canonical: safeCanonical,
          byline: safeByline,
          published: safePublished,
        },
        headings: safeHeadings,
        wordCount: readable.wordCount,
        excerpt: safeExcerpt,
        links: safeLinks,
        untrusted: true,
      };

      if (selectedFormat === 'markdown' || selectedFormat === 'both') {
        const mdSlice = readable.markdown.slice(0, charCap);
        output.markdown = mdSlice ? wrapUntrustedBrowserData('tab_read', mdSlice) : '';
      }
      if (selectedFormat === 'text' || selectedFormat === 'both') {
        const textSlice = (raw.innerText || readable.markdown || '').slice(0, charCap);
        output.content = textSlice ? wrapUntrustedBrowserData('tab_read', textSlice) : '';
      }

      return output;
    } catch (err) {
      return {
        id: targetTabId,
        tabId: targetTabId,
        title: sanitizeUntrustedText(gate.tab.title || ''),
        url: sanitizeUntrustedText(gate.url || ''),
        description: '',
        metaDescription: '',
        headings: [],
        ...emptyBodyFields,
        excerpt: '',
        error: `Failed to read tab content: ${(err as Error).message}`,
        blocked: String(err).includes('ExtensionsSettings policy'),
        timedOut: String(err).includes('timed out'),
      };
    }
  },
});

/**
 * Capture page reader-mode tool: pure structured Markdown reader with metadata frontmatter.
 */
export const capturePage = defineTool({
  description:
    'Capture a clean reader-mode structured Markdown snapshot of a tab (defaults to active tab) with metadata frontmatter and top links.',
  parameters: obj({
    tabId: opt(num({ description: 'Tab ID to capture. Defaults to the active tab if omitted.' })),
    maxChars: opt(
      int({
        exclusiveMinimum: 0,
        maximum: 250_000,
        description: 'Cap Markdown text length. Default 50 000.',
      }),
    ),
  }),
  execute: async ({ tabId, maxChars }) => {
    const gate = await pageAccessGate(tabId, 'capture page reader-mode');
    if (!gate.ok) {
      return {
        error: gate.error,
        tabId: gate.tab?.id,
        url: gate.url ? sanitizeUntrustedText(gate.url) : gate.url,
      };
    }

    const targetTabId = gate.tab.id!;
    const charCap = maxChars ?? 50_000;

    if (gate.tab.discarded) {
      return {
        tabId: targetTabId,
        url: sanitizeUntrustedText(gate.url),
        title: sanitizeUntrustedText(gate.tab.title || ''),
        byline: undefined,
        published: undefined,
        wordCount: 0,
        markdown: '',
        links: [],
        discarded: true,
      };
    }

    const SCRIPT_TIMEOUT_MS = 4000;

    try {
      const injectionPromise = chrome.scripting.executeScript({
        target: { tabId: targetTabId },
        world: 'ISOLATED',
        func: () => {
          const doc = document;
          const canonical =
            doc.querySelector('link[rel="canonical"]')?.getAttribute('href')?.trim() || '';
          const byline =
            doc.querySelector('meta[name="author"]')?.getAttribute('content')?.trim() ||
            doc.querySelector('meta[property="article:author"]')?.getAttribute('content')?.trim() ||
            doc.querySelector('meta[name="twitter:creator"]')?.getAttribute('content')?.trim() ||
            '';
          const published =
            doc.querySelector('meta[property="article:published_time"]')?.getAttribute('content')?.trim() ||
            doc.querySelector('meta[name="publication_date"]')?.getAttribute('content')?.trim() ||
            doc.querySelector('meta[name="publish-date"]')?.getAttribute('content')?.trim() ||
            doc.querySelector('meta[name="date"]')?.getAttribute('content')?.trim() ||
            doc.querySelector('time[datetime]')?.getAttribute('datetime')?.trim() ||
            '';

          const mainEl = doc.querySelector('main, article, [role="main"]') || doc.body || doc.documentElement;
          const clone = mainEl.cloneNode(true) as HTMLElement;
          clone.querySelectorAll('script, style, noscript, svg, canvas, iframe').forEach((n) => n.remove());

          return {
            title: doc.title,
            url: location.href,
            canonical,
            byline,
            published,
            html: clone.outerHTML.slice(0, 400_000),
          };
        },
      });

      let timeoutId: ReturnType<typeof setTimeout> | undefined;
      const timeoutPromise = new Promise<never>((_, reject) => {
        timeoutId = setTimeout(
          () => reject(new Error(`Script injection timed out after ${SCRIPT_TIMEOUT_MS}ms`)),
          SCRIPT_TIMEOUT_MS,
        );
      });

      let injectionResult: Awaited<typeof injectionPromise>[number] | undefined;
      try {
        [injectionResult] = await Promise.race([injectionPromise, timeoutPromise]);
      } finally {
        if (timeoutId !== undefined) clearTimeout(timeoutId);
      }

      const raw = injectionResult?.result;
      if (!raw) {
        return { error: 'Failed to capture page: script returned empty result', tabId: targetTabId };
      }

      const pageUrl = raw.url || gate.url;
      const readable = extractReadableMarkdown(raw.html, {
        url: pageUrl,
        title: raw.title || gate.tab.title,
        maxBytes: charCap * 2,
      });

      const resolvedCanonical = raw.canonical
        ? resolveUrl(raw.canonical, pageUrl)
        : readable.source_url || pageUrl;
      const resolvedByline = raw.byline || readable.byline || null;
      const resolvedPublished = raw.published || readable.published || null;
      const mdSlice = readable.markdown.slice(0, charCap);

      return {
        tabId: targetTabId,
        url: sanitizeUntrustedText(resolvedCanonical),
        canonicalUrl: sanitizeUntrustedText(resolvedCanonical),
        title: sanitizeUntrustedText(readable.title),
        byline: resolvedByline ? sanitizeUntrustedText(resolvedByline) : null,
        published: resolvedPublished ? sanitizeUntrustedText(resolvedPublished) : null,
        wordCount: readable.wordCount,
        markdown: mdSlice ? wrapUntrustedBrowserData('capture_page', mdSlice) : '',
        links: readable.links.slice(0, 50).map((l) => ({
          text: sanitizeUntrustedText(l.text),
          href: sanitizeUntrustedText(l.href),
        })),
        untrusted: true,
      };
    } catch (err) {
      return {
        error: `Failed to capture page: ${(err as Error).message}`,
        tabId: targetTabId,
        url: sanitizeUntrustedText(gate.url),
      };
    }
  },
});
