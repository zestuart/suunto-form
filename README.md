# FORM OWS — Suunto → FORM Smart Swim goggles bridge

A SuuntoPlus "device" app that drives the [FORM Smart Swim](https://www.formswim.com/)
goggles' heads-up display from a Suunto watch during **open-water swimming**. It streams
distance, pace, moving time, heart rate and activity state to the goggles over BLE, so the
HUD shows live workout metrics sourced from the watch — the Suunto counterpart to FORM's
Garmin Connect IQ "FORM Data Field".

The watch acts as the BLE central: it connects to the goggles, registers FORM's GPS-watch
custom GATT service and its six characteristics, then pushes a metric frame roughly once per
second for the duration of the swim.

## Status

Verified in open water on a **Suunto Vertical 2**: connect-in-prestart, ~1 Hz streaming of
distance / pace / moving timer / HR, activity-state echo (start / pause / resume / stop) and
graceful disconnect all confirmed on-hardware against the goggle HUD.

## Requirements

- A Suunto watch running a firmware with the SuuntoPlus BLE "device" app runtime
  (developed and verified on **Vertical 2**).
- FORM Smart Swim / Smart Swim 2 goggles.
- The **SuuntoPlus Editor** VS Code extension (`suunto.suuntoplus-editor`) to build and
  deploy the app to the watch over USB.
- Node.js to run the local test harnesses (development only).

## Protocol

Connection filter: FORM manufacturer company ID `0x067D`, i.e. advertising filter
`[255, 125, 6]`.

GATT service `00010003-8589-4d81-9803-a7a8ab3b0c06`, six characteristics:

| Slot | Characteristic | UUID (16-bit form) | Direction | Payload |
| ---- | -------------- | ------------------ | --------- | ------- |
| 0 | Activity State     | `00012004` | write         | `UINT8` state + `UINT32` latched timer |
| 1 | GPS State          | `00012005` | write         | `UINT8` |
| 2 | Requested Metrics  | `00012006` | read + notify | goggle → watch key list, zero-padded |
| 3 | Watch Metrics      | `00012007` | write         | TLV stream, ≤ 20 bytes per write |
| 4 | Activity Timer Time| `00012008` | write         | `UINT32` milliseconds |
| 5 | Measurement System | `00012009` | write         | `UINT8` |

Key facts established from on-wire testing on this path:

- **Endianness.** Every `UINT32` field on this Suunto→goggle path is read **little-endian**.
  This differs from Garmin's FORM Data Field, whose number encoder defaults to big-endian; on
  our path, big-endian packing rendered the timer as `byteswap32(value)/1000` garbage (e.g. a
  5000 ms moving time displayed as `634:09:06`). Packing little-endian produces correct HUD
  values. The single leading state byte parses correctly regardless of order, which is why
  activity-state control worked before the timer did.
- **Distance** (`0x0a`) is centimetres (metres × 100).
- **Pace** (`0x24`) is `100000 / speed_mps` = milliseconds per 100 m, computed here over a
  15 s window. `0x28` is a 60 s average in Garmin, approximated with the same window.
- **Moving timer** (`0x2008` and Watch-Metrics key `0x0b`) is the watch's activity Duration in
  ms, which already excludes paused time; it is held across a pause rather than delta-accumulated.
- **Activity State** (`00012004`) `UINT32` is `timerTime` latched at the last state transition —
  a snapshot re-sent verbatim every tick, frozen during pause, and `0` on the explicit stop —
  not a live value. State mapping: active = 2, paused = 3, stopped = 5.
- **Requested Metrics** (`00012006`) is a metric-key list zero-padded to a fixed buffer
  (e.g. `24 00 … 00` = pace only). `0x00` is an empty slot, not a key, and is skipped.
- **BLE write throttle.** The watch BLE op queue is small; issuing many `writeChar` calls in a
  single evaluate tick throws `Duktape BLE API 9` and the firmware disables the app. Writes are
  therefore queued with **one write in flight**, drained one per write-done event (104).

## Build and deploy

1. Open this folder in VS Code with the **SuuntoPlus Editor** extension installed.
2. Build: `SuuntoPlus: Build SuuntoPlus App`.
3. Connect the watch over USB (`/dev/cu.usbmodem*`) and run `Deploy to Watch`.
4. On the watch, start an **Open Water Swimming** activity; the app appears in the SuuntoPlus
   menu and connects to the goggles in the pre-start screen.

While developing, disable Suunto mobile-app sync / SuuntoLink — they can remove an unsigned
custom app from the watch mid-session. On-device `systemEvent` diagnostics (enable with
`DEBUG = 1` in `main.js`) appear in the "Suunto Watch" Explorer view → system events.

## Testing

```sh
./build.sh      # runs both harnesses
# or individually:
node validate.js   # manifest caps, ext syntax, UUID round-trip
node test.js       # drives the full BLE lifecycle and asserts wire bytes (43 checks)
```

`test.js` loads the real `main.js` and `ext*.js` under a mocked `appConn` runtime and drives
the connect → register → notify → setup → ready lifecycle, asserting the exact bytes written to
each characteristic.

## Files

| File | Purpose |
| ---- | ------- |
| `manifest.json` | App manifest — `activities:[83]` (OWS), inputs, template |
| `main.js` | State machine, per-tick metric writer, BLE event handler |
| `ext1.js` | Connect (manufacturer filter) |
| `ext2.js`–`ext7.js` | `regUuid` for characteristic slots 0–5 (little-endian UUID arrays) |
| `t.html` | On-watch UI template (title, link state, duration) |
| `test.js`, `validate.js` | Local test harnesses |
| `build.sh` | Runs validation + unit test |

## Not yet sourced

The goggle only requests the metrics its layout displays; keys the watch cannot source are
sent as `0`: calories (`0x04`), HR zone (`0x19` / `0x1a`), average HR (`0x1d`) and average
distance (`0x23`). Serial-number targeting is not implemented — the app connects to the first
FORM device it sees.

## Licence

MIT — see [LICENSE](LICENSE).

Not affiliated with or endorsed by Suunto or FORM. "Suunto" and "FORM" are trademarks of their
respective owners.
