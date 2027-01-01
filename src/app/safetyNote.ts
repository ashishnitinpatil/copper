// Said the same way before every big change. Connected, the book is copied to
// Drive right before the change reaches it; otherwise nothing is saved for you.
export function safetyNote(reason: string, connected: boolean): string {
  return connected
    ? `A copy of your book is saved to your Drive right before this. If anything looks wrong afterwards, go to Your data › Restore from Drive and pick the one marked “${reason}”.`
    : 'This device isn’t syncing, so no backup is made for you. Use Download backup above first if you might want to go back.';
}
