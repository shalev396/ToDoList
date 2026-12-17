import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { KeyRound } from 'lucide-react';
import { isAxiosError } from 'axios';
import {
  useAiKey,
  useNotability,
  useRemoveAiKey,
  useRemoveNotability,
  useSaveAiKey,
  useSetAiChoice,
} from '@/api/queries/whiteboards';
import { startNotability } from '@/api/services/whiteboardService';
import { FormError } from '@/components/auth/auth-ui';
import { dateLocale } from '@/components/items/format';
import { PageMetadata } from '@/components/shared/PageMetadata';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { pageTitle } from '@/data/pageTitles';
import { useCurrentWorkspace } from '@/features/workspaces/useCurrentWorkspace';
import { useLanguage } from '@/hooks/useLanguage';
import { SettingsFrame, SettingsSection } from '@/pages/settings/SettingsLayout';
import { ModelSelect } from '@/features/whiteboards/ModelSelect';
import { pathTo, ROUTES } from '@/router/routes';
import {
  DEFAULT_TUTOR_MODEL,
  REASONING_EFFORTS,
  type AiKeyStatus,
  type ReasoningEffort,
  type TutorModel,
} from '@api-types/ai';

/** A new key. What is typed lives in this form only, and is gone once it is saved. */
function KeyForm({
  workspaceId,
  model,
  effort,
  onDone,
}: {
  workspaceId: string;
  model: TutorModel;
  effort: ReasoningEffort;
  onDone?: () => void;
}) {
  const { t } = useTranslation();
  const save = useSaveAiKey(workspaceId);
  const [name, setName] = useState('');
  const [key, setKey] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate(
      { key: key.trim(), name: name.trim(), model, effort },
      {
        onSuccess: () => {
          setKey('');
          setName('');
          onDone?.();
        },
      },
    );
  };
  const refused = isAxiosError(save.error) && save.error.response?.status === 400;
  return (
    <form onSubmit={submit} className="flex flex-col gap-4" autoComplete="off">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="ai-key-name">{t('aiKey.name')}</Label>
        <Input
          id="ai-key-name"
          required
          maxLength={60}
          value={name}
          placeholder={t('aiKey.namePlaceholder')}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="ai-key-value">{t('aiKey.key')}</Label>
        <Input
          id="ai-key-value"
          type="password"
          dir="ltr"
          required
          autoComplete="off"
          spellCheck={false}
          value={key}
          placeholder="sk-or-…"
          onChange={(event) => {
            setKey(event.target.value);
          }}
        />
        <p className="text-xs text-pretty text-muted-foreground">
          {t('aiKey.keyHint')}{' '}
          <a
            href="https://openrouter.ai/settings/keys"
            target="_blank"
            rel="noreferrer"
            className="text-primary underline-offset-4 hover:underline"
          >
            {t('aiKey.getKey')}
          </a>
        </p>
      </div>
      {save.isError ? <FormError>{t(refused ? 'aiKey.refused' : 'aiKey.failed')}</FormError> : null}
      <div className="flex gap-2">
        <Button type="submit" disabled={save.isPending || key.trim() === '' || name.trim() === ''}>
          {t('aiKey.save')}
        </Button>
        {onDone === undefined ? null : (
          <Button type="button" variant="outline" onClick={onDone}>
            {t('aiKey.cancel')}
          </Button>
        )}
      </div>
    </form>
  );
}

function SavedKey({ workspaceId, status }: { workspaceId: string; status: AiKeyStatus }) {
  const { t } = useTranslation();
  const { language } = useLanguage();
  const remove = useRemoveAiKey(workspaceId);
  const [replacing, setReplacing] = useState(false);
  if (replacing) {
    return (
      <KeyForm
        workspaceId={workspaceId}
        model={status.model}
        effort={status.effort}
        onDone={() => {
          setReplacing(false);
        }}
      />
    );
  }
  const used =
    status.lastUsedAt === null
      ? t('aiKey.neverUsed')
      : t('aiKey.lastUsed', {
          date: new Intl.DateTimeFormat(dateLocale(language), { dateStyle: 'medium' }).format(
            new Date(status.lastUsedAt),
          ),
        });
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-md border p-3">
      <KeyRound className="size-5 text-muted-foreground" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p dir="auto" className="truncate text-sm font-medium">
          {status.name}
        </p>
        <p className="text-xs text-muted-foreground">
          {t('aiKey.connected')} · {used}
        </p>
      </div>
      <Button
        variant="outline"
        size="sm"
        onClick={() => {
          setReplacing(true);
        }}
      >
        {t('aiKey.replace')}
      </Button>
      <Button
        variant="outline"
        size="sm"
        disabled={remove.isPending}
        onClick={() => {
          remove.mutate(undefined);
        }}
      >
        {t('aiKey.remove')}
      </Button>
    </div>
  );
}

