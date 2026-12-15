import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from 'react';
import { createPortal } from 'react-dom';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  ChevronLeft,
  BookOpen,
  Ellipsis,
  FileDown,
  FileUp,
  Maximize,
  Minimize,
  Plus,
  Sparkles,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { toast } from 'sonner';
import {
  addPage,
  deletePage,
  getChanges,
  updateWhiteboard,
  writeShapes,
} from '@/api/services/whiteboardService';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { BoardPage, PageShapes } from '@/features/whiteboards/BoardPage';
import { BoardStore } from '@/features/whiteboards/boardStore';
import { BoardToolbar } from '@/features/whiteboards/BoardToolbar';
import { ImportError, importPdf } from '@/features/whiteboards/importPdf';
import { NotabilityDialog } from '@/features/whiteboards/NotabilityDialog';
import { storedTool, storeTool, type ToolState } from '@/features/whiteboards/tools';
import { TutorPanel } from '@/features/whiteboards/TutorPanel';
import { useBoardGestures } from '@/features/whiteboards/useBoardGestures';
import { useTutor } from '@/features/whiteboards/useTutor';
import { useLanguage } from '@/hooks/useLanguage';
import { cn } from '@/lib/utils';
import { pathTo, ROUTES } from '@/router/routes';
import type { TutorAction } from '@api-types/ai';
import { shapeBox, type Shape, type WhiteboardDetail } from '@api-types/whiteboards';

const POLL_LIVE_MS = 1000;
const POLL_MS = 4000;
const POLL_IDLE_MS = 15_000;
const IDLE_AFTER_MS = 5 * 60_000;
const NONE: readonly string[] = [];

