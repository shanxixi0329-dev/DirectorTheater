# Director Theater Official Website — Design System (`DESIGN.md`)

## 1. Visual Direction
- **Identity**: Warm Editorial Studio Desk（导演台工作纸）, harmonizing directly with the Director Theater Windows desktop client (`workspace-overview.png`) and curtain mark (`mark.png`).
- **Default Theme**: Warm Editorial Daylight (`#F6F5F0` paper canvas, `#FFFFFF` elevated surfaces, `#141916` deep ink text, `#1D543A` pine accent), with instant semantic-token Dark Room mode (`[data-theme="dark"]`, `#101512` canvas, `#7FD1A0` sage-pine accent, `#F3C27A` warm brass highlight).
- **Information Architecture**: Non-scrolling focused multi-page portal with 3 primary top-level pages (`产品首页` / `功能与演示` / `会员与下载`), segmented in-place workspace views (`#demo`, `#workflow`, `#features`; `#pricing`, `#download`, `#faq`), and unified account/admin/legal surfaces (`auth.html`, `account.html`, `admin.html`, `terms.html`, `privacy.html`).

## 2. Token Architecture (`tokens.css`)
- **Three layers**: Primitives → Semantics → Component Metrics. Zero hardcoded hex/rgba/durations/radii in `site.css`.
- **Spacing Scale**: Strict 4px base (`0, 4, 8, 12, 16, 20, 24, 32, 40, 48, 64px`).
- **Radius Scale**: Strict 4 tiers (`--radius-sm: 6px`, `--radius-md: 10px`, `--radius-lg: 14px`, `--radius-pill: 9999px`).
- **Elevation**: 2 tiers (`--shadow-sm`, `--shadow-lg`) + accessible focus ring (`--shadow-focus`).
- **Contrast**: All 19 primary foreground/background pairs across Light and Dark themes verified via `check_contrast.py` at WCAG AA/AAA (`5.69:1` to `16.30:1`).

## 3. Motion & Accessibility
- Motion tokens sourced directly from `interface-craft-skill/scripts/motion_tool.py`:
  - Click `120ms`, Fade `160ms`, State `200ms`, Reorder/Tabs `280ms`, Overlay `320ms`, Nav `380ms`.
- Only animate `transform`, `opacity`, and discrete micro color/border-color states. Never `transition: all`.
- Cross-document transitions via `@view-transition { navigation: auto; }` with instant graceful degradation.
- Full `@media (prefers-reduced-motion: reduce)` and `@media (prefers-contrast: more)` support.
- Visible 2px `:focus-visible` outlines (`>= 3:1` contrast) and full keyboard navigation (`ArrowLeft`/`ArrowRight`/`Home`/`End`) on all tab groups.
