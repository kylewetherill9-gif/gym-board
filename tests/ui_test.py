# Phone-size walkthrough of Gym Board against the local dev server.
# Run: GB_LOCAL_STORE=$(mktemp -d) node scripts/dev-server.mjs &  then  python3 tests/ui_test.py
import json, os, sys, urllib.request
from playwright.sync_api import sync_playwright, expect

BASE = os.environ.get("GB_URL", "http://localhost:8788")
OUT = "tests/out"
os.makedirs(OUT, exist_ok=True)
results = []

def check(name, cond, evidence=""):
    results.append((name, bool(cond), evidence))
    print(("PASS " if cond else "FAIL ") + name + (" | " + evidence if evidence else ""))

def api_state(token):
    req = urllib.request.Request(BASE + "/api/state", headers={"authorization": "Bearer " + token})
    return json.loads(urllib.request.urlopen(req).read())

def api_put(token, rev, state):
    req = urllib.request.Request(BASE + "/api/state", method="PUT",
        data=json.dumps({"rev": rev, "state": state}).encode(),
        headers={"authorization": "Bearer " + token, "content-type": "application/json"})
    return json.loads(urllib.request.urlopen(req).read())

with sync_playwright() as p:
    b = p.chromium.launch()
    ctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True)
    pg = ctx.new_page()
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.route("https://fonts.googleapis.com/**", lambda r: r.abort())
    pg.goto(BASE)

    # 1. PIN setup
    expect(pg.locator(".pin h1")).to_have_text("Set a 4-digit PIN")
    pg.screenshot(path=f"{OUT}/1-pin.png")
    for k in "2468":
        pg.click(f'[data-key="{k}"]')
    expect(pg.locator(".pin h1")).to_have_text("Enter it again")
    for k in "2468":
        pg.click(f'[data-key="{k}"]')
    expect(pg.locator(".hero h1")).to_contain_text("Workout A")
    token = pg.evaluate("localStorage.getItem('gb.token')")
    check("PIN setup unlocks the app", token and len(token) == 64, "token stored, 64 hex chars")

    # 2. Today view
    hero = pg.locator(".hero").inner_text()
    check("Today opens on Workout A as next in rotation", "next in your rotation" in hero.lower() and "Workout A" in hero, hero.replace("\n", " / ")[:90])
    cards = pg.locator(".card.ex").count()
    check("Workout A shows all 8 exercises", cards == 8, f"{cards} exercise cards")
    chest = pg.locator("#ex-machine-chest-press-neutral-grip")
    cue = chest.locator(".cue").inner_text()
    w1 = chest.locator('.setrow[data-n="1"] input').input_value()
    check("Chest press starts at the trainer weight", w1 == "100" and "100 lb" in cue, f"weight box {w1}; cue: {cue}")
    pg.screenshot(path=f"{OUT}/2-today.png", full_page=False)

    # 3. Log a set -> rest timer
    chest.locator('.setrow[data-n="1"] [data-act="log"]').click()
    expect(chest.locator('.setrow[data-n="1"]')).to_have_class("setrow done")
    rest = pg.locator("#restbar")
    check("Logging a set starts the rest timer", rest.is_visible() and "set 2 of 3" in pg.locator("#restlabel").inner_text(),
          pg.locator("#restlabel").inner_text() + " " + pg.locator("#resttime").inner_text())
    pg.screenshot(path=f"{OUT}/3-rest.png")
    pg.click("#restskip")
    check("Skip hides the rest timer", not rest.is_visible())

    # 4. Finish sets 2-3 with 10 reps at 100, then confirm the server has them
    chest.locator('.setrow[data-n="2"] [data-act="log"]').click()
    chest.locator('.setrow[data-n="3"] [data-act="log"]').click()
    pg.click("#restskip")
    pg.wait_for_timeout(1500)
    st = api_state(token)
    sets = [s for s in st["state"]["sets"].values() if not s.get("deleted")]
    check("3 sets saved to the server", len(sets) == 3 and all(s["weight"] == 100 and s["reps"] == 10 for s in sets),
          f"rev {st['rev']}, {len(sets)} sets: " + ", ".join(f"{s['weight']}x{s['reps']}" for s in sets))

    # 5. Superset: curl -> no timer, toast points to pushdown
    curl = pg.locator("#ex-biceps-curl-machine")
    curl.locator('.setrow[data-n="1"] [data-act="log"]').click()
    toast = pg.locator("#toast").inner_text()
    check("Superset sends you to the pushdown with no rest", "Rope triceps pushdown" in toast and not rest.is_visible(), toast)

    # 6. Undo a set
    curl.locator('.setrow[data-n="1"] [data-act="log"]').click()
    check("Tapping a logged set removes it", "done" not in (curl.locator('.setrow[data-n="1"]').get_attribute("class") or ""))

    # 7. Offline logging, then sync on reconnect
    ctx.set_offline(True)
    pg.evaluate("window.dispatchEvent(new Event('offline'))")
    row = pg.locator('#ex-lat-pulldown-close-neutral-grip .setrow[data-n="1"]')
    row.locator('[data-act="plus"]').click()
    row.locator('[data-act="log"]').click()
    pg.wait_for_timeout(1200)
    off_status = pg.locator("#statusText").inner_text()
    check("Offline set is kept on the phone", "offline" in off_status.lower(), off_status)
    pg.click("#restskip")
    ctx.set_offline(False)
    pg.evaluate("window.dispatchEvent(new Event('online'))")
    pg.wait_for_timeout(1500)
    st = api_state(token)
    lat = [s for s in st["state"]["sets"].values() if s["ex"] == "lat-pulldown-close-neutral-grip" and not s.get("deleted")]
    check("Offline set reaches the server after reconnect", len(lat) == 1 and lat[0]["reps"] == 13 and lat[0]["weight"] == 100,
          f"status '{pg.locator('#statusText').inner_text()}', server has {lat[0]['weight']}x{lat[0]['reps']}" if lat else "missing")

    # 8. Another device saves first -> merge, nothing lost
    other = st["state"]
    other["sets"]["fromOtherPhone"] = {"id": "fromOtherPhone", "session": list(other["sessions"])[0], "ex": "cable-lateral-raise", "n": 1, "weight": 15, "reps": 14, "at": 1, "u": 1}
    api_put(token, st["rev"], other)
    inc = pg.locator('#ex-incline-machine-press-neutral-grip .setrow[data-n="1"]')
    inc.locator("input").fill("70")
    inc.locator("input").dispatch_event("input")
    inc.locator('[data-act="log"]').click()
    pg.click("#restskip")
    pg.wait_for_timeout(2000)
    st = api_state(token)
    keys = {s["ex"] for s in st["state"]["sets"].values() if not s.get("deleted")}
    check("Two-device conflict merges both sets", {"cable-lateral-raise", "incline-machine-press-neutral-grip"} <= keys,
          f"server rev {st['rev']}, exercises with sets: {len(keys)}")

    # 9. Finish -> rotation moves to B; history shows it
    pg.once("dialog", lambda d: d.accept())
    pg.click('[data-act="finish"]')
    expect(pg.locator(".hero h1")).to_contain_text("Workout B")
    check("Finishing A makes B next", "Workout B" in pg.locator(".hero h1").inner_text(), pg.locator(".hero h1").inner_text())
    pg.click('[data-go="history"]')
    pg.click('[data-act="hist"]')
    hist = pg.locator(".card.hist").first.inner_text()
    check("History lists the finished workout and its sets", "Workout A" in hist and "100×10" in hist, hist.replace("\n", " / ")[:120])
    pg.screenshot(path=f"{OUT}/4-history.png")

    # 10. Add-weight cue next time A comes round
    pg.click('[data-go="today"]')
    pg.click('[data-pick="A"]')
    cue = pg.locator("#ex-machine-chest-press-neutral-grip .cue").inner_text()
    w1 = pg.locator('#ex-machine-chest-press-neutral-grip .setrow[data-n="1"] input').input_value()
    check("All sets at the top of the range -> add weight next time", "Try 105 lb" in cue and w1 == "105", f"cue: {cue}; box {w1}")
    lat_cue = pg.locator("#ex-lat-pulldown-close-neutral-grip .cue").inner_text()
    check("Short of the top -> same weight", "Same weight" in lat_cue, lat_cue)
    pg.screenshot(path=f"{OUT}/5-next-time.png")

    # 11. Reload: token and data persist, no PIN prompt
    pg.reload()
    expect(pg.locator(".hero h1")).to_be_visible()
    check("Reload keeps you unlocked", pg.locator(".pin").count() == 0)

    # 12. Program + rules tabs render; other pages
    pg.click('[data-go="program"]')
    rows = pg.locator(".prog tbody tr").count()
    check("Program tab lists all 24 exercises", rows == 24, f"{rows} rows")
    pg.screenshot(path=f"{OUT}/6-program.png")
    pg.click('[data-go="rules"]')
    check("Rules tab shows the injury limits", "Right shoulder" in pg.locator("main").inner_text())

    # 13. Wrong PIN on a fresh phone
    pg2 = b.new_context(viewport={"width": 390, "height": 844}, is_mobile=True).new_page()
    pg2.route("https://fonts.googleapis.com/**", lambda r: r.abort())
    pg2.goto(BASE)
    expect(pg2.locator(".pin h1")).to_have_text("Enter your PIN")
    for k in "1111":
        pg2.click(f'[data-key="{k}"]')
    expect(pg2.locator("#pinmsg")).to_contain_text("Wrong PIN")
    check("New phone must enter the PIN; wrong PIN is refused", True, pg2.locator("#pinmsg").inner_text())

    check("No JavaScript errors", not errors, "; ".join(errors)[:200])
    b.close()

fails = [r for r in results if not r[1]]
print(f"\n{len(results) - len(fails)}/{len(results)} passed")
sys.exit(1 if fails else 0)
