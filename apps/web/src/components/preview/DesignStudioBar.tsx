import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type DesignCrash, type DesignUnmocked } from "@t3tools/contracts/designStudio";
import { FILL_PREVIEW_VIEWPORT, type PreviewViewportSetting } from "@t3tools/contracts/preview";
import { part, plural, useGT } from "gt-react";
import {
  CheckIcon,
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
  Trash2Icon,
  UnplugIcon,
  WrenchIcon,
} from "lucide-react";

import { designStudioEnvironment, useDesignStudioState } from "../../state/designStudio";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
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
import { DesignSystemPopover } from "./DesignSystemPopover";
import {
  DESIGN_FRAMES,
  DESIGN_THEMES,
  type DesignFrame,
  type DesignScreenLocation,
  type DesignScreenRef,
  type DesignTheme,
  designBoardUrl,
  designEntryUrl,
  designScreenUrl,
  findScreen,
  locateDesignUrl,
  newEditSession,
  screenCrash,
  screenUnmocked,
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

/** The variant select's value for the screen's default; no file is named this. */
const DEFAULT_VARIANT = "\u0000default";

/**
 * Controls for Design Studio, shown above the preview while the tab is on one of its pages:
 * view (one screen, the board, or one screen's variants and states side by side), screen,
 * variant (with "Make default"), state, role, theme and size, the design system, and "Fix with
 * agent" while the screen is crashed. Everything else (pick, comment) is the preview's own.
 */
export function DesignStudioBar(props: {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string | undefined;
  readonly url: string;
  readonly viewport: PreviewViewportSetting;
  readonly onNavigate: (url: string) => void;
  readonly onViewport: (setting: PreviewViewportSetting) => void;
  /** Hands a crashed screen to the agent; missing where the composer can't take it. */
  readonly onFixCrash?: ((crash: DesignCrash, location: DesignScreenLocation) => void) | undefined;
  /** Hands the requests no mock answered to the agent; missing where the composer can't take it. */
  readonly onFixUnmocked?:
    | ((unmocked: DesignUnmocked, location: DesignScreenLocation) => void)
    | undefined;
}) {
  const gt = useGT();
  const studio = useDesignStudioState(props.environmentId, props.workspaceRoot);
  const changeVariant = useAtomCommand(designStudioEnvironment.variant);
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
    current !== null && (current.screen.states.length > 1 || current.screen.variants.length > 0);
  const crash = location.view === "screen" ? screenCrash(studio, location.screen) : null;
  const unmocked = location.view === "screen" ? screenUnmocked(studio, location.screen) : null;

  // Edit mode, and its session, stay on while moving between screens.
  const edit = location.view === "screen" ? location.edit : null;
  const openScreen = (ref: DesignScreenRef) =>
    props.onNavigate(
      designScreenUrl(studio, {
        screen: ref.screen,
        state: null,
        role: location.view === "screen" ? location.role : null,
        theme,
        edit,
      }),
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
        <>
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
          {location.variant !== null ? (
            <>
              <Button
                size="compact"
                variant="outline"
                title={gt`Make this variant the screen's default. The old default stays as the "previous" variant.`}
                onClick={() => {
                  const variant = location.variant;
                  if (variant === null) return;
                  void changeVariant({
                    environmentId: props.environmentId,
                    input: {
                      cwd: studio.cwd,
                      journey: location.journey.name,
                      screen: location.screen.id,
                      variant,
                      action: "promote",
                    },
                  }).then((result) => {
                    if (result._tag === "Success") goScreen({ variant: null });
                  });
                }}
              >
                <CheckIcon />
                {gt`Make default`}
              </Button>
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt`Delete this variant`}
                title={gt`Delete this variant`}
                onClick={() => {
                  const variant = location.variant;
                  if (variant === null) return;
                  void changeVariant({
                    environmentId: props.environmentId,
                    input: {
                      cwd: studio.cwd,
                      journey: location.journey.name,
                      screen: location.screen.id,
                      variant,
                      action: "delete",
                    },
                  }).then((result) => {
                    if (result._tag === "Success") goScreen({ variant: null });
                  });
                }}
              >
                <Trash2Icon />
              </Button>
            </>
          ) : null}
        </>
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

      {location.view === "screen" && studio.roles.length > 0 ? (
        <Select
          value={location.role ?? studio.roles[0] ?? null}
          onValueChange={(value) => goScreen({ role: value })}
        >
          <SelectTrigger
            size="compact"
            aria-label={gt({ context: "mocked user the prototype is viewed as" })`Role`}
            className="w-auto min-w-0"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {studio.roles.map((role) => (
              <SelectItem key={role} value={role}>
                {role}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      ) : null}

      <div className="ms-auto flex shrink-0 items-center gap-1.5">
        <DesignSystemPopover environmentId={props.environmentId} studio={studio} />
        {crash && location.view === "screen" && props.onFixCrash ? (
          <Button
            size="compact"
            variant="destructive-outline"
            onClick={() => props.onFixCrash?.(crash, location)}
            title={gt`This screen crashed. Add the error to the message for the agent.`}
          >
            <WrenchIcon />
            {gt`Fix with agent`}
          </Button>
        ) : null}
        {unmocked && location.view === "screen" && props.onFixUnmocked ? (
          <Button
            size="compact"
            variant="warning-outline"
            onClick={() => props.onFixUnmocked?.(unmocked, location)}
            title={`${gt`No mock answered these requests, so they failed. Add them to the message for the agent.`}\n${unmocked.requests.slice(0, 5).join("\n")}`}
          >
            <UnplugIcon />
            {gt`${plural(
              { count: unmocked.requests.length },
              {
                one: part`${{ count: unmocked.requests.length }} request without a mock`,
                other: part`${{ count: unmocked.requests.length }} requests without a mock`,
              },
            )}`}
          </Button>
        ) : null}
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
