import { readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";

/** Where a flag key shows up in source. */
export interface Reference {
  flag: string;
  file: string;
  line: number;
  text: string;
}

const EXTS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".dart", ".cs", ".py", ".go", ".rb", ".kt", ".swift", ".java", ".php", ".rs", ".vue", ".svelte", ".html"]);
const SKIP = new Set(["node_modules", ".git", "dist", "build", ".dart_tool", "bin", "obj", ".next", "coverage", "vendor", "Pods", ".turbo", "target"]);

/**
 * Matches SDK-style calls (`rl.bool("checkout.v2", …)`, `isEnabled('x')`, `Flags.variation("y")`)
 * plus any string literal that exactly equals a known flag key.
 */
const CALL = /\b(?:enabled\?|bool|isEnabled|string|number|json|variation|boolVariation|stringVariation|numberVariation|jsonVariation|detail|state|flag|getFlag|feature)\s*(?:(?:::)?<[^>]*>)?\(\s*["'`]([a-z0-9][a-z0-9._-]{1,99})["'`]/g;
const LITERAL = /["'`]([a-z0-9][a-z0-9._-]{1,99})["'`]/g;

export function scan(root: string, knownKeys: string[] = []): Reference[] {
  const known = new Set(knownKeys);
  const refs: Reference[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (SKIP.has(name) || name.startsWith(".")) continue;
      const p = join(dir, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (EXTS.has(extname(name)) && st.size < 1_000_000) {
        const lines = readFileSync(p, "utf8").split("\n");
        lines.forEach((text, i) => {
          const found = new Set<string>();
          for (const m of text.matchAll(CALL)) found.add(m[1]!);
          for (const m of text.matchAll(LITERAL)) if (known.has(m[1]!)) found.add(m[1]!);
          for (const flag of found) refs.push({ flag, file: relative(root, p), line: i + 1, text: text.trim().slice(0, 160) });
        });
      }
    }
  };
  walk(root);
  return refs;
}

export function scanReport(root: string, flags: { key: string; archived?: boolean }[]) {
  const keys = flags.map((f) => f.key);
  const refs = scan(root, keys);
  const referenced = new Set(refs.map((r) => r.flag));
  return {
    references: refs.filter((r) => keys.includes(r.flag)),
    /** In code but not in Rollout Lab — typo, or a flag that was never created. */
    unknownInCode: [...new Set(refs.filter((r) => !keys.includes(r.flag) && /[.-]/.test(r.flag)).map((r) => r.flag))],
    /** In Rollout Lab but not referenced anywhere in this repo — candidates to archive. */
    unreferenced: keys.filter((k) => !referenced.has(k)),
  };
}
