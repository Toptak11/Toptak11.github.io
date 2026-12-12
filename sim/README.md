# Sailing simulator

Tests the coach's AI without going on the water. A simulated sailor in an ILCA (a 3D stick figure seen by
the phone on the mast) hikes, tacks, gybes and rounds marks, and the boat heels and turns so the phone's
motion sensors feel it too. The real app runs on it, with the camera AI swapped for the simulator, and
what the app says is scored against the truth: tacks and gybes found, missed or made up, crossing time,
roll and flatten, hiking angle, boat heel, boat speed (the simulated GPS: speed lost in each tack and how
long it takes to get back to speed), and whether the app knows it's upwind, reaching or downwind.

    npm install playwright
    node sim/run.js upwind          # also: light, downwind, race, trapezoid (upwind, a reach, a run)
    SIM_NOISE=2 node sim/run.js race 777     # twice the AI jitter and missed frames, another random seed
    SIM_PITCH=25 node sim/run.js upwind      # the phone tilted 25° down to look at the sailor
    SIM_CAMERA=user node sim/run.js upwind   # the selfie camera faces the sailor
    SIM_GPS=nospeed node sim/run.js race     # a GPS that gives only positions (also: SIM_GPS=off)
    SIM_WIND=60 node sim/run.js race         # the forecast's wind direction 60° wrong (also: SIM_WIND=off, no forecast)
    SIM_WEAK=port node sim/run.js upwind     # the sailor hikes 10° less on port tack (the results should say so)

- `sailor.js`: the sailor, the boat, the scenarios, and the AI jitter and missed frames
- `fake_bundle.mjs`: stands in for the camera AI and returns the simulated sailor
- `run.js`: starts the app in a browser, plays a scenario, prints the score
- `replay.js`: plays a real session back through the app (see below)

It only checks that the app reads a body and a boat correctly; real sessions on the water are still
needed to tune the numbers (for example what counts as a fast tack).

## Real sessions

After a session on the water, "Save data" on the results screen makes a file (`ilca-data-....json.gz`)
with everything the AI and the phone's motion sensors saw: the 33 body points at every AI check (in the
picture and in 3D), the sensors 60 times a second, the settings, and what the coach said. The phone keeps
it for the last 10 sessions. Played back through a new version of the app, it shows what that version
would have said on the same sailing:

    node sim/replay.js ilca-data-2026-12-12-1530.json.gz
    node sim/replay.js ilca-data-2026-12-12-1530.json.gz --from 600 --to 900     # only minutes 10 to 15

It plays in real time and prints what the coach said on the phone next to what it says now. A whole
session plays back exactly; a part (--from) starts 30 s early to warm up, and can still differ a little
(the app learns the phone's level at the start of a session).
