/**
 * Artifacts browser UI. Reads the artifact index from chrome.storage
 * directly (it's a plain key we control) and loads individual contents
 * on demand via the background SW so we reuse the OPFS module already
 * bundled there.
 */

import type { ArtifactIndexEntry, ArtifactKind, Artifact } from './artifacts';
import { getConfig } from './config';
import { isSafeNavigationUrl } from './security/ui-sanitizer';
import { escapeHtml } from './ui-shared';

const INDEX_KEY = '__pib_artifact_index';
const BASE64_RE = /^[a-z0-9+/=\s]+$/i;

// ─── State ──────────────────────────────────────────────────────────

interface Filters {
  kind: string;
  tag: string;
  search: string;
}

let index: ArtifactIndexEntry[] = [];
let openArtifact: Artifact | null = null;
let lastFocusedEl: HTMLElement | null = null;

const filters: Filters = { kind: '', tag: '', search: '' };

// ─── Helpers ────────────────────────────────────────────────────────

function $(id: string): HTMLElement {
  const el = document.getElementById(id);
  if (!el) throw new Error(`#${id} not found`);
  return el;
}

let toastTimer: ReturnType<typeof setTimeout> | null = null;
function toast(msg: string, kind: 'ok' | 'error' = 'ok'): void {
  const el = $('toast');
  el.textContent = msg;
  el.className = `toast show ${kind}`;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.className = 'toast';
  }, 2400);
}

function formatKB(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function formatTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
}

function isoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function kindBadgeClass(kind: ArtifactKind): string {
  if (kind.startsWith('image-')) return 'kind-image';
  if (kind === 'html') return 'kind-html';
  if (kind === 'json') return 'kind-json';
  return '';
}

// ─── Data loading ───────────────────────────────────────────────────

async function loadIndex(): Promise<void> {
  const stored = await chrome.storage.local.get(INDEX_KEY);
  index = (stored[INDEX_KEY] as ArtifactIndexEntry[] | undefined) ?? [];
  index.sort((a, b) => b.createdAt - a.createdAt);
}

async function loadArtifact(artifactId: string): Promise<Artifact | null> {
  const reply = await chrome.runtime.sendMessage({ type: 'get-artifact', artifactId });
  if (!reply || reply.error) return null;
  return reply as Artifact;
}

async function deleteArtifact(artifactId: string): Promise<void> {
  await chrome.runtime.sendMessage({ type: 'delete-artifact', artifactId });
}

async function clearAllArtifacts(): Promise<void> {
  await chrome.runtime.sendMessage({ type: 'clear-artifacts' });
}

// ─── Rendering ──────────────────────────────────────────────────────

function applyFilters(entries: ArtifactIndexEntry[]): ArtifactIndexEntry[] {
  const s = filters.search.toLowerCase();
  return entries.filter((e) => {
    if (filters.kind && e.kind !== filters.kind) return false;
    if (filters.tag && !(e.tags ?? []).includes(filters.tag)) return false;
    if (s) {
      const hay = `${e.title} ${e.preview ?? ''} ${e.sourceUrl ?? ''}`.toLowerCase();
      if (!hay.includes(s)) return false;
    }
    return true;
  });
}

function renderStats(): void {
  const now = Date.now();
  const today = isoDate(now);
  const weekAgo = now - 7 * 24 * 60 * 60 * 1000;
  const byKind = new Set<string>();
  let totalBytes = 0;
  let todayCount = 0;
  let weekCount = 0;
  for (const a of index) {
    byKind.add(a.kind);
    totalBytes += a.size;
    if (isoDate(a.createdAt) === today) todayCount++;
    if (a.createdAt >= weekAgo) weekCount++;
  }
  $('stat-total').textContent = index.length.toString();
  $('stat-today').textContent = todayCount.toString();
  $('stat-week').textContent = weekCount.toString();
  $('stat-kinds').textContent = byKind.size.toString();
  $('stat-size').textContent = formatKB(totalBytes);
}

