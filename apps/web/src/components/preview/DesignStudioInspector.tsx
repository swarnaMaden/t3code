import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  DesignForcedState,
  DesignInspectCommand,
  DesignSelection,
  DesignStyleChanges,
  DesignStyleProperty,
  DesignStyling,
  DesignToken,
} from "@t3tools/contracts/designStudio";
import type { PreviewAnnotationPayload } from "@t3tools/contracts/ipc";
import { T, Var, useGT } from "gt-react";
import {
  ArrowDownIcon,
  ArrowRightIcon,
  ArrowUpLeftIcon,
  BotIcon,
  ChevronDownIcon,
  CopyIcon,
  MinusIcon,
  PanelBottomIcon,
  PanelLeftIcon,
  PanelRightIcon,
  PanelTopIcon,
} from "lucide-react";
import { type KeyboardEvent, type PointerEvent, type ReactNode, useRef, useState } from "react";

import { hexToHsv, hsvToHex, type HsvColor } from "../../lib/color";
import { randomUUID } from "../../lib/utils";
import {
  designStudioEnvironment,
  useDesignInspect,
  useDesignStudioState,
} from "../../state/designStudio";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { ColorHueSlider, ColorSaturationValuePlane } from "../ui/color-picker";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  parsePx,
  tokenForValue,
  tokenLabel,
  tokenOf,
  tokensFor,
  writtenValue,
} from "./designInspect";
import { locateDesignUrl } from "./designStudioUrl";

type PickedTokens = Partial<Record<DesignStyleProperty, string>>;

/** What a field changes: preview while dragging, commit (save) on release. */
interface FieldActions {
  readonly preview: (style: DesignStyleChanges) => void;
  /** `tokens` names the theme token picked for a value, so two with one value aren't confused. */
  readonly commit: (style: DesignStyleChanges, tokens?: PickedTokens) => void;
}

interface FieldProps extends FieldActions {
  readonly property: DesignStyleProperty;
  readonly selection: DesignSelection;
  readonly tokens: ReadonlyArray<DesignToken>;
  readonly styling: DesignStyling;
  readonly disabled: boolean;
}

/** Fields whose value at rest is a token too (0, inherited type), so a miss means off-system. */
const MARKS_OFF_SYSTEM: ReadonlySet<DesignStyleProperty> = new Set([
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "gap",
  "border-radius",
  "border-width",
  "font-size",
  "font-weight",
  "color",
  "background-color",
  "border-color",
  "opacity",
]);

/**
 * The token a field shows: in Tailwind mode the theme token its value is, else the token its
 * own inline value was written with. `offSystem` when Tailwind has no token for it.
 */
function shownToken(props: FieldProps) {
  const { property, selection, tokens } = props;
  if (props.styling === "tailwind") {
    const value = selection.values[property];
    const token = tokenForValue(property, value, tokens);
    // Keywords such as `normal` and `auto` are CSS defaults, not design values.
    const neutral = /^#[\da-f]{6}00$/i.test(value) || /^[a-z-]+$/.test(value);
    const offSystem =
      token === null && !neutral && tokens.length > 0 && MARKS_OFF_SYSTEM.has(property);
    return { token, offSystem };
  }
  return { token: tokenOf(selection.own[property] ?? undefined, tokens), offSystem: false };
}

/** A dot beside a value that is not from the design system. */
function OffSystemMark() {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      label={gt`Off-system: not a design token. Pick a token to fix it.`}
      render={<span className="size-1.5 shrink-0 rounded-full bg-warning" />}
    />
  );
}

