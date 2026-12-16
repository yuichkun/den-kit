// What a page in the app may use: den-kit's own page what its screens use, and a
// work's code part only the devices the person allowed for that work.
import type { Device } from '../src/host/index.ts';

// Electron asks for midiSysex even when requestMIDIAccess() omits SysEx.
function isMidiPermission(name: string): boolean {
  return name === 'midi' || name === 'midiSysex';
}

/** den-kit's own page, at `appOrigin`: the devices and features its screens use. */
export function allowedPermission(
  appOrigin: string,
  url: string,
  name: string,
  mainFrame: boolean,
): boolean {
  if (!mainFrame) return false;
  try {
    return (
      new URL(url).origin === appOrigin &&
      (isMidiPermission(name) ||
        [
          'media',
          'display-capture',
          'persistent-storage',
          'clipboard-sanitized-write',
          'fullscreen',
        ].includes(name))
    );
  } catch {
    return false;
  }
}

/** A work's code part: only the devices the person allowed for that work (microphone, camera, MIDI). */
export function workPermission(
  devices: readonly Device[],
  name: string,
  mediaTypes: readonly string[] = [],
): boolean {
  if (isMidiPermission(name)) return devices.includes('midi');
  if (name !== 'media') return false;
  const wanted = mediaTypes.length ? mediaTypes : ['audio', 'video'];
  return wanted.every(t =>
    t === 'audio' ? devices.includes('microphone') : t === 'video' && devices.includes('camera'),
  );
}
