// A Web Audio channel splitter takes at most 32 channels. Each output carries
// the next group of scopes and meters in the patch's single channel list.
const CHANNELS = 32;

export function probeOutputs(count: number) {
  return Array.from({ length: Math.ceil(count / CHANNELS) }, (_, index) => {
    const offset = index * CHANNELS;
    return {
      name: index ? `probes${index}` : 'probes',
      offset,
      channels: Math.min(count - offset, CHANNELS),
    };
  });
}
