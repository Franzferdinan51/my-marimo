# Preset reference voices

These are reference WAV clips used by My Marimo's voice cloning (MiniCPM-o 5.5). All are 16 kHz mono PCM16 with loudness normalized, roughly 6–16 seconds each. The server lists them automatically through `GET /api/voices` and resolves them by filename; uploaded custom voices in `data/voices/` take precedence over a preset.

- `marimo-en.wav`, `marimo-zh.wav`: official OpenBMB MiniCPM-o 5.5 reference clips from `openbmb/MiniCPM-o-5_5` (Apache-2.0), resampled to 16 kHz mono.
- `samantha.wav`, `daniel.wav`, `karen.wav`, `moira.wav`, `rishi.wav`, `tessa.wav`, `reed.wav`, `kathy.wav`, `aman.wav`, `flo.wav`, `meijia.wav`, `reed-zh.wav`: reference clips generated locally with macOS system voices reading a short Marimo introduction. They are synthetic reference samples for voice styling, not recordings of real people.

The filenames are stable because `settings.omniVoiceFile` stores the chosen filename. Add a new clip here and list it in `server/src/voices.ts` to ship another preset.
