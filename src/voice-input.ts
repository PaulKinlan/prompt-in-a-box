/**
 * Zero-dependency Web Speech API voice dictation controller for Extension Studio.
 *
 * Supports continuous recognition with live interim previews, clean final-text
 * appending, mutual exclusion across multiple inputs, keyboard shortcuts
 * (Alt+V or Cmd/Ctrl+Shift+M to toggle, Escape to stop without closing modals),
 * and graceful degradation when SpeechRecognition is unavailable.
 */

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionErrorEventLike {
  error: string;
  message?: string;
}

export interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort?: () => void;
}

export type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

function getSpeechRecognitionCtor(): SpeechRecognitionCtor | null {
  const g = globalThis as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor;
    webkitSpeechRecognition?: SpeechRecognitionCtor;
  };
  return g.SpeechRecognition ?? g.webkitSpeechRecognition ?? null;
}

export function isVoiceDictationSupported(): boolean {
  return typeof getSpeechRecognitionCtor() === 'function';
}

/**
 * Joins trimmed spoken transcript text onto an existing input value with a
 * single space when needed, preserving trailing whitespace/newlines.
 */
export function appendTranscriptText(existing: string, spoken: string): string {
  const cleanSpoken = (spoken || '').trim();
  if (!cleanSpoken) return existing;
  if (!existing) return cleanSpoken;
  if (/\s$/.test(existing)) {
    return `${existing}${cleanSpoken}`;
  }
  return `${existing} ${cleanSpoken}`;
}

export function friendlyVoiceErrorMessage(errorCode: string): string {
  switch (errorCode) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone access denied. Allow microphone access for this extension in Chrome settings.';
    case 'audio-capture':
      return 'No microphone detected. Check your audio input device and try again.';
    case 'network':
      return 'Speech recognition requires network access.';
    case 'no-speech':
      return 'No speech detected — still listening…';
    case 'aborted':
      return '';
    default:
      return errorCode ? `Voice dictation error: ${errorCode}` : 'Voice dictation stopped unexpectedly.';
  }
}

export interface VoiceBindingOptions {
  button: HTMLButtonElement;
  textarea: HTMLTextAreaElement;
  statusEl?: HTMLElement | null;
  lang?: string;
  onError?: (message: string) => void;
  onStateChange?: (recording: boolean) => void;
}

interface ActiveVoiceSession {
  options: VoiceBindingOptions;
  recognition: SpeechRecognitionLike;
  stoppedByUser: boolean;
  fatalError: boolean;
  restartCount: number;
}

const MAX_AUTO_RESTARTS = 20;

export class VoiceDictationManager {
  private active: ActiveVoiceSession | null = null;

  public isRecording(textarea?: HTMLTextAreaElement): boolean {
    if (!this.active) return false;
    if (textarea) return this.active.options.textarea === textarea;
    return true;
  }

  public stopAll(): void {
    const session = this.active;
    if (!session) return;
    session.stoppedByUser = true;
    this.active = null;
    this.applyUiState(session.options, false, '');
    try {
      session.recognition.onresult = null;
      session.recognition.onerror = null;
      session.recognition.onend = null;
      session.recognition.stop();
    } catch {
      // Ignore already-stopped recognition errors
    }
    session.options.onStateChange?.(false);
  }

  public bind(options: VoiceBindingOptions): () => void {
    const { button, textarea } = options;

    if (!isVoiceDictationSupported()) {
      button.disabled = true;
      button.title = 'Voice dictation is not supported in this browser';
      button.setAttribute('aria-pressed', 'false');
      if (options.statusEl) {
        options.statusEl.style.display = 'none';
      }
      return () => {};
    }

    button.setAttribute('aria-pressed', 'false');

    const toggle = () => {
      if (this.isRecording(textarea)) {
        this.stopAll();
      } else {
        this.startSession(options);
      }
    };

    const onClick = (ev: Event) => {
      ev.preventDefault();
      toggle();
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && this.isRecording(textarea)) {
        ev.preventDefault();
        ev.stopPropagation();
        this.stopAll();
        return;
      }

      const isAltV = ev.altKey && !ev.ctrlKey && !ev.metaKey && ev.key.toLowerCase() === 'v';
      const isModShiftM =
        (ev.metaKey || ev.ctrlKey) && ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === 'm';

      if (isAltV || isModShiftM) {
        ev.preventDefault();
        toggle();
      }
    };

