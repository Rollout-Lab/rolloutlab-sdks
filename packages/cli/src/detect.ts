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
const REST_NOTE = "Not released yet. Until it ships, call the SDK API directly: POST https://api.rolloutlab.dev/sdk/v1/evaluate with an SDK key returns every flag for a context (docs: https://rolloutlab.dev/docs/reference/api/#sdk-api). Don't invent a package name.";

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
      note: "Create one client where the app starts (server key on the server, client key in the browser) and read flags through it. Docs: https://rolloutlab.dev/docs/sdks/",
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

function detectPhp(dir: string): Omit<DetectedProject, "path"> | null {
  const composer = has(dir, "composer.json");
  // A WordPress install without Composer still has wp-config.php (or wp-config-sample.php) at its root.
  const wpConfig = ["wp-config.php", "wp-config-sample.php"].find((f) => has(dir, f));
  if (!composer && !wpConfig) return null;
  let deps: Record<string, string> = {};
  if (composer) {
    try {
      const j = JSON.parse(read(join(dir, "composer.json")));
      deps = { ...j.require, ...j["require-dev"] };
    } catch {
      // unreadable composer.json: still a PHP project
    }
  }
  const d = (n: string) => n in deps;
  const framework = d("laravel/framework") ? "Laravel" : d("symfony/framework-bundle") ? "Symfony"
    : wpConfig || d("johnpbloch/wordpress") || d("roots/wordpress") || d("roots/bedrock") ? "WordPress" : undefined;
  return {
    manifest: composer ? "composer.json" : wpConfig!,
    language: "PHP",
    framework,
    packageManager: "composer",
    side: "server",
    sdkInstalled: d("rolloutlab/rolloutlab"),
    sdk: {
      package: "rolloutlab/rolloutlab",
      install: null,
      released: false,
      note: `The PHP SDK (Laravel and Symfony support built in) is coming soon to Packagist as rolloutlab/rolloutlab; docs: https://rolloutlab.dev/docs/sdks/php/. ${REST_NOTE.replace("Not released yet. ", "")}`,
    },
  };
}

function detectPython(dir: string): Omit<DetectedProject, "path"> | null {
  const manifest = ["pyproject.toml", "requirements.txt", "setup.py", "Pipfile"].find((f) => has(dir, f)) ?? anyWithExt(dir, ".txt")?.match(/^requirements.*\.txt$/)?.[0];
  if (!manifest) return null;
  const text = ["pyproject.toml", "requirements.txt", "setup.py", "Pipfile"].map((f) => read(join(dir, f))).join("\n").toLowerCase();
  const framework = /\bdjango\b/.test(text) ? "Django" : /\bfastapi\b/.test(text) ? "FastAPI" : /\bflask\b/.test(text) ? "Flask" : undefined;
  const pm = has(dir, "uv.lock") ? "uv" : has(dir, "poetry.lock") || /\[tool\.poetry\]/.test(text) ? "poetry" : has(dir, "Pipfile") ? "pipenv" : "pip";
  return { manifest, language: "Python", framework, packageManager: pm, side: "server", sdkInstalled: /\brolloutlab\b/.test(text), sdk: { package: "rolloutlab", install: null, released: false, note: `The Python SDK is coming soon to PyPI (docs: https://rolloutlab.dev/docs/sdks/python/). ${REST_NOTE.replace("Not released yet. ", "")}` } };
}

function detectDotnet(dir: string): Omit<DetectedProject, "path"> | null {
  const manifest = anyWithExt(dir, ".csproj") ?? anyWithExt(dir, ".sln") ?? (has(dir, "global.json") ? "global.json" : undefined);
  if (!manifest) return null;
  const proj = read(join(dir, manifest));
  const framework = /Microsoft\.NET\.Sdk\.Web|Microsoft\.AspNetCore/.test(proj) ? "ASP.NET Core" : /Microsoft\.NET\.Sdk\.Maui|<UseMaui>/.test(proj) ? ".NET MAUI" : undefined;
  const client = framework === ".NET MAUI";
  return {
    manifest,
    language: "C#/.NET",
    framework,
    packageManager: "dotnet",
    side: client ? "client" : "server",
    sdkInstalled: /<PackageReference\s+Include="RolloutLab(\.Extensions\.Hosting)?"/i.test(proj),
    sdk: {
      package: framework === "ASP.NET Core" ? "RolloutLab.Extensions.Hosting" : "RolloutLab",
      install: null,
      released: false,
      note: `The .NET SDK is coming soon to NuGet (docs: https://rolloutlab.dev/docs/sdks/dotnet/). ${REST_NOTE.replace("Not released yet. ", "")}`,
    },
  };
}

