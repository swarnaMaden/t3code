import { describe, expect, it } from "@effect/vitest";

import { entryFromIndexHtml, relativeImport, viteBase, wireEntry } from "./reactApp.ts";

describe("entryFromIndexHtml", () => {
  it("finds the app's module script", () => {
    const html = `<script src="https://cdn.test/x.js"></script>
<script src="/src/main.tsx" type="module"></script>`;
    expect(entryFromIndexHtml(html)).toBe("src/main.tsx");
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
