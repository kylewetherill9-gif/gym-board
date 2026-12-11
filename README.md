# Gym Board

Kyle's 3-day workout rotation (A Upper, B Lower + Core, C Full Body) as a
home-screen web app. Built the same way as Kitchen Board: static files, two
Netlify Functions, Netlify Blobs storage, no build step.

## What it does (Phase 1)

- Opens on the next workout in the A -> B -> C rotation (or pick one by hand)
- Tap-to-log sets: weight box, rep +/-, check to log, tap again to undo
- Rest timer after each set (beeps; supersets skip straight to the partner exercise)
- Add-weight cue: every set at the top of the range last time -> +5 lb today
- Works offline in the gym; sets sync when signal comes back, and two devices
  never overwrite each other (revision check + merge by set id)
- 4-digit PIN, entered once per phone; 5 wrong tries lock logins for 15 min

## Files

    public/index.html     page shell
    public/app.js         views, logging, rest timer, sync
    public/program.js     the program, generated from the Workout Program Sheet
    public/styles.css     KMW colorway, sized for phones
    public/sw.js          offline shell
    netlify/functions/auth.mjs    /api/auth: PIN setup and login
    netlify/functions/state.mjs   /api/state: the board, PIN token required
    src/store.mjs         Netlify Blobs, or a local folder for tests
    src/auth-lib.mjs      PIN hashing, tokens, lockout
    scripts/build-program.py      rebuilds public/program.js
    tests/                API tests (npm test) and a phone-size browser walkthrough

## Forgot the PIN

Change `PIN_RESET` in `src/auth-lib.mjs` to any new value and push (or set the
Netlify env var `GB_PIN_RESET` and redeploy). The next visit asks for a new
PIN; every phone has to enter it again. Workouts are untouched.

## Change the program

Edit ROWS in `scripts/build-program.py`, run `npm run program`, deploy.
Already-logged workouts keep the program stored on the server; a new program
only applies to a fresh board.
