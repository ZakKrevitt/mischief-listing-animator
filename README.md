# mischief-listing-animator

Property photos to slow camera moves, so a listing gallery feels like a walkthrough. Each photo becomes a 5 second push in, drift or crane made with [tbc/mischief-1](https://openrouter.ai/tbc/mischief-1) on OpenRouter, shown beside the original and labelled "AI camera motion". Then one click joins them into a slideshow of up to 30 s. Twelve photos cost 60 cents.

| The photo (4:3) | AI camera motion: slow push in on the 16:9 crop |
| --- | --- |
| ![A made-up stone reading room](docs/photo.jpg) | ![The same room with a slow push in](docs/push-in.gif) |

## Copy for AI

```text
Build a listing animator in this project using tbc/mischief-1 on OpenRouter: the user uploads
a set of property photos, each becomes a slow camera move, the app shows each clip beside its
original photo, and exports one slideshow MP4 of up to 30 s with crossfades.
Use https://github.com/ZakKrevitt/mischief-listing-animator as the reference implementation,
especially src/mischief.ts (copy it in as-is), src/app/clips.ts (the paid-job ledger),
src/app/frame.ts (crop or pad to 16:9), src/app/moves.ts, src/app/slideshow.ts and AGENTS.md.
Prompts: camera moves only, never changes to the property. Offer a short list (slow push in,
drift left, drift right, gentle crane up) and end every prompt with: "the room and everything
in it stay exactly the same; only the camera moves; no new objects".
Framing: interior photos are usually 4:3 or 3:2 and mischief center-crops anything that is not
16:9. Show the user the 16:9 crop window on each photo before anything is paid, let them drag
it, or offer the whole photo with blurred sides instead. The framed image is the first frame.
Label every clip "AI camera motion" and keep the original photo beside it. Mark a clip as out
of date when its photo's framing or move changed since it was made.
Default 5 s at 720p. Show the price before the Animate button is pressed, leaving out clips
that already exist. Run at most 3 clips at once, stop the batch when createBatchGuard says so,
save each job id as soon as the submit is accepted, and key clips by a hash of their inputs so
a rerun resumes or reuses instead of paying again.
mischief limits: image to video only, every clip needs a start image AND a prompt. 16:9 only,
3 or 5 s, 480p (832x480) or 720p (1280x720), 16 fps, no audio, seed not repeatable.
The API is async: POST /api/v1/videos, poll the polling_url until completed, then download
/api/v1/videos/{id}/content?index=0 within 24 hours and keep your own copy. Read the key from
OPENROUTER_API_KEY in .env and never hardcode it. Show the cost and wall time of every clip and
the total. Never retry a submit automatically: each submit is a paid generation.
```

## Quickstart

Needs Node 20.12 or newer, and ffmpeg for the slideshow (the clips work without it).

```bash
git clone https://github.com/ZakKrevitt/mischief-listing-animator && cd mischief-listing-animator
npm install
cp .env.example .env          # then paste your key from openrouter.ai/settings/keys
npm run dev                   # http://localhost:5175
```

1. Choose your photos (up to 24) and name the listing. Nothing is paid yet.
2. Each photo shows its 16:9 crop window. Drag it, or use the arrow keys, so the part of the room that matters stays in. Or pick **Whole photo** to keep everything, with blurred sides.
3. Pick a camera move per photo, or one for all.
4. The button says what it costs: **Animate 12 photos, about $0.60**. Press it. Clips arrive beside their photos in a minute or two. You can leave the page; the run carries on.
5. Look at every clip next to its photo. Then **Export slideshow**.

Changing a photo's framing or move marks its clip as out of date, and the price shows only what would be new. Going back to an earlier framing reuses the earlier clip for free.

No photos to try? `npm run make-still` makes the sample, a made-up stone reading room (about $0.14), at `samples/stone-house/reading-room.png`, with its prompt and cost in `reading-room.png.json`.

## From the command line

```bash
npm run test-run -- samples/stone-house/ --dry-run                  # frames and price only, free, no key
npm run test-run -- samples/stone-house/                            # slow push in, 5 s at 720p
npm run test-run -- a.jpg b.jpg --move drift-left --duration 3 --resolution 480p
npm run test-run -- photos/ --frame pad                             # whole photo, blurred sides
npm run test-run -- photos/ --retry-failed                          # pay again only for clips that failed
```

Moves: `push-in`, `drift-left`, `drift-right`, `crane-up` (prompts in `src/app/moves.ts`). It writes `listings/<name>/` with the frames, the clips, `listing.json` (each clip's move, framing, cost and wall time) and `slideshow.mp4`. Run the same command again and it reuses every finished clip and resumes any job that was submitted but not saved, so it never pays twice.

## What it costs

| Listing | Cost |
| --- | --- |
| 12 photos, 5 s at 720p (the default) | $0.60 |
| 12 photos, 3 s at 480p | $0.18 |
| 24 photos, 5 s at 720p | $1.20 |
| One photo again with a new framing | $0.05 |

The page and the command line print what each clip cost and how long it took, and the total. The slideshow is made locally with ffmpeg and costs nothing.

## The slideshow

Every clip with a crossfade of half a second, scaled to 1280x720, with "AI camera motion" in the corner. Each clip gets an equal share of 30 s, up to its own length; with few clips the slideshow is shorter than 30 s, and above 19 clips the rest are left out (the page says how many).

## Watch out

- A video model can invent detail: a wider room, a window that is not there, a lamp that moved. Look at every clip beside its photo before it goes on a listing. Misleading listing media can break advertising rules where you sell.
- Keep the "AI camera motion" label on anything you publish.
- Use only photos you have the rights to.

## Layout

```text
src/mischief.ts        the shared client (copied unchanged from mischief-template)
src/app/clips.ts       runs clips with the paid-job ledger: resume, reuse, batch guard
src/app/frame.ts       a 16:9 crop window you can move, or the whole photo padded
src/app/canvas.ts      the padding (from mischief-store)
src/app/moves.ts       the camera-move prompts
src/app/listing.ts     a listing folder: photos, framings, moves, clips, price, animate
src/app/slideshow.ts   the crossfade slideshow with ffmpeg
src/app/stills.ts      the optional sample photo
src/app/server.ts      the local web app's API
public/                the page, no build step
scripts/               test-run, make-still, check-keys
test/                  offline tests: mischief is faked
AGENTS.md              API facts, prices and rules for coding agents
PROMPT.md              the Copy for AI prompt
DESIGN.md              the page's direction and states
```

`npm test` runs offline (nothing is fetched or billed). `npm run typecheck` checks types. `npm run check-keys` looks for API keys and runs before every push.

## License

MIT