/** The member's own Notability, read only: its sign-in page is Notability's, and comes back here. */
function Notability({ workspaceId }: { workspaceId: string }) {
  const { t } = useTranslation();
  const { language } = useLanguage();
  const [search] = useSearchParams();
  const status = useNotability(workspaceId);
  const remove = useRemoveNotability(workspaceId);
  const [leaving, setLeaving] = useState(false);
  const connect = async () => {
    setLeaving(true);
    try {
      const { authorizeUrl } = await startNotability(workspaceId, language === 'he' ? 'he' : 'en');
      window.location.assign(authorizeUrl);
    } catch {
      setLeaving(false);
    }
  };
  if (status.data?.connected === true) {
    return (
      <div className="flex items-center gap-3 rounded-md border p-3">
        <p role="status" className="flex-1 text-sm">
          {t('aiKey.notability.connected')}
        </p>
        <Button
          variant="outline"
          size="sm"
          disabled={remove.isPending}
          onClick={() => {
            remove.mutate();
          }}
        >
          {t('aiKey.notability.disconnect')}
        </Button>
      </div>
    );
  }
  return (
    <>
      {status.data?.expired === true ? (
        <FormError>{t('aiKey.notability.expired')}</FormError>
      ) : search.get('notability') === 'failed' ? (
        <FormError>{t('aiKey.notability.failed')}</FormError>
      ) : null}
      <Button
        variant="outline"
        className="self-start"
        disabled={leaving || status.isPending}
        onClick={() => void connect()}
      >
        {t('aiKey.notability.connect')}
      </Button>
    </>
  );
}

function AiSetup({ workspaceId }: { workspaceId: string }) {
  const { t } = useTranslation();
  const { language } = useLanguage();
  const status = useAiKey(workspaceId);
  const setChoice = useSetAiChoice(workspaceId);
  const [picked, setPicked] = useState<TutorModel>(DEFAULT_TUTOR_MODEL);
  const [effort, setEffort] = useState<ReasoningEffort>('low');
  const [reasoning, setReasoning] = useState(false);
  if (status.isError) {
    return <FormError>{t('aiKey.loadFailed')}</FormError>;
  }
  if (status.data === undefined) {
    return <Skeleton className="h-40 w-full" />;
  }
  const { connected, model } = status.data;
  return (
    <>
      <SettingsSection id="ai-key" title={t('aiKey.title')} hint={t('aiKey.hint')}>
        {connected ? (
          <SavedKey workspaceId={workspaceId} status={status.data} />
        ) : (
          <KeyForm workspaceId={workspaceId} model={picked} effort={effort} />
        )}
      </SettingsSection>
      <SettingsSection id="ai-model" title={t('aiKey.model')} hint={t('aiKey.modelHint')}>
        <ModelSelect
          workspaceId={workspaceId}
          value={
            connected && setChoice.isPending && setChoice.variables.model !== undefined
              ? setChoice.variables.model
              : connected
                ? model
                : picked
          }
          onCurrent={(row) => {
            setReasoning(row?.reasoning === true);
          }}
          onChange={(next) => {
            if (connected) {
              setChoice.mutate({ model: next });
            } else {
              setPicked(next);
            }
          }}
        />
        {reasoning ? (
          <div
            className="flex flex-wrap gap-1"
            role="group"
            aria-label={t('whiteboards.tutor.effort')}
          >
            {REASONING_EFFORTS.map((next) => (
              <Button
                key={next}
                type="button"
                size="sm"
                variant={
                  (connected ? status.data.effort : effort) === next ? 'secondary' : 'outline'
                }
                onClick={() => {
                  if (connected) {
                    setChoice.mutate({ effort: next });
                  } else {
                    setEffort(next);
                  }
                }}
              >
                {t(`whiteboards.tutor.efforts.${next}`)}
              </Button>
            ))}
          </div>
        ) : null}
      </SettingsSection>
      <SettingsSection id="ai-claude" title={t('aiKey.claudeTitle')} hint={t('aiKey.claudeHint')}>
        <Button asChild variant="outline" className="self-start">
          <Link to={pathTo(ROUTES.AGENT_KEYS, language)}>{t('aiKey.claudeOpen')}</Link>
        </Button>
      </SettingsSection>
      <SettingsSection
        id="ai-notability"
        title={t('aiKey.notability.title')}
        hint={t('aiKey.notability.hint')}
      >
        <Notability workspaceId={workspaceId} />
      </SettingsSection>
    </>
  );
}

/** Settings → AI tutor: each member's own OpenRouter key and model. Nobody else sees either. */
export default function AiPage() {
  const { t } = useTranslation();
  const { workspace } = useCurrentWorkspace();
  return (
    <>
      <PageMetadata title={pageTitle(t('aiKey.tab'))} description={t('aiKey.hint')} />
      <SettingsFrame personal>
        {workspace === null ? null : <AiSetup key={workspace.id} workspaceId={workspace.id} />}
      </SettingsFrame>
    </>
  );
}
