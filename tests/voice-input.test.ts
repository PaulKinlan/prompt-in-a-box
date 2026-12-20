import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import {
  appendTranscriptText,
  friendlyVoiceErrorMessage,
  isVoiceDictationSupported,
  VoiceDictationManager,
  type SpeechRecognitionLike,
} from '../src/voice-input';

interface MockClassList {
  set: Set<string>;
  toggle: (name: string, force?: boolean) => boolean;
  contains: (name: string) => boolean;
}

function createFakeButton() {
  const listeners = new Map<string, Array<(ev: unknown) => void>>();
  const attrs = new Map<string, string>();
  const set = new Set<string>();
  const classList: MockClassList = {
    set,
    toggle(name: string, force?: boolean) {
      const next = force !== undefined ? force : !set.has(name);
      if (next) set.add(name);
      else set.delete(name);
      return next;
    },
    contains: (name: string) => set.has(name),
  };

  return {
    disabled: false,
    title: '',
    classList,
    setAttribute: (k: string, v: string) => attrs.set(k, v),
    getAttribute: (k: string) => attrs.get(k) ?? null,
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = listeners.get(type) ?? [];
      listeners.set(type, list.filter((x) => x !== fn));
    },
    click: () => {
      for (const fn of listeners.get('click') ?? []) {
        fn({ preventDefault: () => {} });
      }
    },
  };
}

function createFakeTextarea(initial = '') {
  const listeners = new Map<string, Array<(ev: unknown) => void>>();
  let inputEvents = 0;

  return {
    value: initial,
    get inputEvents() {
      return inputEvents;
    },
    dispatchEvent: (ev: { type: string }) => {
      if (ev.type === 'input') inputEvents++;
      return true;
    },
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      const list = listeners.get(type) ?? [];
      listeners.set(type, list.filter((x) => x !== fn));
    },
    keydown: (key: string, extra: Record<string, boolean> = {}) => {
      let prevented = false;
      let stopped = false;
      const ev = {
        key,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        ...extra,
        preventDefault: () => {
          prevented = true;
        },
        stopPropagation: () => {
          stopped = true;
        },
      };
      for (const fn of listeners.get('keydown') ?? []) {
        fn(ev);
      }
      return { prevented, stopped };
    },
  };
}

function createFakeStatusEl() {
  const children: Array<{ className: string; textContent: string }> = [];
  return {
    style: { display: 'none' },
    textContent: '',
    ownerDocument: {
      createElement: () => ({
        className: '',
        textContent: '',
        setAttribute: () => {},
      }),
    },
    replaceChildren: () => {
      children.length = 0;
    },
    appendChild: (el: { className: string; textContent: string }) => {
      children.push(el);
    },
    children,
  };
}

