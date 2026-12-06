# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users and purpose

Umeda is its owner's personal work, reading and knowledge terminal. Desktop uses
Electron and React; the shared rich-content UI also runs in the mobile WebView.
The authoritative product record is
[`umeda-product-direction.md`](../../docs/product-rules/umeda-product-direction.md).

## Confirmed workbench brief

The owner requested the original KOS Obsidian dashboard as a built-in Umeda
workbench, and confirmed on 2026-12-05 that it must consume the **current Umeda
data system**, not restore the old knowledge-processing pipeline.
Preserve the ten-card composition and layout interactions. Keep existing work
management, cards, whiteboards and readers available.

## Constraints

Work management and the library retain their respective authoritative services.
Opening the workbench does not start an Agent or inject business data into model
context. Do not migrate or rewrite the old Vault. Missing scheduling, goal-period
and historical-activity fields must remain visibly unknown. Use existing theme
tokens in both modes; do not introduce a second theme or synchronization engine.

## Evidence on hand

The original implementation and screenshots were inspected in kos-framework.
Reusable layout geometry already lives in `packages/kos-workbench/src/core/`;
source attribution is maintained in that package's `UPSTREAM.md`.
