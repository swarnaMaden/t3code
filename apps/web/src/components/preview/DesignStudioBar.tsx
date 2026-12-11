import {
  type EnvironmentId,
  FILL_PREVIEW_VIEWPORT,
  type PreviewViewportSetting,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  Columns2Icon,
  LaptopIcon,
  LayoutGridIcon,
  Maximize2Icon,
  MonitorIcon,
  MoonIcon,
  PencilIcon,
  RectangleVerticalIcon,
  SmartphoneIcon,
  SunIcon,
  TabletIcon,
} from "lucide-react";

import { useDesignStudioState } from "../../state/designStudio";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { Toggle as ToggleButton } from "../ui/toggle";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  DESIGN_FRAMES,
  DESIGN_THEMES,
  type DesignFrame,
  type DesignScreenRef,
  type DesignTheme,
  designBoardUrl,
  designEntryUrl,
  designScreenUrl,
  findScreen,
  locateDesignUrl,
  newEditSession,
  screenKey,
} from "./designStudioUrl";

const VIEWPORTS = [
  { id: "fill", width: 0, height: 0 },
  { id: "390", width: 390, height: 844 },
  { id: "1024", width: 1024, height: 768 },
  { id: "1440", width: 1440, height: 900 },
] as const;

type ViewportId = (typeof VIEWPORTS)[number]["id"];

const viewportId = (setting: PreviewViewportSetting): ViewportId | null =>
  setting._tag === "fill"
    ? "fill"
    : (VIEWPORTS.find((entry) => entry.width === setting.width && entry.height === setting.height)
        ?.id ?? null);

/** The board's cards take the device the screen was being viewed at. */
const FRAME_OF_VIEWPORT: Record<ViewportId, DesignFrame> = {
  fill: "phone",
  "390": "phone",
  "1024": "tablet",
  "1440": "desktop",
};

const VIEWS = ["screen", "board", "compare"] as const;
type View = (typeof VIEWS)[number];

const DEFAULT_VARIANT = "\u0000default";

/**
 * Controls for Design Studio, shown above the preview while the tab is on one of its pages:
 * view (one screen, the board, or one screen's variants and states side by side), screen,
 * variant, state, theme and size. Everything else (pick, comment) is the preview's own.
 */
