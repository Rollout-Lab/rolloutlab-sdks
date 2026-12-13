import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/**
 * Deterministic project detection (ROL-59). Reads manifest files and reports what it finds, so a coding agent
 * installs the right Rollout Lab SDK instead of guessing. Same repo, same answer, no AI involved.
 *
 * Looks at the repo root and one level down (monorepos: apps/web, api, …), plus the children of common
 * monorepo folders (apps/*, packages/*, services/*).
 */

export type Side = "server" | "client" | "both";

export interface DetectedProject {
  /** Folder relative to the scanned root ("." for the root itself). */
  path: string;
  /** The manifest that identified it, relative to the scanned root. */
  manifest: string;
  language: string;
  framework?: string;
  packageManager?: string;
  side: Side;
  /** A Rollout Lab SDK is already a dependency. */
  sdkInstalled: boolean;
  sdk: SdkInfo;
}

export interface SdkInfo {
  /** Package name to install. */
  package: string;
  /** Shell command that installs it, or null while it isn't released. */
  install: string | null;
  released: boolean;
  /** What to do next, in one sentence an agent can follow. */
  note: string;
}

const SKIP = new Set(["node_modules", ".git", "dist", "build", ".dart_tool", "bin", "obj", ".next", "coverage", "vendor", "Pods", ".turbo", "target", "out", ".venv", "venv", "__pycache__"]);
const MONOREPO_DIRS = new Set(["apps", "packages", "services", "libs", "examples"]);
const REST_NOTE = "Not released yet. Until it ships, call the SDK API directly: POST https://api.rolloutlab.dev/sdk/v1/evaluate with an SDK key returns every flag for a context (docs: https://rolloutlab.dev/docs/api/#sdk-api). Don't invent a package name.";

const read = (p: string) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return "";
  }
};
const has = (dir: string, name: string) => existsSync(join(dir, name));
const anyWithExt = (dir: string, ext: string) => {
  try {
    return readdirSync(dir).find((n) => n.endsWith(ext));
  } catch {
    return undefined;
  }
};

function unreleased(pkg: string): SdkInfo {
  return { package: pkg, install: null, released: false, note: REST_NOTE };
}

function detectJs(dir: string, root: string): Omit<DetectedProject, "path"> | null {
  if (!has(dir, "package.json")) return null;
  let pkg: any;
  try {
    pkg = JSON.parse(read(join(dir, "package.json")));
  } catch {
    return null;
  }
  // A workspace root only holds tooling; the apps under it are the projects.
  if (pkg.workspaces || has(dir, "pnpm-workspace.yaml")) return null;
  const deps: Record<string, string> = { ...pkg.dependencies, ...pkg.devDependencies, ...pkg.peerDependencies };
  const d = (n: string) => n in deps;
  const framework =
    d("next") ? "Next.js" : d("nuxt") ? "Nuxt" : d("@remix-run/react") || d("@remix-run/node") ? "Remix" : d("@sveltejs/kit") ? "SvelteKit" : d("astro") ? "Astro"
    : d("react-native") || d("expo") ? "React Native" : d("@angular/core") ? "Angular" : d("vue") ? "Vue" : d("svelte") ? "Svelte" : d("react") ? "React"
    : d("@nestjs/core") ? "NestJS" : d("express") ? "Express" : d("fastify") ? "Fastify" : d("hono") ? "Hono" : d("koa") ? "Koa" : undefined;
  const fullStack = ["Next.js", "Nuxt", "Remix", "SvelteKit", "Astro"];
  const browser = ["React Native", "Angular", "Vue", "Svelte", "React"];
  const side: Side = framework && fullStack.includes(framework) ? "both" : framework && browser.includes(framework) ? "client" : "server";
  // In a monorepo the lockfile and packageManager field usually sit at the repo root.
  const rootPkg = (() => {
    try {
      return JSON.parse(read(join(root, "package.json")));
    } catch {
      return {};
    }
  })();
  const lock = (n: string) => has(dir, n) || has(root, n);
  const declared = typeof pkg.packageManager === "string" ? pkg.packageManager : typeof rootPkg.packageManager === "string" ? rootPkg.packageManager : undefined;
  const pm = declared ? declared.split("@")[0] : lock("pnpm-lock.yaml") ? "pnpm" : lock("yarn.lock") ? "yarn" : lock("bun.lockb") || lock("bun.lock") ? "bun" : "npm";
  const add = pm === "npm" ? "npm install" : pm === "yarn" ? "yarn add" : pm === "bun" ? "bun add" : `${pm} add`;
  return {
    manifest: "package.json",
    language: "JavaScript/TypeScript",
    framework,
    packageManager: pm,
    side,
    sdkInstalled: d("@rolloutlab/js"),
    sdk: {
      package: "@rolloutlab/js",
      install: `${add} @rolloutlab/js`,
      released: true,
      note: "Create one client where the app starts (server key on the server, client key in the browser) and read flags through it. Docs: https://rolloutlab.dev/docs/sdk/",
    },
  };
}

