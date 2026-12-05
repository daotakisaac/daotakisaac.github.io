# Flash Tools - DaoTakIsaac - 035.963.7036

A web page for flashing firmware to the **ESP32-S3 Dev (LeHoanBLE Pressure Controller)** board directly from the browser (Web Serial) – no software installation needed. Use Chrome or Edge on a desktop computer.

## How to use
1. **Board**: select *ESP32-S3 Dev (LeHoanBLE Pressure Controller)*.
2. **Port**: click ＋ and choose the COM port.
3. **Firmware file**: choose a `.bin` file from your computer (Arduino IDE: *Sketch → Export Compiled Binary*):
   - `*.ino.bin` (app only): the page also flashes the board's bootloader, partitions and boot_app0, **exactly like the Arduino IDE Upload command**:
     `0x0 bootloader.bin · 0x8000 partitions.bin · 0xE000 boot_app0.bin · 0x10000 app`
   - `*.ino.merged.bin`: flashed as a single file at `0x0`.
4. Click **Upload**. Also available: **Erase Flash**, **Chip Info**, **Output**, **Serial Monitor**.

Before flashing, the page checks that the file is an ESP firmware image, built for ESP32-S3, and that the app fits the 1.9MB app partition (*Minimal SPIFFS*).

## Board configuration (same as Arduino IDE Tools menu)
| Option | Value |
|---|---|
| USB CDC On Boot | Enabled |
| CPU Frequency | 240MHz (WiFi) |
| Core Debug Level | None |
| USB DFU On Boot | Disabled |
| Erase All Flash Before Sketch Upload | Disabled *(adjustable on the page)* |
| Events Run On | Core 1 |
| Flash Mode | DIO 80MHz |
| Flash Size | 4MB (32Mb) |
| JTAG Adapter | Disabled |
| Arduino Runs On | Core 0 |
| USB Firmware MSC On Boot | Disabled |
| Partition Scheme | Minimal SPIFFS (1.9MB APP with OTA/128KB SPIFFS) |
| PSRAM | OPI PSRAM |
| Upload Mode | UART0 / Hardware CDC |
| Upload Speed | 921600 *(adjustable on the page)* |
| USB Mode | Hardware CDC and JTAG |
| Zigbee Mode | Disabled |

Most of these options are **compiled into the firmware**, so select exactly these settings in Arduino IDE when building. Only Upload Speed and Erase All Flash can be changed on the page.

The files in `boards/lehoanble-pressure/` (`bootloader.bin`, `partitions.bin`, `boot_app0.bin`) come from a build with Arduino ESP32 core **3.3.10** using the settings above. If you upgrade the core or change settings, copy these 3 files again from the build folder (`*.ino.bootloader.bin`, `*.ino.partitions.bin`, and `boot_app0.bin` from `Arduino15/packages/esp32/hardware/esp32/<ver>/tools/partitions/`).

## Adding a new board
Add an entry to `boards.json` (copy the existing one and edit `id`, `name`, `folder`, `menu`, `appMaxSize`…) and create a `boards/<id>/` folder containing the 3 support files.

## Publish on GitHub Pages
```powershell
git init
git add .
git commit -m "Flash Tools"
git branch -M main
git remote add origin https://github.com/<user>/flash-tools.git
git push -u origin main
```
Go to **Settings → Pages → Deploy from a branch → `main` / root → Save**. The page will be at `https://<user>.github.io/flash-tools/`.

## Run locally
```powershell
npx http-server -p 8080 -c-1
```
then open `http://localhost:8080`.

## Troubleshooting
- **Cannot open port**: close Arduino IDE / any other Serial Monitor.
- **Cannot connect to the chip**: hold the **BOOT** button, click Upload, release it when "Connecting…" appears. If the S3's native USB port disappears: hold BOOT + press RESET, then select the port again.