function detectGradle(dir: string): Omit<DetectedProject, "path"> | null {
  const manifest = ["build.gradle.kts", "build.gradle", "pom.xml"].find((f) => has(dir, f));
  if (!manifest) return null;
  const text = read(join(dir, manifest)) + read(join(dir, "app", "build.gradle.kts")) + read(join(dir, "app", "build.gradle"));
  const android = /com\.android\.(application|library)|id\("com\.android|android\s*\{/.test(text) || has(dir, "AndroidManifest.xml") || has(join(dir, "app", "src", "main"), "AndroidManifest.xml");
  if (android) {
    return { manifest, language: "Kotlin", framework: "Android", packageManager: "gradle", side: "client", sdkInstalled: /rolloutlab/i.test(text), sdk: { package: "dev.rolloutlab:rolloutlab-android", install: null, released: false, note: `The Android SDK is coming soon to Maven Central (use a client key rl_cli_…). ${REST_NOTE.replace("Not released yet. ", "")}` } };
  }
  const kotlin = manifest.endsWith(".kts") || /kotlin/.test(text);
  const framework = /spring-boot|org\.springframework\.boot/.test(text) ? "Spring Boot" : /io\.ktor/.test(text) ? "Ktor" : /quarkus/.test(text) ? "Quarkus" : undefined;
  return { manifest, language: kotlin ? "Kotlin (JVM)" : "Java", framework, packageManager: manifest === "pom.xml" ? "maven" : "gradle", side: "server", sdkInstalled: /rolloutlab/i.test(text), sdk: jvmSdk(framework, manifest) };
}

/** The Java/Kotlin server SDK (ROL-53). Spring Boot apps get the starter. Not on Maven Central yet. */
function jvmSdk(framework: string | undefined, manifest: string): SdkInfo {
  const artifact = framework === "Spring Boot" ? "rolloutlab-spring-boot-starter" : "rolloutlab-java";
  const how = manifest === "pom.xml" ? "a <dependency> on" : 'implementation("…") of';
  return {
    package: `dev.rolloutlab:${artifact}`,
    install: null,
    released: false,
    note: `The Java/Kotlin SDK is coming soon to Maven Central; once it's there, add ${how} dev.rolloutlab:${artifact} (docs: https://rolloutlab.dev/docs/sdks/java/). ${REST_NOTE.replace("Not released yet. ", "")}`,
  };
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
    sdk: { package: "RolloutLab", install: null, released: false, note: `The Swift package RolloutLab (Swift Package Manager, product "RolloutLab") is coming soon. Docs: https://rolloutlab.dev/docs/sdks/swift/. ${REST_NOTE.replace("Not released yet. ", "")}` },
  };
}

function detectRust(dir: string): Omit<DetectedProject, "path"> | null {
  if (!has(dir, "Cargo.toml")) return null;
  const text = read(join(dir, "Cargo.toml"));
  const framework = /^\s*axum\s*=/m.test(text) ? "Axum" : /^\s*actix-web\s*=/m.test(text) ? "Actix Web" : /^\s*rocket\s*=/m.test(text) ? "Rocket" : undefined;
  return {
    manifest: "Cargo.toml",
    language: "Rust",
    framework,
    packageManager: "cargo",
    side: "server",
    sdkInstalled: /^\s*rolloutlab\s*=/m.test(text),
    sdk: { package: "rolloutlab", install: null, released: false, note: `The Rust SDK (crate rolloutlab) is coming soon to crates.io. ${REST_NOTE.replace("Not released yet. ", "")}` },
  };
}

function simple(dir: string, manifest: string, language: string, pm: string, frameworks: [RegExp, string][], pkg: string, comingSoon?: string): Omit<DetectedProject, "path"> | null {
  if (!has(dir, manifest)) return null;
  const text = read(join(dir, manifest));
  const framework = frameworks.find(([re]) => re.test(text))?.[1];
  const sdk = comingSoon ? { ...unreleased(pkg), note: comingSoon + REST_NOTE.replace("Not released yet. ", "") } : unreleased(pkg);
  return { manifest, language, framework, packageManager: pm, side: "server", sdkInstalled: /rolloutlab/i.test(text), sdk };
}

function detectRuby(dir: string): Omit<DetectedProject, "path"> | null {
  const manifest = has(dir, "Gemfile") ? "Gemfile" : has(dir, "gems.rb") ? "gems.rb" : anyWithExt(dir, ".gemspec");
  if (!manifest) return null;
  const text = read(join(dir, manifest)) + read(join(dir, "Gemfile.lock"));
  const framework = /['"]rails['"]|^\s+rails \(/m.test(text) ? "Rails" : /['"]sinatra['"]/.test(text) ? "Sinatra" : /['"]hanami['"]/.test(text) ? "Hanami" : undefined;
  return {
    manifest,
    language: "Ruby",
    framework,
    packageManager: "bundler",
    side: "server",
    sdkInstalled: /['"]rolloutlab['"]|^\s+rolloutlab \(/m.test(text),
    sdk: { package: "rolloutlab", install: null, released: false, note: `The Ruby gem is coming soon to RubyGems. ${REST_NOTE.replace("Not released yet. ", "")}` },
  };
}

/** The Go SDK's module path (packages/go, published from Rollout-Lab/rolloutlab-go; see packages/go/RELEASING.md). */
const GO_MODULE = "rolloutlab.dev/go";

function detectGo(dir: string): Omit<DetectedProject, "path"> | null {
  const p = simple(dir, "go.mod", "Go", "go", [[/gin-gonic\/gin/, "Gin"], [/labstack\/echo/, "Echo"], [/gofiber\/fiber/, "Fiber"], [/go-chi\/chi/, "chi"]], GO_MODULE);
  if (!p) return null;
  return {
    ...p,
    sdk: {
      package: GO_MODULE,
      install: `go get ${GO_MODULE}`,
      released: true,
      note: "Create one client with rolloutlab.New and a server key when the program starts, share it, and Close it on shutdown. Docs: https://rolloutlab.dev/docs/sdks/go/",
    },
  };
}

const DETECTORS: ((dir: string, root: string) => Omit<DetectedProject, "path"> | null)[] = [
  detectJs,
  detectDart,
  detectPython,
  detectDotnet,
  detectGradle,
  detectSwift,
  detectGo,
  detectRuby,
  detectPhp,
  detectRust,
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
