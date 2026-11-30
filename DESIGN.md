---
name: Playbook from Agreement
description: Editorial legal drafting and redlining workbench built on paper, ink, square geometry, and highlighter yellow.
colors:
  paper: "#fafaf8"
  surface: "#ffffff"
  ink: "#0a0a0a"
  body-ink: "#2a2a2a"
  muted: "#6b6b6b"
  faint: "#e8e8e5"
  mark: "#ffd400"
  status-ok-bg: "#ecfdf5"
  status-ok-fg: "#065f46"
  status-ok-border: "#065f46"
  status-warn-bg: "#fffbeb"
  status-warn-fg: "#78350f"
  status-warn-border: "#b45309"
  status-err-bg: "#fff1f2"
  status-err-fg: "#881337"
  status-err-border: "#be123c"
typography:
  display:
    fontFamily: "Libre Franklin, system-ui, sans-serif"
    fontSize: "clamp(30px, 4.4vw, 50px)"
    fontWeight: 700
    lineHeight: 1.05
    letterSpacing: "-0.025em"
  headline:
    fontFamily: "Libre Franklin, system-ui, sans-serif"
    fontSize: "clamp(22px, 2.6vw, 30px)"
    fontWeight: 700
    lineHeight: 1.1
    letterSpacing: "-0.025em"
  title:
    fontFamily: "Libre Franklin, system-ui, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 700
    lineHeight: 1.25
    letterSpacing: "-0.015em"
  body:
    fontFamily: "Libre Franklin, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 400
    lineHeight: 1.6
    letterSpacing: "normal"
  label:
    fontFamily: "Roboto Mono, ui-monospace, monospace"
    fontSize: "0.6875rem"
    fontWeight: 600
    lineHeight: 1.4
    letterSpacing: "0.06em"
rounded:
  none: "0px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "16px"
  lg: "24px"
  xl: "32px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.paper}"
    rounded: "{rounded.none}"
    padding: "13px 20px"
  button-primary-hover:
    backgroundColor: "{colors.mark}"
    textColor: "{colors.ink}"
  button-ghost:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "13px 20px"
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.none}"
    padding: "24px"
---

# Design System: Playbook from Agreement

## 1. Overview

**Creative North Star: "The Highlighted Legal Brief"**

Playbook from Agreement adapts the Arthur Souza Rodrigues Contracts Playbook design archive into a unified editorial workbench across every surface: intake builder, document processing & redline dashboard, playbook library, and counterparty review. Every screen reads like a typeset legal memorandum—warm-neutral archival paper (`#FAFAF8`), crisp black ink (`#0A0A0A`), square 1px borders, monospace structural metadata, and a single surgical highlighter yellow (`#FFD400`) reserved for active focus, headlines, and deliberate emphasis.

This system explicitly rejects detestable blue, indigo, violet, or sky gradients; generic SaaS rounded cards with soft drop shadows; pastel pill-badge clutter; detached dashboard themes; and decorative glassmorphism. Familiarity and clarity come from structural alignment, crisp borders, and unmistakable semantic states.

**Key Characteristics:**
- Square geometry (`0px` radius) across every card, input, button, badge, and container.
- Strictly flat resting elevation with `1px solid #0A0A0A` primary boundaries and `#E8E8E5` internal dividers.
- Editorial typography pairing `Libre Franklin` for prose and headings with uppercase `Roboto Mono` for controls, eyebrows, and legal metadata.
- Unified top navigation header (`.app-header`) across all workspaces (Builder, Process & Redline, My Playbooks, Counterparty Review).
- Single-accent restraint: Highlighter Yellow (`#FFD400`) carries focus, hover, and active cues while semantic emerald/amber/rose remain strictly bound to legal review outcomes and diff states.

## 2. Colors

A restrained monochrome editorial palette anchored by archival paper and deep ink, punctuated by a single highlighter accent and high-contrast semantic status tones.

### Primary
- **Highlighter Yellow** (`#FFD400` / `--mark`): Headline `<mark>` underline sweep, hard offset focus shadow (`4px 4px 0 #FFD400`), button hover fill, active navigation underline, and active selection accent.

