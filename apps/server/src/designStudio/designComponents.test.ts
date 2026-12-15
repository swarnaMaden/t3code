import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { declaredPackageComponents, packageTypesEntry } from "./designComponents.ts";

// Shaped like a rollup-built component library: an entry that re-exports folders, each folder an
// index that imports its component's default export and passes it on by name.
const FILES: Record<string, string> = {
  "ui/dist/src/index.d.ts": `export * from './components';\nexport * from './constants';`,
  "ui/dist/src/components/index.d.ts": `export * from './button';\nexport * from './modal';\nexport * from './pill';\nexport * from './search';\nexport { default as Avatar } from './avatar/Avatar';`,
  "ui/dist/src/components/button/index.d.ts": `import Button from './Button';\nexport { Button };\nexport type { ButtonProps } from './Button';`,
  "ui/dist/src/components/button/Button.d.ts": `import { MouseEventHandler, ReactNode, ReactElement } from 'react';
export type ButtonType = 'primary' | 'secondary';
interface BaseButtonProps {
    children?: ReactNode;
    className?: string;
    type?: ButtonType;
    onClick: MouseEventHandler<HTMLButtonElement>;
}
export type ButtonProps = BaseButtonProps & { disabled?: boolean };
/** A clickable action. */
declare const Button: (props: ButtonProps) => ReactElement;
export default Button;`,
  "ui/dist/src/components/modal/index.d.ts": `export { default as Modal } from './Modal';`,
  "ui/dist/src/components/modal/Modal.d.ts": `import React from 'react';
import ReactModal from 'react-modal';
type ModalProps = ({ size?: 'sm' | 'lg' } | { fullscreen: boolean }) & ReactModal.Props & {
    onRequestChange?(event: React.MouseEvent): void;
};
declare const Modal: Modal & React.FC<ModalProps>;
interface Modal { Header: React.FC; Body: React.FC }
export default Modal;`,
  "ui/dist/src/components/pill/index.d.ts": `import React from 'react';
export interface PillProps { label: string }
export declare function Pill(props: PillProps): React.JSX.Element;
export declare const PILL_COLORS: string[];`,
  "ui/dist/src/components/search/index.d.ts": `import SearchBar from './SearchBar';\nimport FloatingButtons from './FloatingButtons';\nexport { SearchBar, FloatingButtons };`,
  "ui/dist/src/components/search/SearchBar.d.ts": `import { SearchBarProps } from './types';\ndeclare const SearchBar: (props: SearchBarProps) => JSX.Element;\nexport default SearchBar;`,
  "ui/dist/src/components/search/types.d.ts": `export interface SearchBarProps { placeholder?: string; onSearch: (text: string) => void }`,
  "ui/dist/src/components/search/FloatingButtons.d.ts": `import React from 'react';\nexport interface FloatingButtonsProps { position: 'left' | 'right' }\ndeclare const FloatingButtons: React.FC<any>;\nexport default FloatingButtons;`,
  "ui/dist/src/components/avatar/Avatar.d.ts": `import React from 'react';
declare const _default: React.MemoExoticComponent<React.FC<{ name: string }>>;
export default _default;`,
  "ui/dist/src/constants/index.d.ts": `export declare const DEFAULT_PAGE_SIZE = 10;\nexport declare enum Status { Active }`,
};

const read = (file: string) => Effect.succeed(FILES[file] ?? null);

describe("components from an installed package", () => {
  it.effect("lists each exported component by the name the package exports it under", () =>
    Effect.gen(function* () {
      const components = yield* declaredPackageComponents(
        "ui/dist/src/index.d.ts",
        "@acme/ui",
        read,
      );
      expect(
        components.map(({ name, importPath, props, use }) => ({ name, importPath, props, use })),
      ).toEqual([
        {
          name: "Button",
          importPath: "@acme/ui",
          props: "type?: primary | secondary; onClick; disabled?",
          use: "A clickable action.",
        },
        {
          name: "Modal",
          importPath: "@acme/ui",
          props:
            "size?: sm | lg; fullscreen; ...ReactModal.Props; onRequestChange?; parts: Modal.Header, Modal.Body",
          use: "",
        },
        { name: "Pill", importPath: "@acme/ui", props: "label", use: "" },
        { name: "SearchBar", importPath: "@acme/ui", props: "placeholder?; onSearch", use: "" },
        {
          name: "FloatingButtons",
          importPath: "@acme/ui",
          props: "position: left | right",
          use: "",
        },
        { name: "Avatar", importPath: "@acme/ui", props: "name", use: "" },
      ]);
      expect(components[0]?.file).toBe("ui/dist/src/components/button/Button.d.ts");
    }),
  );

  it("finds the declaration entry from exports, types, or main", () => {
    const manifest = JSON.stringify({
      main: "dist/src/index.js",
      exports: { "./v2": { types: "./dist/src/v2/index.d.ts", import: "./dist/v2/index.js" } },
    });
    expect(packageTypesEntry(manifest, ".")).toBe("dist/src/index.d.ts");
    expect(packageTypesEntry(manifest, "./v2")).toBe("dist/src/v2/index.d.ts");
    expect(packageTypesEntry(manifest, "./v3")).toBeNull();
    expect(packageTypesEntry(JSON.stringify({ types: "../../escape.d.ts" }), ".")).toBeNull();
  });
});
