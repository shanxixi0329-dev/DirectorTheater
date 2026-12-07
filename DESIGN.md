# DirectorTheater Visual Design System (`DESIGN.md`)

> Maintained with `interface-craft-skill` principles. Single source of truth for CSS variables: `src/renderer/design-tokens.css` and studio polish layer `src/renderer/ui-craft.css`.

## 1. Design Direction
- **Identity**: Professional desktop production studio for Chinese vertical short dramas and AI comic dramas (comparable ergonomics to Linear, VS Code, DaVinci Resolve).
- **Anti-AI-Slop Constraints**:
  - No decorative radial background glows, glossy specular button gradients, or `backdrop-filter: blur()` stacks.
  - No boilerplate English eyebrows (`.eyebrow`) or marketing step numbers (`① / ②`).
  - No infinite pulsing dots or oversized 20px rounded cards.
  - Information density prioritizes script/storyboard/review content above the fold.

## 2. Three-Layer Token Architecture (`src/renderer/design-tokens.css`)
- **Spacing (4px base grid)**: `--dt-space-1` (4px), `--dt-space-2` (8px), `--dt-space-3` (12px), `--dt-space-4` (16px), `--dt-space-5` (20px), `--dt-space-6` (24px), `--dt-space-8` (32px).
- **Border Radius**: `--dt-radius-xs` (4px), `--dt-radius-sm` (6px controls/inputs), `--dt-radius-md` (8px cards/panels), `--dt-radius-lg` (10px modals).
- **Z-Index Hierarchy**: `--dt-z-base` (1) < `--dt-z-sticky` (20) < `--dt-z-dropdown` (50) < `--dt-z-overlay` (80) < `--dt-z-modal` (100) < `--dt-z-toast` (140).
- **Typography**: `--font-sans` (`Microsoft YaHei UI / PingFang SC / Segoe UI`), `--mono` (`ui-monospace, Cascadia Mono, Consolas, monospace`).
- **Themes (WCAG AA/AAA verified)**:
  - `light`: Warm studio paper `#f6f6f3`, surface `#ffffff`, ink `#18181b` (16.36:1), muted `#52525b` (7.14:1), accent `#1f6a5c`.
  - `dark`: Neutral studio dark `#111315`, surface `#171a1d`, ink `#e4e4e7` (14.67:1), muted `#9ca3af` (7.33:1), accent `#3fb694`.
  - `morandi`: Eye-care warm stone `#e9e6e0`, surface `#f4f2ed`, ink `#1f2933` (11.85:1), muted `#5a6168` (5.04:1), accent `#36574f`.
  - Semantic error/expired state: `--red` (`#b91c1c` on `#fef2f2`, 5.91:1; dark `#f87171` on `#1a1d21`, 6.11:1).

## 3. Protected Workflows
- Top `outline / script / shotlist / storyboard / review` workspace tabs & single-scroll editor layout.
- Semantic syntax highlighting + Chinese IME composition mirror.
- Mouse side-button episode navigation (back = prev, forward = next, save confirmation).