const VALID_VALUE = /^[#\w\s.,%()+\-/]+$/;

/** A typed value as CSS: a bare number is pixels; anything else must look like a CSS value. */
function typedValue(text: string): string | null {
  const trimmed = text.trim();
  if (/^-?[\d.]+$/.test(trimmed)) return `${Number(trimmed)}px`;
  return VALID_VALUE.test(trimmed) ? trimmed : null;
}

/**
 * A length: drag the label to scrub (Shift for steps of 10), type a value, arrow keys to step,
 * or pick a token. Shows the token's name when the element's own value is one.
 */
/** How a number field reads and writes its value: pixels, or opacity as a percentage. */
interface NumberFormat {
  readonly read: (value: string) => number | null;
  readonly write: (n: number) => string;
  readonly max?: number;
}
const PIXELS: NumberFormat = { read: parsePx, write: (n) => `${n}px` };
const PERCENT: NumberFormat = {
  read: (value) => (Number.isFinite(Number(value)) ? Math.round(Number(value) * 100) : null),
  write: (n) => `${n / 100}`,
  max: 100,
};

function LengthField(
  props: FieldProps & {
    readonly label: string;
    readonly icon: ReactNode;
    readonly format?: NumberFormat;
    /** Values saved with every commit of this field, e.g. a solid style with a border width. */
    readonly with?: DesignStyleChanges;
  },
) {
  const gt = useGT();
  const format = props.format ?? PIXELS;
  const disabled = props.disabled || (props.selection.locked ?? []).includes(props.property);
  const { property, selection, preview } = props;
  const own = selection.own[property] ?? undefined;
  const { token, offSystem } = shownToken(props);
  const shown = token
    ? tokenLabel(token)
    : (format.read(selection.values[property]) ?? selection.values[property]);
  const [draft, setDraft] = useState<string | null>(null);
  const scrub = useRef<{ x: number; from: number; last: number } | null>(null);
  const stepped = useRef<number | null>(null);
  const stepTimer = useRef(0);
  const current = format.read(selection.values[property]) ?? 0;
  const offered = tokensFor(property, props.tokens);
  const clamp = (n: number) => Math.min(format.max ?? Number.POSITIVE_INFINITY, Math.max(0, n));

  const commit = (value: string | null, tokens?: PickedTokens) =>
    props.commit({ ...(value === null ? {} : props.with), [property]: value }, tokens);
  const set = (value: string | null) => commit(value);
  const pick = (picked: DesignToken | null) =>
    picked === null
      ? set(null)
      : props.styling === "tailwind"
        ? commit(picked.value, { [property]: picked.name })
        : set(writtenValue(picked));
  const submitDraft = () => {
    if (draft === null) return;
    setDraft(null);
    const trimmed = draft.trim();
    // The field shows token names, so typing one picks it: "6" is spacing 6, "6px" is 6px.
    const named = offered.find((candidate) => tokenLabel(candidate) === trimmed);
    if (named) return pick(named);
    const value = /^-?[\d.]+$/.test(trimmed)
      ? format.write(clamp(Number(trimmed)))
      : typedValue(trimmed);
    if (value !== null && value !== own) set(value);
  };
  // Arrow keys show each step at once and save once the keys rest.
  const step = (by: number) => {
    const next = clamp((stepped.current ?? current) + by);
    stepped.current = next;
    preview({ [property]: format.write(next) });
    window.clearTimeout(stepTimer.current);
    stepTimer.current = window.setTimeout(() => {
      stepped.current = null;
      set(format.write(next));
    }, 400);
  };

  return (
    <div className="flex min-w-0 items-center gap-1">
      <SharedTooltipTrigger
        label={gt`${{ label: props.label }}: drag to change`}
        render={
          <span
            className="flex size-6 shrink-0 cursor-ew-resize touch-none items-center justify-center text-muted-foreground select-none [&_svg]:size-3.5"
            aria-hidden
            onPointerDown={(event: PointerEvent<HTMLSpanElement>) => {
              if (disabled || event.button !== 0) return;
              event.currentTarget.setPointerCapture(event.pointerId);
              scrub.current = { x: event.clientX, from: current, last: current };
            }}
            onPointerMove={(event) => {
              const drag = scrub.current;
              if (!drag || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
              const delta = Math.round(event.clientX - drag.x) * (event.shiftKey ? 10 : 1);
              const next = clamp(drag.from + delta);
              if (next === drag.last) return;
              drag.last = next;
              preview({ [property]: format.write(next) });
            }}
            onPointerUp={() => {
              const drag = scrub.current;
              scrub.current = null;
              if (drag && drag.last !== drag.from) set(format.write(drag.last));
            }}
          />
        }
      >
        {props.icon}
      </SharedTooltipTrigger>
      <Input
        nativeInput
        size="compact"
        font="mono"
        className="min-w-0 flex-1"
        aria-label={props.label}
        disabled={disabled}
        value={draft ?? String(shown)}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onFocus={(event) => event.currentTarget.select()}
        onBlur={submitDraft}
        onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
          if (event.key === "Enter") submitDraft();
          else if (event.key === "Escape") setDraft(null);
          else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
            event.preventDefault();
            setDraft(null);
            step((event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 10 : 1));
          }
        }}
      />
      {offSystem ? <OffSystemMark /> : null}
      <TokenMenu
        label={props.label}
        tokens={offered}
        current={token}
        clearable={props.styling === "tailwind" || own !== undefined}
        disabled={disabled}
        onPick={pick}
      />
    </div>
  );
}

