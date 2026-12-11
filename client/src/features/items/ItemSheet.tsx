import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useMembers } from '@/api/queries/members';
import { ownerOf } from './owner';
import { CircleAlert, ExternalLink, Lock, Pencil } from 'lucide-react';
import { SourceDot } from '@/components/items/SourceDot';
import { dateLocale, initials, longDate } from '@/components/items/format';
import { Avatar, AvatarFallback } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { SaveStatus } from '@/components/ui/save-status';
import { SelectField } from '@/components/ui/select';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Switch } from '@/components/ui/switch';
import { useAttributes } from '@/api/queries/attributes';
import { useItem, useUpdateItem, useUpdateOverlay } from '@/api/queries/items';
import { useMe } from '@/api/queries/user';
import { usePrimaryCalendar } from '@/api/queries/integrations';
import { AttributeFields } from './AttributeFields';
import { apiErrorStatus, apiOpenIn, errorMessage } from '@/api/errors';
import { useLanguage } from '@/hooks/useLanguage';
import { useCurrentWorkspace } from '@/features/workspaces/useCurrentWorkspace';
import { SUBJECT_ATTRIBUTE_KEY } from '@api-types/attributes';
import { ITEM_STATUSES, type ItemStatus } from '@api-types/domain';
import { layerOf } from '@api-types/scheduled';
import type { ItemDetail } from '@api-types/api-contracts';
import { isKnownProvider } from './providers';
import { isMarkable, isScheduledKind } from './kinds';
import { AlsoCreateIn } from './create/AlsoCreateIn';
import { CopyChips } from './CopyChips';
import { SourcePreview } from './SourcePreview';
import { describeProps, type ItemField } from './itemFields';
import { useItemParam } from './useItemParam';
import {
  createCommitPolicy,
  createLatestWins,
  formatPlannedAt,
  isCommittable,
  parsePlannedAt,
  type FieldAction,
} from './plannedAt';
import { MirroredEditor } from './editing/MirroredEditor';
import { DisableSection } from './DisableSection';
import { canDisable } from './disableState';
import { TimeBlockSection } from './scheduled/TimeBlockSection';
import { ItemTravelSection } from '@/features/travel/ItemTravelSection';
import { TravelLegSection } from '@/features/travel/TravelLegSection';
import { rowTitle } from '@/features/travel/legView';
import { canTravelTo } from '@/features/travel/travelPanel';
import { dateInZone, noonInZone } from './zonedDate';
import { ScrollArea } from '@/components/ui/scroll-area';

/**
 * The item detail (FRONTEND.md §1: item detail lives in a Sheet, `?item=<id>`): a right Sheet on
 * desktop, a full-width drawer on phones. The back button closes it. A local to-do is edited in
 * place; a mirrored item's provider fields are written back by its integration's owner, and the
 * fields its provider lacks are kept in TodoList (MirroredEditor). The overlay (pin, note, hide,
 * topic, planned for) is any editor's. A timed item (an event, a to-do with a start, a time block
 * or an area) gets "Add travel" (ItemTravelSection), its editor's own travel.
 */