    button.addEventListener('click', onClick);
    textarea.addEventListener('keydown', onKeyDown);

    return () => {
      if (this.isRecording(textarea)) {
        this.stopAll();
      }
      button.removeEventListener('click', onClick);
      textarea.removeEventListener('keydown', onKeyDown);
    };
  }

  private startSession(options: VoiceBindingOptions): void {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      options.onError?.('Voice dictation is not supported in this browser.');
      return;
    }

    // Ensure only one microphone session is active at a time
    if (this.active) {
      this.stopAll();
    }

    let recognition: SpeechRecognitionLike;
    try {
      recognition = new Ctor();
    } catch (err) {
      options.onError?.(
        `Could not start voice dictation: ${err instanceof Error ? err.message : String(err)}`,
      );
      return;
    }

    const navLang =
      typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en-US';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = options.lang || navLang;

    const session: ActiveVoiceSession = {
      options,
      recognition,
      stoppedByUser: false,
      fatalError: false,
      restartCount: 0,
    };

    recognition.onresult = (event) => {
      if (this.active !== session) return;

      let finalText = '';
      let interimText = '';

      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const piece = res?.[0]?.transcript ?? '';
        if (!piece) continue;
        if (res.isFinal) {
          finalText += piece;
        } else {
          interimText += piece;
        }
      }

      if (finalText.trim()) {
        const ta = options.textarea;
        ta.value = appendTranscriptText(ta.value, finalText);
        if (typeof Event === 'function') {
          ta.dispatchEvent(new Event('input', { bubbles: true }));
        }
      }

      this.applyUiState(options, true, interimText.trim());
    };

    recognition.onerror = (event) => {
      if (this.active !== session) return;
      const code = event?.error || '';
      if (code === 'no-speech') {
        this.applyUiState(options, true, 'No speech detected — still listening…');
        return;
      }
      if (code === 'aborted') {
        return;
      }
      session.fatalError = true;
      const msg = friendlyVoiceErrorMessage(code);
      this.stopAll();
      if (msg) {
        options.onError?.(msg);
      }
    };

    recognition.onend = () => {
      if (this.active !== session) return;
      if (session.stoppedByUser || session.fatalError) {
        this.stopAll();
        return;
      }
      if (session.restartCount >= MAX_AUTO_RESTARTS) {
        this.stopAll();
        return;
      }
      session.restartCount += 1;
      try {
        recognition.start();
        this.applyUiState(options, true, '');
      } catch {
        this.stopAll();
      }
    };

    this.active = session;
    this.applyUiState(options, true, '');
    options.onStateChange?.(true);

    try {
      recognition.start();
    } catch (err) {
      this.stopAll();
      options.onError?.(
        `Could not start voice dictation: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private applyUiState(options: VoiceBindingOptions, active: boolean, interim: string): void {
    options.button.classList.toggle('is-recording', active);
    options.button.setAttribute('aria-pressed', active ? 'true' : 'false');

    const statusEl = options.statusEl;
    if (!statusEl) return;

    if (!active) {
      statusEl.style.display = 'none';
      statusEl.replaceChildren();
      return;
    }

    statusEl.style.display = 'flex';
    statusEl.replaceChildren();

    const doc = statusEl.ownerDocument ?? globalThis.document;
    if (!doc) {
      statusEl.textContent = interim ? `Listening… ${interim}` : 'Listening…';
      return;
    }

    const dot = doc.createElement('span');
    dot.className = 'voice-dot';
    dot.setAttribute('aria-hidden', 'true');

    const label = doc.createElement('span');
    label.className = 'voice-status-label';
    label.textContent = 'Listening…';

    statusEl.appendChild(dot);
    statusEl.appendChild(label);

    if (interim) {
      const preview = doc.createElement('span');
      preview.className = 'voice-interim';
      preview.textContent = interim;
      statusEl.appendChild(preview);
    }
  }
}