### Neutral
- **Archival Paper** (`#FAFAF8` / `--paper`): Global page canvas, secondary panel fills, and inverted button text.
- **Crisp Surface** (`#FFFFFF` / `--surface`): Primary cards, workspace panels, form inputs, and review detail containers.
- **Brief Ink** (`#0A0A0A` / `--ink`): Primary text, headings, primary button fill, active step bars, and structural 1px borders.
- **Reading Ink** (`#2A2A2A` / `--body-ink`): Hero lead copy and long-form legal summaries for comfortable reading contrast.
- **Editorial Muted** (`#6B6B6B` / `--muted`): Monospace eyebrows, metadata labels, helper copy, and inactive step labels (≥ 5.1:1 contrast on `#FAFAF8` and `#FFFFFF`).
- **Rule Faint** (`#E8E8E5` / `--faint`): Header bottom rule, internal table/list separators, and subtle row dividers.

### Semantic Status
- **Verified / Insertion Emerald** (`#ECFDF5` bg, `#065F46` ink/border): Matched playbook, redlined completion, met clauses, redline insertions, and deliverable external DOCX comments.
- **Caution / Internal Amber** (`#FFFBEB` bg, `#78350F` ink, `#B45309` border): Counterparty turn alerts, yellow risk tags, skipped non-agreements, and internal-only attorney notes.
- **Rejection / Deletion Rose** (`#FFF1F2` bg, `#881337` ink, `#BE123C` border): Rejected non-legal documents, errors, red deal-breakers, and strikethrough redline deletions.

### Named Rules
**The Zero-Blue Rule.** Blue, indigo, violet, purple, sky, and cyan hues—and all blue/indigo gradients—are strictly prohibited across every dashboard, button, badge, border, and link. Interactive affordances use Ink (`#0A0A0A`) and Highlighter Yellow (`#FFD400`).

**The Ink-Contrast Rule.** Never use pale gray text (`#94A3B8` / `text-slate-400`) on white or paper surfaces. Secondary labels must use Editorial Muted (`#6B6B6B`) or darker so every label clears WCAG AA (≥ 4.5:1).

## 3. Typography

**Display & Body Font:** Libre Franklin (fallback: `system-ui, sans-serif`)
**Label & Mono Font:** Roboto Mono (fallback: `ui-monospace, monospace`)

**Character:** Direct, authoritative neo-grotesque prose paired with utilitarian technical monospace that turns workflow steps, rule IDs, paragraph anchors, and controls into scannable legal instruments.

### Hierarchy
- **Display** (`700`, `clamp(30px, 4.4vw, 50px)`, `1.05` line-height, `-0.025em` tracking): Page hero H1s with `<mark>` highlighter emphasis and `text-wrap: balance`.
- **Headline** (`700`, `clamp(22px, 2.6vw, 30px)`, `1.1` line-height, `-0.025em` tracking): Card and section titles.
- **Title** (`700`, `1.125rem`, `1.25` line-height): Document filenames, panel headers, and clause topics.
- **Body** (`400`, `0.9375rem`, `1.6` line-height): Summaries, clause language, rationales, and notes; prose capped at 65–70ch.
- **Label** (`Roboto Mono`, `600`, `0.6875rem`, `0.06em` tracking, uppercase): Header brand, nav links, eyebrows, buttons, status tags, and paragraph IDs.

### Named Rules
**The Mono-Control Rule.** All buttons, step indicators, section eyebrows, and status tags render in uppercase `Roboto Mono` (`10px–12px`, `0.05em–0.06em` tracking) so controls are immediately distinguishable from contract prose.

## 4. Elevation

This system is strictly flat at rest. Depth and hierarchy come from 1px ink borders (`#0A0A0A`), subtle surface contrast (`#FAFAF8` paper vs `#FFFFFF` cards), and crisp typography—never ambient blur drop shadows.

### Shadow Vocabulary
- **Focus & Active Offset** (`box-shadow: 4px 4px 0 #FFD400`): Applied exclusively to focused form controls and selected list items to provide unmistakable tactile feedback without soft blur.

### Named Rules
**The Flat-By-Default Rule.** Zero diffuse drop shadows (`shadow-sm`, `shadow-md`, `shadow-lg`) on cards, buttons, or panels. If an element needs emphasis at rest, use a 1px `#0A0A0A` border; if it is focused or selected, use the hard `4px 4px 0 #FFD400` offset or inverted ink fill.

## 5. Components

Tactile, architectural, and square—every control snaps to crisp 1px ink lines with zero border-radius.