export function ItemSheet() {
  const { t } = useTranslation();
  const { id, occurrence, showOccurrence, closeItem } = useItemParam();
  const { workspace } = useCurrentWorkspace();
  const item = useItem(workspace?.id ?? null, id);
  const open = id !== null;

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          closeItem();
        }
      }}
    >
      <SheetContent
        closeLabel={t('items.sheet.close')}
        aria-describedby={undefined}
        className="w-[min(32rem,100vw)] gap-0 max-md:w-screen"
        data-item-sheet=""
      >
        {item.data !== undefined ? (
          <ScrollArea className="min-h-0 flex-1">
            <ItemBody
              key={item.data.id}
              item={item.data}
              occurrence={occurrence}
              onOccurrence={showOccurrence}
              onDeleted={closeItem}
            />
          </ScrollArea>
        ) : (
          <>
            <SheetHeader className="pe-14">
              <SheetTitle>{t('items.sheet.title')}</SheetTitle>
            </SheetHeader>
            <div className="p-4 pt-0">
              {item.isError ? (
                <div role="alert" className="flex flex-col items-start gap-3 text-sm">
                  <p className="flex items-center gap-2">
                    <CircleAlert aria-hidden="true" className="size-4 shrink-0" />
                    {apiErrorStatus(item.error) === 404
                      ? t('items.sheet.notFound')
                      : t('items.sheet.loadError')}
                  </p>
                  {apiErrorStatus(item.error) === 404 ? null : (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        void item.refetch();
                      }}
                    >
                      {t('blocks.retry')}
                    </Button>
                  )}
                </div>
              ) : (
                <div role="status" className="flex flex-col gap-3">
                  <span className="sr-only">{t('items.sheet.loading')}</span>
                  <Skeleton className="h-5 w-3/4" />
                  <Skeleton className="h-24 w-full" />
                  <Skeleton className="h-4 w-1/2" />
                </div>
              )}
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

