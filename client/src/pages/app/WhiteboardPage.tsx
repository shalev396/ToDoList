import { useCallback } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useWhiteboard } from '@/api/queries/whiteboards';
import { PageMetadata } from '@/components/shared/PageMetadata';
import { Button } from '@/components/ui/button';
import { pageTitle } from '@/data/pageTitles';
import { PageContainer, PageHeader } from '@/features/shell/PageHeader';
import { PageSkeleton } from '@/features/shell/PageSkeleton';
import { BoardView } from '@/features/whiteboards/BoardView';
import { useCurrentWorkspace } from '@/features/workspaces/useCurrentWorkspace';
import { useLanguage } from '@/hooks/useLanguage';
import { pathTo, ROUTES } from '@/router/routes';

function OpenBoard({ workspaceId, id }: { workspaceId: string; id: string }) {
  const { t } = useTranslation();
  const { language } = useLanguage();
  const { data, isError, refetch } = useWhiteboard(workspaceId, id);
  const reload = useCallback(() => {
    void refetch();
  }, [refetch]);
  if (data !== undefined) {
    return (
      <>
        <PageMetadata title={pageTitle(data.title)} description={t('whiteboards.intro')} />
        <BoardView workspaceId={workspaceId} board={data} reload={reload} />
      </>
    );
  }
  if (!isError) {
    return <PageSkeleton />;
  }
  return (
    <PageContainer>
      <PageHeader title={t('whiteboards.title')} description={t('whiteboards.loadFailed')} />
      <div className="flex gap-2">
        <Button onClick={reload}>{t('whiteboards.retry')}</Button>
        <Button asChild variant="outline">
          <Link to={pathTo(ROUTES.WHITEBOARDS, language)}>{t('whiteboards.back')}</Link>
        </Button>
      </div>
    </PageContainer>
  );
}

export default function WhiteboardPage() {
  const { workspace } = useCurrentWorkspace();
  const { board = '' } = useParams<{ board: string }>();
  if (workspace === null) {
    return <PageSkeleton />;
  }
  return <OpenBoard key={`${workspace.id}/${board}`} workspaceId={workspace.id} id={board} />;
}
