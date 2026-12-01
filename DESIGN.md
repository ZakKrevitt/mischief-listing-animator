# Design

One page in `public/`, no build step.

## Direction

A surveyor's sheet: pale stone ground, green-black ink, verdigris for the one filled button and the crop window. Intensity: restrained. The property photos are the loud thing; the chrome stays out of their way. System UI sans in two weights, tabular figures for every price and count, 3 px corners, no italic.

## Tokens

| Token | Value | Use |
| --- | --- | --- |
| `--ground` / `--sheet` | #eef1ee / #ffffff | page / panel and inputs |
| `--well` | #dde3de | media placeholder, code |
| `--line` | #c7d0c9 | rules between rows, borders |
| `--ink` / `--ink-2` | #1d2621 / #4e5a53 | text and the selected segment / secondary text |
| `--verdigris` | #2c6f61 | the one filled button, the crop window, focus |
| `--error` | #a3271c | error text only |

## Screens

### Start (`/`)

- Visitor mode: Operate.
- Goal: get a listing's photos in.
- Primary action: "Add N photos", full width under the form.
- Order: what it does (one line), photos, listing name, the button. Earlier listings sit to the right (below on phones).
- States: empty (no photos chosen: "Choose at least one photo" on submit), wrong files (names the problem), preparing (button says "Preparing N photos"), error (the server's message, form kept).

### A listing (`/?l=<id>`)

- Visitor mode: Operate.
- Goal: animate the photos, check each clip against its photo, export the slideshow.
- Primary action: "Animate N photos, about $X", at the foot of the settings panel, with the price line above it. It says what will be paid before it is pressed, and counts only clips that do not exist yet.
- Order per photo: the original with its crop window, then framing (Crop or Whole photo) and move; beside it, the frame the clip starts on, replaced by the clip when it exists.
- Panel order: move for every photo, length, quality, price and Animate, then Export slideshow.
- States: no key (a notice at the top; Animate disabled with the reason), ready (frame preview, "Not animated yet"), waiting and making (per photo, dimmed frame), done (clip, "AI camera motion" label, move, cost and wall time), failed or not made (the error, in red), out of date (the clip stays, with the reason), all made (Animate disabled: "All clips are made"), running (Stop new clips, live count, controls locked), unknown listing (an error page with a link back).
- Phones: one column; photo above its clip; the price and Animate stay fixed at the bottom of the screen.

## Detector notes

`impeccable detect` reports two advisories that are deliberate: the segmented control's options are flush with its border (each option carries its own padding), and the clip frame's media fills it edge to edge (the label inside is inset 10 px).
