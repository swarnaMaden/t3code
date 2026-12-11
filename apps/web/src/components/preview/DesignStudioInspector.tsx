import type {
  DesignInspectCommand,
  DesignSelection,
  DesignStyleChanges,
  DesignStyleProperty,
  DesignToken,
  EnvironmentId,
  PreviewAnnotationPayload,
} from "@t3tools/contracts";
import { T, Var, useGT } from "gt-react";
import {
  ArrowUpLeftIcon,
  BotIcon,
  ChevronDownIcon,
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
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Textarea } from "../ui/textarea";
import { parsePx, tokenLabel, tokenOf, tokensFor, writtenValue } from "./designInspect";
import { locateDesignUrl } from "./designStudioUrl";

/** What a field changes: preview while dragging, commit (save) on release. */
interface FieldActions {
  readonly preview: (style: DesignStyleChanges) => void;
  readonly commit: (style: DesignStyleChanges) => void;
}

interface FieldProps extends FieldActions {
  readonly property: DesignStyleProperty;
  readonly selection: DesignSelection;
  readonly tokens: ReadonlyArray<DesignToken>;
  readonly disabled: boolean;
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
function LengthField(props: FieldProps & { readonly label: string; readonly icon: ReactNode }) {
  const gt = useGT();
  const disabled = props.disabled || (props.selection.locked ?? []).includes(props.property);
  const { property, selection, preview, commit } = props;
  const own = selection.own[property] ?? undefined;
  const token = tokenOf(own, props.tokens);
  const shown = token
    ? tokenLabel(token)
    : (parsePx(selection.values[property]) ?? selection.values[property]);
  const [draft, setDraft] = useState<string | null>(null);
  const scrub = useRef<{ x: number; from: number; last: number } | null>(null);
  const stepped = useRef<number | null>(null);
  const stepTimer = useRef(0);
  const current = parsePx(selection.values[property]) ?? 0;
  const offered = tokensFor(property, props.tokens);

  const set = (value: string | null) => commit({ [property]: value });
  const submitDraft = () => {
    if (draft === null) return;
    setDraft(null);
    const value = typedValue(draft);
    if (value !== null && value !== own) set(value);
  };
  // Arrow keys show each step at once and save once the keys rest.
  const step = (by: number) => {
    const next = Math.max(0, (stepped.current ?? current) + by);
    stepped.current = next;
    preview({ [property]: `${next}px` });
    window.clearTimeout(stepTimer.current);
    stepTimer.current = window.setTimeout(() => {
      stepped.current = null;
      set(`${next}px`);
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
              const next = Math.max(0, drag.from + delta);
              if (next === drag.last) return;
              drag.last = next;
              preview({ [property]: `${next}px` });
            }}
            onPointerUp={() => {
              const drag = scrub.current;
              scrub.current = null;
              if (drag && drag.last !== drag.from) set(`${drag.last}px`);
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
      <TokenMenu
        label={props.label}
        tokens={offered}
        current={token}
        own={own}
        disabled={disabled}
        onPick={set}
      />
    </div>
  );
}

/** The tokens a field offers, and a way back to the inherited value. */
function TokenMenu(props: {
  readonly label: string;
  readonly tokens: ReadonlyArray<DesignToken>;
  readonly current: DesignToken | null;
  readonly own: string | undefined;
  readonly disabled: boolean;
  readonly onPick: (value: string | null) => void;
}) {
  const gt = useGT();
  if (props.tokens.length === 0 && props.own === undefined) return null;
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
          <MenuItem key={token.name} onClick={() => props.onPick(writtenValue(token))}>
            <span className="flex-1 truncate">{tokenLabel(token)}</span>
            <span className="font-mono text-muted-foreground">{token.value}</span>
          </MenuItem>
        ))}
        {props.own !== undefined ? (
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
  const token = tokenOf(own, props.tokens);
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
            <span className="truncate font-mono">
              {token ? tokenLabel(token) : transparent ? gt`None` : value}
            </span>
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
                        onClick={() => commit({ [property]: writtenValue(entry) })}
                      />
                    }
                  />
                ))}
              </div>
            ) : null}
            {own !== undefined ? (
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
 * The design panel beside a screen in edit mode: the selected element's size, spacing, radius,
 * type and colors as direct controls with the project's tokens, and a request to the agent for
 * anything structural. Changes go to the screen through the edit session; the screen saves them.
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
  if (!session || !props.workspaceRoot) return null;
  const cwd = props.workspaceRoot;

  const send = (command: DesignInspectCommand) =>
    void runCommand({ environmentId: props.environmentId, input: { cwd, session, command } });
  const selection = inspect?.selection ?? null;

  const actions: FieldActions | null = selection && {
    preview: (style) =>
      previews.push(selection.id, style, (next) =>
        send({ type: "style", selection: next.selection, style: next.style, commit: false }),
      ),
    commit: (style) => {
      previews.cancel();
      send({ type: "style", selection: selection.id, style, commit: true });
    },
  };

  const ask = () => {
    const text = prompt.trim();
    if (!text || !selection || !props.onAsk) return;
    props.onAsk(askAnnotation(props.url, selection, text));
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
          notice={inspect?.notice ?? null}
          actions={actions}
          onSelectParent={() => send({ type: "select", selection: selection.id, target: "parent" })}
        />
      ) : (
        <div className="grid gap-2 p-3 text-muted-foreground">
          <p className="font-medium text-foreground">
            <T>Select an element on the screen</T>
          </p>
          <p>
            <T>
              Change its size, spacing, corners, type and colors here. Double-click text to edit it,
              Esc selects the parent, and ⌘Z undoes.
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
                ask();
              }
            }}
          />
          <Button type="button" size="xs" disabled={!prompt.trim()} onClick={ask}>
            <BotIcon />
            <T>Ask the agent</T>
          </Button>
        </div>
      ) : null}
    </aside>
  );
}

