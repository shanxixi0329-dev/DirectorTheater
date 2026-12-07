# DirectorTheater Motion Guidelines

> Token values generated via `interface-craft-skill/scripts/motion_tool.py tokens`.

| Interaction | Token | Duration | Easing |
|---|---|---:|---|
| Click / hover feedback | `--motion-click` | `120ms` | `cubic-bezier(.2, 0, 0, 1)` |
| Fade / toast | `--motion-fade` | `160ms` | `cubic-bezier(.2, 0, 0, 1)` |
| Local state switch | `--motion-state` | `200ms` | `cubic-bezier(.2, 0, 0, 1)` |
| Tab / segment switch | `--motion-tabs` | `220ms` | `cubic-bezier(.32, .72, 0, 1)` |
| Modal / drawer | `--motion-overlay` | `240ms` | `cubic-bezier(.32, .72, 0, 1)` |

## Hard Performance Rules
1. Animate only GPU-composited properties (`transform`, `opacity`, `color`, `background-color`, `border-color`); never animate layout properties (`width`, `height`, `top`, `left`, `margin`).
2. Never place permanent `will-change` on large layers like `.highlight-layer`.
3. Honor `@media (prefers-reduced-motion: reduce)` and user `[data-ui-motion="off"]` / `reduced` settings across every control.
4. Keep desktop durations crisp (`120ms–240ms`), zero infinite decorative breathing animations.
