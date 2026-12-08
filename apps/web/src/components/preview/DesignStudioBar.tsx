import {
  type EnvironmentId,
  FILL_PREVIEW_VIEWPORT,
  type PreviewViewportSetting,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import {
  LaptopIcon,
  Maximize2Icon,
  MonitorIcon,
  MoonIcon,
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
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  DESIGN_THEMES,
  type DesignTheme,
  designScreenUrl,
  locateDesignUrl,
} from "./designStudioUrl";

const VIEWPORTS = [
  { id: "fill", width: 0, height: 0 },
  { id: "390", width: 390, height: 844 },
  { id: "1024", width: 1024, height: 768 },
  { id: "1440", width: 1440, height: 900 },
] as const;

const viewportId = (setting: PreviewViewportSetting) =>
  setting._tag === "fill"
    ? "fill"
    : (VIEWPORTS.find((entry) => entry.width === setting.width && entry.height === setting.height)
        ?.id ?? null);

const DEFAULT_VARIANT = "\u0000default";

/**
 * Controls for a Design Studio screen, shown above the preview while the tab is on one:
 * screen, variant, state, theme and viewport. Everything else (pick, comment) is the preview's own.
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

  const go = (next: Partial<Parameters<typeof designScreenUrl>[1]>) =>
    props.onNavigate(designScreenUrl(studio, { ...location, ...next }));
  const screenKey = `${location.journey.name}/${location.screen.id}`;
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

  return (
    <div
      className="flex min-w-0 items-center gap-1.5 border-b border-border px-2 py-1"
      data-design-studio-bar
    >
      <Select
        value={screenKey}
        onValueChange={(value) => {
          for (const journey of studio.journeys) {
            const screen = journey.screens.find((s) => `${journey.name}/${s.id}` === value);
            if (screen) return go({ screen, variant: null, state: null });
          }
        }}
      >
        <SelectTrigger size="compact" aria-label={gt`Screen`} className="w-auto min-w-0 max-w-56">
          <SelectValue>
            {location.journey.title ?? location.journey.name} ›{" "}
            {location.screen.title ?? location.screen.id}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup alignItemWithTrigger={false}>
          {studio.journeys.map((journey) => (
            <SelectGroup key={journey.name}>
              <SelectGroupLabel>{journey.title ?? journey.name}</SelectGroupLabel>
              {journey.screens.map((screen) => (
                <SelectItem key={screen.id} value={`${journey.name}/${screen.id}`}>
                  {screen.title ?? screen.id}
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectPopup>
      </Select>

      {location.screen.variants.length > 0 ? (
        <Select
          value={location.variant ?? DEFAULT_VARIANT}
          onValueChange={(value) =>
            go({ variant: value === DEFAULT_VARIANT || value === null ? null : value })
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

      {location.screen.states.length > 0 ? (
        <Select
          value={location.state ?? location.screen.states[0] ?? null}
          onValueChange={(value) => go({ state: value })}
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
        <ToggleGroup
          aria-label={gt`Theme`}
          variant="segmented"
          value={[location.theme]}
          onValueChange={(value) => {
            const next = DESIGN_THEMES.find((theme) => theme === value[0]);
            if (next) go({ theme: next });
          }}
        >
          {DESIGN_THEMES.map((theme) => {
            const Icon = themeIcons[theme];
            return (
              <Toggle
                key={theme}
                value={theme}
                aria-label={themeLabels[theme]}
                title={themeLabels[theme]}
              >
                <Icon className="size-3.5" />
              </Toggle>
            );
          })}
        </ToggleGroup>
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
      </div>
    </div>
  );
}
