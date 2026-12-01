# Copy for AI

Paste this into your coding agent.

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