function detectDart(dir: string): Omit<DetectedProject, "path"> | null {
  if (!has(dir, "pubspec.yaml")) return null;
  const spec = read(join(dir, "pubspec.yaml"));
  const flutter = /^\s*flutter\s*:/m.test(spec);
  return {
    manifest: "pubspec.yaml",
    language: "Dart",
    framework: flutter ? "Flutter" : undefined,
    packageManager: flutter ? "flutter pub" : "dart pub",
    side: flutter ? "client" : "server",
    sdkInstalled: /^\s*rolloutlab\s*:/m.test(spec),
    sdk: { package: "rolloutlab", install: null, released: false, note: `The Dart/Flutter SDK is coming soon to pub.dev. ${REST_NOTE.replace("Not released yet. ", "")}` },
  };
}

function detectPython(dir: string): Omit<DetectedProject, "path"> | null {
  const manifest = ["pyproject.toml", "requirements.txt", "setup.py", "Pipfile"].find((f) => has(dir, f)) ?? anyWithExt(dir, ".txt")?.match(/^requirements.*\.txt$/)?.[0];
  if (!manifest) return null;
  const text = ["pyproject.toml", "requirements.txt", "setup.py", "Pipfile"].map((f) => read(join(dir, f))).join("\n").toLowerCase();
  const framework = /\bdjango\b/.test(text) ? "Django" : /\bfastapi\b/.test(text) ? "FastAPI" : /\bflask\b/.test(text) ? "Flask" : undefined;
  const pm = has(dir, "uv.lock") ? "uv" : has(dir, "poetry.lock") || /\[tool\.poetry\]/.test(text) ? "poetry" : has(dir, "Pipfile") ? "pipenv" : "pip";
  return { manifest, language: "Python", framework, packageManager: pm, side: "server", sdkInstalled: /\brolloutlab\b/.test(text), sdk: unreleased("rolloutlab") };
}

function detectDotnet(dir: string): Omit<DetectedProject, "path"> | null {
  const manifest = anyWithExt(dir, ".csproj") ?? anyWithExt(dir, ".sln") ?? (has(dir, "global.json") ? "global.json" : undefined);
  if (!manifest) return null;
  const proj = read(join(dir, manifest));
  const framework = /Microsoft\.NET\.Sdk\.Web|Microsoft\.AspNetCore/.test(proj) ? "ASP.NET Core" : /Microsoft\.NET\.Sdk\.Maui|<UseMaui>/.test(proj) ? ".NET MAUI" : undefined;
  return { manifest, language: "C#/.NET", framework, packageManager: "dotnet", side: framework === ".NET MAUI" ? "client" : "server", sdkInstalled: /RolloutLab/i.test(proj), sdk: unreleased("RolloutLab") };
}

