import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "path";
import fs from "fs";
import process from "process";
import { AI_PREFIX, API_PREFIX, mockApiPlugin } from "./scripts/mockApi.js";
import { interviewRules } from "./src/config/interviewRules.js";

// The on-device watches load MediaPipe's WASM from our own origin: the desktop
// app and the page's CSP allow no other. Copied from the installed package into
// a folder named after its version, so a cached loader never meets a newer .wasm.
const MEDIAPIPE_DIR = path.resolve("node_modules/@mediapipe/tasks-vision");
const MEDIAPIPE_VERSION = JSON.parse(
  fs.readFileSync(path.join(MEDIAPIPE_DIR, "package.json"), "utf8"),
).version;
// vision_bundle.js is MediaPipe's IIFE build, for the classic worker that runs
// the object detector.
const MEDIAPIPE_FILES = [
  "vision_bundle.js",
  "wasm/vision_wasm_internal.js",
  "wasm/vision_wasm_internal.wasm",
  "wasm/vision_wasm_nosimd_internal.js",
  "wasm/vision_wasm_nosimd_internal.wasm",
];

function copyMediapipeWasm() {
  return {
    name: "copy-mediapipe-wasm",
    buildStart() {
      const root = path.resolve("public/mediapipe/wasm");
      const to = path.join(root, MEDIAPIPE_VERSION);
      fs.mkdirSync(to, { recursive: true });
      for (const entry of fs.readdirSync(root)) {
        if (entry !== MEDIAPIPE_VERSION) {
          fs.rmSync(path.join(root, entry), { recursive: true, force: true });
        }
      }
      for (const file of MEDIAPIPE_FILES) {
        const source = path.join(MEDIAPIPE_DIR, file);
        const target = path.join(to, path.basename(file));
        const stale =
          !fs.existsSync(target) || fs.statSync(target).size !== fs.statSync(source).size;
        if (stale) fs.copyFileSync(source, target);
      }
    },
  };
}

// The desktop app reads this to show the same limits on its rules step.
const RULES_FILE = "interview-rules.json";

function publishInterviewRules(mode) {
  const body = () => JSON.stringify(interviewRules(loadEnv(mode, process.cwd(), "VITE_")));
  return {
    name: "publish-interview-rules",
    configureServer(server) {
      server.middlewares.use(`/${RULES_FILE}`, (_req, res) => {
        res.setHeader("Content-Type", "application/json");
        res.end(body());
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", fileName: RULES_FILE, source: body() });
    },
  };
}

// The scorecard plays recorded voice answers straight from S3 (presigned URLs),
// so the bucket has to be in the page's media-src. The global endpoint can
// redirect to the regional one, and CSP checks the redirect target too.
const DEFAULT_AUDIO_MEDIA_ORIGINS = [
  "https://letshyre-aws-prod.s3.amazonaws.com",
  "https://letshyre-aws-prod.s3.ap-south-1.amazonaws.com",
].join(" ");

// An unset or empty variable (deploy.yml passes "" when the GitHub variable is
// missing) falls back to the production bucket rather than blocking playback.
function resolveAudioMediaOrigins(mode) {
  const configured = loadEnv(mode, process.cwd(), "VITE_").VITE_AUDIO_MEDIA_ORIGINS?.trim();
  process.env.VITE_AUDIO_MEDIA_ORIGINS = configured || DEFAULT_AUDIO_MEDIA_ORIGINS;
}

// `pnpm dev:mock`: the dev server answers for both backends itself.
function mockBackend(command, mode) {
  if (command !== "serve" || mode !== "mock") return [];
  process.env.VITE_API_BASE_URL = API_PREFIX;
  process.env.VITE_AI_DETECTION_URL = AI_PREFIX;
  return [mockApiPlugin()];
}

export default defineConfig(({ command, mode }) => {
  resolveAudioMediaOrigins(mode);
  return {
    plugins: [
      react(),
      tailwindcss(),
      copyMediapipeWasm(),
      publishInterviewRules(mode),
      ...mockBackend(command, mode),
    ],

    define: {
      "import.meta.env.MEDIAPIPE_VERSION": JSON.stringify(MEDIAPIPE_VERSION),
    },

    resolve: {
      alias: {
        "@": path.resolve("src"),
        "@components": path.resolve("src/components"),
        "@pages": path.resolve("src/pages"),
        "@router": path.resolve("src/router"),
        "@hooks": path.resolve("src/hooks"),
        "@mutations": path.resolve("src/mutations"),
        "@lib": path.resolve("src/lib"),
        "@services": path.resolve("src/services"),
      },
    },

    // Only needed for local dev (LAN access from other devices); never applies to `vite build`.
    server:
      command === "serve"
        ? {
            host: true,
            allowedHosts: true,
          }
        : undefined,
  };
});
