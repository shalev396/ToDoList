import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  ArrowRight,
  CircleHelp,
  Lightbulb,
  SendHorizontal,
  Sparkles,
  Square,
  SquareCheckBig,
  X,
} from 'lucide-react';
import { useAiKey } from '@/api/queries/whiteboards';
import { Button } from '@/components/ui/button';
import { isRtl } from '@/features/whiteboards/direction';
import { useLanguage } from '@/hooks/useLanguage';
import { cn } from '@/lib/utils';
import { pathTo, ROUTES } from '@/router/routes';
import { TUTOR_MODELS, type TutorAction, type TutorErrorCode } from '@api-types/ai';

export interface TutorMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  error?: TutorErrorCode;
  /** Seconds to the first stroke, and the step's cost in US dollars. */
  timing?: { first: number | null; cost: number | null };
}

const QUICK: readonly { action: TutorAction; icon: typeof Lightbulb }[] = [
  { action: 'next', icon: ArrowRight },
  { action: 'hint', icon: Lightbulb },
  { action: 'check', icon: SquareCheckBig },
  { action: 'explain', icon: CircleHelp },
];

function NoKey({ children }: { children?: ReactNode }) {
  const { t } = useTranslation();
  const { language } = useLanguage();
  return (
    <div className="flex flex-col items-start gap-3 text-sm">
      <p className="font-medium">{t('whiteboards.tutor.noKeyTitle')}</p>
      <p className="text-pretty text-muted-foreground">{t('whiteboards.tutor.noKeyBody')}</p>
      <Button asChild size="sm">
        <Link to={pathTo(ROUTES.AI, language)}>{t('whiteboards.tutor.addKey')}</Link>
      </Button>
      <p className="text-pretty text-muted-foreground">{t('whiteboards.tutor.ownClaude')}</p>
      <Link
        to={pathTo(ROUTES.AGENT_KEYS, language)}
        className="text-sm text-primary underline-offset-4 hover:underline"
      >
        {t('whiteboards.tutor.connectClaude')}
      </Link>
      {children}
    </div>
  );
}

/** The tutor beside the board: what was said, the four one-step buttons, and the question box. */
export function TutorPanel({
  workspaceId,
  messages,
  busy,
  onAsk,
  onStop,
  onClose,
}: {
  workspaceId: string;
  messages: readonly TutorMessage[];
  busy: boolean;
  onAsk: (action: TutorAction, prompt: string) => void;
  onStop: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { data: key } = useAiKey(workspaceId);
  const [prompt, setPrompt] = useState('');
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'nearest' });
  }, [messages]);

  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    const text = prompt.trim();
    if (text === '' || busy) {
      return;
    }
    setPrompt('');
    onAsk('ask', text);
  };
  const model = TUTOR_MODELS.find(({ id }) => id === key?.model)?.label;

  return (
    <aside
      aria-label={t('whiteboards.tutor.title')}
      className="flex h-[45%] w-full shrink-0 flex-col border-t bg-card md:h-auto md:w-80 md:border-s md:border-t-0 xl:w-96"
    >
      <header className="flex items-center gap-2 border-b px-3 py-1.5">
        <Sparkles className="size-4 text-primary" aria-hidden="true" />
        <h2 className="text-sm font-semibold">{t('whiteboards.tutor.title')}</h2>
        {key?.connected === true ? (
          <span className="truncate text-xs text-muted-foreground">{model}</span>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="ms-auto"
          aria-label={t('whiteboards.tutor.close')}
          onClick={onClose}
        >
          <X />
        </Button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto p-3" aria-live="polite">
        {key?.connected === false ? (
          <NoKey />
        ) : messages.length === 0 ? (
          <p className="text-sm text-pretty text-muted-foreground">
            {t('whiteboards.tutor.empty')}
          </p>
        ) : (
          <ul className="flex flex-col gap-3">
            {messages.map((message) => (
              <li
                key={message.id}
                dir={isRtl(message.text) ? 'rtl' : undefined}
                className={cn(
                  'text-sm text-pretty whitespace-pre-wrap',
                  message.role === 'user' && 'self-end rounded-lg bg-sunken px-3 py-2',
                )}
              >
                {message.text}
                {message.error === undefined ? null : (
                  <p role="alert" className="text-destructive">
                    {t(`whiteboards.tutor.errors.${message.error}`)}
                  </p>
                )}
                {typeof message.timing?.first !== 'number' ? null : (
                  <p className="mt-1 text-xs text-muted-foreground">
                    {t('whiteboards.tutor.timing', { seconds: message.timing.first.toFixed(1) })}
                    {message.timing.cost === null ? '' : ` · $${message.timing.cost.toFixed(4)}`}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
        {busy ? (
          <p className="mt-3 animate-pulse text-sm text-muted-foreground motion-reduce:animate-none">
            {t('whiteboards.tutor.writing')}
          </p>
        ) : null}
        <div ref={end} />
      </div>

      {key?.connected === false ? null : (
        <div className="flex flex-col gap-2 border-t p-3">
          <div className="grid grid-cols-2 gap-1.5">
            {QUICK.map(({ action, icon: Icon }) => (
              <Button
                key={action}
                type="button"
                variant="outline"
                size="sm"
                disabled={busy}
                onClick={() => {
                  onAsk(action, prompt.trim());
                  setPrompt('');
                }}
              >
                <Icon
                  aria-hidden="true"
                  className={action === 'next' ? 'rtl:-scale-x-100' : undefined}
                />
                {t(`whiteboards.tutor.actions.${action}`)}
              </Button>
            ))}
          </div>
          <form onSubmit={submit} className="flex items-end gap-2">
            <textarea
              dir="auto"
              rows={2}
              maxLength={4000}
              value={prompt}
              aria-label={t('whiteboards.tutor.prompt')}
              placeholder={t('whiteboards.tutor.prompt')}
              className="min-h-11 min-w-0 flex-1 resize-none rounded-md border bg-background px-3 py-2 text-base outline-none focus-visible:ring-2 focus-visible:ring-ring md:text-sm"
              onChange={(event) => {
                setPrompt(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  submit();
                }
              }}
            />
            {busy ? (
              <Button
                type="button"
                size="icon"
                variant="outline"
                aria-label={t('whiteboards.tutor.stop')}
                onClick={onStop}
              >
                <Square />
              </Button>
            ) : (
              <Button
                type="submit"
                size="icon"
                aria-label={t('whiteboards.tutor.send')}
                disabled={prompt.trim() === ''}
              >
                <SendHorizontal className="rtl:-scale-x-100" />
              </Button>
            )}
          </form>
          <p className="text-xs text-muted-foreground">{t('whiteboards.tutor.mayBeWrong')}</p>
        </div>
      )}
    </aside>
  );
}
