import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { BookOpen, ChevronRight, FileText, Folder, Home, Search, SquarePen, X } from 'lucide-react';
import { useCreateWhiteboard, useWhiteboards } from '@/api/queries/whiteboards';
import { Button } from '@/components/ui/button';
import { foldersOf } from '@/features/whiteboards/folders';
import { useLanguage } from '@/hooks/useLanguage';
import { cn } from '@/lib/utils';
import { pathTo, ROUTES, whiteboardPath } from '@/router/routes';
import type { WhiteboardView } from '@api-types/whiteboards';

const RECENT = 5;
const ROW =
  'flex min-h-11 w-full items-center gap-2.5 rounded-md px-2 text-start text-sm pointer-fine:min-h-8 hover:bg-sunken focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none';

/** The other whiteboards, beside the open one: a search, the recent ones and the folders. */
export function BoardSidebar({
  workspaceId,
  boardId,
  onClose,
  onNotability,
}: {
  workspaceId: string;
  boardId: string;
  onClose: () => void;
  onNotability: () => void;
}) {
  const { t } = useTranslation();
  const { language } = useLanguage();
  const navigate = useNavigate();
  const { data: boards = [] } = useWhiteboards(workspaceId);
  const create = useCreateWhiteboard(workspaceId);
  const [search, setSearch] = useState('');
  const here = boards.find(({ id }) => id === boardId)?.folder ?? '';
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());

  const wanted = search.trim().toLocaleLowerCase();
  const recent = [...boards].sort((a, b) => +new Date(b.updatedAt) - +new Date(a.updatedAt));
  const unfiled = boards.filter(({ folder }) => folder === null);
  const folders = foldersOf(boards);
  // The open board's own folder starts open.
  const isOpen = (path: string) =>
    (here === path || here.startsWith(`${path}/`)) !== toggled.has(path);
  const shown = (path: string) =>
    path
      .split('/')
      .slice(0, -1)
      .every((_, i, parts) => isOpen(parts.slice(0, i + 1).join('/')));
  const toggle = (path: string) => {
    const next = new Set(toggled);
    if (!next.delete(path)) {
      next.add(path);
    }
    setToggled(next);
  };

  const rowOf = (board: WhiteboardView, depth = 0) => (
    <li key={board.id}>
      <Link
        to={pathTo(whiteboardPath(board.id), language)}
        aria-current={board.id === boardId ? 'page' : undefined}
        className={cn(ROW, board.id === boardId && 'bg-sunken font-semibold')}
        style={{ paddingInlineStart: 8 + depth * 16 }}
      >
        <FileText className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span dir="auto" className="min-w-0 flex-1 truncate text-start">
          {board.title}
        </span>
      </Link>
    </li>
  );
  const folderRow = (path: string, name: string, depth: number) => (
    <button
      type="button"
      aria-expanded={isOpen(path)}
      className={ROW}
      style={{ paddingInlineStart: 8 + depth * 16 }}
      onClick={() => {
        toggle(path);
      }}
    >
      <Folder className="size-4 shrink-0 text-primary" aria-hidden="true" />
      <span dir="auto" className="min-w-0 flex-1 truncate text-start">
        {name}
      </span>
      <ChevronRight
        aria-hidden="true"
        className={cn(
          'size-4 text-muted-foreground transition-transform rtl:-scale-x-100',
          isOpen(path) && 'rotate-90 rtl:rotate-90',
        )}
      />
    </button>
  );
  const heading = 'px-2 pt-4 pb-1 text-sm font-semibold';

  return (
    <>
      <div
        aria-hidden="true"
        className="absolute inset-0 z-30 bg-black/30 xl:hidden"
        onClick={onClose}
      />
      <nav
        aria-label={t('whiteboards.title')}
        className="absolute inset-y-0 start-0 z-30 flex w-72 max-w-[85%] flex-col border-e bg-card pb-[env(safe-area-inset-bottom)] xl:static xl:z-auto xl:w-64"
      >
        <div className="flex items-center gap-1 p-2">
          <Button asChild variant="ghost" size="sm" className="me-auto">
            <Link to={pathTo(ROUTES.WHITEBOARDS, language)}>
              <Home />
              {t('whiteboards.title')}
            </Link>
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('whiteboards.new')}
            disabled={create.isPending}
            onClick={() => {
              create.mutate(t('whiteboards.untitled'), {
                onSuccess: ({ id }) => void navigate(pathTo(whiteboardPath(id), language)),
              });
            }}
          >
            <SquarePen />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('whiteboards.notability.fromNotability')}
            onClick={onNotability}
          >
            <BookOpen />
          </Button>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={t('whiteboards.closeList')}
            onClick={onClose}
          >
            <X />
          </Button>
        </div>
        <label className="mx-2 flex items-center gap-2 rounded-md border bg-background px-2 focus-within:ring-2 focus-within:ring-ring">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input
            type="search"
            dir="auto"
            value={search}
            aria-label={t('whiteboards.search')}
            placeholder={t('whiteboards.search')}
            className="h-10 min-w-0 flex-1 bg-transparent text-base outline-none md:text-sm"
            onChange={(event) => {
              setSearch(event.target.value);
            }}
          />
        </label>
        <div className="min-h-0 flex-1 overflow-y-auto p-2 pt-0">
          {wanted !== '' ? (
            <ul className="pt-2">
              {boards
                .filter(({ title }) => title.toLocaleLowerCase().includes(wanted))
                .map((board) => rowOf(board))}
            </ul>
          ) : (
            <>
              <h2 className={heading}>{t('whiteboards.recent')}</h2>
              <ul>{recent.slice(0, RECENT).map((board) => rowOf(board))}</ul>
              <h2 className={heading}>{t('whiteboards.folders')}</h2>
              <ul>
                <li>
                  {folderRow('', t('whiteboards.unfiled'), 0)}
                  {isOpen('') ? <ul>{unfiled.map((board) => rowOf(board, 1))}</ul> : null}
                </li>
                {folders
                  .filter(({ path }) => shown(path))
                  .map(({ path, name, depth, boards: inside }) => (
                    <li key={path}>
                      {folderRow(path, name, depth)}
                      {isOpen(path) ? (
                        <ul>{inside.map((board) => rowOf(board, depth + 1))}</ul>
                      ) : null}
                    </li>
                  ))}
              </ul>
            </>
          )}
        </div>
      </nav>
    </>
  );
}
