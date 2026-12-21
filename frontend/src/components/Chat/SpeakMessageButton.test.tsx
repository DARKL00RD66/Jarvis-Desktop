import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/store', () => ({
  useAppStore: (selector: (state: { settings: { voiceOutputEnabled: boolean; voiceId: string; voiceBackend: string } }) => unknown) =>
    selector({ settings: { voiceOutputEnabled: true, voiceId: 'bm_lewis', voiceBackend: 'kokoro' } }),
}));
vi.mock('../../hooks/useTts', () => ({ useTts: vi.fn() }));

import { useTts } from '../../hooks/useTts';
import { SpeakMessageButton } from './SpeakMessageButton';

describe('read-aloud feedback', () => {
  it('shows pause and stop controls while this message is playing', () => {
    vi.mocked(useTts).mockReturnValue({
      available: true,
      backend: 'kokoro',
      state: 'speaking',
      speakingId: 'active-message',
      error: null,
      errorId: null,
      speak: vi.fn(async () => {}),
      pause: vi.fn(),
      resume: vi.fn(async () => {}),
      stop: vi.fn(),
      isLoading: false,
      isSpeaking: true,
      isPaused: false,
    });

    const markup = renderToStaticMarkup(
      <SpeakMessageButton messageId="active-message" content="Hello" />,
    );

    expect(markup).toContain('Pause reading message');
    expect(markup).toContain('Stop reading message');
  });

  it('shows a playback error beside the message that failed', () => {
    vi.mocked(useTts).mockReturnValue({
      available: true,
      backend: 'kokoro',
      state: 'idle',
      speakingId: null,
      error: 'Playback failed',
      errorId: 'failed-message',
      speak: vi.fn(async () => {}),
      pause: vi.fn(),
      resume: vi.fn(async () => {}),
      stop: vi.fn(),
      isLoading: false,
      isSpeaking: false,
      isPaused: false,
    });

    const failed = renderToStaticMarkup(
      <SpeakMessageButton messageId="failed-message" content="Hello" />,
    );
    const other = renderToStaticMarkup(
      <SpeakMessageButton messageId="other-message" content="Hello" />,
    );

    expect(failed).toContain('role="alert"');
    expect(failed).toContain('Playback failed');
    expect(other).not.toContain('Playback failed');
  });
});