function ItemBody({
  item,
  occurrence,
  onOccurrence,
  onDeleted,
}: {
  item: ItemDetail;
  /** The occurrence of a repeating item the sheet is on (`?occurrence=`). */
  occurrence: Date | null;
  onOccurrence: (at: Date | null) => void;
  onDeleted: () => void;
}) {
  const { t } = useTranslation();
  const { language } = useLanguage();
  const { workspace, role } = useCurrentWorkspace();
  const timeZone = workspace?.settings.timezone ?? 'UTC';
  const canWrite = role === 'editor' || role === 'owner';
  const isLocal = item.source.provider === 'local';
  // A to-do: its status and due date are edited here, and it can be created in a provider too. A
  // time block, an area or a travel leg is local but has no status (never completed or copied).
  const markable = isMarkable(item);
  // A time block or an area: its own section (time, repeat, subject, page; edit, skip, delete).
  const layer = layerOf(item);
  // A travel leg is TodoList's own trip for its member: its own section, no status, nothing to tick.
  const isLeg = item.kind === 'travel';
  const me = useMe();
  const mine = markable && canWrite && item.ownerUserId === me.data?.id;
  const [focus, setFocus] = useState<{ integrationId: string; anyway: boolean } | null>(null);
  const sourceName = t(`sources.${item.source.provider}`);
  const fields = describeProps(item.props);
  const [refused, setRefused] = useState<{ provider: string; url: string } | null>(null);

  return (
    <>
      <SheetHeader className="gap-1 pe-14">
        <p className="flex flex-wrap items-center gap-2 text-[13px] text-muted-foreground">
          {layer === 'area' ? t('scheduled.sheet.kindArea') : t(`items.kinds.${item.kind}`)}
          {item.editing.mode === 'read' ? (
            <span
              data-read-only-marker=""
              title={t('items.edit.readOnlyLabel', { source: sourceName })}
              className="inline-flex h-5 items-center gap-1 rounded-full border px-2 text-[12px]"
            >
              <Lock aria-hidden="true" className="size-3" />
              {t('items.edit.readOnly')}
              <span className="sr-only">
                : {t('items.edit.readOnlyLabel', { source: sourceName })}
              </span>
            </span>
          ) : null}
        </p>
        <SheetTitle
          dir="auto"
          className="text-lg leading-snug [overflow-wrap:anywhere]"
          data-item-title=""
        >
          {rowTitle(t, item)}
        </SheetTitle>
      </SheetHeader>
      <div className="flex flex-col gap-6 p-4 pt-1">
        {isLeg ? (
          <TravelLegSection item={item} canWrite={canWrite} />
        ) : layer === null ? (
          <SourcePreview item={item} timeZone={timeZone} />
        ) : (
          <TimeBlockSection
            item={item}
            occurrence={occurrence}
            canWrite={canWrite}
            onOccurrence={onOccurrence}
            onDeleted={onDeleted}
          />
        )}
        {isLocal && !isLeg ? <AddedBy ownerUserId={item.ownerUserId} /> : null}

        {item.copies.length > 0 ? (
          <section className="flex flex-col gap-2" data-item-copies="">
            <h3 className="text-sm font-medium">{t('items.copies.title')}</h3>
            <CopyChips copies={item.copies} />
            {mine
              ? item.copies.map((copy) =>
                  copy.status === 'failed' || copy.status === 'unknown' ? (
                    <div
                      key={copy.requestId}
                      className="flex flex-wrap items-center gap-2 text-sm"
                      data-copy-actions={copy.status}
                    >
                      {copy.status === 'unknown' && copy.url.startsWith('https://') ? (
                        <a
                          href={copy.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-primary underline-offset-4 hover:underline"
                        >
                          {t('items.newTodo.results.checkIn', {
                            source: t(`sources.${copy.provider}`),
                          })}
                        </a>
                      ) : null}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          setFocus({
                            integrationId: copy.integrationId,
                            anyway: copy.status === 'unknown',
                          });
                        }}
                      >
                        {copy.status === 'unknown'
                          ? t('items.newTodo.results.retryAnyway')
                          : t('items.copies.retryHere')}
                      </Button>
                    </div>
                  ) : null,
                )
              : null}
          </section>
        ) : null}

        {mine && workspace !== null && me.data ? (
          <section className="flex flex-col gap-2" data-item-also-create="">
            <h3 className="text-sm font-medium">{t('items.newTodo.createIn')}</h3>
            <AlsoCreateIn
              item={item}
              workspaceId={workspace.id}
              userId={me.data.id}
              focus={focus}
            />
          </section>
        ) : null}

        {isLocal ? (
          canWrite && markable ? (
            <LocalEditor item={item} timeZone={timeZone} />
          ) : null
        ) : (
          <MirroredEditor item={item} timeZone={timeZone} source={sourceName} canEdit={canWrite} />
        )}

        {canWrite && workspace !== null && canDisable(item) ? (
          <DisableSection
            item={item}
            occurrence={occurrence}
            workspaceId={workspace.id}
            sourceName={sourceName}
          />
        ) : null}

        {canWrite && canTravelTo(item) ? (
          <ItemTravelSection
            item={item}
            occurrence={occurrence}
            // A disabled item gets no new travel (its time is free); a mark made before stays
            // removable.
            canMark={item.overlay.disabled !== true}
          />
        ) : null}

        {refused === null ? null : (
          <div
            role="alert"
            className="flex flex-col items-start gap-2 rounded-lg border p-3 text-sm"
          >
            <p className="flex items-center gap-2">
              <CircleAlert aria-hidden="true" className="size-4 shrink-0" />
              {t('items.sheet.mirrored', { source: sourceName })}
            </p>
            <a
              href={refused.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 font-medium underline underline-offset-2"
            >
              {isKnownProvider(item.source.provider) ? (
                <SourceDot source={item.source.provider} />
              ) : null}
              {t('items.sheet.openInSource', { source: sourceName })}
              <ExternalLink aria-hidden="true" className="size-3.5" />
            </a>
          </div>
        )}

        {/* A block's props are its rule and its exceptions: its section shows them. */}
        {layer === null && !isLeg ? (
          <section aria-labelledby="item-details" className="flex flex-col gap-2">
            <h3 id="item-details" className="text-sm font-semibold">
              {t('items.sheet.details')}
            </h3>
            {fields.length === 0 ? (
              <p className="text-[13px] text-muted-foreground">{t('items.sheet.noDetails')}</p>
            ) : (
              <dl className="grid grid-cols-[minmax(0,8rem)_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
                {fields.map((field) => (
                  <FieldRow key={field.key} field={field} language={language} timeZone={timeZone} />
                ))}
              </dl>
            )}
          </section>
        ) : null}

        {canWrite && !isLeg ? (
          <OverlayControls
            item={item}
            sourceName={sourceName}
            isLocal={isLocal}
            onRefused={(openIn) => {
              setRefused(openIn);
            }}
          />
        ) : null}
      </div>
    </>
  );
}