### Buttons
- **Shape:** Square (`0px` radius), `1px solid #0A0A0A`.
- **Primary (`.demo-button-primary`):** `#0A0A0A` background, `#FAFAF8` text, uppercase `Roboto Mono` `11px` bold, `13px 20px` padding.
- **Secondary / Ghost (`.demo-button`):** `#FFFFFF` background, `#0A0A0A` text, same border and typography.
- **Hover / Focus:** Background shifts to `#FFD400`, text to `#0A0A0A`, subtle `-2px` vertical lift (`150ms cubic-bezier(0.22, 1, 0.36, 1)`); focus shows `2px solid #0A0A0A` outline (`2px` offset). Disabled state uses `opacity: 0.4` with `cursor: not-allowed`.

### Status & Metadata Badges
- **Style:** Square (`0px` radius), `1px solid` border, uppercase `Roboto Mono` `10px–11px`, `2px 8px` padding.
- **Variants:** Neutral (`#FAFAF8` bg, `#0A0A0A` border), Ink (`#0A0A0A` bg, `#FAFAF8` text for op tags like `REPLACE`/`DELETE`), and semantic Emerald/Amber/Rose for review outcomes and risk tiers.

### Cards / Containers
- **Corner Style:** Square (`0px` radius).
- **Background:** `#FFFFFF` (`--surface`) for primary cards, `#FAFAF8` (`--paper`) for nested metadata boxes and diff blocks.
- **Shadow Strategy:** None at rest.
- **Border:** `1px solid #0A0A0A` for primary cards; `1px solid #E8E8E5` or `1px solid #0A0A0A` for inner blocks (never side-stripe borders thicker than `1px`).
- **Internal Padding:** `clamp(20px, 3vw, 32px)` on main cards; `12px–16px` on inner assessment/skim blocks.

### Inputs / Fields
- **Style:** `1px solid #0A0A0A`, `#FFFFFF` background, `0px` radius, `10px 12px` padding.
- **Focus:** `outline: 0; box-shadow: 4px 4px 0 #FFD400`.
- **File Picker:** Custom square button styled identically to `.demo-button` paired with filename readout in `Roboto Mono`.

### Navigation
- **Header (`.app-header`):** Full-width `#FAFAF8` bar with `1px solid #E8E8E5` bottom rule, `1180px` max inner width, left brand mark (`ARTHUR.SOUZA.RODRIGUES / PLAYBOOK`), right horizontal mono nav links (`Playbook Builder`, `Process & Redline`, `My Playbooks`) with `#FFD400` 3px underline on hover/active and clean wrap on narrow viewports.
- **Progress Bar (`.app-progress`):** 5-column `1px` ink-gapped grid; active step is inverted `#0A0A0A` with `#FFD400` step number; completed step is `#FAFAF8` with `#FFD400` badge behind step number.

### Attorney Skim View (Signature Component)
- Displays each applied redline edit grouped by section path and paragraph ID (`pN`), with a monochrome diff block (rose strikethrough → emerald insertion), a clearly labeled **Internal Attorney Note** block (warm amber, never exported to DOCX), and an **In Deliverable Redline DOCX** block (emerald) or explicit clean-redline note when no external margin comment was added.

## 6. Do's and Don'ts

### Do:
- **Do** wrap every workspace view (Playbook Builder, Process & Redline Dashboard, My Playbooks Library, Counterparty Review) in `.playbook-theme` with the shared `.app-header`.
- **Do** use CSS custom properties (`var(--paper)`, `var(--ink)`, `var(--surface)`, `var(--muted)`, `var(--faint)`, `var(--mark)`) and shared primitives (`Card`, `PrimaryButton`, `GhostButton`, `Chip`, `ErrorBox`) across every screen.
- **Do** enforce `0px` border radius and `1px solid var(--ink)` borders on all cards, buttons, inputs, and badges.
- **Do** preserve `prefers-reduced-motion: reduce` on all hover lifts and transitions.
- **Do** verify ≥ 4.5:1 contrast on all body text, metadata labels, and status badges.

### Don't:
- **Don't** use blue, indigo, violet, purple, sky, or cyan colors or any blue/indigo gradients anywhere in the UI (`bg-indigo-*`, `text-indigo-*`, `bg-sky-*`, `bg-gradient-*`).
- **Don't** use generic SaaS rounded cards (`rounded-lg`, `rounded-xl`, `rounded-full`) or soft drop shadows (`shadow-sm`, `shadow-md`).
- **Don't** use colored side-stripe borders (`border-l-4`, `border-left` > 1px) on cards or callouts.
- **Don't** ship detached dashboards that omit `.app-header` or invent a separate slate/indigo color system.
- **Don't** use pale gray text (`text-slate-400`) that fails WCAG AA contrast on paper or white backgrounds.