/** Asks for what others drew: each second while someone draws, seldom on a board left open. */
function useLiveChanges(
  workspaceId: string,
  boardId: string,
  store: BoardStore,
  pageCount: number,
  onPages: () => void,
) {
  useEffect(() => {
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let changedAt = Date.now();
    const look = async () => {
      clearTimeout(timer);
      if (document.hidden || abort.signal.aborted) {
        return;
      }
      let wait = POLL_MS;
      try {
        const changes = await getChanges(workspaceId, boardId, store.rev, {
          signal: abort.signal,
          suppressErrorToast: true,
        });
        if (changes.objects.length > 0) {
          changedAt = Date.now();
        }
        store.merge(changes);
        if (changes.pageCount !== pageCount) {
          onPages();
        }
        if (changes.live) {
          wait = POLL_LIVE_MS;
        } else if (Date.now() - changedAt > IDLE_AFTER_MS) {
          wait = POLL_IDLE_MS;
        }
      } catch {
        wait = POLL_IDLE_MS;
      }
      // After an abort the next look ends at once (above).
      timer = setTimeout(() => void look(), wait);
    };
    const onVisible = () => {
      if (document.hidden) {
        void store.flush();
      } else {
        void look();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    timer = setTimeout(() => void look(), POLL_LIVE_MS);
    return () => {
      abort.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [workspaceId, boardId, store, pageCount, onPages]);
}

/** Every page on paper, for the browser's own "Save as PDF": sharp lines, real text, any language. */
function PrintCopy({ board, store }: { board: WhiteboardDetail; store: BoardStore }) {
  return createPortal(
    <div className="board-print" dir="ltr">
      <style>{`
        .board-print { display: none }
        @page { size: A4; margin: 0 }
        @media print {
          body > *:not(.board-print) { display: none !important }
          html, body { background: #fff !important }
          .board-print { display: block }
          .board-print > div { position: relative; overflow: hidden; width: 210mm; break-after: page }
          .board-print > div > div { position: absolute; inset: 0 auto auto 0; transform-origin: 0 0; transform: scale(calc(793.7 / 1600)) }
        }
      `}</style>
      {board.pages.map((page) => (
        <div key={page.id} style={{ height: `${String((page.height / 1600) * 209.9)}mm` }}>
          <div style={{ width: 1600, height: page.height }}>
            {page.backgroundUrl === null ? null : (
              <img
                src={page.backgroundUrl}
                crossOrigin="anonymous"
                alt=""
                className="absolute inset-0 size-full"
              />
            )}
            <PageShapes objects={store.on(page.id)} height={page.height} />
          </div>
        </div>
      ))}
    </div>,
    document.body,
  );
}

async function picturesLoaded(): Promise<void> {
  const images = [...document.querySelectorAll<HTMLImageElement>('.board-print img')];
  await Promise.all(images.map((image) => image.decode().catch(() => undefined)));
}

/** An open whiteboard: the tools, the pages and the tutor. */
export function BoardView({
  workspaceId,
  board,
  reload,
}: {
  workspaceId: string;
  board: WhiteboardDetail;
  /** Reads the board again: its pages changed, or a picture's short-lived link ran out. */
  reload: () => void;
}) {
  const { t } = useTranslation();
  const { language } = useLanguage();
  const [store] = useState(
    () => new BoardStore(board, (write) => writeShapes(workspaceId, board.id, write)),
  );
  useSyncExternalStore(store.subscribe, store.snapshot);
  const picker = useRef<HTMLInputElement>(null);
  const [tool, setTool] = useState<ToolState>(storedTool);
  const [selection, setSelection] = useState<{ pageId: string; ids: readonly string[] }>();
  const [current, setCurrent] = useState(board.pages[0]?.id ?? '');
  const [tutorOpen, setTutorOpen] = useState(true);
  const [full, setFull] = useState(() => window.matchMedia('(pointer: coarse)').matches);
  const [progress, setProgress] = useState<{ done: number; of: number } | null>(null);
  const [printing, setPrinting] = useState(false);
  const [title, setTitle] = useState(board.title);
  const { view, watch, onDrawing, zoom, zoomTo, scale, handlers } = useBoardGestures(tool.finger);

  useLiveChanges(workspaceId, board.id, store, board.pages.length, reload);

  // Read again (a page was added, a document imported): what is new joins what is open.
  useEffect(() => {
    store.merge({
      rev: board.rev,
      pageCount: board.pages.length,
      live: false,
      objects: board.objects,
    });
  }, [store, board]);

  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (store.saveState !== 'saved') {
        event.preventDefault();
      }
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
      void store.flush();
    };
  }, [store]);

  const choose = (next: ToolState) => {
    setTool(next);
    storeTool(next);
    if (next.tool !== 'select') {
      setSelection(undefined);
    }
  };

  const deleteSelected = () => {
    if (selection === undefined) {
      return;
    }
    store.apply({ remove: selection.ids });
    setSelection(undefined);
  };

  const onKey = useRef<(event: KeyboardEvent) => void>(() => undefined);
  useEffect(() => {
    onKey.current = (event) => {
      const { target } = event;
      if (target instanceof HTMLElement && target.closest('input, textarea, [role=dialog]')) {
        return;
      }
      const command = event.ctrlKey || event.metaKey;
      if (command && event.key.toLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) {
          store.redo();
        } else {
          store.undo();
        }
      } else if (command && event.key.toLowerCase() === 'y') {
        event.preventDefault();
        store.redo();
      } else if ((event.key === 'Delete' || event.key === 'Backspace') && selection !== undefined) {
        event.preventDefault();
        deleteSelected();
      } else if (event.key === 'Escape') {
        setSelection(undefined);
      }
    };
  });
  useEffect(() => {
    const listen = (event: KeyboardEvent) => {
      onKey.current(event);
    };
    window.addEventListener('keydown', listen);
    return () => {
      window.removeEventListener('keydown', listen);
    };
  }, []);

  const pageElement = (pageId: string) =>
    view.current?.querySelector(`[data-page-id="${CSS.escape(pageId)}"]`) ?? null;

  /** The page in the middle of the screen is the one the tutor is asked about. */
  const onScroll = () => {
    const element = view.current;
    if (element === null) {
      return;
    }
    const rect = element.getBoundingClientRect();
    const middle = rect.top + rect.height / 2;
    const page = board.pages.find(({ id }) => {
      const box = pageElement(id)?.getBoundingClientRect();
      return box !== undefined && box.top <= middle && box.bottom >= middle;
    });
    if (page !== undefined && page.id !== current) {
      setCurrent(page.id);
    }
  };

  const showShape = (pageId: string, shape: Shape) => {
    const element = view.current;
    const page = pageElement(pageId)?.getBoundingClientRect();
    if (element === null || page === undefined) {
      return;
    }
    const rect = element.getBoundingClientRect();
    const top = page.top + shapeBox(shape).y * scale - rect.top;
    if (top < 0 || top > rect.height * 0.75) {
      element.scrollBy({ top: top - rect.height * 0.25, behavior: 'smooth' });
    }
  };
  const tutor = useTutor(workspaceId, board.id, store, showShape);

  const askTutor = (action: TutorAction, prompt: string) => {
    const page = board.pages.find(({ id }) => id === current) ?? board.pages[0];
    if (page === undefined) {
      return;
    }
    const label = action === 'ask' ? prompt : t(`whiteboards.tutor.actions.${action}`);
    const shown = action === 'ask' || prompt === '' ? label : `${label}: ${prompt}`;
    void tutor.ask(action, prompt, shown, page);
  };

  const onPictureError = useRef(0);
  const refreshPictures = useCallback(() => {
    // At most once a minute: a link that ran out comes back new, a missing picture doesn't.
    if (Date.now() - onPictureError.current < 60_000) {
      return;
    }
    onPictureError.current = Date.now();
    reload();
  }, [reload]);

  const onSelect = useCallback((pageId: string, ids: readonly string[]) => {
    setSelection(ids.length === 0 ? undefined : { pageId, ids });
  }, []);

  const [documents, setDocuments] = useState(false);
  const importFile = async (file: File) => {
    setProgress({ done: 0, of: 0 });
    try {
      await importPdf(workspaceId, board.id, file, (done, of) => {
        setProgress({ done, of });
      });
      toast.success(t('whiteboards.import.done'));
      reload();
    } catch (error) {
      const code = error instanceof ImportError ? error.code : 'failed';
      toast.error(t(`whiteboards.import.${code}`));
    } finally {
      setProgress(null);
    }
  };

  const exportPdf = async () => {
    setPrinting(true);
    // The copy is on the page after this frame; then its pictures load.
    await new Promise((resolve) => setTimeout(resolve, 50));
    await picturesLoaded();
    const before = document.title;
    document.title = title;
    window.print();
    document.title = before;
    setPrinting(false);
  };

  const saveTitle = () => {
    const next = title.trim();
    if (next === '') {
      setTitle(board.title);
    } else if (next !== board.title) {
      void updateWhiteboard(workspaceId, board.id, { title: next });
    }
  };

  return (
    <div
      className={cn(
        'flex flex-col bg-sunken',
        full ? 'fixed inset-0 z-40' : 'max-md:fixed max-md:inset-0 max-md:z-40 md:h-dvh',
      )}
    >
      <div className="flex items-center gap-1 border-b bg-card px-2 py-1">
        <Button asChild variant="ghost" size="icon-sm">
          <Link to={pathTo(ROUTES.WHITEBOARDS, language)} aria-label={t('whiteboards.back')}>
            <ChevronLeft className="rtl:-scale-x-100" />
          </Link>
        </Button>
        <input
          value={title}
          dir="auto"
          maxLength={200}
          aria-label={t('whiteboards.name')}
          className="min-w-0 flex-1 truncate rounded-sm bg-transparent px-1 py-1 text-base font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring md:text-sm"
          onChange={(event) => {
            setTitle(event.target.value);
          }}
          onBlur={saveTitle}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.currentTarget.blur();
            }
          }}
        />
        <span
          role="status"
          className={cn(
            'shrink-0 text-xs text-muted-foreground',
            store.saveState === 'failed' && 'text-destructive',
          )}
        >
          {progress === null
            ? t(`whiteboards.save.${store.saveState}`)
            : t('whiteboards.import.progress', { done: progress.done, of: progress.of })}
        </span>
        <Button
          variant="ghost"
          size="icon-sm"
          className="max-sm:hidden"
          aria-label={t('whiteboards.zoomOut')}
          onClick={() => {
            zoomTo(zoom / 1.25);
          }}
        >
          <ZoomOut />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          className="max-sm:hidden"
          aria-label={t('whiteboards.zoomIn')}
          onClick={() => {
            zoomTo(zoom * 1.25);
          }}
        >
          <ZoomIn />
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          className="max-md:hidden"
          aria-label={t(full ? 'whiteboards.exitFull' : 'whiteboards.full')}
          onClick={() => {
            setFull(!full);
          }}
        >
          {full ? <Minimize /> : <Maximize />}
        </Button>
        <Button
          variant={tutorOpen ? 'secondary' : 'ghost'}
          size="sm"
          aria-pressed={tutorOpen}
          onClick={() => {
            setTutorOpen(!tutorOpen);
          }}
        >
          <Sparkles />
          <span className="max-sm:sr-only">{t('whiteboards.tutor.title')}</span>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-sm" aria-label={t('whiteboards.more')}>
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              disabled={progress !== null}
              onSelect={() => {
                picker.current?.click();
              }}
            >
              <FileUp />
              {t('whiteboards.import.open')}
            </DropdownMenuItem>
            <DropdownMenuItem
              onSelect={() => {
                setDocuments(true);
              }}
            >
              <BookOpen />
              {t('whiteboards.notability.open')}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void exportPdf()}>
              <FileDown />
              {t('whiteboards.export')}
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={board.pages.length < 2 || store.on(current).length > 0}
              onSelect={() => {
                void deletePage(workspaceId, board.id, current).then(reload, () => undefined);
              }}
            >
              <Trash2 />
              {t('whiteboards.deletePage')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        {documents ? (
          <NotabilityDialog
            workspaceId={workspaceId}
            boardId={board.id}
            sources={board.sources}
            onChange={reload}
            onClose={() => {
              setDocuments(false);
            }}
          />
        ) : null}
        <input
          ref={picker}
          type="file"
          accept="application/pdf"
          hidden
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file !== undefined) {
              void importFile(file);
            }
          }}
        />
      </div>
      <BoardToolbar
        tool={tool}
        onTool={choose}
        canUndo={store.canUndo}
        canRedo={store.canRedo}
        onUndo={() => {
          store.undo();
        }}
        onRedo={() => {
          store.redo();
        }}
        selected={selection?.ids.length ?? 0}
        onDeleteSelected={deleteSelected}
      />
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <div
          ref={view}
          dir="ltr"
          onScroll={onScroll}
          {...handlers}
          className="min-h-0 min-w-0 flex-1 touch-none overflow-auto overscroll-contain"
          style={{ '--board-scale': String(scale) } as CSSProperties}
        >
          <div className="flex w-max min-w-full flex-col gap-4 p-3">
            {board.pages.map((page, index) => (
              <BoardPage
                key={page.id}
                store={store}
                page={page}
                number={index + 1}
                tool={tool}
                watch={watch}
                onDrawing={onDrawing}
                selected={selection?.pageId === page.id ? selection.ids : NONE}
                onSelect={onSelect}
                onUse={setCurrent}
                onPictureError={refreshPictures}
              />
            ))}
            <Button
              variant="outline"
              className="mx-auto mb-8"
              onClick={() => {
                void addPage(workspaceId, board.id).then(reload, () => undefined);
              }}
            >
              <Plus />
              {t('whiteboards.addPage')}
            </Button>
          </div>
        </div>
        {tutorOpen ? (
          <TutorPanel
            workspaceId={workspaceId}
            messages={tutor.messages}
            busy={tutor.busy}
            onAsk={askTutor}
            onStop={tutor.stop}
            onClose={() => {
              setTutorOpen(false);
            }}
          />
        ) : null}
      </div>
      {printing ? <PrintCopy board={board} store={store} /> : null}
    </div>
  );
}
