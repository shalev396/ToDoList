import { useState, type FormEvent } from 'react';
import { isAxiosError } from 'axios';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { BookOpen, Check, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { useCreateWhiteboard, useNotability, useNotabilityNotes } from '@/api/queries/whiteboards';
import { attachNotabilityNote, removeDocument } from '@/api/services/whiteboardService';
import { importFile } from '@/features/whiteboards/importPdf';
import { FormError } from '@/components/auth/auth-ui';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { useLanguage } from '@/hooks/useLanguage';
import { pathTo, ROUTES, whiteboardPath } from '@/router/routes';
import type { NotabilityNote } from '@api-types/notability';
import type { WhiteboardSourceView } from '@api-types/whiteboards';

interface BoardIds {
  workspaceId: string;
  boardId: string;
}

function Found({
  workspaceId,
  query,
  onAdd,
  onOpen,
  added,
  adding,
}: {
  workspaceId: string;
  query: string;
  onAdd: (note: NotabilityNote) => void;
  onOpen: (note: NotabilityNote) => void;
  added: readonly string[];
  adding: string | null;
}) {
  const { t } = useTranslation();
  const notes = useNotabilityNotes(workspaceId, query);
  if (notes.isError) {
    return <FormError>{t('whiteboards.notability.failed')}</FormError>;
  }
  if (notes.data === undefined) {
    return <Skeleton className="h-24 w-full" />;
  }
  if (notes.data.length === 0) {
    return <p className="text-sm text-muted-foreground">{t('whiteboards.notability.nothing')}</p>;
  }
  return (
    <ul className="flex max-h-64 flex-col gap-1 overflow-y-auto">
      {notes.data.map((note) => (
        <li key={note.id} className="flex items-center gap-2 rounded-md border p-2">
          <div className="min-w-0 flex-1">
            <p dir="auto" className="truncate text-sm font-medium">
              {note.title}
            </p>
            {note.detail === null ? null : (
              <p dir="auto" className="truncate text-xs text-muted-foreground">
                {note.detail}
              </p>
            )}
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={adding !== null}
            aria-label={t('whiteboards.notability.openNotebook', { title: note.title })}
            onClick={() => {
              onOpen(note);
            }}
          >
            <BookOpen />
            {t('whiteboards.notability.notebook')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={adding !== null || added.includes(note.id)}
            aria-label={t('whiteboards.notability.addNote', { title: note.title })}
            onClick={() => {
              onAdd(note);
            }}
          >
            {added.includes(note.id) ? <Check /> : <Plus />}
            {t('whiteboards.notability.add')}
          </Button>
        </li>
      ))}
    </ul>
  );
}

function Search({ workspaceId, boardId, onChange }: BoardIds & { onChange: () => void }) {
  const { t } = useTranslation();
  const { language } = useLanguage();
  const navigate = useNavigate();
  const create = useCreateWhiteboard(workspaceId);
  const [text, setText] = useState('');
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState<string | null>(null);
  const [added, setAdded] = useState<string[]>([]);
  const add = async (note: NotabilityNote) => {
    setAdding(note.id);
    try {
      const addedNote = await attachNotabilityNote(workspaceId, boardId, note);
      for (const file of addedNote.files ?? []) {
        const bytes = Uint8Array.from(atob(file.base64), (char) => char.charCodeAt(0));
        await importFile(
          workspaceId,
          boardId,
          new File([bytes], file.name, { type: file.mime }),
          () => undefined,
        );
      }
      setAdded((before) => [...before, note.id]);
      onChange();
    } catch (error) {
      const said = isAxiosError<{ message?: string }>(error)
        ? error.response?.data.message
        : undefined;
      toast.error(said ?? t('whiteboards.notability.failed'));
    } finally {
      setAdding(null);
    }
  };
  const openNotebook = async (note: NotabilityNote) => {
    setAdding(note.id);
    try {
      const board = await create.mutateAsync(note.title);
      const addedNote = await attachNotabilityNote(workspaceId, board.id, note);
      for (const file of addedNote.files ?? []) {
        const bytes = Uint8Array.from(atob(file.base64), (char) => char.charCodeAt(0));
        await importFile(
          workspaceId,
          board.id,
          new File([bytes], file.name, { type: file.mime }),
          () => undefined,
        );
      }
      void navigate(pathTo(whiteboardPath(board.id), language));
    } catch (error) {
      const said = isAxiosError<{ message?: string }>(error)
        ? error.response?.data.message
        : undefined;
      toast.error(said ?? t('whiteboards.notability.failed'));
    } finally {
      setAdding(null);
    }
  };
  return (
    <>
      <form
        className="flex gap-2"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          setQuery(text.trim());
        }}
      >
        <Input
          dir="auto"
          type="search"
          maxLength={200}
          value={text}
          aria-label={t('whiteboards.notability.search')}
          placeholder={t('whiteboards.notability.search')}
          onChange={(event) => {
            setText(event.target.value);
          }}
        />
        <Button type="submit">{t('whiteboards.notability.find')}</Button>
      </form>
      <Found
        workspaceId={workspaceId}
        query={query}
        added={added}
        adding={adding}
        onAdd={(note) => void add(note)}
        onOpen={(note) => void openNotebook(note)}
      />
    </>
  );
}

/** What the tutor can read besides the page, and a search of the member's Notability to add to it. */
export function NotabilityDialog({
  workspaceId,
  boardId,
  sources,
  onChange,
  onClose,
}: BoardIds & {
  sources: readonly WhiteboardSourceView[];
  onChange: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { language } = useLanguage();
  const status = useNotability(workspaceId);
  const remove = (id: string) => {
    void removeDocument(workspaceId, boardId, id).then(onChange, () => undefined);
  };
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
          <DialogTitle>{t('whiteboards.notability.title')}</DialogTitle>
          <DialogDescription>{t('whiteboards.notability.body')}</DialogDescription>
        </DialogHeader>
        {sources.length === 0 ? null : (
          <ul className="flex max-h-40 flex-col gap-1 overflow-y-auto">
            {sources.map(({ id, title }) => (
              <li key={id} className="flex items-center gap-2 text-sm">
                <span dir="auto" className="min-w-0 flex-1 truncate">
                  {title}
                </span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('whiteboards.notability.removeNote', { title })}
                  onClick={() => {
                    remove(id);
                  }}
                >
                  <Trash2 />
                </Button>
              </li>
            ))}
          </ul>
        )}
        {status.data?.connected === true ? (
          <Search workspaceId={workspaceId} boardId={boardId} onChange={onChange} />
        ) : status.isPending ? (
          <Skeleton className="h-9 w-full" />
        ) : (
          <Button asChild className="self-start">
            <Link to={pathTo(ROUTES.AI, language)}>{t('whiteboards.notability.connect')}</Link>
          </Button>
        )}
      </DialogContent>
    </Dialog>
  );
}
