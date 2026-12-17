# AGENTS.md — digitaltwin Project Rules

## 1. Project Overview & Tech Stack
- **Goal:** A browser-based indoor and outdoor spatial design and simulation SaaS. Joinus Party Room is the first reference venue. Design projects support measured geometry, reusable layouts and walkthroughs independently of event operations. Target 60 FPS with an extensible GLB prop catalog and offline Blender assets.
- **Web Stack:** React 19, React Three Fiber (R3F) 9, Three.js 0.187, TypeScript, pnpm workspace (`apps/web`), GSAP (camera arc glides), Framer Motion (HUD).
- **3D & Asset Pipeline:** Blender 4.3.2 (headless CLI Python scripts), `room_source.blend` -> `room_static.glb`, `tools/normalize_prop_glb.py`, `apps/web/public/assets/props/catalog.json`.
- **OS / Shell:** Windows PowerShell / Git Bash. Always quote paths with spaces and set `PYTHONUTF8=1` when running Python scripts on Korean filenames.

## 2. Rendering Style & Performance Guardrails
- **Visual Style:** Architectural Ink & Wash (European cafe watercolor palette `#F6EFE4` / `#F4F0E8`, 30-degree merged ink crease lines, `THREE.NeutralToneMapping`, tracing-paper HUD).
- **No Heavy Postprocessing:** Do NOT re-introduce `N8AO`, `Bloom`, or `MSAA` postprocessing passes (`SimPostProcessing.tsx` was intentionally removed to achieve 60+ FPS).
- **Draw-Call Budget:** Maintain low draw calls via geometry merging or `InstancedMesh`, especially for repeated props (chairs, tables, sofas).
- **Watercolor Material Integration:** All room meshes and external catalog GLBs must route through `src/lib/watercolorMaterial.ts` (`createBakedWatercolorMaterial` / `patchWatercolorMaterial` / `createMergedInkEdges`).

## 3. Git Hygiene & Asset Boundaries (STRICT)
- **Never commit or stage:**
  - `apps/web/public/assets/props/*.glb` (track `catalog.json` only)
  - `apps/web/public/runs/`, `apps/web/public/walkthrough/`
  - Raw client assets or local spike artifacts
- **Prop Normalization:** Use `tools/normalize_prop_glb.py` for `.glb`, `.gltf`, `.fbx`, `.obj`, `.blend` props (real-world meter scale, bottom-center origin `(0, 0, 0)`, triangle decimation).

## 4. Agent Behavior & Blocker Reporting (GPT-6.2 Astra)
- **No Silent Workarounds:** If you encounter missing files, permission errors, MCP connection failures, or failing tests, STOP and report the exact blocker and error message before attempting destructive workarounds.
- **Verify Before Claiming Done:** Never report a task complete until all relevant checks below pass. Keep diffs tightly scoped to the user's request.
- **Review each work increment:** Inspect the diff and exercise the changed workflow as its intended user. For visual changes, review the rendered result at the relevant screen sizes. Fix issues the review uncovers and repeat the affected checks before reporting the outcome.
- **MCP Usage:**
  - Use **Context7** before writing unfamiliar Three.js 0.187 / R3F 9 / React 19 / GSAP APIs.
  - Use **Playwright** to verify `http://localhost:4310/playback?run=joinus` (0 console/WebGL errors, 0 failed network requests, screenshot inspection).
  - Use **Blender MCP** only when live viewport inspection or interactive edits on `room_source.blend` / props are requested; prefer headless Blender Python scripts for repeatable batch exports.

## 5. Required Verification Commands
Run the applicable checks after code or script modifications:
- Web typecheck: `pnpm --filter web typecheck`
- Web tests: `pnpm --filter web test:walk`
- Web production build: `pnpm --filter web build`
- Python scripts: `python -m py_compile tools/normalize_prop_glb.py`
- Git safety check before commit: `git status --short` (confirm zero ignored/raw asset files appear)
