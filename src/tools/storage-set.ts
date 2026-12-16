import { obj, str, unknown } from '@earendil-works/pi-schema';
import { defineTool } from './define';
import { recordAction } from '../action-history';
import { writeStateValue } from '../storage/state-keys';

const MAX_UNDO_PREVIOUS_VALUE_BYTES = 32_768;

function exceedsUndoValueCap(value: unknown): boolean {
  if (value === undefined) return false;
  try {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) return false;
    return new TextEncoder().encode(serialized).byteLength > MAX_UNDO_PREVIOUS_VALUE_BYTES;
  } catch {
    return true;
  }
}

export const storageSet = defineTool({
  description:
    'Save a named blob of state for future invocations. Value must be JSON-serialisable. Use storage_get to read it back.',
  parameters: obj({
    key: str({ minLength: 1 }),
    value: unknown(),
  }),
  execute: async ({ key, value }) => {
    const { fullKey, shortKey, hadPrevious, previousValue } = await writeStateValue(key, value);

    const previousTooLarge = hadPrevious && exceedsUndoValueCap(previousValue);
    if (!previousTooLarge) {
      let detail: string;
      if (typeof value === 'object' && value !== null) {
        try {
          detail = (JSON.stringify(value) ?? '').slice(0, 50);
        } catch {
          detail = '[unserializable object]';
        }
      } else {
        detail = String(value).slice(0, 50);
      }

      await recordAction({
        toolName: 'storage_set',
        label: `Updated state: "${shortKey}"`,
        detail,
        undo: {
          kind: 'storage_set',
          fullKey,
          hadPrevious,
          previousValue,
        },
      });
    }

    return previousTooLarge ? { ok: true, undoSkipped: true } : { ok: true };
  },
});
