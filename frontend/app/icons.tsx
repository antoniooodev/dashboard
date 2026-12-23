import type { Icon as PhosphorIcon, IconProps } from "@phosphor-icons/react";
import {
  ArchiveIcon,
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  ArrowsDownUpIcon,
  BellIcon,
  BuildingsIcon,
  CalendarBlankIcon,
  CalendarCheckIcon,
  CalendarDotsIcon,
  CameraIcon,
  CaretDownIcon,
  CaretLeftIcon,
  CaretRightIcon,
  CaretUpDownIcon,
  CaretUpIcon,
  ChartBarHorizontalIcon,
  ChatCircleIcon,
  CheckCircleIcon,
  CheckIcon,
  CircleNotchIcon,
  ClipboardTextIcon,
  ClockCounterClockwiseIcon,
  ClockIcon,
  CoinsIcon,
  CompassIcon,
  ConfettiIcon,
  CopyIcon,
  CubeIcon,
  DatabaseIcon,
  DeviceMobileIcon,
  DoorOpenIcon,
  DownloadSimpleIcon,
  EnvelopeSimpleIcon,
  EyeIcon,
  FileTextIcon,
  FilesIcon,
  FlagIcon,
  FlipHorizontalIcon,
  FolderOpenIcon,
  FolderSimpleIcon,
  FolderSimplePlusIcon,
  FolderSimpleStarIcon,
  FunnelSimpleIcon,
  GaugeIcon,
  GlobeIcon,
  GridFourIcon,
  HashIcon,
  HeartIcon,
  KanbanIcon,
  KeyIcon,
  ListChecksIcon,
  ListIcon,
  LockKeyIcon,
  MagnifyingGlassIcon,
  MicrophoneIcon,
  MonitorIcon,
  MoonIcon,
  NotePencilIcon,
  PaletteIcon,
  PaperPlaneRightIcon,
  PlusIcon,
  PulseIcon,
  RadioButtonIcon,
  ReceiptIcon,
  RepeatIcon,
  ScreencastIcon,
  ShapesIcon,
  ShieldCheckIcon,
  ShieldIcon,
  SignOutIcon,
  SlidersHorizontalIcon,
  SmileyIcon,
  SparkleIcon,
  SquaresFourIcon,
  StackIcon,
  SunIcon,
  TableIcon,
  TagIcon,
  ThumbsUpIcon,
  TimerIcon,
  TrashIcon,
  TreeStructureIcon,
  UploadSimpleIcon,
  UserCheckIcon,
  UserIcon,
  UserMinusIcon,
  UsersIcon,
  UsersThreeIcon,
  VideoCameraIcon,
  WarningIcon,
  XIcon,
} from "@phosphor-icons/react/ssr";

/**
 * Interface icons: Phosphor glyphs (MIT) exported under the names the
 * dashboard uses. Icons are outlined at rest; pass `filled` for the active
 * or selected state. Glyphs at 16px or smaller use the bold weight so their
 * strokes stay legible. An icon is decorative unless it has an accessible name.
 */
export type AppIconProps = Omit<IconProps, "weight" | "ref"> & {
  filled?: boolean;
};
export type IconComponent = (props: AppIconProps) => React.ReactElement;

function icon(Glyph: PhosphorIcon): IconComponent {
  return function AppIcon({ filled = false, size = 24, ...props }) {
    const named =
      props["aria-label"] !== undefined ||
      props["aria-labelledby"] !== undefined;
    const weight = filled ? "fill" : Number(size) <= 16 ? "bold" : "regular";
    return (
      <Glyph
        size={size}
        weight={weight}
        aria-hidden={named ? undefined : true}
        focusable="false"
        {...props}
      />
    );
  };
}

