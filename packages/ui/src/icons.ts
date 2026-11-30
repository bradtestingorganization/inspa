/**
 * The one map from Inspa action ids to Lucide icons (#1154, for #900).
 *
 * Every icon tool and icon button named in the UI revamp docs page §6.2 (canvas toolbar) and §7.1 (canvas
 * bar), plus the few icon buttons §6.3–§6.4 name and the tools #900 adds (Comment, Draw, Insert,
 * Options, zoom), gets an id here. Components render them through `<Icon name="select" />`
 * (Icon.tsx) and never import from lucide-react directly, so a later icon swap is a one-line change.
 *
 * `lucide` is the icon's kebab-case Lucide name, kept next to the component so the doc's names can be
 * checked against the real export (icons.test.ts). Each icon is a named import, so the bundler keeps
 * only these icons, not the whole set.
 */
import {
  Map,
  ChevronDown,
  ChevronRight,
  Search,
  Diamond,
  Hash,
  Type,
  Square,
  Ellipsis,
  Paperclip,
  AtSign,
  ArrowUp,
  CircleCheck,
  TriangleAlert,
  Monitor,
  Laptop,
  Tablet,
  Smartphone,
  RotateCw,
  Play,
  Share,
  GitPullRequest,
  X,
  Image,
  File,
  ArrowLeft,
  ArrowRight,
  Check,
  AlignHorizontalDistributeCenter,
  AlignStartHorizontal,
  AlignStartVertical,
  AlignVerticalDistributeCenter,
  BookOpen,
  Columns3,
  Frame,
  Grid3x3,
  ImagePlus,
  Layers,
  ListChecks,
  Maximize,
  Minimize,
  MessageSquare,
  MousePointer2,
  Move,
  PanelLeft,
  PanelRight,
  Pencil,
  Pipette,
  Plus,
  Pointer,
  Redo2,
  Sparkles,
  SquareSplitHorizontal,
  Star,
  StickyNote,
  SunMoon,
  Undo2,
  Workflow,
  ZoomIn,
  ZoomOut,
  Ticket,
  Lock,
  SquareTerminal,
  Sun,
  Moon,
  Users,
  LayoutTemplate,
  History,
  Command,
  Palette,
  CornerDownRight,
  TextAlignStart,
  TextAlignCenter,
  TextAlignEnd,
  Minus,
  ArrowDown,
  ClipboardList,
  SquareDashed,
  SquareRoundCorner,
  BetweenHorizontalStart,
  ALargeSmall,
  Bold,
  Baseline,
  PaintBucket,
  Expand,
  Shrink,
  CornerLeftUp,
  SquarePen,
  type LucideIcon,
} from "lucide-react";

export interface IconEntry {
  /** The Lucide icon's kebab-case name (as on lucide.dev). */
  lucide: string;
  icon: LucideIcon;
}

