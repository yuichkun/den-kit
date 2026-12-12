// A window holds the shared autosave until it closes, and its work's project
// disk until it opens another work or closes. Both locks span the origin.

/** Return a release function, or null when another window has the lock. */
export function claimLock(name: string): Promise<(() => void) | null> {
  const locks = (globalThis.navigator as Navigator | undefined)?.locks;
  if (!locks?.request) return Promise.resolve(() => {});
  return new Promise(resolve => {
    void locks
      .request(name, { ifAvailable: true }, lock => {
        if (!lock) {
          resolve(null);
          return null;
        }
        return new Promise<void>(release => resolve(release));
      })
      .catch(() => resolve(() => {}));
  });
}

export class WorkLock {
  private held: { id: string; release: () => void } | null = null;
  private claims = new Map<string, Promise<boolean>>();
  /** The work last claimed: a lock that comes after another work was claimed is let go at once. */
  private wanted: string | null = null;

  /** Hold the lock of a work (letting go of the one held before); false when another window holds it. */
  claim(id: string): Promise<boolean> {
    this.wanted = id;
    if (this.held?.id === id) return Promise.resolve(true);
    let claim = this.claims.get(id);
    if (!claim) {
      claim = this.request(id).finally(() => this.claims.delete(id));
      this.claims.set(id, claim);
    }
    return claim;
  }

  private async request(id: string): Promise<boolean> {
    const release = await claimLock(`den-kit:work:${id}`);
    if (!release) return false;
    if (this.wanted !== id) {
      release();
      return true;
    }
    this.held?.release();
    this.held = { id, release };
    return true;
  }
}
