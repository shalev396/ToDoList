import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useWhiteboards } from '@/api/queries/whiteboards';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { foldersOf } from '@/features/whiteboards/folders';

/** Puts the open whiteboard in a folder, an old one or a new one. */
export function FolderDialog({
  workspaceId,
  folder,
  onSave,
  onClose,
}: {
  workspaceId: string;
  folder: string | null;
  onSave: (folder: string | null) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { data: boards = [] } = useWhiteboards(workspaceId);
  const [name, setName] = useState(folder ?? '');
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('whiteboards.move')}</DialogTitle>
          <DialogDescription>{t('whiteboards.moveHint')}</DialogDescription>
        </DialogHeader>
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            onSave(name.trim() === '' ? null : name.trim());
          }}
        >
          <Input
            dir="auto"
            maxLength={100}
            value={name}
            aria-label={t('whiteboards.folderName')}
            placeholder={t('whiteboards.folderName')}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
          <Button type="submit">{t('whiteboards.moveSave')}</Button>
        </form>
        <div className="flex flex-wrap gap-1.5">
          {foldersOf(boards).map(({ path }) => (
            <Button
              key={path}
              variant="outline"
              size="sm"
              onClick={() => {
                setName(path);
              }}
            >
              <bdi>{path}</bdi>
            </Button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
