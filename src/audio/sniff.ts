// S1: decide the container from the file's own bytes, before ffmpeg sees it. The result is
// forced on ffprobe/ffmpeg with `-f`, so ffmpeg never auto-detects a format. Auto-detection is
// how a "sound" turns into an HLS or concat playlist that makes ffmpeg read other files or URLs.

/** ffmpeg demuxer names; nothing else is ever passed to `-f`. */
export type Demuxer = "ogg" | "mp3" | "mov" | "wav" | "flac";

const ascii = (bytes: Uint8Array, offset: number, text: string) =>
  bytes.length >= offset + text.length &&
  [...text].every((char, i) => bytes[offset + i] === char.charCodeAt(0));

/** The demuxer for a supported audio file, or null for anything else. */
export function sniffDemuxer(bytes: Uint8Array): Demuxer | null {
  if (ascii(bytes, 0, "OggS")) return "ogg";
  if (ascii(bytes, 0, "fLaC")) return "flac";
  if (ascii(bytes, 0, "RIFF") && ascii(bytes, 8, "WAVE")) return "wav";
  // ISO base media (M4A/MP4/AAC): a box size, then "ftyp".
  if (ascii(bytes, 4, "ftyp")) return "mov";
  // MP3: an ID3v2 tag, or straight into an MPEG audio frame (11 sync bits set, layer != 0).
  if (ascii(bytes, 0, "ID3")) return "mp3";
  if (
    bytes.length >= 2 &&
    bytes[0] === 0xff &&
    (bytes[1]! & 0xe0) === 0xe0 &&
    (bytes[1]! & 0x06) !== 0
  ) {
    return "mp3";
  }
  return null;
}