export const Activity = icon(PulseIcon);
export const Archive = icon(ArchiveIcon);
export const ArrowDown = icon(ArrowDownIcon);
export const ArrowDownUp = icon(ArrowsDownUpIcon);
export const ArrowLeft = icon(ArrowLeftIcon);
export const ArrowRight = icon(ArrowRightIcon);
export const ArrowUp = icon(ArrowUpIcon);
export const Bell = icon(BellIcon);
export const Blocks = icon(SquaresFourIcon);
export const Boxes = icon(CubeIcon);
export const Building2 = icon(BuildingsIcon);
export const CalendarCheck = icon(CalendarCheckIcon);
export const CalendarClock = icon(CalendarDotsIcon);
export const CalendarDays = icon(CalendarBlankIcon);
export const Camera = icon(CameraIcon);
export const Check = icon(CheckIcon);
export const ChevronDown = icon(CaretDownIcon);
export const ChevronLeft = icon(CaretLeftIcon);
export const ChevronRight = icon(CaretRightIcon);
export const ChevronUp = icon(CaretUpIcon);
export const ChevronsUpDown = icon(CaretUpDownIcon);
export const CircleCheck = icon(CheckCircleIcon);
export const CircleDot = icon(RadioButtonIcon);
export const ClipboardList = icon(ClipboardTextIcon);
export const Clock = icon(ClockIcon);
export const Coins = icon(CoinsIcon);
export const Columns3 = icon(KanbanIcon);
export const Compass = icon(CompassIcon);
export const Copy = icon(CopyIcon);
export const Database = icon(DatabaseIcon);
export const DatabaseBackup = icon(ClockCounterClockwiseIcon);
export const DoorOpen = icon(DoorOpenIcon);
export const Download = icon(DownloadSimpleIcon);
export const Eye = icon(EyeIcon);
export const FileClock = icon(FileTextIcon);
export const Files = icon(FilesIcon);
export const Flag = icon(FlagIcon);
export const FlipHorizontal = icon(FlipHorizontalIcon);
export const FolderClosed = icon(FolderSimpleIcon);
export const FolderKanban = icon(FolderSimpleStarIcon);
export const FolderPlus = icon(FolderSimplePlusIcon);
export const FolderTree = icon(TreeStructureIcon);
export const FolderUp = icon(FolderOpenIcon);
export const GanttChart = icon(ChartBarHorizontalIcon);
export const Gauge = icon(GaugeIcon);
export const Globe = icon(GlobeIcon);
export const Hash = icon(HashIcon);
export const Heart = icon(HeartIcon);
export const History = icon(ClockCounterClockwiseIcon);
export const KeyRound = icon(KeyIcon);
export const Layers3 = icon(StackIcon);
export const LayoutDashboard = icon(SquaresFourIcon);
export const LayoutGrid = icon(GridFourIcon);
export const List = icon(ListIcon);
export const ListChecks = icon(ListChecksIcon);
export const ListFilter = icon(FunnelSimpleIcon);
export const LoaderCircle = icon(CircleNotchIcon);
export const LockKeyhole = icon(LockKeyIcon);
export const LogOut = icon(SignOutIcon);
export const Mail = icon(EnvelopeSimpleIcon);
export const Menu = icon(ListIcon);
export const MessageCircle = icon(ChatCircleIcon);
export const Mic = icon(MicrophoneIcon);
export const Monitor = icon(MonitorIcon);
export const MonitorUp = icon(ScreencastIcon);
export const Moon = icon(MoonIcon);
export const NotebookPen = icon(NotePencilIcon);
export const Palette = icon(PaletteIcon);
export const PartyPopper = icon(ConfettiIcon);
export const Plus = icon(PlusIcon);
export const Receipt = icon(ReceiptIcon);
export const Repeat = icon(RepeatIcon);
export const Search = icon(MagnifyingGlassIcon);
export const Send = icon(PaperPlaneRightIcon);
export const Shapes = icon(ShapesIcon);
export const Shield = icon(ShieldIcon);
export const ShieldCheck = icon(ShieldCheckIcon);
export const SlidersHorizontal = icon(SlidersHorizontalIcon);
export const Smartphone = icon(DeviceMobileIcon);
export const SmilePlus = icon(SmileyIcon);
export const Sparkles = icon(SparkleIcon);
export const Sun = icon(SunIcon);
export const Table2 = icon(TableIcon);
export const Tag = icon(TagIcon);
export const ThumbsUp = icon(ThumbsUpIcon);
export const Timer = icon(TimerIcon);
export const Trash2 = icon(TrashIcon);
export const TriangleAlert = icon(WarningIcon);
export const Upload = icon(UploadSimpleIcon);
export const UserCheck = icon(UserCheckIcon);
export const UserMinus = icon(UserMinusIcon);
export const UserRound = icon(UserIcon);
export const Users = icon(UsersIcon);
export const UsersRound = icon(UsersThreeIcon);
export const Video = icon(VideoCameraIcon);
export const X = icon(XIcon);