export const ICONS = {
  // §6.2 canvas toolbar: mode tools
  select: { lucide: "mouse-pointer-2", icon: MousePointer2 },
  design: { lucide: "move", icon: Move },
  interact: { lucide: "pointer", icon: Pointer },
  // §6.2 canvas toolbar: tools (#900 adds Comment, Draw and Insert to the FT)
  note: { lucide: "sticky-note", icon: StickyNote },
  comment: { lucide: "message-square", icon: MessageSquare },
  draw: { lucide: "pencil", icon: Pencil },
  insert: { lucide: "plus", icon: Plus },
  eyedropper: { lucide: "pipette", icon: Pipette },
  // §6.2 canvas toolbar: frame, View ▾ and Check ▾ triggers
  breakpoints: { lucide: "columns-3", icon: Columns3 },
  view: { lucide: "sun-moon", icon: SunMoon },
  grid: { lucide: "grid-3x3", icon: Grid3x3 },
  check: { lucide: "list-checks", icon: ListChecks },
  // Zoom menu (§6.2 and §7.1, now in the top bar)
  "zoom-in": { lucide: "zoom-in", icon: ZoomIn },
  "zoom-out": { lucide: "zoom-out", icon: ZoomOut },
  "zoom-fit": { lucide: "maximize", icon: Maximize },
  /** The minimap toggle in the navigator island (E03 SH-5). */
  minimap: { lucide: "map", icon: Map },
  // Full screen for the focused screen (focusFull.ts): in and out.
  maximize: { lucide: "maximize", icon: Maximize },
  minimize: { lucide: "minimize", icon: Minimize },
  // Options (the prompt's "1 · 2 · 3 · 4" options, §6.4) and new-screen generation (§7.1 ✦ New ▾)
  options: { lucide: "layers", icon: Layers },
  "new-screen": { lucide: "sparkles", icon: Sparkles },
  // §7.1 canvas bar
  section: { lucide: "frame", icon: Frame },
  flows: { lucide: "workflow", icon: Workflow },
  "align-left": { lucide: "align-start-vertical", icon: AlignStartVertical },
  "align-top": { lucide: "align-start-horizontal", icon: AlignStartHorizontal },
  "distribute-horizontal": { lucide: "align-horizontal-distribute-center", icon: AlignHorizontalDistributeCenter },
  "distribute-vertical": { lucide: "align-vertical-distribute-center", icon: AlignVerticalDistributeCenter },
  // §6.3–§6.4 panel and composer icon buttons
  "toggle-left-panel": { lucide: "panel-left", icon: PanelLeft },
  "toggle-right-panel": { lucide: "panel-right", icon: PanelRight },
  recipes: { lucide: "book-open", icon: BookOpen },
  "add-image": { lucide: "image-plus", icon: ImagePlus },
  // The doc says `split-square-horizontal`; Lucide renamed it `square-split-horizontal` (same glyph).
  compare: { lucide: "square-split-horizontal", icon: SquareSplitHorizontal },
  // Top bar (ui-revamp §10.1): the session's Undo and Redo are icon buttons
  undo: { lucide: "undo-2", icon: Undo2 },
  redo: { lucide: "redo-2", icon: Redo2 },
  // Ink and Three Levels (ui-revamp §10): menus, rows, the composer and the breadcrumb.
  "chevron-down": { lucide: "chevron-down", icon: ChevronDown },
  "chevron-right": { lucide: "chevron-right", icon: ChevronRight },
  search: { lucide: "search", icon: Search },
  component: { lucide: "diamond", icon: Diamond },
  frame: { lucide: "hash", icon: Hash },
  text: { lucide: "type", icon: Type },
  box: { lucide: "square", icon: Square },
  more: { lucide: "ellipsis", icon: Ellipsis },
  attach: { lucide: "paperclip", icon: Paperclip },
  mention: { lucide: "at-sign", icon: AtSign },
  send: { lucide: "arrow-up", icon: ArrowUp },
  ok: { lucide: "circle-check", icon: CircleCheck },
  warn: { lucide: "triangle-alert", icon: TriangleAlert },
  screen: { lucide: "monitor", icon: Monitor },
  // Resolution presets: one icon per device type, and portrait / landscape.
  laptop: { lucide: "laptop", icon: Laptop },
  tablet: { lucide: "tablet", icon: Tablet },
  smartphone: { lucide: "smartphone", icon: Smartphone },
  rotate: { lucide: "rotate-cw", icon: RotateCw },
  play: { lucide: "play", icon: Play },
  plus: { lucide: "plus", icon: Plus },
  share: { lucide: "share", icon: Share },
  pr: { lucide: "git-pull-request", icon: GitPullRequest },
  close: { lucide: "x", icon: X },
  image: { lucide: "image", icon: Image },
  file: { lucide: "file", icon: File },
  back: { lucide: "arrow-left", icon: ArrowLeft },
  forward: { lucide: "arrow-right", icon: ArrowRight },
  tick: { lucide: "check", icon: Check },
  // Sessions (#1378): a starred change.
  star: { lucide: "star", icon: Star },
  // The omnibar and the six verbs (ui-revamp §11, palette/verbs.ts): Ask, Ticket, Open, and its row kinds.
  ask: { lucide: "sparkles", icon: Sparkles },
  ticket: { lucide: "ticket", icon: Ticket },
  open: { lucide: "corner-down-right", icon: CornerDownRight },
  command: { lucide: "command", icon: Command },
  token: { lucide: "palette", icon: Palette },
  recent: { lucide: "history", icon: History },
  // Ink v8: designer controls, Scratch notes and drafts, the activity pane, the chrome theme, Share.
  lock: { lucide: "lock", icon: Lock },
  sticky: { lucide: "sticky-note", icon: StickyNote },
  terminal: { lucide: "square-terminal", icon: SquareTerminal },
  sun: { lucide: "sun", icon: Sun },
  moon: { lucide: "moon", icon: Moon },
  people: { lucide: "users", icon: Users },
  draft: { lucide: "layout-template", icon: LayoutTemplate },
  // The element bar (in-place editing): text alignment, the steppers' minus, a column's direction.
  "text-align-left": { lucide: "text-align-start", icon: TextAlignStart },
  "text-align-center": { lucide: "text-align-center", icon: TextAlignCenter },
  "text-align-right": { lucide: "text-align-end", icon: TextAlignEnd },
  minus: { lucide: "minus", icon: Minus },
  "arrow-down": { lucide: "arrow-down", icon: ArrowDown },
  // The Flows tab: move a step up, and a flow's report.
  "arrow-up": { lucide: "arrow-up", icon: ArrowUp },
  report: { lucide: "clipboard-list", icon: ClipboardList },
  // The element bar's icon-only controls: the steppers, weight, colours, image fit, edit component, select parent.
  padding: { lucide: "square-dashed", icon: SquareDashed },
  radius: { lucide: "square-round-corner", icon: SquareRoundCorner },
  gap: { lucide: "between-horizontal-start", icon: BetweenHorizontalStart },
  "font-size": { lucide: "a-large-small", icon: ALargeSmall },
  weight: { lucide: "bold", icon: Bold },
  "text-colour": { lucide: "baseline", icon: Baseline },
  fill: { lucide: "paint-bucket", icon: PaintBucket },
  "fit-cover": { lucide: "expand", icon: Expand },
  "fit-contain": { lucide: "shrink", icon: Shrink },
  "edit-component": { lucide: "square-pen", icon: SquarePen },
  "select-parent": { lucide: "corner-left-up", icon: CornerLeftUp },
} as const satisfies Record<string, IconEntry>;

export type IconName = keyof typeof ICONS;

export const ICON_NAMES = Object.keys(ICONS) as IconName[];