function renderTagFilter(): void {
  const select = $('filter-tag') as HTMLSelectElement;
  const existing = select.value;
  const tags = new Set<string>();
  for (const a of index) for (const t of a.tags ?? []) tags.add(t);
  const sorted = Array.from(tags).sort();
  select.innerHTML = `<option value="">All</option>${sorted
    .map((t) => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`)
    .join('')}`;
  if (existing && sorted.includes(existing)) select.value = existing;
}

function renderList(): void {
  const filtered = applyFilters(index);
  const listEl = $('list');

  if (filtered.length === 0) {
    listEl.innerHTML = `<div class="empty">No artifacts match the current filters.</div>`;
    return;
  }

  // Group by ISO date.
  const groups = new Map<string, ArtifactIndexEntry[]>();
  for (const a of filtered) {
    const d = isoDate(a.createdAt);
    if (!groups.has(d)) groups.set(d, []);
    groups.get(d)!.push(a);
  }

  const dates = Array.from(groups.keys()).sort((a, b) => b.localeCompare(a));
  listEl.innerHTML = '';

  for (const d of dates) {
    const items = groups.get(d)!;
    const groupEl = document.createElement('div');
    groupEl.className = 'date-group';

    const h3 = document.createElement('h3');
    h3.textContent = `${d} (${items.length})`;
    groupEl.appendChild(h3);

    for (const a of items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'artifact';
      btn.dataset.id = a.artifactId;

      const badge = document.createElement('span');
      const badgeExtra = kindBadgeClass(a.kind);
      badge.className = badgeExtra ? `kind-badge ${badgeExtra}` : 'kind-badge';
      badge.textContent = a.kind;
      btn.appendChild(badge);

      const details = document.createElement('div');
      details.className = 'details';

      const title = document.createElement('div');
      title.className = 'title';
      title.textContent = a.title;
      details.appendChild(title);

      if (a.preview) {
        const preview = document.createElement('div');
        preview.className = 'preview';
        preview.textContent = a.preview;
        details.appendChild(preview);
      }
      btn.appendChild(details);

      const tagsEl = document.createElement('div');
      tagsEl.className = 'tags';
      for (const t of a.tags ?? []) {
        const tagSpan = document.createElement('span');
        tagSpan.textContent = t;
        tagsEl.appendChild(tagSpan);
      }
      btn.appendChild(tagsEl);

      const timeEl = document.createElement('div');
      timeEl.className = 'time';
      timeEl.textContent = formatTime(a.createdAt);
      btn.appendChild(timeEl);

      btn.addEventListener('click', () => {
        void openViewer(a.artifactId);
      });

      groupEl.appendChild(btn);
    }

    listEl.appendChild(groupEl);
  }
}

function render(): void {
  renderStats();
  renderTagFilter();
  renderList();
}

// ─── Minimal markdown renderer ──────────────────────────────────────

function renderMarkdown(md: string): string {
  const lines = md.split('\n');
  const out: string[] = [];
  let inCodeBlock = false;
  let inList: 'ul' | 'ol' | null = null;

  const flushList = () => {
    if (inList) {
      out.push(`</${inList}>`);
      inList = null;
    }
  };

  const inline = (s: string): string => {
    let r = escapeHtml(s);
    // Inline code
    r = r.replace(/`([^`]+)`/g, '<code>$1</code>');
    // Bold
    r = r.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    // Italic
    r = r.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
    // Links (only allow safe http/https/chrome-extension URLs)
    r = r.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_match, label: string, rawHref: string) => {
      const candidate = rawHref.replace(/&amp;/g, '&').trim();
      if (!isSafeNavigationUrl(candidate)) {
        return label;
      }
      return `<a href="${escapeHtml(candidate)}" target="_blank" rel="noreferrer noopener">${label}</a>`;
    });
    return r;
  };

  for (const raw of lines) {
    if (raw.startsWith('```')) {
      flushList();
      if (inCodeBlock) {
        out.push('</code></pre>');
        inCodeBlock = false;
      } else {
        out.push('<pre><code>');
        inCodeBlock = true;
      }
      continue;
    }
    if (inCodeBlock) {
      out.push(`${escapeHtml(raw)}\n`);
      continue;
    }

    if (/^\s*$/.test(raw)) {
      flushList();
      continue;
    }

    const h = raw.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      flushList();
      const n = h[1].length;
      out.push(`<h${n}>${inline(h[2])}</h${n}>`);
      continue;
    }

    const ul = raw.match(/^\s*[-*]\s+(.*)$/);
    if (ul) {
      if (inList !== 'ul') {
        flushList();
        out.push('<ul>');
        inList = 'ul';
      }
      out.push(`<li>${inline(ul[1])}</li>`);
      continue;
    }
    const ol = raw.match(/^\s*\d+\.\s+(.*)$/);
    if (ol) {
      if (inList !== 'ol') {
        flushList();
        out.push('<ol>');
        inList = 'ol';
      }
      out.push(`<li>${inline(ol[1])}</li>`);
      continue;
    }

    flushList();
    out.push(`<p>${inline(raw)}</p>`);
  }
  flushList();
  if (inCodeBlock) out.push('</code></pre>');
  return out.join('');
}

// ─── Viewer ─────────────────────────────────────────────────────────