function SelectionControls(props: {
  readonly selection: DesignSelection;
  readonly tokens: ReadonlyArray<DesignToken>;
  readonly notice: string | null;
  readonly actions: FieldActions;
  readonly onSelectParent: () => void;
}) {
  const gt = useGT();
  const { selection, tokens, actions } = props;
  const disabled = selection.target === null;
  const field = { selection, tokens, disabled, ...actions };
  const file = selection.source?.file.split("/").pop() ?? null;
  const line = selection.source?.line;
  const layout = /flex|grid/.test(selection.display);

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
        {file ? (
          <SharedTooltipTrigger
            label={selection.source?.file ?? file}
            variant="path"
            render={<span className="truncate text-muted-foreground" />}
          >
            {disabled ? (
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
        {selection.reason ? (
          <p className="rounded-md bg-muted px-2 py-1.5 text-muted-foreground">
            {selection.reason === "not-in-file"
              ? gt`A script adds this element, so it isn't in the file. Ask the agent to change it.`
              : selection.reason === "no-source"
                ? gt`This page doesn't say where the element is written (only React 18 dev builds do). Ask the agent to change it.`
                : selection.component
                  ? gt`${{ component: selection.component }} draws this element and sets its style inside. Ask the agent, or press Esc to select its container.`
                  : gt`A component draws this element and sets its style inside. Ask the agent, or press Esc to select its container.`}
          </p>
        ) : null}
        {!disabled && (selection.locked ?? []).length > 0 ? (
          <p className="rounded-md bg-muted px-2 py-1.5 text-muted-foreground">
            <T>
              The page's CSS forces the locked values with !important. Ask the agent to change them.
            </T>
          </p>
        ) : null}
        {props.notice ? <p className="text-destructive-foreground">{props.notice}</p> : null}
      </div>
      <Section title={gt`Size`}>
        <div className="grid grid-cols-2 gap-1.5">
          <LengthField {...field} property="width" label={gt`Width`} icon="W" />
          <LengthField {...field} property="height" label={gt`Height`} icon="H" />
        </div>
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
      <Section title={layout ? gt`Gap and corners` : gt`Corners`}>
        <div className="grid grid-cols-2 gap-1.5">
          {layout ? (
            <LengthField
              {...field}
              property="gap"
              label={gt({ context: "noun, space between children" })`Gap`}
              icon="↔"
            />
          ) : null}
          <LengthField {...field} property="border-radius" label={gt`Corner radius`} icon="◜" />
        </div>
      </Section>
      <Section title={gt`Text`}>
        <div className="grid grid-cols-2 gap-1.5">
          <LengthField {...field} property="font-size" label={gt`Font size`} icon="Aa" />
          <ColorField {...field} property="color" label={gt`Text color`} />
        </div>
      </Section>
      <Section title={gt({ context: "noun, background color" })`Fill`}>
        <ColorField
          {...field}
          property="background-color"
          label={gt({ context: "noun, background color" })`Fill`}
        />
      </Section>
    </>
  );
}
