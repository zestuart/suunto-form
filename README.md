# FORM OWS — Suunto → FORM Smart Swim goggles bridge

A SuuntoPlus `device` app that sends open-water activity data from a Suunto watch to the
[FORM Smart Swim](https://www.formswim.com/) goggles HUD over BLE.

The watch acts as the BLE central. It selects one configured pair of goggles, registers the
FORM GPS-watch GATT service, reads the Requested Metrics list, and sends supported activity data.

## Evidence status

- Historical Vertical 2 evidence from 2026-11-10 verified serial selection, connection, six
  registrations, notification setup, Requested Metrics, exercise start, and continuous writes for
  earlier source.
- The current lifecycle source passes 28 static checks and 287 mocked-runtime assertions.
- SuuntoPlus Editor 1.45.0 validates, minifies, and builds the current source for display `q`.
- The current lifecycle candidate has not run on a watch.
- Start priority, reconnect recovery, failed-control retry, outdoor distance, pace, GPS, pause,
  resume, and stop remain hardware gates for this version.

Do not treat an Editor build, simulator result, or host test as watch acceptance.

## Requirements

- A Suunto watch with the SuuntoPlus BLE `device` runtime. Development targets Vertical 2.
- FORM Smart Swim or Smart Swim 2 goggles.
- SuuntoPlus Editor to build and deploy the app.
- Node.js for local validation and mocked-runtime tests.

## Serial-targeted connection

The app requires the FORM goggles serial number through the `serialNumber` setting.

- Copy the value exactly as shown in the FORM app.
- The runtime preserves case and UTF-8 bytes.
- The accepted size is 1–13 UTF-8 bytes.
- Missing, empty, unreadable, or longer values fail before any BLE call.
- A setting change takes effect after synchronisation and Zapp reselection.

The shipping `data.json` contains an empty value. The repository contains no private serial.

The BLE manufacturer-data filter is:

```text
[0xFF, 0x7D, 0x06] + UTF-8 serial bytes
```

Suunto documents byte search within Manufacturer Specific Data. It does not document
Garmin-equivalent exact-field equality or multi-advertiser arbitration.

## GATT protocol

Service: `00010003-8589-4d81-9803-a7a8ab3b0c06`.

| Slot | Characteristic | UUID | Direction | Payload |
|---:|---|---|---|---|
| 0 | Activity State | `00012004` | watch → goggles | `UINT8` state + little-endian `UINT32` transition time |
| 1 | GPS State | `00012005` | watch → goggles | `UINT8` |
| 2 | Requested Metrics | `00012006` | goggles → watch | read and notification key list |
| 3 | Watch Metrics | `00012007` | watch → goggles | complete key/value entries, maximum 20 bytes per write |
| 4 | Activity Timer Time | `00012008` | watch → goggles | little-endian `UINT32` milliseconds |
| 5 | Measurement System | `00012009` | watch → goggles | `UINT8` |

All observed `UINT32` values on this path use little-endian byte order.

Supported Watch Metrics keys:

| Key | Value |
|---:|---|
| `0x0A` | Distance in centimetres |
| `0x0B` | Moving duration in milliseconds |
| `0x18` | Heart rate |
| `0x24` | Pace from up to 15 seconds of active history |
| `0x28` | Recursive average pace with divisor `min(sampleCount, 60)` |
| `0x2B` | Average pace from distance and moving duration |

A successful Requested Metrics read or notification replaces the complete key list. An empty or
all-zero list is ready but sends no Watch Metrics. A failed refresh retains the prior list. The app
uses no default keys and no timed read retry.

## Lifecycle

- Event `101` waits for platform automatic reconnect and never calls `appConn.connect()`.
- Event `112`, or a synchronous connection exception, permits one explicit retry after 2, 4, 8,
  and then 16 `evaluate()` cycles.
- Ten connection failures clear profile progress and start a new retry epoch.
- Registration and notification failures retry the same operation after 2, 4, and 8 cycles.
- Each explicit connection has a generation-bound event handler. Obsolete callbacks are ignored.
- Start, Pause, and Resume use one priority Activity State slot.
- Start sends `[2,0,0,0,0]` before queued telemetry on the next `evaluate()`.
- Failed control or stream writes remain dirty. A newer control transition supersedes an older
  failed control frame.
- BLE callbacks record completion only. `evaluate()` starts retries and queue continuations.
- The direct best-effort stop frame remains `[5,0,0,0,0]`.

## Build and test

```sh
./build.sh
```

This command runs:

```sh
node validate.js
node test.js
```

Current result: 28 static checks and 287 mocked-runtime assertions pass.

Build the deployable `.dev` package with SuuntoPlus Editor. The repository does not track generated
packages. Before a hardware test, inspect the exact package, record its SHA-256, and confirm that
`data.jsn` remains empty.

## Hardware test boundary

Use one bounded diagnostic build before an outdoor-pool test. Capture:

- connection generations and events `100`–`112`;
- the first Start Activity State write;
- proof that event `101` causes no explicit connection call;
- proof that event `112` causes one delayed explicit connection call;
- failed-control retry and reconnect setup order.

The outdoor-pool gate then compares watch and goggles for GPS, distance, pace, timer, pause, resume,
stop, Requested Metrics, and HUD behaviour.

## Files

| File | Purpose |
|---|---|
| `manifest.json` | Device-app identity, activity inputs, outputs, setting, and display targets |
| `data.json` | Empty shipping serial setting |
| `main.js` | Lifecycle, BLE transport, packet construction, and pace logic |
| `ext1.js` | Connection call with the supplied manufacturer-data filter |
| `ext2.js`–`ext7.js` | Little-endian UUID registration for slots 0–5 |
| `t.html` | Watch UI |
| `test.js` | Mocked-runtime regression suite with a synthetic serial fixture |
| `validate.js` | Manifest, extension, filter, and UUID checks |
| `build.sh` | Local validation entry point |

## Licence

MIT — see [LICENSE](LICENSE).

Not affiliated with or endorsed by Suunto or FORM. “Suunto” and “FORM” are trademarks of their
respective owners.
