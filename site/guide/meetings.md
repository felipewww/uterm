# Meetings

Record a meeting from any app, mark the moments that matter, and go through it afterwards.
**Meetings stay on this computer**: they never go to the cloud, only the ones you mark go to a shared folder.

<Shot name="meetings.png" alt="Reviewing a meeting: both audio tracks, marked moments and the transcript with names" caption="After the meeting: your voice and the others on one time line, what you marked, and who said what." />

::: warning Ask first
Recording other people may need their consent, and your company may forbid it. uTerm shows no one else that it is recording.
:::

## Record

**Meetings** on the left bar → **New recording**. Choose **Both**, **System audio** or **Microphone**, and the devices. The two bars
show what each source hears before you start: speak, and play something in the meeting app.

While recording, a bar stays on screen in every module, with the time, the levels, pause and stop. It warns when a source stops
delivering, when there is only silence, and when the disk is filling up. If uTerm closes unexpectedly, what had reached the disk is kept.

<Shot name="meetings-recording.png" alt="A recording in progress with the microphone muted, notes being taken and the recording bar" caption="While recording: levels, your mic muted when you are not speaking, and notes with their time." />

- **Mute mic** keeps your side out of the recording (it records silence) without touching the meeting app, which still hears you. You can also start the
  recording already muted.
- **Use headphones.** With speakers the microphone also hears the others.
- **Linux** needs PipeWire (`pw-record`).

## Mark moments

| | Default shortcut |
|---|---|
| Start or stop | `Ctrl/Cmd+Alt+R` |
| Bookmark | `Ctrl/Cmd+Alt+B` |
| Screenshot | `Ctrl/Cmd+Alt+S` |
| Start or end a video clip | `Ctrl/Cmd+Alt+V` |

Shortcuts work from other apps and can be changed in the settings of the Meetings sidebar. Notes (Markdown) are typed in the meeting.
Nothing is ever captured on its own: only when you press a button or a shortcut. The first screenshot or clip asks which screen or window;
the same one serves the rest of that meeting. To keep only a region, open the screenshot and drag over it.

## Review

The player shows both tracks with their volumes, speed, zoom and your marks. The screen follows the audio: the last screenshot, or the
clip of that moment. Everything has a time: click a mark or a line of the transcript to go there; **⧉** copies a link you can paste in a document.

## Transcribe

**Transcribe** runs Whisper on this computer, after the recording; lines say **You** (microphone) or **Others** (system audio). Pick the
language, and the model: **Fast** (Whisper base) comes with the app; **Balanced** (small) and **Accurate** (large v3 turbo) make fewer
mistakes, take longer and are downloaded once. All of them work better in English. Double-click a line to correct it. Export as Markdown, text or SRT. The voices within "Others" are then told apart as **Speaker 1**, **Speaker 2**…; type a name once and it applies to the whole meeting
(the same name on two of them joins them in reading). It runs on this computer (two models, about 32 MB, downloaded once), keeps no voice
print, and can be wrong when people talk over each other, say very little or sound alike.

## Import a Teams transcript

**Import** on the transcript takes the `.vtt` or `.docx` downloaded from Teams, with people's names, and replaces the transcript. uTerm then
listens to the recording to find where it falls. If it cannot, play to a sentence and press **⇤** on its line: all lines move with it
(Shift-click moves only from that line on, for a pause in the middle). It can also be imported without a recording, from the meeting list.

## Sync to a shared folder

With a [shared folder](./cloud) set up, **Sync** on a meeting copies all of it there: audio (about 30 MB per hour), transcript, notes,
marks, screenshots and clips. The other computer gets it on its next **Sync now**. What is about one computer stays there: the
project, folder and linked tasks. If both computers changed the same meeting, the folder's version wins and yours is
kept as a file beside the meeting. Stopping the sync, or deleting the meeting, removes the folder's copy; the other computer keeps its own.

## Forgotten recordings

When nothing is heard, neither on your microphone nor on the computer's audio, for a while (2 minutes by default), uTerm plays a sound, shows a notice and sends a notification of the system (Linux and macOS), and again after each further stretch. Click the notification to come back to uTerm.

While the alarm is on, the recording bar shows **I'm here** (count again from now) and **Don't ask again** (for this recording only). On macOS the notification has the same **I'm here** button; on Linux, clicking it brings uTerm to the front.

What counts as sound is the loudness over the last fraction of a second, not the highest peak, so the hiss of an open microphone does not count as someone being there. If yours is still taken for sound, set **What counts as sound** to *Only clear sound* in the settings below.

In **Meetings settings** (the gear in the module) you choose how long that stretch is, from 20 to 900 seconds, or turn the alarm off. You can also let uTerm **stop the recording by itself** after a number of alarms in a row (2 to 20) that nobody answers, with no sound at all in between (the last one still gets a whole stretch to be answered); it is saved like any other, and you are told. This is off until you turn it on. A recording that uTerm ended itself, for the alarms or because the disk was almost full, carries a **stopped by uTerm** flag in the list and a notice at the top of the meeting.