/** "Added by Dana", or "Added by a former member" once they left (their to-dos stay). */
function AddedBy({ ownerUserId }: { ownerUserId: string | null }) {
  const { t } = useTranslation();
  const { workspace } = useCurrentWorkspace();
  const members = useMembers(workspace?.id ?? '');
  const owner = ownerOf(ownerUserId, members.data);
  if (owner === null || owner.kind === 'unknown') {
    return null;
  }
  return (
    <p className="-mt-3 text-[13px] text-muted-foreground" data-item-owner={owner.kind}>
      {owner.kind === 'former'
        ? t('items.sheet.addedByFormer')
        : t('items.sheet.addedBy', { name: owner.name })}
    </p>
  );
}

function FieldRow({
  field,
  language,
  timeZone,
}: {
  field: ItemField;
  language: string;
  timeZone: string;
}) {
  const { t } = useTranslation();
  const label = field.key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
  let value;
  switch (field.type) {
    case 'date':
      value = longDate(new Date(String(field.value)), dateLocale(language), timeZone);
      break;
    case 'user':
      value = (
        <span className="inline-flex min-w-0 items-center gap-2">
          <Avatar className="size-5">
            <AvatarFallback className="text-[10px]">{initials(String(field.value))}</AvatarFallback>
          </Avatar>
          <span className="truncate" dir="auto">
            {field.value}
          </span>
        </span>
      );
      break;
    case 'url':
      value = (
        <a
          href={String(field.value)}
          target="_blank"
          rel="noopener noreferrer"
          title={t('items.sheet.openLink')}
          className="inline-flex max-w-full items-center gap-1 underline underline-offset-2"
        >
          <span className="truncate" dir="ltr">
            {hostOf(String(field.value))}
          </span>
          <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
        </a>
      );
      break;
    case 'number':
      value = new Intl.NumberFormat(dateLocale(language)).format(Number(field.value));
      break;
    case 'status':
    case 'text':
      value = <span dir="auto">{field.value}</span>;
      break;
  }
  return (
    <>
      <dt className="truncate text-muted-foreground first-letter:uppercase" title={label}>
        {label}
      </dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{value}</dd>
    </>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** A local to-do: the Edit button, the form, and how its save went. */
function LocalEditor({ item, timeZone }: { item: ItemDetail; timeZone: string }) {
  const { t } = useTranslation();
  const { workspace } = useCurrentWorkspace();
  const update = useUpdateItem(workspace?.id ?? '', item.id);
  const [editing, setEditing] = useState(false);
  const editButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  // Back from the form (saved or cancelled): focus returns to Edit.
  useEffect(() => {
    if (!editing && returnFocus.current) {
      returnFocus.current = false;
      editButton.current?.focus();
    }
  }, [editing]);
  const state = update.isPending
    ? 'saving'
    : update.isError
      ? 'error'
      : update.isSuccess
        ? 'saved'
        : 'idle';
  return editing ? (
    <div className="flex flex-col gap-2" data-item-local-edit="">
      <EditForm
        item={item}
        timeZone={timeZone}
        update={update}
        onDone={() => {
          returnFocus.current = true;
          setEditing(false);
        }}
      />
      <SaveStatus className="self-start" state={state} />
    </div>
  ) : (
    <div className="flex flex-wrap items-center gap-3" data-item-local-edit="">
      <Button
        ref={editButton}
        variant="outline"
        size="sm"
        onClick={() => {
          update.reset();
          setEditing(true);
        }}
      >
        <Pencil aria-hidden="true" />
        {t('items.sheet.edit')}
      </Button>
      <SaveStatus state={state} />
    </div>
  );
}

/** A local to-do, edited in place: title, due date and status. */
function EditForm({
  item,
  timeZone,
  update,
  onDone,
}: {
  item: ItemDetail;
  timeZone: string;
  update: ReturnType<typeof useUpdateItem>;
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const [title, setTitle] = useState(item.title);
  const [due, setDue] = useState(item.dueAt === null ? '' : dateInZone(item.dueAt, timeZone));
  const [status, setStatus] = useState<ItemStatus>(item.status);
  const ids = { title: useId(), due: useId(), status: useId() };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = title.trim();
    if (trimmed === '') {
      return;
    }
    const currentDue = item.dueAt === null ? '' : dateInZone(item.dueAt, timeZone);
    update.mutate(
      {
        ...(trimmed === item.title ? {} : { title: trimmed }),
        ...(due === currentDue ? {} : { dueAt: due === '' ? null : noonInZone(due, timeZone) }),
        ...(status === item.status ? {} : { status }),
      },
      { onSuccess: onDone },
    );
  };

  return (
    <form onSubmit={submit} className="@container flex flex-col gap-3" noValidate>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.title}>{t('items.sheet.editTitle')}</Label>
        <Input
          id={ids.title}
          // The form opens on its title.
          autoFocus
          value={title}
          dir="auto"
          maxLength={500}
          onChange={(event) => {
            setTitle(event.target.value);
          }}
        />
      </div>
      <div className="grid grid-cols-1 gap-3 @md:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={ids.due}>{t('items.sheet.editDue')}</Label>
          <Input
            id={ids.due}
            type="date"
            value={due}
            onChange={(event) => {
              setDue(event.target.value);
            }}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-1.5">
          <Label htmlFor={ids.status}>{t('items.sheet.editStatus')}</Label>
          <SelectField
            id={ids.status}
            value={status}
            onValueChange={(next) => {
              setStatus(next as ItemStatus);
            }}
            options={ITEM_STATUSES.map((value) => ({
              value,
              label: t(`items.statuses.${value}`),
            }))}
          />
        </div>
      </div>
      {update.isError ? (
        <p role="alert" className="flex items-center gap-1.5 text-[13px] text-destructive">
          <CircleAlert aria-hidden="true" className="size-3.5 shrink-0" />
          {errorMessage(t, update.error, 'items.sheet.saveError')}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={update.isPending || title.trim() === ''}>
          {t('items.sheet.save')}
        </Button>
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>
          {t('items.sheet.cancel')}
        </Button>
      </div>
    </form>
  );
}

/** Pin, hide, topic and a private note: stored beside the item, never sent to the provider. */
function OverlayControls({
  item,
  sourceName,
  isLocal,
  onRefused,
}: {
  item: ItemDetail;
  sourceName: string;
  isLocal: boolean;
  onRefused: (openIn: { provider: string; url: string }) => void;
}) {
  const { t } = useTranslation();
  const { workspace, topics } = useCurrentWorkspace();
  const overlay = useUpdateOverlay(workspace?.id ?? '', item.id);
  const attributes = useAttributes(workspace?.id ?? null);
  const primary = usePrimaryCalendar(workspace?.id ?? '');
  const [note, setNote] = useState(item.overlay.note ?? '');
  const ids = {
    pin: useId(),
    hide: useId(),
    topic: useId(),
    note: useId(),
    date: useId(),
    time: useId(),
  };
  const planned = parsePlannedAt(item.overlay.plannedAt);
  // Reserved time (a block, an area, a leg) already has its time; a block's page and subject are
  // edited in its own section, and a leg has neither.
  const reserved = isScheduledKind(item.kind);
  // The date and time are drafts: a whole real value picked from the picker is saved at once,
  // anything typed waits for blur or Enter, and a partial value is never sent. Escape drops what
  // was never saved (createCommitPolicy: Chromium can't tell typing from picking by the event).
  const [datePolicy] = useState(createCommitPolicy);
  const [timePolicy] = useState(createCommitPolicy);
  const [plannedDraft, setPlannedDraft] = useState(planned);
  const [plannedSeen, setPlannedSeen] = useState(item.overlay.plannedAt ?? null);
  if (plannedSeen !== (item.overlay.plannedAt ?? null)) {
    setPlannedSeen(item.overlay.plannedAt ?? null);
    setPlannedDraft(planned);
  }

  /** Saves the drafts when they are a real day (or none); a partial date goes back to the saved one. */
  const commitPlanned = (draft: { date: string; time: string }) => {
    const next = formatPlannedAt(draft);
    if (draft.date !== '' && next === null) {
      setPlannedDraft(planned);
      return;
    }
    // While a save is in flight the stored value is not known yet: the newest value is queued.
    if (plannedQueue.isBusy() || next !== (item.overlay.plannedAt ?? null)) {
      plannedQueue.push(next);
    }
  };

  /** What the policy said, done to a draft (`pick`: a change, saved only when whole). */
  const act = (action: FieldAction, draft: { date: string; time: string }, pick = false) => {
    if (action === 'reset') {
      setPlannedDraft(planned);
    } else if (action === 'commit' && (!pick || isCommittable(draft))) {
      commitPlanned(draft);
    }
  };
  const focused = (target: EventTarget) => target === document.activeElement;

  const save = (body: Parameters<typeof overlay.mutate>[0]) => {
    overlay.mutate(body, { onError: refused });
  };
  const refused = (error: unknown) => {
    const openIn = apiOpenIn(error);
    if (openIn !== null) {
      onRefused(openIn);
    }
  };
  // "Planned for" saves one at a time, the latest value last (two PATCHes could land out of order).
  const [plannedQueue] = useState(() => createLatestWins<string | null>(() => Promise.resolve()));
  useEffect(() => {
    plannedQueue.use((plannedAt) => overlay.mutateAsync({ plannedAt }).catch(refused));
  });

  return (
    <section aria-labelledby="item-overlay" className="flex flex-col gap-4">
      <div className="flex flex-col gap-0.5">
        <h3 id="item-overlay" className="text-sm font-semibold">
          {t('items.sheet.yours')}
        </h3>
        <p className="text-[13px] text-muted-foreground">
          {isLocal
            ? // A private to-do is seen by its owner alone; anything else by everyone who sees it.
              // Reserved time (a block, an area, a leg) is no to-do: its own words.
              t(
                reserved
                  ? item.visibility === 'private'
                    ? 'scheduled.sheet.yoursHintPrivate'
                    : 'scheduled.sheet.yoursHint'
                  : item.visibility === 'private'
                    ? 'items.sheet.yoursHintPrivate'
                    : 'items.sheet.yoursHintLocal',
              )
            : t('items.sheet.yoursHint', { source: sourceName })}
        </p>
      </div>
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={ids.pin}>{t('items.sheet.pinned')}</Label>
        <Switch
          id={ids.pin}
          checked={item.overlay.pinned === true}
          disabled={overlay.isPending}
          onCheckedChange={(pinned) => {
            save({ pinned });
          }}
        />
      </div>
      <div className="flex items-center justify-between gap-3">
        <Label htmlFor={ids.hide}>{t('items.sheet.hidden')}</Label>
        <Switch
          id={ids.hide}
          checked={item.overlay.hidden === true}
          disabled={overlay.isPending}
          onCheckedChange={(hidden) => {
            save({ hidden });
          }}
        />
      </div>
      {reserved ? null : (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={ids.topic}>{t('items.sheet.topic')}</Label>
          <SelectField
            id={ids.topic}
            value={item.overlay.topicOverride ?? ''}
            disabled={overlay.isPending}
            onValueChange={(value) => {
              save({ topicOverride: value === '' ? null : value });
            }}
            options={[
              {
                value: '',
                label: isLocal
                  ? t('items.sheet.topicDefaultLocal')
                  : t('items.sheet.topicDefault', { source: sourceName }),
              },
              ...topics.map((topic) => ({ value: topic.id, label: topic.name })),
            ]}
          />
        </div>
      )}
      {reserved ? null : (
        <div data-planned-at className="flex flex-col gap-1.5">
          <Label htmlFor={ids.date}>{t('items.sheet.plannedAt')}</Label>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              id={ids.date}
              type="date"
              data-planned-date
              className="min-w-0 flex-[2_1_8.5rem]"
              min="1970-01-01"
              max="2999-12-31"
              value={plannedDraft.date}
              onPointerDown={() => {
                datePolicy.handle({ type: 'pointerdown' });
              }}
              onChange={(event) => {
                const draft = { date: event.target.value, time: plannedDraft.time };
                setPlannedDraft(draft);
                const focus = focused(event.target);
                act(datePolicy.handle({ type: 'change', focused: focus }), draft, true);
              }}
              onBlur={() => {
                act(datePolicy.handle({ type: 'blur' }), plannedDraft);
              }}
              onKeyDown={(event) => {
                act(datePolicy.handle({ type: 'keydown', key: event.key }), plannedDraft);
              }}
            />
            <Input
              id={ids.time}
              type="time"
              data-planned-time
              aria-label={t('items.sheet.plannedTime')}
              className="min-w-0 flex-[1_1_6rem]"
              value={plannedDraft.time}
              disabled={planned.date === ''}
              onPointerDown={() => {
                timePolicy.handle({ type: 'pointerdown' });
              }}
              onChange={(event) => {
                const draft = { date: planned.date, time: event.target.value };
                setPlannedDraft(draft);
                const action = timePolicy.handle({
                  type: 'change',
                  focused: focused(event.target),
                });
                // A cleared time picked away is not a pick of a time: it waits for blur.
                if (event.target.value !== '') {
                  act(action, draft, true);
                }
              }}
              onBlur={() => {
                act(timePolicy.handle({ type: 'blur' }), {
                  date: planned.date,
                  time: plannedDraft.time,
                });
              }}
              onKeyDown={(event) => {
                act(timePolicy.handle({ type: 'keydown', key: event.key }), {
                  date: planned.date,
                  time: plannedDraft.time,
                });
              }}
            />
            {planned.date === '' ? null : (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-planned-clear
                className="max-md:h-11"
                disabled={overlay.isPending}
                onClick={() => {
                  plannedQueue.push(null);
                }}
              >
                {t('items.sheet.plannedClear')}
              </Button>
            )}
          </div>
          {item.source.provider === 'google_calendar' ||
          item.overlay.calendarSync === false ||
          !primary.isSuccess ||
          primary.data.state === 'unset' ? null : (
            <p className="text-[13px] text-muted-foreground" data-planned-hint>
              {t('items.sheet.plannedHint')}
            </p>
          )}
        </div>
      )}
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={ids.note}>{t('items.sheet.note')}</Label>
        <textarea
          id={ids.note}
          value={note}
          dir="auto"
          rows={3}
          maxLength={2000}
          placeholder={t('items.sheet.notePlaceholder')}
          onChange={(event) => {
            setNote(event.target.value);
          }}
          onBlur={() => {
            const next = note.trim() === '' ? null : note;
            if (next !== item.overlay.note) {
              save({ note: next });
            }
          }}
          className="min-h-20 w-full resize-y rounded-sm border border-input bg-card px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30"
        />
      </div>
      <AttributeFields
        defs={
          reserved
            ? (attributes.data ?? []).filter((def) => def.key !== SUBJECT_ATTRIBUTE_KEY)
            : (attributes.data ?? [])
        }
        attrs={item.overlay.attrs}
        disabled={overlay.isPending}
        hint={
          isLocal
            ? t('logic.attributes.itemHintLocal')
            : t('logic.attributes.itemHint', { source: sourceName })
        }
        onSave={(key, value) => {
          save({ attrs: { [key]: value } });
        }}
      />
      <SaveStatus
        className="self-start"
        state={
          overlay.isPending
            ? 'saving'
            : overlay.isError && apiOpenIn(overlay.error) === null
              ? 'error'
              : overlay.isSuccess
                ? 'saved'
                : 'idle'
        }
      />
      {overlay.isError && apiOpenIn(overlay.error) === null ? (
        <p role="alert" className="flex items-center gap-1.5 text-[13px] text-destructive">
          <CircleAlert aria-hidden="true" className="size-3.5 shrink-0" />
          {errorMessage(t, overlay.error, 'items.sheet.saveError')}
        </p>
      ) : null}
    </section>
  );
}
