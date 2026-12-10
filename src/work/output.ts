// The two output protections chosen for live audio or carried by a playable build.
export interface OutputSettings {
  clip: boolean;
  mute: boolean;
}

export function readOutput(value?: unknown): OutputSettings {
  if (
    value &&
    typeof value === 'object' &&
    'clip' in value &&
    typeof value.clip === 'boolean' &&
    'mute' in value &&
    typeof value.mute === 'boolean'
  )
    return { clip: value.clip, mute: value.mute };
  return { clip: true, mute: true };
}
