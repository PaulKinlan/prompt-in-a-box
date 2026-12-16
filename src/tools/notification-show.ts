import { obj, opt, str } from '@earendil-works/pi-schema';
import { defineTool } from './define';

export const notificationShow = defineTool({
  description:
    'Send a single desktop notification to the user. Keep titles short (<= 80 chars) and bodies concise (<= 400 chars).',
  parameters: obj({
    title: str({ maxLength: 80 }),
    body: str({ maxLength: 400 }),
    artifactId: opt(str({ description: 'Optional ID of the artifact this relates to' })),
  }),
  execute: async ({ title, body, artifactId }) => {
    const id = artifactId ? `artifact-${artifactId}` : `pib-${Date.now()}`;
    await chrome.notifications.create(id, {
      type: 'basic',
      iconUrl: chrome.runtime.getURL('icon.png'),
      title: title.slice(0, 80),
      message: body.slice(0, 400),
    });
    return { id };
  },
});