/** The tokens a field offers, and a way back to the inherited value. */
function TokenMenu(props: {
  readonly label: string;
  readonly tokens: ReadonlyArray<DesignToken>;
  readonly current: DesignToken | null;
  readonly clearable: boolean;
  readonly disabled: boolean;
  readonly onPick: (token: DesignToken | null) => void;
}) {
  const gt = useGT();
  if (props.tokens.length === 0 && !props.clearable) return null;
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            type="button"
            size="icon-tiny"
            variant="ghost-muted"
            disabled={props.disabled}
            aria-label={gt`${{ label: props.label }} tokens`}
          >
            <ChevronDownIcon />
          </Button>
        }
      />
      <MenuPopup align="end" className="max-h-72">
        {props.tokens.map((token) => (
          <MenuItem key={token.name} onClick={() => props.onPick(token)}>
            <span className="flex-1 truncate">{tokenLabel(token)}</span>
            <span className="font-mono text-muted-foreground">{token.value}</span>
          </MenuItem>
        ))}
        {props.clearable ? (
          <>
            {props.tokens.length > 0 ? <MenuSeparator /> : null}
            <MenuItem onClick={() => props.onPick(null)}>
              <T>Remove this element's own value</T>
            </MenuItem>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

/** A color: a swatch that opens tokens, a picker and a hex field. Dragging previews, release saves. */
function ColorField(props: FieldProps & { readonly label: string }) {
  const gt = useGT();
  const disabled = props.disabled || (props.selection.locked ?? []).includes(props.property);
  const { property, selection, preview, commit } = props;
  const own = selection.own[property] ?? undefined;
  const { token, offSystem } = shownToken(props);
  const tailwind = props.styling === "tailwind";
  const value = selection.values[property];
  const offered = tokensFor(property, props.tokens);
  const opaque = value.slice(0, 7);
  const [hsv, setHsv] = useState<HsvColor>(() => hexToHsv(opaque));
  const [hexDraft, setHexDraft] = useState<string | null>(null);
  const dragging = useRef<string | null>(null);
  const transparent = value.length === 9 && value.endsWith("00");

  const changeHsv = (next: HsvColor) => {
    setHsv(next);
    const color = hsvToHex(next.h, next.s, next.v);
    if (dragging.current === null) return commit({ [property]: color });
    dragging.current = color;
    preview({ [property]: color });
  };
  const endDrag = () => {
    const color = dragging.current;
    dragging.current = null;
    if (color !== null) commit({ [property]: color });
  };
  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button === 0) dragging.current = hsvToHex(hsv.h, hsv.s, hsv.v);
  };

  return (
    <Popover onOpenChange={(open) => open && setHsv(hexToHsv(opaque))}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            size="xs"
            variant="outline"
            className="w-full justify-start"
            disabled={disabled}
            aria-label={gt`${{ label: props.label }}: ${{ value: token ? tokenLabel(token) : value }}`}
          >
            <span
              className="size-3.5 shrink-0 rounded-sm border border-border"
              style={{ background: transparent ? undefined : value }}
            />
            <span className="min-w-0 flex-1 truncate text-start font-mono">
              {token ? tokenLabel(token) : transparent ? gt`None` : value}
            </span>
            {offSystem ? <OffSystemMark /> : null}
          </Button>
        }
      />
      <PopoverPopup side="left" align="start" sideOffset={8} padding="none">
        <div className="w-56 bg-popover">
          <div onPointerDownCapture={startDrag}>
            <ColorSaturationValuePlane
              label={props.label}
              value={hsv}
              onChange={changeHsv}
              onInteractionEnd={endDrag}
              variant="edge"
            />
          </div>
          <div className="grid gap-3 p-3">
            <div onPointerDownCapture={startDrag}>
              <ColorHueSlider
                label={gt`${{ label: props.label }} hue`}
                value={hsv.h}
                onChange={(h) => changeHsv({ ...hsv, h })}
                onInteractionEnd={endDrag}
              />
            </div>
            <Input
              nativeInput
              size="compact"
              font="mono"
              value={hexDraft ?? hsvToHex(hsv.h, hsv.s, hsv.v)}
              aria-label={gt`${{ label: props.label }} hex`}
              spellCheck={false}
              onChange={(event) => {
                const next = event.currentTarget.value;
                setHexDraft(next);
                if (!/^#[\da-f]{6}$/i.test(next)) return;
                setHsv(hexToHsv(next));
                commit({ [property]: next });
              }}
              onBlur={() => setHexDraft(null)}
            />
            {offered.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {offered.map((entry) => (
                  <SharedTooltipTrigger
                    key={entry.name}
                    label={`${tokenLabel(entry)} ${entry.value}`}
                    render={
                      <button
                        type="button"
                        aria-label={tokenLabel(entry)}
                        className="size-5 rounded-sm border border-border data-[current]:ring-2 data-[current]:ring-ring"
                        data-current={entry === token ? "" : undefined}
                        style={{ background: entry.value }}
                        onClick={() =>
                          tailwind
                            ? commit({ [property]: entry.value }, { [property]: entry.name })
                            : commit({ [property]: writtenValue(entry) })
                        }
                      />
                    }
                  />
                ))}
              </div>
            ) : null}
            {own !== undefined || tailwind ? (
              <Button
                type="button"
                size="xs"
                variant="ghost-muted"
                className="justify-start"
                onClick={() => commit({ [property]: null })}
              >
                <T>Remove this element's own color</T>
              </Button>
            ) : null}
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function Section(props: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="grid gap-1.5 border-t border-border px-3 py-2.5">
      <h3 className="font-medium text-muted-foreground">{props.title}</h3>
      {props.children}
    </section>
  );
}

