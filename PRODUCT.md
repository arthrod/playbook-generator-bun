# Product

<!-- impeccable:product-schema 1 -->

## Register

product

## Platform

web

## Users

Primary audience: interviewers for a legal tech position, opening the public demo at playbooks.arthur.law to judge the person who built it. They are a mixed panel (practicing or former attorneys, legal operations leads, product and engineering interviewers) arriving cold from a link, without an account, usually on a laptop between other meetings and sometimes on a phone. They give the demo a few minutes. In that time they need to understand what it does, reach a real result without setup, and see evidence of legal judgment and engineering care: the source clause, the model's proposed position, the decision left to an attorney, and the exact prompt and reply behind any AI output. They may bring their own OpenRouter key, but the demo must not depend on it. (Set by the project owner on 2026-12-01; panel composition and devices are inferred from that brief, not interviewed.)

The users the product is built for, and the ones an interviewer imagines while judging it: in-house legal counsel, commercial attorneys, and contract managers reviewing third-party agreements or codifying house negotiating positions across varied deal types (NDAs, SaaS, loans, leases, employment, M&A, DPAs, consulting, and supply agreements). They work at desktops under bright office light, scanning dense contract text and redlines under deadline pressure.

## Product Purpose

Turn any pasted or uploaded agreement into a structured, ACC-style negotiating playbook and process incoming DOCX or PDF agreements into deliverable-ready redlines with an Attorney Skim View. Success means an attorney can build defensible clause positions, upload a counterparty draft, verify every redline section-by-section with internal notes separated from external DOCX comments, and ship the redlined document with confidence.

## Capabilities

- Playbook Builder: agreement in, ACC-style negotiating positions out, confirmed before saving.
- Process & Redline: DOCX/PDF upload, auto-classification against the playbook catalog, chunked review, redlined DOCX with internal notes kept out of counterparty comments.
- Public demo: Demo Hub entry, bring-your-own OpenRouter key per browser session, reviews private to the visitor's browser, an admin token for full access.
- Obfuscation Stress-Test Lab: view-only adversarial clauses showing where search, models and exact-anchor redlining get fooled.
- Live model transcript: every model call's full prompt and reply, recorded in the visitor's session log, visible as it happens and downloadable.

## Positioning

A disciplined legal drafting workbench that separates internal attorney analysis from counterparty-ready redlines—never a generic chatbot, always structured positions and clean deliverables.

## Brand Personality

Editorial, authoritative, restrained. The interface feels like a crisp printed legal brief marked with a yellow highlighter—direct, legible, zero ornament, built to disappear into the work of reading and redlining contracts.

## Anti-references

No detestable blue, indigo, violet, or sky gradients; no generic SaaS rounded cards (`rounded-xl`, `rounded-lg`) with soft drop shadows; no pastel pill-badge clutter; no detached dashboard themes that diverge from the intake editorial tokens; no chat-bubble UI or decorative glassmorphism.

## Design Principles

- One unified editorial system across every surface: intake builder, processing & redline dashboard, playbook library, and counterparty review share the exact same paper, ink, mono, and highlighter tokens.
- Structure over prose: every screen presents scannable sections, explicit risk/outcome states, and clear separation between internal attorney notes and deliverable counterparty comments.
- Earned familiarity and zero noise: flat surfaces, 1px ink borders, square geometry, and high-contrast type keep visual attention on contract language rather than UI chrome.
- Human confirmation before commitment: nothing is silently saved or sent; every workflow exposes clear status, provenance, and recovery paths.
- Show the machine's work: the exact prompt and the exact reply behind any AI output are one click away, never summarized or hidden.

## Accessibility & Inclusion

Target WCAG 2.1 AA across all views: minimum 4.5:1 body text contrast (using `#0A0A0A` ink and `#6B6B6B` muted labels on `#FAFAF8`/`#FFFFFF`), visible keyboard focus indicators (`2px solid #0A0A0A` or `4px 4px 0 #FFD400`), semantic landmarks and headings, status announcements (`aria-live`), and full `prefers-reduced-motion: reduce` support.
