import type { ComponentType, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowUpRight,
  Circle,
  Eraser,
  Hand,
  Highlighter,
  Lasso,
  Minus,
  Pen,
  Redo2,
  Square,
  Trash2,
  Type,
  Undo2,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { INK } from '@/features/whiteboards/colours';
import type { ToolName, ToolState } from '@/features/whiteboards/tools';
import { BOARD_COLOURS } from '@api-types/whiteboards';

const TOOLS: readonly { name: ToolName; icon: ComponentType<{ className?: string }> }[] = [
  { name: 'pen', icon: Pen },
  { name: 'highlighter', icon: Highlighter },
  { name: 'eraser', icon: Eraser },
  { name: 'select', icon: Lasso },
  { name: 'text', icon: Type },
  { name: 'line', icon: Minus },
  { name: 'arrow', icon: ArrowUpRight },
  { name: 'rect', icon: Square },
  { name: 'ellipse', icon: Circle },
];

function ToolButton({
  label,
  pressed,
  disabled,
  onClick,
  children,
}: {
  label: string;
  pressed?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'flex size-11 shrink-0 items-center justify-center rounded-md transition-colors pointer-fine:size-8 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-35 [&_svg]:size-4.5',
        pressed === true ? 'bg-primary text-primary-foreground' : 'hover:bg-sunken',
      )}
    >
      {children}
    </button>
  );
}

const Divider = () => <span aria-hidden="true" className="mx-1 h-6 w-px shrink-0 bg-border" />;

/** The tools, in one row that scrolls sideways on a phone. */
export function BoardToolbar({
  tool,
  onTool,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  selected,
  onDeleteSelected,
}: {
  tool: ToolState;
  onTool: (tool: ToolState) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  selected: number;
  onDeleteSelected: () => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      role="toolbar"
      aria-label={t('whiteboards.toolbar')}
      className="flex items-center gap-0.5 overflow-x-auto border-b bg-card px-2 py-1 [scrollbar-width:none]"
    >
      {TOOLS.map(({ name, icon: Icon }) => (
        <ToolButton
          key={name}
          label={t(`whiteboards.tools.${name}`)}
          pressed={tool.tool === name}
          onClick={() => {
            onTool({ ...tool, tool: name });
          }}
        >
          <Icon />
        </ToolButton>
      ))}
      <Divider />
      {BOARD_COLOURS.map((colour) => (
        <ToolButton
          key={colour}
          label={t(`whiteboards.colours.${colour}`)}
          onClick={() => {
            onTool({ ...tool, colour });
          }}
        >
          <span
            className={cn(
              'size-5 rounded-full ring-offset-2 ring-offset-card',
              tool.colour === colour ? 'ring-2 ring-foreground' : 'ring-1 ring-black/15',
            )}
            style={{ backgroundColor: INK[colour] }}
          />
        </ToolButton>
      ))}
      <Divider />
      {([0, 1, 2] as const).map((width) => (
        <ToolButton
          key={width}
          label={t(`whiteboards.widths.${String(width) as '0' | '1' | '2'}`)}
          pressed={tool.width === width}
          onClick={() => {
            onTool({ ...tool, width });
          }}
        >
          <span
            className="rounded-full bg-current"
            style={{ width: 4 + width * 4, height: 4 + width * 4 }}
          />
        </ToolButton>
      ))}
      <Divider />
      <ToolButton label={t('whiteboards.undo')} disabled={!canUndo} onClick={onUndo}>
        <Undo2 />
      </ToolButton>
      <ToolButton label={t('whiteboards.redo')} disabled={!canRedo} onClick={onRedo}>
        <Redo2 />
      </ToolButton>
      {selected === 0 ? null : (
        <ToolButton label={t('whiteboards.deleteSelected')} onClick={onDeleteSelected}>
          <Trash2 />
        </ToolButton>
      )}
      <Divider />
      <ToolButton
        label={t('whiteboards.finger')}
        pressed={tool.finger}
        onClick={() => {
          onTool({ ...tool, finger: !tool.finger });
        }}
      >
        <Hand />
      </ToolButton>
    </div>
  );
}