export function DesignStudioBar(props: {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string | undefined;
  readonly url: string;
  readonly viewport: PreviewViewportSetting;
  readonly onNavigate: (url: string) => void;
  readonly onViewport: (setting: PreviewViewportSetting) => void;
}) {
  const gt = useGT();
  const studio = useDesignStudioState(props.environmentId, props.workspaceRoot);
  const location = studio ? locateDesignUrl(studio, props.url) : null;
  if (!studio || !location) return null;

  const theme = location.theme;
  const current: DesignScreenRef | null = location.view === "screen" ? location : location.compare;
  const view: View = location.view === "screen" ? "screen" : location.compare ? "compare" : "board";
  const frame =
    location.view === "board"
      ? location.frame
      : FRAME_OF_VIEWPORT[viewportId(props.viewport) ?? "fill"];
  const canCompare =
    current !== null && (current.screen.variants.length > 0 || current.screen.states.length > 1);

  // Edit mode, and its session, stay on while moving between screens.
  const edit = location.view === "screen" ? location.edit : null;
  const openScreen = (ref: DesignScreenRef) =>
    props.onNavigate(
      designScreenUrl(studio, { screen: ref.screen, variant: null, state: null, theme, edit }),
    );
  const openBoard = (next: {
    readonly compare: DesignScreenRef | null;
    readonly theme?: DesignTheme;
    readonly frame?: DesignFrame;
  }) => props.onNavigate(designBoardUrl(studio, { theme, frame, ...next }));
  const goScreen = (next: Partial<Parameters<typeof designScreenUrl>[1]>) => {
    if (location.view === "screen") {
      props.onNavigate(designScreenUrl(studio, { ...location, ...next }));
    }
  };

  const viewIcons = { screen: RectangleVerticalIcon, board: LayoutGridIcon, compare: Columns2Icon };
  const viewLabels: Record<View, string> = {
    screen: gt`One screen`,
    board: gt`All screens`,
    compare: gt`Compare variants and states`,
  };
  const themeIcons: Record<DesignTheme, typeof SunIcon> = {
    system: MonitorIcon,
    light: SunIcon,
    dark: MoonIcon,
  };
  const themeLabels: Record<DesignTheme, string> = {
    system: gt`System theme`,
    light: gt`Light theme`,
    dark: gt`Dark theme`,
  };
  const viewportIcons = {
    fill: Maximize2Icon,
    "390": SmartphoneIcon,
    "1024": TabletIcon,
    "1440": LaptopIcon,
  };
  const viewportLabels = {
    fill: gt`Fill the panel`,
    "390": gt`Phone, 390 wide`,
    "1024": gt`Tablet, 1024 wide`,
    "1440": gt`Desktop, 1440 wide`,
  };
  const frameIcons = { phone: SmartphoneIcon, tablet: TabletIcon, desktop: LaptopIcon };
  const frameLabels: Record<DesignFrame, string> = {
    phone: gt`Phone cards`,
    tablet: gt`Tablet cards`,
    desktop: gt`Desktop cards`,
  };

  return (
    <div
      className="flex min-w-0 items-center gap-1.5 border-b border-border px-2 py-1"
      data-design-studio-bar
    >
      <ToggleGroup
        aria-label={gt`View`}
        variant="segmented"
        className="shrink-0"
        value={[view]}
        onValueChange={(value) => {
          const next = VIEWS.find((candidate) => candidate === value[0]);
          if (next === "board") return openBoard({ compare: null });
          if (next === "compare" && current) return openBoard({ compare: current });
          if (next === "screen") {
            if (current) return openScreen(current);
            const entry = designEntryUrl(studio);
            if (entry) props.onNavigate(entry);
          }
        }}
      >
        {VIEWS.map((entry) => {
          const Icon = viewIcons[entry];
          return (
            <Toggle
              key={entry}
              value={entry}
              aria-label={viewLabels[entry]}
              title={viewLabels[entry]}
              disabled={entry === "compare" && !canCompare}
            >
              <Icon className="size-3.5" />
            </Toggle>
          );
        })}
      </ToggleGroup>

      <Select
        value={current ? screenKey(current) : null}
        onValueChange={(value) => {
          const next = value === null ? null : findScreen(studio, value);
          if (!next) return;
          if (view === "compare") return openBoard({ compare: next });
          openScreen(next);
        }}
      >
        <SelectTrigger size="compact" aria-label={gt`Screen`} className="w-auto min-w-0 max-w-56">
          <SelectValue>
            {current
              ? `${current.journey.title ?? current.journey.name} › ${current.screen.title ?? current.screen.id}`
              : gt`All screens`}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {studio.journeys.map((journey) => (
            <SelectGroup key={journey.name}>
              <SelectGroupLabel>{journey.title ?? journey.name}</SelectGroupLabel>
              {journey.screens.map((screen) => (
                <SelectItem key={screen.id} value={screenKey({ journey, screen })}>
                  {screen.title ?? screen.id}
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectPopup>
      </Select>

      {location.view === "screen" && location.screen.variants.length > 0 ? (
        <Select
          value={location.variant ?? DEFAULT_VARIANT}
          onValueChange={(value) =>
            goScreen({ variant: value === DEFAULT_VARIANT || value === null ? null : value })
          }
        >
          <SelectTrigger size="compact" aria-label={gt`Variant`} className="w-auto min-w-0">
            <SelectValue>{location.variant ?? gt`Default`}</SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            <SelectItem value={DEFAULT_VARIANT}>{gt`Default`}</SelectItem>
            {location.screen.variants.map((variant) => (
              <SelectItem key={variant} value={variant}>
                {variant}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}

      {location.view === "screen" && location.screen.states.length > 0 ? (
        <Select
          value={location.state ?? location.screen.states[0] ?? null}
          onValueChange={(value) => goScreen({ state: value })}
        >
          <SelectTrigger size="compact" aria-label={gt`State`} className="w-auto min-w-0">
            <SelectValue />
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {location.screen.states.map((state) => (
              <SelectItem key={state} value={state}>
                {state}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}

      <div className="ms-auto flex shrink-0 items-center gap-1.5">
        {location.view === "screen" ? (
          <ToggleButton
            size="compact"
            variant="ghost"
            pressed={location.edit !== null}
            onPressedChange={(pressed) => goScreen({ edit: pressed ? newEditSession() : null })}
            aria-label={gt({ context: "toggle, turns on editing the screen" })`Edit`}
            title={gt`Edit: select an element to change its style, double-click text to change it`}
          >
            <PencilIcon className="size-3.5" />
          </ToggleButton>
        ) : null}
        <ToggleGroup
          aria-label={gt`Theme`}
          variant="segmented"
          value={[theme]}
          onValueChange={(value) => {
            const next = DESIGN_THEMES.find((candidate) => candidate === value[0]);
            if (!next) return;
            if (location.view === "screen") goScreen({ theme: next });
            else openBoard({ compare: location.compare, theme: next });
          }}
        >
          {DESIGN_THEMES.map((entry) => {
            const Icon = themeIcons[entry];
            return (
              <Toggle
                key={entry}
                value={entry}
                aria-label={themeLabels[entry]}
                title={themeLabels[entry]}
              >
                <Icon className="size-3.5" />
              </Toggle>
            );
          })}
        </ToggleGroup>
        {location.view === "board" ? (
          <ToggleGroup
            aria-label={gt`Card size`}
            variant="segmented"
            value={[location.frame]}
            onValueChange={(value) => {
              const next = DESIGN_FRAMES.find((candidate) => candidate === value[0]);
              if (next) openBoard({ compare: location.compare, frame: next });
            }}
          >
            {DESIGN_FRAMES.map((entry) => {
              const Icon = frameIcons[entry];
              return (
                <Toggle
                  key={entry}
                  value={entry}
                  aria-label={frameLabels[entry]}
                  title={frameLabels[entry]}
                >
                  <Icon className="size-3.5" />
                </Toggle>
              );
            })}
          </ToggleGroup>
        ) : (
          <ToggleGroup
            aria-label={gt`Viewport`}
            variant="segmented"
            value={[viewportId(props.viewport) ?? ""]}
            onValueChange={(value) => {
              const entry = VIEWPORTS.find((candidate) => candidate.id === value[0]);
              if (!entry) return;
              props.onViewport(
                entry.id === "fill"
                  ? FILL_PREVIEW_VIEWPORT
                  : { _tag: "freeform", width: entry.width, height: entry.height },
              );
            }}
          >
            {VIEWPORTS.map((entry) => {
              const Icon = viewportIcons[entry.id];
              return (
                <Toggle
                  key={entry.id}
                  value={entry.id}
                  aria-label={viewportLabels[entry.id]}
                  title={viewportLabels[entry.id]}
                >
                  <Icon className="size-3.5" />
                </Toggle>
              );
            })}
          </ToggleGroup>
        )}
      </div>
    </div>
  );
}
