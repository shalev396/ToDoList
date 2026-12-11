import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Copy } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { phraseAround } from '@/lib/phraseAround';

/**
 * A value shown for copying: read-only, selected on focus. Toasts say only that it was copied
 * (never the value).
 */
export function CopyField({
  label,
  value,
  name,
}: {
  label: string;
  value: string;
  /** For tests and the page's own bookkeeping: `data-copy-field`. */
  name: string;
}) {
  const { t } = useTranslation();
  const inputRef = useRef<HTMLInputElement>(null);
  // Named by its visible "Copy" plus the field's label for screen readers only: "Copy MCP address".
  const [before, after] = phraseAround((slot) => t('connect.copyLabel', { copy: slot, label }));
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      toast.success(t('connect.copied'));
    } catch {
      inputRef.current?.select();
      toast.error(t('connect.copyFailed'));
    }
  };
  return (
    <div className="flex flex-col gap-1.5">
      <span className="text-sm font-medium">{label}</span>
      <div className="flex gap-2">
        <Input
          ref={inputRef}
          value={value}
          readOnly
          dir="ltr"
          data-copy-field={name}
          aria-label={label}
          className="min-w-0 flex-1 bg-sunken text-start font-mono text-[13px]"
          onFocus={(event) => {
            event.currentTarget.select();
          }}
        />
        <Button type="button" variant="outline" onClick={() => void copy()}>
          <Copy aria-hidden="true" />
          {before ? <span className="sr-only">{before}</span> : null}
          {t('connect.copy')}
          {after ? <span className="sr-only">{after}</span> : null}
        </Button>
      </div>
    </div>
  );
}
