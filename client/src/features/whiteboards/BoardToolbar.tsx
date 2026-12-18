import type { ComponentType, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowUpRight,
  Circle,
  CirclePlus,
  Eraser,
  Hand,
  Highlighter,
  Lasso,
  Minus,
  PenLine,
  Redo2,
  Shapes,
  Square,
  SquareDashed,
  Trash2,
  Type,
  Undo2,
} from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { INK } from '@/features/whiteboards/colours';
import type { ToolName, ToolState } from '@/features/whiteboards/tools';
import { BOARD_COLOURS } from '@api-types/whiteboards';

type Icon = ComponentType<{ className?: string }>;

const TOOLS: readonly { name: ToolName; icon: Icon }[] = [
  { name: 'select', icon: Lasso },
  { name: 'text', icon: Type },
  { name: 'pen', icon: PenLine },
  { name: 'highlighter', icon: Highlighter },
  { name: 'eraser', icon: Eraser },
];
const SHAPES: readonly { name: ToolName; icon: Icon }[] = [
  { name: 'line', icon: Minus },
  { name: 'arrow', icon: ArrowUpRight },
  { name: 'rect', icon: Square },
  { name: 'ellipse', icon: Circle },
];
const WITHOUT_INK: readonly ToolName[] = ['select', 'eraser', 'block'];
const PENCIL: readonly ToolName[] = ['pen', 'highlighter', 'eraser', 'select'];

const button = (pressed = false) =>
  cn(
    'flex size-11 shrink-0 items-center justify-center rounded-lg transition-colors pointer-fine:size-9 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:opacity-35 [&_svg]:size-5',
    pressed ? 'bg-primary/12 text-primary' : 'hover:bg-sunken',
  );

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
      className={button(pressed)}
    >
      {children}
    </button>
  );
}

const Divider = () => <span aria-hidden="true" className="mx-1 h-6 w-px shrink-0 bg-border" />;
const BAR =
  'pointer-events-auto flex max-w-full items-center gap-0.5 overflow-x-auto rounded-2xl border bg-card p-1 shadow-lg [scrollbar-width:none]';

/** The tools, floating at the bottom of the page; the chosen one's colours and widths above them. */
/** The tools a pencil can switch to. Double-tap and squeeze never reach a web page, so this bar does. */
export function PencilBar({
  tool,
  onTool,
}: {
  tool: ToolState;
  onTool: (tool: ToolState) => void;
}) {
  const { t } = useTranslation();
  return (
    <div
      role="toolbar"
      aria-label={t('whiteboards.pencil')}
      className="pointer-events-auto absolute top-3 left-3 z-30"
    >
      <div className={BAR}>
        {PENCIL.map((name) => {
          const ToolIcon = TOOLS.find((item) => item.name === name)?.icon;
          if (ToolIcon === undefined) {
            return null;
          }
          return (
            <ToolButton
              key={name}
              label={t(`whiteboards.tools.${name}`)}
              pressed={tool.tool === name}
              onClick={() => {
                const colour =
                  name === 'highlighter' && tool.colour === 'ink' ? 'yellow' : tool.colour;
                onTool({ ...tool, tool: name, colour });
              }}
            >
              <ToolIcon />
            </ToolButton>
          );
        })}
      </div>
    </div>
  );
}

export function BoardToolbar({
  tool,
  onTool,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  selected,
  onDeleteSelected,
  insert,
}: {
  tool: ToolState;
  onTool: (tool: ToolState) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  selected: number;
  onDeleteSelected: () => void;
  /** The items of the + menu. */
  insert: ReactNode;
}) {
  const { t } = useTranslation();
  const choose = (name: ToolName) => {
    const colour = name === 'highlighter' && tool.colour === 'ink' ? 'yellow' : tool.colour;
    onTool({ ...tool, tool: name, colour });
  };
  const shape = SHAPES.find(({ name }) => name === tool.tool);
  const ShapeIcon = shape?.icon ?? Shapes;
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex flex-col items-center gap-2 px-2 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      {tool.tool === 'eraser' ? (
        <div role="group" aria-label={t('whiteboards.eraser')} className={BAR}>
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
                className="rounded-full border-2 border-current"
                style={{ width: 8 + width * 8, height: 8 + width * 8 }}
              />
            </ToolButton>
          ))}
          <Divider />
          <ToolButton
            label={t('whiteboards.eraserWhole')}
            pressed={tool.eraser !== 'part'}
            onClick={() => {
              onTool({ ...tool, eraser: 'stroke' });
            }}
          >
            <Eraser />
          </ToolButton>
          <ToolButton
            label={t('whiteboards.eraserPart')}
            pressed={tool.eraser === 'part'}
            onClick={() => {
              onTool({ ...tool, eraser: 'part' });
            }}
          >
            <Minus />
          </ToolButton>
        </div>
      ) : null}
      {WITHOUT_INK.includes(tool.tool) ? null : (
        <div role="group" aria-label={t('whiteboards.ink')} className={BAR}>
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
                  tool.colour === colour ? 'ring-2 ring-primary' : 'ring-1 ring-foreground/15',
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
        </div>
      )}
      <div role="toolbar" aria-label={t('whiteboards.toolbar')} className={BAR}>
        {TOOLS.map(({ name, icon: ToolIcon }) => (
          <ToolButton
            key={name}
            label={t(`whiteboards.tools.${name}`)}
            pressed={tool.tool === name}
            onClick={() => {
              choose(name);
            }}
          >
            <ToolIcon />
          </ToolButton>
        ))}
        <DropdownMenu>
          <DropdownMenuTrigger
            title={t('whiteboards.shapes')}
            aria-label={t('whiteboards.shapes')}
            className={button(shape !== undefined)}
          >
            <ShapeIcon />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top">
            {SHAPES.map(({ name, icon: ToolIcon }) => (
              <DropdownMenuItem
                key={name}
                onSelect={() => {
                  choose(name);
                }}
              >
                <ToolIcon />
                {t(`whiteboards.tools.${name}`)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <DropdownMenu>
          <DropdownMenuTrigger
            title={t('whiteboards.insert')}
            aria-label={t('whiteboards.insert')}
            className={button()}
          >
            <CirclePlus />
          </DropdownMenuTrigger>
          <DropdownMenuContent side="top">{insert}</DropdownMenuContent>
        </DropdownMenu>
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
        <ToolButton
          label={t('whiteboards.finger')}
          pressed={tool.finger}
          onClick={() => {
            onTool({ ...tool, finger: !tool.finger });
          }}
        >
          <Hand />
        </ToolButton>
        <Divider />
        <ToolButton
          label={t('whiteboards.tools.block')}
          pressed={tool.tool === 'block'}
          onClick={() => {
            choose('block');
          }}
        >
          <SquareDashed />
        </ToolButton>
      </div>
    </div>
  );
}