/** What the agent gets for "ask": the element as Pick would describe it, and the request. */
function askAnnotation(url: string, selection: DesignSelection, prompt: string) {
  const now = new Date().toISOString();
  const id = randomUUID();
  return {
    id,
    pageUrl: url,
    pageTitle: null,
    comment: prompt,
    elements: [
      {
        id: `${id}-element`,
        rect: { x: 0, y: 0, width: 0, height: 0 },
        element: {
          pageUrl: url,
          pageTitle: null,
          tagName: selection.tag,
          selector: selection.selector,
          htmlPreview: selection.htmlPreview,
          componentName: null,
          source: selection.source && {
            functionName: null,
            fileName: selection.source.file,
            lineNumber: selection.source.line,
            columnNumber: selection.source.column,
          },
          stack: [],
          styles: Object.entries(selection.values)
            .map(([property, value]) => `${property}: ${value};`)
            .join(" "),
          pickedAt: now,
        },
      },
    ],
    regions: [],
    strokes: [],
    styleChanges: [],
    screenshot: null,
    createdAt: now,
  } satisfies PreviewAnnotationPayload;
}

/** Sends style previews at most once per frame; the newest values for a selection win. */
function createPreviewThrottle() {
  type Preview = { selection: number; style: DesignStyleChanges };
  let pending: Preview | null = null;
  let frame = 0;
  return {
    push(selection: number, style: DesignStyleChanges, send: (preview: Preview) => void) {
      const merged = pending?.selection === selection ? { ...pending.style, ...style } : style;
      pending = { selection, style: merged };
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const next = pending;
        pending = null;
        if (next) send(next);
      });
    },
    cancel() {
      cancelAnimationFrame(frame);
      frame = 0;
      pending = null;
    },
  };
}

/**
 * What the agent gets for "make variants": the element, and how variants are written. Agent
 * text, so it stays English.
 */
function variantsPrompt(screenFile: string, selection: DesignSelection) {
  const variant = screenFile.replace(/\.(tsx|jsx)$/, "--<name>.$1");
  return [
    `Make 3 variants of this ${selection.component ? `<${selection.component}>` : `<${selection.tag}>`} as screen variants.`,
    `Write each as ${variant} next to ${screenFile}, copied from it, with a short kebab-case name saying what it tries.`,
    "Change only this element in each, using the design system's components and tokens, and leave the default screen as it is.",
  ].join(" ");
}

