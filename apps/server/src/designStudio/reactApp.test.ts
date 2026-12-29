import { describe, expect, it } from "@effect/vitest";

import {
  entryFromIndexHtml,
  relativeImport,
  viteBase,
  wireEntry,
  wireViteConfig,
} from "./reactApp.ts";
import { needsRefresh, STUDIO_ROOT_MARKER, studioRootTsx } from "./templates.ts";

describe("entryFromIndexHtml", () => {
  it("finds the app's module script", () => {
    const html = `<script src="https://cdn.test/x.js"></script>
<script src="/src/main.tsx" type="module"></script>`;
    expect(entryFromIndexHtml(html)).toBe("src/main.tsx");
    expect(entryFromIndexHtml(html.replace("/src", "%BASE_URL%src"))).toBe("src/main.tsx");
    expect(entryFromIndexHtml(html.replace("/src", "%BASE_URL%/src"))).toBe("src/main.tsx");
    expect(entryFromIndexHtml("<script>1</script>")).toBeNull();
  });
});

describe("wireEntry", () => {
  const MAIN = `import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import Root from "./App.tsx";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
`;

  it("wraps the app's root element in the dev-only gate, once", () => {
    const wired = wireEntry(MAIN, relativeImport("src/main.tsx", "src/prototype"));
    expect(wired).toContain('import { WithPrototypes } from "./prototype";\n');
    expect(wired).toContain("<WithPrototypes><Root /></WithPrototypes>");
    expect(wireEntry(wired!, "./prototype")).toBe(wired);
  });

  it("leaves an entry it cannot wrap safely to the agent", () => {
    expect(wireEntry(MAIN.replace("<Root />", "<Root theme={theme} />"), "./prototype")).toBeNull();
    expect(wireEntry(`${MAIN}\nrender(<Root />);`, "./prototype")).toBeNull();
  });
});

describe("wireViteConfig", () => {
  const added = 'import { studioSource } from "./studioSource";\n';

  it("keeps directives that only work at the top of the file above its import", () => {
    const imports = `/// <reference types="vitest/config" />\nimport { defineConfig } from "vite";\n`;
    expect(
      wireViteConfig(`${imports}\nexport default defineConfig({ plugins: [] });`, "./studioSource"),
    ).toBe(`${imports}${added}\nexport default defineConfig({ plugins: [studioSource(), ] });`);
    expect(wireViteConfig("// @ts-check\nexport default { plugins: [] };", "./studioSource")).toBe(
      `// @ts-check\n${added}export default { plugins: [studioSource(), ] };`,
    );
  });
});

describe("viteBase", () => {
  it("reads a literal base, and falls back to / where Vite serves dev from /", () => {
    expect(viteBase(`export default defineConfig(({ mode }) => ({\n  base: '/teams/',\n}));`)).toBe(
      "/teams/",
    );
    expect(viteBase(`base: "/teams"`)).toBe("/teams/");
    expect(viteBase(`base: "./"`)).toBe("/");
    expect(viteBase(`base: process.env.BASE_PATH`)).toBe("/");
    expect(viteBase(`plugins: [react()]`)).toBe("/");
  });
});

describe("needsRefresh", () => {
  it("replaces our file from another version, and keeps one the project formatted, changed or owns", () => {
    const next = studioRootTsx("../../design");
    const refresh = (existing: string | null) => needsRefresh(existing, STUDIO_ROOT_MARKER, next);
    expect(refresh(null)).toBe(true);
    expect(refresh(studioRootTsx("../../../design"))).toBe(true);
    expect(refresh(`${STUDIO_ROOT_MARKER}\n//\n// written before versions`)).toBe(true);
    expect(refresh(next.replaceAll('"', "'"))).toBe(false);
    expect(refresh("export default function MyRoot() {}")).toBe(false);
  });
});