async function openViewer(artifactId: string): Promise<void> {
  const a = await loadArtifact(artifactId);
  if (!a) {
    toast('Artifact not found — it may have been deleted.', 'error');
    return;
  }
  openArtifact = a;
  if ($('viewer').hidden) {
    lastFocusedEl = document.activeElement as HTMLElement | null;
  }

  // Deep linking sync
  if (window.location.hash !== `#${a.artifactId}`) {
    window.location.hash = a.artifactId;
  }

  $('v-title').textContent = a.title;
  const metaEl = $('v-meta');
  metaEl.textContent = `${new Date(a.createdAt).toLocaleString()} · ${a.kind} · ${formatKB(a.size)}`;
  if (a.sourceUrl && isSafeNavigationUrl(a.sourceUrl)) {
    metaEl.appendChild(document.createTextNode(' · '));
    const link = document.createElement('a');
    link.href = a.sourceUrl.trim();
    link.target = '_blank';
    link.rel = 'noreferrer noopener';
    link.textContent = 'source';
    metaEl.appendChild(link);
  }

  const body = $('v-body');
  body.className = 'viewer-body';
  body.innerHTML = '';
  if (a.kind === 'image-png' || a.kind === 'image-jpeg') {
    const mime = a.kind === 'image-png' ? 'image/png' : 'image/jpeg';
    if (typeof a.content === 'string' && BASE64_RE.test(a.content)) {
      const img = document.createElement('img');
      img.src = `data:${mime};base64,${a.content.replace(/\s+/g, '')}`;
      img.alt = a.title;
      body.appendChild(img);
    } else {
      const errDiv = document.createElement('div');
      errDiv.className = 'empty';
      errDiv.textContent = 'Invalid or corrupted image payload.';
      body.appendChild(errDiv);
    }
  } else if (a.kind === 'markdown') {
    body.classList.add('markdown');
    body.innerHTML = renderMarkdown(a.content);
  } else if (a.kind === 'json') {
    const pre = document.createElement('pre');
    try {
      pre.textContent = JSON.stringify(JSON.parse(a.content), null, 2);
    } catch {
      pre.textContent = a.content;
    }
    body.appendChild(pre);
  } else if (a.kind === 'html') {
    // Render HTML in a sandboxed iframe.
    const iframe = document.createElement('iframe');
    iframe.id = 'sandbox-frame';
    iframe.setAttribute('sandbox', 'allow-scripts');
    iframe.src = 'sandbox.html';
    iframe.style.width = '100%';
    iframe.style.height = '500px';
    iframe.style.border = 'none';
    iframe.onload = () => {
      iframe.contentWindow?.postMessage({ type: 'render', html: a.content }, '*');
    };
    body.appendChild(iframe);
  } else {
    const pre = document.createElement('pre');
    pre.textContent = a.content;
    body.appendChild(pre);
  }

  $('viewer').hidden = false;
  document.addEventListener('keydown', handleViewerFocusTrap);
  $('v-close').focus();
}

function handleViewerFocusTrap(ev: KeyboardEvent): void {
  if (ev.key !== 'Tab') return;
  const viewer = $('viewer');
  if (!viewer || viewer.hidden) return;
  const focusable = Array.from(
    viewer.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])',
    ),
  ).filter((el) => el.offsetParent !== null || el === document.activeElement);
  if (focusable.length === 0) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement as HTMLElement | null;
  if (ev.shiftKey) {
    if (!active || !viewer.contains(active) || active === first) {
      ev.preventDefault();
      last.focus();
    }
  } else if (!active || !viewer.contains(active) || active === last) {
    ev.preventDefault();
    first.focus();
  }
}

function closeViewer(): void {
  document.removeEventListener('keydown', handleViewerFocusTrap);
  $('viewer').hidden = true;
  openArtifact = null;
  // Clear both ?id= query param and #hash without reloading
  const url = new URL(window.location.href);
  let changed = false;
  if (url.searchParams.has('id')) {
    url.searchParams.delete('id');
    changed = true;
  }
  if (url.hash) {
    url.hash = '';
    changed = true;
  }
  if (changed) {
    history.replaceState(null, '', url.pathname + url.search);
  }
  if (lastFocusedEl && typeof lastFocusedEl.focus === 'function') {
    lastFocusedEl.focus();
    lastFocusedEl = null;
  }
}

async function copyOpenArtifact(): Promise<void> {
  if (!openArtifact) return;
  try {
    await navigator.clipboard.writeText(openArtifact.content);
    toast('Copied content to clipboard');
  } catch (err) {
    toast(`Failed to copy: ${(err as Error).message}`, 'error');
  }
}

