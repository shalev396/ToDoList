import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { NotebookPen, Plus, Trash2 } from 'lucide-react';
import {
  useCreateWhiteboard,
  useDeleteWhiteboard,
  useWhiteboards,
} from '@/api/queries/whiteboards';
import { FormError } from '@/components/auth/auth-ui';
import { dateLocale } from '@/components/items/format';
import { PageMetadata } from '@/components/shared/PageMetadata';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { pageTitle } from '@/data/pageTitles';
import { PageContainer, PageHeader } from '@/features/shell/PageHeader';
import { PageSkeleton } from '@/features/shell/PageSkeleton';
import { useCurrentWorkspace } from '@/features/workspaces/useCurrentWorkspace';
import { useLanguage } from '@/hooks/useLanguage';
import { pathTo, ROUTES, whiteboardPath } from '@/router/routes';
import type { WhiteboardView } from '@api-types/whiteboards';

function Boards({ workspaceId }: { workspaceId: string }) {
  const { t } = useTranslation();
  const { language } = useLanguage();
  const navigate = useNavigate();
  const boards = useWhiteboards(workspaceId);
  const create = useCreateWhiteboard(workspaceId);
  const remove = useDeleteWhiteboard(workspaceId);
  const [deleting, setDeleting] = useState<WhiteboardView | null>(null);

  const open = () => {
    create.mutate(t('whiteboards.untitled'), {
      onSuccess: ({ id }) => void navigate(pathTo(whiteboardPath(id), language)),
    });
  };
  const day = new Intl.DateTimeFormat(dateLocale(language), { dateStyle: 'medium' });

  return (
    <PageContainer>
      <PageHeader
        title={t('whiteboards.title')}
        description={t('whiteboards.intro')}
        actions={
          <>
            <Button asChild variant="outline">
              <Link to={pathTo(ROUTES.AI, language)}>{t('whiteboards.tutorSettings')}</Link>
            </Button>
            <Button onClick={open} disabled={create.isPending}>
              <Plus />
              {t('whiteboards.new')}
            </Button>
          </>
        }
      />
      {boards.isError ? (
        <div className="flex flex-col items-start gap-3">
          <FormError>{t('whiteboards.loadFailed')}</FormError>
          <Button variant="outline" onClick={() => void boards.refetch()}>
            {t('whiteboards.retry')}
          </Button>
        </div>
      ) : boards.data === undefined ? (
        <Skeleton className="h-40 w-full" />
      ) : boards.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('whiteboards.none')}</p>
      ) : (
        <ul className="divide-y border-y">
          {boards.data.map((board) => (
            <li key={board.id} className="flex items-center gap-2">
              <Link
                to={pathTo(whiteboardPath(board.id), language)}
                className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-sm px-2 hover:bg-sunken focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <NotebookPen className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span dir="auto" className="block truncate text-sm font-medium">
                    {board.title}
                  </span>
                  <span className="block text-xs text-muted-foreground">
                    {board.folder === null ? null : (
                      <>
                        <bdi>{board.folder}</bdi> ·{' '}
                      </>
                    )}
                    {t('whiteboards.pages', { count: board.pageCount })} ·{' '}
                    {day.format(new Date(board.updatedAt))}
                  </span>
                </span>
              </Link>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={t('whiteboards.delete.open', { title: board.title })}
                onClick={() => {
                  setDeleting(board);
                }}
              >
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      )}
      <AlertDialog
        open={deleting !== null}
        onOpenChange={(next) => {
          if (!next) {
            setDeleting(null);
          }
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('whiteboards.delete.title', { title: deleting?.title ?? '' })}
            </AlertDialogTitle>
            <AlertDialogDescription>{t('whiteboards.delete.body')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('whiteboards.delete.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (deleting !== null) {
                  remove.mutate(deleting.id);
                }
              }}
            >
              {t('whiteboards.delete.confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </PageContainer>
  );
}

/** My whiteboards: mine alone, in this workspace. */
export default function WhiteboardsPage() {
  const { t } = useTranslation();
  const { workspace } = useCurrentWorkspace();
  return (
    <>
      <PageMetadata
        title={pageTitle(t('whiteboards.title'))}
        description={t('whiteboards.intro')}
      />
      {workspace === null ? <PageSkeleton /> : <Boards workspaceId={workspace.id} />}
    </>
  );
}
