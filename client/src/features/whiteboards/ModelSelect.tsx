import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Check, ChevronsUpDown } from 'lucide-react';
import { searchAiModels } from '@/api/services/whiteboardService';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import type { CatalogModel } from '@api-types/ai';

/** A search of OpenRouter's catalog. The list is whatever OpenRouter lists, not one we keep. */
export function ModelSelect({
  workspaceId,
  value,
  onChange,
  onCurrent,
  disabled = false,
}: {
  workspaceId: string;
  value: string;
  onChange: (model: string) => void;
  /** The chosen model's catalog row, once the search knows it. */
  onCurrent?: (model: CatalogModel | null) => void;
  disabled?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebounced(query);
    }, 200);
    return () => {
      clearTimeout(timer);
    };
  }, [query]);
  const search = useQuery({
    queryKey: ['ai-models', workspaceId, debounced, value],
    queryFn: ({ signal }) =>
      searchAiModels(workspaceId, debounced, value, { signal, suppressErrorToast: true }),
    enabled: open || onCurrent !== undefined,
    staleTime: 60 * 60 * 1000,
  });
  const models = search.data?.models ?? [];
  const current = models.find((model) => model.id === value) ?? null;
  useEffect(() => {
    onCurrent?.(current);
  }, [current, onCurrent]);

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setQuery('');
        }
      }}
    >
      <PopoverTrigger
        disabled={disabled}
        className="flex h-8 min-w-0 flex-1 items-center gap-1 rounded-sm border border-input bg-card px-2 text-start text-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-60"
      >
        <span className="min-w-0 flex-1 truncate" dir="ltr">
          {current?.name ?? value}
        </span>
        <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-0" dir={i18n.dir()}>
        <Command shouldFilter={false} label={t('whiteboards.tutor.modelSearch')}>
          <CommandInput
            value={query}
            onValueChange={setQuery}
            placeholder={t('whiteboards.tutor.modelSearch')}
            aria-label={t('whiteboards.tutor.modelSearch')}
          />
          <CommandList>
            <CommandEmpty>{t('whiteboards.tutor.modelEmpty')}</CommandEmpty>
            <CommandGroup>
              {models.map((model) => (
                <CommandItem
                  key={model.id}
                  value={model.id}
                  onSelect={() => {
                    onChange(model.id);
                    setOpen(false);
                    setQuery('');
                  }}
                >
                  <Check
                    aria-hidden="true"
                    className={cn('size-4', model.id === value ? 'opacity-100' : 'opacity-0')}
                  />
                  <span className="min-w-0 flex-1 truncate" dir="ltr">
                    {model.name}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