function detectGradle(dir: string): Omit<DetectedProject, "path"> | null {
  const manifest = ["build.gradle.kts", "build.gradle", "pom.xml"].find((f) => has(dir, f));
  if (!manifest) return null;
  const text = read(join(dir, manifest)) + read(join(dir, "app", "build.gradle.kts")) + read(join(dir, "app", "build.gradle"));
  const android = /com\.android\.(application|library)|id\("com\.android|android\s*\{/.test(text) || has(dir, "AndroidManifest.xml") || has(join(dir, "app", "src", "main"), "AndroidManifest.xml");
  if (android) {
    return { manifest, language: "Kotlin", framework: "Android", packageManager: "gradle", side: "client", sdkInstalled: /rolloutlab/i.test(text), sdk: unreleased("dev.rolloutlab:rolloutlab-android") };
  }
  const kotlin = manifest.endsWith(".kts") || /kotlin/.test(text);
  const framework = /spring-boot|org\.springframework\.boot/.test(text) ? "Spring Boot" : /io\.ktor/.test(text) ? "Ktor" : /quarkus/.test(text) ? "Quarkus" : undefined;
  return { manifest, language: kotlin ? "Kotlin (JVM)" : "Java", framework, packageManager: manifest === "pom.xml" ? "maven" : "gradle", side: "server", sdkInstalled: /rolloutlab/i.test(text), sdk: unreleased("dev.rolloutlab:rolloutlab") };
}

function detectSwift(dir: string): Omit<DetectedProject, "path"> | null {
  const manifest = has(dir, "Package.swift") ? "Package.swift" : has(dir, "Podfile") ? "Podfile" : (() => {
    try {
      return readdirSync(dir).find((n) => n.endsWith(".xcodeproj"));
    } catch {
      return undefined;
    }
  })();
  if (!manifest) return null;
  const text = read(join(dir, "Package.swift")) + read(join(dir, "Podfile"));
  const server = /vapor/i.test(text);
  return {
    manifest,
    language: "Swift",
    framework: server ? "Vapor" : manifest.endsWith(".xcodeproj") || manifest === "Podfile" ? "iOS/macOS app" : undefined,
    packageManager: manifest === "Podfile" ? "cocoapods" : "swift package manager",
    side: server ? "server" : "client",
    sdkInstalled: /rolloutlab/i.test(text),
    sdk: unreleased("RolloutLab"),
  };
}

function simple(dir: string, manifest: string, language: string, pm: string, frameworks: [RegExp, string][], pkg: string, comingSoon?: string): Omit<DetectedProject, "path"> | null {
  if (!has(dir, manifest)) return null;
  const text = read(join(dir, manifest));
  const framework = frameworks.find(([re]) => re.test(text))?.[1];
  const sdk = comingSoon ? { ...unreleased(pkg), note: comingSoon + REST_NOTE.replace("Not released yet. ", "") } : unreleased(pkg);
  return { manifest, language, framework, packageManager: pm, side: "server", sdkInstalled: /rolloutlab/i.test(text), sdk };
}

/** The Go SDK's module path (packages/go, published from Rollout-Lab/rolloutlab-go; see packages/go/RELEASING.md). */
const GO_MODULE = "rolloutlab.dev/go";

const DETECTORS: ((dir: string, root: string) => Omit<DetectedProject, "path"> | null)[] = [
  detectJs,
  detectDart,
  detectPython,
  detectDotnet,
  detectGradle,
  detectSwift,
  (d) => simple(d, "go.mod", "Go", "go", [[/gin-gonic\/gin/, "Gin"], [/labstack\/echo/, "Echo"], [/gofiber\/fiber/, "Fiber"], [/go-chi\/chi/, "chi"]], GO_MODULE, "The Go SDK is coming soon. "),
  (d) => simple(d, "Gemfile", "Ruby", "bundler", [[/['"]rails['"]/, "Rails"], [/['"]sinatra['"]/, "Sinatra"]], "rolloutlab"),
  (d) => simple(d, "composer.json", "PHP", "composer", [[/laravel\/framework/, "Laravel"], [/symfony\/framework-bundle/, "Symfony"]], "rolloutlab/rolloutlab"),
  (d) => simple(d, "Cargo.toml", "Rust", "cargo", [[/^\s*axum\s*=/m, "Axum"], [/^\s*actix-web\s*=/m, "Actix Web"], [/^\s*rocket\s*=/m, "Rocket"]], "rolloutlab"),
];

/** Every project found under `root`: the root itself, its direct subfolders, and the children of monorepo folders. */
export function detectProjects(root: string): DetectedProject[] {
  const found: DetectedProject[] = [];
  const visit = (dir: string) => {
    const path = relative(root, dir) || ".";
    const seen = new Set<string>();
    for (const detect of DETECTORS) {
      const r = detect(dir, root);
      // A folder can hold two stacks (a Flutter app with a package.json for tooling); report each language once.
      if (r && !seen.has(r.language)) {
        seen.add(r.language);
        found.push({ path, ...r, manifest: path === "." ? r.manifest : `${path}/${r.manifest}` });
      }
    }
  };
  const subdirs = (dir: string) => {
    try {
      return readdirSync(dir)
        .filter((n) => !n.startsWith(".") && !SKIP.has(n))
        .map((n) => join(dir, n))
        .filter((p) => statSync(p).isDirectory())
        .sort();
    } catch {
      return [];
    }
  };
  visit(root);
  for (const child of subdirs(root)) {
    visit(child);
    if (MONOREPO_DIRS.has(relative(root, child))) for (const grandchild of subdirs(child)) visit(grandchild);
  }
  return found;
}

/** What `rolloutlab detect` and `rolloutlab init` print for people. */
export function detectSummary(projects: DetectedProject[]): string {
  if (!projects.length) {
    return "No supported project found (looked for package.json, pubspec.yaml, pyproject.toml, *.csproj, go.mod, build.gradle, pom.xml, Package.swift, Gemfile, composer.json, Cargo.toml).\n" + REST_NOTE.replace("Not released yet. Until it ships, call", "You can always call");
  }
  return projects
    .map((p) => {
      const what = [p.language, p.framework, p.side].filter(Boolean).join(", ");
      const next = p.sdkInstalled ? `${p.sdk.package} is already installed.` : p.sdk.install ? `Install: ${p.sdk.install}` : `${p.sdk.package}: ${p.sdk.note}`;
      return `${p.path} (${what})\n  ${next}`;
    })
    .join("\n");
}
