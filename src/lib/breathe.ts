/**
 * Hands the main thread back for a moment, so a tap or a save can run in the
 * middle of long work (a big book is a few hundred thousand cells). Through a
 * message, not a timer: a hidden tab's chained timers can be slowed to once a
 * minute.
 */
export function breathe(): Promise<void> {
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      resolve();
    };
    ch.port2.postMessage(null);
  });
}
