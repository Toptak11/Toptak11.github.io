# Sailing simulator

Tests the coach's AI without going on the water. A simulated sailor in an ILCA (a 3D stick figure seen by
the phone on the mast) hikes, tacks, gybes and rounds marks, and the boat heels and turns so the phone's
motion sensors feel it too. The real app runs on it, with the camera AI swapped for the simulator, and
what the app says is scored against the truth: tacks and gybes found, missed or made up, crossing time,
roll and flatten, hiking angle and boat heel.

    npm install playwright
    node sim/run.js upwind          # also: light, downwind, race
    SIM_NOISE=2 node sim/run.js race 777     # twice the AI jitter and missed frames, another random seed

- `sailor.js`: the sailor, the boat, the scenarios, and the AI jitter and missed frames
- `fake_bundle.mjs`: stands in for the camera AI and returns the simulated sailor
- `run.js`: starts the app in a browser, plays a scenario, prints the score

It only checks that the app reads a body and a boat correctly; real sessions on the water are still
needed to tune the numbers (for example what counts as a fast tack).
