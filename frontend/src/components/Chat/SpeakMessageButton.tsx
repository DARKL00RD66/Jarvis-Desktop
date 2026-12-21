import { Volume2, Square, Pause, Play } from 'lucide-react';
import { useTts } from '../../hooks/useTts';
import { useAppStore } from '../../lib/store';

interface Props {
  messageId: string;
  content: string;
}

/** Reads one assistant message aloud through the server's TTS backend. */
export function SpeakMessageButton({ messageId, content }: Props) {
  const voiceOutputEnabled = useAppStore((s) => s.settings.voiceOutputEnabled);
  const voiceId = useAppStore((s) => s.settings.voiceId);
  const voiceBackend = useAppStore((s) => s.settings.voiceBackend);
  const { speak, pause, resume, stop, speakingId, available, state, error, errorId } = useTts();

  if (!voiceOutputEnabled || !available) return null;

  // Playback is global, so these controls appear only on the message that
  // currently owns the shared audio resource.
  const isMine = speakingId === messageId;
  const isActive = isMine && (state === 'loading' || state === 'speaking' || state === 'paused');
  const messageError = errorId === messageId ? error : null;

  const handlePrimaryAction = () => {
    if (!isMine) {
      void speak(messageId, content, voiceId || undefined, voiceBackend || undefined);
    } else if (state === 'loading') {
      stop();
    } else if (state === 'speaking') {
      pause();
    } else if (state === 'paused') {
      void resume();
    }
  };

  const primaryTitle = messageError || (
    isMine && state === 'loading' ? 'Synthesizing...'
      : isMine && state === 'speaking' ? 'Pause'
        : isMine && state === 'paused' ? 'Resume'
          : 'Read aloud'
  );

  return (
    <>
      <button
        type="button"
        onClick={handlePrimaryAction}
        className="p-1 rounded opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
        style={{
          color: isActive ? 'var(--color-accent)' : 'var(--color-text-tertiary)',
          opacity: isActive ? 1 : undefined,
        }}
        title={primaryTitle}
        aria-label={
          isMine && state === 'loading' ? 'Stop synthesis'
            : isMine && state === 'speaking' ? 'Pause reading message'
              : isMine && state === 'paused' ? 'Resume reading message'
                : 'Read message aloud'
        }
      >
        {isMine && state === 'loading' ? <Square size={14} />
          : isMine && state === 'speaking' ? <Pause size={14} />
            : isMine && state === 'paused' ? <Play size={14} />
              : <Volume2 size={14} />}
      </button>
      {isMine && (state === 'speaking' || state === 'paused') && (
        <button
          type="button"
          onClick={stop}
          className="p-1 rounded opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer"
          style={{ color: 'var(--color-text-tertiary)', opacity: 1 }}
          title="Stop reading"
          aria-label="Stop reading message"
        >
          <Square size={14} />
        </button>
      )}
      {messageError && (
        <span role="alert" className="text-xs" style={{ color: 'var(--color-error)' }}>
          {messageError}
        </span>
      )}
    </>
  );
}
