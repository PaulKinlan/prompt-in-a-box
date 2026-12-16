import { obj, opt, str } from '@earendil-works/pi-schema';
import { defineTool } from './define';
import { readStateValue } from '../storage/state-keys';

export const storageGet = defineTool({
  description:
    'Read a named blob of state the prompt previously saved via storage_set. If key is omitted, defaults to "default". Returns the value or null.',
  parameters: obj({
    key: opt(str({ description: 'State key name. Defaults to "default".' })),
  }),
  execute: async ({ key }) => {
    return await readStateValue(key);
  },
});
