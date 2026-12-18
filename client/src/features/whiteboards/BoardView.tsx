import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import {
  BookOpen,
  Ellipsis,
  FileDown,
  FileUp,
  FolderInput,
  Grid3x3,
  MessageCircle,
  PanelLeft,
  Plus,
  Sparkles,
  Trash2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { toast } from 'sonner';
import { useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@/api/queries/keys';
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
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { BoardPage, PageShapes, type Marked } from '@/features/whiteboards/BoardPage';
import { BoardSidebar } from '@/features/whiteboards/BoardSidebar';
import { BoardStore } from '@/features/whiteboards/boardStore';
import { BoardToolbar, PencilBar } from '@/features/whiteboards/BoardToolbar';
import { paperStyle } from '@/features/whiteboards/colours';
import { FolderDialog } from '@/features/whiteboards/FolderDialog';
import { ImportError, importFile } from '@/features/whiteboards/importPdf';
import { NotabilityDialog } from '@/features/whiteboards/NotabilityDialog';
import { pagePicture } from '@/features/whiteboards/pagePicture';
import { storedTool, storeTool, type ToolState } from '@/features/whiteboards/tools';
import { TutorPanel } from '@/features/whiteboards/TutorPanel';
import { useBoardGestures } from '@/features/whiteboards/useBoardGestures';
import { useTutor } from '@/features/whiteboards/useTutor';
import { cn } from '@/lib/utils';
import type { TutorAction } from '@api-types/ai';
import {
  PAGE_HEIGHT,
  PAGE_WIDTH,
  PAPERS,
  shapeBox,
  type AiBlock,
  type Box,
  type Paper,
  type Shape,
  type WhiteboardDetail,
} from '@api-types/whiteboards';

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
        if (changes.more) {
          wait = 0;
        } else if (changes.live) {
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
function PrintCopy({
  paper,
  board,
  store,
}: {
  paper: Paper;
  board: WhiteboardDetail;
  store: BoardStore;
}) {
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
          <div
            style={{
              width: 1600,
              height: page.height,
              ...(page.backgroundUrl === null ? paperStyle(paper) : {}),
            }}
          >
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
  const [store] = useState(
    () => new BoardStore(board, (write) => writeShapes(workspaceId, board.id, write)),
  );
  useSyncExternalStore(store.subscribe, store.snapshot);
  const picker = useRef<HTMLInputElement>(null);
  const [tool, setTool] = useState<ToolState>(storedTool);
  const [selection, setSelection] = useState<{ pageId: string; ids: readonly string[] }>();
  const [current, setCurrent] = useState(board.pages[0]?.id ?? '');
  const styleKey = `todolist.tutor.style.${board.id}`;
  const [tutorStyle, setTutorStyle] = useState<'text' | 'visual'>(() =>
    localStorage.getItem(styleKey) === 'visual' ? 'visual' : 'text',
  );
  // Upright on a tablet or a phone it would take half of the page: there it is opened when wanted.
  const [tutorOpen, setTutorOpen] = useState(
    () => window.matchMedia('(min-width: 1024px)').matches,
  );
  /** Goes up when an area was given to the tutor: what to say about it comes next. */
  const [given, setGiven] = useState(0);
  // Beside the page where there is width for it; on a tablet it opens over the page.
  const [listOpen, setListOpen] = useState(() => window.matchMedia('(min-width: 1280px)').matches);
  const [moving, setMoving] = useState(false);
  const [paper, setPaper] = useState(board.paper);
  /** The area the AI draws in, and one just marked that nothing was chosen for yet. */
  const [block, setBlock] = useState(board.block);
  const [mark, setMark] = useState<AiBlock | null>(null);
  const [attached, setAttached] = useState<string | null>(null);
  const blockSaved = useRef<Promise<unknown>>(Promise.resolve());
  const queryClient = useQueryClient();
  const [progress, setProgress] = useState<{ done: number; of: number } | null>(null);
  const [printing, setPrinting] = useState(false);
  const [title, setTitle] = useState(board.title);
  const toolBeforeEraser = useRef<ToolState['tool']>('pen');
  const toggleEraser = useCallback(() => {
    setTool((current) => {
      if (current.tool === 'eraser') {
        const next = { ...current, tool: toolBeforeEraser.current };
        storeTool(next);
        return next;
      }
      toolBeforeEraser.current = current.tool;
      const next = { ...current, tool: 'eraser' as const };
      storeTool(next);
      return next;
    });
  }, []);
  const [pen, setPen] = useState(false);
  const { view, watch, onDrawing, zoom, zoomTo, scale, handlers } = useBoardGestures(tool.finger, {
    onTwoFingerTap: toggleEraser,
    onPenButton: toggleEraser,
    onPen: () => {
      setPen(true);
    },
  });

  useLiveChanges(workspaceId, board.id, store, board.pages.length, reload);

  // Read again (a page was added, a document imported): what is new joins what is open.
  useEffect(() => {
    store.merge({
      rev: board.rev,
      pageCount: board.pages.length,
      more: false,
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
  const growing = useRef(false);
  const extend = useCallback(() => {
    if (growing.current || board.pages.length >= 200) {
      return;
    }
    growing.current = true;
    void addPage(workspaceId, board.id)
      .then(reload)
      .finally(() => {
        growing.current = false;
      });
  }, [workspaceId, board.id, board.pages.length, reload]);
  const onPage = useCallback(
    (pageId: string, after?: string) => {
      queryClient.setQueryData<WhiteboardDetail>(
        queryKeys.whiteboard(workspaceId, board.id),
        (currentBoard) => {
          if (currentBoard === undefined || currentBoard.pages.some((page) => page.id === pageId)) {
            return currentBoard;
          }
          const followed = currentBoard.pages.findIndex((page) => page.id === after);
          const at = followed === -1 ? currentBoard.pages.length : followed + 1;
          const previous = currentBoard.pages[at - 1];
          const order = (previous?.order ?? 0) + 1;
          const page = {
            id: pageId,
            order,
            width: PAGE_WIDTH,
            height: PAGE_HEIGHT,
            backgroundUrl: null,
          };
          return {
            ...currentBoard,
            pageCount: currentBoard.pageCount + 1,
            pages: [...currentBoard.pages.slice(0, at), page, ...currentBoard.pages.slice(at)],
          };
        },
      );
    },
    [queryClient, workspaceId, board.id],
  );
  const onDrop = useCallback(
    (pageId: string) => {
      store.dropPage(pageId);
      setSelection((now) => (now?.pageId === pageId ? undefined : now));
      setCurrent((now) => {
        if (now !== pageId) {
          return now;
        }
        return board.pages.filter((page) => page.id !== pageId).at(-1)?.id ?? '';
      });
      queryClient.setQueryData<WhiteboardDetail>(
        queryKeys.whiteboard(workspaceId, board.id),
        (currentBoard) => {
          if (currentBoard === undefined) {
            return currentBoard;
          }
          const pages = currentBoard.pages.filter((page) => page.id !== pageId);
          return { ...currentBoard, pageCount: pages.length, pages };
        },
      );
    },
    [queryClient, workspaceId, board.id, board.pages, store],
  );
  const tutor = useTutor(workspaceId, board.id, store, showShape, tutorStyle, onPage, onDrop);

  const change = async (patch: Parameters<typeof updateWhiteboard>[2]) => {
    await updateWhiteboard(workspaceId, board.id, patch);
    await queryClient.invalidateQueries({ queryKey: queryKeys.whiteboards(workspaceId) });
  };
  const choosePaper = (next: Paper) => {
    setPaper(next);
    void change({ paper: next }).catch(() => {
      setPaper(paper);
    });
  };
  const saveBlock = (next: AiBlock | null) => {
    setMark(null);
    setBlock(next);
    blockSaved.current = updateWhiteboard(workspaceId, board.id, { block: next }).catch(() => {
      setBlock(block);
      toast.error(t('whiteboards.block.failed'));
    });
  };
  const sendToChat = async (area: AiBlock) => {
    const page = board.pages.find(({ id }) => id === area.pageId);
    if (page === undefined) {
      return;
    }
    const { picture } = await pagePicture(page.id, page.height, page.backgroundUrl, { crop: area });
    if (picture === undefined) {
      toast.error(t('whiteboards.tutor.errors.unavailable'));
      return;
    }
    setMark(null);
    setAttached(picture);
    setTutorOpen(true);
    setGiven(given + 1);
  };

  const askTutor = async (action: TutorAction, prompt: string, short?: string) => {
    const talks = action === 'chat';
    const wanted = talks ? current : (block?.pageId ?? current);
    const page = board.pages.find(({ id }) => id === wanted) ?? board.pages[0];
    if (page === undefined) {
      return;
    }
    const label =
      action === 'ask' || talks ? (short ?? prompt) : t(`whiteboards.tutor.actions.${action}`);
    const shown = action === 'ask' || talks || prompt === '' ? label : `${label}: ${prompt}`;
    // The server holds the tutor to the area it has.
    await blockSaved.current;
    await tutor.ask(action, prompt, shown, page, {
      picture: talks ? (attached ?? undefined) : undefined,
      within: talks ? null : block,
    });
  };

  const onMark = useCallback((pageId: string, box: Box) => {
    setMark({ pageId, ...box });
  }, []);
  const area = mark ?? block;
  const markedOn = (pageId: string): Marked | null =>
    area?.pageId === pageId ? { box: area, saved: mark === null } : null;
  const markMenu =
    area === null ? null : (
      <div dir="auto" className="flex items-center gap-1 rounded-lg border bg-card p-1 shadow-md">
        {mark === null ? null : (
          <Button
            size="sm"
            onClick={() => {
              setAttached(null);
              setTutorOpen(true);
              setGiven(given + 1);
              saveBlock(mark);
            }}
          >
            <Sparkles />
            {t('whiteboards.block.edit')}
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => void sendToChat(area)}>
          <MessageCircle />
          {t('whiteboards.block.send')}
        </Button>
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={t('whiteboards.block.clear')}
          onClick={() => {
            if (mark === null) {
              saveBlock(null);
            } else {
              setMark(null);
            }
          }}
        >
          <X />
        </Button>
      </div>
    );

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
  const addFile = async (file: File) => {
    setProgress({ done: 0, of: 0 });
    try {
      await importFile(
        workspaceId,
        board.id,
        file,
        (done, of) => {
          setProgress({ done, of });
        },
        current === '' ? undefined : current,
      );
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
      void change({ title: next });
    }
  };

  return (
    <div className="board-ink fixed inset-0 z-40 flex bg-sunken pt-[env(safe-area-inset-top)]">
      {listOpen ? (
        <BoardSidebar
          workspaceId={workspaceId}
          boardId={board.id}
          onClose={() => {
            setListOpen(false);
          }}
          onNotability={() => {
            setDocuments(true);
          }}
        />
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-1 border-b bg-card px-2 py-1">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-expanded={listOpen}
            aria-label={t(listOpen ? 'whiteboards.closeList' : 'whiteboards.openList')}
            onClick={() => {
              setListOpen(!listOpen);
            }}
          >
            <PanelLeft className="rtl:-scale-x-100" />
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
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="sm" aria-label={t('whiteboards.paper')}>
                <Grid3x3 />
                <span className="max-sm:sr-only">{t('whiteboards.paper')}</span>
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="board-ink">
              <DropdownMenuRadioGroup
                value={paper}
                onValueChange={(next) => {
                  choosePaper(next as Paper);
                }}
              >
                {PAPERS.map((kind) => (
                  <DropdownMenuRadioItem key={kind} value={kind} className="gap-3">
                    <span
                      aria-hidden="true"
                      className="relative h-12 w-16 overflow-hidden rounded-sm border bg-(--board-paper)"
                    >
                      <span
                        className="absolute top-0 left-0 size-40 origin-top-left scale-[0.4]"
                        style={paperStyle(kind)}
                      />
                    </span>
                    {t(`whiteboards.papers.${kind}`)}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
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
                onSelect={() => {
                  setMoving(true);
                }}
              >
                <FolderInput />
                {t('whiteboards.move')}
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
          {moving ? (
            <FolderDialog
              workspaceId={workspaceId}
              folder={board.folder}
              onSave={(folder) => {
                setMoving(false);
                void change({ folder }).then(reload, () => undefined);
              }}
              onClose={() => {
                setMoving(false);
              }}
            />
          ) : null}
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
            accept="application/pdf,image/*"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (file !== undefined) {
                void addFile(file);
              }
            }}
          />
        </div>
        <div className="relative flex min-h-0 flex-1 flex-col lg:flex-row">
          <div className="relative flex min-h-0 min-w-0 flex-1">
            {pen ? <PencilBar tool={tool} onTool={choose} /> : null}
            <div
              ref={view}
              dir="ltr"
              onScroll={onScroll}
              {...handlers}
              className="min-h-0 min-w-0 flex-1 touch-none overflow-auto overscroll-contain dark:[color-scheme:dark]"
              style={{ '--board-scale': String(scale) } as CSSProperties}
            >
              <div className="flex w-max min-w-full flex-col gap-0 p-3 pb-32">
                {board.pages.map((page, index) => (
                  <BoardPage
                    key={page.id}
                    store={store}
                    page={page}
                    number={index + 1}
                    paper={paper}
                    marked={markedOn(page.id)}
                    onMark={onMark}
                    markMenu={markMenu}
                    tool={tool}
                    watch={watch}
                    onDrawing={onDrawing}
                    selected={selection?.pageId === page.id ? selection.ids : NONE}
                    onSelect={onSelect}
                    onUse={setCurrent}
                    onPictureError={refreshPictures}
                    onNearEnd={index === board.pages.length - 1 ? extend : undefined}
                    beside={{
                      prev:
                        index === 0
                          ? null
                          : {
                              id: board.pages[index - 1]?.id ?? '',
                              height: board.pages[index - 1]?.height ?? page.height,
                            },
                      next:
                        index === board.pages.length - 1
                          ? null
                          : {
                              id: board.pages[index + 1]?.id ?? '',
                              height: board.pages[index + 1]?.height ?? page.height,
                            },
                    }}
                  />
                ))}
                <Button
                  variant="outline"
                  className="mx-auto"
                  onClick={() => {
                    void addPage(workspaceId, board.id).then(reload, () => undefined);
                  }}
                >
                  <Plus />
                  {t('whiteboards.addPage')}
                </Button>
              </div>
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
              insert={
                <>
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
                </>
              }
            />
          </div>
          {tutorOpen ? (
            <TutorPanel
              workspaceId={workspaceId}
              style={tutorStyle}
              onStyle={(next) => {
                setTutorStyle(next);
                localStorage.setItem(styleKey, next);
              }}
              messages={tutor.messages}
              busy={tutor.busy}
              given={given}
              attached={attached}
              onDetach={() => {
                setAttached(null);
              }}
              blocked={block !== null}
              onUnblock={() => {
                saveBlock(null);
              }}
              onAsk={(...asked) => void askTutor(...asked)}
              onStop={tutor.stop}
              onClose={() => {
                setTutorOpen(false);
              }}
            />
          ) : null}
        </div>
      </div>
      {printing ? <PrintCopy paper={paper} board={board} store={store} /> : null}
    </div>
  );
}