const STATES: ReadonlyArray<DesignForcedState | "rest"> = [
  "rest",
  "hover",
  "focus",
  "active",
  "disabled",
];

/**
 * The design panel beside a screen in edit mode: the selected element's size, layout, spacing,
 * radius, type, colors, border and opacity as direct controls with the project's tokens, its
 * interaction states, and a request to the agent for anything structural. Changes go to the
 * screen through the edit session; the screen saves them as Tailwind classes or inline style.
 */
export function DesignStudioInspector(props: {
  readonly environmentId: EnvironmentId;
  readonly workspaceRoot: string | undefined;
  readonly url: string;
  /** Sends a request about the selected element to the thread; absent without permission. */
  readonly onAsk: ((annotation: PreviewAnnotationPayload) => void) | undefined;
}) {
  const gt = useGT();
  const studio = useDesignStudioState(props.environmentId, props.workspaceRoot);
  const location = studio ? locateDesignUrl(studio, props.url) : null;
  const session = location?.view === "screen" ? location.edit : null;
  const inspect = useDesignInspect(props.environmentId, props.workspaceRoot, session);
  const runCommand = useAtomCommand(designStudioEnvironment.inspectCommand);
  const [prompt, setPrompt] = useState("");
  const [previews] = useState(createPreviewThrottle);
  if (!session || !props.workspaceRoot || location?.view !== "screen") return null;
  const cwd = props.workspaceRoot;
  const screenFile = location.screen.file;

  const send = (command: DesignInspectCommand) =>
    void runCommand({ environmentId: props.environmentId, input: { cwd, session, command } });
  const selection = inspect?.selection ?? null;

  const actions: FieldActions | null = selection && {
    preview: (style) =>
      previews.push(selection.id, style, (next) =>
        send({ type: "style", selection: next.selection, style: next.style, commit: false }),
      ),
    commit: (style, tokens) => {
      previews.cancel();
      send({
        type: "style",
        selection: selection.id,
        style,
        commit: true,
        ...(tokens ? { tokens } : {}),
      });
    },
  };

  const ask = (text: string) => {
    if (!text || !selection || !props.onAsk) return;
    props.onAsk(askAnnotation(props.url, selection, text));
  };
  const askPrompt = () => {
    const text = prompt.trim();
    if (!text) return;
    ask(text);
    setPrompt("");
  };

  const onPanelKey = (event: KeyboardEvent<HTMLElement>) => {
    const target = event.target as HTMLElement;
    if (target.closest("input, textarea, [contenteditable]")) return;
    const mod = event.metaKey || event.ctrlKey;
    if (mod && event.key.toLowerCase() === "z") {
      event.preventDefault();
      send({ type: event.shiftKey ? "redo" : "undo" });
    } else if (event.key === "Escape" && selection) {
      send({ type: "select", selection: selection.id, target: "parent" });
    }
  };

  return (
    <aside
      className="flex w-64 shrink-0 flex-col overflow-y-auto border-s border-border bg-background text-xs"
      aria-label={gt({ context: "noun, panel of style controls" })`Design`}
      data-design-studio-inspector
      onKeyDown={onPanelKey}
    >
      {selection && actions ? (
        <SelectionControls
          key={selection.id}
          selection={selection}
          tokens={inspect?.tokens ?? []}
          styling={inspect?.styling ?? "inline"}
          notice={inspect?.notice ?? null}
          actions={actions}
          onSelectParent={() => send({ type: "select", selection: selection.id, target: "parent" })}
          onState={(state) => send({ type: "state", selection: selection.id, state })}
          onScope={(scope) => send({ type: "scope", selection: selection.id, scope })}
        />
      ) : (
        <div className="grid gap-2 p-3 text-muted-foreground">
          <p className="font-medium text-foreground">
            <T>Select an element on the screen</T>
          </p>
          <p>
            <T>
              Change its size, layout, spacing, corners, type, colors and border here. Double-click
              text to edit it, Esc selects the parent, and ⌘Z undoes.
            </T>
          </p>
        </div>
      )}
      {selection && props.onAsk ? (
        <div className="mt-auto grid gap-1.5 border-t border-border p-3">
          <Textarea
            size="sm"
            rows={2}
            value={prompt}
            placeholder={gt`Ask the agent, e.g. "make this a two-column layout"`}
            aria-label={gt`Ask the agent to change this element`}
            onChange={(event) => setPrompt(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                askPrompt();
              }
            }}
          />
          <div className="grid grid-cols-2 gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => ask(variantsPrompt(screenFile, selection))}
              title={gt`The agent writes 3 variants of the screen that change this element; compare them in the bar`}
            >
              <CopyIcon />
              <T>Make variants</T>
            </Button>
            <Button type="button" size="xs" disabled={!prompt.trim()} onClick={askPrompt}>
              <BotIcon />
              <T>Ask the agent</T>
            </Button>
          </div>
        </div>
      ) : null}
    </aside>
  );
}

