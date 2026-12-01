# AGENTS.md

Notes for coding agents working in this repo or building the same thing elsewhere.

## What this repo is

A local web app (and a command line) that turns a set of property photos into slow camera moves with tbc/mischief-1 on OpenRouter, shows each clip beside its original, and joins them into a slideshow.

- `src/mischief.ts`: the shared client, copied unchanged from [mischief-template](https://github.com/ZakKrevitt/mischief-template). Change it there first, then copy it here.
- `src/app/clips.ts`: runs a batch of clips with a paid-job ledger, so a rerun never pays twice. Same file as in mischief-motion-ab.
- `src/app/frame.ts`: the 16:9 crop window (`cropBox`) and the padded alternative. `canvas.ts` is the padding, copied from [mischief-store](https://github.com/ZakKrevitt/mischief-store).
- `src/app/moves.ts`: four camera moves and the sentence every prompt ends with.
- `src/app/listing.ts`: one listing folder. `priceListing` and `animateListing` build the same specs, so the price shown is the price of what is sent.
- `src/app/slideshow.ts`: the ffmpeg slideshow. `src/app/server.ts`: the API. `public/`: the page.

## The model, in short

- Every clip needs a start image (`first_frame`) and a prompt. A missing prompt is a free 400.
- Output is 16:9 only: 480p is 832x480, 720p is 1280x720, 16 fps, 3 or 5 seconds (3.06 or 5.06 s of video), no audio, no `last_frame`.
- Non-16:9 input is center-cropped by the model without asking. This kit crops (or pads) before sending, so the user decides.
- The seed is not repeatable, so a clip cannot be remade identically.
- 16 to 27 s per clip. Outputs can be downloaded for 24 hours; the kit saves the MP4 at once.

## Prices (OpenRouter, checked 2026-12-01; check the current ones)

| What | Price |
| --- | --- |
| mischief, 480p | $0.005 per second: $0.015 for 3 s, $0.025 for 5 s |
| mischief, 720p | $0.01 per second: $0.03 for 3 s, $0.05 for 5 s |
| google/gemini-3-pro-image still (optional sample) | about $0.14 each |

A 12-photo listing at the default 5 s 720p is $0.60. Each clip records what it paid (OpenRouter's `usage.cost`, or the table estimate when the response has none) and its wall time; the page and the command line print the run's total.

## Framing (frame.ts)

- `crop`: a 16:9 window from the photo. A photo wider than 16:9 slides left and right (`x`), a taller one up and down (`y`), 0 to 1. Default centred.
- `pad`: the whole photo on 16:9 with a blurred, dimmed copy filling the sides.
- The frame preview (`frames/<p>.jpg`, 480p) is redrawn on every change, for free. The clip's first frame is the same framing at the chosen resolution.
- The page's crop window (`cropRect` in `public/app.js`) mirrors `cropBox`. Change both together.

## Not paying twice (clips.ts)

- Each clip is keyed by a hash of model, prompt, duration, resolution and the start-image bytes. A photo's clip key is `<photo id>-<first 8 of the hash>`, so a new framing or move is a new clip and an old one is kept.
- `jobs.json` in the clips folder gets the job id as soon as the submit is accepted (the first `onUpdate`), before the first poll.
- On a rerun: a saved MP4 is reused, a saved job id is resumed with `resume()`, a failed clip is left alone unless `--retry-failed` is passed.
- Two photos that are byte-identical with the same move and settings are made once.
- `createBatchGuard()` stops new submits on 401, 402 or 403, after 3 server errors in a row, or after 5 submits that may have been billed. At most 3 clips at once. Submits are never retried. Stop on the page aborts new submits; clips already sent finish and are saved.

## The local server

- Listens on 127.0.0.1 only: anyone who can reach it can spend from the key.
- Refuses requests whose Host is not localhost on its port (DNS rebinding), whose Origin is another site, and writes that are not `application/json`.
- Serves only `.jpg`, `.png` and `.mp4` from `listings/`: never `listing.json` or the ledger. Videos support range requests, which Safari needs.
- Uploads are sent as data URLs, up to 200 MB per request. Photos are rotated upright from EXIF and stored as JPEG.

## Rules

- The key comes from `OPENROUTER_API_KEY` in `.env`. Never put it in the page or a file in the repo.
- Prompts describe camera moves only. Do not add prompts that change the property (furniture, sky, season, light that is not there).
- Every clip shown or exported carries "AI camera motion".
- Run `npm test` (offline: mischief is faked, and the ffmpeg tests make their own clips) and `npm run typecheck` before pushing. `npm run check-keys` runs before every push.

## What surprised us

- The "keep the room" sentence lowers the risk of invented detail; it does not remove it. A drift or crane has to show space the photo never had, so it is the likelier place for invented detail. Push in is the default for that reason.
- A 3:2 photo loses about 16% of its height to a 16:9 crop and a 4:3 photo 25%. That is why the crop window is shown before anything is paid.
- With fewer than about 6 clips at 5 s, the slideshow is shorter than 30 s: each clip is used once, never looped or slowed.
