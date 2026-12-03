import { join } from 'node:path';
import { stateRoot } from '../state/root.js';

/** Native Windows Onlook has its own ChatGPT login, separate from the desktop Codex app. */
export function nativeChatGptProfile(): string | undefined {
  return process.platform === 'win32' ? join(stateRoot(), 'chatgpt-profile') : undefined;
}