function SelectionControls(props: {
  readonly selection: DesignSelection;
  readonly tokens: ReadonlyArray<DesignToken>;
  readonly styling: DesignStyling;
  readonly notice: string | null;
  readonly actions: FieldActions;
  readonly onSelectParent: () => void;
  readonly onState: (state: DesignForcedState | null) => void;
  readonly onScope: (scope: "instance" | "component") => void;
}) {
  const gt = useGT();
  const { selection, tokens, actions, styling } = props;
  const state = selection.state ?? null;
  // Inline style has no hover: a state is shown but not edited.
  const disabled = selection.target === null || (state !== null && styling === "inline");
  const field = { selection, tokens, styling, disabled, ...actions };
  const scope = selection.scope ?? "component";
  const saveTo = scope === "instance" && selection.instance ? selection.instance : selection.source;
  const file = saveTo?.file.split("/").pop() ?? null;
  const line = saveTo?.line;
  const display = selection.values.display;
  const flex = /flex/.test(display);
  const layout = flex || /grid/.test(display);
  const direction = !flex
    ? "none"
    : selection.values["flex-direction"].startsWith("column")
      ? "column"
      : "row";
  const borderWidth = parsePx(selection.values["border-width"]) ?? 0;
  const stateLabels: Record<DesignForcedState | "rest", string> = {
    rest: gt({ context: "element at rest, not hovered or focused" })`Default`,
    hover: gt({ context: "interaction state" })`Hover`,
    focus: gt({ context: "interaction state" })`Focus`,
    active: gt({ context: "interaction state, while pressed" })`Active`,
    disabled: gt({ context: "interaction state" })`Disabled`,
  };
  const alignLabels: Record<string, string> = {
    "flex-start": gt({ context: "align items" })`Start`,
    center: gt({ context: "align items" })`Center`,
    "flex-end": gt({ context: "align items" })`End`,
    stretch: gt({ context: "align items" })`Stretch`,
    baseline: gt({ context: "align items" })`Baseline`,
  };
  const justifyLabels: Record<string, string> = {
    "flex-start": gt({ context: "justify content" })`Start`,
    center: gt({ context: "justify content" })`Center`,
    "flex-end": gt({ context: "justify content" })`End`,
    "space-between": gt({ context: "justify content" })`Space between`,
    "space-around": gt({ context: "justify content" })`Space around`,
  };
  const weights = tokensFor("font-weight", tokens);
  const weightOptions =
    styling === "tailwind" && weights.length > 0
      ? weights.map((token) => ({ value: token.value, label: token.name, token: token.name }))
      : ["300", "400", "500", "600", "700", "800"].map((value) => ({
          value,
          label: value,
          token: undefined,
        }));

  return (
    <>
      <div className="grid gap-1 px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-1">
          <SharedTooltipTrigger
            label={selection.label}
            render={<span className="min-w-0 flex-1 truncate font-medium" />}
          >
            {selection.label}
          </SharedTooltipTrigger>
          <SharedTooltipTrigger
            label={gt`Select the parent (Esc)`}
            render={
              <Button
                type="button"
                size="icon-tiny"
                variant="ghost-muted"
                aria-label={gt`Select the parent element`}
                onClick={props.onSelectParent}
              />
            }
          >
            <ArrowUpLeftIcon />
          </SharedTooltipTrigger>
        </div>
        {selection.instance && selection.scope ? (
          <ToggleGroup
            aria-label={gt`Where changes go`}
            variant="segmented"
            className="w-full"
            value={[scope]}
            onValueChange={(value) => {
              const next = value[0];
              if (next === "instance" || next === "component") props.onScope(next);
            }}
          >
            <Toggle value="instance" className="flex-1">
              {gt`This one`}
            </Toggle>
            <Toggle value="component" className="flex-1">
              {gt`Every ${{ component: selection.instance.component }}`}
            </Toggle>
          </ToggleGroup>
        ) : null}
        {file ? (
          <SharedTooltipTrigger
            label={saveTo?.file ?? file}
            variant="path"
            render={<span className="truncate text-muted-foreground" />}
          >
            {selection.target === null ? (
              <T>
                Written in <Var>{file}</Var>
              </T>
            ) : (
              <T>
                Saves to <Var>{line ? `${file}:${line}` : file}</Var>
              </T>
            )}
          </SharedTooltipTrigger>
        ) : null}
        <p className="text-muted-foreground">
          {styling === "tailwind"
            ? gt`Writes Tailwind classes from the theme.`
            : gt`Writes inline style: this app has no class system the studio knows.`}
        </p>
        {selection.reason ? (
          <p className="rounded-md bg-muted px-2 py-1.5 text-muted-foreground">
            {selection.reason === "no-source"
              ? gt`This page doesn't say where the element is written. Set up Design Studio again to add its source plugin, or ask the agent to change it.`
              : selection.component
                ? gt`${{ component: selection.component }} draws this element and sets its style inside. Ask the agent, or press Esc to select its container.`
                : gt`A component draws this element and sets its style inside. Ask the agent, or press Esc to select its container.`}
          </p>
        ) : null}
        {selection.target !== null && (selection.locked ?? []).length > 0 ? (
          <p className="rounded-md bg-muted px-2 py-1.5 text-muted-foreground">
            <T>
              The page's CSS forces the locked values with !important. Ask the agent to change them.
            </T>
          </p>
        ) : null}
        {props.notice ? <p className="text-destructive-foreground">{props.notice}</p> : null}
      </div>
      <Section title={gt({ context: "interaction state of an element" })`State`}>
        <Select
          value={state ?? "rest"}
          onValueChange={(value) => {
            const next = STATES.find((candidate) => candidate === value);
            if (next) props.onState(next === "rest" ? null : next);
          }}
        >
          <SelectTrigger
            size="compact"
            className="min-w-0"
            aria-label={gt({ context: "interaction state of an element" })`State`}
          >
            <SelectValue>{stateLabels[state ?? "rest"]}</SelectValue>
          </SelectTrigger>
          <SelectPopup alignItemWithTrigger={false}>
            {STATES.map((entry) => (
              <SelectItem key={entry} value={entry}>
                {stateLabels[entry]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        {state !== null && styling === "inline" ? (
          <p className="text-muted-foreground">
            <T>Inline style can't style a state. Ask the agent.</T>
          </p>
        ) : null}
      </Section>
      <Section title={gt`Size`}>
        <div className="grid grid-cols-2 gap-1.5">
          <LengthField {...field} property="width" label={gt`Width`} icon="W" />
          <LengthField {...field} property="height" label={gt`Height`} icon="H" />
        </div>
      </Section>
      <Section title={gt({ context: "noun, how children are arranged" })`Layout`}>
        <ToggleGroup
          aria-label={gt`Direction`}
          variant="segmented"
          className="w-full"
          disabled={disabled}
          value={[direction]}
          onValueChange={(value) => {
            const next = value[0];
            if (next === "none") actions.commit({ display: "block", "flex-direction": null });
            else if (next === "row" || next === "column") {
              actions.commit({ display: "flex", "flex-direction": next });
            }
          }}
        >
          <Toggle value="none" className="flex-1" aria-label={gt`No stack`} title={gt`No stack`}>
            <MinusIcon className="size-3.5" />
          </Toggle>
          <Toggle
            value="row"
            className="flex-1"
            aria-label={gt`Stack in a row`}
            title={gt`Stack in a row`}
          >
            <ArrowRightIcon className="size-3.5" />
          </Toggle>
          <Toggle
            value="column"
            className="flex-1"
            aria-label={gt`Stack in a column`}
            title={gt`Stack in a column`}
          >
            <ArrowDownIcon className="size-3.5" />
          </Toggle>
        </ToggleGroup>
        {layout ? (
          <div className="grid grid-cols-2 gap-1.5">
            <KeywordField
              {...field}
              property="align-items"
              label={gt`Align`}
              options={alignLabels}
            />
            <KeywordField
              {...field}
              property="justify-content"
              label={gt`Justify`}
              options={justifyLabels}
            />
            <LengthField
              {...field}
              property="gap"
              label={gt({ context: "noun, space between children" })`Gap`}
              icon="↔"
            />
          </div>
        ) : null}
      </Section>
      <Section title={gt`Padding`}>
        <div className="grid grid-cols-2 gap-1.5">
          <LengthField
            {...field}
            property="padding-top"
            label={gt`Top padding`}
            icon={<PanelTopIcon />}
          />
          <LengthField
            {...field}
            property="padding-right"
            label={gt`Right padding`}
            icon={<PanelRightIcon />}
          />
          <LengthField
            {...field}
            property="padding-bottom"
            label={gt`Bottom padding`}
            icon={<PanelBottomIcon />}
          />
          <LengthField
            {...field}
            property="padding-left"
            label={gt`Left padding`}
            icon={<PanelLeftIcon />}
          />
        </div>
      </Section>
      <Section title={gt`Text`}>
        <div className="grid grid-cols-2 gap-1.5">
          <LengthField {...field} property="font-size" label={gt`Font size`} icon="Aa" />
          <ColorField {...field} property="color" label={gt`Text color`} />
          <Select
            value={selection.values["font-weight"]}
            disabled={disabled}
            onValueChange={(value) => {
              const option = weightOptions.find((entry) => entry.value === value);
              if (option) {
                actions.commit(
                  { "font-weight": option.value },
                  option.token ? { "font-weight": option.token } : undefined,
                );
              }
            }}
          >
            <SelectTrigger size="compact" className="min-w-0" aria-label={gt`Font weight`}>
              <SelectValue>
                {weightOptions.find((entry) => entry.value === selection.values["font-weight"])
                  ?.label ?? selection.values["font-weight"]}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup alignItemWithTrigger={false}>
              {weightOptions.map((entry) => (
                <SelectItem key={entry.value} value={entry.value}>
                  {entry.label}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <LengthField {...field} property="line-height" label={gt`Line height`} icon="↕" />
        </div>
      </Section>
      <Section title={gt({ context: "noun, background color" })`Fill`}>
        <div className="grid grid-cols-2 gap-1.5">
          <ColorField
            {...field}
            property="background-color"
            label={gt({ context: "noun, background color" })`Fill`}
          />
          <LengthField
            {...field}
            property="opacity"
            label={gt`Opacity`}
            icon="%"
            format={PERCENT}
          />
        </div>
      </Section>
      <Section title={gt`Corners and border`}>
        <div className="grid grid-cols-2 gap-1.5">
          <LengthField {...field} property="border-radius" label={gt`Corner radius`} icon="◜" />
          <LengthField
            {...field}
            property="border-width"
            label={gt`Border width`}
            icon="▢"
            {...(selection.values["border-style"] === "none"
              ? { with: { "border-style": "solid" } }
              : {})}
          />
          {borderWidth > 0 ? (
            <ColorField {...field} property="border-color" label={gt`Border color`} />
          ) : null}
        </div>
      </Section>
    </>
  );
}

/** A choice among CSS keywords (align, justify), shown by name. */
function KeywordField(
  props: FieldProps & { readonly label: string; readonly options: Record<string, string> },
) {
  const value = props.selection.values[props.property];
  const shown = props.options[value === "normal" ? "stretch" : value] ?? value;
  return (
    <Select
      value={value}
      disabled={props.disabled}
      onValueChange={(next) => {
        if (next) props.commit({ [props.property]: next });
      }}
    >
      <SelectTrigger size="compact" className="min-w-0" aria-label={props.label}>
        <SelectValue>{shown}</SelectValue>
      </SelectTrigger>
      <SelectPopup alignItemWithTrigger={false}>
        {Object.entries(props.options).map(([option, label]) => (
          <SelectItem key={option} value={option}>
            {label}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}
