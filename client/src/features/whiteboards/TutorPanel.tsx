import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  ArrowRight,
  BookOpenText,
  CircleHelp,
  GraduationCap,
  Lightbulb,
  SendHorizontal,
  Sparkles,
  Square,
  SquareCheckBig,
  SquareDashed,
  X,
} from 'lucide-react';
import { useAiKey, useSetAiChoice } from '@/api/queries/whiteboards';
import { Button } from '@/components/ui/button';
import { isRtl } from '@/features/whiteboards/direction';
import { RichText } from '@/features/whiteboards/RichText';
import { useLanguage } from '@/hooks/useLanguage';
import { cn } from '@/lib/utils';
import { ModelSelect } from '@/features/whiteboards/ModelSelect';
import { pathTo, ROUTES } from '@/router/routes';
import {
  REASONING_EFFORTS,
  type ReasoningEffort,
  type TutorAction,
  type TutorErrorCode,
} from '@api-types/ai';

export interface TutorMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  /** The part of the page that was asked about. */
  picture?: string;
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

const CHATS = [
  { id: 'notes', icon: BookOpenText },
  { id: 'quiz', icon: GraduationCap },
] as const;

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
  style,
  onStyle,
  messages,
  busy,
  given,
  attached,
  onDetach,
  blocked,
  onUnblock,
  onAsk,
  onStop,
  onClose,
}: {
  workspaceId: string;
  style: 'text' | 'visual';
  onStyle: (style: 'text' | 'visual') => void;
  messages: readonly TutorMessage[];
  busy: boolean;
  /** Goes up each time a part of the page is given to the tutor. */
  given: number;
  /** A part of the page to talk about, as a picture. */
  attached: string | null;
  onDetach: () => void;
  /** The tutor draws only in the marked area. */
  blocked: boolean;
  onUnblock: () => void;
  onAsk: (action: TutorAction, prompt: string, label?: string) => void;
  onStop: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { language } = useLanguage();
  const { data: key } = useAiKey(workspaceId);
  const setChoice = useSetAiChoice(workspaceId);
  const [reasoning, setReasoning] = useState(false);
  const onCurrent = useCallback((model: { reasoning: boolean } | null) => {
    setReasoning(model?.reasoning === true);
  }, []);
  const [prompt, setPrompt] = useState('');
  const [talk, setTalk] = useState(false);
  const chatting = talk || attached !== null;
  const box = useRef<HTMLTextAreaElement>(null);
  // Not on opening a board: a tablet's keyboard would come up.
  useEffect(() => {
    if (given > 0) {
      box.current?.focus();
    }
  }, [given]);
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
    onAsk(chatting ? 'chat' : 'ask', text);
  };
  const spent =
    key === undefined
      ? ''
      : new Intl.NumberFormat(language, {
          style: 'currency',
          currency: 'USD',
          maximumFractionDigits: 4,
        }).format(key.spent);

  return (
    <aside
      aria-label={t('whiteboards.tutor.title')}
      className="flex h-[45%] w-full shrink-0 flex-col border-t bg-card pb-[env(safe-area-inset-bottom)] lg:h-auto lg:w-80 lg:border-s lg:border-t-0 2xl:w-96"
    >
      <header className="flex items-center gap-2 border-b px-3 py-1.5">
        <Sparkles className="size-4 text-primary" aria-hidden="true" />
        <h2 className="text-sm font-semibold">{t('whiteboards.tutor.title')}</h2>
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
      {key?.connected === true ? (
        <div className="flex flex-col gap-2 border-b px-3 py-2">
          <div className="flex items-center gap-2">
            <ModelSelect
              workspaceId={workspaceId}
              value={
                setChoice.isPending && setChoice.variables.model !== undefined
                  ? setChoice.variables.model
                  : key.model
              }
              disabled={setChoice.isPending}
              onCurrent={onCurrent}
              onChange={(model) => {
                setChoice.mutate({ model });
              }}
            />
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
              {t('whiteboards.tutor.spent', { amount: spent })}
            </span>
          </div>
          {reasoning ? (
            <div
              className="flex flex-wrap gap-1"
              role="group"
              aria-label={t('whiteboards.tutor.effort')}
            >
              {REASONING_EFFORTS.map((effort) => (
                <Button
                  key={effort}
                  type="button"
                  size="sm"
                  variant={key.effort === effort ? 'secondary' : 'ghost'}
                  className="h-7 px-2 text-xs"
                  onClick={() => {
                    setChoice.mutate({ effort: effort satisfies ReasoningEffort });
                  }}
                >
                  {t(`whiteboards.tutor.efforts.${effort}`)}
                </Button>
              ))}
            </div>
          ) : null}
          <div className="flex gap-1" role="group" aria-label={t('whiteboards.tutor.style')}>
            {(['text', 'visual'] as const).map((next) => (
              <Button
                key={next}
                type="button"
                size="sm"
                variant={style === next ? 'secondary' : 'ghost'}
                className="h-7 px-2 text-xs"
                onClick={() => {
                  onStyle(next);
                }}
              >
                {t(
                  next === 'text' ? 'whiteboards.tutor.styleText' : 'whiteboards.tutor.styleVisual',
                )}
              </Button>
            ))}
          </div>
        </div>
      ) : null}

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
                {message.picture === undefined ? null : (
                  <img
                    src={message.picture}
                    alt=""
                    className="mb-2 max-h-32 max-w-full rounded-md object-contain"
                  />
                )}
                <RichText text={message.text} />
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
            {t(chatting ? 'whiteboards.tutor.thinking' : 'whiteboards.tutor.writing')}
          </p>
        ) : null}
        <div ref={end} />
      </div>

      {key?.connected === false ? null : (
        <div className="flex flex-col gap-2 border-t p-3">
          <div className="flex items-center gap-1.5">
            <div
              role="group"
              aria-label={t('whiteboards.tutor.mode')}
              className="flex flex-1 rounded-md bg-sunken p-0.5"
            >
              {([false, true] as const).map((value) => (
                <button
                  key={String(value)}
                  type="button"
                  aria-pressed={chatting === value}
                  className={cn(
                    'min-h-9 flex-1 rounded-sm px-2 text-sm focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-fine:min-h-7',
                    chatting === value ? 'bg-card font-medium shadow-sm' : 'text-muted-foreground',
                  )}
                  onClick={() => {
                    setTalk(value);
                    if (!value) {
                      onDetach();
                    }
                  }}
                >
                  {t(value ? 'whiteboards.tutor.talk' : 'whiteboards.tutor.draw')}
                </button>
              ))}
            </div>
          </div>
          {attached === null ? null : (
            <div className="flex items-center gap-2 rounded-md border p-1.5 text-sm">
              <img src={attached} alt="" className="h-12 max-w-24 rounded-sm object-contain" />
              <span className="min-w-0 flex-1 text-muted-foreground">
                {t('whiteboards.tutor.attached')}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t('whiteboards.tutor.detach')}
                onClick={onDetach}
              >
                <X />
              </Button>
            </div>
          )}
          {blocked && !chatting ? (
            <div className="flex items-center gap-2 rounded-md border border-dashed border-primary p-1.5 text-sm">
              <SquareDashed className="size-4 shrink-0 text-primary" aria-hidden="true" />
              <span className="min-w-0 flex-1">{t('whiteboards.block.on')}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={t('whiteboards.block.clear')}
                onClick={onUnblock}
              >
                <X />
              </Button>
            </div>
          ) : null}
          <div className="grid grid-cols-2 gap-1.5">
            {chatting
              ? CHATS.map(({ id, icon: Icon }) => (
                  <Button
                    key={id}
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => {
                      onAsk(
                        'chat',
                        t(`whiteboards.tutor.${id}Prompt`),
                        t(`whiteboards.tutor.${id}`),
                      );
                    }}
                  >
                    <Icon aria-hidden="true" />
                    {t(`whiteboards.tutor.${id}`)}
                  </Button>
                ))
              : null}
            {chatting
              ? null
              : QUICK.map(({ action, icon: Icon }) => (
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
              ref={box}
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