describe('Studio voice dictation (src/voice-input.ts)', () => {
  const origSpeech = (globalThis as Record<string, unknown>).SpeechRecognition;
  const origWebkit = (globalThis as Record<string, unknown>).webkitSpeechRecognition;

  afterEach(() => {
    (globalThis as Record<string, unknown>).SpeechRecognition = origSpeech;
    (globalThis as Record<string, unknown>).webkitSpeechRecognition = origWebkit;
  });

  it('appendTranscriptText handles empty, spaced, newline, and trimmed inputs', () => {
    assert.equal(appendTranscriptText('', 'hello world'), 'hello world');
    assert.equal(appendTranscriptText('Group tabs', '  by domain  '), 'Group tabs by domain');
    assert.equal(appendTranscriptText('Line 1\n', 'Line 2'), 'Line 1\nLine 2');
    assert.equal(appendTranscriptText('Keep me ', '   '), 'Keep me ');
    assert.match(friendlyVoiceErrorMessage('not-allowed'), /Microphone access denied/i);
    assert.match(friendlyVoiceErrorMessage('audio-capture'), /No microphone detected/i);
  });

  it('disables button gracefully when SpeechRecognition is unsupported', () => {
    delete (globalThis as Record<string, unknown>).SpeechRecognition;
    delete (globalThis as Record<string, unknown>).webkitSpeechRecognition;
    assert.equal(isVoiceDictationSupported(), false);

    const mgr = new VoiceDictationManager();
    const btn = createFakeButton();
    const ta = createFakeTextarea();
    const status = createFakeStatusEl();

    mgr.bind({
      button: btn as unknown as HTMLButtonElement,
      textarea: ta as unknown as HTMLTextAreaElement,
      statusEl: status as unknown as HTMLElement,
    });

    assert.equal(btn.disabled, true);
    assert.match(btn.title, /not supported/i);
    assert.equal(btn.getAttribute('aria-pressed'), 'false');
  });

  it('handles final/interim results, single-active-session mutual exclusion, Escape stop, and permission errors', () => {
    const instances: Array<SpeechRecognitionLike & { started: boolean; stopped: boolean }> = [];
    class FakeRecognition implements SpeechRecognitionLike {
      continuous = false;
      interimResults = false;
      lang = '';
      onresult: SpeechRecognitionLike['onresult'] = null;
      onerror: SpeechRecognitionLike['onerror'] = null;
      onend: SpeechRecognitionLike['onend'] = null;
      started = false;
      stopped = false;
      start() {
        this.started = true;
      }
      stop() {
        this.stopped = true;
      }
    }

    (globalThis as Record<string, unknown>).webkitSpeechRecognition = class extends FakeRecognition {
      constructor() {
        super();
        instances.push(this);
      }
    };

    assert.equal(isVoiceDictationSupported(), true);

    const mgr = new VoiceDictationManager();
    const errors: string[] = [];

    const btn1 = createFakeButton();
    const ta1 = createFakeTextarea('Build a');
    const st1 = createFakeStatusEl();
    mgr.bind({
      button: btn1 as unknown as HTMLButtonElement,
      textarea: ta1 as unknown as HTMLTextAreaElement,
      statusEl: st1 as unknown as HTMLElement,
      onError: (m) => errors.push(m),
    });

    const btn2 = createFakeButton();
    const ta2 = createFakeTextarea();
    const st2 = createFakeStatusEl();
    mgr.bind({
      button: btn2 as unknown as HTMLButtonElement,
      textarea: ta2 as unknown as HTMLTextAreaElement,
      statusEl: st2 as unknown as HTMLElement,
      onError: (m) => errors.push(m),
    });

    // Start session 1
    btn1.click();
    assert.equal(mgr.isRecording(ta1 as unknown as HTMLTextAreaElement), true);
    assert.equal(btn1.classList.contains('is-recording'), true);
    assert.equal(st1.style.display, 'flex');

    // Deliver interim + final result
    instances[0].onresult?.({
      resultIndex: 0,
      results: {
        length: 2,
        0: { isFinal: true, length: 1, 0: { transcript: 'tab blocker' } },
        1: { isFinal: false, length: 1, 0: { transcript: 'for work hours' } },
      },
    });
    assert.equal(ta1.value, 'Build a tab blocker');
    assert.equal(ta1.inputEvents, 1);
    assert.equal(st1.children.some((c) => c.textContent === 'for work hours'), true);

    // Starting session 2 stops session 1 automatically
    btn2.click();
    assert.equal(instances[0].stopped, true);
    assert.equal(btn1.classList.contains('is-recording'), false);
    assert.equal(mgr.isRecording(ta2 as unknown as HTMLTextAreaElement), true);

    // Escape stops recording without bubbling out of dialogs
    const esc = ta2.keydown('Escape');
    assert.equal(esc.prevented, true);
    assert.equal(esc.stopped, true);
    assert.equal(mgr.isRecording(), false);

    // Re-start via Alt+V and trigger permission denied error
    const altV = ta2.keydown('v', { altKey: true });
    assert.equal(altV.prevented, true);
    assert.equal(mgr.isRecording(ta2 as unknown as HTMLTextAreaElement), true);
    instances[2].onerror?.({ error: 'not-allowed' });
    assert.equal(mgr.isRecording(), false);
    assert.match(errors[0] || '', /Microphone access denied/i);
  });
});