function downloadOpenArtifact(): void {
  if (!openArtifact) return;
  const a = openArtifact;
  let blob: Blob;
  let filename: string;
  if (a.kind === 'image-png' || a.kind === 'image-jpeg') {
    const mime = a.kind === 'image-png' ? 'image/png' : 'image/jpeg';
    let bin: string;
    try {
      bin = atob(a.content.replace(/\s+/g, ''));
    } catch {
      toast('Invalid or corrupted image payload.', 'error');
      return;
    }
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    blob = new Blob([bytes], { type: mime });
    filename = `${slug(a.title)}.${a.kind === 'image-png' ? 'png' : 'jpg'}`;
  } else {
    const mime =
      a.kind === 'markdown' ? 'text/markdown'
      : a.kind === 'html' ? 'text/html'
      : a.kind === 'json' ? 'application/json'
      : 'text/plain';
    blob = new Blob([a.content], { type: mime });
    filename = `${slug(a.title)}.${a.kind === 'markdown' ? 'md' : a.kind === 'html' ? 'html' : a.kind === 'json' ? 'json' : 'txt'}`;
  }
  const url = URL.createObjectURL(blob);
  const el = document.createElement('a');
  el.href = url;
  el.download = filename;
  document.body.appendChild(el);
  el.click();
  document.body.removeChild(el);
  URL.revokeObjectURL(url);
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'artifact';
}

// ─── Wiring ─────────────────────────────────────────────────────────

async function refresh(): Promise<void> {
  await loadIndex();
  render();

  const params = new URLSearchParams(window.location.search);
  const idFromParam = params.get('id');
  const hash = window.location.hash.replace(/^#/, '');
  const targetId = idFromParam || hash;

  if (targetId) {
    void openViewer(targetId);
  }
}

function wireFilters(): void {
  const kind = $('filter-kind') as HTMLSelectElement;
  const tag = $('filter-tag') as HTMLSelectElement;
  const search = $('filter-search') as HTMLInputElement;
  kind.addEventListener('change', () => {
    filters.kind = kind.value;
    renderList();
  });
  tag.addEventListener('change', () => {
    filters.tag = tag.value;
    renderList();
  });
  search.addEventListener('input', () => {
    filters.search = search.value;
    renderList();
  });
}

function wireButtons(): void {
  $('refresh').addEventListener('click', () => {
    void refresh();
  });
  $('clearAll').addEventListener('click', async () => {
    if (!confirm('Delete every artifact? This removes files from OPFS and the index.')) return;
    await clearAllArtifacts();
    await refresh();
    toast('Cleared all artifacts.');
  });
  $('v-close').addEventListener('click', closeViewer);
  $('v-copy').addEventListener('click', () => {
    void copyOpenArtifact();
  });
  $('v-delete').addEventListener('click', async () => {
    if (!openArtifact) return;
    if (!confirm(`Delete "${openArtifact.title}"?`)) return;
    await deleteArtifact(openArtifact.artifactId);
    closeViewer();
    await refresh();
    toast('Deleted.');
  });
  $('v-download').addEventListener('click', downloadOpenArtifact);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !$('viewer').hidden) closeViewer();
  });
  $('viewer').addEventListener('click', (e) => {
    if ((e.target as HTMLElement).id === 'viewer') closeViewer();
  });

  window.addEventListener('hashchange', () => {
    const hash = window.location.hash.replace(/^#/, '');
    if (hash && (!openArtifact || openArtifact.artifactId !== hash)) {
      void openViewer(hash);
    } else if (!hash && openArtifact) {
      closeViewer();
    }
  });
}

async function applyUIConfig(): Promise<void> {
  const cfg = await getConfig();
  if (cfg.ui?.showArtifactStats === false) {
    try { $('stats').style.display = 'none'; } catch {}
  }
  if (cfg.ui?.showArtifactFilters === false) {
    const filtersBar = document.querySelector('.filters') as HTMLElement | null;
    if (filtersBar) filtersBar.style.display = 'none';
  }
  if (cfg.ui?.allowDeleteArtifacts === false) {
    try { $('clearAll').style.display = 'none'; } catch {}
    try { $('v-delete').style.display = 'none'; } catch {}
  }
  if (cfg.ui?.allowCopyArtifact === false) {
    try { $('v-copy').style.display = 'none'; } catch {}
  }
  if (cfg.ui?.allowDownloadArtifact === false) {
    try { $('v-download').style.display = 'none'; } catch {}
  }
  if (cfg.ui?.allowSettingsAccess === false) {
    try { $('navSettings').style.display = 'none'; } catch {}
  }
}

document.title = `${chrome.runtime.getManifest().name} — Artifacts`;
wireFilters();
wireButtons();
void applyUIConfig();
void refresh();
